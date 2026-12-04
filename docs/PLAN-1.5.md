# SillyChat 1.5 ("SillyChat Next"): plan

Status: **building** on branch `sillychat-next` (repo: sporadicstudiosind-cloud/project1; 1.4 backed up on branch `sillychat`). Written 2026-12-03.
Builders: Sonnet subagents at low effort, coordinated by one lead session.


## Owner decisions (2026-12-03): these override anything below

**Feature parity is non-negotiable.** Every 1.4 feature, setting, admin power and test ID must exist in 1.5: the same concepts with better execution and wrapping. The Phase 7 "pick 4–6" step is replaced by "all of 1.4, plus extras". Phase 0 produces `docs/1.4-INVENTORY.md`, and the QA phase checks it item by item.

**Look and brand**
- **Direction:** playful, bubbly and silly, but clean, modern, friendly and easy to use. Apple-style glassiness and polish: "stunning".
- **Logo:** refresh the current logo with cleaner shapes and a glass/gradient finish. No mascot.
- **Brand colour:** follows each user's theme. 1.4's accent stays the default.
- **Voice:** silly but clear in empty, loading and error states; Apple-plain where it matters (buttons, settings, destructive actions).
- **Sounds:** soft UI sounds (send, receive, ping), on by default, with a toggle.

**Layout (desktop-first; Chromebooks and laptops come first, phones must still be great)**
- **Panes:** an icon rail, a collapsible list sidebar and the main chat, Discord-like in structure.
- **Global top bar:** floating. It blends with the chat header, which shows avatar, name, members online, search-in-chat and pinned messages. Clicking the name opens a better chat info panel.
- **Dock:** a floating dock, normal or glass, that expands smartly on hover and replaces the cluttered toolbar. Some tools can live in the sidebar instead. **No keyboard shortcuts and no Ctrl+K palette.**
- **Floating user bar:** avatar with status picker, notifications bell and settings gear.
- **Sidebar:** every 1.4 feature, plus unread and mention pills, drag to reorder and live previews (last message, typing…), all smooth.
- **Messages:** bubbles, iMessage-style and grouped.
- **Glass:** adaptive. Full blur on strong devices; reduced on weak ones and in battery saver.

**Motion tiers:** a Settings choice of **Lite / Full / MAX**, which is not a theme.
- **Lite:** minimal motion and solid surfaces.
- **Full:** normal motion with adaptive glass.
- **MAX:** animations across the board and the cleanest, glassiest UI. Unlocked like 1.4 unlocks (achievements) or by an owner grant.

**Themes**
- About 25 regular themes, each with light and dark variants, more polished than 1.4's 22.
- **ULTRA** themes are proper, immersive themes: live scenes (particles, aurora, liquid glass, parallax) that react to typing and sending. They need all achievements or an owner grant.
- **At the 1.5 launch:** no reset (owner, Dec 2026). Everyone keeps their theme, grants and unlocks. New accounts start on the default theme.

**Screens**
- **Login:** an animated glass card over bubbly gradient blobs, with chat-style onboarding for sign-up.
- **Boot:** a refreshed logo that morphs and assembles, then theme-tinted liquid glass parts to reveal the app.
- **Shutdown (D1 cap hit):** a countdown to reset in the viewer's local time, plus an owner-set message. **No mini game.**

**Admin 2.0:** all 1.4 powers, plus the following.
- **Moderation:**
  - timed mutes and bans
  - warnings with strikes and auto-escalation
  - limit modes (per-user slow mode, read-only, media-blocked)
  - bulk actions (purge the last N messages, mass role change)
  - read-only impersonate view
- **Site:**
  - lockdown/maintenance mode
  - live feature kill switches
  - scheduled announcements and banners
  - DB budget controls (cap, auto-disable heavy features, manual shutdown)
- **Insights:**
  - user timeline
  - alt-account detection (shared device and IP hints; staff-only, audited)
  - live activity view
  - a better audit log with filters and undo
- **Pages:** People (users, roles, verify, trial), Reports & queue, DB usage & health, Site settings & themes/grants.
- **Defaults:** the owner has every power, admins most, mods the basics. All of it stays editable in Roles & powers.

