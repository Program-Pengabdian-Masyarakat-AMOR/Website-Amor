# Training Automation — AMOR

Model yang terpasang sekarang dilatih dari **benchmark sintetis**, jadi hasilnya memang belum
optimal. Sistem ini menyiapkan penggantinya dari **data produksi nyata** secara otomatis, mengikuti
alur pengembangan pada laporan (pengumpulan data → split kronologis 70/15/15 → empat model →
pelatihan & validasi → konversi ONNX → deployment → monitoring) dan butir-butir **Saran** di BAB IV.

Halaman admin: **Dashboard → Training Model** (`/dashboard/training`).

---

## 1. Yang diotomatiskan dan yang tidak

| Tahap | Pelaksana |
|---|---|
| Ekspor dataset dari database produksi | **Otomatis** (`trainingDataset.js`) |
| Gerbang kesiapan data | **Otomatis** — pelatihan tidak dipaksa saat data belum cukup |
| Pelatihan + ekspor ONNX | Skrip Python `ai/train.py` (dipanggil otomatis) |
| Validasi artifact terhadap kontrak fitur | **Otomatis** — urutan fitur, jumlah fitur, SHA-256 |
| Promosi model + backup + muat ulang sesi ONNX | **Otomatis, tetapi bergerbang** (`TRAINING_AUTO_PROMOTE`) |
| Pencatatan riwayat run | **Otomatis** (tabel `TrainingRun`) |
| Validasi lapangan & commissioning keselamatan | **Manusia** (laporan Saran butir 4) |

Pelatihan sengaja **tidak** ditulis ulang di Node: algoritma, split, dan metrik tetap satu sumber
dengan pemilik model. Bila skrip atau dependensinya tidak ada, run berakhir `failed` dengan
instruksi — tidak ada model tiruan yang dibuat.

---

## 2. Dataset yang diekspor

Satu CSV per model + `dataset_meta.json`, dengan **urutan fitur persis sama** dengan kontrak
inferensi (diuji otomatis oleh `tests/training-automation.test.mjs`). Lima sesi pertama dipakai
sebagai pemanasan riwayat dan tidak menjadi sampel, seperti pada laporan.

| Model | Label dari data nyata |
|---|---|
| `yield` | **kg minyak per kg input** pada sesi sehat saja (health normal, tanpa gas, suhu di dalam pita). Basis massa = satuan yang diukur timbangan, sehingga tidak bergantung pada kalibrasi densitas. |
| `quality` | Skor performa terukur `100 × min(1, minyak aktual ÷ acuan yang dipakai sesi)`, memakai acuan yang ditetapkan tim bila ada. |
| `feeder` | **Keputusan operator terverifikasi** dari log feeder (`source = manual`): ON = 1, OFF = 0. Baris AI/interlock tidak dipakai (Saran butir 5). |
| `monthly_health` | Ada gangguan mesin **sedang/berat** dalam 14 hari setelah jendela riwayat (1) atau tidak (0), dari tabel `MachineFault`. Pelabelan hanya melihat **ke depan** dari akhir jendela sehingga tidak membocorkan informasi ke fitur. |
| `monthly_health_calendar` | Sama, tetapi fiturnya diagregasi per **bulan kalender** penuh — varian yang diminta laporan (Saran butir 3). |

Label yang belum bisa diaudit **tidak ditebak**. Barisnya tetap diekspor tanpa label dan dilaporkan
sebagai celah data di halaman admin. Pelabelan Monthly Health baru aktif setelah ada minimal
`AI_HEALTH_MIN_FAULTS` (bawaan 5) kejadian berisiko tercatat, supaya labelnya tidak semuanya 0.

### Data yang kini tercatat sistem

Agar label dan fitur lengkap, hal-hal berikut sudah punya tempat penyimpanan dan antarmukanya:

