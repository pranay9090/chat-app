import {
  ECDH_ALGORITHM,
  getCryptoObject,
  getSubtleCrypto,
  bytesToBase64,
  base64ToBytes,
  generateKeyPair,
  toNonExtractablePrivateKey,
  exportPublicKey,
  savePrivateKey,
  uploadPublicJwk,
  ensureUserKeys,
  getRecipientPublicKey,
  invalidatePeerKeyCache,
  clearDerivedKeysForUser,
} from './e2ee.js';

const PBKDF2_ITERATIONS = 600000;
const IV_BYTES = 12;
const HKDF_SALT = new Uint8Array(32);
const AUTH_INFO = new TextEncoder().encode('auth');
const ENC_INFO = new TextEncoder().encode('enc');

let sessionEncKey = null;

// Clear any in-memory derived wrapping key
export const clearKeyBackupMemory = () => {
  sessionEncKey = null;
};

// Derive deterministic 32-byte salt from SHA-256("echochat-v1:" + trimmed lowercase email)
export const deriveEmailSalt = async (email) => {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    throw new Error('Email is required');
  }

  const subtle = getSubtleCrypto();
  const inputBytes = new TextEncoder().encode(`echochat-v1:${normalizedEmail}`);
  const hashBuffer = await subtle.digest('SHA-256', inputBytes);
  const saltBytes = new Uint8Array(hashBuffer);

  return {
    saltBytes,
    keySalt: bytesToBase64(saltBytes),
  };
};

// Derive authSecret (sent as server password) and non-extractable encKey from password + email
export const deriveKeys = async (password, email) => {
  if (typeof password !== 'string' || !password) {
    throw new Error('Password is required');
  }

  const subtle = getSubtleCrypto();
  const { saltBytes } = await deriveEmailSalt(email);
  const passwordBytes = new TextEncoder().encode(password);
  let masterBits = null;
  let authBits = null;

  try {
    const pbkdf2Key = await subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits']);
    masterBits = new Uint8Array(
      await subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: saltBytes,
          iterations: PBKDF2_ITERATIONS,
          hash: 'SHA-256',
        },
        pbkdf2Key,
        256
      )
    );

    const hkdfKey = await subtle.importKey('raw', masterBits, 'HKDF', false, [
      'deriveBits',
      'deriveKey',
    ]);

    authBits = new Uint8Array(
      await subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: HKDF_SALT,
          info: AUTH_INFO,
        },
        hkdfKey,
        256
      )
    );

    const encKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: ENC_INFO,
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    return {
      authSecret: bytesToBase64(authBits),
      encKey,
    };
  } finally {
    passwordBytes.fill(0);
    if (masterBits) masterBits.fill(0);
    if (authBits) authBits.fill(0);
  }
};

// Export an extractable ECDH private key (PKCS8) and encrypt it with the AES-GCM encKey
export const wrapPrivateKey = async (privateKey, encKey, keySalt = '') => {
  if (!privateKey) {
    throw new Error('Private key is required for backup');
  }
  if (!privateKey.extractable) {
    throw new Error('Private key cannot be exported for backup');
  }
  if (!encKey) {
    throw new Error('Encryption key is required');
  }

  const cryptoObj = getCryptoObject();
  const subtle = cryptoObj.subtle;
  const iv = cryptoObj.getRandomValues(new Uint8Array(IV_BYTES));
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', privateKey));

  try {
    const encryptedBuffer = await subtle.encrypt(
      { name: 'AES-GCM', iv },
      encKey,
      pkcs8
    );

    return {
      encryptedPrivateKey: bytesToBase64(new Uint8Array(encryptedBuffer)),
      keyIv: bytesToBase64(iv),
      ...(keySalt ? { keySalt } : {}),
    };
  } finally {
    pkcs8.fill(0);
  }
};

// Decrypt a server backup blob with encKey and import a non-extractable ECDH P-256 private key
export const unwrapPrivateKey = async (blob, encKey) => {
  if (!blob || !blob.encryptedPrivateKey || !blob.keyIv) {
    throw new Error('Invalid key backup data');
  }
  if (!encKey) {
    throw new Error('Encryption key is required');
  }

  const encryptedBytes = base64ToBytes(blob.encryptedPrivateKey);
  const iv = base64ToBytes(blob.keyIv);
  if (iv.byteLength !== IV_BYTES) {
    throw new Error('Invalid key backup metadata');
  }

  const subtle = getSubtleCrypto();
  let decryptedBuffer;
  try {
    decryptedBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv },
      encKey,
      encryptedBytes
    );
  } catch {
    throw new Error('Unable to unlock your encrypted key backup. Please check your password.');
  }

  const pkcs8 = new Uint8Array(decryptedBuffer);
  try {
    return await subtle.importKey(
      'pkcs8',
      pkcs8,
      ECDH_ALGORITHM,
      false,
      ['deriveKey', 'deriveBits']
    );
  } finally {
    pkcs8.fill(0);
  }
};

