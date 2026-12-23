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
const WAIT = 3500, WAIT_PAGE = 1000, WAIT_WEAK = 400, WAIT_NONE = 15000;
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

// the saved copy was already shown: check with the internet on the side, and tell the page only what changed
async function refresh(req, key, old, clientId) {
  const mark = req.headers.get('x-mv-fast');
  const tell = async (m) => { const w = clientId && await self.clients.get(clientId); if (w) w.postMessage({ ...m, key, mark }); };
  const slow = setTimeout(() => { weakUntil = Date.now() + 20000; tell({ type: 'mv-net', on: false }); }, WAIT);
  try {
    const res = await whole(req, WAIT_NONE);
    clearTimeout(slow); weakUntil = 0;
    await tell({ type: 'mv-net', on: true });
    if (res.status === 401) return tell({ type: 'mv-out' });
    if (!res.ok) return;
    const text = await res.clone().text();
    if (await caches.has(DATA)) await caches.open(DATA).then(d => d.put(key, res)).catch(() => { });
    if (text !== await old) await tell({ type: 'mv-fresh', data: JSON.parse(text) });
  } catch { clearTimeout(slow); await tell({ type: 'mv-net', on: false }); }
}
// a new version of the site is kept only together with its own script and style, so the saved site is always complete
async function keepPage(c, res) {
  const html = await res.clone().text();
  for (const [, u] of html.matchAll(/(?:src|href)="(\/app\.(?:js|css)\?v=\d+)"/g)) if (!(await c.match(u))) await c.add(u);
  await c.put('/', res);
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
      if (hit && isFile && !url.searchParams.has('dl')) return hit; // a document never changes after it was added
      if (hit && req.headers.has('x-mv-fast')) {
        e.waitUntil(refresh(req, key, hit.clone().text(), e.clientId));
        const h = new Headers(hit.headers); h.set('x-mv-fast', '1');
        return new Response(hit.body, { status: hit.status, headers: h });
      }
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
    if (hit && url.pathname.startsWith('/vendor/')) return hit; // when these files are replaced, change the SHELL name
    // another version of the same file is only a last resort
    const older = hit || (nav ? null : (await c.matchAll(req, { ignoreSearch: true })).pop());
    const net = whole(req, older ? WAIT_NONE : 0).then((res) => {
      weakUntil = 0;
      if (res.ok && res.type === 'basic') { const copy = res.clone(); e.waitUntil((nav ? keepPage(c, copy) : c.put(req, copy)).catch(() => { })); }
      return res;
    });
    e.waitUntil(net.catch(() => { }));
    if (!older) return net.catch(() => Response.error());
    if (hit && !nav) return hit; // same version number = same file, no need to wait
    try { return await within(net, hit ? Math.min(waitTime(), navigator.onLine ? WAIT_PAGE : 0) : WAIT_NONE); }
    catch (err) {
      if (err.message === 'slow') weakUntil = Date.now() + 20000;
      return older;
    }
  })());
});
