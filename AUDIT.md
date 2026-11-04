# Audit finalisasi AMOR — 4 November 2026

Audit difokuskan pada perubahan monitoring koneksi, log admin, ekspor CSV, smoke test lokal/demo,
dan persiapan rilis. Baseline Git: `7116ac9a7e6e04309bb68befd805bf6bb0852189`.
Audit awal dilakukan tanpa akses VPS. Setelah izin lanjutan pengguna, pemeriksaan VPS read-only dijalankan
dan dicatat di [VPS_READINESS.md](VPS_READINESS.md). Tidak ada deployment atau perubahan konfigurasi/data VPS.
Panduan operasional disiapkan di [DEPLOYMENT.md](DEPLOYMENT.md).

## Temuan yang diperbaiki

| Temuan | Perbaikan |
|---|---|
| Socket.IO tanpa env menggunakan localhost, sehingga build produksi dapat salah tujuan | Default mengikuti origin browser; contoh env produksi memakai `/api`, socket same-origin, mocks nonaktif |
| Event Firebase putus/pulih cepat dapat terlewat saat probe/penyimpanan DB berjalan | Event direkam segera; batch dipisahkan dari antrean baru; pemeriksaan susulan dijadwalkan |
| Probe DB macet dapat menahan pembaruan status | Timeout 5 detik dan satu probe aktif, tanpa menumpuk query driver yang belum selesai |
| Kegagalan broadcast dapat menyebabkan log tersimpan diulang | Penulisan DB dipisahkan dari broadcast, dengan uji regresi kegagalan socket |
| Hasil fetch lama dapat menimpa hasil filter baru saat reload | Hook API hanya menerima hasil request terbaru; diuji dengan respons yang sengaja ditunda |
| Popup belum dibuktikan tampil secara visual | Assertion opacity, state, auto-hide dan batas viewport HP; teks panjang dibungkus, pesan identik mengulang timer |
| Cursor log terlalu besar dapat mencapai Prisma sebagai nilai invalid | Validasi tipe, bilangan bulat positif dan batas Int Prisma |
| Ekspor terpotong 5.000 baris dan data tanggal/karakter perlu dipastikan | Semua hasil sesuai filter WIB; lookup relasi bertahap; unduhan dan seluruh ID/nilai diverifikasi untuk tiga jenis |
| Runner lokal berpotensi menutup log stdout/stderr bersama sebelum proses selesai | File descriptor log digunakan bersama dengan lifecycle eksplisit; pemeriksaan restart memakai timeout dan retry |
| Demo dapat menutup popup dengan bannernya atau gagal karena DLL Prisma terkunci preview manual Windows | Banner dipindah ke atas; posisi popup dibandingkan dengan banner; client yang sesuai schema otomatis dipakai kembali di Windows |
| Deployment belum mempunyai serah terima operasional | Panduan build, environment, backup SQLite, migrasi, verifikasi dan rollback; template deployment tetap dinonaktifkan |
| File rahasia/data lokal perlu terlindungi pada clone baru | `.gitignore` root melindungi env, service account, key, DB, artefak dan laporan tes; hanya contoh env masuk Git |

Tabel tetap memakai ukuran normal dan scroll horizontal di HP sesuai keputusan terakhir pengguna.
Komponen tabel dan CSS tabel semula dipertahankan.

## Verifikasi lokal

Lingkungan: Windows, Node.js 24.15.0, npm 11.12.1, Prisma 5.22.0, Google Chrome.

| Pemeriksaan | Hasil |
|---|---|
| `npm test` | 17/17 lulus: 16 unit/configuration checks dan satu uji upgrade DB |
| `npm --prefix frontend run lint` | Lulus, tanpa warning |
| `npm run test:smoke -- --reuse-client` | 16/16 skenario browser lulus; pemeriksaan restart backend lulus |
| `npm run test:smoke:demo` tanpa flag tambahan | 16/16 lulus di Chrome terlihat dengan slowMo 350 ms, jeda 900 ms, ringkasan 12 detik; restart backend lulus |
| `npm ci --dry-run --ignore-scripts` di root/frontend/backend | Lulus; manifest dan lockfile konsisten |
| Build Vite dalam smoke runner | Lulus; memakai API/socket same-origin melalui proxy localhost khusus tes |
| Build `production` ke `frontend/dist-release` | Lulus; bundle tidak mengandung fallback backend localhost:4000 |
| Migrasi database baru | Lima migrasi diterapkan pada SQLite uji baru |
| Upgrade database lama | Empat migrasi baseline, data anggota/penjualan dimasukkan, migrasi log diterapkan dua kali; data lama utuh dan tabel baru bisa ditulis |
| Guard template deployment | Diuji sebagai konfigurasi lokal pada domain `.invalid`; suite deployment tidak dimuat dan tidak ada request deployment |

Skenario browser mencakup login/logout tiga role, seluruh halaman/menu, proteksi akses,
popup putus/pulih dan data kedaluwarsa, error state, pagination/filter log, respons lama,
WebSocket asli dan pembatasan role, CRUD data uji, konten publik, kontrol simulator, dan tampilan HP.
CSV benar-benar diunduh dan diparsing: 5.005 baris **per jenis** production/health/feeder, semua ID/nilai,
Unicode/BOM, delimiter, kutip/newline, formula spreadsheet, periode WIB, hasil kosong/error/loading.
Database, akun dan Firebase asli tidak dipakai oleh runner lokal. Semua layanan pengujian memakai localhost.

Opsi `--reuse-client` dipakai karena preview manual Windows sedang menggunakan native engine Prisma.
Runner memverifikasi schema client sama dengan source; database pengujian tetap terpisah.
Laporan HTML dan detail run ada di `tests/playwright-report/` serta `.smoke/run-*` dan tidak ikut commit.

