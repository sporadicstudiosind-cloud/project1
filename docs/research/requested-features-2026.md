# Most-requested chat features (2024-2026) vs SillyChat

Research date: 2026-11-25. Method: WebSearch (standard mode) across platform feedback boards, forums, tech press and changelogs. Several direct fetches failed because the sandbox cannot resolve discord.com, bugs.telegram.org, dexerto.com and 9to5mac.com, so those sources are cited from search snippets only and marked as such. No source publishes a cross-app vote ranking that can be compared directly, so the ranking below is a judgment built from (a) how many major apps shipped the feature, (b) how often it shows up in public requests and complaints, and (c) how recently. Confidence labels:

- **[strong]** primary or reputable press source, read in search results with a clear date
- **[weak]** vendor blog, aggregator, localized forum page with vote counts, or search-snippet only
- **[bg]** background knowledge, not re-checked in this session

Prior work: `docs/research/features.md` (2026-11-23) already ranks a similar set and lists what was shipped in the "popular features sprint". This document extends it with the 2026 WhatsApp username rollout, the Cloudflare free-tier limits, and a per-feature effort estimate.

---

## 1. Ranked list of most-requested features

Rank reflects the combined signal described above. "SillyChat today" comes from the grep check in section 2.

| # | Feature | Evidence (sources in section 3) | Shipped in major apps? | SillyChat today |
|---|---|---|---|---|
| 1 | Edit sent messages | WhatsApp launched editing (15-minute window, one revision) in May 2023 [strong]. Google Messages / RCS editing spotted in beta, Mar 2026 [weak]. Android Authority reader wish list asks for cross-platform edit and unsend [weak]. | Yes: WhatsApp 2023, iMessage 2024 (up to 5 edits in 15 min) [strong] | Has it (edit/delete) |
| 2 | Forward messages | Discord rolled out forwarding globally in 2024; forwards capped at 5 recipients and show a "forwarded" label [strong]. Teams added links back to the original message on forward [weak]. | Yes: Discord 2024, Teams, Google Chat [strong/weak] | Has it (`ForwardDialog.tsx`) |
| 3 | Hide phone number / usernames | Signal usernames: beta Feb 2024, general rollout Mar 2024 [strong]. WhatsApp usernames began rolling out 29 Jun 2026, staged, with a reserved-name flow and no in-app search [strong]. | Yes: Signal 2024; WhatsApp 2026 (staged) | Partial. Usernames exist; there is no phone-number concept in a web app, so the privacy goal is mostly met |
| 4 | Delete private / direct chats | Teams feedback portal: a request to delete private chat threads reportedly drew about 20,000 votes; Microsoft agreed to add it [weak, snippet from Windows Central]. | Teams: agreed, timing unclear [weak] | Unverified. Archive exists; hard delete of a 1:1 thread not confirmed by grep |
| 5 | Reply to a specific message / threads | Teams "reply to a specific message" is cited as a top-voted item that shipped [weak]. Threads and multi-emoji reactions shipped in Teams [weak]. | Yes: Teams, Slack, Discord, Telegram [bg] | Has replies and threads |
| 6 | Notification control: keyword alerts, quiet hours, per-chat mute | Telegram bug board asks for keyword-based notifications [weak, snippet]. A 2026 vendor blog ranks notification reliability as the top messaging-app complaint [weak, unstar.app]. | Partly. Keyword alerts are common in Telegram-style clients [bg] | Mute exists (`mute` in 284 hits). Keyword alerts and quiet hours not found |
| 7 | Control who can reach you: message requests, "who can message me" | WhatsApp added a "Who can message me" privacy option, Nov 2025 [weak, green-api roundup]. Spam complaints reportedly tripled since 2023 [weak, unstar.app]. | Yes: Discord, Meta, WhatsApp [strong/weak] | Blocking and reports exist. No message-request or stranger gate (grep: 0 hits) |
| 8 | Polls, including quizzes | Telegram users ask for poll and quiz features, single and multiple choice (June 2025 post) [weak, snippet]. Google Messages wish list includes polls [weak]. | Yes: Telegram, WhatsApp, iOS 26 Messages [strong/weak] | Has polls. Quiz mode not found |
| 9 | Chat organization: folders, sections, archive | Teams shipped custom chat sections [weak]. G2 summaries cite channel clutter and missed replies as the main Slack complaint [weak]. Discord's 2025 feedback thread cites "conversation organization" [weak, unverified]. | Yes: Teams sections, Telegram folders [weak/bg] | Has folders, archive, pins |
| 10 | Scheduled messages (send later) | Not re-verified in this session. Common request in Telegram and in Teams-style tools [bg]. | Yes in Telegram and several business tools [bg] | None (grep: 0 hits) |
| 11 | In-chat message translation | WhatsApp message translation listed among recent updates in a 2025 roundup [weak, latestly/beebom roundups]. | Yes: WhatsApp, Google Messages [weak] | None. "translate" only appears in CSS |
| 12 | Voice and video calls | Expected in WhatsApp, Discord, Teams, Telegram [bg]. Cloudflare Realtime offers 1,000 GB per month of TURN/SFU egress, shared, then $0.05/GB [strong, Cloudflare pricing]. | Yes [bg] | None. Voice messages only |
| 13 | Link previews | Universal in consumer apps [bg]. Not a headline request, but a frequent "why doesn't this show a preview" complaint [bg]. | Yes [bg] | None (grep: 0 hits) |
| 14 | Stickers and custom emoji | Discord's Nov 2025 changelog adds an emoji editor for larger images [weak, snippet]. Google Messages users request chat backgrounds and polls [weak]. | Yes: Discord, Telegram, WhatsApp [bg] | GIFs yes; stickers and custom emoji none (grep: 0 hits) |
| 15 | Passkeys and 2FA | Passkey adoption is a recurring security expectation. Prior research cites a May 2026 FIDO figure of about 5B passkeys [weak, survey-stated, see features.md]. | Yes: most major apps offer 2FA [bg] | None. grep for 2fa, totp, passkey, webauthn: 0 hits |
| 16 | Self-service data export | Common in GDPR-era complaints and in privacy reviews [bg]. | Yes: WhatsApp, Telegram, Signal [bg] | Not confirmed. A grep for "export" matches the word in unrelated code, so this needs a manual check |

