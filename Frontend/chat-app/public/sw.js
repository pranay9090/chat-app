const askWindowActiveChat = (client) =>
  new Promise((resolve) => {
    let settled = false;
    let channel = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        channel?.port1?.close?.();
      } catch {
        // Ignore close errors
      }
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), 500);

    try {
      channel = new MessageChannel();
      channel.port1.onmessage = (msgEvent) => {
        finish(msgEvent.data || null);
      };
      client.postMessage({ type: 'GET_ACTIVE_CHAT' }, [channel.port2]);
    } catch {
      finish(null);
    }
  });

const isActiveChatFocused = async (conversationId) => {
  if (!conversationId) return false;
  try {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    const visibleFocused = windowClients.filter(
      (client) => client.visibilityState === 'visible' && client.focused
    );
    if (visibleFocused.length === 0) return false;

    const replies = await Promise.all(visibleFocused.map(askWindowActiveChat));
    return replies.some(
      (reply) =>
        reply &&
        reply.conversationId === conversationId &&
        reply.visible === true &&
        reply.focused === true
    );
  } catch {
    return false;
  }
};

self.addEventListener('install', () => {
  console.log('[SW] installed');
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  console.log('[SW] activated');
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  console.log('[SW] push received');

  let title = 'Echō Chat';
  let body = 'New message';
  let conversationId = null;
  let payloadTag = '';

  try {
    if (event.data) {
      const payload = event.data.json();
      if (payload && typeof payload === 'object') {
        if (typeof payload.title === 'string' && payload.title) {
          title = payload.title;
        }
        if (typeof payload.body === 'string' && payload.body) {
          body = payload.body;
        }
        if (typeof payload.conversationId === 'string' && payload.conversationId.trim()) {
          conversationId = payload.conversationId.trim();
        }
        if (typeof payload.tag === 'string' && payload.tag.trim()) {
          payloadTag = payload.tag.trim();
        }
      }
    }
  } catch {
    // Fall back to default notification values on invalid or empty payload
  }

  const tag = payloadTag || (conversationId ? `chat-${conversationId}` : 'chat-general');

  event.waitUntil(
    (async () => {
      if (await isActiveChatFocused(conversationId)) {
        return;
      }

      await self.registration.showNotification(title, {
        body,
        icon: '/logo.webp',
        tag,
        renotify: true,
        data: { conversationId },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  console.log('[SW] notification clicked');
  event.notification.close();

  const rawId =
    event.notification.data && typeof event.notification.data.conversationId === 'string'
      ? event.notification.data.conversationId
      : '';
  const conversationId = /^[0-9a-fA-F]{24}$/.test(rawId) ? rawId : null;

  const targetUrl = conversationId
    ? `${self.location.origin}/home?chat=${conversationId}`
    : `${self.location.origin}/home`;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      if (windowClients.length > 0) {
        const client =
          windowClients.find((c) => new URL(c.url).pathname === '/home') || windowClients[0];
        await client.focus();

        const currentUrl = new URL(client.url);
        const needsNavigate =
          currentUrl.pathname !== '/home' ||
          (conversationId && currentUrl.searchParams.get('chat') !== conversationId);

        let targetClient = client;
        if (needsNavigate && typeof client.navigate === 'function') {
          targetClient = (await client.navigate(targetUrl)) || client;
        }

        targetClient.postMessage({ type: 'OPEN_CHAT', conversationId });
      } else {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