**Rollout**
- Opt-in, per user: the owner flips a "Next access" switch in the admin user drawer.
- When the owner says so, 1.5 goes to everyone and 1.4 is removed.

**Priorities:** (1) cluttered toolbar, (2) slow/janky, (3) messy admin.

**Pace:** full speed, with parallel Sonnet agents at low effort, all gated by the design system and e2e tests.

## Ground rules

1. **Back up first.** The repo has no git remote, so all of SillyChat exists only in one cloud container. Before any rewrite, connect a GitHub repo and push `master`.
2. **Build beside the old app, not over it.** Work on a `next` branch and deploy as a second Worker (`sillychat-next`) on the same D1 database, so the current site stays up. Switch over when it's ready.
3. **Keep the API.** 1.5 is mainly a new client plus database savings. The server's routes stay compatible, and the existing e2e tests become the safety net for "fewer bugs".
4. **Everything stays cheap.** Free tiers only, tests run in the background, and agents never run `wrangler dev`.
5. **Agents get screenshots.** Their prompts include screenshots of the current app (Playwright, `docs/screenshots/1.4/`) so they know what is being replaced.

## The honest risk

A full UI rewrite done by low-effort agents tends to produce *more* bugs, not fewer. Two things keep that in check:

- **(a) Design system first, as a hard gate.** Phase 1 produces the tokens and primitives, and nothing else starts until they are frozen. This is what stops 10 agents from inventing 10 different button styles.
- **(b) Every phase must pass the current e2e suite**, with test IDs kept where possible, before it merges.

Skip either one and 1.5 ends up clunkier than 1.4.

## Phases

### Phase 0: groundwork (lead only)
- Connect the git remote, create the branch, set up the second Worker.
- Capture 1.4 screenshots for the agents.
- Measure baseline database usage: rows read per day, broken down by query.

### Phase 1: design language (1 agent, gate)
- **Tokens:** colour, type scale, spacing, radius, elevation, and a motion scale (durations plus 3 easing curves).
- **Primitives:** Button, IconButton, Input, Menu, Popover, Dialog, Sheet, Tabs, Toggle, Tooltip, Toast, Skeleton, Avatar, Badge.
- **Motion rules:** only `transform` and `opacity` are animated; respect `prefers-reduced-motion`; nothing longer than 250 ms.
- **Output:** `client/src/ds/` plus a `/ds` preview page. Lead reviews screenshots, then freezes it.

### Phase 2: shell (3 agents in parallel, separate files)
| Agent | Owns | Notes |
|---|---|---|
| Sidebar | `shell/Sidebar*` | Resizable and collapsible, sections (pinned / DMs / groups), unread pills, drag to reorder pins |
| Toolbar + header | `shell/Topbar*`, `chat/Header*` | Ctrl+K command palette replaces most icon buttons, so there's no overflow |
| Screens | `screens/*` | New login/register, boot/loading screen with a unique animation, skeletons everywhere, offline screen and "SillyChat is resting" shutdown screen |

### Phase 3: chat surface (2 agents)
- **Message list:** virtualised; new hover/long-press actions; smoother send, edit and delete animations.
- **Composer:** slash commands, drafts per chat, inline replies.

### Phase 4: admin panel 2.0 (2 agents)
- One layout with a left nav, a command search across users, messages and settings, and a right-hand user drawer.
- **Pages:** Overview, People, Reports, Chats, Roles & powers, Site settings, System & usage.
- System & usage gets a **database usage meter** (see Phase 6).

### Phase 5: themes (1 agent)
- Every theme is defined as tokens only, so themes can't break layout.
- New theme set, each with light and dark variants, plus a few animated "ULTRA" ones.
- Existing theme unlocks are kept.

