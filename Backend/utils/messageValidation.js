// ============================================================================
// Message Payload Validation Helper
// Validates both plaintext/attachment messages and E2EE ciphertext payloads
// ============================================================================

import mongoose from 'mongoose';

const MAX_CIPHERTEXT_LENGTH = 24000;
const MAX_IV_LENGTH = 128;
const MAX_WRAPPED_KEY_LENGTH = 256;
export const MAX_GROUP_WRAPPED_KEYS = 200;

export const validateSendMessagePayload = ({
  text,
  hasAttachment = false,
  ciphertext,
  iv,
  isEncrypted = false,
  wrappedKeys,
  isGroup = false,
  memberIds = null,
} = {}) => {
  if (isEncrypted) {
    const cleanCiphertext = typeof ciphertext === 'string' ? ciphertext.trim() : '';
    const cleanIv = typeof iv === 'string' ? iv.trim() : '';

    if (!cleanCiphertext || !cleanIv) {
      return {
        valid: false,
        message: 'Encrypted message requires ciphertext and iv',
      };
    }

    if (cleanCiphertext.length > MAX_CIPHERTEXT_LENGTH) {
      return {
        valid: false,
        message: 'Encrypted message is too large',
      };
    }

    if (cleanIv.length > MAX_IV_LENGTH) {
      return {
        valid: false,
        message: 'Invalid initialization vector',
      };
    }

    let cleanWrappedKeys = [];
    const hasWrappedKeysInput = wrappedKeys !== undefined && wrappedKeys !== null;

    if (!isGroup && hasWrappedKeysInput) {
      return {
        valid: false,
        message: 'Direct messages cannot include wrappedKeys',
      };
    }

    if (isGroup) {
      if (!Array.isArray(wrappedKeys) || wrappedKeys.length === 0) {
        return {
          valid: false,
          message: 'Encrypted group message requires at least one wrapped key',
        };
      }

      if (wrappedKeys.length > MAX_GROUP_WRAPPED_KEYS) {
        return {
          valid: false,
          message: `Encrypted group message cannot exceed ${MAX_GROUP_WRAPPED_KEYS} recipients`,
        };
      }

      const memberSet = Array.isArray(memberIds)
        ? new Set(memberIds.map((id) => id?.toString?.()).filter(Boolean))
        : null;

      const seenUsers = new Set();
      for (const entry of wrappedKeys) {
        if (!entry || typeof entry !== 'object') {
          return {
            valid: false,
            message: 'Invalid wrapped key entry',
          };
        }

        const uid = entry.userId?.toString?.().trim() || '';
        const cleanWrappedKey =
          typeof entry.wrappedKey === 'string' ? entry.wrappedKey.trim() : '';
        const cleanEntryIv = typeof entry.iv === 'string' ? entry.iv.trim() : '';

        if (!uid || !mongoose.Types.ObjectId.isValid(uid)) {
          return {
            valid: false,
            message: 'Invalid wrapped key userId',
          };
        }

        if (memberSet && !memberSet.has(uid)) {
          return {
            valid: false,
            message: 'Wrapped key userId must be a conversation member',
          };
        }

        if (seenUsers.has(uid)) {
          return {
            valid: false,
            message: 'Duplicate wrapped key userId',
          };
        }

        if (!cleanWrappedKey || cleanWrappedKey.length > MAX_WRAPPED_KEY_LENGTH) {
          return {
            valid: false,
            message: 'Invalid wrapped key payload',
          };
        }

        if (!cleanEntryIv || cleanEntryIv.length > MAX_IV_LENGTH) {
          return {
            valid: false,
            message: 'Invalid wrapped key initialization vector',
          };
        }

        seenUsers.add(uid);
        cleanWrappedKeys.push({
          userId: uid,
          wrappedKey: cleanWrappedKey,
          iv: cleanEntryIv,
        });
      }
    }

    return {
      valid: true,
      isEncrypted: true,
      text: '',
      ciphertext: cleanCiphertext,
      iv: cleanIv,
      ...(isGroup ? { wrappedKeys: cleanWrappedKeys } : {}),
    };
  }

  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText && !hasAttachment) {
    return {
      valid: false,
      message: 'Message cannot be empty',
    };
  }

  if (cleanText.length > 4000) {
    return {
      valid: false,
      message: 'Message is too long (max 4000 characters)',
    };
  }

  return {
    valid: true,
    isEncrypted: false,
    text: cleanText,
    ciphertext: null,
    iv: null,
  };
};
