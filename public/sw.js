// SwarType Service Worker
// 1. Ensures COOP/COEP/CORP isolation headers for multi-threaded WASM on static hosts
// 2. Caches app shell & on-device speech binaries for 100% offline boot
// (Model weights live in swartype-models-v1 managed by js/model-cache.js)

const SHELL_CACHE = "swartype-shell-v10";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/css/styles.css",
  "/js/app.js",
  "/js/voice-engine.js",
  "/js/model-cache.js",
  "/js/cleanup.js",
  "/js/store.js",
  "/js/billing.js",
  "/vendor/tinyasr/runtime.json",
  "/assets/swartype-logo.jpg",
  "/tinyasr/web/tinyasr.wasm",
  "/tinyasr/web/tinyasr-relaxed.wasm",
];

function withIsolation(res) {
  if (!res || res.status === 0 || res.type === "opaque") return res;
  const h = new Headers(res.headers);
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: h,
  });
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled(SHELL_ASSETS.map((url) => cache.add(url)))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("swartype-shell-") && k !== SHELL_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;

  const url = new URL(req.url);
  // Let model-cache.js handle model files directly via swartype-models-v1
  if (url.pathname.startsWith("/tinyasr/models/") || url.pathname.startsWith("/__swartype_model_cache__/")) {
    return;
  }

  // Same-origin shell & WASM: cache-first for WASM, network-first with offline fallback for app files
  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith(".wasm")) {
      event.respondWith(
        caches.open(SHELL_CACHE).then(async (cache) => {
          const hit = await cache.match(req);
          if (hit) return withIsolation(hit);
          const fresh = await fetch(req);
          if (fresh.ok) cache.put(req, fresh.clone());
          return withIsolation(fresh);
        })
      );
      return;
    }

    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !url.pathname.startsWith("/api/")) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return withIsolation(res);
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return withIsolation(cached);
          if (req.mode === "navigate") {
            const home = await caches.match("/index.html");
            if (home) return withIsolation(home);
          }
          return new Response("Offline", { status: 503 });
        })
    );
  }
});
