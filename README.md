# Echō Chat

A real-time 1-to-1 and group messaging web application built with React, Express, MongoDB, Socket.io, and Cloudinary.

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

### Authentication and Account
- Register and log in with JWT authentication (7-day token expiry) and client/server validation.
- View and edit your display name, cropped square profile photo, and 140-character About bio.
- Change your password with rate-limit protection and show/hide password toggles.
- Block or unblock users in 1-to-1 chats and manage your blocked list from your profile.

### Messaging
- Real-time 1-to-1 and group messaging with consecutive bubble grouping.
- Live typing indicators and delivery/read status ticks (clock while sending, single tick, double tick, colored read tick).
- Reply to messages with quoted previews and click-to-jump scrolling with highlight.
- Edit sent text messages within 15 minutes and delete messages for everyone.
- Toggle emoji reactions (quick bar + reaction pills) and browse a searchable, categorized emoji picker with recent history.
- Infinite-scroll pagination (30 messages per page) and in-chat message search with highlighted matches and prev/next navigation.
- Copy message text or captions with one click and open detected `http`/`https`/`www.` links safely.

### Groups
- Create group chats with at least 2 other members.
- Deterministic colored sender names and 32px sender profile avatars on message runs in group chats.
- Admin controls to rename the group, upload/remove group photo, add/edit/remove a 200-char group description, add/remove members, and promote admins.
- Leave a group (auto-promotes the next member if no admin remains, or cleans up empty groups).
- Per-message **Message Info** modal showing **Read by** and **Delivered to** lists.
- Automatic system messages for group events (create, rename, photo, description, member changes, admin promotion).

### Chat Management
- Search chats (`Ctrl+K` / `Cmd+K`) and filter with **All**, **Unread** (with unread count), and **Groups** pills.
- Pin up to 3 chats to the top and mute/unmute notifications per chat.
- Soft-delete 1-to-1 chats for yourself only using per-user `deletedBy` timestamps.
- Save unsent message drafts per conversation automatically in the browser.

### Media and Files
- Share images (`jpeg`, `png`, `webp`, `gif`) and documents (`pdf`, `doc/docx`, `xls/xlsx`, `ppt/pptx`, `txt`, `csv`, `zip`) up to 10 MB via Cloudinary.
- Upload preview modal with progress bar and optional caption.
- Drag-and-drop file upload and clipboard image paste directly in the composer.
- Fullscreen image lightbox gallery and a **Shared Media & Files** section inside profile and group info modals.

### Presence and Notifications
- Scoped online presence shared only with users in your conversations, plus live `lastSeen` timestamps.
- Unread badge counts per chat and in the browser tab title (excluding muted chats).
- Toggleable notification sound and browser desktop notifications when the tab is hidden.

### UI and Reliability
- **Dark**, **Light**, and **System** theme modes.
- Top connection banner (`Connecting...`, `Reconnecting...`, `Connected`) and server wake-up notice on auth screens.
- Optimistic sending with an 8-second timeout, `Retry` / `Delete` actions on failed sends, and duplicate-safe `clientId` retries.
- Automatic conversation, message, and block-list sync when Socket.io reconnects.
- Rate limiting on auth, uploads, password changes, and socket events.

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| Frontend | `react` (`^19.3.1`), `react-dom` (`^19.3.1`), `react-router-dom` (`^7.18.6`), `axios` (`^1.21.1`), `lucide-react` (`^1.80.0`), `vite` (`^8.3.6`) |
| Backend | `express` (`^5.3.0`), `cors` (`^2.8.6`), `helmet` (`^8.3.0`), `express-rate-limit` (`^8.7.5`), `dotenv` (`^18.0.10`) |
| Database | MongoDB with `mongoose` (`^9.12.3`) |
| Real-time | `socket.io` (`^4.8.4`) and `socket.io-client` (`^4.8.4`) |
| File Storage | `cloudinary` (`^2.11.0`) and `multer` (`^2.5.0`) |
| Auth | `jsonwebtoken` (`^9.0.3`) and `bcryptjs` (`^3.0.3`) |
| Deployment | Render (`Backend/server.js` with `CLIENT_URL` CORS and optional static serving of `Frontend/chat-app/dist`) |

