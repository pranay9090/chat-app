// ============================================================================
// End-to-End Encryption (E2EE) Crypto Module - Phase 1
// ECDH P-256 asymmetric key generation, IndexedDB private key storage,
// and JWK public key export/import using native Web Crypto API.
// ============================================================================

const DB_NAME = 'chat-app-e2ee';
const DB_VERSION = 1;
const KEY_STORE = 'keys';

const ECDH_ALGORITHM = {
  name: 'ECDH',
  namedCurve: 'P-256',
};

const HKDF_INFO = new TextEncoder().encode('chat-app-e2ee-v1');
const HKDF_SALT = new Uint8Array(32);
const AES_IV_LENGTH = 12;
const PUBLIC_KEY_CACHE_TTL_MS = 30 * 1000;
const NULL_KEY_CACHE_TTL_MS = 15 * 1000;

export const UNABLE_TO_DECRYPT_TEXT = '[Unable to decrypt message]';

const pendingEnsureMap = new Map();
const recipientKeyCache = new Map();
const pendingRecipientFetchMap = new Map();
const derivedAesKeyCache = new Map();

const getCryptoObject = () => {
  const cryptoObj =
    (typeof window !== 'undefined' ? window.crypto : undefined) || globalThis.crypto;
  if (!cryptoObj) {
    throw new Error('Web Crypto API is not available');
  }
  return cryptoObj;
};

const getSubtleCrypto = () => {
  const cryptoObj = getCryptoObject();
  if (!cryptoObj.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is not available');
  }
  return cryptoObj.subtle;
};

const bytesToBase64 = (bytes) => {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const base64ToBytes = (base64) => {
  if (typeof base64 !== 'string' || base64.length === 0) {
    throw new Error('Invalid base64 string');
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    // Verify canonical round-trip length / non-empty output
    if (buf.length === 0) {
      throw new Error('Empty decoded payload');
    }
    return new Uint8Array(buf);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const getIndexedDB = () => {
  const idb =
    (typeof window !== 'undefined' ? window.indexedDB : undefined) || globalThis.indexedDB;
  if (!idb) {
    throw new Error('IndexedDB is not available');
  }
  return idb;
};

const normalizeUserId = (userId) => {
  if (userId === null || userId === undefined) return '';
  return String(userId).trim();
};

const openKeyDatabase = () =>
  new Promise((resolve, reject) => {
    const idb = getIndexedDB();
    const request = idb.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target?.result || request.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE, { keyPath: 'userId' });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error || new Error('Failed to open E2EE key database'));
    };
  });

const runStoreOperation = async (mode, executor) => {
  const db = await openKeyDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(KEY_STORE, mode);
      const store = tx.objectStore(KEY_STORE);
      let resultValue;
      let hasRequestError = false;

      tx.oncomplete = () => {
        if (!hasRequestError) {
          resolve(resultValue);
        }
      };
      tx.onerror = () => {
        reject(tx.error || new Error('IndexedDB transaction failed'));
      };
      tx.onabort = () => {
        reject(tx.error || new Error('IndexedDB transaction aborted'));
      };

      const request = executor(store);
      request.onsuccess = () => {
        resultValue = request.result;
      };
      request.onerror = () => {
        hasRequestError = true;
        reject(request.error || new Error('IndexedDB operation failed'));
      };
    });
  } finally {
    db.close();
  }
};

/**
 * Generates a non-extractable ECDH P-256 key pair.
 * Public keys remain extractable in Web Crypto for JWK export;
 * private keys stay non-extractable and are persisted in IndexedDB.
 */
export const generateKeyPair = async () => {
  const subtle = getSubtleCrypto();
  return subtle.generateKey(ECDH_ALGORITHM, false, ['deriveKey', 'deriveBits']);
};

/**
 * Exports a CryptoKey public key to a JWK object without any private fields.
 */
export const exportPublicKey = async (publicKey) => {
  if (!publicKey) {
    throw new Error('Public key is required for export');
  }
  const subtle = getSubtleCrypto();
  const jwk = await subtle.exportKey('jwk', publicKey);
  if ('d' in jwk) {
    throw new Error('Refusing to export private key material');
  }
  return jwk;
};

/**
 * Imports a peer's ECDH P-256 public JWK for shared secret derivation.
 */