// Decrypt backup PKCS8 bytes with oldEncKey and re-encrypt with newEncKey without exposing an extractable key
export const rewrapKeyBackup = async (blob, oldEncKey, newEncKey, newKeySalt) => {
  if (!blob || !blob.encryptedPrivateKey || !blob.keyIv) {
    throw new Error('Invalid key backup data');
  }
  if (!oldEncKey || !newEncKey || !newKeySalt) {
    throw new Error('Encryption keys and salt are required');
  }

  const encryptedBytes = base64ToBytes(blob.encryptedPrivateKey);
  const oldIv = base64ToBytes(blob.keyIv);
  if (oldIv.byteLength !== IV_BYTES) {
    throw new Error('Invalid key backup metadata');
  }

  const cryptoObj = getCryptoObject();
  const subtle = cryptoObj.subtle;
  let decryptedBuffer;
  try {
    decryptedBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv: oldIv },
      oldEncKey,
      encryptedBytes
    );
  } catch {
    throw new Error('Current password could not decrypt your key backup');
  }

  const pkcs8 = new Uint8Array(decryptedBuffer);
  try {
    const newIv = cryptoObj.getRandomValues(new Uint8Array(IV_BYTES));
    const reEncrypted = await subtle.encrypt(
      { name: 'AES-GCM', iv: newIv },
      newEncKey,
      pkcs8
    );

    return {
      encryptedPrivateKey: bytesToBase64(new Uint8Array(reEncrypted)),
      keySalt: newKeySalt,
      keyIv: bytesToBase64(newIv),
    };
  } finally {
    pkcs8.fill(0);
  }
};

const uploadBackupBlob = async (backup, options = {}) => {
  if (typeof options.uploadBackup === 'function') {
    await options.uploadBackup(backup);
  } else {
    const { default: api } = await import('../api/api.js');
    await api.put('/keys/backup', backup);
  }
};

// Generate extractable key pair, wrap with encKey, upload public key + backup, then store non-extractable locally
export const setupKeyWithEncKey = async (userId, email, encKey, options = {}) => {
  if (!userId) {
    throw new Error('Valid userId is required');
  }
  if (!encKey) {
    throw new Error('Encryption key is required');
  }

  const { keySalt } = await deriveEmailSalt(email);
  let keyPair = await generateKeyPair(true);
  const publicJwk = await exportPublicKey(keyPair.publicKey);
  const backup = await wrapPrivateKey(keyPair.privateKey, encKey, keySalt);
  const nonExtractableKey = await toNonExtractablePrivateKey(keyPair.privateKey);
  keyPair = null;

  await uploadPublicJwk(publicJwk, options);
  await uploadBackupBlob(backup, options);

  await savePrivateKey(userId, nonExtractableKey, publicJwk);
  clearDerivedKeysForUser(userId);
  invalidatePeerKeyCache(userId);

  return { status: 'created', publicKey: publicJwk };
};

// Unwrap an existing server backup with encKey and save non-extractable key locally (never touches server publicKey)
export const restoreKeyWithEncKey = async (userId, backup, encKey, options = {}) => {
  if (!userId) {
    throw new Error('Valid userId is required');
  }

  const privateKey = await unwrapPrivateKey(backup, encKey);

  let serverPublicKey = options.serverPublicKey || null;
  if (!serverPublicKey) {
    try {
      const record = await getRecipientPublicKey(userId, { ...options, forceRefresh: true });
      serverPublicKey = record?.publicKey || null;
    } catch {
      serverPublicKey = null;
    }
  }

  await savePrivateKey(userId, privateKey, serverPublicKey);
  clearDerivedKeysForUser(userId);
  invalidatePeerKeyCache(userId);

  return { status: 'restored', publicKey: serverPublicKey };
};

// Authenticate with authSecret first and retry with legacyPassword only on 401 so backed-up accounts never send raw passwords
const authenticateWithMigrationFallback = async (email, authSecret, rawPassword, authFn) => {
  const cleanEmail = email.trim();
  try {
    return await authFn({ email: cleanEmail, password: authSecret });
  } catch (err) {
    const status = err?.response?.status ?? err?.status;
    if (status === 401 && typeof rawPassword === 'string' && rawPassword.length > 0) {
      return authFn({
        email: cleanEmail,
        password: authSecret,
        legacyPassword: rawPassword,
      });
    }
    throw err;
  }
};

