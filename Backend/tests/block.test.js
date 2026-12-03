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
import initSocket from '../socket/socketHandler.js';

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
        res.on('error', reject);
        app(req, res, reject);
    });

test('User block/unblock REST endpoints validate IDs, prevent self-blocking, and manage blockedUsers', async () => {
    const prevSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-block-secret';

    const userA = new mongoose.Types.ObjectId();
    const userB = new mongoose.Types.ObjectId();
    const missingUser = new mongoose.Types.ObjectId();

    const usersStore = new Map([
        [
            userA.toString(),
            { _id: userA, name: 'Alice', email: 'alice@test.com', avatar: '', blockedUsers: [] },
        ],
        [
            userB.toString(),
            { _id: userB, name: 'Bob', email: 'bob@test.com', avatar: '', blockedUsers: [] },
        ],
    ]);

    const origFindById = User.findById;
    const origUpdateOne = User.updateOne;

    User.findById = (id) => {
        const rec = usersStore.get(id?.toString()) || null;
        return {
            select() {
                return {
                    async lean() {
                        return rec ? { ...rec } : null;
                    },
                    then(resolve, reject) {
                        return Promise.resolve(rec).then(resolve, reject);
                    },
                };
            },
            populate() {
                return {
                    async lean() {
                        if (!rec) return null;
                        return {
                            ...rec,
                            blockedUsers: (rec.blockedUsers || [])
                                .map((bid) => usersStore.get(bid.toString()))
                                .filter(Boolean)
                                .map((u) => ({ _id: u._id, name: u.name, email: u.email, avatar: u.avatar })),
                        };
                    },
                };
            },
        };
    };

    User.updateOne = async (filter, update) => {
        const rec = usersStore.get(filter._id?.toString());
        if (!rec) return { acknowledged: false };
        if (update.$addToSet?.blockedUsers) {
            const target = update.$addToSet.blockedUsers.toString();
            if (!rec.blockedUsers.some((id) => id.toString() === target)) {
                rec.blockedUsers.push(update.$addToSet.blockedUsers);
            }
        }
        if (update.$pull?.blockedUsers) {
            const target = update.$pull.blockedUsers.toString();
            rec.blockedUsers = rec.blockedUsers.filter((id) => id.toString() !== target);
        }
        return { acknowledged: true };
    };

    const app = express();
    app.use(express.json());
    app.use('/api/users', userRoutes);

    try {
        const tokenA = jwt.sign({ id: userA.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
        const headers = { Authorization: `Bearer ${tokenA}` };

        const selfBlock = await dispatchToApp(app, { method: 'POST', url: `/api/users/${userA}/block`, headers });
        assert.equal(selfBlock.status, 400);

        const invalidId = await dispatchToApp(app, { method: 'POST', url: '/api/users/not-valid-id/block', headers });
        assert.equal(invalidId.status, 404);

        const missingTarget = await dispatchToApp(app, { method: 'POST', url: `/api/users/${missingUser}/block`, headers });
        assert.equal(missingTarget.status, 404);

        const blockOk = await dispatchToApp(app, { method: 'POST', url: `/api/users/${userB}/block`, headers });
        assert.equal(blockOk.status, 200);
        assert.equal(usersStore.get(userA.toString()).blockedUsers.length, 1);

        const listRes = await dispatchToApp(app, { method: 'GET', url: '/api/users/blocked', headers });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.length, 1);
        assert.equal(listRes.body[0].name, 'Bob');

        const unblockRes = await dispatchToApp(app, { method: 'DELETE', url: `/api/users/${userB}/block`, headers });
        assert.equal(unblockRes.status, 200);
        assert.equal(usersStore.get(userA.toString()).blockedUsers.length, 0);
    } finally {
        User.findById = origFindById;
        User.updateOne = origUpdateOne;
        if (prevSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevSecret;
    }
});

test('Socket sendMessage & forwardMessage enforce 1-to-1 block in both directions while allowing group chat', async () => {
    const userA = new mongoose.Types.ObjectId();
    const userB = new mongoose.Types.ObjectId();
    const userC = new mongoose.Types.ObjectId();
    const directConvoId = new mongoose.Types.ObjectId();
    const groupConvoId = new mongoose.Types.ObjectId();
    const sourceMsgId = new mongoose.Types.ObjectId();
    const directMsgId = new mongoose.Types.ObjectId();

    // Alice blocked Bob
    const usersStore = new Map([
        [userA.toString(), { _id: userA, name: 'Alice', blockedUsers: [userB] }],
        [userB.toString(), { _id: userB, name: 'Bob', blockedUsers: [] }],
        [userC.toString(), { _id: userC, name: 'Carol', blockedUsers: [] }],
    ]);

    const convos = new Map([
        [
            directConvoId.toString(),
            { _id: directConvoId, isGroup: false, members: [userA, userB], archivedBy: [], mutedBy: [] },
        ],
        [
            groupConvoId.toString(),
            { _id: groupConvoId, isGroup: true, members: [userA, userB, userC], archivedBy: [], mutedBy: [] },
        ],
    ]);

    const messages = [
        {
            _id: sourceMsgId,
            conversationId: groupConvoId,
            sender: userB,
            text: 'Shared group note',
            isDeleted: false,
            isSystem: false,
            reactions: [],
        },
        {
            _id: directMsgId,
            conversationId: directConvoId,
            sender: userA,
            text: 'Direct chat note',
            isDeleted: false,
            isSystem: false,
            reactions: [],
        },
    ];

    const origUserFindById = User.findById;
    const origConvoFind = Conversation.find;
    const origConvoFindById = Conversation.findById;
    const origConvoUpdateOne = Conversation.updateOne;
    const origMsgCreate = Message.create;
    const origMsgFindById = Message.findById;
    const origMsgFind = Message.find;
    const origMsgUpdateMany = Message.updateMany;

    User.findById = (id) => ({
        select() {
            return Promise.resolve(usersStore.get(id?.toString()) || null);
        },
    });
    Conversation.find = () => ({
        select() {
            return {
                async lean() {
                    return [];
                },
            };
        },
    });
    Conversation.findById = (id) => ({
        select() {
            return {
                async lean() {
                    return convos.get(id?.toString()) || null;
                },
            };
        },
    });
    Conversation.updateOne = async () => ({ acknowledged: true });
    Message.create = async (doc) => {
        const saved = { _id: new mongoose.Types.ObjectId(), ...doc, createdAt: new Date() };
        messages.push(saved);
        return saved;
    };
    Message.findById = (id) => {
        const doc = messages.find((m) => m._id.toString() === id?.toString()) || null;
        const chain = {
            populate() {
                return chain;
            },
            async lean() {
                return doc ? { ...doc, sender: { _id: doc.sender, name: 'User' }, replyTo: null } : null;
            },
            then(resolve, reject) {
                return Promise.resolve(
                    doc ? { ...doc, async save() { return this; } } : null
                ).then(resolve, reject);
            },
        };
        return chain;
    };
    Message.find = () => ({
        select() {
            return { async lean() { return []; } };
        },
    });
    Message.updateMany = async () => ({ modifiedCount: 0 });

    const emitted = [];
    const mockIo = {
        use() { },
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
    const handlersA = {};
    const handlersB = {};
    await mockIo._onConnection({
        userId: userA.toString(),
        userName: 'Alice',
        join() { },
        on(event, fn) { handlersA[event] = fn; },
    });
    await mockIo._onConnection({
        userId: userB.toString(),
        userName: 'Bob',
        join() { },
        on(event, fn) { handlersB[event] = fn; },
    });

    try {
        // Blocker (Alice) cannot send 1-to-1 message to Bob
        let blockerSendAck = null;
        await handlersA.sendMessage({ conversationId: directConvoId.toString(), text: 'Hi' }, (r) => {
            blockerSendAck = r;
        });
        assert.equal(blockerSendAck.success, false);
        assert.match(blockerSendAck.message, /You blocked this user/i);

        // Blocked user (Bob) cannot send 1-to-1 message to Alice
        let blockedSendAck = null;
        await handlersB.sendMessage({ conversationId: directConvoId.toString(), text: 'Hello' }, (r) => {
            blockedSendAck = r;
        });
        assert.equal(blockedSendAck.success, false);
        assert.match(blockedSendAck.message, /blocked by this user/i);

        // Bob CAN still send in shared group chat
        let groupSendAck = null;
        await handlersB.sendMessage({ conversationId: groupConvoId.toString(), text: 'Group msg' }, (r) => {
            groupSendAck = r;
        });
        assert.equal(groupSendAck.success, true);

        // Forwarding to both blocked 1-to-1 and shared group succeeds for group and fails for 1-to-1
        let fwdAck = null;
        await handlersB.forwardMessage(
            { messageId: sourceMsgId.toString(), conversationIds: [directConvoId.toString(), groupConvoId.toString()] },
            (r) => { fwdAck = r; }
        );
        assert.equal(fwdAck.success, true);
        assert.equal(fwdAck.results[0].success, false);
        assert.match(fwdAck.results[0].message, /blocked by this user/i);
        assert.equal(fwdAck.results[1].success, true);

        // Blocked user (Bob) and blocker (Alice) cannot emit typing, stopTyping, or reactToMessage in 1-to-1
        const countBeforeBlockChecks = emitted.length;
        await handlersB.typing({ conversationId: directConvoId.toString() });
        await handlersA.typing({ conversationId: directConvoId.toString() });
        await handlersB.stopTyping({ conversationId: directConvoId.toString() });
        await handlersA.stopTyping({ conversationId: directConvoId.toString() });

        let reactAckB = null;
        await handlersB.reactToMessage(
            { messageId: directMsgId.toString(), emoji: '👍' },
            (r) => { reactAckB = r; }
        );
        assert.equal(reactAckB.success, false);
        assert.match(reactAckB.message, /blocked by this user/i);

        let reactAckA = null;
        await handlersA.reactToMessage(
            { messageId: directMsgId.toString(), emoji: '❤️' },
            (r) => { reactAckA = r; }
        );
        assert.equal(reactAckA.success, false);
        assert.match(reactAckA.message, /You blocked this user/i);

        const leakedEvents = emitted.slice(countBeforeBlockChecks);
        assert.equal(
            leakedEvents.filter((e) => ['typing', 'stopTyping', 'messageReaction'].includes(e.event)).length,
            0,
            'No typing, stopTyping, or messageReaction events should be emitted on blocked 1-to-1 chat'
        );

        // Reacting in shared group chat still succeeds for Bob
        const groupTargetMsg = messages.find((m) => m.conversationId.toString() === groupConvoId.toString());
        assert.ok(groupTargetMsg);
        let groupReactAck = null;
        await handlersB.reactToMessage(
            { messageId: groupTargetMsg._id.toString(), emoji: '🔥' },
            (r) => { groupReactAck = r; }
        );
        assert.equal(groupReactAck.success, true);
        await new Promise((r) => setTimeout(r, 15));
    } finally {
        User.findById = origUserFindById;
        Conversation.find = origConvoFind;
        Conversation.findById = origConvoFindById;
        Conversation.updateOne = origConvoUpdateOne;
        Message.create = origMsgCreate;
        Message.findById = origMsgFindById;
        Message.find = origMsgFind;
        Message.updateMany = origMsgUpdateMany;
    }
});
