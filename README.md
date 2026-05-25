# Nexus Chat

A fully-featured real-time chat application (Discord × Google Chat) built on React + Vite + Firebase — runs entirely on the **Firebase Spark (free) plan**. No Cloud Functions, no Firebase Storage required.

---

## Features

- Real-time messaging with emoji reactions, message editing, and delete
- @mention autocomplete and inline highlight
- File / image / video uploads via Cloudinary (optional)
- Link previews via microlink.io (no API key needed)
- Voice channels via WebRTC (peer-to-peer)
- 10 themes (2 free, 8 unlockable) via CSS custom properties
- Gamification: 8 achievement milestones, points, customization shop
- Global ⌘K search across all messages
- Browser notifications for new messages
- Online/offline presence via Firebase Realtime Database
- Channel share links + deep links
- Profile pictures, bios, custom chat backgrounds
- Single server per deployment — first user to register becomes admin

---

## Stack

| Layer | Tech |
|-------|------|
| Frontend | React 18, Vite, Tailwind CSS, Framer Motion |
| Auth | Firebase Authentication (email/password) |
| Database | Cloud Firestore |
| Presence | Firebase Realtime Database (`onDisconnect`) |
| File uploads | Cloudinary free tier (optional) |
| Link previews | microlink.io public API |
| Voice | WebRTC P2P, signalled via Firestore |
| Hosting | Netlify (or any static host) |

---

## Setup Guide

### Step 1 — Get the code onto GitHub

