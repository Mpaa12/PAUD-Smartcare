// =============================================================================
// PAUD SmartCare - src/main.js (VERSI REVISI FINAL + SINKRON CSS RESPONSIVE)
//
// Ringkasan perbaikan logika:
// - Class dinamis `.tab-beranda` pada `.sh` agar logo di HP hanya tampil di Beranda.
// - Akses data anak dibatasi per role: admin, guru (kelas ampu), ortu (anak terkait).
// - Absensi, Siswa, Penilaian, dan Laporan tidak lagi menampilkan kelas di luar hak akses.
// - Filter kelompok dinamis mengikuti kelas yang tersedia untuk user (guru tanpa opsi "Semua").
// - selectedAnakId / laporanAnakId disinkronkan & divalidasi agar tidak stale.
// - Simpan penilaian & kirim laporan divalidasi ulang sebelum menulis ke database.
// - Halaman khusus admin diblokir untuk role lain.
// - Ubah Sandi tersedia untuk semua role lewat Supabase Auth.
// - Teks mojibake dibersihkan.
//
// Penanda fungsi: cari "// --- FUNGSI:" untuk navigasi cepat.
// =============================================================================

// ==========================================================================
// 1. IMPORT & KONFIGURASI DASAR
// ==========================================================================
import "./style.css";
import { supabase } from "./lib/supabase.js";
import { state } from "./lib/state.js";
import { viewRdmPortal, bindRdmPortal } from "./lib/rdm.js";
import {
  aktifkanNotifikasi,
  kirimNotifikasiLaporan,
  nonaktifkanNotifikasi,
  notifikasiDidukung,
  statusNotifikasi,
} from "./lib/notifikasi.js";
import ExcelJS from "exceljs";

const SKALA = [
  { v: 1, kode: "BB", label: "Belum Berkembang", harian: "Perlu bimbingan" },
  { v: 2, kode: "MB", label: "Mulai Berkembang", harian: "Mulai tampak" },
  {
    v: 3,
    kode: "BSH",
    label: "Berkembang Sesuai Harapan",
    harian: "Sesuai harapan",
  },
  { v: 4, kode: "BSB", label: "Berkembang Sangat Baik", harian: "Sangat baik" },
];

const STATUS_ABSEN = ["Hadir", "Sakit", "Izin", "Alfa"];

// --- FUNGSI: getSkala ---
const getSkala = (v) => SKALA.find((s) => s.v === Number(v)) || SKALA[0];

// --- FUNGSI: skorKePredikat ---
function skorKePredikat(avg) {
  if (!avg || Number.isNaN(avg)) return null;
  if (avg >= 3.5) return SKALA[3];
  if (avg >= 2.5) return SKALA[2];
  if (avg >= 1.5) return SKALA[1];
  return SKALA[0];
}

