# Rancangan smoke test AMOR pada deployment

**Status: disiapkan, BELUM DIJALANKAN.** Dokumen, konfigurasi contoh, dan template otomatis ini belum
divalidasi pada deployment. Tidak ada koneksi ke VPS, perubahan data deployment, build server, migrasi,
restart layanan, atau perintah perangkat yang dijalankan dalam penyusunan rancangan ini.

## 1. Tujuan dan batas hasil

Membuktikan bahwa rilis yang sudah dipasang dapat diakses melalui domain publik, melayani ketiga role,
menyambungkan backend/Firebase/database/WebSocket, dan menghasilkan rekap yang lengkap.
Rancangan terdiri dari pemeriksaan otomatis melalui web/API dan pemeriksaan manual oleh tim deployment/operator.

Smoke test tidak membuktikan akurasi model AI, kalibrasi sensor, kapasitas beban maksimum, penetration testing,
atau keselamatan operasi reaktor. Hal tersebut memerlukan pengujian tersendiri. Template tidak melakukan SSH,
instalasi, deployment, seed, migrasi, backup/restore, restart, atau kontrol perangkat.

## 2. Profil yang dipilih tim sebelum eksekusi

| Profil | Target | Cakupan otomatis | Perubahan yang mungkin terjadi |
|---|---|---|---|
| `public` | Production/staging | HTTPS, redirect, backend health, landing/aset, form login kosong, proteksi endpoint privat | Request publik dan pencatatan akses normal oleh server |
| `application` | Production/staging | Semua di atas, login tiga role, halaman/akses API, koneksi, ONNX, WSS, CSV dibandingkan snapshot DB, ponsel | Login/session, perhitungan data turunan dan log observabilitas bawaan aplikasi; tidak mengirim CRUD bisnis atau kontrol |
| `staging-crud` | Staging terisolasi | Semua `application`, tambah/ubah/hapus anggota dan penjualan via API, cleanup berdasarkan penanda tes | Catatan uji bisnis sementara serta perubahan data turunan |

Domain `amor.co.id` dan `www.amor.co.id` diblokir untuk profil CRUD oleh konfigurasi.
Label `staging` saja tidak membuktikan isolasi. Pemilik lingkungan harus memastikan database, Firebase,
dan perangkat staging tidak mengarah ke produksi sebelum menyetujui profil tersebut.

### Endpoint GET yang dapat mengubah data

- `GET /api/health-status` dan `GET /api/ai/monthly-health`: dapat memperbarui evaluasi health bulanan.
- `GET /api/predictions`: dapat mengisi prediksi yang masih kosong.
- `GET /api/system/connections`: dapat memicu penyimpanan perubahan koneksi yang baru terdeteksi.
- Halaman operator/dashboard/health memanggil sebagian endpoint tersebut secara otomatis.

Karena itu profil `application` dan `staging-crud` wajib mengaktifkan persetujuan
`DEPLOY_SMOKE_ALLOW_DERIVED_WRITES=1`. Jangan menyebut profil tersebut benar-benar read-only.
Tes negatif mutasi, perubahan setpoint, blower, feeder, alarm, mode AI, konten publik, dan entri produksi
tidak dikirim otomatis ke production, termasuk saat role-nya diharapkan mendapat 403.

## 3. Penanggung jawab dan prasyarat

Isi sebelum menjalankan:

