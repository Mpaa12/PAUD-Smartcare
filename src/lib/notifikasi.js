// PAUD SmartCare — Web Push PWA: subscription orang tua & kirim notifikasi laporan.
// Kunci privat VAPID tidak pernah dipakai di sini; hanya public key dari env.

import { supabase } from "./supabase.js";

const BACKEND_URL = String(
  import.meta.env.VITE_RDM_BACKEND_URL || "http://localhost:8080",
).replace(/\/$/, "");
const VAPID_PUBLIC_KEY = String(import.meta.env.VITE_VAPID_PUBLIC_KEY || "");

async function ambilToken() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token || null;
}

export function notifikasiDidukung() {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

export async function statusNotifikasi() {
  if (!notifikasiDidukung()) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return Boolean(sub);
  } catch {
    return false;
  }
}

export async function aktifkanNotifikasi() {
  if (!notifikasiDidukung()) {
    throw new Error("Browser ini belum mendukung notifikasi HP (Web Push).");
  }
  if (!VAPID_PUBLIC_KEY) {
    throw new Error("VITE_VAPID_PUBLIC_KEY belum diisi di .env frontend.");
  }

  const izin =
    Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
  if (izin !== "granted") {
    throw new Error("Izin notifikasi ditolak. Aktifkan dari pengaturan browser.");
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  }

  const json = sub.toJSON();
  const { data } = await supabase.auth.getSession();
  const user = data?.session?.user;
  if (!user) throw new Error("Sesi habis. Silakan login ulang.");

  const { error } = await supabase.from("notifikasi_subscription").upsert(
    {
      profile_id: user.id,
      endpoint: json.endpoint,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
    },
    { onConflict: "endpoint" },
  );
  if (error) throw new Error(error.message);

  return true;
}

export async function nonaktifkanNotifikasi() {
  if (!notifikasiDidukung()) return false;

  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();

  const { data } = await supabase.auth.getSession();
  if (data?.session?.user) {
    await supabase
      .from("notifikasi_subscription")
      .delete()
      .eq("profile_id", data.session.user.id);
  }
  return false;
}

export async function kirimNotifikasiLaporan(payload) {
  const token = await ambilToken();
  if (!token) return { ok: false, message: "Sesi login tidak ditemukan." };

  try {
    const resp = await fetch(`${BACKEND_URL}/notifikasi-laporan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        message: data.message || `Gagal mengirim notifikasi (HTTP ${resp.status}).`,
        detail: data,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      message: err?.message || "Backend notifikasi tidak dapat dihubungi.",
    };
  }
}
