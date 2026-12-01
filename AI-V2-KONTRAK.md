# Kontrak AI v2 — AMOR

Dokumen ini mencatat **apa yang dipakai backend** dari paket model `AMOR_ONNX_v2`, mana yang
berasal langsung dari manifest/laporan, dan mana yang **diturunkan** karena rumus aslinya tidak
ikut terkirim. Sumber acuan: `backend/models/model_manifest.json` (schema_version 2) dan
*Draft Laporan Non-Reguler — Pengembangan dan Deployment Model AI untuk Decision Support*.

> **Status model: `production_ready: false`, `source: SYNTHETIC_BENCHMARK`.**
> Seluruh metrik berasal dari benchmark sintetis, bukan validasi pada mesin AMOR.
> Angka AI di web wajib dibaca sebagai alat bantu, bukan dasar tunggal keputusan.

---

## 1. Empat model

| Model | Berkas | Tipe | Fitur | Keluaran | Ambang |
|---|---|---|---:|---|---|
| Yield | `yield_predictor.onnx` | regresi | 10 | referensi hasil minyak **sehat**, satuan **L/kg** massa input | — |
| Quality | `quality_predictor.onnx` | regresi | 10 | **skor performa** output sesi, skala **0–100** | — |
| Feeder | `feeder_policy_v21.onnx` | klasifikasi | 9 | probabilitas rekomendasi menambah bahan baku | **0,41** |
| Monthly Health | `monthly_health.onnx` | klasifikasi | 6 | probabilitas risiko kesehatan mesin | 0,5 |

SHA-256 keempat berkas diverifikasi identik dengan manifest saat dipasang.

**Bentuk keluaran ONNX.** Model regresi mengeluarkan satu tensor `variable`. Model klasifikasi
mengeluarkan `label` **dan** `probabilities`; yang dipakai adalah kolom ke-2 `probabilities`
(probabilitas kelas positif). Kode v1 yang membaca tensor pertama akan salah mengambil `label`.

**Tanpa fallback numerik.** Koefisien linear fallback v1 tidak lagi sahih pada kontrak v2, jadi
sudah dihapus. Bila ONNX Runtime atau berkas model tidak tersedia, prediksi bernilai `null` dan
web menampilkannya sebagai kosong — bukan angka tebakan.

---

## 2. Perubahan arti dibanding kontrak v1

| Hal | v1 | v2 |
|---|---|---|
| Keluaran Yield | persen yield | **L/kg** referensi sehat; estimasi liter = L/kg × massa input |
| Fitur Yield | …`progress`, `projected_recovery`, `running_flag` | …`progress`, **`waste_ratio`**, **`pyro_trend_norm`** |
| Model Quality | tidak ada | **baru**, butuh riwayat sesi selesai |
| Ambang Feeder | 0,62 (env) | **0,41** (manifest, `validation-only macro-F2`) |
| Peran Feeder | dapat menggerakkan aktuator (AUTO) | **decision support**; AUTO terkunci |

Kolom lama `Prediction.predictedYield` (persen) **dipertahankan** agar baris lama tidak salah
tafsir. Nilai v2 disimpan di kolom baru melalui migrasi
`20261201210000_ai_v2_quality_and_yield_reference`:

| Kolom | Arti |
|---|---|
| `yieldRefLPerKg` | referensi hasil sehat (L/kg) |
| `expectedOilL` | estimasi liter = `yieldRefLPerKg` × massa input |
| `qualityScore` | skor performa 0–100 |
| `aiContract` | nama kontrak model yang menghasilkan baris itu; `null` = baris v1 |

---

## 3. Fitur: yang pasti vs yang diturunkan

### 3a. Berasal dari manifest/laporan (pasti)

