// SillyChat service worker: offline app shell only. It never stores API responses, websocket traffic,
// or user uploads. The placeholder below is replaced with a content hash by client/vite.config.ts at build time.
const BUILD_ID = '__SW_BUILD_ID__';
const PREFIX = 'sillychat-shell-';
const CACHE = PREFIX + BUILD_ID;
const SHELL = '/index.html';
// Static files precached at install. Hashed /assets/* files are discovered from index.html at install time.
// The big install icons are left out: only the system asks for them, and they would be downloaded again with every update.
const STATIC = ['/manifest.webmanifest', '/favicon.png', '/logo-glass.webp'];
const STATIC_SET = new Set(STATIC);
// Never intercepted: authenticated API, realtime, and user-uploaded files.
const BYPASS = /^\/(api|uploads|ws|socket\.io)(\/|$)/;

const OFFLINE_HTML = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>SillyChat - offline</title><body style="font-family:system-ui,sans-serif;padding:24px">' +
  '<h1 style="font-size:20px">You are offline</h1><p>SillyChat needs a connection to load. It will work again once you are back online.</p>';

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

async function precache() {
  const cache = await caches.open(CACHE);
  // index.html must be fetched fresh, then its hashed assets are read from it.
  const shellRes = await fetch(SHELL, { cache: 'no-cache' });
  if (!shellRes.ok) throw new Error('shell fetch failed: ' + shellRes.status);
  const html = await shellRes.clone().text();
  await cache.put(SHELL, shellRes);
  // Not the complete stylesheet (data-full): only the admin panel and the classic look use it.
  const assets = [...new Set(html.replace(/ data-full="[^"]*"/, '').match(/\/assets\/[^"'\s<>)]+/g) || [])];
  // Best effort for the rest: one missing optional file must not fail the whole install.
  await Promise.all([...assets, ...STATIC].map(async (url) => {
    try {
      // Hashed files never change, so the copy the page just downloaded is used instead of a second download.
      const res = await fetch(url, url.startsWith('/assets/') ? undefined : { cache: 'no-cache' });
      if (res.ok) await cache.put(url, res);
    } catch {
      // Left out of the cache; it will be fetched from the network when needed.
    }
  }));
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const stale = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);
    await Promise.all(stale.map((k) => caches.delete(k)));
    await self.clients.claim();
    // Only tell open pages when this replaces an earlier version (not on the first install).
    if (stale.length > 0) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) client.postMessage({ type: 'SW_UPDATED', build: BUILD_ID });
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.test(url.pathname)) return;

  if (req.mode === 'navigate') {
    event.respondWith(navigate(event));
  } else if (url.pathname.startsWith('/assets/') || STATIC_SET.has(url.pathname)) {
    event.respondWith(cacheFirst(req));
  }
});

// Network first so a deploy is picked up, but only for NAV_TIMEOUT_MS: on slow Wi-Fi a reload falls back to the
// cached shell instead of stalling. The network fetch keeps running (event.waitUntil); when it completes with the
// same build (same /assets/* references) it refreshes the cached shell. A different build is left to the normal
// update flow (the browser installs the new worker, which caches its own matching shell, and the page is told
// SW_UPDATED), so the cached shell and its assets always match.
const NAV_TIMEOUT_MS = 3000;

function assetRefs(html) {
  return [...new Set(html.match(/\/assets\/[^"'\s<>)]+/g) || [])].sort().join('|');
}

async function refreshShell(res) {
  try {
    if (!res.ok || res.type !== 'basic' || !(res.headers.get('content-type') || '').includes('text/html')) return;
    const cache = await caches.open(CACHE);
    const cached = await cache.match(SHELL);
    if (!cached) return;
    const [fresh, old] = await Promise.all([res.clone().text(), cached.text()]);
    if (assetRefs(fresh) === assetRefs(old)) await cache.put(SHELL, res);
  } catch {
    // Keep the shell we have.
  }
}

async function cachedShell() {
  const cache = await caches.open(CACHE);
  return cache.match(SHELL);
}

function navigate(event) {
  const network = fetch(event.request);
  // Keep the worker alive until the network answer arrives, even after a cached shell was served.
  event.waitUntil(network.then((res) => refreshShell(res.clone()), () => {}));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; resolve(res); } };
    const fallback = async () => {
      const shell = await cachedShell().catch(() => undefined);
      if (shell) return finish(shell);
      // No cached shell: wait for the network after all, or show the offline page if it fails.
      network.then(finish, () => finish(offline()));
    };
    const timer = setTimeout(fallback, NAV_TIMEOUT_MS);
    network.then(
      (res) => { clearTimeout(timer); finish(res); },
      () => { clearTimeout(timer); void fallback(); },
    );
  });
}

function offline() {
  return new Response(OFFLINE_HTML, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // The Node server answers unknown paths with index.html (200). Never store that as a script or style.
  const type = res.headers.get('content-type') || '';
  if (res.ok && res.type === 'basic' && !type.includes('text/html')) cache.put(req, res.clone());
  return res;
}

// ---- Web Push ----
// Payload (JSON): {title, body, conversationId, messageId, tag}. Browsers require every push to show a notification,
// except that it may be skipped when a visible, focused window already shows the app (that user sees the message live).
const PREFS_CACHE = 'sillychat-prefs';
async function soundOn() {
  try {
    const r = await (await caches.open(PREFS_CACHE)).match('/__prefs/sound');
    return r ? (await r.text()) !== '0' : true;
  } catch { return true; }
}
self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type === 'sillychat:sound') {
    event.waitUntil(caches.open(PREFS_CACHE).then((c) => c.put('/__prefs/sound', new Response(d.on ? '1' : '0'))));
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((w) => w.focused && w.visibilityState === 'visible')) return;
    const quiet = !(await soundOn());
    await self.registration.showNotification(String(data.title || 'SillyChat'), {
      body: String(data.body || 'New message'),
      silent: quiet, // Settings → Notifications → sound off also silences push notifications
      tag: data.tag || 'sillychat',
      renotify: true,
      icon: '/pwa-icons/icon-192.png',
      badge: '/pwa-icons/icon-192.png',
      data: { conversationId: data.conversationId ?? null, messageId: data.messageId ?? null },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { conversationId, messageId } = event.notification.data || {};
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => w.url.startsWith(self.location.origin));
    if (win) {
      try { await win.focus(); } catch { /* focus can be refused */ }
      win.postMessage({ type: 'open', conversationId, messageId });
      return;
    }
    const qs = conversationId ? `?c=${encodeURIComponent(conversationId)}${messageId ? `&m=${encodeURIComponent(messageId)}` : ''}` : '';
    await self.clients.openWindow('/' + qs);
  })());
});
