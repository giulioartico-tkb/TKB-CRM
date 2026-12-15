// task · service worker: tiene in memoria i file dell'app, le librerie e le mappe già viste,
// così l'app si apre subito (anche senza rete) e consuma meno dati.
// I dati del gestionale (Supabase), la ricerca indirizzi e Google non passano mai di qui.
const V = 'task-2026-12-15';
const APP = 'task-app-' + V, LIB = 'task-lib-v1', TILES = 'task-mappe-v1';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/favicon.png', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/task-logo.svg', '/task-logo-bosco.svg'];
const MAX_TILES = 1500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('task-app-') && k !== APP).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// prima la rete (per avere sempre l'ultima versione), poi la copia se la rete non risponde
async function primaRete(req, cache) {
  const c = await caches.open(cache);
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(req, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') { const home = await c.match('/index.html'); if (home) return home; }
    throw err;
  }
}
// prima la copia, poi la rete (file che non cambiano: librerie con versione, caratteri)
async function primaCopia(req, cache) {
  const c = await caches.open(cache);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') c.put(req, r.clone());
  return r;
}
// subito la copia, intanto aggiorna (immagini dell'app, tasselli della mappa)
async function copiaEAggiorna(req, cache, max) {
  const c = await caches.open(cache);
  const hit = await c.match(req);
  const rete = fetch(req).then(async (r) => {
    if (r.ok) {
      await c.put(req, r.clone());
      if (max) { const ks = await c.keys(); if (ks.length > max) for (const k of ks.slice(0, ks.length - max)) await c.delete(k); }
    }
    return r;
  }).catch(() => hit);
  return hit || rete;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin) {
    if (req.mode === 'navigate' || /\.(html|js|webmanifest)$/.test(u.pathname) || u.pathname === '/') { e.respondWith(primaRete(req, APP)); return; }
    if (/\.(png|svg|jpg|webp|ico)$/.test(u.pathname)) { e.respondWith(copiaEAggiorna(req, APP)); return; }
    return;
  }
  if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'unpkg.com' || u.hostname === 'fonts.gstatic.com') { e.respondWith(primaCopia(req, LIB)); return; }
  if (u.hostname === 'fonts.googleapis.com') { e.respondWith(copiaEAggiorna(req, LIB)); return; }
  if (u.hostname === 'tiles.openfreemap.org' || /(^|\.)tile\.openstreetmap\.org$/.test(u.hostname)) { e.respondWith(copiaEAggiorna(req, TILES, MAX_TILES)); return; }
  // tutto il resto (Supabase, Nominatim, Google…) va diretto in rete
});
