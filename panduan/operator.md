# Panduan Operator

Tugas Operator: **menjalankan produksi** — memantau sensor secara langsung dan mengatur mesin
(setpoint suhu, blower, feeder, alarm). Operator adalah satu-satunya peran yang bisa mengirim
perintah ke mesin.

Cara masuk ada di [README.md](README.md). Pilih peran **Operator**.

Menu Operator: **Dashboard · Monitoring & Log · Kontrol · Riwayat Gangguan**

> ⚠️ **Yang Anda ubah di menu Kontrol langsung dikirim ke mesin di lapangan.** Pastikan ada orang
> yang mengawasi reaktor sebelum mengubah apa pun.

---

## 1. Panel "Status koneksi" (ada di semua halaman)

Di bagian atas setiap halaman Operator ada panel **Status koneksi** berisi lima penanda.
Panel ini memeriksa sendiri tiap 10 detik; tombol **"Periksa koneksi"** memaksa pemeriksaan
saat itu juga. Kalau salah satu status berubah, muncul pemberitahuan singkat.

| Penanda | Keadaan sehat | Kalau bermasalah |
|---|---|---|
| **Backend** | Tersambung | *Tidak merespons* → web tidak bisa menghubungi server. Semua angka di layar sudah tidak bisa dipercaya. |
| **Firebase** | Tersambung | *Terputus* → jalur data dari mesin sedang mati. (*Simulator lokal* = data latihan, bukan mesin asli.) |
| **Database aplikasi** | Tersambung | *Terputus* → sesi produksi berisiko tidak tersimpan. |
| **Data sensor** | Terbaru | *Kedaluwarsa* → lebih dari 2 menit tidak ada data baru dari alat di lapangan. |
| **Realtime browser** | Tersambung | *Terputus* → layar tidak lagi ter-update sendiri; muat ulang halaman. |

> **Aturan praktis:** kalau **Backend**, **Firebase**, atau **Data sensor** tidak sehat, jangan
> mengambil keputusan dari angka di layar. Pantau mesin langsung di lokasi dulu.

---

## 2. Dashboard

Ringkasan cepat untuk melihat keadaan sebelum mulai bekerja.

| Bagian | Isinya |
|---|---|
| **Status mesin terkini** | Lencana Normal / Warning / Critical, plus suhu pirolisis, suhu tungku, dan status gas. Di bawahnya: jam data terakhir masuk dan status sesi (idle / running / finished). |
| **Tren produksi · yield per sesi** | Grafik yield beberapa sesi terakhir dengan garis target 70%. |
| **Kontrol aktif** | Nilai yang sedang terpasang di mesin: setpoint pirolisis & tungku, blower, feeder, alarm gas, dan mode AI feeder. Berguna untuk memastikan setelan tidak berubah tanpa sepengetahuan Anda. |
| **Alert terbaru · Health Check** | Peringatan terakhir dari sistem health check. |

Titik hijau berdenyut di kanan atas = data langsung masuk. Kalau titik itu hilang atau jam
"diperbarui" tidak bergerak, berarti koneksi data sedang terganggu — jangan ambil keputusan
berdasarkan angka yang diam.

---

## 3. Monitoring & Log

Halaman utama selama proses berjalan.

### Banner proses (paling atas)

Menampilkan sesi terakhir, lama proses berjalan, dan status: **Sedang berproduksi / Sesi selesai / Idle**.

Timer proses dihitung dari waktu mulai yang dicatat server, jadi **timer tetap benar walaupun
halaman di-refresh atau dibuka dari perangkat lain**.

### Kartu sensor

Berat sampah (beserta total masuk), berat minyak terkumpul, dan status gas MQ-2.
Kalau status gas berubah jadi **Gas terdeteksi**, periksa sekitar reaktor.

### Grafik & tabel

| Bagian | Isinya |
|---|---|
| **Tren suhu & berat selama proses** | Grafik rata-rata per menit, maksimal 30 titik terakhir. Grafik ini sengaja memakai rata-rata per menit supaya tidak naik-turun liar; kartu sensor di atasnya yang menampilkan angka seketika. |
| **Riwayat sesi produksi** | Semua sesi yang sudah selesai: sampah, minyak, yield, suhu rata-rata, durasi. |
| **Log pergerakan feeder** | Tiap feeder menyala/mati, lengkap dengan **sumber** (manual / ai / interlock) dan **alasannya**. Baris baru muncul sendiri tanpa perlu refresh. |

