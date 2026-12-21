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

// weak reception: a request can hang for a minute without failing, so when there is a saved copy we wait only a few seconds for the internet
const WAIT = 3500, WAIT_WEAK = 400, WAIT_NONE = 15000;
let weakUntil = 0;
const waitTime = () => Date.now() < weakUntil ? WAIT_WEAK : WAIT;
// the whole answer, not just its start, so a download that stalls in the middle counts as hanging too
async function whole(req, limit) {
  const stop = limit && req.mode !== 'navigate' ? new AbortController() : null; // a stuck request is dropped in the end, so it doesn't block the next ones
  const t = stop && setTimeout(() => stop.abort(), limit);
  try { const res = await (stop ? fetch(req, { signal: stop.signal }) : fetch(req)); await res.clone().arrayBuffer(); return res; }
  finally { clearTimeout(t); }
}
function within(promise, ms) {
  return new Promise((ok, no) => { const t = setTimeout(() => no(new Error('slow')), ms); promise.then(ok, no).finally(() => clearTimeout(t)); });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.headers.get('x-mv-sync')) return; // saving to the phone always talks to the internet directly

  if (url.pathname.startsWith('/api/')) {
    // data: always fresh from the internet; the saved copy is used only when there is no internet or it is stuck
    e.respondWith((async () => {
      const key = fileKey(url), isFile = key.endsWith('/file');
      const c = await caches.has(DATA) ? await caches.open(DATA) : null;
      const hit = c && await c.match(key);
      if (!hit && isFile) return fetch(req).catch(offlineJson);
      let late = false;
      const net = whole(req, WAIT_NONE).then(async (res) => {
        weakUntil = 0;
        if (res.ok && !url.searchParams.has('dl') && await caches.has(DATA)) await caches.open(DATA).then(d => d.put(key, res.clone())).catch(() => { });
        if (late) for (const w of await self.clients.matchAll()) w.postMessage('mv-online');
        return res;
      });
      net.catch(() => { });
      e.waitUntil(net.catch(() => { }));
      try { return await within(net, hit ? waitTime() : WAIT_NONE); }
      catch (err) {
        if (err.message === 'slow' && !isFile) { late = true; weakUntil = Date.now() + 20000; }
        return hit ? fromCache(hit) : offlineJson();
      }
    })());
    return;
  }

  // the site itself: fresh when online, saved copy when offline or stuck
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    const nav = req.mode === 'navigate';
    const hit = await c.match(nav ? '/' : req);
    // another version of the same file is only a last resort
    const older = hit || (nav ? null : (await c.matchAll(req, { ignoreSearch: true })).pop());
    const net = whole(req, older ? WAIT_NONE : 0).then((res) => {
      weakUntil = 0;
      if (res.ok && res.type === 'basic') c.put(nav ? '/' : req, res.clone()).catch(() => { });
      return res;
    });
    e.waitUntil(net.catch(() => { }));
    if (!older) return net.catch(() => Response.error());
    try { return await within(net, hit ? waitTime() : WAIT_NONE); }
    catch (err) {
      if (err.message === 'slow') weakUntil = Date.now() + 20000;
      return older;
    }
  })());
});
