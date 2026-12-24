-- PROTA & Kalender untuk semua kelompok + snapshot tema/subtema/TP pada penilaian.
-- Additive only: baris penilaian / penilaian_aspek lama tidak dihapus.
-- Penilaian tetap per aspek; rdm_refresh_rekap dikembalikan ke hitungan aspek.
create table if not exists public.prota_tahun_ajaran (
  id uuid primary key default gen_random_uuid(),
  nama text not null unique,
  tanggal_mulai date not null,
  tanggal_selesai date not null,
  created_at timestamptz not null default now(),
  check (tanggal_selesai >= tanggal_mulai)
);

create table if not exists public.prota_mingguan (
  id uuid primary key default gen_random_uuid(),
  tahun_ajaran_id uuid not null references public.prota_tahun_ajaran(id) on delete restrict,
  minggu_mulai date not null,
  bulan text not null,
  tema text not null,
  subtema text not null,
  libur boolean not null default false,
  unique (tahun_ajaran_id, minggu_mulai),
  check (extract(isodow from minggu_mulai) = 1)
);

create table if not exists public.prota_tp (
  id uuid primary key default gen_random_uuid(),
  minggu_id uuid not null references public.prota_mingguan(id) on delete restrict,
  elemen text not null check (elemen in ('A','J','L')),
  urutan smallint not null check (urutan between 1 and 2),
  teks text not null,
  unique (minggu_id, elemen, urutan)
);

create table if not exists public.penilaian_tp (
  penilaian_id uuid not null references public.penilaian(id) on delete cascade,
  tp_id uuid not null references public.prota_tp(id) on delete restrict,
  nilai smallint not null references public.level_capaian(nilai),
  teks_tp_snapshot text not null,
  primary key (penilaian_id, tp_id)
);

alter table public.prota_tahun_ajaran enable row level security;
alter table public.prota_mingguan enable row level security;
alter table public.prota_tp enable row level security;
alter table public.penilaian_tp enable row level security;

drop policy if exists prota_read_authenticated on public.prota_tahun_ajaran;
create policy prota_read_authenticated on public.prota_tahun_ajaran for select to authenticated using (true);
drop policy if exists prota_write_admin on public.prota_tahun_ajaran;
create policy prota_write_admin on public.prota_tahun_ajaran for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists prota_mingguan_read on public.prota_mingguan;
create policy prota_mingguan_read on public.prota_mingguan for select to authenticated using (true);
drop policy if exists prota_mingguan_write on public.prota_mingguan;
create policy prota_mingguan_write on public.prota_mingguan for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists prota_tp_read on public.prota_tp;
create policy prota_tp_read on public.prota_tp for select to authenticated using (true);
drop policy if exists prota_tp_write on public.prota_tp;
create policy prota_tp_write on public.prota_tp for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists penilaian_tp_read on public.penilaian_tp;
create policy penilaian_tp_read on public.penilaian_tp for select to authenticated using (exists (select 1 from public.penilaian p where p.id=penilaian_tp.penilaian_id));
drop policy if exists penilaian_tp_insert on public.penilaian_tp;
create policy penilaian_tp_insert on public.penilaian_tp for insert to authenticated with check (exists (
  select 1 from public.penilaian p
  join public.prota_tp t on t.id=penilaian_tp.tp_id
  join public.prota_mingguan w on w.id=t.minggu_id and w.minggu_mulai=p.minggu_mulai and not w.libur
  where p.id=penilaian_tp.penilaian_id and public.boleh_nilai_anak(p.anak_id)
));
drop policy if exists penilaian_tp_update on public.penilaian_tp;
create policy penilaian_tp_update on public.penilaian_tp for update to authenticated using (exists (
  select 1 from public.penilaian p
  join public.prota_tp t on t.id=penilaian_tp.tp_id
  join public.prota_mingguan w on w.id=t.minggu_id and w.minggu_mulai=p.minggu_mulai and not w.libur
  where p.id=penilaian_tp.penilaian_id and public.boleh_nilai_anak(p.anak_id)
)) with check (exists (
  select 1 from public.penilaian p
  join public.prota_tp t on t.id=penilaian_tp.tp_id
  join public.prota_mingguan w on w.id=t.minggu_id and w.minggu_mulai=p.minggu_mulai and not w.libur
  where p.id=penilaian_tp.penilaian_id and public.boleh_nilai_anak(p.anak_id)
));
drop policy if exists penilaian_tp_delete on public.penilaian_tp;
create policy penilaian_tp_delete on public.penilaian_tp for delete to authenticated using (exists (
  select 1 from public.penilaian p
  where p.id=penilaian_tp.penilaian_id and public.boleh_nilai_anak(p.anak_id)
));

