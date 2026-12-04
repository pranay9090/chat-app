import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import * as webpush from 'web-push';
import User from '../models/User.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import PushSubscription from '../models/PushSubscription.js';
import pushRoutes from '../routes/pushRoutes.js';
import { createAndDeliverMessage } from '../socket/socketHandler.js';
import {
  initPushService,
  sendPushToSubscription,
  sendMessagePushNotifications,
  setPushSender,
} from '../utils/pushService.js';
import { clampDelaySeconds } from '../controllers/pushController.js';

const dispatchToApp = (app, { method = 'GET', url, headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
    );

    if (body !== undefined) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      req.headers['content-type'] = req.headers['content-type'] || 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(payload));
      req.push(payload);
    }
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.assignSocket(socket);
    res.write = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed = raw;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        // leave as text
      }
      resolve({ status: res.statusCode, body: parsed, raw });
    };
    res.on('error', reject);
    app(req, res, reject);
  });

const VALID_P256DH = 'B'.repeat(87);
const VALID_AUTH = 'A'.repeat(22);

test('Push routes: auth, validation, upsert user switch, multi-device, unsubscribe isolation, and no private key leak', async (t) => {
  const prevJwt = process.env.JWT_SECRET;
  const prevPub = process.env.VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;

  process.env.JWT_SECRET = 'push-test-jwt-secret';
  process.env.VAPID_PUBLIC_KEY = 'test-vapid-public-key-123';
  process.env.VAPID_PRIVATE_KEY = 'SUPER_SECRET_VAPID_PRIVATE_KEY_DO_NOT_LEAK';

  const userA = { _id: new mongoose.Types.ObjectId(), tokenVersion: 0 };
  const userB = { _id: new mongoose.Types.ObjectId(), tokenVersion: 0 };
  const tokenA = jwt.sign({ id: userA._id.toString(), tv: 0 }, process.env.JWT_SECRET);
  const tokenB = jwt.sign({ id: userB._id.toString(), tv: 0 }, process.env.JWT_SECRET);

  const subscriptions = [];

  const origFindById = User.findById;
  const origFindOneAndUpdate = PushSubscription.findOneAndUpdate;
  const origDeleteOne = PushSubscription.deleteOne;

  t.after(() => {
    User.findById = origFindById;
    PushSubscription.findOneAndUpdate = origFindOneAndUpdate;
    PushSubscription.deleteOne = origDeleteOne;
    process.env.JWT_SECRET = prevJwt;
    process.env.VAPID_PUBLIC_KEY = prevPub;
    process.env.VAPID_PRIVATE_KEY = prevPriv;
  });

  User.findById = (id) => {
    const rec =
      [userA, userB].find((u) => u._id.toString() === id?.toString()) || null;
    return {
      select: async () => rec,
    };
  };

  PushSubscription.findOneAndUpdate = async (filter, update) => {
    const existing = subscriptions.find((s) => s.endpoint === filter.endpoint);
    if (existing) {
      existing.user = update.$set.user;
      existing.keys = update.$set.keys;
      existing.userAgent = update.$set.userAgent;
      return existing;
    }
    const created = {
      _id: new mongoose.Types.ObjectId(),
      endpoint: filter.endpoint,
      ...update.$set,
    };
    subscriptions.push(created);
    return created;
  };

  PushSubscription.deleteOne = async (filter) => {
    const idx = subscriptions.findIndex(
      (s) =>
        s.endpoint === filter.endpoint &&
        s.user.toString() === filter.user.toString()
    );
    if (idx === -1) return { deletedCount: 0 };
    subscriptions.splice(idx, 1);
    return { deletedCount: 1 };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/push', pushRoutes);

  // 1. 401 when unauthenticated on all three routes
  const unauthKey = await dispatchToApp(app, {
    method: 'GET',
    url: '/api/push/vapid-public-key',
  });
  assert.equal(unauthKey.status, 401);

  const unauthSub = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/subscribe',
    body: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
  });
  assert.equal(unauthSub.status, 401);

  const unauthUnsub = await dispatchToApp(app, {
    method: 'DELETE',
    url: '/api/push/unsubscribe',
    body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' },
  });
  assert.equal(unauthUnsub.status, 401);

  // 2. GET /vapid-public-key returns only publicKey and never private key
  const keyRes = await dispatchToApp(app, {
    method: 'GET',
    url: '/api/push/vapid-public-key',
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(keyRes.status, 200);
  assert.deepEqual(keyRes.body, { publicKey: 'test-vapid-public-key-123' });
  assert.equal(keyRes.raw.includes(process.env.VAPID_PRIVATE_KEY), false);

  // 3. Subscribe validation rejects bad endpoints and keys
  const invalidPayloads = [
    {
      endpoint: 'http://fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://127.0.0.1/push',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://[::1]/push',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://localhost/push',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://user:pass@fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://evil.example.com/push',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://fcm.googleapis.com.evil.com/push',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://push.services.mozilla.com/wpush/v2/abc',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: `https://fcm.googleapis.com/${'a'.repeat(2040)}`,
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      keys: { auth: VALID_AUTH },
    },
    {
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: VALID_P256DH },
    },
    {
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: 'invalid+chars/here!', auth: VALID_AUTH },
    },
  ];

  for (const body of invalidPayloads) {
    const res = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { Authorization: `Bearer ${tokenA}` },
      body,
    });
    assert.equal(res.status, 400);
    assert.equal(res.raw.includes(process.env.VAPID_PRIVATE_KEY), false);
  }
  assert.equal(subscriptions.length, 0);

  // 4. Two valid endpoints for user A are both kept (and allowlisted hosts work)
  const ep1 = 'https://fcm.googleapis.com/fcm/send/device-1';
  const ep2 = 'https://updates.push.services.mozilla.com/wpush/v2/device-2';
  const ep3 = 'https://wns2-bl2p.notify.windows.com/w/?token=abc';
  const ep4 = 'https://web.push.apple.com/Q123';
  const ep5 = 'https://api.push.apple.com/3/device/abc';

  for (const ep of [ep1, ep2, ep3, ep4, ep5]) {
    const res = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { Authorization: `Bearer ${tokenA}`, 'User-Agent': 'TestBrowser/1.0' },
      body: { endpoint: ep, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.raw.includes(ep), false);
    assert.equal(res.raw.includes(VALID_P256DH), false);
    assert.equal(res.raw.includes(process.env.VAPID_PRIVATE_KEY), false);
  }
  assert.equal(
    subscriptions.filter((s) => s.user.toString() === userA._id.toString()).length,
    5
  );

  // 5. Upsert switches user when same endpoint is submitted by user B
  const switchRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/subscribe',
    headers: { Authorization: `Bearer ${tokenB}` },
    body: { endpoint: ep1, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
  });
  assert.equal(switchRes.status, 200);
  const switchedRecord = subscriptions.find((s) => s.endpoint === ep1);
  assert.equal(switchedRecord.user.toString(), userB._id.toString());

  // 6. Unsubscribe cannot delete another user's endpoint and always returns 200
  const unauthDeleteAttempt = await dispatchToApp(app, {
    method: 'DELETE',
    url: '/api/push/unsubscribe',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { endpoint: ep1 },
  });
  assert.equal(unauthDeleteAttempt.status, 200);
  assert.equal(unauthDeleteAttempt.raw.includes(process.env.VAPID_PRIVATE_KEY), false);
  assert.ok(
    subscriptions.some((s) => s.endpoint === ep1 && s.user.toString() === userB._id.toString())
  );

  // Non-existent endpoint also returns 200 without leaking ownership
  const missingDelete = await dispatchToApp(app, {
    method: 'DELETE',
    url: '/api/push/unsubscribe',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { endpoint: 'https://fcm.googleapis.com/fcm/send/does-not-exist' },
  });
  assert.equal(missingDelete.status, 200);
  assert.deepEqual(missingDelete.body, unauthDeleteAttempt.body);

  // User B can delete their own ep1, leaving user A's other endpoints intact
  const ownDelete = await dispatchToApp(app, {
    method: 'DELETE',
    url: '/api/push/unsubscribe',
    headers: { Authorization: `Bearer ${tokenB}` },
    body: { endpoint: ep1 },
  });
  assert.equal(ownDelete.status, 200);
  assert.equal(subscriptions.some((s) => s.endpoint === ep1), false);
  assert.equal(
    subscriptions.filter((s) => s.user.toString() === userA._id.toString()).length,
    4
  );
});

