# Kesiapan VPS AMOR — 4 November 2026

**Kesimpulan: lingkungan VPS sesuai untuk memasang rilis ini dengan prosedur deployment yang disiapkan.**
Tidak ditemukan kebutuhan upgrade Node/OS atau perubahan reverse proxy untuk fitur koneksi, log dan CSV.
Rilis baru belum dipasang. Backup, instalasi dependency rilis, migrasi tabel log, pergantian aset/kode dan
verifikasi setelah restart tetap merupakan pekerjaan tim deployment.

Pemeriksaan dilakukan sekitar **13.05–13.16 WIB**, setelah pengguna mengizinkan akses read-only.
Tidak ada instalasi, build server, git fetch/pull/checkout, seed, migrasi, perubahan konfigurasi, restart,
atau perintah kontrol perangkat pada VPS. Script pemeriksaan dikirim melalui stdin SSH dan tidak disimpan di VPS.
SQLite dibuka dengan `mode=ro` dan `PRAGMA query_only=ON`; hanya metadata, hitungan dan integrity check dibaca.
Rahasia hanya diperiksa keberadaan/kelayakannya, tanpa dicetak atau disalin ke Git.

## Bukti kompatibilitas

| Komponen | Hasil |
|---|---|
| OS/arsitektur | AlmaLinux 8.10, x86_64, glibc 2.28 |
| Runtime layanan | Node 22.23.1, `/usr/bin/node-22`; npm 10.9.8 |
| Layanan | `amor-backend`, active/running, user/group `amor`, WorkingDirectory `/var/www/amor/backend`; PID dan jumlah restart tidak berubah di dua pemeriksaan |
| Checkout aktif | Branch `main`, commit `7116ac9a7e6e04309bb68befd805bf6bb0852189`; file tracked bersih |
| Resource saat diperiksa | Disk kosong sekitar 29 GB; RAM tersedia sekitar 1,5 GB dari total 2,2 GB; bukan uji beban/build server |
| Prisma | CLI dan client 5.22.0, sama dengan lockfile rilis |
| Database | `/var/lib/amor/amor.db`, SQLite, pemeriksaan `quick_check` menghasilkan `ok`; tidak ditemukan sidecar WAL/SHM saat diperiksa |
| Schema sebelum rilis | Kolom dan indeks delapan tabel aplikasi cocok dengan database referensi yang dibuat lokal dari migrasi; tidak ditemukan perbedaan |
| Riwayat migrasi | Empat migrasi lama selesai, tidak di-rollback; checksum cocok dengan SQL rilis setelah normalisasi CRLF/LF |
| Migrasi baru | `20261104090000_system_connection_logs` belum ada dan memang perlu diterapkan saat deployment |
| ONNX | Paket terpasang 1.27.0, sama dengan versi yang dipertahankan rilis; library CPU dan binding tidak memiliki dependency hilang menurut `ldd` |
| Model AI | SHA-256 ketiga model identik dengan file lokal; ketiganya berhasil dimuat dan menjalankan inferensi CPU dengan hasil finite |
| Environment | NODE_ENV production, origin HTTPS benar, port 4000, URL DB absolut; JWT terisi, bukan contoh dan panjang minimal 32 karakter |
| Firebase | Service account JSON valid, file mode 0600 milik user layanan; endpoint RTDB dapat dicapai melalui DNS/TCP/TLS 1.3 |
| Nginx | Root `/var/www/amor/frontend/dist`, fallback SPA, proxy `/api/` ke 127.0.0.1:4000, proxy `/socket.io/` dengan HTTP/1.1 dan header Upgrade/Connection tersedia |
| HTTPS | Landing dan health API memberi HTTP 200; sertifikat amor.co.id valid saat diperiksa, kedaluwarsa 16 Januari 2027 |
| Health backend | Endpoint lokal dan publik `/api/health-check` memberi HTTP 200 dengan `ok=true` |

Probe ONNX adalah proses sementara yang hanya mengimpor dependency terpasang, membaca model dan melakukan
inferensi dalam memori dengan provider CPU serta satu thread. Tidak mengimpor aplikasi, tidak mengakses
DB/Firebase, tidak menulis model/profiling, dan tidak mengirim keputusan ke mesin. Hasil ini membuktikan
library/model terpasang dapat berjalan di Linux tersebut; tidak membuktikan keadaan internal proses backend lama.

