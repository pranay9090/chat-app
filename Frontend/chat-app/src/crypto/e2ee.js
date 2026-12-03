// ============================================================================
// End-to-End Encryption (E2EE) Crypto Module - Phase 1
// ECDH P-256 asymmetric key generation, IndexedDB private key storage,
// and JWK public key export/import using native Web Crypto API.
// ============================================================================

const DB_NAME = 'chat-app-e2ee';
const DB_VERSION = 1;
const KEY_STORE = 'keys';

export const ECDH_ALGORITHM = {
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
const conversationKeysCache = new Map();
const pendingConversationFetchMap = new Map();
const derivedAesKeyCache = new Map();

export const getCryptoObject = () => {
  const cryptoObj =
    (typeof window !== 'undefined' ? window.crypto : undefined) || globalThis.crypto;
  if (!cryptoObj) {
    throw new Error('Web Crypto API is not available');
  }
  return cryptoObj;
};

export const getSubtleCrypto = () => {
  const cryptoObj = getCryptoObject();
  if (!cryptoObj.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is not available');
  }
  return cryptoObj.subtle;
};

export const bytesToBase64 = (bytes) => {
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

export const base64ToBytes = (base64) => {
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

// Generates an ECDH P-256 key pair (private key is non-extractable unless extractable=true for backup)
export const generateKeyPair = async (extractable = false) => {
  const subtle = getSubtleCrypto();
  return subtle.generateKey(ECDH_ALGORITHM, Boolean(extractable), ['deriveKey', 'deriveBits']);
};

// Re-imports an extractable private key as non-extractable and clears temporary key bytes
export const toNonExtractablePrivateKey = async (privateKey) => {
  if (!privateKey) {
    throw new Error('Private key is required');
  }
  if (!privateKey.extractable) {
    return privateKey;
  }

  const subtle = getSubtleCrypto();
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', privateKey));
  try {
    return await subtle.importKey('pkcs8', pkcs8, ECDH_ALGORITHM, false, [
      'deriveKey',
      'deriveBits',
    ]);
  } finally {
    pkcs8.fill(0);
  }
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
  if (privateKey.extractable) {
    throw new Error('Refusing to store an extractable private key');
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

export const clearDerivedKeysForUser = (userId) => {
  const normalizedId = normalizeUserId(userId);
  if (!normalizedId) return;
  for (const key of derivedAesKeyCache.keys()) {
    if (key.startsWith(`${normalizedId}:`) || key.includes(`:${normalizedId}:`)) {
      derivedAesKeyCache.delete(key);
    }
  }
};

export const uploadPublicJwk = async (publicJwk, options = {}) => {
  if (typeof options.uploadPublicKey === 'function') {
    await options.uploadPublicKey(publicJwk);
  } else {
    const { default: api } = await import('../api/api.js');
    await api.put('/users/public-key', { publicKey: publicJwk });
  }
};

const isMatchingPublicJwk = (a, b) =>
  Boolean(a && b && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y);

const fetchServerBackup = async (options = {}) => {
  if (typeof options.fetchKeyBackup === 'function') {
    return options.fetchKeyBackup();
  }
  const { default: api } = await import('../api/api.js');
  try {
    const response = await api.get('/keys/backup');
    return response.data || null;
  } catch (error) {
    if (error?.response?.status === 404) {
      return null;
    }
    throw error;
  }
};

// Checks local key vs server publicKey and backup state without generating unbacked keys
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
    let serverRecord = null;
    let hasUsableLocalKey = false;

    if (existingRecord?.privateKey) {
      if (options.skipServerSync) {
        return { status: 'existing' };
      }

      try {
        serverRecord = await getRecipientPublicKey(normalizedId, {
          ...options,
          forceRefresh: true,
        });
      } catch {
        // Keep existing local key intact if server check fails temporarily
        return { status: 'existing' };
      }

      if (existingRecord.publicKey) {
        if (!serverRecord?.publicKey) {
          await uploadPublicJwk(existingRecord.publicKey, options);
          invalidatePeerKeyCache(normalizedId);
          return { status: 'synced', publicKey: existingRecord.publicKey };
        }
        if (isMatchingPublicJwk(serverRecord.publicKey, existingRecord.publicKey)) {
          hasUsableLocalKey = true;
        }
      } else if (!serverRecord?.publicKey) {
        hasUsableLocalKey = true;
      }

      if (hasUsableLocalKey) {
        return { status: 'existing' };
      }
    }

    const backup = await fetchServerBackup(options);
    if (!serverRecord) {
      try {
        serverRecord = await getRecipientPublicKey(normalizedId, {
          ...options,
          forceRefresh: true,
        });
      } catch {
        serverRecord = null;
      }
    }

    if (backup && backup.encryptedPrivateKey && backup.keySalt && backup.keyIv) {
      return {
        status: 'needs_backup',
        backup,
        serverPublicKey: serverRecord?.publicKey || null,
      };
    }

    // Legacy user with a local key (no publicKey saved locally) and no server backup
    if (existingRecord?.privateKey && !existingRecord.publicKey) {
      return { status: 'existing' };
    }

    return { status: 'needs_setup' };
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
  conversationKeysCache.clear();
  pendingConversationFetchMap.clear();
  derivedAesKeyCache.clear();
};

/**
 * Invalidates cached bulk member public keys for a conversation.
 */
export const invalidateConversationKeyCache = (conversationId) => {
  const normalizedId = normalizeUserId(conversationId);
  if (!normalizedId) return;
  conversationKeysCache.delete(normalizedId);
  pendingConversationFetchMap.delete(normalizedId);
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
 * Bulk fetches and caches public keys for all members of a conversation
 * from GET /api/conversations/:id/public-keys (30s TTL; evicts derived keys on rotation).
 */
export const getConversationMemberPublicKeys = async (conversationId, options = {}) => {
  const normalizedId = normalizeUserId(conversationId);
  if (!normalizedId) {
    throw new Error('Valid conversationId is required');
  }

  const maxAge =
    typeof options.maxCacheAgeMs === 'number'
      ? options.maxCacheAgeMs
      : PUBLIC_KEY_CACHE_TTL_MS;

  if (!options.forceRefresh && conversationKeysCache.has(normalizedId)) {
    const cached = conversationKeysCache.get(normalizedId);
    if (Date.now() - cached.fetchedAt < maxAge) {
      return cached.members;
    }
  }

  if (!options.forceRefresh && pendingConversationFetchMap.has(normalizedId)) {
    return pendingConversationFetchMap.get(normalizedId);
  }

  const fetchTask = (async () => {
    let rawList;
    if (typeof options.fetchGroupPublicKeys === 'function') {
      rawList = await options.fetchGroupPublicKeys(normalizedId);
    } else {
      const { default: api } = await import('../api/api.js');
      const response = await api.get(`/conversations/${normalizedId}/public-keys`);
      rawList = response.data;
    }

    const now = Date.now();
    const members = (Array.isArray(rawList) ? rawList : [])
      .map((item) => {
        const uid = normalizeUserId(item?.userId);
        if (!uid) return null;
        const previousRecord = recipientKeyCache.get(uid);
        const record = {
          userId: uid,
          publicKey: item?.publicKey || null,
          keyUpdatedAt: item?.keyUpdatedAt || null,
          fetchedAt: now,
        };
        if (hasPublicKeyChanged(previousRecord, record)) {
          clearDerivedKeysForUser(uid);
        }
        recipientKeyCache.set(uid, record);
        return record;
      })
      .filter(Boolean);

    conversationKeysCache.set(normalizedId, { members, fetchedAt: now });
    return members;
  })();

  pendingConversationFetchMap.set(normalizedId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    pendingConversationFetchMap.delete(normalizedId);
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
 * Encrypts a group text message once with a fresh AES-GCM 256 message key and wraps
 * that message key per member (including sender) using pairwise ECDH + HKDF keys.
 * Falls back to { isEncrypted: false } if no recipient member has a public key.
 */
export const encryptMessageForGroup = async (
  myUserId,
  conversationId,
  plaintext,
  options = {}
) => {
  const normalizedMe = normalizeUserId(myUserId);
  const normalizedConvo = normalizeUserId(conversationId);
  if (!normalizedMe || !normalizedConvo) {
    return { isEncrypted: false };
  }

  const memberRecords = await getConversationMemberPublicKeys(normalizedConvo, options);
  const otherMembersWithKeys = memberRecords.filter(
    (m) => m.userId !== normalizedMe && Boolean(m.publicKey)
  );
  if (otherMembersWithKeys.length === 0) {
    return { isEncrypted: false };
  }

  const localRecord = await getKeyRecord(normalizedMe);
  const myPrivateKey = localRecord?.privateKey;
  if (!myPrivateKey) {
    throw new Error('Local private key missing after key initialization');
  }

  const cryptoObj = getCryptoObject();
  const subtle = getSubtleCrypto();

  // Generate an extractable per-message AES-GCM 256 key, encrypt text once, then wrap raw bytes
  const messageKey = await subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const { ciphertext, iv } = await encryptText(plaintext, messageKey);
  const rawMessageKeyBytes = new Uint8Array(await subtle.exportKey('raw', messageKey));

  const wrappedKeys = [];
  try {
    for (const member of memberRecords) {
      const targetPubJwk =
        member.userId === normalizedMe
          ? localRecord.publicKey || member.publicKey
          : member.publicKey;
      if (!targetPubJwk) continue;

      const pairKey = await deriveSharedAesKey(myPrivateKey, targetPubJwk, {
        myUserId: normalizedMe,
        peerUserId: member.userId,
        peerKeyUpdatedAt: member.keyUpdatedAt,
      });

      const wrapIv = cryptoObj.getRandomValues(new Uint8Array(AES_IV_LENGTH));
      const wrappedBuffer = await subtle.encrypt(
        { name: 'AES-GCM', iv: wrapIv },
        pairKey,
        rawMessageKeyBytes
      );

      wrappedKeys.push({
        userId: member.userId,
        wrappedKey: bytesToBase64(new Uint8Array(wrappedBuffer)),
        iv: bytesToBase64(wrapIv),
      });
    }
  } finally {
    rawMessageKeyBytes.fill(0);
  }

  if (wrappedKeys.length === 0) {
    return { isEncrypted: false };
  }

  return {
    isEncrypted: true,
    ciphertext,
    iv,
    wrappedKeys,
  };
};

/**
 * Decrypts a group message by finding my wrappedKeys entry, deriving the pairwise key
 * with the sender's public key, unwrapping the AES-GCM message key, and decrypting text.
 * Retries once with forceRefresh and returns UNABLE_TO_DECRYPT_TEXT on failure.
 */
export const decryptMessageForGroup = async (
  myUserId,
  senderId,
  ciphertext,
  iv,
  wrappedKeys,
  options = {}
) => {
  const normalizedMe = normalizeUserId(myUserId);
  const normalizedSender = normalizeUserId(senderId);
  if (
    !normalizedMe ||
    !normalizedSender ||
    !ciphertext ||
    !iv ||
    !Array.isArray(wrappedKeys) ||
    wrappedKeys.length === 0
  ) {
    return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
  }

  const myWrappedEntry = wrappedKeys.find(
    (entry) => normalizeUserId(entry?.userId) === normalizedMe
  );
  if (!myWrappedEntry?.wrappedKey || !myWrappedEntry?.iv) {
    return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
  }

  try {
    const localRecord = await getKeyRecord(normalizedMe);
    const myPrivateKey = localRecord?.privateKey;
    if (!myPrivateKey) {
      return { text: UNABLE_TO_DECRYPT_TEXT, decryptionFailed: true };
    }

    const unwrapAndDecrypt = async (senderPubJwk, keyUpdatedAt) => {
      const pairKey = await deriveSharedAesKey(myPrivateKey, senderPubJwk, {
        myUserId: normalizedMe,
        peerUserId: normalizedSender,
        peerKeyUpdatedAt: keyUpdatedAt,
      });
      const wrapIvBytes = base64ToBytes(myWrappedEntry.iv);
      if (wrapIvBytes.byteLength !== AES_IV_LENGTH) {
        throw new Error('Invalid wrapped key IV length');
      }
      const wrappedBytes = base64ToBytes(myWrappedEntry.wrappedKey);
      const subtle = getSubtleCrypto();
      const rawMessageKeyBuffer = await subtle.decrypt(
        { name: 'AES-GCM', iv: wrapIvBytes },
        pairKey,
        wrappedBytes
      );
      const messageKey = await subtle.importKey(
        'raw',
        rawMessageKeyBuffer,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      return decryptText(ciphertext, iv, messageKey);
    };

    const attemptDecrypt = async (forceRefresh) => {
      if (normalizedSender === normalizedMe && !forceRefresh && localRecord?.publicKey) {
        return unwrapAndDecrypt(localRecord.publicKey, localRecord.updatedAt || 'local');
      }
      const senderRecord = await getRecipientPublicKey(normalizedSender, {
        ...options,
        forceRefresh,
      });
      if (!senderRecord?.publicKey) {
        throw new Error('Sender public key unavailable');
      }
      return unwrapAndDecrypt(senderRecord.publicKey, senderRecord.keyUpdatedAt);
    };

    try {
      const text = await attemptDecrypt(false);
      return { text, decryptionFailed: false };
    } catch {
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
 * Encrypts plaintext for a 1-to-1 or group conversation when recipient keys exist,
 * falling back to plaintext only when no recipient holds a publicKey.
 */
export const encryptTextForConversation = async (
  myUserId,
  conversation,
  plaintext,
  options = {}
) => {
  const normalizedMe = normalizeUserId(myUserId);
  const convoId = normalizeUserId(conversation?._id || conversation?.id);
  if (!normalizedMe || !convoId || typeof plaintext !== 'string' || !plaintext) {
    return { isEncrypted: false, text: plaintext || '' };
  }

  if (conversation?.isGroup) {
    const encryptedResult = await encryptMessageForGroup(
      normalizedMe,
      convoId,
      plaintext,
      options
    );
    if (encryptedResult.isEncrypted) {
      return {
        isEncrypted: true,
        ciphertext: encryptedResult.ciphertext,
        iv: encryptedResult.iv,
        wrappedKeys: encryptedResult.wrappedKeys,
      };
    }
    return { isEncrypted: false, text: plaintext };
  }

  const peerId = getDirectChatPeerId(conversation, normalizedMe);
  if (!peerId) {
    return { isEncrypted: false, text: plaintext };
  }

  const encryptedResult = await encryptMessageForPeer(
    normalizedMe,
    peerId,
    plaintext,
    options
  );
  if (encryptedResult.isEncrypted) {
    return {
      isEncrypted: true,
      ciphertext: encryptedResult.ciphertext,
      iv: encryptedResult.iv,
    };
  }
  return { isEncrypted: false, text: plaintext };
};

/**
 * Builds per-target forward payloads, re-encrypting text messages per recipient conversation
 * and blocking undecryptable messages.
 */
export const buildForwardPayloads = async (
  myUserId,
  message,
  targetConversations = [],
  options = {}
) => {
  if (!message || message.isDeleted || message.isSystem) {
    throw new Error("You can't forward this message");
  }

  const cleanText = typeof message.text === 'string' ? message.text.trim() : '';
  const hasAttachment = Boolean(message.attachment);
  if (message.decryptionFailed || (message.isEncrypted && !hasAttachment && !cleanText)) {
    throw new Error('Encrypted message could not be decrypted and cannot be forwarded');
  }
  if (!hasAttachment && !cleanText) {
    throw new Error('Message cannot be empty');
  }

  const targets = [];
  for (const convo of targetConversations) {
    const conversationId = normalizeUserId(convo?._id || convo?.id);
    if (!conversationId) {
      throw new Error('Invalid target conversation');
    }

    if (hasAttachment) {
      targets.push({
        conversationId,
        isEncrypted: false,
        ...(cleanText ? { text: cleanText } : {}),
      });
      continue;
    }

    const encryptedPayload = await encryptTextForConversation(
      myUserId,
      convo,
      cleanText,
      options
    );
    targets.push({
      conversationId,
      ...encryptedPayload,
    });
  }

  return { targets, forwardedText: cleanText };
};

/**
 * Decrypts a 1-to-1 or group encrypted message and its optional encrypted replyTo target
 * without throwing. Keeps plaintext and system messages untouched.
 */
export const decryptMessageRecord = async (msg, conversation, myUserId, options = {}) => {
  if (!msg) {
    return msg;
  }

  const myIdStr = normalizeUserId(myUserId);
  const isGroupConvo = Boolean(conversation?.isGroup);

  const decryptTarget = async (target) => {
    const senderId = normalizeUserId(target?.sender?._id || target?.sender);
    const hasWrappedKeys = Array.isArray(target?.wrappedKeys) && target.wrappedKeys.length > 0;
    if (isGroupConvo || hasWrappedKeys) {
      return decryptMessageForGroup(
        myIdStr,
        senderId,
        target.ciphertext,
        target.iv,
        target.wrappedKeys,
        options
      );
    }

    const peerId =
      senderId && myIdStr && senderId !== myIdStr
        ? senderId
        : getDirectChatPeerId(conversation, myIdStr);
    return decryptMessageForPeer(myIdStr, peerId, target.ciphertext, target.iv, options);
  };

  let nextMsg = msg;

  if (msg.isEncrypted && !msg.isDeleted && !msg.isSystem && !msg.text) {
    if (msg.ciphertext && msg.iv) {
      const { text, decryptionFailed } = await decryptTarget(msg);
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
    const { text: replyText, decryptionFailed: replyDecryptionFailed } =
      await decryptTarget(replyObj);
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
 * Decrypts encrypted lastMessage preview on a single conversation (1-to-1 or group).
 */
export const decryptConversationRecord = async (convo, myUserId, options = {}) => {
  if (!convo || !convo.lastMessage?.isEncrypted) {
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
};

/**
 * Decrypts encrypted lastMessage previews across conversations (both 1-to-1 and groups).
 */
export const decryptConversationList = async (conversations, myUserId, options = {}) => {
  if (!Array.isArray(conversations) || conversations.length === 0) return [];
  return Promise.all(
    conversations.map((convo) => decryptConversationRecord(convo, myUserId, options))
  );
};
