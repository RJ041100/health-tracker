// Service worker: makes the tracker installable and usable offline.
// Strategy: network-first for every same-origin GET (so plan/menu/code updates show up
// as soon as you're online), falling back to the cached copy when offline.
// Cross-origin requests (GitHub sync API) are never touched.
const CACHE = "health-tracker-v2";
const SHELL = [
  "./", "index.html", "css/styles.css", "manifest.webmanifest", "icon.svg",
  "js/app.js", "js/plan.js", "js/store.js", "js/sync.js", "js/charts.js",
  "data/plan.json", "data/menus/index.json", "data/menus/_TEMPLATE.json",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // Pre-cache every month listed in the menu index too.
    try {
      const idx = await (await fetch("data/menus/index.json", { cache: "no-cache" })).json();
      await cache.addAll(idx.menus.map((m) => `data/menus/${m.file}`));
    } catch { /* offline during install: menus get cached on first use */ }
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Navigations must be fetched as-is: re-wrapping a navigate request throws, and passing it
      // through lets any login redirect (e.g. if hosted behind Cloudflare Access) reach the browser.
      const res = req.mode === "navigate" ? await fetch(req) : await fetch(req, { cache: "no-cache" });
      if (res.ok && res.type === "basic") cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === "navigate") return (await cache.match("index.html")) || Response.error();
      return Response.error();
    }
  })());
});
