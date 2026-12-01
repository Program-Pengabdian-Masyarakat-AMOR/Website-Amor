# Panduan Admin

Tugas Admin: **memantau** keadaan sistem dan kesehatan mesin, lalu **mengambil rekap data**.
Admin tidak mengendalikan mesin (itu tugas Operator) dan tidak mengurus penjualan (itu tugas Management).

Cara masuk ada di [README.md](README.md). Pilih peran **Admin**.

Menu Admin: **Status Sistem · Health Check · Data & Rekap · Training Model · Riwayat Gangguan · Anggota**

---

## 1. Status Sistem

Halaman pertama yang terbuka setelah masuk. Isinya jawaban atas satu pertanyaan:
*"apakah semua bagian sistem masih tersambung dan sehat?"*

### Kondisi keseluruhan

Di kotak paling atas ada satu lencana: **Normal / Warning / Critical**, disusul daftar masalah
yang ditemukan (kalau ada). Halaman memeriksa ulang **otomatis setiap 15 detik**; tombol
**"Periksa ulang"** memaksa pemeriksaan saat itu juga.

Kalau tertulis *"Backend tidak merespons"*, artinya web tidak bisa menghubungi server sama sekali —
ini yang paling serius dan perlu dilaporkan ke tim teknis.

### Empat kartu koneksi

| Kartu | Yang perlu Anda lihat |
|---|---|
| **Firebase Realtime Database** | Harus **Tersambung**. "Data monitoring terakhir" sebaiknya beberapa detik lalu. Kalau sudah lewat 2 menit, statusnya jadi Warning — kemungkinan alat di lapangan mati atau internetnya putus. |
| **Server backend** | Harus **Berjalan**. "Uptime" yang terus kembali ke angka kecil berarti server berulang kali restart — laporkan. |
| **Database** | Harus **OK**. Di sini juga terlihat jumlah sesi produksi, riwayat health, dan log feeder yang tersimpan. |
| **AI engine (ONNX)** | Harus **ONNX aktif** dan **keempat model Dimuat** (Yield, Quality, Feeder, Monthly health). Kalau tertulis **Tidak tersedia**, prediksi AI dikosongkan — tidak diganti angka tebakan. Laporkan ke tim teknis. Kartu ini juga menampilkan **kontrak model** dan **status rilis model**. |

> **Simulator (dev)** pada kartu Firebase berarti data sensornya buatan, bukan dari mesin asli.
> Di server produksi tulisan ini **tidak boleh** muncul. Kalau muncul, laporkan.

### Data terkini

Tujuh kartu berisi angka terakhir: suhu pirolisis, suhu tungku, status gas, berat sampah,
berat minyak, **acuan hasil (AI)**, dan **skor performa (AI)**.

- **Acuan hasil** = perkiraan produksi minyak pada kondisi sehat, satuan **liter per kg sampah**
  (bukan persen). Di bawahnya tertera estimasi liter untuk sampah yang sudah masuk.
- **Skor performa** = perbandingan hasil nyata terhadap acuan itu, skala **0–100**.

Keduanya hanya terisi **saat sesi produksi berjalan**; di luar itu tampil `—`, dan itu normal.
Skor performa juga membutuhkan riwayat sesi sebelumnya, jadi pada sesi-sesi awal bisa tetap kosong.

### Log koneksi sistem

Tabel di bagian bawah mencatat tiap kali koneksi berubah (tersambung, terputus, data basi).
Gunanya untuk menjawab *"tadi malam sempat putus tidak?"*.

- Kotak pilihan **"Semua komponen"** untuk menyaring per bagian (backend, firebase, database, telemetry).
- **"Muat ulang log"** mengambil catatan terbaru.
- **"Lebih lama" / "Lebih baru"** untuk berpindah halaman catatan.

---

## 2. Health Check

Kesehatan mesin, dinilai dari data sensor dan dibandingkan dengan batas suhu yang dipasang Operator.

| Bagian | Isinya |
|---|---|
| **Status besar** di atas | Kondisi mesin sekarang: Normal / Warning / Critical, beserta penjelasannya. |
| **Parameter pemicu status** | Rincian penyebabnya: suhu pirolisis, suhu tungku, status gas. Di sini terlihat angka mana yang keluar dari batas. |
| **Riwayat health check per sesi** | Catatan status tiap sesi produksi yang sudah selesai. |
| **Health AI Bulanan · Setpoint-aware** | Penilaian bulanan oleh model AI: seberapa patuh suhu terhadap target, sebaran yield, dan tingkat kejadian critical. Kalau bulan ini belum ada sesi produksi, tertulis belum ada data — itu normal di awal bulan. |
| **Prediksi AI · Acuan Hasil & Skor Performa** | Grafik skor performa (0–100) per sesi, plus acuan hasil (L/kg), estimasi liter, dan skor sesi terakhir. |

