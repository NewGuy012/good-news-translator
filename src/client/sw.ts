/// <reference lib="webworker" />

const CACHE_PREFIX = "gnt-shell-";
const CACHE_NAME = `${CACHE_PREFIX}v6`;
const NETWORK_FIRST_PATHS = new Set([
  "/ai-worker.js",
  "/pcm-worklet.js",
  "/manifest.webmanifest",
]);
const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (
    url.origin !== sw.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws/")
  ) {
    return;
  }

  const isNavigate = request.mode === "navigate";
  if (isNavigate || NETWORK_FIRST_PATHS.has(url.pathname)) {
    const cacheKey = isNavigate ? "/" : request;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && (isNavigate || response.type === "basic")) {
            const clone = response.clone();
            void caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(cacheKey, clone));
          }
          return response;
        })
        .catch(async () => (await caches.match(cacheKey)) ?? Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const clone = response.clone();
        void caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
      }
      return response;
    }),
  );
});
