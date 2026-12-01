"""Trainer referensi AMOR AI v2 — dipanggil oleh training automation backend.

Mengikuti pipeline pada laporan:
  pengumpulan data -> split kronologis 70/15/15 -> empat model -> pelatihan & validasi
  -> konversi ONNX -> deployment (promosi ditangani backend) -> monitoring.

Algoritma mengikuti yang dipakai pada benchmark: GradientBoosting untuk keempat model,
dengan depth 1 untuk Feeder Policy dan pemilihan ambang berbasis macro-F2 pada
VALIDATION saja (bukan test), sesuai manifest v2.1.

Pemakaian (dipanggil otomatis oleh backend):
    python ai/train.py --dataset <dir dataset> --out <dir artifact> [--current <dir model aktif>]

Dependensi: scikit-learn, pandas, numpy, skl2onnx, onnx.
    pip install scikit-learn pandas numpy skl2onnx onnx

Model yang datanya belum cukup TIDAK dilatih paksa: artifact lama disalin apa adanya
dan ditandai "retrained": false pada manifest.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

MODELS = {
    # kunci manifest: (berkas onnx, tugas, minimum baris berlabel)
    "yield": ("yield_predictor.onnx", "regression", 30),
    "quality": ("quality_predictor.onnx", "regression", 30),
    "feeder": ("feeder_policy_v21.onnx", "classification", 30),
    "monthly_health": ("monthly_health.onnx", "classification", 12),
}

# Satuan keluaran per model. Dataset dari backend memakai basis MASSA untuk yield
# (kg minyak per kg input), sama dengan yang diukur timbangan AMOR, sehingga rasio
# hasil/acuan bebas satuan dan tidak perlu kalibrasi densitas.
OUTPUT_UNITS = {
    "yield": "kg_oil_per_kg_input (healthy baseline, mass basis)",
    "quality": "predicted production performance score 0-100",
    "feeder": "operator-verified feed recommendation probability",
    "monthly_health": "machine fault risk probability",
}

# Monthly Health: varian agregasi bulan kalender (diminta laporan) lebih diutamakan
# bila datanya cukup; bila belum, dipakai varian jendela lima sesi.
HEALTH_VARIANTS = [("monthly_health_calendar", "calendar_month"), ("monthly_health", "session_window")]
SPLIT_TRAIN, SPLIT_VAL = 0.70, 0.85
FEEDER_MIN_POSITIVE_PRECISION = 0.45  # sesuai manifest v2.1
TARGET_OPSET = 13


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def chronological_split(df: pd.DataFrame):
    """Split kronologis; dataset dari backend sudah urut waktu."""
    n = len(df)
    a, b = int(SPLIT_TRAIN * n), int(SPLIT_VAL * n)
    return df.iloc[:a], df.iloc[a:b], df.iloc[b:]


def regression_metrics(y_true, y_pred) -> dict:
    from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

    return {
        "mae": float(mean_absolute_error(y_true, y_pred)),
        "rmse": float(np.sqrt(mean_squared_error(y_true, y_pred))),
        "r2": float(r2_score(y_true, y_pred)) if len(set(np.asarray(y_true).tolist())) > 1 else None,
    }


def classification_metrics(y_true, prob, threshold) -> dict:
    from sklearn.metrics import (accuracy_score, confusion_matrix, fbeta_score,
                                 precision_score, recall_score, f1_score)

    label = (np.asarray(prob) >= threshold).astype(int)
    y = np.asarray(y_true).astype(int)
    return {
        "threshold": float(threshold),
        "accuracy": float(accuracy_score(y, label)),
        "precision_positive": float(precision_score(y, label, zero_division=0)),
        "recall_positive": float(recall_score(y, label, zero_division=0)),
        "positive_f1": float(f1_score(y, label, zero_division=0)),
        "macro_f2": float(fbeta_score(y, label, beta=2, average="macro", zero_division=0)),
        "confusion_matrix_labels_0_1": confusion_matrix(y, label, labels=[0, 1]).tolist(),
    }


def pick_feeder_threshold(y_val, prob_val) -> float:
    """Ambang dipilih dari VALIDATION: macro-F2 tertinggi dengan precision positif >= 0.45."""
    from sklearn.metrics import fbeta_score, precision_score

    y = np.asarray(y_val).astype(int)
    best, best_score = 0.5, -1.0
    for thr in np.arange(0.05, 0.96, 0.01):
        label = (np.asarray(prob_val) >= thr).astype(int)
        if precision_score(y, label, zero_division=0) < FEEDER_MIN_POSITIVE_PRECISION:
            continue
        score = fbeta_score(y, label, beta=2, average="macro", zero_division=0)
        if score > best_score:
            best, best_score = float(thr), float(score)
    return round(best, 2)


def export_onnx(model, n_features: int, path: Path) -> None:
    from skl2onnx import convert_sklearn
    from skl2onnx.common.data_types import FloatTensorType

    onx = convert_sklearn(
        model,
        initial_types=[("features", FloatTensorType([None, n_features]))],
        target_opset=TARGET_OPSET,
        options={id(model): {"zipmap": False}} if hasattr(model, "predict_proba") else None,
    )
    path.write_bytes(onx.SerializeToString())


def train_one(kind: str, dataset_dir: Path, out_dir: Path, meta: dict, source: str | None = None) -> dict:
    """`source` memungkinkan satu model dilatih dari berkas dataset varian lain."""
    file_name, task, minimum = MODELS[kind]
    csv = dataset_dir / f"{source or kind}.csv"
    if not csv.exists():
        return {"skipped": True, "reason": f"{csv.name} tidak ada"}

    features = meta["contract_features"][source or kind]
    target = meta["targets"][source or kind]
    df = pd.read_csv(csv)
    df = df.dropna(subset=[target])
    if len(df) < minimum:
        return {"skipped": True, "reason": f"hanya {len(df)} baris berlabel (minimum {minimum})"}

    train, val, test = chronological_split(df)
    if len(train) == 0 or len(test) == 0:
        return {"skipped": True, "reason": "split kronologis menghasilkan bagian kosong"}

    x = lambda d: d[features].to_numpy(dtype=np.float32)  # noqa: E731
    y = lambda d: d[target].to_numpy()  # noqa: E731

    if task == "regression":
        from sklearn.ensemble import GradientBoostingRegressor

        model = GradientBoostingRegressor(random_state=42)
        model.fit(x(train), y(train))
        metrics = {
            "train": regression_metrics(y(train), model.predict(x(train))),
            "validation": regression_metrics(y(val), model.predict(x(val))) if len(val) else None,
            "test": regression_metrics(y(test), model.predict(x(test))),
        }
        threshold = None
    else:
        from sklearn.ensemble import GradientBoostingClassifier

        classes = sorted(set(y(train).astype(int).tolist()))
        if len(classes) < 2:
            return {"skipped": True, "reason": "data latih hanya memuat satu kelas"}
        depth = 1 if kind == "feeder" else 3
        model = GradientBoostingClassifier(max_depth=depth, random_state=42)
        model.fit(x(train), y(train).astype(int))
        prob_val = model.predict_proba(x(val))[:, 1] if len(val) else model.predict_proba(x(train))[:, 1]
        base_y = y(val).astype(int) if len(val) else y(train).astype(int)
        threshold = pick_feeder_threshold(base_y, prob_val) if kind == "feeder" else 0.5
        metrics = {
            "validation": classification_metrics(base_y, prob_val, threshold) if len(val) else None,
            "test": classification_metrics(y(test).astype(int), model.predict_proba(x(test))[:, 1], threshold),
        }

    onnx_path = out_dir / file_name
    export_onnx(model, len(features), onnx_path)

    entry = {
        "task": task,
        "target": target,
        "features": features,
        "n_features": len(features),
        "onnx_filename_planned": file_name,
        "training_algorithm": type(model).__name__,
        "benchmark_metrics": metrics,
        "rows": {"total": len(df), "train": len(train), "validation": len(val), "test": len(test)},
        "onnx_sha256": sha256(onnx_path),
        "onnx_verified": False,
        "production_ready": False,
        "retrained": True,
        "output_unit": OUTPUT_UNITS[kind],
        "dataset_file": (source or kind) + ".csv",
        "label_definition": meta["label_definitions"][source or kind],
    }
    if threshold is not None:
        entry["decision_threshold"] = threshold
        entry["decision_threshold_selection"] = "validation-only macro-F2 dengan precision positif >= 0.45"
    return entry


def main() -> int:
    ap = argparse.ArgumentParser(description="Trainer AMOR AI v2 dari data produksi nyata")
    ap.add_argument("--dataset", required=True, help="direktori dataset hasil ekspor backend")
    ap.add_argument("--out", required=True, help="direktori keluaran artifact ONNX + manifest")
    ap.add_argument("--current", default=None, help="direktori model aktif (untuk menyalin model yang tidak dilatih)")
    args = ap.parse_args()

    dataset_dir, out_dir = Path(args.dataset), Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    meta_path = dataset_dir / "dataset_meta.json"
    if not meta_path.exists():
        print(f"[train] dataset_meta.json tidak ditemukan di {dataset_dir}", file=sys.stderr)
        return 2
    meta = json.loads(meta_path.read_text(encoding="utf-8"))

    try:
        import skl2onnx  # noqa: F401
    except ImportError:
        print("[train] skl2onnx/onnx belum terpasang. Jalankan: pip install skl2onnx onnx", file=sys.stderr)
        return 3

    current = Path(args.current) if args.current else None
    models, trained, skipped = {}, [], []
    health_aggregation = "session_window"

    for kind in MODELS:
        try:
            if kind == "monthly_health":
                # Coba varian bulan kalender dulu, lalu jendela sesi.
                entry = {"skipped": True, "reason": "belum dicoba"}
                for source, aggregation in HEALTH_VARIANTS:
                    if source not in meta["contract_features"]:
                        continue
                    attempt = train_one(kind, dataset_dir, out_dir, meta, source=source)
                    if not attempt.get("skipped"):
                        attempt["aggregation"] = aggregation
                        health_aggregation = aggregation
                        entry = attempt
                        break
                    entry = attempt
            else:
                entry = train_one(kind, dataset_dir, out_dir, meta)
        except Exception as e:  # noqa: BLE001 — kegagalan satu model tidak menggagalkan audit
            entry = {"skipped": True, "reason": f"gagal dilatih: {e}"}

        file_name = MODELS[kind][0]
        if entry.get("skipped"):
            skipped.append(f"{kind}: {entry['reason']}")
            # Salin artifact aktif agar set model tetap lengkap untuk validasi backend.
            if current and (current / file_name).exists():
                shutil.copy2(current / file_name, out_dir / file_name)
                prev = {}
                prev_manifest = current / "model_manifest.json"
                if prev_manifest.exists():
                    prev = json.loads(prev_manifest.read_text(encoding="utf-8")).get("models", {}).get(kind, {})
                entry = {
                    **{k: v for k, v in prev.items() if k != "onnx_sha256"},
                    "features": meta["contract_features"][kind],
                    "n_features": len(meta["contract_features"][kind]),
                    "onnx_filename_planned": file_name,
                    "onnx_sha256": sha256(out_dir / file_name),
                    "retrained": False,
                    "skip_reason": entry["reason"],
                }
            else:
                print(f"[train] {kind} dilewati dan tidak ada artifact lama untuk disalin: {entry['reason']}",
                      file=sys.stderr)
                return 4
        else:
            trained.append(kind)
        models[kind] = entry

    now = datetime.now(timezone.utc).isoformat()
    manifest = {
        "schema_version": 2,
        # Agregasi fitur Monthly Health yang dipakai saat pelatihan; backend mengikuti ini.
        "health_aggregation": health_aggregation,
        # Kontrak FITUR identik dengan v2 (divalidasi backend); penanda sumber data berbeda.
        "contract": f"AMOR-AI-v2-realdata-{datetime.now(timezone.utc):%Y%m%d}",
        "feature_contract_compatible_with": "AMOR-AI-v2-breaking-quality-target-and-features",
        "source": meta.get("source", "AMOR_PRODUCTION_DB"),
        "production_ready": False,
        "trained_at": now,
        "dataset": {
            "dir": str(dataset_dir),
            "generated_at": meta.get("generated_at"),
            "split": meta.get("split"),
            "constants": meta.get("constants"),
            "gaps": meta.get("gaps"),
        },
        "trained_models": trained,
        "skipped_models": skipped,
        "models": models,
        "warning": "Dilatih dari data produksi AMOR. Wajib dievaluasi ulang dan divalidasi lapangan "
                   "sebelum dipakai sebagai dasar keputusan operasional.",
    }
    (out_dir / "model_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[train] selesai. dilatih: {trained or '-'} | dilewati: {skipped or '-'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
