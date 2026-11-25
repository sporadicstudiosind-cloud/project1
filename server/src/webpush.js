// Web Push (RFC 8030) with aes128gcm payload encryption (RFC 8291) and VAPID (RFC 8292), on Web Crypto only.
// Mirrored by worker/src/webpush.ts: keep the two in step.
const te = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export const b64uEncode = (bytes) => Buffer.from(bytes).toString('base64url');
export const b64uDecode = (s) => new Uint8Array(Buffer.from(String(s), 'base64url'));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** VAPID config from env (read per call so tests can change it). Returns null when push is not configured. */
export function vapidFromEnv(env = process.env, origin = '') {
  const publicKey = (env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY || '').trim();
  if (!publicKey || !privateKey) return null;
  const subject = (env.VAPID_SUBJECT || '').trim() || origin || env.PUBLIC_URL || '';
  if (!subject) return null;
  return { publicKey, privateKey, subject };
}

/** Generates a VAPID key pair (base64url, uncompressed P-256 public key and raw private scalar). */
export async function generateVapidKeys() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: b64uEncode(pub), privateKey: jwk.d };
}

async function importSigningKey(publicKey, privateKey) {
  const pub = b64uDecode(publicKey);
  return subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: privateKey, x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)),
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/** VAPID Authorization header value for a push service endpoint. */
export async function vapidAuthHeader(endpoint, vapid, nowSec = Math.floor(Date.now() / 1000)) {
  const aud = new URL(endpoint).origin;
  const header = b64uEncode(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64uEncode(te.encode(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: vapid.subject })));
  const key = await importSigningKey(vapid.publicKey, vapid.privateKey);
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64uEncode(sig)}, k=${vapid.publicKey}`;
}

async function hkdf(salt, ikm, info, length) {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Encrypts `payload` (Uint8Array) for a subscription (RFC 8291, single aes128gcm record). Returns the request body. */
export async function encryptPayload(payload, p256dh, auth, opts = {}) {
  const uaPublic = b64uDecode(p256dh);
  const authSecret = b64uDecode(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh');
  if (authSecret.length < 16) throw new Error('bad auth');
  if (payload.length > 3993) throw new Error('payload too large');
  const eph = opts.ephemeral ?? await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  const uaKey = await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const prk = await hkdf(authSecret, shared, concat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = opts.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, prk, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, prk, te.encode('Content-Encoding: nonce\0'), 12);
  const aes = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

/**
 * Sends one push. Returns { status, gone } where gone means the subscription is dead (404/410) and should be deleted.
 * Network errors resolve to { status: 0, gone: false }.
 */
export async function sendWebPush(sub, payload, vapid, { ttl = 3600, urgency = 'normal', fetchFn = fetch } = {}) {
  try {
    const body = await encryptPayload(te.encode(typeof payload === 'string' ? payload : JSON.stringify(payload)), sub.p256dh, sub.auth);
    const res = await fetchFn(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuthHeader(sub.endpoint, vapid),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: urgency,
      },
      body,
    });
    try { await res.arrayBuffer(); } catch { /* drain */ }
    return { status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { status: 0, gone: false };
  }
}
