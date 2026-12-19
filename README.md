# Campus Study Room

A real-time collaborative learning platform built with **Node.js**, **Socket.IO**, **React 19**, and **Neon PostgreSQL**. Students sign in to private, invite-based study rooms with instant messaging, doubt resolution, shared synchronized Pomodoro sessions, study resource libraries, server-scored live quizzes, collaborative task tracking, and database-driven personal analytics.

---

## Key Features

### 1. Real-Time Messaging & Presence
- **Socket.IO WebSocket Communication:** Instant message delivery (`message:new`), real-time typing indicators (`typing:start` / `typing:stop`), online/offline member presence, unread message counters (`room_members.last_read_message_id`), delivery acknowledgements, and `clientMsgId` idempotent deduplication.
- **Reconnect Sync & Pagination:** Catch-up synchronization (`room:sync`) after disconnects and cursor-based pagination (`before` / `after` / `limit`) for lazy-loading history.
- **Rich Classroom Messaging:** Threaded replies with scroll-to-replied jump, inline message edit/delete, emoji reactions, owner/moderator message pinning, personal bookmarks (`Saved messages`), `@username` mention autocomplete + in-app notifications (respecting `all` / `mentions` / `mute` room preferences), date separators, full-text room search (PostgreSQL GIN index), fenced code blocks rendered via `highlight.js` AST (no `dangerouslySetInnerHTML`), drag-and-drop image & document sharing (PNG, JPEG, GIF, WebP, PDF, TXT, MD, DOCX, PPTX, XLSX), image lightbox, and PDF viewer.

### 2. Collaborative Study Suite
- **Shared Pomodoro Timer:** Server-authoritative timestamps prevent timer drift and synchronize countdowns (`25m` focus, `5m` short break, `15m` long break, or custom duration) across all participants joining at any time. Tracks idempotent `study_sessions` and optional Web Audio completion chimes.
- **Doubt Resolution System:** Mark questions as doubts (`unanswered` -> `discussing` -> `solved`), post threaded solutions, upvote helpful answers, filter/search solved doubts, and enforce accepted-answer permissions strictly to the question author or room moderators/owner.
- **Study Resource Library:** Share notes, previous-year question papers (PYQs), assignments, educational links, YouTube links, files, and code snippets with category filtering, search, and bookmarking.
- **Live Quizzes:** Timed multiple-choice quizzes where correct answers and explanations stay hidden on the server until submission (`POST /quizzes/submit`), with server-side timing validation, leaderboard rankings, attempt history, and explanation review.
- **Collaborative Task Management:** Assign tasks to room members, track `pending` / `in_progress` / `completed` status, set priorities and due timestamps, view progress percentages, and filter overdue/personal deadlines.

### 3. Personal Dashboard, Profile & Room Administration
- **Database-Driven Dashboard:** Real PostgreSQL aggregations for today's & weekly focus minutes, configurable daily goal (`PATCH /profile`), study streak days, completed Pomodoros, doubts solved, average/best quiz scores, resources shared, pending tasks, 7-day study bar chart, recent quiz trend, upcoming deadlines, and activity feed.
- **Student Profile & Settings:** Display name, bio, college, branch, semester, uploaded avatar image, light/dark theme toggle, and secure password change.
- **Room RBAC & Administration:** Owner and moderator permissions for editing room metadata/icons, promoting/demoting moderators, removing members, regenerating invite links, configuring per-room notification preferences, leaving rooms, and owner-only room deletion.

---

## Technology Stack

- **Frontend:** React 19 (`src/client.jsx` + modular components in `src/components/`), bundled with `esbuild` (`public/client.js`), CSS3 design tokens (`public/style.css`) with Light/Dark themes, `lucide-react`, `motion`, `highlight.js`, `socket.io-client`.
- **Backend:** Node.js (`>=24.0.0`) native `http` server (`index.js`) + modular domain services (`lib/`) + `socket.io`.
- **Database:** PostgreSQL / Neon Database (`pg` connection pool with `idleTimeoutMillis: 15000`, `keepAlive: true`, and pool error handling).
- **Security:** `crypto.scrypt` async password hashing + `crypto.timingSafeEqual`, SHA-256 hashed `HttpOnly` cookie sessions (`csr_session`), double-submit CSRF tokens (`csr_csrf` cookie + `X-CSRF-Token` header), magic-byte file verification, sliding-window rate limiting, Content-Security-Policy headers, parameterized SQL queries, and room-level authorization on all routes and attachment downloads.

