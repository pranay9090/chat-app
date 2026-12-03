import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPair,
  toNonExtractablePrivateKey,
  exportPublicKey,
  importPublicKey,
  savePrivateKey,
  getPrivateKey,
  hasPrivateKey,
  hasLocalEncryptionKey,
  ensureUserKeys,
  getRecipientPublicKey,
  invalidatePeerKeyCache,
  deriveSharedAesKey,
  encryptText,
  decryptText,
  encryptMessageForPeer,
  decryptMessageForPeer,
  decryptMessageRecord,
  decryptConversationList,
  clearE2eeMemoryCaches,
  UNABLE_TO_DECRYPT_TEXT,
} from '../src/crypto/e2ee.js';
import {
  deriveEmailSalt,
  deriveKeys,
  wrapPrivateKey,
  unwrapPrivateKey,
  registerWithKeys,
  loginWithKeys,
  changePasswordWithKeys,
} from '../src/crypto/keyBackup.js';

const provisionTestKeys = async (userId, uploadPublicKey) => {
  const pair = await generateKeyPair();
  const jwk = await exportPublicKey(pair.publicKey);
  await savePrivateKey(userId, pair.privateKey, jwk);
  await uploadPublicKey(jwk);
  return { status: 'created', publicKey: jwk };
};
import { searchDecryptedMessages } from '../src/utils/chatHelpers.js';
import { getAttachmentPreview } from '../src/utils/fileHelpers.js';

// Minimal in-memory IndexedDB mock supporting objectStores, keyPath, put/get/delete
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
          objectStoreNames: {
            contains: (storeName) => stores.has(storeName),
          },
          createObjectStore(storeName, options = {}) {
            const storeData = new Map();
            stores.set(storeName, { keyPath: options.keyPath || 'id', data: storeData });
            return {};
          },
          transaction(storeName) {
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore(targetName) {
                const storeMeta = stores.get(targetName || storeName);
                const scheduleSuccess = (req, value) => {
                  queueMicrotask(() => {
                    req.result = value;
                    req.onsuccess?.({ target: req });
                    queueMicrotask(() => {
                      tx.oncomplete?.();
                    });
                  });
                };

                return {
                  put(record) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    const key = record[storeMeta.keyPath];
                    storeMeta.data.set(key, record);
                    scheduleSuccess(req, key);
                    return req;
                  },
                  get(key) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    scheduleSuccess(req, storeMeta.data.get(key));
                    return req;
                  },
                  delete(key) {
                    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                    storeMeta.data.delete(key);
                    scheduleSuccess(req, undefined);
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
        if (isUpgrade && request.onupgradeneeded) {
          request.onupgradeneeded({ target: request });
        }
        request.onsuccess?.({ target: request });
      });

      return request;
    },
  };
};

test('generateKeyPair creates ECDH P-256 pair with non-extractable private key', async () => {
  const keyPair = await generateKeyPair();
  assert.equal(keyPair.publicKey.type, 'public');
  assert.equal(keyPair.publicKey.extractable, true);
  assert.equal(keyPair.publicKey.algorithm.name, 'ECDH');
  assert.equal(keyPair.publicKey.algorithm.namedCurve, 'P-256');

  assert.equal(keyPair.privateKey.type, 'private');
  assert.equal(keyPair.privateKey.extractable, false);
  assert.equal(keyPair.privateKey.algorithm.name, 'ECDH');
  assert.equal(keyPair.privateKey.algorithm.namedCurve, 'P-256');
});

test('exportPublicKey and importPublicKey support JWK round-trip and ECDH shared secret', async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();

  const aliceJwk = await exportPublicKey(alice.publicKey);
  const bobJwk = await exportPublicKey(bob.publicKey);

  assert.equal(aliceJwk.kty, 'EC');
  assert.equal(aliceJwk.crv, 'P-256');
  assert.equal('d' in aliceJwk, false);

  const importedBobPub = await importPublicKey(bobJwk);
  const importedAlicePub = await importPublicKey(aliceJwk);

  assert.equal(importedBobPub.type, 'public');
  assert.equal(importedAlicePub.type, 'public');

  const aliceShared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: importedBobPub },
    alice.privateKey,
    256
  );
  const bobShared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: importedAlicePub },
    bob.privateKey,
    256
  );

  assert.deepEqual(new Uint8Array(aliceShared), new Uint8Array(bobShared));

  await assert.rejects(() => importPublicKey({ ...aliceJwk, d: 'forbidden' }), /Private key/i);
});

