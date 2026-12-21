// =============================================================================
// PAUD SmartCare — Portal Ekspor/Sinkronisasi RDM (frontend)
// -----------------------------------------------------------------------------
// Modul ini sengaja berdiri sendiri agar bisa dipakai dari main.js atau dipanggil
// langsung dari halaman lain. Semua operasi RDM lewat backend Rust.
// Token RDM tidak pernah dikirim ke browser.
// =============================================================================

import { supabase } from "./supabase.js";
import { state } from "./state.js";
import ExcelJS from "exceljs";

const RDM_BACKEND_URL = (
  import.meta.env.VITE_RDM_BACKEND_URL || "http://localhost:8080"
).replace(/\/$/, "");

// --- FUNGSI: pesanDetailBackend ---
function pesanDetailBackend(detail) {
  if (!detail) return "";
  if (Array.isArray(detail)) {
    return detail[0]?.pesan || detail[0]?.message || "";
  }
  if (typeof detail === "string") return detail;
  if (typeof detail === "object") {
    if (detail.pesan) return detail.pesan;
    if (detail.message) return detail.message;
    if (detail.alasan) return detail.alasan;
    if (detail.respons) return detail.respons;
    if (Array.isArray(detail.issues) && detail.issues.length) {
      return detail.issues[0]?.pesan || detail.issues[0]?.message || "";
    }
  }
  return "";
}

