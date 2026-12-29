/* Service worker de Collections TCG.
 * - Coquille de l'appli : mise en cache à l'installation, servie hors ligne.
 * - Catalogue (data/) : les fichiers versionnés (?v=empreinte) sont immuables → cache d'abord ;
 *   data/index.json → réseau d'abord, cache en secours.
 * - Images des cartes (TCGdex, Scryfall) : cache d'abord, conservées pour le hors-ligne.
 * - Supabase et le reste : réseau direct.
 */
const VERSION = 'v35';
const SHELL = `shell-${VERSION}`;
const DATA = 'data-v1';
const IMG = 'img-v1';
const IMG_MAX = 4000;

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './fonts/readex-pro-latin-400-normal.woff2',
  './fonts/readex-pro-latin-500-normal.woff2',
  './fonts/readex-pro-latin-700-normal.woff2',
  './js/app.js',
  './js/catalogue.js',
  './js/import.js',
  './js/config.js',
  './js/files.js',
  './js/export.js',
  './js/backup.js',
  './js/scan.js',
  './js/scan-worker.js',
  './js/scan-simd.js',
  './js/state.js',
  './js/store.js',
  './js/ui.js',
  './js/views/accueil.js',
  './js/views/camera.js',
  './js/views/carte.js',
  './js/views/collections.js',
  './js/views/common.js',
  './js/views/compte.js',
  './js/views/doubles.js',
  './js/views/decks.js',
  './js/views/import.js',
  './js/views/completer.js',
  './js/views/stats.js',
  './js/vendor/supabase-2.120.0.js',
  './js/vendor/xlsx-js-style-1.2.0.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    // cache: 'reload' : ne pas reprendre une copie périmée du cache HTTP du navigateur (GitHub Pages : 10 min)
    await (await caches.open(SHELL)).addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' })));
    try { await (await caches.open(DATA)).add('./data/index.json'); } catch (err) { /* hors ligne : tant pis */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keep = new Set([SHELL, DATA, IMG]);
    for (const k of await caches.keys()) if (!keep.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
  if (e.data === 'version') e.ports[0]?.postMessage(VERSION);
});

const IMG_HOSTS = new Set(['assets.tcgdex.net', 'assets.pokemon.com', 'cards.scryfall.io', 'svgs.scryfall.io', 'www.wowcards.info', 'cdn.starwarsunlimited.com', 'limitlesstcg.nyc3.cdn.digitaloceanspaces.com', 'cmsassets.rgpub.io']);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (IMG_HOSTS.has(url.hostname)) {
    e.respondWith(cacheFirst(req, IMG, true));
    return;
  }
  if (url.origin !== self.location.origin) return; // Supabase, CDN… : réseau direct

  const path = url.pathname;
  if (path.includes('/data/')) {
    if (path.endsWith('/data/index.json')) e.respondWith(networkFirst(req, DATA));
    else if (url.searchParams.has('v')) e.respondWith(cacheFirst(req, DATA, false, true));
    else e.respondWith(networkFirst(req, DATA));
    return;
  }
  // Coquille : on sert le cache tout de suite et on le rafraîchit en arrière-plan.
  e.respondWith(staleWhileRevalidate(req, SHELL));
});

async function cacheFirst(req, cacheName, trim = false, pruneOtherVersions = false) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      if (pruneOtherVersions) {
        const base = req.url.split('?')[0];
        for (const k of await cache.keys()) if (k.url.split('?')[0] === base) await cache.delete(k);
      }
      await cache.put(req, res.clone());
      if (trim) trimCache(cache);
    }
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Hors ligne' });
  }
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    return hit || new Response('{}', { status: 504, headers: { 'Content-Type': 'application/json' } });
  }
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  return hit || (await net) || (await cache.match('./index.html')) || new Response('Hors ligne', { status: 504 });
}

let trimming = false;
async function trimCache(cache) {
  if (trimming) return;
  trimming = true;
  try {
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - IMG_MAX; i++) await cache.delete(keys[i]);
  } finally {
    trimming = false;
  }
}
