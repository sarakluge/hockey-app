/* Scoped to the app's base path, including GitHub Pages project paths. */
self.addEventListener("push", (event) => {
  if (!event.data) return;
  let data;
  try {
    data = event.data.json();
  } catch {
    return;
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Matchklart", {
      body: data.body,
      tag: data.tag,
      data: { url: data.url },
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const fallback = new URL("./#mina", self.registration.scope);
  let target;
  try {
    target = new URL(event.notification.data?.url || fallback.href);
  } catch {
    target = fallback;
  }
  if (target.origin !== fallback.origin || !target.pathname.startsWith(fallback.pathname))
    target = fallback;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope) && "focus" in client) {
          await client.navigate(target.href);
          return client.focus();
        }
      }
      return self.clients.openWindow(target.href);
    })(),
  );
});

// Cache only the public application shell, never Supabase responses or user data.
const shellCache = "seket-shell-v1";
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch(
        new URL("offline-assets.json", self.registration.scope),
        { cache: "no-store" },
      );
      if (!response.ok) return; // Development has no generated manifest.
      const assets = await response.json();
      const cache = await caches.open(shellCache);
      await cache.addAll(
        assets.map((path) => new URL(path, self.registration.scope).href),
      );
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("seket-shell-") && name !== shellCache)
          await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !url.href.startsWith(self.registration.scope)
  )
    return;
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cached = await caches.match(self.registration.scope);
        return cached || Response.error();
      }),
    );
  } else if (/\/assets\/.*\.(js|css)$/.test(url.pathname)) {
    event.respondWith(
      caches
        .match(event.request, { ignoreVary: true })
        .then((cached) => cached || fetch(event.request)),
    );
  }
});
