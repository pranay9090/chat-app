export const PENDING_CHAT_STORAGE_KEY = 'pendingChatId';

export const isValidChatId = (id) =>
  typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id.trim());

const getPrefKey = (userId) => (userId ? `pushNotificationsEnabled:${userId}` : null);

const getApi = async (apiClient) => {
  if (apiClient) return apiClient;
  const mod = await import('../api/api.js');
  return mod.default;
};

const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};

export const getPushPreference = (userId) => {
  const key = getPrefKey(userId);
  if (!key) return false;
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
};

export const setPushPreference = (userId, enabled) => {
  const key = getPrefKey(userId);
  if (!key) return;
  try {
    localStorage.setItem(key, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private mode errors
  }
};

export const isPushSupported = () =>
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window;

export const getPushStatus = async (userId) => {
  if (!isPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted' || !userId) return 'off';

  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = registration
    ? await registration.pushManager.getSubscription()
    : null;

  return subscription && getPushPreference(userId) ? 'on' : 'off';
};

export const registerPushSubscription = async (options = {}) => {
  if (!isPushSupported()) {
    return { status: 'unsupported' };
  }

  if (Notification.permission === 'denied') {
    return { status: 'denied' };
  }

  if (Notification.permission !== 'granted') {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { status: 'denied' };
    }
  }

  const api = await getApi(options.api);
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();

  if (!subscription) {
    const res = await api.get('/push/vapid-public-key');
    const publicKey = res.data?.publicKey;
    if (!publicKey) {
      throw new Error('Missing VAPID public key');
    }

    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  await api.post('/push/subscribe', subscription.toJSON());
  return { status: 'subscribed' };
};

export const unsubscribePush = async (options = {}) => {
  if (!isPushSupported()) {
    return { status: 'unsupported' };
  }

  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = registration
    ? await registration.pushManager.getSubscription()
    : null;

  if (subscription) {
    const api = await getApi(options.api);
    await api.delete('/push/unsubscribe', {
      data: { endpoint: subscription.endpoint },
    });
    await subscription.unsubscribe();
  }

  return { status: 'unsubscribed' };
};
