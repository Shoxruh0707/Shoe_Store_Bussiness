const CACHE_NAME = "ombor-web-shell-v1";
const TINYASR_ASSETS = [
  "/tinyasr/worker.js",
  "/tinyasr/resample-worklet.js",
  "/tinyasr/tinyasr.wasm",
  "/tinyasr/silero_vad.onnx.gz",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const response = await fetch("/", { cache: "reload" });
    if (!response.ok) throw new Error("Ombor sahifasini cache qilib bo‘lmadi.");
    await cache.put("/", response.clone());
    const html = await response.text();

    const bundle = html.match(/src=["']([^"']+\/_expo\/static\/js\/web\/[^"']+\.js)["']/)?.[1];
    if (bundle) await cache.add(bundle);
    await Promise.all(TINYASR_ASSETS.map((asset) => cache.add(asset)));
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith("ombor-web-shell-") && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/uploads/")) return;
  if (url.pathname === "/tinyasr/uz.tzf.gz") return; // The dictation worker stores this large model in its own cache.

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.match("/")) || Response.error()));
    return;
  }

  if (url.pathname.startsWith("/tinyasr/") || url.pathname.startsWith("/_expo/") || url.pathname.startsWith("/assets/")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })());
  }
});
