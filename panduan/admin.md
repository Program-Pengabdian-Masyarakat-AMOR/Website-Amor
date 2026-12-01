# Panduan Admin

Tugas Admin: **memantau** keadaan sistem dan kesehatan mesin, lalu **mengambil rekap data**.
Admin tidak mengendalikan mesin (itu tugas Operator) dan tidak mengurus penjualan (itu tugas Management).

Cara masuk ada di [README.md](README.md). Pilih peran **Admin**.

Menu Admin: **Status Sistem · Health Check · Data & Rekap · Anggota**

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
| **AI engine (ONNX)** | Harus **ONNX aktif** dan ketiga model **Dimuat**. Kalau tertulis **Fallback numerik**, model AI tidak terpakai — hasil prediksi masih keluar tapi tidak memakai model asli. Laporkan ke tim teknis. |

> **Simulator (dev)** pada kartu Firebase berarti data sensornya buatan, bukan dari mesin asli.
> Di server produksi tulisan ini **tidak boleh** muncul. Kalau muncul, laporkan.

### Data terkini

Enam kartu berisi angka sensor terakhir: suhu pirolisis, suhu tungku, status gas, berat sampah,
berat minyak, dan prediksi yield AI. Prediksi yield hanya terisi **saat sesi produksi berjalan**;
di luar itu tampil `—`, dan itu normal.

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
| **Prediksi Yield** | Perbandingan prediksi AI dengan hasil nyata per sesi. |

> **Penting soal angka AI:** model saat ini masih dilatih dari data sintetis, belum dari data mesin
> asli. Jadikan prediksi sebagai **perkiraan**, jangan dipakai sebagai satu-satunya dasar keputusan.
> Angka hasil nyata (sampah masuk, minyak keluar) tetap yang paling bisa dipercaya.

---

## 3. Data & Rekap

Tempat mengambil data lampau, termasuk untuk laporan program.

### Langkah mengunduh rekap

1. Pilih **jenis data** lewat tiga tombol di atas:
   - **Sesi produksi** — hasil tiap sesi: sampah masuk, minyak keluar, yield, prediksi AI, suhu, durasi, status health.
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

## 4. Anggota

Daftar anggota program (ketua, anggota, operator lapangan).

- **Tambah**: tombol **"Tambah Anggota"** di kanan atas, isi **Nama lengkap**, **NIM / NIP**, **Jabatan**, **Kontak** (nomor WhatsApp atau email), lalu **Simpan**.
- **Ubah**: ikon pensil di baris yang dituju.
- **Hapus**: ikon tong sampah, lalu konfirmasi. **Tidak bisa dibatalkan** — pastikan dulu.

Daftar ini hanya catatan administrasi program. **Ini bukan daftar akun login** — menambah anggota
di sini tidak membuat akun baru untuk masuk web.

---

## 5. Kalau ada yang tidak wajar

| Yang terlihat | Langkah |
|---|---|
| Firebase **Terputus** | Periksa alat & internet di lokasi mesin. Kalau lokasi normal, laporkan ke tim teknis. |
| Data monitoring **basi** (lewat 2 menit) | Biasanya alat di lapangan mati atau kehilangan sinyal. Hubungi Operator di lokasi. |
| AI engine **Fallback numerik** | Laporkan ke tim teknis; model perlu dimuat ulang di server. |
| Database **Gagal** | Laporkan segera. Data sesi baru berisiko tidak tersimpan. |
| Status mesin **Critical** | Hubungi Operator agar memeriksa reaktor. Admin tidak mematikan mesin dari web. |
| Angka sensor diam di satu nilai | Catat jamnya, lalu cocokkan dengan **Log koneksi sistem** untuk melihat kapan data terakhir masuk. |

Saat melaporkan, sertakan: **jam kejadian (WIB)**, **nama kartu/halaman**, dan **tulisan error apa adanya**.
