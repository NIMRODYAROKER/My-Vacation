'use strict';
/* My Vacation – keeps the site and (only when the user turned it on) his vacations on the phone, for viewing without internet */
const SHELL = 'mv-shell-v1';
const DATA = 'mv-data'; // exists only while "שמירה בטלפון" is on; deleted on logout

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    const base = ['/', '/manifest.webmanifest', '/icons/icon-192.png?v=5', '/vendor/pdfjs/pdf.min.mjs', '/vendor/pdfjs/pdf.worker.min.mjs'];
    await Promise.all(base.map(u => c.add(u).catch(() => { })));
    // the page's own script and style, with their current version numbers
    try {
      const html = await (await fetch('/', { cache: 'no-store' })).text();
      const refs = [...html.matchAll(/(?:src|href)="(\/app\.(?:js|css)\?v=\d+)"/g)].map(m => m[1]);
      await Promise.all(refs.map(u => c.add(u).catch(() => { })));
    } catch { }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('mv-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

const offlineJson = () => new Response(JSON.stringify({ error: 'אין חיבור לאינטרנט, וזה עוד לא נשמר בטלפון' }), { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'x-mv-offline': '1' } });
const fileKey = (url) => url.pathname.replace(/\/+$/, ''); // one copy per file, whatever ?v= / ?dl= it was asked with
const fromCache = (res) => { const h = new Headers(res.headers); h.set('x-mv-offline', '1'); return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h }); };

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    // data: always fresh from the internet; the saved copy is used only when there is no internet
    e.respondWith((async () => {
      const key = fileKey(url);
      try {
        const res = await fetch(req);
        if (res.ok && !url.searchParams.has('dl') && await caches.has(DATA)) {
          const copy = res.clone();
          caches.open(DATA).then(c => c.put(key, copy)).catch(() => { });
        }
        return res;
      } catch {
        const c = await caches.has(DATA) ? await caches.open(DATA) : null;
        const hit = c && await c.match(key);
        return hit ? fromCache(hit) : offlineJson();
      }
    })());
    return;
  }

  // the site itself: fresh when online, saved copy when offline
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') c.put(req.mode === 'navigate' ? '/' : req, res.clone()).catch(() => { });
      return res;
    } catch {
      if (req.mode === 'navigate') return (await c.match('/')) || Response.error();
      return (await c.match(req)) || (await c.match(req, { ignoreSearch: true })) || Response.error();
    }
  })());
});