export const importPublicKey = async (jwk) => {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) {
    throw new Error('Public key JWK must be an object');
  }
  if ('d' in jwk && jwk.d !== undefined) {
    throw new Error('Private key fields are not allowed in public JWK');
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
    throw new Error('Invalid EC P-256 public JWK');
  }

  const subtle = getSubtleCrypto();
  return subtle.importKey('jwk', jwk, ECDH_ALGORITHM, true, []);
};

/**
 * Persists a user's private key (and optional public JWK) in IndexedDB keyed by userId.
 */
export const savePrivateKey = async (userId, privateKey, publicKey = null) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) {
    throw new Error('Valid userId is required to save private key');
  }
  if (!privateKey) {
    throw new Error('Private key is required');
  }

  await runStoreOperation('readwrite', (store) =>
    store.put({
      userId: normalizedId,
      privateKey,
      ...(publicKey ? { publicKey } : {}),
      updatedAt: Date.now(),
    })
  );
};

const getKeyRecord = async (userId) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) return null;

  return (await runStoreOperation('readonly', (store) => store.get(normalizedId))) || null;
};

/**
 * Retrieves a user's private key from IndexedDB, or null if not found.
 */
export const getPrivateKey = async (userId) => {
  const record = await getKeyRecord(userId);
  return record?.privateKey || null;
};

/**
 * Checks whether a private key exists in IndexedDB for the given userId.
 */
export const hasPrivateKey = async (userId) => {
  const privateKey = await getPrivateKey(userId);
  return Boolean(privateKey);
};

/**
 * Safe check for whether the current browser holds a local private encryption key
 * for userId (returns false instead of throwing if IndexedDB is unavailable).
 */
export const hasLocalEncryptionKey = async (userId) => {
  try {
    return await hasPrivateKey(userId);
  } catch {
    return false;
  }
};

const clearDerivedKeysForUser = (userId) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) return;
  for (const key of derivedAesKeyCache.keys()) {
    if (key.startsWith(`${normalizedId}:`) || key.includes(`:${normalizedId}:`)) {
      derivedAesKeyCache.delete(key);
    }
  }
};

const deletePrivateKey = async (userId) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) return;
  await runStoreOperation('readwrite', (store) => store.delete(normalizedId));
};

const uploadPublicJwk = async (publicJwk, options = {}) => {
  if (typeof options.uploadPublicKey === 'function') {
    await options.uploadPublicKey(publicJwk);
  } else {
    const { default: api } = await import('../api/api.js');
    await api.put('/users/public-key', { publicKey: publicJwk });
  }
};

const isMatchingPublicJwk = (a, b) =>
  Boolean(a && b && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y);

/**
 * Ensures the authenticated user has an E2EE key pair stored locally and
 * their public key on the server matches the local key. Safe against concurrent calls.
 */
export const ensureUserKeys = async (userId, options = {}) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) {
    return { status: 'skipped' };
  }

  if (pendingEnsureMap.has(normalizedId)) {
    return pendingEnsureMap.get(normalizedId);
  }

  const task = (async () => {
    const existingRecord = await getKeyRecord(normalizedId);
    if (existingRecord?.privateKey) {
      const shouldCheckServer =
        !options.skipServerSync &&
        Boolean(existingRecord.publicKey) &&
        (typeof options.fetchPublicKey === 'function' ||
          typeof options.uploadPublicKey !== 'function');

      if (shouldCheckServer) {
        try {
          const serverRecord = await getRecipientPublicKey(normalizedId, {
            ...options,
            forceRefresh: true,
          });
          if (!isMatchingPublicJwk(serverRecord?.publicKey, existingRecord.publicKey)) {
            await uploadPublicJwk(existingRecord.publicKey, options);
            invalidatePeerKeyCache(normalizedId);
            return { status: 'synced', publicKey: existingRecord.publicKey };
          }
        } catch {
          // Keep existing local key intact if server sync check fails temporarily
        }
      }

      return { status: 'existing' };
    }

    const keyPair = await generateKeyPair();
    const publicJwk = await exportPublicKey(keyPair.publicKey);

    await savePrivateKey(normalizedId, keyPair.privateKey, publicJwk);
    clearDerivedKeysForUser(normalizedId);

    try {
      await uploadPublicJwk(publicJwk, options);
    } catch (uploadError) {
      await deletePrivateKey(normalizedId).catch(() => {});
      throw uploadError;
    }

    return { status: 'created', publicKey: publicJwk };
  })();

  pendingEnsureMap.set(normalizedId, task);
  try {
    return await task;
  } finally {
    pendingEnsureMap.delete(normalizedId);
  }
};

