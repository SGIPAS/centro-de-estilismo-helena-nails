self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}

  const title = data.title || 'EM NAILS';
  const options = {
    body: data.body || 'Tienes una actualización en EM NAILS.',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    vibrate: data.urgent ? [300, 150, 300, 150, 300] : [200, 100, 200],
    requireInteraction: !!data.urgent,
    renotify: true,
    tag: data.tag || ('em-nails-' + Date.now()),
    data: { url: data.url || '/' },
    actions: data.urgent
      ? [
          { action: 'open-admin', title: 'Abrir panel' },
          { action: 'close', title: 'Cerrar' }
        ]
      : [{ action: 'open', title: 'Abrir' }]
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  if (event.action === 'close') return;

  const targetUrl = event.action === 'open-admin'
    ? '/admin.html'
    : (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (client.url.includes(targetUrl) && 'focus' in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
