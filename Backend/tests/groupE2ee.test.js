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
import conversationRoutes from '../routes/conversationRoutes.js';
import messageRoutes from '../routes/messageRoutes.js';
import initSocket from '../socket/socketHandler.js';
import {
  validateSendMessagePayload,
  MAX_GROUP_WRAPPED_KEYS,
} from '../utils/messageValidation.js';

const dispatchToApp = (app, { method = 'GET', url, headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const socket = new PassThrough();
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
        // keep text
      }
      resolve({ status: res.statusCode, body: parsed });
    };

    app(req, res, reject);
  });

test('validateSendMessagePayload validates group encrypted payloads and member cap', () => {
  const uid1 = new mongoose.Types.ObjectId().toString();
  const uid2 = new mongoose.Types.ObjectId().toString();

  const validGroup = validateSendMessagePayload({
    text: 'ignored plaintext',
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    wrappedKeys: [
      { userId: uid1, wrappedKey: 'wk1==', iv: 'iv1==' },
      { userId: uid2, wrappedKey: 'wk2==', iv: 'iv2==' },
    ],
  });
  assert.equal(validGroup.valid, true);
  assert.equal(validGroup.text, '');
  assert.equal(validGroup.wrappedKeys.length, 2);

  // Rejects missing wrappedKeys on group encrypted message
  const emptyKeys = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    wrappedKeys: [],
  });
  assert.equal(emptyKeys.valid, false);

  // Rejects wrappedKeys on 1-to-1 chats
  const directWithWrapped = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'directCipher==',
    iv: 'directIv==',
    isGroup: false,
    wrappedKeys: [{ userId: uid1, wrappedKey: 'wk1==', iv: 'iv1==' }],
  });
  assert.equal(directWithWrapped.valid, false);
  assert.match(directWithWrapped.message, /Direct messages cannot include wrappedKeys/i);

  // Rejects non-member userId in group wrappedKeys when memberIds are provided
  const outsiderId = new mongoose.Types.ObjectId().toString();
  const nonMemberWrapped = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    memberIds: [uid1, uid2],
    wrappedKeys: [
      { userId: uid1, wrappedKey: 'wk1==', iv: 'iv1==' },
      { userId: outsiderId, wrappedKey: 'wk2==', iv: 'iv2==' },
    ],
  });
  assert.equal(nonMemberWrapped.valid, false);
  assert.match(nonMemberWrapped.message, /conversation member/i);

  // Rejects duplicate userId entries
  const dupKeys = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    wrappedKeys: [
      { userId: uid1, wrappedKey: 'wk1==', iv: 'iv1==' },
      { userId: uid1, wrappedKey: 'wk2==', iv: 'iv2==' },
    ],
  });
  assert.equal(dupKeys.valid, false);

  // Rejects invalid userId or missing wrappedKey/iv
  const badEntry = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    wrappedKeys: [{ userId: 'not-an-id', wrappedKey: 'wk1==', iv: 'iv1==' }],
  });
  assert.equal(badEntry.valid, false);

  // Rejects exceeding MAX_GROUP_WRAPPED_KEYS
  const tooMany = Array.from({ length: MAX_GROUP_WRAPPED_KEYS + 1 }, () => ({
    userId: new mongoose.Types.ObjectId().toString(),
    wrappedKey: 'wk==',
    iv: 'iv==',
  }));
  const overLimit = validateSendMessagePayload({
    isEncrypted: true,
    ciphertext: 'groupCipher==',
    iv: 'groupIv==',
    isGroup: true,
    wrappedKeys: tooMany,
  });
  assert.equal(overLimit.valid, false);

  // Legacy plaintext group message validation unchanged
  const legacyGroup = validateSendMessagePayload({ text: 'Hello team', isEncrypted: false });
  assert.deepEqual(legacyGroup, {
    valid: true,
    isEncrypted: false,
    text: 'Hello team',
    ciphertext: null,
    iv: null,
  });
});

