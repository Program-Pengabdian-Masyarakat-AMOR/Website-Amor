# Panduan deployment AMOR

Dokumen serah terima untuk pengelola server. Perintah Linux di bawah adalah panduan untuk dijalankan
oleh tim deployment setelah meninjau target dan backup. **Tidak dijalankan pada VPS saat finalisasi kode ini.**
Hasil pemeriksaan lokal dan temuan dependency tersedia di [AUDIT.md](AUDIT.md).
Pemeriksaan VPS read-only tanggal 4 November 2026 tersedia di [VPS_READINESS.md](VPS_READINESS.md).

## 1. Isi rilis dan prasyarat

- Backend: pemantauan koneksi dan riwayat di tabel baru `SystemConnectionLog`.
- Frontend: indikator/popup operator, log admin, ekspor CSV lengkap dan proteksi hasil filter lama.
- Migrasi baru: `20261104090000_system_connection_logs`, hanya menambah tabel dan indeks.
  Migrasi tidak menghapus atau mengubah data bisnis. Migrasi lain yang belum terpasang tetap harus ditinjau.
- SQLite tetap digunakan pada rilis ini. Jangan mengganti provider database saat memasang rilis.
- VPS memakai Node.js **22.23.1** dan npm **10.9.8**. Pertahankan runtime ini untuk rilis tersebut;
  upgrade Node bukan prasyarat pemasangan. Pengujian lokal juga memakai Node 24.15.0.
  Minimum tooling pengujian: Node 20.6. Dependency native Prisma/ONNX perlu diinstal pada OS target.
  Jangan menyalin `node_modules` dari Windows ke Linux.
- Catat commit rilis dan commit sebelumnya. Tinjau temuan moderate yang tersisa pada dependency sebelum GO.
  Tidak ada upgrade mayor Firebase atau React Router pada rilis ini. Tooling Vite juga masih memiliki advisory high;
  gunakan hanya untuk build/pratinjau lokal dan jangan sajikan server development ke publik.

Path berikut dikonfirmasi lewat pemeriksaan read-only 4 November 2026. Cocokkan ulang bila konfigurasi
server berubah sebelum jadwal pemasangan. Layanan berjalan sebagai user/group `amor`:

| Item | Referensi |
|---|---|
| Checkout aplikasi | `/var/www/amor` |
| Layanan backend | `amor-backend` |
| Folder frontend yang disajikan | `/var/www/amor/frontend/dist` |
| Database persisten | `/var/lib/amor/amor.db` |
| Kredensial Firebase | `/var/lib/amor/serviceAccount.json` |
| Environment aktif | `/var/www/amor/backend/.env`, mode `0600`, milik user `amor` |

Database dan service account Firebase sudah berada di luar checkout. Environment aktif masih di
`backend/.env`; saat memakai checkout rilis terpisah, pengelola harus menyalinnya secara aman atau
menyediakan secret loader yang setara, dengan izin `0600` dan kepemilikan user layanan.
Pertahankan `.env`/EnvironmentFile, JWT_SECRET,
akun, Firebase, model ONNX dan konfigurasi mesin yang sudah digunakan. Jangan menyalin `.env.example`
menimpa konfigurasi produksi. Jangan menjalankan `seed`, `prisma migrate dev`, `db push`, atau reset database.

## 2. Persiapan rilis tanpa menghentikan layanan

1. Siapkan checkout rilis terpisah dari checkout aktif dan pin commit yang telah ditinjau.
   Branch yang disiapkan: `feat/amor-monitoring-csv-smoke`. Catat SHA dari `git rev-parse HEAD`.
2. Sediakan salinan rilis sebelumnya dan lokasi backup di luar checkout. Batasi akses backup karena berisi data/rahasia.
3. Periksa konfigurasi efektif backend; jangan mencetak rahasia ke laporan atau terminal bersama:

   | Variabel | Ketentuan |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | Path absolut, misalnya `file:/var/lib/amor/amor.db`; user layanan harus dapat menulis foldernya |
   | `JWT_SECRET` | Secret produksi yang sudah dipakai, kuat dan bukan nilai contoh |
   | `CORS_ORIGIN` | Origin HTTPS kanonis, misalnya `https://amor.co.id` |
   | `PORT` | Cocok dengan upstream Nginx, umumnya `4000` |
   | `FIREBASE_DATABASE_URL` | RTDB produksi yang benar |
   | `FIREBASE_SERVICE_ACCOUNT` | Path absolut file kredensial, atau gunakan tiga variabel kredensial yang sudah ada |
   | `MONITORING_STALE_AFTER_S` | Opsional, default `120`; sesuaikan dengan frekuensi perangkat |

   Pertahankan semua variabel AI, safety guard dan setpoint yang sudah diset pengelola. Jangan mengaktifkan
   mode AUTO sebagai bagian pemasangan website. Firebase tanpa kredensial memakai simulator; status simulator
   pada produksi adalah temuan yang harus diselesaikan, bukan bukti perangkat tersambung.