// --- FUNGSI: toISO ---
function toISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dt = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dt}`;
}

// --- FUNGSI: keSenin ---
function keSenin(isoDate) {
  const d = isoDate ? new Date(isoDate + "T00:00:00") : new Date();
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return toISO(d);
}

// --- FUNGSI: getRentangMinggu ---
function getRentangMinggu(isoDate) {
  const seninISO = keSenin(isoDate);
  const senin = new Date(seninISO + "T00:00:00");
  const jumat = new Date(senin);
  jumat.setDate(senin.getDate() + 4);
  return { senin: seninISO, jumat: toISO(jumat) };
}

const NAMA_BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const liburCache = {};

// --- FUNGSI: getLiburTetap ---
function getLiburTetap(year) {
  return {
    [`${year}-01-01`]: "Tahun Baru Masehi",
    [`${year}-05-01`]: "Hari Buruh Internasional",
    [`${year}-06-01`]: "Hari Lahir Pancasila",
    [`${year}-08-17`]: "Hari Kemerdekaan RI",
    [`${year}-12-25`]: "Hari Raya Natal",
  };
}

// --- FUNGSI: fetchLiburTahun ---
async function fetchLiburTahun(year) {
  if (liburCache[year]) return liburCache[year];
  const map = getLiburTetap(year);
  try {
    const res = await fetch(
      `https://api-harilibur.vercel.app/api?year=${year}`,
    );
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        data.forEach((item) => {
          if (item.holiday_date && item.holiday_name) {
            const parts = item.holiday_date.split("-");
            if (parts.length === 3) {
              const iso = `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
              map[iso] = item.holiday_name;
            }
          }
        });
      }
    }
  } catch {
    // fallback lokal tetap dipakai
  }
  liburCache[year] = map;
  return map;
}

// --- FUNGSI: infoLiburTanggal ---
function infoLiburTanggal(iso, liburMap = {}) {
  if (!iso) return null;
  if (liburMap[iso]) return `Libur Nasional: ${liburMap[iso]}`;
  const hari = new Date(iso + "T00:00:00").getDay();
  if (hari === 6) return "Libur Akhir Pekan (Sabtu)";
  if (hari === 0) return "Libur Akhir Pekan (Minggu)";
  return null;
}

const ASPEK_DEFAULT = [
  { id: 1, nama: "Nilai Agama dan Budi Pekerti" },
  { id: 2, nama: "Jati Diri" },
  { id: 3, nama: "Dasar-dasar Literasi" },
];

const ASPEK_ORTU_6 = [
  "Nilai Agama dan Moral",
  "Fisik Motorik",
  "Kognitif",
  "Bahasa",
  "Sosial Emosional",
  "Seni",
];

const EMAIL_GURU_MAP = {
  "Iis Karmilah": "iis.karmilah@paud.com",
  "Naila Aulia": "naila.aulia@paud.com",
  "Salma Putri": "salma.putri@paud.com",
  "Siti Rohmah": "siti.rohmah@paud.com",
  "Siti Zainab": "siti.zainab@paud.com",
  "Siti Zaonah": "siti.zaonah@paud.com",
};

const app = document.querySelector("#app");

let currentUser = null;
let userRole = null;
let guruAktif = null;
let kelasDiampuIds = [];
let anakOrtuList = [];
let semuaGuru = [];
let semuaOrtuRelasi = [];
let semuaAbsensi = [];
let currentTab = "beranda";
let sidebarScrollLeft = 0;
let selectedAnakId = null;
let selectedKelompok = "semua";

let selectedTanggal = toISO(new Date());
let tanggalAbsen = toISO(new Date());
let calViewYear = new Date().getFullYear();
let calViewMonth = new Date().getMonth();
let calOpen = false;
let calMode = "penilaian";
let protaWeeksBySenin = new Map();
let protaSelectedSenin = null;

let laporanMode = "mingguan";
let laporanAnakId = null;
let laporanAspekFilter = "avg";
let laporanMingguRef = keSenin(toISO(new Date()));

let notifikasiAktif = false;
let realtimeChannel = null;
let realtimeRenderTimer = null;
let skorDipilih = {};
let protaYearName = "2026/2027";
let protaWeekId = null;
let protaRentang = null;

// --- FUNGSI: resetSkorDipilih ---
function resetSkorDipilih() {
  const next = {};
  (state.aspek || ASPEK_DEFAULT).forEach((a) => {
    next[a.id] = 3;
  });
  skorDipilih = next;
}

// --- FUNGSI: escapeAttr ---
function escapeAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// ==========================================================================
// 2. UTILITAS
// ==========================================================================
// --- FUNGSI: toast ---
function toast(msg) {
  let el = document.querySelector("#toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3000);
}

// --- FUNGSI: fmtTanggal ---
function fmtTanggal(iso) {
  if (!iso) return "-";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// --- FUNGSI: fmtTanggalPendek ---
function fmtTanggalPendek(iso) {
  if (!iso) return "-";
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

// --- FUNGSI: bolehNilaiAnak ---
function bolehNilaiAnak(anak) {
  if (!anak) return false;
  if (userRole === "admin") return true;
  return kelasDiampuIds.includes(anak.kelompok_id);
}

// --- FUNGSI: getAnakTerfilterRole ---
function getAnakTerfilterRole() {
  const base =
    userRole === "admin"
      ? state.anak
      : userRole === "guru"
        ? state.anak.filter((a) => kelasDiampuIds.includes(a.kelompok_id))
        : [];
  return [...base].sort(
    (a, b) =>
      (a.kelompok?.nama || "").localeCompare(b.kelompok?.nama || "", "id") ||
      (a.nama_lengkap || "").localeCompare(b.nama_lengkap || "", "id"),
  );
}

// --- FUNGSI: getAnakByIdUntukUser ---
function getAnakByIdUntukUser(id) {
  if (!id) return null;
  if (userRole === "ortu") {
    return anakOrtuList.find((a) => String(a.id) === String(id)) || null;
  }
  return (
    getAnakTerfilterRole().find((a) => String(a.id) === String(id)) || null
  );
}

// --- FUNGSI: getKelompokFilterOptions ---
function getKelompokFilterOptions() {
  if (userRole === "guru") {
    return state.kelompok.filter((k) => kelasDiampuIds.includes(k.id));
  }
  if (userRole === "ortu") {
    const idKelompokAnak = new Set(
      anakOrtuList.map((a) => a.kelompok_id).filter(Boolean),
    );
    return state.kelompok.filter((k) => idKelompokAnak.has(k.id));
  }
  return state.kelompok;
}

// --- FUNGSI: renderKelompokFilterButtons ---
function renderKelompokFilterButtons() {
  const opsi = getKelompokFilterOptions();
  const tombolSemua =
    userRole === "guru"
      ? ""
      : `<button class="rc ${selectedKelompok === "semua" ? "on" : ""}" data-kls="semua">Semua</button>`;
  return `
    ${tombolSemua}
    ${opsi
      .map(
        (k) =>
          `<button class="rc ${selectedKelompok === k.nama ? "on" : ""}" data-kls="${k.nama}">${k.nama}</button>`,
      )
      .join("")}
  `;
}

// --- FUNGSI: normalizeSelectedKelompok ---
function normalizeSelectedKelompok() {
  const opsi = getKelompokFilterOptions().map((k) => k.nama);

  if (userRole === "guru") {
    if (!opsi.length) {
      selectedKelompok = "";
    } else if (!opsi.includes(selectedKelompok)) {
      selectedKelompok = opsi[0];
    }
    return;
  }

  if (selectedKelompok !== "semua" && !opsi.includes(selectedKelompok)) {
    selectedKelompok = "semua";
  }
}

// --- FUNGSI: syncSelectedAnak ---
function syncSelectedAnak() {
  if (userRole === "ortu") {
    if (!anakOrtuList.length) {
      selectedAnakId = null;
      laporanAnakId = null;
      return;
    }
    if (!anakOrtuList.some((a) => String(a.id) === String(selectedAnakId))) {
      selectedAnakId = anakOrtuList[0].id;
    }
    if (
      laporanAnakId &&
      !anakOrtuList.some((a) => String(a.id) === String(laporanAnakId))
    ) {
      laporanAnakId = null;
    }
    return;
  }

  const allowed = getAnakTerfilterRole();
  if (!allowed.length) {
    if (userRole === "guru" || userRole === "admin") {
      selectedAnakId = null;
      laporanAnakId = null;
    }
    return;
  }
  if (
    selectedAnakId &&
    !allowed.some((a) => String(a.id) === String(selectedAnakId))
  ) {
    selectedAnakId = allowed[0].id;
  }
  if (
    laporanAnakId &&
    !allowed.some((a) => String(a.id) === String(laporanAnakId))
  ) {
    laporanAnakId = null;
  }
}

// --- FUNGSI: legendaSkorHtml ---
function legendaSkorHtml() {
  return `
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
      ${SKALA.map((s) => `<span class="ch" style="font-size:11px">${s.v} = ${s.kode} (${s.label})</span>`).join("")}
    </div>
  `;
}

// --- FUNGSI: getBackupInfo ---
function getBackupInfo() {
  const saved = localStorage.getItem("paud_last_backup");
  if (saved) return JSON.parse(saved);
  return {
    waktu: "Belum pernah dicadangkan",
    jenis: "Excel (.xlsx)",
    status: "Siap",
  };
}

// --- FUNGSI: getDaftarOrtuUnik ---
function getDaftarOrtuUnik() {
  const map = new Map();
  semuaOrtuRelasi.forEach((r) => {
    const anak = state.anak.find((a) => String(a.id) === String(r.anak_id));
    const namaAnak = anak?.nama_lengkap || "Anak";
    if (!map.has(r.profile_id)) {
      map.set(r.profile_id, { profile_id: r.profile_id, label: [namaAnak] });
    } else {
      map.get(r.profile_id).label.push(namaAnak);
    }
  });
  return Array.from(map.values()).map((item) => ({
    profile_id: item.profile_id,
    label: `Wali dari: ${item.label.join(" & ")}`,
  }));
}

// ==========================================================================
// 3. AMBIL DATA SUPABASE & DETEKSI ROLE
// ==========================================================================
// --- FUNGSI: loadProfileAndRole ---
async function loadProfileAndRole() {
  guruAktif = null;
  kelasDiampuIds = [];
  anakOrtuList = [];
  userRole = null;
  if (!currentUser) return;

  const { data: adm } = await supabase
    .from("admin")
    .select("id")
    .eq("user_id", currentUser.id)
    .maybeSingle();
  if (adm) {
    userRole = "admin";
    return;
  }

  const { data: g } = await supabase
    .from("guru")
    .select("*")
    .eq("user_id", currentUser.id)
    .maybeSingle();
  if (g) {
    userRole = "guru";
    guruAktif = g;
    const { data: rel } = await supabase
      .from("guru_kelompok")
      .select("kelompok_id, is_wali_kelas")
      .eq("guru_id", g.id);
    kelasDiampuIds = (rel || []).map((r) => r.kelompok_id);
    return;
  }

  const { data: oa } = await supabase
    .from("ortu_anak")
    .select("anak_id, hubungan")
    .eq("profile_id", currentUser.id);
  if (oa && oa.length > 0) {
    userRole = "ortu";
  }
}

// --- FUNGSI: loadMasterData ---
async function loadMasterData() {
  const [
    { data: kelompok },
    { data: aspek },
    { data: anak },
    { data: guruList },
    { data: ortuRel },
    { data: absenRows },
  ] = await Promise.all([
    supabase.from("kelompok").select("*").order("id"),
    supabase.from("aspek").select("*").order("id"),
    supabase
      .from("anak")
      .select("*, kelompok(nama)")
      .eq("aktif", true)
      .order("nama_lengkap"),
    supabase.from("guru").select("*").order("nama_lengkap"),
    supabase.from("ortu_anak").select("profile_id, anak_id, hubungan, email"),
    supabase
      .from("absensi")
      .select("id, anak_id, tanggal, status, keterangan")
      .order("tanggal", { ascending: false })
      .range(0, 4999),
  ]);

  state.kelompok = kelompok || [];
  state.aspek = aspek && aspek.length ? aspek : ASPEK_DEFAULT;
  state.anak = anak || [];
  semuaGuru = guruList || [];
  semuaOrtuRelasi = ortuRel || [];
  semuaAbsensi = absenRows || [];

  if (!Object.keys(skorDipilih).length) {
    resetSkorDipilih();
  } else {
    (state.aspek || []).forEach((a) => {
      if (skorDipilih[a.id] == null) skorDipilih[a.id] = 3;
    });
  }

  if (userRole === "ortu") {
    const myAnakIds = semuaOrtuRelasi
      .filter((r) => r.profile_id === currentUser.id)
      .map((r) => String(r.anak_id));
    anakOrtuList = state.anak
      .filter((a) => myAnakIds.includes(String(a.id)))
      .sort((a, b) =>
        (a.nama_lengkap || "").localeCompare(b.nama_lengkap || "", "id"),
      );
  }
  normalizeSelectedKelompok();
  syncSelectedAnak();
}

// --- FUNGSI: loadPenilaian ---
async function loadPenilaian(anakId) {
  const { data } = await supabase
    .from("penilaian")
    .select("*, penilaian_aspek(aspek_id, nilai)")
    .eq("anak_id", anakId)
    .order("minggu_mulai", { ascending: false });
  return data || [];
}

// --- FUNGSI: loadProtaMingguan ---
const PROTA_ELEMEN_BY_ASPEK = { 1: "A", 2: "J", 3: "L" };

async function loadProtaMingguan(mingguMulai) {
  const { data, error } = await supabase
    .from("prota_mingguan")
    .select("id, minggu_mulai, bulan, tema, subtema, libur, prota_tp(id, elemen, urutan, teks)")
    .eq("minggu_mulai", mingguMulai)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function tpUntukAspek(plan, aspekId) {
  const elemen = PROTA_ELEMEN_BY_ASPEK[aspekId];
  return (plan?.prota_tp || [])
    .filter((tp) => tp.elemen === elemen)
    .sort((a, b) => a.urutan - b.urutan);
}

function tambahHariIso(isoDate, hari) {
  const d = new Date(isoDate + "T00:00:00");
  d.setDate(d.getDate() + hari);
  return toISO(d);
}

function labelMingguSeninJumat(seninISO) {
  return `${fmtTanggalPendek(seninISO)} - ${fmtTanggalPendek(tambahHariIso(seninISO, 4))}`;
}

async function loadProtaRentang() {
  if (protaRentang) return protaRentang;
  const { data, error } = await supabase
    .from("prota_mingguan")
    .select("minggu_mulai")
    .order("minggu_mulai", { ascending: true });
  if (error || !data?.length) return null;
  const mulai = data[0].minggu_mulai;
  protaRentang = {
    mulai,
    selesai: tambahHariIso(data[data.length - 1].minggu_mulai, 4),
    tahunAjaran: `${Number(mulai.slice(0, 4))}/${Number(mulai.slice(0, 4)) + 1}`,
  };
  return protaRentang;
}

// --- FUNGSI: loadSemuaPenilaian ---
async function loadSemuaPenilaian() {
  const { data } = await supabase
    .from("penilaian")
    .select(
      "anak_id, minggu_mulai, catatan_guru, penilaian_aspek(aspek_id, nilai)",
    )
    .order("minggu_mulai", { ascending: true })
    .range(0, 4999);
  return data || [];
}

// --- FUNGSI: loadBiodataAnak ---
async function loadBiodataAnak(anakIds) {
  if (!anakIds.length) return new Map();
  const { data } = await supabase
    .from("biodata_anak")
    .select("*")
    .in("anak_id", anakIds);
  return new Map((data || []).map((row) => [String(row.anak_id), row]));
}

// ==========================================================================
// 4. LOGIN
// ==========================================================================
// --- FUNGSI: renderLogin ---
function renderLogin(pesanError = "") {
  app.innerHTML = `
    <div class="login-scene">
      <img class="login-background" src="/icon-animasi/latar.png" alt="" aria-hidden="true" />
      <img class="login-decor login-sun" src="/icon-animasi/matahari.png" alt="" aria-hidden="true" />
      <img class="login-decor login-cloud" src="/icon-animasi/awan.png" alt="" aria-hidden="true" />
      <img class="login-decor login-mosque" src="/icon-animasi/masjid.png" alt="" aria-hidden="true" />
      <img class="login-decor login-moon" src="/icon-animasi/bulan.png" alt="" aria-hidden="true" />
      <img class="login-decor login-star" src="/icon-animasi/bintang.png" alt="" aria-hidden="true" />
      <img class="login-decor login-board" src="/icon-animasi/papan_nama.png" alt="" aria-hidden="true" />

      <h1 class="login-brand" style="
        margin:0; font-size:clamp(22px, 5vw, 34px); font-weight:900; color:#ffffff;
        letter-spacing:0.5px; text-shadow: 0 2px 0 #8a4b12, 0 4px 10px rgba(0,0,0,0.28);
        line-height:1.1;
      ">PAUD SmartCare</h1>

      <div class="login-card" style="
        background:rgba(255, 255, 255, 0.94); backdrop-filter:blur(4px);
        border:2px solid #f5d061; border-radius:26px; padding:clamp(18px, 4vw, 24px);
        box-shadow:0 16px 40px rgba(120, 80, 10, 0.14);
        display:flex; flex-direction:column; align-items:center; text-align:center;
        box-sizing:border-box;
      ">
        <img
          src="/icon-animasi/logo-sekolah.jpeg" alt="Logo Sekolah"
          onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
          style="width:clamp(58px, 14vw, 74px);height:clamp(58px, 14vw, 74px);object-fit:contain;margin-bottom:6px;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.1));"
        />
        <div style="
          display:none; width:66px;height:66px;border-radius:18px;
          background:linear-gradient(135deg,#fde047,#f59e0b);
          align-items:center;justify-content:center;font-size:32px;margin-bottom:6px;
          box-shadow:0 8px 18px rgba(245,158,11,0.28);
        ">🏫</div>

        <h2 style="margin:6px 0 14px;font-size:clamp(19px, 4vw, 22px);font-weight:900;color:#4a2508">Selamat Datang!</h2>

        <form id="form-login" style="width:100%;display:flex;flex-direction:column;gap:12px;text-align:left">
          <label>Email <input type="email" id="login-email" required placeholder="nama@paud.com" style="border-color:#f5d061" /></label>
          <label>Password
            <div class="pass-wrap">
              <input type="password" id="login-pass" required placeholder="Masukkan password" style="border-color:#f5d061" />
              <button type="button" class="pass-toggle" id="btn-lihat-pass" aria-label="Tampilkan password" aria-pressed="false" title="Tampilkan password">👁</button>
            </div>
          </label>
          <button
            type="submit" id="btn-login"
            style="
              margin-top:6px; padding:12px; border-radius:14px; font-size:15px; font-weight:800;
              background:linear-gradient(90deg,#2563eb,#3b82f6); color:#fff; border:0; cursor:pointer;
              box-shadow:0 8px 18px rgba(37,99,235,0.28);
            "
          >Masuk</button>
        </form>

        <div id="login-err" style="color:#c62828;font-weight:700;margin-top:10px;font-size:13px"></div>
        <div style="margin-top:10px;font-size:12px;color:#7c6f64">Lupa password? Hubungi admin sekolah</div>
      </div>

      <img class="login-decor login-boy" src="/icon-animasi/anak_laki.png" alt="" aria-hidden="true" />
      <img class="login-decor login-girl" src="/icon-animasi/anak_perempuan.png" alt="" aria-hidden="true" />
      <img class="login-decor login-plant" src="/icon-animasi/tanaman.png" alt="" aria-hidden="true" />
      <img class="login-decor login-pen" src="/icon-animasi/pena_tinta.png" alt="" aria-hidden="true" />
    </div>
  `;

  if (pesanError) {
    app.querySelector("#login-err").textContent = pesanError;
  }

  app.querySelector("#btn-lihat-pass")?.addEventListener("click", () => {
    const input = app.querySelector("#login-pass");
    const btn = app.querySelector("#btn-lihat-pass");
    const tampil = input.type === "password";
    input.type = tampil ? "text" : "password";
    btn.textContent = tampil ? "🙈" : "👁";
    btn.setAttribute("aria-label", tampil ? "Sembunyikan password" : "Tampilkan password");
    btn.setAttribute("aria-pressed", String(tampil));
    btn.title = tampil ? "Sembunyikan password" : "Tampilkan password";
  });

  app.querySelector("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = app.querySelector("#login-email").value.trim().toLowerCase();
    const password = app.querySelector("#login-pass").value;
    const btn = app.querySelector("#btn-login");
    const errBox = app.querySelector("#login-err");

    if (!email.endsWith("@paud.com")) {
      errBox.textContent = "Gunakan email resmi berakhiran @paud.com.";
      return;
    }

    btn.disabled = true;
    btn.textContent = "Memeriksa...";
    errBox.textContent = "";

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) {
      errBox.textContent = "Email atau password salah.";
      btn.disabled = false;
      btn.textContent = "Masuk";
      return;
    }

    currentUser = data.user;
    selectedAnakId = null;
    resetSkorDipilih();
    await loadProfileAndRole();
    if (!userRole) {
      await supabase.auth.signOut();
      currentUser = null;
      errBox.textContent = "Akun belum memiliki peran. Hubungi admin sekolah.";
      btn.disabled = false;
      btn.textContent = "Masuk";
      return;
    }
    await loadMasterData();
    notifikasiAktif = userRole === "ortu" ? await statusNotifikasi() : false;
    pasangRealtime();
    currentTab = "beranda";
    render();
  });
}

// ==========================================================================
// 5. SHELL (SIDEBAR SESUAI ROLE)
// ==========================================================================
// --- FUNGSI: getMenuByRole ---
function getMenuByRole() {
  if (userRole === "ortu") {
    return [
      {
        id: "beranda",
        img: "/icon-animasi/icon-beranda.png",
        bg: "#ffedd5",
        label: "Beranda",
      },
      {
        id: "perkembangan",
        img: "/icon-animasi/icon-nilai.png",
        bg: "#fef3c7",
        label: "Perkembangan",
      },
      {
        id: "anak_saya",
        img: "/icon-animasi/icon-siswa.png",
        bg: "#dcfce7",
        label: "Anak Saya",
      },
      {
        id: "ubah_sandi",
        emoji: "🔐",
        bg: "#e0e7ff",
        label: "Ubah Sandi",
      },
    ];
  }
  if (userRole === "admin") {
    return [
      {
        id: "beranda",
        img: "/icon-animasi/icon-beranda.png",
        bg: "#ffedd5",
        label: "Beranda",
      },
      {
        id: "data_guru",
        img: "/icon-animasi/icon-guru.png",
        bg: "#dbeafe",
        label: "Data Guru",
      },
      {
        id: "siswa",
        img: "/icon-animasi/icon-siswa.png",
        bg: "#dcfce7",
        label: "Data Anak",
      },
      {
        id: "data_ortu",
        img: "/icon-animasi/icon-laporan.png",
        bg: "#fce7f3",
        label: "Data Orang Tua",
      },
      {
        id: "akun",
        img: "/icon-animasi/icon-nilai.png",
        bg: "#fef3c7",
        label: "Akun Pengguna",
      },
      {
        id: "backup",
        img: "/icon-animasi/icon-rekap.png",
        bg: "#f3e8ff",
        label: "Backup Data",
      },
      { id: "prota", emoji: "📅", bg: "#fef3c7", label: "PROTA & Kalender" },
      {
        id: "rdm",
        emoji: "📤",
        emojiBadge: "🔄",
        bg: "#ede9fe",
        label: "Ekspor RDM",
      },
      {
        id: "ubah_sandi",
        emoji: "🔐",
        bg: "#e0e7ff",
        label: "Ubah Sandi",
      },
    ];
  }
  return [
    {
      id: "beranda",
      img: "/icon-animasi/icon-beranda.png",
      bg: "#ffedd5",
      label: "Beranda",
    },
    { id: "siswa", img: "/icon-animasi/icon-siswa.png", bg: "#dcfce7", label: "Data Anak" },
    { id: "absensi", img: "/icon-animasi/icon-rekap.png", bg: "#e0f2fe", label: "Absensi" },
    {
      id: "penilaian",
      img: "/icon-animasi/icon-nilai.png",
      bg: "#fef3c7",
      label: "Input Perkembangan",
    },
    {
      id: "laporan",
      img: "/icon-animasi/icon-laporan.png",
      bg: "#fce7f3",
      label: "Laporan",
    },
    { id: "prota", emoji: "📅", bg: "#fef3c7", label: "PROTA & Kalender" },
    {
      id: "rdm",
      emoji: "📤",
      emojiBadge: "🔄",
      bg: "#ede9fe",
      label: "Ekspor RDM",
    },
    {
      id: "ubah_sandi",
      emoji: "🔐",
      bg: "#e0e7ff",
      label: "Ubah Sandi",
    },
  ];
}

// --- FUNGSI: renderShell ---
function renderShell(contentHtml) {
  const menu = getMenuByRole();
  const namaKelasDiampu = state.kelompok
    .filter((k) => kelasDiampuIds.includes(k.id))
    .map((k) => k.nama)
    .join(", ");

  const labelRole =
    userRole === "admin"
      ? "Administrator"
      : userRole === "ortu"
        ? "Orang Tua / Wali"
        : namaKelasDiampu
          ? `Pengampu: ${namaKelasDiampu}`
          : "Mode Lihat Saja";

  const namaTampil =
    userRole === "admin"
      ? "Admin PAUD"
      : userRole === "ortu"
        ? "Ayah / Bunda"
        : guruAktif?.nama_lengkap || currentUser?.email;

  app.innerHTML = `
    <div class="sh ${currentTab === "beranda" ? "tab-beranda" : ""}">
      <aside class="sd">
        <div class="lg">
          <img
            src="/icon-animasi/logo-sekolah.jpeg" alt="Logo RA Al-Ukhuwah" class="lgi-img"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
          />
          <div class="lgi" style="display:none">SC</div>
          <div class="lg-teks">PAUD<br>SmartCare</div>
        </div>
        ${menu
          .map(
            (m) => `
          <button class="ni ${currentTab === m.id ? "on" : ""}" data-tab="${m.id}">
            <span class="nav-ico ${m.emoji ? "nav-ico-emoji" : ""}" style="background:${m.bg}">
              ${
                m.emoji
                  ? `<span class="nav-emoji" aria-hidden="true">${m.emoji}${
                      m.emojiBadge
                        ? `<i class="nav-emoji-badge">${m.emojiBadge}</i>`
                        : ""
                    }</span>`
                  : `<img src="${m.img}" alt="${m.label}" onerror="this.style.display='none'" />`
              }
            </span>
            ${m.label}
          </button>
        `,
          )
          .join("")}

        <div class="sd-user">
          <div class="sd-user-info">
            <div style="font-weight:800;font-size:14px">${namaTampil}</div>
            <div class="mu" style="font-size:12px;margin-bottom:10px">${labelRole}</div>
          </div>
          <button class="bs" id="btn-logout" style="width:100%">Keluar</button>
        </div>
      </aside>
      <main class="mn">${contentHtml}</main>
    </div>
  `;

  const sidebar = app.querySelector(".sd");
  if (sidebar && window.matchMedia("(max-width: 900px)").matches) {
    sidebar.scrollLeft = sidebarScrollLeft;
    const activeMenu = sidebar.querySelector(".ni.on");
    if (activeMenu) {
      const sidebarRect = sidebar.getBoundingClientRect();
      const activeRect = activeMenu.getBoundingClientRect();
      if (activeRect.right > sidebarRect.right) {
        sidebar.scrollLeft += activeRect.right - sidebarRect.right;
      } else if (activeRect.left < sidebarRect.left) {
        sidebar.scrollLeft -= sidebarRect.left - activeRect.left;
      }
      sidebarScrollLeft = sidebar.scrollLeft;
    }
  }

  app.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      calOpen = false;
      currentTab = btn.dataset.tab;
      if (
        (currentTab === "laporan" || currentTab === "perkembangan") &&
        userRole !== "ortu"
      ) {
        laporanAnakId = null;
      }
      render();
    });
  });

  app.querySelector("#btn-logout").addEventListener("click", async () => {
    await supabase.auth.signOut();
    currentUser = null;
    userRole = null;
    guruAktif = null;
    kelasDiampuIds = [];
    anakOrtuList = [];
    semuaAbsensi = [];
    selectedAnakId = null;
    notifikasiAktif = false;
    if (realtimeChannel) {
      supabase.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
    skorDipilih = {};
    renderLogin();
  });
}

// ==========================================================================
// 6. BERANDA (ORTU, GURU, ADMIN)
// ==========================================================================
// --- FUNGSI: viewBerandaOrtu ---
async function viewBerandaOrtu() {
  syncSelectedAnak();
  const anak =
    anakOrtuList.find((a) => String(a.id) === String(selectedAnakId)) ||
    anakOrtuList[0] ||
    null;
  if (anak) selectedAnakId = anak.id;
  const riwayat = anak ? await loadPenilaian(anak.id) : [];
  const terbaru = riwayat[0] || null;
  const absenAnak = anak
    ? semuaAbsensi.filter((x) => String(x.anak_id) === String(anak.id))
    : [];
  const rekapOrtu = {
    Hadir: absenAnak.filter((x) => x.status === "Hadir").length,
    Sakit: absenAnak.filter((x) => x.status === "Sakit").length,
    Izin: absenAnak.filter((x) => x.status === "Izin").length,
    Alfa: absenAnak.filter((x) => x.status === "Alfa").length,
  };

  const avgAspek = (aspekId) => {
    if (!terbaru || !terbaru.penilaian_aspek?.length) return 3;
    const pa = terbaru.penilaian_aspek.find(
      (item) => String(item.aspek_id) === String(aspekId),
    );
    return pa ? Number(pa.nilai) : 3;
  };

  return `
    <div class="top">
      <div class="mu" style="font-weight:800">Beranda Orang Tua</div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span class="ch mint">Hadir: ${rekapOrtu.Hadir} hari</span>
        <span class="ch peach">${riwayat.length > 0 ? "Ada laporan perkembangan" : "Belum ada laporan baru"}</span>
        ${
          anakOrtuList.length > 1
            ? `<select id="ortu-pilih-anak" style="padding:8px 14px;border-radius:999px;font-weight:800;border:2px solid var(--ln)">
              ${anakOrtuList.map((a) => `<option value="${a.id}" ${String(a.id) === String(anak?.id) ? "selected" : ""}>${a.nama_lengkap}</option>`).join("")}
            </select>`
            : `<span class="ch mint">${anak?.nama_lengkap || "Anak Saya"}</span>`
        }
      </div>
    </div>

    <section class="hero">
      <div class="hero-deco hero-deco-ceria" aria-hidden="true"><span>📚 Belajar</span><span>✨</span><span>🎈 Bermain</span><span>✨</span><span>🌱 Tumbuh</span><span>🌈</span></div>
      <h1>Selamat datang, Ayah/Bunda</h1>
      <p>Lihat kabar dan perkembangan <b>${anak?.nama_lengkap || "ananda"}</b> di sekolah.</p>
      <img src="/icon-animasi/karakter-beranda.png" alt="Karakter PAUD" class="hero-char" onerror="this.style.display='none'" />
      <div class="qa">
        <button class="qb" data-go="perkembangan">
          <div class="qi" style="background:#fef3c7"><img src="/icon-animasi/icon-nilai.png" alt="Perkembangan" onerror="this.style.display='none'" /></div>
          <div>Lihat Perkembangan<small>Nilai 6 aspek belajar</small></div>
        </button>
        <button class="qb" data-go="perkembangan">
          <div class="qi" style="background:#dcfce7"><img src="/icon-animasi/icon-laporan.png" alt="Laporan" onerror="this.style.display='none'" /></div>
          <div>Lihat Laporan<small>Mingguan &amp; bulanan</small></div>
        </button>
        <button class="qb" data-go="anak_saya">
          <div class="qi" style="background:#fce7f3"><img src="/icon-animasi/icon-siswa.png" alt="Anak Saya" onerror="this.style.display='none'" /></div>
          <div>Anak Saya<small>Biodata dan data anak</small></div>
        </button>
      </div>
    </section>

    <div class="cd" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div>
        <h2 style="margin:0;font-size:17px">🔔 Notifikasi di HP</h2>
        <div class="mu" style="margin-top:4px">${notifikasiAktif ? "Notifikasi laporan sudah aktif di perangkat ini." : "Aktifkan supaya laporan guru langsung muncul di HP."}</div>
      </div>
      <button class="bs" id="btn-notifikasi" ${notifikasiDidukung() ? "" : "disabled"}>
        ${notifikasiAktif ? "Nonaktifkan" : "Aktifkan Notifikasi"}
      </button>
    </div>

    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Rekap Kehadiran ${anak?.nama_lengkap || ""}</h2>
      <div class="mu" style="margin-bottom:12px">Ringkasan otomatis dari catatan guru (hanya tampil, tidak dapat diubah).</div>
      <div class="g3" style="grid-template-columns:repeat(4,minmax(120px,1fr))">
        <div class="cd" style="box-shadow:none;padding:14px"><div class="mu">Hadir</div><div class="st">${rekapOrtu.Hadir}</div></div>
        <div class="cd" style="box-shadow:none;padding:14px"><div class="mu">Sakit</div><div class="st">${rekapOrtu.Sakit}</div></div>
        <div class="cd" style="box-shadow:none;padding:14px"><div class="mu">Izin</div><div class="st">${rekapOrtu.Izin}</div></div>
        <div class="cd" style="box-shadow:none;padding:14px"><div class="mu">Alfa</div><div class="st">${rekapOrtu.Alfa}</div></div>
      </div>
    </div>

    <div class="g3" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
      <div class="cd">
        <h2 style="margin-top:0;font-size:18px">Catatan Guru Minggu Ini</h2>
        <div class="mu" style="font-size:12px;margin-bottom:8px">${terbaru ? `Minggu ${fmtTanggal(terbaru.minggu_mulai)}` : "Belum ada catatan minggu ini"}</div>
        <p style="margin:0;line-height:1.6">${terbaru?.catatan_guru || "Belum ada catatan tertulis dari guru untuk minggu ini."}</p>
      </div>
      <div class="cd">
        <h2 style="margin-top:0;font-size:18px">Laporan Terbaru</h2>
        <div class="mu" style="font-size:12px;margin-bottom:8px">Laporan mingguan &bull; ${terbaru ? fmtTanggal(terbaru.minggu_mulai) : "-"}</div>
        <p style="margin:0 0 12px"><span class="ch mint" style="margin-right:6px">Baru</span>${terbaru ? "Guru sudah mengirim laporan minggu ini." : "Laporan belum tersedia."}</p>
        <button class="bs" data-go="perkembangan">Buka Laporan</button>
      </div>
    </div>

    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Ringkasan Perkembangan Anak</h2>
      <div class="mu" style="margin-bottom:14px">Periode ${terbaru ? fmtTanggal(terbaru.minggu_mulai) : "belum ada data"}</div>
      <div style="display:flex;flex-direction:column;gap:10px">
        ${state.aspek
          .map((a) => {
            const sk = getSkala(avgAspek(a.id));
            return `
            <div class="pr">
              <div class="pr-row">
                <div style="font-weight:800;font-size:14px;min-width:190px">${a.nama}</div>
                <div style="display:flex;align-items:center;gap:10px;flex:1">
                  <div class="dots" style="flex:1">
                    ${[1, 2, 3, 4].map((n) => `<div class="dot ${n === sk.v ? "on" : ""}"></div>`).join("")}
                  </div>
                  <div class="mu" style="font-size:12px;font-weight:700">${sk.harian}</div>
                </div>
              </div>
            </div>
          `;
          })
          .join("")}
      </div>
    </div>
  `;
}

// --- FUNGSI: viewBerandaGuru ---
async function viewBerandaGuru() {
  const semuaNilai = await loadSemuaPenilaian();
  const rentang = getRentangMinggu(toISO(new Date()));
  const hariIni = toISO(new Date());
  const anakDiampu = getAnakTerfilterRole();
  const sudahIds = new Set(
    semuaNilai
      .filter((p) => p.minggu_mulai === rentang.senin)
      .map((p) => String(p.anak_id)),
  );
  const sudahDinilai = anakDiampu.filter((a) => sudahIds.has(String(a.id)));
  const belumDinilai = anakDiampu.filter((a) => !sudahIds.has(String(a.id)));
  const hadirHariIni = semuaAbsensi.filter(
    (x) =>
      x.tanggal === hariIni &&
      x.status === "Hadir" &&
      anakDiampu.some((a) => String(a.id) === String(x.anak_id)),
  ).length;

  return `
    <div class="top">
      <div class="mu" style="font-weight:800">Beranda Guru</div>
      <span class="ch mint">Minggu: ${fmtTanggalPendek(rentang.senin)} - ${fmtTanggalPendek(rentang.jumat)}</span>
    </div>
    <section class="hero">
      <div class="hero-deco hero-deco-ceria" aria-hidden="true"><span>☁️</span><span>✨</span><span>⭐</span><span>🎵</span><span>🌈</span></div>
      <h1>Selamat datang, ${guruAktif?.nama_lengkap || "Guru"}</h1>
      <p>Nilai perkembangan anak seminggu sekali, catat absensi harian, lalu kirim laporannya ke orang tua.</p>
      <img src="/icon-animasi/karakter-beranda.png" alt="Karakter PAUD" class="hero-char" onerror="this.style.display='none'" />
      <div class="qa">
        <button class="qb" data-go="absensi">
          <div class="qi" style="background:#e0f2fe"><img src="/icon-animasi/icon-rekap.png" alt="Absensi" onerror="this.style.display='none'" /></div>
          <div>Absensi Harian<small>Hadir hari ini: ${hadirHariIni}</small></div>
        </button>
        <button class="qb" data-go="penilaian">
          <div class="qi" style="background:#ffedd5"><img src="/icon-animasi/icon-nilai.png" alt="Input Perkembangan" onerror="this.style.display='none'" /></div>
          <div>Input Perkembangan<small>Cukup sekali seminggu</small></div>
        </button>
        <button class="qb" data-go="laporan">
          <div class="qi" style="background:#dcfce7"><img src="/icon-animasi/icon-laporan.png" alt="Buat Laporan" onerror="this.style.display='none'" /></div>
          <div>Buat Laporan<small>Tinjau lalu kirim</small></div>
        </button>
      </div>
    </section>
    <div class="g3">
      <div class="cd" style="border-color:#fed7aa"><div class="mu">Total Anak</div><div class="st">${anakDiampu.length}</div></div>
      <div class="cd" style="border-color:#bbf7d0"><div class="mu">Sudah Dinilai Minggu Ini</div><div class="st">${sudahDinilai.length}</div></div>
      <div class="cd" style="border-color:#fde68a"><div class="mu">Belum Dinilai Minggu Ini</div><div class="st">${belumDinilai.length}</div></div>
    </div>
    <div class="g3" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
      <div class="cd">
        <h2 style="margin-top:0;font-size:18px">Perlu Dinilai Minggu Ini</h2>
        ${
          belumDinilai.length === 0
            ? `<p class="mu">Mantap! Semua anak sudah dinilai minggu ini.</p>`
            : `<div style="display:flex;flex-direction:column;gap:10px">
              ${belumDinilai
                .slice(0, 6)
                .map(
                  (a) => `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border:2px solid var(--ln);border-radius:14px">
                  <div><div style="font-weight:800">${a.nama_lengkap}</div><div class="mu" style="font-size:12px">${a.kelompok?.nama || "-"}</div></div>
                  <button class="bt" data-nilai="${a.id}" style="padding:6px 14px;font-size:13px">Nilai</button>
                </div>
              `,
                )
                .join("")}
              ${belumDinilai.length > 6 ? `<div class="mu" style="font-size:12px">+ ${belumDinilai.length - 6} anak lainnya</div>` : ""}
            </div>`
        }
      </div>
      <div class="cd">
        <h2 style="margin-top:0;font-size:18px">Laporan Menunggu</h2>
        <p>${sudahDinilai.length} laporan siap ditinjau dan dikirim ke orang tua.</p>
        <button class="bs" data-go="laporan">Buka Laporan</button>
      </div>
    </div>
  `;
}

// --- FUNGSI: viewBerandaAdmin ---
function viewBerandaAdmin() {
  const uniqueOrtu = new Set(semuaOrtuRelasi.map((r) => r.profile_id)).size;
  const backupInfo = getBackupInfo();

  return `
    <div class="top"><div class="mu" style="font-weight:800">Beranda Admin</div></div>
    <section class="hero">
      <div class="hero-deco hero-deco-ceria" aria-hidden="true"><span>📚 Belajar</span><span>✨</span><span>🎈 Bermain</span><span>✨</span><span>🌱 Tumbuh</span><span>🌈</span></div>
      <h1>Selamat datang, Admin</h1>
      <p>Kelola data sekolah dan pastikan semuanya tersimpan aman.</p>
      <img src="/icon-animasi/karakter-beranda.png" alt="Karakter PAUD" class="hero-char" onerror="this.style.display='none'" />
      <div class="qa">
        <button class="qb" data-go="siswa">
          <div class="qi" style="background:#dcfce7"><img src="/icon-animasi/icon-siswa.png" alt="Tambah Anak" onerror="this.style.display='none'" /></div>
          <div>Tambah Anak<small>Daftarkan anak baru</small></div>
        </button>
        <button class="qb" data-go="akun">
          <div class="qi" style="background:#dbeafe"><img src="/icon-animasi/icon-guru.png" alt="Tambah Guru" onerror="this.style.display='none'" /></div>
          <div>Tambah Akun<small>Guru / Ortu / Admin</small></div>
        </button>
        <button class="qb" id="btn-quick-backup">
          <div class="qi" style="background:#f3e8ff"><img src="/icon-animasi/icon-rekap.png" alt="Cadangkan Data" onerror="this.style.display='none'" /></div>
          <div>Cadangkan Data<small>Unduh Excel (.xlsx)</small></div>
        </button>
      </div>
    </section>
    <div class="g3">
      <div class="cd" data-go="data_guru" style="cursor:pointer;border-color:#dbeafe"><div class="mu">Jumlah Guru</div><div class="st">${semuaGuru.length}</div></div>
      <div class="cd" data-go="siswa" style="cursor:pointer;border-color:#bbf7d0"><div class="mu">Jumlah Anak</div><div class="st">${state.anak.length}</div></div>
      <div class="cd" data-go="data_ortu" style="cursor:pointer;border-color:#fce7f3"><div class="mu">Jumlah Orang Tua</div><div class="st">${uniqueOrtu}</div></div>
    </div>
    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Cadangan Data Terakhir</h2>
      <p class="mu" style="margin:6px 0 14px">${backupInfo.waktu} &bull; ${backupInfo.jenis} &bull; <b>${backupInfo.status}</b></p>
      <button class="bs" data-go="backup">Lihat Semua</button>
    </div>
  `;
}

// ==========================================================================
// 7. ABSENSI (KHUSUS GURU), ADMIN, ORTU & BACKUP EXCEL
// ==========================================================================
// --- FUNGSI: viewAbsensi ---
async function viewAbsensi() {
  normalizeSelectedKelompok();
  const sourceAnak = userRole === "guru" ? getAnakTerfilterRole() : state.anak;
  const baseAnak = sourceAnak.filter((a) =>
    selectedKelompok === "semua" ? true : a.kelompok?.nama === selectedKelompok,
  );
  const liburMapAbsen = await fetchLiburTahun(Number(tanggalAbsen.slice(0, 4)));
  const liburInfo = infoLiburTanggal(tanggalAbsen, liburMapAbsen);
  const bisaEdit =
    !liburInfo &&
    userRole === "guru" &&
    baseAnak.some((a) => kelasDiampuIds.includes(a.kelompok_id));
  const absenTanggal = semuaAbsensi.filter((x) => x.tanggal === tanggalAbsen);
  const mapAbsenTanggal = new Map(
    absenTanggal.map((x) => [String(x.anak_id), x]),
  );
  const jumlahTercatat = baseAnak.filter((a) =>
    mapAbsenTanggal.has(String(a.id)),
  ).length;

  const rekapCounts = STATUS_ABSEN.reduce((acc, st) => {
    acc[st] = baseAnak.filter(
      (a) => mapAbsenTanggal.get(String(a.id))?.status === st,
    ).length;
    return acc;
  }, {});

  return `
    <div class="top">
      <div>
        <h2>Absensi Harian</h2>
        <div class="mu">
          ${bisaEdit ? "Catat kehadiran siswa per tanggal (Hadir, Sakit, Izin, Alfa)" : "Mode Lihat Saja (bukan pengampu kelas ini)"}
          &bull; <b>${jumlahTercatat}/${baseAnak.length}</b> tercatat di DB
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <div class="cal-wrap" style="min-width:210px">
          <button type="button" class="cal-trigger" id="cal-trigger"><span>📅 ${fmtTanggal(tanggalAbsen)}</span><span>▾</span></button>
          ${
            calOpen
              ? ((calMode = "absensi"),
                renderCalendarPopupHtml(await fetchLiburTahun(calViewYear), null, {
                  selected: tanggalAbsen,
                  rentang: getRentangMinggu(tanggalAbsen),
                  footerLabel: `Tanggal: <b>${fmtTanggalPendek(tanggalAbsen)}</b>`,
                }))
              : ""
          }
        </div>
        <div class="tp">
          ${renderKelompokFilterButtons()}
        </div>
      </div>
    </div>

    ${liburInfo ? `<div class="prota-libur">Libur: ${escapeAttr(liburInfo)} — tidak dapat mengisi data absensi pada tanggal ini.</div>` : ""}

    <div class="g3 g4-absen">
      <div class="cd"><div class="mu">Hadir</div><div class="st">${rekapCounts.Hadir}</div></div>
      <div class="cd"><div class="mu">Sakit</div><div class="st">${rekapCounts.Sakit}</div></div>
      <div class="cd"><div class="mu">Izin</div><div class="st">${rekapCounts.Izin}</div></div>
      <div class="cd"><div class="mu">Alfa</div><div class="st">${rekapCounts.Alfa}</div></div>
    </div>

    ${userRole === "guru" && !sourceAnak.length ? `<p class="nt">Akun guru ini belum dihubungkan ke kelas. Hubungi admin.</p>` : ""}
    <div class="cd sc">
      <table class="absen-table">
        <thead><tr><th>No</th><th>Nama Anak</th><th>Kelompok</th><th>Status</th><th>Keterangan</th></tr></thead>
        <tbody>
          ${baseAnak
            .map((a, i) => {
              const existing = mapAbsenTanggal.get(String(a.id));
              const statusVal = existing?.status || "Hadir";
              const ketVal = existing?.keterangan || "";
              const bolehRow =
                !liburInfo &&
                userRole === "guru" &&
                kelasDiampuIds.includes(a.kelompok_id);
              return `
              <tr data-absen-row="${a.id}">
                <td data-label="No">${i + 1}</td>
                <td data-label="Nama Anak"><b>${a.nama_lengkap}</b></td>
                <td data-label="Kelompok"><span class="ch mint">${a.kelompok?.nama || "-"}</span></td>
                <td data-label="Status">
                  ${
                    liburInfo
                      ? `<span class="ch peach">Libur</span>`
                      : bolehRow
                      ? `
                    <select data-absen-status="${a.id}" style="padding:6px 10px;border-radius:10px;border:1.5px solid var(--ln);font-weight:700">
                      ${STATUS_ABSEN.map((st) => `<option value="${st}" ${st === statusVal ? "selected" : ""}>${st}</option>`).join("")}
                    </select>
                  `
                      : existing
                        ? `<span class="ch">${statusVal}</span>`
                        : `<span class="ch peach">Belum dicatat</span>`
                  }
                </td>
                <td data-label="Keterangan">
                  ${
                    bolehRow
                      ? `
                    <input type="text" data-absen-ket="${a.id}" value="${escapeAttr(ketVal)}" placeholder="Opsional" style="padding:6px 10px;border-radius:10px;border:1.5px solid var(--ln)" />
                  `
                      : ketVal || "-"
                  }
                </td>
              </tr>
            `;
            })
            .join("")}
        </tbody>
      </table>
      ${bisaEdit ? `<div class="ra" style="margin-top:14px"><button class="bt" id="btn-simpan-absensi">Simpan Absensi ${fmtTanggal(tanggalAbsen)}</button></div>` : ""}
    </div>
  `;
}

// --- FUNGSI: viewDataGuru ---
function viewDataGuru() {
  return `
    <div class="top">
      <div><h2>Data Guru</h2><div class="mu">Daftar ${semuaGuru.length} guru terdaftar</div></div>
      <button class="bt" data-go="akun">+ Tambah Akun Guru</button>
    </div>
    <div class="cd sc">
      <table>
        <thead><tr><th>No</th><th>Nama Lengkap</th><th>Email</th></tr></thead>
        <tbody>
          ${semuaGuru
            .map(
              (g, i) => `
            <tr><td>${i + 1}</td><td><b>${g.nama_lengkap || "-"}</b></td><td>${g.email || EMAIL_GURU_MAP[g.nama_lengkap] || "-"}</td></tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// --- FUNGSI: viewDataOrtu ---
function viewDataOrtu() {
  return `
    <div class="top"><div><h2>Data Orang Tua</h2><div class="mu">Total ${semuaOrtuRelasi.length} relasi orang tua–anak aktif</div></div></div>
    <div class="cd sc">
      <table>
        <thead><tr><th>No</th><th>Nama Anak</th><th>Kelompok</th><th>Hubungan</th></tr></thead>
        <tbody>
          ${semuaOrtuRelasi
            .map((r, i) => {
              const anak = state.anak.find(
                (a) => String(a.id) === String(r.anak_id),
              );
              return `<tr><td>${i + 1}</td><td><b>${anak?.nama_lengkap || "-"}</b></td><td><span class="ch mint">${anak?.kelompok?.nama || "-"}</span></td><td>${r.hubungan || "wali"}</td></tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// --- FUNGSI: viewAkunPengguna ---
function viewAkunPengguna() {
  const uniqueOrtu = new Set(semuaOrtuRelasi.map((r) => r.profile_id)).size;
  const daftarAkunGuru = semuaGuru.map((g) => ({
    nama: g.nama_lengkap,
    email: g.email || EMAIL_GURU_MAP[g.nama_lengkap] || "-",
    peran: "Guru",
  }));
  const ortuMap = new Map();
  semuaOrtuRelasi.forEach((r) => {
    const anak = state.anak.find((a) => String(a.id) === String(r.anak_id));
    const namaAnak = anak?.nama_lengkap || "Anak";
    if (!ortuMap.has(r.profile_id))
      ortuMap.set(r.profile_id, {
        nama: `Wali dari ${namaAnak}`,
        email: r.email || "-",
        peran: "Orang Tua",
      });
    else ortuMap.get(r.profile_id).nama += ` & ${namaAnak}`;
  });
  const daftarAkunOrtu = Array.from(ortuMap.values());
  const daftarAkunTambahan = JSON.parse(
    localStorage.getItem("paud_akun_tambahan") || "[]",
  );

  return `
    <div class="top"><div><h2>Akun Pengguna</h2><div class="mu">Kelola akun Admin, Guru, dan Orang Tua (wajib @paud.com)</div></div></div>
    <div class="g3">
      <div class="cd"><div class="mu">Akun Admin</div><div class="st">${1 + daftarAkunTambahan.filter((a) => a.peran === "Admin").length}</div><span class="ch peach">nurfa.admin@paud.com</span></div>
      <div class="cd"><div class="mu">Akun Guru</div><div class="st">${semuaGuru.length}</div></div>
      <div class="cd"><div class="mu">Akun Orang Tua</div><div class="st">${uniqueOrtu}</div><span class="ch mint">${semuaOrtuRelasi.length} relasi anak</span></div>
    </div>
    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Tambah Akun Baru (Guru / Orang Tua / Admin)</h2>
      <form id="form-tambah-akun" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:12px">
        <label>Nama Lengkap <input type="text" id="new-nama" required placeholder="Contoh: Budi Santoso" /></label>
        <label>Email (@paud.com) <input type="email" id="new-email" required placeholder="nama@paud.com" /></label>
        <label>Password <input type="text" id="new-pass" required placeholder="Min. 6 karakter" minlength="6" /></label>
        <label>Peran <select id="new-role"><option value="guru">Guru</option><option value="ortu">Orang Tua</option><option value="admin">Admin</option></select></label>
        <label id="wrap-kelas-baru">Kelas yang Diampu (Khusus Guru) <select id="new-kelompok">${state.kelompok.map((k) => `<option value="${k.id}">${k.nama}</option>`).join("")}</select></label>
        <label id="wrap-anak-baru" style="display:none">Hubungkan ke Anak (Khusus Orang Tua) <select id="new-anak">${state.anak.map((a) => `<option value="${a.id}">${a.nama_lengkap} (${a.kelompok?.nama || "-"})</option>`).join("")}</select></label>
        <div style="grid-column:1 / -1;display:flex;justify-content:flex-end"><button type="submit" class="bt" id="btn-tambah-akun">+ Tambah Akun</button></div>
      </form>
    </div>
    <div class="cd sc">
      <h2 style="margin-top:0;font-size:18px">Daftar Akun Terdaftar</h2>
      <table>
        <thead><tr><th>Nama</th><th>Email</th><th>Peran</th><th>Password</th></tr></thead>
        <tbody>
          <tr><td><b>Admin PAUD</b></td><td>nurfa.admin@paud.com</td><td><span class="ch peach">Admin</span></td><td class="mu">Terenkripsi (Aman)</td></tr>
          ${daftarAkunGuru.map((u) => `<tr><td><b>${u.nama}</b></td><td>${u.email}</td><td><span class="ch">${u.peran}</span></td><td class="mu">Terenkripsi (Aman)</td></tr>`).join("")}
          ${daftarAkunOrtu.map((u) => `<tr><td><b>${u.nama}</b></td><td>${u.email}</td><td><span class="ch mint">${u.peran}</span></td><td class="mu">Terenkripsi (Aman)</td></tr>`).join("")}
          ${daftarAkunTambahan
            .filter((u) => u.peran !== "Orang Tua")
            .map(
              (u) =>
                `<tr><td><b>${u.nama}</b></td><td>${u.email}</td><td><span class="ch ${u.peran === "Admin" ? "peach" : "mint"}">${u.peran}</span></td><td class="mu">Terenkripsi (Aman)</td></tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// --- FUNGSI: viewUbahSandi ---
function viewUbahSandi() {
  const email = String(currentUser?.email || "-").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

  return `
    <div class="top">
      <div>
        <h2>Ubah Sandi Akun</h2>
        <div class="mu">Perbarui password akun Anda sendiri. Password disimpan oleh Supabase Auth.</div>
      </div>
    </div>
    <div class="cd" style="max-width:640px">
      <form id="form-ubah-sandi" style="display:grid;gap:12px">
        <label>Email akun
          <input type="email" value="${email}" disabled style="background:#f3f4f6" />
        </label>
        <label>Password lama
          <input type="password" id="ubah-pass-lama" required placeholder="Masukkan password saat ini" />
        </label>
        <label>Password baru
          <input type="password" id="ubah-pass-baru" required minlength="6" placeholder="Minimal 6 karakter" />
        </label>
        <label>Ulangi password baru
          <input type="password" id="ubah-pass-ulang" required minlength="6" placeholder="Ketik ulang password baru" />
        </label>
        <div style="display:flex;justify-content:flex-end">
          <button type="submit" class="bt" id="btn-ubah-sandi">Simpan Password Baru</button>
        </div>
      </form>
      <p class="mu" style="margin:12px 0 0">
        Password lama diverifikasi dulu, lalu password baru diperbarui lewat Supabase Auth.
      </p>
    </div>
  `;
}

// --- FUNGSI: viewBackupData ---
function viewBackupData() {
  const info = getBackupInfo();
  return `
    <div class="top">
      <div><h2>Backup Data</h2><div class="mu">Absensi rekap per anak &amp; mingguan, nilai terpisah per anak di tiap kelompok &amp; grafik anak dipisah Kelompok A &amp; B</div></div>
      <button class="bt" id="btn-do-backup">💾 Cadangkan ke Excel</button>
    </div>
    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Riwayat Cadangan Terakhir</h2>
      <p>${info.waktu} &bull; ${info.jenis} &bull; <span class="ch mint">${info.status}</span></p>
    </div>
  `;
}

// --- FUNGSI: renderGrafikRekapPng ---
async function renderGrafikRekapPng({ judul, labelPeriode, series }) {
  const width = 920;
  const height = 360;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);

  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 17px Calibri, sans-serif";
  ctx.fillText(judul, 20, 32);

  const periods = Array.from(new Set(series.map((s) => s.periode))).sort();
  const groups = Array.from(new Set(series.map((s) => s.kelompok))).sort();
  const colors = ["#0f766e", "#1d4ed8", "#b45309", "#7c3aed"];
  const x0 = 64,
    y0 = 76,
    w = 820,
    h = 215;

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  [1, 2, 3, 4].forEach((v) => {
    const py = y0 + h - ((v - 1) / 3) * h;
    ctx.beginPath();
    ctx.moveTo(x0, py);
    ctx.lineTo(x0 + w, py);
    ctx.stroke();
    ctx.fillStyle = "#475569";
    ctx.font = "11px Calibri, sans-serif";
    ctx.fillText(String(v), x0 - 24, py + 4);
  });

  let lx = x0;
  groups.forEach((g, idx) => {
    ctx.fillStyle = colors[idx % colors.length];
    ctx.fillRect(lx, 46, 14, 14);
    ctx.fillStyle = "#1e293b";
    ctx.font = "bold 12px Calibri, sans-serif";
    ctx.fillText(g, lx + 20, 58);
    lx += ctx.measureText(g).width + 44;
  });

  if (!periods.length) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "13px Calibri, sans-serif";
    ctx.fillText("Belum ada data rekap", x0 + 20, y0 + 110);
    return canvas.toDataURL("image/png").split(",")[1];
  }

  const slotW = w / periods.length;
  const barGroupW = Math.min(slotW * 0.72, 90);
  const barW = barGroupW / Math.max(1, groups.length);

  groups.forEach((g, gIdx) => {
    const color = colors[gIdx % colors.length];
    const pts = [];
    periods.forEach((p, pIdx) => {
      const item = series.find((s) => s.periode === p && s.kelompok === g);
      const centerX = x0 + pIdx * slotW + slotW / 2;
      const bx = centerX - barGroupW / 2 + gIdx * barW;
      if (item && typeof item.avg === "number" && !Number.isNaN(item.avg)) {
        const clamped = Math.max(1, Math.min(4, item.avg));
        const by = y0 + h - ((clamped - 1) / 3) * h;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.35;
        ctx.fillRect(bx, by, Math.max(4, barW - 2), y0 + h - by);
        ctx.globalAlpha = 1;
        pts.push({ x: centerX, y: by });
      }
      if (gIdx === 0) {
        ctx.fillStyle = "#334155";
        ctx.font = "10px Calibri, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(p.length > 7 ? p.slice(5) : p, centerX, y0 + h + 18);
        ctx.textAlign = "left";
      }
    });
    if (pts.length) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      pts.forEach((pt, i) =>
        i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y),
      );
      ctx.stroke();
      pts.forEach((pt) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  });

  ctx.fillStyle = "#64748b";
  ctx.font = "italic 11px Calibri, sans-serif";
  ctx.fillText(
    `Periode: ${labelPeriode} (Batang transparan = rata-rata, Garis = tren)`,
    x0,
    height - 14,
  );
  return canvas.toDataURL("image/png").split(",")[1];
}

// --- FUNGSI: renderGrafikPerAnakPng ---
async function renderGrafikPerAnakPng({
  namaAnak,
  kelompok,
  aspekList,
  linePoints,
}) {
  const width = 920;
  const height = 340;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 17px Calibri, sans-serif";
  ctx.fillText(`${namaAnak} (${kelompok})`, 20, 30);

  const bx0 = 56,
    by0 = 72,
    bw = 370,
    bh = 210;
  ctx.fillStyle = "#334155";
  ctx.font = "bold 12px Calibri, sans-serif";
  ctx.fillText("Rata-Rata Aspek (Skala 1–4)", bx0, 56);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  [1, 2, 3, 4].forEach((v) => {
    const y = by0 + bh - ((v - 1) / 3) * bh;
    ctx.beginPath();
    ctx.moveTo(bx0, y);
    ctx.lineTo(bx0 + bw, y);
    ctx.stroke();
    ctx.fillStyle = "#64748b";
    ctx.font = "11px Calibri, sans-serif";
    ctx.fillText(String(v), bx0 - 20, y + 4);
  });

  const nAsp = Math.max(1, aspekList.length);
  const slotW = bw / nAsp;
  aspekList.forEach((asp, idx) => {
    const val = Math.max(0, Math.min(4, Number(asp.nilai || 0)));
    const hBar = val ? ((val - 0.5) / 3.5) * bh : 0;
    const x = bx0 + idx * slotW + slotW * 0.18;
    const wBar = slotW * 0.64;
    const y = by0 + bh - hBar;
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(x, y, wBar, hBar);
    ctx.fillStyle = "#78350f";
    ctx.font = "bold 11px Calibri, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(val ? val.toFixed(2) : "-", x + wBar / 2, y - 5);
    const lbl = asp.nama.length > 14 ? `${asp.nama.slice(0, 13)}…` : asp.nama;
    ctx.fillStyle = "#334155";
    ctx.fillText(lbl, x + wBar / 2, by0 + bh + 16);
  });
  ctx.textAlign = "left";

  const lx0 = 505,
    ly0 = 72,
    lw = 375,
    lh = 210;
  ctx.fillStyle = "#334155";
  ctx.font = "bold 12px Calibri, sans-serif";
  ctx.fillText("Perkembangan Mingguan", lx0, 56);
  ctx.strokeStyle = "#cbd5e1";
  [1, 2, 3, 4].forEach((v) => {
    const y = ly0 + lh - ((v - 1) / 3) * lh;
    ctx.beginPath();
    ctx.moveTo(lx0, y);
    ctx.lineTo(lx0 + lw, y);
    ctx.stroke();
    ctx.fillStyle = "#64748b";
    ctx.font = "11px Calibri, sans-serif";
    ctx.fillText(String(v), lx0 - 20, y + 4);
  });

  if (linePoints.length) {
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    linePoints.forEach((pt, i) => {
      const px =
        linePoints.length === 1
          ? lx0 + lw / 2
          : lx0 + (i * lw) / (linePoints.length - 1);
      const v = Math.max(1, Math.min(4, Number(pt.val || 1)));
      const py = ly0 + lh - ((v - 1) / 3) * lh;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    linePoints.forEach((pt, i) => {
      const px =
        linePoints.length === 1
          ? lx0 + lw / 2
          : lx0 + (i * lw) / (linePoints.length - 1);
      const v = Math.max(1, Math.min(4, Number(pt.val || 1)));
      const py = ly0 + lh - ((v - 1) / 3) * lh;
      ctx.fillStyle = "#2563eb";
      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#475569";
      ctx.font = "10px Calibri, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(String(pt.iso || "").slice(5), px, ly0 + lh + 16);
    });
    ctx.textAlign = "left";
  } else {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px Calibri, sans-serif";
    ctx.fillText("Belum ada riwayat nilai", lx0 + 95, ly0 + 105);
  }

  return canvas.toDataURL("image/png").split(",")[1];
}

// --- FUNGSI: jalankanBackup ---
async function jalankanBackup() {
  const semuaNilai = await loadSemuaPenilaian();
  const wb = new ExcelJS.Workbook();
  wb.creator = "PAUD SmartCare";
  wb.created = new Date();

  const sortNama = (a, b) =>
    (a.nama_lengkap || "").localeCompare(b.nama_lengkap || "", "id");
  const anakA = state.anak
    .filter((a) => (a.kelompok?.nama || "").toLowerCase().includes("a"))
    .sort(sortNama);
  const anakB = state.anak
    .filter((a) => (a.kelompok?.nama || "").toLowerCase().includes("b"))
    .sort(sortNama);
  const mapAnak = new Map(state.anak.map((a) => [String(a.id), a]));

  const WARNA_PREDIKAT = {
    BB: { fill: "FEE2E2", font: "991B1B" },
    MB: { fill: "FEF3C7", font: "92400E" },
    BSH: { fill: "DCFCE7", font: "166534" },
    BSB: { fill: "DBEAFE", font: "1E40AF" },
  };

  function buatSheetRapih({
    namaSheet,
    judul,
    subjudul,
    warnaHeader = "1E3A8A",
    columns,
    rows,
    kolomPredikat = [],
    kolomAngka = [],
  }) {
    const ws = wb.addWorksheet(namaSheet, {
      views: [{ state: "frozen", ySplit: 4 }],
    });
    const totalKol = columns.length;
    const lastColLetter = ws.getColumn(totalKol).letter;

    ws.mergeCells(`A1:${lastColLetter}1`);
    const cJudul = ws.getCell("A1");
    cJudul.value = judul;
    cJudul.font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FFFFFF" },
    };
    cJudul.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: warnaHeader },
    };
    cJudul.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 28;

    ws.mergeCells(`A2:${lastColLetter}2`);
    const cSub = ws.getCell("A2");
    cSub.value = subjudul;
    cSub.font = {
      name: "Calibri",
      size: 10,
      italic: true,
      color: { argb: "374151" },
    };
    cSub.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "F3F4F6" },
    };
    cSub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 20;
    ws.getRow(3).height = 8;

    const headerRow = ws.getRow(4);
    headerRow.height = 26;
    columns.forEach((col, idx) => {
      const cell = headerRow.getCell(idx + 1);
      cell.value = col.header;
      cell.font = {
        name: "Calibri",
        size: 11,
        bold: true,
        color: { argb: "FFFFFF" },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "334155" },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: col.align || "center",
        wrapText: true,
      };
      cell.border = {
        top: { style: "thin", color: { argb: "CBD5E1" } },
        bottom: { style: "medium", color: { argb: "0F172A" } },
        left: { style: "thin", color: { argb: "CBD5E1" } },
        right: { style: "thin", color: { argb: "CBD5E1" } },
      };
      ws.getColumn(idx + 1).key = col.key;
    });

    rows.forEach((r, rIdx) => {
      const row = ws.addRow(r);
      const isZebra = rIdx % 2 === 1;
      row.height = 20;
      columns.forEach((col, cIdx) => {
        const cell = row.getCell(cIdx + 1);
        const val = cell.value;
        cell.font = { name: "Calibri", size: 10, color: { argb: "111827" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: isZebra ? "F8FAFC" : "FFFFFF" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: col.align || (cIdx === 0 ? "center" : "left"),
          wrapText: true,
        };
        cell.border = {
          top: { style: "thin", color: { argb: "E2E8F0" } },
          bottom: { style: "thin", color: { argb: "E2E8F0" } },
          left: { style: "thin", color: { argb: "E2E8F0" } },
          right: { style: "thin", color: { argb: "E2E8F0" } },
        };
        if (kolomAngka.includes(col.key) && typeof val === "number") {
          cell.numFmt = "0.00";
          cell.alignment = { vertical: "middle", horizontal: "right" };
        }
        if (kolomPredikat.includes(col.key) && WARNA_PREDIKAT[val]) {
          const style = WARNA_PREDIKAT[val];
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: style.fill },
          };
          cell.font = {
            name: "Calibri",
            size: 10,
            bold: true,
            color: { argb: style.font },
          };
          cell.alignment = { vertical: "middle", horizontal: "center" };
        }
      });
    });

    columns.forEach((col, idx) => {
      const headerLen = String(col.header || "").length;
      const maxDataLen = rows.reduce(
        (max, r) =>
          Math.max(max, r[col.key] == null ? 0 : String(r[col.key]).length),
        0,
      );
      ws.getColumn(idx + 1).width = Math.max(
        col.width ?? Math.min(Math.max(headerLen, maxDataLen) + 5, 42),
        10,
      );
    });
  }

  function buatSheetNilaiPerAnak({ namaSheet, judul, warnaHeader, listAnak }) {
    const ws = wb.addWorksheet(namaSheet, {
      views: [{ state: "frozen", ySplit: 3 }],
    });
    const totalKol = 5 + state.aspek.length * 2 + 3;
    const lastColLetter = ws.getColumn(totalKol).letter;

    ws.mergeCells(`A1:${lastColLetter}1`);
    const cJudul = ws.getCell("A1");
    cJudul.value = judul;
    cJudul.font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FFFFFF" },
    };
    cJudul.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: warnaHeader },
    };
    cJudul.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 28;

    ws.mergeCells(`A2:${lastColLetter}2`);
    const cSub = ws.getCell("A2");
    cSub.value = `Dipisah per anak (${listAnak.length} anak) • Tiap blok menampilkan riwayat mingguan & rata-rata anak`;
    cSub.font = {
      name: "Calibri",
      size: 10,
      italic: true,
      color: { argb: "374151" },
    };
    cSub.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "F3F4F6" },
    };
    cSub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 20;

    let curRow = 4;
    const headers = [
      "No",
      "Minggu Mulai",
      "Bulan",
      "NISN",
      "Kelompok",
      ...state.aspek.flatMap((asp) => [
        `${asp.nama}\n(Kode)`,
        `${asp.nama}\n(Skor)`,
      ]),
      "Rata-rata",
      "Predikat",
      "Catatan Guru",
    ];

    listAnak.forEach((anak, idxAnak) => {
      const riwayat = semuaNilai
        .filter((p) => String(p.anak_id) === String(anak.id))
        .sort((a, b) =>
          (a.minggu_mulai || "").localeCompare(b.minggu_mulai || ""),
        );

      ws.mergeCells(`A${curRow}:${lastColLetter}${curRow}`);
      const banner = ws.getCell(`A${curRow}`);
      banner.value = `${idxAnak + 1}. ${anak.nama_lengkap} — NISN: ${anak.nisn || "-"} — ${anak.kelompok?.nama || "-"} (${riwayat.length} minggu)`;
      banner.font = {
        name: "Calibri",
        size: 11,
        bold: true,
        color: { argb: "0F172A" },
      };
      banner.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "E2E8F0" },
      };
      banner.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
      ws.getRow(curRow).height = 22;
      curRow++;

      const hRow = ws.getRow(curRow);
      hRow.height = 24;
      headers.forEach((hText, cIdx) => {
        const cell = hRow.getCell(cIdx + 1);
        cell.value = hText;
        cell.font = {
          name: "Calibri",
          size: 10,
          bold: true,
          color: { argb: "FFFFFF" },
        };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "334155" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: "center",
          wrapText: true,
        };
        cell.border = {
          top: { style: "thin", color: { argb: "CBD5E1" } },
          bottom: { style: "thin", color: { argb: "0F172A" } },
          left: { style: "thin", color: { argb: "CBD5E1" } },
          right: { style: "thin", color: { argb: "CBD5E1" } },
        };
      });
      curRow++;

      if (!riwayat.length) {
        ws.mergeCells(`A${curRow}:${lastColLetter}${curRow}`);
        const emptyCell = ws.getCell(`A${curRow}`);
        emptyCell.value = "Belum ada riwayat nilai tercatat untuk anak ini.";
        emptyCell.font = {
          name: "Calibri",
          size: 10,
          italic: true,
          color: { argb: "64748B" },
        };
        emptyCell.alignment = { vertical: "middle", horizontal: "center" };
        ws.getRow(curRow).height = 20;
        curRow += 2;
        return;
      }

      const semuaSkorAnak = [];
      riwayat.forEach((p, rIdx) => {
        const row = ws.getRow(curRow);
        row.height = 20;
        const skorList = [];
        const aspCells = [];
        state.aspek.forEach((asp) => {
          const found = (p.penilaian_aspek || []).find(
            (pa) => pa.aspek_id === asp.id,
          );
          const v = found ? Number(found.nilai) : null;
          aspCells.push(v ? getSkala(v).kode : "-", v ?? "");
          if (v) {
            skorList.push(v);
            semuaSkorAnak.push(v);
          }
        });
        const avg = skorList.length
          ? skorList.reduce((s, n) => s + n, 0) / skorList.length
          : null;
        const pred = avg ? skorKePredikat(avg).kode : "-";
        const vals = [
          rIdx + 1,
          p.minggu_mulai,
          p.minggu_mulai ? p.minggu_mulai.slice(0, 7) : "-",
          anak.nisn || "-",
          anak.kelompok?.nama || "-",
          ...aspCells,
          avg ? Number(avg.toFixed(2)) : "",
          pred,
          p.catatan_guru || "-",
        ];

        vals.forEach((v, cIdx) => {
          const cell = row.getCell(cIdx + 1);
          cell.value = v;
          cell.font = { name: "Calibri", size: 10, color: { argb: "111827" } };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: rIdx % 2 === 1 ? "F8FAFC" : "FFFFFF" },
          };
          cell.alignment = {
            vertical: "middle",
            horizontal: cIdx === vals.length - 1 ? "left" : "center",
            wrapText: true,
          };
          cell.border = {
            top: { style: "thin", color: { argb: "E2E8F0" } },
            bottom: { style: "thin", color: { argb: "E2E8F0" } },
            left: { style: "thin", color: { argb: "E2E8F0" } },
            right: { style: "thin", color: { argb: "E2E8F0" } },
          };
          if (typeof v === "number" && cIdx >= 5 && cIdx < vals.length - 2) {
            cell.numFmt = cIdx === vals.length - 3 ? "0.00" : "0";
            cell.alignment = { vertical: "middle", horizontal: "right" };
          }
          if (WARNA_PREDIKAT[v]) {
            const st = WARNA_PREDIKAT[v];
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: st.fill },
            };
            cell.font = {
              name: "Calibri",
              size: 10,
              bold: true,
              color: { argb: st.font },
            };
          }
        });
        curRow++;
      });

      const avgAnak = semuaSkorAnak.length
        ? semuaSkorAnak.reduce((s, n) => s + n, 0) / semuaSkorAnak.length
        : 0;
      const predAnak = semuaSkorAnak.length
        ? skorKePredikat(avgAnak).kode
        : "-";
      const sumRow = ws.getRow(curRow);
      sumRow.height = 21;
      ws.mergeCells(`A${curRow}:E${curRow}`);
      sumRow.getCell(1).value = `Rata-Rata ${anak.nama_lengkap}`;
      sumRow.getCell(1).font = {
        name: "Calibri",
        size: 10,
        bold: true,
        color: { argb: "0F172A" },
      };
      sumRow.getCell(1).alignment = { vertical: "middle", horizontal: "right" };
      sumRow.getCell(totalKol - 2).value = Number(avgAnak.toFixed(2));
      sumRow.getCell(totalKol - 2).numFmt = "0.00";
      sumRow.getCell(totalKol - 2).font = {
        name: "Calibri",
        size: 10,
        bold: true,
      };
      sumRow.getCell(totalKol - 1).value = predAnak;
      sumRow.getCell(totalKol - 1).font = {
        name: "Calibri",
        size: 10,
        bold: true,
      };
      for (let c = 1; c <= totalKol; c++) {
        sumRow.getCell(c).fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FEF9C3" },
        };
        sumRow.getCell(c).border = {
          top: { style: "thin", color: { argb: "CBD5E1" } },
          bottom: { style: "medium", color: { argb: "64748B" } },
        };
      }
      curRow += 2;
    });

    ws.getColumn(1).width = 7;
    ws.getColumn(2).width = 15;
    ws.getColumn(3).width = 12;
    ws.getColumn(4).width = 15;
    ws.getColumn(5).width = 14;
    for (let c = 6; c <= totalKol - 3; c++) ws.getColumn(c).width = 13;
    ws.getColumn(totalKol - 2).width = 12;
    ws.getColumn(totalKol - 1).width = 11;
    ws.getColumn(totalKol).width = 34;
  }

  function buatSheetAbsensiRekap({ namaSheet, judul, warnaHeader, listAnak }) {
    const ws = wb.addWorksheet(namaSheet, {
      views: [{ state: "frozen", ySplit: 4 }],
    });
    const totalKol = 9;
    const lastColLetter = ws.getColumn(totalKol).letter;

    ws.mergeCells(`A1:${lastColLetter}1`);
    const cJudul = ws.getCell("A1");
    cJudul.value = judul;
    cJudul.font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FFFFFF" },
    };
    cJudul.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: warnaHeader },
    };
    cJudul.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 28;

    ws.mergeCells(`A2:${lastColLetter}2`);
    const cSub = ws.getCell("A2");
    cSub.value = `Rekap semester per anak (${listAnak.length} anak) • Diurutkan abjad • % Kehadiran dihitung dari hari tercatat`;
    cSub.font = {
      name: "Calibri",
      size: 10,
      italic: true,
      color: { argb: "374151" },
    };
    cSub.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "F3F4F6" },
    };
    cSub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 20;
    ws.getRow(3).height = 8;

    const headers = [
      "No",
      "Nama Anak",
      "NISN",
      "Hadir",
      "Sakit",
      "Izin",
      "Alfa",
      "Total Hari",
      "% Kehadiran",
    ];
    const hRow = ws.getRow(4);
    hRow.height = 24;
    headers.forEach((h, i) => {
      const cell = hRow.getCell(i + 1);
      cell.value = h;
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: true,
        color: { argb: "FFFFFF" },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "334155" },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: i === 1 ? "left" : "center",
        wrapText: true,
      };
      cell.border = {
        top: { style: "thin", color: { argb: "CBD5E1" } },
        bottom: { style: "medium", color: { argb: "0F172A" } },
        left: { style: "thin", color: { argb: "CBD5E1" } },
        right: { style: "thin", color: { argb: "CBD5E1" } },
      };
    });

    listAnak.forEach((anak, idx) => {
      const rowsAnak = semuaAbsensi.filter(
        (x) => String(x.anak_id) === String(anak.id),
      );
      const hadir = rowsAnak.filter((x) => x.status === "Hadir").length;
      const sakit = rowsAnak.filter((x) => x.status === "Sakit").length;
      const izin = rowsAnak.filter((x) => x.status === "Izin").length;
      const alfa = rowsAnak.filter((x) => x.status === "Alfa").length;
      const total = rowsAnak.length;
      const pct = total ? Number(((hadir / total) * 100).toFixed(1)) : 0;

      const row = ws.addRow([
        idx + 1,
        anak.nama_lengkap,
        anak.nisn || "-",
        hadir,
        sakit,
        izin,
        alfa,
        total,
        total ? pct / 100 : 0,
      ]);
      row.height = 20;
      const isZebra = idx % 2 === 1;
      for (let c = 1; c <= totalKol; c++) {
        const cell = row.getCell(c);
        cell.font = { name: "Calibri", size: 10, color: { argb: "111827" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: isZebra ? "F8FAFC" : "FFFFFF" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: c === 2 ? "left" : "center",
        };
        cell.border = {
          top: { style: "thin", color: { argb: "E2E8F0" } },
          bottom: { style: "thin", color: { argb: "E2E8F0" } },
          left: { style: "thin", color: { argb: "E2E8F0" } },
          right: { style: "thin", color: { argb: "E2E8F0" } },
        };
      }
      row.getCell(9).numFmt = "0.0%";
    });

    [7, 30, 16, 10, 10, 10, 10, 12, 14].forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });
  }

  const colsAnak = [
    { header: "No", key: "no", width: 7, align: "center" },
    { header: "Nama Lengkap", key: "nama", width: 28, align: "left" },
    { header: "NISN", key: "nisn", width: 16, align: "center" },
    { header: "Kelompok", key: "kelompok", width: 16, align: "center" },
  ];
  const rowsAnak = (list) =>
    list.map((a, i) => ({
      no: i + 1,
      nama: a.nama_lengkap,
      nisn: a.nisn || "-",
      kelompok: a.kelompok?.nama || "-",
    }));

  const groupRekap = (keyFn, fieldName) => {
    const map = new Map();
    semuaNilai.forEach((p) => {
      const anak = mapAnak.get(String(p.anak_id));
      if (!anak || !p.minggu_mulai) return;
      const periode = keyFn(p.minggu_mulai);
      const kel = anak.kelompok?.nama || "-";
      const k = `${periode}__${kel}`;
      if (!map.has(k)) map.set(k, { periode, kel, scores: [] });
      (p.penilaian_aspek || []).forEach((pa) =>
        map.get(k).scores.push(Number(pa.nilai)),
      );
    });
    return Array.from(map.values())
      .sort(
        (a, b) =>
          a.periode.localeCompare(b.periode) || a.kel.localeCompare(b.kel),
      )
      .map((g, i) => {
        const avg = g.scores.length
          ? g.scores.reduce((s, n) => s + n, 0) / g.scores.length
          : 0;
        return {
          no: i + 1,
          [fieldName]: g.periode,
          kelompok: g.kel,
          jumlah: g.scores.length,
          avg: Number(avg.toFixed(2)),
          predikat: g.scores.length ? skorKePredikat(avg).kode : "-",
        };
      });
  };

  const rekapMinggu = groupRekap((d) => d, "minggu");
  const rekapBulan = groupRekap((d) => d.slice(0, 7), "bulan");

  buatSheetRapih({
    namaSheet: "Anak Kelompok A",
    judul: "DATA ANAK — KELOMPOK A",
    subjudul: `Diurutkan abjad • Total ${anakA.length} siswa`,
    warnaHeader: "0F766E",
    columns: colsAnak,
    rows: rowsAnak(anakA),
  });
  buatSheetRapih({
    namaSheet: "Anak Kelompok B",
    judul: "DATA ANAK — KELOMPOK B",
    subjudul: `Diurutkan abjad • Total ${anakB.length} siswa`,
    warnaHeader: "1D4ED8",
    columns: colsAnak,
    rows: rowsAnak(anakB),
  });

  buatSheetNilaiPerAnak({
    namaSheet: "Nilai Kelompok A",
    judul: "PENILAIAN PER ANAK — KELOMPOK A",
    warnaHeader: "0F766E",
    listAnak: anakA,
  });
  buatSheetNilaiPerAnak({
    namaSheet: "Nilai Kelompok B",
    judul: "PENILAIAN PER ANAK — KELOMPOK B",
    warnaHeader: "1D4ED8",
    listAnak: anakB,
  });

  buatSheetAbsensiRekap({
    namaSheet: "Absensi Kel. A",
    judul: "REKAP ABSENSI PER ANAK — KELOMPOK A",
    warnaHeader: "0F766E",
    listAnak: anakA,
  });
  buatSheetAbsensiRekap({
    namaSheet: "Absensi Kel. B",
    judul: "REKAP ABSENSI PER ANAK — KELOMPOK B",
    warnaHeader: "1D4ED8",
    listAnak: anakB,
  });

  const mapAbsenMinggu = new Map();
  semuaAbsensi.forEach((x) => {
    const anak = mapAnak.get(String(x.anak_id));
    if (!anak || !x.tanggal) return;
    const senin = keSenin(x.tanggal);
    const kel = anak.kelompok?.nama || "-";
    const k = `${senin}__${kel}`;
    if (!mapAbsenMinggu.has(k)) {
      mapAbsenMinggu.set(k, {
        minggu: senin,
        kelompok: kel,
        Hadir: 0,
        Sakit: 0,
        Izin: 0,
        Alfa: 0,
        total: 0,
      });
    }
    const item = mapAbsenMinggu.get(k);
    if (item[x.status] !== undefined) item[x.status]++;
    item.total++;
  });

  const rekapAbsenMingguan = Array.from(mapAbsenMinggu.values())
    .sort(
      (a, b) =>
        a.minggu.localeCompare(b.minggu) ||
        a.kelompok.localeCompare(b.kelompok),
    )
    .map((r, i) => ({
      no: i + 1,
      minggu: r.minggu,
      kelompok: r.kelompok,
      hadir: r.Hadir,
      sakit: r.Sakit,
      izin: r.Izin,
      alfa: r.Alfa,
      total: r.total,
    }));

  buatSheetRapih({
    namaSheet: "Absensi Mingguan",
    judul: "REKAP ABSENSI MINGGUAN (KELOMPOK A & B)",
    subjudul: "Dikelompokkan per minggu mulai (Senin)",
    warnaHeader: "0369A1",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Minggu Mulai", key: "minggu", width: 15, align: "center" },
      { header: "Kelompok", key: "kelompok", width: 15, align: "center" },
      { header: "Hadir", key: "hadir", width: 10, align: "center" },
      { header: "Sakit", key: "sakit", width: 10, align: "center" },
      { header: "Izin", key: "izin", width: 10, align: "center" },
      { header: "Alfa", key: "alfa", width: 10, align: "center" },
      { header: "Total", key: "total", width: 10, align: "center" },
    ],
    rows: rekapAbsenMingguan,
  });

  buatSheetRapih({
    namaSheet: "Grafik Per Minggu",
    judul: "REKAP GRAFIK PER MINGGU",
    subjudul: "Rata-rata skor mingguan per kelompok + diagram otomatis",
    warnaHeader: "B45309",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Minggu Mulai", key: "minggu", width: 16, align: "center" },
      { header: "Kelompok", key: "kelompok", width: 16, align: "center" },
      { header: "Jumlah Data", key: "jumlah", width: 14, align: "right" },
      { header: "Rata-rata", key: "avg", width: 14, align: "right" },
      { header: "Predikat", key: "predikat", width: 12, align: "center" },
    ],
    rows: rekapMinggu,
    kolomPredikat: ["predikat"],
    kolomAngka: ["avg"],
  });

  buatSheetRapih({
    namaSheet: "Grafik Per Bulan",
    judul: "REKAP GRAFIK PER BULAN",
    subjudul: "Rata-rata skor bulanan per kelompok + diagram otomatis",
    warnaHeader: "7C3AED",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Bulan", key: "bulan", width: 14, align: "center" },
      { header: "Kelompok", key: "kelompok", width: 16, align: "center" },
      { header: "Jumlah Data", key: "jumlah", width: 14, align: "right" },
      { header: "Rata-rata", key: "avg", width: 14, align: "right" },
      { header: "Predikat", key: "predikat", width: 12, align: "center" },
    ],
    rows: rekapBulan,
    kolomPredikat: ["predikat"],
    kolomAngka: ["avg"],
  });

  buatSheetRapih({
    namaSheet: "Data Guru",
    judul: "DATA GURU",
    subjudul: `Total ${semuaGuru.length} guru terdaftar`,
    warnaHeader: "334155",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Nama Lengkap", key: "nama", width: 28, align: "left" },
      { header: "Email", key: "email", width: 30, align: "left" },
    ],
    rows: semuaGuru.map((g, i) => ({
      no: i + 1,
      nama: g.nama_lengkap || "-",
      email: g.email || EMAIL_GURU_MAP[g.nama_lengkap] || "-",
    })),
  });

  buatSheetRapih({
    namaSheet: "Data Orang Tua",
    judul: "DATA ORANG TUA & RELASI ANAK",
    subjudul: `Total ${semuaOrtuRelasi.length} relasi aktif`,
    warnaHeader: "9D174D",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Nama Anak", key: "nama", width: 26, align: "left" },
      { header: "Kelompok", key: "kelompok", width: 15, align: "center" },
      { header: "Hubungan", key: "hubungan", width: 14, align: "center" },
      { header: "Email", key: "email", width: 30, align: "left" },
    ],
    rows: semuaOrtuRelasi.map((r, i) => {
      const anak = mapAnak.get(String(r.anak_id));
      return {
        no: i + 1,
        nama: anak?.nama_lengkap || "-",
        kelompok: anak?.kelompok?.nama || "-",
        hubungan: r.hubungan || "wali",
        email: r.email || "-",
      };
    }),
  });

  const pngMinggu = await renderGrafikRekapPng({
    judul: "GRAFIK PER MINGGU (KELOMPOK A & B)",
    labelPeriode: "Minggu Mulai",
    series: rekapMinggu.map((r) => ({
      periode: r.minggu,
      kelompok: r.kelompok,
      avg: r.avg,
    })),
  });
  const wsGrafikMinggu = wb.getWorksheet("Grafik Per Minggu");
  if (wsGrafikMinggu) {
    wsGrafikMinggu.addImage(
      wb.addImage({ base64: pngMinggu, extension: "png" }),
      {
        tl: { col: 0, row: rekapMinggu.length + 5 },
        ext: { width: 920, height: 360 },
      },
    );
  }

  const pngBulan = await renderGrafikRekapPng({
    judul: "GRAFIK PER BULAN (KELOMPOK A & B)",
    labelPeriode: "Bulan (YYYY-MM)",
    series: rekapBulan.map((r) => ({
      periode: r.bulan,
      kelompok: r.kelompok,
      avg: r.avg,
    })),
  });
  const wsGrafikBulan = wb.getWorksheet("Grafik Per Bulan");
  if (wsGrafikBulan) {
    wsGrafikBulan.addImage(
      wb.addImage({ base64: pngBulan, extension: "png" }),
      {
        tl: { col: 0, row: rekapBulan.length + 5 },
        ext: { width: 920, height: 360 },
      },
    );
  }

  async function tambahSheetGrafikKelompok(
    namaSheet,
    judulBanner,
    warnaHex,
    listAnak,
  ) {
    const ws = wb.addWorksheet(namaSheet, {
      views: [{ state: "frozen", ySplit: 2 }],
    });
    ws.mergeCells("A1:I1");
    const t = ws.getCell("A1");
    t.value = judulBanner;
    t.font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FFFFFF" },
    };
    t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: warnaHex } };
    t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 28;

    let rowCursor = 3;
    for (const anak of listAnak) {
      const riwayatAnak = semuaNilai
        .filter((p) => String(p.anak_id) === String(anak.id))
        .sort((a, b) =>
          (a.minggu_mulai || "").localeCompare(b.minggu_mulai || ""),
        );

      if (!riwayatAnak.length) continue;

      const aspekList = state.aspek.map((asp) => {
        const vals = [];
        riwayatAnak.forEach((r) => {
          const f = (r.penilaian_aspek || []).find(
            (pa) => pa.aspek_id === asp.id,
          );
          if (f) vals.push(Number(f.nilai));
        });
        return {
          nama: asp.nama,
          nilai: vals.length
            ? vals.reduce((s, n) => s + n, 0) / vals.length
            : 0,
        };
      });

      const linePoints = riwayatAnak.slice(-8).map((r) => {
        const paList = r.penilaian_aspek || [];
        const avg = paList.length
          ? paList.reduce((s, pa) => s + Number(pa.nilai), 0) / paList.length
          : 0;
        return { iso: r.minggu_mulai, val: avg };
      });

      const pngAnak = await renderGrafikPerAnakPng({
        namaAnak: anak.nama_lengkap,
        kelompok: anak.kelompok?.nama || "-",
        aspekList,
        linePoints,
      });
      ws.addImage(wb.addImage({ base64: pngAnak, extension: "png" }), {
        tl: { col: 0, row: rowCursor - 1 },
        ext: { width: 920, height: 340 },
      });
      rowCursor += 19;
    }

    if (rowCursor === 3) {
      ws.getCell("A3").value =
        "Belum ada anak dengan riwayat nilai di kelompok ini.";
    }
  }

  await tambahSheetGrafikKelompok(
    "Grafik Anak Kel. A",
    "GRAFIK MINGGUAN PER ANAK — KELOMPOK A",
    "0F766E",
    anakA,
  );
  await tambahSheetGrafikKelompok(
    "Grafik Anak Kel. B",
    "GRAFIK MINGGUAN PER ANAK — KELOMPOK B",
    "1D4ED8",
    anakB,
  );

  buatSheetRapih({
    namaSheet: "Log Absensi",
    judul: "LOG ABSENSI HARIAN (AUDIT)",
    subjudul: `Total ${semuaAbsensi.length} catatan kehadiran`,
    warnaHeader: "475569",
    columns: [
      { header: "No", key: "no", width: 7, align: "center" },
      { header: "Tanggal", key: "tanggal", width: 14, align: "center" },
      { header: "Nama Anak", key: "nama", width: 26, align: "left" },
      { header: "Kelompok", key: "kelompok", width: 15, align: "center" },
      { header: "Status", key: "status", width: 12, align: "center" },
      { header: "Keterangan", key: "keterangan", width: 32, align: "left" },
    ],
    rows: semuaAbsensi.map((x, i) => {
      const anak = mapAnak.get(String(x.anak_id));
      return {
        no: i + 1,
        tanggal: x.tanggal,
        nama: anak?.nama_lengkap || "-",
        kelompok: anak?.kelompok?.nama || "-",
        status: x.status || "-",
        keterangan: x.keterangan || "-",
      };
    }),
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `backup-paud-smartcare-${toISO(new Date())}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);

  const waktu = new Date().toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  localStorage.setItem(
    "paud_last_backup",
    JSON.stringify({ waktu, jenis: "Excel (.xlsx)", status: "Berhasil" }),
  );
  toast("Backup Excel revisi 100% berhasil diunduh!");
  render();
}

// --- FUNGSI: viewAnakSaya ---
async function viewAnakSaya() {
  const ids = anakOrtuList.map((a) => a.id);
  const bioMap = await loadBiodataAnak(ids);

  return `
    <div class="top">
      <div>
        <h2>Anak Saya</h2>
        <div class="mu">Biodata anak yang terhubung ke akun Anda (dapat dilengkapi &amp; disimpan mandiri)</div>
      </div>
    </div>
    <div class="g3" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
      ${anakOrtuList
        .map((a) => {
          const bio = bioMap.get(String(a.id)) || {};
          return `
          <form class="cd form-biodata-anak" data-anak-id="${escapeAttr(a.id)}" style="display:flex;flex-direction:column;gap:10px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span class="ch mint">${a.kelompok?.nama || "-"}</span>
              <span class="mu" style="font-size:12px">NISN: ${a.nisn || "-"}</span>
            </div>
            <h2 style="margin:2px 0">${a.nama_lengkap}</h2>

            <label>Tempat Lahir
              <input type="text" name="tempat_lahir" value="${escapeAttr(bio.tempat_lahir)}" placeholder="Contoh: Bandung" />
            </label>
            <label>Tanggal Lahir
              <input type="date" name="tanggal_lahir" value="${escapeAttr(bio.tanggal_lahir)}" />
            </label>
            <label>Jenis Kelamin
              <select name="jenis_kelamin">
                <option value="">Pilih</option>
                <option value="Laki-laki" ${bio.jenis_kelamin === "Laki-laki" ? "selected" : ""}>Laki-laki</option>
                <option value="Perempuan" ${bio.jenis_kelamin === "Perempuan" ? "selected" : ""}>Perempuan</option>
              </select>
            </label>
            <label>Nama Ayah
              <input type="text" name="nama_ayah" value="${escapeAttr(bio.nama_ayah)}" placeholder="Nama ayah kandung/wali" />
            </label>
            <label>Nama Ibu
              <input type="text" name="nama_ibu" value="${escapeAttr(bio.nama_ibu)}" placeholder="Nama ibu kandung/wali" />
            </label>
            <label>No. HP / WhatsApp Wali
              <input type="tel" name="no_hp_wali" value="${escapeAttr(bio.no_hp_wali)}" placeholder="08xxxxxxxxxx" />
            </label>
            <label>Alamat Rumah
              <textarea name="alamat" rows="2" placeholder="Alamat lengkap tempat tinggal">${escapeAttr(bio.alamat)}</textarea>
            </label>
            <label>Alergi / Catatan Kesehatan
              <textarea name="alergi_catatan" rows="2" placeholder="Contoh: Alergi kacang / tidak ada">${escapeAttr(bio.alergi_catatan)}</textarea>
            </label>
            <div class="ra">
              <button type="submit" class="bt">Simpan Biodata</button>
            </div>
          </form>
        `;
        })
        .join("")}
    </div>
    ${!anakOrtuList.length ? `<p class="mu">Belum ada data anak terhubung ke akun ini.</p>` : ""}
  `;
}

// ==========================================================================
// 8. HALAMAN: DATA SISWA, PENILAIAN & LAPORAN
// ==========================================================================
// --- FUNGSI: viewSiswa ---
function viewSiswa() {
  normalizeSelectedKelompok();
  const baseAnak = getAnakTerfilterRole();
  const filtered = baseAnak.filter((a) =>
    selectedKelompok === "semua" ? true : a.kelompok?.nama === selectedKelompok,
  );
  const daftarOrtuUnik = getDaftarOrtuUnik();

  const formTambahAnakHtml =
    userRole === "admin"
      ? `
    <div class="cd">
      <h2 style="margin-top:0;font-size:18px">Tambah Anak Baru</h2>
      <form id="form-tambah-anak" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:12px">
        <label>Nama Lengkap Anak <input type="text" id="anak-nama" required placeholder="Contoh: Arsyila Putri" /></label>
        <label>NISN (Opsional) <input type="text" id="anak-nisn" placeholder="Kosongkan jika belum ada" /></label>
        <label>Kelompok <select id="anak-kelompok">${state.kelompok.map((k) => `<option value="${k.id}">${k.nama}</option>`).join("")}</select></label>
        <label>Akun Orang Tua
          <select id="anak-ortu-mode">
            <option value="nanti">Hubungkan nanti</option>
            <option value="lama">Saudara (pakai akun ortu yang sudah ada)</option>
            <option value="baru">Buat akun ortu baru (@paud.com)</option>
          </select>
        </label>
        <label id="wrap-ortu-lama" style="display:none;grid-column:span 2">Pilih Akun Orang Tua yang Sudah Ada
          <select id="anak-ortu-lama-id">${daftarOrtuUnik.map((o) => `<option value="${o.profile_id}">${o.label}</option>`).join("")}</select>
        </label>
        <label id="wrap-ortu-baru-email" style="display:none">Email Ortu Baru (@paud.com) <input type="email" id="anak-ortu-email" placeholder="ortu.arsyila@paud.com" /></label>
        <label id="wrap-ortu-baru-pass" style="display:none">Password Ortu Baru <input type="text" id="anak-ortu-pass" placeholder="Min. 6 karakter" minlength="6" /></label>
        <div style="grid-column:1 / -1;display:flex;justify-content:flex-end"><button type="submit" class="bt" id="btn-tambah-anak">+ Simpan Data Anak</button></div>
      </form>
    </div>
  `
      : "";

  return `
    <div class="top">
      <div><h2>Data Anak</h2><div class="mu">Menampilkan ${filtered.length} dari ${baseAnak.length} siswa aktif</div></div>
      <div class="tp">
        ${renderKelompokFilterButtons()}
      </div>
    </div>
    ${formTambahAnakHtml}
    <div class="cd sc">
      <table>
        <thead><tr><th>No</th><th>Nama Lengkap</th><th>NISN</th><th>Kelompok</th><th>Aksi</th></tr></thead>
        <tbody>
          ${filtered
            .map((a, i) => {
              const bisa = bolehNilaiAnak(a);
              return `
              <tr>
                <td>${i + 1}</td>
                <td><b>${a.nama_lengkap}</b></td>
                <td>${a.nisn || '<span class="mu">-</span>'}</td>
                <td>
                  ${
                    userRole === "admin"
                      ? `<select data-pindah-kelas="${a.id}" style="padding:4px 8px;border-radius:10px;border:1.5px solid var(--ln);font-weight:700">
                        ${state.kelompok.map((k) => `<option value="${k.id}" ${k.id === a.kelompok_id ? "selected" : ""}>${k.nama}</option>`).join("")}
                      </select>`
                      : `<span class="ch mint">${a.kelompok?.nama || "-"}</span>`
                  }
                </td>
                <td style="display:flex;gap:6px;flex-wrap:wrap">
                  <button class="bs" data-nilai="${a.id}">${bisa ? "Nilai Mingguan" : "Lihat Riwayat"}</button>
                  ${userRole === "admin" ? `<button class="bs" data-nonaktif="${a.id}" data-nama="${a.nama_lengkap}" style="color:#c62828;border-color:#fecaca">Nonaktifkan</button>` : ""}
                </td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// --- FUNGSI: renderCalendarPopupHtml ---
function renderCalendarPopupHtml(liburMap, batas = null, opsi = {}) {
  const rentang = opsi.rentang || getRentangMinggu(selectedTanggal);
  const tanggalDipilih = opsi.selected || selectedTanggal;
  const bisaPilih = (iso) =>
    (!batas || (iso >= batas.mulai && iso <= batas.selesai)) &&
    (!opsi.validWeeks || opsi.validWeeks.has(keSenin(iso)));
  const hariIni = toISO(new Date());
  const todayLabel =
    calMode === "prota"
      ? "Minggu Ini"
      : batas && !bisaPilih(hariIni)
        ? "Awal Tahun Ajaran"
        : "Hari Ini";
  const firstDay = new Date(calViewYear, calViewMonth, 1);
  const startOffset = firstDay.getDay();
  const daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
  const prevMonthDays = new Date(calViewYear, calViewMonth, 0).getDate();

  const cells = [];
  for (let i = startOffset - 1; i >= 0; i--) {
    const d = new Date(calViewYear, calViewMonth - 1, prevMonthDays - i);
    cells.push({ date: d, iso: toISO(d), other: true });
  }
  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(calViewYear, calViewMonth, i);
    cells.push({ date: d, iso: toISO(d), other: false });
  }
  const sisa = 42 - cells.length;
  for (let i = 1; i <= sisa; i++) {
    const d = new Date(calViewYear, calViewMonth + 1, i);
    cells.push({ date: d, iso: toISO(d), other: true });
  }

  return `
    <div class="cal-popup" id="cal-popup">
      <div class="cal-head">
        <button type="button" class="cal-nav" id="cal-prev">&lsaquo;</button>
        <div class="cal-month-year">
          <select id="cal-month">${NAMA_BULAN.map((nama, idx) => `<option value="${idx}" ${idx === calViewMonth ? "selected" : ""}>${nama}</option>`).join("")}</select>
          <input type="number" id="cal-year" value="${calViewYear}" min="${batas ? Number(batas.mulai.slice(0, 4)) : 2020}" max="${batas ? Number(batas.selesai.slice(0, 4)) : 2035}" />
        </div>
        <button type="button" class="cal-nav" id="cal-next">&rsaquo;</button>
      </div>
      <div class="cal-days-head"><span>Min</span><span>Sen</span><span>Sel</span><span>Rab</span><span>Kam</span><span>Jum</span><span>Sab</span></div>
      <div class="cal-grid">
        ${cells
          .map((c) => {
            const infoLibur = infoLiburTanggal(c.iso, liburMap);
            const cls = [
              "cal-day",
              c.other ? "other-month" : "",
              c.date.getDay() === 0 ? "sunday" : "",
              infoLibur ? "holiday" : "",
              c.iso >= rentang.senin && c.iso <= rentang.jumat ? "in-week" : "",
              c.iso === tanggalDipilih ? "selected" : "",
              bisaPilih(c.iso) ? "" : "out-of-range",
            ]
              .filter(Boolean)
              .join(" ");
            const isi = `${c.date.getDate()}${infoLibur ? `<small class="cal-libur-tag">Libur</small>` : ""}`;
            const judul = infoLibur
              ? `${infoLibur} — tidak dapat mengisi data`
              : bisaPilih(c.iso)
                ? fmtTanggal(c.iso)
                : "Di luar rentang yang tersedia";
            return bisaPilih(c.iso)
              ? `<button type="button" class="${cls}" data-pick-date="${c.iso}" title="${escapeAttr(judul)}">${isi}</button>`
              : `<span class="${cls}" title="${escapeAttr(judul)}">${isi}</span>`;
          })
          .join("")}
      </div>
      <div class="cal-footer">
        <span class="mu">${batas ? `TA <b>${escapeAttr(batas.tahunAjaran)}</b> · ` : ""}${opsi.footerLabel || `Minggu: <b>${fmtTanggalPendek(rentang.senin)}</b> – <b>${fmtTanggalPendek(rentang.jumat)}</b>`}</span>
        <button type="button" class="cal-today-btn" id="cal-today">${todayLabel}</button>
      </div>
    </div>
  `;
}

// --- FUNGSI: viewPenilaian ---
async function viewPenilaian() {
  normalizeSelectedKelompok();
  syncSelectedAnak();
  const daftarAnak = getAnakTerfilterRole();
  if (
    !selectedAnakId ||
    !daftarAnak.some((a) => String(a.id) === String(selectedAnakId))
  ) {
    selectedAnakId = daftarAnak[0]?.id || null;
  }
  const anak =
    daftarAnak.find((a) => String(a.id) === String(selectedAnakId)) || null;
  const bisaNilai = bolehNilaiAnak(anak);
  const batas = await loadProtaRentang().catch(() => null);
  if (batas && (selectedTanggal < batas.mulai || selectedTanggal > batas.selesai)) {
    selectedTanggal = batas.mulai;
    calViewYear = Number(batas.mulai.slice(0, 4));
    calViewMonth = Number(batas.mulai.slice(5, 7)) - 1;
  }
  const rentang = getRentangMinggu(selectedTanggal);
  const [riwayat, liburMap, liburMapTanggal, plan] = await Promise.all([
    anak ? loadPenilaian(anak.id) : Promise.resolve([]),
    fetchLiburTahun(calViewYear),
    fetchLiburTahun(Number(selectedTanggal.slice(0, 4))),
    loadProtaMingguan(rentang.senin).catch((err) => {
      console.error("Gagal memuat PROTA mingguan", err);
      return null;
    }),
  ]);
  const infoLiburDipilih = infoLiburTanggal(selectedTanggal, liburMapTanggal);
  const bisaIsi = bisaNilai && plan && !plan.libur && !infoLiburDipilih;

  return `
    <div class="top">
      <div><h2>Penilaian Mingguan</h2><div class="mu">${bisaNilai ? "Pilih siswa, tanggal di kalender (otomatis Senin-Jumat), dan ceklis BB / MB / BSH / BSB" : "Mode Lihat Saja"}</div></div>
    </div>
    <div class="cd">
      <div class="tb">
        <label style="flex:1;min-width:220px">Pilih Siswa
          <select id="pilih-anak">${daftarAnak.map((a) => `<option value="${a.id}" ${String(a.id) === String(selectedAnakId) ? "selected" : ""}>${a.nama_lengkap} (${a.kelompok?.nama || "-"})</option>`).join("")}</select>
        </label>
        ${
          bisaNilai
            ? `<label style="min-width:290px">Pilih Tanggal / Minggu (Senin - Jumat)
          <div class="cal-wrap">
            <button type="button" class="cal-trigger" id="cal-trigger"><span>${fmtTanggal(rentang.senin)} - ${fmtTanggal(rentang.jumat)}</span><span>📅</span></button>
            ${calOpen ? ((calMode = "penilaian"), renderCalendarPopupHtml(liburMap, batas)) : ""}
          </div>
        </label>`
            : ""
        }
      </div>
      ${
        bisaNilai && batas
          ? `<div class="mu" style="margin-top:8px">Tahun ajaran <b>${escapeAttr(batas.tahunAjaran)}</b> · tanggal penilaian hanya tersedia ${fmtTanggal(batas.mulai)} – ${fmtTanggal(batas.selesai)}.</div>`
          : ""
      }
      <div class="prota-tema">Tema: ${escapeAttr(plan?.tema || "Belum diatur")} · Subtema: ${escapeAttr(plan?.subtema || "Belum diatur")}</div>
      ${plan?.libur ? `<div class="prota-libur">Minggu ini ditandai libur dan tidak dapat dinilai.</div>` : ""}
      ${infoLiburDipilih ? `<div class="prota-libur">Libur: ${escapeAttr(infoLiburDipilih)} — tidak dapat mengisi penilaian pada tanggal ini. Pilih tanggal kerja lain dalam minggu ini.</div>` : ""}
      ${!daftarAnak.length ? `<p class="nt" style="margin-top:14px">Belum ada data anak yang dapat ditampilkan untuk akun ini.</p>` : ""}
      ${
        bisaIsi
          ? `
        <div style="display:flex;flex-direction:column;gap:14px;margin-top:16px">
          ${state.aspek
            .map((a) => {
              const aktifVal = skorDipilih[a.id] ?? 3;
              const tpList = tpUntukAspek(plan, a.id);
              return `
            <div style="border:2px solid var(--ln);border-radius:18px;padding:14px">
              <div style="font-weight:800;margin-bottom:10px">${a.nama}</div>
              <div class="prota-tp-acuan">${tpList.length ? tpList.map((tp, i) => `<div><b>TP ${i + 1}:</b> ${escapeAttr(tp.teks)}</div>`).join("") : `<div>TP belum diatur untuk minggu ini.</div>`}</div>
              <div class="tp">${SKALA.map((s) => `<button type="button" class="rc ${s.v === aktifVal ? "on" : ""}" data-a="${a.id}:${s.v}">${s.kode} - ${s.label}</button>`).join("")}</div>
            </div>
          `;
            })
            .join("")}
          <label>Catatan Guru (Opsional)<textarea id="catatan-guru" rows="3" placeholder="Contoh: Sudah mau berdoa sebelum makan dan berbagi mainan."></textarea></label>
          <div class="ra"><button class="bt" id="btn-simpan-nilai">Simpan Penilaian</button></div>
        </div>
      `
          : bisaNilai
          ? `<p class="nt" style="margin-top:14px">${infoLiburDipilih ? `Tanggal ini libur (${escapeAttr(infoLiburDipilih)}); pilih tanggal kerja lain dalam minggu ini.` : plan?.libur ? "Minggu ini ditandai libur pada PROTA dan tidak dapat dinilai." : "Jadwal PROTA untuk minggu ini belum tersedia."}</p>`
          : `<p class="nt" style="margin-top:14px">Anda hanya bisa <b>melihat</b> riwayat perkembangan untuk siswa di luar kelas ampu Anda.</p>`
      }
    </div>
    <div class="cd sc">
      <h2>Riwayat Penilaian ${anak ? anak.nama_lengkap : ""} (${riwayat.length} minggu)</h2>
      ${
        riwayat.length === 0
          ? `<p class="mu">Belum ada penilaian tercatat.</p>`
          : `
        <table>
          <thead><tr><th>Minggu Mulai</th>${state.aspek.map((a) => `<th>${a.nama}</th>`).join("")}<th>Catatan Guru</th></tr></thead>
          <tbody>
            ${riwayat
              .map(
                (r) => `
              <tr>
                <td><b>${fmtTanggal(r.minggu_mulai)}</b></td>
                ${state.aspek
                  .map((a) => {
                    const found = (r.penilaian_aspek || []).find(
                      (pa) => pa.aspek_id === a.id,
                    );
                    const sk = found ? getSkala(found.nilai) : null;
                    return `<td>${sk ? `<span class="ch">${sk.kode}</span>` : "-"}</td>`;
                  })
                  .join("")}
                <td>${r.catatan_guru || "-"}</td>
              </tr>
            `,
              )
              .join("")}
          </tbody>
        </table>
      `
      }
    </div>
  `;
}

// --- FUNGSI: viewProta ---
async function viewProta() {
  const { data: years, error: yearsError } = await supabase
    .from("prota_tahun_ajaran")
    .select("id,nama")
    .order("nama");
  if (yearsError)
    return `<div class="cd">Gagal memuat PROTA: ${escapeAttr(yearsError.message)}</div>`;
  const year = (years || []).find((y) => y.nama === protaYearName) || years?.[0];
  if (!year) return `<div class="cd">Belum ada tahun ajaran.</div>`;
  protaYearName = year.nama;
  const { data: weeks, error } = await supabase
    .from("prota_mingguan")
    .select("id,minggu_mulai,bulan,tema,subtema,libur,prota_tp(id,elemen,urutan,teks)")
    .eq("tahun_ajaran_id", year.id)
    .order("minggu_mulai");
  if (error)
    return `<div class="cd">Gagal memuat kalender: ${escapeAttr(error.message)}</div>`;
  const active = weeks.find((w) => w.id === protaWeekId) || weeks[0];
  protaWeekId = active?.id || null;
  protaWeeksBySenin = new Map((weeks || []).map((w) => [w.minggu_mulai, w.id]));
  protaSelectedSenin = active?.minggu_mulai || protaWeeksBySenin.keys().next().value || null;
  const canEdit = userRole === "admin";
  return `
    <div class="top">
      <div><h2>PROTA &amp; Kalender</h2><div class="mu">Program berlaku untuk semua kelompok · Tahun ajaran Juli–Juni</div></div>
    </div>
    <section class="cd prota-admin">
      <div class="prota-toolbar">
        <label>Pilih tahun ajaran
          <select id="prota-year">${(years || []).map((y) => `<option value="${escapeAttr(y.nama)}" ${y.id === year.id ? "selected" : ""}>${escapeAttr(y.nama)}</option>`).join("")}</select>
        </label>
        ${canEdit ? `<button class="bs" id="prota-copy">Salin ke tahun ajaran berikutnya</button>` : ""}
      </div>
      <div class="prota-toolbar">
        <label style="flex:2;min-width:240px">Pilih minggu Senin-Jumat (Kalender)
          <div class="cal-wrap">
            <button type="button" class="cal-trigger" id="cal-trigger"><span>${active ? `${labelMingguSeninJumat(active.minggu_mulai)} · ${escapeAttr(active.bulan)} · ${escapeAttr(active.tema)}${active.libur ? " (Libur)" : ""}` : "Pilih minggu"}</span><span>📅</span></button>
            ${
              calOpen
                ? ((calMode = "prota"),
                  renderCalendarPopupHtml(await fetchLiburTahun(calViewYear), null, {
                    selected: active?.minggu_mulai,
                    rentang: active ? getRentangMinggu(active.minggu_mulai) : null,
                    validWeeks: protaWeeksBySenin,
                  }))
                : ""
            }
          </div>
        </label>
      </div>
      ${
        !active
          ? `<p class="nt">Belum ada daftar minggu untuk tahun ajaran ini. Gunakan tombol "Salin ke tahun ajaran berikutnya" dari tahun sebelumnya untuk membuat kalender otomatis.</p>`
          : canEdit
          ? `<form id="prota-edit" data-week="${active.id}">
              <div class="prota-fields">
                <label>Bulan<input name="bulan" value="${escapeAttr(active.bulan)}" required></label>
                <label>Tema<input name="tema" value="${escapeAttr(active.tema)}" required></label>
                <label>Subtema<input name="subtema" value="${escapeAttr(active.subtema)}" required></label>
                <label class="prota-holiday"><input name="libur" type="checkbox" ${active.libur ? "checked" : ""}> Tandai minggu libur</label>
              </div>
              <div class="prota-tp-edit">
                ${["Nilai Agama dan Budi Pekerti", "Jati Diri", "Dasar Literasi dan STEAM"]
                  .map((namaElemen, idx) => {
                    const elemen = ["A", "J", "L"][idx];
                    return `<fieldset><legend>${namaElemen}</legend>${[1, 2].map((n) => {
                      const tp = (active.prota_tp || []).find((x) => x.elemen === elemen && x.urutan === n);
                      return `<label>TP ${n}<textarea data-prota-tp="${tp?.id || ""}" data-elemen="${elemen}" data-urutan="${n}" rows="2">${escapeAttr(tp?.teks || "")}</textarea></label>`;
                    }).join("")}</fieldset>`;
                  })
                  .join("")}
              </div>
              <button class="bt" type="submit">Simpan minggu</button>
            </form>`
          : `<div class="prota-view">
              <b>${labelMingguSeninJumat(active.minggu_mulai)} · ${escapeAttr(active.bulan)} · ${escapeAttr(active.tema)} · ${escapeAttr(active.subtema)}${active.libur ? " · LIBUR" : ""}</b>
              <ul>${(active.prota_tp || []).sort((a, b) => a.elemen.localeCompare(b.elemen) || a.urutan - b.urutan).map((tp) => `<li><b>${tp.elemen}${tp.urutan}:</b> ${escapeAttr(tp.teks)}</li>`).join("")}</ul>
            </div>`
      }
    </section>
    <p class="mu">Guru dapat melihat kalender dan hanya menilai siswa pada kelompok yang diampu.</p>
  `;
}

// --- FUNGSI: buildBarChartHtml ---
function buildBarChartHtml(list) {
  return `
    <div style="display:flex;flex-direction:column;gap:14px;margin-top:12px">
      ${list
        .map((item) => {
          const pct = Math.max(
            4,
            Math.min(100, Math.round((item.nilai / 4) * 100)),
          );
          const pred = skorKePredikat(item.nilai);
          return `
          <div style="display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <b style="font-size:14px">${item.nama}</b>
              <span class="mu" style="font-weight:700">${item.nilai.toFixed(1)} &bull; ${pred?.label || "-"}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <div style="flex:1;height:14px;background:#fff6cc;border-radius:999px;overflow:hidden"><div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#f59e0b,#fb923c);border-radius:999px"></div></div>
            </div>
          </div>`;
        })
        .join("")}
    </div>
  `;
}

// --- FUNGSI: buildRadarSvg ---
function buildRadarSvg(nilaiAspekList) {
  const size = 280,
    cx = 140,
    cy = 152,
    maxR = 90,
    n = nilaiAspekList.length;
  const pt = (i, r) => [
    cx + r * Math.cos((Math.PI * 2 * i) / n - Math.PI / 2),
    cy + r * Math.sin((Math.PI * 2 * i) / n - Math.PI / 2),
  ];
  const rings = [1, 2, 3, 4]
    .map(
      (lvl) =>
        `<polygon points="${nilaiAspekList.map((_, i) => pt(i, (maxR * lvl) / 4).join(",")).join(" ")}" fill="none" stroke="#f3e6c8" stroke-width="1.3" />`,
    )
    .join("");
  const spokes = nilaiAspekList
    .map((_, i) => {
      const [x, y] = pt(i, maxR);
      return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#f3e6c8" stroke-width="1.3" />`;
    })
    .join("");
  const dataPts = nilaiAspekList.map((item, i) =>
    pt(i, (maxR * Math.max(0.25, Math.min(4, item.nilai))) / 4),
  );
  const poly = dataPts.map((p) => p.join(",")).join(" ");
  const dots = dataPts
    .map(
      ([x, y], i) =>
        `<circle cx="${x}" cy="${y}" r="5.5" fill="#f59e0b" stroke="#fff" stroke-width="2" /><text x="${x}" y="${y - 11}" text-anchor="middle" font-size="12" font-weight="800" fill="#78350f">${nilaiAspekList[i].nilai.toFixed(1)}</text>`,
    )
    .join("");
  const labels = nilaiAspekList
    .map((item, i) => {
      const [x, y] = pt(i, maxR + 28);
      return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="700" fill="#5c2d06">${item.nama.length > 20 ? item.nama.slice(0, 18) + "…" : item.nama}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${size} ${size}" style="width:100%;max-width:300px;display:block;margin:0 auto">${rings}${spokes}<polygon points="${poly}" fill="rgba(245, 158, 11, 0.22)" stroke="#f59e0b" stroke-width="2.5" />${dots}${labels}</svg>`;
}

// --- FUNGSI: buildLineChartSvg ---
function buildLineChartSvg(points) {
  if (!points.length)
    return `<p class="mu">Belum ada riwayat nilai untuk ditampilkan.</p>`;
  const w = 540,
    h = 230,
    padL = 36,
    padR = 26,
    padT = 30,
    padB = 56,
    plotW = w - padL - padR,
    plotH = h - padT - padB;
  const xAt = (i) =>
    points.length === 1
      ? padL + plotW / 2
      : padL + (plotW * i) / (points.length - 1);
  const yAt = (v) =>
    padT + plotH - ((Math.max(1, Math.min(4, v)) - 1) / 3) * plotH;
  const grid = [1, 2, 3, 4]
    .map(
      (v) =>
        `<line x1="${padL}" y1="${yAt(v)}" x2="${w - padR}" y2="${yAt(v)}" stroke="#f3e6c8" stroke-width="1" /><text x="${padL - 10}" y="${yAt(v) + 4}" text-anchor="end" font-size="11" font-weight="700" fill="#7c6f64">${v}</text>`,
    )
    .join("");
  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${xAt(i)} ${yAt(p.val)}`)
    .join(" ");
  const nodes = points
    .map(
      (p, i) =>
        `<circle cx="${xAt(i)}" cy="${yAt(p.val)}" r="${i === points.length - 1 ? 6.5 : 4.5}" fill="#f59e0b" stroke="#fff" stroke-width="2" /><text x="${xAt(i)}" y="${yAt(p.val) - 12}" text-anchor="middle" font-size="11" font-weight="800" fill="#78350f">${p.val.toFixed(1)}</text><text x="${xAt(i)}" y="${h - padB + 18}" text-anchor="middle" font-size="10" font-weight="600" fill="#7c6f64">${fmtTanggalPendek(p.iso)}</text>`,
    )
    .join("");
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;display:block">${grid}<path d="${linePath}" fill="none" stroke="#f59e0b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />${nodes}</svg>`;
}

// --- FUNGSI: viewLaporan ---
async function viewLaporan() {
  normalizeSelectedKelompok();
  syncSelectedAnak();
  const semuaNilai = await loadSemuaPenilaian();
  const baseAnak = userRole === "ortu" ? anakOrtuList : getAnakTerfilterRole();
  const filteredAnak = baseAnak.filter((a) =>
    selectedKelompok === "semua" ? true : a.kelompok?.nama === selectedKelompok,
  );

  if (userRole === "ortu" && !laporanAnakId && baseAnak.length > 0) {
    laporanAnakId = selectedAnakId || baseAnak[0].id;
  }
  if (laporanAnakId && !getAnakByIdUntukUser(laporanAnakId)) {
    laporanAnakId = null;
  }

  if (laporanAnakId) {
    const anak = getAnakByIdUntukUser(laporanAnakId);
    if (!anak) {
      laporanAnakId = null;
    } else {
      const riwayatAnak = semuaNilai
        .filter((p) => String(p.anak_id) === String(laporanAnakId))
        .sort((a, b) => a.minggu_mulai.localeCompare(b.minggu_mulai));
      const terbaru = riwayatAnak[riwayatAnak.length - 1] || null;
      const nilaiAspekRata = state.aspek.map((asp) => {
        const vals = [];
        riwayatAnak.forEach((r) => {
          const f = (r.penilaian_aspek || []).find(
            (pa) => pa.aspek_id === asp.id,
          );
          if (f) vals.push(Number(f.nilai));
        });
        return {
          id: asp.id,
          nama: asp.nama,
          nilai: vals.length
            ? vals.reduce((s, n) => s + n, 0) / vals.length
            : 1,
        };
      });
      const sliceData =
        laporanMode === "mingguan" ? riwayatAnak.slice(-6) : riwayatAnak;
      const linePoints = sliceData.map((r) => {
        const paList = r.penilaian_aspek || [];
        const val =
          laporanAspekFilter === "avg"
            ? paList.length
              ? paList.reduce((s, pa) => s + Number(pa.nilai), 0) /
                paList.length
              : 1
            : paList.find(
                (pa) => String(pa.aspek_id) === String(laporanAspekFilter),
              )?.nilai || 1;
        return { iso: r.minggu_mulai, val: Number(val) };
      });

      let periodeMulai = null;
      let periodeSelesai = null;
      if (terbaru?.minggu_mulai) {
        const dRef = new Date(terbaru.minggu_mulai + "T00:00:00");
        if (laporanMode === "mingguan") {
          periodeMulai = terbaru.minggu_mulai;
          const dJumat = new Date(dRef);
          dJumat.setDate(dRef.getDate() + 4);
          periodeSelesai = toISO(dJumat);
        } else {
          periodeMulai = toISO(
            new Date(dRef.getFullYear(), dRef.getMonth(), 1),
          );
          periodeSelesai = toISO(
            new Date(dRef.getFullYear(), dRef.getMonth() + 1, 0),
          );
        }
      }

      let sudahTerkirim = false;
      if (userRole !== "ortu" && periodeMulai) {
        const { data: lapRow } = await supabase
          .from("laporan")
          .select("id, status")
          .eq("anak_id", laporanAnakId)
          .eq("jenis", laporanMode)
          .eq("periode_mulai", periodeMulai)
          .maybeSingle();
        sudahTerkirim = lapRow?.status === "terkirim";
      }

      return `
        <div class="top">
          <div><h2>Laporan ${laporanMode === "mingguan" ? "Mingguan" : "Bulanan"} — ${anak?.nama_lengkap || ""}</h2><div class="mu">${anak?.kelompok?.nama || "-"} &bull; ${riwayatAnak.length} minggu tercatat</div></div>
          ${userRole !== "ortu" ? `<button class="bs" id="btn-kembali-laporan">&larr; Kembali</button>` : ""}
        </div>
        <div class="tp">
          <button class="rc ${laporanMode === "mingguan" ? "on" : ""}" data-lap-mode="mingguan">Mingguan</button>
          <button class="rc ${laporanMode === "bulanan" ? "on" : ""}" data-lap-mode="bulanan">Bulanan</button>
        </div>
        <div class="cd"><h2 style="font-size:18px;margin-top:0">Ringkasan</h2>${legendaSkorHtml()}</div>
        <div class="cd"><h2 style="font-size:18px;margin-top:0">Diagram Batang</h2>${buildBarChartHtml(nilaiAspekRata)}</div>
        <div class="g3" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
          <div class="cd"><h2 style="font-size:18px;margin-top:0">Gambaran Keseimbangan</h2>${buildRadarSvg(nilaiAspekRata)}</div>
          <div class="cd">
            <h2 style="font-size:18px;margin-top:0">Diagram Garis</h2>
            <div class="tp" style="margin:8px 0 12px">
              <button class="rc ${laporanAspekFilter === "avg" ? "on" : ""}" data-lap-asp="avg">Rata-rata</button>
              ${state.aspek.map((a) => `<button class="rc ${String(laporanAspekFilter) === String(a.id) ? "on" : ""}" data-lap-asp="${a.id}">${a.nama}</button>`).join("")}
            </div>
            ${buildLineChartSvg(linePoints)}
          </div>
        </div>
        <div class="cd" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
          <div><b>Catatan guru:</b> ${terbaru?.catatan_guru || "Belum ada catatan."}</div>
          ${
            userRole !== "ortu"
              ? `<button
                  class="bt"
                  id="btn-kirim-ortu"
                  data-anak-id="${escapeAttr(laporanAnakId)}"
                  data-jenis="${escapeAttr(laporanMode)}"
                  data-mulai="${escapeAttr(periodeMulai || "")}"
                  data-selesai="${escapeAttr(periodeSelesai || "")}"
                  data-ringkasan="${escapeAttr(terbaru?.catatan_guru || "")}"
                  ${sudahTerkirim || !periodeMulai ? "disabled" : ""}
                >${sudahTerkirim ? "✓ Terkirim" : "Kirim ke Orang Tua"}</button>`
              : ""
          }
        </div>
      `;
    }
  }

  // ====== LAPORAN: FALLBACK DAFTAR ANAK ======
  const mapByAnak = {};
  semuaNilai.forEach((p) => {
    if (!mapByAnak[p.anak_id]) mapByAnak[p.anak_id] = [];
    mapByAnak[p.anak_id].push(p);
  });
  const rentang = getRentangMinggu(laporanMingguRef);

  return `
    <div class="top">
      <div><h2>Laporan</h2><div class="mu">Pilih siswa untuk melihat Diagram Batang, Radar, dan Garis</div></div>
      <div class="tp">
        ${renderKelompokFilterButtons()}
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">
      ${
        filteredAnak.length
          ? filteredAnak
              .map((a) => {
                const list = mapByAnak[a.id] || [];
                const adaMingguIni = list.some(
                  (p) => p.minggu_mulai === rentang.senin,
                );
                const sudahAda = list.length > 0;
                return `
          <div class="cd" style="display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px 20px">
            <div><div style="font-weight:800">${a.nama_lengkap}</div><div class="mu">${a.kelompok?.nama || "-"} &bull; ${list.length} minggu tercatat</div></div>
            <div style="display:flex;align-items:center;gap:10px">
              <span class="ch ${adaMingguIni ? "mint" : sudahAda ? "" : "peach"}">${adaMingguIni ? "Tercatat minggu ini" : sudahAda ? "Siap ditinjau" : "Belum dibuat"}</span>
              <button class="bs" data-buka-laporan="${a.id}">${sudahAda ? "Lihat Grafik" : "Nilai Dulu"}</button>
            </div>
          </div>`;
              })
              .join("")
          : `<div class="cd"><p class="mu" style="margin:0">Belum ada data anak untuk filter ini.</p></div>`
      }
    </div>
  `;
}

// ==========================================================================
// 9. RENDER & EVENT LISTENER
// ==========================================================================
// --- FUNGSI: render ---
async function render() {
  if (!currentUser || !userRole) {
    renderLogin();
    return;
  }

  const currentSidebar = app.querySelector(".sd");
  if (currentSidebar && window.matchMedia("(max-width: 900px)").matches) {
    sidebarScrollLeft = currentSidebar.scrollLeft;
  }

  normalizeSelectedKelompok();
  syncSelectedAnak();

  if (currentTab === "absensi" && userRole !== "guru") {
    currentTab = "beranda";
  }
  if (
    (currentTab === "akun" ||
      currentTab === "data_guru" ||
      currentTab === "data_ortu" ||
      currentTab === "backup") &&
    userRole !== "admin"
  ) {
    currentTab = "beranda";
  }
  if (currentTab === "rdm" && userRole === "ortu") {
    currentTab = "beranda";
  }

  let html = "";
  if (currentTab === "beranda") {
    if (userRole === "ortu") html = await viewBerandaOrtu();
    else if (userRole === "admin") html = viewBerandaAdmin();
    else html = await viewBerandaGuru();
  } else if (currentTab === "absensi") html = await viewAbsensi();
  else if (currentTab === "siswa") html = viewSiswa();
  else if (currentTab === "penilaian") html = await viewPenilaian();
  else if (currentTab === "laporan" || currentTab === "perkembangan")
    html = await viewLaporan();
  else if (currentTab === "anak_saya") html = await viewAnakSaya();
  else if (currentTab === "data_guru") html = viewDataGuru();
  else if (currentTab === "data_ortu") html = viewDataOrtu();
  else if (currentTab === "akun") html = viewAkunPengguna();
  else if (currentTab === "backup") html = viewBackupData();
  else if (currentTab === "prota") html = await viewProta();
  else if (currentTab === "ubah_sandi") html = viewUbahSandi();
  else if (currentTab === "rdm")
    html = await viewRdmPortal({ userRole, kelasDiampuIds });

  renderShell(html);

  if (currentTab === "rdm") {
    bindRdmPortal(app, { render });
  }

  if (currentTab === "prota") {
    app.querySelector("#prota-year")?.addEventListener("change", (e) => {
      protaYearName = e.target.value;
      protaWeekId = null;
      calOpen = false;
      render();
    });
    app.querySelector("#prota-copy")?.addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      const { data, error } = await supabase.rpc(
        "prota_salin_tahun_berikutnya",
        { p_tahun: protaYearName },
      );
      if (error) toast("Gagal menyalin PROTA: " + error.message);
      else {
        protaYearName = data;
        protaWeekId = null;
        protaRentang = null;
        toast("PROTA disalin ke " + data);
      }
      render();
    });
    app.querySelector("#prota-edit")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const { error } = await supabase
        .from("prota_mingguan")
        .update({
          bulan: form.elements.bulan.value.trim(),
          tema: form.elements.tema.value.trim(),
          subtema: form.elements.subtema.value.trim(),
          libur: form.elements.libur.checked,
        })
        .eq("id", form.dataset.week);
      if (error) {
        toast("Gagal menyimpan minggu: " + error.message);
        return;
      }
      for (const field of form.querySelectorAll("[data-prota-tp]")) {
        const { error: tpError } = field.dataset.protaTp
          ? await supabase
              .from("prota_tp")
              .update({ teks: field.value.trim() })
              .eq("id", field.dataset.protaTp)
          : await supabase.from("prota_tp").insert({
              minggu_id: form.dataset.week,
              elemen: field.dataset.elemen,
              urutan: Number(field.dataset.urutan),
              teks: field.value.trim(),
            });
        if (tpError) {
          toast("Gagal menyimpan TP: " + tpError.message);
          return;
        }
      }
      toast("PROTA minggu berhasil disimpan.");
      render();
    });
  }

  if (currentTab === "ubah_sandi") {
    app
      .querySelector("#form-ubah-sandi")
      ?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const lama = app.querySelector("#ubah-pass-lama").value;
        const baru = app.querySelector("#ubah-pass-baru").value;
        const ulang = app.querySelector("#ubah-pass-ulang").value;

        if (baru.length < 6) {
          toast("Password baru minimal 6 karakter.");
          return;
        }
        if (baru !== ulang) {
          toast("Konfirmasi password baru belum cocok.");
          return;
        }

        const email = currentUser?.email;
        if (!email) {
          toast("Email akun tidak ditemukan. Silakan login ulang.");
          return;
        }

        const btn = app.querySelector("#btn-ubah-sandi");
        if (btn) {
          btn.disabled = true;
          btn.textContent = "Menyimpan...";
        }

        try {
          const { error: verifikasiError } =
            await supabase.auth.signInWithPassword({
              email,
              password: lama,
            });
          if (verifikasiError) throw new Error("Password lama salah.");

          const { error } = await supabase.auth.updateUser({ password: baru });
          if (error) throw error;

          app.querySelector("#form-ubah-sandi").reset();
          toast(
            "Password berhasil diubah. Gunakan password baru saat login berikutnya.",
          );
        } catch (err) {
          toast(err.message || "Gagal mengubah password.");
        } finally {
          if (btn) {
            btn.disabled = false;
            btn.textContent = "Simpan Password Baru";
          }
        }
      });
  }

  app.querySelectorAll("[data-go]").forEach((btn) =>
    btn.addEventListener("click", () => {
      calOpen = false;
      currentTab = btn.dataset.go;
      if (
        (currentTab === "laporan" || currentTab === "perkembangan") &&
        userRole !== "ortu"
      ) {
        laporanAnakId = null;
      }
      render();
    }),
  );
  app.querySelector("#ortu-pilih-anak")?.addEventListener("change", (e) => {
    const id = e.target.value;
    if (getAnakByIdUntukUser(id)) {
      selectedAnakId = id;
      laporanAnakId = id;
    }
    render();
  });

  app.querySelector("#btn-notifikasi")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const teksAwal = btn.textContent;
    btn.textContent = "Memproses...";
    try {
      if (notifikasiAktif) {
        notifikasiAktif = await nonaktifkanNotifikasi();
        toast("Notifikasi HP dinonaktifkan.");
      } else {
        notifikasiAktif = await aktifkanNotifikasi();
        toast("Notifikasi laporan berhasil diaktifkan di perangkat ini.");
      }
      render();
    } catch (err) {
      toast(err.message || "Gagal mengatur notifikasi.");
      btn.disabled = false;
      btn.textContent = teksAwal;
    }
  });

  app.querySelectorAll(".form-biodata-anak").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const anakId = form.dataset.anakId;
      if (!getAnakByIdUntukUser(anakId)) {
        toast("Data anak tidak ditemukan atau tidak dapat diakses.");
        return;
      }
      const btn = form.querySelector('button[type="submit"]');
      const fd = new FormData(form);

      const payload = {
        anak_id: anakId,
        tempat_lahir: String(fd.get("tempat_lahir") || "").trim() || null,
        tanggal_lahir: String(fd.get("tanggal_lahir") || "").trim() || null,
        jenis_kelamin: String(fd.get("jenis_kelamin") || "").trim() || null,
        nama_ayah: String(fd.get("nama_ayah") || "").trim() || null,
        nama_ibu: String(fd.get("nama_ibu") || "").trim() || null,
        no_hp_wali: String(fd.get("no_hp_wali") || "").trim() || null,
        alamat: String(fd.get("alamat") || "").trim() || null,
        alergi_catatan: String(fd.get("alergi_catatan") || "").trim() || null,
        updated_at: new Date().toISOString(),
      };

      btn.disabled = true;
      btn.textContent = "Menyimpan...";
      const { error } = await supabase
        .from("biodata_anak")
        .upsert(payload, { onConflict: "anak_id" });

      btn.disabled = false;
      btn.textContent = "Simpan Biodata";

      if (error) {
        toast("Gagal menyimpan biodata: " + error.message);
        return;
      }
      toast("Biodata anak berhasil disimpan!");
    });
  });

  app
    .querySelector("#btn-quick-backup")
    ?.addEventListener("click", jalankanBackup);
  app
    .querySelector("#btn-do-backup")
    ?.addEventListener("click", jalankanBackup);

  app
    .querySelector("#btn-simpan-absensi")
    ?.addEventListener("click", async () => {
      if (userRole !== "guru") return;
      const infoLibur = infoLiburTanggal(
        tanggalAbsen,
        await fetchLiburTahun(Number(tanggalAbsen.slice(0, 4))),
      );
      if (infoLibur) {
        toast(`${infoLibur} — tidak dapat menyimpan absensi.`);
        return;
      }
      const btn = app.querySelector("#btn-simpan-absensi");
      const rows = Array.from(app.querySelectorAll("[data-absen-row]"));
      const payload = rows
        .filter((tr) => {
          const anak = state.anak.find(
            (a) => String(a.id) === String(tr.dataset.absenRow),
          );
          return anak && kelasDiampuIds.includes(anak.kelompok_id);
        })
        .map((tr) => {
          const anakId = tr.dataset.absenRow;
          const status =
            app.querySelector(`[data-absen-status="${anakId}"]`)?.value ||
            "Hadir";
          const keterangan =
            app.querySelector(`[data-absen-ket="${anakId}"]`)?.value.trim() ||
            null;
          return { anak_id: anakId, tanggal: tanggalAbsen, status, keterangan };
        });
      if (!payload.length) return;
      btn.disabled = true;
      btn.textContent = "Menyimpan...";
      const { error } = await supabase
        .from("absensi")
        .upsert(payload, { onConflict: "anak_id,tanggal" });
      if (error) {
        toast("Gagal menyimpan absensi: " + error.message);
        btn.disabled = false;
        btn.textContent = `Simpan Absensi ${fmtTanggal(tanggalAbsen)}`;
        return;
      }
      toast("Absensi harian berhasil disimpan!");
      await loadMasterData();
      render();
    });

  const ortuModeSel = app.querySelector("#anak-ortu-mode");
  const wrapOrtuLama = app.querySelector("#wrap-ortu-lama");
  const wrapOrtuBaruEmail = app.querySelector("#wrap-ortu-baru-email");
  const wrapOrtuBaruPass = app.querySelector("#wrap-ortu-baru-pass");
  if (ortuModeSel) {
    ortuModeSel.addEventListener("change", () => {
      const m = ortuModeSel.value;
      wrapOrtuLama.style.display = m === "lama" ? "" : "none";
      wrapOrtuBaruEmail.style.display = m === "baru" ? "" : "none";
      wrapOrtuBaruPass.style.display = m === "baru" ? "" : "none";
    });
  }

  const formTambahAnak = app.querySelector("#form-tambah-anak");
  if (formTambahAnak) {
    formTambahAnak.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nama = app.querySelector("#anak-nama").value.trim();
      const nisn = app.querySelector("#anak-nisn").value.trim() || null;
      const kelompokId = Number(app.querySelector("#anak-kelompok").value);
      const mode = app.querySelector("#anak-ortu-mode").value;
      const btn = app.querySelector("#btn-tambah-anak");

      let newOrtuEmail = "",
        newOrtuPass = "";
      if (mode === "baru") {
        newOrtuEmail = app
          .querySelector("#anak-ortu-email")
          .value.trim()
          .toLowerCase();
        newOrtuPass = app.querySelector("#anak-ortu-pass").value;
        if (!newOrtuEmail.endsWith("@paud.com")) {
          toast("Email ortu wajib menggunakan akhiran @paud.com");
          return;
        }
        if (newOrtuPass.length < 6) {
          toast("Password ortu minimal 6 karakter");
          return;
        }
      }

      btn.disabled = true;
      btn.textContent = "Menyimpan...";
      const { data: anakBaru, error: errAnak } = await supabase
        .from("anak")
        .insert({
          nama_lengkap: nama,
          nisn,
          kelompok_id: kelompokId,
          aktif: true,
        })
        .select()
        .single();
      if (errAnak) {
        toast("Gagal menambah anak: " + errAnak.message);
        btn.disabled = false;
        btn.textContent = "+ Simpan Data Anak";
        return;
      }

      if (mode === "lama") {
        const profileId = app.querySelector("#anak-ortu-lama-id").value;
        const ortuLama = semuaOrtuRelasi.find(
          (r) => r.profile_id === profileId,
        );
        const { error: oaErr } = await supabase.from("ortu_anak").insert({
          profile_id: profileId,
          anak_id: anakBaru.id,
          hubungan: "wali",
          email: ortuLama?.email || null,
        });
        if (oaErr) {
          toast("Anak masuk, tapi gagal menghubungkan ortu: " + oaErr.message);
        } else {
          toast(
            "Anak baru ditambahkan & dihubungkan ke akun ortu yang sudah ada!",
          );
        }
      } else if (mode === "baru") {
        const { data: authData, error: authErr } = await supabase.auth.signUp({
          email: newOrtuEmail,
          password: newOrtuPass,
        });
        if (authErr)
          toast("Anak masuk, tapi gagal buat akun ortu: " + authErr.message);
        else if (authData?.user?.id) {
          const { error: pErr } = await supabase.from("profiles").upsert(
            {
              id: authData.user.id,
              peran: "ortu",
              nama_lengkap: `Wali ${nama}`,
              aktif: true,
            },
            { onConflict: "id" },
          );
          const { error: oaErr } = await supabase.from("ortu_anak").insert({
            profile_id: authData.user.id,
            anak_id: anakBaru.id,
            hubungan: "wali",
            email: newOrtuEmail,
          });
          if (pErr || oaErr) {
            toast(
              "Akun ortu dibuat, tapi gagal simpan profil/relasi: " +
                (pErr?.message || oaErr?.message),
            );
          } else {
            toast("Anak baru & akun orang tua berhasil dibuat!");
          }
        } else {
          toast(
            "Anak masuk, tapi user ID ortu tidak diterima. Cek pengaturan Auth Supabase.",
          );
        }
      } else {
        toast("Data anak baru berhasil disimpan!");
      }
      await loadMasterData();
      render();
    });
  }

  app.querySelectorAll("[data-pindah-kelas]").forEach((sel) =>
    sel.addEventListener("change", async () => {
      const { error } = await supabase
        .from("anak")
        .update({ kelompok_id: Number(sel.value) })
        .eq("id", sel.dataset.pindahKelas);
      if (error) toast("Gagal pindah kelas: " + error.message);
      else {
        toast("Kelas anak berhasil diperbarui!");
        await loadMasterData();
        render();
      }
    }),
  );

  app.querySelectorAll("[data-nonaktif]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (
        !confirm(
          `Nonaktifkan ${btn.dataset.nama}? Riwayat nilainya tetap tersimpan aman.`,
        )
      )
        return;
      const { error } = await supabase
        .from("anak")
        .update({ aktif: false })
        .eq("id", btn.dataset.nonaktif);
      if (error) toast("Gagal menonaktifkan: " + error.message);
      else {
        toast(`${btn.dataset.nama} dinonaktifkan.`);
        await loadMasterData();
        render();
      }
    }),
  );

  const newRoleSelect = app.querySelector("#new-role");
  const wrapKelas = app.querySelector("#wrap-kelas-baru");
  const wrapAnak = app.querySelector("#wrap-anak-baru");
  if (newRoleSelect && wrapKelas && wrapAnak) {
    newRoleSelect.addEventListener("change", () => {
      wrapKelas.style.display = newRoleSelect.value === "guru" ? "" : "none";
      wrapAnak.style.display = newRoleSelect.value === "ortu" ? "" : "none";
    });
  }

  const formTambahAkun = app.querySelector("#form-tambah-akun");
  if (formTambahAkun) {
    formTambahAkun.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nama = app.querySelector("#new-nama").value.trim();
      const email = app.querySelector("#new-email").value.trim().toLowerCase();
      if (!email.endsWith("@paud.com")) {
        toast("Email wajib menggunakan akhiran @paud.com");
        return;
      }
      const password = app.querySelector("#new-pass").value;
      const role = app.querySelector("#new-role").value;
      const kelompokId = Number(app.querySelector("#new-kelompok")?.value);
      const anakId = app.querySelector("#new-anak")?.value;
      const btn = app.querySelector("#btn-tambah-akun");
      btn.disabled = true;
      btn.textContent = "Menyimpan...";

      const { data: authData, error: authErr } = await supabase.auth.signUp({
        email,
        password,
      });
      if (authErr) {
        toast("Gagal membuat akun: " + authErr.message);
        btn.disabled = false;
        btn.textContent = "+ Tambah Akun";
        return;
      }
      const newUserId = authData?.user?.id;
      if (!newUserId) {
        toast("Gagal mendapatkan user ID akun baru.");
        btn.disabled = false;
        btn.textContent = "+ Tambah Akun";
        return;
      }

      const { error: pErr } = await supabase.from("profiles").upsert(
        {
          id: newUserId,
          peran: role,
          nama_lengkap: nama,
          aktif: true,
        },
        { onConflict: "id" },
      );
      if (pErr) {
        toast("Akun dibuat, tapi gagal aktifkan profil: " + pErr.message);
      }

      if (role === "guru") {
        const { data: gBaru, error: gErr } = await supabase
          .from("guru")
          .insert({
            user_id: newUserId,
            nama_lengkap: nama,
            email,
            aktif: true,
          })
          .select()
          .single();
        if (gErr)
          toast(
            "Akun dibuat, tapi gagal simpan ke tabel guru: " + gErr.message,
          );
        else {
          if (gBaru?.id && kelompokId) {
            const { error: gkErr } = await supabase
              .from("guru_kelompok")
              .insert({
                guru_id: gBaru.id,
                kelompok_id: kelompokId,
                is_wali_kelas: false,
              });
            if (gkErr)
              toast("Guru dibuat, tapi gagal set kelas: " + gkErr.message);
            else toast("Akun Guru & kelas ampu berhasil ditambahkan!");
          } else {
            toast("Akun Guru berhasil ditambahkan!");
          }
          await loadMasterData();
        }
      } else if (role === "ortu") {
        if (anakId) {
          const { error: oaErr } = await supabase.from("ortu_anak").insert({
            profile_id: newUserId,
            anak_id: anakId,
            hubungan: "wali",
            email,
          });
          if (oaErr)
            toast(
              "Akun ortu dibuat, tapi gagal hubungkan anak: " + oaErr.message,
            );
          else toast("Akun Orang Tua berhasil dibuat & dihubungkan ke anak!");
        } else {
          toast("Akun Orang Tua berhasil dibuat!");
        }
        await loadMasterData();
      } else if (role === "admin") {
        const { error: aErr } = await supabase
          .from("admin")
          .insert({ user_id: newUserId, nama_lengkap: nama, email });
        if (aErr)
          toast(
            "Akun dibuat, tapi gagal simpan ke tabel admin: " + aErr.message,
          );
        else {
          const list = JSON.parse(
            localStorage.getItem("paud_akun_tambahan") || "[]",
          );
          list.push({ nama, email, peran: "Admin" });
          localStorage.setItem("paud_akun_tambahan", JSON.stringify(list));
          toast("Akun Admin berhasil dibuat & masuk database!");
        }
      }
      render();
    });
  }

  app.querySelectorAll("[data-kls]").forEach((btn) =>
    btn.addEventListener("click", () => {
      selectedKelompok = btn.dataset.kls;
      render();
    }),
  );
  app.querySelectorAll("[data-nilai]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.nilai;
      if (!getAnakByIdUntukUser(id)) {
        toast("Data anak tidak ditemukan atau tidak dapat diakses.");
        return;
      }
      selectedAnakId = id;
      resetSkorDipilih();
      calOpen = false;
      currentTab = "penilaian";
      render();
    }),
  );
  app.querySelectorAll("[data-lap-mode]").forEach((btn) =>
    btn.addEventListener("click", () => {
      laporanMode = btn.dataset.lapMode;
      render();
    }),
  );
  app.querySelectorAll("[data-lap-asp]").forEach((btn) =>
    btn.addEventListener("click", () => {
      laporanAspekFilter = btn.dataset.lapAsp;
      render();
    }),
  );
  app.querySelectorAll("[data-buka-laporan]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const id = btn.dataset.bukaLaporan;
      if (!getAnakByIdUntukUser(id)) {
        toast("Data anak tidak ditemukan atau tidak dapat diakses.");
        return;
      }
      if (btn.textContent.trim() === "Nilai Dulu") {
        selectedAnakId = id;
        resetSkorDipilih();
        currentTab = "penilaian";
      } else {
        laporanAnakId = id;
      }
      render();
    }),
  );
  app.querySelector("#btn-kembali-laporan")?.addEventListener("click", () => {
    laporanAnakId = null;
    render();
  });

  app.querySelector("#btn-kirim-ortu")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const anakId = btn.dataset.anakId;
    const jenisLaporan = btn.dataset.jenis;
    const periodeMulai = btn.dataset.mulai;
    const periodeSelesai = btn.dataset.selesai;
    const ringkasan = btn.dataset.ringkasan.trim() || null;

    if (
      !getAnakByIdUntukUser(anakId) ||
      !bolehNilaiAnak(getAnakByIdUntukUser(anakId))
    ) {
      toast("Anda tidak memiliki akses untuk mengirim laporan anak ini.");
      return;
    }
    if (!anakId || !periodeMulai || !periodeSelesai) {
      toast("Belum ada data penilaian untuk dikirim.");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Mengirim...";

    const payload = {
      anak_id: anakId,
      jenis: jenisLaporan,
      periode_mulai: periodeMulai,
      periode_selesai: periodeSelesai,
      ringkasan,
      status: "terkirim",
      dibuat_oleh: currentUser.id,
      dikirim_pada: new Date().toISOString(),
    };

    const { error } = await supabase
      .from("laporan")
      .upsert(payload, { onConflict: "anak_id,jenis,periode_mulai" });

    if (error) {
      toast("Gagal mengirim laporan: " + error.message);
      btn.disabled = false;
      btn.textContent = "Kirim ke Orang Tua";
      return;
    }

    const hasilNotif = await kirimNotifikasiLaporan({
      anak_id: anakId,
      judul: "Laporan perkembangan baru",
      isi: `${jenisLaporan === "mingguan" ? "Laporan mingguan" : "Laporan bulanan"} untuk ${periodeMulai} sudah tersedia. Buka aplikasi untuk melihatnya.`,
      url: `${location.origin}/?tab=perkembangan`,
      jenis: jenisLaporan,
      periode_mulai: periodeMulai,
      periode_selesai: periodeSelesai,
    });

    if (hasilNotif.ok) {
      const n = Number(hasilNotif.data?.terkirim || 0);
      toast(
        n > 0
          ? `Laporan berhasil dikirim. ${n} notifikasi HP orang tua terkirim.`
          : "Laporan tersimpan. Belum ada orang tua yang mengaktifkan notifikasi HP.",
      );
    } else {
      toast(
        "Laporan tersimpan, tapi notifikasi HP gagal: " + hasilNotif.message,
      );
    }
    render();
  });

  app.querySelector("#pilih-anak")?.addEventListener("change", (e) => {
    const id = e.target.value;
    if (getAnakByIdUntukUser(id)) {
      selectedAnakId = id;
      resetSkorDipilih();
    }
    calOpen = false;
    render();
  });

  const calTrigger = app.querySelector("#cal-trigger");
  if (calTrigger)
    calTrigger.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!calOpen) {
        let fokus = selectedTanggal;
        if (currentTab === "absensi") fokus = tanggalAbsen;
        else if (currentTab === "prota")
          fokus = protaSelectedSenin || protaWeeksBySenin.keys().next().value || selectedTanggal;
        else if (protaRentang && (fokus < protaRentang.mulai || fokus > protaRentang.selesai))
          fokus = protaRentang.mulai;
        const d = new Date(fokus + "T00:00:00");
        calViewYear = d.getFullYear();
        calViewMonth = d.getMonth();
      }
      calOpen = !calOpen;
      render();
    });
  const calPopup = app.querySelector("#cal-popup");
  if (calPopup) {
    calPopup.addEventListener("click", (e) => e.stopPropagation());
    calPopup.querySelector("#cal-prev")?.addEventListener("click", () => {
      calViewMonth--;
      if (calViewMonth < 0) {
        calViewMonth = 11;
        calViewYear--;
      }
      render();
    });
    calPopup.querySelector("#cal-next")?.addEventListener("click", () => {
      calViewMonth++;
      if (calViewMonth > 11) {
        calViewMonth = 0;
        calViewYear++;
      }
      render();
    });
    calPopup.querySelector("#cal-month")?.addEventListener("change", (e) => {
      calViewMonth = Number(e.target.value);
      render();
    });
    calPopup.querySelector("#cal-year")?.addEventListener("change", (e) => {
      const y = Number(e.target.value);
      if (y >= 2020 && y <= 2035) {
        calViewYear = y;
        render();
      }
    });
    const pilihKalender = (pilih) => {
      if (calMode === "absensi") {
        tanggalAbsen = pilih;
      } else if (calMode === "prota") {
        const senin = keSenin(pilih);
        protaWeekId = protaWeeksBySenin.get(senin) || protaWeekId;
      } else {
        selectedTanggal = pilih;
      }
      const d = new Date(pilih + "T00:00:00");
      calViewYear = d.getFullYear();
      calViewMonth = d.getMonth();
      calOpen = false;
      render();
    };
    calPopup.querySelector("#cal-today")?.addEventListener("click", () => {
      const now = new Date();
      let pilih = toISO(now);
      if (calMode === "penilaian" && protaRentang && (pilih < protaRentang.mulai || pilih > protaRentang.selesai)) {
        pilih = protaRentang.mulai;
      }
      if (calMode === "prota" && !protaWeeksBySenin.has(keSenin(pilih))) {
        pilih = protaWeeksBySenin.keys().next().value || pilih;
      }
      pilihKalender(pilih);
    });
    calPopup.querySelectorAll("[data-pick-date]").forEach((btn) =>
      btn.addEventListener("click", () => pilihKalender(btn.dataset.pickDate)),
    );
  }

  app.querySelectorAll("[data-a]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const [aspekId, val] = btn.dataset.a.split(":").map(Number);
      skorDipilih[aspekId] = val;
      app
        .querySelectorAll(`[data-a^="${aspekId}:"]`)
        .forEach((b) => b.classList.remove("on"));
      btn.classList.add("on");
    }),
  );

  const btnSimpan = app.querySelector("#btn-simpan-nilai");
  if (btnSimpan) {
    btnSimpan.addEventListener("click", async () => {
      const infoLibur = infoLiburTanggal(
        selectedTanggal,
        await fetchLiburTahun(Number(selectedTanggal.slice(0, 4))),
      );
      if (infoLibur) {
        toast(`${infoLibur} — tidak dapat menyimpan penilaian.`);
        render();
        return;
      }
      const mingguMulai = keSenin(selectedTanggal);
      const catatanGuru = app.querySelector("#catatan-guru").value.trim();
      const anakDipilih = getAnakByIdUntukUser(selectedAnakId);
      if (!anakDipilih || !bolehNilaiAnak(anakDipilih)) {
        toast("Anda tidak memiliki akses untuk menilai anak ini.");
        render();
        return;
      }
      btnSimpan.disabled = true;
      btnSimpan.textContent = "Menyimpan...";

      const plan = await loadProtaMingguan(mingguMulai).catch(() => null);
      if (!plan || plan.libur) {
        toast(plan?.libur ? "Minggu libur tidak dapat dinilai." : "Jadwal PROTA untuk minggu ini belum tersedia.");
        btnSimpan.disabled = false;
        btnSimpan.textContent = "Simpan Penilaian";
        return;
      }
      const snapshotTp = state.aspek.map((a) => ({
        aspek_id: a.id,
        nama: a.nama,
        daftar_tp: tpUntukAspek(plan, a.id).map((tp) => tp.teks),
      }));
      const simpanHeader = async (isi, jalankan) => {
        let hasil = await jalankan(isi);
        if (
          hasil.error &&
          /column .*(tema|subtema|tp_snapshot).*does not exist/i.test(
            hasil.error.message,
          )
        ) {
          const { tema, subtema, tp_snapshot, ...minimal } = isi;
          hasil = await jalankan(minimal);
          if (!hasil.error)
            console.warn(
              "Kolom snapshot PROTA belum tersedia; nilai aspek tetap tersimpan.",
            );
        }
        return hasil;
      };

      const { data: existing, error: errCek } = await supabase
        .from("penilaian")
        .select("id")
        .eq("anak_id", selectedAnakId)
        .eq("minggu_mulai", mingguMulai)
        .maybeSingle();

      if (errCek) {
        toast("Gagal memeriksa penilaian lama: " + errCek.message);
        btnSimpan.disabled = false;
        btnSimpan.textContent = "Simpan Penilaian";
        return;
      }

      let penilaianId;
      let isUpdate = false;

      if (existing?.id) {
        isUpdate = true;
        penilaianId = existing.id;

        const { error: errUpd } = await simpanHeader(
          {
            guru_id: currentUser.id,
            catatan_guru: catatanGuru,
            tema: plan.tema,
            subtema: plan.subtema,
            tp_snapshot: snapshotTp,
          },
          (isi) =>
            supabase.from("penilaian").update(isi).eq("id", penilaianId),
        );

        if (errUpd) {
          toast("Gagal memperbarui penilaian: " + errUpd.message);
          btnSimpan.disabled = false;
          btnSimpan.textContent = "Simpan Penilaian";
          return;
        }

        const { error: errDel } = await supabase
          .from("penilaian_aspek")
          .delete()
          .eq("penilaian_id", penilaianId);

        if (errDel) {
          toast("Gagal memperbarui detail aspek: " + errDel.message);
          btnSimpan.disabled = false;
          btnSimpan.textContent = "Simpan Penilaian";
          return;
        }
      } else {
        const { data: header, error: err1 } = await simpanHeader(
          {
            anak_id: selectedAnakId,
            guru_id: currentUser.id,
            minggu_mulai: mingguMulai,
            catatan_guru: catatanGuru,
            tema: plan.tema,
            subtema: plan.subtema,
            tp_snapshot: snapshotTp,
          },
          (isi) =>
            supabase.from("penilaian").insert(isi).select("id").single(),
        );

        if (err1) {
          toast("Gagal menyimpan: " + err1.message);
          btnSimpan.disabled = false;
          btnSimpan.textContent = "Simpan Penilaian";
          return;
        }
        penilaianId = header.id;
      }

      const { error: err2 } = await supabase.from("penilaian_aspek").insert(
        state.aspek.map((a) => ({
          penilaian_id: penilaianId,
          aspek_id: a.id,
          nilai: skorDipilih[a.id] ?? 3,
        })),
      );

      if (err2) {
        toast("Gagal menyimpan detail aspek: " + err2.message);
        btnSimpan.disabled = false;
        btnSimpan.textContent = "Simpan Penilaian";
        return;
      }

      toast(
        isUpdate
          ? "Penilaian minggu ini berhasil diperbarui!"
          : "Penilaian mingguan berhasil disimpan!",
      );
      resetSkorDipilih();
      await loadMasterData();
      render();
    });
  }
}

