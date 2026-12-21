// =============================================================================
// PAUD SmartCare — Edge Function: rdm-sync
// -----------------------------------------------------------------------------
// Tugas:
// 1. Verifikasi JWT pengguna (admin/guru) — token RDM TIDAK pernah dikirim ke browser.
// 2. Refresh agregat via RPC `rdm_refresh_rekap`.
// 3. Kirim ke RDM via API (mode=api) ATAU membuat file CSV & signed URL (mode=file).
// 4. Simpan log pengiriman di `rdm_sync_log`.
//
// Deploy:
//   supabase secrets set RDM_API_URL=https://rdm.example.id/api/import
//   supabase secrets set RDM_API_TOKEN=token-rahasia-rdm
//   supabase functions deploy rdm-sync
// =============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RDM_API_URL = Deno.env.get("RDM_API_URL") || "";
const RDM_API_TOKEN = Deno.env.get("RDM_API_TOKEN") || "";
const BUCKET = "rdm-exports";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

type RdmRow = {
  id_siswa: string;
  nama_siswa: string;
  nisn?: string | null;
  persentase_kehadiran: number | string;
  bb?: number;
  mb?: number;
  bsh?: number;
  bsb?: number;
  predikat_dominan: "BB" | "MB" | "BSH" | "BSB";
  jumlah_minggu_tercatat?: number;
};

