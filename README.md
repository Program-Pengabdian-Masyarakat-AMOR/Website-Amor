# AMOR

Website publik dan dashboard mesin pirolisis. Frontend berada di `frontend/`, backend di `backend/`.
Panduan masing-masing aplikasi tersedia di README folder tersebut.

## Model AI v2

Backend memakai **empat** model ONNX dari paket `AMOR_ONNX_v2` (`backend/models/`):
Yield (acuan hasil **L/kg**), Quality (**skor performa 0–100**), Feeder (rekomendasi, ambang 0,41),
dan Monthly Health. Kontraknya *breaking* dibanding v1 — arti keluaran Yield berubah dari persen
menjadi L/kg, dan model Feeder kini **decision support** sehingga mode AUTO dikunci.

Rincian kontrak, skala fitur, celah data yang masih terbuka, dan tingkat rekomendasi
MONITOR/REVIEW/PRIORITY_REVIEW/INHIBITED ada di [AI-V2-KONTRAK.md](AI-V2-KONTRAK.md).

Model ini masih dilatih dari benchmark sintetis. Penggantinya dari data produksi nyata disiapkan
oleh **training automation**: ekspor dataset dengan kontrak fitur yang sama, gerbang kesiapan data,
pelatihan lewat `ai/train.py`, validasi artifact, dan promosi bergerbang dengan backup —
lihat [TRAINING-AUTOMATION.md](TRAINING-AUTOMATION.md) dan halaman admin **Training Model**.

```sh
npm --prefix backend run training:status    # kesiapan data latih
npm --prefix backend run training:run       # satu siklus training automation
```

### Data tata kelola produksi

Butir **Saran** pada laporan kini punya tempat penyimpanan dan antarmukanya:

| Data | Diisi dari | Dipakai untuk |
|---|---|---|
| Komposisi bahan baku per sesi | Firebase `monitoring/komposisi_bahan`, atau **Kontrol** (operator) | fitur `waste_ratio` |
| Acuan output yang dapat diaudit | **Training Model → Acuan output** (admin) | menilai performa sesi, berlaku per tanggal dan dibekukan per sesi |
| Riwayat gangguan mesin | **Riwayat Gangguan** (operator mencatat, admin meninjau) | label model Monthly Health |
| Validasi lapangan & commissioning | **Training Model → Validasi model** (admin) | gerbang sebelum mode AUTO feeder boleh dibuka |

Satuan hasil minyak tidak lagi ditebak: basis pengukuran dibaca dari manifest model, dan model
hasil latih dari data AMOR memakai basis massa (kg minyak per kg input) sehingga tidak butuh
kalibrasi densitas.

Perubahan ini menyertakan migrasi `20261201210000_ai_v2_quality_and_yield_reference`,
`20261201220000_measured_performance_score`, `20261201230000_training_automation`, dan
`20261201240000_production_readiness`.

## Panduan pemakaian

Panduan operasional untuk pengguna akhir (tanpa istilah teknis) ada di [panduan/](panduan/README.md):
[Admin](panduan/admin.md) · [Operator](panduan/operator.md) · [Management](panduan/manajemen.md).
Dokumen di bawah ini ditujukan untuk pengembang dan pengelola server.

## Pemeriksaan lokal

Butuh Node.js 20.6+ dan Google Chrome. Instal dependency di root, `frontend/`, dan `backend/` menggunakan `npm ci`.
Di Windows PowerShell yang membatasi skrip, gunakan `npm.cmd`.

```sh
npm test
npm --prefix frontend run lint
npm run test:smoke
```

- `npm test`: transisi koneksi cepat, timeout DB, antrean log, format CSV, validasi tanggal WIB,
  guard konfigurasi deployment tanpa request ke deployment, dan upgrade database lama secara terisolasi.
- `npm run test:smoke`: membuat database SQLite baru di `.smoke/run-*`, menjalankan seluruh migrasi,
  mengisi fixture khusus pengujian, membangun frontend, lalu menjalankan backend dan browser pada port localhost yang tersedia.