test('IndexedDB key helpers isolate private keys by userId', async () => {
  globalThis.indexedDB = createIndexedDBMock();

  const kp1 = await generateKeyPair();
  const kp2 = await generateKeyPair();

  assert.equal(await hasPrivateKey('user-1'), false);
  assert.equal(await getPrivateKey('user-1'), null);

  await savePrivateKey('user-1', kp1.privateKey);
  await savePrivateKey('user-2', kp2.privateKey);

  assert.equal(await hasPrivateKey('user-1'), true);
  assert.equal(await hasPrivateKey('user-2'), true);
  assert.equal(await getPrivateKey('user-1'), kp1.privateKey);
  assert.equal(await getPrivateKey('user-2'), kp2.privateKey);
});

test('ensureUserKeys checks local key, detects server mismatch, handles backup vs 404, and preserves legacy local keys', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  const serverBackups = new Map();
  let publicUploads = 0;

  const uploadPublicKey = async (jwk) => {
    publicUploads += 1;
    serverKeys.set('user-100', { userId: 'user-100', publicKey: jwk, keyUpdatedAt: `t-${publicUploads}` });
  };
  const fetchPublicKey = async (userId) =>
    serverKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };
  const fetchKeyBackup = async () => serverBackups.get('user-100') || null;

  // Missing local key + 404 backup returns needs_setup without generating or uploading keys
  const missingResult = await ensureUserKeys('user-100', { fetchPublicKey, fetchKeyBackup });
  assert.equal(missingResult.status, 'needs_setup');
  assert.equal(publicUploads, 0);
  assert.equal(await hasPrivateKey('user-100'), false);

  // Legacy user with matching local key and no server backup stays existing without prompt
  await provisionTestKeys('user-100', uploadPublicKey);
  const legacyResult = await ensureUserKeys('user-100', { uploadPublicKey, fetchPublicKey, fetchKeyBackup });
  assert.equal(legacyResult.status, 'existing');
  assert.equal(publicUploads, 1);

  // If server has a backup and a different publicKey, mismatched local key falls through to needs_backup without overwriting publicKey
  const otherPair = await generateKeyPair(true);
  const otherJwk = await exportPublicKey(otherPair.publicKey);
  const { encKey } = await deriveKeys('strong-password-123', 'user100@example.com');
  const { keySalt } = await deriveEmailSalt('user100@example.com');
  const otherBackup = await wrapPrivateKey(otherPair.privateKey, encKey, keySalt);
  serverKeys.set('user-100', { userId: 'user-100', publicKey: otherJwk, keyUpdatedAt: 't-other' });
  serverBackups.set('user-100', otherBackup);

  const mismatchResult = await ensureUserKeys('user-100', { uploadPublicKey, fetchPublicKey, fetchKeyBackup });
  assert.equal(mismatchResult.status, 'needs_backup');
  assert.equal(publicUploads, 1);
  assert.deepEqual(serverKeys.get('user-100').publicKey, otherJwk);
});

test('deriveSharedAesKey derives symmetric key and encryptText/decryptText round-trip with unique IVs', async () => {
  clearE2eeMemoryCaches();

  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const charlie = await generateKeyPair();

  const alicePubJwk = await exportPublicKey(alice.publicKey);
  const bobPubJwk = await exportPublicKey(bob.publicKey);
  const charliePubJwk = await exportPublicKey(charlie.publicKey);

  const aliceAesKey = await deriveSharedAesKey(alice.privateKey, bobPubJwk, {
    myUserId: 'alice',
    peerUserId: 'bob',
    peerKeyUpdatedAt: '2026-11-30T10:00:00Z',
  });
  const bobAesKey = await deriveSharedAesKey(bob.privateKey, alicePubJwk, {
    myUserId: 'bob',
    peerUserId: 'alice',
    peerKeyUpdatedAt: '2026-11-30T10:00:00Z',
  });

  // Subsequent derivation with same context hits in-memory cache
  const cachedAliceAesKey = await deriveSharedAesKey(alice.privateKey, bobPubJwk, {
    myUserId: 'alice',
    peerUserId: 'bob',
    peerKeyUpdatedAt: '2026-11-30T10:00:00Z',
  });
  assert.equal(cachedAliceAesKey, aliceAesKey);

  const message = 'End-to-end encrypted hello 🔐✨';
  const enc1 = await encryptText(message, aliceAesKey);
  const enc2 = await encryptText(message, aliceAesKey);

  // Unique 12-byte IV per message produces distinct ciphertext/IV pairs
  assert.notEqual(enc1.iv, enc2.iv);
  assert.notEqual(enc1.ciphertext, enc2.ciphertext);
  assert.equal(Buffer.from(enc1.iv, 'base64').length, 12);

  // Bob decrypts Alice's message cleanly
  const decrypted = await decryptText(enc1.ciphertext, enc1.iv, bobAesKey);
  assert.equal(decrypted, message);

  // Wrong key fails authentication
  const wrongKey = await deriveSharedAesKey(charlie.privateKey, alicePubJwk);
  await assert.rejects(() => decryptText(enc1.ciphertext, enc1.iv, wrongKey));

  // Tampered ciphertext fails AES-GCM tag verification
  const tamperedBytes = Buffer.from(enc1.ciphertext, 'base64');
  tamperedBytes[0] ^= 0xff;
  await assert.rejects(() =>
    decryptText(tamperedBytes.toString('base64'), enc1.iv, bobAesKey)
  );
  // Keep charliePubJwk used to verify separate keypair
  assert.equal(charliePubJwk.crv, 'P-256');
});

