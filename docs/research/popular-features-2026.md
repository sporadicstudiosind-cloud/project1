# Popular chat features, 2025-2026, and SillyChat gaps

Research date: 2026-11-25. Read-only pass over code and specs; one file written.

## Method and limits

- **Popularity is not measured here.** No 2025-26 per-feature usage survey for these apps turned up. Pew's 2025 work covers social media and teen app use, not messaging features. The usage numbers below are the only hard data points, and they are from different populations and years.
- **Ranking** = how many of the 8 apps ship the feature, how central it is to the app's own announcements, and how much usage evidence exists. Treat the ranking as informed judgment.
- **Fact-check status.** `[1 src]` marks a claim supported by one source. `[snippet]` marks a claim taken only from a search-result snippet, not a fetched page. blog.whatsapp.com could not be fetched from this session (DNS blocked by the session network policy), so WhatsApp claims rest on search snippets and the URL titles of WhatsApp's own posts.
- Claims from the prior research file `docs/research/features.md` are marked `[prior doc]` and were not re-verified in this pass.
- Dates in some search results are unclear (e.g., the GB News date "12/04/2026"). Those are not used as evidence.

## 1. Ranked feature table (about 15)

| # | Feature | Apps with it (from sources) | Evidence | Confidence |
|---|---|---|---|---|
| 1 | Group chats with @mentions and member roles | WhatsApp, Telegram, Discord, Slack, Teams, Messenger, Signal | WhatsApp Jan 2026 group update: member tags, text stickers, event reminders ([snippet] https://blog.whatsapp.com/level-up-your-whatsapp-group-chats-with-new-member-tags-text-stickers-and-more). Telegram Mar 2026 added member tags ([snippet] https://telegram.org/blog). Telegram Feb 2026: group ownership transfer when owner leaves ([snippet] https://telegram.org/blog/crafting-android-design-and-more?ln=r) | High |
| 2 | Voice messages | WhatsApp, Telegram, Messenger, Snapchat, iMessage | Snapchat users sent more than 2.5 billion voice notes in Q1 2025, up 650M+ year on year ([MediaPost](https://www.mediapost.com/research/1168/snapchat-users-send-billions-more-voice-notes-bolstering-apps-role-for-gen-z)) `[1 src]`. Messenger lists voice messages as standard ([Messenger features](https://www.messenger.com/features)). Messenger raised voice message length to 30 min ([TechCrunch via search](https://techcrunch.com/?p=2689544)) `[snippet]` | High |
| 3 | Voice and video calls | WhatsApp, Messenger, Telegram, Discord, Teams, Slack (huddles) | Messenger HD calling, AI video backgrounds, noise reduction ([PhoneArena](https://www.phonearena.com/news/facebook-messenger-adds-new-hd-calling-features-ai-video-backgrounds-more_id165055)) `[1 src]`. Teams video layout update Feb 2026 ([Microsoft Tech Community](https://techcommunity.microsoft.com/blog/microsoftteamsblog/what%E2%80%99s-new-in-microsoft-teams--february-2026/4497206)) | High |
| 4 | Polls | Telegram, WhatsApp, Signal, iOS Messages (via Apple), Teams | Telegram Mar 31 2026: new poll features ([snippet] https://telegram.org/blog). Signal group polls with E2E encryption, Nov 2025 ([AlternativeTo](https://alternativeto.net/news/2025/11/you-can-now-create-polls-in-signal-group-chats-with-full-end-to-end-encryption)) `[1 src]`. WhatsApp polls ([Omnichat, third-party](https://blog.omnichat.ai/whatsapp-features/)) `[1 src]` | High |
| 5 | Replies and threads | Slack, Discord, Teams, Telegram, WhatsApp (reply quote) | Discord threads launched 2021, auto-archive after 24h inactivity ([TechCrunch](https://techcrunch.com/2021/07/27/discord-threads)). Discord forum channels now on all server types ([Discord via search](https://discord.com/blog/introducing-the-community-server-cleanup-report-for-august-2025)) `[snippet]` | High |
| 6 | Reactions | Discord, Slack, Teams, Telegram, WhatsApp, Signal | Not independently sourced in this pass; baseline across apps. `[prior doc]` lists as shipped | Medium |
| 7 | Forwarding | All 8 | Core to consumer apps `[prior doc]`. Not separately re-verified | Medium |
| 8 | Pinned messages | Signal (Jan 2026), Slack, Discord, Telegram, WhatsApp | Signal pinned messages, max 3, admin-controlled `[prior doc]` (signal.org/blog/pinned-messages, not re-fetched) | Medium |
| 9 | Usernames (message without sharing phone number) | WhatsApp (reservations opened June 29, 2026), Signal (launched Feb 2024), Telegram | WhatsApp usernames 3-35 chars, not in a searchable directory, reservations open June 29 2026 ([TheNextWeb](https://thenextweb.com/news/whatsapp-usernames-reserve-phone-number-privacy); [TechRepublic](https://www.techrepublic.com/article/news-whatsapp-usernames-phone-number-privacy/)). Signal usernames ([TechCrunch, Feb 2024](https://techcrunch.com/2024/02/20/signal-now-lets-you-keep-your-phone-number-private-with-the-launch-of-usernames/)) | High (WhatsApp rollout is staged; availability varies) |
| 10 | Stickers, GIFs, custom emoji | WhatsApp, Telegram, Discord, Messenger, Slack | Telegram search across 100M+ emoji and stickers, May 2026 ([snippet] https://telegram.org/blog). WhatsApp stickers in several 2025 roundups ([WhatsApp blog titles](https://blog.whatsapp.com/new-feature-roundup-updates-to-stickers-calls-channels-status-and-more)) `[snippet]` | High |
| 11 | Channels / broadcast / communities | WhatsApp Channels, Telegram Channels and Communities, Discord servers, Slack channels | Telegram Communities linking groups, channels, bots, Jul 2026 `[snippet, 1 src]`. WhatsApp Channels in roundup titles `[snippet]` | Medium |
| 12 | AI assistant features (summaries, drafting, search) | Slack (Slackbot, Jan 2026 relaunch), Teams (Copilot, Meeting Recaps), Telegram (AI summaries, Jan 2026), WhatsApp (suggested replies, [GB News](https://www.gbnews.com/tech/whatsapp-5-new-features)) | Slack feature drops ([slack.com/blog/news/feature-drop-jan26](https://slack.com/blog/news/feature-drop-jan26)). Telegram AI summaries ([FoneArena](https://www.fonearena.com/blog/472367/telegram-channels-ai-summaries-instant-view-liquid-glass-interface-improvements.html)) `[1 src]`. **Usage is low:** YouGov 2026 found 67% of US adults had not used built-in AI messaging features in the prior month ([YouGov](https://yougov.com/en-us/articles/54176-how-americans-communicate-in-2026-the-rise-of-messaging-ai-trends)) | High on shipping, low on usage |
| 13 | Disappearing / ephemeral messages | Snapchat, Messenger (listed), Signal, Telegram (groups, Jul 2026) | Messenger features page lists them ([messenger.com/features](https://www.messenger.com/features)). Telegram ephemeral group messages ([snippet, 1 src](https://telegram.org/blog)). Commentary ties them to Gen Z appeal ([Leaders](https://leaders.com/news/social-media/how-gen-z-communicates/)) `[1 src, opinion]` | Medium |
| 14 | Message search across chats | All 8 | Telegram 100M-emoji search `[snippet]`. Universal baseline | High |
| 15 | Mobile and desktop sync, multi-account, device transfer | WhatsApp (multiple accounts, cross-platform transfer), Telegram, Signal | WhatsApp roundup "free up space, multiple accounts, cross-platform transfer" ([WhatsApp blog title](https://blog.whatsapp.com/new-feature-roundup-free-up-space-multiple-accounts-cross-platform-transfer-and-more?lang=id)) `[snippet]` | Medium |

Also observed, lower ranking: Drafts across chats (Teams quick view, March 2026, [Microsoft Tech Community](https://techcommunity.microsoft.com/blog/microsoftteamsblog/whats-new-in-microsoft-teams--march-2026/4506985)); Work object embeds and agents in Slack (Sept 2026, [Slack What's New](https://slack.com/whats-new)); Telegram on Apple Watch (June 2026, `[snippet, 1 src]`); Discord profile frames and Quest app (2026, [Discord blog tag](https://discord.com/tags/changelog)) `[snippet]`.

**Harm and safety signal:** Discord's AI moderation falsely banned about 8,000 users in July 2026 before accounts were restored ([eWeek](https://www.eweek.com/news/discord-ai-moderation-bug-wrongful-bans/)) `[1 src]`. Automated moderation is popular but needs appeals.

## 2. What SillyChat already has (confirmed by grep)

Confirmed in `client/src` (file names are from the grep):
- DMs, groups, folders/filters: `components/sidebar/sidebarPrefs.ts`, `Sidebar.tsx`
- Replies and threads, reactions, edit/delete, mentions: `MessageItem.tsx`, `MentionPopup.tsx`
- Forwarding: `components/ForwardDialog.tsx`
- Pins: `components/PinnedBar.tsx`; stars/saved: `chat/MessageMenu.tsx`
- Archive: `ConvMenu.tsx`, `Sidebar.tsx`
- Voice messages: `components/VoiceRecorder.tsx`
- Polls, uploads, lightbox: `chat/Lightbox.tsx`, `MessageExtras.tsx`
- GIFs: `gifApi.ts` (and `server/src/gifs.js`, `worker/src/gifs.ts`)
- Search: `components/SearchModal.tsx`; quick switcher: `shell/QuickSwitcher.tsx`
- Blocking: `components/BlockedUsers.tsx`
- Notifications, in-app pings, desktop/sound, DND schedule: `notifications/*`, `InAppPings.tsx`
- Drafts: `drafts.ts`; markdown: `markdown.tsx`; emoji picker: `chat/emojiData.ts`
- Custom status: `settings/CustomStatusEditor.tsx`
- Themes: `theme.ts`, `settings/AppearanceSection.tsx`
- PWA: `pwa.ts`
- Admin roles, moderation, blocklist: `components/admin/*` (ModerationTab, RolesTab, BlocklistTab)
- Slow mode, read receipts, typing, presence: referenced in SPEC docs and `realtime.ts`, `wsTransport.ts` (not re-read line by line)

Not verified and to be checked before claiming: per-chat mute (the notification-level logic in `docs/SPEC-v3.md` suggests it exists), chat export (`SettingsLauncher.tsx` matched "export", unclear), discover/suggested people (listed by the requester, not re-checked).

## 3. SillyChat gap list

Grep results: no scheduled-send code (only a DND schedule and announcement scheduling in `docs/SPEC-v3.md:62`), no translation, no ephemeral messages (matches for "expires"/"disappear" were unrelated), no call code (only `VoiceRecorder.tsx` uses media capture), no stickers, no chat lock or passcode, no channels or communities, no 2FA/TOTP/passkey code, no link previews (GIF code only), no AI features.

Effort is for React + Cloudflare Workers + D1 + Durable Objects on the free plan. Sizes: S = under 1 day, M = 2-4 days, L = over a week. Free-plan limits and product allowances change, so check current Cloudflare pricing before building anything.

| Gap | Popular in | Effort | Free-plan / cost / safety caveats |
|---|---|---|---|
| **Voice and video calls** | WhatsApp, Messenger, Discord, Teams | L | Peer-to-peer WebRTC is free but fails on strict NATs without TURN. TURN/relay (e.g., Cloudflare Realtime/Calls) has usage-based billing; check current free allowance before relying on it. Needs signaling via a Durable Object. Consent and recording-disclosure rules apply. |
| **Scheduled send** | Commonly in Slack, Telegram, Messenger-type apps (not re-verified per app) | M | A Durable Object alarm can fire the send; free plan supports DO alarms with SQLite storage. Caveat: the sender's client must be able to cancel. Rate-limit to avoid spam. |
| **Link previews** | Slack, Discord, Telegram, WhatsApp, Teams | M | Server-side fetching of user URLs is an SSRF risk unless hardened (block private IP ranges, redirect limits, size caps). Free plan has a per-request subrequest cap, so fetch lazily. Privacy: the server reveals that a link was shared. |
| **Stickers / sticker packs** | WhatsApp, Telegram, Discord, Messenger | S-M | Store images in R2 (free tier has storage and operation limits) or D1 blobs (not recommended). Caveat: user uploads need moderation (NSFW) and size caps. |
| **Translation** | Telegram, Teams, Slack (not re-verified per app) | M | Workers AI has a free daily allowance (verify current limit). Caveat: message text goes to a model; make it opt-in per message and disclose it. |
| **AI summaries / catch-up** | Slack, Teams, Telegram | M-L | Same Workers AI caveats. Usage is low (YouGov, 67% of US adults had not used AI messaging features in a month). Opt-in only. |
| **Passkeys / TOTP 2FA** | Telegram (login features), WhatsApp, Signal (PIN) | M | WebAuthn works on free plan; TOTP needs secret storage encrypted at rest. Caveat: account recovery flow is the hard part. Lockout risk for admins. |
| **Disappearing / ephemeral messages** | Snapchat, Messenger, Signal, Telegram (groups) | M | DO alarm deletes rows, but screenshots, caches, backups, and logs can keep copies. Users may assume guarantees the app cannot make. `[prior doc]` recommends skipping. Label clearly if built. |
| **Channels / broadcast** | WhatsApp Channels, Telegram Channels, Discord | M-L | One-to-many with roles and follower lists. Caveat: fan-out writes to D1 scale poorly on the free plan; use a DO per channel and a read-only cursor. Spam and impersonation moderation needed. |
| **Chat lock / passcode** | WhatsApp (chat lock, Omnichat) | S | Client-side only is not real protection; say so in the UI. Store only a salted hash if a PIN is used. |
| **Message requests from strangers** | Discord, Meta apps `[prior doc]` | M | Needs a new state (pending) and block/report hooks. Abuse surface increases. |
| **Usernames separate from display names** | WhatsApp (June 2026 reservations), Signal, Telegram | M | Unique index in D1 with reservation rules. Caveat: impersonation of public figures; reserve official-looking names. |
| **Chat export (download history)** | Common (not re-verified per app) | S | Export includes other users' messages; scope to the requester's own data or to admin-approved exports. Mind data-subject rights rules. |
| **Message translation or scheduled reminders for chats** | Mixed | S-M | Lower priority; see above. |

Already present, not gaps: per-chat notification levels (verify), archive, pins, stars, polls, GIFs, search, folders, blocking, forwarding, voice messages, and themes.

## 4. Suggested priority (free plan, low risk first)

1. Stickers (S-M): cheap, high visibility, moderation caveat.
2. Scheduled send (M): DO alarm, low privacy risk.
3. Link previews (M): needs SSRF hardening first.
4. Passkeys (M): security improvement, not a feature users ask for by name.
5. Chat export (S): trust and compliance.
6. Voice/video calls (L): highest demand, highest cost and complexity. Defer until TURN allowance is confirmed.

Defer: ephemeral messages (guarantees cannot be kept), AI summaries/translation (opt-in and usage low), channels (scale and moderation).

## 5. Sources

Official product posts and changelogs (fetched or seen as search results):
- WhatsApp blog: https://blog.whatsapp.com/level-up-your-whatsapp-group-chats-with-new-member-tags-text-stickers-and-more (snippet only; fetch blocked)
- WhatsApp blog roundups (titles only): https://blog.whatsapp.com/new-feature-roundup-updates-to-stickers-calls-channels-status-and-more ; https://blog.whatsapp.com/new-feature-roundup-updates-to-group-chats-events-calls-channels-and-more ; https://blog.whatsapp.com/new-feature-roundup-free-up-space-multiple-accounts-cross-platform-transfer-and-more?lang=id
- Telegram blog index: https://telegram.org/blog (2026 posts seen as snippets: AI summaries, Android redesign, March/May/June/July/August 2026 updates)
- Telegram Android redesign post: https://telegram.org/blog/crafting-android-design-and-more?ln=r
- Discord update posts (titles and snippets): https://discord.com/blog/discord-update-september-25-2026 ; https://discord.com/blog/discord-update-march-24-2026-changelog ; https://discord.com/blog/discord-update-june-25-2026-changelog ; https://discord.com/blog/discord-update-august-11-2026-changelog
- Discord changelog tag: https://discord.com/tags/changelog
- Discord community cleanup report (Aug 2025): https://discord.com/blog/introducing-the-community-server-cleanup-report-for-august-2025
- Slack feature drop Jan 2026: https://slack.com/blog/news/feature-drop-jan26
- Slack What's New: https://slack.com/whats-new
- Microsoft Teams monthly posts: https://techcommunity.microsoft.com/blog/microsoftteamsblog/what%E2%80%99s-new-in-microsoft-teams--february-2026/4497206 ; https://techcommunity.microsoft.com/blog/microsoftteamsblog/what%E2%80%99s-new-in-microsoft-teams--march-2026/4506985 (listed as .../whats-new-in-microsoft-teams--march-2026/4506985) ; https://techcommunity.microsoft.com/blog/microsoftteamsblog/whats-new-in-teams--may-2026---build-edition/4524613
- Signal blog on usernames: https://signal.org/blog/phone-number-privacy-usernames/
- Messenger features: https://www.messenger.com/features

Tech press:
- TechCrunch, Discord threads (2021): https://techcrunch.com/2021/07/27/discord-threads
- TechCrunch, Signal usernames (Feb 2024): https://techcrunch.com/2024/02/20/signal-now-lets-you-keep-your-phone-number-private-with-the-launch-of-usernames/
- TechCrunch, Discord forum/threads (May 2025): https://techcrunch.com/2025/05/23/discord-seeks-to-solve-a-problem-that-it-created/
- BleepingComputer, WhatsApp usernames: https://bleepingcomputer.com/news/security/whatsapp-rolls-out-usernames-to-help-users-hide-their-phone-number
- TheNextWeb, WhatsApp usernames (June 29, 2026): https://thenextweb.com/news/whatsapp-usernames-reserve-phone-number-privacy
- TechRepublic, WhatsApp usernames: https://www.techrepublic.com/article/news-whatsapp-usernames-phone-number-privacy/
- TechRepublic, Teams AI upgrades: https://www.techrepublic.com/article/news-microsoft-teams-updates-february-2026/
- PhoneArena, Messenger HD calls: https://www.phonearena.com/news/facebook-messenger-adds-new-hd-calling-features-ai-video-backgrounds-more_id165055
- eWeek, Discord AI moderation false bans: https://www.eweek.com/news/discord-ai-moderation-bug-wrongful-bans/
- FoneArena, Telegram AI summaries: https://www.fonearena.com/blog/472367/telegram-channels-ai-summaries-instant-view-liquid-glass-interface-improvements.html
- AlternativeTo, Signal polls (Nov 2025): https://alternativeto.net/news/2025/11/you-can-now-create-polls-in-signal-group-chats-with-full-end-to-end-encryption
- MacRumors, iOS 26 Messages features (June 2025): https://www.macrumors.com/2025/06/11/ios-26-new-messages-app-features/
- GB News, WhatsApp features (date ambiguous): https://www.gbnews.com/tech/whatsapp-5-new-features

Surveys and usage data:
- MediaPost, Snapchat voice notes Q1 2025: https://www.mediapost.com/research/1168/snapchat-users-send-billions-more-voice-notes-bolstering-apps-role-for-gen-z (1 source)
- YouGov, how Americans communicate in 2026: https://yougov.com/en-us/articles/54176-how-americans-communicate-in-2026-the-rise-of-messaging-ai-trends
- Pew Research, Americans' social media use 2025: https://www.pewresearch.org/internet/2025/11/20/americans-social-media-use-2025/ (no messaging-feature breakdown)
- Pew Research, teens and cross-platform use (Apr 2026 PDF): https://www.pewresearch.org/wp-content/uploads/sites/20/2026/04/PI_2026.04.15_Teens-Cross-Platforms_FINAL.pdf (WhatsApp teen use reported around 24% in a secondary write-up; not opened directly)
- Statista, US messaging services by age 2025: https://www.statista.com/statistics/1310687/us-top-messaging-services-by-age (listed, not opened)

Third-party (low weight, use with care):
- Omnichat, WhatsApp features 2026: https://blog.omnichat.ai/whatsapp-features/
- Leaders, how Gen Z communicates (opinion): https://leaders.com/news/social-media/how-gen-z-communicates/

Prior work: `/home/user/sillychat/docs/research/features.md`.
