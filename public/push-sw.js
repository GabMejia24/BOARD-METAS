// Push reminders, loaded into the generated service worker by importScripts.
// Every address is resolved against the worker's scope, which carries the base path.
// A payload is only data: nothing outside that scope is ever opened.

const appAddress = (url) => {
  const scope = self.registration.scope;
  if (typeof url !== 'string') return scope;
  try {
    const address = new URL(url, scope).href;
    return address.startsWith(scope) ? address : scope;
  } catch {
    return scope;
  }
};

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json() || {};
  } catch {
    // Empty or unreadable: a notification still has to be shown for every push.
  }
  const text = (value) => (typeof value === 'string' ? value : '');
  event.waitUntil(
    self.registration.showNotification(text(data.title) || 'Tienes un recordatorio', {
      body: text(data.body),
      tag: text(data.tag),
      icon: new URL('icon-192.png', self.registration.scope).href,
      lang: 'es',
      data: { url: appAddress(data.url) },
    }),
  );
});

async function openApp(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = windows.filter((client) => client.url.startsWith(self.registration.scope));
  const client = open.find((c) => c.focused) || open.find((c) => c.visibilityState === 'visible') || open[0];
  if (client) {
    try {
      await client.focus();
      // The app moves itself, without a reload that would drop what is on screen.
      client.postMessage({ type: 'open-app', url });
      return;
    } catch {
      // It closed in the meantime: open a new one.
    }
  }
  await self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openApp(appAddress(event.notification.data && event.notification.data.url)));
});
