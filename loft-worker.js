"use strict";

const CACHE = "loft-day-v1";
const HOME = "/loft-day";
const pages = new Set([HOME, "/loft-day.html"]);
const basics = new Set([
  "/manifest.v2.webmanifest", "/art/espresso-apple-touch-icon.png",
  "/art/espresso-icon-192.png", "/art/espresso-icon-512.png",
  "/art/cinema-identity.jpg", "/art/cinema-mania.jpg", "/art/cinema-water.jpg",
  "/art/prince-stone.svg", "/art/msg-selfie.jpg", "/art/rsvp-savanna.webp",
  "/art/rsvp-edmonton-skyline.svg", "/art/rsvp-prague-skyline.svg"
]);
const scripts = ["loft-day.en.js", "loft-day.cs.js", "code-snippets/manifest.js"];
const song = /^\/art\/(tumbala|i-need-you|cizesutokone|strange-and-beautiful-things)\.(opus|mp3)$/;

async function verifiedScript(cache, path, hash, signal) {
  if (await cache.match(path)) return;
  const response = await fetch(path, { cache: "no-cache", signal });
  const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  const actual = Array.from(new Uint8Array(digest, 0, 6), b => b.toString(16).padStart(2, "0")).join("");
  if (response.status !== 200 || actual !== hash) throw new Error("Incomplete Loft Day script");
  await cache.put(path, response);
}

async function navigation(request, installing = false) {
  const cache = await caches.open(CACHE);
  const previous = await cache.match(HOME);
  if (previous && !installing && !new URL(request.url).searchParams.has("fresh")) return previous;
  const controller = new AbortController();
  const timer = previous && setTimeout(() => controller.abort(), 8000);
  let response;
  try {
    response = await fetch(request, { cache: "no-cache", signal: controller.signal });
    if (response.status !== 200 || response.redirected) throw new Error("Loft Day unavailable");
    const html = await response.clone().text();
    if (!html.trimEnd().endsWith("</html>")) throw new Error("Incomplete Loft Day page");
    const refs = [...html.matchAll(/<script src="([^"]+)\?v=((?:dict|transport)-([a-f0-9]{12}))"><\/script>/g)];
    if (refs.length !== scripts.length || refs.some((ref, i) => ref[1] !== scripts[i])) {
      throw new Error("Unknown Loft Day scripts");
    }
    await Promise.all(refs.map(([, file, version, hash]) =>
      verifiedScript(cache, "/" + file + "?v=" + version, hash, controller.signal)));
    // Publish HTML last. Old pages still reference their own immutable script URLs.
    await cache.put(HOME, response.clone());
    return response;
  } catch (error) {
    if (previous) return previous;
    if (response && !installing) return response;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("install", event => {
  event.waitUntil(Promise.all([
    navigation(HOME, true),
    caches.open(CACHE).then(cache => cache.addAll([...basics]))
  ]));
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

async function asset(request) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.status === 200 || response.type === "opaque") {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

// Media elements usually start with a range request. Store one complete track for seeking.
async function track(request) {
  const range = request.headers.get("Range");
  if (!range) return asset(request);
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!match) return fetch(request);
  const response = await asset(new Request(request.url));
  if (response.status !== 200) return response;
  const blob = await response.blob();
  const start = Number(match[1]), end = Math.min(Number(match[2] || blob.size - 1), blob.size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + blob.size } });
  return new Response(blob.slice(start, end + 1, blob.type), { status: 206, headers: {
    "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1),
    "Content-Range": "bytes " + start + "-" + end + "/" + blob.size
  } });
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    if ((url.origin === "https://fonts.googleapis.com" && request.destination === "style") ||
        (url.origin === "https://fonts.gstatic.com" && request.destination === "font")) {
      event.respondWith(asset(request));
    }
    return;
  }
  if (request.mode === "navigate" && pages.has(url.pathname)) {
    event.respondWith(navigation(request));
  } else if (scripts.includes(url.pathname.slice(1))) {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(request) || fetch(request)));
  } else if (basics.has(url.pathname) && !url.search) {
    event.respondWith(asset(request));
  } else if (song.test(url.pathname) && !url.search) {
    event.respondWith(track(request));
  }
});
