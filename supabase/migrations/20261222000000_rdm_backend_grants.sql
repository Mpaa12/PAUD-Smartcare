-- PAUD SmartCare — Grant untuk backend Rust (service_role)
-- Jalankan jika muncul: permission denied for table admin/guru.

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
