import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  getPushPreference,
  setPushPreference,
  getPushStatus,
  registerPushSubscription,
  unsubscribePush,
  isValidChatId,
} from '../src/utils/pushNotifications.js';

const createStorageMock = () => {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
};

test('push preference is scoped per userId and second user does not inherit status', async (t) => {
  const origLocalStorage = globalThis.localStorage;
  const origWindow = globalThis.window;
  const origNavigator = globalThis.navigator;
  const origNotification = globalThis.Notification;

  const storage = createStorageMock();
  const fakeSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
    toJSON() {
      return {
        endpoint: this.endpoint,
        keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
      };
    },
    async unsubscribe() {
      return true;
    },
  };

  const fakeRegistration = {
    pushManager: {
      async getSubscription() {
        return fakeSub;
      },
    },
  };

  globalThis.localStorage = storage;
  globalThis.Notification = { permission: 'granted' };
  globalThis.window = {
    PushManager: function PushManager() {},
    Notification: globalThis.Notification,
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        ready: Promise.resolve(fakeRegistration),
        async getRegistration() {
          return fakeRegistration;
        },
      },
    },
  });

  t.after(() => {
    globalThis.localStorage = origLocalStorage;
    globalThis.window = origWindow;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: origNavigator,
    });
    globalThis.Notification = origNotification;
  });

  setPushPreference('userA', true);
  assert.equal(storage.getItem('pushNotificationsEnabled:userA'), 'true');
  assert.equal(getPushPreference('userA'), true);
  assert.equal(await getPushStatus('userA'), 'on');

  assert.equal(getPushPreference('userB'), false);
  assert.equal(await getPushStatus('userB'), 'off');

  assert.equal(getPushPreference(null), false);
  assert.equal(await getPushStatus(null), 'off');

  globalThis.Notification = { permission: 'denied' };
  globalThis.window.Notification = globalThis.Notification;
  assert.equal(await getPushStatus('userA'), 'blocked');

  assert.deepEqual(await registerPushSubscription(), { status: 'denied' });
  assert.equal(isValidChatId('507f1f77bcf86cd799439011'), true);
  assert.equal(isValidChatId('../evil'), false);
});

test('registerPushSubscription and logout unsubscribePush only affect current device', async (t) => {
  const origWindow = globalThis.window;
  const origNavigator = globalThis.navigator;
  const origNotification = globalThis.Notification;

  let activeSub = null;
  let deviceUnsubscribed = false;
  const calls = [];

  const currentDeviceSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/current-device',
    toJSON() {
      return {
        endpoint: this.endpoint,
        keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
      };
    },
    async unsubscribe() {
      deviceUnsubscribed = true;
      activeSub = null;
      return true;
    },
  };

  const fakeRegistration = {
    pushManager: {
      async getSubscription() {
        return activeSub;
      },
      async subscribe(opts) {
        calls.push({ type: 'subscribe', opts });
        activeSub = currentDeviceSub;
        return currentDeviceSub;
      },
    },
  };

  const fakeApi = {
    async get(url) {
      calls.push({ method: 'GET', url });
      return { data: { publicKey: 'BA' + 'A'.repeat(85) } };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      return { data: { ok: true } };
    },
    async delete(url, config) {
      calls.push({ method: 'DELETE', url, config });
      return { data: { ok: true } };
    },
  };

  globalThis.Notification = { permission: 'granted' };
  globalThis.window = {
    PushManager: function PushManager() {},
    Notification: globalThis.Notification,
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        ready: Promise.resolve(fakeRegistration),
        async getRegistration() {
          return fakeRegistration;
        },
      },
    },
  });

  t.after(() => {
    globalThis.window = origWindow;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: origNavigator,
    });
    globalThis.Notification = origNotification;
  });

  const subRes = await registerPushSubscription({ api: fakeApi });
  assert.deepEqual(subRes, { status: 'subscribed' });
  assert.equal(calls[0].url, '/push/vapid-public-key');
  assert.equal(calls[2].url, '/push/subscribe');

  const unsubRes = await unsubscribePush({ api: fakeApi });
  assert.deepEqual(unsubRes, { status: 'unsubscribed' });
  assert.equal(deviceUnsubscribed, true);
  assert.deepEqual(calls[3], {
    method: 'DELETE',
    url: '/push/unsubscribe',
    config: { data: { endpoint: currentDeviceSub.endpoint } },
  });
});

test('sw.js suppresses push for same focused/visible conversation and shows for different conversation', async () => {
  const swPath = path.resolve('public/sw.js');
  const swCode = fs.readFileSync(swPath, 'utf8');

  const listeners = {};
  const shownNotifications = [];
  let mockWindows = [];

  const mockSelf = {
    location: { origin: 'http://localhost:5173' },
    clients: {
      async matchAll() {
        return mockWindows;
      },
      async claim() {},
      async openWindow() {},
    },
    registration: {
      async showNotification(title, options) {
        shownNotifications.push({ title, options });
      },
    },
    skipWaiting() {},
    addEventListener(name, fn) {
      listeners[name] = fn;
    },
  };

  const sandbox = {
    self: mockSelf,
    MessageChannel,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    console: { log() {} },
  };
  vm.runInNewContext(swCode, sandbox);

  const convo1 = '507f1f77bcf86cd799439011';
  const convo2 = '507f1f77bcf86cd799439022';

  const dispatchPush = async (payload) => {
    let waitPromise = Promise.resolve();
    listeners.push({
      data: {
        json: () => payload,
      },
      waitUntil(p) {
        waitPromise = p;
      },
    });
    await waitPromise;
  };

  // 1. Same conversation, visible & focused -> suppressed
  mockWindows = [
    {
      visibilityState: 'visible',
      focused: true,
      postMessage(msg, ports) {
        assert.equal(msg.type, 'GET_ACTIVE_CHAT');
        ports[0].postMessage({ conversationId: convo1, visible: true, focused: true });
        ports[0].close();
      },
    },
  ];
  await dispatchPush({
    title: 'Alice',
    body: 'New message',
    conversationId: convo1,
    tag: `chat-${convo1}`,
  });
  assert.equal(shownNotifications.length, 0);

  // 2. Different conversation open -> shown with expected tag
  mockWindows = [
    {
      visibilityState: 'visible',
      focused: true,
      postMessage(msg, ports) {
        assert.equal(msg.type, 'GET_ACTIVE_CHAT');
        ports[0].postMessage({ conversationId: convo2, visible: true, focused: true });
        ports[0].close();
      },
    },
  ];
  await dispatchPush({
    title: 'Alice',
    body: 'New message',
    conversationId: convo1,
    tag: `chat-${convo1}`,
  });
  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, 'Alice');
  assert.equal(shownNotifications[0].options.tag, `chat-${convo1}`);
});
