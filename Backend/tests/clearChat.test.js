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
import { getUserMessageCutoff } from '../utils/conversationVisibility.js';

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
    res.on('error', reject);
    app.handle(req, res);
  });

test('getUserMessageCutoff picks per-user clearedAt/deletedAt latest timestamp', () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const t1 = new Date('2026-12-01T10:00:00Z');
  const t2 = new Date('2026-12-02T10:00:00Z');

  const convo = {
    deletedBy: [{ user: userA, deletedAt: t1 }],
    clearedBy: [{ user: userA, clearedAt: t2 }],
  };

  assert.equal(getUserMessageCutoff(convo, userA).toISOString(), t2.toISOString());
  assert.equal(getUserMessageCutoff(convo, userB), null);
});

test('PUT /api/conversations/:id/clear clears 1-to-1 chat for requester only and removes old DELETE route', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-clear-chat-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const outsider = new mongoose.Types.ObjectId();
  const directConvoId = new mongoose.Types.ObjectId();
  const groupConvoId = new mongoose.Types.ObjectId();

  const directConvo = {
    _id: directConvoId,
    isGroup: false,
    members: [userA, userB],
    pinnedBy: [userA],
    mutedBy: [userA],
    archivedBy: [],
    deletedBy: [],
    clearedBy: [],
    lastMessage: {
      _id: new mongoose.Types.ObjectId(),
      text: 'Hello before clear',
      sender: { _id: userB, name: 'Bob' },
      createdAt: new Date(Date.now() - 60_000),
    },
    updatedAt: new Date(Date.now() - 60_000),
  };

  const groupConvo = {
    _id: groupConvoId,
    isGroup: true,
    members: [userA, userB, outsider],
    clearedBy: [],
  };

  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice' }],
    [userB.toString(), { _id: userB, name: 'Bob' }],
    [outsider.toString(), { _id: outsider, name: 'Eve' }],
  ]);

  const storedMessages = [
    {
      _id: new mongoose.Types.ObjectId(),
      conversationId: directConvoId,
      sender: { _id: userB, name: 'Bob' },
      text: 'Before clear',
      readBy: [],
      starredBy: [],
      createdAt: new Date(Date.now() - 60_000),
    },
  ];

  const originalUserFindById = User.findById;
  const originalConvoFindById = Conversation.findById;
  const originalConvoFind = Conversation.find;
  const originalConvoUpdateOne = Conversation.updateOne;
  const originalMsgFind = Message.find;
  const originalMsgAggregate = Message.aggregate;

  User.findById = (id) => ({
    select() {
      return Promise.resolve(usersMap.get(id?.toString()) || null);
    },
  });

  Conversation.findById = (id) => {
    const found =
      id?.toString() === directConvoId.toString()
        ? directConvo
        : id?.toString() === groupConvoId.toString()
          ? groupConvo
          : null;
    const promise = Promise.resolve(found);
    promise.select = () => ({
      async lean() {
        return found;
      },
    });
    return promise;
  };

  Conversation.updateOne = async (filter, update, options) => {
    assert.equal(options?.timestamps, false);
    assert.equal(filter._id.toString(), directConvoId.toString());
    if (update.$push?.clearedBy) {
      directConvo.clearedBy.push(update.$push.clearedBy);
    } else if (update.$set?.['clearedBy.$.clearedAt']) {
      const targetUid = filter['clearedBy.user']?.toString();
      const entry = directConvo.clearedBy.find((c) => c.user.toString() === targetUid);
      if (entry) entry.clearedAt = update.$set['clearedBy.$.clearedAt'];
    }
    return { acknowledged: true };
  };

  Conversation.find = (query) => {
    const memberId = query?.members?.toString();
    const list = directConvo.members.some((m) => m.toString() === memberId)
      ? [{ ...directConvo }]
      : [];
    return {
      populate() { return this; },
      sort() { return this; },
      async lean() { return list; },
    };
  };

  Message.find = (query) => {
    const gtTime = query?.createdAt?.$gt ? new Date(query.createdAt.$gt).getTime() : null;
    const filtered = storedMessages.filter((m) => {
      if (m.conversationId.toString() !== query.conversationId.toString()) return false;
      if (gtTime !== null && new Date(m.createdAt).getTime() <= gtTime) return false;
      return true;
    });
    return {
      populate() { return this; },
      sort() { return this; },
      limit() { return this; },
      async lean() { return filtered; },
    };
  };

  Message.aggregate = async (pipeline) => {
    const branches = pipeline?.[0]?.$match?.$or || [];
    const results = [];
    for (const branch of branches) {
      const gtTime = branch.createdAt?.$gt ? new Date(branch.createdAt.$gt).getTime() : null;
      const count = storedMessages.filter(
        (m) =>
          m.conversationId.toString() === branch.conversationId.toString() &&
          (gtTime === null || new Date(m.createdAt).getTime() > gtTime)
      ).length;
      if (count > 0) {
        results.push({ _id: branch.conversationId, count });
      }
    }
    return results;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/conversations', conversationRoutes);
  app.use('/api/messages', messageRoutes);

  try {
    const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenB = jwt.sign({ id: userB.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenOutsider = jwt.sign({ id: outsider.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    // Old DELETE /:id route should no longer exist
    const deleteRes = await dispatchToApp(app, {
      method: 'DELETE',
      url: `/api/conversations/${directConvoId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(deleteRes.status, 404);

    // Group chats cannot be cleared
    const groupRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${groupConvoId}/clear`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(groupRes.status, 400);

    // Non-member rejected
    const outsiderRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${directConvoId}/clear`,
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(outsiderRes.status, 403);

    // User A clears the 1-to-1 chat
    const clearRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${directConvoId}/clear`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.body.success, true);
    assert.equal(directConvo.clearedBy.length, 1);
    assert.equal(directConvo.pinnedBy.length, 1);
    assert.equal(directConvo.mutedBy.length, 1);

    // User A sees 0 messages, chat remains in sidebar with cleared lastMessage and unreadCount 0
    const msgsA = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${directConvoId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(msgsA.status, 200);
    assert.equal(msgsA.body.length, 0);

    const convosA = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(convosA.status, 200);
    assert.equal(convosA.body.length, 1);
    assert.equal(convosA.body[0].lastMessage, null);
    assert.equal(convosA.body[0].unreadCount, 0);
    assert.equal(convosA.body[0].clearedBy, undefined);

    // User B still sees all messages and original lastMessage
    const msgsB = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${directConvoId}`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(msgsB.status, 200);
    assert.equal(msgsB.body.length, 1);

    const convosB = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(convosB.status, 200);
    assert.equal(convosB.body[0].lastMessage.text, 'Hello before clear');
    assert.equal(convosB.body[0].unreadCount, 1);

    // Messages received after clearedAt appear normally for User A too
    const afterMsg = {
      _id: new mongoose.Types.ObjectId(),
      conversationId: directConvoId,
      sender: { _id: userB, name: 'Bob' },
      text: 'After clear',
      readBy: [],
      starredBy: [],
      createdAt: new Date(Date.now() + 5_000),
    };
    storedMessages.push(afterMsg);
    directConvo.lastMessage = afterMsg;

    const msgsAAfter = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${directConvoId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(msgsAAfter.status, 200);
    assert.equal(msgsAAfter.body.length, 1);
    assert.equal(msgsAAfter.body[0].text, 'After clear');

    const convosAAfter = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(convosAAfter.status, 200);
    assert.equal(convosAAfter.body[0].lastMessage.text, 'After clear');
    assert.equal(convosAAfter.body[0].unreadCount, 1);
  } finally {
    User.findById = originalUserFindById;
    Conversation.findById = originalConvoFindById;
    Conversation.find = originalConvoFind;
    Conversation.updateOne = originalConvoUpdateOne;
    Message.find = originalMsgFind;
    Message.aggregate = originalMsgAggregate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('PUT /api/conversations/:id/delete soft-deletes 1-to-1 and group chats per user without removing DB records', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-delete-chat-secret';

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const userC = new mongoose.Types.ObjectId();
  const outsider = new mongoose.Types.ObjectId();
  const directConvoId = new mongoose.Types.ObjectId();
  const groupConvoId = new mongoose.Types.ObjectId();

  const directConvo = {
    _id: directConvoId,
    isGroup: false,
    members: [userA, userB],
    pinnedBy: [userA],
    mutedBy: [userA],
    archivedBy: [userA],
    deletedBy: [],
    clearedBy: [],
    lastMessage: {
      _id: new mongoose.Types.ObjectId(),
      text: 'Direct before delete',
      sender: { _id: userB, name: 'Bob' },
      createdAt: new Date(Date.now() - 60_000),
    },
    updatedAt: new Date(Date.now() - 60_000),
  };

  const groupConvo = {
    _id: groupConvoId,
    isGroup: true,
    name: 'Test Group',
    members: [userA, userB, userC],
    admins: [userA],
    pinnedBy: [userA],
    mutedBy: [],
    archivedBy: [],
    deletedBy: [],
    clearedBy: [],
    lastMessage: {
      _id: new mongoose.Types.ObjectId(),
      text: 'Group before delete',
      sender: { _id: userB, name: 'Bob' },
      createdAt: new Date(Date.now() - 60_000),
    },
    updatedAt: new Date(Date.now() - 60_000),
  };

  const allConvos = [directConvo, groupConvo];
  const usersMap = new Map([
    [userA.toString(), { _id: userA, name: 'Alice' }],
    [userB.toString(), { _id: userB, name: 'Bob' }],
    [userC.toString(), { _id: userC, name: 'Carol' }],
    [outsider.toString(), { _id: outsider, name: 'Eve' }],
  ]);

  const storedMessages = [
    {
      _id: new mongoose.Types.ObjectId(),
      conversationId: directConvoId,
      sender: { _id: userB, name: 'Bob' },
      text: 'Direct old msg',
      readBy: [],
      starredBy: [],
      createdAt: new Date(Date.now() - 60_000),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      conversationId: groupConvoId,
      sender: { _id: userB, name: 'Bob' },
      text: 'Group old msg',
      readBy: [],
      starredBy: [],
      createdAt: new Date(Date.now() - 60_000),
    },
  ];

  const originalUserFindById = User.findById;
  const originalConvoFindById = Conversation.findById;
  const originalConvoFind = Conversation.find;
  const originalConvoUpdateOne = Conversation.updateOne;
  const originalConvoFindByIdAndDelete = Conversation.findByIdAndDelete;
  const originalMsgFind = Message.find;
  const originalMsgAggregate = Message.aggregate;
  const originalMsgDeleteMany = Message.deleteMany;

  let hardDeleteCalled = false;

  User.findById = (id) => ({
    select() {
      return Promise.resolve(usersMap.get(id?.toString()) || null);
    },
  });

  Conversation.findById = (id) => {
    const found = allConvos.find((c) => c._id.toString() === id?.toString()) || null;
    const promise = Promise.resolve(found);
    promise.select = () => ({
      async lean() {
        return found;
      },
    });
    return promise;
  };

  Conversation.updateOne = async (filter, update, options) => {
    assert.equal(options?.timestamps, false);
    const target = allConvos.find((c) => c._id.toString() === filter._id.toString());
    assert.ok(target);
    if (update.$push?.deletedBy) {
      target.deletedBy.push(update.$push.deletedBy);
    } else if (update.$set?.['deletedBy.$.deletedAt']) {
      const targetUid = filter['deletedBy.user']?.toString();
      const entry = target.deletedBy.find((d) => d.user.toString() === targetUid);
      if (entry) entry.deletedAt = update.$set['deletedBy.$.deletedAt'];
    }
    if (update.$pull?.pinnedBy) {
      target.pinnedBy = target.pinnedBy.filter(
        (id) => id.toString() !== update.$pull.pinnedBy.toString()
      );
    }
    if (update.$pull?.archivedBy) {
      target.archivedBy = target.archivedBy.filter(
        (id) => id.toString() !== update.$pull.archivedBy.toString()
      );
    }
    return { acknowledged: true };
  };

  Conversation.findByIdAndDelete = async () => {
    hardDeleteCalled = true;
    return null;
  };

  Message.deleteMany = async () => {
    hardDeleteCalled = true;
    return { deletedCount: 0 };
  };

  Conversation.find = (query) => {
    const memberId = query?.members?.toString();
    const list = allConvos
      .filter((c) => c.members.some((m) => m.toString() === memberId))
      .map((c) => ({ ...c }));
    return {
      populate() { return this; },
      sort() { return this; },
      async lean() { return list; },
    };
  };

  Message.find = (query) => {
    const gtTime = query?.createdAt?.$gt ? new Date(query.createdAt.$gt).getTime() : null;
    const filtered = storedMessages.filter((m) => {
      if (m.conversationId.toString() !== query.conversationId.toString()) return false;
      if (gtTime !== null && new Date(m.createdAt).getTime() <= gtTime) return false;
      return true;
    });
    return {
      populate() { return this; },
      sort() { return this; },
      limit() { return this; },
      async lean() { return filtered; },
    };
  };

  Message.aggregate = async (pipeline) => {
    const branches = pipeline?.[0]?.$match?.$or || [];
    const results = [];
    for (const branch of branches) {
      const gtTime = branch.createdAt?.$gt ? new Date(branch.createdAt.$gt).getTime() : null;
      const count = storedMessages.filter(
        (m) =>
          m.conversationId.toString() === branch.conversationId.toString() &&
          (gtTime === null || new Date(m.createdAt).getTime() > gtTime)
      ).length;
      if (count > 0) {
        results.push({ _id: branch.conversationId, count });
      }
    }
    return results;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/conversations', conversationRoutes);
  app.use('/api/messages', messageRoutes);

  try {
    const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenB = jwt.sign({ id: userB.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenOutsider = jwt.sign({ id: outsider.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });

    // Non-member rejected
    const outsiderRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${directConvoId}/delete`,
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(outsiderRes.status, 403);

    // User A deletes 1-to-1 chat and group chat
    const delDirectRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${directConvoId}/delete`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delDirectRes.status, 200);
    assert.equal(delDirectRes.body.success, true);

    const delGroupRes = await dispatchToApp(app, {
      method: 'PUT',
      url: `/api/conversations/${groupConvoId}/delete`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delGroupRes.status, 200);
    assert.equal(delGroupRes.body.success, true);

    // Database records must NOT be deleted and User A stays a group member
    assert.equal(hardDeleteCalled, false);
    assert.equal(groupConvo.members.length, 3);
    assert.equal(directConvo.pinnedBy.length, 0);
    assert.equal(directConvo.archivedBy.length, 0);
    assert.equal(groupConvo.pinnedBy.length, 0);

    // Both chats disappear from User A's conversation list
    const convosA = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(convosA.status, 200);
    assert.equal(convosA.body.length, 0);

    // User B still sees both chats and all messages
    const convosB = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(convosB.status, 200);
    assert.equal(convosB.body.length, 2);

    // A new message in the group after deletedAt brings it back for User A with only the new message
    const newGroupMsg = {
      _id: new mongoose.Types.ObjectId(),
      conversationId: groupConvoId,
      sender: { _id: userB, name: 'Bob' },
      text: 'Group after delete',
      readBy: [],
      starredBy: [],
      createdAt: new Date(Date.now() + 5_000),
    };
    storedMessages.push(newGroupMsg);
    groupConvo.lastMessage = newGroupMsg;

    const convosAAfter = await dispatchToApp(app, {
      method: 'GET',
      url: '/api/conversations',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(convosAAfter.status, 200);
    assert.equal(convosAAfter.body.length, 1);
    assert.equal(convosAAfter.body[0]._id.toString(), groupConvoId.toString());
    assert.equal(convosAAfter.body[0].lastMessage.text, 'Group after delete');

    const groupMsgsA = await dispatchToApp(app, {
      method: 'GET',
      url: `/api/messages/${groupConvoId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(groupMsgsA.status, 200);
    assert.equal(groupMsgsA.body.length, 1);
    assert.equal(groupMsgsA.body[0].text, 'Group after delete');
  } finally {
    User.findById = originalUserFindById;
    Conversation.findById = originalConvoFindById;
    Conversation.find = originalConvoFind;
    Conversation.updateOne = originalConvoUpdateOne;
    Conversation.findByIdAndDelete = originalConvoFindByIdAndDelete;
    Message.find = originalMsgFind;
    Message.aggregate = originalMsgAggregate;
    Message.deleteMany = originalMsgDeleteMany;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});
