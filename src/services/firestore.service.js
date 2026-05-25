import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  onSnapshot,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  increment,
  writeBatch,
  runTransaction,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { tokenizeText } from '../utils/tokenizer';

const MESSAGE_TTL_DAYS = 30;

// ── Achievement milestone map (mirrors functions/index.js for client-side use) ─
const ACHIEVEMENT_MILESTONES = {
  10:  { id: 'first_words',     milestone: 10,  points: 50   },
  20:  { id: 'getting_started', milestone: 20,  points: 75   },
  30:  { id: 'regular',         milestone: 30,  points: 100  },
  50:  { id: 'chatterbox',      milestone: 50,  points: 150  },
  75:  { id: 'enthusiast',      milestone: 75,  points: 200  },
  100: { id: 'centurion',       milestone: 100, points: 300  },
  150: { id: 'veteran',         milestone: 150, points: 500  },
  200: { id: 'legend',          milestone: 200, points: 1000 },
};

// ── Servers ───────────────────────────────────────────────────────────────

export async function getServerByDomain(domain) {
  const q = query(collection(db, 'servers'), where('domain', '==', domain));
  const snap = await getDocs(q);
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { serverId: d.id, ...d.data() };
}

export async function createServer({ domain, name, ownerId }) {
  const ref = await addDoc(collection(db, 'servers'), {
    domain,
    name,
    ownerId,
    createdAt: serverTimestamp(),
  });
  const snap = await getDoc(ref);
  return { serverId: snap.id, ...snap.data() };
}

export function subscribeToServer(serverId, callback) {
  return onSnapshot(doc(db, 'servers', serverId), (snap) => {
    if (snap.exists()) callback({ serverId: snap.id, ...snap.data() });
  });
}

// ── Channels ──────────────────────────────────────────────────────────────

export function subscribeToChannels(serverId, callback) {
  const q = query(
    collection(db, 'channels'),
    where('serverId', '==', serverId),
  );
  return onSnapshot(q, (snap) => {
    const channels = snap.docs
      .map((d) => ({ channelId: d.id, ...d.data() }))
      .sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
    callback(channels);
  });
}

export async function createChannel({ serverId, name, type = 'text', isGroupChat = false, allowedUsers = [], tags = [] }) {
  const ref = await addDoc(collection(db, 'channels'), {
    serverId,
    name,
    type,
    isGroupChat,
    allowedUsers,
    tags,
    activeVoiceUsers: [],
    createdAt: serverTimestamp(),
  });
  const snap = await getDoc(ref);
  return { channelId: snap.id, ...snap.data() };
}

export async function deleteChannel(channelId) {
  await deleteDoc(doc(db, 'channels', channelId));
}

export async function updateChannel(channelId, data) {
  await updateDoc(doc(db, 'channels', channelId), data);
}

// ── Messages ──────────────────────────────────────────────────────────────

const PAGE_SIZE = 40;

export function subscribeToMessages(channelId, callback, msgLimit = PAGE_SIZE) {
  const q = query(
    collection(db, 'messages'),
    where('channelId', '==', channelId),
    orderBy('createdAt', 'desc'),
    limit(msgLimit),
  );
  return onSnapshot(q, (snap) => {
    // Reverse so the array is oldest→newest for display
    callback(snap.docs.map((d) => ({ messageId: d.id, ...d.data() })).reverse());
  });
}

export async function loadMoreMessages(channelId, oldestMessage, msgLimit = PAGE_SIZE) {
  const cursor = oldestMessage?.createdAt;
  if (!cursor) return [];
  // DESC + startAfter(oldest cursor) → returns messages older than cursor
  const q = query(
    collection(db, 'messages'),
    where('channelId', '==', channelId),
    orderBy('createdAt', 'desc'),
    startAfter(cursor),
    limit(msgLimit),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ messageId: d.id, ...d.data() })).reverse();
}

export async function sendMessage({ channelId, senderId, text, mediaURL = null, mediaType = null, tags = [], mentions = [] }) {
  const expiresAt = Timestamp.fromDate(
    new Date(Date.now() + MESSAGE_TTL_DAYS * 24 * 60 * 60 * 1000),
  );
  const ref = await addDoc(collection(db, 'messages'), {
    channelId,
    senderId,
    text:         text ?? '',
    mediaURL,
    mediaType,
    expiresAt,
    tags,
    mentions,
    searchTokens: tokenizeText(text),
    reactions:    {},
    createdAt:    serverTimestamp(),
  });
  return ref.id;
}

export async function deleteMessage(messageId) {
  await deleteDoc(doc(db, 'messages', messageId));
}

export async function editMessage(messageId, newText) {
  await updateDoc(doc(db, 'messages', messageId), {
    text:         newText,
    searchTokens: tokenizeText(newText),
    editedAt:     serverTimestamp(),
  });
}

export async function toggleReaction(messageId, emoji, userId) {
  const ref     = doc(db, 'messages', messageId);
  const snap    = await getDoc(ref);
  if (!snap.exists()) return;
  const current = snap.data().reactions ?? {};
  const users   = current[emoji] ?? [];
  if (users.includes(userId)) {
    // remove
    const updated = users.filter((u) => u !== userId);
    if (updated.length === 0) {
      const { [emoji]: _, ...rest } = current;
      await updateDoc(ref, { reactions: rest });
    } else {
      await updateDoc(ref, { [`reactions.${emoji}`]: updated });
    }
  } else {
    // add
    await updateDoc(ref, { [`reactions.${emoji}`]: [...users, userId] });
  }
}