| Item | Nilai/bukti yang harus diisi |
|---|---|
| Identitas rilis | Commit SHA, waktu deployment, identitas build frontend/backend |
| Target | Origin kanonis HTTPS, lingkungan, DNS/IP yang telah diverifikasi tim |
| Jadwal | Waktu mulai/akhir WIB, koordinator dan kontak operator |
| Persetujuan | Pemilik aplikasi/data, operator untuk skenario perangkat, petugas rollback |
| Akun | Akun khusus tes admin/operator/management yang role-nya sudah diketahui |
| Database | Snapshot/backup terverifikasi, migrasi sudah diterapkan oleh pengelola, salinan staging bila perlu |
| Firebase | Project/RTDB yang benar, koneksi backend, status perangkat dan ekspektasi umur data |
| AI | Mode feeder yang disepakati; model yang diharapkan tersedia |
| Referensi CSV | Periode historis stabil dalam WIB, jumlah/semua ID/sampel field dari snapshot DB independen |
| Pemulihan | Rilis sebelumnya dan prosedur rollback milik tim deployment, tanpa menghapus data bisnis |

Gunakan mesin pengujian dengan Node.js **20.6+**, Google Chrome, dependency root dan frontend yang sudah terpasang.
Runner deployment tidak menyiapkan dependency maupun lingkungan server secara otomatis.
Jangan jalankan `npm run seed` pada production. Migrasi tabel `SystemConnectionLog` adalah bagian prasyarat rilis,
bukan pekerjaan smoke runner.

## 4. Urutan pelaksanaan yang direncanakan

1. Tim mencatat rilis, target, persetujuan, ekspektasi telemetri, dan referensi data.
2. Jalankan profil `public`. Hentikan eskalasi pengujian bila HTTPS, routing, atau health API gagal.
3. Setelah persetujuan perubahan data turunan, jalankan `application` dengan manifest historis lengkap.
4. Jalankan `staging-crud` pada staging yang terisolasi, lalu uji form bisnis dan skenario gangguan manual di staging.
5. Tim deployment memeriksa layanan, migrasi, log, sertifikat, backup dan rollback secara manual.
6. Operator menjalankan pengujian perangkat yang dijadwalkan secara terpisah bila release memerlukannya.
7. Rekonsiliasi data uji, kumpulkan bukti, tentukan GO/NO-GO dan tutup konfigurasi/akun uji sesuai kebijakan tim.

Urutan ini adalah rencana, bukan catatan eksekusi. Semua kolom hasil awalnya **BELUM DIUJI**.

## 5. Matriks pemeriksaan menyeluruh

Prioritas **P0** menghalangi penerimaan rilis; **P1** wajib ditinjau sebelum GO, atau diberi pengecualian tertulis.
`Otomatis` berarti tersedia dalam template, bukan sudah dijalankan. ID DEP dapat memiliki beberapa testcase per role/jenis data.

