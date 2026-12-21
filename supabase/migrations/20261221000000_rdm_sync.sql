-- =============================================================================
-- PAUD SmartCare — Portal Ekspor/Sinkronisasi RDM
-- Migration: skema agregasi semester + kelas + siswa
-- =============================================================================
-- Catatan:
-- - Kunci unik utama agregasi: (semester, kelas, id_siswa).
-- - Tulisan ke tabel agregat dilakukan oleh Edge Function `rdm-sync`
--   memakai service_role, bukan oleh browser.
-- - Frontend hanya membaca (SELECT) melalui RLS.
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. SEMESTER REFERENSI
-- -----------------------------------------------------------------------------
create table if not exists public.rdm_semester (
  kode            text primary key,              -- contoh: 2026/2027-Ganjil
  nama            text not null,
  tanggal_mulai   date not null,
  tanggal_selesai date not null,
  aktif           boolean not null default true,
  created_at      timestamptz not null default now(),
  constraint rdm_semester_rentang_valid
    check (tanggal_selesai >= tanggal_mulai)
);

insert into public.rdm_semester (kode, nama, tanggal_mulai, tanggal_selesai)
values
  ('2025/2026-Ganjil', '2025/2026 Ganjil', '2025-07-01', '2025-12-31'),
  ('2025/2026-Genap',  '2025/2026 Genap',  '2026-01-01', '2026-06-30'),
  ('2026/2027-Ganjil', '2026/2027 Ganjil', '2026-07-01', '2026-12-31'),
  ('2026/2027-Genap',  '2026/2027 Genap',  '2027-01-01', '2027-06-30')
on conflict (kode) do nothing;

-- -----------------------------------------------------------------------------
-- 2. REKAP AGREGAT PER SEMESTER + KELAS + SISWA
-- -----------------------------------------------------------------------------
create table if not exists public.rdm_rekap_semester (
  id                       uuid primary key default gen_random_uuid(),
  semester                 text not null
                             references public.rdm_semester(kode)
                             on update cascade on delete restrict,
  kelas                    text not null,        -- 'Kelas A' / 'Kelas B'
  -- id_siswa sengaja TEXT (bukan uuid) karena id di tabel `anak` bisa bigint/int.
  -- Unique key tetap (semester, kelas, id_siswa).
  id_siswa                 text not null,
  nama_siswa               text not null,
  nisn                     text,

  -- Kehadiran
  total_hari_tercatat      integer not null default 0,
  hadir                    integer not null default 0,
  sakit                    integer not null default 0,
  izin                     integer not null default 0,
  alfa                     integer not null default 0,
  persentase_kehadiran     numeric(5,2) not null default 0
                             check (persentase_kehadiran >= 0 and persentase_kehadiran <= 100),

  -- Perkembangan
  jumlah_minggu_tercatat   integer not null default 0,
  jumlah_nilai_aspek       integer not null default 0,
  bb                       integer not null default 0,
  mb                       integer not null default 0,
  bsh                      integer not null default 0,
  bsb                      integer not null default 0,
  persen_bb                numeric(5,2) not null default 0,
  persen_mb                numeric(5,2) not null default 0,
  persen_bsh               numeric(5,2) not null default 0,
  persen_bsb               numeric(5,2) not null default 0,

  -- Modus / predikat dominan.
  -- Tie-break: jika jumlah sama, pilih skala paling tinggi (BSB > BSH > MB > BB).
  predikat_dominan         text not null default 'BB'
                             check (predikat_dominan in ('BB','MB','BSH','BSB')),
  skor_dominan             smallint not null default 1
                             check (skor_dominan between 1 and 4),
  jumlah_predikat_dominan  integer not null default 0,

  generated_at             timestamptz not null default now(),

  -- PENCEGAHAN DUPLIKASI (sesuai permintaan)
  constraint rdm_rekap_semester_unik
    unique (semester, kelas, id_siswa)
);

create index if not exists idx_rdm_rekap_semester_kelas
  on public.rdm_rekap_semester (semester, kelas);

create index if not exists idx_rdm_rekap_semester_siswa
  on public.rdm_rekap_semester (id_siswa);

-- -----------------------------------------------------------------------------
-- 3. LOG PENGIRIMAN / SINKRONISASI
-- -----------------------------------------------------------------------------
create table if not exists public.rdm_sync_log (
  id             uuid primary key default gen_random_uuid(),
  semester       text not null,
  kelas          text not null,
  mode           text not null check (mode in ('api','file')),
  status         text not null check (status in ('berhasil','gagal')),
  jumlah_siswa   integer not null default 0,
  dibuat_oleh    uuid references auth.users(id) on delete set null,
  detail         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);

