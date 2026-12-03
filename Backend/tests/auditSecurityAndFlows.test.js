import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import authRoutes from '../routes/authRoutes.js';
import userRoutes from '../routes/userRoutes.js';
import keyRoutes from '../routes/keyRoutes.js';
import conversationRoutes from '../routes/conversationRoutes.js';
import uploadRoutes from '../routes/uploadRoutes.js';
import initSocket, { createAndDeliverMessage } from '../socket/socketHandler.js';

const dispatchToApp = (app, { method = 'GET', url, headers = {}, body, rawBody } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
    );

    if (rawBody !== undefined) {
      const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
      req.headers['content-length'] = String(buf.byteLength);
      req.push(buf);
    } else if (body !== undefined) {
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
      resolve({
        status: res.statusCode,
        body: parsed,
        headers: typeof res.getHeaders === 'function' ? res.getHeaders() : {},
      });
    };
    res.on('error', reject);
    app(req, res, reject);
  });

const buildMultipartBody = ({ fieldName = 'file', fileName, mimeType, data }) => {
  const boundary = '----EchoAuditBoundary7MA4YWxkTrZu0gW';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const content = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    rawBody: Buffer.concat([head, content, tail]),
  };
};

test('Auth registration, login, duplicate 409, validation 400, atomic keys, legacy migration, and post-password-change JWT acceptance', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'audit-auth-secret';

  const users = [];
  const origFindOne = User.findOne;
  const origCreate = User.create;
  const origFindById = User.findById;
  const origDelete = User.findByIdAndDelete;

  User.findOne = async (query) => {
    if (query.email) return users.find((u) => u.email === query.email) || null;
    if (query.phone) return users.find((u) => u.phone === query.phone) || null;
    return null;
  };
  User.create = async (doc) => {
    const record = {
      _id: new mongoose.Types.ObjectId(),
      avatar: '',
      about: 'Hey there! I am using Chat App',
      publicKey: null,
      keyUpdatedAt: null,
      encryptedPrivateKey: null,
      keySalt: null,
      keyIv: null,
      createdAt: new Date(),
      ...doc,
      async save() {
        return this;
      },
    };
    users.push(record);
    return record;
  };
  User.findById = (id) => {
    const rec = users.find((u) => u._id.toString() === id?.toString()) || null;
    return {
      select(fields) {
        if (!rec) return Promise.resolve(null);
        if (fields === '-password') {
          const { password: _pw, ...rest } = rec;
          return Promise.resolve(rest);
        }
        return Promise.resolve(rec);
      },
      then(resolve, reject) {
        return Promise.resolve(rec).then(resolve, reject);
      },
    };
  };
  User.findByIdAndDelete = async (id) => {
    const idx = users.findIndex((u) => u._id.toString() === id?.toString());
    if (idx !== -1) users.splice(idx, 1);
    return null;
  };

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/auth', authRoutes);

  try {
    const kp = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveKey', 'deriveBits']
    );
    const validPubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);

    // 1. Validation rejections (400) — including invalid publicKey & partial backup (no user created)
    const badPhone = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'alice@example.com',
        phone: '12345',
        password: 'authSecretValue123',
      },
    });
    assert.equal(badPhone.status, 400);

    const shortPw = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'alice@example.com',
        phone: '9876543210',
        password: '123456789',
      },
    });
    assert.equal(shortPw.status, 400);

    const longPw = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'alice@example.com',
        phone: '9876543210',
        password: 'a'.repeat(129),
      },
    });
    assert.equal(longPw.status, 400);

    const badPubKeyRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'alice@example.com',
        phone: '9876543210',
        password: 'authSecretFirst123456==',
        publicKey: { ...validPubJwk, d: 'leaked-private-scalar' },
        encryptedPrivateKey: 'encPriv==',
        keySalt: 'salt==',
        keyIv: 'iv==',
      },
    });
    assert.equal(badPubKeyRes.status, 400);
    assert.equal(users.length, 0);

    const partialBackupRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'alice@example.com',
        phone: '9876543210',
        password: 'authSecretFirst123456==',
        publicKey: validPubJwk,
        encryptedPrivateKey: 'encPriv==',
        keySalt: 'salt==',
      },
    });
    assert.equal(partialBackupRes.status, 400);
    assert.equal(users.length, 0);

    // 2. Valid atomic register stores user + publicKey + backup fields in single request and returns 201
    const regOk = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice',
        email: 'Alice@Example.com',
        phone: '9876543210',
        password: 'authSecretFirst123456==',
        publicKey: validPubJwk,
        encryptedPrivateKey: 'encPrivCipher==',
        keySalt: 'emailSaltB64==',
        keyIv: 'backupIv12B==',
      },
    });
    assert.equal(regOk.status, 201);
    assert.ok(regOk.body.token);
    assert.equal(regOk.body.user.email, 'alice@example.com');
    assert.equal(regOk.body.user.password, undefined);
    assert.equal(users[0].publicKey.x, validPubJwk.x);
    assert.equal(users[0].encryptedPrivateKey, 'encPrivCipher==');
    assert.equal(users[0].keySalt, 'emailSaltB64==');
    assert.equal(users[0].keyIv, 'backupIv12B==');

    // 3. Duplicate email and duplicate phone return 409
    const dupEmail = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice Two',
        email: 'alice@example.com',
        phone: '1112223334',
        password: 'authSecretFirst123456==',
      },
    });
    assert.equal(dupEmail.status, 409);

    const dupPhone = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Bob',
        email: 'bob@example.com',
        phone: '9876543210',
        password: 'authSecretFirst123456==',
      },
    });
    assert.equal(dupPhone.status, 409);

    // 4. Login wrong password -> 401, valid -> 200; legacyPassword ignored when backup exists
    const badLogin = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'alice@example.com', password: 'wrong', legacyPassword: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    const okLogin = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'alice@example.com', password: 'authSecretFirst123456==' },
    });
    assert.equal(okLogin.status, 200);
    const oldJwt = okLogin.body.token;

    // 5. Legacy pre-keyBackup account (encryptedPrivateKey: null, bcrypt(rawPassword)) migrates on login
    const legacyHash = await bcrypt.hash('OldPlainPassword123', 10);
    await User.create({
      name: 'Legacy Bob',
      email: 'legacy@example.com',
      phone: '5556667778',
      password: legacyHash,
      encryptedPrivateKey: null,
    });

    const legacyWithoutFallback = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'legacy@example.com', password: 'derivedAuthSecret44chars==' },
    });
    assert.equal(legacyWithoutFallback.status, 401);

    const legacyWrongFallback = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: {
        email: 'legacy@example.com',
        password: 'derivedAuthSecret44chars==',
        legacyPassword: 'WrongOldPassword',
      },
    });
    assert.equal(legacyWrongFallback.status, 401);
    assert.equal(users[1].password, legacyHash);

    const legacyMigrated = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: {
        email: 'legacy@example.com',
        password: 'derivedAuthSecret44chars==',
        legacyPassword: 'OldPlainPassword123',
      },
    });
    assert.equal(legacyMigrated.status, 200);
    assert.ok(legacyMigrated.body.token);
    assert.equal(await bcrypt.compare('derivedAuthSecret44chars==', users[1].password), true);

    // Subsequent login uses derived authSecret directly without legacyPassword
    const legacyPostMigrate = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'legacy@example.com', password: 'derivedAuthSecret44chars==' },
    });
    assert.equal(legacyPostMigrate.status, 200);

    // 6. Password change increments tokenVersion, invalidates old JWT on REST & Socket.io, and returns working new JWT
    const oversizedPwChange = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/auth/password',
      headers: { Authorization: `Bearer ${oldJwt}` },
      body: {
        currentPassword: 'authSecretFirst123456==',
        newPassword: 'a'.repeat(129),
        encryptedPrivateKey: 'rewrappedPrivCipher==',
        keySalt: 'emailSaltB64==',
        keyIv: 'newIv12Bytes==',
      },
    });
    assert.equal(oversizedPwChange.status, 400);

    const pwChange = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/auth/password',
      headers: { Authorization: `Bearer ${oldJwt}` },
      body: {
        currentPassword: 'authSecretFirst123456==',
        newPassword: 'authSecretSecond654321==',
        encryptedPrivateKey: 'rewrappedPrivCipher==',
        keySalt: 'emailSaltB64==',
        keyIv: 'newIv12Bytes==',
      },
    });
    assert.equal(pwChange.status, 200);
    assert.ok(pwChange.body.token);
    assert.equal(users[0].tokenVersion, 1);
    assert.equal(await bcrypt.compare('authSecretSecond654321==', users[0].password), true);

    const meWithOldJwt = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/auth/me',
      headers: { Authorization: `Bearer ${oldJwt}` },
    });
    assert.equal(meWithOldJwt.status, 401);

    const meWithNewJwt = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/auth/me',
      headers: { Authorization: `Bearer ${pwChange.body.token}` },
    });
    assert.equal(meWithNewJwt.status, 200);

    // Socket.io middleware rejects old JWT and accepts new JWT
    let socketAuthMiddleware = null;
    initSocket({
      use(fn) { socketAuthMiddleware = fn; },
      on() {},
    });
    let oldSocketErr = null;
    await socketAuthMiddleware(
      { handshake: { auth: { token: oldJwt } } },
      (err) => { oldSocketErr = err || null; }
    );
    assert.equal(oldSocketErr?.message, 'Invalid token');

    let newSocketErr = null;
    const newSock = { handshake: { auth: { token: pwChange.body.token } } };
    await socketAuthMiddleware(newSock, (err) => { newSocketErr = err || null; });
    assert.equal(newSocketErr, null);
    assert.equal(newSock.userId, users[0]._id.toString());
  } finally {
    User.findOne = origFindOne;
    User.create = origCreate;
    User.findById = origFindById;
    User.findByIdAndDelete = origDelete;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Upload middleware rejects invalid MIME types and oversized files (>10MB)', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'audit-upload-secret';

  const userId = new mongoose.Types.ObjectId();
  const origFindById = User.findById;
  User.findById = (id) => ({
    select() {
      return Promise.resolve(id?.toString() === userId.toString() ? { _id: userId, name: 'Alice' } : null);
    },
  });

  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/upload', uploadRoutes);

  try {
    const token = jwt.sign({ id: userId.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    // No file -> 400
    const emptyRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/upload',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(emptyRes.status, 400);

    // Disallowed MIME type -> 400
    const badPart = buildMultipartBody({
      fileName: 'malware.exe',
      mimeType: 'application/x-msdownload',
      data: '#!/bin/sh',
    });
    const badMimeRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/upload',
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': badPart.contentType,
      },
      rawBody: badPart.rawBody,
    });
    assert.equal(badMimeRes.status, 400);
    assert.match(badMimeRes.body.message, /not allowed/i);

    // Oversized file (>10 MB) -> 400
    const bigPart = buildMultipartBody({
      fileName: 'big.txt',
      mimeType: 'text/plain',
      data: new Uint8Array(10 * 1024 * 1024 + 10),
    });
    const bigRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/upload',
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': bigPart.contentType,
      },
      rawBody: bigPart.rawBody,
    });
    assert.equal(bigRes.status, 400);
    assert.match(bigRes.body.message, /too large/i);
  } finally {
    User.findById = origFindById;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Conversations: max 3 pins, archive auto-unpins, removeMember cleans pinnedBy/mutedBy/archivedBy, and leaveGroup promotes/cleans up', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'audit-convo-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();

  const convos = [1, 2, 3, 4].map((n) => ({
    _id: new mongoose.Types.ObjectId(),
    isGroup: n === 4,
    name: n === 4 ? 'Team Group' : '',
    members: n === 4 ? [userA, userB, userC] : [userA, userB],
    admins: n === 4 ? [userA] : [],
    pinnedBy: [],
    mutedBy: [],
    archivedBy: [],
    lastMessage: null,
    toObject() {
      return { ...this };
    },
    markModified() {},
    async populate() { return this; },
    async save() { return this; },
  }));

  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice', email: 'a@t.com', avatar: '' }],
    [userB.toString(), { _id: userB, name: 'Bob', email: 'b@t.com', avatar: '' }],
    [userC.toString(), { _id: userC, name: 'Carol', email: 'c@t.com', avatar: '' }],
  ]);

  const origUserFindById = User.findById;
  const origConvoFindById = Conversation.findById;
  const origConvoUpdateOne = Conversation.updateOne;
  const origConvoCount = Conversation.countDocuments;
  const origConvoDelete = Conversation.findByIdAndDelete;
  const origMsgCreate = Message.create;
  const origMsgDeleteMany = Message.deleteMany;

  const deletedConvoIds = [];
  const deletedMessagesConvoIds = [];

  User.findById = (id) => ({
    select() {
      return Promise.resolve(usersMap.get(id?.toString()) || null);
    },
  });
  Conversation.findById = (id) => {
    const c = convos.find((x) => x._id.toString() === id?.toString()) || null;
    const p = Promise.resolve(c);
    p.populate = () => p;
    return p;
  };
  Conversation.countDocuments = async (query) => {
    const uid = query.pinnedBy?.toString();
    return convos.filter((c) => c.pinnedBy.some((p) => p.toString() === uid)).length;
  };
  Conversation.updateOne = async (filter, update) => {
    const c = convos.find((x) => x._id.toString() === filter._id?.toString());
    if (!c) return { acknowledged: false };
    if (update.$addToSet?.pinnedBy) {
      if (!c.pinnedBy.some((id) => id.toString() === update.$addToSet.pinnedBy.toString())) {
        c.pinnedBy.push(update.$addToSet.pinnedBy);
      }
    }
    if (update.$pull?.pinnedBy) {
      c.pinnedBy = c.pinnedBy.filter((id) => id.toString() !== update.$pull.pinnedBy.toString());
    }
    if (update.$addToSet?.archivedBy) {
      if (!c.archivedBy.some((id) => id.toString() === update.$addToSet.archivedBy.toString())) {
        c.archivedBy.push(update.$addToSet.archivedBy);
      }
    }
    if (update.$pull?.archivedBy) {
      c.archivedBy = c.archivedBy.filter((id) => id.toString() !== update.$pull.archivedBy.toString());
    }
    return { acknowledged: true };
  };
  Conversation.findByIdAndDelete = async (id) => {
    deletedConvoIds.push(id.toString());
    return null;
  };
  Message.create = async (doc) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
    async populate() {
      return { ...this, sender: { _id: doc.sender, name: 'User' } };
    },
  });
  Message.deleteMany = async (query) => {
    deletedMessagesConvoIds.push(query.conversationId.toString());
    return { deletedCount: 1 };
  };

  const emitted = [];
  const mockIo = {
    to(room) {
      return { emit(event, payload) { emitted.push({ room, event, payload }); } };
    },
  };

  const app = express();
  app.set('io', mockIo);
  app.use(express.json());
  app.use('/api/conversations', conversationRoutes);

  try {
    const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenB = jwt.sign({ id: userB.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const headersA = { Authorization: `Bearer ${tokenA}` };
    const headersB = { Authorization: `Bearer ${tokenB}` };

    // Pin 3 chats -> 4th fails with 400
    for (let i = 0; i < 3; i += 1) {
      const r = await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[i]._id}/pin`, headers: headersA });
      assert.equal(r.status, 200);
    }
    const pin4 = await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[3]._id}/pin`, headers: headersA });
    assert.equal(pin4.status, 400);

    // Archiving convo 0 automatically unpins it, freeing slot for convo 3
    const arch0 = await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[0]._id}/archive`, headers: headersA });
    assert.equal(arch0.status, 200);
    const pin4After = await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[3]._id}/pin`, headers: headersA });
    assert.equal(pin4After.status, 200);

    // User B pins, mutes, and has archived flag on group chat (convos[3]), then admin User A removes User B
    await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[3]._id}/pin`, headers: headersB });
    convos[3].mutedBy.push(userB);
    convos[3].archivedBy.push(userB);
    const removeB = await dispatchToApp(app, {
      method: 'DELETE',
      url: `/api/conversations/${convos[3]._id}/members/${userB}`,
      headers: headersA,
    });
    assert.equal(removeB.status, 200);
    assert.ok(emitted.some((e) => e.room === userB.toString() && e.event === 'removedFromGroup'));
    const updatedBroadcast = emitted.find((e) => e.event === 'conversationUpdated')?.payload;
    assert.ok(updatedBroadcast);
    assert.equal(updatedBroadcast.pinnedBy, undefined);
    assert.equal(updatedBroadcast.mutedBy, undefined);
    assert.equal(updatedBroadcast.archivedBy, undefined);
    assert.equal(updatedBroadcast.deletedBy, undefined);
    assert.equal(updatedBroadcast.clearedBy, undefined);

    assert.equal(
      convos[3].pinnedBy.some((id) => id.toString() === userB.toString()),
      false,
      'removeMember must clean pinnedBy for removed user'
    );
    assert.equal(
      convos[3].mutedBy.some((id) => id.toString() === userB.toString()),
      false,
      'removeMember must clean mutedBy for removed user'
    );
    assert.equal(
      convos[3].archivedBy.some((id) => id.toString() === userB.toString()),
      false,
      'removeMember must clean archivedBy for removed user'
    );

    // Last admin (User A) leaves group -> User C auto-promoted to admin
    const leaveA = await dispatchToApp(app, { method: 'PUT', url: `/api/conversations/${convos[3]._id}/leave`, headers: headersA });
    assert.equal(leaveA.status, 200);
    assert.deepEqual(convos[3].admins.map((x) => x.toString()), [userC.toString()]);

    // Last remaining member (User C) leaves -> group and messages deleted
    const tokenC = jwt.sign({ id: userC.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const leaveC = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${convos[3]._id}/leave`,
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(leaveC.status, 200);
    assert.ok(deletedMessagesConvoIds.includes(convos[3]._id.toString()));
    assert.ok(deletedConvoIds.includes(convos[3]._id.toString()));
  } finally {
    User.findById = origUserFindById;
    Conversation.findById = origConvoFindById;
    Conversation.updateOne = origConvoUpdateOne;
    Conversation.countDocuments = origConvoCount;
    Conversation.findByIdAndDelete = origConvoDelete;
    Message.create = origMsgCreate;
    Message.deleteMany = origMsgDeleteMany;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Socket audit: scoped multi-tab presence, offline catch-up, editMessage gaps, forwardMessage E2EE bug, reactions, stars & delete cleanup', async () => {
  const prevCloud = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = 'audit-cloud';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const outsider = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();
  const convoAB = new mongoose.Types.ObjectId();
  const convoOther = new mongoose.Types.ObjectId();
  const convoGroup = new mongoose.Types.ObjectId();

  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice', blockedUsers: [], lastSeen: null }],
    [userB.toString(), { _id: userB, name: 'Bob', blockedUsers: [], lastSeen: null }],
    [outsider.toString(), { _id: outsider, name: 'Eve', blockedUsers: [], lastSeen: null }],
    [userC.toString(), { _id: userC, name: 'Carol', blockedUsers: [], lastSeen: null }],
  ]);

  const convos = [
    { _id: convoAB, isGroup: false, members: [userA, userB], archivedBy: [userB], mutedBy: [] },
    { _id: convoOther, isGroup: false, members: [userA, outsider], archivedBy: [], mutedBy: [] },
    { _id: convoGroup, isGroup: true, members: [userA, userB, userC], archivedBy: [], mutedBy: [] },
  ];

  // Seed one pending offline message from Bob to Alice
  const offlineMsgId = new mongoose.Types.ObjectId();
  const storedMessages = [
    {
      _id: offlineMsgId,
      conversationId: convoAB,
      sender: userB,
      text: 'Sent while Alice offline',
      isEncrypted: false,
      isDeleted: false,
      isSystem: false,
      reactions: [],
      starredBy: [],
      deliveredTo: [userB],
      readBy: [userB],
      createdAt: new Date(),
    },
  ];

  const origUserFindById = User.findById;
  const origUserUpdate = User.findByIdAndUpdate;
  const origConvoFind = Conversation.find;
  const origConvoFindById = Conversation.findById;
  const origConvoUpdateOne = Conversation.updateOne;
  const origMsgCreate = Message.create;
  const origMsgFind = Message.find;
  const origMsgFindOne = Message.findOne;
  const origMsgFindById = Message.findById;
  const origMsgUpdateOne = Message.updateOne;
  const origMsgUpdateMany = Message.updateMany;
  const origMsgCount = Message.countDocuments;

  User.findById = (id) => ({
    select() {
      return Promise.resolve(usersMap.get(id?.toString()) || null);
    },
  });
  User.findByIdAndUpdate = async (id, update) => {
    const u = usersMap.get(id?.toString());
    if (u && update.lastSeen) u.lastSeen = update.lastSeen;
    return u;
  };
  Conversation.find = (query) => {
    const targetIds = query?.members?.$in
      ? query.members.$in.map((x) => x.toString())
      : query?.members
        ? [query.members.toString()]
        : [];
    const matched = convos.filter((c) =>
      c.members.some((m) => targetIds.includes(m.toString()))
    );
    return {
      select() {
        return { async lean() { return matched; } };
      },
    };
  };
  Conversation.findById = (id) => ({
    select() {
      return {
        async lean() {
          return convos.find((c) => c._id.toString() === id?.toString()) || null;
        },
      };
    },
  });
  Conversation.updateOne = async (filter, update) => {
    const c = convos.find((x) => x._id.toString() === filter._id?.toString());
    if (c && update.$pull?.archivedBy?.$in) {
      const pullSet = new Set(update.$pull.archivedBy.$in.map((x) => x.toString()));
      c.archivedBy = c.archivedBy.filter((x) => !pullSet.has(x.toString()));
    }
    return { acknowledged: true };
  };
  Message.create = async (doc) => {
    const saved = {
      _id: new mongoose.Types.ObjectId(),
      ...doc,
      reactions: doc.reactions || [],
      starredBy: doc.starredBy || [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    storedMessages.push(saved);
    return saved;
  };
  Message.find = (query) => {
    const convoIds = (query?.conversationId?.$in || []).map((x) => x.toString());
    const excludedSender = query?.sender?.$ne?.toString();
    const notDeliveredTo = query?.deliveredTo?.$ne?.toString();
    const matched = storedMessages.filter(
      (m) =>
        convoIds.includes(m.conversationId.toString()) &&
        m.sender.toString() !== excludedSender &&
        !m.deliveredTo.some((d) => d.toString() === notDeliveredTo)
    );
    return {
      select() {
        return { async lean() { return matched; } };
      },
    };
  };
  Message.findOne = () => ({
    populate() { return this; },
    async lean() { return null; },
  });
  Message.findById = (id) => {
    const doc = storedMessages.find((m) => m._id.toString() === id?.toString()) || null;
    const withSave = doc
      ? {
          ...doc,
          async save() {
            const idx = storedMessages.findIndex((m) => m._id.toString() === doc._id.toString());
            if (idx !== -1) storedMessages[idx] = { ...this };
            return this;
          },
        }
      : null;
    const chain = {
      populate() { return chain; },
      async lean() {
        return doc ? { ...doc, sender: { _id: doc.sender, name: 'User' }, replyTo: null } : null;
      },
      then(resolve, reject) {
        return Promise.resolve(withSave).then(resolve, reject);
      },
    };
    return chain;
  };
  Message.updateOne = async (filter, update) => {
    const m = storedMessages.find((x) => x._id.toString() === filter._id?.toString());
    if (!m) return { acknowledged: false };
    if (update.$addToSet?.starredBy) {
      if (!m.starredBy.some((id) => id.toString() === update.$addToSet.starredBy.toString())) {
        m.starredBy.push(update.$addToSet.starredBy);
      }
    }
    if (update.$pull?.starredBy) {
      m.starredBy = m.starredBy.filter((id) => id.toString() !== update.$pull.starredBy.toString());
    }
    return { acknowledged: true };
  };
  Message.updateMany = async (filter, update) => {
    let modifiedCount = 0;
    if (filter._id?.$in && update.$addToSet?.deliveredTo) {
      const ids = new Set(filter._id.$in.map((x) => x.toString()));
      storedMessages.forEach((m) => {
        if (ids.has(m._id.toString())) {
          m.deliveredTo.push(update.$addToSet.deliveredTo);
          modifiedCount += 1;
        }
      });
    } else if (filter.conversationId && update.$addToSet?.readBy) {
      const uid = update.$addToSet.readBy.toString();
      storedMessages.forEach((m) => {
        if (
          m.conversationId.toString() === filter.conversationId.toString() &&
          !m.readBy.some((r) => r.toString() === uid)
        ) {
          m.readBy.push(uid);
          modifiedCount += 1;
        }
      });
    }
    return { modifiedCount };
  };
  Message.countDocuments = async () => 1;

  const emitted = [];
  const mockIo = {
    use() {},
    on(event, fn) {
      if (event === 'connection') mockIo._onConnection = fn;
    },
    to(room) {
      return {
        timeout() {
          return { emit(event, payload) { emitted.push({ room, event, payload }); } };
        },
        emit(event, payload) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };

  initSocket(mockIo);
  const handlersB1 = {};
  const handlersB2 = {};
  const handlersA = {};

  // Bob connects 2 tabs
  await mockIo._onConnection({
    userId: userB.toString(),
    userName: 'Bob',
    join() {},
    on(event, fn) { handlersB1[event] = fn; },
  });
  await mockIo._onConnection({
    userId: userB.toString(),
    userName: 'Bob',
    join() {},
    on(event, fn) { handlersB2[event] = fn; },
  });

  // Alice connects -> triggers markPendingAsDelivered (fire-and-forget)
  await mockIo._onConnection({
    userId: userA.toString(),
    userName: 'Alice',
    join() {},
    on(event, fn) { handlersA[event] = fn; },
  });
  await new Promise((r) => setTimeout(r, 20));

  try {
    // Offline delivery catch-up emitted to Bob
    const catchupDelivered = emitted.find(
      (e) =>
        e.room === userB.toString() &&
        e.event === 'messageDelivered' &&
        e.payload.messageId.toString() === offlineMsgId.toString()
    );
    assert.ok(catchupDelivered);

    // Multi-tab disconnect: Bob closes tab 1 -> still online, NO userLastSeen emitted
    emitted.length = 0;
    await handlersB1.disconnect();
    assert.equal(emitted.some((e) => e.event === 'userLastSeen'), false);

    // Bob closes tab 2 -> userLastSeen emitted to Alice (shared chat), NOT to Eve (unrelated to Bob)
    await handlersB2.disconnect();
    assert.equal(
      emitted.some((e) => e.room === userA.toString() && e.event === 'userLastSeen'),
      true
    );
    assert.equal(
      emitted.some((e) => e.room === outsider.toString() && e.event === 'userLastSeen'),
      false
    );

    // Alice sends E2EE message -> unarchives convoAB for Bob (unmuted)
    let encAck = null;
    await handlersA.sendMessage(
      {
        conversationId: convoAB.toString(),
        isEncrypted: true,
        ciphertext: 'secretCipher==',
        iv: 'iv12bytes==',
      },
      (res) => { encAck = res; }
    );
    assert.equal(encAck.success, true);
    assert.equal(convos[0].archivedBy.length, 0);

    // Reject forwarding an E2EE text message with empty/legacy unencrypted payload
    let rejectEmptyFwd = null;
    await handlersA.forwardMessage(
      { messageId: encAck.message._id.toString(), conversationIds: [convoOther.toString()] },
      (res) => { rejectEmptyFwd = res; }
    );
    assert.equal(rejectEmptyFwd.success, true);
    assert.equal(rejectEmptyFwd.results[0].success, false);
    assert.match(rejectEmptyFwd.results[0].message, /cannot be empty/i);

    // Reject forwarding an E2EE group message missing wrappedKeys, while accepting valid 1-to-1 + group E2EE targets
    let fwdRes = null;
    await handlersA.forwardMessage(
      {
        messageId: encAck.message._id.toString(),
        targets: [
          {
            conversationId: convoOther.toString(),
            isEncrypted: true,
            ciphertext: 'reEncryptedDirectCipher==',
            iv: 'directIv12B==',
          },
          {
            conversationId: convoGroup.toString(),
            isEncrypted: true,
            ciphertext: 'reEncryptedGroupCipher==',
            iv: 'groupIv12B==',
          },
        ],
      },
      (res) => { fwdRes = res; }
    );
    assert.equal(fwdRes.success, true);
    assert.equal(fwdRes.results[0].success, true);
    assert.equal(fwdRes.results[0].message.isEncrypted, true);
    assert.equal(fwdRes.results[0].message.text, '');
    assert.equal(fwdRes.results[0].message.ciphertext, 'reEncryptedDirectCipher==');
    assert.equal(fwdRes.results[0].message.forwarded, true);
    assert.equal(fwdRes.results[1].success, false);
    assert.match(fwdRes.results[1].message, /wrapped key/i);

    let fwdGroupOk = null;
    await handlersA.forwardMessage(
      {
        messageId: encAck.message._id.toString(),
        targets: [
          {
            conversationId: convoGroup.toString(),
            isEncrypted: true,
            ciphertext: 'reEncryptedGroupCipher==',
            iv: 'groupIv12B==',
            wrappedKeys: [
              { userId: userA.toString(), wrappedKey: 'wkA==', iv: 'ivA==' },
              { userId: userC.toString(), wrappedKey: 'wkC==', iv: 'ivC==' },
            ],
          },
        ],
      },
      (res) => { fwdGroupOk = res; }
    );
    assert.equal(fwdGroupOk.success, true);
    assert.equal(fwdGroupOk.results[0].success, true);
    assert.equal(fwdGroupOk.results[0].message.isEncrypted, true);
    assert.equal(fwdGroupOk.results[0].message.wrappedKeys.length, 2);
    assert.equal(fwdGroupOk.results[0].message.forwarded, true);

    // Non-encrypted plaintext and attachment forwards remain backward compatible
    const voiceMsg = await Message.create({
      conversationId: convoAB,
      sender: userA,
      text: '',
      isEncrypted: false,
      isDeleted: false,
      isSystem: false,
      attachment: {
        url: 'https://res.cloudinary.com/audit-cloud/video/upload/v1/voice.webm',
        publicId: 'chat-app/voice',
        resourceType: 'video',
        kind: 'audio',
        name: 'voice.webm',
        size: 1234,
        mimeType: 'audio/webm',
        duration: 4,
        waveform: [10, 40, 80, 20],
      },
    });
    let fwdAttachRes = null;
    await handlersA.forwardMessage(
      {
        messageId: voiceMsg._id.toString(),
        targets: [{ conversationId: convoOther.toString(), isEncrypted: false }],
      },
      (res) => { fwdAttachRes = res; }
    );
    assert.equal(fwdAttachRes.success, true);
    assert.equal(fwdAttachRes.results[0].success, true);
    assert.equal(fwdAttachRes.results[0].message.forwarded, true);
    assert.equal(fwdAttachRes.results[0].message.attachment.kind, 'audio');

    // Reject editing an encrypted message on the server
    let editEncAck = null;
    await handlersA.editMessage(
      { messageId: encAck.message._id.toString(), text: 'Forced plaintext overwrite' },
      (res) => { editEncAck = res; }
    );
    assert.equal(editEncAck.success, false);
    assert.match(editEncAck.message, /Encrypted messages cannot be edited/i);

    // Reject wrappedKeys on 1-to-1 sendMessage and non-member userIds on group sendMessage
    let directWrappedAck = null;
    await handlersA.sendMessage(
      {
        conversationId: convoAB.toString(),
        isEncrypted: true,
        ciphertext: 'cipher==',
        iv: 'iv12B==',
        wrappedKeys: [{ userId: userA.toString(), wrappedKey: 'wk==', iv: 'iv==' }],
      },
      (res) => { directWrappedAck = res; }
    );
    assert.equal(directWrappedAck.success, false);

    let nonMemberGroupAck = null;
    await handlersA.sendMessage(
      {
        conversationId: convoGroup.toString(),
        isEncrypted: true,
        ciphertext: 'cipher==',
        iv: 'iv12B==',
        wrappedKeys: [
          { userId: userA.toString(), wrappedKey: 'wkA==', iv: 'ivA==' },
          { userId: outsider.toString(), wrappedKey: 'wkE==', iv: 'ivE==' },
        ],
      },
      (res) => { nonMemberGroupAck = res; }
    );
    assert.equal(nonMemberGroupAck.success, false);
    assert.match(nonMemberGroupAck.message, /conversation member/i);

    // React, private star, and delete scrubbing
    let reactAck = null;
    await handlersA.reactToMessage({ messageId: offlineMsgId.toString(), emoji: '👍' }, (r) => { reactAck = r; });
    assert.equal(reactAck.success, true);
    assert.equal(storedMessages[0].reactions.length, 1);

    let starAck = null;
    await handlersA.starMessage({ messageId: offlineMsgId.toString() }, (r) => { starAck = r; });
    assert.equal(starAck.success, true);
    assert.equal(starAck.isStarred, true);
    assert.equal(emitted.some((e) => e.room === userB.toString() && e.event === 'messageStarred'), false);

    let delAck = null;
    await handlersA.deleteMessage({ messageId: encAck.message._id.toString() }, (r) => { delAck = r; });
    assert.equal(delAck.success, true);
    const deletedDoc = storedMessages.find((m) => m._id.toString() === encAck.message._id.toString());
    assert.equal(deletedDoc.isDeleted, true);
    assert.equal(deletedDoc.ciphertext, null);
    assert.equal(deletedDoc.isEncrypted, false);
  } finally {
    User.findById = origUserFindById;
    User.findByIdAndUpdate = origUserUpdate;
    Conversation.find = origConvoFind;
    Conversation.findById = origConvoFindById;
    Conversation.updateOne = origConvoUpdateOne;
    Message.create = origMsgCreate;
    Message.find = origMsgFind;
    Message.findOne = origMsgFindOne;
    Message.findById = origMsgFindById;
    Message.updateOne = origMsgUpdateOne;
    Message.updateMany = origMsgUpdateMany;
    Message.countDocuments = origMsgCount;
    if (prevCloud === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = prevCloud;
  }
});

test('POST /api/conversations returns computed per-user flags without private arrays, and rate limiters protect key/search/group routes', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'audit-flags-ratelimit-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();
  const directConvoId = new mongoose.Types.ObjectId();

  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice', email: 'a@test.com', avatar: '', publicKey: null, async save() { return this; } }],
    [userB.toString(), { _id: userB, name: 'Bob', email: 'b@test.com', avatar: '', publicKey: null, async save() { return this; } }],
    [userC.toString(), { _id: userC, name: 'Carol', email: 'c@test.com', avatar: '', publicKey: null, async save() { return this; } }],
  ]);

  const directConvo = {
    _id: directConvoId,
    isGroup: false,
    members: [userA, userB],
    pinnedBy: [userA],
    mutedBy: [userA],
    archivedBy: [],
    deletedBy: [],
    clearedBy: [],
    lastMessage: null,
    toObject() {
      return { ...this };
    },
  };

  const origUserFindById = User.findById;
  const origUserFind = User.find;
  const origConvoFindOne = Conversation.findOne;
  const origConvoCreate = Conversation.create;
  const origMsgCreate = Message.create;

  User.findById = (id) => {
    const rec = usersMap.get(id?.toString()) || null;
    const p = Promise.resolve(rec);
    p.select = () => Promise.resolve(rec);
    return p;
  };
  User.find = () => ({
    select() {
      return {
        sort() { return this; },
        limit() { return this; },
        async lean() { return []; },
        then(resolve, reject) {
          return Promise.resolve([usersMap.get(userB.toString()), usersMap.get(userC.toString())]).then(resolve, reject);
        },
      };
    },
  });
  Conversation.findOne = () => ({
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(directConvo).then(resolve, reject); },
  });
  Conversation.create = async (doc) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
    pinnedBy: [],
    mutedBy: [],
    archivedBy: [],
    deletedBy: [],
    clearedBy: [],
    async save() { return this; },
    async populate() { return this; },
    toObject() { return { ...this }; },
  });
  Message.create = async (doc) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
    async populate() { return this; },
  });

  const emitted = [];
  const app = express();
  app.set('trust proxy', 1);
  app.set('io', {
    to(room) { return { emit(event, payload) { emitted.push({ room, event, payload }); } }; },
  });
  app.use(express.json());
  app.use('/api/users', userRoutes);
  app.use('/api/keys', keyRoutes);
  app.use('/api/conversations', conversationRoutes);

  try {
    const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const headers = { Authorization: `Bearer ${tokenA}` };

    // 1. Existing 1-to-1 conversation computes isPinned/isMuted/isArchived and strips private arrays
    const existingRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/conversations',
      headers,
      body: { userId: userB.toString() },
    });
    assert.equal(existingRes.status, 200);
    assert.equal(existingRes.body.isPinned, true);
    assert.equal(existingRes.body.isMuted, true);
    assert.equal(existingRes.body.isArchived, false);
    assert.equal(existingRes.body.pinnedBy, undefined);
    assert.equal(existingRes.body.mutedBy, undefined);
    assert.equal(existingRes.body.archivedBy, undefined);
    assert.equal(existingRes.body.deletedBy, undefined);
    assert.equal(existingRes.body.clearedBy, undefined);

    // 2. Rate limit headers active on GET /api/users, PUT /api/users/public-key, PUT /api/keys/backup, POST /api/conversations/group
    const usersSearchRes = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/users',
      headers,
    });
    assert.equal(usersSearchRes.status, 200);
    assert.ok(usersSearchRes.headers['ratelimit-limit'] || usersSearchRes.headers['ratelimit-policy']);

    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const pubKeyRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/users/public-key',
      headers,
      body: { publicKey: pubJwk },
    });
    assert.equal(pubKeyRes.status, 200);
    assert.ok(pubKeyRes.headers['ratelimit-limit'] || pubKeyRes.headers['ratelimit-policy']);

    const backupRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/keys/backup',
      headers,
      body: { encryptedPrivateKey: 'cipher==', keySalt: 'salt==', keyIv: 'iv==' },
    });
    assert.equal(backupRes.status, 200);
    assert.ok(backupRes.headers['ratelimit-limit'] || backupRes.headers['ratelimit-policy']);

    const groupCreateRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/conversations/group',
      headers,
      body: { name: 'Sanitized Group', memberIds: [userB.toString(), userC.toString()] },
    });
    assert.equal(groupCreateRes.status, 201);
    assert.ok(groupCreateRes.headers['ratelimit-limit'] || groupCreateRes.headers['ratelimit-policy']);
    assert.equal(groupCreateRes.body.pinnedBy, undefined);
    assert.equal(groupCreateRes.body.mutedBy, undefined);
    const newGroupEvt = emitted.find((e) => e.event === 'newConversation')?.payload;
    assert.ok(newGroupEvt);
    assert.equal(newGroupEvt.pinnedBy, undefined);
    assert.equal(newGroupEvt.mutedBy, undefined);
  } finally {
    User.findById = origUserFindById;
    User.find = origUserFind;
    Conversation.findOne = origConvoFindOne;
    Conversation.create = origConvoCreate;
    Message.create = origMsgCreate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Phase 3: getMyConversations excludes isDeleted messages, multi-tab ack marks delivery if 1 tab responds, and new chats sync presence', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'audit-phase3-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();
  const carolLastSeen = new Date('2026-12-01T10:00:00Z');
  const existingConvoId = new mongoose.Types.ObjectId();

  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice', email: 'a@test.com', avatar: '', lastSeen: null }],
    [userB.toString(), { _id: userB, name: 'Bob', email: 'b@test.com', avatar: '', lastSeen: null }],
    [userC.toString(), { _id: userC, name: 'Carol', email: 'c@test.com', avatar: '', lastSeen: carolLastSeen }],
  ]);

  const storedConvos = [
    {
      _id: existingConvoId,
      isGroup: false,
      members: [userA, userC],
      admins: [],
      pinnedBy: [],
      mutedBy: [],
      archivedBy: [],
      deletedBy: [],
      clearedBy: [],
      lastMessage: null,
      updatedAt: new Date(),
    },
  ];

  const storedMessages = [
    {
      _id: new mongoose.Types.ObjectId(),
      conversationId: existingConvoId,
      sender: userC,
      text: 'Active unread',
      readBy: [userC],
      deliveredTo: [userC],
      isDeleted: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      conversationId: existingConvoId,
      sender: userC,
      text: '',
      readBy: [userC],
      deliveredTo: [userC],
      isDeleted: true,
    },
  ];

  const deliveredUpdates = [];
  let aggregateMatchStage = null;

  const origUserFindById = User.findById;
  const origUserFind = User.find;
  const origUserUpdate = User.findByIdAndUpdate;
  const origConvoFind = Conversation.find;
  const origConvoFindOne = Conversation.findOne;
  const origConvoCreate = Conversation.create;
  const origConvoUpdateOne = Conversation.updateOne;
  const origMsgAggregate = Message.aggregate;
  const origMsgCreate = Message.create;
  const origMsgFindById = Message.findById;
  const origMsgUpdateOne = Message.updateOne;
  const origMsgFind = Message.find;
  const origMsgUpdateMany = Message.updateMany;

  User.findById = (id) => {
    const rec = usersMap.get(id?.toString()) || null;
    const p = Promise.resolve(rec);
    p.select = () => Promise.resolve(rec);
    return p;
  };
  User.find = () => ({
    select() {
      return Promise.resolve([usersMap.get(userB.toString()), usersMap.get(userC.toString())]);
    },
  });
  User.findByIdAndUpdate = async () => null;

  Conversation.find = (query) => {
    const targetIds = query?.members?.$in
      ? query.members.$in.map((x) => x.toString())
      : [query?.members?.toString()].filter(Boolean);
    let shouldPopulateMembers = false;
    const getMatched = () =>
      storedConvos
        .filter((c) => c.members.some((m) => targetIds.includes((m._id || m).toString())))
        .map((c) => ({
          ...c,
          members: shouldPopulateMembers
            ? c.members.map((m) => usersMap.get((m._id || m).toString()) || m)
            : c.members.map((m) => m._id || m),
        }));
    const chain = {
      select() { return chain; },
      populate(field) {
        if (field === 'members') shouldPopulateMembers = true;
        return chain;
      },
      sort() { return chain; },
      async lean() { return getMatched(); },
      then(resolve, reject) { return Promise.resolve(getMatched()).then(resolve, reject); },
    };
    return chain;
  };
  Conversation.findOne = () => ({
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(null).then(resolve, reject); },
  });
  Conversation.create = async (doc) => {
    const created = {
      _id: new mongoose.Types.ObjectId(),
      ...doc,
      pinnedBy: [],
      mutedBy: [],
      archivedBy: [],
      deletedBy: [],
      clearedBy: [],
      lastMessage: null,
      updatedAt: new Date(),
      async save() { return this; },
      async populate() {
        this.members = this.members.map((m) => usersMap.get((m._id || m).toString()) || m);
        return this;
      },
      toObject() { return { ...this }; },
    };
    storedConvos.push(created);
    return created;
  };
  Conversation.updateOne = async () => ({ acknowledged: true });

  Message.aggregate = async (pipeline) => {
    aggregateMatchStage = pipeline[0]?.$match || null;
    const unread = storedMessages.filter(
      (m) =>
        !m.isDeleted &&
        !m.readBy.some((id) => id.toString() === userA.toString())
    );
    return [{ _id: existingConvoId, count: unread.length }];
  };
  Message.create = async (doc) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
    createdAt: new Date(),
    async populate() { return this; },
  });
  Message.findById = (id) => ({
    populate() { return this; },
    async lean() {
      return {
        _id: id,
        conversationId: existingConvoId,
        sender: { _id: userA, name: 'Alice' },
        text: 'Hello multi-tab',
      };
    },
  });
  Message.updateOne = async (filter, update) => {
    deliveredUpdates.push({ filter, update });
    return { modifiedCount: 1 };
  };
  Message.find = () => ({
    select() { return { async lean() { return []; } }; },
  });
  Message.updateMany = async () => ({ modifiedCount: 0 });

  const emitted = [];
  const mockIo = {
    use() {},
    on(event, fn) {
      if (event === 'connection') mockIo._onConnection = fn;
    },
    to(room) {
      return {
        timeout() {
          return {
            emit(event, payload, ack) {
              emitted.push({ room, event, payload });
              if (typeof ack === 'function') {
                if (room === userB.toString()) {
                  // Simulate 1 tab timing out (err set) + 1 tab acking (responses non-empty)
                  ack(new Error('operation has timed out'), [{ received: true }]);
                } else {
                  // Offline / no tab responded
                  ack(null, []);
                }
              }
            },
          };
        },
        emit(event, payload) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };

  initSocket(mockIo);
  const handlersA = {};
  const handlersB = {};
  await mockIo._onConnection({
    userId: userA.toString(),
    userName: 'Alice',
    join() {},
    on(event, fn) { handlersA[event] = fn; },
  });
  await mockIo._onConnection({
    userId: userB.toString(),
    userName: 'Bob',
    join() {},
    on(event, fn) { handlersB[event] = fn; },
  });

  const app = express();
  app.set('trust proxy', 1);
  app.set('io', mockIo);
  app.use(express.json());
  app.use('/api/conversations', conversationRoutes);

  try {
    const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const headersA = { Authorization: `Bearer ${tokenA}` };

    // 1. Unread aggregation filters out isDeleted: true messages
    const listRes = await dispatchToApp(app, { method: 'GET', url: '/api/conversations', headers: headersA });
    assert.equal(listRes.status, 200);
    assert.deepEqual(aggregateMatchStage.isDeleted, { $ne: true });
    assert.equal(listRes.body[0].unreadCount, 1);

    // 2. Multi-tab delivery ack marks delivered for userB (1 tab acked + 1 timed out), NOT for userC (empty ack array)
    await createAndDeliverMessage(
      mockIo,
      userA.toString(),
      { _id: existingConvoId, members: [userA, userB, userC], mutedBy: [], archivedBy: [] },
      { text: 'Hello multi-tab' }
    );
    assert.equal(deliveredUpdates.length, 1);
    assert.equal(deliveredUpdates[0].update.$addToSet.deliveredTo, userB.toString());
    assert.equal(
      emitted.filter((e) => e.room === userA.toString() && e.event === 'messageDelivered').length,
      1
    );

    // 3. New 1-to-1 and group creation immediately sync onlineUsers and offline userLastSeen
    const beforeDirectCount = emitted.length;
    const directCreateRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/conversations',
      headers: headersA,
      body: { userId: userB.toString() },
    });
    assert.equal(directCreateRes.status, 201);
    const directEvents = emitted.slice(beforeDirectCount);
    const aliceOnlineDirect = directEvents.find((e) => e.room === userA.toString() && e.event === 'onlineUsers');
    const bobOnlineDirect = directEvents.find((e) => e.room === userB.toString() && e.event === 'onlineUsers');
    assert.ok(aliceOnlineDirect?.payload.includes(userB.toString()));
    assert.ok(bobOnlineDirect?.payload.includes(userA.toString()));

    const beforeGroupCount = emitted.length;
    const groupCreateRes = await dispatchToApp(app, {
      method: 'POST',
      url: '/api/conversations/group',
      headers: headersA,
      body: { name: 'Presence Group', memberIds: [userB.toString(), userC.toString()] },
    });
    assert.equal(groupCreateRes.status, 201);
    const groupEvents = emitted.slice(beforeGroupCount);
    const carolLastSeenForA = groupEvents.find(
      (e) => e.room === userA.toString() && e.event === 'userLastSeen' && e.payload.userId === userC.toString()
    );
    assert.ok(carolLastSeenForA);
  } finally {
    await handlersA.disconnect?.();
    await handlersB.disconnect?.();
    User.findById = origUserFindById;
    User.find = origUserFind;
    User.findByIdAndUpdate = origUserUpdate;
    Conversation.find = origConvoFind;
    Conversation.findOne = origConvoFindOne;
    Conversation.create = origConvoCreate;
    Conversation.updateOne = origConvoUpdateOne;
    Message.aggregate = origMsgAggregate;
    Message.create = origMsgCreate;
    Message.findById = origMsgFindById;
    Message.updateOne = origMsgUpdateOne;
    Message.find = origMsgFind;
    Message.updateMany = origMsgUpdateMany;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});