## Pengujian tambahan pada versi Node VPS

Node **22.23.1** diunduh dari distribusi resmi ke folder `.smoke` **lokal**, arsip diverifikasi dengan
SHA-256 dari SHASUMS256 resmi. Runtime komputer/VPS tidak diganti dan dependency proyek tidak berubah.

- 17/17 tes unit/configuration/migrasi lulus menggunakan Node 22.23.1.
- Build frontend dan 16/16 smoke browser lokal lulus menggunakan Node yang sama.
- Pemeriksaan ketahanan log setelah restart backend uji lokal lulus.
- Semua skenario tersebut memakai database terisolasi, localhost dan simulator; template smoke deployment tidak dijalankan.

## Penyesuaian panduan berdasarkan VPS nyata

1. **Pertahankan Node 22.23.1.** Rilis ini tidak memerlukan upgrade ke Node 24.
2. **Bawa environment aktif ke checkout rilis baru secara aman.** DB dan service account sudah berada di luar
   checkout, tetapi `.env` aktif masih `/var/www/amor/backend/.env` dengan izin 0600. Checkout baru tidak
   memperoleh file ini melalui Git. Jangan menimpanya dengan `.env.example` atau mengganti JWT produksi.
3. **Backup sebelum migrasi.** CLI `sqlite3` tidak ditemukan. Panduan menyertakan alternatif backup offline
   menggunakan Python setelah seluruh writer dihentikan, dengan penolakan journal/WAL dan verifikasi integritas.
   Contoh tersebut diuji pada database fixture lokal: hasil identik, target lama/journal ditolak, source tidak berubah.
   Prosedur backup itu belum dijalankan di VPS.
4. **Gunakan CPU ONNX.** Kode memilih `executionProviders: ['cpu']`. Library provider GPU opsional mempunyai
   dependency CUDA/TensorRT yang tidak tersedia; itu tidak menghalangi CPU. Gunakan
   `ONNXRUNTIME_NODE_INSTALL=skip npm ci --include=dev` untuk melewati unduhan provider GPU tambahan.
5. **Terapkan migrasi tabel log saat pemasangan.** Schema lama cocok; jangan menghapus/mengubah migrasi lama
   atau menjalankan reset. Perbedaan checksum mentah dua file Windows berasal dari CRLF, bukan perbedaan SQL.
6. **Verifikasi rilis setelah pergantian.** Pastikan log startup tersimpan, popup operator/realtime bekerja,
   serta CSV sesuai data historis. Pertahankan mode feeder `observe` yang ditemukan saat audit.

Panduan lengkap: [DEPLOYMENT.md](DEPLOYMENT.md). Temuan dependency yang masih perlu ditinjau tetap tercatat
di [AUDIT.md](AUDIT.md); audit VPS ini tidak menghapus atau menyelesaikan advisory tersebut.

## Batas kesimpulan

- Tidak menjalankan instalasi dependency/build kode baru di VPS. Hasil instalasi bersih Linux rilis baru
  dan operasi sesudah restart harus diverifikasi oleh tim deployment.
- Tidak login dashboard atau memanggil endpoint aplikasi yang dapat menulis data turunan.
  Pemeriksaan Firebase sebatas konfigurasi kredensial dan keterjangkauan TLS, bukan pembuktian telemetri/perangkat terkini.
- Tidak mengubah database atau menguji backup/restore di produksi. Backup nyata tetap prasyarat deployment.
- Tidak melakukan uji beban, penetration test atau uji keselamatan perangkat.

Dasar tambahan: [distribusi Node 22.23.1](https://nodejs.org/dist/v22.23.1/),
[dokumentasi ONNX Runtime Node](https://onnxruntime.ai/docs/get-started/with-javascript/node.html),
serta installer paket ONNX 1.27.0 dan konfigurasi CPU di source yang diaudit.
Laporan teknis tersaring disimpan hanya di `.smoke/vps-readiness-20261104.json` lokal dan diabaikan Git.
