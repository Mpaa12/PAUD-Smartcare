/* PAUD SmartCare — Service Worker untuk Web Push PWA */

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {
      title: "PAUD SmartCare",
      body: event.data ? event.data.text() : "Ada kabar baru dari sekolah.",
    };
  }

  const judul = data.title || "PAUD SmartCare";
  const url = data.url || "/";
  const opsi = {
    body: data.body || "Ada kabar baru dari sekolah.",
    icon: data.icon || "/icon-animasi/icon-laporan.png",
    badge: data.badge || "/favicon.svg",
    tag: data.tag || "paud-smartcare",
    renotify: true,
    data: { url },
  };

  event.waitUntil(self.registration.showNotification(judul, opsi));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const sudahBuka = clients.find((c) => {
        try {
          return new URL(c.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (sudahBuka) {
        sudahBuka.navigate(target);
        return sudahBuka.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