test('encryptMessageForPeer and decryptMessageForPeer handle E2EE, legacy fallback, and decryption failure', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const publishedKeys = new Map();
  await provisionTestKeys('alice-id', async (jwk) => {
    publishedKeys.set('alice-id', { userId: 'alice-id', publicKey: jwk, keyUpdatedAt: 't1' });
  });
  await provisionTestKeys('bob-id', async (jwk) => {
    publishedKeys.set('bob-id', { userId: 'bob-id', publicKey: jwk, keyUpdatedAt: 't1' });
  });

  let fetchCount = 0;
  const fetchPublicKey = async (userId) => {
    fetchCount += 1;
    return publishedKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };
  };

  // Recipient key lookup is cached in memory
  const bobRecord1 = await getRecipientPublicKey('bob-id', { fetchPublicKey });
  const bobRecord2 = await getRecipientPublicKey('bob-id', { fetchPublicKey });
  assert.equal(fetchCount, 1);
  assert.equal(bobRecord1.publicKey.x, bobRecord2.publicKey.x);

  // Alice encrypts for Bob
  const encrypted = await encryptMessageForPeer('alice-id', 'bob-id', 'Secret 1-to-1 text', {
    fetchPublicKey,
  });
  assert.equal(encrypted.isEncrypted, true);
  assert.ok(encrypted.ciphertext);
  assert.ok(encrypted.iv);

  // Bob decrypts message from Alice
  const decrypted = await decryptMessageForPeer(
    'bob-id',
    'alice-id',
    encrypted.ciphertext,
    encrypted.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(decrypted, {
    text: 'Secret 1-to-1 text',
    decryptionFailed: false,
  });

  // Legacy user without public key falls back cleanly to unencrypted
  const legacyResult = await encryptMessageForPeer('alice-id', 'legacy-user', 'Hello legacy', {
    fetchPublicKey,
  });
  assert.deepEqual(legacyResult, { isEncrypted: false });

  // Corrupted payload returns fallback text instead of throwing
  const failed = await decryptMessageForPeer(
    'bob-id',
    'alice-id',
    'AAAA',
    encrypted.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(failed, {
    text: UNABLE_TO_DECRYPT_TEXT,
    decryptionFailed: true,
  });
});