## Architecture

```mermaid
flowchart LR
    Client["React + Vite Client"]
    Server["Node.js + Express Server"]
    Mongo["MongoDB (Mongoose)"]
    Cloud["Cloudinary (Media & Files)"]

    Client -- "HTTP (REST API)" --> Server
    Client <-- "WebSocket (Socket.io)" --> Server
    Server --> Mongo
    Server --> Cloud
```

### How Messaging Works
1. The client emits `sendMessage` over Socket.io with `{ conversationId, text, replyTo, attachment, clientId }` and shows an optimistic pending bubble.
2. The server verifies JWT auth, membership, 1-to-1 block status, and `clientId` idempotency, then saves the message in MongoDB and updates `conversation.lastMessage`.
3. The server emits `newMessage` to each other member's private Socket.io room (`userId`) and returns `{ success: true, message }` in the sender's acknowledgement callback.
4. When a recipient's socket acknowledges `newMessage`, the server adds them to `deliveredTo` and emits `messageDelivered` to the sender.
5. When a user opens or views a chat, the client emits `markAsRead`, updating `readBy` in MongoDB and notifying other members with `messagesRead`.

### Why HTTP and Socket.io
Socket.io carries live events where low latency and server push matter: messages, typing indicators, delivery/read ticks, online presence, last seen, and group updates. HTTP REST handles initial data loading and state changes that need standard request/response semantics: login, registration, user/conversation lists, paginated message history, group administration, and multipart file uploads. Separating them keeps real-time traffic lightweight while leveraging standard HTTP middleware, rate limiters, and file streaming.

## Socket.io Events

| Event | Direction | Purpose |
| :--- | :--- | :--- |
| `sendMessage` | Client to server | Send a text or attachment message with optional `replyTo` and `clientId` |
| `typing` | Client to server | Notify other members that the user started typing |
| `stopTyping` | Client to server | Notify other members that the user stopped typing |
| `markAsRead` | Client to server | Mark unread messages in a conversation as read by the user |
| `editMessage` | Client to server | Edit own non-deleted text message within 15 minutes |
| `deleteMessage` | Client to server | Soft-delete own message for everyone and clean up Cloudinary file |
| `reactToMessage` | Client to server | Add, replace, or remove an emoji reaction on a message |
| `newMessage` | Server to client | Deliver a new message or system event to a member's room |
| `messageDelivered` | Server to client | Notify the sender that a recipient received a message |
| `messagesRead` | Server to client | Notify members that a user read messages in a conversation |
| `messageEdited` | Server to client | Broadcast updated message text to conversation members |
| `messageDeleted` | Server to client | Broadcast deleted message state to conversation members |
| `messageReacted` | Server to client | Broadcast updated reactions array for a message |
| `typing` | Server to client | Show who is typing in a conversation |
| `stopTyping` | Server to client | Clear the typing indicator for a conversation |
| `onlineUsers` | Server to client | Send scoped list of online user IDs sharing conversations |
| `userLastSeen` | Server to client | Update a peer's `lastSeen` timestamp when their last tab disconnects |
| `userUpdated` | Server to client | Broadcast updated user `name` and `avatar` to related peers |
| `newConversation` | Server to client | Push a newly created group to added members |
| `conversationUpdated` | Server to client | Sync group name, photo, description, members, or admins |
| `removedFromGroup` | Server to client | Notify a user they were removed from a group |

## REST API

### Auth (`/api/auth`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | No | Register a new user account (rate-limited) |
| `POST` | `/api/auth/login` | No | Log in with email and password and receive a JWT (rate-limited) |
| `GET` | `/api/auth/me` | Yes | Return the currently authenticated user |
| `PUT` | `/api/auth/password` | Yes | Change the logged-in user's password (rate-limited) |

