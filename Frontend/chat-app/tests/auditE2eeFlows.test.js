import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPair,
  exportPublicKey,
  savePrivateKey,
  hasPrivateKey,
  ensureUserKeys,
  encryptMessageForPeer,
  decryptMessageForPeer,
  encryptMessageForGroup,
  decryptMessageForGroup,
  decryptMessageRecord,
  decryptConversationRecord,
  buildForwardPayloads,
  invalidateConversationKeyCache,
  clearE2eeMemoryCaches,
  UNABLE_TO_DECRYPT_TEXT,
} from '../src/crypto/e2ee.js';
import {
  registerWithKeys,
  loginWithKeys,
  unlockSessionWithPassword,
} from '../src/crypto/keyBackup.js';
import { hydrateSessionUser } from '../src/utils/authHelpers.js';

const createIndexedDBMock = () => {
  const databases = new Map();
  return {
    open(name) {
      const request = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        let stores = databases.get(name);
        const isUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db = {
          objectStoreNames: { contains: (s) => stores.has(s) },
          createObjectStore(s, opts = {}) {
            stores.set(s, { keyPath: opts.keyPath || 'id', data: new Map() });
            return {};
          },
          transaction(s) {
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore(target) {
                const meta = stores.get(target || s);
                const done = (req, val) => {
                  queueMicrotask(() => {
                    req.result = val;
                    req.onsuccess?.({ target: req });
                    queueMicrotask(() => tx.oncomplete?.());
                  });
                };
                return {
                  put(rec) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    meta.data.set(rec[meta.keyPath], rec);
                    done(req, rec[meta.keyPath]);
                    return req;
                  },
                  get(key) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    done(req, meta.data.get(key));
                    return req;
                  },
                  delete(key) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    meta.data.delete(key);
                    done(req, undefined);
                    return req;
                  },
                };
              },
            };
            return tx;
          },
          close() {},
        };
        request.result = db;
        if (isUpgrade && request.onupgradeneeded) request.onupgradeneeded({ target: request });
        request.onsuccess?.({ target: request });
      });
      return request;
    },
  };
};

test('unlockSessionWithPassword handles both needs_backup recovery and legacy needs_setup verification', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverUsers = new Map();
  const pw = 'StrongAuditPass123!';

  await registerWithKeys(
    { name: 'Alice', email: 'alice-u@test.com', phone: '9876543210', password: pw },
    {
      registerUser: async (payload) => {
        serverUsers.set('alice-u', {
          email: 'alice-u@test.com',
          authSecret: payload.password,
          publicKey: payload.publicKey,
          backup: {
            encryptedPrivateKey: payload.encryptedPrivateKey,
            keySalt: payload.keySalt,
            keyIv: payload.keyIv,
          },
        });
        return { user: { _id: 'alice-u', email: 'alice-u@test.com' }, token: 't1' };
      },
    }
  );

  const originalPub = serverUsers.get('alice-u').publicKey;

  // Simulate cleared IndexedDB while JWT session remains active
  globalThis.indexedDB = createIndexedDBMock();
  const keyStateBackup = await ensureUserKeys('alice-u', {
    fetchPublicKey: async (id) => ({
      userId: id,
      publicKey: serverUsers.get('alice-u').publicKey,
      keyUpdatedAt: 't1',
    }),
    fetchKeyBackup: async () => serverUsers.get('alice-u').backup,
  });
  assert.equal(keyStateBackup.status, 'needs_backup');

  // Wrong password fails unlock
  await assert.rejects(
    () =>
      unlockSessionWithPassword('alice-u', 'alice-u@test.com', 'WrongPass!', keyStateBackup, {
        fetchPublicKey: async (id) => ({ userId: id, publicKey: originalPub }),
      }),
    /Unable to unlock/i
  );
  assert.equal(await hasPrivateKey('alice-u'), false);

  // Correct password restores key without modifying server publicKey
  await unlockSessionWithPassword('alice-u', 'alice-u@test.com', pw, keyStateBackup, {
    fetchPublicKey: async (id) => ({ userId: id, publicKey: originalPub }),
  });
  assert.equal(await hasPrivateKey('alice-u'), true);
  assert.deepEqual(serverUsers.get('alice-u').publicKey, originalPub);

  // Legacy needs_setup account verifies password via verifyPassword and creates backup
  let legacyUploaded = false;
  await unlockSessionWithPassword(
    'legacy-u',
    'legacy@test.com',
    pw,
    { status: 'needs_setup' },
    {
      verifyPassword: async ({ email, password }) => {
        assert.equal(email, 'legacy@test.com');
        assert.notEqual(password, pw);
      },
      uploadPublicKey: async () => {
        legacyUploaded = true;
      },
      uploadBackup: async (backup) => {
        assert.ok(backup.encryptedPrivateKey);
      },
    }
  );
  assert.equal(legacyUploaded, true);
  assert.equal(await hasPrivateKey('legacy-u'), true);
});

