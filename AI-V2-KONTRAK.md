# Kontrak AI v2 — AMOR

Dokumen ini mencatat **apa yang dipakai backend** dari paket model `AMOR_ONNX_v2`, mana yang
berasal langsung dari manifest/laporan, dan mana yang masih perlu dikonfirmasi pemilik model.
Sumber acuan: `backend/models/model_manifest.json` (schema_version 2) dan *Draft Laporan
Non-Reguler — Pengembangan dan Deployment Model AI untuk Decision Support*.

> **Status model: `production_ready: false`, `source: SYNTHETIC_BENCHMARK`.**
> Seluruh metrik berasal dari benchmark sintetis, bukan validasi pada mesin AMOR.
> Karena itu hasilnya memang belum optimal; angka AI di web wajib dibaca sebagai alat bantu.
> Penggantian dengan model yang dilatih dari data nyata diotomatiskan — lihat
> [TRAINING-AUTOMATION.md](TRAINING-AUTOMATION.md).

---

## 1. Empat model

| Model | Berkas | Tipe | Fitur | Keluaran | Ambang |
|---|---|---|---:|---|---|
| Yield | `yield_predictor.onnx` | regresi | 10 | referensi hasil minyak **sehat**, satuan **L/kg** massa input | — |
| Quality | `quality_predictor.onnx` | regresi | 10 | **skor performa** output sesi, skala **0–100** | — |
| Feeder | `feeder_policy_v21.onnx` | klasifikasi | 9 | probabilitas rekomendasi menambah bahan baku | **0,41** |
| Monthly Health | `monthly_health.onnx` | klasifikasi | 6 | probabilitas risiko kesehatan mesin | 0,5 |

SHA-256 keempat berkas diverifikasi identik dengan manifest saat dipasang, dan diuji ulang
oleh `tests/ai-v2.test.mjs`.

**Bentuk keluaran ONNX.** Model regresi mengeluarkan satu tensor `variable`. Model klasifikasi
mengeluarkan `label` **dan** `probabilities`; yang dipakai adalah kolom ke-2 `probabilities`.
Kode v1 yang membaca tensor pertama akan salah mengambil `label` (0/1), bukan probabilitas.

**Tanpa fallback numerik.** Koefisien linear fallback v1 tidak lagi sahih pada kontrak v2 dan
sudah dihapus. Bila ONNX Runtime atau berkas model tidak tersedia, prediksi bernilai `null` dan
web menampilkannya kosong — bukan angka tebakan.

---

## 2. Perubahan arti dibanding kontrak v1

| Hal | v1 | v2 |
|---|---|---|
| Keluaran Yield | persen yield | **L/kg** referensi sehat; estimasi liter = L/kg × massa input |
| Fitur Yield | …`progress`, `projected_recovery`, `running_flag` | …`progress`, **`waste_ratio`**, **`pyro_trend_norm`** |
| Model Quality | tidak ada | **baru**, butuh riwayat lima sesi selesai |
| Ambang Feeder | 0,62 (env) | **0,41** (manifest, `validation-only macro-F2`) |
| Peran Feeder | dapat menggerakkan aktuator (AUTO) | **decision support**; AUTO terkunci |
| Fitur Monthly Health | rata-rata satu bulan kalender | **jendela lima sesi**, sesuai distribusi pelatihan |

Kolom lama `Prediction.predictedYield` (persen) **dipertahankan** agar baris lama tidak salah
tafsir. Nilai v2 memakai kolom baru:

| Kolom | Arti | Migrasi |
|---|---|---|
| `yieldRefLPerKg` | referensi hasil sehat (L/kg) | `20261201210000_ai_v2_quality_and_yield_reference` |
| `expectedOilL` | **acuan tersimpan** = `yieldRefLPerKg` × massa input | idem |
| `qualityScore` | skor performa **prediksi model** (0–100) | idem |
| `aiContract` | kontrak model yang menghasilkan baris itu | idem |
| `outputRatio` | minyak aktual ÷ acuan tersimpan (tanpa clamp) | `20261201220000_measured_performance_score` |
| `actualPerformanceScore` | skor performa **terukur** = 100 × min(1, rasio) | idem |

---

## 3. Fitur: dari laporan vs yang masih perlu dikonfirmasi

### 3a. Mengikuti manifest/laporan secara langsung

