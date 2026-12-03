# End-to-End Encryption (E2EE) Architecture

Echō Chat implements client-side End-to-End Encryption for **1-to-1 and group text messages** using the native browser Web Crypto API (`window.crypto.subtle`) with zero third-party cryptography dependencies, paired with zero-knowledge password-derived key backup for multi-device recovery.

## 1. Cryptographic Design & Key Derivation

| Component | Mechanism |
| :--- | :--- |
| Identity Key Pair | ECDH over curve `P-256` (`extractable: false` for runtime private keys in IndexedDB; briefly extractable in memory only during initial generation/wrapping and immediately re-imported as non-extractable) |
| Client Private Key Storage | Browser IndexedDB (`chat-app-e2ee` database, `keys` store keyed by `userId`), alongside the local public JWK |
| Password-Derived Backup & Auth (`keyBackup.js`) | Email salt `SHA-256("echochat-v1:" + normalizedEmail)` -> `PBKDF2` (`SHA-256`, `600,000` iterations) -> `HKDF` (`SHA-256`) deriving: (1) `authSecret` (`info: "auth"`) sent as the server password, and (2) non-extractable 256-bit `AES-GCM` `encKey` (`info: "enc"`) used to wrap the PKCS8 private key with a fresh 12-byte random `keyIv` |
| Server Key & Backup Storage | MongoDB `User.publicKey` (EC `P-256` JWK), `User.keyUpdatedAt` (`Date`), `encryptedPrivateKey`, `keySalt`, and `keyIv` |
| Pairwise Secret Derivation | ECDH `deriveBits` (256 bits) -> HKDF (`SHA-256`, info `"chat-app-e2ee-v1"`) -> pairwise `AES-GCM` 256-bit key |
| 1-to-1 Message Encryption | `AES-GCM` with the pairwise key and a fresh 12-byte random IV (`crypto.getRandomValues`), serialized as Base64 `ciphertext` + `iv` |
| Group Message Encryption (Key Wrapping) | Fresh extractable random `AES-GCM` 256-bit message key encrypts the text once (fresh 12-byte IV); the raw 32-byte message key is encrypted per member (including sender) using each pairwise ECDH+HKDF key and a fresh 12-byte IV per `wrappedKeys` entry |

## 2. Key Lifecycle, Backup & Multi-Device Recovery

### Atomic Registration (`registerWithKeys`)
1. Before calling the API, the client derives `{ authSecret, encKey }` from `(password, email)` and generates an ECDH `P-256` identity pair.
2. The private key is wrapped with `encKey` and a fresh 12-byte `keyIv` (`{ encryptedPrivateKey, keySalt, keyIv }`), then immediately re-imported as non-extractable and cleared from extractable references.
3. All user fields plus `password: authSecret`, `publicKey`, `encryptedPrivateKey`, `keySalt`, and `keyIv` are submitted in a single atomic `POST /api/auth/register` request (the backend validates `publicKey` via `validatePublicJwk`, rejects private JWK fields such as `d`, and validates all backup fields together).
4. Once `201 Created` succeeds, the non-extractable private key and public JWK are persisted locally in IndexedDB.

### Login & Multi-Device Recovery (`loginWithKeys` & `ensureUserKeys`)
1. On login, the client derives `{ authSecret, encKey }` from `(password, email)` and sends `password: authSecret` to `POST /api/auth/login` (the raw password is never sent for backup-enabled accounts).
2. `ensureUserKeys(user._id)` inspects IndexedDB and server state:
   - **`existing` / `synced`:** Local non-extractable private key matches `User.publicKey` (or syncs `User.publicKey` if the server still has `null`). No recovery needed.
   - **`needs_backup` (Fresh browser or cleared IndexedDB):** Local private key is missing or mismatched, and `GET /api/keys/backup` returns `{ encryptedPrivateKey, keySalt, keyIv }`. The client silently unwraps the backed-up PKCS8 key with `encKey` into a non-extractable `CryptoKey` and verifies its public coordinates match `serverPublicKey` **without modifying `User.publicKey`**, preserving full decryption of historical messages across devices.
   - **`needs_setup` (Legacy account without keys):** If an older account has no backup yet, login transparently handles pre-backup `401` accounts via `legacyPassword` migration (`POST /api/auth/login`), generates an ECDH `P-256` pair, wraps it with `encKey`, and uploads `PUT /api/users/public-key` + `PUT /api/keys/backup`.

