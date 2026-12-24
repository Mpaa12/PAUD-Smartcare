# PAUD SmartCare — Panduan Hosting / Go Live

## Arsitektur

```text
Browser / HP user
   │ HTTPS
   ▼
Frontend (Vercel/Netlify)  ──JWT──▶  Backend Rust (Render/Railway/VPS)
   │                                  │
   │                                  ├─▶ Supabase Auth + Database + Storage
   │                                  └─▶ Web Push (Subscription API)
   └──────────── PWA + Service Worker ───┘
```

- **Supabase** sudah hosting (project `rondoryiwmlibjqcdoql`).
- **Frontend** di-host sebagai static site.
- **Backend Rust** di-host sebagai web service; wajib HTTPS.
- `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, dan `RDM_API_TOKEN` **hanya di backend**.
- Frontend hanya boleh menerima:
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY`
  - `VITE_RDM_BACKEND_URL`
  - `VITE_VAPID_PUBLIC_KEY`

> Web Push tidak jalan lewat `http://` biasa. `localhost` dikecualikan, tapi domain produksi wajib HTTPS.

---

## 1. Push project ke GitHub

Project saat ini belum git repo. Dari folder project:

```powershell
cd "C:\Users\HP\OneDrive\Documents\NGODING\project paud\codingan"
git init
git add .
git commit -m "PAUD SmartCare siap deploy"
git branch -M main
git remote add origin https://github.com/USERNAME/paud-smartcare.git
git push -u origin main
```

`.gitignore` sudah disiapkan, jadi `.env`, `backend-rust/.env`, `node_modules`, `dist`, dan `target/` **tidak akan ikut ter-upload**.

---

## 2. Deploy backend Rust ke Render

1. Buka https://dashboard.render.com → **New + → Web Service**.
2. Connect GitHub repo → pilih `paud-smartcare`.
3. Isi:
   - **Name**: `paud-rdm-backend`
   - **Region**: Singapore (paling dekat)
   - **Runtime**: `Docker`
   - **Dockerfile Path**: `./backend-rust/Dockerfile`
   - **Build Command**: kosongkan (Docker yang build)
   - **Start Command**: kosongkan (Docker `CMD` yang jalan)
   - **Health Check Path**: `/healthz`
4. Tambahkan **Environment Variables** (nilainya dari `.env` lokal kamu; jangan dicopy ke chat):

| Key | Catatan |
|---|---|
| `SUPABASE_URL` | URL Supabase project |
| `SUPABASE_ANON_KEY` | publishable/anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | secret key, **backend only** |
| `VAPID_PRIVATE_KEY` | harus pasangan dengan public key di frontend |
| `VAPID_SUBJECT` | mis. `mailto:admin@paud.com` |
| `APP_URL` | **URL frontend produksi**, mis. `https://paud-smartcare.vercel.app` |
| `PORT` | `8080` |
| `RDM_API_URL` | kosongkan untuk mode file |
| `RDM_API_TOKEN` | kosongkan untuk mode file |
| `STORAGE_BUCKET` | `rdm-exports` |

5. Deploy. Tunggu sampai status **Live**.
6. Cek:

```text
https://paud-rdm-backend-xxx.onrender.com/healthz
```

Harus keluar `ok`, dan log start harus ada:

```text
Web Push VAPID aktif.
```

---

## 3. Deploy frontend ke Vercel

1. Buka https://vercel.com/new → Import repo GitHub yang sama.
2. Vercel akan detect Vite:
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. Tambahkan **Environment Variables**:

| Key | Nilai |
|---|---|
| `VITE_SUPABASE_URL` | sama seperti backend |
| `VITE_SUPABASE_ANON_KEY` | publishable/anon key |
| `VITE_RDM_BACKEND_URL` | `https://paud-rdm-backend-xxx.onrender.com` |
| `VITE_VAPID_PUBLIC_KEY` | public key VAPID (bukan private) |

4. Deploy.
5. Catat domain final, misalnya:

```text
https://paud-smartcare.vercel.app
```

6. Karena `APP_URL` di backend tadi harus sama dengan domain ini, **update `APP_URL` di Render lalu restart backend** kalau domain berbeda.

---

### Alternatif frontend: pakai Netlify

**Cocok.** Netlify sangat cocok untuk frontend Vite (static, HTTPS otomatis, service worker/root asset aman).

Yang **tidak disarankan**: memindahkan backend Axum ini ke Netlify Functions. Fungsi Netlify bersifat stateless dan dukungan Rust-nya terbatas/eksperimen. Backend ini adalah server panjang (Axum + Tokio), jadi lebih aman tetap di **Render/Railway/VPS**.

Kalau mau frontend di Netlify + backend di Render:

1. Import repo di Netlify.
2. Netlify sudah terbaca otomatis dari `netlify.toml`:
   - build: `npm run build`
   - publish: `dist`
3. Set env frontend di Netlify (sama seperti tabel Vercel).
4. Ubah `VITE_RDM_BACKEND_URL` jadi URL same-origin:

```text
VITE_RDM_BACKEND_URL=https://NAMA-SITE.netlify.app/api
```

5. Edit `netlify.toml`, ganti baris `to = "..."` dengan URL backend Render kamu:

