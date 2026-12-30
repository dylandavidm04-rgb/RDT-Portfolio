"use strict";

const CACHE_NAME = "rdt-app-shell-v15";
const APP_SHELL = [
  "/",
  "/index.html",
  "/assets/css/tokens.css",
  "/assets/css/layout.css",
  "/assets/css/coordinator.css",
  "/assets/css/admin.css",
  "/assets/js/domain-catalog.js",
  "/assets/js/domain-lots.js",
  "/assets/js/data.js",
  "/assets/js/offline-store.js",
  "/assets/js/voice-parser.js",
  "/assets/js/utils.js",
  "/assets/js/labor-search.js",
  "/assets/js/combobox.js",
  "/assets/js/state.js",
  "/assets/js/api-client.js",
  "/assets/js/voice-controller.js",
  "/assets/js/report-controller.js",
  "/assets/js/main.js",
  "/assets/js/views/home.js",
  "/assets/js/views/prereparto.js",
  "/assets/js/views/reparto.js",
  "/assets/js/views/cierre.js",
  "/assets/js/views/history.js",
  "/assets/js/views/payroll.js",
  "/assets/js/views/admin-charts.js",
  "/assets/js/views/admin-dashboard.js",
  "/assets/js/views/admin-crud.js",
  "/assets/js/views/admin/shared.js",
  "/assets/js/views/admin/farm-admins.js",
  "/assets/js/views/admin/coordinators.js",
  "/assets/js/views/admin/workers.js",
  "/assets/js/views/admin/labors.js",
  "/assets/js/views/admin/farms.js",
  "/assets/js/views/admin/almacenistas.js",
  "/assets/img/logo-agrotes.avif",
  "/assets/img/logo-agrogaira.webp",
  "/assets/img/images-agrogaira.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => key.startsWith("rdt-app-shell-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET"
    || url.origin !== self.location.origin
    || url.pathname.startsWith("/api/")
    || url.pathname === "/service-worker.js"
  ) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === "basic") {
          const responseClone = networkResponse.clone();
          event.waitUntil(
            caches.open(CACHE_NAME)
              .then((cache) => cache.put(request, responseClone))
              .catch(() => {})
          );
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === "navigate") {
          return (await caches.match("/")) || (await caches.match("/index.html"));
        }
        return new Response("Sin conexión.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      })
  );
});
