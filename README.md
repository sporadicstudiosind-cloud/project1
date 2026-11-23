# SillyChat 💬

A full-stack, real-time chat app: accounts, DMs, group chats, reactions, replies, file sharing, read receipts, presence,
typing indicators, full-text search, and light/dark themes.

**Stack:** Node 22 · Express 5 · Socket.IO 4 · SQLite (built-in `node:sqlite`, FTS5 search) · React 19 + Vite + TypeScript.
One process serves the API, WebSockets and the built SPA, so it deploys as a single container.

## Features
- **Accounts:** register/login (scrypt-hashed passwords, JWT in httpOnly cookie), change password, delete account, rate-limited login
- **Profiles:** display name, bio, avatar colour, status (online / away / do-not-disturb / invisible)
- **Conversations:** 1:1 DMs (deduplicated), groups with owner/admin/member roles, rename, topic, add/remove members, leave (ownership auto-transfers), mute
- **Messages:** real-time delivery, edit, soft delete, replies, emoji reactions, attachments (images inline, 10 MB), markdown-lite (**bold**, *italic*, `code`, auto-links; XSS-safe), infinite scroll history
- **Realtime:** typing indicators, online presence and last-seen, read receipts ("Seen by"), live unread badges, desktop notifications
- **Search:** global full-text message search across your conversations
- **UI:** responsive (mobile shows the list or the chat), light and dark themes

## Quick start
```bash
npm install
```
```bash
npm run dev        # API on :3001, Vite on :5173 (proxied)
```
Production-style:
```bash
npm run build && JWT_SECRET=change-me npm start   # http://localhost:3001
```

## Tests
```bash
npm test           # 82 server tests (vitest + supertest + real Socket.IO clients)
```
```bash
npm run e2e        # 13 Playwright tests: two browsers chatting live
```

## Project layout
```
server/src/   app.js, index.js, db.js (schema), security.js, middleware.js, serialize.js, socket.js, routes/*
server/test/  API + realtime tests
client/src/   React app (store.ts, realtime.ts, api.ts, components/*)
e2e/          Playwright specs
docs/         SPEC.md (API contract), DEPLOY.md, research/hosting.md
```

## Deploying
See **[docs/DEPLOY.md](docs/DEPLOY.md)**. Configs are included for Fly.io, Render and Railway, plus a Dockerfile for any VPS.

## Screenshots
![Chat (light)](docs/screenshots/chat-light.png)
![Chat (dark)](docs/screenshots/chat-dark.png)
