import { showToast } from "../lib/state.js";

export function renderLogin(container, onLoginSuccess) {
  container.innerHTML = `
    <div style="min-height: 80vh; display: flex; align-items: center; justify-content: center;">
      <div class="card" style="width: 100%; max-width: 400px;">
        <div style="text-align: center; margin-bottom: 1.5rem;">
          <h1 style="color: var(--primary); font-size: 1.8rem;">PAUD SmartCare</h1>
          <p style="color: var(--muted); font-size: 0.95rem;">Silakan masuk sesuai peran Anda</p>
        </div>

        <form id="loginForm" style="display: flex; flex-direction: column; gap: 1rem;">
          <div>
            <label for="username" style="font-weight: 700; font-size: 0.9rem; display: block; margin-bottom: 0.35rem;">
              Username / Email
            </label>
            <input type="text" id="username" placeholder="Contoh: guru@paud.id" required />
          </div>

          <div>
            <label for="password" style="font-weight: 700; font-size: 0.9rem; display: block; margin-bottom: 0.35rem;">
              Password
            </label>
            <input type="password" id="password" placeholder="Masukkan password" required />
          </div>

          <button type="submit" class="btn btn-primary" style="margin-top: 0.5rem; width: 100%;">
            Masuk
          </button>
        </form>

        <div style="margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--border); font-size: 0.85rem; color: var(--muted);">
          <strong>Akun uji cepat (dummy):</strong><br>
          Admin: <code>admin</code> / <code>123</code><br>
          Guru: <code>guru</code> / <code>123</code><br>
          Ortu: <code>ortu</code> / <code>123</code>
        </div>
      </div>
    </div>
  `;

  const form = document.getElementById("loginForm");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const user = document.getElementById("username").value.trim().toLowerCase();
    const pass = document.getElementById("password").value.trim();

    if (pass !== "123") {
      showToast("Username atau password salah.", true);
      return;
    }

    if (user === "admin" || user === "guru" || user === "ortu") {
      showToast(`Berhasil masuk sebagai ${user.toUpperCase()}!`);
      onLoginSuccess({ username: user, role: user });
    } else {
      showToast("Username atau password salah.", true);
    }
  });
}
