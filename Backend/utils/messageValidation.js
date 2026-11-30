// ============================================================================
// Message Payload Validation Helper
// Validates both plaintext/attachment messages and E2EE ciphertext payloads
// ============================================================================

const MAX_CIPHERTEXT_LENGTH = 24000;
const MAX_IV_LENGTH = 128;

export const validateSendMessagePayload = ({
  text,
  hasAttachment = false,
  ciphertext,
  iv,
  isEncrypted = false,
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

    return {
      valid: true,
      isEncrypted: true,
      text: '',
      ciphertext: cleanCiphertext,
      iv: cleanIv,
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