/**
 * Clears in-memory recipient public key and derived AES key caches (for testing or logout).
 */
export const clearE2eeMemoryCaches = () => {
  recipientKeyCache.clear();
  pendingRecipientFetchMap.clear();
  derivedAesKeyCache.clear();
};

/**
 * Invalidates cached public key and derived AES keys for a specific peer user.
 */
export const invalidatePeerKeyCache = (peerId) => {
  const normalizedId = normalizeUserId(peerId);
  if (!normalizedId) return;
  recipientKeyCache.delete(normalizedId);
  pendingRecipientFetchMap.delete(normalizedId);
  clearDerivedKeysForUser(normalizedId);
};

const hasPublicKeyChanged = (prevRecord, nextRecord) => {
  if (!prevRecord) return false;
  if ((prevRecord.keyUpdatedAt || null) !== (nextRecord.keyUpdatedAt || null)) {
    return true;
  }
  const prevX = prevRecord.publicKey?.x || null;
  const prevY = prevRecord.publicKey?.y || null;
  const nextX = nextRecord.publicKey?.x || null;
  const nextY = nextRecord.publicKey?.y || null;
  return prevX !== nextX || prevY !== nextY;
};

/**
 * Fetches and caches a recipient's public key record ({ userId, publicKey, keyUpdatedAt })
 * from GET /api/users/:userId/public-key. Automatically invalidates stale derived AES keys
 * if the server returns an updated publicKey or keyUpdatedAt.
 */
export const getRecipientPublicKey = async (recipientId, options = {}) => {
  const normalizedId = normalizeUserId(recipientId);
  if (!normalizedId) {
    throw new Error('Valid recipientId is required');
  }

  const maxAge =
    typeof options.maxCacheAgeMs === 'number'
      ? options.maxCacheAgeMs
      : PUBLIC_KEY_CACHE_TTL_MS;

  if (!options.forceRefresh && recipientKeyCache.has(normalizedId)) {
    const cached = recipientKeyCache.get(normalizedId);
    const ttl = cached.publicKey ? maxAge : Math.min(maxAge, NULL_KEY_CACHE_TTL_MS);
    if (Date.now() - cached.fetchedAt < ttl) {
      return cached;
    }
  }

  if (!options.forceRefresh && pendingRecipientFetchMap.has(normalizedId)) {
    return pendingRecipientFetchMap.get(normalizedId);
  }

  const fetchTask = (async () => {
    const previousRecord = recipientKeyCache.get(normalizedId);
    let data;
    if (typeof options.fetchPublicKey === 'function') {
      data = await options.fetchPublicKey(normalizedId);
    } else {
      const { default: api } = await import('../api/api.js');
      const response = await api.get(`/users/${normalizedId}/public-key`);
      data = response.data;
    }

    const record = {
      userId: data?.userId || normalizedId,
      publicKey: data?.publicKey || null,
      keyUpdatedAt: data?.keyUpdatedAt || null,
      fetchedAt: Date.now(),
    };

    if (hasPublicKeyChanged(previousRecord, record)) {
      clearDerivedKeysForUser(normalizedId);
    }

    recipientKeyCache.set(normalizedId, record);
    return record;
  })();

  pendingRecipientFetchMap.set(normalizedId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    pendingRecipientFetchMap.delete(normalizedId);
  }
};

/**
 * Derives a 256-bit AES-GCM CryptoKey from my ECDH P-256 privateKey and the peer's
 * public JWK using ECDH deriveBits (256 bits) + HKDF (SHA-256).
 * Caches derived keys in memory by myUserId:peerUserId:peerKeyUpdatedAt when provided.
 */