// Register atomically with derived authSecret, publicKey, and encrypted private key backup in one request
export const registerWithKeys = async ({ name, email, phone, password }, options = {}) => {
  const { authSecret, encKey } = await deriveKeys(password, email);
  const { keySalt } = await deriveEmailSalt(email);

  let keyPair = await generateKeyPair(true);
  const publicJwk = await exportPublicKey(keyPair.publicKey);
  const backup = await wrapPrivateKey(keyPair.privateKey, encKey, keySalt);
  const nonExtractableKey = await toNonExtractablePrivateKey(keyPair.privateKey);
  keyPair = null;

  const registerPayload = {
    name: name.trim(),
    email: email.trim(),
    phone: phone.trim(),
    password: authSecret,
    publicKey: publicJwk,
    encryptedPrivateKey: backup.encryptedPrivateKey,
    keySalt: backup.keySalt,
    keyIv: backup.keyIv,
  };

  let authData;
  if (typeof options.registerUser === 'function') {
    authData = await options.registerUser(registerPayload);
  } else {
    const { default: api } = await import('../api/api.js');
    const response = await api.post('/auth/register', registerPayload);
    authData = response.data;
  }

  const userId = authData?.user?._id;
  try {
    await savePrivateKey(userId, nonExtractableKey, publicJwk);
    if (typeof options.registerUser !== 'function') {
      localStorage.setItem('token', authData.token);
      localStorage.setItem('user', JSON.stringify(authData.user));
    }
  } catch (localErr) {
    if (typeof options.registerUser !== 'function') {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }
    throw localErr;
  }

  clearDerivedKeysForUser(userId);
  invalidatePeerKeyCache(userId);
  sessionEncKey = encKey;

  return authData;
};

// Log in using derived authSecret (migrating legacy accounts on 401), then verify or restore/setup keys
export const loginWithKeys = async (email, password, options = {}) => {
  const { authSecret, encKey } = await deriveKeys(password, email);

  const runLogin = async (payload) => {
    if (typeof options.loginUser === 'function') {
      return options.loginUser(payload);
    }
    const { default: api } = await import('../api/api.js');
    const response = await api.post('/auth/login', payload);
    return response.data;
  };

  const authData = await authenticateWithMigrationFallback(email, authSecret, password, runLogin);

  if (typeof options.loginUser !== 'function') {
    localStorage.setItem('token', authData.token);
    localStorage.setItem('user', JSON.stringify(authData.user));
  }

  const userId = authData?.user?._id;
  try {
    const keyResult = await ensureUserKeys(userId, options);

    if (keyResult.status === 'needs_backup') {
      await restoreKeyWithEncKey(userId, keyResult.backup, encKey, {
        ...options,
        serverPublicKey: keyResult.serverPublicKey,
      });
    } else if (keyResult.status === 'needs_setup') {
      await setupKeyWithEncKey(userId, email, encKey, options);
    }
  } catch (keyError) {
    if (typeof options.loginUser !== 'function') {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }
    throw keyError;
  }

  sessionEncKey = encKey;
  return authData;
};

// Unlock or recover keys during an already-authenticated session using the user's password
export const unlockSessionWithPassword = async (userId, email, password, keyResult, options = {}) => {
  const { authSecret, encKey } = await deriveKeys(password, email);

  if (keyResult?.status === 'needs_backup') {
    await restoreKeyWithEncKey(userId, keyResult.backup, encKey, {
      ...options,
      serverPublicKey: keyResult.serverPublicKey,
    });
  } else {
    const runVerify = async (payload) => {
      if (typeof options.verifyPassword === 'function') {
        return options.verifyPassword(payload);
      }
      const { default: api } = await import('../api/api.js');
      const res = await api.post('/auth/login', payload);
      return res.data;
    };
    await authenticateWithMigrationFallback(email, authSecret, password, runVerify);
    await setupKeyWithEncKey(userId, email, encKey, options);
  }

  sessionEncKey = encKey;
};

// Re-wrap backup with new encKey and update password + backup in one request
export const changePasswordWithKeys = async (currentPassword, newPassword, email, options = {}) => {
  const oldKeys = await deriveKeys(currentPassword, email);
  const newKeys = await deriveKeys(newPassword, email);
  const { keySalt: newKeySalt } = await deriveEmailSalt(email);

  let existingBackup = null;
  if (typeof options.fetchKeyBackup === 'function') {
    existingBackup = await options.fetchKeyBackup();
  } else {
    const { default: api } = await import('../api/api.js');
    try {
      const res = await api.get('/keys/backup');
      existingBackup = res.data || null;
    } catch (err) {
      if (err?.response?.status !== 404) {
        throw err;
      }
    }
  }

  let rewrapped = null;
  if (existingBackup && existingBackup.encryptedPrivateKey && existingBackup.keyIv) {
    rewrapped = await rewrapKeyBackup(
      existingBackup,
      oldKeys.encKey,
      newKeys.encKey,
      newKeySalt
    );
  }

  const payload = {
    currentPassword: oldKeys.authSecret,
    newPassword: newKeys.authSecret,
    ...(rewrapped ? rewrapped : {}),
  };

  let responseData = null;
  if (typeof options.changePasswordRequest === 'function') {
    responseData = await options.changePasswordRequest(payload);
  } else {
    const { default: api } = await import('../api/api.js');
    const res = await api.put('/auth/password', payload);
    responseData = res.data;
    if (responseData?.token) {
      localStorage.setItem('token', responseData.token);
      const { getSocket } = await import('../socket.js');
      const activeSocket = getSocket();
      if (activeSocket) {
        activeSocket.auth = { ...activeSocket.auth, token: responseData.token };
      }
    }
    if (responseData?.user) {
      localStorage.setItem('user', JSON.stringify(responseData.user));
    }
  }

  if (sessionEncKey) {
    sessionEncKey = newKeys.encKey;
  }
  return responseData;
};
