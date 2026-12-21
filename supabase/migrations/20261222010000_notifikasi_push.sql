-- PAUD SmartCare — Web Push PWA untuk notifikasi laporan perkembangan
-- Jalankan di Supabase SQL Editor / supabase db push.

-- 1. Langganan push milik orang tua -------------------------------------------------
create table if not exists public.notifikasi_subscription (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table public.notifikasi_subscription enable row level security;

drop policy if exists notifikasi_subscription_own_select on public.notifikasi_subscription;
create policy notifikasi_subscription_own_select
  on public.notifikasi_subscription for select
  to authenticated
  using (auth.uid() = profile_id);

drop policy if exists notifikasi_subscription_own_insert on public.notifikasi_subscription;
create policy notifikasi_subscription_own_insert
  on public.notifikasi_subscription for insert
  to authenticated
  with check (auth.uid() = profile_id);

drop policy if exists notifikasi_subscription_own_update on public.notifikasi_subscription;
create policy notifikasi_subscription_own_update
  on public.notifikasi_subscription for update
  to authenticated
  using (auth.uid() = profile_id)
  with check (auth.uid() = profile_id);

drop policy if exists notifikasi_subscription_own_delete on public.notifikasi_subscription;
create policy notifikasi_subscription_own_delete
  on public.notifikasi_subscription for delete
  to authenticated
  using (auth.uid() = profile_id);

grant select, insert, update, delete on public.notifikasi_subscription to authenticated;
grant select, delete on public.notifikasi_subscription to service_role;

-- 2. Log notifikasi yang dikirim backend -------------------------------------------
create table if not exists public.notifikasi_log (
  id uuid primary key default gen_random_uuid(),
  anak_id text,
  profile_id uuid,
  judul text not null,
  isi text not null,
  status text not null default 'terkirim',
  dibuat_oleh uuid,
  jenis text,
  periode_mulai text,
  periode_selesai text,
  jumlah_perangkat integer not null default 0,
  dibuat_pada timestamptz not null default now()
);

alter table public.notifikasi_log enable row level security;

drop policy if exists notifikasi_log_own_read on public.notifikasi_log;
create policy notifikasi_log_own_read
  on public.notifikasi_log for select
  to authenticated
  using (auth.uid() = profile_id);

grant select on public.notifikasi_log to authenticated;
grant insert, select on public.notifikasi_log to service_role;

-- 3. Hak akses backend --------------------------------------------------------------
grant usage on schema public to service_role;
grant select on public.ortu_anak to service_role;
