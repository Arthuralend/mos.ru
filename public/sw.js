'use strict';
// Service worker: только показ push-уведомлений и открытие по нажатию.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: 'Окна ЕМИАС', body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'Окна ЕМИАС', {
    body: d.body || '',
    tag: d.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    if (url.startsWith('/')) {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) if ('focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});