test('Group E2EE add/remove member semantics, forced key-rotation retry, and fail-closed on missing local key', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  let groupMembers = ['alice', 'bob'];

  const provision = async (uid) => {
    const kp = await generateKeyPair();
    const pub = await exportPublicKey(kp.publicKey);
    await savePrivateKey(uid, kp.privateKey, pub);
    serverKeys.set(uid, { userId: uid, publicKey: pub, keyUpdatedAt: `t1-${uid}` });
  };

  await provision('alice');
  await provision('bob');
  await provision('carol');

  const fetchPublicKey = async (uid) =>
    serverKeys.get(uid) || { userId: uid, publicKey: null, keyUpdatedAt: null };
  const fetchGroupPublicKeys = async () =>
    groupMembers.map((uid) => serverKeys.get(uid));

  // Message 1 sent before Carol joins
  const preJoinEnc = await encryptMessageForGroup('alice', 'grp-audit', 'Before Carol joined', {
    fetchPublicKey,
    fetchGroupPublicKeys,
  });

  // Add Carol and invalidate cache
  groupMembers = ['alice', 'bob', 'carol'];
  invalidateConversationKeyCache('grp-audit');

  // Carol cannot decrypt pre-join message
  const carolPre = await decryptMessageForGroup(
    'carol',
    'alice',
    preJoinEnc.ciphertext,
    preJoinEnc.iv,
    preJoinEnc.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(carolPre, { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true });

  // Message 2 sent after Carol joins -> Carol decrypts
  const postJoinEnc = await encryptMessageForGroup('alice', 'grp-audit', 'Welcome Carol', {
    fetchPublicKey,
    fetchGroupPublicKeys,
  });
  const carolPost = await decryptMessageForGroup(
    'carol',
    'alice',
    postJoinEnc.ciphertext,
    postJoinEnc.iv,
    postJoinEnc.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(carolPost, { text: 'Welcome Carol', decryptionFailed: false });

  // Remove Bob -> Bob excluded from Message 3 wrappedKeys
  groupMembers = ['alice', 'carol'];
  invalidateConversationKeyCache('grp-audit');
  const postRemoveEnc = await encryptMessageForGroup('alice', 'grp-audit', 'Secret after Bob left', {
    fetchPublicKey,
    fetchGroupPublicKeys,
  });
  const bobAfterRemove = await decryptMessageForGroup(
    'bob',
    'alice',
    postRemoveEnc.ciphertext,
    postRemoveEnc.iv,
    postRemoveEnc.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(bobAfterRemove, { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true });

  // Sender Alice rotates key -> Carol has stale Alice key cached -> decrypt retries with forceRefresh: true
  const kpAlice2 = await generateKeyPair();
  const pubAlice2 = await exportPublicKey(kpAlice2.publicKey);
  await savePrivateKey('alice', kpAlice2.privateKey, pubAlice2);
  serverKeys.set('alice', { userId: 'alice', publicKey: pubAlice2, keyUpdatedAt: 't2-alice' });

  // Prime Carol's cache with old t1-alice key, then Alice sends with new key
  const afterRotate = await encryptMessageForGroup('alice', 'grp-audit', 'Rotated sender key', {
    fetchPublicKey,
    fetchGroupPublicKeys,
  });
  const carolDecRotated = await decryptMessageForGroup(
    'carol',
    'alice',
    afterRotate.ciphertext,
    afterRotate.iv,
    afterRotate.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(carolDecRotated, { text: 'Rotated sender key', decryptionFailed: false });

  // Starred group message decrypts via decryptMessageRecord
  const starredGroupRecord = await decryptMessageRecord(
    {
      _id: 'star-1',
      sender: { _id: 'alice', name: 'Alice' },
      text: '',
      ciphertext: afterRotate.ciphertext,
      iv: afterRotate.iv,
      isEncrypted: true,
      wrappedKeys: afterRotate.wrappedKeys,
    },
    { _id: 'grp-audit', isGroup: true },
    'carol',
    { fetchPublicKey }
  );
  assert.equal(starredGroupRecord.text, 'Rotated sender key');

  // Fail-closed: keyed peer/group when local private key is missing MUST throw (never downgrade to plaintext)
  globalThis.indexedDB = createIndexedDBMock();
  await assert.rejects(
    () => encryptMessageForPeer('alice', 'carol', 'Should throw', { fetchPublicKey }),
    /Local private key missing/i
  );
  await assert.rejects(
    () =>
      encryptMessageForGroup('alice', 'grp-audit', 'Should throw', {
        fetchPublicKey,
        fetchGroupPublicKeys,
      }),
    /Local private key missing/i
  );
});

test('Legacy IndexedDB record without local publicKey falls back to needs_backup when server backup exists, or existing when no backup', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const localKp = await generateKeyPair();
  // Save private key WITHOUT publicKey (legacy record format)
  await savePrivateKey('legacy-idb', localKp.privateKey);

  const otherKp = await generateKeyPair();
  const otherPub = await exportPublicKey(otherKp.publicKey);

  const withBackup = await ensureUserKeys('legacy-idb', {
    fetchPublicKey: async () => ({
      userId: 'legacy-idb',
      publicKey: otherPub,
      keyUpdatedAt: 't-server',
    }),
    fetchKeyBackup: async () => ({
      encryptedPrivateKey: 'cipher==',
      keySalt: 'salt==',
      keyIv: 'iv==',
    }),
  });
  assert.equal(withBackup.status, 'needs_backup');

  const withoutBackup = await ensureUserKeys('legacy-idb', {
    fetchPublicKey: async () => ({
      userId: 'legacy-idb',
      publicKey: otherPub,
      keyUpdatedAt: 't-server',
    }),
    fetchKeyBackup: async () => null,
  });
  assert.equal(withoutBackup.status, 'existing');
});

test('buildForwardPayloads re-encrypts E2EE text per 1-to-1 and group target, falls back for legacy targets, blocks decryptionFailed, and preserves attachments', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  const provision = async (uid) => {
    const kp = await generateKeyPair();
    const pub = await exportPublicKey(kp.publicKey);
    await savePrivateKey(uid, kp.privateKey, pub);
    serverKeys.set(uid, { userId: uid, publicKey: pub, keyUpdatedAt: `t1-${uid}` });
  };

  await provision('alice-f');
  await provision('bob-f');
  await provision('carol-f');

  const fetchPublicKey = async (uid) =>
    serverKeys.get(uid) || { userId: uid, publicKey: null, keyUpdatedAt: null };
  const fetchGroupPublicKeys = async () => [
    serverKeys.get('alice-f'),
    serverKeys.get('bob-f'),
    serverKeys.get('carol-f'),
  ];

  // 1. Block undecryptable messages (decryptionFailed or encrypted with empty text)
  await assert.rejects(
    () =>
      buildForwardPayloads(
        'alice-f',
        { _id: 'm-bad', isEncrypted: true, text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true },
        [{ _id: 'c-direct', isGroup: false, members: ['alice-f', 'bob-f'] }],
        { fetchPublicKey, fetchGroupPublicKeys }
      ),
    /could not be decrypted/i
  );

  await assert.rejects(
    () =>
      buildForwardPayloads(
        'alice-f',
        { _id: 'm-empty-enc', isEncrypted: true, text: '' },
        [{ _id: 'c-direct', isGroup: false, members: ['alice-f', 'bob-f'] }],
        { fetchPublicKey, fetchGroupPublicKeys }
      ),
    /could not be decrypted/i
  );

  // 2. Forward decrypted E2EE text to E2EE 1-to-1, E2EE group, and legacy 1-to-1 chat
  const directConvo = { _id: 'c-direct', isGroup: false, members: ['alice-f', 'bob-f'] };
  const groupConvo = { _id: 'c-group', isGroup: true, members: ['alice-f', 'bob-f', 'carol-f'] };
  const legacyConvo = { _id: 'c-legacy', isGroup: false, members: ['alice-f', 'legacy-user'] };

  const { targets, forwardedText } = await buildForwardPayloads(
    'alice-f',
    { _id: 'm-ok', isEncrypted: true, text: 'Top secret forwarded plan' },
    [directConvo, groupConvo, legacyConvo],
    { fetchPublicKey, fetchGroupPublicKeys }
  );

  assert.equal(forwardedText, 'Top secret forwarded plan');
  assert.equal(targets.length, 3);

  // Target 0: E2EE 1-to-1 -> Bob decrypts
  assert.equal(targets[0].isEncrypted, true);
  assert.equal(targets[0].text, undefined);
  const bobDirectDec = await decryptMessageForPeer(
    'bob-f',
    'alice-f',
    targets[0].ciphertext,
    targets[0].iv,
    { fetchPublicKey }
  );
  assert.deepEqual(bobDirectDec, { text: 'Top secret forwarded plan', decryptionFailed: false });

  // Target 1: E2EE Group -> Carol decrypts via wrappedKeys
  assert.equal(targets[1].isEncrypted, true);
  assert.equal(targets[1].wrappedKeys.length, 3);
  const carolGroupDec = await decryptMessageForGroup(
    'carol-f',
    'alice-f',
    targets[1].ciphertext,
    targets[1].iv,
    targets[1].wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(carolGroupDec, { text: 'Top secret forwarded plan', decryptionFailed: false });

  // Target 2: Legacy 1-to-1 -> plaintext fallback
  assert.deepEqual(targets[2], {
    conversationId: 'c-legacy',
    isEncrypted: false,
    text: 'Top secret forwarded plan',
  });

  // 3. Attachment / voice-note forward preserves empty text & avoids encryption
  const attachResult = await buildForwardPayloads(
    'alice-f',
    {
      _id: 'm-audio',
      isEncrypted: false,
      text: '',
      attachment: { kind: 'audio', url: 'https://res.cloudinary.com/demo/video/upload/v1/a.webm' },
    },
    [directConvo],
    { fetchPublicKey }
  );
  assert.deepEqual(attachResult.targets, [{ conversationId: 'c-direct', isEncrypted: false }]);
});

test('hydrateSessionUser recovers missing/corrupted localStorage.user via /auth/me and clears invalid sessions', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };

  const makeJwt = (payloadObj) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    return `${header}.${payload}.sig`;
  };
  const validToken = makeJwt({ id: 'u-1', exp: Math.floor(Date.now() / 1000) + 3600 });

  // Corrupted user JSON with valid token hydrates via fetchMe and persists user
  localStorage.setItem('token', validToken);
  localStorage.setItem('user', '{corrupted-json');
  const okRes = await hydrateSessionUser({
    fetchMe: async () => ({ _id: 'u-1', name: 'Alice', email: 'alice@test.com' }),
  });
  assert.equal(okRes.status, 'ok');
  assert.equal(okRes.user._id, 'u-1');
  assert.equal(JSON.parse(localStorage.getItem('user')).name, 'Alice');

  // Missing user + 401 from fetchMe clears token/user and returns unauthenticated
  localStorage.removeItem('user');
  const failRes = await hydrateSessionUser({
    fetchMe: async () => {
      throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
    },
  });
  assert.equal(failRes.status, 'unauthenticated');
  assert.equal(localStorage.getItem('token'), null);
  assert.equal(localStorage.getItem('user'), null);
});

