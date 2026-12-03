import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import userRoutes from '../routes/userRoutes.js';
import messageRoutes from '../routes/messageRoutes.js';
import keyRoutes from '../routes/keyRoutes.js';
import authRoutes from '../routes/authRoutes.js';
import bcrypt from 'bcryptjs';
import initSocket, { createAndDeliverMessage } from '../socket/socketHandler.js';
import { validatePublicJwk } from '../utils/keyValidation.js';
import { validateSendMessagePayload } from '../utils/messageValidation.js';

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
      resolve({ status: res.statusCode, body: parsed });
    };

    app(req, res, reject);
  });

const createTestPublicJwk = async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  );
  return crypto.subtle.exportKey('jwk', keyPair.publicKey);
};

test('validatePublicJwk accepts valid ECDH P-256 JWK and strips unexpected fields', async () => {
  const validJwk = await createTestPublicJwk();
  const result = validatePublicJwk({ ...validJwk, extraField: 'ignore-me' });

  assert.equal(result.valid, true);
  assert.equal(result.sanitized.kty, 'EC');
  assert.equal(result.sanitized.crv, 'P-256');
  assert.equal(result.sanitized.x, validJwk.x);
  assert.equal(result.sanitized.y, validJwk.y);
  assert.equal('extraField' in result.sanitized, false);
});

test('validatePublicJwk rejects private key fields and malformed payloads', async () => {
  const validJwk = await createTestPublicJwk();

  const withPrivateD = validatePublicJwk({ ...validJwk, d: 'secret-private-scalar' });
  assert.equal(withPrivateD.valid, false);
  assert.match(withPrivateD.message, /Private key/i);

  const wrongCurve = validatePublicJwk({ ...validJwk, crv: 'P-384' });
  assert.equal(wrongCurve.valid, false);

  const nonObject = validatePublicJwk('not-a-jwk');
  assert.equal(nonObject.valid, false);
});

