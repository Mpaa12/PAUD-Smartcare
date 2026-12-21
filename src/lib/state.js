// State global sementara untuk PAUD SmartCare
export const state = {
  user: null, // Data akun yang sedang login (admin / guru / ortu)
  anakList: [], // Daftar anak yang bisa diakses
  aspekList: [], // Daftar aspek perkembangan
  selectedDate: new Date().toISOString().split("T")[0], // Tanggal aktif (YYYY-MM-DD)
};

// Fungsi bantu menampilkan notifikasi singkat (toast)
export function showToast(message, isError = false) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = isError ? "toast error" : "toast success";
  toast.hidden = false;
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 3000);
}
