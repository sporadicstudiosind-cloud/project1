# Deploying SillyChat (no Vercel / Netlify)

**Hard requirements:** long-lived WebSockets, a **persistent volume** mounted at `/data` (SQLite + uploads), and
**exactly one instance** (SQLite and in-memory presence are single-node). Set `JWT_SECRET` as a secret.

Full comparison and sources: [research/hosting.md](research/hosting.md). Prices change; verify on the live pricing pages.

## Option A: Fly.io (recommended managed option)
```bash
fly launch --no-deploy --copy-config      # edit app name in fly.toml
```
```bash
fly volumes create sillychat_data --size 1 --region iad
```
```bash
fly secrets set JWT_SECRET=$(openssl rand -hex 32)
```
```bash
fly deploy && fly scale count 1
```
`fly.toml` sets `auto_stop_machines = "off"`, because stopping the machine drops every socket.

## Option B: Railway (simplest git-push)
New project → deploy from repo (it uses `railway.json` + `Dockerfile`) → add a **Volume mounted at `/data`** →
set `JWT_SECRET`. Hobby is $5/mo including $5 of usage. The Hobby volume size cap was reported as 5 GB but couldn't be verified (⚠️).

## Option C: Render (paid Starter)
New → Blueprint → select repo (`render.yaml`). The free tier won't work: it sleeps and has no disk.
Attaching a disk disables zero-downtime deploys.

## Option D: Any VPS (Hetzner, Lightsail, Oracle Free, DigitalOcean Droplet)
```bash
docker build -t sillychat .
```
```bash
docker run -d --name sillychat --restart unless-stopped -p 80:8080 -v sillychat_data:/data -e JWT_SECRET=$(openssl rand -hex 32) sillychat
```
Put Caddy or nginx in front for HTTPS (forward `Upgrade`/`Connection` headers for WebSockets),
or use Coolify/Dokku as a PaaS layer.

## Not suitable as-is
DigitalOcean App Platform, Google Cloud Run, Koyeb free: none of them has a persistent disk (Cloud Run also caps WebSockets at 60 min).
To use them, move to Postgres (Neon/Supabase) + object storage + the Socket.IO Redis adapter.

## Backups
Use [Litestream](https://litestream.io) to stream `/data/sillychat.db` to S3-compatible storage. Pin a version and **test a restore**.
Back up `/data/uploads` separately (e.g. `rclone` cron).
