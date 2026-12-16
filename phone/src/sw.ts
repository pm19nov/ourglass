/// <reference lib="webworker" />
/**
 * The phone app's service worker:
 * - keeps the app itself (page, scripts, styles, icons) so it opens instantly and offline. Network first for the
 *   page, so a new release shows up on the next open; the API is never cached;
 * - shows notifications sent from home, and opens the app on tap.
 */
const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE = 'ourglass-app-v1';

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(['/app/', '/app/manifest.webmanifest', '/app/icon-192.png']))
      .catch(() => {})
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== sw.location.origin || !url.pathname.startsWith('/app/')) return;
  if (req.mode === 'navigate') {
    // The page: network first (new releases), the cached copy when home can't be reached.
    event.respondWith(
      // A navigation already has redirect: 'manual' (and can't be re-made with options: that throws). A redirect
      // here is Cloudflare asking to sign in; handing it back lets the browser follow it to the sign-in page.
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(CACHE).then((c) => c.put('/app/', copy));
          }
          return res;
        })
        .catch(async () => (await caches.match('/app/')) ?? Response.error()),
    );
    return;
  }
  // Hashed assets and icons: cache first; they never change under the same name.
  event.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ??
        fetch(req).then((res) => {
          if (res.ok && /\/app\/(assets\/|icon|apple-touch|manifest)/.test(url.pathname)) {
            const copy = res.clone();
            void caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});

interface Payload {
  title?: string;
  body?: string;
  tag?: string;
  url?: string;
}

sw.addEventListener('push', (event) => {
  let data: Payload = {};
  try {
    data = (event.data?.json() ?? {}) as Payload;
  } catch {
    data = { body: event.data?.text() ?? '' };
  }
  event.waitUntil(
    sw.registration.showNotification(data.title ?? 'Ourglass', {
      body: data.body ?? '',
      tag: data.tag,
      icon: '/app/icon-192.png',
      badge: '/app/icon-192.png',
      data: { url: data.url?.startsWith('/app/') ? data.url : '/app/' },
    }),
  );
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data as { url?: string } | null)?.url ?? '/app/';
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => new URL(w.url).pathname.startsWith('/app/'));
      if (open) return open.focus().then((w) => w.navigate(target));
      return sw.clients.openWindow(target);
    }),
  );
});
