/* Khusela service worker.
 * Network first: when online you always get the newest app; the cache is only
 * used when there is no signal. Personal data (My Journey / File) is never cached.
 */
const VERSION = "khusela-v6";
const SHELL = ["./", "index.html", "app.css?v=6", "app.js?v=6", "i18n.js?v=6", "learn.json", "manifest.webmanifest", "icon.svg"];
const PUBLIC_API = ["/api/config", "/api/resources", "/api/availability"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const isPublicApi = PUBLIC_API.includes(url.pathname);
  if (!isPublicApi && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/staff/"))) return; // private: never cache
  e.respondWith(fetch(e.request, { cache: "no-store" }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match("index.html"))));
});
