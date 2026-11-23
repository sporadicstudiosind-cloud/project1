# Hosting research (consolidated, 2026-11-23)

Two independent researchers; findings cross-checked. Note: most official pricing hosts were **not reachable**
from the build sandbox, so many prices come from search snippets of official pages or third-party sources.
Anything marked ⚠️ is single-source or conflicting — confirm on the live pricing page before committing.

Workload: one long-running Node process, persistent WebSockets, SQLite + uploads on a persistent disk → **needs a
persistent volume and must run as exactly one instance.**

| Platform | WebSockets | Persistent disk for SQLite | Entry cost (late 2026) | Verdict |
|---|---|---|---|---|
| **Fly.io** | Yes; proxy sends GoAway before autostop (2026 changelog) | Volumes (one host, no replication) | Pay-as-you-go. shared-cpu-1x 256MB ≈ $2.19/mo ⚠️ (Oct 2026 price update), volume ≈ $0.15/GB-mo ⚠️ billed while stopped | ✅ Best managed fit. **Disable autostop**. |
| **Railway** | Works, no documented limit ⚠️ | Volumes; Hobby cap reportedly 5 GB ⚠️ | Hobby $5/mo incl. $5 usage; volume ≈ $0.15/GB-mo | ✅ Easiest git-push path |
| **Render** | Yes; no fixed timeout, drops on deploy/replace | Paid only; disk ⇒ single instance | Starter ≈ $7/mo ⚠️ + disk ≈ $0.25/GB-mo ⚠️. Free tier sleeps after 15 min & has no disk | ✅ (paid) / ❌ free |
| **Hetzner VPS (+ Coolify/Dokku)** | Full VM | Local disk | 2026 price rises (Apr + Jun); CX22 ≈ €4.49 ⚠️; new orders restricted in autumn 2026 ⚠️ | ✅ Cheapest per resource if orderable; you own ops |
| **Oracle Always Free** | Full VM | 200 GB block pool ⚠️ | $0; A1 limits reportedly cut Jul 2026 ⚠️ | ⚠️ Free but reclamation/policy risk |
| **AWS Lightsail** | Full VM | Block storage | $3.50/mo IPv6-only, $8 with IPv4 (snippet) | ✅ VM option |
| **Northflank** | Not verified | Volumes (not in free allowance) | Free up to $20/mo of resources ⚠️ | Possible |
| **Koyeb** | — | Free instance: **no volumes**, scales to zero after 1h | Reportedly acquired by Mistral (Feb 2026) ⚠️ | ❌ for this app |
| **DigitalOcean App Platform** | Yes | **No persistent disk** (ephemeral FS) | — | ❌ unless you switch to Postgres + Spaces |
| **Google Cloud Run** | Yes but max 60-min request timeout → forced reconnect | **No persistent disk**; per-instance FS | — | ❌ for SQLite |

## Where the sources disagreed
- Fly new-account trial (third-party says yes; Fly docs say PAYG only).
- Hetzner's 2026 increase magnitude and current CX prices.
- Railway: whether volume cost counts against the $5 Hobby credit; Free plan $0 vs $1.
- Render disk $0.25/GB and Fly volume $0.15/GB are each effectively single-source.

## Backups
- **Litestream**: maintained in 2026 and fits a single-instance SQLite app (continuous replication to S3-compatible storage).
  One respected blogger advised holding off on 0.5.0, so pin the version and **test restores**.
- **LiteFS**: LiteFS Cloud discontinued; OSS project slow. Not recommended for new projects.

## If you outgrow one instance
Swap SQLite for Postgres (Neon free: 1 GB/project, scales to zero after 5 min; Supabase free: 500 MB, pauses after 7 days idle)
or Turso/libSQL (reportedly joining Supabase ⚠️), and add the Socket.IO Redis adapter for multi-instance fan-out.
