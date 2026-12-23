self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Pass-through fetch handler keeps /api and /ws uncached while enabling PWA installability.
self.addEventListener("fetch", () => {});