test('POST /api/push/test & pushService: auth, caller isolation, partial failures, 404/410 cleanup, delay clamp, 503 disabled, and no secret leaks', async (t) => {
  const prevJwt = process.env.JWT_SECRET;
  const prevPub = process.env.VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSubj = process.env.VAPID_SUBJECT;

  const vapidKeys = webpush.generateVAPIDKeys();
  process.env.JWT_SECRET = 'push-stage3-jwt-secret';
  process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:test@example.com';

  const userA = { _id: new mongoose.Types.ObjectId(), tokenVersion: 0 };
  const userB = { _id: new mongoose.Types.ObjectId(), tokenVersion: 0 };
  const userEmpty = { _id: new mongoose.Types.ObjectId(), tokenVersion: 0 };
  const tokenA = jwt.sign({ id: userA._id.toString(), tv: 0 }, process.env.JWT_SECRET);
  const tokenEmpty = jwt.sign({ id: userEmpty._id.toString(), tv: 0 }, process.env.JWT_SECRET);

  const subscriptions = [
    {
      _id: new mongoose.Types.ObjectId(),
      user: userA._id,
      endpoint: 'https://fcm.googleapis.com/fcm/send/ok-device',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: userA._id,
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/err-500',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: userA._id,
      endpoint: 'https://wns2-bl2p.notify.windows.com/w/?token=gone-410',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: userA._id,
      endpoint: 'https://web.push.apple.com/missing-404',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: userB._id,
      endpoint: 'https://fcm.googleapis.com/fcm/send/user-b-secret-device',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
  ];

  const sentCalls = [];
  const origFindById = User.findById;
  const origFind = PushSubscription.find;
  const origDeleteOne = PushSubscription.deleteOne;

  t.after(() => {
    User.findById = origFindById;
    PushSubscription.find = origFind;
    PushSubscription.deleteOne = origDeleteOne;
    setPushSender(null);
    process.env.JWT_SECRET = prevJwt;
    process.env.VAPID_PUBLIC_KEY = prevPub;
    process.env.VAPID_PRIVATE_KEY = prevPriv;
    process.env.VAPID_SUBJECT = prevSubj;
    initPushService({ silent: true });
  });

  User.findById = (id) => {
    const rec =
      [userA, userB, userEmpty].find((u) => u._id.toString() === id?.toString()) || null;
    return {
      select: async () => rec,
    };
  };

  PushSubscription.find = async (filter) =>
    subscriptions.filter((s) => s.user.toString() === filter.user.toString());

  PushSubscription.deleteOne = async (filter) => {
    const idx = subscriptions.findIndex((s) =>
      filter._id
        ? s._id.toString() === filter._id.toString()
        : s.endpoint === filter.endpoint
    );
    if (idx === -1) return { deletedCount: 0 };
    subscriptions.splice(idx, 1);
    return { deletedCount: 1 };
  };

  setPushSender(async (sub, payloadStr, options) => {
    sentCalls.push({ endpoint: sub.endpoint, payloadStr, options });
    if (sub.endpoint.includes('err-500')) {
      const err = new Error('Push service error');
      err.statusCode = 500;
      throw err;
    }
    if (sub.endpoint.includes('gone-410')) {
      const err = new Error('Gone');
      err.statusCode = 410;
      throw err;
    }
    if (sub.endpoint.includes('missing-404')) {
      const err = new Error('Not Found');
      err.statusCode = 404;
      throw err;
    }
    return { statusCode: 201 };
  });

  const app = express();
  app.use(express.json());
  app.use('/api/push', pushRoutes);

  // 1. 401 when unauthenticated
  const unauthRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    body: { delaySeconds: 0 },
  });
  assert.equal(unauthRes.status, 401);

  // 2. Push disabled returns 503
  delete process.env.VAPID_PRIVATE_KEY;
  assert.equal(initPushService({ silent: true }), false);

  const disabledRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: {},
  });
  assert.equal(disabledRes.status, 503);

  const disabledDirect = await sendPushToSubscription(subscriptions[0], { title: 't', body: 'b' });
  assert.deepEqual(disabledDirect, { ok: false, statusCode: 503 });

  // Re-enable push with valid keys
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  assert.equal(initPushService({ silent: true }), true);

  // 3. Zero subscriptions returns 404
  const emptyRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    headers: { Authorization: `Bearer ${tokenEmpty}` },
    body: { delaySeconds: 0 },
  });
  assert.equal(emptyRes.status, 404);

  // 4. Sends ONLY to caller's subscriptions, handles partial failure, deletes 404 & 410, leaks no endpoint/keys
  const sendRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { delaySeconds: 0 },
  });
  assert.equal(sendRes.status, 200);
  assert.equal(sendRes.body.results.length, 4);
  assert.deepEqual(sendRes.body.results, [
    { host: 'fcm.googleapis.com', ok: true, statusCode: 201 },
    { host: 'updates.push.services.mozilla.com', ok: false, statusCode: 500 },
    { host: 'wns2-bl2p.notify.windows.com', ok: false, statusCode: 410 },
    { host: 'web.push.apple.com', ok: false, statusCode: 404 },
  ]);

  // Never sent to userB's subscription
  assert.equal(
    sentCalls.some((c) => c.endpoint.includes('user-b-secret-device')),
    false
  );
  // Verified payload and options
  assert.equal(sentCalls[0].payloadStr, JSON.stringify({ title: 'Echō Chat', body: 'Test notification' }));
  assert.deepEqual(sentCalls[0].options, { TTL: 3600, urgency: 'high' });

  // Stale 404 and 410 subscriptions were deleted, while 201, 500, and userB's remain
  assert.equal(subscriptions.some((s) => s.endpoint.includes('gone-410')), false);
  assert.equal(subscriptions.some((s) => s.endpoint.includes('missing-404')), false);
  assert.equal(subscriptions.some((s) => s.endpoint.includes('ok-device')), true);
  assert.equal(subscriptions.some((s) => s.endpoint.includes('err-500')), true);
  assert.equal(subscriptions.some((s) => s.endpoint.includes('user-b-secret-device')), true);

  // Response contains no full endpoint, subscription keys, or VAPID private key
  for (const sub of subscriptions) {
    assert.equal(sendRes.raw.includes(sub.endpoint), false);
  }
  assert.equal(sendRes.raw.includes(VALID_P256DH), false);
  assert.equal(sendRes.raw.includes(VALID_AUTH), false);
  assert.equal(sendRes.raw.includes(vapidKeys.privateKey), false);

  // 5. sendPushToSubscription never throws even if webpush throws unexpected error without statusCode
  setPushSender(async () => {
    throw new Error('unexpected network failure');
  });
  const neverThrowsRes = await sendPushToSubscription(subscriptions[0], { title: 'x', body: 'y' });
  assert.deepEqual(neverThrowsRes, { ok: false, statusCode: 0 });

  // 6. Delay clamping & scheduled response
  assert.equal(clampDelaySeconds(undefined), 0);
  assert.equal(clampDelaySeconds(-10), 0);
  assert.equal(clampDelaySeconds(10), 10);
  assert.equal(clampDelaySeconds(10.8), 10);
  assert.equal(clampDelaySeconds(999), 30);
  assert.equal(clampDelaySeconds('abc'), 0);

  const scheduledCalls = [];
  setPushSender(async (sub) => {
    scheduledCalls.push(sub.endpoint);
    return { statusCode: 201 };
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const delayedRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { delaySeconds: 120 },
  });
  assert.equal(delayedRes.status, 200);
  assert.deepEqual(delayedRes.body, { scheduled: true });
  assert.equal(scheduledCalls.length, 0);

  // Advancing by 29s should not have sent yet (clamped to 30s)
  t.mock.timers.tick(29000);
  await Promise.resolve();
  assert.equal(scheduledCalls.length, 0);

  // Advancing remaining 1s triggers the background send
  t.mock.timers.tick(1000);
  await new Promise((r) => setImmediate(r));
  assert.equal(scheduledCalls.length, 2);
  t.mock.timers.reset();

  // 7. POST /api/push/test returns 404 in production mode
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const prodRes = await dispatchToApp(app, {
    method: 'POST',
    url: '/api/push/test',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { delaySeconds: 0 },
  });
  assert.equal(prodRes.status, 404);
  process.env.NODE_ENV = prevNodeEnv;
});