---

## Architecture Overview

```
Browser (React 19 + Socket.IO Client)
   │
   ├── HTTP/REST (JSON + CSRF cookie/header + HttpOnly session cookie)
   └── WebSocket / Socket.IO (authenticated in io.use(), room-scoped channels)
           │
           ▼
Node.js Server (index.js)
   ├── lib/backend.js      -> REST router, RBAC checks, upload streaming
   ├── lib/realtime.js     -> Socket.IO channels (room:<slug>, user:<id>), presence, typing
   ├── lib/security.js     -> scrypt, timingSafeEqual, CSRF, rate limiter, magic-byte validation
   ├── lib/auth.js         -> Signup, login, logout, session verification
   ├── lib/rooms.js        -> Room CRUD, invite codes, roles, preferences
   ├── lib/messages.js     -> Cursor pagination, GIN search, reactions, pins, bookmarks, mentions
   ├── lib/pomodoro.js     -> Server-authoritative timer state + study_sessions logging
   ├── lib/doubts.js       -> Question lifecycle, threaded answers, upvotes, accepted answers
   ├── lib/resources.js    -> Categorized links, code snippets, file resources, bookmarks
   ├── lib/quizzes.js      -> Quiz creation, server-scored submissions, leaderboards
   ├── lib/tasks.js        -> Assignments, statuses, priorities, deadlines
   ├── lib/dashboard.js    -> SQL aggregations, streak calculation, 7-day charts
   └── lib/profile.js      -> Profile, avatar upload, password update, notifications
           │
           ▼
Neon PostgreSQL (pg.Pool)
```

### Why Persistent Node.js + Socket.IO Instead of Serverless Functions?
Serverless platforms (such as standard Vercel Serverless Functions) terminate HTTP invocations quickly and do not support long-lived stateful WebSocket connections or in-memory room presence maps. Moving the runtime to a persistent Node.js server (Render, Railway, Fly.io, or a VPS) paired with Neon Postgres enables low-latency bidirectional Socket.IO rooms, live typing/presence states, and instant Pomodoro/chat broadcasts without third-party polling workarounds.

---

## Database Schema

Tables are created and migrated backward-compatibly on startup in `ensureDb()` ([lib/db.js](lib/db.js)):

| Table | Purpose | Key Indexes / Constraints |
|---|---|---|
| `schema_migrations` | Tracks applied migration milestones | `PRIMARY KEY (id)` |
| `users` | Accounts, profile metadata, theme, daily goal | `UNIQUE (email)` |
| `sessions` | Hashed session tokens with 30-day TTL | `sessions_user_idx`, `sessions_expires_idx` |
| `rooms` | Study rooms, owner, invite code, icon, description | `UNIQUE (invite_code)` partial index |
| `room_members` | Membership, role (`owner`/`moderator`/`member`), read cursor, notify pref | `PRIMARY KEY (room_slug, user_id)`, `room_members_user_idx` |
| `messages` | Chat messages, replies, edits/soft-deletes, pins, attachments, doubt flags | `messages_room_id_idx`, `messages_dedup_idx`, GIN `messages_body_search_idx`, `messages_pinned_idx`, `messages_doubts_idx` |
| `message_reactions` | Emoji reactions per user and message | `PRIMARY KEY (message_id, user_id, emoji)` |
| `message_bookmarks` | Saved messages per student | `PRIMARY KEY (user_id, message_id)` |
| `notifications` | Mention & activity notifications | `notifications_user_idx` |
| `pomodoro_rooms` | Server-authoritative shared timer state per room | `PRIMARY KEY (room_slug)` |
| `study_sessions` | Completed focus sessions for analytics & streaks | `study_sessions_user_idx`, `study_sessions_room_idx` |
| `doubt_answers` | Threaded answers for doubt questions | `doubt_answers_q_idx` |
| `doubt_upvotes` | Upvotes per answer and student | `PRIMARY KEY (answer_id, user_id)` |
| `room_resources` | Links, files, and code snippets per room | `room_resources_room_idx` |
| `resource_bookmarks` | Saved study resources | `PRIMARY KEY (user_id, resource_id)` |
| `quizzes` / `quiz_questions` / `quiz_starts` / `quiz_attempts` | Quiz definitions, per-question data, start timestamps, and scored attempts | `quizzes_room_idx`, `quiz_attempts_quiz_idx` |
| `room_tasks` | Collaborative tasks, assignees, priorities, deadlines | `room_tasks_room_idx`, `room_tasks_assignee_idx` |
| `uploads` | Binary files/images/avatars scoped by `room_slug` | `uploads_room_idx` |
| `presence` | Legacy/fallback presence table retained for compatibility | `PRIMARY KEY (room, client_id)` |