- Firebase asli dinonaktifkan pada proses uji. Akun/database development dan produksi tidak dipakai.
  Permintaan browser ke host eksternal diblokir. URL target smoke test wajib localhost.
- Cakupan: login/logout dan seluruh halaman tiga role (termasuk Training Model dan Riwayat Gangguan),
  proteksi API/route, indikator dan popup koneksi, log admin/filter/pagination, WebSocket beserta
  pembatasan role, CRUD anggota/penjualan, konten publik, kontrol pada simulator, tampilan ponsel,
  serta unduhan nyata seluruh jenis CSV beserta kolom kontrak AI v2 (acuan hasil, skor prediksi &
  terukur, asal acuan, komposisi, tren suhu).
- Fixture CSV berisi **5.005 catatan per jenis**. Tes memeriksa semua ID, nilai, BOM/Unicode,
  kutip/newline/semicolon, batas tanggal WIB, hasil kosong/error/loading, dan perlindungan formula spreadsheet.
- Sesudah tes browser, backend dimulai ulang untuk membuktikan riwayat koneksi tetap tersimpan.
- Build uji memakai `/api` dan Socket.IO pada origin browser yang sama, melalui proxy localhost khusus tes.
  Popup diuji terlihat (opacity), muat di layar HP, dan hilang otomatis; respons filter lama juga diuji agar tidak menimpa filter terbaru.
- Laporan HTML berada di `tests/playwright-report/`; trace/screenshot dan CSV di `tests/test-results/`.
  Log proses dan database uji tetap berada di `.smoke/run-*` untuk pemeriksaan kegagalan.
  Proses lokal yang dibuat runner dihentikan setelah selesai.

Di Windows, runner otomatis memakai kembali client Prisma bila schema-nya sama dengan source,
agar engine yang sedang dipakai backend pratinjau tidak ditimpa. Ini juga berlaku pada demo/double-click.
Opsi eksplisit `npm run test:smoke -- --reuse-client` memaksa pemeriksaan kecocokan ini dan menolak
client yang belum tersedia/berbeda. Jika schema berubah dan engine terkunci, hentikan backend lokal,
jalankan `npm --prefix backend run prisma:generate`, lalu nyalakan kembali. Database smoke tetap terpisah.

Chrome adalah browser default. Browser Playwright lain yang sudah terpasang dapat dipilih melalui
`SMOKE_BROWSER_CHANNEL` (misalnya `chromium`). Menjalankan smoke test membangun ulang `frontend/dist`
dengan konfigurasi same-origin khusus tes; buat build rilis terpisah sesuai panduan deployment.

## Demo smoke test untuk sidang

Jalankan dari root proyek:

```sh
npm run test:smoke:demo
```

Di Windows, kamu juga bisa klik dua kali **`demo-smoke.cmd`**. Terminal tetap terbuka setelah selesai
agar hasil akhirnya bisa dijelaskan kepada penguji. Dependency dan Google Chrome harus sudah terpasang.

- Chrome tampil di layar. Skenario dijalankan satu per satu dengan gerakan yang diperlambat.
- Banner di sudut browser menunjukkan nomor skenario, pemeriksaan yang sedang berlangsung, dan status lulus/gagal.
  Banner ini hanya ada pada browser pengujian; tampilan aplikasi biasa tidak berubah.
- Demo memperlihatkan login ketiga role, halaman dashboard, unduhan CSV, notifikasi koneksi,
  log admin, tambah/ubah/hapus data uji, perubahan statistik publik, dan tampilan ponsel.
- Pemeriksaan WebSocket dan API kontrol juga ditampilkan dengan penjelasan pada halaman terkait.
  Kegagalan koneksi dan server disimulasikan secara sengaja untuk menguji peringatan/error state.
- Setiap skenario menggunakan konteks browser terpisah. Tab berganti saat skenario berikutnya dimulai
  agar sesi, mock error, dan data browser skenario sebelumnya tidak tercampur.