export const deriveSharedAesKey = async (myPrivateKey, theirPublicJwk, cacheContext = {}) => {
  if (!myPrivateKey) {
    throw new Error('Private key is required for key derivation');
  }
  if (!theirPublicJwk) {
    throw new Error('Recipient public key is required for key derivation');
  }

  const myUserId = normalizeUserId(cacheContext?.myUserId);
  const peerUserId = normalizeUserId(cacheContext?.peerUserId);
  const keyFingerprint = `${theirPublicJwk.x}:${theirPublicJwk.y}`;
  const peerKeyStamp = cacheContext?.peerKeyUpdatedAt
    ? `${cacheContext.peerKeyUpdatedAt}:${keyFingerprint}`
    : keyFingerprint;
  const cacheKey =
    myUserId && peerUserId
      ? `${myUserId}:${peerUserId}:${peerKeyStamp}`
      : `anon:${keyFingerprint}`;

  if (myUserId && peerUserId && derivedAesKeyCache.has(cacheKey)) {
    return derivedAesKeyCache.get(cacheKey);
  }

  const subtle = getSubtleCrypto();
  const theirPublicKey = await importPublicKey(theirPublicJwk);
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: theirPublicKey },
    myPrivateKey,
    256
  );
  const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT,
      info: HKDF_INFO,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  if (myUserId && peerUserId) {
    derivedAesKeyCache.set(cacheKey, aesKey);
  }
  return aesKey;
};

/**
 * Encrypts a UTF-8 plaintext string using AES-GCM with a fresh 12-byte random IV.
 * Returns { ciphertext, iv } encoded as Base64 strings.
 */
export const encryptText = async (plaintext, aesKey) => {
  if (typeof plaintext !== 'string') {
    throw new Error('Plaintext must be a string');
  }
  if (!aesKey) {
    throw new Error('AES key is required for encryption');
  }

  const cryptoObj = getCryptoObject();
  const iv = cryptoObj.getRandomValues(new Uint8Array(AES_IV_LENGTH));
  const encoded = new TextEncoder().encode(plaintext);
  const encryptedBuffer = await cryptoObj.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    encoded
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    iv: bytesToBase64(iv),
  };
};

/**
 * Decrypts a Base64-encoded AES-GCM ciphertext and 12-byte IV back into UTF-8 plaintext.
 */
export const decryptText = async (ciphertextB64, ivB64, aesKey) => {
  if (!aesKey) {
    throw new Error('AES key is required for decryption');
  }
  const ciphertextBytes = base64ToBytes(ciphertextB64);
  const ivBytes = base64ToBytes(ivB64);
  if (ivBytes.byteLength !== AES_IV_LENGTH) {
    throw new Error('Invalid AES-GCM IV length');
  }

  const subtle = getSubtleCrypto();
  const decryptedBuffer = await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes },
    aesKey,
    ciphertextBytes
  );
  return new TextDecoder().decode(decryptedBuffer);
};

/**
 * Encrypts a 1-to-1 message for peerUserId if the recipient has a publicKey.
 * Returns { isEncrypted: true, ciphertext, iv } or { isEncrypted: false } for legacy fallback.
 */
export const encryptMessageForPeer = async (myUserId, peerUserId, plaintext, options = {}) => {
  const normalizedMe = normalizeUserId(myUserId);
  const normalizedPeer = normalizeUserId(peerUserId);
  if (!normalizedMe || !normalizedPeer) {
    return { isEncrypted: false };
  }

  await ensureUserKeys(normalizedMe, { ...options, skipServerSync: true });
  const recipientRecord = await getRecipientPublicKey(normalizedPeer, options);
  if (!recipientRecord?.publicKey) {
    return { isEncrypted: false };
  }

  const myPrivateKey = await getPrivateKey(normalizedMe);
  if (!myPrivateKey) {
    throw new Error('Local private key missing after key initialization');
  }

  const aesKey = await deriveSharedAesKey(myPrivateKey, recipientRecord.publicKey, {
    myUserId: normalizedMe,
    peerUserId: normalizedPeer,
    peerKeyUpdatedAt: recipientRecord.keyUpdatedAt,
  });
  const { ciphertext, iv } = await encryptText(plaintext, aesKey);
  return { isEncrypted: true, ciphertext, iv };
};

/**
 * Decrypts an encrypted 1-to-1 message using myUserId's private key and peerUserId's public key.
 * Returns { text, decryptionFailed } without throwing.
 */
