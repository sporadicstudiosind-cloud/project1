# SillyChat 1.5 ("SillyChat Next"): plan

Status: **plan only, nothing built.** Written 2026-12-03.
Builders: Sonnet subagents at low effort, coordinated by one lead session.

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
