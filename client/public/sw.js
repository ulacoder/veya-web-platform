// Keeps the page itself on this device, so VEYA opens without internet. Patient data and /api answers are never cached.
const CACHE = "veya-app-1";
const isFile = (url) => url.origin === self.location.origin && /^\/(assets|brand)\//.test(url.pathname);

async function keep(request, response) {
  // A missing file is answered with the start page; storing that as a script would break the app.
  const html = (response.headers.get("content-type") || "").includes("text/html");
  if (response.ok && (request.mode === "navigate" || !html)) await (await caches.open(CACHE)).put(request.mode === "navigate" ? "/" : request, response.clone());
  return response;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// The page sends the list of files it has loaded: they were fetched before this worker started.
self.addEventListener("message", (event) => {
  if (!Array.isArray(event.data)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const files = event.data.filter((file) => isFile(new URL(file)));
    await Promise.allSettled(["/", ...files].map(async (file) => {
      if (file !== "/" && (await cache.match(file))) return;
      const response = await fetch(file, { cache: file === "/" ? "no-cache" : "default" });
      if (response.ok && (file === "/" || !(response.headers.get("content-type") || "").includes("text/html"))) await cache.put(file, response);
    }));
    const current = new Set(files);
    for (const request of await cache.keys()) if (isFile(new URL(request.url)) && !current.has(request.url)) await cache.delete(request); // files of older versions
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET") return;
  if (request.mode === "navigate" && url.origin === self.location.origin && !url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(request).then((response) => keep(request, response)).catch(async () => (await caches.match("/")) || Response.error())); // newest version first
  } else if (isFile(url)) {
    event.respondWith(caches.match(request).then((saved) => saved || fetch(request).then((response) => keep(request, response)))); // file names change with every version
  }
});
