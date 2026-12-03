import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPair,
  exportPublicKey,
  savePrivateKey,
  getPrivateKey,
  getConversationMemberPublicKeys,
  invalidateConversationKeyCache,
  encryptMessageForGroup,
  decryptMessageForGroup,
  decryptMessageRecord,
  decryptConversationList,
  clearE2eeMemoryCaches,
  UNABLE_TO_DECRYPT_TEXT,
} from '../src/crypto/e2ee.js';

const provisionTestKeys = async (userId, uploadPublicKey) => {
  const pair = await generateKeyPair();
  const jwk = await exportPublicKey(pair.publicKey);
  await savePrivateKey(userId, pair.privateKey, jwk);
  await uploadPublicKey(jwk);
};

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

test('Group E2EE round-trip: all members and sender decrypt, non-member and tampered payloads fail', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  const makeUploader = (uid) => async (jwk) => {
    serverKeys.set(uid, { userId: uid, publicKey: jwk, keyUpdatedAt: `t-${uid}` });
  };
  const fetchPublicKey = async (uid) =>
    serverKeys.get(uid) || { userId: uid, publicKey: null, keyUpdatedAt: null };
  const fetchGroupPublicKeys = async () => [
    serverKeys.get('alice-g'),
    serverKeys.get('bob-g'),
    serverKeys.get('carol-g'),
  ];

  await provisionTestKeys('alice-g', makeUploader('alice-g'));
  await provisionTestKeys('bob-g', makeUploader('bob-g'));
  await provisionTestKeys('carol-g', makeUploader('carol-g'));
  await provisionTestKeys('eve-outsider', makeUploader('eve-outsider'));

  const encrypted = await encryptMessageForGroup(
    'alice-g',
    'group-1',
    'Team secret plan 🚀',
    { fetchGroupPublicKeys, fetchPublicKey }
  );

  assert.equal(encrypted.isEncrypted, true);
  assert.ok(encrypted.ciphertext);
  assert.ok(encrypted.iv);
  assert.equal(encrypted.wrappedKeys.length, 3);
  // Each wrappedKey uses a distinct fresh IV
  const ivSet = new Set(encrypted.wrappedKeys.map((w) => w.iv));
  assert.equal(ivSet.size, 3);

  // Sender (Alice) can decrypt her own history
  const aliceRead = await decryptMessageForGroup(
    'alice-g',
    'alice-g',
    encrypted.ciphertext,
    encrypted.iv,
    encrypted.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(aliceRead, { text: 'Team secret plan 🚀', decryptionFailed: false });

  // Bob and Carol decrypt
  const bobRead = await decryptMessageForGroup(
    'bob-g',
    'alice-g',
    encrypted.ciphertext,
    encrypted.iv,
    encrypted.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(bobRead, { text: 'Team secret plan 🚀', decryptionFailed: false });

  const carolRead = await decryptMessageForGroup(
    'carol-g',
    'alice-g',
    encrypted.ciphertext,
    encrypted.iv,
    encrypted.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(carolRead, { text: 'Team secret plan 🚀', decryptionFailed: false });

  // Non-member Eve cannot decrypt
  const eveRead = await decryptMessageForGroup(
    'eve-outsider',
    'alice-g',
    encrypted.ciphertext,
    encrypted.iv,
    encrypted.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(eveRead, { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true });

  // Tampered ciphertext rejected
  const badCipherBytes = Buffer.from(encrypted.ciphertext, 'base64');
  badCipherBytes[0] ^= 0xff;
  const tamperedCipherRes = await decryptMessageForGroup(
    'bob-g',
    'alice-g',
    badCipherBytes.toString('base64'),
    encrypted.iv,
    encrypted.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(tamperedCipherRes, { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true });

  // Tampered wrappedKey rejected
  const tamperedWrapped = encrypted.wrappedKeys.map((w) => {
    if (w.userId !== 'bob-g') return w;
    const bytes = Buffer.from(w.wrappedKey, 'base64');
    bytes[0] ^= 0xff;
    return { ...w, wrappedKey: bytes.toString('base64') };
  });
  const tamperedWrapRes = await decryptMessageForGroup(
    'bob-g',
    'alice-g',
    encrypted.ciphertext,
    encrypted.iv,
    tamperedWrapped,
    { fetchPublicKey }
  );
  assert.deepEqual(tamperedWrapRes, { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true });
});

test('Group E2EE legacy member skipping, plaintext fallback, and key rotation cache invalidation', async () => {
  globalThis.indexedDB = createIndexedDBMock();
  clearE2eeMemoryCaches();

  const serverKeys = new Map();
  const makeUploader = (uid) => async (jwk) => {
    serverKeys.set(uid, { userId: uid, publicKey: jwk, keyUpdatedAt: `t1-${uid}` });
  };
  const fetchPublicKey = async (uid) =>
    serverKeys.get(uid) || { userId: uid, publicKey: null, keyUpdatedAt: null };

  await provisionTestKeys('alice-l', makeUploader('alice-l'));
  await provisionTestKeys('bob-l', makeUploader('bob-l'));

  // Group where all other members are legacy (no public key) -> falls back to plaintext
  const fallbackResult = await encryptMessageForGroup('alice-l', 'group-legacy', 'Hi legacy', {
    fetchPublicKey,
    fetchGroupPublicKeys: async () => [
      serverKeys.get('alice-l'),
      { userId: 'legacy-1', publicKey: null, keyUpdatedAt: null },
      { userId: 'legacy-2', publicKey: null, keyUpdatedAt: null },
    ],
  });
  assert.deepEqual(fallbackResult, { isEncrypted: false });

  // Group with mixed E2EE + legacy member -> wraps for Alice + Bob, skips legacy-1
  let bulkFetches = 0;
  const fetchMixedGroup = async () => {
    bulkFetches += 1;
    return [
      serverKeys.get('alice-l'),
      serverKeys.get('bob-l'),
      { userId: 'legacy-1', publicKey: null, keyUpdatedAt: null },
    ];
  };

  const mixedEnc = await encryptMessageForGroup('alice-l', 'group-mixed', 'Mixed group msg', {
    fetchPublicKey,
    fetchGroupPublicKeys: fetchMixedGroup,
  });
  assert.equal(mixedEnc.isEncrypted, true);
  assert.deepEqual(
    mixedEnc.wrappedKeys.map((w) => w.userId),
    ['alice-l', 'bob-l']
  );

  // Cached bulk fetch reuses cache within TTL
  await getConversationMemberPublicKeys('group-mixed', { fetchGroupPublicKeys: fetchMixedGroup });
  assert.equal(bulkFetches, 1);

  // Rotate Bob's key on server, invalidate conversation cache, and verify Alice encrypts to Bob's new key
  const alicePriv = await getPrivateKey('alice-l');
  const bobNewKp = await generateKeyPair();
  const bobNewPubJwk = await exportPublicKey(bobNewKp.publicKey);
  await savePrivateKey('bob-l', bobNewKp.privateKey, bobNewPubJwk);
  await savePrivateKey('alice-l', alicePriv, serverKeys.get('alice-l').publicKey);

  serverKeys.set('bob-l', {
    userId: 'bob-l',
    publicKey: bobNewPubJwk,
    keyUpdatedAt: 't2-bob-l',
  });
  invalidateConversationKeyCache('group-mixed');

  const afterRotateEnc = await encryptMessageForGroup(
    'alice-l',
    'group-mixed',
    'After Bob rotated',
    { fetchPublicKey, fetchGroupPublicKeys: fetchMixedGroup }
  );
  assert.equal(bulkFetches, 2);

  // Bob decrypts message encrypted to his rotated key
  const bobNewDec = await decryptMessageForGroup(
    'bob-l',
    'alice-l',
    afterRotateEnc.ciphertext,
    afterRotateEnc.iv,
    afterRotateEnc.wrappedKeys,
    { fetchPublicKey }
  );
  assert.deepEqual(bobNewDec, { text: 'After Bob rotated', decryptionFailed: false });

  // decryptMessageRecord & decryptConversationList handle group replyTo and lastMessage previews
  const groupConvo = {
    _id: 'group-mixed',
    isGroup: true,
    name: 'Mixed',
    members: [{ _id: 'alice-l' }, { _id: 'bob-l' }],
    lastMessage: {
      _id: 'm-last',
      sender: { _id: 'alice-l', name: 'Alice' },
      text: '',
      ciphertext: afterRotateEnc.ciphertext,
      iv: afterRotateEnc.iv,
      isEncrypted: true,
      wrappedKeys: afterRotateEnc.wrappedKeys,
      replyTo: {
        _id: 'm-quote',
        sender: { _id: 'alice-l', name: 'Alice' },
        text: '',
        ciphertext: afterRotateEnc.ciphertext,
        iv: afterRotateEnc.iv,
        isEncrypted: true,
        wrappedKeys: afterRotateEnc.wrappedKeys,
        isDeleted: false,
      },
    },
  };

  const [decryptedConvo] = await decryptConversationList([groupConvo], 'bob-l', { fetchPublicKey });
  assert.equal(decryptedConvo.lastMessage.text, 'After Bob rotated');
  assert.equal(decryptedConvo.lastMessage.replyTo.text, 'After Bob rotated');

  const directRecordCheck = await decryptMessageRecord(groupConvo.lastMessage, groupConvo, 'bob-l', {
    fetchPublicKey,
  });
  assert.equal(directRecordCheck.text, 'After Bob rotated');
});