grant select, insert, update on public.prota_tahun_ajaran, public.prota_mingguan, public.prota_tp to authenticated;
grant select, insert, update, delete on public.penilaian_tp to authenticated;
grant select on public.prota_tahun_ajaran, public.prota_mingguan, public.prota_tp, public.penilaian_tp to service_role;

insert into public.prota_tahun_ajaran (nama,tanggal_mulai,tanggal_selesai)
values ('2026/2027','2026-07-01','2027-06-30') on conflict (nama) do nothing;

-- One row per Monday-Friday week; week five repeats subtheme four.
with m(month_no, bulan, tema, subthemes, a1,a2,j1,j2,l1,l2) as (values
(7,'Juli','Diri Sendiri',array['Aku dan Identitasku','Pancaindra','Tubuhku','Aku Bersih dan Sehat'],'mensyukuri tubuhnya sebagai ciptaan Tuhan','mengucapkan doa sebelum dan sesudah makan','menyebutkan identitas dan merawat diri','mengenali dan menyampaikan perasaan','mengenal anggota tubuh dan pancaindra','mengenali huruf awal namanya'),
(8,'Agustus','Keluargaku',array['Anggota Keluargaku','Rumahku Tempat Tinggalku','Peran Anggota Keluarga','Aku Sayang Keluargaku'],'bersikap sopan dan menyayangi keluarga','mendoakan orang tua dan keluarga','menceritakan peran anggota keluarga','membantu pekerjaan sederhana di rumah','menghitung anggota keluarga dan menggambar rumah','menceritakan kegiatan keluarga'),
(9,'September','Lingkunganku',array['Lingkungan Rumah','Tetangga','Lingkungan Sekolah','Menjaga Kebersihan Lingkungan'],'menjaga kebersihan sebagai wujud syukur','mengucapkan salam dan santun kepada tetangga','bekerja sama dengan teman dan tetangga','menaati aturan di rumah dan sekolah','membuat denah atau bangunan sederhana','mengelompokkan sampah'),
(10,'Oktober','Binatang',array['Binatang Peliharaan','Binatang Liar','Binatang Ternak','Serangga'],'menyayangi binatang ciptaan Tuhan','mensyukuri manfaat binatang','menirukan gerak binatang dengan percaya diri','mengelola rasa takut saat mengamati binatang','mengelompokkan jenis binatang','membandingkan jumlah gambar binatang'),
(11,'November','Tanaman',array['Bagian Tanaman','Sayuran','Buah-buahan','Merawat Tanaman'],'merawat tanaman sebagai amanah Tuhan','bersyukur saat menikmati buah dan sayur','menyiram tanaman dengan tanggung jawab','memilih makanan sehat','menyebutkan bagian tanaman serta membedakan buah dan sayur','menceritakan pertumbuhan tanaman'),
(12,'Desember','Alam Semesta',array['Matahari','Siang dan Malam','Bulan dan Bintang','Cuaca'],'mengenal alam ciptaan Tuhan','mengenal waktu ibadah berdasarkan pergantian hari','menyesuaikan diri dengan cuaca','mengatur waktu tidur dan bangun','membedakan siang dan malam serta mengamati cuaca','menyusun bentuk matahari, bulan, bintang'),
(1,'Januari','Binatang di Sekitarku',array['Binatang Darat','Binatang Udara','Binatang Air','Habitat Binatang'],'tidak menyakiti binatang','memberi makan binatang sebagai kasih sayang','berani berpendapat tentang binatang','menjaga keselamatan diri di dekat binatang','mencocokkan binatang dengan habitat','membedakan suara binatang'),
(2,'Februari','Tanaman di Sekitarku',array['Tanaman Hias','Pohon','Tanaman Obat','Manfaat Tanaman'],'mensyukuri manfaat tanaman','tidak merusak tanaman','bekerja sama menanam','menyelesaikan tugas menanam','mengelompokkan tanaman','mengukur tinggi tanaman dengan alat tidak baku'),
(3,'Maret','Kendaraan',array['Kendaraan Darat','Kendaraan Udara','Kendaraan Air','Keselamatan di Jalan'],'berdoa sebelum bepergian','santun dan mau antre saat naik kendaraan','menaati aturan keselamatan','sabar menunggu giliran','mengelompokkan kendaraan dan membuat model','mengurutkan kendaraan menurut ukuran'),
(4,'April','Air, Udara, dan Api',array['Air untuk Kehidupan','Api dan Manfaatnya','Udara Bersih','Keselamatan Menggunakan Api'],'menghemat air sebagai wujud syukur','menjaga kebersihan air dan udara','mengenal bahaya api','meminta bantuan saat ada bahaya','mencoba sifat air dan udara','memperkirakan benda tenggelam dan terapung'),
(5,'Mei','Profesi',array['Guru','Dokter dan Perawat','Polisi dan Pemadam Kebakaran','Petani, Pedagang, dan Profesi Lain'],'menghormati jasa orang lain','jujur saat bermain peran','menyampaikan cita-cita dengan percaya diri','bekerja sama dalam kelompok','mencocokkan profesi dengan alat dan tugas','menyebutkan nama alat profesi'),
(6,'Juni','Negaraku dan Aku Siap Masuk SD',array['Lambang Negara','Budaya Indonesia','Bendera dan Lagu Kebangsaan','Aku Siap Masuk SD'],'menghargai perbedaan agama dan budaya','berdoa sebelum dan sesudah belajar','bangga sebagai anak Indonesia dan siap berpisah dari pendamping','mengurus perlengkapan sekolah','mengenal lambang negara, huruf, angka, dan menulis nama','mengenali bendera dan menyanyikan lagu kebangsaan')
), mondays as (
 select d::date as monday from generate_series(date '2026-07-06',date '2027-06-28',interval '7 days') d
), month_weeks as (
 select monday, extract(month from monday)::int as month_no,
   row_number() over (partition by extract(month from monday)::int order by monday)::int as week_no
 from mondays
), wk as (
 select y.id as year_id, mw.monday, m.*, least(4,mw.week_no) as sub_no
 from month_weeks mw cross join public.prota_tahun_ajaran y join m on m.month_no=mw.month_no where y.nama='2026/2027'
), ins as (
 insert into public.prota_mingguan(tahun_ajaran_id,minggu_mulai,bulan,tema,subtema)
 select year_id,monday,bulan,tema,subthemes[sub_no] from wk on conflict do nothing returning id, tahun_ajaran_id, minggu_mulai
)
insert into public.prota_tp(minggu_id,elemen,urutan,teks)
select i.id, t.e, t.n, 'Anak mampu '||t.txt
from ins i join wk w on w.year_id=i.tahun_ajaran_id and w.monday=i.minggu_mulai
cross join lateral (values ('A',1,w.a1),('A',2,w.a2),('J',1,w.j1),('J',2,w.j2),('L',1,w.l1),('L',2,w.l2)) t(e,n,txt)
on conflict (minggu_id,elemen,urutan) do nothing;