test('loginWithKeys migrates legacy pre-backup account on 401, provisions keys, and stops sending legacyPassword afterward', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const rawPw = 'LegacyUserPass123!';
  const legacyUser = {
    _id: 'legacy-migrated-1',
    email: 'legacy-m@test.com',
    legacyRawPassword: rawPw,
    migratedAuthSecret: null,
    publicKey: null,
    backup: null,
  };
  const loginBodies = [];

  const mockLoginUser = async (payload) => {
    loginBodies.push(payload);
    if (legacyUser.migratedAuthSecret && payload.password === legacyUser.migratedAuthSecret) {
      return { user: { _id: legacyUser._id, email: legacyUser.email }, token: 'tok-ok' };
    }
    if (
      !legacyUser.backup &&
      payload.legacyPassword &&
      payload.legacyPassword === legacyUser.legacyRawPassword
    ) {
      legacyUser.migratedAuthSecret = payload.password;
      return { user: { _id: legacyUser._id, email: legacyUser.email }, token: 'tok-migrated' };
    }
    throw Object.assign(new Error('Invalid email or password'), { status: 401 });
  };

  await loginWithKeys(legacyUser.email, rawPw, {
    loginUser: mockLoginUser,
    fetchPublicKey: async (id) => ({
      userId: id,
      publicKey: legacyUser.publicKey,
      keyUpdatedAt: legacyUser.publicKey ? 't1' : null,
    }),
    fetchKeyBackup: async () => legacyUser.backup,
    uploadPublicKey: async (jwk) => {
      legacyUser.publicKey = jwk;
    },
    uploadBackup: async (backup) => {
      legacyUser.backup = backup;
    },
  });

  // 1st attempt sent authSecret only, 2nd migrated with legacyPassword, and keys were created & backed up
  assert.equal(loginBodies.length, 2);
  assert.equal(loginBodies[0].legacyPassword, undefined);
  assert.equal(loginBodies[1].legacyPassword, rawPw);
  assert.ok(legacyUser.publicKey);
  assert.ok(legacyUser.backup?.encryptedPrivateKey);
  assert.equal(await hasPrivateKey(legacyUser._id), true);

  // Subsequent login (even on a fresh browser) succeeds on 1st call WITHOUT sending legacyPassword
  globalThis.indexedDB = createIndexedDBMock();
  loginBodies.length = 0;
  await loginWithKeys(legacyUser.email, rawPw, {
    loginUser: mockLoginUser,
    fetchPublicKey: async (id) => ({
      userId: id,
      publicKey: legacyUser.publicKey,
      keyUpdatedAt: 't1',
    }),
    fetchKeyBackup: async () => legacyUser.backup,
  });
  assert.equal(loginBodies.length, 1);
  assert.equal(loginBodies[0].legacyPassword, undefined);
  assert.equal(await hasPrivateKey(legacyUser._id), true);
});

