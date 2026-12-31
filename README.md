# StokFlow — Manajemen Persediaan Offline

StokFlow adalah **aplikasi web/PWA pencatatan persediaan barang** berbahasa Indonesia yang bekerja **100% offline** di perangkat Anda. Semua data (barang, supplier, transaksi, profil usaha) tersimpan di penyimpanan lokal browser (`localStorage`) — tanpa server, tanpa akun, tanpa koneksi internet.

Bila beberapa orang atau beberapa perangkat perlu memakai **satu data toko yang sama**, StokFlow menyediakan **sinkronisasi cloud opsional** ke proyek [Supabase](https://supabase.com) milik Anda sendiri (lihat [Sinkronisasi Cloud (Opsional)](#sinkronisasi-cloud-opsional--supabase)). Aplikasi tetap berjalan penuh saat offline; sinkronisasi hanya lapisan tambahan saat online.

Cocok untuk toko, warung, koperasi, gudang kecil, atau usaha rumahan yang ingin tahu **stok tersedia, barang masuk, barang keluar, stok opname, tahun pengadaan, dan nilai persediaan** dengan rapi.

---

## Cara Menjalankan

### Cara termudah (Windows)

1. Pasang [Node.js](https://nodejs.org) (versi 18 ke atas) bila belum ada.
2. Klik dua kali **`jalankan.bat`**.
   - Server lokal berjalan di `http://localhost:4173`.
   - Browser default terbuka otomatis.
3. Hentikan aplikasi dengan menutup jendela hitam (Command Prompt) atau menekan `Ctrl + C`.

### Lewat terminal

```powershell
node server.mjs          # jalankan server
node server.mjs --open   # jalankan server + buka browser otomatis
```

Buka **http://localhost:4173** secara manual bila browser tidak terbuka.

> **Penting:** aplikasi dijalankan lewat server lokal (`http://localhost:4173`), bukan dengan mengklik `index.html` langsung (`file://`). Browser membatasi penyimpanan data dan mode offline pada `file://`, sehingga data bisa hilang. Port dapat diganti bila bentrok: `$env:PORT=4180; node server.mjs` (PowerShell) atau `set PORT=4180 && node server.mjs` (CMD).

> Server tidak membutuhkan internet sama sekali. Koneksi internet hanya diperlukan sekali bila ingin memasang aplikasi (PWA), membuka dari perangkat lain, atau memakai **sinkronisasi cloud opsional**.

---

## Memasang sebagai Aplikasi (PWA)

StokFlow dapat dipasang seperti aplikasi biasa di komputer maupun HP, lalu dibuka **tanpa internet**.

- **Chrome / Edge (komputer):** klik tombol **Install App** di kanan atas, atau ikon *install* di bilah alamat browser, lalu pilih **Install**.
- **Android (Chrome):** buka menu `⋮` → **Tambahkan ke layar utama / Install aplikasi**.
- **iPhone / iPad (Safari):** tombol **Bagikan** → **Tambahkan ke Layar Utama**.

Setelah terpasang, aplikasi berjalan di jendela sendiri (tanpa address bar) dan seluruh menu tetap berfungsi walau perangkat sedang offline. Halaman **Pengaturan → Aplikasi & mode offline** menampilkan petunjuk pemasangan.

> Jika ingin membuka StokFlow dari HP di jaringan Wi-Fi yang sama dengan komputer: jalankan `$env:HOST="0.0.0.0"; node server.mjs`, lalu buka `http://IP-KOMPUTER:4173` dari HP. Mode offline/PWA di HP membutuhkan HTTPS atau `localhost`, jadi cara ini hanya cocok untuk pemakaian daring di jaringan lokal (kamera & pemasangan PWA tidak tersedia lewat `http://` biasa).

### Membuka StokFlow di HP (HTTPS gratis)

Untuk memakai **kamera scan** dan memasang StokFlow sebagai aplikasi di HP, berkas aplikasi perlu disajikan lewat **HTTPS**. Beberapa pilihan gratis yang mudah:

1. **Netlify Drop** — buka <https://app.netlify.com/drop>, seret folder proyek StokFlow (tanpa folder pengujian/backup), tunggu hingga selesai, lalu salin alamat `https://...netlify.app` yang diberikan.
2. **Cloudflare Pages** — unggah folder yang sama lewat *Direct Upload* atau hubungkan repositori; HTTPS otomatis.
3. **GitHub Pages** — unggah isi folder ke repositori lalu aktifkan Pages; HTTPS otomatis.

Langkah di HP:

1. Buka alamat `https://...` dari hosting tadi di **Chrome (Android)** atau **Safari (iPhone)**.
2. Izinkan akses kamera saat browser meminta.
3. Pasang ke layar utama (Android: menu `⋮` → *Install aplikasi / Tambahkan ke layar utama*; iPhone: *Bagikan* → *Tambahkan ke Layar Utama*).
4. Setelah pernah dibuka saat online, aplikasi dapat dipakai **offline**; data tersimpan di perangkat tersebut.

> Hosting gratis hanya menyajikan berkas aplikasi — **data stok tidak diunggah ke hosting tersebut**. Tanpa sinkronisasi cloud, data tersimpan di masing-masing perangkat; gunakan **Backup / Pulihkan (JSON)** untuk memindahkan data antarperangkat, atau aktifkan **sinkronisasi cloud Supabase** agar semua perangkat memakai data yang sama.

---

## Fitur Lengkap

| Halaman | Isi |
|---|---|
| **Dashboard** | Ringkasan nilai persediaan, total SKU, total unit, jumlah barang perlu restok, grafik arus stok 7 hari terakhir, komposisi kategori, daftar peringatan stok menipis/habis, dan aktivitas terbaru. |
| **Barang** | Master data barang: tambah, ubah, lihat detail beserta riwayat mutasi, **cetak label barcode**, hapus, cari, filter kategori/status, urutkan. Setiap barang memiliki **kode, barcode, nama, kategori, satuan, tahun pengadaan, stok minimum, harga beli, harga jual, lokasi rak, catatan**, dan stok tersedia. |
| **Transaksi** | Buku besar semua pergerakan stok: **Barang Masuk**, **Barang Keluar** (bisa dicatat dengan **scan barcode**), **Penyesuaian**, dan **Stok Opname — Scan Beruntun**. Bisa dicari, difilter per jenis dan rentang tanggal, dilihat detailnya, serta **dibatalkan (void)** dengan stok otomatis dikembalikan. |
| **Laporan** | Analisis mutasi per barang untuk periode tertentu (Hari ini, 7 hari, 30 hari, Bulan ini, Semua, atau rentang tanggal kustom): stok awal, masuk, keluar, penyesuaian, stok akhir, nilai persediaan, potensi nilai jual, **laba kotor penjualan** (pendapatan, HPP, laba, margin), **barang lambat laku** 30/60/90 hari, ringkasan per kategori. Filter **Hanya yang bergerak**, ekspor CSV, dan **Cetak / PDF**. |
| **Supplier** | Master data pemasok: nama, kontak person, telepon, email, alamat, catatan, jumlah transaksi masuk, unit dipasok, dan pasokan terakhir. |
| **Pengaturan** | Profil usaha (nama usaha, pemilik, telepon, email, alamat, catatan kaki laporan), **sinkronisasi cloud Supabase (opsional)**, informasi aplikasi & status offline, **cadangkan/pulihkan data (JSON)** dengan **pengingat backup** bila belum pernah atau sudah 7 hari, muat ulang data contoh, dan kosongkan semua data. |

### Tahun Pengadaan Barang

Setiap barang wajib memiliki **tahun pengadaan** (tahun pembelian barang), dengan rentang **1990 sampai tahun berjalan** dan otomatis terisi tahun berjalan saat menambah barang baru.

Tahun pengadaan ditampilkan di:
- formulir tambah/ubah barang (kolom khusus dengan saran tahun),
- tabel daftar barang (kolom *Kategori & pengadaan*) dan kartu barang di HP,
- halaman detail barang,
- pencarian barang (cukup ketik tahun, misalnya `2024`),
- laporan mutasi stok (di bawah nama barang) dan ringkasan kategori,
- ekspor CSV daftar barang (kolom **Tahun Pengadaan**) dan CSV laporan,
- file backup JSON (ikut tersimpan dan dipulihkan).

Data lama atau file backup yang belum memiliki tahun pengadaan akan otomatis diberi tahun berjalan saat dimuat.

### Barcode Barang

Setiap barang wajib memiliki **satu barcode unik** (tidak membedakan huruf besar/kecil).

- **Barcode pabrik / manual:** scan atau ketik barcode kemasan (huruf, angka, dan simbol tanpa spasi, maksimal 48 karakter), misalnya `8991234567890`.
- **Barcode internal otomatis:** barang yang tidak memiliki barcode pabrik mendapat **EAN-13 internal** berawalan `200` (format `200` + 9 digit nomor urut + digit cek, contoh pertama `2000000000015`). Formulir barang baru langsung menampilkan barcode internal berikutnya; tekan **Otomatis** untuk mengisinya ulang atau kosongkan kolomnya agar dibuat otomatis saat disimpan. Nomor urut tidak pernah dipakai ulang.
- **Duplikat dicegah:** formulir memberi peringatan langsung saat barcode sudah dipakai barang lain, dan penyimpanan ditolak bila barcode ganda.
- **Data lama & backup:** barang lama atau file backup yang belum memiliki barcode otomatis dilengkapi barcode internal saat dimuat; barcode ganda di data lama diperbaiki otomatis. Barcode dan nomor urutnya ikut tersimpan di backup JSON.
- Barcode tampil di daftar barang (tabel & kartu HP), detail barang (beserta gambar Code128), pratinjau transaksi, dan kolom **Barcode** pada CSV barang. Pencarian barang maupun transaksi juga mencocokkan barcode.

### Scan Barcode (Barang Masuk & Keluar)

Tombol **Catat Transaksi** di topbar (dan di halaman Transaksi) langsung membuka formulir transaksi mode scan: barang mulai kosong dan fokus berada di kolom scan. Jenis transaksi (**Barang Masuk**, **Barang Keluar**, atau **Penyesuaian**) dipilih lewat pil di bagian atas formulir.

- **Cara scan:** fokuskan kursor ke kolom scan lalu scan dengan alat pembaca barcode USB/Bluetooth (yang bekerja seperti keyboard dan mengirim Enter), ketik barcode lalu tekan **Enter**, atau tekan tombol **Kamera** untuk memindai dengan kamera HP.
- **Barang masuk:** scan barcode yang dikenal → barang otomatis terpilih dan fokus pindah ke kolom jumlah. Bila barcode **belum terdaftar**, aplikasi menawarkan **Tambah Barang** dengan barcode hasil scan sudah terisi dan fokus di *Nama Barang*; setelah disimpan, formulir barang masuk terbuka kembali dengan barang tersebut terpilih dan fokus di kolom jumlah.
- **Barang keluar:** scan barcode → barang terpilih, jumlah otomatis **1** dan fokus di kolom jumlah; tekan **Enter** untuk menyimpan. Barang dengan stok habis (`0`) langsung ditolak, begitu pula jumlah yang melebihi stok.
- **Scan beruntun:** setelah transaksi tersimpan, formulir tetap terbuka untuk scan berikutnya. Barang dan jumlah dikosongkan, sedangkan tanggal, supplier/tujuan, nomor referensi, dan catatan dipertahankan.
- **Stok Opname — Scan Beruntun:** tombol **Stok Opname** di halaman Transaksi membuka formulir khusus hitung fisik. Scan/ketik barcode atau tekan **Kamera**, isi stok fisik, lalu **Simpan & Lanjut** (atau tekan Enter). Bila berbeda dari stok sistem, selisihnya otomatis dicatat sebagai penyesuaian beralasan *Stok opname*; bila cocok, tidak ada transaksi yang dibuat. Modal tetap terbuka dan fokus kembali ke kolom scan untuk barang berikutnya, sementara daftar sesi di bawahnya merangkum barang yang sudah dihitung beserta selisihnya. Tombol **Penyesuaian** biasa tetap tersedia untuk koreksi satu barang.
- **Pengingat restok:** saat aplikasi dibuka (sekali per hari), bila ada barang *Habis* atau *Menipis*, muncul ringkasan barang yang perlu restok dengan tombol **Lihat daftar barang** yang langsung membuka filter status tersebut.

#### Kamera HP (Android & iPhone)

- **Android (Chrome):** memakai `BarcodeDetector` bawaan browser bila tersedia (format EAN-13, EAN-8, Code128, Code39, Code93, UPC, ITF, Codabar), dengan kamera belakang dan tombol lampu kilat bila didukung perangkat.
- **iPhone / iPad (Safari):** memakai pustaka **ZXing** lokal yang sudah dibundel di `assets/js/vendor/zxing.min.js` (dimuat otomatis saat pertama kali kamera dipakai dan ikut di-cache Service Worker sehingga tetap jalan offline).
- **Penting — HTTPS:** browser hanya mengizinkan kamera pada alamat **`https://`** atau **`http://localhost`**. Dari HP, `http://IP-KOMPUTER:4173` biasa **tidak dapat membuka kamera** (dan tidak bisa dipasang sebagai PWA). Lihat [Membuka StokFlow di HP (HTTPS gratis)](#membuka-stokflow-di-hp-https-gratis).
- Saat pertama memakai kamera, izinkan akses kamera. Bila izin ditolak, kamera tidak ditemukan, atau sedang dipakai aplikasi lain, muncul pesan dan solusinya di jendela pemindai. Tutup jendela pemindai dengan tombol **X** atau **Esc** — formulir transaksi di belakangnya tidak ikut tertutup.
- Barcode yang tidak dapat dipindai (rusak/terlalu kecil) tetap bisa diketik manual di kolom scan.

### Cetak Label Barcode

- **Label tunggal:** buka detail barang → **Cetak Label**, atau dari modal label massal.
- **Label massal:** halaman **Barang** → tombol **Cetak Label** di toolbar. Cari barang, centang yang ingin dicetak (semua tercentang secara default), isi **jumlah** per barang (1–99), dan opsional centang **Sertakan harga jual**. Baris yang tersembunyi oleh pencarian otomatis tidak tercentang sehingga **yang terlihat = yang tercetak**.
- **Format:** setiap label memuat nama usaha, nama barang, barcode **Code128** (dibuat langsung oleh aplikasi sebagai SVG, tanpa internet), dan teks barcode. Opsi harga menampilkan harga jual di pojok kanan atas.
- **Ukuran kertas:** lembar **A4** berisi grid **3 kolom × 8 baris = 24 label** per halaman; tiap label ± **62 × 32,5 mm** dengan sela 2 mm. Ringkasan di bawah modal menampilkan total label dan perkiraan jumlah halaman.
- **Saat mencetak:** pilih skala **100% / Ukuran sebenarnya** (bukan *Fit to page*), matikan *header and footer* browser, dan gunakan kertas stiker A4 yang sesuai. Uji cetak di kertas biasa lebih dulu. Setelah dialog cetak ditutup, area cetak label otomatis dibersihkan dan modal tetap terbuka.

### Aturan Stok Penting

- **Stok tidak pernah negatif.** Barang keluar ditolak bila jumlah diminta melebihi stok tersedia.
- **Barang masuk** menambah stok dan dapat mencatat supplier, nomor referensi (mis. `PO-2026-014`), dan catatan.
- **Barang keluar** mengurangi stok dan mencatat tujuan/pelanggan, referensi, serta catatan.
- **Penyesuaian (stok opname)** mengisi *stok fisik* hasil hitung; aplikasi menghitung selisihnya terhadap stok sistem dan menyimpannya sebagai transaksi penyesuaian (bisa positif maupun negatif) beserta alasan.
- **Saldo awal:** saat barang baru ditambahkan dengan stok awal > 0, aplikasi otomatis membuat transaksi *Saldo Awal* agar riwayat tetap seimbang.
- **Pembatalan transaksi** mengembalikan stok ke kondisi sebelum transaksi. Pembatalan ditolak jika stok hasil transaksi tersebut sudah terpakai (misalnya barang masuk sudah sebagian terjual), sehingga stok tidak akan minus. Transaksi yang dibatalkan tetap tersimpan di riwayat dengan label *Dibatalkan* dan tidak dihitung di laporan.
- **Tanggal transaksi** tidak boleh melewati hari ini dan harus format tanggal yang valid.
- **Status stok:** *Habis* (stok ≤ 0), *Menipis* (stok ≤ stok minimum), *Aman* (di atas stok minimum).
- **Laba kotor** dihitung dari transaksi *Barang Keluar* aktif (tidak dibatalkan) memakai **snapshot harga beli & harga jual saat transaksi dicatat**; transaksi lama sebelum fitur ini memakai harga barang saat ini. Laba kotor = pendapatan − modal barang terjual (HPP), dan margin = laba kotor ÷ pendapatan.
- **Barang lambat laku** adalah barang yang masih bersisa stok tetapi tidak memiliki transaksi *Barang Keluar* aktif dalam 30, 60, atau 90 hari terakhir; nilainya dihitung dari stok × harga beli.
- **Hapus barang** juga menghapus seluruh riwayat transaksinya (aplikasi menampilkan peringatan jumlah transaksi lebih dulu).

---

## Data, Backup, dan Pemulihan

- **Lokasi data:** seluruh data tersimpan di browser yang Anda pakai (kunci `stokflow_db_v1` pada `localStorage`). Tanpa sinkronisasi cloud, data **tidak** dikirim ke internet dan **tidak** berada di folder aplikasi. Karena itu, membuka StokFlow di browser/perangkat lain akan menampilkan data yang berbeda. Untuk berbagi data antarperangkat, lihat [Sinkronisasi Cloud (Opsional)](#sinkronisasi-cloud-opsional--supabase).
- **Kapan data hilang?** Menghapus data situs (*clear browsing data / cookies & site data*) di browser, memakai mode Penjelajahan Rahasia/Incognito, atau berganti browser/perangkat. Karena itu **rutinlah mencadangkan data**.
- **Cadangkan data (Backup):** *Pengaturan → Cadangkan data → Unduh Backup*. File `stokflow-backup_YYYY-MM-DD.json` berisi seluruh barang (termasuk **barcode** dan nomor urut barcode internal), supplier, transaksi, dan profil usaha. Waktu pencadangan terakhir tercatat di halaman Pengaturan.
- **Pengingat backup:** bila data belum pernah dicadangkan atau backup terakhir sudah **7 hari** atau lebih, halaman Pengaturan menampilkan peringatan dengan tombol **Unduh Backup**, dan menu Pengaturan di sidebar diberi titik oranye. Peringatan hilang otomatis setelah backup diunduh.
- **Pulihkan data (Restore):** *Pengaturan → Pulihkan data → Pilih File*, pilih file backup `.json`. Aplikasi menampilkan ringkasan isi file (jumlah barang, supplier, transaksi) sebelum mengganti seluruh data saat ini. File yang rusak atau bukan backup StokFlow akan ditolak tanpa mengubah data. Backup lama tanpa barcode tetap dapat dipulihkan — barcode internal dibuat otomatis.
- **Muat Data Contoh** mengembalikan data demo bawaan (*Toko Sumber Rejeki*: 12 barang, 5 kategori, 4 supplier, 49 transaksi) — berguna untuk mencoba fitur.
- **Kosongkan Semua Data** menghapus barang, supplier, dan transaksi, tetapi **mempertahankan profil usaha**.

### Ekspor CSV & Cetak

- CSV memakai pemisah **titik koma (`;`)** dan **BOM UTF-8** sehingga langsung rapi saat dibuka di Excel (versi Indonesia) maupun Google Sheets. Nilai yang diawali `=`, `+`, `-`, `@` diamankan dari injeksi formula.
- **Ekspor CSV** di halaman Barang memuat kolom lengkap termasuk **Barcode** dan *Tahun Pengadaan*.
- **Ekspor CSV** di halaman Laporan mengikuti periode dan filter yang sedang aktif.
- **Cetak / PDF** membuka dialog cetak browser dengan tata letak laporan khusus (kop usaha, periode, ringkasan, tabel, ringkasan kategori, catatan kaki). Pilih *Save as PDF* untuk menyimpannya sebagai PDF.
- **Cetak label barcode** memakai tata letak khusus lembar stiker A4 (lihat [Cetak Label Barcode](#cetak-label-barcode)); pengaturan cetak laporan dan label tidak saling mengganggu.

---

## Sinkronisasi Cloud (Opsional — Supabase)

Fitur ini untuk usaha yang datanya dipakai bersama oleh **beberapa orang / beberapa perangkat** (mis. pemilik dan karyawan toko). Semua perangkat yang masuk ke **proyek Supabase yang sama** melihat dan mengubah **satu kumpulan data toko yang sama**.

StokFlow tetap **offline-first**:

- Tanpa konfigurasi Supabase, aplikasi bekerja persis seperti biasa — lokal, tanpa akun, tanpa internet.
- Setelah terhubung, semua perubahan tetap langsung disimpan di perangkat (saat offline sekalipun) dan dikirim otomatis ke cloud begitu ada koneksi.
- Sinkronisasi memakai REST API Supabase lewat `fetch` biasa — **tanpa SDK**, tanpa dependensi baru, dan tetap dimuat Service Worker untuk mode offline.

### 1. Siapkan proyek Supabase (gratis)

1. Buat akun di <https://supabase.com> lalu **New project** (pilih nama, kata sandi database, dan region terdekat, mis. *Southeast Asia (Singapore)*).
2. Buka **SQL Editor** → **New query**, tempel seluruh isi berkas **`supabase/schema.sql`** dari folder aplikasi ini, lalu klik **Run**. Skrip ini membuat tabel sinkronisasi (`sf_items`, `sf_suppliers`, `sf_transactions`, `sf_settings`, `sf_meta`), indeks unik kode/barcode, dan aturan keamanan RLS (hanya pengguna yang sudah masuk yang boleh membaca/menulis). Aman dijalankan ulang.
3. Salin dua nilai dari dashboard:
   - **Project URL** — contoh `https://abcdefgh.supabase.co` (tampil di **Project Settings → Data API** / **Integrations → Data API**).
   - **Publishable key** (atau *anon public key* di proyek lama) — tampil di **Project Settings → API Keys**; kunci publik untuk browser.
   - Jangan menyalin **Secret key** / `service_role` ke aplikasi.
4. Buka StokFlow → **Pengaturan** → kartu **Sinkronisasi cloud**:
   - tempel **URL proyek** dan **kunci anon**, klik **Simpan & Hubungkan**;
   - isi email dan kata sandi (minimal 6 karakter), lalu klik **Daftar Akun** pada perangkat pertama.
5. Di perangkat lain, ulangi langkah 4 lalu klik **Masuk** dengan akun yang sama (atau akun lain yang terdaftar di proyek tersebut).

> **Konfirmasi email:** secara bawaan Supabase meminta konfirmasi email saat pendaftaran. Buka tautan konfirmasi di kotak masuk, lalu **Masuk** di StokFlow. Bila tidak ingin repot konfirmasi, matikan **Authentication → Providers → Email → Confirm email** di dashboard Supabase sebelum mendaftarkan akun.

> **Keamanan akun:** siapa pun yang memiliki URL proyek + kunci anon dan dapat mendaftar akun baru bisa melihat data toko (aturan RLS memberi akses penuh kepada semua pengguna yang sudah masuk). Setelah semua akun toko dibuat, **nonaktifkan pendaftaran publik** di **Authentication → Sign In / Providers → matikan "Allow new users to sign up"**, dan buat akun baru lewat dashboard Supabase bila perlu. Jangan bagikan kunci `service_role` dan jangan menaruhnya di aplikasi.

### 2. Cara kerja sinkronisasi

- **Kapan berjalan:** otomatis ~1,2 detik setelah setiap perubahan lokal (tambah/edit/hapus barang, transaksi, supplier, profil), ±0,7 detik setelah aplikasi dibuka, setiap 60 detik saat aplikasi terlihat, saat kembali online, saat tab kembali aktif, dan lewat tombol **Sinkronkan Sekarang**. Tombol **Keluar** mengirim perubahan terakhir lebih dulu.
- **Lencana status di topbar & panel Pengaturan:**

  | Status | Arti |
  |---|---|
  | *Tersimpan di perangkat* | Belum dikonfigurasi — mode lokal murni. |
  | *Mode offline* | Belum dikonfigurasi dan sedang tidak ada internet. |
  | *Belum masuk* | Proyek sudah diatur, tetapi belum ada akun yang masuk. |
  | *Siap sinkron* | Sudah masuk, belum pernah sinkron. |
  | *Menyinkronkan…* | Sedang menarik & mengirim data. |
  | *Tersinkron* | Data perangkat sudah sama dengan cloud. |
  | *Offline — sinkron nanti* | Sudah masuk tetapi tidak ada internet; perubahan disimpan lokal dan dikirim otomatis nanti. |
  | *Gagal sinkron* | Sinkron gagal (server/jaringan); data lokal tetap aman. Pesan penyebab tampil di panel. |

- **Keluar** menghapus sesi akun di perangkat ini (data lokal & data cloud tetap ada). **Ganti proyek / hapus konfigurasi** menghapus URL, kunci, dan sesi di perangkat ini; data cloud tidak ikut terhapus.

### 3. Aturan penggabungan & konflik

Sinkronisasi menggabungkan data **per record** (barang, supplier, transaksi, profil) sehingga perubahan dari beberapa perangkat tidak saling menimpa secara membabi buta:

- **Last-write-wins:** setiap record memiliki stempel waktu `updatedAt`; versi dengan stempel waktu terbaru yang dipakai. Bila waktu sama, **penghapusan menang** atas perubahan, lalu dibandingkan isi record secara deterministik agar semua perangkat selalu mendapat hasil yang sama.
- **Penghapusan memakai tombstone:** barang/supplier/transaksi yang dihapus di satu perangkat ikut terhapus di perangkat lain. Menghapus barang juga menghapus seluruh transaksinya.
- **Stok selalu dihitung ulang dari buku besar transaksi.** Transaksi dari dua perangkat (mis. dua penjualan bersamaan) dijumlahkan dengan benar; transaksi yang dibatalkan (void) tetap batal di semua perangkat. `updatedAt` barang tidak berubah hanya karena ada transaksi, sehingga edit data barang dari perangkat lain tidak kalah oleh transaksi.
- **Kode barang kembar** (mis. dua perangkat membuat `BRG-001` saat sama-sama offline): yang dibuat lebih dulu mempertahankan kodenya, yang lain otomatis dinamai `BRG-001-2`, `BRG-001-3`, dst.
- **Barcode kembar:** yang lebih awal mempertahankan barcode-nya; yang lain mendapat **EAN-13 internal baru** dengan nomor urut berikutnya. Nomor urut barcode internal diambil dari nilai tertinggi di semua perangkat sehingga tidak pernah bertabrakan.
- **Profil usaha** memakai last-write-wins yang sama.
- **Pulihkan Backup, Muat Data Contoh, dan Kosongkan Semua Data bersifat mengganti data bersama.** Ketiganya dicatat sebagai penggantian resmi: record yang hilang dihapus juga di perangkat lain dan data pengganti menimpa cloud. **Hati-hati** menjalankannya pada perangkat yang sedang tersambung ke data toko bersama — seluruh anggota toko akan melihat hasilnya.
- **Perangkat baru** yang masih berisi data contoh bawaan (*Toko Sumber Rejeki*) dan belum pernah diubah otomatis **mengikuti data cloud** saat pertama kali masuk, bukan menimpanya dengan data contoh. Perangkat yang sudah dipakai mengubah data lokalnya akan menggabungkan perubahan itu sesuai aturan di atas.

### 4. Batasan paket gratis & hal penting

- Paket **Free** Supabase ($0) mencakup ±500 MB database, 50.000 pengguna aktif bulanan, 1 GB storage, dan 5 GB egress — lebih dari cukup untuk pencatatan stok toko. Paket berbayar **Pro** mulai $25/bulan.
- **Proyek gratis dijeda otomatis setelah ±1 minggu tanpa aktivitas.** Selama jeda, sinkronisasi gagal (*Gagal sinkron*), tetapi aplikasi tetap jalan offline dengan data lokal. Buka dashboard Supabase → **Restore project**, lalu tekan **Sinkronkan Sekarang** di StokFlow.
- **Tidak ada pencadangan otomatis di paket gratis.** StokFlow tetap menyediakan **Cadangkan data (JSON)** di Pengaturan — lakukan secara rutin, apalagi sebelum mengganti data atau memperbarui aplikasi. Backup JSON juga bisa dipakai tanpa sinkronisasi.
- Semua data cloud berada di proyek Supabase milik Anda (bukan server StokFlow). Hapus pengguna yang tidak lagi bekerja di Supabase → **Authentication → Users** untuk mencabut aksesnya.

---

## Tips Penggunaan

- **Cari cepat:** kotak pencarian barang mencocokkan nama, kode, **barcode**, kategori, lokasi rak, catatan, dan **tahun pengadaan**. Pencarian transaksi juga mencocokkan barcode, kode, nama barang, nomor transaksi, dan pihak. Pencarian mengabaikan huruf besar/kecil dan tanda diakritik.
- **Tautan langsung:** buka `http://localhost:4173/#/items?status=alert` untuk langsung melihat barang yang perlu restok, atau `#/reports?preset=all`.
- **Dari dashboard:** klik kartu **Perlu restok** atau tautan *Lihat daftar* untuk melihat barang menipis/habis, lalu gunakan tombol **Masuk** pada barang untuk restok cepat.
- **Pintasan di HP:** tombol **Masuk** / **Keluar** di kartu barang membuka formulir transaksi dengan barang sudah terpilih; tombol **Catat Transaksi** di topbar langsung membuka formulir mode scan (pilih Masuk / Keluar / Penyesuaian lewat pil). Kolom tanggal dan formulir menyesuaikan ukuran layar.
- **Scan cepat:** di formulir barang masuk/keluar, cukup scan lalu tekan Enter — tidak perlu menyentuh layar. Untuk barang keluar, jumlah sudah terisi `1` sehingga satu kali Enter langsung menyimpan.
- **Label harga:** cetak label tanpa harga untuk stiker rak, atau centang *Sertakan harga jual* untuk label display.
- **Format angka & mata uang:** Rupiah (`Rp 5.769.000`), desimal memakai koma (`12,5`), tanggal dan hari dalam bahasa Indonesia.

---

## Struktur Proyek

```text
├── index.html                  Kerangka aplikasi (shell PWA)
├── manifest.webmanifest        Manifest PWA (nama, ikon, pintasan)
├── sw.js                       Service Worker — cache app shell untuk mode offline
├── server.mjs                  Server statis lokal tanpa dependensi (port 4173)
├── jalankan.bat                Peluncur satu klik untuk Windows
├── assets/
│   ├── css/styles.css          Seluruh gaya tampilan (responsif + gaya cetak)
│   ├── js/
│   │   ├── app.js              Logika aplikasi: rute, modal, form, scan, label, ekspor, backup, panel sinkronisasi
│   │   ├── store.js            Lapisan data: validasi, barcode, persistensi, laporan, seed demo, tombstone
│   │   ├── sync.js             Sinkronisasi cloud Supabase: klien REST/GoTrue, penggabungan LWW, pengontrol
│   │   ├── barcode.js          EAN-13 internal, encoder Code128 (SVG), pemindai kamera
│   │   ├── views.js            Template HTML tiap halaman (termasuk panel sinkronisasi)
│   │   ├── utils.js            Format angka/tanggal, CSV, unduh file, status stok
│   │   ├── icons.js            Kumpulan ikon SVG inline
│   │   └── vendor/zxing.min.js Pustaka pemindai ZXing (lokal, untuk fallback kamera iPhone/Safari)
│   ├── fonts/                  Font Plus Jakarta Sans (lokal, untuk offline)
│   └── icons/                  Ikon PNG (192, 512, maskable, apple-touch) & SVG
├── supabase/schema.sql         Skrip SQL Supabase: tabel, indeks unik, RLS, hak akses (jalankan sekali di SQL Editor)
├── tests/store.test.mjs        Pengujian otomatis lapisan data, barcode, Code128, backup, CSV, stempel waktu (node:test)
├── tests/sync.test.mjs         Pengujian otomatis penggabungan konflik, tombstone, klien & pengontrol sinkronisasi (node:test)
└── README.md
```

Teknologi: **HTML, CSS, dan JavaScript (ES Modules) murni tanpa framework**. Tidak perlu `npm install`, tidak ada proses build, dan tidak ada permintaan ke server pihak ketiga saat aplikasi berjalan. Satu-satunya pustaka pihak ketiga adalah **ZXing** (`assets/js/vendor/zxing.min.js`, lisensi Apache 2.0) yang dibundel lokal dan hanya dimuat saat kamera dipakai pada browser tanpa `BarcodeDetector` bawaan (mis. iPhone/Safari). Encoder Code128 dan EAN-13 dibuat sendiri di `barcode.js`.

---

## Pengujian

```powershell
node --test tests/store.test.mjs tests/sync.test.mjs
# store.test.mjs : 39 pengujian — data, laporan, backup, CSV, barcode, Code128 (didekode ulang dengan ZXing), stempel waktu & tombstone
# sync.test.mjs  : 25 pengujian — validasi konfigurasi, LWW, tombstone, hitung ulang stok, kode/barcode kembar, pengontrol + server Supabase tiruan
```

Semua berkas JavaScript juga dapat diperiksa sintaksnya dengan `node --check assets/js/app.js` (dan berkas JS lainnya). Sinkronisasi diuji tanpa proyek Supabase asli memakai server HTTP tiruan (GoTrue + PostgREST) dan pengujian browser end-to-end dua perangkat; pengujian ke proyek Supabase sungguhan dilakukan manual dengan langkah pada bagian [Sinkronisasi Cloud](#sinkronisasi-cloud-opsional--supabase).

---

## Pemecahan Masalah

| Gejala | Penyebab & solusi |
|---|---|
| Halaman tampil tanpa gaya atau kosong | Pastikan dibuka lewat `http://localhost:4173`, bukan `file://`. Hapus cache keras dengan `Ctrl + F5`. |
| `Port 4173 sudah dipakai` | Ada proses lain di port tersebut. Jalankan dengan port lain: `$env:PORT=4180; node server.mjs`. |
| Data tidak muncul di browser lain | Tanpa sinkronisasi, data tersimpan per browser/perangkat — gunakan **Backup** lalu **Pulihkan** di browser tujuan, atau aktifkan **Sinkronisasi cloud** dan masuk dengan akun yang sama di kedua perangkat. |
| Sinkron gagal: "Tabel sinkronisasi belum ada di Supabase…" | Berkas `supabase/schema.sql` belum dijalankan di proyek tersebut. Buka SQL Editor Supabase, jalankan skripnya, lalu **Sinkronkan Sekarang**. |
| Sinkron gagal: "Akses ditolak oleh aturan keamanan Supabase (RLS)…" | Jalankan ulang `supabase/schema.sql` (bagian RLS & grant) atau pastikan memakai kunci **anon/publishable**, bukan kunci lain. |
| Sinkron gagal: "Email belum dikonfirmasi…" | Buka tautan konfirmasi di kotak masuk email, atau minta admin menonaktifkan *Confirm email* di Supabase, lalu **Masuk** lagi. |
| Sinkron gagal: "Sesi berakhir. Silakan masuk kembali." | Sesi login kedaluwarsa/dicabut. Masukkan email & kata sandi lagi di **Pengaturan → Sinkronisasi cloud**. Data lokal tidak terhapus. |
| Sinkron gagal: "Server Supabase sedang bermasalah" / "Tidak dapat terhubung ke Supabase" | Periksa koneksi internet, pastikan URL proyek benar, dan cek dashboard Supabase — proyek gratis yang lama tidak aktif bisa **dijeda** dan perlu di-**Restore**. Data lokal tetap aman; kirim ulang dengan **Sinkronkan Sekarang**. |
| Lencana "Belum masuk" muncul padahal sudah pernah masuk | Sesi di perangkat ini dihapus (mis. setelah keluar atau sesi dicabut). Cukup **Masuk** lagi dengan akun yang sama. |
| Kode barang berubah menjadi `BRG-001-2` | Ada barang lain dengan kode sama yang dibuat lebih dulu dari perangkat lain saat offline. Ini otomatis dan disengaja agar kode tetap unik; silakan ubah kodenya bila perlu. |
| "Muat Data Contoh" / "Pulihkan Backup" mengubah data di perangkat lain | Ketiganya (termasuk **Kosongkan Semua Data**) adalah penggantian data bersama yang disengaja dan ikut tersinkron. Bila tidak diinginkan, pulihkan dari backup JSON yang benar. |
| Perubahan kode tidak langsung tampil | Service Worker menyajikan aset dari cache lalu memperbarui di latar belakang. Muat ulang sekali lagi (`Ctrl + F5`) atau hapus cache situs. |
| Tombol Install tidak muncul | Pasang lewat menu browser (*Install app* di bilah alamat / *Tambahkan ke layar utama*). Tombol **Install App** di aplikasi juga menampilkan petunjuk manual. |
| Kamera tidak bisa dibuka / muncul pesan "Kamera memerlukan koneksi aman" | Kamera hanya berjalan di `https://` atau `http://localhost`. Bila menguji dari HP lewat `http://IP-KOMPUTER:4173`, unggah aplikasi ke hosting HTTPS gratis (lihat [Membuka StokFlow di HP (HTTPS gratis)](#membuka-stokflow-di-hp-https-gratis)). |
| Izin kamera ditolak / kamera sedang dipakai | Klik ikon gembok di bilah alamat → izinkan Kamera, muat ulang halaman. Tutup aplikasi/tab lain yang memakai kamera. Sementara itu barcode tetap bisa diketik manual di kolom scan. |
| Pesan "Pemindai gagal dimuat" | Pustaka ZXing belum masuk cache. Buka StokFlow sekali saat online (atau muat ulang saat online), lalu coba scan lagi. |
| Label tidak pas dengan kertas stiker | Pastikan skala cetak **100% / Ukuran sebenarnya**, matikan *header and footer*, dan pilih kertas A4. Ukuran label ± 62 × 32,5 mm (3 kolom × 8 baris). Uji di kertas biasa lebih dulu. |
| `node` tidak dikenali | Pasang Node.js dari <https://nodejs.org>, tutup lalu buka kembali Command Prompt, kemudian jalankan `jalankan.bat`. |

---

## Privasi

StokFlow tidak memiliki server, analitik, iklan, atau pelacakan. **Tanpa sinkronisasi cloud, tidak ada data yang meninggalkan perangkat Anda.** Semua berkas (font, ikon, kode) tersedia lokal sehingga aplikasi berfungsi penuh tanpa internet.

Bila Anda mengaktifkan **sinkronisasi cloud opsional**, data toko (barang, supplier, transaksi, profil usaha) serta email akun disimpan di **proyek Supabase milik Anda sendiri** dan dikirim langsung dari browser ke proyek tersebut — bukan melalui server StokFlow. Kunci anon Supabase tersimpan di perangkat dan memang dirancang publik; keamanan data dijaga oleh aturan RLS (hanya pengguna yang sudah masuk yang boleh mengakses) dan pengelolaan akun di dashboard Supabase. Nonaktifkan pendaftaran publik setelah semua akun toko dibuat, dan hapus pengguna di Supabase untuk mencabut akses.

StokFlow v1.0.0 — dibuat untuk pencatatan persediaan yang sederhana, cepat, dan bisa diandalkan.
