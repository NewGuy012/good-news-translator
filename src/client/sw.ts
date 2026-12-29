/// <reference lib="webworker" />

const CACHE_PREFIX = "gnt-shell-";
const CACHE_NAME = __SW_CACHE_NAME__;
const HASHED_ASSET_PATTERN = /^\/assets\/[a-z0-9._-]+-[a-z0-9]+\.(?:js|css)$/i;
const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icon.svg",
  ...__SW_SHELL_ASSETS__,
];

const sw = self as unknown as ServiceWorkerGlobalScope;

function isCacheableStaticResponse(response: Response): boolean {
  if (!response.ok || response.type !== "basic") return false;
  const contentType = response.headers.get("content-type") ?? "";
  return !contentType.includes("text/html");
}

function matchShell(request: RequestInfo | URL): Promise<Response | undefined> {
  return caches.match(request, { cacheName: CACHE_NAME });
}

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

function cachePut(
  event: FetchEvent,
  key: RequestInfo | URL,
  response: Response,
): void {
  const clone = response.clone();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.put(key, clone))
      .catch(() => {}),
  );
}

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (
    url.origin !== sw.location.origin ||
    url.pathname === "/sw.js" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws/")
  ) {
    return;
  }

  const isNavigate = request.mode === "navigate";
  if (isNavigate) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (
            response.ok &&
            response.headers.get("content-type")?.includes("text/html")
          ) {
            cachePut(event, "/", response);
          }
          return response;
        })
        .catch(async () => (await matchShell("/")) ?? Response.error()),
    );
    return;
  }

  if (HASHED_ASSET_PATTERN.test(url.pathname)) {
    event.respondWith(
      matchShell(request).then(async (cached) => {
        if (cached) return cached;
        const response = await fetch(request);
        if (isCacheableStaticResponse(response)) {
          cachePut(event, request, response);
        }
        return response;
      }),
    );
    return;
  }

  // Unhashed assets: network-first for dev bundles, stale-while-revalidate for static icons/manifest.
  if (url.pathname.endsWith(".js") || url.pathname.endsWith(".css")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheableStaticResponse(response)) {
            cachePut(event, request, response);
          }
          return response;
        })
        .catch(async () => (await matchShell(request)) ?? Response.error()),
    );
    return;
  }

  event.respondWith(
    matchShell(request).then((cached) => {
      const revalidate = fetch(request)
        .then((response) => {
          if (isCacheableStaticResponse(response)) {
            cachePut(event, request, response);
          }
          return response;
        })
        .catch(() => cached ?? Response.error());
      if (cached) {
        event.waitUntil(revalidate);
        return cached;
      }
      return revalidate;
    }),
  );
});