Satu pengulangan sempat gagal karena `ERR_CONNECTION_REFUSED` ke layanan preview localhost di tengah
tes CSV. Run ulang lengkap setelahnya lulus. Penyebab berhentinya preview pada run tersebut belum terbukti;
runner kini mencatat exit tak terduga beserta kode/signal dan lokasi log agar kegagalan serupa mudah ditelusuri.
Temuan ini dicatat sebagai ketidakstabilan lingkungan/runner yang masih perlu diamati, bukan disembunyikan oleh retry otomatis.
Setelahnya satu run headless dan dua run demo lengkap lulus; demo terakhir memakai seluruh source/lockfile final.

Screenshot popup putus pada viewport HP juga diperiksa secara visual: pesan terbaca di bagian bawah dan
tidak tertutup banner demo. Artefaknya berada di folder hasil demo yang diabaikan Git.

## Dependency dan keputusan ruang lingkup

Advisory diambil melalui registry npm pada tanggal audit. Patch kompatibel diterapkan dan lockfile diperbarui,
termasuk proxy-addr 2.0.8, body-parser 1.20.9, Engine.IO 6.6.11, busboy 3.2.4, gRPC 1.14.7,
override adm-zip 0.6.1, override qs 6.16.2, dan React Router DOM 6.30.6.
ONNX Runtime dipertahankan/pin **1.27.0** untuk membatasi perubahan runtime AI pada rilis ini.

| Audit | Hasil setelah patch |
|---|---|
| Backend `npm audit --omit=dev` | 8 moderate; 0 high/critical |
| Frontend `npm audit --omit=dev` | 2 moderate; 0 high/critical |
| Frontend `npm audit` termasuk tooling | 14 moderate + 1 high (Vite); temuan produksi di atas sudah termasuk |

Jumlah di atas adalah jumlah paket terdampak beserta rantai dependency menurut npm, bukan jumlah jalur
eksploitasi yang dibuktikan. `npm audit` tetap keluar dengan kode 1 karena temuan tersisa.
Audit ini tidak menyatakan proyek bebas kerentanan dan bukan penetration test.

- Backend: rantai Firebase Admin/Google SDK masih membawa advisory UUID. Perbaikan otomatis npm mengarah
  ke Firebase Admin 14.x, sehingga perlu pekerjaan upgrade terpisah dan uji Firebase RTDB nyata.
  Kode saat ini menggunakan RTDB; Firestore/Storage tetap terpasang sebagai dependency SDK.
- Frontend: advisory React Router yang tersisa mengarah ke upgrade mayor 7.18+. Aplikasi saat ini SPA tanpa SSR
  dan navigasi kode yang diperiksa memakai tujuan internal; ini membatasi sebagian kondisi, bukan membuktikan semua risiko hilang.
- Tooling: Vite/esbuild dan rantai lint/minimatch masih memiliki advisory. Vite tidak dipakai sebagai server produksi;
  deployment menyajikan hasil build statis melalui Nginx. Upgrade tooling mayor perlu diuji tersendiri.
- Tim rilis perlu meninjau temuan ini sebelum GO. Jangan memakai `npm audit fix --force` tanpa review perubahan mayor.

Referensi advisory: [proxy-addr](https://github.com/advisories/GHSA-jqcg-44mw-7w3h),
[React Router DOM yang telah dipatch](https://github.com/advisories/GHSA-jjmj-jmhj-qwj2),
[UUID](https://github.com/advisories/GHSA-w5hq-g745-h8pq),
[React Router backslash](https://github.com/advisories/GHSA-wrjc-x8rr-h8h6),
[Vite/launch-editor](https://github.com/advisories/GHSA-587h-7wmj-h5pm).

## Batas hasil dan pekerjaan tim deployment

- Kode dan migrasi diverifikasi di lokal. Audit VPS lanjutan membuktikan CPU ONNX/model terpasang dapat melakukan inferensi,
  schema lama cocok, serta konfigurasi Nginx/TLS sesuai. Instalasi rilis baru dan koneksi aplikasi ke Firebase/perangkat
  setelah restart tetap perlu verifikasi. Tidak ada klaim rilis baru telah dipasang di VPS.
- Template [smoke deployment](tests/deployment/PLAN.md) hanya disiapkan dan **belum dijalankan**.
- Log DB putus memakai buffer maksimal 1.000 transisi dalam memori; buffer hilang bila proses mati.
  Belum ada retensi/arsip otomatis untuk log tersimpan.
- CSV seluruh rentang masih memuat data di memori backend/browser. Data jauh lebih besar daripada fixture
  perlu pengujian kapasitas atau ekspor streaming tersendiri.
- Smoke bukan pembuktian keselamatan perangkat, kalibrasi sensor, ketepatan model AI atau uji beban.

Status serah terima: perubahan siap ditinjau dan didorong dari branch terpisah. Penerimaan deployment
memerlukan verifikasi server dan peninjauan advisory tersisa sesuai panduan deployment.

## Pemeriksaan lanjutan VPS atas izin pengguna

Lihat [VPS_READINESS.md](VPS_READINESS.md). Lingkungan Node 22.23.1, Prisma 5.22.0, schema/migrasi lama,
CPU ONNX/model terpasang, TLS dan reverse proxy cocok. 17 tes lokal dan 16 smoke browser juga lulus
menggunakan Node 22.23.1. Panduan diperbarui untuk environment aktif di checkout, backup tanpa CLI sqlite3
dan instalasi CPU ONNX tanpa download GPU. Tidak ada perubahan kode/data/layanan di VPS.
