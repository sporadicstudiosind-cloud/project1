# Running SillyChat for $0 with no credit card

Researched 2026-11-24 by Haiku agents and reviewed. Many provider pages weren't reachable from the build sandbox, so
⚠️ marks facts that came from a single or third-party source. Check the signup page yourself before relying on them.

## Why the usual "free tier" answers fail without a card
SillyChat needs an **always-on process**, **WebSockets**, and **files that survive restarts** (SQLite + uploads).

| Host | Card at signup? | Usable here? |
|---|---|---|
| Oracle Cloud Always Free | **Yes** (identity check/hold) for most people | Would be ideal, but needs a card |
| Google Cloud e2-micro | **Yes** | Same |
| Azure free | **Yes** ($1 hold). Azure for Students is card-free with a school email | Student route only |
| AWS free plan | Usually yes; a card-free path is reportedly rolling out ⚠️ | Unclear |
| Fly.io | Yes | No |
| Render free | Officially no, but many users report being asked ⚠️ | Sleeps after 15 min, wipes files, so it needs code changes |
| Railway free | No (per docs) | $1/month of usage can't run 24/7 |
| Koyeb, Northflank, Zeabur | Contested ⚠️ | Sleep and/or no persistent disk |
| Hugging Face Spaces | No | Free tier has no persistent storage and pauses after 48 h |
| **Cloudflare Pages** | No | **Static files only**. See below |

### What about Cloudflare Pages?
Pages hosts **static sites**: it could serve SillyChat's React client (`client/dist`) for free, but it cannot run the
Node server, Socket.IO or SQLite. Cloudflare *can* run real-time chat for free on **Workers + Durable Objects**
(SQLite-backed Durable Objects are on the free plan), but that means rewriting the server: raw WebSockets instead
of Socket.IO, one Durable Object per conversation, R2 instead of the uploads folder. The free plan's 100k requests/day and
10 ms CPU per request ⚠️ are tight for chat. It's a real option, but it's a port, not a deploy.

## ✅ Recommended: your own computer + a free tunnel (app unchanged)
Any always-on machine works (an old laptop, a Raspberry Pi 4/5, a desktop). The tunnel makes an **outbound** connection,
so there's no router port-forwarding, and it works behind CGNAT.

### Option 1: Tailscale Funnel (no domain needed)
Free Personal plan (non-commercial, ⚠️ verify card-free signup). Gives you `https://<machine>.<tailnet>.ts.net`.
```bash
npm ci && npm run build
```
```bash
JWT_SECRET=$(openssl rand -hex 32) NODE_ENV=production PORT=3001 npm start
```
```bash
sudo tailscale funnel --bg 3001
```
Caveats: Funnel is labelled beta; bandwidth is capped at an unpublished level ⚠️; WebSockets over Funnel weren't
verified in research, so test it (Socket.IO falls back to long-polling if WebSockets fail).

### Option 2: Cloudflare Tunnel (best reliability, needs a domain on Cloudflare)
A free Cloudflare account works ⚠️ (no card statement found), and named tunnels support WebSockets. You need a domain whose
DNS is on Cloudflare, which usually costs money. `cloudflared tunnel --url http://localhost:3001` (a "quick tunnel")
needs no account or domain, but it gets a **random URL every restart**, is **testing-only** per Cloudflare, and caps
in-flight requests at 200. Fine for showing friends, not for running a service.

### Option 3: ngrok free
One stable free dev domain, but **1 GB/month** bandwidth and a browser warning interstitial ⚠️. Demo use only.

### Keep it running
Use the Docker image with `--restart unless-stopped` (see DEPLOY.md, Option D) or a systemd service. Back up `server/data/`
(the SQLite DB and uploads) somewhere else; Backblaze B2's 10 GB free tier says "no credit card required".

### Risks to weigh
- Uptime = your power + home internet. The app goes offline when your machine does.
- You're exposing a home machine: keep the OS patched, run the app as a non-root user (the Dockerfile already does), and
  keep `JWT_SECRET` secret.
- Some ISPs' terms forbid hosting servers on residential plans.

## If you want a managed host with no card (needs code changes)
Render free + **Neon** Postgres (no card, 1 GB) + **Backblaze B2** for uploads (no card, 10 GB): replace SQLite
with Postgres and the uploads folder with B2. It still sleeps after 15 min idle, with a ~1 min cold start, so the
first message after a quiet spell is slow. Not done yet; ask if you want this port.

## AI moderation for $0 (no card)
See README "AI moderation". Two free providers can be configured together, and the server falls back between them:

| | OpenRouter `:free` models | Google AI Studio (Gemini API free tier) |
|---|---|---|
| Card | No | No (billing only needed for paid tier) |
| Default model | `google/gemma-4-26b-a4b-it:free` | `gemma-4-26b-a4b-it` |
| Limits | ~20 req/min, **~50 req/day** unless you've bought ≥$10 credits ever | Per model, shown in AI Studio (resets midnight Pacific) |
| Privacy | Free endpoints may log/train on prompts | Free-tier prompts may be used to improve Google products and may be human-reviewed. **Not permitted for serving users in the EEA, UK or Switzerland** |

SillyChat **batches** up to 10 messages per request (configurable), so 50 requests/day covers ~500 messages. When both
providers are out of quota, messages stay visible and wait in a backlog that's scanned when quota returns.