| ID | Prioritas | Pemeriksaan dan hasil yang diharapkan | Pelaksana |
|---|---|---|---|
| DEP-01 | P0 | Domain HTTPS diterima tanpa bypass sertifikat; HTTP mengarah ke origin HTTPS yang benar; `/api/health-check` 200 dengan kontrak AMOR | Otomatis semua profil |
| DEP-02 | P0 | Landing, konten publik dan aset termuat; deep link dashboard tanpa sesi menuju 404; form login kosong divalidasi | Otomatis semua profil |
| DEP-03 | P0 | Endpoint privat 401 tanpa sesi/token invalid; tidak mengirim payload mutasi | Otomatis semua profil |
| DEP-04 | P0 | Login UI masing-masing role; semua halaman milik role termuat; halaman role lain ditolak; logout membersihkan sesi | Otomatis aplikasi |
| DEP-05 | P0 | Matriks GET API benar: admin sistem/anggota/rekap, operator telemetri/kontrol, management penjualan; endpoint bersama sesuai kontrak | Otomatis aplikasi |
| DEP-06 | P0 | Backend production, database bisa diakses, Firebase bukan simulator dan terhubung; stale sesuai ekspektasi; ketiga model ONNX termuat; mode feeder sesuai rencana | Otomatis aplikasi |
| DEP-07 | P0 | WSS melalui domain/reverse proxy tersambung untuk tiga role; saat `fresh`, admin/operator menerima sensor dan management tidak | Otomatis aplikasi |
| DEP-08 | P0 | Unduhan produksi/health/feeder sesuai manifest independen: seluruh ID, jumlah, sampel field, seluruh kolom, waktu UTC/WIB, satuan/durasi, BOM dan karakter khusus yang ada | Otomatis aplikasi |
| DEP-09 | P1 | Menu operator dan indikator koneksi tampil pada ponsel, navigasi berfungsi, tidak ada overflow horizontal | Otomatis aplikasi |
| DEP-10 | P1 | CRUD API anggota dan penjualan dengan penanda unik, hanya catatan milik tes yang dibersihkan | Otomatis staging-crud |
| DEP-11 | P1 | Tanggal kalender/rentang tidak valid menghasilkan 400; jenis rekap tidak dikenal 404 | Otomatis aplikasi |
| MAN-01 | P0 | DNS, domain www/kanonis, sertifikat dan jadwal renewal benar; tidak ada sertifikat kedaluwarsa/mismatch | Tim deployment |
| MAN-02 | P0 | SHA rilis/build benar, tidak ada perubahan tak terjelaskan; konfigurasi API/socket frontend tidak menunjuk localhost; dependency rilis dan environment sesuai | Tim deployment |
| MAN-03 | P0 | Nginx/backend aktif sebagai user layanan, startup otomatis tersedia, reverse proxy REST dan Upgrade WebSocket benar | Tim deployment |
| MAN-04 | P0 | Semua migrasi rilis sudah selesai, termasuk `SystemConnectionLog`; pemeriksaan integritas DB dan pemulihan backup pada salinan berhasil | Pemilik DB/deployment |
| MAN-05 | P1 | Log backend/Nginx selama window uji diperiksa; tidak ada 5xx/crash/restart tak terencana/penulisan log gagal yang tidak terjelaskan | Tim deployment |
| MAN-06 | P0 | Backend/Firebase/DB pulih setelah gangguan staging; notifikasi operator benar, log admin memuat transisi dan waktu yang sesuai | Staging + penguji |
| MAN-07 | P0 | Restart backend yang disetujui mempertahankan data bisnis dan log tersimpan; WebSocket/browser menyambung kembali | Staging; production hanya window terpisah |
| MAN-08 | P1 | Pagination/filter log admin tetap benar; status simulator, belum dikonfigurasi, stale dan pulih dibedakan | Staging + penguji |
| MAN-09 | P1 | Form CRUD anggota/penjualan deployed: validasi, tambah, edit, total harga, konfirmasi batal/hapus, filter periode, persistensi setelah refresh | Staging + penguji |
| MAN-10 | P1 | Konten publik deployed: tambah/urutkan/sembunyikan statistik, validasi, simpan dan konsistensi landing setelah refresh | Staging; publikasi production harus disetujui |
| MAN-11 | P0 | Negatif mutasi lintas role benar-benar ditolak; pastikan jumlah/data sebelum-sesudah tidak berubah | Hanya staging terisolasi |
| MAN-12 | P1 | Sandi salah, validasi input, rate limit, token kedaluwarsa dan logout lintas tab/refresh sesuai perilaku yang disepakati | Penguji; rate-limit hanya staging |
| MAN-13 | P0 | CSV mencakup >5.000 baris pada data staging yang disiapkan terpisah, kedua batas hari WIB, nilai kosong/pecahan, kutip/semicolon/newline/Unicode/formula, file kosong/error/loading ditangani | Staging + referensi DB |
| MAN-14 | P1 | CSV dibuka di Excel/LibreOffice: delimiter, desimal, karakter, header dan waktu tidak rusak; raw durasi ms cocok referensi DB | Penguji |
| MAN-15 | P0 | Putus jaringan browser dan pemulihan tidak mengirim kontrol duplikat; indikator menampilkan kondisi yang sesuai | Penguji pada staging |
| MAN-16 | P0 | Sensor/perangkat mengirim data nyata yang cocok pembacaan; transisi sesi dan hasil akhir masuk tepat satu kali sesuai firmware | Operator, pengujian perangkat terjadwal |
| MAN-17 | P0 | Setpoint/blower/feeder/alarm/manual override/interlock sesuai SOP; perubahan AUTO hanya setelah commissioning yang disetujui | Operator, bukan template otomatis |
| MAN-18 | P1 | Landing/login/dashboard/rekap/modals diperiksa di desktop, tablet dan ponsel; keyboard dan pesan error dapat digunakan | Penguji |
| MAN-19 | P1 | Waktu respons dengan data realistis dicatat; ambang disepakati sebelum uji, misalnya halaman penting ≤5 dtk dan CSV ≤30 dtk pada jaringan penguji | Penguji |
| MAN-20 | P0 | Tidak ada data dummy/akun istimewa/file env/private key/JWT/storageState/backup DB yang terpublikasi oleh web server atau ikut commit | Tim deployment |