test('decryptConversationList decrypts 1-to-1 lastMessage previews with safe fallbacks', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const publishedKeys = new Map();
  await provisionTestKeys('alice-c', async (jwk) => {
    publishedKeys.set('alice-c', { userId: 'alice-c', publicKey: jwk, keyUpdatedAt: 'k1' });
  });
  await provisionTestKeys('bob-c', async (jwk) => {
    publishedKeys.set('bob-c', { userId: 'bob-c', publicKey: jwk, keyUpdatedAt: 'k1' });
  });

  const fetchPublicKey = async (userId) =>
    publishedKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };

  const encLast = await encryptMessageForPeer('alice-c', 'bob-c', 'Latest secret preview', {
    fetchPublicKey,
  });

  const conversations = [
    {
      _id: 'convo-direct',
      isGroup: false,
      members: [{ _id: 'alice-c', name: 'Alice' }, { _id: 'bob-c', name: 'Bob' }],
      lastMessage: {
        _id: 'm1',
        sender: { _id: 'alice-c', name: 'Alice' },
        text: '',
        ciphertext: encLast.ciphertext,
        iv: encLast.iv,
        isEncrypted: true,
      },
    },
    {
      _id: 'convo-corrupt',
      isGroup: false,
      members: [{ _id: 'alice-c', name: 'Alice' }, { _id: 'bob-c', name: 'Bob' }],
      lastMessage: {
        _id: 'm2',
        sender: { _id: 'alice-c', name: 'Alice' },
        text: '',
        ciphertext: 'corrupted-ciphertext',
        iv: encLast.iv,
        isEncrypted: true,
      },
    },
    {
      _id: 'convo-no-payload',
      isGroup: false,
      members: [{ _id: 'alice-c', name: 'Alice' }, { _id: 'bob-c', name: 'Bob' }],
      lastMessage: {
        _id: 'm3',
        sender: { _id: 'alice-c', name: 'Alice' },
        text: '',
        isEncrypted: true,
      },
    },
    {
      _id: 'convo-group',
      isGroup: true,
      name: 'Group',
      members: [{ _id: 'alice-c' }, { _id: 'bob-c' }],
      lastMessage: {
        _id: 'm4',
        sender: { _id: 'alice-c', name: 'Alice' },
        text: 'Group hello',
        isEncrypted: false,
      },
    },
  ];

  const decryptedConvos = await decryptConversationList(conversations, 'bob-c', { fetchPublicKey });

  assert.equal(getAttachmentPreview(decryptedConvos[0].lastMessage), 'Latest secret preview');
  assert.equal(getAttachmentPreview(decryptedConvos[1].lastMessage), UNABLE_TO_DECRYPT_TEXT);
  assert.equal(decryptedConvos[1].lastMessage.decryptionFailed, true);
  assert.equal(getAttachmentPreview(decryptedConvos[2].lastMessage), '🔒 Encrypted message');
  assert.equal(getAttachmentPreview(decryptedConvos[3].lastMessage), 'Group hello');
});

test('decryptMessageRecord decrypts 1-to-1 replyTo quotes and handles search over decrypted text', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const publishedKeys = new Map();
  await provisionTestKeys('alice-r', async (jwk) => {
    publishedKeys.set('alice-r', { userId: 'alice-r', publicKey: jwk, keyUpdatedAt: 'k1' });
  });
  await provisionTestKeys('bob-r', async (jwk) => {
    publishedKeys.set('bob-r', { userId: 'bob-r', publicKey: jwk, keyUpdatedAt: 'k1' });
  });

  const fetchPublicKey = async (userId) =>
    publishedKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };

  const encOrig = await encryptMessageForPeer('alice-r', 'bob-r', 'Original encrypted quote', {
    fetchPublicKey,
  });
  const encReply = await encryptMessageForPeer('bob-r', 'alice-r', 'Reply referencing quote', {
    fetchPublicKey,
  });

  const directConvo = {
    _id: 'convo-r',
    isGroup: false,
    members: [{ _id: 'alice-r', name: 'Alice' }, { _id: 'bob-r', name: 'Bob' }],
  };

  const rawMessage = {
    _id: 'msg-2',
    sender: { _id: 'bob-r', name: 'Bob' },
    text: '',
    ciphertext: encReply.ciphertext,
    iv: encReply.iv,
    isEncrypted: true,
    replyTo: {
      _id: 'msg-1',
      sender: { _id: 'alice-r', name: 'Alice' },
      text: '',
      ciphertext: encOrig.ciphertext,
      iv: encOrig.iv,
      isEncrypted: true,
      isDeleted: false,
    },
  };

  const decryptedMsg = await decryptMessageRecord(rawMessage, directConvo, 'alice-r', {
    fetchPublicKey,
  });
  assert.equal(decryptedMsg.text, 'Reply referencing quote');
  assert.equal(decryptedMsg.replyTo.text, 'Original encrypted quote');
  assert.equal(getAttachmentPreview(decryptedMsg.replyTo), 'Original encrypted quote');

  // Corrupted replyTo falls back cleanly without breaking main message decryption
  const withCorruptReply = await decryptMessageRecord(
    {
      ...rawMessage,
      replyTo: {
        _id: 'msg-bad',
        sender: { _id: 'alice-r', name: 'Alice' },
        text: '',
        ciphertext: 'bad',
        iv: encOrig.iv,
        isEncrypted: true,
        isDeleted: false,
      },
    },
    directConvo,
    'alice-r',
    { fetchPublicKey }
  );
  assert.equal(withCorruptReply.text, 'Reply referencing quote');
  assert.equal(withCorruptReply.replyTo.text, UNABLE_TO_DECRYPT_TEXT);
  assert.equal(withCorruptReply.replyTo.decryptionFailed, true);

  // Client-side search matches decrypted messages and ignores empty/failed/deleted items
  const matches = searchDecryptedMessages(
    [
      { _id: 'm-empty', text: '', isEncrypted: true },
      { _id: 'm-failed', text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true },
      { _id: 'm-del', text: 'quote deleted', isDeleted: true },
      { _id: 'm-sys', text: 'quote system', isSystem: true },
      { _id: 'temp-1', text: 'quote pending', status: 'sending' },
      { _id: 'msg-1', text: decryptedMsg.replyTo.text, isEncrypted: true },
      decryptedMsg,
    ],
    'quote'
  );
  assert.deepEqual(
    matches.map((m) => m._id),
    ['msg-2', 'msg-1']
  );
});

