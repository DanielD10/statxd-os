/*
 * StatXD field app: works where there's no signal.
 * The gauge page and the app's files are kept on the phone; readings wait in the phone's
 * storage (IndexedDB) and go out when there's signal, by background sync where the phone
 * has it, or when the page is next open.
 */
const VERSION = "v1";
const SHELL = `field-shell-${VERSION}`;
const FILES = `field-files-${VERSION}`;
const DB = "statxd-field";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("field-") && !k.endsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/field-icon")) {
    event.respondWith(cacheFirst(req));
  } else if (req.mode === "navigate" && /^\/field\/[^/]+\/?$/.test(url.pathname)) {
    event.respondWith(networkFirst(req, url.pathname.replace(/\/$/, "")));
  } else if (/^\/field\/[^/]+\/manifest$/.test(url.pathname)) {
    event.respondWith(networkFirst(req, url.pathname));
  }
});

async function cacheFirst(req) {
  const cache = await caches.open(FILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, key) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    // A redirect means signed out: don't keep the sign-in page as the app.
    if (res.ok && !res.redirected) await cache.put(key, res.clone());
    return res;
  } catch {
    const hit = await cache.match(key);
    if (hit) return hit;
    return new Response(
      "<!doctype html><meta name=viewport content='width=device-width'><title>No signal</title><body style='font:17px system-ui;padding:24px'><h1>No signal</h1><p>Open the field app once where there's signal, and after that it works without it.</p>",
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
}

/* ─────────── the queue ─────────── */

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "client_id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function all(db) {
  return new Promise((resolve, reject) => {
    const r = db.transaction("queue").objectStore("queue").getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function remove(db, ids) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    for (const id of ids) tx.objectStore("queue").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function flush() {
  const db = await openDb();
  const rows = await all(db);
  if (!rows.length) return;
  const bySlug = new Map();
  for (const r of rows) bySlug.set(r.slug, [...(bySlug.get(r.slug) ?? []), r]);
  for (const [slug, list] of bySlug) {
    const res = await fetch("/api/field/sync", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, rows: list }),
    });
    if (!res.ok) throw new Error(`sync ${res.status}`);
    const { results } = await res.json();
    await remove(db, results.map((r) => r.client_id));
    const clients = await self.clients.matchAll({ type: "window" });
    for (const c of clients) c.postMessage({ type: "field-synced", results });
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "field-readings") event.waitUntil(flush());
});