Ada **dua** skor performa dan keduanya berbeda arti:

- **Skor terukur** — dihitung langsung dari hasil nyata dibanding acuan yang tersimpan. Ini angka
  yang bisa dipercaya untuk menilai sesi.
- **Skor prediksi** — tebakan model sebelum hasil sesi diketahui. Saat ini masih kurang akurat
  karena modelnya dilatih dari data sintetis; pakai sebagai pembanding saja.

> **Penting soal angka AI:** keempat model masih dilatih dari data sintetis, belum dari data mesin
> asli (Status Sistem menandainya "benchmark sintetis"). Jadikan prediksi sebagai **perkiraan**,
> jangan dipakai sebagai satu-satunya dasar keputusan. Angka hasil nyata (sampah masuk, minyak
> keluar) tetap yang paling bisa dipercaya.
>
> **Khusus skor performa:** konstanta satuan minyak (kg → liter) belum dikalibrasi, sehingga skornya
> masih bisa meleset. Konfirmasi ke tim teknis sebelum memakainya di laporan.

---

## 3. Data & Rekap

Tempat mengambil data lampau, termasuk untuk laporan program.

### Langkah mengunduh rekap

1. Pilih **jenis data** lewat tiga tombol di atas:
   - **Sesi produksi** — hasil tiap sesi: sampah masuk, minyak keluar, yield, **acuan AI (L/kg)**, **estimasi liter**, **skor performa**, suhu, durasi, status health.
   - **Riwayat health** — catatan status kesehatan mesin.
   - **Gerak feeder** — tiap feeder menyala/mati, beserta penyebabnya (manual, AI, atau interlock keamanan).
2. Atur **rentang tanggal** lewat kolom **Dari** dan **Sampai**, atau pakai tombol cepat:
   **7 hari · 30 hari · Bulan ini · Tahun ini · Semua**.
3. Lihat **empat kartu ringkasan** (mis. jumlah sesi, total sampah, total minyak, rata-rata yield).
4. Klik **"Unduh CSV (… baris)"**. File tersimpan di folder Download.

### Hal yang perlu diketahui

- Tabel di layar hanya menampilkan **100 baris pertama** supaya tidak berat. **File CSV berisi semua baris.**
- File CSV sudah disiapkan untuk Excel berbahasa Indonesia: pemisah titik-koma, desimal pakai koma.
  Tinggal klik dua kali, tidak perlu diatur lagi.
- Kalau tombol unduh tidak bisa diklik, artinya tidak ada data di rentang tanggal itu — lebarkan rentangnya.
- Tanggal dihitung dalam WIB, dan kedua ujung tanggal ikut terhitung.

---

## 4. Training Model

Halaman untuk menyiapkan model AI pengganti yang dilatih dari **data produksi AMOR sendiri**,
bukan data sintetis. Admin tidak perlu paham machine learning untuk memakainya.

| Bagian | Isinya |
|---|---|
| **Kesiapan data latih** | Per model: berapa baris data berlabel yang sudah terkumpul, berapa minimumnya, dan apakah sudah **Siap**. |
| **Definisi label** | Penjelasan dari mana angka "jawaban" tiap model diambil. Berguna saat ditanya penguji atau pembimbing. |
| **Celah data** | Data yang belum dicatat sistem sehingga menahan pelatihan. Ini daftar pekerjaan untuk tim. |
| **Konfigurasi** | Status aktif, apakah model baru dipasang otomatis, perintah trainer, dan folder model. |
| **Riwayat training** | Sepuluh percobaan terakhir beserta statusnya. |

### Acuan output minyak

Angka pembanding untuk menilai performa tiap sesi. Selama belum ditetapkan, sistem memakai
perkiraan model — dan itu ditandai **"Masih memakai model"**.

Cara menetapkan: isi **nilai per kg input**, pilih satuannya (**kg minyak per kg input** bila
mengikuti timbangan — ini yang disarankan), tanggal mulai berlaku, dan **dasar penetapan**
(wajib, untuk audit). Lalu **Tetapkan acuan**.

> Penetapan baru **tidak mengubah** penilaian sesi lampau. Tiap sesi memakai acuan yang berlaku
> pada waktunya, dan acuan itu dibekukan di catatan sesi.

### Validasi model

Dua hal yang wajib disetujui sebelum keluaran model dipakai rutin, dan sebelum mode AUTO feeder
bisa dibuka sama sekali:

| Lingkup | Artinya |
|---|---|
| **Validasi lapangan** | Keluaran model sudah dibandingkan dengan hasil mesin nyata. |
| **Commissioning keselamatan** | Interlock dan prosedur keselamatan sudah diperiksa di lapangan. |