---

## Installation & Local Setup

### Prerequisites
- **Node.js** `>=24.0.0`
- **PostgreSQL** database (such as **Neon Postgres**)

### Steps
1. Clone the repository and switch into the project directory:
   ```sh
   git clone <repo-url>
   cd campus-study-room
   ```
2. Install dependencies:
   ```sh
   npm install
   ```
3. Copy `.env.example` to `.env.local` and configure your Neon `DATABASE_URL`:
   ```sh
   cp .env.example .env.local
   ```
4. Build the frontend bundle and syntax-check all modules:
   ```sh
   npm run build
   ```
5. Start the server:
   ```sh
   npm start
   ```
   For development with automatic server restarts:
   ```sh
   npm run dev
   ```
6. Open `http://127.0.0.1:3000` in your browser.

---

## Environment Variables

See [.env.example](.env.example):

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | PostgreSQL / Neon pooled connection string |
| `DATABASE_URL_UNPOOLED` | No | — | Optional direct Postgres connection string |
| `HOST` | No | `0.0.0.0` | Interface address the HTTP server binds to |
| `PORT` | No | `3000` | Port the HTTP + Socket.IO server listens on |
| `NODE_ENV` | No | `development` | Set to `production` behind HTTPS to mark session/CSRF cookies `Secure` |

Never commit `.env` or `.env.local` to Git.

---

## API & Real-Time Events Reference

All authenticated state-changing requests (`POST`, `PATCH`, `DELETE`) require a valid `csr_session` cookie and matching `csr_csrf` cookie + `X-CSRF-Token` header.

### HTTP Endpoints
| Domain | Endpoints |
|---|---|
| **Health** | `GET /health` |
| **Auth** | `GET /auth/me`, `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout` |
| **Dashboard & Profile** | `GET /dashboard`, `PATCH /profile`, `POST /profile/avatar`, `POST /profile/password`, `GET /notifications`, `POST /notifications/read`, `GET /bookmarks` |
| **Rooms & RBAC** | `GET /rooms`, `POST /rooms`, `DELETE /rooms?room=<slug>`, `POST /rooms/join`, `GET /rooms/members?room=<slug>`, `POST /rooms/read?room=<slug>`, `PATCH /rooms/settings?room=<slug>`, `PATCH /rooms/members/role?room=<slug>`, `POST /rooms/members/remove?room=<slug>`, `POST /rooms/invite/regenerate?room=<slug>`, `PATCH /rooms/preferences?room=<slug>` |
| **Messaging** | `GET /messages?room=<slug>&before=&after=&limit=`, `POST /messages?room=<slug>`, `PATCH /messages?room=<slug>&id=`, `DELETE /messages?room=<slug>&id=`, `GET /messages/pinned?room=<slug>`, `POST /messages/pin?room=<slug>&id=`, `POST /messages/react?room=<slug>&id=`, `POST /messages/bookmark?room=<slug>&id=`, `GET /messages/search?room=<slug>&q=` |
| **Uploads** | `GET /uploads/<uuid>.<ext>` (enforces room membership or `__avatar__` auth check) |
| **Pomodoro** | `GET /pomodoro?room=<slug>`, `POST /pomodoro?room=<slug>` |
| **Doubts** | `GET /doubts?room=<slug>&status=&q=`, `POST /doubts?room=<slug>`, `POST /doubts/convert?room=<slug>&id=`, `POST /doubts/answer?room=<slug>&id=`, `POST /doubts/upvote?room=<slug>&answerId=`, `POST /doubts/accept?room=<slug>&id=` |
| **Resources** | `GET /resources?room=<slug>&category=&q=&bookmarked=`, `POST /resources?room=<slug>`, `POST /resources/bookmark?room=<slug>&id=`, `DELETE /resources?room=<slug>&id=` |
| **Quizzes** | `GET /quizzes?room=<slug>`, `POST /quizzes?room=<slug>`, `GET /quizzes/play?room=<slug>&id=&start=1`, `POST /quizzes/submit?room=<slug>&id=`, `GET /quizzes/results?room=<slug>&id=`, `PATCH /quizzes/status?room=<slug>&id=`, `DELETE /quizzes?room=<slug>&id=` |
| **Tasks** | `GET /tasks?room=<slug>&status=&mine=&q=`, `POST /tasks?room=<slug>`, `PATCH /tasks?room=<slug>&id=`, `DELETE /tasks?room=<slug>&id=` |