### Phase 6: database diet + shutdown screen (lead + 1 agent; the most important for cost)
- **Hot pages from the Durable Object:** ChatHub keeps the last ~50 messages of each active chat in memory, so opening a chat costs 0 D1 reads instead of about 10 lookups. Writes go to D1 and the DO cache together.
- **Counters stored on the message:** reaction, reply, poll and vote counts become a JSON field on `messages`, which removes most of the per-page lookups.
- **Client cache plus catch-up loading:** messages are stored in IndexedDB; reopening a chat only fetches messages after the last id it has.
- **Settings and role permissions held in the DO and pushed on change**, instead of re-read every 60 seconds.
- **Shutdown screen:** when D1 refuses queries because the daily limit is used up, the Worker serves a static "SillyChat is resting, back at HH:MM your time" page from embedded assets (no DB needed). A warning banner shows to admins at about 80% usage.
- **Target:** under 1M rows read per day at today's traffic (currently about 5M).

### Phase 7: features borrowed from other chat apps (agents in pairs, after Phase 3)
These are generic features, not copies of any app's look.
- Threads (a side panel off a message)
- Message reminders ("remind me in 1h")
- Scheduled send
- Custom server emoji
- Link previews (cached)
- Slow mode per chat
- Pinned-message sheet
- Jump to date
- Per-chat notification schedules
- Message translate, using the free AI provider chain already in the app
- Stickers / soundboard-lite
- Better search filters (from:, has:image, before:)

Lead picks 4–6 from this list.

### Phase 8: QA + launch
- Full e2e suite in the background, accessibility pass, and screenshot diffs on mobile and desktop.
- Check database usage for 2 days on `sillychat-next`, then point the main URL at it.
- Keep the 1.4 Worker for 1 week as a rollback.

## Open decisions (for the owner)
- Visual direction for the design language: soft/rounded, sharp/minimal, or playful/bubbly.
- Is the command palette allowed to replace most toolbar buttons?
- Which 4–6 Phase 7 features to build.
- Whether 1.5 goes to everyone at once or starts as an opt-in "try SillyChat Next" toggle.

## Cost notes
- Phases 1–5 are client-only, so they add no database cost.
- Phase 6 is the only phase that changes the server and data. Do it first, or at least before the launch.
- Low-effort Sonnet agents with tight file ownership and a frozen design system are the cheapest setup. Budget roughly 15–20 agent runs in total.

## Launch checklist (lead; collected from agent reports)
- Apply migrations 0040 and 0041 remotely. These change worker code shared with 1.4 (message/auth enforcement), so run the full e2e suite first.
- worker/src/themes.ts and server/src/themes.js:
  - Add `mint`, `citrus`, `cocoa` and `grape` (free), and `ultra-aurora`, `ultra-stardust` and `ultra-parallax` with req `all`.
  - Add a `max` grant entry. parseGranted must accept it.
  - Update server/test/ultra-theme.test.js, which asserts that ultra is last and that 17 achievements exist.
  - Hold this until launch so 1.4's gallery doesn't show themes it can't render. Alternatively, filter by next_access in GET /themes.
- ~~Launch reset~~ dropped by the owner (Dec 2026): themes and grants are kept at launch.
- Embed client/public/next/resting.html as /next/resting.html. In the client, handle 503 {resting:true} and the realtime `site:lockdown` event by showing the Resting screen.
- Set the CF_API_TOKEN secret, or reuse the admin-set cf_analytics_token, for the usage meter.
- RolesTab and access.ts: list the 10 new permission keys.
- Update e2e sign-up tests for the one-field-at-a-time sign-up (`auth-next`).
- 1.5 shell: transparent panes when html[data-ultra] is set; call initAppearance and applyTheme; stop calling the 1.4 applyPalette.
- Sync the motion tier to account prefs (it currently lives only in localStorage).
- Port the per-chat theme override, chat backgrounds and unlock toasts into 1.5.
- Remove the dev-only ?screen= branch from main.tsx.
- Admin 2.0 follow-ups (parity):
  - Restyle the 14 embedded 1.4 tabs. They are wrapped but still use 1.4 classes.
  - Bring back admin quick search, the unsaved-changes guard on every tab, the Overview AI-moderation status card and the 1.4 trend charts.
  - Mount UiHosts only once between the shell and AdminApp.