test('PUT /api/users/public-key and GET /api/users/:userId/public-key endpoints work end-to-end', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-e2ee-secret';

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const missingUserId = new mongoose.Types.ObjectId();

  const usersStore = new Map([
    [
      userAId.toString(),
      {
        _id: userAId,
        name: 'Alice',
        publicKey: null,
        keyUpdatedAt: null,
        async save() {
          usersStore.set(this._id.toString(), this);
          return this;
        },
      },
    ],
    [
      userBId.toString(),
      {
        _id: userBId,
        name: 'Bob',
        publicKey: null,
        keyUpdatedAt: null,
      },
    ],
  ]);

  const originalFindById = User.findById;
  User.findById = (id) => {
    const key = id?.toString();
    const record = usersStore.get(key) || null;
    return {
      select() {
        return {
          async lean() {
            return record ? { ...record } : null;
          },
          then(resolve, reject) {
            return Promise.resolve(record).then(resolve, reject);
          },
        };
      },
    };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/users', userRoutes);

  try {
    const tokenA = jwt.sign({ id: userAId.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    // Unauthenticated request should fail with 401
    const unauthRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/users/public-key',
      body: { publicKey: await createTestPublicJwk() },
    });
    assert.equal(unauthRes.status, 401);

    // Uploading a JWK with private field `d` should be rejected with 400
    const jwkA = await createTestPublicJwk();
    const privateRejectRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/users/public-key',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { publicKey: { ...jwkA, d: 'leaked-private-key' } },
    });
    assert.equal(privateRejectRes.status, 400);

    // Valid upload should succeed and persist publicKey + keyUpdatedAt
    const putRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/users/public-key',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { publicKey: jwkA },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.body.userId, userAId.toString());
    assert.equal(putRes.body.publicKey.x, jwkA.x);
    assert.ok(putRes.body.keyUpdatedAt);

    // Fetching userA's public key returns stored key
    const getARes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/users/${userAId.toString()}/public-key`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(getARes.status, 200);
    assert.equal(getARes.body.userId, userAId.toString());
    assert.equal(getARes.body.publicKey.y, jwkA.y);
    assert.ok(getARes.body.keyUpdatedAt);

    // Fetching legacy userB (no key yet) returns null fields cleanly
    const getBRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/users/${userBId.toString()}/public-key`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(getBRes.status, 200);
    assert.equal(getBRes.body.userId, userBId.toString());
    assert.equal(getBRes.body.publicKey, null);
    assert.equal(getBRes.body.keyUpdatedAt, null);

    // Fetching unknown or invalid userId returns 404
    const notFoundRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/users/${missingUserId.toString()}/public-key`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notFoundRes.status, 404);

    const invalidIdRes = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/users/not-an-object-id/public-key',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(invalidIdRes.status, 404);
  } finally {
    User.findById = originalFindById;
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});

test('validateSendMessagePayload validates encrypted vs plaintext payloads', () => {
  const validEncrypted = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'abcCipher==',
    iv: 'defIv==',
  });
  assert.deepEqual(validEncrypted, {
    valid: true,
    isEncrypted: true,
    text: '',
    ciphertext: 'abcCipher==',
    iv: 'defIv==',
  });

  const missingCiphertext = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: '',
    iv: 'defIv==',
  });
  assert.equal(missingCiphertext.valid, false);
  assert.match(missingCiphertext.message, /ciphertext and iv/i);

  const missingIv = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'abcCipher==',
    iv: '',
  });
  assert.equal(missingIv.valid, false);

  const validPlaintext = validateSendMessagePayload({
    text: '  Hello legacy  ',
    isEncrypted: false,
  });
  assert.deepEqual(validPlaintext, {
    valid: true,
    isEncrypted: false,
    text: 'Hello legacy',
    ciphertext: null,
    iv: null,
  });

  const emptyPlaintext = validateSendMessagePayload({ text: '   ' });
  assert.equal(emptyPlaintext.valid, false);
});

test('Encrypted messages persist without text, relay via socket, and return in message history', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-e2ee-msg-secret';

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const convoId = new mongoose.Types.ObjectId();

  const storedMessages = [];
  const emittedEvents = [];

  const originalUserFindById = User.findById;
  const originalConvoFind = Conversation.find;
  const originalConvoFindById = Conversation.findById;
  const originalConvoUpdateOne = Conversation.updateOne;
  const originalMsgCreate = Message.create;
  const originalMsgFindById = Message.findById;
  const originalMsgFind = Message.find;
  const originalMsgFindOne = Message.findOne;

  User.findById = (id) => {
    const key = id?.toString();
    const doc =
      key === userAId.toString()
        ? { _id: userAId, name: 'Alice', blockedUsers: [] }
        : key === userBId.toString()
          ? { _id: userBId, name: 'Bob', blockedUsers: [] }
          : null;
    return {
      select() {
        return Promise.resolve(doc);
      },
    };
  };

  Conversation.find = () => ({
    select() {
      return {
        async lean() {
          return [];
        },
      };
    },
  });

  Conversation.findById = (id) => {
    const convo =
      id?.toString() === convoId.toString()
        ? {
          _id: convoId,
          isGroup: false,
          members: [userAId, userBId],
          archivedBy: [],
          mutedBy: [],
          deletedBy: [],
        }
        : null;
    return {
      select() {
        return {
          async lean() {
            return convo;
          },
        };
      },
    };
  };

  Conversation.updateOne = async () => ({ acknowledged: true });

  Message.create = async (doc) => {
    const saved = {
      _id: new mongoose.Types.ObjectId(),
      ...doc,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    storedMessages.push(saved);
    return saved;
  };

  Message.findById = (id) => {
    const found = storedMessages.find((m) => m._id.toString() === id?.toString()) || null;
    const populated = found
      ? { ...found, sender: { _id: found.sender, name: 'Alice' }, replyTo: null }
      : null;
    return {
      populate() {
        return this;
      },
      async lean() {
        return populated ? { ...populated } : null;
      },
    };
  };

  Message.findOne = () => ({
    populate() {
      return this;
    },
    async lean() {
      return null;
    },
  });

  Message.find = (query) => {
    const matches = storedMessages.filter(
      (m) => m.conversationId.toString() === query.conversationId.toString()
    );
    return {
      populate() {
        return this;
      },
      sort() {
        return this;
      },
      limit() {
        return this;
      },
      async lean() {
        return [...matches].reverse().map((m) => ({
          ...m,
          sender: { _id: m.sender, name: 'Alice' },
          replyTo: null,
        }));
      },
    };
  };

  try {
    // 1. Verify createAndDeliverMessage persists ciphertext/iv without text and emits untouched
    const mockIo = {
      to(room) {
        return {
          timeout() {
            return {
              emit(event, payload) {
                emittedEvents.push({ room, event, payload });
              },
            };
          },
          emit(event, payload) {
            emittedEvents.push({ room, event, payload });
          },
        };
      },
    };

    const delivered = await createAndDeliverMessage(
      mockIo,
      userAId.toString(),
      {
        _id: convoId,
        members: [userAId, userBId],
        archivedBy: [],
        mutedBy: [],
      },
      {
        text: 'should-not-be-stored',
        ciphertext: 'cipherPayloadB64==',
        iv: 'randomIv12B64==',
        isEncrypted: true,
        clientId: 'client-1',
      }
    );

    assert.equal(delivered.isEncrypted, true);
    assert.equal(delivered.text, '');
    assert.equal(delivered.ciphertext, 'cipherPayloadB64==');
    assert.equal(delivered.iv, 'randomIv12B64==');

    const newMsgEvent = emittedEvents.find(
      (e) => e.room === userBId.toString() && e.event === 'newMessage'
    );
    assert.ok(newMsgEvent);
    assert.equal(newMsgEvent.payload.isEncrypted, true);
    assert.equal(newMsgEvent.payload.text, '');
    assert.equal(newMsgEvent.payload.ciphertext, 'cipherPayloadB64==');
    assert.equal(newMsgEvent.payload.iv, 'randomIv12B64==');

    // 2. Verify Socket.io sendMessage handler rejects invalid encrypted payloads
    const handlers = {};
    let connectionHandler = null;
    const fakeIo = {
      use() { },
      on(event, fn) {
        if (event === 'connection') connectionHandler = fn;
      },
      to: mockIo.to,
    };
    initSocket(fakeIo);

    const fakeSocket = {
      userId: userAId.toString(),
      userName: 'Alice',
      join() { },
      on(event, fn) {
        handlers[event] = fn;
      },
    };
    await connectionHandler(fakeSocket);

    let rejectAck = null;
    await handlers.sendMessage(
      { conversationId: convoId.toString(), isEncrypted: true, ciphertext: '', iv: '' },
      (res) => {
        rejectAck = res;
      }
    );
    assert.equal(rejectAck.success, false);
    assert.match(rejectAck.message, /ciphertext and iv/i);

    let acceptAck = null;
    await handlers.sendMessage(
      {
        conversationId: convoId.toString(),
        isEncrypted: true,
        ciphertext: 'socketCipherB64==',
        iv: 'socketIvB64==',
        clientId: 'client-2',
      },
      (res) => {
        acceptAck = res;
      }
    );
    assert.equal(acceptAck.success, true);
    assert.equal(acceptAck.message.isEncrypted, true);
    assert.equal(acceptAck.message.text, '');
    assert.equal(acceptAck.message.ciphertext, 'socketCipherB64==');
    assert.equal(acceptAck.message.iv, 'socketIvB64==');

    // 3. Verify GET /api/messages/:conversationId returns ciphertext, iv, and isEncrypted
    const app = express();
    app.use(express.json());
    app.use('/api/messages', messageRoutes);

    const tokenB = jwt.sign({ id: userBId.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const historyRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${convoId.toString()}`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });

    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.body.length, 2);
    assert.equal(historyRes.body[0].isEncrypted, true);
    assert.equal(historyRes.body[0].ciphertext, 'cipherPayloadB64==');
    assert.equal(historyRes.body[0].iv, 'randomIv12B64==');
    assert.equal(historyRes.body[0].text, '');
    assert.equal(historyRes.body[1].ciphertext, 'socketCipherB64==');
  } finally {
    User.findById = originalUserFindById;
    Conversation.find = originalConvoFind;
    Conversation.findById = originalConvoFindById;
    Conversation.updateOne = originalConvoUpdateOne;
    Message.create = originalMsgCreate;
    Message.findById = originalMsgFindById;
    Message.find = originalMsgFind;
    Message.findOne = originalMsgFindOne;
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});

