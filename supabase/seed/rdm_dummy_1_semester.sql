-- PAUD SmartCare — dummy 1 semester: 2026/2027-Ganjil
-- Kelompok A = 19 siswa, Kelompok B = 19 siswa

insert into public.rdm_semester (kode, nama, tanggal_mulai, tanggal_selesai)
values ('2026/2027-Ganjil', '2026/2027 Ganjil', '2026-07-01', '2026-12-31')
on conflict (kode) do nothing;

insert into public.kelompok (nama, tahun_ajaran)
select x.nama, '2026/2027'
from (values ('Kelompok A'), ('Kelompok B')) as x(nama)
where not exists (
  select 1 from public.kelompok k where k.nama = x.nama
);

insert into public.aspek (id, nama)
select
  row_number() over (order by x.nama) + coalesce((select max(id) from public.aspek), 0),
  x.nama
from (values
  ('Nilai Agama dan Moral'),
  ('Fisik Motorik'),
  ('Kognitif'),
  ('Bahasa'),
  ('Sosial Emosional'),
  ('Seni')
) as x(nama)
where not exists (
  select 1 from public.aspek a where a.nama = x.nama
);

with calon as (
  select
    b.kelas,
    g.n,
    case when b.kelas = 'Kelompok B'
      then 'Siswa Dummy B '
      else 'Siswa Dummy A '
    end || lpad(g.n::text, 2, '0') as nama,
    '2026' || lpad(
      (case when b.kelas = 'Kelompok B' then g.n else g.n + 19 end)::text,
      6,
      '0'
    ) as nisn
  from (values ('Kelompok A', 19), ('Kelompok B', 19)) as b(kelas, jumlah)
  cross join generate_series(1, b.jumlah) as g(n)
)
insert into public.anak (nama_lengkap, nisn, kelompok_id, aktif)
select c.nama, c.nisn, k.id, true
from calon c
join public.kelompok k on k.nama = c.kelas
where not exists (
  select 1 from public.anak a where a.nisn = c.nisn
);

with tanggal as (
  select d::date as tanggal
  from generate_series('2026-07-06'::date, '2026-07-31'::date, interval '1 day') d
  where extract(isodow from d) between 1 and 5
),
siswa as (
  select a.id, row_number() over (order by a.nama_lengkap) as urut
  from public.anak a
  join public.kelompok k on k.id = a.kelompok_id
  where a.aktif is true
    and k.nama in ('Kelompok A', 'Kelompok B')
),
calon as (
  select
    s.id,
    t.tanggal,
    case (s.urut + extract(day from t.tanggal)::int) % 10
      when 0 then 'Alfa'
      when 1 then 'Sakit'
      when 2 then 'Izin'
      else 'Hadir'
    end as status
  from siswa s
  cross join tanggal t
)
insert into public.absensi (anak_id, tanggal, status, keterangan)
select c.id, c.tanggal, c.status, 'Dummy semester 2026/2027-Ganjil'
from calon c
where not exists (
  select 1 from public.absensi ab
  where ab.anak_id = c.id and ab.tanggal = c.tanggal
);

with guru_tersedia as (
  select coalesce(
    (select user_id from public.guru where user_id is not null limit 1),
    (select id from auth.users limit 1)
  ) as user_id
),
minggu as (
  select m::date as minggu_mulai
  from generate_series('2026-07-06'::date, '2026-07-27'::date, interval '7 day') m
),
siswa as (
  select a.id, row_number() over (order by a.nama_lengkap) as urut
  from public.anak a
  join public.kelompok k on k.id = a.kelompok_id
  where a.aktif is true
    and k.nama in ('Kelompok A', 'Kelompok B')
),
header_baru as (
  select s.id, s.urut, m.minggu_mulai
  from siswa s
  cross join minggu m
  where not exists (
    select 1 from public.penilaian p
    where p.anak_id = s.id and p.minggu_mulai = m.minggu_mulai
  )
)
insert into public.penilaian (anak_id, guru_id, minggu_mulai, catatan_guru)
select h.id, g.user_id, h.minggu_mulai, 'Dummy mingguan 2026/2027-Ganjil'
from header_baru h
cross join guru_tersedia g
where g.user_id is not null;

with aspek_row as (
  select id, row_number() over (order by id) as ai
  from public.aspek
),
siswa as (
  select a.id, row_number() over (order by a.nama_lengkap) as urut
  from public.anak a
  join public.kelompok k on k.id = a.kelompok_id
  where a.aktif is true
    and k.nama in ('Kelompok A', 'Kelompok B')
),
pen as (
  select p.id as penilaian_id, s.urut, p.minggu_mulai
  from public.penilaian p
  join siswa s on s.id = p.anak_id
  where p.minggu_mulai between '2026-07-06'::date and '2026-07-27'::date
),
calon as (
  select
    p.penilaian_id,
    a.id as aspek_id,
    (1 + ((p.urut + a.ai + extract(day from p.minggu_mulai)::int) % 4))::int as nilai
  from pen p
  cross join aspek_row a
)
insert into public.penilaian_aspek (penilaian_id, aspek_id, nilai)
select c.penilaian_id, c.aspek_id, c.nilai
from calon c
where not exists (
  select 1 from public.penilaian_aspek pa
  where pa.penilaian_id = c.penilaian_id
    and pa.aspek_id = c.aspek_id
);

select public.rdm_refresh_rekap('2026/2027-Ganjil') as jumlah_baris_agregat;

select k.nama as kelas, count(*) as jumlah_siswa
from public.anak a
join public.kelompok k on k.id = a.kelompok_id
where a.aktif is true
group by k.nama
order by k.nama;

select semester, kelas, count(*) as jumlah_rekap
from public.rdm_rekap_semester
group by semester, kelas
order by semester, kelas;