Pada `stale-expected`, tes WSS membuktikan handshake dan tidak adanya sensor pada management selama interval observasi;
tes tersebut **tidak membuktikan aliran sensor aktual**. Template juga tidak menguji pemutusan koneksi nyata atau mengubah
state layanan untuk memaksa popup. Skenario MAN-06/15 harus memakai gangguan staging yang sungguhan dan dicatat waktunya.

## 6. Referensi independen untuk CSV

Membandingkan CSV hanya dengan `/api/recap` tidak cukup: keduanya bisa sama-sama terpotong.
Pemilik DB menyiapkan manifest dari snapshot/periode historis yang dibekukan, tanpa mengambilnya dari endpoint rekap.
Gunakan aturan WIB inklusif: awal hari `00:00:00+07:00`, akhir hari `23:59:59.999+07:00`.

1. Pilih periode historis yang memiliki produksi, health dan feeder. Hindari sesi yang sedang berjalan.
2. Selesaikan perhitungan data turunan yang disetujui sebelum snapshot, terutama bila memilih bulan berjalan.
3. Dari snapshot, ambil **seluruh ID dan jumlah** masing-masing tabel dalam periode tersebut.
4. Ambil sampel nilai independen: berat/yield/durasi mentah/suhu/setpoint, health/keterangan, gerak/sumber/alasan feeder.
5. Normalisasi field ke kontrak JSON backend: `session_id`, `waktu_proses_ms`, `created_at` ISO UTC, dst.
   Model DB camelCase dan serializer dapat dibaca di `backend/src/lib/serializers.js`.
6. Simpan manifest privat pada `.deployment-smoke/manifest.json` di mesin penguji.

Format setiap jenis:

```json
{
  "count": 2,
  "ids": [101, 102],
  "samples": [
    { "id": 101, "fields": { "session_id": "SESI-REFERENSI", "created_at": "2026-06-15T12:00:00.000Z", "berat_sampah_total": 15, "berat_minyak_total": 6, "yield_percent": 40, "waktu_proses_ms": 1234567 } }
  ]
}
```

Angka di atas hanya ilustrasi struktur, **bukan data deployment**. Isi ketiga jenis, referensi snapshot dan periode
pada salinan `tests/deployment/manifest.example.json`. Sampel produksi minimal mencakup waktu, dua berat, yield,
dan durasi ms; health mencakup waktu/status/keterangan; feeder mencakup waktu/aksi/sumber/alasan.
Template menolak manifest kosong/placeholder, ID ganda, periode berbeda, atau sampel minimal yang belum lengkap.
Jika salah satu jenis belum memiliki data, catat pengujian unduh sebagai
**BLOCKED**, sediakan data pada staging melalui prosedur tersendiri, dan jangan mengisi referensi palsu.
Persiapan >5.000 catatan dilakukan di staging/salinan uji; runner deployment tidak melakukan seed.