test('PUT /api/keys/backup and GET /api/keys/backup store and return encrypted backup without altering publicKey', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-e2ee-secret';

  const userId = new mongoose.Types.ObjectId();
  const initialPublicKey = await createTestPublicJwk();

  const userRecord = {
    _id: userId,
    name: 'Alice',
    publicKey: initialPublicKey,
    encryptedPrivateKey: null,
    keySalt: null,
    keyIv: null,
    async save() {
      return this;
    },
  };

  const originalFindById = User.findById;
  User.findById = (id) => {
    const record = id?.toString() === userId.toString() ? userRecord : null;
    return {
      select() {
        return Promise.resolve(record);
      },
    };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/keys', keyRoutes);

  try {
    const token = jwt.sign({ id: userId.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const unauthRes = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/keys/backup',
    });
    assert.equal(unauthRes.status, 401);

    const emptyGetRes = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/keys/backup',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(emptyGetRes.status, 404);

    const badPutRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/keys/backup',
      headers: { Authorization: `Bearer ${token}` },
      body: { encryptedPrivateKey: 'abc', keySalt: '' },
    });
    assert.equal(badPutRes.status, 400);

    const putRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/keys/backup',
      headers: { Authorization: `Bearer ${token}` },
      body: {
        encryptedPrivateKey: 'cipherPrivB64==',
        keySalt: 'saltB64==',
        keyIv: 'ivB64==',
        publicKey: { kty: 'EC', crv: 'P-256', x: 'tamper', y: 'tamper' },
      },
    });
    assert.equal(putRes.status, 200);
    assert.deepEqual(userRecord.publicKey, initialPublicKey);

    const getRes = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/keys/backup',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getRes.status, 200);
    assert.deepEqual(getRes.body, {
      encryptedPrivateKey: 'cipherPrivB64==',
      keySalt: 'saltB64==',
      keyIv: 'ivB64==',
    });
  } finally {
    User.findById = originalFindById;
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});