### Socket.IO Events
- **Client -> Server:** `room:sync`, `room:read`, `message:send`, `message:edit`, `message:delete`, `message:react`, `message:pin`, `pomodoro:action`, `typing:start`, `typing:stop`
- **Server -> Client:** `presence:update`, `typing:update`, `message:new`, `message:updated`, `message:deleted`, `message:reactions`, `message:pinned`, `pomodoro:state`, `pomodoro:completed`, `notification:mention`, `doubt:*`, `resource:*`, `quiz:*`, `task:*`, `room:updated`, `room:removed`, `room:deleted`

---

## Deployment Instructions (Persistent Node.js Host)

Deploy to a WebSocket-capable Node.js host (**Render**, **Railway**, or **Fly.io**):
1. Connect the repository and set:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
2. Configure environment variables:
   - `DATABASE_URL`: Your Neon pooled Postgres connection string
   - `NODE_ENV`: `production`
3. Ensure sticky sessions / single-instance scaling initially (or add Redis Socket.IO adapter if scaling horizontally beyond one dyno/instance).

---

## Testing Instructions

Run all sequential integration test suites (Phases 1–5 covering auth, security, Socket.IO real-time sync, messaging, Pomodoro, doubts, resources, server-scored quizzes, tasks, dashboard, profile, notifications, and RBAC):

```sh
npm test
```

> Tests execute sequentially (`--test-concurrency=1`) against the configured PostgreSQL database and automatically clean up test users/rooms created during each suite.

---

## Interview & Viva Decision Notes

1. **Why replace HTTP polling with Socket.IO + cursor pagination?**
   Continuous 2-second polling wastes bandwidth and hits the database even when a room is silent. Socket.IO keeps one authenticated WebSocket connection per user and pushes updates only when events happen, while cursor pagination (`id < before ORDER BY id DESC LIMIT 40`) loads chat history in constant-sized chunks regardless of message count.
2. **Why store server timestamps (`started_at`, `serverNow`) for the Pomodoro timer instead of ticking on the server?**
   Sending a tick event every second would spam WebSockets. Instead, the server broadcasts `{ status, mode, durationSec, startedAt, pausedRemainingSec, serverNow }` once on start/pause/reset; every client adjusts for clock skew (`serverNow - Date.now()`) and animates locally. Late joiners see the exact remaining seconds with zero drift.
3. **Why hide quiz `correct_index` and `explanation` until submission?**
   In a real online exam/quiz, sending answers to the browser lets any student open DevTools -> Network and read them. `GET /quizzes/play` omits `correct_index` and `explanation`; `POST /quizzes/submit` calculates the score from the database on the server and returns explanations only after submission.
4. **How is XSS prevented in code blocks and file links?**
   React escapes text automatically, `highlight.js` output is walked as an AST into safe React `<span>` elements ([src/components/MessageContent.jsx](src/components/MessageContent.jsx)) rather than using `dangerouslySetInnerHTML`, uploaded files are verified by magic bytes on the server, and external resource URLs allow only `http:` / `https:`.
5. **How does Double-Submit CSRF work alongside `HttpOnly` sessions?**
   Because `SameSite=Lax` cookies still travel on certain requests, every mutating request requires the client JS to echo the `csr_csrf` cookie value inside an `X-CSRF-Token` header. A malicious third-party site cannot read cookies across origins and therefore cannot forge the matching header.

---

## Future Improvements

- **External Object Storage:** Offload binary attachments/avatars from Postgres `BYTEA` (`uploads` table) to **S3 / Cloudflare R2 / Neon Object Storage** with signed short-lived URLs to keep database backups small.
- **Horizontal Scaling with Redis:** Add `@socket.io/redis-adapter` and Redis-backed rate limiting only when traffic outgrows a single Node.js instance.
- **Push Notifications & Email Verification:** Add Web Push (VAPID) notifications for task deadlines and SMTP email verification / password reset tokens.