Features considered and deprioritized (also in `features.md`):

- **Disappearing messages**: shipped in Signal and WhatsApp [bg]. Hard to guarantee deletion in a web client (screenshots, caches, backups). Defer.
- **AI summaries and AI translation as headline features**: the 2026 YouGov figure cited in `features.md` says 67% of US users had not used built-in AI messaging features in the past month. Treat as a nice-to-have, not a top request.
- **Threads/forums**: partly covered by replies and threads. The Slack and Discord experience suggests it is expensive to do well.

---

## 2. What SillyChat lacks, with effort and caveats

Effort is for a solo developer on React (client) plus Cloudflare Workers, D1, Durable Objects (ChatHub), all on the free plan. S = under a day, M = a few days, L = a week or more.

### Gaps (ordered by user value per effort)

| Gap | Effort | What it takes | Cost and safety caveats |
|---|---|---|---|
| Keyword notifications and quiet hours | S | Extend the existing mentions pipeline (`worker/src/mentions.ts`). Store a per-user keyword list and quiet-hours window in D1. Apply at push time. | Keyword matching runs on plaintext the server already sees. Timezone handling is the main bug source. Add a per-user keyword cap. |
| Quiz polls (correct answer, timer) | S | Add a `kind` and `answer` field to the existing poll schema. | Low risk. Cap option count. |
| Stickers and custom emoji | S-M | Upload path already exists. Add a sticker or emoji table and picker. | Storage: D1 free plan caps the database at 500 MB (per the Cloudflare D1 limits page, verify). Wrangler config notes a 1.5 MB per-file limit on the D1 storage driver. Moderation is required for uploaded images (the existing `moderation.ts` can gate them). |
| Self-service data export | S-M | Async job: a DO alarm reads the user's rows and writes JSON to storage, then notifies the user. | Reading all of a user's rows uses the D1 rows-read budget (5M per day). Rate-limit to one export per user per day. Never export other users' messages. |
| Scheduled messages | M | Store `send_at` per message. Use a Durable Object alarm (ChatHub or a dedicated DO) to deliver. Show "scheduled" in the composer. | Alarms and storage write rows: each scheduled message costs a D1 write when stored and again when sent. Enforce a per-user cap on pending messages. Time zone display must be explicit. |
| Message requests (stranger gate) | M | New `request` state per conversation, accept or decline UI, and server-side check in the message send route (`worker/src/routes`). | Affects abuse handling. Must not leak whether a user exists. Pair with the existing report and block flow. |
| Passkeys (WebAuthn) and TOTP 2FA | M | Use a WebAuthn server library (Workers-compatible). Store credentials and TOTP secrets encrypted in D1. Add recovery codes. | Lockout risk is the main safety issue: require recovery codes before enabling. Encrypt TOTP secrets with a server key, not plaintext. |
| Link previews | M | Server-side fetch of user-supplied URLs with an allowlist-free SSRF guard: block private IP ranges, re-check every redirect, cap time and bytes, cache results. | SSRF is the serious risk. The Workers runtime does not fully prevent fetching internal names, so validate resolved targets and redirects. Each preview costs subrequests (the Workers free plan caps subrequests per invocation; verify current number). Preview fetches also reveal the server to third-party sites, so offer a per-user toggle. |
| Message translation | M | Call Workers AI (free daily allocation, verify current size) or an external API with a server key. Cache translations in D1. Translate on demand, not on send. | Each call costs neurons or money. Put a per-user daily cap. Message text leaves the platform when a third-party provider is used. Make it opt-in and say so. |
| Disappearing messages | M | Expiry field plus DO alarm sweep. | Deletion cannot be guaranteed (screenshots, caches). Label it as "hide after time", not as a guarantee. Deferred in `features.md` for this reason. |
| Voice and video calls | L | Cloudflare Realtime SFU for group calls (or peer-to-peer WebRTC for 1:1 with STUN). Signaling over the existing ChatHub WebSocket. Permissions per conversation. | Egress is the cost driver. Cloudflare's free allowance is 1,000 GB per month shared between TURN and SFU, then $0.05/GB [strong]. A 1:1 call usually avoids TURN, but some networks need it (no exact rate found). Abuse: unsolicited calls need the same gating as message requests. Call audio and video are an extra privacy surface. |

