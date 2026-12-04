const CACHE_PREFIX = `paper-dag:${self.registration.scope}:`;
const CACHE_NAME = CACHE_PREFIX + new URL(self.location.href).searchParams.get("build");

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./demo.json",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

async function cacheViewer() {
  const response = await fetch("./build-manifest.json", { cache: "reload" });
  if (!response.ok) throw new Error("Could not load the viewer build manifest");
  const manifest = await response.json();
  const urls = new Set(PRECACHE_URLS);
  for (const { file, css = [], assets = [] } of Object.values(manifest)) {
    for (const path of [file, ...css, ...assets]) urls.add(path);
  }
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(Array.from(urls, url => new Request(url, { cache: "reload" })));
  await self.skipWaiting();
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheViewer());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(self.registration.scope)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME)
              .then((cache) => cache.put("./index.html", copy))
              .catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match("./index.html")) || (await cache.match("./"));
        })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return cache.match(request, { ignoreSearch: true, ignoreVary: true });
      })
  );
});