### Session Hydration & `"Unlock encrypted chats"` Gate (`Home.jsx`)
- When a user opens `/home` with an active JWT, `Home.jsx` hydrates `localStorage.user` via `GET /api/auth/me` if missing/corrupted before running `ensureUserKeys(user._id)` (logging out cleanly on `401`).
- If `ensureUserKeys` returns `needs_backup` or `needs_setup` (for example, valid JWT retained after IndexedDB was cleared), `Home.jsx` displays the **"Unlock encrypted chats"** password gate (`unlockSessionWithPassword`) before loading or decrypting messages, plus a fallback **Log out** action.

### Password Change & Key Re-Wrapping (`changePasswordWithKeys`)
1. The client derives old `{ authSecret, encKey }` from the current password and new `{ authSecret, encKey }` from the new password.
2. It fetches the current encrypted backup (`GET /api/keys/backup`), unwraps the identity private key with the old `encKey`, and re-wraps the **same** identity private key using the new `encKey` and a fresh 12-byte `keyIv`.
3. `PUT /api/auth/password` atomically updates `User.password` (`bcrypt(newAuthSecret)`), stores the re-wrapped backup fields without touching `User.publicKey`, increments `User.tokenVersion` (invalidating older JWTs across other tabs/devices on both REST and Socket.io), and returns a fresh JWT + user payload stored by the active session.

## 3. Messaging, Group E2EE & Forwarding Flows

### 1-to-1 Message Send, Relay & Receive Flow
1. **Sending 1-to-1 text:** The sender fetches (or reads from cache) the recipient's public JWK via `GET /api/users/:userId/public-key`, derives the shared `AES-GCM` key, encrypts the UTF-8 plaintext with a fresh 12-byte IV, and emits `{ conversationId, ciphertext, iv, isEncrypted: true }` over Socket.io without plaintext `text`.
2. **Legacy fallback vs. fail-closed:** Only if the recipient has `publicKey: null` does the client fall back to plaintext (`isEncrypted: false`). If the recipient has a `publicKey` and encryption fails, sending fails with `Encryption failed` and never downgrades to plaintext.
3. **Server storage & relay:** Express/Socket.io validates that `isEncrypted: true` payloads contain non-empty `ciphertext` and `iv`, rejects `wrappedKeys` on 1-to-1 chats, forces `text: ""`, and relays `{ ciphertext, iv, isEncrypted: true }` untouched.