- **Urutan dan jumlah fitur** tiap model — persis `models.*.features` di manifest.
- `input_mass_norm` = massa input ÷ **20 kg** (laporan: "dinormalisasi terhadap skala 20 kg").
- `history_count_norm` = jumlah batch historis ÷ **20**, dibatasi maksimum 1 (laporan eksplisit).
- **Volume acuan** sesi = keluaran model Yield (L/kg) × massa input (laporan: "nilai referensi
  tersebut dapat dikalikan dengan massa input untuk memperoleh estimasi liter").
- **Skor performa** Pᵢ = 100 × min(1, V_aktual / V_acuan) (keterangan Tabel 3.2).
- **Jendela riwayat lima sesi** yang sudah selesai; output aktual sesi target tidak dipakai.
- `decline_streak` dihitung dari "rentetan hasil historis yang berada di bawah ambang output acuan".
- Ambang keputusan Feeder 0,41 dan Monthly Health 0,5.

### 3b. Diturunkan di sini (perlu diverifikasi pemilik model)

Rumus asli ada di `amor_ml/features.py` / `backend_adapter/integration-example.cjs`, yang **tidak
ikut terkirim** bersama paket ONNX. Nilai di bawah dipilih agar konsisten dengan keterangan
laporan dan dengan skala kontrak v1 yang dipakai model yang sama sebelumnya.

| Fitur | Rumus yang dipakai | Dasar |
|---|---|---|
| `pyro_temp_norm` | `clamp((suhu − 300) / 200, −0,5, 1,5)` | skala kontrak v1, nama fitur tidak berubah |
| `furnace_temp_norm` | `clamp((suhu − 500) / 500, −0,5, 1,5)` | idem |
| `pyro/furnace_setpoint_quality` | 1 bila di dalam pita; turun linear sejauh jarak ÷ (2 × ½ lebar pita) | idem (`bandQuality`) |
| `pyro/furnace_target_center_norm` | `clamp((pusat pita − 400) / 100, …)` dan `(… − 800) / 200` | idem |
| `progress` | `clamp(menit berjalan / 90, 0,05, 1,5)` | idem |
| `waste_ratio` | sisa bahan baku ÷ total masuk, 0–1 | idem (sama dengan fitur feeder) |
| `pyro_trend_norm` | `clamp(tren °C/menit / 5, −2, 2)` | idem; tren dari regresi linear 60 detik terakhir |
| `last_output_ratio` | `output_ratio` batch terakhir selesai, 0–1,5 | definisi rasio dari laporan |
| `rolling_output_ratio` | rata-rata `output_ratio` pada 5 sesi terakhir | "rata-rata rasio … pada batch historis" |
| `rolling_output_cv` | simpangan baku ÷ rata-rata `output_ratio` (populasi), 0–1 | arti baku koefisien variasi |
| `decline_streak_norm` | jumlah sesi terbaru berurutan dengan `output_ratio` < 1, ÷ 5, maks 1 | ambang "di bawah acuan" = rasio < 1 |

**Satuan minyak.** Database menyimpan minyak dalam **kilogram**, sedangkan acuan model dalam
**liter**. Jembatannya satu konstanta: `AI_OIL_L_PER_KG` (bawaan **1,0** = 1 kg dianggap 1 liter).
Konstanta ini **wajib dikalibrasi** dengan pengukuran nyata; sebelum itu, `output_ratio` dan karena
itu skor Quality mengandung galat sistematis. Tidak ada asumsi densitas lain di tempat lain.

**Temuan saat pemasangan (perlu ditindaklanjuti).** Dengan `AI_OIL_L_PER_KG = 1,0` dan data sesi
yang ada sekarang, `output_ratio` tiap sesi keluar **di atas 1** (mis. 9,7 kg minyak terhadap acuan
8,46 L → 1,15). Model Quality dilatih pada label `100 × min(1, V_aktual/V_acuan)`, sehingga rasio di
atas 1 berada **di luar rentang data latihnya** dan skor yang keluar jadi tidak stabil (pada data
contoh: 54 poin untuk sesi lampau, 100 poin untuk sesi berjalan). Selama konstanta satuan belum
dikalibrasi, **skor performa belum layak dipakai untuk menilai produksi** — perlakukan sebagai
indikator kasar saja.

### 3c. Yang perlu dikonfirmasi pemilik model

1. Rumus pasti kelima fitur riwayat Quality (`rolling_*`, `decline_streak_norm`, dan ambangnya).
2. Nilai `AI_OIL_L_PER_KG` yang benar untuk minyak AMOR.
3. Apakah `history_count_norm` menghitung **seluruh** batch historis (yang dipakai di sini) atau
   hanya yang masuk jendela lima sesi.
4. Berkas `examples/python_js_parity_fixture.json` untuk membuktikan hasil Node sama dengan sklearn
   (laporan menyebut Quality 81,9330 pada fixture tersebut).

---

## 4. Feeder: decision support, bukan aktuator

Laporan menyatakan keluaran model feeder "menjadi dasar pemeriksaan operator dan **tidak digunakan
untuk mengendalikan aktuator feeder secara otomatis**", dan "sistem tidak memiliki mekanisme
pemberian perintah aktuator secara langsung".

Karena itu mode **AUTO dikunci**: tombolnya tetap tampil di halaman Kontrol, tetapi permintaan
mengaktifkannya ditolak dengan **HTTP 423** dan alasannya. Membukanya butuh keputusan sadar tim
setelah validasi lapangan, lewat `AI_FEEDER_ALLOW_AUTO=true`. Bila `AI_FEEDER_MODE=auto` diset di
`.env`, backend otomatis menurunkannya ke `observe` dan mencatat peringatan.

Empat tingkat rekomendasi (laporan menyebut MONITOR, REVIEW, PRIORITY_REVIEW, INHIBITED) dihitung
dari probabilitas model **ditambah** aturan operasional yang sudah ada:

| Tingkat | Kapan muncul |
|---|---|
| `INHIBITED` | interlock keselamatan aktif, gas terdeteksi, mesin tidak running, setpoint di luar envelope model, atau model/data tidak tersedia |
| `PRIORITY_REVIEW` | probabilitas ≥ 0,41, proyeksi MPC membaik, cooldown selesai, tidak ada override manual |
| `REVIEW` | lolos ambang tetapi MPC memilih hold, atau mendekati ambang (dalam `AI_FEEDER_REVIEW_MARGIN`, bawaan 0,08), atau tertahan cooldown/override |
| `MONITOR` | tidak ada indikasi perlu menambah bahan baku |

Interlock keselamatan, hard cutoff suhu, cooldown, dan manual override **tetap di luar model** dan
tidak bisa dikalahkan olehnya.

---

## 5. Monthly Health

Fitur dan ambang tidak berubah dari v1. Yang perlu dicatat: laporan menyebut benchmark memakai
**jendela lima sesi** sebagai pendekatan riwayat, sehingga model "belum mengevaluasi kondisi
berdasarkan satu bulan kalender secara penuh atau label kerusakan aktual". Penamaan "bulanan" di
web karena itu mengikuti agregasi backend, bukan klaim model.

Bila model tidak tersedia, status bulanan menjadi `unknown`, bukan `normal`.

---

## 6. Konfigurasi terkait

| Variabel | Bawaan | Guna |
|---|---|---|
| `AI_MODEL_DIR` | `backend/models` | lokasi berkas ONNX + manifest |
| `AI_OIL_L_PER_KG` | `1.0` | konversi kg minyak → liter untuk `output_ratio` (**kalibrasi!**) |
| `AI_FEEDER_THRESHOLD` | manifest (0,41) | override ambang feeder secara sadar |
| `AI_FEEDER_ALLOW_AUTO` | *(tidak diset)* | `true` membuka mode AUTO setelah validasi lapangan |
| `AI_FEEDER_REVIEW_MARGIN` | `0.08` | jarak di bawah ambang yang masih berstatus REVIEW |

Setelah mengganti berkas model: jalankan ulang backend (session ONNX dimuat sekali per proses),
lalu periksa halaman **Status Sistem** — keempat model harus `Dimuat` dan kontraknya tampil.