### Users (`/api/users`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/users` | Yes | List up to 30 users or filter by `?search=` name/email |
| `PUT` | `/api/users/me` | Yes | Update display name |
| `PUT` | `/api/users/me/avatar` | Yes | Update or remove base64 profile photo |
| `PUT` | `/api/users/me/about` | Yes | Update About bio (falls back to default when empty) |
| `GET` | `/api/users/blocked` | Yes | List users blocked by the current user |
| `POST` | `/api/users/:id/block` | Yes | Block a user in 1-to-1 chats |
| `DELETE` | `/api/users/:id/block` | Yes | Unblock a user |
| `GET` | `/api/users/:id` | Yes | Fetch a user's profile (self or shared conversation member) |

### Conversations (`/api/conversations`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/conversations/group` | Yes | Create a group chat (requires at least 2 other members) |
| `POST` | `/api/conversations` | Yes | Create or retrieve a 1-to-1 conversation by `userId` |
| `GET` | `/api/conversations` | Yes | List user conversations with unread counts, `isPinned`, and `isMuted` |
| `PUT` | `/api/conversations/:id/pin` | Yes | Pin or unpin a conversation (max 3 pinned chats) |
| `PUT` | `/api/conversations/:id/mute` | Yes | Mute or unmute a conversation |
| `PUT` | `/api/conversations/:id/avatar` | Yes | Change or remove the group photo (admin only) |
| `PUT` | `/api/conversations/:id/description` | Yes | Update or clear the group description (admin only) |
| `PUT` | `/api/conversations/:id/rename` | Yes | Rename the group (admin only) |
| `PUT` | `/api/conversations/:id/members` | Yes | Add members to the group (admin only) |
| `DELETE` | `/api/conversations/:id/members/:userId` | Yes | Remove a member from the group (admin only) |
| `PUT` | `/api/conversations/:id/admins/:userId` | Yes | Promote a member to group admin (admin only) |
| `PUT` | `/api/conversations/:id/leave` | Yes | Leave a group chat |
| `DELETE` | `/api/conversations/:id` | Yes | Soft-delete a 1-to-1 chat for the current user only |

### Messages (`/api/messages`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/messages/:conversationId` | Yes | Fetch up to 30 messages with optional `?before=` pagination cursor |
| `GET` | `/api/messages/:conversationId/search` | Yes | Search messages in a chat (`?q=`, min 2 chars, max 50 results) |
| `GET` | `/api/messages/:conversationId/media` | Yes | List shared media (`?kind=image` or `file`, optional `?before=`) |

### Upload (`/api/upload`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/upload` | Yes | Upload a single image or document (max 10 MB) to Cloudinary (rate-limited) |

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
| `password` | `String`, required | Bcrypt-hashed password |
| `avatar` | `String`, default `""` | Base64 profile photo data URL |
| `about` | `String`, default `"Hey there! I am using Chat App"`, max 140 | Short profile bio |
| `blockedUsers` | `[ObjectId -> User]` | Users blocked in 1-to-1 chats |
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
| `deletedBy` | `[{ user, deletedAt }]` | Per-user soft-deletion timestamp for 1-to-1 chats |
| `pinnedBy` | `[ObjectId -> User]` | Users who pinned this chat |
| `mutedBy` | `[ObjectId -> User]` | Users who muted this chat |

### Message (`Backend/models/Message.js`)