type Payload = {
  aksi: "refresh" | "preview" | "kirim";
  semester: string;
  kelas: string;
  mode?: "api" | "file";
  rows?: RdmRow[];
  overrides?: Record<string, Partial<RdmRow>>;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

function gagal(message: string, status = 400, detail?: unknown) {
  return json({ ok: false, message, detail: detail ?? null }, status);
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const KOLOM_TEMPLATE = [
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
] as const;

function keTemplateRdm(row: RdmRow, semester: string, kelas: string) {
  return {
    SEMESTER: semester,
    KELAS: kelas,
    NIS: row.nisn || "",
    NAMA_SISWA: (row.nama_siswa || "").trim(),
    PERSENTASE_KEHADIRAN: Number(row.persentase_kehadiran || 0).toFixed(2),
    BB: Number(row.bb || 0),
    MB: Number(row.mb || 0),
    BSH: Number(row.bsh || 0),
    BSB: Number(row.bsb || 0),
    PREDIKAT_DOMINAN: row.predikat_dominan || "BB",
    JUMLAH_MINGGU: Number(row.jumlah_minggu_tercatat || 0),
  };
}

function buildCsv(records: Record<string, unknown>[]): string {
  const header = KOLOM_TEMPLATE.join(",");
  const body = records
    .map((r) => KOLOM_TEMPLATE.map((k) => csvEscape(r[k])).join(","))
    .join("\n");
  return `\uFEFF${header}\n${body}\n`;
}

function validasi(rows: RdmRow[], kelas: string) {
  const issues: { level: "error" | "warning"; pesan: string }[] = [];

  if (!rows.length) {
    issues.push({ level: "error", pesan: "Tidak ada baris rekap untuk dikirim." });
  }
  if (/^(Kelompok|Kelas)\s+B$/i.test(String(kelas || "")) && rows.length !== 19) {
    issues.push({
      level: "warning",
      pesan: `Jumlah siswa ${kelas} ${rows.length}, seharusnya 19. Lanjutkan hanya jika data memang berbeda.`,
    });
  }
  rows.forEach((r, i) => {
    const baris = i + 1;
    if (!r.nama_siswa || !String(r.nama_siswa).trim())
      issues.push({ level: "error", pesan: `Baris ${baris}: nama siswa kosong.` });
    if (!r.nisn || !String(r.nisn).trim())
      issues.push({ level: "warning", pesan: `Baris ${baris} (${r.nama_siswa}): NISN kosong.` });
    if (r.persentase_kehadiran == null || Number.isNaN(Number(r.persentase_kehadiran)))
      issues.push({ level: "error", pesan: `Baris ${baris}: persentase kehadiran kosong/tidak valid.` });
    if (!["BB", "MB", "BSH", "BSB"].includes(r.predikat_dominan))
      issues.push({ level: "error", pesan: `Baris ${baris}: predikat dominan tidak valid.` });
  });

  return {
    issues,
    adaError: issues.some((x) => x.level === "error"),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  try {
    // ------------------------------------------------------------------
    // 1. Autentikasi & otorisasi
    // ------------------------------------------------------------------
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return gagal("Authorization bearer token wajib.", 401);

    const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const {
      data: { user },
      error: errUser,
    } = await authClient.auth.getUser(token);
    if (errUser || !user) return gagal("Sesi tidak valid.", 401);

    const [{ data: admin }, { data: guru }] = await Promise.all([
      authClient.from("admin").select("id").eq("user_id", user.id).maybeSingle(),
      authClient.from("guru").select("id").eq("user_id", user.id).maybeSingle(),
    ]);
    if (!admin && !guru) return gagal("Akses hanya untuk admin/guru.", 403);

    // Service role hanya dipakai di server.
    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    const body = (await req.json()) as Payload;
    if (!body?.aksi) return gagal("Field `aksi` wajib diisi.");
    if (!body?.semester) return gagal("Field `semester` wajib diisi.");

    // ------------------------------------------------------------------
    // 2. Refresh / preview agregat
    // ------------------------------------------------------------------
    let rows = body.rows || [];
    if (body.aksi === "refresh" || body.aksi === "preview") {
      if (body.aksi === "refresh") {
        const { error: errRpc } = await db.rpc("rdm_refresh_rekap", {
          p_semester: body.semester,
        });
        if (errRpc) return gagal("Gagal refresh agregat: " + errRpc.message, 500);
      }
      const query = db
        .from("rdm_rekap_semester")
        .select("*")
        .eq("semester", body.semester)
        .order("kelas", { ascending: true })
        .order("nama_siswa", { ascending: true });
      if (body.kelas) query.eq("kelas", body.kelas);
      const { data, error } = await query;
      if (error) return gagal("Gagal ambil rekap: " + error.message, 500);
      rows = (data || []) as RdmRow[];
      return json({ ok: true, aksi: body.aksi, jumlah: rows.length, rows });
    }

    if (body.aksi !== "kirim") return gagal("Aksi tidak dikenal.", 400);
    if (!body.kelas) return gagal("Field `kelas` wajib untuk kirim.");

    const overrides = body.overrides || {};
    const finalRows = rows.map((r) => ({
      ...r,
      ...(overrides[String(r.id_siswa)] || {}),
    }));
    const cek = validasi(finalRows, body.kelas);
    if (cek.adaError) {
      await db.from("rdm_sync_log").insert({
        semester: body.semester,
        kelas: body.kelas,
        mode: body.mode || "file",
        status: "gagal",
        jumlah_siswa: finalRows.length,
        dibuat_oleh: user.id,
        detail: { issues: cek.issues },
      });
      return gagal("Validasi gagal, lanjutkan di portal untuk perbaikan.", 422, cek.issues);
    }

    const records = finalRows.map((r) =>
      keTemplateRdm(r, body.semester, body.kelas),
    );
    const mode = body.mode === "api" ? "api" : "file";

    // ------------------------------------------------------------------
    // 3a. Kirim via API RDM (token disimpan sebagai secret)
    // ------------------------------------------------------------------
    if (mode === "api") {
      if (!RDM_API_URL || !RDM_API_TOKEN) {
        await db.from("rdm_sync_log").insert({
          semester: body.semester,
          kelas: body.kelas,
          mode,
          status: "gagal",
          jumlah_siswa: records.length,
          dibuat_oleh: user.id,
          detail: { alasan: "RDM_API_URL / RDM_API_TOKEN belum diset" },
        });
        return gagal("Kredensial RDM belum dikonfigurasi di server.", 503);
      }

      const rdmRes = await fetch(RDM_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${RDM_API_TOKEN}`,
        },
        body: JSON.stringify({
          semester: body.semester,
          kelas: body.kelas,
          records,
        }),
      });

      const rdmText = await rdmRes.text();
      if (!rdmRes.ok) {
        await db.from("rdm_sync_log").insert({
          semester: body.semester,
          kelas: body.kelas,
          mode,
          status: "gagal",
          jumlah_siswa: records.length,
          dibuat_oleh: user.id,
          detail: { http_status: rdmRes.status, respons: rdmText.slice(0, 1000) },
        });
        return gagal("RDM menolak payload.", 502, {
          status: rdmRes.status,
          respons: rdmText.slice(0, 500),
        });
      }

      await db.from("rdm_sync_log").insert({
        semester: body.semester,
        kelas: body.kelas,
        mode,
        status: "berhasil",
        jumlah_siswa: records.length,
        dibuat_oleh: user.id,
        detail: { http_status: rdmRes.status, warnings: cek.issues },
      });
      return json({
        ok: true,
        mode,
        jumlah: records.length,
        warnings: cek.issues,
        respons_rdm: rdmText.slice(0, 500),
      });
    }

    // ------------------------------------------------------------------
    // 3b. Fallback: hasilkan CSV + signed URL untuk di-upload manual
    // ------------------------------------------------------------------
    const csv = buildCsv(records);
    const namaFile = `rdm-${body.semester}-${body.kelas.replace(/\s+/g, "-")}-${Date.now()}.csv`;
    const path = `${body.semester}/${namaFile}`;
    const { error: errUpload } = await db.storage
      .from(BUCKET)
      .upload(path, csv, { contentType: "text/csv; charset=utf-8", upsert: false });
    if (errUpload) return gagal("Gagal simpan CSV: " + errUpload.message, 500);

    const { data: signed, error: errUrl } = await db.storage
      .from(BUCKET)
      .createSignedUrl(path, 60 * 60);
    if (errUrl) return gagal("Gagal buat URL unduh: " + errUrl.message, 500);

    await db.from("rdm_sync_log").insert({
      semester: body.semester,
      kelas: body.kelas,
      mode,
      status: "berhasil",
      jumlah_siswa: records.length,
      dibuat_oleh: user.id,
      detail: { path, warnings: cek.issues },
    });

    return json({
      ok: true,
      mode,
      jumlah: records.length,
      warnings: cek.issues,
      file: namaFile,
      url: signed.signedUrl,
      expired_in: 3600,
    });
  } catch (err) {
    return gagal("Kesalahan server: " + (err as Error).message, 500);
  }
});
