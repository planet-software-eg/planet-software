/* Planet Software — service worker
   وظيفته الوحيدة: إشعارات الموبايل (Web Push) اللي توصل والتطبيق مقفول.
   مفيش كاش هنا عن قصد، عشان أي تحديث في الموقع يوصل للجهاز فورًا. */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

/* كل صفحة بتيجي من الشبكة مباشرة (من غير كاش المتصفح)،
   عشان أي تحديث في التطبيق يوصل للموبايل من أول فتحة. */
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try { return await fetch(new Request(req, { cache: 'reload' })); }
      catch (err) { try { return await fetch(req); } catch (err2) { return await caches.match('./index.html'); } }
    })());
  }
});

/* آخر إشعار — بيتقرأ من لوحة التشخيص في الإعدادات */
function pushLog(entry) {
  return caches.open('planet-push-log')
    .then(c => c.put('/last-push', new Response(JSON.stringify(entry), {
      headers: { 'Content-Type': 'application/json' }
    })))
    .catch(() => {});
}

self.addEventListener('push', (e) => {
  let d = {};
  if (e.data) {
    try { d = e.data.json(); } catch (err) { d = { body: e.data.text() }; }
  }
  const title = d.title || 'Planet Software';
  const body = d.body || '';
  const tag = d.tag || 'planet-update';
  const url = d.url || './index.html';

  e.waitUntil((async () => {
    // التطبيق مفتوح قصاد المستخدم؟ يبقى الجرس الداخلي هو اللي يزمر، من غير إشعار مكرر
    let wins = [];
    try { wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); } catch (err) {}
    const visible = wins.find(w => w.visibilityState === 'visible');
    if (visible && visible.postMessage) {
      try { visible.postMessage({ type: 'planet-push', payload: { title, body, tag } }); } catch (err) {}
      await pushLog({ at: new Date().toISOString(), ok: true, mode: 'in-app', title, body, tag });
      return;
    }

    try {
      await self.registration.showNotification(title, {
        body,
        tag,
        renotify: true,
        icon: './icon-192.png',
        badge: './icon-192.png',
        vibrate: [180, 90, 180, 90, 180],
        requireInteraction: true,
        dir: 'rtl',
        lang: 'ar',
        data: { url, tag }
      });
      await pushLog({ at: new Date().toISOString(), ok: true, mode: 'system', title, body, tag });
    } catch (err) {
      await pushLog({ at: new Date().toISOString(), ok: false, mode: 'system', title, body, tag, error: String(err) });
    }
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = (e.notification.data && e.notification.data.url) || './index.html';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.indexOf(self.location.origin) === 0 && 'focus' in w) {
        try { await w.focus(); } catch (err) {}
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

/* لما المتصفح يجدّد الاشتراك بنفسه، بنبلّغ التطبيق يحدّث الاشتراك على السيرفر */
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      try { w.postMessage({ type: 'planet-push-resubscribe' }); } catch (err) {}
    }
  })());
});
