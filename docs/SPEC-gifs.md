# GIFs via KLIPY (contract) — verified against docs.klipy.com (2026-11-25)

Goal: GIF search & send with **zero storage cost** and **safe content**. Both backends identical.

## Key & safety
- Setting `klipy_api_key` (write-only, like other API keys; never returned — GET settings exposes `klipy_key_set`,
  `klipy_key_hint`), permission `manage_ai`. Env fallback `KLIPY_API_KEY`. Setting `gifs_enabled` (bool, default true;
  effective only when a key is set). `/api/meta` exposes `gifsEnabled` (true only if enabled AND key set).
- Server always sends `content_filter=high` (KLIPY's strictest MPA-style filter: excludes explicit nudity, violence,
  substance use). Not configurable.
- Queries are checked against the admin blocklist (`matchBlocklist`): any match → return no results (never forward the
  query). Max query length 50.
- `customer_id` = HMAC/SHA-256 hex of `user id + JWT_SECRET` (first 32 chars) — stable, not personally identifying.
- `locale` from the client (2-letter, optional).
- Rate limit per user: 30 requests/minute (best-effort in-memory) → 429.

## Endpoints
- `GET /api/gifs/search?q=&page=&locale=` → `{items: Gif[], hasNext}`; empty q → trending.
- `GET /api/gifs/trending?page=` → same shape.
Upstream: `GET https://api.klipy.com/api/v1/{key}/gifs/search?q=&page=&per_page=24&customer_id=&locale=&content_filter=high&format_filter=gif,webp,mp4`
and `/gifs/trending?...` (same params minus q). Response `{result, data:{data:[...], current_page, per_page, has_next}}`.
`Gif = {id, title, preview: {url,width,height} (sm webp→gif), full: {url,width,height} (md gif or hd gif),
mp4?: url (md)}` — only https URLs on `static.klipy.com` are passed through (drop anything else). Never expose the key.
Cache identical upstream requests for 60s (Workers: Cache API keyed by a key-less URL; Node: small in-memory LRU).
Timeouts 6s; upstream errors → 502 `{error:'GIF search is unavailable right now'}`.

## Sending
- Message attachment accepts a GIF: `attachment: {url, name:'GIF', type:'image/gif'}` where url must match
  `^https://static\.klipy\.com/[A-Za-z0-9/_.-]+\.(gif|webp)$` (in addition to the existing `/uploads/<hex>` rule).
  Nothing is downloaded or stored by us. Moderation: GIF messages with empty body skip AI moderation (KLIPY filter
  already applied); body text (if any) is moderated as usual.
- Media tab: GIFs appear under images.

## Client
- Composer: GIF button (testid `gif-button`) opening `<GifPicker/>`: search input with placeholder **"Search KLIPY"**
  (required by KLIPY attribution guidelines), trending on open, masonry/grid of previews (lazy, `loading="lazy"`,
  `referrerPolicy="no-referrer"`), infinite scroll, keyboard navigable, a small "Powered by KLIPY" label, click sends
  immediately as a GIF message. Hidden when `/api/meta.gifsEnabled` is false.
- MessageItem renders GIF attachments as images (respects reduce-motion: show a static first frame — use preview webp
  or pause via `<img>` swap on hover — simplest: render `full.url`, but when reduce-motion is on render the `preview`
  jpg/webp still).
- Admin → Settings → AI & integrations: KLIPY key field (write-only, testid `admin-klipy-key-input`), enable toggle,
  note about the content filter and attribution.
- Privacy note in Settings → Privacy: "GIF search results load from KLIPY's servers."