API maupun CSV wajib cocok dengan semua ID/count manifest. Setiap field sampel dibandingkan dengan API,
kemudian seluruh nilai kolom CSV dibandingkan dengan respons API. Duplikasi, data hilang, tanggal di luar
periode, atau perbedaan unit menjadi kegagalan. Bila ada perubahan data sah selama uji, rekonsiliasi snapshot
dan jadwalkan ulang pemeriksaan; jangan mengganti angka manifest supaya tes tampak lulus.

## 7. Konfigurasi dan perintah untuk pelaksanaan nanti

**Perintah di bagian ini belum dijalankan.** Salin template pada mesin penguji, bukan melalui SSH:

```powershell
Copy-Item tests/deployment/.env.example .env.deployment-smoke
```

Isi target kanonis, persetujuan origin, profil, environment dan akun pada file salinan. Untuk `public`, kredensial
dan manifest tidak dibutuhkan. Untuk aplikasi, siapkan manifest dan persetujuan data turunan.
Set `DEPLOY_SMOKE_ENABLED=1` hanya setelah prasyarat ditinjau. Kemudian, **ketika tim memutuskan mengeksekusi**:

```powershell
npm.cmd run test:smoke:deployment
```

Tidak ada shortcut deployment yang dijalankan otomatis oleh demo lokal. Profil dan target tercatat sebagai metadata laporan.
`DEPLOY_SMOKE_HEADED=1` menampilkan Chrome; tidak menambah izin mutasi. Runner memakai satu worker, tanpa retry
otomatis, berhenti pada kegagalan pertama, dan menolak HTTPS yang bermasalah. Tim meninjau kegagalan sebelum
menjadwalkan ulang; hal ini juga mencegah worker yang gagal mengulangi login berkali-kali.
Semua request ber-token dibatasi origin target dan tidak mengikuti redirect.
Browser menolak API/socket ke origin lain (termasuk localhost yang salah tertanam pada build); hanya font HTTPS Google
yang diizinkan sebagai resource eksternal. Ini sesuai arsitektur AMOR dengan API/socket melalui reverse proxy domain yang sama.

Jumlah login yang direncanakan profil aplikasi adalah 6: tiga login API untuk sesi dalam memori dan tiga login UI.
Jangan menjalankan berkali-kali dalam satu menit bila ada percobaan lain dari IP yang sama; rate limiter saat ini 10/menit/IP.

Jika environment/config/manifest belum lengkap, proses berhenti sebelum mengirim request.
Runner ini tidak memanggil runner lokal, membuat database, mengganti environment server, menjalankan migrasi,
memasang model, atau memulai ulang backend/VPS.

## 8. Prosedur manual untuk gangguan dan perangkat

### Koneksi dan log

Gunakan staging, salinan DB disposable dan Firebase terpisah. Catat ID log terakhir serta waktu WIB, buka admin/operator
dalam dua sesi, lalu lakukan satu gangguan pada satu waktu di bawah kendali pemilik lingkungan.

- Putus/pulihkan koneksi Firebase staging: indikator dan popup berubah; log memuat transisi putus/pulih.
- Hentikan kiriman sensor staging: setelah `MONITORING_STALE_AFTER_S`, data ditandai kedaluwarsa; sesudah kiriman pulih,
  status kembali fresh. Jangan mematikan perangkat produksi untuk menjalankan langkah ini.
- Fault DB: pilih metode I/O pada salinan staging yang benar-benar membuat query gagal. AMOR memakai SQLite;
  menghentikan MariaDB atau mengubah file menjadi read-only belum tentu membuat `SELECT 1` gagal.
- Saat DB gagal, operator dengan token yang masih valid melihat status DB putus. Setelah pulih, periksa urutan log
  yang sempat diantrekan. Implementasi mengantrekan maksimal 1.000 transisi dalam memori; restart ketika DB masih mati
  dapat kehilangan antrean yang belum tersimpan. Batas ini dicatat sebagai karakteristik, bukan dijanjikan sebagai durable queue.
