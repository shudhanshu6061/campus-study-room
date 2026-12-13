# Campus Study Room

A private, account-based study room chat app built with Node.js built-in HTTP, Neon Postgres, and a responsive web UI. Students sign up or sign in, create their own study rooms, share invite links with classmates, and keep their rooms and chat history isolated per account.

## Features

- **Student Authentication:** Email, password (`crypto.scryptSync` + `timingSafeEqual`), and display name stored in Postgres with `HttpOnly` cookie sessions (`/auth/signup`, `/auth/login`, `/auth/logout`, `/auth/me`).
- **Private Per-Account Rooms:** Each student only sees rooms they created or joined via an invite link. No public room directory is exposed.
- **Shareable Invite Links:** Copy a room's invite link (`/?join=<inviteCode>`). If an invited student is signed out, opening the link prompts them to sign in or create an account and then automatically joins the room.
- **Delete or Leave Rooms:** Room owners can permanently delete a room and its messages (`DELETE /rooms?room=<slug>`); invited members can leave a room from either the sidebar trash icon or the room header.
- **Image Sharing & In-App Lightbox:** Upload or paste PNG, JPEG, GIF, or WebP images (up to 3 MB), stored in Postgres (`uploads`) and viewed inside an in-app modal (`#image-viewer`) in the same tab.
- **Live Presence & Sync:** Polls `/sync` every 2 seconds for new messages and active student count (`presence` table).
- **Mobile-Optimized UI:** Responsive layout with stacked room header controls, touch-scrollable room list, safe-area padding, and `16px` mobile inputs to prevent iOS Safari auto-zoom.

## Getting Started

### Prerequisites
- Node.js `>=24.0.0`
- A Postgres database (such as Neon Postgres) with `DATABASE_URL` set in `.env.local` or `.env`

### Install & Run
```sh
npm install
npm run build
npm start
```

For local development with auto-reload:
```sh
npm run dev
```

Open `http://127.0.0.1:3000` in your browser. Tables (`users`, `sessions`, `rooms`, `room_members`, `messages`, `uploads`, `presence`) are created automatically on startup by `ensureDb()` in [lib/backend.js](lib/backend.js).

## Project Structure

- [index.js](index.js) — HTTP server and static asset handler (`/` -> `public/index.html`, `/style.css`, `/client.js`), delegating API routes to `handleApi`.
- [lib/backend.js](lib/backend.js) — Postgres connection pool, schema initialization (`ensureDb`), authentication/session handling, room membership & invite logic, message persistence, image uploads, and presence tracking.
- [public/index.html](public/index.html) — App shell and `<dialog>` modals for auth, room creation, delete/leave confirmation, and image preview.
- [public/client.js](public/client.js) — Client state, auth/invite flow, polling sync loop, room CRUD, clipboard image paste/upload, and same-tab image lightbox.
- [public/style.css](public/style.css) — Desktop and mobile styles (`@media (max-width: 680px)`).

## API Overview

| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/auth/me` | `GET` | Optional | Returns current signed-in user or `401` |
| `/auth/signup` | `POST` | Public | Creates account and sets `csr_session` cookie |
| `/auth/login` | `POST` | Public | Verifies credentials and sets `csr_session` cookie |
| `/auth/logout` | `POST` | Public | Deletes session and clears cookie |
| `/rooms` | `GET` | Required | Lists rooms the signed-in user created or joined |
| `/rooms` | `POST` | Required | Creates a new room with a unique `inviteCode` |
| `/rooms?room=<slug>` | `DELETE` | Required | Deletes room (owner) or leaves room (member) |
| `/rooms/join` | `POST` | Required | Joins a room using `{ inviteCode }` |
| `/sync?room=<slug>` | `GET` | Member | Returns room list, new messages, and active count |
| `/messages?room=<slug>` | `POST` | Member | Posts a text and/or image message |
| `/presence?room=<slug>` | `POST`/`DELETE` | Member | Removes client presence on leave/pagehide |
| `/uploads/<filename>` | `GET` | Required | Serves uploaded image bytes from Postgres |