| Field | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `conversationId` | `ObjectId -> Conversation`, required | Parent conversation |
| `sender` | `ObjectId -> User`, required | Author of the message |
| `text` | `String`, default `""`, max 4000 | Message body or attachment caption |
| `attachment` | `{ url, publicId, resourceType, kind, name, size, mimeType, width, height }` | Optional Cloudinary image or file metadata |
| `replyTo` | `ObjectId -> Message` | Referenced message for replies |
| `edited` | `Boolean`, default `false` | Marks edited messages |
| `isDeleted` | `Boolean`, default `false` | Soft-deleted for everyone |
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
│   ├── controllers/               # Route handlers for auth, users, chats, messages, uploads
│   ├── middleware/                # JWT auth, rate limiters, and Multer file validation
│   ├── models/                    # Mongoose schemas (User, Conversation, Message)
│   ├── routes/                    # Express REST route definitions
│   ├── socket/                    # Socket.io auth, presence, and messaging handlers
│   ├── tests/                     # Backend unit tests
│   ├── utils/                     # Avatar checks, presence scoping, regex escaping
│   ├── .env.example               # Backend environment variable template
│   ├── package.json               # Backend dependencies and scripts
│   └── server.js                  # Express + HTTP + Socket.io entry point
├── docs/
│   └── screenshots/               # Application screenshots for README
└── Frontend/
    └── chat-app/                  # React + Vite single-page application
        ├── public/                # Static favicon and app logo
        ├── src/
        │   ├── api/               # Axios instance with JWT and 401 handling
        │   ├── assets/            # Notification sound asset
        │   ├── components/        # Sidebar, ChatWindow, Avatar, and modals
        │   ├── hooks/             # Copy feedback, server wake-up check, user search
        │   ├── pages/             # Login, Register, and Home chat workspace
        │   ├── styles/            # Shared modal styles
        │   ├── utils/             # Helpers for chat, files, images, links, themes, drafts
        │   ├── App.jsx            # Client routes and auth guards
        │   ├── config.js          # API/socket base URL resolver
        │   ├── index.css          # Dark/light theme tokens and global base styles
        │   └── socket.js          # Socket.io client connection helper
        ├── tests/                 # Frontend helper unit tests
        └── package.json           # Frontend dependencies and scripts
```

## Getting Started

### Requirements
- **Node.js 18 or newer**
- **MongoDB** (local instance or a MongoDB Atlas connection string)
- **Cloudinary account** (free tier works for image and document uploads)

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

Backend unit tests (from `Backend`):
```bash
npm test
```

Frontend unit tests and linter (from `Frontend/chat-app`):
```bash
npm test
npm run lint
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
- **Cloudinary for Attachments:** Chat images and documents up to 10 MB upload via Multer memory storage directly to Cloudinary because free server disks are ephemeral.
- **Per-User Private Socket Rooms:** Each connected user joins a room named after their `userId`, allowing controllers and socket handlers to target members without managing per-chat room joins/leaves across reconnects.
- **Unified Conversation Model:** Both 1-to-1 and group chats share one `Conversation` schema (`isGroup` flag), simplifying conversation listing, pinning, muting, and pagination.
- **Per-User `deliveredTo` and `readBy` Arrays:** Storing user ID arrays on each `Message` supports accurate tick states and per-member delivery/read breakdowns in groups.
- **Idempotent Retries & Soft Delete:** Client-generated `clientId` prevents duplicate messages when retrying failed sends, while `deletedBy` stores a per-user `deletedAt` timestamp so deleting a 1-to-1 chat hides prior history only for that user.

## Security

- JWT verification (`Authorization: Bearer` header on REST routes and `socket.handshake.auth.token` on Socket.io connections).
- Passwords hashed with `bcryptjs` (`genSalt(10)`).
- HTTP rate limiting via `express-rate-limit` on login, registration, file uploads, and password changes, plus per-socket event rate limiting.
- Security headers via `helmet` and explicit origin allowlisting via `CLIENT_URL` in CORS and Socket.io.
- Regex character escaping (`escapeRegex`) on user and message search queries.
- Strict MIME type allowlist, 10 MB upload cap, and Cloudinary URL prefix validation (`https://res.cloudinary.com/<cloud_name>/`) on incoming attachments.
- Membership, sender ownership, and group admin authorization checks on message and conversation actions.

## Known Limitations and Possible Improvements

- Changing your password does not invalidate existing JWT tokens already issued on other devices.
- Unread counts are aggregated on demand rather than stored in a separate counter cache.
- Messages in 1-to-1 text chats are end-to-end encrypted in the browser (ECDH P-256 + HKDF + AES-GCM); see [E2EE.md](E2EE.md) for architecture, encrypted vs. server-visible scope, and multi-device limitations. Group chats and uploaded media attachments are encrypted in transit (HTTPS/WSS) rather than end-to-end encrypted.
- No voice or video calling support.
- No message forwarding across conversations.
- Blocking a user restricts 1-to-1 messaging only; both users remain able to interact inside shared groups.

## Author

**[ADD YOUR NAME]**
- GitHub: [ADD GITHUB LINK]
- LinkedIn: [ADD LINKEDIN LINK]