-- Copy function creates the next July-June year, Monday-Friday weeks and TP
-- text automatically. Existing rows are never overwritten.
create or replace function public.prota_salin_tahun_berikutnya(p_tahun text)
returns text language plpgsql security definer set search_path=public as $$
declare src public.prota_tahun_ajaran; next_name text; dst uuid; awal int;
begin
 if not public.is_admin() then raise exception 'Admin only'; end if;
 select * into src from public.prota_tahun_ajaran where nama=p_tahun;
 if not found then raise exception 'Tahun ajaran tidak ditemukan'; end if;
 awal := split_part(p_tahun,'/',1)::int + 1;
 next_name := awal::text||'/'||(awal+1)::text;
 if exists (select 1 from public.prota_tahun_ajaran where nama=next_name) then
   raise exception 'Tahun ajaran % sudah ada', next_name;
 end if;
 insert into public.prota_tahun_ajaran(nama,tanggal_mulai,tanggal_selesai)
 values(next_name,make_date(awal,7,1),make_date(awal+1,6,30)) returning id into dst;
 insert into public.prota_mingguan(tahun_ajaran_id,minggu_mulai,bulan,tema,subtema,libur)
 select dst,date_trunc('week',o.minggu_mulai + interval '1 year')::date,o.bulan,o.tema,o.subtema,o.libur
 from public.prota_mingguan o where o.tahun_ajaran_id=src.id;
 insert into public.prota_tp(minggu_id,elemen,urutan,teks)
 select n.id,t.elemen,t.urutan,t.teks
 from public.prota_mingguan o
 join public.prota_mingguan n
   on n.tahun_ajaran_id=dst and n.minggu_mulai=date_trunc('week',o.minggu_mulai + interval '1 year')::date
 join public.prota_tp t on t.minggu_id=o.id
 where o.tahun_ajaran_id=src.id;
 return next_name;
end; $$;
revoke all on function public.prota_salin_tahun_berikutnya(text) from public;
grant execute on function public.prota_salin_tahun_berikutnya(text) to authenticated;
do $$
declare t text;
begin
  for t in select unnest(array['penilaian_tp','prota_mingguan','prota_tp']) loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename=t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
-- Snapshot teks PROTA yang berlaku saat penilaian disimpan (additif).
alter table public.penilaian add column if not exists tema text;
alter table public.penilaian add column if not exists subtema text;
alter table public.penilaian add column if not exists tp_snapshot jsonb;

-- Kembalikan agregat RDM ke perhitungan nilai aspek.
-- Tabel penilaian_tp dan kolom rekap_elemen yang sudah ada sengaja DIBIARKAN
-- (tidak dihapus) sesuai permintaan; kode aplikasi tidak lagi memakainya.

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