### Group Message Send, Relay & Receive Flow
1. **Fetching group member keys:** The sender calls `GET /api/conversations/:id/public-keys` (membership required; non-members and removed members receive `403`), which returns `{ userId, publicKey, keyUpdatedAt }` for every current member and is cached in memory with a 30s TTL.
2. **Sending group text:** The client generates a fresh random `AES-GCM` 256-bit message key, encrypts the UTF-8 text once with a 12-byte IV, and wraps the raw message key once per keyed member (including the sender's own copy) using each member's pairwise ECDH + HKDF key and a unique 12-byte IV.
3. **Validation:** The server calls `validateSendMessagePayload(..., { isGroup: true, memberIds })`, verifying ciphertext/IV/size, requiring at least one `wrappedKeys` entry with unique `userId` values belonging to current `conversation.members` (capped at 200 entries), and forcing `text: ""`.
4. **Receiving & decrypting group text:** The client locates its `userId` entry in `wrappedKeys`, derives the pairwise key with the sender's public key (or its own public key for self-sent copies), unwraps the message key, and decrypts `ciphertext`. On failure, it retries once with `forceRefresh: true` before returning `{ text: "[Unable to decrypt message]", decryptionFailed: true }`.
5. **Group membership boundaries:**
   - **Adding a member:** Newly added members receive wrapped keys on subsequent messages, but **cannot decrypt historical group messages** sent prior to joining because no `wrappedKeys` entry exists for them (`[Unable to decrypt message]`).
   - **Removing a member:** Removed members receive `403` from `GET /api/conversations/:id/public-keys` and are excluded from future `wrappedKeys`, so **removed members cannot decrypt subsequent group messages**. Client conversation key caches are invalidated on `conversationUpdated` and `removedFromGroup`.

### Forwarding E2EE Messages (`buildForwardPayloads` & `forwardMessage`)
1. When forwarding an encrypted message across conversations, the client uses the already-decrypted plaintext in client state and re-encrypts it per selected target conversation (`encryptMessageForPeer` for 1-to-1 targets using that peer's public key, `encryptMessageForGroup` for group targets using current group member keys).
2. Messages with `decryptionFailed: true` are blocked from being forwarded on the client; on the server, `forwardMessage` rejects empty unencrypted payloads when forwarding an `original.isEncrypted` text message and validates each target payload against `targetConvo.isGroup` and `targetConvo.members`.
3. Forwarding attachments/voice notes or legacy unencrypted text messages preserves compatibility across targets while enforcing membership and 1-to-1 block rules per target conversation.

### UI Surfaces
- Encrypted messages decrypt across initial history fetch, cursor pagination, reconnect sync, live `newMessage` delivery, sidebar `lastMessage` previews (including `newConversation`, `conversationUpdated`, `handleOpenGroupInfo`, and `handleMessageUser`), quoted `replyTo` targets, and `StarredMessagesModal` previews.
- In-chat search runs client-side (`searchDecryptedMessages`) over decrypted messages alongside server results.
- Encrypted messages cannot be edited (blocked on both client and server), and bubbles with `decryptionFailed` disable the Copy and Forward actions.

## 4. What Is Encrypted vs. Not Encrypted

### Encrypted End-to-End (Server Sees Ciphertext Only)
- 1-to-1 text message bodies (`ciphertext` + `iv`, with `text: ""` stored on the server)
- Group text message bodies (`ciphertext` + `iv` + per-member `wrappedKeys`, with `text: ""` stored on the server)
- 1-to-1 and group quoted `replyTo` text, sidebar `lastMessage` previews, and starred message text previews (decrypted locally)
- Password-derived encrypted private key backups (`encryptedPrivateKey`, `keySalt`, `keyIv`)

### Not Encrypted End-to-End (Transport-Encrypted via HTTPS/WSS; Visible to Server / Database / Cloudinary)
- **Images, documents, and voice notes:** Uploaded attachments are stored on Cloudinary with attachment metadata (URL, filename, size, MIME type, image dimensions, voice `duration`, and `waveform`) stored in MongoDB.
- **Message & conversation metadata:** `sender`, `conversationId`, timestamps (`createdAt`/`updatedAt`), `readBy`, `deliveredTo`, `reactions`, `starredBy`, `forwarded`, `replyTo` IDs, `wrappedKeys[].userId`, and `User.email`/`name`/`avatar`/`about`.
- **Legacy plaintext messages:** Messages sent before participants provisioned E2EE public keys.
- **System events:** Group lifecycle notices (`isSystem: true`).

## 5. Limitations & Operational Notes

- **Group payload scaling:** Under per-message key wrapping, each encrypted group message carries one `wrappedKeys` entry per keyed member (capped at 200 members/entries per message). Scaling to much larger groups would require a **Sender Keys** ratcheting protocol.
- **Password dependency for backup recovery:** Because the backup wrapping key `encKey` is derived strictly from the user's password and normalized email, there is no server-side plaintext password reset; forgetting the password without an active browser holding IndexedDB keys prevents unwrapping the backed-up private key.
- **Cache invalidation on key rotation:** Peer public keys (`30s` active TTL, `15s` null TTL) and group member key sets (`30s` TTL) are automatically invalidated when `publicKey` coordinates or `keyUpdatedAt` change, on `conversationUpdated`/`removedFromGroup`, or via `forceRefresh: true` retry on decryption failure.
- **Graceful decryption fallback:** Messages encrypted for an unavailable or mismatched key pair fail closed to `[Unable to decrypt message]` (or `🔒 Encrypted message` preview fallback) without crashing the UI.
