-- PAUD SmartCare — Aktifkan Supabase Realtime untuk perubahan data utama.
-- Aman dijalankan berulang.

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'laporan'
  ) then
    alter publication supabase_realtime add table public.laporan;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'penilaian'
  ) then
    alter publication supabase_realtime add table public.penilaian;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'absensi'
  ) then
    alter publication supabase_realtime add table public.absensi;
  end if;
end $$;
