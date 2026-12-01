# Panduan Pemakaian Web AMOR

Panduan ini untuk orang yang **memakai** web AMOR sehari-hari, bukan untuk yang memasang servernya.
Tidak perlu paham pemrograman.

| Peran | Tugas utama | Panduan |
|---|---|---|
| **Admin** | Memantau kesehatan sistem & koneksi, health check mesin, mengambil rekap data | [admin.md](admin.md) |
| **Operator** | Menjalankan produksi: memantau sensor live & mengatur mesin | [operator.md](operator.md) |
| **Management** | Mencatat penjualan minyak & mengatur angka yang tampil ke publik | [manajemen.md](manajemen.md) |

Setiap peran **hanya melihat menunya sendiri**. Menu peran lain tidak muncul, dan kalau alamatnya
dibuka paksa, web otomatis mengembalikan Anda ke halaman depan milik peran Anda.

---

## 1. Cara masuk (semua peran)

1. Buka alamat ini di browser:

   ```
   https://amor.co.id/administrator/login
   ```

   > Alamat ini **tidak ada tautannya** di halaman depan amor.co.id. Simpan sebagai bookmark.
   > Mengetik `amor.co.id/login` akan menghasilkan halaman 404 — itu normal, bukan kerusakan.

2. Pada **"Masuk sebagai"**, klik peran Anda: **Admin**, **Operator**, atau **Management**.
3. Isi **Username** dan **Kata sandi** yang diberikan pengelola program.
4. Klik **Masuk**.

Setelah berhasil, Anda langsung dibawa ke halaman depan sesuai peran.

### Kalau gagal masuk

Pesan yang muncul: *"Role, username, atau kata sandi tidak sesuai."*

Pesan ini **sengaja tidak menyebut** bagian mana yang salah, supaya orang luar tidak bisa menebak-nebak
akun yang benar. Yang perlu Anda periksa:

| Periksa | Keterangan |
|---|---|
| Peran sudah benar? | Akun operator **tidak bisa** masuk lewat pilihan Admin, dan sebaliknya. Ini penyebab tersering. |
| Caps Lock / spasi | Kata sandi membedakan huruf besar-kecil. Awas spasi ikut tersalin saat *copy-paste*. |
| Sudah mencoba berkali-kali? | Maksimal **10 percobaan per menit**. Kalau muncul *"Terlalu banyak percobaan masuk"*, tunggu satu menit. |

Lupa kata sandi? Tombol **"Lupa kata sandi?"** tidak mengirim email. Kata sandi hanya bisa
direset oleh pengelola program — hubungi narahubung.

---

## 2. Tampilan dasar

- **Menu** ada di sisi kiri. Di ponsel, menu tersembunyi — ketuk ikon garis tiga (☰) di kiri atas.
- **Nama & peran Anda** ada di bagian bawah menu.
- **Keluar**: ikon pintu di samping nama Anda, di pojok kiri bawah.
- Angka memakai format Indonesia: titik untuk ribuan, koma untuk desimal (`1.240` = seribu dua ratus empat puluh; `14,5` = empat belas setengah).
- Jam memakai **WIB**.

### Sesi otomatis berakhir

Sesi masuk berlaku **12 jam**. Setelah itu web otomatis membawa Anda ke halaman masuk lagi.
Ini normal. Masuk ulang saja.

---

## 3. Arti warna status

Dipakai di banyak halaman (health check, status sistem, log):

| Warna | Status | Artinya |
|---|---|---|
| 🟢 Hijau | **Normal** | Semua dalam batas aman, tidak perlu tindakan. |
| 🟡 Kuning | **Warning** | Ada yang perlu diperhatikan, belum berbahaya. Periksa saat ada waktu. |
| 🔴 Merah | **Critical** | Ada yang melewati batas aman. Perlu diperiksa segera. |

---

## 4. Kalau web tidak bisa dibuka

Coba urut dari atas:

1. **Buka `https://amor.co.id` dulu.** Kalau halaman depan muncul, berarti server hidup dan masalahnya
   ada di alamat atau akun, bukan di server.
2. **Pakai alamat lengkap** `https://amor.co.id/administrator/login`, jangan `amor.co.id/login`.
3. **Muat ulang paksa**: `Ctrl + F5` (Windows) atau `Cmd + Shift + R` (Mac). Ini membersihkan
   sisa versi lama yang tersimpan di browser.
4. **Coba browser atau jaringan lain** (mis. data ponsel). Kalau di jaringan lain bisa, masalahnya
   di jaringan Anda, bukan di web.
5. **Kalau halaman depan pun tidak muncul**, baru laporkan ke tim teknis. Sebutkan: alamat yang dibuka,
   jam kejadian, pesan error yang tampil, dan jaringan yang dipakai.

> Khusus pengembang: alamat `localhost:5173` hanya hidup kalau server percobaan di komputer Anda
> sedang dijalankan. Itu bukan web yang dipakai pengguna.

---

## 5. Aturan akun

- **Satu orang satu akun.** Jangan dipakai bersama — semua tindakan tercatat atas nama akun itu.
- **Jangan kirim kata sandi** lewat grup WhatsApp atau catatan yang bisa dibaca orang lain.
- Akun baru atau reset sandi dibuat oleh tim teknis di server, bukan dari dalam web.
- Kalau Anda merasa kata sandi diketahui orang lain, segera minta tim teknis menggantinya.