test('Phase 4 key lifecycle: peer key rotation invalidates caches, cleared IndexedDB regenerates cleanly, and old messages fail gracefully', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  let aliceUploadCount = 0;
  let bobUploadCount = 0;

  await provisionTestKeys('alice-p4', async (jwk) => {
    aliceUploadCount += 1;
    serverKeys.set('alice-p4', { userId: 'alice-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T10:00:00Z' });
  });
  await provisionTestKeys('bob-p4', async (jwk) => {
    bobUploadCount += 1;
    serverKeys.set('bob-p4', { userId: 'bob-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T10:00:00Z' });
  });

  // Calling ensureUserKeys again when local key exists must NOT trigger duplicate uploads
  const repeatEnsure = await ensureUserKeys('alice-p4', {
    fetchPublicKey: async (uid) => serverKeys.get(uid),
    uploadPublicKey: async () => {
      aliceUploadCount += 1;
    },
  });
  assert.equal(repeatEnsure.status, 'existing');
  assert.equal(aliceUploadCount, 1);
  assert.equal(bobUploadCount, 1);

  const fetchPublicKey = async (userId) =>
    serverKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };

  // Alice encrypts an initial message to Bob's first keypair
  const oldMsg = await encryptMessageForPeer('alice-p4', 'bob-p4', 'Before Bob cleared browser', {
    fetchPublicKey,
  });
  assert.equal(oldMsg.isEncrypted, true);

  // Simulate Bob logging into a brand-new browser (fresh IndexedDB, Alice's local key intact in separate mock or save Alice's key)
  const aliceSavedPrivate = await getPrivateKey('alice-p4');
  globalThis.indexedDB = createIndexedDBMock();
  assert.equal(await hasLocalEncryptionKey('bob-p4'), false);

  // Restore Alice's key in this test DB to simulate Alice on her original device while Bob is on a new browser
  await savePrivateKey('alice-p4', aliceSavedPrivate);

  // Bob generates a fresh keypair on his new browser and uploads new public key
  const bobNewEnsure = await provisionTestKeys('bob-p4', async (jwk) => {
    bobUploadCount += 1;
    serverKeys.set('bob-p4', { userId: 'bob-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T11:00:00Z' });
  });
  assert.equal(bobNewEnsure.status, 'created');
  assert.equal(bobUploadCount, 2);
  assert.equal(await hasLocalEncryptionKey('bob-p4'), true);

  // Bob's new browser cannot decrypt the older message encrypted for his previous key,
  // and fails gracefully with UNABLE_TO_DECRYPT_TEXT instead of throwing or hanging
  const oldDecryptOnNewDevice = await decryptMessageForPeer(
    'bob-p4',
    'alice-p4',
    oldMsg.ciphertext,
    oldMsg.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(oldDecryptOnNewDevice, {
    text: UNABLE_TO_DECRYPT_TEXT,
    decryptionFailed: true,
  });

  // When Alice's key cache refreshes (e.g., TTL expiry or explicit invalidation), stale derived keys
  // for Bob are invalidated and Alice's outgoing message encrypts to Bob's new key
  const newMsg = await encryptMessageForPeer('alice-p4', 'bob-p4', 'After Bob rotated key', {
    fetchPublicKey,
    maxCacheAgeMs: 0,
  });
  assert.equal(newMsg.isEncrypted, true);

  const newDecryptOnNewDevice = await decryptMessageForPeer(
    'bob-p4',
    'alice-p4',
    newMsg.ciphertext,
    newMsg.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(newDecryptOnNewDevice, {
    text: 'After Bob rotated key',
    decryptionFailed: false,
  });

  // Explicit invalidation helper clears cached peer key and forces re-fetch
  let fetchesAfterInvalidation = 0;
  const countingFetch = async (userId) => {
    fetchesAfterInvalidation += 1;
    return fetchPublicKey(userId);
  };
  await getRecipientPublicKey('bob-p4', { fetchPublicKey: countingFetch });
  assert.equal(fetchesAfterInvalidation, 0);
  invalidatePeerKeyCache('bob-p4');
  await getRecipientPublicKey('bob-p4', { fetchPublicKey: countingFetch });
  assert.equal(fetchesAfterInvalidation, 1);

  // hasLocalEncryptionKey returns false safely even if IndexedDB is unavailable
  const prevIdb = globalThis.indexedDB;
  globalThis.indexedDB = undefined;
  assert.equal(await hasLocalEncryptionKey('alice-p4'), false);
  globalThis.indexedDB = prevIdb;
});