create index if not exists idx_rdm_sync_log_waktu
  on public.rdm_sync_log (created_at desc);

-- -----------------------------------------------------------------------------
-- 4. FUNGSI REFRESH AGREGAT (IDEMPOTEN)
--    Dipanggil Edge Function: supabase.rpc('rdm_refresh_rekap', { p_semester })
-- -----------------------------------------------------------------------------
create or replace function public.rdm_refresh_rekap(p_semester text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sem   public.rdm_semester;
  v_count integer;
begin
  select * into v_sem
  from public.rdm_semester
  where kode = p_semester;

  if not found then
    raise exception 'Semester % belum terdaftar di rdm_semester', p_semester;
  end if;

  with absen_per_siswa as (
    select
      a.id as id_siswa,
      count(ab.id) as total_hari_tercatat,
      count(ab.id) filter (where ab.status = 'Hadir') as hadir,
      count(ab.id) filter (where ab.status = 'Sakit') as sakit,
      count(ab.id) filter (where ab.status = 'Izin')  as izin,
      count(ab.id) filter (where ab.status = 'Alfa')  as alfa
    from public.anak a
    left join public.absensi ab
      on ab.anak_id = a.id
     and ab.tanggal between v_sem.tanggal_mulai and v_sem.tanggal_selesai
    where a.aktif is true
    group by a.id
  ),
  nilai_per_siswa as (
    select
      p.anak_id as id_siswa,
      count(distinct p.id) as jumlah_minggu_tercatat,
      count(*) as jumlah_nilai_aspek,
      count(*) filter (where pa.nilai = 1) as bb,
      count(*) filter (where pa.nilai = 2) as mb,
      count(*) filter (where pa.nilai = 3) as bsh,
      count(*) filter (where pa.nilai = 4) as bsb
    from public.penilaian p
    join public.penilaian_aspek pa on pa.penilaian_id = p.id
    where p.minggu_mulai between v_sem.tanggal_mulai and v_sem.tanggal_selesai
    group by p.anak_id
  ),
  distribusi as (
    select
      n.id_siswa,
      n.jumlah_minggu_tercatat,
      n.jumlah_nilai_aspek,
      n.bb, n.mb, n.bsh, n.bsb,
      case when n.jumlah_nilai_aspek > 0
        then round(n.bb  * 100.0 / n.jumlah_nilai_aspek, 2) else 0 end as persen_bb,
      case when n.jumlah_nilai_aspek > 0
        then round(n.mb  * 100.0 / n.jumlah_nilai_aspek, 2) else 0 end as persen_mb,
      case when n.jumlah_nilai_aspek > 0
        then round(n.bsh * 100.0 / n.jumlah_nilai_aspek, 2) else 0 end as persen_bsh,
      case when n.jumlah_nilai_aspek > 0
        then round(n.bsb * 100.0 / n.jumlah_nilai_aspek, 2) else 0 end as persen_bsb,
      greatest(n.bb, n.mb, n.bsh, n.bsb) as jumlah_predikat_dominan
    from nilai_per_siswa n
  ),
  final_rows as (
    select
      p_semester as semester,
      coalesce(k.nama, 'Tanpa Kelompok') as kelas,
      a.id::text as id_siswa,
      a.nama_lengkap as nama_siswa,
      nullif(trim(a.nisn), '') as nisn,
      coalesce(ap.total_hari_tercatat, 0) as total_hari_tercatat,
      coalesce(ap.hadir, 0) as hadir,
      coalesce(ap.sakit, 0) as sakit,
      coalesce(ap.izin, 0) as izin,
      coalesce(ap.alfa, 0) as alfa,
      case when coalesce(ap.total_hari_tercatat, 0) > 0
        then round(coalesce(ap.hadir, 0) * 100.0 / ap.total_hari_tercatat, 2)
        else 0 end as persentase_kehadiran,
      coalesce(d.jumlah_minggu_tercatat, 0) as jumlah_minggu_tercatat,
      coalesce(d.jumlah_nilai_aspek, 0) as jumlah_nilai_aspek,
      coalesce(d.bb, 0) as bb,
      coalesce(d.mb, 0) as mb,
      coalesce(d.bsh, 0) as bsh,
      coalesce(d.bsb, 0) as bsb,
      coalesce(d.persen_bb, 0) as persen_bb,
      coalesce(d.persen_mb, 0) as persen_mb,
      coalesce(d.persen_bsh, 0) as persen_bsh,
      coalesce(d.persen_bsb, 0) as persen_bsb,
      -- Tie-break ke skala tertinggi
      case
        when coalesce(d.bsb, 0)  = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.bsb, 0) > 0 then 'BSB'
        when coalesce(d.bsh, 0)  = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.bsh, 0) > 0 then 'BSH'
        when coalesce(d.mb, 0)   = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.mb, 0) > 0 then 'MB'
        else 'BB'
      end as predikat_dominan,
      case
        when coalesce(d.bsb, 0)  = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.bsb, 0) > 0 then 4
        when coalesce(d.bsh, 0)  = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.bsh, 0) > 0 then 3
        when coalesce(d.mb, 0)   = coalesce(d.jumlah_predikat_dominan, 0)
             and coalesce(d.mb, 0) > 0 then 2
        else 1
      end as skor_dominan,
      coalesce(d.jumlah_predikat_dominan, 0) as jumlah_predikat_dominan
    from public.anak a
    left join public.kelompok k on k.id = a.kelompok_id
    left join absen_per_siswa ap on ap.id_siswa = a.id
    left join distribusi d on d.id_siswa = a.id
    where a.aktif is true
  )
  insert into public.rdm_rekap_semester (
    semester, kelas, id_siswa, nama_siswa, nisn,
    total_hari_tercatat, hadir, sakit, izin, alfa, persentase_kehadiran,
    jumlah_minggu_tercatat, jumlah_nilai_aspek,
    bb, mb, bsh, bsb,
    persen_bb, persen_mb, persen_bsh, persen_bsb,
    predikat_dominan, skor_dominan, jumlah_predikat_dominan,
    generated_at
  )
  select
    semester, kelas, id_siswa, nama_siswa, nisn,
    total_hari_tercatat, hadir, sakit, izin, alfa, persentase_kehadiran,
    jumlah_minggu_tercatat, jumlah_nilai_aspek,
    bb, mb, bsh, bsb,
    persen_bb, persen_mb, persen_bsh, persen_bsb,
    predikat_dominan, skor_dominan, jumlah_predikat_dominan,
    now()
  from final_rows
  on conflict (semester, kelas, id_siswa) do update set
    nama_siswa              = excluded.nama_siswa,
    nisn                    = excluded.nisn,
    total_hari_tercatat     = excluded.total_hari_tercatat,
    hadir                   = excluded.hadir,
    sakit                   = excluded.sakit,
    izin                    = excluded.izin,
    alfa                    = excluded.alfa,
    persentase_kehadiran    = excluded.persentase_kehadiran,
    jumlah_minggu_tercatat  = excluded.jumlah_minggu_tercatat,
    jumlah_nilai_aspek      = excluded.jumlah_nilai_aspek,
    bb                      = excluded.bb,
    mb                      = excluded.mb,
    bsh                     = excluded.bsh,
    bsb                     = excluded.bsb,
    persen_bb               = excluded.persen_bb,
    persen_mb               = excluded.persen_mb,
    persen_bsh              = excluded.persen_bsh,
    persen_bsb              = excluded.persen_bsb,
    predikat_dominan        = excluded.predikat_dominan,
    skor_dominan            = excluded.skor_dominan,
    jumlah_predikat_dominan = excluded.jumlah_predikat_dominan,
    generated_at            = excluded.generated_at;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.rdm_refresh_rekap(text) from public;
