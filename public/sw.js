// The panel's service worker. It makes the panel installable and shows Web Push notifications.
// It caches nothing and has no fetch handler, so every request, /api/ included, goes to the server.
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

// A notification per task: the tag makes a second one for the same task replace the first.
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = data.title || 'LoopFactory'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      tag: data.tag || 'aifactory',
      icon: '/icon-192.png',
      data: { url: data.url || '/' },
    }),
  )
})

// Focus a window already on the link, or open one. Another window is never navigated: it may hold a draft.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  const target = new URL(url, self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (w.url === target && 'focus' in w) return w.focus()
      }
      return self.clients.openWindow(url)
    }),
  )
})
