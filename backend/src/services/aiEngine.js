import { existsSync, readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const defaultModelDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../models');

// Kontrak AI v2 (AMOR-AI-v2-breaking-quality-target-and-features).
// Empat model decision support; urutan fitur WAJIB sama dengan model_manifest.json.
//
// - yield        : regresi  → referensi hasil minyak sehat, satuan L/kg massa input
// - quality      : regresi  → skor performa output sesi, skala 0–100
// - feeder       : klasifikasi → probabilitas rekomendasi menambah bahan baku (ambang 0,41)
// - monthlyHealth: klasifikasi → probabilitas risiko kesehatan mesin
//
// Model klasifikasi mengeluarkan dua tensor (`label`, `probabilities`); yang dipakai adalah
// kolom ke-2 `probabilities`. Model regresi mengeluarkan satu tensor (`variable`).
const MODEL_SPECS = {
  yield: {
    file: 'yield_predictor.onnx',
    manifestKey: 'yield',
    features: 10,
    task: 'regression',
    featureNames: [
      'input_mass_norm', 'pyro_temp_norm', 'furnace_temp_norm',
      'pyro_setpoint_quality', 'furnace_setpoint_quality',
      'pyro_target_center_norm', 'furnace_target_center_norm',
      'progress', 'waste_ratio', 'pyro_trend_norm',
    ],
  },
  quality: {
    file: 'quality_predictor.onnx',
    manifestKey: 'quality',
    features: 10,
    task: 'regression',
    featureNames: [
      'input_mass_norm', 'pyro_temp_norm', 'furnace_temp_norm',
      'pyro_setpoint_quality', 'furnace_setpoint_quality',
      'last_output_ratio', 'rolling_output_ratio', 'rolling_output_cv',
      'decline_streak_norm', 'history_count_norm',
    ],
  },
  feeder: {
    file: 'feeder_policy_v21.onnx',
    manifestKey: 'feeder',
    features: 9,
    task: 'classification',
    defaultThreshold: 0.41,
    featureNames: [
      'pyro_error_band_norm', 'pyro_headroom_low_norm',
      'furnace_error_band_norm', 'furnace_headroom_low_norm',
      'waste_ratio', 'pyro_trend_norm', 'furnace_trend_norm',
      'gas_flag', 'running_flag',
    ],
  },
  monthlyHealth: {
    file: 'monthly_health.onnx',
    manifestKey: 'monthly_health',
    features: 6,
    task: 'classification',
    defaultThreshold: 0.5,
    featureNames: [
      'pyro_quality', 'furnace_quality', 'yield_quality',
      'yield_cv', 'critical_rate', 'session_count_norm',
    ],
  },
};

export const AI_MODEL_KINDS = Object.keys(MODEL_SPECS);

export const DEFAULT_AI_BANDS = {
  pirolisis: { bawah: 380, atas: 420 },
  tungku: { bawah: 780, atas: 820 },
};

// Jendela riwayat fitur Quality: laporan memakai lima sesi selesai sebelum sesi target.
export const QUALITY_HISTORY_WINDOW = 5;
// history_count_norm dinormalisasi terhadap skala 20 batch dan dibatasi maksimum 1.
export const QUALITY_HISTORY_SCALE = 20;

let ort = null;
let ortLoadAttempted = false;
let ortLoadPromise = null;

const sessions = new Map();
const failures = new Map();
const sessionPromises = new Map();
let manifestCache = null;

const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
const finite = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

async function loadOrt() {
  // Runtime sudah berhasil dimuat.
  if (ort) return ort;

  // Ada proses load yang sedang berlangsung: semua pemanggil menunggu Promise yang sama.
  if (ortLoadPromise) return ortLoadPromise;

  // Sudah benar-benar gagal pada proses ini.
  if (ortLoadAttempted && failures.has('runtime')) return null;

  ortLoadAttempted = true;

  ortLoadPromise = (async () => {
    try {
      const mod = await import('onnxruntime-node');
      ort = mod.default || mod;
      failures.delete('runtime');
      console.log('[ai] ONNX Runtime Node aktif.');
      return ort;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      failures.set('runtime', message);
      // Tidak ada fallback numerik pada kontrak v2: koefisien linear v1 tidak lagi sahih,
      // jadi lebih baik prediksi dikosongkan daripada menyajikan angka yang menyesatkan.
      console.error('[ai] onnxruntime-node tidak tersedia — prediksi AI dikosongkan:', message);
      return null;
    } finally {
      ortLoadPromise = null;
    }
  })();

  return ortLoadPromise;
}

function modelDir() {
  return process.env.AI_MODEL_DIR ? resolve(process.env.AI_MODEL_DIR) : defaultModelDir;
}

function modelPath(kind) {
  return resolve(modelDir(), MODEL_SPECS[kind].file);
}

function readModelManifest() {
  const path = resolve(modelDir(), 'model_manifest.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    failures.set('manifest', e.message);
    return { error: e.message };
  }
}

function manifest() {
  if (manifestCache === null) manifestCache = readModelManifest();
  return manifestCache;
}

/** Nama kontrak model aktif, dipakai menandai baris prediksi di database. */
export function aiContract() {
  return manifest()?.contract || null;
}

/**
 * Basis pengukuran keluaran model Yield, dibaca dari manifest.
 *
 * - `mass_kg_per_kg`   : model memberi kg minyak per kg input — sama dengan yang diukur
 *                        timbangan AMOR, jadi rasio aktual/acuan bebas satuan (faktor 1).
 * - `volume_l_per_kg`  : model memberi liter per kg input (model benchmark sintetis),
 *                        sehingga kg minyak perlu dikonversi dengan AI_OIL_L_PER_KG.
 *
 * Model hasil latih dari data AMOR memakai basis massa, sehingga kebutuhan kalibrasi
 * densitas hilang dengan sendirinya.
 */
export function measurementBasis() {
  const unit = String(manifest()?.models?.yield?.output_unit || '').toLowerCase();
  const massBased = /kg_oil_per_kg|kg_per_kg|mass/.test(unit);
  const envFactor = Number(process.env.AI_OIL_L_PER_KG);
  const explicit = Number.isFinite(envFactor) && envFactor > 0;
  return {
    basis: massBased ? 'mass_kg_per_kg' : 'volume_l_per_kg',
    output_unit: manifest()?.models?.yield?.output_unit || null,
    // Faktor konversi kg minyak -> satuan acuan model.
    factor: massBased ? 1 : (explicit ? envFactor : 1),
    // Basis massa tidak butuh kalibrasi; basis volume butuh densitas yang diukur.
    calibrated: massBased || explicit,
    needs_calibration: !massBased && !explicit,
    note: massBased
      ? 'Model memberi kg minyak per kg input; rasio hasil/acuan bebas satuan.'
      : explicit
        ? `Konversi kg minyak ke liter memakai AI_OIL_L_PER_KG=${envFactor}.`
        : 'Model memberi liter per kg input, tetapi AI_OIL_L_PER_KG belum diset — sementara 1 kg dianggap 1 liter.',
  };
}

/** Ambang keputusan model klasifikasi: manifest lebih diutamakan daripada bawaan kode. */
export function decisionThreshold(kind) {
  const spec = MODEL_SPECS[kind];
  if (!spec?.defaultThreshold) return null;
  const meta = manifest()?.models?.[spec.manifestKey];
  const fromManifest = Number(meta?.decision_threshold ?? meta?.benchmark_metrics?.test?.threshold);
  return Number.isFinite(fromManifest) && fromManifest > 0 && fromManifest < 1
    ? fromManifest
    : spec.defaultThreshold;
}

async function getSession(kind) {
  if (sessions.has(kind)) return sessions.get(kind);

  // Session yang sama sedang dibuat pemanggil lain: tunggu Promise yang sama
  // agar tidak membuat beberapa InferenceSession paralel.
  if (sessionPromises.has(kind)) return sessionPromises.get(kind);

  const promise = (async () => {
    const runtime = await loadOrt();
    if (!runtime) return null;

    const path = modelPath(kind);
    if (!existsSync(path)) {
      failures.set(kind, `Model tidak ditemukan: ${path}`);
      return null;
    }

    try {
      const session = await runtime.InferenceSession.create(path, { executionProviders: ['cpu'] });
      sessions.set(kind, session);
      failures.delete(kind);
      console.log(`[ai] model ${kind} dimuat: ${path}`);
      return session;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      failures.set(kind, message);
      console.error(`[ai] gagal memuat model ${kind}:`, message);
      return null;
    } finally {
      sessionPromises.delete(kind);
    }
  })();

  sessionPromises.set(kind, promise);
  return promise;
}

/** Ambil nilai keluaran sesuai tipe model: regresi = tensor tunggal, klasifikasi = probabilitas kelas 1. */
function readOutput(spec, outputs) {
  const tensors = Object.values(outputs);
  if (spec.task === 'classification') {
    // `probabilities` berbentuk [1, 2]; kolom ke-2 = probabilitas kelas positif.
    const probs = tensors.find((t) => t?.dims?.length === 2 && t.dims[1] === 2);
    if (!probs) throw new Error('Tensor probabilities tidak ditemukan pada keluaran model.');
    return Number(probs.data[1]);
  }
  const variable = outputs.variable || tensors[0];
  if (!variable?.data?.length) throw new Error('Tensor keluaran regresi kosong.');
  return Number(variable.data[0]);
}

/**
 * Jalankan satu inferensi. Nilai `null` berarti prediksi TIDAK tersedia
 * (runtime/model gagal) — pemanggil wajib menampilkannya sebagai kosong,
 * bukan menggantinya dengan angka tebakan.
 */
async function infer(kind, features) {
  const spec = MODEL_SPECS[kind];
  if (!spec) throw new Error(`Model AI tidak dikenal: ${kind}`);
  if (!Array.isArray(features) || features.length !== spec.features) {
    throw new Error(`Fitur ${kind} harus berjumlah ${spec.features}.`);
  }
  const clean = features.map((v) => finite(v, 0));
  const session = await getSession(kind);
  if (!session || !ort) {
    return { value: null, engine: 'unavailable', reason: failures.get('runtime') || failures.get(kind) || 'model belum dimuat' };
  }

  try {
    const tensor = new ort.Tensor('float32', Float32Array.from(clean), [1, spec.features]);
    const outputs = await session.run({ [session.inputNames[0]]: tensor });
    const value = readOutput(spec, outputs);
    if (!Number.isFinite(value)) throw new Error('Output ONNX bukan angka valid.');
    failures.delete(`${kind}:inference`);
    return { value, engine: 'onnx', reason: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    failures.set(`${kind}:inference`, message);
    console.error(`[ai] inference ${kind} gagal:`, message);
    return { value: null, engine: 'error', reason: message };
  }
}

function normalizeBand(band, fallback) {
  const low = Number(band?.bawah);
  const high = Number(band?.atas);
  if (Number.isFinite(low) && Number.isFinite(high) && high > low) return { bawah: low, atas: high };
  return { ...fallback };
}

export function bandCenter(band, fallback = { bawah: 0, atas: 1 }) {
  const b = normalizeBand(band, fallback);
  return (b.bawah + b.atas) / 2;
}

export function bandQuality(value, band, fallback) {
  const b = normalizeBand(band, fallback);
  const v = Number(value) || 0;
  if (v >= b.bawah && v <= b.atas) return 1;
  const half = Math.max((b.atas - b.bawah) / 2, 5);
  const distance = v < b.bawah ? b.bawah - v : v - b.atas;
  return clamp(1 - distance / Math.max(half * 2, 10), 0, 1);
}

/**
 * Lima fitur kondisi proses yang dipakai BERSAMA oleh model yield dan quality,
 * dengan skala yang sama seperti kontrak v1 (lihat backend/models/model_manifest.json):
 * 0 massa input / 20 kg
 * 1 suhu pirolisis absolut dinormalisasi dari 300..500 °C
 * 2 suhu tungku absolut dinormalisasi dari 500..1000 °C
 * 3 kepatuhan pirolisis terhadap pita setpoint aktif
 * 4 kepatuhan tungku terhadap pita setpoint aktif
 */
/**
 * waste_ratio: proporsi bahan/sampah yang menjadi input proses.
 * Sumber menurut laporan = catatan komposisi operator (`composition`).
 * Tanpa data itu, backend memakai proksi sisa bahan baku ÷ total masuk (`proxy-sisa-bahan`).
 */
function resolveWasteRatio({ wasteRatio, wasteKg, inputKg }) {
  const given = Number(wasteRatio);
  if (Number.isFinite(given) && given >= 0 && given <= 1) {
    return { value: clamp(given, 0, 1), source: 'composition' };
  }
  const total = Math.max(1, finite(inputKg) || finite(wasteKg) || 1);
  return { value: clamp(finite(wasteKg) / total, 0, 1), source: 'proxy-sisa-bahan' };
}

function processFeatures({ inputKg, pyroC, furnaceC, pyroBand, furnaceBand }) {
  const input = Math.max(0, finite(inputKg));
  const pyro = finite(pyroC);
  const furnace = finite(furnaceC);
  return [
    clamp(input / 20, 0, 2),
    clamp((pyro - 300) / 200, -0.5, 1.5),
    clamp((furnace - 500) / 500, -0.5, 1.5),
    bandQuality(pyro, pyroBand, DEFAULT_AI_BANDS.pirolisis),
    bandQuality(furnace, furnaceBand, DEFAULT_AI_BANDS.tungku),
  ];
}

/**
 * Model yield v2: referensi hasil minyak SEHAT dalam L per kg massa input.
 * Nilai ini bukan persentase. Estimasi liter = refLPerKg × massa input
 * (lihat laporan BAB III, subbab Yield Prediction).
 *
 * Fitur 5..9: pusat pita pirolisis vs 400 °C, pusat pita tungku vs 800 °C,
 * progres proses vs 90 menit, waste_ratio, dan tren suhu pirolisis.
 *
 * waste_ratio menurut laporan bersumber dari catatan komposisi bahan baku oleh
 * operator. Bila `wasteRatio` dipasok (0..1), nilai itu dipakai apa adanya; bila
 * tidak ada, backend memakai proksi sisa bahan baku ÷ total masuk dan hal ini
 * dicatat sebagai celah data pada manifest model.
 */
export async function predictYieldReference({
  inputKg,
  wasteKg,
  wasteRatio,
  pyroC,
  furnaceC,
  pyroBand = DEFAULT_AI_BANDS.pirolisis,
  furnaceBand = DEFAULT_AI_BANDS.tungku,
  elapsedMs,
  pyroTrendCPerMin = 0,
} = {}) {
  const input = Math.max(0, finite(inputKg));
  const pBand = normalizeBand(pyroBand, DEFAULT_AI_BANDS.pirolisis);
  const fBand = normalizeBand(furnaceBand, DEFAULT_AI_BANDS.tungku);
  const elapsedMin = Math.max(0, finite(elapsedMs) / 60000);
  const progress = clamp(elapsedMin / 90, 0.05, 1.5);
  const ratio = resolveWasteRatio({ wasteRatio, wasteKg, inputKg: input });

  const features = [
    ...processFeatures({ inputKg: input, pyroC, furnaceC, pyroBand: pBand, furnaceBand: fBand }),
    clamp((bandCenter(pBand) - 400) / 100, -1.5, 1.5),
    clamp((bandCenter(fBand) - 800) / 200, -1.5, 1.5),
    progress,
    ratio.value,
    clamp(finite(pyroTrendCPerMin) / 5, -2, 2),
  ];

  const out = await infer('yield', features);
  const refLPerKg = out.value == null ? null : Number(clamp(out.value, 0, 2).toFixed(4));
  return {
    refLPerKg,
    expectedOilL: refLPerKg == null || input <= 0 ? null : Number((refLPerKg * input).toFixed(2)),
    engine: out.engine,
    reason: out.reason,
    features,
    context: { pyro_band: pBand, furnace_band: fBand, waste_ratio_source: ratio.source },
  };
}

/**
 * Model quality v2: skor performa output sesi pada skala 0–100.
 * Lima fitur pertama = kondisi proses sesi berjalan; lima terakhir = ringkasan
 * riwayat batch yang SUDAH selesai (output aktual sesi target tidak dipakai).
 * Ringkasan riwayat dihitung di services/qualityHistory.js.
 */
export async function predictQualityScore({
  inputKg,
  pyroC,
  furnaceC,
  pyroBand = DEFAULT_AI_BANDS.pirolisis,
  furnaceBand = DEFAULT_AI_BANDS.tungku,
  history,
} = {}) {
  const pBand = normalizeBand(pyroBand, DEFAULT_AI_BANDS.pirolisis);
  const fBand = normalizeBand(furnaceBand, DEFAULT_AI_BANDS.tungku);

  const features = [
    ...processFeatures({ inputKg, pyroC, furnaceC, pyroBand: pBand, furnaceBand: fBand }),
    clamp(history?.lastOutputRatio, 0, 1.5),
    clamp(history?.rollingOutputRatio, 0, 1.5),
    clamp(history?.rollingOutputCv, 0, 1),
    clamp(history?.declineStreakNorm, 0, 1),
    clamp(history?.historyCountNorm, 0, 1),
  ];

  const out = await infer('quality', features);
  return {
    score: out.value == null ? null : Number(clamp(out.value, 0, 100).toFixed(1)),
    engine: out.engine,
    reason: out.reason,
    features,
    history_sessions: finite(history?.sessions),
    context: { pyro_band: pBand, furnace_band: fBand },
  };
}

/**
 * Model feeder v2.1: probabilitas rekomendasi menambah bahan baku, relatif terhadap
 * pita setpoint operator saat ini. Tren online dipasok feederAutomation.
 * Keluaran model adalah REKOMENDASI untuk operator, bukan perintah aktuator.
 */
export async function scoreFeeder({
  pyroC,
  furnaceC,
  pyroBand = DEFAULT_AI_BANDS.pirolisis,
  furnaceBand = DEFAULT_AI_BANDS.tungku,
  wasteKg,
  wasteRatio,
  inputKg,
  pyroTrendCPerMin = 0,
  furnaceTrendCPerMin = 0,
  gas,
  running,
} = {}) {
  const pBand = normalizeBand(pyroBand, DEFAULT_AI_BANDS.pirolisis);
  const fBand = normalizeBand(furnaceBand, DEFAULT_AI_BANDS.tungku);
  const pyro = finite(pyroC);
  const furnace = finite(furnaceC);
  const pCenter = bandCenter(pBand);
  const fCenter = bandCenter(fBand);
  const pHalf = Math.max((pBand.atas - pBand.bawah) / 2, 5);
  const fHalf = Math.max((fBand.atas - fBand.bawah) / 2, 5);
  const ratio = resolveWasteRatio({ wasteRatio, wasteKg, inputKg });

  const features = [
    clamp((pCenter - pyro) / pHalf, -2.5, 2.5),
    clamp((pyro - pBand.bawah) / pHalf, -2.5, 3),
    clamp((fCenter - furnace) / fHalf, -2.5, 2.5),
    clamp((furnace - fBand.bawah) / fHalf, -2.5, 3),
    ratio.value,
    clamp(finite(pyroTrendCPerMin) / 5, -2, 2),
    clamp(finite(furnaceTrendCPerMin) / 10, -2, 2),
    gas === true ? 1 : 0,
    running === true ? 1 : 0,
  ];

  const out = await infer('feeder', features);
  return {
    probability: out.value == null ? null : Number(clamp(out.value, 0, 1).toFixed(4)),
    threshold: decisionThreshold('feeder'),
    engine: out.engine,
    reason: out.reason,
    features,
    context: {
      pyro_band: pBand,
      furnace_band: fBand,
      waste_ratio_source: ratio.source,
      pyro_trend_c_per_min: finite(pyroTrendCPerMin),
      furnace_trend_c_per_min: finite(furnaceTrendCPerMin),
    },
  };
}

/** Model risiko kesehatan mesin. pyro/furnace quality = kepatuhan terhadap pita aktif tiap sesi. */
export async function scoreMonthlyHealth({ pyroQuality, furnaceQuality, yieldQuality, yieldCv, criticalRate, sessionCountNorm } = {}) {
  const features = [
    clamp(pyroQuality, 0, 1),
    clamp(furnaceQuality, 0, 1),
    clamp(yieldQuality, 0, 1.2),
    clamp(yieldCv, 0, 1),
    clamp(criticalRate, 0, 1),
    clamp(sessionCountNorm, 0, 1),
  ];
  const out = await infer('monthlyHealth', features);
  return {
    risk: out.value == null ? null : Number(clamp(out.value, 0, 1).toFixed(4)),
    threshold: decisionThreshold('monthlyHealth'),
    engine: out.engine,
    reason: out.reason,
    features,
  };
}

export function getAiEngineStatus() {
  const man = manifest();
  return {
    runtime: ort ? 'onnxruntime-node' : ortLoadAttempted ? 'unavailable' : 'not-initialized',
    contract: man?.contract || null,
    schema_version: man?.schema_version || null,
    production_ready: man?.production_ready ?? null,
    source: man?.source || null,
    measurement_basis: measurementBasis(),
    // Agregasi fitur Monthly Health mengikuti cara model dilatih.
    health_aggregation: man?.health_aggregation || man?.models?.monthly_health?.aggregation || 'session_window',
    models: Object.fromEntries(AI_MODEL_KINDS.map((k) => [k, {
      path: modelPath(k),
      file: MODEL_SPECS[k].file,
      loaded: sessions.has(k),
      task: MODEL_SPECS[k].task,
      features: MODEL_SPECS[k].features,
      feature_names: MODEL_SPECS[k].featureNames,
      threshold: decisionThreshold(k),
      failure: failures.get(k) || failures.get(`${k}:inference`) || null,
    }])),
    runtimeFailure: failures.get('runtime') || null,
    manifest: man,
  };
}

/**
 * Lepas semua InferenceSession + cache manifest agar berkas model yang baru
 * dipromosikan dipakai tanpa merestart proses. Dipanggil training automation.
 */
export async function reloadAiModels() {
  for (const [, session] of sessions) {
    try {
      await session.release?.();
    } catch {
      // Sesi lama yang gagal dilepas tetap dibuang dari cache di bawah.
    }
  }
  sessions.clear();
  sessionPromises.clear();
  failures.clear();
  manifestCache = null;
  console.log('[ai] cache model dilepas; berkas akan dimuat ulang saat inferensi berikutnya.');
  return warmupAiEngine();
}

export async function warmupAiEngine() {
  await Promise.all(AI_MODEL_KINDS.map((kind) => getSession(kind)));
  return getAiEngineStatus();
}