// ── Search ────────────────────────────────────────────────────────────────

export async function searchMessagesByToken(channelId, token) {
  const q = query(
    collection(db, 'messages'),
    where('channelId', '==', channelId),
    where('searchTokens', 'array-contains', token.toLowerCase()),
    orderBy('createdAt', 'asc'),
    limit(100),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ messageId: d.id, ...d.data() }));
}

// ── Users ─────────────────────────────────────────────────────────────────

export async function getUserProfile(uid) {
  const snap = await getDoc(doc(db, 'users', uid));
  return snap.exists() ? { uid: snap.id, ...snap.data() } : null;
}

export async function getUsersByIds(uids) {
  if (!uids?.length) return [];
  // Firestore `in` query supports up to 30 items; chunk if needed
  const results = [];
  const chunks  = [];
  for (let i = 0; i < uids.length; i += 30) chunks.push(uids.slice(i, i + 30));
  for (const chunk of chunks) {
    const q    = query(collection(db, 'users'), where('uid', 'in', chunk));
    const snap = await getDocs(q);
    snap.docs.forEach((d) => results.push({ uid: d.id, ...d.data() }));
  }
  return results;
}

export async function updateUserProfile(uid, data) {
  await updateDoc(doc(db, 'users', uid), data);
}

export function subscribeToUserProfile(uid, callback) {
  return onSnapshot(doc(db, 'users', uid), (snap) => {
    if (snap.exists()) callback({ uid: snap.id, ...snap.data() });
  });
}

// ── Shop ──────────────────────────────────────────────────────────────────

export async function getShopItems() {
  const snap = await getDocs(collection(db, 'shop_items'));
  return snap.docs.map((d) => ({ itemId: d.id, ...d.data() }));
}

export async function purchaseShopItem(uid, item) {
  const userRef = doc(db, 'users', uid);
  const snap    = await getDoc(userRef);
  if (!snap.exists()) throw new Error('User not found');
  const user    = snap.data();

  if ((user.points ?? 0) < item.price) throw new Error('Not enough points');
  if ((user.unlockedThemes ?? []).includes(item.itemId)) throw new Error('Already owned');

  const batch = writeBatch(db);
  batch.update(userRef, {
    points:         increment(-item.price),
    unlockedThemes: arrayUnion(item.itemId),
  });
  await batch.commit();
}

// ── Voice / WebRTC signalling ─────────────────────────────────────────────

export async function joinVoiceChannel(channelId, uid) {
  await setDoc(doc(db, 'channels', channelId, 'participants', uid), {
    uid,
    joinedAt: serverTimestamp(),
  });
}

export async function leaveVoiceChannel(channelId, uid) {
  await deleteDoc(doc(db, 'channels', channelId, 'participants', uid));
  // clean up any signals to/from this user
  const q    = query(collection(db, 'channels', channelId, 'signals'), where('from', '==', uid));
  const snap = await getDocs(q);
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

export function subscribeToVoiceParticipants(channelId, callback) {
  return onSnapshot(collection(db, 'channels', channelId, 'participants'), (snap) => {
    callback(snap.docs.map((d) => ({ uid: d.id, ...d.data() })));
  });
}

export async function sendSignal(channelId, signal) {
  await addDoc(collection(db, 'channels', channelId, 'signals'), {
    ...signal,
    createdAt: serverTimestamp(),
  });
}

export function subscribeToSignals(channelId, forUid, callback) {
  const q = query(
    collection(db, 'channels', channelId, 'signals'),
    where('to', '==', forUid),
  );
  return onSnapshot(q, (snap) => {
    snap.docChanges().forEach((change) => {
      if (change.type === 'added') {
        callback({ signalId: change.doc.id, ...change.doc.data() });
        // Auto-delete consumed signal
        deleteDoc(change.doc.ref).catch(() => {});
      }
    });
  });
}

// ── Client-side achievement tracking ──────────────────────────────────────────
//
// Replaces the Cloud Function trigger. Called after every message send.
// Uses a Firestore transaction so concurrent tabs can't double-award.
// Returns the unlocked achievement definition if a milestone was hit, else null.

export async function recordMessageSent(uid) {
  let unlocked = null;

  await runTransaction(db, async (tx) => {
    const userRef  = doc(db, 'users', uid);
    const snap     = await tx.get(userRef);
    if (!snap.exists()) return;

    const user     = snap.data();
    const newCount = (user.messageCount ?? 0) + 1;
    const updates  = { messageCount: newCount };

    const milestone = ACHIEVEMENT_MILESTONES[newCount];
    if (milestone) {
      const alreadyUnlocked = (user.achievements ?? []).some((a) => a.id === milestone.id);
      if (!alreadyUnlocked) {
        updates.points       = (user.points ?? 0) + milestone.points;
        updates.achievements = [
          ...(user.achievements ?? []),
          { id: milestone.id, milestone: newCount, points: milestone.points, unlockedAt: new Date().toISOString() },
        ];
        unlocked = milestone;
      }
    }

    tx.update(userRef, updates);
  });

  return unlocked; // caller can show the achievement toast
}

// ── Presence helpers (kept for Firestore profile isOnline field) ───────────────
// Real-time presence is handled by RTDB (PresenceContext.jsx).
// These helpers keep the Firestore user document loosely in sync so
// UserHoverCard can display an offline state even after the RTDB session ends.

export async function updatePresence(uid, isOnline) {
  await setDoc(
    doc(db, 'users', uid),
    { isOnline, lastSeen: serverTimestamp() },
    { merge: true },
  );
}
