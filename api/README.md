Dokumentasi lengkap proyek ini (arsitektur, endpoint, aturan bisnis, environment variables,
deploy, dan daftar uji) ada di [README utama repo](../README.md). Berkas ini hanya menandai isi
folder `api/`.

| Path | Isi |
|---|---|
| `src/server.js` | Express + JWT + validasi zod (Node 20+, ESM) |
| `src/db.js` | pool `pg`, TLS aktif bila `DATABASE_SSL=true` |
| `src/migrate.js` | menerapkan `db/migrations/*.sql` lalu seed (tabel `schema_migrations`) |
| `db/migrations/` | `001_init` … `004_jumlah_pakaian` |
| `db/seed.sql` | 6 layanan + 4 aroma |
| `db/seed_demo.sql` | 4 pelanggan contoh (opsional) |
| `vercel.json` | semua route diarahkan ke `src/server.js` |
| `.env.example` | contoh konfigurasi — salin ke `.env` |

```bash
cd api
cp .env.example .env
npm install
npm run seed    # migrasi + katalog + akun owner & rina
npm run dev     # http://localhost:3000/health
```