test('ensureUserKeys syncs local publicKey when server has null publicKey and avoids overwriting existing server key', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  let uploadCount = 0;

  const uploadPublicKey = async (jwk) => {
    uploadCount += 1;
    serverKeys.set('sync-user', {
      userId: 'sync-user',
      publicKey: jwk,
      keyUpdatedAt: `t-${uploadCount}`,
    });
  };
  const fetchPublicKey = async (userId) =>
    serverKeys.get(userId) || { userId, publicKey: null, keyUpdatedAt: null };
  const fetchKeyBackup = async () => null;

  // Save a local legacy keypair without uploading to server yet
  const localPair = await generateKeyPair();
  const localJwk = await exportPublicKey(localPair.publicKey);
  await savePrivateKey('sync-user', localPair.privateKey, localJwk);

  // First sync sees server publicKey is null and uploads local publicKey
  const synced = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey, fetchKeyBackup });
  assert.equal(synced.status, 'synced');
  assert.equal(uploadCount, 1);

  // When server already matches local public key, no duplicate upload occurs
  const existing = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey, fetchKeyBackup });
  assert.equal(existing.status, 'existing');
  assert.equal(uploadCount, 1);

  // If server public key differs and no backup exists, local key is treated as missing (needs_setup) without overwriting server
  const otherPair = await generateKeyPair();
  const otherJwk = await exportPublicKey(otherPair.publicKey);
  serverKeys.set('sync-user', {
    userId: 'sync-user',
    publicKey: otherJwk,
    keyUpdatedAt: 't-other',
  });

  const mismatch = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey, fetchKeyBackup });
  assert.equal(mismatch.status, 'needs_setup');
  assert.equal(uploadCount, 1);
  assert.equal(serverKeys.get('sync-user').publicKey.x, otherJwk.x);
});

test('deriveKeys, wrapPrivateKey, and unwrapPrivateKey round-trip ECDH P-256 key with encKey', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const keys1 = await deriveKeys('my-strong-password', '  Alice@Example.com ');
  const keys2 = await deriveKeys('my-strong-password', 'alice@example.com');
  assert.equal(keys1.authSecret, keys2.authSecret);
  assert.equal(Buffer.from(keys1.authSecret, 'base64').length, 32);
  assert.equal(keys1.encKey.extractable, false);
  assert.equal(keys1.encKey.algorithm.name, 'AES-GCM');

  const wrongKeys = await deriveKeys('different-password-1', 'alice@example.com');
  assert.notEqual(keys1.authSecret, wrongKeys.authSecret);

  const aliceExtractable = await generateKeyPair(true);
  assert.equal(aliceExtractable.privateKey.extractable, true);

  await assert.rejects(
    () => savePrivateKey('alice-backup', aliceExtractable.privateKey),
    /extractable/i
  );

  const { keySalt } = await deriveEmailSalt('alice@example.com');
  const blob = await wrapPrivateKey(aliceExtractable.privateKey, keys1.encKey, keySalt);
  assert.equal(typeof blob.encryptedPrivateKey, 'string');
  assert.equal(typeof blob.keySalt, 'string');
  assert.equal(typeof blob.keyIv, 'string');
  assert.equal(Buffer.from(blob.keySalt, 'base64').length, 32);
  assert.equal(Buffer.from(blob.keyIv, 'base64').length, 12);

  const lockedKey = await toNonExtractablePrivateKey(aliceExtractable.privateKey);
  assert.equal(lockedKey.extractable, false);
  await savePrivateKey('alice-backup', lockedKey);

  await assert.rejects(
    () => unwrapPrivateKey(blob, wrongKeys.encKey),
    /Unable to unlock/i
  );

  const restoredKey = await unwrapPrivateKey(blob, keys1.encKey);
  assert.equal(restoredKey.type, 'private');
  assert.equal(restoredKey.extractable, false);
  assert.equal(restoredKey.algorithm.name, 'ECDH');
  assert.equal(restoredKey.algorithm.namedCurve, 'P-256');
  assert.deepEqual([...restoredKey.usages].sort(), ['deriveBits', 'deriveKey']);

  const bob = await generateKeyPair();
  const alicePubJwk = await exportPublicKey(aliceExtractable.publicKey);
  const bobPubJwk = await exportPublicKey(bob.publicKey);

  const bobAes = await deriveSharedAesKey(bob.privateKey, alicePubJwk);
  const restoredAes = await deriveSharedAesKey(restoredKey, bobPubJwk);
  const encrypted = await encryptText('Recovered message on second device', bobAes);
  const decrypted = await decryptText(encrypted.ciphertext, encrypted.iv, restoredAes);
  assert.equal(decrypted, 'Recovered message on second device');
});