1. Create a new repository on [github.com](https://github.com/new) (private or public).
2. Clone it locally:
   ```bash
   git clone https://github.com/YOUR_USERNAME/YOUR_REPO_NAME.git
   cd YOUR_REPO_NAME
   ```
3. Copy all the project files into that folder, then push:
   ```bash
   git add .
   git commit -m "Initial commit"
   git push origin main
   ```

### Step 2 — Create a Firebase project

1. Go to [console.firebase.google.com](https://console.firebase.google.com) → **Add project**.
2. Enable **Authentication → Sign-in method → Email/Password**.
3. Enable **Cloud Firestore** → start in **production mode**.
4. Enable **Realtime Database** → start in **locked mode** → copy the database URL (looks like `https://your-project-default-rtdb.firebaseio.com`).
5. Go to **Project Settings → Your apps → Add app → Web** → register an app → copy the config values.

### Step 3 — Add Firebase security rules

**Firestore rules** — go to Firestore → Rules tab, paste and publish:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    function isAuthed() { return request.auth != null; }
    function isOwner(uid) { return request.auth.uid == uid; }
    function serverDoc(serverId) {
      return get(/databases/$(database)/documents/servers/$(serverId));
    }
    function isServerOwner(serverId) {
      return isAuthed() && serverDoc(serverId).data.ownerId == request.auth.uid;
    }
    function channelDoc(channelId) {
      return get(/databases/$(database)/documents/channels/$(channelId));
    }
    function canReadChannel(channelId) {
      let ch = channelDoc(channelId);
      return isAuthed() && (ch.data.allowedUsers.size() == 0 || request.auth.uid in ch.data.allowedUsers);
    }

    match /usernames/{username} {
      allow read:   if true;
      allow create: if isAuthed() && request.resource.data.uid == request.auth.uid;
      allow delete: if false;
    }
    match /users/{userId} {
      allow read:   if isAuthed();
      allow create: if isAuthed() && isOwner(userId);
      allow update: if isOwner(userId);
      allow delete: if false;
    }
    match /servers/{serverId} {
      allow read:   if isAuthed();
      allow create: if isAuthed();
      allow update: if isServerOwner(serverId);
      allow delete: if isServerOwner(serverId);
    }
    match /channels/{channelId} {
      allow read:   if isAuthed() && (resource.data.allowedUsers.size() == 0 || request.auth.uid in resource.data.allowedUsers);
      allow create: if isAuthed();
      allow update: if isAuthed() && (isServerOwner(resource.data.serverId) || request.resource.data.diff(resource.data).affectedKeys().hasOnly(['activeVoiceUsers']));
      allow delete: if isServerOwner(resource.data.serverId);
      match /signals/{signalId}     { allow read, write: if isAuthed(); }
      match /participants/{uid}     { allow read: if isAuthed(); allow write: if isAuthed() && isOwner(uid); allow delete: if isAuthed() && isOwner(uid); }
    }
    match /messages/{messageId} {
      allow read:   if canReadChannel(resource.data.channelId);
      allow create: if isAuthed() && isOwner(request.resource.data.senderId);
      allow update: if isAuthed() && (isOwner(resource.data.senderId) || request.resource.data.diff(resource.data).affectedKeys().hasOnly(['reactions']));
      allow delete: if isAuthed() && (isOwner(resource.data.senderId) || isServerOwner(channelDoc(resource.data.channelId).data.serverId));
    }
    match /shop_items/{itemId} {
      allow read:  if isAuthed();
      allow write: if false;
    }
  }
}
```

**Realtime Database rules** — go to Realtime Database → Rules tab, paste and publish:

```json
{
  "rules": {
    "presence": {
      "$uid": {
        ".read": "auth != null",
        ".write": "auth != null && auth.uid === $uid"
      }
    }
  }
}
```

**Firestore indexes** — go to Firestore → Indexes tab → Add index for each:

| Collection | Fields | Query scope |
|------------|--------|-------------|
| `messages` | `channelId` ASC, `createdAt` DESC | Collection |
| `messages` | `channelId` ASC, `expiresAt` ASC | Collection |
| `messages` | `channelId` ASC, `searchTokens` Arrays, `createdAt` DESC | Collection |

> Tip: You can skip this and let the app run — Firestore will print a link in the browser console the first time each query runs. Click the link to create the index automatically.

### Step 4 — (Optional) Set up Cloudinary for file uploads

File uploads are disabled unless Cloudinary is configured. Everything else works without it.

1. Sign up free at [cloudinary.com](https://cloudinary.com).
2. Go to **Settings → Upload → Upload presets → Add upload preset**.
3. Set signing mode to **Unsigned**, note the preset name and your Cloud name.

### Step 5 — Deploy to Netlify

1. Go to [app.netlify.com](https://app.netlify.com) → **Add new site → Import an existing project → GitHub**.
2. Select your repository.
3. Set build settings:
   - **Build command:** `npm run build`
   - **Publish directory:** `dist`
4. Click **Deploy site** — this first deploy will fail (no env vars yet, that's fine).

### Step 6 — Add environment variables to Netlify

Go to **Site configuration → Environment variables → Add variable** and add all of these:

```
VITE_FIREBASE_API_KEY              ← from Firebase project settings
VITE_FIREBASE_AUTH_DOMAIN          ← your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID           ← your project ID
VITE_FIREBASE_MESSAGING_SENDER_ID  ← from Firebase project settings
VITE_FIREBASE_APP_ID               ← from Firebase project settings
VITE_FIREBASE_DATABASE_URL         ← https://your-project-default-rtdb.firebaseio.com
VITE_CLOUDINARY_CLOUD_NAME         ← only if you did Step 4
VITE_CLOUDINARY_UPLOAD_PRESET      ← only if you did Step 4
```

Then go to **Deploys → Trigger deploy → Deploy site**.

### Step 7 — Add your Netlify domain to Firebase Auth

Firebase Auth blocks sign-in from domains it doesn't recognise.

Go to **Firebase console → Authentication → Settings → Authorized domains → Add domain** and add your Netlify URL (e.g. `your-app.netlify.app`).

### Step 8 — Add the SPA redirect file

Create `public/_redirects` in your project with this one line:

```
/*    /index.html    200
```

Commit and push — Netlify auto-deploys. Without this, refreshing any page other than `/` returns a 404.

### Step 9 — First launch

Open your Netlify URL. You'll see the login screen. **Register** — the first account automatically becomes the admin and creates the server with a `#general` text channel and a `voice-chat` voice channel.

---

## Making changes and redeploying

Since you connected GitHub in Step 5, every push auto-deploys:

```bash
git add .
git commit -m "describe your change"
git push
```

Netlify builds and deploys within ~1 minute. Your Firestore data (messages, users, channels) is never touched by a redeploy — it lives in Firebase.

---

## Adding shop items

Write documents directly to `shop_items/{itemId}` in the Firebase console (Firestore → Data → shop_items → Add document):

```
type:     "theme"
name:     "Midnight Purple"
price:    300
```

For themes, the document ID must match a key in `src/utils/themes.js`. For background items, set `type: "bg"` and include `assetURL: "https://..."`.

---

## Architecture

```
src/
├── firebase.js                  Firebase SDK init (Auth, Firestore, RTDB)
├── contexts/
│   ├── AuthContext.jsx          Auth state + real-time Firestore profile sync
│   ├── ThemeContext.jsx         Theme apply/persist via CSS custom properties
│   └── PresenceContext.jsx      RTDB onDisconnect presence
├── hooks/
│   ├── useAuth.js               Auth actions
│   ├── useChat.js               Message CRUD + Cloudinary upload + achievements
│   ├── useWebRTC.js             Voice (WebRTC P2P via Firestore signalling)
│   ├── usePresence.js           Re-export of PresenceContext
│   └── useNotifications.js      Web Notification API
├── services/
│   ├── auth.service.js          Registration (auto-creates server for first user)
│   ├── firestore.service.js     All Firestore reads/writes + achievement transactions
│   ├── storage.service.js       Cloudinary XHR upload (disabled if unconfigured)
│   └── search.service.js        Token search + client-side AND refinement
├── utils/
│   ├── themes.js                10 themes + CSS var applier
│   ├── achievements.js          8 milestone definitions
│   ├── tokenizer.js             Message search tokenizer
│   ├── mentions.js              @mention parser + URL extractor
│   └── deeplinks.js             Channel/server share links
├── components/
│   ├── ui/                      Button, Input, Modal, Avatar, Badge, Spinner
│   ├── layout/                  AppLayout, ServerBar, Sidebar, MainPanel
│   ├── chat/                    MessageList, MessageItem, MessageInput,
│   │                            ReactionPicker, UserHoverCard, LinkPreview
│   ├── channels/                ChannelItem, CreateChannelModal
│   ├── users/                   UserList, UserItem
│   ├── voice/                   VoiceChannel (WebRTC)
│   ├── shop/                    ShopModal, ShopItem
│   ├── achievements/            AchievementToast, AchievementsModal
│   ├── search/                  SearchModal (⌘K)
│   └── settings/                UserSettingsModal
└── pages/
    ├── AuthPage.jsx
    ├── ChatPage.jsx
    └── ServerSetupPage.jsx      (kept but no longer used in normal flow)
```
