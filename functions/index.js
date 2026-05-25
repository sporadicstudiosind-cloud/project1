'use strict';

const { onDocumentCreated, onDocumentDeleted } = require('firebase-functions/v2/firestore');
const { onCall, HttpsError }                   = require('firebase-functions/v2/https');
const { onSchedule }                           = require('firebase-functions/v2/scheduler');
const admin                                    = require('firebase-admin');
const fetch                                    = require('node-fetch');

admin.initializeApp();

const db      = admin.firestore();
const storage = admin.storage();

// ── Achievement milestones ────────────────────────────────────────────────────
const MILESTONES = {
  10:  { id: 'first_words',    title: 'First Words',   points: 50,   icon: '💬' },
  20:  { id: 'getting_started',title: 'Getting Started',points: 75,  icon: '🚀' },
  30:  { id: 'regular',        title: 'Regular',        points: 100,  icon: '⭐' },
  50:  { id: 'chatterbox',     title: 'Chatterbox',     points: 150,  icon: '📣' },
  75:  { id: 'enthusiast',     title: 'Enthusiast',     points: 200,  icon: '🔥' },
  100: { id: 'centurion',      title: 'Centurion',      points: 300,  icon: '💯' },
  150: { id: 'veteran',        title: 'Veteran',         points: 500,  icon: '🎖️' },
  200: { id: 'legend',         title: 'Legend',          points: 1000, icon: '👑' },
};

// ── Trigger: message created → increment count + award achievements ───────────
exports.onMessageCreate = onDocumentCreated('messages/{messageId}', async (event) => {
  const data = event.data?.data();
  if (!data) return;

  const { senderId } = data;
  if (!senderId) return;

  const userRef  = db.doc(`users/${senderId}`);
  const userSnap = await userRef.get();
  if (!userSnap.exists) return;

  const user     = userSnap.data();
  const newCount = (user.messageCount || 0) + 1;

  const updates = { messageCount: newCount };

  const milestone = MILESTONES[newCount];
  if (milestone) {
    const alreadyUnlocked = (user.achievements || []).some((a) => a.id === milestone.id);
    if (!alreadyUnlocked) {
      updates.points        = admin.firestore.FieldValue.increment(milestone.points);
      updates.achievements  = admin.firestore.FieldValue.arrayUnion({
        id:         milestone.id,
        milestone:  newCount,
        points:     milestone.points,
        unlockedAt: new Date().toISOString(),
      });

      console.log(`Achievement unlocked for ${senderId}: ${milestone.title} (+${milestone.points} pts)`);
    }
  }

  await userRef.update(updates);
});

// ── Trigger: message deleted → remove media from Storage ────────────────────
exports.onMessageDelete = onDocumentDeleted('messages/{messageId}', async (event) => {
  const data = event.data?.data();
  if (!data?.mediaURL) return;

  try {
    const url      = new URL(data.mediaURL);
    // Firebase Storage download URLs look like:
    // https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{encodedPath}?...
    const pathname = url.pathname; // /v0/b/bucket/o/encodedPath
    const parts    = pathname.split('/o/');
    if (parts.length < 2) return;

    const filePath = decodeURIComponent(parts[1].split('?')[0]);
    const bucket   = storage.bucket();
    await bucket.file(filePath).delete().catch((err) => {
      if (err.code === 404) return; // already gone
      throw err;
    });
    console.log(`Deleted storage file: ${filePath}`);
  } catch (err) {
    console.error('Failed to delete storage file:', err.message);
  }
});

// ── Scheduled: purge expired messages (30-day TTL) ──────────────────────────
exports.purgeExpiredMessages = onSchedule('every 24 hours', async () => {
  const now      = admin.firestore.Timestamp.now();
  const q        = db.collection('messages')
    .where('expiresAt', '<=', now)
    .limit(500);

  const snap = await q.get();
  if (snap.empty) { console.log('No expired messages to purge.'); return; }

  const batch = db.batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  console.log(`Purged ${snap.size} expired messages.`);
});

// ── Callable: fetch OG metadata for link previews ────────────────────────────
exports.getLinkPreview = onCall({ cors: true, timeoutSeconds: 15 }, async (request) => {
  const { url } = request.data;

  if (!url || typeof url !== 'string') {
    throw new HttpsError('invalid-argument', 'url is required');
  }

  let parsed;
  try { parsed = new URL(url); } catch {
    throw new HttpsError('invalid-argument', 'Invalid URL');
  }

  // Only allow http/https
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new HttpsError('invalid-argument', 'Only http/https URLs are supported');
  }

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NexusChatLinkBot/1.0)',
        'Accept':     'text/html,application/xhtml+xml',
      },
      timeout: 8000,
      follow:  3,
    });

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('text/html')) {
      return { url, title: parsed.hostname, description: '', image: '', siteName: parsed.hostname };
    }

    const html = await res.text();

    function meta(name) {
      const ogMatch = html.match(new RegExp(`<meta[^>]+property=["']og:${name}["'][^>]+content=["']([^"']*)["']`, 'i'))
                   ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:${name}["']`, 'i'));
      const twMatch = html.match(new RegExp(`<meta[^>]+name=["']twitter:${name}["'][^>]+content=["']([^"']*)["']`, 'i'))
                   ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+name=["']twitter:${name}["']`, 'i'));
      const stdMatch = html.match(new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i'));
      return (ogMatch?.[1] ?? twMatch?.[1] ?? stdMatch?.[1] ?? '').slice(0, 400);
    }

    const title    = meta('title')    || html.match(/<title[^>]*>([^<]{0,200})<\/title>/i)?.[1]?.trim() || parsed.hostname;
    const description = meta('description').slice(0, 300);
    const image    = meta('image');
    const siteName = meta('site_name') || parsed.hostname;

    return { url, title, description, image, siteName };
  } catch (err) {
    console.warn(`Link preview failed for ${url}:`, err.message);
    return { url, title: parsed.hostname, description: '', image: '', siteName: parsed.hostname };
  }
});

// ── Callable: admin seed shop items (run once after deploy) ─────────────────
exports.seedShopItems = onCall({ cors: true }, async (request) => {
  // Verify caller is an admin (adjust UID as needed)
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required');

  const items = [
    { itemId: 'bg_stars',    type: 'bg',  name: 'Starfield',      price: 300,  assetURL: null },
    { itemId: 'bg_gradient', type: 'bg',  name: 'Aurora Gradient', price: 400,  assetURL: null },
    { itemId: 'bg_city',     type: 'bg',  name: 'Night City',      price: 600,  assetURL: null },
  ];

  const batch = db.batch();
  items.forEach(({ itemId, ...rest }) => {
    batch.set(db.doc(`shop_items/${itemId}`), rest, { merge: true });
  });
  await batch.commit();
  return { seeded: items.length };
});