- **Urutan dan jumlah fitur** tiap model — persis `models.*.features` di manifest, diuji otomatis.
- `input_mass_norm` = massa input ÷ **20 kg** (laporan Tabel 2.1).
- `history_count_norm` = jumlah batch historis ÷ **20**, maksimum 1 (laporan Tabel 2.2).
- **Volume acuan** sesi = keluaran model Yield (L/kg) × massa input, lalu **disimpan** dan dipakai
  apa adanya oleh fitur riwayat (laporan: "aktual ÷ referensi yang **tersimpan**", dan Saran butir 2
  "referensi output minyak yang dapat diaudit").
- **Skor performa** = 100 × min(1, V_aktual/V_acuan) (keterangan Tabel 3.2). Dihitung dan disimpan
  sebagai `actualPerformanceScore`, terpisah dari prediksi model.
- `rolling_output_ratio` / `rolling_output_cv` = rata-rata dan koefisien variasi rasio pada
  **lima batch terdahulu** (Tabel 2.2).
- `decline_streak_norm` memakai ambang **0,85** — laporan menyebutnya "contoh awal yang perlu
  dikonfirmasi, bukan batas diagnosis". Dapat disetel lewat `AI_DECLINE_RATIO_THRESHOLD`.
- **Jendela lima sesi** untuk fitur Monthly Health (Tabel 2.4: "Pada benchmark, ringkasan dihitung
  dari lima sesi sebelumnya"). `yield_quality` = rata-rata rasio aktual/acuan, bukan persen yield.
- Fitur riwayat hanya dihitung dari batch yang **selesai sebelum** sesi target (mencegah kebocoran).
- Ambang keputusan Feeder 0,41 dan Monthly Health 0,5.

### 3b. Skala yang diwarisi dari kontrak v1

Laporan menyebut fitur-fitur ini "dinormalisasi" tanpa memberi rumusnya. Nilai di bawah adalah
skala yang sudah dipakai kontrak v1 oleh model yang sama, jadi dipertahankan agar konsisten:

| Fitur | Rumus | Catatan |
|---|---|---|
| `pyro_temp_norm` | `clamp((suhu − 300) / 200, −0,5, 1,5)` | skala v1 |
| `furnace_temp_norm` | `clamp((suhu − 500) / 500, −0,5, 1,5)` | skala v1 |
| `pyro/furnace_setpoint_quality` | 1 di dalam pita; turun linear sejauh jarak ÷ (2 × ½ lebar pita) | `bandQuality()` |
| `pyro/furnace_target_center_norm` | `(pusat pita − 400) / 100` dan `(pusat pita − 800) / 200` | skala v1 |
| `progress` | `clamp(menit berjalan / 90, 0,05, 1,5)` | skala v1 |
| `pyro/furnace_trend_norm` | tren °C/menit ÷ 5 (pirolisis) dan ÷ 10 (tungku) | regresi linear 60 detik terakhir |
| `pyro/furnace_headroom_low_norm` | `(suhu − batas bawah pita) ÷ ½ lebar pita` | laporan menyebut "batas operasi/SOP"; di sini memakai pita setpoint operator |

### 3c. Status tiap celah data

| Celah | Status | Keterangan |
|---|---|---|
| `waste_ratio` dari komposisi operator | **Tersedia** | Dibaca dari node Firebase `monitoring/komposisi_bahan` (juga `komposisi_plastik`/`waste_ratio`, 0–1 atau 0–100%), atau diisi operator di halaman **Kontrol → Komposisi bahan baku**. Nilainya ikut disimpan di `ProductionLog.komposisiBahan` dan asalnya dilaporkan di `context.waste_ratio_source`. |
| `pyro_trend_norm` per sesi | **Tersedia** | Rata-rata tren selama sesi disimpan di `ProductionLog.pyroTrendCPerMin`. |
| Satuan minyak (kg vs liter) | **Terselesaikan secara struktural** | Lihat di bawah. |
| Acuan output yang dapat diaudit | **Tersedia** | Tabel `OutputReference`, diisi admin di **Training Model → Acuan output minyak**. |
| Label Monthly Health | **Tersedia** | Tabel `MachineFault`, diisi dari halaman **Riwayat Gangguan**. |
| Berkas parity pemilik model | **Masih kurang** | `backend_adapter/integration-example.cjs` dan `examples/python_js_parity_fixture.json` tidak ikut terkirim, sehingga kesetaraan hasil Node terhadap sklearn belum dapat dibuktikan ulang di sini. Sebagai pengganti sementara, kontrak fitur dan satuan keluaran dikunci oleh `tests/ai-v2.test.mjs`. |

#### Satuan minyak: kenapa tidak lagi butuh kalibrasi densitas

Backend tidak lagi menebak konversi. **Basis pengukuran dibaca dari manifest model**
(`models.yield.output_unit`) lewat `measurementBasis()`:

| Basis | Kapan | Faktor |
|---|---|---|
| `mass_kg_per_kg` | model dilatih dari data AMOR (`ai/train.py` menulis basis ini) | **1 — eksak**, rasio hasil/acuan bebas satuan |
| `volume_l_per_kg` | model benchmark sintetis yang terpasang sekarang | `AI_OIL_L_PER_KG`; bila belum diset, 1 dipakai dan ditandai **belum dikalibrasi** |

Karena dataset pelatihan memakai **kg minyak per kg input** — satuan yang benar-benar diukur
timbangan AMOR — kebutuhan kalibrasi densitas hilang begitu model dilatih ulang dari data nyata.
Selama model sintetis masih terpasang, Status Sistem menampilkan "belum dikalibrasi" dan skor
**prediksi** Quality memang masih kasar (sekitar 54 poin mendatar untuk semua sesi, karena rasio
> 1 berada di luar rentang data latihnya).

**Yang dipakai untuk menilai produksi sekarang adalah skor TERUKUR**
(`actualPerformanceScore`), dihitung langsung dari rumus laporan terhadap acuan yang dipakai sesi,
jadi tidak terpengaruh masalah di atas.

#### Urutan sumber acuan output

Rasio hasil/acuan memakai acuan pertama yang tersedia:

1. `ProductionLog.referenceOilL` — acuan yang dipakai & dibekukan saat sesi ditutup (dapat diaudit ulang);
2. `OutputReference` yang **berlaku pada waktu sesi** — acuan yang ditetapkan tim;
3. `Prediction.expectedOilL` — acuan model yang tersimpan;
4. model yield dihitung ulang — hanya untuk sesi lama.

Penetapan acuan baru **tidak mengubah penilaian sesi lampau**, karena acuan dipilih berdasarkan
tanggal berlaku dan dibekukan per sesi.

---

## 4. Feeder: decision support, bukan aktuator

Laporan menyatakan keluaran model feeder "menjadi dasar pemeriksaan operator dan **tidak digunakan
untuk mengendalikan aktuator feeder secara otomatis**", dan "sistem tidak memiliki mekanisme
pemberian perintah aktuator secara langsung".

Karena itu mode **AUTO dikunci dua lapis**, dan permintaan mengaktifkannya ditolak dengan
**HTTP 423** selama salah satu belum terpenuhi:

1. **Izin operasional** — `AI_FEEDER_ALLOW_AUTO=true`, keputusan sadar tim.
2. **Bukti validasi tercatat** — kontrak model aktif punya persetujuan `field` **dan** `safety`
   di tabel `ModelValidation` (diisi di **Training Model → Validasi model**). Persetujuan terikat
   pada kontrak model, sehingga mengganti model berarti validasinya perlu diulang, dan dapat
   dicabut dengan mencatat persetujuan baru berstatus tidak disetujui.

`AI_FEEDER_MODE=auto` di `.env` **tidak pernah** langsung mengaktifkan AUTO: backend selalu mulai
dari `observe` dan mencatat peringatan.

### Empat tingkat rekomendasi

Laporan menyebut penilaian memperhitungkan "kelengkapan dan keterkinian data sensor, status
operasi, alarm gas, emergency stop, interlock, ketersediaan bahan baku, jeda antaraktivitas feeder
(cooldown), serta batas suhu sesuai SOP". Kedelapan hal itu dievaluasi sebagai pemeriksaan bernama
dan ikut dikirim ke UI (`recommendation_checks`):

| Pemeriksaan | Jadi `blocking` bila |
|---|---|
| `data_sensor` | data tidak lengkap, atau umurnya melewati `AI_FEEDER_TELEMETRY_FRESH_MS` (bawaan 30 s) |
| `status_operasi` | mesin tidak `running` |
| `alarm_gas` | gas terdeteksi, atau sinyal gas tidak valid/tidak tersedia |
| `emergency_stop` | — **`unknown`**: sinyalnya belum terpantau backend AMOR |
| `interlock` | interlock keselamatan aktif |
| `bahan_baku` | sisa bahan baku tidak tersedia |
| `cooldown` | — **`holding`**: jeda belum selesai (menurunkan tingkat, tidak menahan total) |
| `override_manual` | — **`holding`**: override operator masih aktif |
| `batas_suhu_sop` | suhu/setpoint di luar hard limit atau envelope model |

| Tingkat | Kapan muncul |
|---|---|
| `INHIBITED` | ada pemeriksaan `blocking`, atau probabilitas model tidak tersedia |
| `PRIORITY_REVIEW` | probabilitas ≥ 0,41, proyeksi MPC membaik, tidak ada `holding` |
| `REVIEW` | lolos ambang tetapi MPC memilih hold, mendekati ambang (`AI_FEEDER_REVIEW_MARGIN`, bawaan 0,08), atau tertahan `holding` |
| `MONITOR` | tidak ada indikasi perlu menambah bahan baku |

Interlock keselamatan, hard cutoff suhu, cooldown, dan manual override **tetap di luar model**.

---

## 5. Monthly Health

Cara menghitung fitur **mengikuti cara model dilatih**, dibaca dari manifest
(`health_aggregation`):

| Nilai | Fitur dihitung dari | Kapan dipakai |
|---|---|---|
| `session_window` (bawaan) | lima sesi terakhir | model benchmark sintetis yang terpasang sekarang |
| `calendar_month` | satu bulan kalender penuh | otomatis begitu model dilatih dari dataset `monthly_health_calendar.csv` |

Dataset pelatihan mengekspor **kedua** varian, dan `ai/train.py` mengutamakan varian bulan
kalender (yang diminta laporan, Saran butir 3) begitu datanya cukup — lalu menuliskan
`health_aggregation` di manifest sehingga inferensi ikut berubah tanpa perubahan kode.

Agregasi bulanan tetap dilaporkan ke pengguna, dan respons API memuat `feature_window` berisi
agregasi yang dipakai, jumlah sesi, rata-rata rasio, CV, critical rate, serta asal acuan tiap sesi.
Bila model tidak tersedia, status bulanan menjadi `unknown`, bukan `normal`.

---

## 6. Konfigurasi terkait

| Variabel | Bawaan | Guna |
|---|---|---|
| `AI_MODEL_DIR` | `backend/models` | lokasi berkas ONNX + manifest |
| `AI_OIL_L_PER_KG` | *(tidak diset)* | konversi kg minyak → liter, **hanya** dipakai bila manifest model memakai basis volume |
| `AI_DECLINE_RATIO_THRESHOLD` | `0.85` | ambang "di bawah acuan" untuk decline streak |
| `AI_FEEDER_THRESHOLD` | manifest (0,41) | override ambang feeder secara sadar |
| `AI_FEEDER_ALLOW_AUTO` | *(tidak diset)* | `true` memberi izin operasional AUTO; **tetap perlu** persetujuan validasi tercatat |
| `AI_DECLINE_RATIO_THRESHOLD` | `0.85` | ambang decline streak |
| `AI_HEALTH_LABEL_SEVERITIES` | `sedang,berat` | tingkat gangguan yang dihitung sebagai kejadian berisiko |
| `AI_HEALTH_FAULT_LOOKAHEAD_DAYS` | `14` | rentang hari setelah jendela riwayat yang dicek saat melabeli |
| `AI_HEALTH_MIN_FAULTS` | `5` | jumlah gangguan berisiko minimum sebelum label dianggap layak |
| `AI_FEEDER_REVIEW_MARGIN` | `0.08` | jarak di bawah ambang yang masih berstatus REVIEW |
| `AI_FEEDER_TELEMETRY_FRESH_MS` | `30000` | umur telemetri maksimum agar rekomendasi dianggap memakai data terkini |

Setelah mengganti berkas model: jalankan ulang backend atau pakai promosi training automation
(yang memuat ulang sesi ONNX sendiri), lalu periksa halaman **Status Sistem** — keempat model
harus `Dimuat` dan kontraknya tampil.