- Di akhir pengujian browser, halaman ringkasan menampilkan hasil assertion maksimal 12 detik (boleh ditutup lebih awal),
  lalu runner memeriksa ketahanan log setelah restart backend. Tunggu pesan **PASS** dan keluarnya proses
  dengan kode 0 di terminal untuk hasil keseluruhan.
- Laporan demo disimpan terpisah di `tests/playwright-report-demo/index.html`.
  Screenshot ringkasan ada di `tests/test-results-demo/demo-summary.png`.
- Semua pengujian tetap memakai localhost, database uji baru, dan simulator Firebase. Tidak mengakses VPS.

Kecepatan dapat disesuaikan di PowerShell sebelum menjalankan demo (nilai dalam milidetik):

```powershell
$env:SMOKE_DEMO_SLOW_MS = '350'    # Jeda tiap aksi browser, 0–1500
$env:SMOKE_DEMO_PAUSE_MS = '900'   # Jeda penjelasan tiap tahap, 0–5000
$env:SMOKE_DEMO_HOLD_MS = '12000'  # Lama ringkasan akhir, 0–60000
npm.cmd run test:smoke:demo
```

Mode cepat tanpa jendela browser tetap tersedia melalui `npm run test:smoke`.

## Rancangan smoke test deployment

Panduan pemasangan rilis, migrasi, backup, verifikasi dan rollback untuk pengelola server tersedia
di [DEPLOYMENT.md](DEPLOYMENT.md). Hasil audit dan batas verifikasi ada di [AUDIT.md](AUDIT.md).
Kecocokan lingkungan VPS yang diperiksa read-only tersedia di [VPS_READINESS.md](VPS_READINESS.md).

Rancangan pengujian deployment tersedia di [tests/deployment/PLAN.md](tests/deployment/PLAN.md),
termasuk matriks otomatis/manual, konfigurasi contoh dan manifest referensi CSV.
Template deployment belum dijalankan; terpisah dari tes lokal/demo dan memerlukan aktivasi serta persetujuan target eksplisit.

## Perubahan koneksi dan CSV

- Operator melihat indikator backend, Firebase, database aplikasi, umur data sensor, dan realtime browser di setiap halaman dashboard.
  Popup muncul saat status berubah. Status simulator dinyatakan secara eksplisit.
- Tabel memakai ukuran font dan jarak sel normal di semua layar. Di HP, tabel dapat digeser
  ke kiri/kanan untuk melihat kolom yang belum terlihat.
- Backend memeriksa koneksi setiap 10 detik tanpa bergantung pada browser. Firebase juga memicu pemeriksaan saat koneksi berubah.
- Admin melihat riwayat perubahan koneksi pada Status Sistem. Log dipaginasi 25 baris dan bisa difilter per komponen.
- Log tersimpan di tabel `SystemConnectionLog`. Saat DB mati, maksimal 1.000 transisi terakhir diantrekan dalam memori
  dan dicoba simpan setelah pulih. Antrean yang belum tersimpan akan hilang jika proses berhenti saat DB masih mati.
  Setiap startup mencatat keadaan koneksi terkini. Koneksi browser individual tidak dimasukkan ke log server.
- Rekap tidak lagi dipotong ke 5.000 baris. Pratinjau tetap 100 baris; CSV memuat semua baris sesuai filter,
  termasuk ID, waktu UTC/WIB, durasi asli dalam milidetik, suhu terfilter dan setpoint yang tersedia.
  Ekspor saat ini memuat hasil dalam memori; gunakan rentang tanggal untuk dataset besar.

Perubahan ini menyertakan migrasi `20261104090000_system_connection_logs`.
Database yang menjalankan kode baru memerlukan `prisma generate` dan `prisma migrate deploy`.
Smoke runner lokal menerapkannya otomatis pada database uji terisolasi. Tidak ada skrip yang melakukan deploy atau SSH ke VPS.
Template deployment hanya disiapkan dan belum dijalankan.