Satu sesi tercatat ke riwayat **saat mesin mengirim status FINISH**. Kalau mesin berhenti tanpa
FINISH, sesi itu tidak tersimpan — ini disengaja agar tidak ada data produksi palsu.

---

## 4. Kontrol

Semua yang ada di halaman ini **dikirim ke mesin**.

### 4a. Setpoint suhu

Dua kelompok: **Pirolisis (reaktor)** dan **Tungku (pembakaran)**. Masing-masing diisi
**batas bawah** dan **batas atas** dalam °C — ini "pita target" mesin.

Langkahnya:

1. Isi batas bawah dan batas atas.
2. Klik **"Simpan setpoint"**.
3. Tunggu pesan konfirmasi muncul di bawah layar.

Aturan yang ditolak sistem:

- Batas bawah **harus lebih kecil** dari batas atas.
- Nilai harus di antara **0–1200 °C**.
- Harus berupa angka bulat.

> Setpoint bukan hanya pembatas alarm. Titik tengah pita yang Anda pilih menjadi **target** bagi
> AI feeder, prediksi yield, dan penilaian health check. Mengubah setpoint berarti mengubah
> dasar penilaian ketiganya, jadi jangan diubah-ubah di tengah sesi tanpa alasan.

### 4b. Komposisi bahan baku

Isi **persen plastik** pada sampah yang dimasukkan sesi ini, lalu **Simpan**.

- Isi hanya bila alat belum mengirimkannya otomatis. Kalau lencana **Tercatat** sudah muncul,
  berarti nilainya terpakai.
- Angka ini dipakai AI sebagai salah satu masukan, **dan** disimpan bersama hasil sesi untuk
  melatih model berikutnya. Jadi mengisinya membuat AI makin akurat ke depan.
- Perkiraan kasar lebih baik daripada kosong. Kalau tidak tahu persisnya, isi perkiraan terbaik.

### 4c. Aktuator

Tiga sakelar: **Blower**, **Feeder**, dan **Alarm gas**. **Perubahan langsung diterapkan** —
tidak ada tombol simpan dan tidak ada konfirmasi.

- Kalau perintah gagal terkirim, sakelar kembali ke posisi semula dan muncul pesan gagal.
  Jangan diklik berulang-ulang; periksa dulu koneksi di Dashboard.
- **Alarm gas sebaiknya selalu aktif.** Mematikannya menghilangkan peringatan kebocoran.
- Menggerakkan feeder secara manual akan **menunda AI feeder sementara** (manual override),
  supaya AI tidak langsung menimpa perintah Anda.

### 4d. AI Feeder · ONNX + Lightweight MPC

Tiga mode:

| Mode | Yang terjadi |
|---|---|
| **OFF** | AI tidak menghitung dan tidak menggerakkan apa pun. |
| **OBSERVE** | AI menghitung rekomendasi dan menampilkannya, **tanpa** menggerakkan feeder. Aman untuk mengumpulkan data. |
| **AUTO** | **Terkunci.** Tombolnya tetap terlihat tetapi tidak dapat dipilih, karena model feeder masih berstatus alat bantu keputusan dan belum divalidasi pada mesin AMOR. Membukanya butuh keputusan tim teknis setelah uji lapangan. |

**Pakai OBSERVE untuk operasi normal.** AI menghitung rekomendasi, Anda yang memutuskan dan
menjalankan. Panel **"Status AI feeder dinamis"** menampilkan tingkat rekomendasi:

| Tingkat | Artinya untuk Anda |
|---|---|
| **MONITOR** | Tidak ada indikasi perlu menambah bahan baku. Cukup dipantau. |
| **REVIEW** | Layak diperiksa. Lihat suhu dan sisa bahan baku, lalu putuskan sendiri. |
| **PRIORITY REVIEW** | Model menyarankan penambahan bahan baku. Periksa kondisi reaktor, lalu putuskan. |
| **INHIBITED** | Rekomendasi ditahan: ada guard keselamatan (gas, suhu, mesin tidak jalan) atau data/model tidak tersedia. **Jangan** mengandalkan AI selama ini muncul. |

Tingkat ini **saran, bukan perintah**. Keputusan menambah bahan baku tetap pada Anda, dan setiap
rekomendasi perlu diperiksa dulu di lapangan.

