# End-to-End Encryption (E2EE) Architecture

Echō Chat implements client-side End-to-End Encryption for **1-to-1 text messages** using the native browser Web Crypto API (`window.crypto.subtle`) with zero third-party cryptography dependencies.

## 1. Cryptographic Design & Key Lifecycle

| Component | Mechanism |
| :--- | :--- |
| Identity Key Pair | ECDH over curve `P-256` (`extractable: false` for the private key) |
| Client Private Key Storage | Browser IndexedDB (`chat-app-e2ee` database, `keys` store keyed by `userId`) |
| Server Public Key Storage | MongoDB `User.publicKey` (EC `P-256` JWK) and `User.keyUpdatedAt` (`Date`) |
| Shared Secret Derivation | ECDH `deriveBits` (256 bits) -> HKDF (`SHA-256`, info `"chat-app-e2ee-v1"`) -> `AES-GCM` 256-bit key |
| Message Encryption | `AES-GCM` with a fresh 12-byte random IV (`crypto.getRandomValues`), serialized as Base64 `ciphertext` + `iv` |

### Key Setup Flow
1. On login, registration, or session hydration (`Home.jsx`), `ensureUserKeys(user._id)` checks IndexedDB for an existing private key for that `userId`.
2. If present locally, it reuses the existing key without sending unnecessary `PUT /api/users/public-key` requests.
3. If missing, it generates a new ECDH `P-256` pair, persists the non-extractable private key in IndexedDB, and uploads only the public JWK to `PUT /api/users/public-key` (the backend rejects any payload containing private JWK fields such as `d`). If the upload fails, the local IndexedDB entry is rolled back.
4. Private keys are never logged to the console, stored in `localStorage`/`sessionStorage`, or transmitted over the network.

### Message Send, Relay & Receive Flow
1. **Sending 1-to-1 text:** The sender fetches (or reads from cache) the recipient's public JWK via `GET /api/users/:userId/public-key`, derives the shared `AES-GCM` key, encrypts the UTF-8 plaintext with a fresh 12-byte IV, and emits `{ conversationId, ciphertext, iv, isEncrypted: true }` over Socket.io without plaintext `text`.
2. **Legacy fallback:** If the recipient has `publicKey: null` (has not logged in since Phase 1), the client falls back to plaintext (`isEncrypted: false`) so messaging still works.
3. **Server storage & relay:** Express/Socket.io validates that `isEncrypted: true` payloads contain non-empty `ciphertext` and `iv`, stores `text: ""`, and relays `{ ciphertext, iv, isEncrypted: true }` untouched to the recipient and message history endpoints.
4. **Decryption & UI surfaces:** The client decrypts 1-to-1 encrypted messages on initial history fetch, pagination, reconnect sync, live `newMessage` delivery, sidebar `lastMessage` previews, `replyTo` quote targets, and `StarredMessagesModal` previews. In-chat search in 1-to-1 conversations searches decrypted in-memory messages (`searchDecryptedMessages`) alongside any unencrypted legacy server results.

## 2. What Is Encrypted vs. Not Encrypted

### Encrypted End-to-End (Server Sees Ciphertext Only)
- 1-to-1 text message bodies (`ciphertext` + `iv`, with `text: ""` stored on the server)
- 1-to-1 quoted `replyTo` message text
- 1-to-1 sidebar `lastMessage` previews and starred 1-to-1 message text previews (decrypted on the client)

### Not Encrypted (Visible to Server / Database / Cloudinary)
- **Group chats:** Group messages remain server-readable plaintext in MongoDB.
- **Files, images, and voice notes:** Uploaded attachments are stored on Cloudinary with attachment metadata in MongoDB.
- **Message & conversation metadata:** `sender`, `conversationId`, timestamps (`createdAt`/`updatedAt`), `readBy`, `deliveredTo`, `reactions`, `starredBy`, and `replyTo` message IDs.
- **Legacy plaintext messages:** Messages sent before both participants had E2EE public keys.
- **System events:** Group lifecycle system notices (`isSystem: true`).

## 3. Multi-Device, Key Changes & Cleared-Browser Behavior

- **Device-bound private keys:** Private keys live only in the browser's IndexedDB. There is no server-side key escrow or cross-device private key sync.
- **New browser/device or cleared site data:** Logging in on a browser without an existing local private key generates a new ECDH `P-256` key pair and uploads the new public key to `PUT /api/users/public-key`.
- **Cache invalidation on key rotation:** Recipient public keys are cached in memory with a short TTL (`30s` for active keys, `15s` for `null` keys). Whenever a peer's `publicKey` coordinates or `keyUpdatedAt` change on the server (or decryption triggers a forced refresh), stale cached public keys and derived AES keys for that peer are automatically invalidated so subsequent outgoing messages encrypt to the peer's latest key.
- **Historical messages after key change:** Messages encrypted for an older key pair cannot be decrypted on a new device or after clearing IndexedDB (unless the previous key remains in the original browser). Affected messages fail decryption gracefully and display `[Unable to decrypt message]` (or `🔒 Encrypted message` when ciphertext is unavailable) without crashing the UI.
