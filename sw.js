"use strict";
const scope = self.registration.scope;
const cachePrefix = "stillmatch|" + scope + "|";
const cacheName = cachePrefix + "v3";
const entry = new URL("index.html", scope).href;
const files = [
  "index.html", "manifest.webmanifest", "assets/style.css", "assets/install.js",
  "assets/grade.js", "assets/region-ai.mjs", "assets/basic.js", "assets/lightroom.js", "assets/app.js",
  "assets/icon-192.png", "assets/icon-512.png"
].map(path => new URL(path, scope).href);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  url.search = "";
  const key = url.href === scope ? entry : url.href;
  if (!files.includes(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    let response;
    try {
      response = await fetch(request);
    } catch (error) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
    if (response.ok) await cache.put(key, response.clone());
    return response;
  })());
});