Isi lingkup, nama penanggung jawab, dan catatan bukti, lalu **Setujui lingkup ini**. Persetujuan
wajib disertai catatan bukti — sistem menolak persetujuan tanpa penjelasan.

Persetujuan terikat pada **kontrak model yang sedang aktif**. Mengganti model berarti validasinya
perlu diulang. Untuk mencabut, catat ulang lingkup yang sama dengan tombol
**Catat tanpa menyetujui**.

### Dua tombolnya

- **Ekspor dataset** — menyimpan data latih ke berkas CSV untuk ditinjau atau dibawa ke tim AI.
  Tidak melatih apa pun dan tidak mengubah model.
- **Jalankan training** — satu siklus penuh. Aman untuk diklik: kalau datanya belum cukup, prosesnya
  berhenti sendiri dengan status **blocked** dan **tidak ada model yang diganti**.

### Arti status pada riwayat

| Status | Artinya |
|---|---|
| **blocked** | Data belum cukup. Bukan kerusakan — datasetnya tetap disimpan untuk ditinjau. |
| **success** | Pelatihan selesai dan hasilnya lolos pemeriksaan. Perhatikan kolom "Dipromosikan". |
| **failed** | Pelatihan atau pemeriksaan hasilnya gagal. Baca kolom Catatan, lalu teruskan ke tim teknis. |

Kolom **Dipromosikan** berisi "Tidak" selama pengaturan promosi otomatis dimatikan — itu memang
disengaja. Model baru hanya dipasang setelah tim meninjau hasilnya.

> **Yang tidak bisa dilakukan halaman ini:** menyatakan model sudah layak dipakai di lapangan.
> Validasi lapangan dan pemeriksaan keselamatan tetap pekerjaan manusia.

---

## 5. Riwayat Gangguan

Halaman yang dibagi dengan operator: operator mencatat dari lapangan, admin meninjau.

Tugas admin di sini:

- **Pastikan gangguan benar-benar dicatat.** Tanpa data ini, model kesehatan mesin tidak punya
  jawaban untuk dipelajari, dan halaman Training Model akan terus menahan pelatihan.
- **Hapus catatan yang salah input** lewat ikon tong sampah (hanya admin). Perlu konfirmasi, dan
  perlu diingat bahwa ini memengaruhi data latih.

Tingkat **sedang** dan **berat** dihitung sebagai kejadian berisiko saat melatih model. Pelatihan
baru aktif setelah ada minimal **5** kejadian berisiko tercatat.

---

## 6. Anggota

Daftar anggota program (ketua, anggota, operator lapangan).

- **Tambah**: tombol **"Tambah Anggota"** di kanan atas, isi **Nama lengkap**, **NIM / NIP**, **Jabatan**, **Kontak** (nomor WhatsApp atau email), lalu **Simpan**.
- **Ubah**: ikon pensil di baris yang dituju.
- **Hapus**: ikon tong sampah, lalu konfirmasi. **Tidak bisa dibatalkan** — pastikan dulu.

Daftar ini hanya catatan administrasi program. **Ini bukan daftar akun login** — menambah anggota
di sini tidak membuat akun baru untuk masuk web.

---

## 7. Kalau ada yang tidak wajar

| Yang terlihat | Langkah |
|---|---|
| Firebase **Terputus** | Periksa alat & internet di lokasi mesin. Kalau lokasi normal, laporkan ke tim teknis. |
| Data monitoring **basi** (lewat 2 menit) | Biasanya alat di lapangan mati atau kehilangan sinyal. Hubungi Operator di lokasi. |
| AI engine **Tidak tersedia** / ada model belum dimuat | Laporkan ke tim teknis; ONNX Runtime atau berkas model perlu diperiksa di server. Selama itu kolom prediksi akan kosong. |
| Database **Gagal** | Laporkan segera. Data sesi baru berisiko tidak tersimpan. |
| Status mesin **Critical** | Hubungi Operator agar memeriksa reaktor. Admin tidak mematikan mesin dari web. |
| Angka sensor diam di satu nilai | Catat jamnya, lalu cocokkan dengan **Log koneksi sistem** untuk melihat kapan data terakhir masuk. |
| Training **failed** berulang | Baca kolom Catatan di riwayat. Bila menyebut `skl2onnx`, dependensi Python di server belum terpasang — teruskan ke tim teknis. |
| Semua model **Belum cukup** dalam waktu lama | Normal di awal: data terkumpul seiring sesi produksi. Lihat daftar **Celah data** untuk yang perlu mulai dicatat. |

Saat melaporkan, sertakan: **jam kejadian (WIB)**, **nama kartu/halaman**, dan **tulisan error apa adanya**.