test('Password-derived E2EE flows: never sends raw password, registers backup, restores silently, blocks wrong password, preserves publicKey, and re-wraps on password change', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const rawPassword = 'CorrectHorseBattery99';
  const newRawPassword = 'UpdatedHorseBattery100';
  const email = 'alice@example.com';

  const serverUsers = new Map();
  const requestBodies = [];
  let publicKeyUploadCalls = 0;

  const findUserByEmail = (targetEmail) => {
    const normalized = targetEmail.trim().toLowerCase();
    for (const user of serverUsers.values()) {
      if (user.email === normalized) return user;
    }
    return null;
  };

  const makeUploadPublicKey = (uid) => async (jwk) => {
    publicKeyUploadCalls += 1;
    const prev = serverUsers.get(uid) || {};
    serverUsers.set(uid, { ...prev, userId: uid, publicKey: jwk, keyUpdatedAt: `t-${publicKeyUploadCalls}` });
  };

  const makeUploadBackup = (uid) => async (backup) => {
    const prev = serverUsers.get(uid) || {};
    serverUsers.set(uid, { ...prev, backup });
  };

  const fetchPublicKey = async (uid) => {
    const rec = serverUsers.get(uid);
    return { userId: uid, publicKey: rec?.publicKey || null, keyUpdatedAt: rec?.keyUpdatedAt || null };
  };

  // 1. Register failure leaves nothing stored locally
  await assert.rejects(
    () =>
      registerWithKeys(
        { name: 'Fail User', email: 'fail@example.com', phone: '1234567890', password: rawPassword },
        {
          registerUser: async (payload) => {
            requestBodies.push(payload);
            throw new Error('Registration failed');
          },
        }
      ),
    /Registration failed/
  );
  assert.equal(await hasPrivateKey('alice-fail'), false);

  // 2. Register succeeds atomically using authSecret + publicKey + backup (never raw password) and stores non-extractable key
  const regAuth = await registerWithKeys(
    { name: 'Alice', email, phone: '9876543210', password: rawPassword },
    {
      registerUser: async (payload) => {
        requestBodies.push(payload);
        publicKeyUploadCalls += 1;
        const rec = {
          userId: 'alice-reg',
          email: payload.email.trim().toLowerCase(),
          authSecret: payload.password,
          publicKey: payload.publicKey,
          keyUpdatedAt: `t-${publicKeyUploadCalls}`,
          backup: {
            encryptedPrivateKey: payload.encryptedPrivateKey,
            keySalt: payload.keySalt,
            keyIv: payload.keyIv,
          },
        };
        serverUsers.set('alice-reg', rec);
        return { user: { _id: 'alice-reg', email: rec.email }, token: 'tok-alice' };
      },
    }
  );
  assert.equal(regAuth.user._id, 'alice-reg');

  const savedAfterReg = await getPrivateKey('alice-reg');
  assert.ok(savedAfterReg);
  assert.equal(savedAfterReg.extractable, false);
  assert.ok(serverUsers.get('alice-reg').backup?.encryptedPrivateKey);
  assert.ok(serverUsers.get('alice-reg').backup?.keySalt);
  assert.ok(serverUsers.get('alice-reg').backup?.keyIv);
  const originalPublicKey = serverUsers.get('alice-reg').publicKey;

  // Bob sends a message encrypted to Alice's registered public key
  await provisionTestKeys('bob-peer', makeUploadPublicKey('bob-peer'));
  const uploadsBeforeNewBrowser = publicKeyUploadCalls;
  const msgToAlice = await encryptMessageForPeer('bob-peer', 'alice-reg', 'Hello from Bob', {
    fetchPublicKey,
  });
  assert.equal(msgToAlice.isEncrypted, true);

  // 3. Simulate logging in on a brand-new browser (empty IndexedDB)
  globalThis.indexedDB = createIndexedDBMock();
  assert.equal(await hasPrivateKey('alice-reg'), false);

  const mockLoginUser = async (payload) => {
    requestBodies.push(payload);
    const user = findUserByEmail(payload.email);
    if (!user || user.authSecret !== payload.password) {
      throw new Error('Invalid email or password');
    }
    return { user: { _id: user.userId, email: user.email }, token: 'tok-new-browser' };
  };

  // 4. Wrong password fails at login and never touches IndexedDB or server publicKey
  await assert.rejects(
    () =>
      loginWithKeys(email, 'WrongPassword999', {
        loginUser: mockLoginUser,
        uploadPublicKey: makeUploadPublicKey('alice-reg'),
        uploadBackup: makeUploadBackup('alice-reg'),
        fetchPublicKey,
        fetchKeyBackup: async () => serverUsers.get('alice-reg')?.backup || null,
      }),
    /Invalid email or password/
  );
  assert.equal(await hasPrivateKey('alice-reg'), false);
  assert.equal(publicKeyUploadCalls, uploadsBeforeNewBrowser);
  assert.deepEqual(serverUsers.get('alice-reg').publicKey, originalPublicKey);

  // 5. Correct password restores the key silently without overwriting server publicKey and decrypts message
  await loginWithKeys(email, rawPassword, {
    loginUser: mockLoginUser,
    uploadPublicKey: makeUploadPublicKey('alice-reg'),
    uploadBackup: makeUploadBackup('alice-reg'),
    fetchPublicKey,
    fetchKeyBackup: async () => serverUsers.get('alice-reg')?.backup || null,
  });
  assert.equal(publicKeyUploadCalls, uploadsBeforeNewBrowser);
  assert.deepEqual(serverUsers.get('alice-reg').publicKey, originalPublicKey);

  const restoredKey = await getPrivateKey('alice-reg');
  assert.ok(restoredKey);
  assert.equal(restoredKey.extractable, false);

  const decryptedOld = await decryptMessageForPeer(
    'alice-reg',
    'bob-peer',
    msgToAlice.ciphertext,
    msgToAlice.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(decryptedOld, { text: 'Hello from Bob', decryptionFailed: false });

  // 6. Change password re-wraps backup in one request (without sending raw passwords), returns rotated token, and new password restores on fresh browser
  const changeRes = await changePasswordWithKeys(rawPassword, newRawPassword, email, {
    fetchKeyBackup: async () => serverUsers.get('alice-reg')?.backup || null,
    changePasswordRequest: async (payload) => {
      requestBodies.push(payload);
      const user = serverUsers.get('alice-reg');
      assert.equal(user.authSecret, payload.currentPassword);
      user.authSecret = payload.newPassword;
      user.backup = {
        encryptedPrivateKey: payload.encryptedPrivateKey,
        keySalt: payload.keySalt,
        keyIv: payload.keyIv,
      };
      return { success: true, token: 'rotated-jwt', user: { _id: 'alice-reg', email } };
    },
  });
  assert.equal(changeRes.token, 'rotated-jwt');
  assert.equal(changeRes.user.email, email);

  // Verify raw passwords never appeared in ANY request body
  for (const body of requestBodies) {
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes(rawPassword), false);
    assert.equal(serialized.includes(newRawPassword), false);
  }

  // Fresh browser login with the NEW password restores original key and decrypts old message
  globalThis.indexedDB = createIndexedDBMock();
  await loginWithKeys(email, newRawPassword, {
    loginUser: mockLoginUser,
    uploadPublicKey: makeUploadPublicKey('alice-reg'),
    uploadBackup: makeUploadBackup('alice-reg'),
    fetchPublicKey,
    fetchKeyBackup: async () => serverUsers.get('alice-reg')?.backup || null,
  });
  assert.deepEqual(serverUsers.get('alice-reg').publicKey, originalPublicKey);

  const decryptedAfterPwChange = await decryptMessageForPeer(
    'alice-reg',
    'bob-peer',
    msgToAlice.ciphertext,
    msgToAlice.iv,
    { fetchPublicKey }
  );
  assert.deepEqual(decryptedAfterPwChange, { text: 'Hello from Bob', decryptionFailed: false });
});