- Chat follow-ups: reskin the reused 1.4 pickers and dialogs (emoji, GIF, lightbox, forward, reactors, poll card, etc.) with ds; add copy, link, forward and bookmark icons to ds; mount a single ToastProvider and UiHosts in the shell.

## Owner feedback round (Dec 2026) — status
Done:
- One sidebar (rail removed); SillyChat logo morphs into Home on hover; admin button at the top of the sidebar; real cog for settings.
- Floating dock removed; every chat action lives in the attached Liquid Glass gradient top bar.
- Home is a feed: "New for you" (unread, @you tag) and "Recent" cards, greeting, quick starts.
- Circle avatars everywhere; livelier gradient monograms; owner-grantable pfp effects (glow, rainbow, fire, ice, gold, pulse): migration 0042, POST /admin/x/users/:id/pfp-effect, picker in the admin user drawer.
- Outlines/iridescent rims replaced by gradients (glass, composer, sheets, settings).
- Admin opens full screen, dropping from the top.
- Chat info / settings sheets widened to 520px.
- Composer autofocuses on desktop (not touch, to avoid popping the keyboard).
- Scroll-up fix: first measurement of a unit above the viewport now compensates for the estimate.
- Settings now use the 1.5 ThemePicker (Mode, Graphics Lite/Full/MAX, 25 themes, ULTRA effects).
- ULTRA is an effect layered over any colour theme (per device, gated by the ULTRA unlock); legacy 'ultra' id shows its scene on OG colours.
- MAX graphics persists across reloads and adds visible extras (flowing top bar, shimmering bubbles, breathing monograms, drifting hero).
- ULTRA perf on phones: cached colours (no per-frame getComputedStyle), lower canvas resolution, 30fps, no canvas realloc on toolbar resize.
- Server catalog gained mint, citrus, cocoa (free) so every 1.5 theme saves.
Still open: unlock toasts, per-chat theme picker restyle, resting-screen wiring, admin quick search, Node backend pfp_effect mirror.

## Status update (Dec 4 2026)
- **Parity items closed:** unlock toasts, per-chat theme picker restyle (it was always reachable through the info sheet's 1.4 tab), admin unsaved-changes guard, AI status card, trend charts on the admin Home, one toast/dialog host, `?screen=` dev-only, 1.5 sign-up e2e. Node backend pfp mirror: not needed (production is Workers only).
- **Admin reorg:** 5 pages (Home · People & roles · Safety · Site & look · Logs & usage) with plain-language tab names; every 1.4 admin tab and picker is reskinned through `next/legacy-skin.css`.
- **Phone scroll:** the touch chat list is bottom-anchored (`column-reverse`), so loading older messages no longer fights the finger; swipe-to-reply is passive `pan-y`; ULTRA pauses while scrolling. Not yet checked on real iOS Safari.
- **Sidebar dock:** sits in its own slot and expands downward only, so it never covers the logo.
- **Phase 6 (DB diet):** 10-minute caches on admin analytics, 30-minute cache on theme unlocks, 10 s maintenance memo, suggestion-box vote gate. Top 30 queries ≈ 2.8M rows/day. `has_poll` migration 0043 applied to the live D1 with the owner's approval (backfill verified 9/9 polls); message pages without polls now skip all three poll lookups (≈280K rows/day). Next candidates: member lists (~300K+110K), presence (~166K), settings (~144K), unread (~118K).
- **Phase 7 shipped:** search filters (`from:@name`, `has:image|gif|file|voice|video|link`, `before:/after:/on:` dates, with filter chips) and Jump to date (chat menu → pick a day).
- **Dec 4 follow-ups:** chat scroll no longer re-pins to the bottom on every re-render (it only re-pins when content grew; the touch list never needs it); the composer gets the caret on every chat open; admin: heaviest-queries text shows, the staff action log shows who/what/details (it read the wrong field and showed "System"), "Watch live" and "View as" work in 1.5 (no listener before), hover/tap tooltips on the 14-day chart; @mention suggestions in #general (recent chatters plus user search); ULTRA redesigned as calm metallic scenes (Liquid Chrome, Satin, Stardust, Brushed Metal) with a colour parser that fixes broken colours on some themes.
