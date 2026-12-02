# Dreamy Laundry POS

Aplikasi point-of-sale untuk **Dreamy Laundry** (Pak Ali) — pencatatan transaksi kasir,
pelacakan status cucian, dan riwayat nota. Frontend satu halaman tanpa build step,
REST API Express + PostgreSQL.

| | |
|---|---|
| Aplikasi | https://dreamylaundry.netlify.app |
| API | https://dreamylaundry.vercel.app · health check `/health` → `{"ok":true}` |
| Database | PostgreSQL (Neon, project `Dreamy Laundry`) |
| Akun uji | `owner` (Owner) · `rina` (Kasir) |
| Board & dokumen | [Trello backlog](https://trello.com/b/VseRr2KE/pos-dreamy-loundry-product-backlog) · [Sprint 0](https://docs.google.com/document/d/1X05nZ5JwOL9DbZ9Me4fCcgZbCAVaqMD1qTfxfSkIXKU/edit) · [Sprint 1 & Retrospektif](https://docs.google.com/document/d/1wSPVHvWv-QhKs1xSpf_1-uTe-Ys_n7I8XWsrBHfVMk8/edit) |

**Daftar isi** — [Arsitektur](#arsitektur) · [Status fitur](#status-fitur) · [Struktur repo](#struktur-repo) ·
[Jalankan lokal](#jalankan-lokal) · [API](#api) · [Aturan bisnis](#aturan-bisnis--validasi) ·
[Migrasi DB](#migrasi-database) · [Deploy](#deploy) · [QA](#pengujian) · [Troubleshoot](#troubleshooting) · [Catatan repo](#catatan-repo) · [Tim](#tim)

---

## Arsitektur

```
Browser (tablet kasir)
   │  fetch, Authorization: Bearer <token>
   ▼
web/index.html  ──►  window.API_URL = https://dreamylaundry.vercel.app
   (Netlify, tanpa build)          │
                                   ▼
                     API Express di Vercel (serverless, root dir: api)
                       helmet · CORS · zod · JWT 12 jam · pool pg
                                   │
                                   ▼
                     Neon PostgreSQL — orders, order_items, customers,
                     services, aromas, users, order_status_log, v_receivables
```

- `web/config.js` menentukan mode: `window.DEMO = true` menjalankan aplikasi dengan data tiruan
  offline (tidak perlu API), `false` memakai API sungguhan. `config.local.js` (gitignored)
  bisa dipakai untuk override alamat API saat development.
- Semua uang dihitung ulang di server dari harga di `services`; nilai dari frontend tidak dipercaya.
- Nama & harga layanan disalin ke `order_items` saat nota dibuat, sehingga nota lama tidak berubah
  kalau tarif diubah nanti.

## Status fitur

| Modul | Status | Catatan |
|---|---|---|
| Login & peran (owner / kasir) | ✅ jalan | token JWT 12 jam, rate limit login 10×/15 menit per IP |
| Pencatatan Transaksi (Kasir) | ✅ jalan | cari/daftar pelanggan, kategori & filter harga, timbangan kg, satuan `pcs`, catatan, diskon (0/5/10 %), metode pengambilan & pembayaran, cetak struk/PDF |
| Status Pesanan (Kanban) | ✅ jalan | 4 kolom: Antrian → Proses → Siap Diambil → Sudah Diambil (hari ini); jumlah potong, pelabelan rak, pembayaran saat serah terima |
| Riwayat Transaksi | ✅ jalan | preset rentang (Hari Ini / 7 Hari / 30 Hari / Semua, default **7 Hari**), pencarian langsung tanpa Enter, paginasi 50 nota, ringkasan nilai & piutang, detail + cetak, empty-state menjelaskan filter aktif |
| Dashboard statistik & piutang | 🧪 perlu uji QA | `GET /stats/dashboard?from=&to=` sudah tersedia (owner only); angka belum dicocokkan dengan Riwayat |
| Layanan & Pengaturan Harga | 🧪 perlu uji QA | `POST`/`PATCH /services` & `GET /services?all=1` sudah ada; katalog tarif wawancara masuk lewat migrasi `005` |
| Struk digital WhatsApp/Email | ⏸ ditunda | CR-05 |

## Struktur repo

```
dreamylaundry/
├── api/                    REST API + skema database  → deploy Vercel (root directory: api)
│   ├── src/server.js       route, auth, validasi, error handler
│   ├── src/db.js           pool pg (DATABASE_SSL opsional)
│   ├── src/migrate.js      pemroses db/migrations + seed (tabel schema_migrations)
│   ├── db/migrations/      001_init.sql … 004_jumlah_pakaian.sql
│   ├── db/seed.sql         6 layanan + 4 aroma
│   ├── db/seed_demo.sql    4 pelanggan contoh (opsional)
│   ├── vercel.json         semua route → src/server.js (@vercel/node)
│   ├── docker-compose.yml  alternatif Postgres + API sekali jalan
│   ├── Dockerfile          alternatif deploy ke VPS/Docker
│   └── package.json        Node >= 20, ESM
├── web/                    frontend kasir  → deploy Netlify (branch main, publish: web)
│   ├── index.html          seluruh UI (HTML + CSS + JS) dalam satu berkas
│   └── config.js           window.DEMO, window.API_URL
├── netlify.toml            publish = "web"
└── DEPLOY.md               catatan deploy Sprint 1 (masih merujuk Render — lihat bagian Deploy)
```

> Root repo masih menyimpan salinan lama (`/src`, `/db`, `/package.json`, `/we`, `render.yaml`).
> Yang dipakai sekarang hanya `api/` dan `web/`. Penjelasan lengkap kenapa salinan itu ada dan
> apa risikonya: [Catatan repo](#catatan-repo).

## Teknologi

Node 20+ · Express 4 · `pg` 8 · `zod` (validasi input) · `jsonwebtoken` · `bcryptjs` · `helmet` · `cors`
· PostgreSQL 16 (Neon) · frontend vanilla HTML/CSS/JS (tanpa framework, tanpa bundler)

## Jalankan lokal

**Prasyarat:** Node 20+, akses ke satu database PostgreSQL (Neon atau lokal).

```bash
git clone https://github.com/alphacarinaee/dreamylaundry.git
cd dreamylaundry/api
cp .env.example .env          # isi DATABASE_URL, JWT_SECRET, OWNER_PASSWORD, KASIR_PASSWORD
npm install
npm run seed                  # migrasi + 6 layanan + 4 aroma + akun owner & rina
npm run dev                   # http://localhost:3000/health
```

Lalu arahkan frontend ke API lokal — buat `web/config.local.js` (sudah gitignored):

```js
window.DEMO = false;
window.API_URL = "http://localhost:3000";
```

Buka `web/index.html` (mis. `npx serve web`) dan login sebagai `owner` atau `rina`.

### Variabel lingkungan

| Variabel | Wajib | Contoh / arti |
|---|---|---|
| `DATABASE_URL` | ✅ | connection string PostgreSQL (Neon, bentuk pooled) |
| `DATABASE_SSL` | untuk Neon | `true` — menyalakan TLS pada pool `pg` |
| `JWT_SECRET` | ✅ | string acak, minimal 24 karakter; server menolak start kalau kurang |
| `OWNER_PASSWORD` / `KASIR_PASSWORD` | saat `seed` | minimal 8 karakter, dibuat acak |
| `CORS_ORIGIN` | setelah go-live | alamat frontend persis, tanpa `/` di ujung; default `*` |
| `PORT` | opsional | default `3000` (tidak dipakai di Vercel) |

### Skrip

| Perintah | Fungsi |
|---|---|
| `npm run dev` | mulai API dengan membaca `.env` |
| `npm run migrate` | terapkan migrasi yang belum tercatat di `schema_migrations` |
| `npm run seed` | migrasi + data katalog + akun (password dari `.env`) |
| `npm run seed:demo` | `seed` + 4 pelanggan contoh |
| `npm start` | migrate lalu jalankan server (cara lama untuk Docker/VPS) |

## API

Semua endpoint (kecuali `/health` dan `POST /auth/login`) membutuhkan header
`Authorization: Bearer <token>`. Token berlaku 12 jam; kalau expired atau role tidak cocok,
frontend melakukan logout otomatis dan menampilkan "Sesi berakhir, silakan login lagi".

| Method | Path | Akses | Fungsi |
|---|---|---|---|
| `GET` | `/health` | publik | cek API + database → `{"ok":true}` |
| `POST` | `/auth/login` | publik | `{username,password}` → `{token,user}` (rate limit 10×/15 mnt per IP) |
| `GET` | `/services` | login | katalog layanan aktif (harga, unit, kategori, estimasi jam) |
| `GET` | `/aromas` | login | katalog aroma aktif |
| `GET` | `/customers?q=` | login | cari nama/HP, maksimal 20 baris |
| `POST` | `/customers` | login | daftarkan pelanggan (nama ≥ 2 huruf, HP 10–16 digit) → `201` |
| `POST` | `/orders` | login | buat nota; `is_draft:true` untuk simpan sementara |
| `GET` | `/orders?status=&paid=&q=&from=&to=&drafts=&limit=&offset=` | login | data Kanban & Riwayat (limit maks 200) |
| `GET` | `/orders/:id` | login | detail nota — menerima `id` angka atau `order_no` |
| `PATCH` | `/orders/:id/status` | login | maju satu tahap; bisa sertakan `garment_count`, `shelf_code`, `payment` |
| `PATCH` | `/orders/:id` | login | koreksi nota dari Riwayat: catatan, jumlah potong, diskon, metode pengambilan/alamat, dan `mark_paid` |
| `GET` | `/stats/summary` | owner & kasir | KPI: jumlah nota, lunas, pendapatan, piutang |

**Contoh — masuk, lalu buat nota 4,5 kg Cuci Komplit Reguler + 1 Bed Cover King**

```bash
TOKEN=$(curl -s -X POST https://dreamylaundry.vercel.app/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"owner","password":"<KASIR/OWNER_PASSWORD>"}' | jq -r .token)

curl -s -X POST https://dreamylaundry.vercel.app/orders \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"aroma_id":1,"payment_method":"tunai","paid_amount":70000,
       "fulfillment":"ambil","discount_pct":0,
       "items":[{"service_id":1,"qty":4.5},{"service_id":5,"qty":1}]}'
```

**Contoh — alur Kanban**

```bash
# Antrian -> Proses (jumlah potong wajib, 1..999)
curl -s -X PATCH https://dreamylaundry.vercel.app/orders/12/status \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"proses","garment_count":18,"shelf_code":"A-07"}'

# Siap -> Diambil untuk nota yang masih belum lunas (sekaligus pembayaran)
curl -s -X PATCH https://dreamylaundry.vercel.app/orders/12/status \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"diambil","payment":{"method":"tunai","paid_amount":61500}}'
```

### Endpoint Sprint 3 dan statusnya

Dashboard serta Layanan & Harga (rente komit `3b10c65` → `5b68202`) sudah punya penyandi di API:

| Dipanggil dari | Permintaan | Status |
|---|---|---|
| Dashboard | `GET /stats/dashboard?from=&to=` | ✅ tersedia, `auth('owner')` |
| Layanan & Harga | `GET /services?all=1` | ✅ berfungsi — tapi sejak `a63be2a` tidak dibatasi role, kasir juga bisa melihat layanan nonaktif |
| Layanan & Harga | `POST /services` (Tambah Layanan) | ✅ `auth('owner')` |
| Layanan & Harga | `PATCH /services/:id` (ubah tarif / aktif-nonaktif) | ✅ `auth('owner')` |
| Riwayat | `PATCH /orders/:id` (koreksi nota) | ✅ tersedia, belum dibatasi role |

## Aturan bisnis & validasi
Aturan berikut dijaga di **database** (trigger `orders_guard`) dan divalidasi ulang di API
dengan `zod`, sehingga tidak bisa dilewati oleh klien:

- Status hanya boleh maju: `antrian → proses → siap → diambil`.
- Nota belum lunas tidak boleh berpindah ke `diambil` tanpa body `payment`; untuk metode `tunai`,
  `paid_amount` (uang diterima) tidak boleh kurang dari `total`.
- Masuk tahap `proses` mewajibkan `garment_count` (1–999 potong) — sesuai CR-01: jumlah pakaian
  diisi petugas saat memilah.
- `fulfillment: "antar"` mewajibkan `delivery_address` minimal 5 karakter.
- Nomor HP divalidasi `^[0-9+ -]{10,16}$`; duplikat dibalas `409`.
- Nomor nota harian `DL-YYMMDD-0001`, urutannya reset tiap hari (WIB) dan tidak pernah berbenturan
  walau transaksi harian melebihi 9.999.
- `discount_pct` dibatasi 0–100 %, `qty` per baris 0 < qty ≤ 999, maksimal 30 baris per nota.
- Subtotal/total dihitung server dari `services.price`. Layanan dengan `price = 0` (mis.
  "Custom (Baju Satuan, Jas, dan Lainnya)") memakai harga manual dari field `custom_price` per baris;
  kalau harga manual kosong pesanan ditolak `400 Isi harga manual untuk <nama>`. Nilai
  `custom_price` untuk layanan berkatalog diabaikan (tetap memakai tarif `services.price`).
- Nama, harga, dan unit layanan disalin ke `order_items` (nota historis tetap konsisten).
- Setiap perpindahan status tercatat di `order_status_log` beserta siapa yang mengubah.
- Badan permintaan dibatasi 100 KB; `helmet` menyalakan header keamanan standar.

## Migrasi database

`src/migrate.js` menjalankan berkas `api/db/migrations/*.sql` secara terurut, tiap berkas dalam satu
transaksi dan dicatat di tabel `schema_migrations`, sehingga aman dijalankan berulang.

| Berkas | Isi |
|---|---|
| `001_init.sql` | tabel `users`, `customers`, `services`, `aromas`, `orders`, `order_items`, `order_status_log`; enum; trigger guard & log; view `v_receivables` |
| `002_nomor_nota_harian.sql` | tabel `order_no_daily` + generator nomor nota `DL-YYMMDD-0001` |
| `003_metode_pengambilan.sql` | enum `fulfillment_method` (`ambil`/`antar`) + `orders.fulfillment`, `orders.delivery_address` |
| `004_jumlah_pakaian.sql` | kolom `orders.garment_count` (1–999, kosong untuk pesanan lama) |
| `005_katalog_tarif_wawancara.sql` | katalog 13 layanan sesuai hasil wawancara; 6 layanan lama dinonaktifkan (tidak dihapus, masih dirujuk `order_items.service_id`) |
| `db/seed.sql` | 6 layanan + 4 aroma (idempotent, `ON CONFLICT DO NOTHING`) |
| `db/seed_demo.sql` | 4 pelanggan contoh (opsional, untuk uji) |

```bash
cd api
npm run migrate      # hanya migrasi
npm run seed         # migrasi + katalog + akun owner & rina
npm run seed:demo    # tambah pelanggan contoh
```

## Deploy

Kondisi aktif saat ini: **Netlify (web) ↔ Vercel (API) ↔ Neon (PostgreSQL)**.

### 1. Database — Neon

1. Buat project **Dreamy Laundry** di neon.tech, salin *connection string* pooled.
2. Dari laptop, jalankan seed sekali terhadap database itu (server Vercel **tidak** menjalankan
   migrasi otomatis):
   ```bash
   cd api && cp .env.example .env   # isi DATABASE_URL + DATABASE_SSL=true + JWT_SECRET + password
   npm install && npm run seed
   ```
3. Catatan: `DATABASE_SSL=true` menyalakan TLS pada pool `pg`; string Neon memakai port 5432 (pooled).

### 2. API — Vercel (root directory `api`)

1. Import repo `alphacarinaee/dreamylaundry`, **Root Directory = `api`**, Framework Preset: Other.
   `api/vercel.json` sudah memetakan semua route ke `src/server.js` lewat `@vercel/node`.
2. Environment Variables: `DATABASE_URL`, `JWT_SECRET` (≥ 24 karakter, acak),
   `CORS_ORIGIN` = `https://dreamylaundry.netlify.app`, `DATABASE_SSL=true`.
3. Deploy, lalu pastikan `https://dreamylaundry.vercel.app/health` mengembalikan `{"ok":true}`.
   `src/server.js` hanya memanggil `app.listen` ketika `process.env.VERCEL` kosong, sehingga
   fungsi serverless tetap berjalan.

### 3. Frontend — Netlify

1. Site terhubung ke repo branch `main`, **Base directory = `web`** (`netlify.toml` menyetel
   `publish = "web"`). Push ke `main` = deploy otomatis.
2. `web/config.js` berisi `window.DEMO = false` dan `window.API_URL = "https://dreamylaundry.vercel.app"`
   (tanpa `/` di akhir). Untuk uji lokal gunakan `web/config.local.js` yang tidak ikut ke git.
3. Cek CORS di konsol browser setelah deploy pertama.

### Alternatif: Docker / VPS

```bash
cd api
cp .env.example .env          # DB_PASSWORD, JWT_SECRET, CORS_ORIGIN, OWNER_PASSWORD, KASIR_PASSWORD
docker compose up -d --build  # api di host:3001 -> container:3000, database postgres:16 host:5432
docker compose exec api node src/migrate.js --seed
docker compose exec db pg_dump -U laundry dreamy_laundry > backup.sql
```

Taruh reverse proxy HTTPS (Caddy/Nginx) di depan port 3001. `render.yaml` di root repo adalah sisa
percobaan deploy sebelumnya dan **tidak dipakai lagi**.

## Pengujian

Lingkungan pengujian: https://dreamylaundry.netlify.app, akun `owner` dan `rina`, di tablet yang akan
dipakai toko. Perbarui status card di [Trello](https://trello.com/b/VseRr2KE/pos-dreamy-loundry-product-backlog)
(`To Do` → `Progress` → `Testing` → `Done`) sambil mencentang checklist DoD.

Alur inti yang harus lulus sebelum sprint ditutup:

| # | Uji | Hasil yang benar |
|---|---|---|
| 1 | `owner` login / password salah | salah → pesan error; benar → menu Dashboard & Layanan & Harga terlihat |
| 2 | `rina` (kasir) login | menu owner tidak tampil |
| 3 | Ketik `sis` di kolom cari pelanggan | daftar pelanggan cocok muncul tanpa menekan tombol |
| 4 | `+ Pelanggan Baru` dengan HP 5 digit, lalu HP valid | ditolak dengan pesan, lalu tersimpan & otomatis terpilih |
| 5 | Timbang 4,5 kg + Cuci Komplit Reguler | subtotal Rp 31.500 |
| 6 | Bed Cover King + tunai, tombol `70k` | total Rp 61.500, kembalian Rp 8.500 |
| 7 | Simpan nota | muncul nomor `DL-YYMMDD-NNNN`; data masuk tabel `orders` di Neon; tombol **Cetak Struk / PDF** menghasilkan struk rapi |
| 8 | Kanban: Antrian → **Mulai Proses** tanpa jumlah potong | ditolak: "Isi jumlah pakaian (1 sampai 999 potong)" |
| 9 | Isi jumlah potong → Proses → Siap | kartu pindah kolom, `garment_count` & rak tersimpan |
| 10 | Nota `nanti`/belum lunas → Serahkan | form pembayaran muncul; tunai kurang → ditolak; sukses → lunas + kembalian |
| 11 | Nota `antar` yang lunas → **Tandai Terkirim** | kolom "Sudah Diambil (hari ini)" bertambah; hanya nota hari itu tampil |
| 12 | Riwayat: filter tanggal terbalik (awal > akhir) | pesan "Tanggal awal tidak boleh setelah tanggal akhir", tanpa request sia-sia |
| 13 | Riwayat: > 50 nota | tombol **Muat lebih banyak** bekerja, ringkasan KPI sesuai nota termuat |
| 14 | Matikan jaringan lalu simpan | pesan "Tidak bisa terhubung ke server…" dan nota tidak hilang setengah jalan |
| 15 | Owner membuka **Dashboard** | data periode tampil; cocokkan `Pendapatan Periode` dengan total di Riwayat untuk rentang yang sama |
| 16 | Owner membuka **Layanan & Harga** → ubah tarif / tambah layanan | tersimpan; nota lama tidak berubah harganya (snapshot di `order_items`) |
| 17 | **TC-034** — pilih layanan kiloan, lalu ubah timbangan (tombol atau kolom Kg) | ✅ diperbaiki: qty, badge kartu, dan total ikut tanpa klik layanan ulang (4,5 kg → Rp 22.500; 6 kg → Rp 30.000) |
| 18 | Berat dicas ulang ke **0 kg** lalu Simpan | ✅ ditolak: "Berat 0 kg — atur timbangan dulu, atau hapus layanan kiloan" |
| 19 | **TC-036** — filter harga layanan | ✅ diperbaiki: "< Rp 10.000" | "Rp 10.000 – 20.000" | "> Rp 20.000" tanpa tumpang tindih |
| 20 | **Nota custom** — layanan Custom diisi Rp 17.000, tunai Rp 20.000 | total Rp 17.000, `order_items.unit_price` 17000, kembalian Rp 3.000; tanpa harga manual → `400 Isi harga manual untuk …` |
| 21 | **Regresi Riwayat** — ada nota dibuat kemarin, buka Riwayat hari ini | ✅ diperbaiki: default rentang kini **7 Hari** (sebelumnya hanya hari ini, sehingga nota lama tampak "tidak terdeteksi") |

## Troubleshooting

| Gejala | Penyebab umum / perbaikan |
|---|---|
| "Tidak bisa terhubung ke server" | `API_URL` salah/tanpa `https`, atau fungsi Vercel belum deploy |
| CORS error di konsol | `CORS_ORIGIN` di Vercel tidak sama persis dengan alamat Netlify (boleh daftar dipisah koma) |
| Login selalu gagal | seed belum dijalankan ke Neon yang sama, atau password saat seed berbeda |
| Server menolak start | `JWT_SECRET` kosong / < 24 karakter |
| Tabel tidak ada / kolom hilang | migrasi belum jalan: `cd api && npm run migrate` |
| Nomor nota bentrok | `002_nomor_nota_harian.sql` belum diterapkan pada database tersebut |

## Catatan repo

### Kenapa ada `/src` dan `/db` di root padahal sudah ada `/api/src` & `/api/db`?

Repo ini dulunya hanya berisi database + API. Ketika struktur dipindah ke `api/` dan frontend
ditambah di `web/`, salinan lamanya tidak ikut dihapus. Jadi kedua folder itu bukan duplikat sinkron
melainkan **versi lama yang tertinggal** dan sudah tidak dipakai deploy (Vercel memakai root directory
`api`, Netlify memakai `web`).

| Berkas di root | Dibanding `api/` |
|---|---|
| `src/db.js`, `src/migrate.js` | identik |
| `src/server.js` | **basi** — tidak menulis `fulfillment` / `delivery_address` / `garment_count`, tidak menolak status `proses` tanpa jumlah potong, tidak punya `export default app` + guard `VERCEL` (tidak akan jalan sebagai fungsi serverless), dan CORS default masih array |
| `db/migrations/` | **basi** — hanya `001_init.sql`; `002_nomor_nota_harian`, `003_metode_pengambilan`, `004_jumlah_pakaian` hanya ada di `api/db/migrations/` |
| `package.json`, `package-lock.json`, `Dockerfile` | identik |
| `docker-compose.yml` | beda — root memetakan `3000:3000`, `api/` memetakan `3001:3000` |

Risikonya nyata, bukan cuma soal estetika:
- `npm run dev` dari root menjalankan API lama → nota tanpa metode pengambilan & jumlah potong.
- `npm run seed` / `migrate` dari root mencoba menerapkan `001_init.sql` lagi ke Neon (tidak ada
  pencatatan `schema_migrations` versi itu) dan gagal karena tabel sudah ada.
- `render.yaml` + `DEPLOY.md` masih menyuruh deploy ke Render, padahal API hidup di Vercel.

### Butir bersih-bersih

- [ ] Hapus salinan lama di root: `src/`, `db/`, `package.json`, `package-lock.json`, `Dockerfile`,
      `docker-compose.yml` (semua sudah ada padanannya di `api/`).
- [ ] Hapus folder `we/` (sisa, berisi `index.html` lama + `desktop.ini`); frontend aktif ada di `web/`.
- [ ] Hapus `render.yaml`, dan sinkronkan `DEPLOY.md` dengan bagian [Deploy](#deploy).
- [ ] Jadikan `api/README.md` pointer singkat saja (dokumen utama = README root).
- [ ] `GET /services?all=1` dan `PATCH /orders/:id` belum dibatasi role — tambah `auth('owner')`
      atau cek `cashier_id` bila kasir tidak boleh mengoreksi nota kasir lain.
- [ ] Uji ulang Sprint 3 di lingkungan live setelah Vercel mengdeploy `main` (dashboard, tarif,
      koreksi nota, harga manual).
- [ ] `.env.example` dirujuk dokumentasi tapi belum ada → tambahkan `api/.env.example`.
- [ ] Belum ada lisensi, topik repo, dan template issue/PR.
- [x] Harga manual (`custom_price`) sudah diproses `POST /orders` — sebelumnya hilang di `a63be2a`
      dan membuat nota layanan Custom menjadi Rp 0.
- [ ] CR-05 (struk digital WhatsApp/Email) ditunda — jangan masuk acceptance criteria sprint ini.

## Tim

Mata kuliah **MPT B — ITS, 2026** · Kelompok 10 · mitra: Dreamy Laundry (Pak Ali)

| Nama | NIM | Peran |
|---|---|---|
| Nabil Faiz Fadlilah | 5026251017 | Scrum Master |
| Kenzi Martin | 5026251064 | Product Owner |
| Adrian Maulana Syaval Putra Triar | 5026251097 | Frontend Developer |
| Bagas Hendra Satrio | 5026211084 | Backend Developer |
| I Nyoman Yusman Prayatna Sanjaya | 5026251220 | QA / Tester |