```toml
[[redirects]]
  from = "/api/*"
  to = "https://paud-rdm-backend-xxx.onrender.com/:splat"
  status = 200
  force = true
```

Dengan ini browser hanya melihat satu domain (HTTPS), tidak ada masalah mixed content/CORS.

---

## 4. Supabase — Auth redirect URL

Di Supabase Dashboard:

**Authentication → URL Configuration**

- **Site URL**:

```text
https://paud-smartcare.vercel.app
```

- **Redirect URLs** — tambahkan:

```text
https://paud-smartcare.vercel.app/**
http://localhost:5173/**
```

Ini penting supaya fitur **Ubah Sandi** / recovery link tidak gagal di produksi.

---

## 5. Migration database (kalau belum dijalankan)

Jalankan di Supabase SQL Editor, urut:

```text
supabase/migrations/20261221000000_rdm_sync.sql
supabase/migrations/20261222000000_rdm_backend_grants.sql
supabase/migrations/20261222010000_notifikasi_push.sql
supabase/migrations/20261222020000_realtime_publication.sql
supabase/migrations/20261223000000_penilaian_mingguan_prota.sql
supabase/seed/rdm_dummy_1_semester.sql
```

> Seed hanya untuk data dummy/RPL. Kalau sudah ada data asli, **jangan jalankan seed**.
>
> Migrasi `20261223000000_penilaian_mingguan_prota.sql` **hanya menambah** tabel PROTA (tema, subtema, TP untuk semua kelompok), kolom snapshot `tema`, `subtema`, `tp_snapshot` pada `penilaian`, dan memastikan agregat RDM menghitung nilai aspek. Data `penilaian` / `penilaian_aspek` lama tetap utuh.

---

## 6. Uji produksi dari HP asli

1. Buka `https://paud-smartcare.vercel.app` di HP.
2. Login sebagai **orang tua**.
3. Beranda → **🔔 Aktifkan Notifikasi** → izinkan.
4. Kalau di iPhone: harus **Add to Home Screen** dulu, baru buka dari ikon home screen.
5. Login sebagai **guru** di browser/perangkat lain → kirim laporan.
6. Notifikasi harus muncul di HP orang tua.

Cek data di Supabase:

```sql
select profile_id, created_at
from public.notifikasi_subscription;

select judul, status, jumlah_perangkat, dibuat_pada
from public.notifikasi_log
order by dibuat_pada desc
limit 10;
```

---

## 7. Biar benar-benar realtime

Hosting saja tidak membuat data langsung berubah. Ada dua lapis realtime di aplikasi ini:

### a. Notifikasi HP (sudah jalan)

Guru kirim laporan → frontend panggil `/notifikasi-laporan` → backend kirim **Web Push** ke HP orang tua. Ini sudah realtime untuk notifikasi.

### b. Tampilan aplikasi ikut berubah tanpa refresh (sudah dipasang)

Frontend sekarang berlangganan **Supabase Realtime** untuk tabel:

- `laporan`
- `penilaian`
- `absensi`

Saat guru menyimpan/mengubah data, beranda orang tua otomatis di-render ulang (debounce 300 ms) tanpa refresh.

Supaya Realtime aktif, jalankan migration ini di Supabase SQL Editor:

```text
supabase/migrations/20261222020000_realtime_publication.sql
```

Atau isi SQL-nya:

```sql
do $$
begin
  if not exists (select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='laporan') then
    alter publication supabase_realtime add table public.laporan;
  end if;
  if not exists (select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='penilaian') then
    alter publication supabase_realtime add table public.penilaian;
  end if;
  if not exists (select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='absensi') then
    alter publication supabase_realtime add table public.absensi;
  end if;
end $$;
```

Catatan: Supabase Realtime tetap mematuhi RLS, jadi orang tua hanya menerima perubahan data yang memang boleh mereka lihat.

---

## 8. Catatan penting sebelum dipakai banyak user

- **Render free tier** akan sleep setelah tidak ada request. Request pertama bisa lambat. Untuk demo final yang stabil, pakai plan berbayar atau VPS.
- Kalau backend di-redeploy dengan `VAPID_PRIVATE_KEY` berbeda, **semua orang tua harus aktifkan ulang** notifikasinya. Jangan ganti kunci VAPID setelah go live.
- CORS masih mengizinkan semua origin. Untuk produksi ketat, nanti bisa dibatasi ke domain Vercel saja.
- `VITE_...` di-front-end **di-bake saat build**. Setelah mengubah env di Vercel, lakukan **Redeploy**.
- Mode file RDM tidak butuh `RDM_API_URL` / `RDM_API_TOKEN`; isi keduanya hanya kalau API RDM sudah tersedia.

---

## Alternatif: VPS sendiri

Kalau kamu sudah punya VPS + domain:

- Install Docker.
- `docker build -t paud-rdm-backend backend-rust`
- Jalankan dengan `docker run -d --env-file backend-rust/.env -p 8080:8080 paud-rdm-backend`
- Nginx reverse proxy + Let's Encrypt untuk HTTPS.
- Frontend tetap bisa di Vercel, atau di VPS yang sama dengan Nginx.

Alur environment tetap sama seperti tabel di atas.