- Restart backend hanya setelah log sudah tersimpan. Buktikan log/data bisnis tetap ada dan browser kembali tersambung.
- Cocokkan waktu transisi dengan log server. Toleransi awal yang diusulkan: deteksi ≤30 detik untuk polling server 10 detik,
  di luar waktu tunggu staleness yang dikonfigurasi. Finalisasi ambang sebelum window uji.

Jangan menyediakan endpoint fault injection pada production untuk memudahkan pengujian ini.

### Kontrol, sesi produksi, dan konten publik

Pemilik lingkungan/operator mencatat nilai awal, hasil yang diharapkan, kondisi interlock, penanggung jawab penghentian,
dan rencana pemulihan sebelum menguji kontrol. Untuk perangkat nyata, lakukan sesuai SOP operasi dan jadwal tersendiri.
Template otomatis tidak mengubah mode AI, feeder, blower, alarm, setpoint, atau membuat entri produksi.

CRUD form/konten publik dan negatif endpoint mutasi diuji dahulu di staging. Untuk publikasi statistik production,
gunakan nilai yang telah disetujui; hindari penggantian sementara yang dapat menimpa edit sah pengguna lain.

## 9. Hasil, cleanup dan keputusan rilis

Laporan otomatis direncanakan di `tests/deployment/artifacts/report/index.html`, hasil mesin di
`tests/deployment/artifacts/results.json`. Screenshot hanya saat gagal. Trace, HAR, video dan file storageState
tidak direkam oleh konfigurasi karena dapat memuat kredensial/token/data nyata. Screenshot dan pesan assertion
tetap dapat mengandung data bisnis: simpan artefak pada akses internal dan bersihkan menurut retensi tim.
File env, manifest privat dan artefak ini diabaikan Git.

Untuk staging CRUD, runner memakai penanda `SMOKE-<waktu>-<acak>`, mencatat ID hasil create di memori dan mencoba
cleanup di `finally`. Hanya ID yang baru dibuat dengan penanda sesuai yang boleh dihapus. Jika create sempat diterapkan
tetapi respons hilang/timeout, ID bisa belum diketahui: cari sisa penanda melalui pemilik DB, rekonsiliasi dan bersihkan manual.
Cleanup gagal atau penanda berubah menghentikan penerimaan hasil; jangan menghapus catatan berdasarkan prefix saja tanpa verifikasi.

Gunakan register berikut untuk seluruh matriks, termasuk pemeriksaan manual:

| ID | Hasil: BELUM DIUJI/PASS/FAIL/BLOCKED/N/A | Bukti/waktu WIB | Temuan | Penanggung jawab | Tindak lanjut/persetujuan |
|---|---|---|---|---|---|
| Isi per ID/role/jenis | BELUM DIUJI | — | — | — | — |

**GO aplikasi:** semua P0 yang relevan PASS, P1 selesai atau pengecualian tertulis, manifest/unduhan cocok,
cleanup selesai, rilis dan pemulihan terverifikasi, serta hasil manual ditandatangani pemilik aplikasi/deployment.

**GO terbatas:** profil publik lulus atau `stale-expected` memang dijadwalkan, tetapi belum ada bukti aliran sensor/perangkat.
Hasil ini tidak boleh disebut lulus operasional mesin atau lulus menyeluruh.

**NO-GO:** kegagalan P0, critical BLOCKED, data hilang/berubah tak terjelaskan, token/role bocor, origin salah,
Firebase/DB/ONNX tidak sesuai, CSV terpotong, atau cleanup belum direkonsiliasi.

Ketika gagal, hentikan penambahan mutasi, simpan bukti, hubungi pemilik yang tercatat dan ikuti prosedur rollback tim.
Template tidak menjalankan rollback atau mengubah data untuk membuat pengujian lulus.