grant execute on function public.rdm_refresh_rekap(text) to service_role;

-- -----------------------------------------------------------------------------
-- 5. RLS & STORAGE BUCKET UNTUK FALLBACK FILE
-- -----------------------------------------------------------------------------
alter table public.rdm_semester        enable row level security;
alter table public.rdm_rekap_semester  enable row level security;
alter table public.rdm_sync_log        enable row level security;

drop policy if exists rdm_semester_read on public.rdm_semester;
create policy rdm_semester_read
  on public.rdm_semester for select
  to authenticated
  using (true);

drop policy if exists rdm_rekap_read on public.rdm_rekap_semester;
create policy rdm_rekap_read
  on public.rdm_rekap_semester for select
  to authenticated
  using (true);

drop policy if exists rdm_sync_log_read on public.rdm_sync_log;
create policy rdm_sync_log_read
  on public.rdm_sync_log for select
  to authenticated
  using (true);

insert into storage.buckets (id, name, public)
values ('rdm-exports', 'rdm-exports', false)
on conflict (id) do nothing;

drop policy if exists rdm_exports_read on storage.objects;
create policy rdm_exports_read
  on storage.objects for select
  to authenticated
  using (bucket_id = 'rdm-exports');

-- =============================================================================
-- SELESAI
-- =============================================================================