4. Di checkout rilis baru, instal dependency dan generate client (belum menjalankan migrasi):

   ```sh
   cd /path/ke/checkout-rilis/backend
   ONNXRUNTIME_NODE_INSTALL=skip npm ci --include=dev
   npm run prisma:generate
   cd ../frontend
   npm ci --include=dev
   VITE_API_BASE_URL=/api VITE_SOCKET_URL= VITE_USE_MOCKS=false NODE_ENV=production npm run build -- --outDir dist-release
   ```

   Gunakan `frontend/.env.production.example` sebagai referensi. Variabel `VITE_*` bersifat publik dan
   masuk ke bundle; jangan masukkan JWT, password atau private key. API menggunakan `/api` dan Socket.IO
   mengikuti origin web. Perintah build di atas menimpa nilai development melalui environment proses.
   Tidak perlu memasang dependency Playwright root pada VPS untuk menjalankan aplikasi.

   Backend memilih ONNX provider `cpu`. `ONNXRUNTIME_NODE_INSTALL=skip` melewati download tambahan
   provider GPU/CUDA; binary CPU tetap berasal dari paket. CPU ONNX 1.27.0 dan ketiga model telah berhasil
   diuji di VPS. Library CUDA/TensorRT opsional memiliki dependency GPU yang tidak tersedia di sana;
   itu tidak menghalangi konfigurasi CPU dan tidak memerlukan pemasangan driver GPU untuk rilis ini.

5. Cocokkan model `backend/models`/`AI_MODEL_DIR` dengan rilis sebelumnya. Jangan menimpa model khusus server.
   Bila instalasi native gagal, hentikan pemasangan dan perbaiki dependency OS/arsitektur dahulu.
6. Pastikan reverse proxy melayani `/api/` ke backend dan `/socket.io/` mendukung WebSocket upgrade.
   SPA memerlukan fallback `try_files $uri $uri/ /index.html`. Jangan memakai Vite dev/preview sebagai server publik.
   Jika konfigurasi Nginx diubah oleh pengelola, jalankan `nginx -t` sebelum reload.

## 3. Backup, migrasi, dan pergantian rilis

Lakukan pada jendela pemeliharaan yang disepakati operator. Backend menerima data perangkat dan menulis DB;
restart dapat memutus koneksi sementara. Pastikan tidak ada proses lain yang masih menulis database saat backup offline.

1. Simpan salinan konfigurasi layanan, rahasia, model dan frontend lama di tempat backup yang dibatasi aksesnya.
   Rekam SHA lama dan konfigurasi upstream/path. Jangan memasukkan backup ke Git.
2. Hentikan layanan backend melalui pengelola layanan yang sudah digunakan:

   ```sh
   sudo systemctl stop amor-backend
   ```