Panel yang sama juga menunjukkan alasan keputusan terakhir, tren suhu yang dipakai, pita setpoint
aktif, dan ambang model (0,41).

> ⚠️ Model masih dilatih dari data sintetis dan koefisien MPC belum dikalibrasi pada mesin
> sungguhan. Perlakukan angkanya sebagai masukan tambahan, bukan pengganti pengamatan langsung.

---

## 5. Riwayat Gangguan

Tempat mencatat **setiap kerusakan dan perawatan** mesin. Ini bukan formalitas: catatan inilah yang
dipakai melatih penilaian kesehatan mesin oleh AI. Tanpa data ini, AI tidak bisa belajar
membedakan mesin sehat dan mesin bermasalah.

### Cara mencatat

1. Klik **Catat Gangguan**.
2. Isi **waktu kejadian** (sedekat mungkin dengan kejadian sebenarnya).
3. Pilih **bagian yang terganggu**: sensor, pemanas, feeder, kebocoran, listrik, atau lainnya.
4. Pilih **tingkat**:
   - **ringan** — tidak mengganggu produksi, cukup dicatat;
   - **sedang** — produksi terganggu atau perlu tindakan;
   - **berat** — mesin berhenti atau ada risiko keselamatan.
5. Isi **lama mesin berhenti** dalam menit (0 bila tidak sampai berhenti).
6. Isi **keterangan**: apa yang terjadi dan tindakan yang diambil.

> Tingkat **sedang** dan **berat** dihitung sebagai kejadian berisiko saat melatih model, jadi
> jangan menurunkan tingkat supaya catatan "terlihat bagus" — itu membuat AI belajar dari data yang salah.

Catat **sesegera mungkin** setelah kejadian. Kalau terlambat, tetap catat dengan waktu kejadian
yang sebenarnya, bukan waktu Anda mengisi.

Hanya admin yang bisa menghapus catatan, untuk memperbaiki salah input.

---

## 6. Urutan kerja yang disarankan

**Sebelum mulai produksi**

1. Buka **Dashboard**, pastikan status mesin dan koneksi normal (titik hijau berdenyut).
2. Buka **Kontrol**, periksa setpoint pirolisis & tungku sudah sesuai rencana, lalu isi
   **komposisi bahan baku** bila alat belum mengirimkannya.
3. Pastikan **Alarm gas aktif**.
4. Tentukan mode AI feeder (**OBSERVE** untuk pemakaian normal).

**Selama produksi**

5. Pantau **Monitoring & Log**: suhu, berat, status gas, dan timer.
6. Perhatikan **Log pergerakan feeder** — pastikan gerakannya masih wajar.

**Setelah selesai**

7. Pastikan mesin mengirim status **FINISH** supaya sesi tercatat.
8. Cek sesi terbaru sudah muncul di **Riwayat sesi produksi**.
9. Kalau ada gangguan selama sesi, catat di **Riwayat Gangguan**.

---

## 7. Kalau ada masalah

| Yang terjadi | Langkah |
|---|---|
| **Gas terdeteksi** | Periksa sekitar reaktor sesuai prosedur keselamatan. Jangan mengandalkan web saja. |
| Suhu jauh di bawah/atas target | Periksa tungku dan pasokan bahan bakar. Jangan langsung melebarkan setpoint hanya agar status terlihat normal. |
| Angka sensor diam, titik hijau hilang | Koneksi data terganggu. Angka di layar sudah tidak mewakili keadaan nyata — pantau mesin langsung di lokasi. |
| Perintah aktuator gagal terkirim | Jangan klik berulang. Periksa koneksi, lalu coba sekali lagi. Kalau tetap gagal, laporkan ke tim teknis. |
| Sesi selesai tapi tidak muncul di riwayat | Kemungkinan mesin tidak mengirim FINISH. Catat jam dan sesinya, lalu laporkan. |
| Timer kembali ke 00:00 saat produksi | Laporkan — ini seharusnya tidak terjadi lagi. |
| Mode AI tidak bisa diubah | Pastikan Anda masuk sebagai **Operator**; peran lain tidak punya hak ini. |
| Tombol **AUTO** tidak bisa diklik | Memang terkunci — lihat bagian AI Feeder. Pakai OBSERVE. |
| Rekomendasi selalu **INHIBITED** | Biasanya ada guard aktif (gas, mesin idle, suhu di luar batas) atau setpoint di luar rentang model. Alasannya tertulis di panel yang sama. |
