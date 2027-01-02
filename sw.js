// Keeps the last page on the phone, still locked, so it opens at once and also without a signal.
const STORE = "stock-intel-pro", PATIENCE = 4000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(clients.claim()));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method === "GET" && url.origin === location.origin) e.respondWith(url.searchParams.has("v") ? versioned(e.request, url) : latest(e));
});

// The address changes with the content, so a saved copy is always right
async function versioned(request, url) {
  const store = await caches.open(STORE), have = request.cache === "reload" ? null : await store.match(request.url);
  if (have) return have;
  const answer = await fetch(request);
  if (answer.ok) {
    await store.put(request.url, answer.clone());
    for (const old of await store.keys()) if (new URL(old.url).pathname === url.pathname && old.url !== request.url) await store.delete(old);
  }
  return answer;
}

// The newest if it comes soon, otherwise the saved copy
async function latest(e) {
  const store = await caches.open(STORE), address = e.request.url.split("#")[0];
  const fresh = fetch(address, {cache: "no-cache"}).then(async answer => {
    if (answer.ok) await store.put(address, answer.clone());
    return answer;
  });
  e.waitUntil(fresh.catch(() => {}));
  const have = await store.match(address);
  if (!have) return fresh;
  return Promise.race([fresh.catch(() => have), new Promise(done => setTimeout(done, PATIENCE, have))]);
}
