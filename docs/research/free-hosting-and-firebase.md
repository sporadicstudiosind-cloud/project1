# Free hosting & Firebase (research, 2026-11-23)

Researched by a Haiku agent and reviewed. firebase.google.com and docs.oracle.com were **not reachable** from the build
sandbox, so most facts come from search snippets of official pages. ⚠️ = single-source or conflicting.

## Truly free hosting that runs SillyChat unchanged
SillyChat needs an always-on process, a persistent disk (SQLite + uploads), WebSockets and outbound HTTPS (OpenRouter).

| Option | Runs unchanged? | Catch |
|---|---|---|
| **Oracle Cloud Always Free (Ampere A1)** | ✅ Best free fit | A1 allowance reportedly cut to 2 OCPU / 12 GB from Aug 2026 ⚠️. **Idle reclamation**: if 7-day p95 CPU, network and memory are all under 20%, Oracle may reclaim the VM, and a quiet chat server can trip that. Signup friction. |
| **Google Cloud e2-micro (always-free)** | ✅ | us-west1/us-central1/us-east1 only, 30 GB disk, **1 GB/month egress**, so put uploads on Cloudflare R2/Backblaze B2 or keep media small. Card required. |
| AWS (new accounts after 2025-07-15) | Temporarily | Credits-based free plan, up to $200 for ~6 months, then paid ⚠️ |
| Azure free account | Temporarily | B1S VM free for 12 months |
| Render free | ❌ | Sleeps after 15 min, no disk, so data is wiped on restart |
| Koyeb free | ❌ | Scales to zero (kills sockets), no volumes |
| Hugging Face Spaces | ❌ | Sleeps after 48 h; persistent storage is paid |
| Deno Deploy, Cloudflare Workers | ❌ (rewrite) | Cloudflare *can* host chat on Durable Objects (free tier has SQLite-backed DOs, 5 GB), but it's a rewrite away from Socket.IO, with a 10 ms CPU and 100k req/day cap |
| Glitch | ❌ | Shut down project hosting July 2025 |
| Fly.io | ❌ | No free tier for new orgs (trial only ⚠️) |

**Recommendation:** Oracle A1 or GCP e2-micro, running the existing Docker image (`docs/DEPLOY.md` → Option D),
plus Litestream backups to a free object-storage tier. Counterpoint: on free VMs you run the OS, TLS, updates and backups
yourself, and the provider can change terms (Oracle did in 2026). A $3–5/mo host (Fly, Railway) can be the cheaper choice
once you count your time.

## How SillyChat would work on Firebase
| SillyChat today | Firebase equivalent |
|---|---|
| Express auth + JWT cookie | Firebase Auth (email/password); `usernames/{name}` docs for unique handles; admin = custom claim `admin: true` |
| SQLite tables | Firestore: `users/{uid}`, `conversations/{cid}`, `conversations/{cid}/members/{uid}` (role, lastReadAt, lastDeliveredAt), `conversations/{cid}/messages/{mid}`, reactions subcollection, `userConversations/{uid}/{cid}` index |
| Socket.IO events | Firestore `onSnapshot` listeners (messages, conversation list) |
| Typing + presence | Realtime Database with `onDisconnect()` |
| Uploads folder | Cloud Storage for Firebase |
| Route authorization | Security Rules (`exists(.../members/$(request.auth.uid))`, `request.auth.token.admin`) |
| AI moderation | Cloud Function `onDocumentCreated(messages/*)` → OpenRouter (key in Secret Manager) → writes `moderation` field / hides |
| FTS5 search | No native full-text search: Algolia (or Typesense) extension |
| Static client | Firebase Hosting |

### The catch: it isn't free with this feature set
- **Cloud Functions need the Blaze (pay-as-you-go) plan.** Spark also blocks outbound calls to non-Google services, so the
  AI moderation trigger cannot run on the free plan.
- **Cloud Storage default buckets need Blaze** (per Firebase's Sept 2024 storage FAQ; non-Blaze projects lost access in Feb 2026 ⚠️ dates conflict).
- **Realtime Database Spark: 100 simultaneous connections max**, which caps presence/typing users.
- Firestore free: 1 GiB, **50k reads / 20k writes per day**. Chat listeners and per-member read receipts multiply reads and writes.
- Blaze still includes the free quotas, so a small app may cost about $0. Set a budget alert.

### Should we port?
Pros: no server to patch, managed auth/realtime/scaling, offline support.
Cons: a full rewrite of server *and* client data layer; proprietary lock-in (Rules, Functions, Firestore); per-operation
billing that punishes chat patterns; search needs a paid third party; admin "see everything" becomes Admin-SDK tooling.
**Verdict:** keep the Node/SQLite app on a free VM. A Firebase port only makes sense if you want zero server maintenance
and accept Blaze billing.