// --- FUNGSI: panggilBackendRdm ---
async function panggilBackendRdm(body) {
  const { data: sesi, error: sesiError } = await supabase.auth.getSession();
  if (sesiError) throw new Error(sesiError.message);

  const token = sesi?.session?.access_token;
  if (!token) throw new Error("Sesi login habis. Silakan login ulang.");

  const respons = await fetch(`${RDM_BACKEND_URL}/rdm-sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  }).catch((err) => {
    throw new Error(
      `Backend RDM tidak bisa dihubungi di ${RDM_BACKEND_URL}. Jalankan backend Rust dulu. (${err.message})`
    );
  });

  let hasil = null;
  try {
    hasil = await respons.json();
  } catch {
    hasil = null;
  }

  if (!respons.ok) {
    const pesan = hasil?.message || `Backend RDM error ${respons.status}`;
    const tambahan = pesanDetailBackend(hasil?.detail);
    throw new Error(tambahan ? `${pesan}: ${tambahan}` : pesan);
  }

  if (hasil && hasil.ok === false) {
    throw new Error(hasil.message || "Gagal memproses di backend RDM.");
  }
  return hasil;
}

// --- KONFIGURASI MAPPING KE TEMPLATE IMPOR RDM ---
export const KOLOM_TEMPLATE_RDM = [
  "SEMESTER",
  "KELAS",
  "NIS",
  "NAMA_SISWA",
  "PERSENTASE_KEHADIRAN",
  "BB",
  "MB",
  "BSH",
  "BSB",
  "PREDIKAT_DOMINAN",
  "JUMLAH_MINGGU",
];

const FIELD_OVERRIDE = [
  { field: "nisn", label: "NIS", type: "text" },
  { field: "nama_siswa", label: "Nama Siswa", type: "text" },
  { field: "persentase_kehadiran", label: "Hadiran (%)", type: "number" },
  { field: "bb", label: "BB", type: "number" },
  { field: "mb", label: "MB", type: "number" },
  { field: "bsh", label: "BSH", type: "number" },
  { field: "bsb", label: "BSB", type: "number" },
  { field: "predikat_dominan", label: "Predikat", type: "select" },
  { field: "jumlah_minggu_tercatat", label: "Minggu", type: "number" },
];

let filter = { semester: semesterDefault(), kelas: "Kelompok A" };
let modeKirim = "file";
let rekapCache = [];
let overrideCache = {};
let issuesCache = [];
let infoCache = "";
let sedangProses = false;

// --- FUNGSI: semesterDefault ---
export function semesterDefault() {
  const now = new Date();
  const y = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  const s = now.getMonth() >= 6 ? "Ganjil" : "Genap";
  return `${y}/${y + 1}-${s}`;
}

// --- FUNGSI: semesterOptions ---
export function semesterOptions() {
  const base = Number(semesterDefault().slice(0, 4));
  const out = [];
  for (let y = base - 2; y <= base + 1; y++) {
    out.push(`${y}/${y + 1}-Ganjil`);
    out.push(`${y}/${y + 1}-Genap`);
  }
  return [...new Set([semesterDefault(), ...out])];
}

// --- FUNGSI: escapeHtml ---
function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// --- FUNGSI: notif ---
function notif(msg, error = false) {
  let el = document.querySelector("#toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  el.style.cssText = [
    "position:fixed",
    "right:20px",
    "bottom:20px",
    "z-index:9999",
    "padding:12px 18px",
    "border-radius:14px",
    "font-weight:800",
    "box-shadow:0 10px 30px rgba(0,0,0,.18)",
    `background:${error ? "#fee2e2" : "#dcfce7"}`,
    `color:${error ? "#991b1b" : "#166534"}`,
  ].join(";");
  clearTimeout(window._rdmToastTimer);
  window._rdmToastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3500);
}

// --- FUNGSI: kelasTersedia ---
function kelasTersedia(userRole, kelasDiampuIds) {
  let kelompok = state.kelompok || [];
  if (userRole === "guru") {
    kelompok = kelompok.filter((k) => kelasDiampuIds.includes(k.id));
  }
  const nama = kelompok.map((k) => k.nama).filter(Boolean);
  return nama.length ? nama : ["Kelompok A", "Kelompok B"];
}

// --- FUNGSI: fetchRekap ---
export async function fetchRekap({ semester, kelas }) {
  const hasil = await panggilBackendRdm({ aksi: "preview", semester, kelas });
  return hasil?.rows || [];
}

// --- FUNGSI: refreshRekap ---
export async function refreshRekap(semester, kelas) {
  return panggilBackendRdm({ aksi: "refresh", semester, kelas });
}

// --- FUNGSI: validasiRekap ---
export function validasiRekap(rows, kelas) {
  const issues = [];
  if (!rows.length) {
    issues.push({ level: "error", pesan: "Belum ada data rekap untuk ditampilkan." });
  }
  if (/^(Kelompok|Kelas)\s+B$/i.test(String(kelas || "")) && rows.length !== 19) {
    issues.push({
      level: "warning",
      pesan: `Jumlah siswa ${kelas} ${rows.length}, seharusnya 19. Periksa lagi sebelum finalisasi.`,
    });
  }
  rows.forEach((r, i) => {
    const baris = i + 1;
    const nama = r.nama_siswa || `baris ${baris}`;
    if (!r.nama_siswa || !String(r.nama_siswa).trim())
      issues.push({ level: "error", pesan: `Baris ${baris}: nama siswa kosong.` });
    if (!r.nisn || !String(r.nisn).trim())
      issues.push({ level: "warning", pesan: `${nama}: NISN kosong.` });
    if (
      r.persentase_kehadiran == null ||
      Number.isNaN(Number(r.persentase_kehadiran))
    )
      issues.push({
        level: "error",
        pesan: `${nama}: persentase kehadiran kosong/tidak valid.`,
      });
    if (!["BB", "MB", "BSH", "BSB"].includes(r.predikat_dominan))
      issues.push({ level: "error", pesan: `${nama}: predikat dominan tidak valid.` });
    const total =
      Number(r.bb || 0) +
      Number(r.mb || 0) +
      Number(r.bsh || 0) +
      Number(r.bsb || 0);
    if (total <= 0)
      issues.push({
        level: "warning",
        pesan: `${nama}: belum ada nilai aspek tercatat di semester ini.`,
      });
  });
  return { issues, adaError: issues.some((x) => x.level === "error") };
}

// --- FUNGSI: rowsFinal ---
function rowsFinal() {
  return rekapCache.map((r) => ({
    ...r,
    ...(overrideCache[String(r.id_siswa)] || {}),
  }));
}

// --- FUNGSI: mapKeTemplateRdm ---
export function mapKeTemplateRdm(row) {
  return {
    SEMESTER: filter.semester,
    KELAS: filter.kelas,
    NIS: row.nisn || "",
    NAMA_SISWA: String(row.nama_siswa || "").trim(),
    PERSENTASE_KEHADIRAN: Number(row.persentase_kehadiran || 0).toFixed(2),
    BB: Number(row.bb || 0),
    MB: Number(row.mb || 0),
    BSH: Number(row.bsh || 0),
    BSB: Number(row.bsb || 0),
    PREDIKAT_DOMINAN: row.predikat_dominan || "BB",
    JUMLAH_MINGGU: Number(row.jumlah_minggu_tercatat || 0),
  };
}

function recordsFinal() {
  return rowsFinal().map(mapKeTemplateRdm);
}

// --- FUNGSI: downloadCsv ---
export function downloadCsv(records, filename = "rdm-rekap.csv") {
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const isi =
    "\uFEFF" +
    KOLOM_TEMPLATE_RDM.join(",") +
    "\n" +
    records.map((r) => KOLOM_TEMPLATE_RDM.map((k) => esc(r[k])).join(",")).join("\n") +
    "\n";
  unduhBlob(new Blob([isi], { type: "text/csv;charset=utf-8" }), filename);
}

// --- FUNGSI: downloadJson ---
export function downloadJson(records, filename = "rdm-rekap.json") {
  const payload = {
    semester: filter.semester,
    kelas: filter.kelas,
    generated_at: new Date().toISOString(),
    records,
  };
  unduhBlob(
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    filename,
  );
}

// --- FUNGSI: downloadXlsx ---
export async function downloadXlsx(records, filename = "rdm-rekap.xlsx") {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Impor RDM", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  ws.addRow(KOLOM_TEMPLATE_RDM);
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E3A8A" },
  };
  records.forEach((r) => ws.addRow(KOLOM_TEMPLATE_RDM.map((k) => r[k])));
  KOLOM_TEMPLATE_RDM.forEach((_, i) => {
    ws.getColumn(i + 1).width = i === 3 ? 30 : 18;
  });
  const buffer = await wb.xlsx.writeBuffer();
  unduhBlob(
    new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
}

// --- FUNGSI: unduhBlob ---
function unduhBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- FUNGSI: simulasiKirim ---
export async function simulasiKirim({ mode, semester, kelas, rows, overrides }) {
  return panggilBackendRdm({
    aksi: "kirim",
    mode,
    semester,
    kelas,
    rows,
    overrides,
  });
}

// --- FUNGSI: renderIssuesHtml ---
function renderIssuesHtml() {
  if (!issuesCache.length) {
    return `<div class="ch mint">Semua validasi lolos. Data siap difinalisasi.</div>`;
  }
  return `
    <div style="display:flex;flex-direction:column;gap:6px">
      ${issuesCache
        .map(
          (x) =>
            `<div class="ch ${x.level === "error" ? "peach" : "lav"}">${x.level === "error" ? "ERROR" : "PERINGATAN"}: ${escapeHtml(x.pesan)}</div>`,
        )
        .join("")}
    </div>
  `;
}

// --- FUNGSI: viewRdmPortal ---
export async function viewRdmPortal({ userRole, kelasDiampuIds = [] }) {
  const kelasList = kelasTersedia(userRole, kelasDiampuIds);
  if (!kelasList.includes(filter.kelas)) filter.kelas = kelasList[0];

  infoCache = "";
  try {
    rekapCache = await fetchRekap(filter);
    issuesCache = validasiRekap(rowsFinal(), filter.kelas).issues;
  } catch (e) {
    rekapCache = [];
    issuesCache = [{ level: "error", pesan: e.message }];
    infoCache =
      "Tabel `rdm_rekap_semester` belum tersedia. Jalankan migrasi SQL dan klik Refresh Agregat.";
  }

  const adaError = issuesCache.some((x) => x.level === "error");
  const finalRows = rowsFinal();

  return `
    <div class="top">
      <div>
        <h2>Portal Ekspor / Sinkronisasi RDM</h2>
        <div class="mu">Rekap semester otomatis dari absensi &amp; penilaian mingguan. Override kolom boleh dilakukan sebelum finalisasi.</div>
      </div>
      <span class="ch mint">Template: CSV / XLSX / JSON</span>
    </div>

    <div class="cd">
      <div class="tb" style="display:flex;gap:10px;flex-wrap:wrap;align-items:end">
        <label style="min-width:190px">Semester
          <input id="rdm-semester" list="rdm-daftar-semester" value="${escapeHtml(filter.semester)}" />
          <datalist id="rdm-daftar-semester">
            ${semesterOptions().map((s) => `<option value="${escapeHtml(s)}"></option>`).join("")}
          </datalist>
        </label>
        <label style="min-width:150px">Kelas
          <select id="rdm-kelas">
            ${kelasList
              .map(
                (k) =>
                  `<option value="${escapeHtml(k)}" ${k === filter.kelas ? "selected" : ""}>${escapeHtml(k)}</option>`,
              )
              .join("")}
          </select>
        </label>
        <label style="min-width:170px">Mode Kirim
          <select id="rdm-mode">
            <option value="file" ${modeKirim === "file" ? "selected" : ""}>Fallback file (CSV/XLSX)</option>
            <option value="api" ${modeKirim === "api" ? "selected" : ""}>API RDM (jika tersedia)</option>
          </select>
        </label>
        <button class="bs" id="rdm-refresh" ${sedangProses ? "disabled" : ""}>Refresh Agregat</button>
        <button class="bs" id="rdm-preview" ${sedangProses ? "disabled" : ""}>Muat Ulang Pratinjau</button>
      </div>
      ${infoCache ? `<p class="nt" style="margin:10px 0 0">${escapeHtml(infoCache)}</p>` : ""}
    </div>

    <div class="cd" id="rdm-issues" style="margin-top:12px">${renderIssuesHtml()}</div>

    <div class="cd sc" style="margin-top:12px">
      <h2 style="margin-top:0;font-size:18px">Pratinjau &amp; Override (${finalRows.length} siswa)</h2>
      <table>
        <thead>
          <tr>
            <th>No</th>
            ${FIELD_OVERRIDE.map((f) => `<th>${f.label}</th>`).join("")}
            <th>Aspek Dominan</th>
          </tr>
        </thead>
        <tbody>
          ${
            finalRows.length
              ? finalRows
                  .map((r, i) => {
                    const id = String(r.id_siswa);
                    const val = (field) =>
                      (overrideCache[id] || {})[field] ?? r[field] ?? "";
                    return `
              <tr>
                <td>${i + 1}</td>
                ${FIELD_OVERRIDE.map((f) => {
                  if (f.type === "select") {
                    return `<td>
                      <select data-override-id="${escapeHtml(id)}" data-override-field="${f.field}">
                        ${["BB", "MB", "BSH", "BSB"]
                          .map(
                            (p) =>
                              `<option value="${p}" ${val(f.field) === p ? "selected" : ""}>${p}</option>`,
                          )
                          .join("")}
                      </select>
                    </td>`;
                  }
                  return `<td>
                    <input type="${f.type}" step="${f.type === "number" ? "0.01" : ""}"
                      style="width:100%;min-width:80px"
                      data-override-id="${escapeHtml(id)}"
                      data-override-field="${f.field}"
                      value="${escapeHtml(val(f.field))}" />
                  </td>`;
                }).join("")}
                <td><span class="ch mint">${escapeHtml(r.predikat_dominan)}</span></td>
              </tr>`;
                  })
                  .join("")
              : `<tr><td colspan="${FIELD_OVERRIDE.length + 2}" class="mu">Belum ada data rekap.</td></tr>`
          }
        </tbody>
      </table>
    </div>

    <div class="cd" style="margin-top:12px">
      <div class="ra" style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="bs" id="rdm-download-csv">Unduh CSV</button>
        <button class="bs" id="rdm-download-json">Unduh JSON</button>
        <button class="bs" id="rdm-download-xlsx">Unduh XLSX</button>
        <button class="bt" id="rdm-kirim" ${adaError ? "disabled" : ""}>Simulasi Kirim ke RDM</button>
      </div>
      <p class="mu" style="margin:10px 0 0">
        Token RDM tidak pernah disimpan di browser. Kirim selalu melalui backend Rust
        <b>/rdm-sync</b> dengan JWT pengguna PAUD SmartCare.
      </p>
    </div>
  `;
}

// --- FUNGSI: bindRdmPortal ---
export function bindRdmPortal(root, { render } = {}) {
  const refresh = async () => {
    sedangProses = true;
    render?.();
    try {
      const res = await refreshRekap(filter.semester, filter.kelas);
      infoCache = `Agregat diperbarui: ${res?.jumlah ?? 0} baris.`;
      notif(infoCache);
    } catch (e) {
      infoCache = "Gagal refresh: " + e.message;
      notif(infoCache, true);
    } finally {
      sedangProses = false;
      render?.();
    }
  };

  const muatUlang = async () => {
    sedangProses = true;
    render?.();
    try {
      rekapCache = await fetchRekap(filter);
      issuesCache = validasiRekap(rowsFinal(), filter.kelas).issues;
      infoCache = `Pratinjau dimuat: ${rekapCache.length} baris.`;
      notif(infoCache);
    } catch (e) {
      infoCache = "Gagal memuat: " + e.message;
      notif(infoCache, true);
    } finally {
      sedangProses = false;
      render?.();
    }
  };

  root.querySelector("#rdm-semester")?.addEventListener("change", (e) => {
    filter.semester = e.target.value || semesterDefault();
    issuesCache = validasiRekap(rowsFinal(), filter.kelas).issues;
    render?.();
  });

  root.querySelector("#rdm-kelas")?.addEventListener("change", (e) => {
    filter.kelas = e.target.value;
    issuesCache = validasiRekap(rowsFinal(), filter.kelas).issues;
    render?.();
  });

  root.querySelector("#rdm-mode")?.addEventListener("change", (e) => {
    modeKirim = e.target.value === "api" ? "api" : "file";
  });

  root.querySelector("#rdm-refresh")?.addEventListener("click", refresh);
  root.querySelector("#rdm-preview")?.addEventListener("click", muatUlang);

  root.querySelectorAll("[data-override-field]").forEach((input) => {
    input.addEventListener("input", () => {
      const id = input.dataset.overrideId;
      const field = input.dataset.overrideField;
      let value = input.value;
      if (input.type === "number") value = value === "" ? null : Number(value);
      overrideCache[id] = { ...(overrideCache[id] || {}), [field]: value };
      issuesCache = validasiRekap(rowsFinal(), filter.kelas).issues;
      const panel = root.querySelector("#rdm-issues");
      if (panel) panel.innerHTML = renderIssuesHtml();
      const kirim = root.querySelector("#rdm-kirim");
      if (kirim) kirim.disabled = issuesCache.some((x) => x.level === "error");
    });
  });

  const namaFile = (ext) =>
    `rdm-${filter.semester}-${filter.kelas.replace(/\s+/g, "-")}.${ext}`;

  root.querySelector("#rdm-download-csv")?.addEventListener("click", () => {
    downloadCsv(recordsFinal(), namaFile("csv"));
    notif("CSV template RDM berhasil diunduh.");
  });
  root.querySelector("#rdm-download-json")?.addEventListener("click", () => {
    downloadJson(recordsFinal(), namaFile("json"));
    notif("JSON payload berhasil diunduh.");
  });
  root.querySelector("#rdm-download-xlsx")?.addEventListener("click", async () => {
    try {
      await downloadXlsx(recordsFinal(), namaFile("xlsx"));
      notif("XLSX template RDM berhasil diunduh.");
    } catch (e) {
      notif("Gagal membuat XLSX: " + e.message, true);
    }
  });

  root.querySelector("#rdm-kirim")?.addEventListener("click", async () => {
    const peringatan = issuesCache.filter((x) => x.level === "warning");
    if (
      peringatan.length &&
      !confirm(
        "Masih ada peringatan:\n" +
          peringatan.map((x) => "- " + x.pesan).join("\n") +
          "\n\nLanjutkan simulasi kirim?",
      )
    )
      return;

    sedangProses = true;
    render?.();
    try {
      const res = await simulasiKirim({
        mode: modeKirim,
        semester: filter.semester,
        kelas: filter.kelas,
        rows: rowsFinal(),
        overrides: overrideCache,
      });
      infoCache =
        modeKirim === "api"
          ? `Simulasi API sukses: ${res.jumlah} siswa terkirim.`
          : `File CSV siap: ${res.file || "rdm.csv"} (${res.jumlah} siswa).`;
      if (res.url) {
        const a = document.createElement("a");
        a.href = res.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = "Unduh file hasil simulasi";
        a.className = "bs";
        setTimeout(() => {
          const box = document.querySelector("#rdm-issues");
          box?.appendChild(document.createElement("br"));
          box?.appendChild(a);
        }, 50);
      }
      notif(infoCache);
    } catch (e) {
      infoCache = "Simulasi kirim gagal: " + e.message;
      notif(infoCache, true);
    } finally {
      sedangProses = false;
      render?.();
    }
  });
}