test('PUT /api/auth/password updates password and re-wrapped key backup together without altering publicKey', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-e2ee-secret';

  const userId = new mongoose.Types.ObjectId();
  const initialPublicKey = await createTestPublicJwk();
  const initialHash = await bcrypt.hash('oldAuthSecretBase64Value==', 10);

  const userRecord = {
    _id: userId,
    name: 'Alice',
    password: initialHash,
    publicKey: initialPublicKey,
    encryptedPrivateKey: 'oldCipher==',
    keySalt: 'oldSalt==',
    keyIv: 'oldIv==',
    async save() {
      return this;
    },
  };

  const originalFindById = User.findById;
  User.findById = (id) => {
    const record = id?.toString() === userId.toString() ? userRecord : null;
    return {
      select() {
        return Promise.resolve(record);
      },
      then(resolve, reject) {
        return Promise.resolve(record).then(resolve, reject);
      },
    };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);

  try {
    const token = jwt.sign({ id: userId.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    // Reject password change if user has a backup and re-wrapped backup fields are missing
    const missingBackupRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/auth/password',
      headers: { Authorization: `Bearer ${token}` },
      body: {
        currentPassword: 'oldAuthSecretBase64Value==',
        newPassword: 'newAuthSecretBase64Value==',
      },
    });
    assert.equal(missingBackupRes.status, 400);
    assert.equal(userRecord.encryptedPrivateKey, 'oldCipher==');

    // Update password and re-wrapped backup atomically without modifying publicKey
    const updateRes = await dispatchToApp(app, {
      method: 'PUT',
      url: '/api/auth/password',
      headers: { Authorization: `Bearer ${token}` },
      body: {
        currentPassword: 'oldAuthSecretBase64Value==',
        newPassword: 'newAuthSecretBase64Value==',
        encryptedPrivateKey: 'newCipher==',
        keySalt: 'newSalt==',
        keyIv: 'newIv==',
      },
    });
    assert.equal(updateRes.status, 200);
    assert.ok(updateRes.body.token);
    assert.equal(userRecord.tokenVersion, 1);
    assert.equal(await bcrypt.compare('newAuthSecretBase64Value==', userRecord.password), true);
    assert.equal(userRecord.encryptedPrivateKey, 'newCipher==');
    assert.equal(userRecord.keySalt, 'newSalt==');
    assert.equal(userRecord.keyIv, 'newIv==');
    assert.deepEqual(userRecord.publicKey, initialPublicKey);
  } finally {
    User.findById = originalFindById;
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});