document.addEventListener("click", () => {
  if (calOpen) {
    calOpen = false;
    render();
  }
});

// --- FUNGSI: pasangRealtime ---
function jadwalRenderRealtime() {
  clearTimeout(realtimeRenderTimer);
  realtimeRenderTimer = setTimeout(() => {
    if (currentUser && userRole) render();
  }, 300);
}

function pasangRealtime() {
  if (realtimeChannel) {
    supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (!currentUser || !userRole) return;

  realtimeChannel = supabase
    .channel(`paud-realtime-${currentUser.id}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "laporan" },
      jadwalRenderRealtime,
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "penilaian" },
      jadwalRenderRealtime,
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "absensi" },
      jadwalRenderRealtime,
    )
    .subscribe();
}

// --- FUNGSI: init ---
async function init() {
  app.innerHTML = `<div style="padding:40px;text-align:center;font-weight:800">Memuat PAUD SmartCare...</div>`;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (session?.user) {
    currentUser = session.user;
    await loadProfileAndRole();
    if (!userRole) {
      await supabase.auth.signOut();
      currentUser = null;
      renderLogin("Akun belum memiliki peran. Hubungi admin sekolah.");
      return;
    }
    await loadMasterData();
    if (userRole === "ortu") notifikasiAktif = await statusNotifikasi();
    pasangRealtime();
  }
  render();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    // Service worker gagal didaftarkan (misalnya context tidak aman).
  });
}

init();
