# Echō Chat

A real-time 1-to-1 and group messaging web application built with React, Express, MongoDB, Socket.io, Cloudinary, and native Web Crypto E2EE.

![React](https://img.shields.io/badge/React-19.3-61DAFB?style=flat-square&logo=react&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.3-000000?style=flat-square&logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose_9.12-47A248?style=flat-square&logo=mongodb&logoColor=white)
![Socket.io](https://img.shields.io/badge/Socket.io-4.8-010101?style=flat-square&logo=socketdotio&logoColor=white)
![Cloudinary](https://img.shields.io/badge/Cloudinary-Media_Storage-3448C5?style=flat-square&logo=cloudinary&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8.3-646CFF?style=flat-square&logo=vite&logoColor=white)

## Live Demo

- **Frontend:** [ADD LIVE LINK HERE]
- **Backend:** [ADD BACKEND LINK HERE]

> **Note:** The backend runs on a free server that sleeps when idle, so the first request can take up to a minute.

### Demo Accounts

| Email | Password |
| :--- | :--- |
| [ADD DEMO EMAIL] | [ADD DEMO PASSWORD] |
| [ADD DEMO EMAIL] | [ADD DEMO PASSWORD] |

## Screenshots

| Login | Register |
| :---: | :---: |
| ![Login screen](docs/screenshots/login.png) | ![Register screen](docs/screenshots/register.png) |

| 1-to-1 Chat | Group Chat |
| :---: | :---: |
| ![1-to-1 chat view](docs/screenshots/chat.png) | ![Group chat view](docs/screenshots/group.png) |

| Group Info & Admin Controls | User Profile |
| :---: | :---: |
| ![Group info modal](docs/screenshots/group-info.png) | ![Profile modal](docs/screenshots/profile.png) |

| Mobile View | |
| :---: | :---: |
| ![Mobile responsive view](docs/screenshots/mobile.png) | |

## Features

### Authentication, Keys and Account Security
- Atomic registration (`POST /api/auth/register`) provisioning user credentials alongside an ECDH `P-256` public JWK and zero-knowledge password-derived encrypted private key backup (`PBKDF2` + `HKDF` + `AES-GCM`).
- Multi-device E2EE key recovery (`GET /api/keys/backup` / `PUT /api/keys/backup`), automatic legacy account migration on login, and an `"Unlock encrypted chats"` gate (`Home.jsx`) when a valid JWT exists without local IndexedDB keys.
- `10–128` character password validation across registration and password changes (`PUT /api/auth/password`), atomic re-wrapping of the encrypted private key backup, and `tokenVersion` rotation that invalidates older JWTs across other devices/sessions.
- View and edit your display name, cropped square profile photo, and 140-character About bio.
- Block or unblock users in 1-to-1 chats and manage your blocked list from your profile (blocking enforces both sending/forwarding and typing/reaction guards in 1-to-1 chats).

### Messaging & E2EE
- Client-side End-to-End Encryption (ECDH `P-256` + HKDF + `AES-GCM`) for 1-to-1 and group text messages (per-message key wrapping via `wrappedKeys`), sidebar previews, quoted `replyTo` targets, and starred message previews. See [E2EE.md](E2EE.md) for full details.
- Forward messages across 1-to-1 and group chats (`ForwardModal`, `forwardMessage`), automatically re-encrypting E2EE text per target conversation while preserving attachments and voice notes (and blocking `decryptionFailed` messages).
- Private starred messages (`starMessage`, `GET /api/messages/starred`, `StarredMessagesModal`) visible only to the user who starred them.
- Live typing indicators and delivery/read status ticks (multi-tab-aware delivery acknowledgement and active-member group read-all calculation).
- Reply to messages with quoted previews and click-to-jump scrolling with highlight.
- Edit sent unencrypted text messages within 15 minutes (encrypted messages cannot be edited on client or server) and soft-delete messages for everyone (with Cloudinary asset cleanup).
- Toggle emoji reactions (quick bar + reaction pills) and browse a searchable, categorized emoji picker with recent history.
- Infinite-scroll pagination (30 messages per page) and in-chat search (`searchDecryptedMessages` + server search).

### Groups
- Create group chats with at least 2 other members (`POST /api/conversations/group`, rate-limited).
- Deterministic colored sender names and 32px sender profile avatars on message runs in group chats.
- Admin controls to rename the group, upload/remove group photo, add/edit/remove a 200-char group description, add/remove members (cleaning up removed members' `pinnedBy`/`mutedBy`/`archivedBy` slots), and promote admins.
- Leave a group (auto-promotes the next member if no admin remains, or cleans up empty groups).
- Per-message **Message Info** modal showing **Read by** and **Delivered to** lists.
- Automatic system messages for group events (create, rename, photo, description, member changes, admin promotion).

### Chat Management
- Search chats (`Ctrl+K` / `Cmd+K`) and filter with **All**, **Unread** (with unread count excluding soft-deleted messages), **Groups**, and **Archived** pills.
- Pin up to 3 chats (`PUT /api/conversations/:id/pin`), mute/unmute (`PUT /api/conversations/:id/mute`), and archive/unarchive (`PUT /api/conversations/:id/archive`; archiving auto-unpins, and unmuted incoming messages unarchive).
- Clear 1-to-1 chat history for yourself (`PUT /api/conversations/:id/clear`) and soft-delete 1-to-1 or group conversations per user (`PUT /api/conversations/:id/delete`) via per-user `clearedBy`/`deletedBy` cutoff timestamps.
- Save unsent message drafts per conversation automatically in the browser.

### Media, Files and Voice Messages
- Record and send **voice messages** (`useVoiceRecorder`, `VoiceRecorderBar`, `VoiceMessage`) with real-time waveform capture/visualization, duration metadata, codec-normalized MIME handling (`audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`), and Cloudinary upload/playback.
- Share images (`jpeg`, `png`, `webp`, `gif`) and documents (`pdf`, `doc/docx`, `xls/xlsx`, `ppt/pptx`, `txt`, `csv`, `zip`) up to 10 MB via Cloudinary.
- Upload preview modal with progress bar and optional caption, drag-and-drop upload, and clipboard image paste directly in the composer.
- Fullscreen image lightbox gallery and a **Shared Media & Files** section inside profile and group info modals.

### Presence, Notifications and Reliability
- Scoped online presence (`onlineUsers`) shared only with users in your conversations, immediate presence sync when new 1-to-1 or group conversations are created, and multi-tab `lastSeen` tracking.
- Unread badge counts per chat and in the browser tab title (excluding muted chats), plus toggleable notification sound and browser desktop notifications when the tab is hidden.
- **Dark**, **Light**, and **System** theme modes, connection status banner, optimistic sends with 8s timeout & duplicate-safe `clientId` retries, and automatic reconnect sync.

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| Frontend | `react` (`^19.3.1`), `react-dom` (`^19.3.1`), `react-router-dom` (`^7.18.6`), `axios` (`^1.21.1`), `lucide-react` (`^1.80.0`), `vite` (`^8.3.6`) |
| Backend | `express` (`^5.3.0`), `cors` (`^2.8.6`), `helmet` (`^8.3.0`), `express-rate-limit` (`^8.7.5`), `dotenv` (`^18.0.10`) |
| Database | MongoDB with `mongoose` (`^9.12.3`) |
| Real-time | `socket.io` (`^4.8.4`) and `socket.io-client` (`^4.8.4`) |
| File Storage | `cloudinary` (`^2.11.0`) and `multer` (`^2.5.0`) |
| Auth | `jsonwebtoken` (`^9.0.3`) and `bcryptjs` (`^3.0.3`) |
| Crypto | Browser Web Crypto API (`ECDH P-256`, `PBKDF2`, `HKDF`, `AES-GCM`) + IndexedDB |
| Deployment | Render (`Backend/server.js` with `CLIENT_URL` CORS and optional static serving of `Frontend/chat-app/dist`) |

## Architecture

```mermaid
flowchart LR
    Client["React + Vite Client (Web Crypto + IndexedDB)"]
    Server["Node.js + Express Server"]
    Mongo["MongoDB (Mongoose)"]
    Cloud["Cloudinary (Media, Docs & Voice)"]

    Client -- "HTTP (REST API)" --> Server
    Client <-- "WebSocket (Socket.io)" --> Server
    Server --> Mongo
    Server --> Cloud
```

### How Messaging Works
1. For text messages in keyed chats, the client encrypts plaintext locally with Web Crypto (`AES-GCM`, plus per-member `wrappedKeys` for groups) before emitting `sendMessage` (or `forwardMessage` for forwarded messages) over Socket.io and displaying an optimistic bubble.
2. The server verifies JWT auth (`tokenVersion` included), membership, 1-to-1 block rules, payload schema (`validateSendMessagePayload`), and `clientId` idempotency, saves the message in MongoDB, and updates `conversation.lastMessage`.
3. The server emits `newMessage` to each other member's private room (`userId`) with a 5-second acknowledgement timeout and returns `{ success: true, message }` to the sender.
4. If at least one open tab for a recipient acknowledges `newMessage`, the server adds that recipient to `deliveredTo` and notifies the sender with `messageDelivered`.
5. When a user opens or views a chat, the client emits `markAsRead`, updating `readBy` in MongoDB and broadcasting `messagesRead` to conversation members.

### Why HTTP and Socket.io
Socket.io carries live events where low latency and server push matter: messages, forwarding, typing indicators, delivery/read ticks, starring, reactions, online presence, last seen, and group updates. HTTP REST handles authentication, key backup/public-key endpoints, user/conversation lists, paginated message history, starred message queries, group administration, and multipart file uploads with standard HTTP middleware and rate limiters.

## Socket.io Events

| Event | Direction | Purpose |
| :--- | :--- | :--- |
| `sendMessage` | Client to server | Send a plaintext or E2EE text/attachment/voice message with optional `replyTo` and `clientId` |
| `forwardMessage` | Client to server | Forward a message across one or more target conversations (per-target encrypted/plaintext payloads) |
| `typing` | Client to server | Notify other members that the user started typing (blocked on 1-to-1 blocks) |
| `stopTyping` | Client to server | Notify other members that the user stopped typing (blocked on 1-to-1 blocks) |
| `markAsRead` | Client to server | Mark unread messages in a conversation as read by the user |
| `editMessage` | Client to server | Edit own non-deleted, non-encrypted text message within 15 minutes |
| `deleteMessage` | Client to server | Soft-delete own message for everyone and clean up Cloudinary attachment |
| `reactToMessage` | Client to server | Add, replace, or remove an emoji reaction on a message (blocked on 1-to-1 blocks) |
| `starMessage` | Client to server | Privately star or unstar a message for the current user |
| `newMessage` | Server to client | Deliver a new message or system event to a member's room |
| `messageDelivered` | Server to client | Notify the sender that a recipient received a message |
| `messagesRead` | Server to client | Notify members that a user read messages in a conversation |
| `messageEdited` | Server to client | Broadcast updated message text to conversation members |
| `messageDeleted` | Server to client | Broadcast deleted message state to conversation members |
| `messageReacted` | Server to client | Broadcast updated reactions array for a message |
| `messageStarred` | Server to client | Confirm private star/unstar state to the user's rooms |
| `typing` | Server to client | Show who is typing in a conversation |
| `stopTyping` | Server to client | Clear the typing indicator for a conversation |
| `onlineUsers` | Server to client | Send scoped list of online user IDs sharing conversations |
| `userLastSeen` | Server to client | Update a peer's `lastSeen` timestamp |
| `userUpdated` | Server to client | Broadcast updated user `name` and `avatar` to related peers |
| `newConversation` | Server to client | Push a newly created or joined group to members |
| `conversationUpdated` | Server to client | Sync sanitized group metadata, members, or admins |
| `removedFromGroup` | Server to client | Notify a user they were removed from a group |

## REST API

### Auth (`/api/auth`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | No | Register a user account with optional atomic `publicKey` + encrypted key backup (`registerLimiter`) |
| `POST` | `/api/auth/login` | No | Log in with derived `authSecret` (or migrate legacy accounts via `legacyPassword`) and receive a JWT (`loginLimiter`) |
| `GET` | `/api/auth/me` | Yes | Return the currently authenticated user |
| `PUT` | `/api/auth/password` | Yes | Change password, atomically update encrypted key backup, rotate `tokenVersion`, and return a fresh JWT (`passwordLimiter`) |

### Keys (`/api/keys`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `PUT` | `/api/keys/backup` | Yes | Save/update the user's password-derived `{ encryptedPrivateKey, keySalt, keyIv }` backup (`keyBackupLimiter`) |
| `GET` | `/api/keys/backup` | Yes | Fetch the authenticated user's encrypted private key backup (`404` if not present) |

### Users (`/api/users`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/users` | Yes | List up to 30 users or filter by `?search=` name/email (`userSearchLimiter`) |
| `PUT` | `/api/users/me` | Yes | Update display name |
| `PUT` | `/api/users/me/avatar` | Yes | Update or remove base64 profile photo |
| `PUT` | `/api/users/me/about` | Yes | Update About bio (falls back to default when empty) |
| `GET` | `/api/users/blocked` | Yes | List users blocked by the current user |
| `POST` | `/api/users/:id/block` | Yes | Block a user in 1-to-1 chats |
| `DELETE` | `/api/users/:id/block` | Yes | Unblock a user |
| `GET` | `/api/users/:userId/public-key` | Yes | Fetch a user's E2EE `publicKey` JWK and `keyUpdatedAt` |
| `PUT` | `/api/users/public-key` | Yes | Upload or update the authenticated user's ECDH `publicKey` JWK (`publicKeyLimiter`) |
| `GET` | `/api/users/:id` | Yes | Fetch a user's profile (self or shared conversation member) |

### Conversations (`/api/conversations`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/conversations/group` | Yes | Create a group chat (min 2 other members, `createGroupLimiter`) |
| `POST` | `/api/conversations` | Yes | Create or retrieve a 1-to-1 conversation by `userId` (syncs initial peer presence) |
| `GET` | `/api/conversations` | Yes | List user conversations with unread counts (excluding `isDeleted`), `isPinned`, `isMuted`, and `isArchived` |
| `GET` | `/api/conversations/:id/public-keys` | Yes | Bulk fetch E2EE public keys for all current members of a conversation (members only) |
| `PUT` | `/api/conversations/:id/pin` | Yes | Pin or unpin a conversation (max 3 pinned chats) |
| `PUT` | `/api/conversations/:id/mute` | Yes | Mute or unmute a conversation |
| `PUT` | `/api/conversations/:id/archive` | Yes | Archive or unarchive a conversation (archiving unpins the chat) |
| `PUT` | `/api/conversations/:id/avatar` | Yes | Change or remove the group photo (admin only) |
| `PUT` | `/api/conversations/:id/description` | Yes | Update or clear the group description (admin only) |
| `PUT` | `/api/conversations/:id/rename` | Yes | Rename the group (admin only) |
| `PUT` | `/api/conversations/:id/members` | Yes | Add members to the group (admin only) |
| `DELETE` | `/api/conversations/:id/members/:userId` | Yes | Remove a member from the group and clean up their `pinnedBy`/`mutedBy`/`archivedBy` flags (admin only) |
| `PUT` | `/api/conversations/:id/admins/:userId` | Yes | Promote a member to group admin (admin only) |
| `PUT` | `/api/conversations/:id/clear` | Yes | Clear 1-to-1 chat message history for the current user only |
| `PUT` | `/api/conversations/:id/delete` | Yes | Soft-delete a 1-to-1 or group chat from the current user's list only |
| `PUT` | `/api/conversations/:id/leave` | Yes | Leave a group chat (auto-promotes next admin or deletes empty group) |

### Messages (`/api/messages`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/messages/starred` | Yes | List messages privately starred by the current user across active conversations |
| `GET` | `/api/messages/:conversationId/search` | Yes | Search unencrypted messages in a chat (`?q=`, min 2 chars, max 50 results) |
| `GET` | `/api/messages/:conversationId/media` | Yes | List shared media (`?kind=image` or `file`, optional `?before=`) |
| `GET` | `/api/messages/:conversationId` | Yes | Fetch up to 30 messages with optional `?before=` pagination cursor |

### Upload (`/api/upload`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/upload` | Yes | Upload a single image, audio voice note, or document (max 10 MB) to Cloudinary (`uploadLimiter`) |

### Health

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | No | Return `{ status: "ok", time }` for uptime and cold-start checks |

## Data Models

### User (`Backend/models/User.js`)

| Field | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `name` | `String`, required, trimmed | Display name |
| `email` | `String`, required, unique, lowercase | Login email |
| `phone` | `String`, required, unique | Contact phone number |
| `password` | `String`, required | Bcrypt-hashed `authSecret` |
| `avatar` | `String`, default `""` | Base64 profile photo data URL |
| `about` | `String`, default `"Hey there! I am using Chat App"`, max 140 | Short profile bio |
| `blockedUsers` | `[ObjectId -> User]` | Users blocked in 1-to-1 chats |
| `publicKey` | `Object`, default `null` | Client ECDH `P-256` public JWK for E2EE |
| `keyUpdatedAt` | `Date`, default `null` | Timestamp of latest public key upload |
| `encryptedPrivateKey` | `String`, default `null` | Base64 AES-GCM wrapped PKCS8 private key backup |
| `keySalt` | `String`, default `null` | Base64 PBKDF2 email-derived salt used for backup wrapping |
| `keyIv` | `String`, default `null` | Base64 12-byte AES-GCM IV for private key backup |
| `tokenVersion` | `Number`, default `0` | Incremented on password change to invalidate older JWTs |
| `lastSeen` | `Date`, default `null` | Timestamp when last socket disconnected |

### Conversation (`Backend/models/Conversation.js`)

| Field | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `isGroup` | `Boolean`, default `false` | Distinguishes 1-to-1 and group chats |
| `name` | `String`, default `""` | Group name |
| `avatar` | `String`, default `""` | Group base64 photo data URL |
| `description` | `String`, default `""`, max 200 | Group description |
| `members` | `[ObjectId -> User]` | Participating user IDs |
| `admins` | `[ObjectId -> User]` | Group admin user IDs |
| `lastMessage` | `ObjectId -> Message` | Most recent message reference |
| `deletedBy` | `[{ user, deletedAt }]` | Per-user soft-deletion timestamp for 1-to-1 and group chats |
| `clearedBy` | `[{ user, clearedAt }]` | Per-user clear-chat timestamp for 1-to-1 chats |
| `pinnedBy` | `[ObjectId -> User]` | Users who pinned this chat (stripped from broadcasts) |
| `mutedBy` | `[ObjectId -> User]` | Users who muted this chat (stripped from broadcasts) |
| `archivedBy` | `[ObjectId -> User]` | Users who archived this chat (stripped from broadcasts) |

### Message (`Backend/models/Message.js`)

| Field | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `conversationId` | `ObjectId -> Conversation`, required | Parent conversation |
| `sender` | `ObjectId -> User`, required | Author of the message |
| `text` | `String`, default `""`, max 4000 | Message body or attachment caption (`""` when encrypted) |
| `ciphertext` | `String`, default `null`, max 24000 | Base64 AES-GCM ciphertext for E2EE text messages |
| `iv` | `String`, default `null`, max 128 | Base64 12-byte AES-GCM initialization vector |
| `isEncrypted` | `Boolean`, default `false` | Marks end-to-end encrypted text messages |
| `wrappedKeys` | `[{ userId, wrappedKey, iv }]` | Per-member wrapped AES message keys for encrypted group messages |
| `attachment` | `{ url, publicId, resourceType, kind, name, size, mimeType, width, height, duration, waveform }` | Optional Cloudinary image, file, or voice note metadata |
| `replyTo` | `ObjectId -> Message` | Referenced message for replies |
| `edited` | `Boolean`, default `false` | Marks edited messages |
| `isDeleted` | `Boolean`, default `false` | Soft-deleted for everyone |
| `forwarded` | `Boolean`, default `false` | Marks messages forwarded from another chat |
| `starredBy` | `[ObjectId -> User]` | Users who privately starred the message |
| `reactions` | `[{ user, emoji }]` | Per-user emoji reactions |
| `isSystem` | `Boolean`, default `false` | Marks group system events |
| `readBy` | `[ObjectId -> User]` | Users who have read the message |
| `deliveredTo` | `[ObjectId -> User]` | Users who have received the message |
| `clientId` | `String`, default `null` | Client ID for duplicate-safe retries |

## Project Structure

```text
CHAT-APP/
├── Backend/                       # Node.js, Express, and Socket.io server
│   ├── config/                    # MongoDB and Cloudinary setup
│   ├── controllers/               # Route handlers for auth, users, keys, chats, messages, uploads
│   ├── middleware/                # JWT auth (tokenVersion check), rateLimiters, Multer upload validation
│   ├── models/                    # Mongoose schemas (User, Conversation, Message)
│   ├── routes/                    # Express REST route definitions (auth, users, keys, conversations, messages, upload)
│   ├── socket/                    # Socket.io auth, presence sync, messaging, forwarding, reactions, starring
│   ├── tests/                     # Backend unit and integration-style tests
│   ├── utils/                     # Avatar checks, visibility cutoffs, key/message validation, presence, regex
│   ├── .env.example               # Backend environment variable template
│   ├── package.json               # Backend dependencies and scripts
│   └── server.js                  # Express + HTTP + Socket.io entry point
├── docs/
│   └── screenshots/               # Application screenshots for README
├── E2EE.md                        # End-to-end encryption, key backup, and group security specification
├── README.md                      # Project documentation
└── Frontend/
    └── chat-app/                  # React + Vite single-page application
        ├── public/                # Static favicon and app logo
        ├── src/
        │   ├── api/               # Axios instance with JWT and 401 handling
        │   ├── assets/            # Wallpapers and notification sound asset
        │   ├── components/        # Sidebar, ChatWindow, VoiceRecorderBar, VoiceMessage, ForwardModal, StarredMessagesModal, etc.
        │   ├── crypto/            # Client-side Web Crypto E2EE (e2ee.js) and password-derived key backup (keyBackup.js)
        │   ├── hooks/             # Copy feedback, server wake-up check, user search, voice recorder
        │   ├── pages/             # Login, Register, and Home chat workspace
        │   ├── styles/            # Shared modal styles
        │   ├── utils/             # Helpers for auth, avatars, chat, files, images, links, themes, drafts, emojis
        │   ├── App.jsx            # Client routes and auth guards
        │   ├── config.js          # API/socket base URL resolver
        │   ├── index.css          # Dark/light theme tokens and global base styles
        │   └── socket.js          # Socket.io client connection helper
        ├── tests/                 # Frontend crypto, helper, and E2EE flow tests
        └── package.json           # Frontend dependencies and scripts
```

## Getting Started

### Requirements
- **Node.js 18 or newer**
- **MongoDB** (local instance or a MongoDB Atlas connection string)
- **Cloudinary account** (free tier works for image, audio, and document uploads)

### Setup

1. **Clone the repository**

   ```bash
   git clone [ADD REPO URL HERE]
   cd CHAT-APP
   ```

2. **Install Backend dependencies and configure environment**

   Windows PowerShell:
   ```powershell
   cd Backend
   npm install
   Copy-Item .env.example .env
   ```

   macOS / Linux:
   ```bash
   cd Backend
   npm install
   cp .env.example .env
   ```

   Edit `Backend/.env` with your MongoDB URI, JWT secret, and Cloudinary credentials.

3. **Install Frontend dependencies**

   ```bash
   cd ../Frontend/chat-app
   npm install
   ```

   No separate `.env` file is required for the frontend; in development `src/config.js` connects to `http://localhost:5000`, and in production builds it uses relative same-origin URLs (`""`).

4. **Run the Backend** (from `Backend`)

   ```bash
   npm run dev
   ```

5. **Run the Frontend** (from `Frontend/chat-app` in a second terminal)

   ```bash
   npm run dev
   ```

   Open `http://localhost:5173` in your browser.

### Environment Variables

#### Backend (`Backend/.env`)

| Variable | Example Placeholder | Purpose |
| :--- | :--- | :--- |
| `PORT` | `5000` | Port the Express and Socket.io server listens on |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/chat-app` | MongoDB connection string |
| `JWT_SECRET` | `replace_with_a_long_random_secret` | Secret key used to sign and verify JWTs |
| `CLIENT_URL` | `http://localhost:5173,http://localhost:5174` | Comma-separated allowed origins for CORS and Socket.io |
| `CLOUDINARY_CLOUD_NAME` | `your_cloud_name` | Cloudinary cloud name for file uploads |
| `CLOUDINARY_API_KEY` | `your_api_key` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | `your_api_secret` | Cloudinary API secret |

#### Frontend (`Frontend/chat-app`)

No custom `VITE_*` environment variables are read by the frontend code. `src/config.js` uses Vite's built-in `import.meta.env.PROD` flag to point development requests to `http://localhost:5000` and production requests to the same origin (`""`).

### Running Tests

Backend tests (from `Backend`):
```bash
npm test
```

Frontend tests, linter, and build (from `Frontend/chat-app`):
```bash
npm test
npm run lint
npm run build
```

## Deployment

- **Backend (Render):**
  - Build command: `npm install` (or build the frontend first and run `npm install` inside `Backend` if serving both from Express; `Backend/server.js` automatically serves `Frontend/chat-app/dist` when present).
  - Start command: `npm start` (`node server.js`).
  - Set `MONGO_URI`, `JWT_SECRET`, `CLIENT_URL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in Render's environment settings.
- **Frontend:** Hosted alongside the Express server via `Frontend/chat-app/dist` or deployed separately at `[ADD FRONTEND HOST HERE]` (with that URL added to `CLIENT_URL`).
- **Cloudinary Setting:** In the Cloudinary dashboard, open **Settings -> Security** and enable **PDF and ZIP files delivery** so uploaded PDFs and ZIP archives can be downloaded.
- **Keep Alive Tip:** Point a free uptime monitor at `GET /api/health` to reduce cold-start sleep delays on free hosting.

## Design Decisions

- **Client-resized Base64 Avatars:** Profile and group avatars are center-cropped to 200×200 JPEG data URLs in the browser (`resizeImage`) and saved in MongoDB, avoiding external storage hops for small icons.
- **Cloudinary for Attachments & Voice Notes:** Chat images, documents, and recorded voice notes up to 10 MB upload via Multer memory storage directly to Cloudinary because free server disks are ephemeral.
- **Per-User Private Socket Rooms:** Each connected user joins a room named after their `userId`, allowing controllers and socket handlers to target members without managing per-chat room joins/leaves across reconnects.
- **Unified Conversation Model:** Both 1-to-1 and group chats share one `Conversation` schema (`isGroup` flag), simplifying conversation listing, pinning, muting, archiving, clearing, and pagination while stripping private per-user flag arrays from shared broadcasts.
- **Per-User `deliveredTo` and `readBy` Arrays:** Storing user ID arrays on each `Message` supports multi-tab delivery acknowledgement, active-member group read-all checks, and per-member delivery/read breakdowns in groups.
- **Idempotent Retries & Per-User Visibility Cutoffs:** Client-generated `clientId` prevents duplicate messages on retries, while `clearedBy` and `deletedBy` store per-user cutoff timestamps so clearing or deleting a chat hides prior history only for that user.

## Security

- JWT verification (`Authorization: Bearer` on REST routes and `socket.handshake.auth.token` on Socket.io) with `tokenVersion` checks that invalidate older JWTs immediately upon password change.
- Zero-knowledge client key derivation (`PBKDF2` + `HKDF`) sends `authSecret` rather than the raw password for backup-enabled accounts and hashes it server-side with `bcryptjs` (`genSalt(10)`).
- HTTP rate limiting via `express-rate-limit` (`Backend/middleware/rateLimiters.js`) on login, registration, password change, upload, user search (`GET /api/users`), public key updates (`PUT /api/users/public-key`), key backup updates (`PUT /api/keys/backup`), and group creation (`POST /api/conversations/group`), plus per-socket event rate limiting.
- Security headers via `helmet` and explicit origin allowlisting via `CLIENT_URL` in CORS and Socket.io.
- Regex character escaping (`escapeRegex`) on user and message search queries.
- Strict MIME type allowlist (with codec normalization), 10 MB upload cap, and Cloudinary URL prefix validation (`https://res.cloudinary.com/<cloud_name>/`) on incoming attachments.
- Membership, sender ownership, `isEncrypted` immutability on edit, 1-to-1 block checks (`sendMessage`, `forwardMessage`, `typing`, `stopTyping`, `reactToMessage`), and group admin authorization checks.

## Known Limitations and Possible Improvements

- Unread counts are aggregated on demand rather than stored in a separate counter cache.
- Text messages in 1-to-1 and group chats are end-to-end encrypted in the browser using native Web Crypto (ECDH `P-256` + HKDF + `AES-GCM`, with per-message key wrapping for groups and password-derived key backup); see [E2EE.md](E2EE.md) for architecture, backup/recovery flows, membership boundaries, and server-visible metadata scope. Encrypted group payload size grows linearly with member count (capped at 200 wrapped keys per message; scaling to much larger groups would require Sender Keys), and uploaded media attachments/voice notes and metadata remain encrypted in transit (HTTPS/WSS) rather than end-to-end encrypted.
- No voice or video calling support.
- Blocking a user restricts 1-to-1 interactions only; both users remain able to interact inside shared groups.

## Author

**[ADD YOUR NAME]**
- GitHub: [ADD GITHUB LINK]
- LinkedIn: [ADD LINKEDIN LINK]
