# Panduan Management

Tugas Management: **mencatat penjualan minyak** dan **mengatur angka data produksi yang tampil
untuk publik** di halaman depan amor.co.id.

Management tidak melihat data sensor dan tidak bisa mengendalikan mesin.

Cara masuk ada di [README.md](README.md). Pilih peran **Management**.

Menu Management: **Dashboard Penjualan · Penjualan · Data Publik**

---

## 1. Dashboard Penjualan

Halaman pertama setelah masuk. Semua angkanya mengikuti kalender, jadi **tidak perlu diubah
tiap bulan atau tiap tahun**.

| Bagian | Isinya |
|---|---|
| **Pendapatan** | Bulan yang sedang berjalan: total rupiah, jumlah liter, jumlah transaksi, dan perbandingan naik/turun terhadap bulan lalu. |
| **Tahun ini** | Total liter dan rupiah sepanjang tahun berjalan. |
| **Total keseluruhan** | Seluruh penjualan yang pernah tercatat. |
| **Penjualan per bulan** | Grafik Januari–Desember tahun ini. Bulan yang sedang berjalan ditandai warna berbeda. |
| **Transaksi terbaru** | Enam catatan terakhir. |
| **Pembeli utama** | Empat pembeli dengan nilai pembelian terbesar tahun ini. |
| **Data publik di landing page** | Angka yang saat ini tampil ke publik. Tombol **"Ubah"** membawa ke halaman Data Publik. |

Semua angka di sini dihitung dari catatan di menu **Penjualan** — tidak ada input terpisah.
Kalau ada angka yang terasa salah, perbaikannya di catatan penjualannya.

---

## 2. Penjualan

Tempat mencatat, mengubah, dan menghapus penjualan minyak.

### Mencatat penjualan baru

1. Klik **"Catat Penjualan"** di kanan atas.
2. Isi formulir:
   - **Tanggal** — bawaannya hari ini, bisa diganti.
   - **Jumlah liter** — boleh desimal, pakai koma. Contoh: `14,5`.
   - **Harga / liter** — dalam rupiah, tanpa "Rp". Contoh: `6000`.
   - **Pembeli** — ketik nama, atau pilih dari daftar nama yang pernah dipakai.
3. **Total otomatis** terhitung sendiri di bagian bawah formulir. Periksa angkanya sebelum menyimpan.
4. Klik **Simpan**.

Kolom bertanda **\*** wajib diisi. Kalau ada yang kosong atau nol, kolomnya ditandai merah dan
data tidak tersimpan.

### Mengubah & menghapus

- **Ubah**: ikon pensil di baris yang dituju. Total ikut terhitung ulang otomatis.
- **Hapus**: ikon tong sampah, lalu konfirmasi. **Tidak bisa dibatalkan.**

### Memilih periode

Dua pengatur di atas grafik:

- **Tahun** — tombol **‹** dan **›** untuk maju/mundur satu tahun, atau **ketik tahunnya langsung**
  lalu tekan Enter (bisa 2000–2100). Tombol **"Tahun ini"** muncul kalau Anda sedang melihat tahun lain.
- **Bulan** — **Setahun** atau salah satu bulan **Jan–Des**.

Bawaannya selalu **bulan yang sedang berjalan**. Tahun yang belum punya transaksi tetap boleh
dibuka — grafiknya kosong dan tabelnya menampilkan "Belum ada penjualan pada periode ini".

### Yang ditampilkan

- **Tiga kartu ringkasan**: liter terjual & pendapatan periode terpilih, plus total semua periode.
- **Grafik** 12 bulan untuk tahun terpilih; periode yang Anda pilih disorot.
- **Riwayat penjualan**: tabel periode terpilih, dengan baris total di bawahnya.

---

## 3. Data Publik

Angka besar di bagian atas halaman depan amor.co.id (contoh: *1.240 kg sampah plastik diolah*).

> Angka ini **diisi manual**, tidak dihitung otomatis dari sensor. Jadi pastikan sudah sesuai data
> produksi yang disetujui tim sebelum disimpan — begitu disimpan, **langsung terlihat publik**.

### Cara mengubah

1. Buka **Data Publik**.
2. Untuk setiap statistik, isi:
   - **Angka** — ditulis apa adanya, termasuk titik ribuan. Contoh: `1.240`.
   - **Satuan** — contoh: `kg`, `L`, `titik`. Boleh dikosongkan.
   - **Keterangan** — penjelasan singkat di bawah angka. Contoh: `Sampah plastik diolah`.
3. Atur tampilannya:
   - Centang **"Tampilkan"** untuk menayangkan; hilangkan centang untuk menyembunyikan tanpa menghapus.
   - Tombol **↑ ↓** mengubah urutan tampil.
   - Tombol **✕** menghapus statistik.
   - **"+ Tambah statistik"** menambah baris baru, **maksimal 4**.
4. Periksa panel **Pratinjau** di sebelah kanan — itu gambaran tampilannya di halaman depan.
5. Klik **Simpan**.

Tombol **Batalkan** mengembalikan ke nilai tersimpan terakhir, selama Anda belum menyimpan.

Aturannya:

- **Angka** dan **Keterangan** wajib diisi di setiap statistik.
- Minimal **satu** statistik harus ditampilkan.
- Di bawah judul kartu tertulis **siapa yang terakhir mengubah dan kapan**.

### Memastikan hasilnya tayang

Buka `https://amor.co.id` di tab baru, lalu muat ulang paksa (`Ctrl + F5`). Kalau angka lama masih
tampil, itu sisa simpanan browser — bukan berarti gagal tersimpan.

---

## 4. Kebiasaan yang disarankan

- **Catat penjualan sesegera mungkin** setelah transaksi, supaya ringkasan bulanan selalu akurat.
- **Samakan penulisan nama pembeli.** "Pengepul Pak Hadi" dan "pengepul pak hadi" dihitung sebagai
  dua pembeli berbeda di daftar Pembeli Utama. Pakai daftar saran yang muncul saat mengetik.
- **Periksa Total otomatis** sebelum menyimpan — ini penangkal salah ketik harga.
- **Perbarui Data Publik** saat ada capaian baru yang sudah disetujui tim, misalnya menjelang
  laporan atau kunjungan.
- Sebelum rapat atau laporan, buka **Dashboard Penjualan** dan pilih **Setahun** di menu Penjualan
  untuk melihat rekap satu tahun penuh.

---

## 5. Kalau ada masalah

| Yang terjadi | Langkah |
|---|---|
| Data tidak tersimpan | Periksa kolom bertanda merah. Jumlah liter dan harga harus lebih besar dari nol. |
| Angka ringkasan terasa salah | Buka periode yang dimaksud di **Penjualan** dan periksa barisnya satu per satu; semua ringkasan dihitung dari situ. |
| Pembeli muncul dua kali di Pembeli Utama | Penulisan namanya berbeda. Perbaiki lewat ikon pensil agar seragam. |
| Angka di halaman depan belum berubah | Muat ulang paksa (`Ctrl + F5`). Kalau masih sama, periksa centang **"Tampilkan"** pada statistik itu. |
| Muncul "Akses ditolak" | Anda mungkin masuk dengan peran lain. Keluar, lalu masuk ulang sebagai **Management**. |
| Salah hapus catatan | Tidak bisa dibatalkan — catat ulang datanya lewat **"Catat Penjualan"**. |
