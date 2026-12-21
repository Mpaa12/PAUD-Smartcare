# Backend Rust — RDM Sync

Backend Axum untuk Portal Ekspor/Sinkronisasi RDM PAUD SmartCare.

Untuk go live / hosting produksi, lihat [`DEPLOYMENT.md`](../DEPLOYMENT.md) di root project.

## Alur

Browser → backend Rust → Supabase RPC/Storage + API RDM.

- Frontend hanya mengirim **JWT Supabase** (`Authorization: Bearer ...`).
- `SUPABASE_SERVICE_ROLE_KEY` dan `RDM_API_TOKEN` **hanya ada di backend**.
- Endpoint RDM: `POST /rdm-sync`
- Endpoint notifikasi laporan: `POST /notifikasi-laporan`
- Healthcheck: `GET /healthz`

## Aksi yang didukung

| `aksi` | Fungsi |
|---|---|
| `preview` | Ambil rekap dari `rdm_rekap_semester` |
| `refresh` | Jalankan RPC `rdm_refresh_rekap`, lalu ambil rekap |
| `kirim` | Validasi + kirim ke RDM (mode `api`) atau simpan CSV ke Storage (mode `file`) |

Contoh body:

```json
{
  "aksi": "refresh",
  "semester": "2026/2027-Ganjil",
  "kelas": "Kelompok A"
}
```

## Jalankan lokal

### 1. Install Rust (kalau belum)

```powershell
winget install Rustlang.Rustup
```

Tutup dan buka lagi terminal, lalu cek:

```powershell
cargo --version
```

### 2. Isi environment backend

```powershell
cd backend-rust
copy .env.example .env
```

Edit `.env`, isi `SUPABASE_SERVICE_ROLE_KEY` dari **Supabase Dashboard → Project Settings → API → service_role**.

### 3. Jalankan

```powershell
cargo run
```

Backend siap di `http://localhost:8080`.

### 4. Hubungkan frontend

Di file `.env` root project:

```env
VITE_RDM_BACKEND_URL=http://localhost:8080
```

Lalu jalankan:

```powershell
npm run dev
```

## Mode kirim

### Mode file (fallback)

Tidak perlu `RDM_API_URL` / `RDM_API_TOKEN`. Backend:

1. Membuat CSV sesuai template RDM.
2. Upload ke bucket `rdm-exports`.
3. Mengembalikan signed URL yang berlaku 1 jam.

### Mode API

Isi keduanya di `.env` backend:

```env
RDM_API_URL=https://api.rdm.example/id-import
RDM_API_TOKEN=token_rdm_di_sini
```

Backend mengirim:

```json
{
  "semester": "...",
  "kelas": "...",
  "records": [...]
}
```

dengan header `Authorization: Bearer <RDM_API_TOKEN>`.

## Grant database untuk backend

Backend memakai `service_role` untuk mengecek role dan mengakses rekap. Kalau muncul error `permission denied for table admin/guru`, jalankan:

```sql
-- File: supabase/migrations/20261222000000_rdm_backend_grants.sql
grant usage on schema public to service_role;

grant select on public.admin to service_role;
grant select on public.guru to service_role;
grant select on public.ortu_anak to service_role;
grant select on public.rdm_semester to service_role;
grant select on public.rdm_rekap_semester to service_role;
grant select, insert on public.rdm_sync_log to service_role;
grant execute on function public.rdm_refresh_rekap(text) to service_role;

grant usage on schema storage to service_role;
grant select on storage.buckets to service_role;
grant select, insert on storage.objects to service_role;
```

## Web Push PWA — notifikasi laporan ke HP orang tua

Backend mengirim notifikasi ke Subscription API browser setelah guru/admin menyimpan laporan.

### Generate VAPID

```powershell
cd backend-rust
cargo run --example generate_vapid
```

Output:

- `VAPID_PRIVATE_KEY` → taruh di `backend-rust/.env` (**jangan** ke frontend)
- `VAPID_PUBLIC_KEY` → taruh di `.env` root sebagai `VITE_VAPID_PUBLIC_KEY`

Kalau ganti kunci, orang tua wajib aktifkan ulang notifikasinya.

### Migration database

Jalankan kedua file ini di Supabase SQL Editor:

```text
supabase/migrations/20261222000000_rdm_backend_grants.sql
supabase/migrations/20261222010000_notifikasi_push.sql
```

### Alur frontend

1. Service worker `public/sw.js` didaftarkan otomatis.
2. Orang tua klik **Aktifkan Notifikasi** di beranda.
3. Browser menyimpan subscription ke tabel `notifikasi_subscription`.
4. Guru klik **Kirim ke Orang Tua** → frontend memanggil `POST /notifikasi-laporan`.
5. Backend mencari orang tua lewat `ortu_anak`, lalu mengirim push.

### Endpoint `POST /notifikasi-laporan`

Header: `Authorization: Bearer <JWT Supabase>` (akses hanya admin/guru).

```json
{
  "anak_id": "uuid-anak",
  "judul": "Laporan perkembangan baru",
  "isi": "Laporan mingguan sudah tersedia.",
  "url": "https://frontend.example.com/?tab=perkembangan",
  "jenis": "mingguan",
  "periode_mulai": "2026-12-21",
  "periode_selesai": "2026-12-27"
}
```

Respons:

```json
{
  "ok": true,
  "jumlah_ortu": 1,
  "jumlah_perangkat": 1,
  "terkirim": 1,
  "gagal": 0,
  "dihapus": 0
}
```

### Catatan penting

- Web Push butuh **HTTPS** saat deploy. `localhost` dikecualikan oleh browser.
- Di Android/Chrome: buka web → aktifkan notifikasi → bisa langsung muncul.
- Di iOS: web harus di-*Add to Home Screen* dulu (iOS 16.4+).
- Subscription yang sudah expired/410 akan otomatis dihapus backend.

## Deploy

Deploy folder `backend-rust` ke Fly.io / Railway / Render / VPS. Set environment variable yang sama seperti `.env`, lalu arahkan frontend:

```env
VITE_RDM_BACKEND_URL=https://backend-rdm-anda.example.com
```

Pastikan CORS mengizinkan domain frontend. Saat ini backend sudah mengizinkan semua origin untuk header `Authorization`, `Content-Type`, `apikey`, dan `x-client-info`.

## Catatan

- Edge Function `rdm-sync` lama boleh dibiarkan, tapi frontend sekarang **tidak memanggilnya lagi**.
- Jangan pernah memasukkan `SUPABASE_SERVICE_ROLE_KEY` atau `RDM_API_TOKEN` ke file `src/` atau `.env` frontend.
- Validasi Kelas B/Kelompok B memakai aturan **19 siswa**, cocok dengan dummy saat ini.