### Already covered (no action)

Edit, delete, forward, replies and threads, reactions, mentions, pins, stars, polls, archive, folders, blocking, reports, mute, drafts, GIFs, voice messages, read receipts, presence, typing, username change, admin moderation.

### Cloudflare free-plan constraints that shape every item above

- **D1 (Workers Free)**: 5 million rows read and 100,000 rows written per day, 5 GB total storage, 500 MB max database, 10 databases per account. Limits reset at 00:00 UTC [strong, Cloudflare D1 pricing and limits pages, via search]. A Cloudflare changelog post (dated 2026-09-01 in its URL) says D1 now fails queries on the free plan once the daily row limits are exceeded [strong by title, text not fetched]. A limit hit means chat stops working for that day, not just slows down. Budget reads for fan-out, history loads and exports.
- **Durable Objects (Workers Free)**: SQLite-backed objects only (key-value storage is paid), 100,000 requests per day, and the same 5M rows read / 100K rows written / 5 GB daily and storage caps as D1 [strong, Cloudflare DO pricing page via search]. Up to 100 DO classes per account. Each WebSocket message may count toward the request limit; verify the current ratio before sizing the chat hub [bg].
- **Realtime TURN/SFU**: 1,000 GB per month free, shared, then $0.05/GB [strong].
- **R2**: the wrangler config notes R2 may need a card to enable. Treat file storage on R2 as unavailable on the free plan until confirmed, and keep the D1 file store (at or under 1.5 MB per file) as the default [strong in config, bg on card requirement].
- **Workers AI**: the config describes a free daily allocation. Size not confirmed in this session. Translation and moderation both depend on it.

---

## 3. Sources

Fetched or read in full:

- [Cloudflare D1 pricing and limits](https://developers.cloudflare.com/d1/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits): read via search snippets only (the mirror domain returned text). Treat numbers as "as of search", recheck before relying on them.
- [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing) and [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/index.md): search snippets.
- [Cloudflare D1 free-tier limit enforcement changelog](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/): title and snippet only.
- [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/pricing/) and [Realtime TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/): search snippets.

Cited from search results (snippets read, page not fetched unless noted):

- [Meta: edit WhatsApp messages (May 2023)](https://about.fb.com/news/2023/05/edit-whatsapp-messages/) [strong]
- [TechCrunch: WhatsApp 15-minute edit limit (May 22, 2023)](https://techcrunch.com/2023/05/22/whatsapp-now-lets-you-edit-messages-with-a-15-minute-time-limit) [strong]
- [CNN: WhatsApp message editing (May 23, 2023)](https://amp.cnn.com/cnn/2023/05/23/tech/whatsapp-message-editing) [strong]
- [TechCrunch: Signal usernames launch (Feb 20, 2024)](https://techcrunch.com/2024/02/20/signal-now-lets-you-keep-your-phone-number-private-with-the-launch-of-usernames/) [strong]
- [AlternativeTo: Signal usernames to everyone (Mar 2024)](https://alternativeto.net/news/2024/3/signal-is-rolling-out-usernames-to-everyone-eliminating-the-need-for-phone-number-sharing) [strong]
- [TechRepublic: WhatsApp usernames](https://www.techrepublic.com/article/news-whatsapp-usernames-phone-number-privacy/) [strong]
- [TheNextWeb: WhatsApp usernames reserve (Jun 29, 2026)](https://thenextweb.com/news/whatsapp-usernames-reserve-phone-number-privacy) [strong]
- [Apple Insider: WhatsApp username system (Jun 29, 2026)](https://appleinsider.com/articles/26/06/29/whatsapps-new-username-system-keeps-phone-numbers-private-by-design) [strong]
- [Beebom: Discord message forwarding rolls out](https://beebom.com/discord-message-forwarding-rolls-out) [strong]
- [Discord support: Message Forwarding](https://support.discord.com/hc/en-us/articles/24640649961367-Message-Forwarding) [strong, snippet]
- [Discord support: where to submit feature requests](https://support.discord.com/hc/en-us/articles/213490807-Where-can-I-submit-Feature-Requests-Feedback-and-Suggestions) [strong]
- [Discord forum: "New forwarding messages feature: Why is it unsafe?"](https://support.discord.com/hc/nl/community/posts/26897897951895-New-forwarding-messages-feature-Why-is-it-unsafe) [weak, user post]
- [Discord forum: "Soundboard Additional Default Sounds" (community topic with vote counts)](https://support.discord.com/hc/en-us/community/topics/5326426734615-Community-Features) [weak, vote counts from localized pages]
- [Dexerto: Discord rolls out highly requested features after asking users for ideas](https://www.dexerto.com/entertainment/discord-rolls-out-huge-batch-of-highly-requested-features-after-asking-users-for-ideas-3410116/) [weak: fetch blocked; the "3,000 responses" and group DM cap figures come from a search summary and are unverified]
- [Discord blog: Discord update, 6 Nov 2025 changelog (emoji editor)](https://discord.com/blog/discord-update-november-6-2025-changelog) [weak: snippet only]
- [Discord blog: Discord patch notes, 3 Sep 2025 (pin cap 50 to 250)](https://discord.com/blog/discord-patch-notes-september-3-2025) [weak: snippet only]
- [Telegram bug and suggestion board](https://bugs.telegram.org/suggestions) [weak: fetch blocked. Items seen in snippets: poll and quiz (June 2025), keyword notifications, folder icons, AI opt-out, fast-forward in the audio player]
- [Neowin: top features people want in Microsoft Teams](https://www.neowin.net/news/here-are-the-top-5-features-people-still-want-in-microsoft-teams/) [weak, aggregator]
- [Windows Central: Teams will let you delete private chats](https://windowscentral.com/microsoft-teams-will-finally-let-you-delete-private-chats) [weak, snippet]
- [Windows Report: Teams forwarded message links](https://windowsreport.com/?p=1472036) [weak, snippet]
- [Microsoft Tech Community: What's new in Microsoft Teams, Oct 2025](https://techcommunity.microsoft.com/t5/microsoft-teams-blog/what-s-new-in-microsoft-teams-october-2025/ba-p/4465345) [strong, snippet]
- [G2: Slack reviews](https://www.g2.com/products/slack/reviews) [weak, aggregated review summaries]
- [Slack: Feature Drop, Dec 2025](https://slack.com/blog/news/feature-drop-dec25) [strong, vendor]
- [Android Authority: Google Messages wanted features 2026](https://www.androidauthority.com/google-messages-wanted-features-2026-3715768/) [weak, reader poll with small samples]
- [Android Authority: Google Messages missing features 2026](https://www.androidauthority.com/google-messages-missing-features-2026-3658688/) [weak]
- [9to5Google: new Google Messages features (Aug 2026)](https://9to5google.com/2026/08/08/new-google-messages-features/) [weak, snippet]
- [Unstar.app: messaging app complaints 2026](https://unstar.app/blog/messaging-app-reviews-whatsapp-telegram-signal-imessage-2026) [weak, vendor blog, no method]
- [Reddit Chat changes thread (r/redditchat mirror, May 2025)](https://reddit.zackpollard.pro/r/redditchat/comments/1kqkuc3/whats_new_in_reddit_chat) [weak, mirror]
- [Signal community forum: Feature Requests category (archived)](https://webcf.waybackmachine.org/web/20240703034647/https://community.signalusers.org) [weak, 2024 snapshot, unofficial forum]
- [Signal pinned messages (cited by prior research)](https://signal.org/blog/pinned-messages) [cited in features.md, not re-fetched]

Internal references:

- `/home/user/sillychat/docs/research/features.md` (2026-11-23)
- `/home/user/sillychat/docs/SPEC-v2.md` through `SPEC-v4.md` (feature contracts; confirm shipped status against code, not spec)
- Code checks (grep across `client/src`, `server/src`, `worker/src`): `ForwardDialog.tsx`, `ConvMenu.tsx` (archive), `worker/wrangler.jsonc` (D1, DO, AI bindings, R2 note)

## Limits of this research

- Discord, Telegram, 9to5Mac and Dexerto could not be fetched from this sandbox. Their claims rest on search snippets. To verify, allow those hosts and re-run the fetches.
- No public cross-app vote data was comparable. Rankings are judgment calls, not measured demand.
- Several "shipped" claims for scheduled messages, voice calls and link previews are background knowledge ([bg]) and were not re-checked this session.
- Cloudflare numbers come from search snippets and a mirror domain. Check the official pricing pages before committing to a design that depends on a limit.