3. Buat backup SQLite konsisten. **CLI `sqlite3` belum tersedia di VPS saat pemeriksaan.**
   Alternatif berikut hanya boleh dijalankan setelah langkah 2 dan setelah semua writer DB lain berhenti.
   Ganti tujuan backup dengan path baru dalam folder berizin terbatas yang sudah disiapkan pengelola.
   Skrip menolak journal/WAL dan file tujuan yang sudah ada, lalu memeriksa backup melalui koneksi read-only:

   ```sh
   python3 - <<'PY'
   import os, pathlib, shutil, sqlite3
   source = pathlib.Path('/var/lib/amor/amor.db')
   target = pathlib.Path('/path/backup-terbatas/amor-sebelum-rilis.db')
   if any(pathlib.Path(str(source) + suffix).exists() for suffix in ['-wal', '-shm', '-journal']):
       raise SystemExit('Ada journal/WAL: hentikan prosedur copy dan gunakan SQLite backup API/CLI.')
   with source.open('rb') as src, target.open('xb') as dst:
       os.chmod(str(target), 0o600)
       shutil.copyfileobj(src, dst)
       dst.flush()
       os.fsync(dst.fileno())
   connection = sqlite3.connect(target.resolve().as_uri() + '?mode=ro', uri=True)
   try:
       result = connection.execute('PRAGMA integrity_check').fetchall()
       if result != [('ok',)]:
           raise SystemExit('Backup tidak valid; jangan lanjutkan migrasi.')
   finally:
       connection.close()
   print('Backup valid; simpan sebelum migrasi.')
   PY
   ```

   Tidak adanya journal bukan bukti semua writer berhenti: pengelola tetap wajib memastikan layanan/writer
   telah dihentikan. Jika SQLite CLI disediakan tim nantinya, `.backup` dan `PRAGMA integrity_check`
   merupakan alternatif; jangan copy file `.db` yang masih ditulis lalu menganggapnya backup utuh.

4. Dari backend checkout rilis baru, dengan environment produksi yang benar dan sebagai user yang punya izin DB,
   jalankan migrasi. Gunakan mekanisme EnvironmentFile/secret loader milik tim; Prisma CLI perlu memperoleh
   `DATABASE_URL` yang sama dengan layanan, karena shell tidak otomatis membaca EnvironmentFile systemd:

   ```sh
   npm run prisma:deploy
   npx --no-install prisma migrate status
   ```

   Hentikan pergantian rilis jika perintah gagal atau ada drift/migrasi gagal. Jangan menjalankan reset atau
   `migrate resolve` tanpa memeriksa penyebab. Pada basis produksi yang sudah mengikuti Git sebelumnya,
   perubahan yang diharapkan hanya migrasi tabel log baru.
5. Simpan aset dengan nama hash dari frontend lama ke `dist-release/assets` agar tab browser yang masih terbuka
   dapat memuat chunk lama. Contoh, setelah path lama/baru diverifikasi:

   ```sh
   cp -an /path/frontend-lama/dist/assets/. /path/frontend-baru/dist-release/assets/
   ```

   Jangan menyalin `index.html` lama menimpa build baru. Pertahankan aset lama setidaknya selama masa rollback/tab aktif.
6. Arahkan layanan ke backend rilis baru dan Nginx ke frontend rilis baru dengan mekanisme rilis milik tim.
   Bila folder `frontend/dist` harus tetap, simpan folder lama dengan nama backup unik terlebih dahulu,
   lalu ganti `dist-release` menjadi `dist` pada jendela pemeliharaan. Jangan menimpa checkout aktif saat build berlangsung.
7. Jalankan backend dan verifikasi layanan:

   ```sh
   sudo systemctl start amor-backend
   sudo systemctl is-active amor-backend
   sudo journalctl -u amor-backend -n 100 --no-pager
   curl --fail --silent --show-error https://amor.co.id/api/health-check
   ```

   Jangan membagikan journal yang mengandung informasi sensitif. Health endpoint saja belum membuktikan koneksi DB/Firebase.

## Rilis AI v2 + training automation

Rilis ini menambah empat migrasi yang harus diterapkan berurutan:

```sh
npm --prefix backend run prisma:generate
npm --prefix backend run prisma:deploy
```

- `20261201210000_ai_v2_quality_and_yield_reference` — kolom acuan hasil, estimasi liter, skor
  performa prediksi, dan nama kontrak model. Kolom persen lama tidak diubah.
- `20261201220000_measured_performance_score` — skor performa terukur + rasio hasil/acuan.
- `20261201230000_training_automation` — snapshot konteks log feeder + tabel `TrainingRun`.
- `20261201240000_production_readiness` — komposisi & tren per sesi, acuan output yang dapat
  diaudit, riwayat gangguan mesin, dan catatan validasi model.

Salin keempat berkas model ONNX beserta `model_manifest.json` ke `backend/models`
(atau `AI_MODEL_DIR`), lalu **restart backend**. Setelah itu periksa **Status Sistem**:
keempat model harus `Dimuat`, kontrak model tampil, dan baris satuan hasil menunjukkan
basis pengukuran yang dipakai.

Variabel baru bersifat opsional; semuanya punya nilai bawaan yang aman. Yang perlu keputusan
sadar hanya dua:

| Variabel | Dampak bila diset |
|---|---|
| `TRAINING_AUTO_PROMOTE=true` | model hasil latih dipasang otomatis setelah lolos validasi artifact |
| `AI_FEEDER_ALLOW_AUTO=true` | memberi izin operasional AUTO; **tetap** butuh persetujuan validasi tercatat |

Folder `backend/.training/` dan `backend/models-backup/` dibuat otomatis dan tidak ikut repo.
Trainer Python butuh `pip install scikit-learn pandas numpy skl2onnx onnx`; tanpa itu siklus
training berhenti dengan pesan instalasi dan model yang terpasang tidak tersentuh.

## 4. Verifikasi penerimaan rilis

- Buka situs dengan hard refresh dan buka URL dashboard langsung untuk memeriksa fallback SPA.
- Login ketiga role memakai akun tim. Periksa bahwa menu dan akses API tetap sesuai role.
- Operator: backend, DB, Firebase dan realtime harus tersambung; umur data sensor masuk akal untuk kondisi perangkat.
  Jangan memutus perangkat produksi untuk demonstrasi popup. Skenario putus/pulih dilakukan pada staging terisolasi.
- Admin: Status Sistem menampilkan log startup dan transisi terbaru, filter/pagination berfungsi, dan tidak ada error tabel hilang.
- Periksa ONNX runtime/model pada Status Sistem. Fallback numerik harus ditinjau tim jika ONNX diharapkan aktif.
- Admin: unduh tiga jenis CSV untuk periode historis stabil, bandingkan jumlah dan semua ID dengan snapshot DB independen.
  Pratinjau dibatasi 100 baris; CSV tidak dibatasi 5.000 baris. Tanggal filter adalah WIB.
- Periksa tampilan HP, scrolling tabel, logout dan proteksi halaman privat.
- Rekam SHA, hasil verifikasi, waktu dan penanggung jawab. Tutup pemeliharaan setelah pemeriksaan lulus.

Rencana otomatis/manual selengkapnya: [tests/deployment/PLAN.md](tests/deployment/PLAN.md).
Template deployment masih **belum dijalankan**. Default dinonaktifkan dan memerlukan persetujuan target.
Jalankan nanti dari mesin pengujian, bukan VPS aplikasi. Profil application dapat menulis data turunan
melalui GET bawaan aplikasi; CRUD hanya untuk staging terisolasi. Jangan menjalankan `test:smoke` atau
`test:smoke:demo` sebagai tes produksi; keduanya membuat fixture dan layanan khusus pengujian lokal.

## 5. Rollback

1. Jika migrasi gagal, pertahankan pemeliharaan dan periksa error. Jangan menjalankan kode baru sebelum migrasi berhasil.
2. Untuk kegagalan kode/aset setelah migrasi berhasil: hentikan backend, arahkan kembali ke rilis/backend/frontend lama
   beserta dependency miliknya, pertahankan konfigurasi produksi, lalu hidupkan dan verifikasi ulang.
3. Tabel log baru bersifat tambahan dan boleh tetap ada saat kode lama dipakai. Tidak perlu menghapus tabel untuk rollback kode.
4. Jangan memulihkan backup DB secara otomatis: itu menghilangkan transaksi sejak backup. Restore DB hanya bila diperlukan,
   setelah tim merekonsiliasi data baru dan menyetujui prosedurnya. Simpan DB bermasalah untuk investigasi.
5. Catat penyebab, SHA yang dipulihkan dan hasil pemeriksaan. Pertahankan aset hash lama agar tab aktif tidak gagal memuat chunk.

## 6. Batas operasi yang perlu dipantau

- Log koneksi tidak memiliki retensi otomatis; tim perlu memantau pertumbuhan SQLite/disk dan menentukan kebijakan arsip.
- Saat DB putus, buffer proses menampung maksimal 1.000 transisi terakhir. Buffer hilang jika proses berhenti sebelum tersimpan.
- Ekspor CSV lengkap masih berada di memori server/browser. Gunakan rentang tanggal untuk data besar dan pantau RAM/latensi.
- Uji lokal memakai simulator. CPU ONNX yang terpasang, TLS dan konfigurasi Nginx telah diperiksa read-only di VPS.
  Instalasi dependency rilis yang baru serta koneksi Firebase/perangkat setelah restart tetap diverifikasi pengelola.