| Data | Tabel/kolom | Diisi dari |
|---|---|---|
| Komposisi bahan baku per sesi | `ProductionLog.komposisiBahan` | node Firebase `monitoring/komposisi_bahan`, atau **Kontrol → Komposisi bahan baku** (operator) |
| Tren suhu pirolisis per sesi | `ProductionLog.pyroTrendCPerMin` | dihitung backend sepanjang sesi |
| Acuan output yang dipakai sesi | `ProductionLog.referenceOilL` + `referenceSource` | dibekukan saat sesi ditutup |
| Acuan output yang ditetapkan tim | `OutputReference` | **Training Model → Acuan output minyak** (admin) |
| Riwayat gangguan/perawatan mesin | `MachineFault` | **Riwayat Gangguan** (operator mencatat, admin meninjau) |
| Validasi lapangan & keselamatan | `ModelValidation` | **Training Model → Validasi model** (admin) |

### Snapshot konteks log feeder

Agar keputusan operator bisa dipakai sebagai label dengan sembilan fitur lengkap, setiap gerakan
feeder sekarang menyimpan setpoint aktif, tren suhu, waste ratio, status gas, dan status sistem
(migrasi `20261201230000_training_automation`). Log **sebelum** pembaruan ini tidak punya snapshot
dan otomatis dilewati — jumlahnya dilaporkan sebagai celah data.

---

## 3. Gerbang kesiapan

Pelatihan hanya berjalan bila ada model yang jumlah baris berlabelnya mencapai minimum. Benchmark
pada laporan memakai 2.395 sampel; bawaan di sini jauh lebih rendah agar bisa mulai lebih awal,
dan dapat disetel per model.

| Variabel | Bawaan |
|---|---|
| `TRAINING_MIN_ROWS_YIELD` | 300 |
| `TRAINING_MIN_ROWS_QUALITY` | 300 |
| `TRAINING_MIN_ROWS_FEEDER` | 200 |
| `TRAINING_MIN_ROWS_HEALTH` | 60 |

Bila belum cukup, run berstatus **`blocked`** (bukan `failed`): dataset tetap diekspor untuk
ditinjau, dan cron tidak perlu menyalakan alarm.

---

## 4. Validasi artifact sebelum promosi

Artifact hasil latih ditolak bila salah satu tidak terpenuhi:

1. `model_manifest.json` ada dan dapat dibaca;
2. keempat berkas ONNX ada dengan **nama yang dibaca backend**;
3. **urutan dan jumlah fitur** tiap model sama dengan kontrak backend;
4. **SHA-256** tiap berkas tercantum di manifest dan cocok dengan berkasnya.

Setelah dipromosikan, model lama dibackup ke `backend/models-backup/<waktu>/` lalu sesi ONNX dimuat
ulang tanpa restart. **Bila model baru gagal dimuat, model lama otomatis dipulihkan** dan run
ditandai gagal — layanan tidak pernah berjalan dengan artifact yang tidak sahih.

Promosi hanya terjadi bila `TRAINING_AUTO_PROMOTE=true`. Tanpa itu, run tetap `success` dan lokasi
artifact dicatat untuk ditinjau manual.

---

## 5. Cara menjalankan

### Dari halaman admin

**Dashboard → Training Model**: lihat kesiapan data per model, definisi label, celah data,
konfigurasi, dan riwayat run. Tombol **Ekspor dataset** dan **Jalankan training**.

### Dari terminal

```sh
cd backend
npm run training:status      # laporan kesiapan data + run terakhir
npm run training:dataset     # hanya ekspor dataset untuk ditinjau
npm run training:run         # satu siklus penuh
```

### Terjadwal (cron)

```cron
# Setiap Senin 02:00
0 2 * * 1 cd /var/www/amor/backend && /usr/bin/node-22 scripts/training-run.js >> /var/log/amor-training.log 2>&1
```

Keluaran kode: `0` untuk sukses maupun `blocked`, `1` hanya bila benar-benar gagal.

### Dependensi trainer

```sh
pip install scikit-learn pandas numpy skl2onnx onnx
```

`skl2onnx` dan `onnx` **wajib** untuk ekspor ONNX. Tanpa keduanya, `ai/train.py` berhenti dengan
pesan instalasi dan run ditandai gagal.

---

## 6. Apa yang dilatih `ai/train.py`

Mengikuti benchmark pada laporan:

- **Split kronologis 70/15/15**, mengikuti urutan waktu dataset.
- **Yield & Quality**: `GradientBoostingRegressor` → MAE, RMSE, R².
- **Feeder**: `GradientBoostingClassifier(max_depth=1)`; ambang dipilih dari **validation saja**
  berdasarkan macro-F2 dengan syarat precision positif ≥ 0,45 (sesuai manifest v2.1).
- **Monthly Health**: `GradientBoostingClassifier`; dilewati selama labelnya belum ada.
- Ekspor ONNX `target_opset=13`, input bernama `features`, bentuk `[None, n]`.
- Manifest baru memuat kontrak, SHA-256, metrik, jumlah baris per split, definisi label, dan
  `production_ready: false`.

Model yang datanya belum cukup **tidak dilatih paksa**: artifact lama disalin apa adanya dan
ditandai `"retrained": false` beserta alasannya, sehingga set model tetap lengkap dan dapat diaudit.

Kontrak model hasil latih diberi nama `AMOR-AI-v2-realdata-<tanggal>` dengan
`feature_contract_compatible_with` menunjuk kontrak v2 — jadi baris prediksi di database dapat
dilacak berasal dari model mana, sementara kontrak fitur tetap divalidasi sama.

---

## 7. Konfigurasi

| Variabel | Bawaan | Guna |
|---|---|---|
| `TRAINING_ENABLED` | `true` | `false` mematikan seluruh training automation |
| `TRAINING_AUTO_PROMOTE` | *(tidak diset)* | `true` memasang model baru otomatis setelah lolos validasi |
| `TRAINING_CMD` | `python` | perintah penafsir trainer |
| `TRAINING_ARGS` | `ai/train.py` | skrip trainer (dapat diganti pipeline milik pemilik model) |
| `TRAINING_WORK_DIR` | `backend/.training` | tempat dataset & artifact hasil latih |
| `TRAINING_TIMEOUT_MS` | `1800000` | batas waktu satu pelatihan (30 menit) |
| `TRAINING_MIN_ROWS_*` | lihat bagian 3 | ambang kesiapan data per model |

Folder `backend/.training/` dan `backend/models-backup/` tidak ikut repo.

---

## 8. Status butir Saran pada laporan

| Saran | Status | Di mana |
|---|---|---|
| 1. Mengumpulkan data sesi secara terstruktur, termasuk komposisi bahan baku dan riwayat gangguan | **Selesai** | kolom sesi baru + halaman Kontrol & Riwayat Gangguan |
| 2. Menetapkan acuan output yang dapat diaudit | **Selesai** | tabel `OutputReference` + Training Model → Acuan output |
| 3. Evaluasi ulang, retraining pada data berlabel, dan agregasi kesehatan bulan sebenarnya | **Selesai (otomatis)** | training automation + dataset `monthly_health_calendar` + `health_aggregation` di manifest |
| 4. Validasi lapangan & commissioning keselamatan sebelum dipakai rutin | **Selesai sebagai gerbang** | tabel `ModelValidation`; AUTO ditolak 423 sampai `field` + `safety` disetujui |
| 5. Feeder dari label keputusan operator, SOP tercatat, evaluasi macro-F2 kronologis, tanpa koneksi langsung ke aktuator | **Selesai** | snapshot log feeder, `ai/train.py` (macro-F2 kronologis), AUTO terkunci |

### Yang tetap pekerjaan manusia

- **Mengisi datanya.** Sistem menyediakan tempat dan antarmukanya; angka produksi, gangguan, dan
  acuan tetap harus dicatat tim seiring mesin berjalan.
- **Menyetujui validasi lapangan dan commissioning keselamatan**, dengan bukti yang dicatat.
- **Memutuskan membuka AUTO** (`AI_FEEDER_ALLOW_AUTO=true`) setelah validasi lengkap.
- **Meminta berkas parity** `backend_adapter/` + `examples/python_js_parity_fixture.json` dari
  pemilik model, agar kesetaraan hasil Node terhadap sklearn dapat dibuktikan ulang.

Selama data belum cukup, sistem tetap berjalan: dataset diekspor, celah dilaporkan di halaman
admin, dan pelatihan ditahan dengan alasan yang jelas.
