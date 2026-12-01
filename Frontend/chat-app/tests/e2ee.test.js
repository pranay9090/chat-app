import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPair,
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

test('ensureUserKeys generates/uploads once, skips existing keys, and rolls back on upload failure', async () => {
  globalThis.indexedDB = createIndexedDBMock();

  const uploaded = [];
  const first = await ensureUserKeys('user-100', {
    uploadPublicKey: async (jwk) => {
      uploaded.push(jwk);
    },
  });

  assert.equal(first.status, 'created');
  assert.equal(uploaded.length, 1);
  assert.equal('d' in uploaded[0], false);
  assert.equal(await hasPrivateKey('user-100'), true);

  // Subsequent calls should reuse existing key without re-uploading
  const second = await ensureUserKeys('user-100', {
    uploadPublicKey: async (jwk) => {
      uploaded.push(jwk);
    },
  });
  assert.equal(second.status, 'existing');
  assert.equal(uploaded.length, 1);

  // Concurrent calls for a new user should only generate and upload once
  let concurrentUploads = 0;
  const [c1, c2] = await Promise.all([
    ensureUserKeys('user-200', {
      uploadPublicKey: async () => {
        concurrentUploads += 1;
      },
    }),
    ensureUserKeys('user-200', {
      uploadPublicKey: async () => {
        concurrentUploads += 1;
      },
    }),
  ]);
  assert.equal(concurrentUploads, 1);
  assert.equal(c1.status, 'created');
  assert.equal(c2.status, 'created');

  // Upload failure should roll back IndexedDB private key
  await assert.rejects(
    () =>
      ensureUserKeys('user-300', {
        uploadPublicKey: async () => {
          throw new Error('Network error');
        },
      }),
    /Network error/
  );
  assert.equal(await hasPrivateKey('user-300'), false);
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
  await ensureUserKeys('alice-id', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('alice-id', { userId: 'alice-id', publicKey: jwk, keyUpdatedAt: 't1' });
    },
  });
  await ensureUserKeys('bob-id', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('bob-id', { userId: 'bob-id', publicKey: jwk, keyUpdatedAt: 't1' });
    },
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
  await ensureUserKeys('alice-c', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('alice-c', { userId: 'alice-c', publicKey: jwk, keyUpdatedAt: 'k1' });
    },
  });
  await ensureUserKeys('bob-c', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('bob-c', { userId: 'bob-c', publicKey: jwk, keyUpdatedAt: 'k1' });
    },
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
  await ensureUserKeys('alice-r', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('alice-r', { userId: 'alice-r', publicKey: jwk, keyUpdatedAt: 'k1' });
    },
  });
  await ensureUserKeys('bob-r', {
    uploadPublicKey: async (jwk) => {
      publishedKeys.set('bob-r', { userId: 'bob-r', publicKey: jwk, keyUpdatedAt: 'k1' });
    },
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

  await ensureUserKeys('alice-p4', {
    uploadPublicKey: async (jwk) => {
      aliceUploadCount += 1;
      serverKeys.set('alice-p4', { userId: 'alice-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T10:00:00Z' });
    },
  });
  await ensureUserKeys('bob-p4', {
    uploadPublicKey: async (jwk) => {
      bobUploadCount += 1;
      serverKeys.set('bob-p4', { userId: 'bob-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T10:00:00Z' });
    },
  });

  // Calling ensureUserKeys again when local key exists must NOT trigger duplicate uploads
  const repeatEnsure = await ensureUserKeys('alice-p4', {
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
  const bobNewEnsure = await ensureUserKeys('bob-p4', {
    uploadPublicKey: async (jwk) => {
      bobUploadCount += 1;
      serverKeys.set('bob-p4', { userId: 'bob-p4', publicKey: jwk, keyUpdatedAt: '2026-11-30T11:00:00Z' });
    },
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

test('ensureUserKeys stores publicKey alongside privateKey and re-uploads local publicKey when server differs', async () => {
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

  // Initial setup creates keypair and uploads public key
  const created = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey });
  assert.equal(created.status, 'created');
  assert.equal(uploadCount, 1);

  // When server already matches local public key, no duplicate upload occurs
  const existing = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey });
  assert.equal(existing.status, 'existing');
  assert.equal(uploadCount, 1);

  // Simulate another browser/incognito overwriting server public key
  const otherPair = await generateKeyPair();
  const otherJwk = await exportPublicKey(otherPair.publicKey);
  serverKeys.set('sync-user', {
    userId: 'sync-user',
    publicKey: otherJwk,
    keyUpdatedAt: 't-incognito',
  });

  // Returning browser detects mismatch and re-uploads its own local public key
  const synced = await ensureUserKeys('sync-user', { uploadPublicKey, fetchPublicKey });
  assert.equal(synced.status, 'synced');
  assert.equal(uploadCount, 2);
  assert.equal(serverKeys.get('sync-user').publicKey.x, created.publicKey.x);
  assert.equal(serverKeys.get('sync-user').publicKey.y, created.publicKey.y);
});