test('decryptConversationRecord decrypts single-conversation E2EE previews for handleMessageUser and newConversation', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const aliceId = 'alice-single';
  const bobId = 'bob-single';
  const keys = new Map();
  for (const uid of [aliceId, bobId]) {
    const kp = await generateKeyPair(false);
    await savePrivateKey(uid, kp.privateKey);
    keys.set(uid, await exportPublicKey(kp.publicKey));
  }
  const fetchPublicKey = async (id) => ({
    userId: id,
    publicKey: keys.get(id) || null,
    keyUpdatedAt: 'k1',
  });

  const encDirect = await encryptMessageForPeer(bobId, aliceId, 'Direct preview text', { fetchPublicKey });
  const directConvo = {
    _id: 'convo-single-direct',
    isGroup: false,
    members: [{ _id: aliceId }, { _id: bobId }],
    lastMessage: {
      _id: 'msg-d',
      sender: { _id: bobId, name: 'Bob' },
      text: '',
      ciphertext: encDirect.ciphertext,
      iv: encDirect.iv,
      isEncrypted: true,
    },
  };

  const decryptedDirect = await decryptConversationRecord(directConvo, aliceId, { fetchPublicKey });
  assert.equal(decryptedDirect.lastMessage.text, 'Direct preview text');

  const encGroup = await encryptMessageForGroup(bobId, 'convo-single-group', 'Group preview text', {
    fetchPublicKey,
    fetchGroupPublicKeys: async () => [
      { userId: aliceId, publicKey: keys.get(aliceId) },
      { userId: bobId, publicKey: keys.get(bobId) },
    ],
  });
  const groupConvo = {
    _id: 'convo-single-group',
    isGroup: true,
    members: [{ _id: aliceId }, { _id: bobId }],
    lastMessage: {
      _id: 'msg-g',
      sender: { _id: bobId, name: 'Bob' },
      text: '',
      ciphertext: encGroup.ciphertext,
      iv: encGroup.iv,
      wrappedKeys: encGroup.wrappedKeys,
      isEncrypted: true,
    },
  };

  const decryptedGroup = await decryptConversationRecord(groupConvo, aliceId, { fetchPublicKey });
  assert.equal(decryptedGroup.lastMessage.text, 'Group preview text');

  // Plaintext conversation stays untouched
  const plainConvo = { _id: 'convo-plain', lastMessage: { _id: 'msg-p', text: 'Plain', isEncrypted: false } };
  assert.equal(await decryptConversationRecord(plainConvo, aliceId, { fetchPublicKey }), plainConvo);
});