export const decryptMessageForPeer = async (
  myUserId,
  peerUserId,
  ciphertext,
  iv,
  options = {}
) => {
  const normalizedMe = normalizeUserId(myUserId);
  const normalizedPeer = normalizeUserId(peerUserId);
  if (!normalizedMe || !normalizedPeer || !ciphertext || !iv) {
    return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
  }

  try {
    const myPrivateKey = await getPrivateKey(normalizedMe);
    if (!myPrivateKey) {
      return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
    }

    const attemptDecrypt = async (forceRefresh) => {
      const recipientRecord = await getRecipientPublicKey(normalizedPeer, {
        ...options,
        forceRefresh,
      });
      if (!recipientRecord?.publicKey) {
        throw new Error('Peer public key unavailable');
      }
      const aesKey = await deriveSharedAesKey(myPrivateKey, recipientRecord.publicKey, {
        myUserId: normalizedMe,
        peerUserId: normalizedPeer,
        peerKeyUpdatedAt: recipientRecord.keyUpdatedAt,
      });
      return decryptText(ciphertext, iv, aesKey);
    };

    try {
      const text = await attemptDecrypt(false);
      return { text, decryptionFailed: false };
    } catch {
      // Retry once with refreshed peer public key in case peer rotated keys
      const text = await attemptDecrypt(true);
      return { text, decryptionFailed: false };
    }
  } catch {
    return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
  }
};

/**
 * Resolves the peer userId in a 1-to-1 conversation.
 */
export const getDirectChatPeerId = (conversation, myUserId) => {
  if (!conversation || conversation.isGroup || !myUserId) return null;
  const myIdStr = myUserId.toString();
  const other = (conversation.members || []).find(
    (m) => (m?._id || m)?.toString() !== myIdStr
  );
  return (other?._id || other)?.toString() || null;
};

/**
 * Decrypts a 1-to-1 message and its optional encrypted replyTo target without throwing.
 * Keeps group messages, system messages, and plaintext messages untouched.
 */
export const decryptMessageRecord = async (msg, conversation, myUserId, options = {}) => {
  if (!msg || conversation?.isGroup) {
    return msg;
  }

  const myIdStr = normalizeUserId(myUserId);
  const resolvePeerForTarget = (target) => {
    const senderId = normalizeUserId(target?.sender?._id || target?.sender);
    if (senderId && myIdStr && senderId !== myIdStr) {
      return senderId;
    }
    return getDirectChatPeerId(conversation, myIdStr);
  };

  let nextMsg = msg;

  if (msg.isEncrypted && !msg.isDeleted && !msg.isSystem && !msg.text) {
    if (msg.ciphertext && msg.iv) {
      const peerId = resolvePeerForTarget(msg);
      const { text, decryptionFailed } = await decryptMessageForPeer(
        myIdStr,
        peerId,
        msg.ciphertext,
        msg.iv,
        options
      );
      nextMsg = { ...nextMsg, text, decryptionFailed };
    }
  }

  const replyObj = nextMsg.replyTo;
  if (
    replyObj &&
    typeof replyObj === 'object' &&
    replyObj.isEncrypted &&
    !replyObj.isDeleted &&
    !replyObj.text &&
    replyObj.ciphertext &&
    replyObj.iv
  ) {
    const replyPeerId = resolvePeerForTarget(replyObj);
    const { text: replyText, decryptionFailed: replyDecryptionFailed } =
      await decryptMessageForPeer(
        myIdStr,
        replyPeerId,
        replyObj.ciphertext,
        replyObj.iv,
        options
      );
    nextMsg = {
      ...nextMsg,
      replyTo: {
        ...replyObj,
        text: replyText,
        decryptionFailed: replyDecryptionFailed,
      },
    };
  }

  return nextMsg;
};

/**
 * Decrypts encrypted lastMessage previews across a list of conversations for sidebar display.
 */
export const decryptConversationList = async (conversations, myUserId, options = {}) => {
  if (!Array.isArray(conversations) || conversations.length === 0) return [];
  return Promise.all(
    conversations.map(async (convo) => {
      if (!convo || convo.isGroup || !convo.lastMessage?.isEncrypted) {
        return convo;
      }
      const decryptedLast = await decryptMessageRecord(
        convo.lastMessage,
        convo,
        myUserId,
        options
      );
      if (decryptedLast === convo.lastMessage) {
        return convo;
      }
      return { ...convo, lastMessage: decryptedLast };
    })
  );
};