test('GET /api/conversations/:id/public-keys enforces membership and returns member public keys', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-group-keys-secret';

  const memberA = new mongoose.Types.ObjectId();
  const memberB = new mongoose.Types.ObjectId();
  const outsider = new mongoose.Types.ObjectId();
  const groupId = new mongoose.Types.ObjectId();

  const usersMap = new Map([
    [memberA.toString(), { _id: memberA, name: 'Alice', publicKey: { kty: 'EC', crv: 'P-256', x: 'ax', y: 'ay' }, keyUpdatedAt: '2026-12-01T00:00:00Z' }],
    [memberB.toString(), { _id: memberB, name: 'Bob', publicKey: null, keyUpdatedAt: null }],
    [outsider.toString(), { _id: outsider, name: 'Eve', publicKey: null, keyUpdatedAt: null }],
  ]);

  const originalUserFindById = User.findById;
  const originalUserFind = User.find;
  const originalConvoFindById = Conversation.findById;

  User.findById = (id) => ({
    select() {
      const rec = usersMap.get(id?.toString()) || null;
      return Promise.resolve(rec);
    },
  });

  User.find = (query) => ({
    select() {
      return {
        async lean() {
          const ids = (query?._id?.$in || []).map((x) => x.toString());
          return ids.map((uid) => usersMap.get(uid)).filter(Boolean);
        },
      };
    },
  });

  Conversation.findById = (id) => ({
    select() {
      return {
        async lean() {
          if (id?.toString() === groupId.toString()) {
            return { _id: groupId, isGroup: true, members: [memberA, memberB] };
          }
          return null;
        },
      };
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/conversations', conversationRoutes);

  try {
    const tokenMemberA = jwt.sign({ id: memberA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenOutsider = jwt.sign({ id: outsider.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const nonMemberRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/conversations/${groupId.toString()}/public-keys`,
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(nonMemberRes.status, 403);

    const memberRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/conversations/${groupId.toString()}/public-keys`,
      headers: { Authorization: `Bearer ${tokenMemberA}` },
    });
    assert.equal(memberRes.status, 200);
    assert.equal(memberRes.body.length, 2);
    assert.deepEqual(memberRes.body[0], {
      userId: memberA.toString(),
      publicKey: { kty: 'EC', crv: 'P-256', x: 'ax', y: 'ay' },
      keyUpdatedAt: '2026-12-01T00:00:00Z',
    });
    assert.deepEqual(memberRes.body[1], {
      userId: memberB.toString(),
      publicKey: null,
      keyUpdatedAt: null,
    });
  } finally {
    User.findById = originalUserFindById;
    User.find = originalUserFind;
    Conversation.findById = originalConvoFindById;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('Group encrypted messages persist wrappedKeys, relay via socket, return in history, and clear on delete', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-group-relay-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();
  const groupId = new mongoose.Types.ObjectId();

  const storedMessages = [];
  const emitted = [];

  const originalUserFindById = User.findById;
  const originalUserFind = User.find;
  const originalConvoFind = Conversation.find;
  const originalConvoFindById = Conversation.findById;
  const originalConvoUpdateOne = Conversation.updateOne;
  const originalMsgCreate = Message.create;
  const originalMsgFindById = Message.findById;
  const originalMsgFindOne = Message.findOne;
  const originalMsgFind = Message.find;

  User.findById = (id) => ({
    select() {
      return Promise.resolve({ _id: id, name: 'Alice', blockedUsers: [] });
    },
  });
  User.find = () => ({
    select() {
      return { async lean() { return []; } };
    },
  });
  Conversation.find = () => ({
    select() {
      return { async lean() { return []; } };
    },
  });
  Conversation.findById = (id) => ({
    select() {
      return {
        async lean() {
          if (id?.toString() === groupId.toString()) {
            return {
              _id: groupId,
              isGroup: true,
              members: [userA, userB, userC],
              archivedBy: [],
              mutedBy: [],
              deletedBy: [],
            };
          }
          return null;
        },
      };
    },
  });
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
      populate() {
        return chain;
      },
      async lean() {
        return doc ? { ...doc, sender: { _id: doc.sender, name: 'Alice' }, replyTo: null } : null;
      },
      then(resolve, reject) {
        return Promise.resolve(withSave).then(resolve, reject);
      },
    };
    return chain;
  };
  Message.findOne = () => ({
    populate() {
      return this;
    },
    async lean() {
      return null;
    },
  });
  Message.find = () => ({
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
      return [...storedMessages].reverse().map((m) => ({
        ...m,
        sender: { _id: m.sender, name: 'Alice' },
        replyTo: null,
      }));
    },
  });

  const mockIo = {
    use() {},
    on(event, fn) {
      if (event === 'connection') mockIo._onConnection = fn;
    },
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

  initSocket(mockIo);
  const handlersA = {};
  await mockIo._onConnection({
    userId: userA.toString(),
    userName: 'Alice',
    join() {},
    on(event, fn) {
      handlersA[event] = fn;
    },
  });

  try {
    // Reject group encrypted send without wrappedKeys
    let rejectAck = null;
    await handlersA.sendMessage(
      {
        conversationId: groupId.toString(),
        isEncrypted: true,
        ciphertext: 'groupCipher==',
        iv: 'groupIv==',
      },
      (res) => {
        rejectAck = res;
      }
    );
    assert.equal(rejectAck.success, false);

    // Accept valid group encrypted send and relay wrappedKeys untouched
    const wrappedKeys = [
      { userId: userA.toString(), wrappedKey: 'wkA==', iv: 'ivA==' },
      { userId: userB.toString(), wrappedKey: 'wkB==', iv: 'ivB==' },
      { userId: userC.toString(), wrappedKey: 'wkC==', iv: 'ivC==' },
    ];
    let okAck = null;
    await handlersA.sendMessage(
      {
        conversationId: groupId.toString(),
        text: 'should-be-stripped',
        isEncrypted: true,
        ciphertext: 'groupCipher==',
        iv: 'groupIv==',
        wrappedKeys,
        clientId: 'grp-1',
      },
      (res) => {
        okAck = res;
      }
    );

    assert.equal(okAck.success, true);
    assert.equal(okAck.message.text, '');
    assert.equal(okAck.message.isEncrypted, true);
    assert.equal(okAck.message.wrappedKeys.length, 3);

    const relayedB = emitted.find((e) => e.room === userB.toString() && e.event === 'newMessage');
    assert.ok(relayedB);
    assert.equal(relayedB.payload.wrappedKeys.length, 3);
    assert.equal(relayedB.payload.text, '');

    // History returns wrappedKeys
    const app = express();
    app.use(express.json());
    app.use('/api/messages', messageRoutes);
    const tokenB = jwt.sign({ id: userB.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const histRes = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${groupId.toString()}`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.length, 1);
    assert.equal(histRes.body[0].wrappedKeys.length, 3);

    // Deleting message clears wrappedKeys
    let delAck = null;
    await handlersA.deleteMessage({ messageId: okAck.message._id.toString() }, (res) => {
      delAck = res;
    });
    assert.equal(delAck.success, true);
    assert.deepEqual(storedMessages[0].wrappedKeys, []);
    assert.equal(storedMessages[0].isEncrypted, false);
    assert.equal(storedMessages[0].ciphertext, null);
  } finally {
    User.findById = originalUserFindById;
    User.find = originalUserFind;
    Conversation.find = originalConvoFind;
    Conversation.findById = originalConvoFindById;
    Conversation.updateOne = originalConvoUpdateOne;
    Message.create = originalMsgCreate;
    Message.findById = originalMsgFindById;
    Message.findOne = originalMsgFindOne;
    Message.find = originalMsgFind;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});