test('Stage 4: createAndDeliverMessage & sendMessagePushNotifications filter sender/muted/blocked/system, strip content, and isolate failures', async (t) => {
  const prevPub = process.env.VAPID_PUBLIC_KEY;
  const prevPriv = process.env.VAPID_PRIVATE_KEY;
  const prevSubj = process.env.VAPID_SUBJECT;

  const vapidKeys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:test@example.com';
  initPushService({ silent: true });

  const senderId = new mongoose.Types.ObjectId();
  const memberId = new mongoose.Types.ObjectId();
  const mutedId = new mongoose.Types.ObjectId();
  const blockedId = new mongoose.Types.ObjectId();

  const userDocs = new Map([
    [senderId.toString(), { _id: senderId, name: 'Alice', blockedUsers: [] }],
    [memberId.toString(), { _id: memberId, name: 'Bob', blockedUsers: [] }],
    [mutedId.toString(), { _id: mutedId, name: 'Carol', blockedUsers: [] }],
    [blockedId.toString(), { _id: blockedId, name: 'Dave', blockedUsers: [senderId] }],
  ]);

  const subs = [
    {
      _id: new mongoose.Types.ObjectId(),
      user: senderId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/sender-ep',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: memberId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/member-ep',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: mutedId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/muted-ep',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
    {
      _id: new mongoose.Types.ObjectId(),
      user: blockedId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/blocked-ep',
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
    },
  ];

  const origUserFindById = User.findById;
  const origSubFind = PushSubscription.find;
  const origMsgCreate = Message.create;
  const origMsgFindById = Message.findById;
  const origConvoUpdateOne = Conversation.updateOne;

  t.after(() => {
    User.findById = origUserFindById;
    PushSubscription.find = origSubFind;
    Message.create = origMsgCreate;
    Message.findById = origMsgFindById;
    Conversation.updateOne = origConvoUpdateOne;
    setPushSender(null);
    process.env.VAPID_PUBLIC_KEY = prevPub;
    process.env.VAPID_PRIVATE_KEY = prevPriv;
    process.env.VAPID_SUBJECT = prevSubj;
    initPushService({ silent: true });
  });

  User.findById = (id) => ({
    select: async () => userDocs.get(id?.toString()) || null,
  });

  PushSubscription.find = async (filter) =>
    subs.filter((s) => s.user.toString() === filter.user.toString());

  let savedMessages = [];
  Message.create = async (doc) => {
    const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
    savedMessages.push(rec);
    return rec;
  };
  Message.findById = (id) => {
    const rec = savedMessages.find((m) => m._id.toString() === id.toString());
    return {
      populate() {
        return this;
      },
      lean: async () => ({
        ...rec,
        sender: { _id: rec.sender, name: userDocs.get(rec.sender.toString())?.name || 'Alice' },
      }),
    };
  };
  Conversation.updateOne = async () => ({ modifiedCount: 1 });

  const emitted = [];
  const mockIo = {
    to(room) {
      return {
        timeout() {
          return {
            emit(event, payload) {
              emitted.push({ room, event, payload });
            },
          };
        },
        emit(event, payload) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };

  const sentPushes = [];
  setPushSender(async (sub, payloadStr) => {
    sentPushes.push({ endpoint: sub.endpoint, payload: JSON.parse(payloadStr) });
    return { statusCode: 201 };
  });

  // 1. Group message: skips sender and mutedId, sends only to memberId with strict payload
  const groupConvoId = new mongoose.Types.ObjectId();
  const groupConvo = {
    _id: groupConvoId,
    isGroup: true,
    name: 'Project Team',
    members: [senderId, memberId, mutedId],
    mutedBy: [mutedId],
    archivedBy: [],
  };

  await createAndDeliverMessage(mockIo, senderId.toString(), groupConvo, {
    text: '',
    ciphertext: 'SECRET_CIPHERTEXT_MUST_NOT_LEAK',
    iv: 'SECRET_IV',
    isEncrypted: true,
    wrappedKeys: [],
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(sentPushes.length, 1);
  assert.equal(sentPushes[0].endpoint, 'https://fcm.googleapis.com/fcm/send/member-ep');
  assert.deepEqual(sentPushes[0].payload, {
    title: 'Project Team',
    body: 'New message',
    conversationId: groupConvoId.toString(),
    tag: `chat-${groupConvoId.toString()}`,
  });
  assert.equal(Object.keys(sentPushes[0].payload).length, 4);

  // 2. 1-to-1 message where recipient blocked sender: skipped
  sentPushes.length = 0;
  const blockedConvo = {
    _id: new mongoose.Types.ObjectId(),
    isGroup: false,
    members: [senderId, blockedId],
    mutedBy: [],
  };
  const blockedRes = await sendMessagePushNotifications({
    senderId,
    conversation: blockedConvo,
    senderName: 'Alice',
  });
  assert.equal(blockedRes.recipients, 0);
  assert.equal(sentPushes.length, 0);

  // 3. System message does not trigger push
  sentPushes.length = 0;
  await createAndDeliverMessage(mockIo, senderId.toString(), groupConvo, {
    text: 'Alice added Bob',
    isEncrypted: false,
    isSystem: true,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sentPushes.length, 0);

  // 4. Slow / failing push does not block or break message saving or socket delivery
  setPushSender(
    () =>
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Push network timeout')), 30);
      })
  );
  const directConvoId = new mongoose.Types.ObjectId();
  const directConvo = {
    _id: directConvoId,
    isGroup: false,
    members: [senderId, memberId],
    mutedBy: [],
    archivedBy: [],
  };
  const beforeSaveCount = savedMessages.length;
  const beforeEmitCount = emitted.length;
  const delivered = await createAndDeliverMessage(mockIo, senderId.toString(), directConvo, {
    text: 'Hello Bob',
    isEncrypted: false,
  });
  assert.ok(delivered._id);
  assert.equal(savedMessages.length, beforeSaveCount + 1);
  assert.equal(emitted.length, beforeEmitCount + 1);
  await new Promise((r) => setTimeout(r, 50));
});
