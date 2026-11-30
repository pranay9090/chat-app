// ============================================================================
// Public Key Validation Helper
// Validates ECDH P-256 JWK public keys and rejects any private key material
// ============================================================================

const PRIVATE_JWK_FIELDS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];
const BASE64URL_COORD_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * Validates and sanitizes an incoming public JWK object for ECDH P-256.
 * Returns { valid: true, sanitized } on success, or { valid: false, message } on failure.
 */
export const validatePublicJwk = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, message: 'Public key must be a valid JWK object' };
  }

  for (const field of PRIVATE_JWK_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined) {
      return { valid: false, message: 'Private key fields are not allowed' };
    }
  }

  if (payload.kty !== 'EC' || payload.crv !== 'P-256') {
    return { valid: false, message: 'Public key must be an EC P-256 JWK' };
  }

  if (
    typeof payload.x !== 'string' ||
    !BASE64URL_COORD_REGEX.test(payload.x) ||
    typeof payload.y !== 'string' ||
    !BASE64URL_COORD_REGEX.test(payload.y)
  ) {
    return { valid: false, message: 'Public key coordinates x and y are invalid' };
  }

  if (payload.ext !== undefined && typeof payload.ext !== 'boolean') {
    return { valid: false, message: 'Invalid public key ext flag' };
  }

  if (payload.key_ops !== undefined) {
    if (
      !Array.isArray(payload.key_ops) ||
      payload.key_ops.some((op) => typeof op !== 'string')
    ) {
      return { valid: false, message: 'Invalid public key key_ops field' };
    }
  }

  const sanitized = {
    kty: payload.kty,
    crv: payload.crv,
    x: payload.x,
    y: payload.y,
  };

  if (payload.ext !== undefined) {
    sanitized.ext = payload.ext;
  }
  if (payload.key_ops !== undefined) {
    sanitized.key_ops = [...payload.key_ops];
  }

  return { valid: true, sanitized };
};
