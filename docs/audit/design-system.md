# SillyChat design-system audit

Author: design-system auditor A3. Scope: `client/src` (CSS: `index.css`, `App.css`, `admin.css`, `components/features.css`, `receipts.css`; inline styles and class names in the TSX). Method: static inventory (grep and counts), a token-level WCAG contrast calculation, and a live run of the app in headless Chromium (light and dark, 1280px and 390px) with a DOM contrast and target-size pass. No repo source was edited. Only this file was created.

Status of this document: proposal and findings. Nothing in `client/src` has been changed yet.

---

## 0. Summary

- The app has a token layer (`index.css`) with 19 colour tokens, but the rest of the design language is ad hoc. There are 18 distinct font sizes, 17 distinct radius values, 73 distinct padding declarations, 8 z-index levels, 5 transition durations, 3 max-width breakpoints, and 20 `color-mix()` tints at 6 to 60% strength. Hard-coded colours bypass the tokens in 16 hex and 11 rgba places, plus 9 literal `#fff`.
- The most important problems are contrast, not decoration. The faint and muted text tokens fail AA on the light surfaces the app actually uses (timestamps 2.2 to 2.6:1). Dark-mode filled buttons and unread badges are 3.3:1 with white text. Status text (online green, away amber) is 2.0 to 3.2:1 on light. Input borders are 1.1 to 1.4:1, so form fields are barely visible. Avatar initials are white on palette colours that are 1.9 to 4.5:1.
- Focus is weakened in four places that remove the outline on text fields. Reduced motion is honoured for only the admin overlay and drawer.
- On touch devices, the always-visible message action bar covers message text (seen in `shots/chat-dark-390.png`).
- Section 3 is a paste-ready token set (`index.css`) that keeps every existing variable name working as an alias. Section 4 has component rules with the class names in use. Section 5 lists the top 20 inconsistencies with file:line. Section 6 covers accessibility.

Evidence files (scratchpad, not in the repo):
- Screenshots: `/tmp/claude-0/-home-user/33eba677-0689-5e2a-ba94-684bea3dcd5d/scratchpad/a3/shots/` (auth, list, chat, chat-hover, chat-reactions, admin, admin-users, admin-moderation, admin-audit, settings, settings-focus, each in light and dark at 1280 and 390).
- Measured DOM audit: `.../scratchpad/a3/audit.json` and `.../scratchpad/a3/audit2.json`.
- Token contrast calculator: `.../scratchpad/a3/contrast.cjs`. Scale generator: `.../scratchpad/a3/scales.cjs`.
- Seed and capture scripts: `.../scratchpad/a3/seed.cjs`, `shoot.cjs`, `shoot2.cjs`.

Reproduce: `cd /home/user/sillychat && npm run build -w client`, start the server as in the brief (see the note in section 2.1), then `node <scratchpad>/a3/seed.cjs <scratchpad>/a3/seed.json && node <scratchpad>/a3/shoot.cjs && node <scratchpad>/a3/shoot2.cjs`.

---

## 1. Inventory

### 1.1 Custom properties

Defined in one place only (`index.css`), plus `--receipt-sent` and `--receipt-read` in `receipts.css:2-5`. Every `var(--x)` in the code resolves to a defined token. Usage counts are for `var(--name)` occurrences across all CSS.

| Token | Light (`:root`, index.css:5-27) | Dark (media block index.css:31-52; `data-theme` block index.css:54-72) | Uses |
|---|---|---|---|
| `--bg` | `#eef0f6` | `#0e1016` | 29 |
| `--surface` | `#ffffff` | `#161922` | 30 |
| `--surface-hover` | `#f4f5fa` | `#1d2130` | 15 |
| `--surface-active` | `#e8e6ff` | `#2a2a5c` | 9 |
| `--border` | `#e1e4ee` | `#272c3b` | 45 |
| `--text` | `#1b1d27` | `#e7e9f2` | 13 |
| `--text-muted` | `#6a7082` | `#9499ac` | 37 |
| `--text-faint` | `#9a9fae` | `#6b7184` | 16 |
| `--accent` | `#6d5efc` | `#8b7cff` | 47 |
| `--accent-hover` | `#5a4bea` | `#9d91ff` | 2 |
| `--accent-contrast` | `#ffffff` | `#ffffff` | 9 |
| `--bubble-other` | `#ffffff` | `#212533` | 1 |
| `--bubble-mine` | `#6d5efc` | `#6d5efc` | 1 |
| `--bubble-mine-text` | `#ffffff` | `#ffffff` | 1 |
| `--danger` | `#e5484d` | `#ff6b6f` | 23 |
| `--online` | `#30a46c` | not redefined | 11 |
| `--away` | `#f5a524` | not redefined | 7 |
| `--dnd` | `#e5484d` | not redefined | 1 |
| `--offline` | `#a3a8b8` | `#5c6275` | 3 |
| `--shadow` | `0 14px 36px rgba(18,20,40,.16)` | `0 14px 36px rgba(0,0,0,.5)` | 9 |
| `--radius` | `14px` | not redefined | 10 |
| `--font`, `--mono` | system stack, mono stack | not redefined | 2, 3 |
| `--receipt-sent` | `#9a9fae` (receipts.css:3) | not redefined | 1 |
| `--receipt-read` | `#34b7f1` (receipts.css:4) | not redefined | 1 |

Structural findings:
- The dark palette is written twice (index.css:31-52 and index.css:54-72), 20 lines each, and must be kept in sync by hand.
- `--online`, `--away`, `--dnd` and both receipt tokens are not redefined for dark. Presence and receipt colours therefore do not follow the theme.
- Only 19 colour tokens exist. There are no scales, no status text tokens, no on-fill token, no border-strong token, no focus-ring token, and no spacing, radius-scale, type-scale, z-index, motion or elevation tokens.
- `--accent` is used both as a fill (`background: var(--accent)`, 9 sites) and as text or icon colour. That is the root cause of the dark-mode fill contrast failure (section 5, item 3).

### 1.2 Hard-coded values outside the tokens

| Category | Count | Notes and locations |
|---|---|---|
| Hex literals in CSS (outside index.css) | 16 uses, 6 distinct | `#fff` (App.css:37, 298; admin.css:310, 939, 1006; features.css:141, 170, 522, 526); `#b91c1c` (features.css:527); `#c084fc` (App.css:36, brand gradient); `#b26b00` (admin.css:199, `.sev-chip.sev-medium`). `#34b7f1` and `#9a9fae` repeat the values in receipts.css:3-4. |
| rgba/rgb literals | 11 outside index.css, 3 inside | Overlays `rgba(10,12,20,.45)` (App.css:1043) and `rgba(10,12,20,.4)` (admin.css:469), so two scrims. Bubble code `rgba(127,127,160,.18)` (App.css:756). Tints for the auth backdrop (App.css:350-351). Message-own overrides (features.css:521-527). |
| `color-mix()` tints | 20 | Strengths used: 6%, 9%, 12%, 14%, 16% (x4), 18%, 20%, 22%, 35%, 45%, 60%. There is no named tint scale. |
| Font sizes | 106 declarations, 18 distinct | 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15 (body), 16, 17, 20, 22, 24, 26, and `0.92em`. The most common are 13px (25), 12px (20), 11px (15), 14px (12). |
| Font weights | 3 values | 600 (24), 700 (16), 800 (8). No 500 or 400 declarations; regular is implicit. |
| Line heights | 7 values | 0, 1, 1.3, 1.4, 1.45, 1.5, 18px. Body is 1.4 (index.css:58). |
| Letter spacing | 4 values | -0.01em, 0.04em (5), 0.05em (4), 0.06em (3). Uppercase labels use 0.04, 0.05 and 0.06em for the same role. |
| Border radius | 17 distinct values | `10px` (16), `12px` (10), `999px` (16), `50%` (9), `var(--radius)` (10), `8px` (4), `16px` (4), `9px` (2), `6px` (2), `4px` (2), `7px`, `5px`, `18px` (2), `20px`, `18px 18px 0 0`, `inherit`. |
| Padding declarations | 73 distinct | Common: `10px 12px` (7), `8px 10px` (5), `9px 12px` (3), `14px 16px` (3), `12px` (3), `4px` (3). Values use 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28. |
| Margin declarations | 26 distinct | Many one-offs (`margin: 3px 4px 8px`, `margin: 18px auto 0`, `margin: 0 -8px`). |
| Gap values | 11 distinct | 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18 px. 3 and 5 are off-scale. |
| Shadows | 9 tokenised, 6 hard-coded | Hard-coded: `0 1px 2px rgba(0,0,0,.05)` (App.css:719 bubble), `0 1px 2px rgba(0,0,0,.25)` (admin.css:941 switch knob), `0 0 0 2px var(--surface)` (admin.css:1011, admin badge ring), `0 0 0 2px var(--bg)` (receipts.css:116, seen-by avatar ring), and two `inset` accent rings (admin.css:411, features.css:250). Only one elevation token exists. |
| z-index | 10 declarations, 8 distinct | 1 (admin.css:386), 5 (App.css:909, features.css:111), 20 (features.css:17), 30 (features.css:439), 50 (App.css:1047, receipts.css:42), 60 (admin.css:241), 65 (admin.css:468), 70 (admin.css:104). |
| Transitions | 11 declarations, 5 durations | 0.1s, 0.12s (3), 0.15s (13), 0.25s (2), 0.3s (1), plus `ease`, `ease-out`, `linear`, `none`. |
| Animations | about 9 declarations, 4 names | `fade-in` at 0.12s (App.css:910), 0.15s (App.css:1048, admin.css:246, admin.css:472, admin.css:105 via `.toast`), 0.25s (App.css:363). `spin` 0.8s infinite (App.css:14). `voice-pulse` 1s infinite (features.css:124). `flash-bg` 1.6s (features.css:385). |
| Breakpoints | 3 max-width cutoffs + `hover:none` | 640px (admin.css:1045), 767px (App.css:1160), 900px (admin.css:1026), `(hover: none)` (App.css:1154), `prefers-reduced-motion` (admin.css:1102) and `prefers-color-scheme` (index.css:31). |
| `!important` | 3 | features.css:140 (`background`), 141 (`color`), 142 (`border-radius`) on `.voice-stop`. |
| Inline styles in TSX | 4 sites | ErrorBoundary.tsx:18 (`margin: 16`); DashboardTab.tsx:190 (`width: pct%`, data-driven, acceptable); Avatar.tsx:19 (`width`, `height`, `background`, `fontSize` from props; should be size classes); PollCard.tsx:79 (`width: pct%`, acceptable). |
| Icon sizes | 11, 12, 14, 16, 18, 24, 28 px | `Icon.tsx:119` defaults to 18. Usage in TSX: 16 (15x), 14 (9x), 18 (6x), plus one-offs. |
| Avatar sizes | 24, 28, 32, 36, 38, 40, 56, 64 px | Set inline (Avatar.tsx:19), with initials at `round(size * .38)`. |

### 1.3 Duplicates and near-duplicates

- `.role-badge` (admin.css:139-148) and `.badge-role` (App.css:263-273) are identical except for the `.role-badge.admin` variant (admin.css:135).
- `.composer-wrap` and `.composer` are declared in App.css:944-957 and again in features.css:4-9 (`position: relative`).
- `.num` (admin.css:131) and `.admin-table td.num` (admin.css:1113) do the same thing.
- `textarea.input` is declared three times: App.css:103, admin.css:988 (`.admin-settings textarea.input`), admin.css:1021 (`.modal textarea.input`). All set `resize: vertical`.
- `.me-card` has `border-top: 1px solid var(--border, transparent)` (App.css:1204). The fallback is unnecessary, and the rule is written on minified single lines (App.css:1203-1210), unlike the rest of the file.
- Tints of the accent at 9%, 14%, 16% and 20% are separate literal declarations (features.css:81, 73; admin.css:85; features.css:260), not a named scale.
- Four section-heading treatments (see item 18 in section 5).
- Five pill-count badges (see item 13).
- Five chip-like families (see item 14).

### 1.4 Class-name hygiene

- 350 classes are defined in CSS. Most TSX `className` values resolve, with these exceptions: `admin-flag-row` and `search-result` are used but not styled as such (the `flag-card` and `result-item` classes do the styling).
- No static TSX match (some may be built dynamically, e.g. `sev-border-${severity}` at ModerationTab.tsx:112, so verify before deleting): `.flag-dismissed`, `.flag-upheld`, `.sev-low`, `.sev-medium`, `.sev-high`, `.sev-border-*`, `.hide-sm` (admin.css:1068). `.sr-only` (admin.css:109) has no reference at all; keep it, because the presence fix in section 6.5 needs it.
- Utilities live in feature files: `.toast` (admin.css:92-106) and `.sr-only`, `.help-text`, `.btn-row`, `.nowrap`, `.num` (admin.css:108-134) are used app-wide, not only by admin.

---

## 2. Visual and measured checks

### 2.1 Run notes

- Build: `npm run build -w client` succeeded (`client/dist` is gitignored).
- Server: the brief's `DB_PATH=/tmp/claude-0/a3/db` fails with "unable to open database file", because `server/src/db.js:10` expects a file path. I used `DB_PATH=/tmp/claude-0/a3/db/sillychat.db` with the same other variables. The server listened on port 3203 and was stopped at the end (section 8).
- Seed data: three users (admin, Bob, Carol), a group "Design Team" with about 8 messages, a reply, reactions, a poll, and a DM. The first reaction attempt used the wrong route and was re-run against `/api/conversations/:id/messages/:messageId/reactions`.
- Browser: Playwright 1.63 with its bundled Chromium 158. `colorScheme` emulation drove light and dark, and an `sc_token` cookie signed the session in.
- Page errors during the run: 0.

### 2.2 Screens captured (light and dark, 1280x800 and 390x844)

Auth, mobile conversation list, chat (with reactions, poll and reply), chat with hover actions, admin dashboard, admin Users, Moderation and Audit tabs, settings modal, and settings with keyboard focus.

Visual observations that matter (these are the screenshots referred to above):
- `chat-light-1280.png`: the selected sidebar row (accent tint) makes the "6:20 PM" timestamp and the preview hard to read. The message timestamps and day labels are very light.
- `chat-dark-390.png`: on a touch-sized viewport, the always-visible message action bar overlaps the text of the message above it, and the poll card sits under its own action bar.
- `settings-light-1280.png`: text inputs are a grey fill with almost no visible border, so fields are hard to find. Section labels ("PROFILE", "APPEARANCE", "PASSWORD") are faint. "Avatar color" and "Status" labels sit about 3px apart vertically.
- `admin-users-dark-1280.png`: the active "All" filter chip has accent text on the selected tint and is low contrast. The table header labels are faint.

### 2.3 Measured contrast (rendered page)

Computed from the rendered DOM, compositing translucent backgrounds and opacity. WCAG AA thresholds: 4.5:1 normal text, 3:1 large text (24px, or 18.66px bold) and non-text UI.

| Element (where it appeared) | Light | Dark | Notes |
|---|---|---|---|
| `.conv-time` timestamp on selected row | 2.16 | 2.73 | Fails. |
| `.msg-time` message time | 2.32 | 3.91 | Fails in both. |
| `.day-divider` | 2.32 | 3.91 | Fails in both. |
| `.section-title` (settings) | 2.64 | 3.61 | Fails in both. |
| Table `th` (admin Users, Audit) | 2.64 | 3.61 | Fails in both. |
| `.conv-preview` on selected row | 4.04 | 4.68 | Light fails. |
| `.help-text` and `.mini-sub` on `--bg` | 4.33 | 6.71 | Light fails. |
| `.unread-badge` (white on accent) | 4.51 | 3.27 | Dark fails. |
| `.btn.primary` (white on accent) | 4.51 | 3.27 | Dark fails. |
| `.filter-chip.active` (accent text on tint) | 3.69 | 4.06 | Both fail. |
| `.poll-meta` and `.poll-total` on own bubble | 2.60 and 3.72 | 2.60 and 3.72 | Both fail (opacity .7 compounds). |
| `.msg-body code` on own bubble | 4.45 | 4.45 | Just under. |
| `.presence-dot` offline (non-text) | 2.37 | 2.89 | Fails 3:1. |
| Input border (settings modal, on surface) | 1.27 | 1.26 | Fails 3:1. |
| Composer top border (on `--bg`, non-text) | 1.11 | 1.37 | Fails 3:1; the composer relies on fill alone. |
| Quota progress track (admin) | 1.14 | 1.08 | Track is nearly invisible. |

Token-level results (computed from the token values, section 2.4) include the states the DOM run did not reach because the data did not include them (status and severity chips, danger tints, the danger button):

| Pair | Light | Dark |
|---|---|---|
| `--danger` text on surface | 3.91 | 6.34 |
| `--danger` text on `--bg` | 3.43 | 6.87 |
| `--online` text on `--bg` (`.status-chip.ok`) | 2.77 | 6.02 |
| `--away` text on surface (`.status-chip.suspended`, `.flag-open`) | 2.04 | 8.60 |
| `#b26b00` text on the 22% away tint (`.sev-chip.sev-medium`) | 3.60 | 2.70 |
| `--danger` at 16% tint as text (`.hidden-tag`, `.status-chip.banned`) | 3.18 | 5.03 |
| `--online` at 16% tint as text (`.status-chip.ok` on surface) | 2.67 | 4.45 |
| Receipt tick `--receipt-sent` vs surface (non-text) | 2.64 | 6.64 |
| Receipt tick `--receipt-read` vs surface (non-text) | 2.29 | 7.68 |
| Brand mark white on `#c084fc` end of gradient (logo, large) | 2.64 | 2.64 |
| Placeholder `#9a9fae` on white (text-faint used for placeholders) | 2.64 | n/a |

Avatar palette (server `AVATAR_PALETTE`, `server/src/routes/auth.js:14-17`), white initials:

| Colour | White text | Best ink (`#1b1d27`) | Verdict |
|---|---|---|---|
| `#ef4444` | 3.76 | 4.46 | Neither reaches 4.5; ink is closer |
| `#f97316` | 2.80 | 5.99 | Ink passes |
| `#eab308` | 1.92 | 8.75 | Ink passes |
| `#22c55e` | 2.28 | 7.36 | Ink passes |
| `#14b8a6` | 2.49 | 6.74 | Ink passes |
| `#3b82f6` | 3.68 | 4.56 | Ink passes narrowly |
| `#6366f1` | 4.47 | 3.76 | Neither passes; darken the colour |
| `#a855f7` | 3.96 | 4.24 | Neither passes; darken |
| `#ec4899` | 3.53 | 4.76 | Ink passes |
| `#64748b` | 4.76 | 3.53 | White passes |

Users can pick any `#rrggbb` avatar colour (`server/src/routes/users.js:20`), so the fix has to choose ink or white at runtime, not only in the palette.

### 2.4 Contrast of proposed colours

Every colour in section 3 was checked with `contrast.cjs`. Passing values:

| Use | Light | Dark |
|---|---|---|
| Text-1 on bg | 14.7 | 15.7 |
| Text-2 on bg, tint and surface | 6.5, 6.1, 7.4 | 8.6, 6.0 on tint |
| Text-3 on bg, tint and surface | 5.1, 4.75, 5.8 | 6.7 on bg, 4.68 on tint |
| Accent-text on surface, bg, tint | 5.7, 5.0, 4.6 | 7.5 on bg, 5.2 on tint |
| White on accent-solid `#5b4bf0` | 5.7 | 5.7 |
| White on accent-hover `#4c3ce0` | 6.9 | 6.9 |
| Success text | 6.1, 5.3, 5.0 | 9.0 on bg, 6.3 on tint |
| Warning text | 5.9, 5.2, 4.8 | 10.5 on bg, 7.3 on tint |
| Danger text | 5.6, 4.9, 4.6 | 7.6 on bg, 5.3 on tint |
| Control border (3:1) | `#7d8397` 3.8 on surface, 3.3 on bg | `#646b80` 3.3 on surface, 3.6 on bg |
| Presence and receipt dots (3:1) | online 3.2, away 3.3, offline 3.8, receipt-read 3.9 | online 5.6, offline 4.7, dnd 6.3 |

---

## 3. Proposed unified token set

Paste this over `client/src/index.css` lines 1-72 (the three existing token blocks). The rest of `index.css` stays; the focus and reset rules are replaced by section 3.3. Every name that exists today still works. The old names are aliases, so no component breaks on day one. Migration of fills and faint text is in section 3.4.

### 3.1 Tokens

```css
/* ==========================================================================
   SillyChat design tokens (A3 proposal). Replaces index.css:1-72.
   Light is the default. Dark applies by system preference unless the user chose
   light, or explicitly via data-theme="dark" (theme.ts). Keep both dark blocks
   identical; they are the only copy of the dark palette.
   ========================================================================== */
:root {
  color-scheme: light;

  /* ---- Light colour semantics ---- */
  --bg: #eef0f6;                 /* app background */
  --surface: #ffffff;            /* cards, sidebar, header, modal */
  --surface-hover: #f4f5fa;      /* hover on rows and buttons */
  --surface-inset: #f4f5fa;      /* panels nested inside a card */
  --field-bg: #ffffff;           /* text inputs: white on a card, boundary from --border-strong */
  --border: #e1e4ee;             /* decorative dividers only */
  --border-strong: #7d8397;      /* control boundaries (inputs, secondary buttons): 3.8:1 */

  --text-1: #1b1d27;             /* titles, body (14.7:1 on bg) */
  --text-2: #4f5569;             /* secondary: previews, captions (6.5:1 on bg) */
  --text-3: #5f6578;             /* meta: timestamps, section labels (4.75:1 on accent tint) */
  --text-4: #7d8397;             /* decorative and disabled only, never small body text */

  --accent-solid: #5b4bf0;       /* fills: primary button, unread badge, own bubble, send (5.7:1 with white) */
  --accent-hover: #4c3ce0;       /* fill hover, both themes (6.9:1 with white) */
  --accent-text: #5b4bf0;        /* accent as text or icon (5.7:1 on surface, 4.6:1 on tint) */
  --accent-tint: #e8e6ff;        /* selected row, active chip, own reaction */
  --accent-contrast: #ffffff;    /* text on accent-solid (kept for compatibility) */
  --on-solid: #ffffff;           /* any text on a solid fill; replaces literal #fff */
  --focus-ring: #5b4bf0;

  --danger-solid: #c42b31;       /* danger fills, count badges (5.6:1 with white) */
  --danger-text: #c42b31;        /* danger text (4.9:1 on bg) */
  --success-text: #17704a;       /* success text (5.3:1 on bg) */
  --warning-text: #975300;       /* warning text (5.2:1 on bg) */

  /* Presence and receipts are non-text: target 3:1 against surface */
  --online: #30a46c;             /* 3.2:1 */
  --away: #c77f0a;               /* 3.3:1 (was #f5a524, 2.0:1) */
  --dnd: #c42b31;
  --offline: #7d8397;            /* 3.8:1 (was #a3a8b8, 2.4:1) */
  --receipt-sent: #7d8397;       /* 3.8:1 */
  --receipt-read: #1388c2;       /* 3.9:1 */

  --bubble-other: #ffffff;
  --bubble-mine: var(--accent-solid);
  --bubble-mine-text: var(--on-solid);
  --scrim: rgba(10, 12, 20, 0.5);

  /* ---- Elevation ---- */
  --shadow-1: 0 1px 2px rgba(18, 20, 40, 0.08);    /* bubbles, switch knob, chips */
  --shadow-2: 0 6px 16px rgba(18, 20, 40, 0.12);   /* menus, popovers, mention list */
  --shadow-3: 0 14px 36px rgba(18, 20, 40, 0.16);  /* modals, drawers, toasts */

  /* ---- Spacing (4px base; 2 and 6 are the only half steps) ---- */
  --space-0-5: 2px;
  --space-1: 4px;
  --space-1-5: 6px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;

  /* ---- Radius ---- */
  --radius-xs: 6px;              /* code, small tags */
  --radius-sm: 8px;              /* icon buttons in menus, quotes */
  --radius-md: 10px;             /* inputs, buttons, icon buttons, small rows */
  --radius-lg: 12px;             /* list rows, menus, popovers */
  --radius-xl: 14px;             /* cards, panels, tables */
  --radius-2xl: 18px;            /* modals and sheets */
  --radius-bubble: 16px;         /* message bubbles */
  --radius-pill: 999px;          /* chips, counters, switches */

  /* ---- Type scale (sizes with line heights) ---- */
  --fs-2xs: 11px;  --lh-2xs: 1.3;    /* tags, timestamps, counters */
  --fs-xs: 12px;   --lh-xs: 1.35;    /* meta, captions, table headers */
  --fs-sm: 13px;   --lh-sm: 1.4;     /* secondary body, help text */
  --fs-md: 14px;   --lh-md: 1.45;    /* forms, tables, messages in dense views */
  --fs-base: 15px; --lh-base: 1.45;  /* body and message text */
  --fs-lg: 17px;   --lh-lg: 1.3;     /* dialog and section titles */
  --fs-xl: 20px;   --lh-xl: 1.25;    /* page titles */
  --fs-2xl: 24px;  --lh-2xl: 1.2;    /* auth and empty-state titles */
  --fs-3xl: 28px;  --lh-3xl: 1.15;   /* stat values */
  --fw-regular: 400;
  --fw-medium: 500;
  --fw-semibold: 600;
  --fw-bold: 700;
  --fw-heavy: 800;
  --ls-tight: -0.01em;               /* large titles */
  --ls-caps: 0.05em;                 /* uppercase labels (one value, was 0.04 to 0.06) */

  /* ---- Z-index ---- */
  --z-raised: 10;        /* reaction picker, voice overlay */
  --z-dropdown: 20;      /* mention list */
  --z-popover: 30;       /* row menu, receipts popover */
  --z-sticky: 40;
  --z-modal: 50;         /* dialogs */
  --z-fullscreen: 60;    /* admin console */
  --z-drawer: 65;        /* admin drawer and its scrim (inside the console) */
  --z-toast: 70;

  /* ---- Motion ---- */
  --dur-fast: 120ms;     /* hover, icon colour */
  --dur-base: 150ms;     /* colour, border, fade-in */
  --dur-slow: 250ms;     /* panels, popovers */
  --dur-progress: 300ms; /* bar widths */
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
  --ease-out: cubic-bezier(0, 0, 0.2, 1);

  /* ---- Compatibility aliases: existing names keep working ---- */
  --surface-active: var(--accent-tint);
  --accent: var(--accent-text);      /* TEXT use. Fill uses must move to --accent-solid (3.4) */
  --danger: var(--danger-text);      /* TEXT use. Fill uses must move to --danger-solid (3.4) */
  --text: var(--text-1);
  --text-muted: var(--text-2);
  --text-faint: var(--text-3);       /* was #9a9fae, failed AA on every surface */
  --radius: var(--radius-xl);
  --shadow: var(--shadow-3);
  --font: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-family: var(--font);
}

/* Dark. The same values appear in two blocks on purpose: system preference, and the in-app toggle. */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    color-scheme: dark;
    --bg: #0e1016;
    --surface: #161922;
    --surface-hover: #1d2130;
    --surface-inset: #1d2130;
    --field-bg: #0e1016;
    --border: #272c3b;
    --border-strong: #646b80;

    --text-1: #e7e9f2;
    --text-2: #a9aec0;
    --text-3: #9499ac;           /* 4.68:1 on accent tint */
    --text-4: #6b7184;

    --accent-solid: #5b4bf0;     /* same fill as light: white on it is 5.7:1 */
    --accent-hover: #4c3ce0;     /* hover darkens in both themes */
    --accent-text: #a195ff;      /* 7.5:1 on bg, 5.2:1 on tint */
    --accent-tint: #2a2a5c;
    --focus-ring: #a195ff;

    --danger-solid: #c42b31;
    --danger-text: #ff7b7f;      /* 7.0:1 on surface */
    --success-text: #46c985;     /* 8.3:1 on surface */
    --warning-text: #f5b544;     /* 9.7:1 on surface */

    --online: #30a46c;
    --away: #f5a524;
    --dnd: #ff6b6f;
    --offline: #7d8397;          /* 4.7:1 on surface */
    --receipt-sent: #9a9fae;
    --receipt-read: #34b7f1;

    --bubble-other: #212533;
    --scrim: rgba(0, 0, 0, 0.6);
    --shadow-1: 0 1px 2px rgba(0, 0, 0, 0.35);
    --shadow-2: 0 6px 16px rgba(0, 0, 0, 0.4);
    --shadow-3: 0 14px 36px rgba(0, 0, 0, 0.5);
  }
}

:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #0e1016;
  --surface: #161922;
  --surface-hover: #1d2130;
  --surface-inset: #1d2130;
  --field-bg: #0e1016;
  --border: #272c3b;
  --border-strong: #646b80;

  --text-1: #e7e9f2;
  --text-2: #a9aec0;
  --text-3: #9499ac;
  --text-4: #6b7184;

  --accent-solid: #5b4bf0;
  --accent-hover: #4c3ce0;
  --accent-text: #a195ff;
  --accent-tint: #2a2a5c;
  --focus-ring: #a195ff;

  --danger-solid: #c42b31;
  --danger-text: #ff7b7f;
  --success-text: #46c985;
  --warning-text: #f5b544;

  --online: #30a46c;
  --away: #f5a524;
  --dnd: #ff6b6f;
  --offline: #7d8397;
  --receipt-sent: #9a9fae;
  --receipt-read: #34b7f1;

  --bubble-other: #212533;
  --scrim: rgba(0, 0, 0, 0.6);
  --shadow-1: 0 1px 2px rgba(0, 0, 0, 0.35);
  --shadow-2: 0 6px 16px rgba(0, 0, 0, 0.4);
  --shadow-3: 0 14px 36px rgba(0, 0, 0, 0.5);
}
```

Notes on the set:
- `--accent-hover` darkens in both themes. Today it is `#9d91ff` in dark (lighter on hover, and white text on it is 2.7:1).
- The colour scales used to derive these values are in 3.2. Only steps marked AA are used for text.
- Every alias resolves on the same element as the theme value, so the dark overrides flow through them without extra rules.

### 3.2 Colour scales (reference)

Generated from the anchors, at fixed lightness steps in the same hue (`scales.cjs`). Contrast is against white (light surface) and `#161922` (dark surface).

| Step | Accent (hue 246) | Neutral (hue 230) | Success (hue 154) | Warning (hue 33) | Danger (hue 358) |
|---|---|---|---|---|---|
| 50 | `#f2f1fe` | `#f6f6f9` | `#f2fcf8` | `#fff8f0` | `#fcf2f3` |
| 100 | `#e1defc` | `#eaebf0` | `#e1f9ef` | `#ffefdb` | `#f9e2e3` |
| 200 | `#c3bdfa` | `#d5d7e2` | `#c4f3df` | `#ffdfb8` | `#f2c4c6` |
| 300 | `#9c93f6` | `#babdcf` | `#9eebca` | `#ffca8a` | `#ea9fa2` |
| 400 | `#6d5ff2` 4.6 on white | `#999eb8` | `#6fe1b1` | `#ffb152` | `#e07175` |
| 500 | `#4230ee` 7.3 | `#7a81a3` 3.8 | `#45d99a` | `#ff9a1f` | `#d7474d` 4.3 |
| 600 | `#5b4bf0` 5.7 (accent-solid) | `#646c91` 5.1 | `#2acb86` | `#f58700` | `#c42b31` 5.6 (danger-solid) |
| 700 | `#2010bc` 11.3 | `#535a79` 6.8 | `#17704a` 6.1 (success-text) | `#975300` 5.9 (warning-text) | `#a7252a` 7.1 |
| 800 | `#190c92` 13.9 | `#41455d` 9.4 | `#1b8357` 4.7 | `#9e5700` 5.5 | `#821c20` 9.8 |
| 900 | `#120968` 16.6 | `#1b1d27` 16.8 (text-1) | `#135d3e` 7.9 | `#703e00` 8.8 | `#5c1417` 13.4 |

Read the table as: a step is usable for text on white if it is at least 4.5. The steps the system uses are called out. Dark-mode text colours (`--accent-text` `#a195ff`, `--success-text` `#46c985`, `--warning-text` `#f5b544`, `--danger-text` `#ff7b7f`) are lighter steps chosen against the dark surfaces, and are not on this grid.

Avatar text: choose ink or white from the background colour at runtime, using the WCAG relative-luminance formula, rather than from the palette. The helper is `ink = contrast(#1b1d27, c) >= contrast(#ffffff, c) ? '#1b1d27' : '#ffffff'`. Ink passes AA for 6 of the 10 palette colours, white passes for `#64748b`, `#ef4444` only reaches 4.46 with ink, and `#6366f1` and `#a855f7` fail with either. Replace those three with darker colours in the same family (verify with `contrast.cjs`).

### 3.3 Focus, reduced motion and base rules

Replace index.css:101-116 (the `button`, `input` and `:focus-visible` blocks) with:

```css
*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body,
#root {
  height: 100%;
}

body {
  margin: 0;
  background: var(--bg);
  color: var(--text-1);
  font-family: var(--font);
  font-size: var(--fs-base);
  line-height: var(--lh-base);
  -webkit-font-smoothing: antialiased;
}

button,
input,
textarea,
select {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
}

button:disabled {
  cursor: not-allowed;
}

::placeholder {
  color: var(--text-3);          /* was browser default, which fails on dark */
  opacity: 1;
}

/* One focus ring for every control. Never remove it without a replacement. */
:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

/* Reduced motion: stop decorative motion everywhere; keep a static spinner as the loading cue. */
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 1ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
    scroll-behavior: auto !important;
  }
  .spinner {
    animation: none;
    border-top-color: var(--accent-text);
  }
  .voice-dot {
    animation: none;
  }
}
```

Components that remove the outline must get a replacement. In App.css, change these four rules:
- `App.css:95` `.input { outline: none; }` becomes `.input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }`. Remove the `outline: none`.
- `App.css:451` `.sidebar-filter input { outline: none; }`: remove it and add `.sidebar-filter:focus-within { box-shadow: inset 0 0 0 2px var(--focus-ring); }`.
- `App.css:966` `.composer textarea { outline: none; }`: remove it and add `.composer:focus-within { box-shadow: inset 0 0 0 2px var(--focus-ring); }`.
- `admin.css:408` `.admin-user-row:focus-visible { outline: none; }`: remove it. The existing inset bar on the first cell (admin.css:410-412) can stay as an addition.

### 3.4 Migration of existing usages

The aliases keep rendering identical colours on day one, except where the intent is a fix. Three changes need find-and-replace, because the alias means "text" but a fill used it:

1. Accent fills move to `--accent-solid`. Current `background: var(--accent)` sites: App.css:145 (`.btn.primary`), App.css:519 (`.unread-badge`), App.css:977 (`.send-btn`), admin.css:136 (`.role-badge.admin`), admin.css:276 (`.admin-title-icon`), admin.css:944 (`.switch:checked`), features.css:48 (`.mention-everyone`), features.css:77 (`.mention.mention-me`), features.css:91 (`.mention-badge`), features.css:165 (`.audio-toggle`). The gradient at App.css:36 becomes `linear-gradient(135deg, var(--accent-solid), #c084fc)` and its text should be a dark ink or the gradient end should be darkened (white on `#c084fc` is 2.6:1). Keep `color-mix(in srgb, var(--accent) N%, transparent)` tints as they are; they are tints, and `--accent` is the text colour that works on them.
2. Danger fills move to `--danger-solid`: admin.css:309 (`.tab-count`), admin.css:1005 (`.admin-badge`), admin.css:1207 (`.quota-fill.full`), features.css:123 (`.voice-dot`), features.css:140 (`.voice-stop`). Danger text stays on `--danger`.
3. Faint and muted text needs no change of name; the new alias values fix the contrast. Check: `.section-title`, `.day-divider`, `.msg-time`, `.conv-time`, `.table th`, `.stat-label`, `.receipt-empty` and `.seen-by` now get `--text-3`, and `.conv-preview`, `.help-text`, `.mini-sub` get `--text-2`.

Then replace the literal white and the duplicated colours:
- `#fff` becomes `var(--on-solid)`: App.css:37 and 298, admin.css:310, 939, 1006, features.css:141, 170, 522, 526.
- `rgba(255, 255, 255, .22)` and friends in features.css:521-527 stay (they are intentional translucent overlays on an accent bubble), but move the "on own bubble" overrides into one block with `--on-solid`.
- `background: var(--surface); color: #b26b00` (admin.css:199, `.sev-chip.sev-medium`) becomes `color: var(--warning-text)`.

### 3.5 Spacing, radius, type, z-index and motion migrations

Map existing one-off values to the scales above. The common cases:

| Current | Replace with | Where |
|---|---|---|
| `border-radius: 10px` (16 uses) | `var(--radius-md)` | App.css:93, 129; admin.css:273; features.css:240 |
| `border-radius: 12px` (10) | `var(--radius-lg)` | App.css:466 (`.conv-item`), 806, features.css:25, 445, admin.css:791 |
| `border-radius: 9px` | `var(--radius-md)` | App.css:244 (`.icon-btn`), 35 (brand mark, 9px becomes 10) |
| `border-radius: 7px` | `var(--radius-sm)` | App.css:895 (`.msg-actions .icon-btn`) |
| `border-radius: 5px`, `6px`, `4px` | `var(--radius-xs)` | App.css:758 (code), admin.css:72 (`.hidden-tag`), features.css:72 (mention) |
| `border-radius: 16px` (bubble) | `var(--radius-bubble)` | App.css:715, 730, 735 |
| `border-radius: 18px` (modal) | `var(--radius-2xl)` | App.css:1058, 1194 |
| `border-radius: 20px` (auth card) | `var(--radius-2xl)` | App.css:360 |
| `z-index: 5` | `var(--z-raised)` | App.css:909, features.css:111 |
| `z-index: 20` | `var(--z-dropdown)` | features.css:17 |
| `z-index: 30` | `var(--z-popover)` | features.css:439 |
| `z-index: 50` | `var(--z-modal)` for `.modal-backdrop` (App.css:1047); `var(--z-popover)` for `.receipt-popover` (receipts.css:42) | |
| `z-index: 60` / `65` / `70` | `var(--z-fullscreen)` / `var(--z-drawer)` / `var(--z-toast)` | admin.css:241, 468, 104 |
| `box-shadow: var(--shadow)` | keep (alias to `--shadow-3`), or `--shadow-2` for menus | features.css:26, 446; receipts.css:52 |
| `box-shadow: 0 1px 2px rgba(0,0,0,.05)` | `var(--shadow-1)` | App.css:719 |
| `box-shadow: 0 1px 2px rgba(0,0,0,.25)` | `var(--shadow-1)` | admin.css:941 |
| `transition: ... 0.1s / 0.12s / 0.15s / 0.25s / 0.3s` | `var(--dur-fast)` (120), `var(--dur-base)` (150), `var(--dur-slow)` (250), `var(--dur-progress)` (300) | the 11 transition sites |
| `fade-in 0.12s`, `0.25s` | `var(--dur-base)` for fade-in (all three) | App.css:363, 910, 1048; admin.css:246, 472, 105 |
| `font-size: 10px`, `10.5px`, `11.5px`, `12.5px`, `13.5px`, `14.5px` | nearest of the type scale (`--fs-2xs` 11, `--fs-xs` 12, `--fs-sm` 13, `--fs-md` 14) | see section 5, item 14 |
| `font-size: 26px` (stat value) | `var(--fs-3xl)` (28) or `var(--fs-2xl)` (24), pick one | admin.css:628 |

Gap and padding values move to the spacing scale. The 2px, 4px, 6px, 8px, 12px and 16px values are the ones to keep. Values of 3, 5, 7, 9, 10, 11, 14, 18 and 22px should be rounded to the nearest step when the component is next edited, not all at once.

### 3.6 Breakpoints

CSS custom properties cannot be used inside `@media`, so the breakpoints are fixed and documented:
- Mobile: `(max-width: 767px)` (App.css:1160). This is the only phone breakpoint; the layout split and the sheet-style modal depend on it.
- Compact admin: `(max-width: 640px)` (admin.css:1045).
- Admin two-column collapse: `(max-width: 900px)` (admin.css:1026). Keep, but do not add another level.
- Touch: `(hover: none)` (App.css:1154) for always-visible actions.

---

## 4. Component guidelines

Each section gives the classes in use and what to change. Sizes are the target values once the tokens are in place.

### 4.1 Buttons

Classes in use: `.btn` (about 50 TSX uses across variants), `.btn.primary` (7), `.btn.danger` (5), `.btn.ghost` (7), `.btn.small` (11, plus 3 `.btn.small.danger`, 1 `.btn.small.primary`, 1 `.btn.small.ghost.danger`), `.btn.block` (1), `.link-btn` (2, one is `.link-btn.auth-toggle`), `.icon-btn` (1 bare, plus `.admin-button`, `.announcement-dismiss`, `.conv-menu-btn`, `.msg-actions .icon-btn`, `.drawer-head .icon-btn`), `.send-btn` (1), `.btn-row` (admin, 5 uses).

Specification:
- Primary: fill `--accent-solid`, text `--on-solid`, hover `--accent-hover`. Height 36px (md), 28px (sm), 44px (lg, for mobile sheets). Radius `--radius-md`. Horizontal padding 14px (md), 10px (sm), 16px (lg). Weight 600.
- Secondary (`.btn`): surface fill, text `--text-1`, border `--border-strong` (3.8:1, so the button boundary is perceivable), hover `--surface-hover`. Today it uses `--border` (1.3:1).
- Ghost (`.btn.ghost`): no border, text `--text-2`, hover `--surface-hover`.
- Danger (`.btn.danger`): text `--danger-text`, border `--border-strong`. For a destructive confirmation, use a danger-solid primary variant (`.btn.primary.danger`: fill `--danger-solid`, text `--on-solid`). Today `.btn.danger` is text-only and fails at 3.9:1.
- Icon button (`.icon-btn`): 34px, radius `--radius-md`, text `--text-2`, hover `--surface-hover` and text `--text-1`. Keep 34px in the header. In the message action bar (`.msg-actions .icon-btn`) keep 28px only on pointer devices; use 36px or 44px on touch (section 5, item 16).
- Disabled: `opacity: .5` (`.btn:disabled`, `.icon-btn:disabled`) except the send button (`.send-btn:disabled` is .4). Use one value, .5, and keep the colour and border, so the state is visible but clearly inactive.
- Focus: the global `:focus-visible` ring (section 3.3). Do not suppress it on buttons.

### 4.2 Inputs and form controls

Classes in use: `.input` (used by every form), `textarea.input` (App.css:103 plus two duplicates), `select.input` (App.css:108), `.color-input` (App.css:112), `.sidebar-filter` (App.css:434, wraps a transparent input), `.composer textarea` (App.css:959), `.admin-search` (`.input` in a wrapper), `.key-row .input`, `.poll-opt-edit .input`, `.inline-form .input`, `.field`, `.field.grow`, `.label`, `.field-hint` (receipts.css:134 is scoped to `.receipt-setting`; there is no general `.field-hint`), `.help-text` (admin.css:117), `.muted-text` (App.css:51).

Specification:
- Field: height 36px, padding 8px 12px, radius `--radius-md`, fill `--field-bg`, border 1px `--border-strong`, text `--text-1`, placeholder `--text-3`.
- Focus: outline ring (section 3.3); the border becomes `--accent-text`.
- Invalid: border `--danger-text` plus a `.form-error` line below. Do not rely on colour alone; keep the message text.
- Select: same padding and height as `.input` (today 8px 10px, App.css:109; align to 8px 12px).
- Label: `.label` at `--fs-sm`, weight 600, colour `--text-2`. Hint: `--fs-xs`, `--text-3`.
- Switch (`.switch`, admin.css:918-948): 42x24, track `--offline` off and `--accent-solid` on. Knob white with `--shadow-1`. Track off `#7d8397`-equivalent gives a 3.8:1 boundary on white.
- Composer: keep the rounded composer (`.composer`, radius 16px in App.css:955, which should be `--radius-bubble`), with focus shown on the wrapper (section 3.3).

### 4.3 Chips, badges, tags and status

Classes in use, grouped by role:
- Counters (pill numbers): `.unread-badge` (App.css:518), `.mention-badge` (features.css:84), `.tab-count` (admin.css:308), `.admin-badge` (admin.css:997). Four implementations; see section 5, item 13.
- Role and status: `.badge-role` (App.css:263), `.role-badge` (admin.css:139), `.role-badge.admin` (admin.css:135), `.status-chip` with `.ok`, `.suspended`, `.banned`, `.flag-open`, `.flag-upheld`, `.flag-dismissed` (admin.css:149-180).
- Severity: `.sev-chip` with `.sev-low`, `.sev-medium`, `.sev-high` (admin.css:181-204); `.flag-card.sev-border-*` (admin.css:706-714).
- Filters: `.filter-chip` and `.filter-chip.active` (admin.css:209-227); `.chip` with `.chip-x` (App.css:222-239, the selected-people chips in group forms); `.category-chip` (admin.css:205).
- Message tags: `.tag`, `.pinned-tag`, `.fwd-tag` (features.css:185-203), `.hidden-tag` (admin.css:65), `.admin-tag` (admin.css:77), `.edited` (App.css:771), `.reaction-chip` and `.reaction-count` (App.css:840-863).

Specification (one base and tone modifiers):
- Base `.tag`: height 20px, padding 2px 8px, radius `--radius-pill`, font `--fs-2xs` (11px) at weight 700, uppercase only for system tags (role, status, severity). Letter spacing `--ls-caps` for uppercase.
- Tones (text on tint, 16% fill): neutral (`--text-2` on `--surface-inset`), accent (`--accent-text` on `--accent-tint`), success (`--success-text` on 16% `--online`), warning (`--warning-text` on 16% `--away`), danger (`--danger-text` on 16% `--danger-solid`). The warning and success text colours come from section 3.1, not from the raw status colours. These pass AA on their tints.
- Counters: `.count-badge`, height 18px, min-width 18px, padding 0 5px, radius pill, `--fs-2xs` at 700, fill `--accent-solid` or `--danger-solid`, text `--on-solid`. Replace the four current counters with one class and a variant, keeping the same size.
- Reaction chip: height 24px, padding 2px 8px, `--fs-sm`, border 1px `--border`. "Mine" state: border `--accent-text`, fill `--accent-tint`. Count text uses `--text-2`.
- Remove the duplicate `.role-badge` and `.badge-role`: keep one, with the `.admin` variant.

### 4.4 Cards and panels

Classes in use: `.admin-panel` (admin.css:330), `.stat-card` (611), `.flag-card` (696), `.table-wrap` (363), `.admin-split-main` (813), `.provider-card` (1122), `.provider-status` (1170), `.backlog` (1209), `.privacy-note` (1153), `.inline-panel` (563), `.mini-row` (646), `.t-msg` (858), `.auth-card` (App.css:355), `.empty-card` (App.css:555), `.facts > div` (526).

Specification:
- Card (`.admin-panel`, `.stat-card`, `.table-wrap`, `.flag-card`, `.auth-card`): fill `--surface`, border 1px `--border`, radius `--radius-xl` (14px), padding 16px (panel) or 14px (stat). Elevation: none on the page; `--shadow-2` only when floated.
- Nested panel (`.provider-card`, `.provider-status`, `.backlog`, `.privacy-note`, `.inline-panel`, `.mini-row`, `.t-msg`, `.facts > div`): fill `--surface-inset`, not `--bg`. Today the nested panels use `--bg` on `--surface` cards (admin.css:1130, 1178, 1215, 1158), so the nesting is inverted relative to the page. Keep the 1px border on nested boxes that need a boundary.
- Flag card severity: keep the 4px left border in the solid status colours (`--online`, `--away`, `--danger-solid`). A 4px bar is non-text, and these pass 3:1 on white (3.2, 3.3 and 5.6). The severity chip inside the card carries the text label, so colour is not the only cue.

### 4.5 Modals, drawers and the admin console

Classes in use: `.modal-backdrop` (App.css:1040, z50), `.modal` (1051), `.modal-head` (1064), `.modal-body` (1076), `.modal-foot` (App.css:284), `.admin-overlay` (admin.css:238, z60, full screen), `.admin-drawer-backdrop` (465, z65, scrim `rgba(10,12,20,.4)`), `.admin-drawer` (474), `.drawer-head` (483), `.drawer-body` (498), `.admin-head` (248), `.admin-tabs` (280), `.admin-body` (318).

Specification:
- Scrim: one token, `--scrim` (light `rgba(10,12,20,.5)`, dark `rgba(0,0,0,.6)`). Today the modal scrim is .45 and the drawer scrim is .4.
- Dialog (`.modal`): width 480px max, radius `--radius-2xl` (18px), fill `--surface`, border 1px `--border`, `--shadow-3`. On mobile (`max-width: 767px`) it becomes a bottom sheet with the top radius only.
- Header: 17px title (`--fs-lg`), close button as `.icon-btn` at the top right. Keep Escape to close (Modal.tsx:11-14) and add focus management (section 6.6).
- Drawer (`.admin-drawer`): width 460px, full height on mobile, `--shadow-3`, header and body as above.
- Admin console: full-screen overlay, header `.admin-head` at surface with a border, tab bar `.admin-tabs` (section 4.7).

### 4.6 Tooltips

There is no tooltip component. Icon buttons get a native `title` plus `aria-label` (Icon.tsx:143-154, through `IconButton`). That is acceptable for desktop, and keeps the accessible name. Two additions:
- Keep `title` only for supplementary text; the accessible name must come from `aria-label`.
- If a styled tooltip is added later: fill `--text-1` (inverted), text `--surface`, `--fs-xs`, radius `--radius-md`, padding 4px 8px, `--shadow-2`, z `--z-popover`, delay 400ms, and show on `:focus-visible` as well as hover.

### 4.7 Toasts, tabs and tables

Toasts: one component (`ReportMessage.tsx:42`, `.toast` in admin.css:92-106). Spec: `position: fixed; left: 50%; bottom: 24px` (16px on mobile), fill `--text-1` with text `--surface` (inverted, which works in both themes), radius pill, padding 10px 16px, `--fs-md`, weight 600, `--shadow-3`, z `--z-toast`, `role="status"`. Move the rule out of admin.css into the shared stylesheet.

Tabs: two idioms exist, and both are fine if named. Underline tabs for sections (`.admin-tabs` and `.admin-tab`, admin.css:280-307): the active tab uses `--accent-text` with a 2px underline in `--accent-solid`. Pill chips for filters (`.filter-chip`, admin.css:209-227). Use underline tabs for a set of views, pills for a set of filters. Active state: `--accent-text` on `--accent-tint` passes (4.6:1 light, 5.2:1 dark, section 2.4), so keep the accent text and add the accent border for the filter pills.

Tables: `.admin-table` (admin.css:370) with `th` at `--fs-xs`, weight 700, caps, colour `--text-3` (was `--text-faint`, 2.6:1), and `td` at `--fs-md`. Row hover `--surface-hover`. Numeric columns use `.num` (keep one definition). Header sticky on scroll, as now. Pagination `.admin-pager`.

### 4.8 Avatars and presence

Classes in use: `.avatar` (App.css:292, default 40px, inline size), `.avatar img`, `.avatar-wrap`, `.presence-dot` with `.online`, `.away`, `.dnd`, `.offline` (App.css:316-341), `.msg-avatar` (App.css:668, 32px), `.me-avatar` (App.css:1206).

Specification:
- Size classes replace the inline `width`, `height` and `fontSize` (Avatar.tsx:19): `.avatar--24`, `--28`, `--32`, `--40`, `--56` with initials at 0.38 of the size, weight 700. Keep the `size` prop, but map it to a class.
- Initials colour: `avatarInk(background)` (section 3.2). Ink for most palette colours; white only where it passes.
- Presence dot: 12px, border 2px `--surface`, fill from the presence tokens. Presence is also conveyed by text in the tooltip only (`PresenceDot` uses `title`); add visually hidden text for screen readers (section 6.5).

### 4.9 Skeletons and loading

There are no skeletons. Loading uses `.spinner` (App.css:8-15, 28px, 3px ring) and the text `.loading-more` (App.css:625). Spec for a future skeleton: `.skeleton` with fill `--surface-inset`, shimmer off under reduced motion (section 3.3), radius `--radius-md`, height matching the row it replaces. For now, keep the spinner and make it a static ring under reduced motion (section 3.3 does this).

### 4.10 Menus, popovers and message actions

Classes: `.mention-popup` (features.css:12, radius 12, z20), `.conv-menu-pop` (features.css:435, radius 12, z30), `.receipt-popover` (receipts.css:38, radius 14 via `--radius`, z50), `.reaction-picker` (App.css:898, pill, z5), `.msg-actions` (App.css:872, radius 10, z auto).

Spec: all menus `--surface`, border 1px `--border`, radius `--radius-lg` (12), `--shadow-2`, z `--z-dropdown` (mention list) or `--z-popover` (others). Items `--fs-md`, padding 8px 10px, hover `--surface-hover` (not `--surface-active`; section 5 item 17). Keep the reaction picker as a pill.

---

## 5. Top 20 visual inconsistencies

Ordered by impact. Each has the location and the fix (tokens are from section 3).

| # | Inconsistency | Where (file:line) | Fix |
|---|---|---|---|
| 1 | Timestamps, meta and labels use `--text-faint` (`#9a9fae` light, 2.2 to 2.6:1 on surfaces; `#6b7184` dark, 2.7 to 3.9:1) | index.css:12, 41, 63; App.css:280, 505, 709, 750, 829, 931; admin.css:392, 535, 553, 681; receipts.css:95, 105 | Alias `--text-faint` to `--text-3` (done in section 3.1). Keep `--text-4` for decoration only. |
| 2 | Muted text on the selected row and on `--bg` fails (4.0 to 4.3:1) | App.css:511 (`.conv-preview` on `.conv-item.active`), App.css:1016 (`.reply-bar-body`), admin.css:119 (`.help-text`), admin.css:674 (`.mini-sub`) | Use `--text-2` for secondary text on tinted or grey backgrounds. |
| 3 | Accent is used as a fill and as text. Dark fills are `#8b7cff` with white text (3.3:1). The fill colour changes meaning between themes | index.css:13, 42, 64; App.css:145, 519, 977; admin.css:136, 276, 944; features.css:48, 77, 91, 165 | Fills use `--accent-solid` (`#5b4bf0`, 5.7:1 in both themes). Text uses `--accent-text`. Section 3.4 lists the changes. |
| 4 | Primary hover gets lighter in dark and darker in light. White text on the dark hover (`#9d91ff`) is 2.7:1 | index.css:14, 43, 65 | `--accent-hover: #4c3ce0` in both themes. |
| 5 | Accent text on the selected tint fails (3.7:1 light, 4.1:1 dark) | admin.css:226-227 (`.filter-chip.active`), App.css:476-477 (`.conv-item.active` tint), features.css:40 (`.mention-option.active`) | `--accent-text` is `#5b4bf0` in light (4.6:1 on tint) and `#a195ff` in dark (5.2:1). Filter pills use `--text-1` with an accent border (`--accent-solid`). |
| 6 | Status text colours fail on light surfaces (online 2.8 to 3.2:1, away 2.0:1). Chips mix the raw status colour as text | admin.css:162, 166 (`.status-chip.ok`, `.suspended` uses `--away`), 179, 194 (`.sev-low`); App.css:64 (`.notice-ok`); admin.css:973 (`.test-result.ok`) | `--success-text` `#17704a` and `--warning-text` `#975300` for text; raw `--online` and `--away` only for dots and bars. |
| 7 | Danger text is `#e5484d` (3.4 to 3.9:1 on white and `--bg`) | index.css:19; App.css:58 (`.form-error`), 69 (`.error-text`), 155 (`.btn.danger`), 867 (`.msg-error`); admin.css:74 (`.hidden-tag`) | `--danger-text` `#c42b31` (4.9:1 on bg). Dark `#ff7b7f`. |
| 8 | Input and control borders are `#e1e4ee` (1.3:1) on white and the field fill is `--bg`, so fields look like plain grey blocks | index.css:9; App.css:91-92 (`.input`), 115-116 (`.color-input`), 127 (`.btn` border); admin.css:1158 (`.privacy-note`) | Field: `--field-bg` + `--border-strong`. Secondary button border: `--border-strong`. Decorative borders stay on `--border`. |
| 9 | Focus outline removed on text fields; the only cue is a 1px border colour change | App.css:95 (`.input`), 451 (`.sidebar-filter input`), 966 (`.composer textarea`); admin.css:408 (`.admin-user-row:focus-visible`) | Restore the global ring on fields (section 3.3). Use `:focus-within` on wrappers. |
| 10 | Presence and receipt colours do not follow the theme, and two of the status dots fail 3:1 | index.css:20-23 (light only; dark block omits `--online`, `--away`, `--dnd`), index.css:23 (`--offline` `#a3a8b8`, 2.4:1), App.css:316-341 (presence dots), receipts.css:2-5 (receipt tokens defined only on `:root`) | Define presence and receipt tokens in both themes. Light `--away` `#c77f0a`, `--offline` `#7d8397`, `--receipt-sent` `#7d8397`, `--receipt-read` `#1388c2`. |
| 11 | Avatar initials are white on palette colours that fail (`#eab308` 1.9:1, `#22c55e` 2.3:1, `#14b8a6` 2.5:1, `#f97316` 2.8:1 and more). The colour is also used with a hard-coded white | server `routes/auth.js:14-17` (palette), App.css:298 (`color: #fff`), Avatar.tsx:19 (inline background) | `avatarInk(background)` helper (section 3.2). Darken `#6366f1` and `#a855f7`. |
| 12 | Radius sprawl: 17 values. Buttons and inputs at 10px, icon buttons at 9px, menu rows at 7px, cards at 12, 14, 18 and 20px | App.css:93, 129 (10px), 244 (9px), 895 (7px), 466 (12px), 360 (20px), 1058 (18px), 712 (16px); admin.css:273 (10px), 614 (14px via `--radius`), 1129 | Six-step radius scale (section 3.1, 3.5). |
| 13 | Four different pill counters: `.unread-badge` 20px tall, `.mention-badge` 18px, `.tab-count` 18px with a white number, `.admin-badge` 18px with a 2px ring | App.css:518-530; features.css:84-96; admin.css:308-317, 997-1012 | One `.count-badge` (18px high, `--fs-2xs`, weight 700) with `--accent-solid` or `--danger-solid` fill and `--on-solid` text. |
| 14 | Chip, tag and badge families are separate and use four font sizes (10, 10.5, 11, 11.5 px) with five paddings | App.css:263-273 (`.badge-role`) and admin.css:139-148 (`.role-badge`), identical; App.css:222-239 (`.chip`); admin.css:149 (`.status-chip` 11.5px), 181 (`.sev-chip` 11px uppercase), 205 (`.category-chip` 12px), 209 (`.filter-chip` 13px), 65 (`.hidden-tag` 10.5px), 77 (`.admin-tag` 10px); features.css:191 (`.tag` 11px) | One `.tag` base (section 4.3) with tone modifiers; remove the duplicate `.badge-role`. |
| 15 | Button and icon sizes are arbitrary: 28, 30, 32, 34, 36, 38px, all for "small" actions | App.css:130 (`.btn` 9px 16px), 164 (`.btn.small` 5px 10px, 30px high), 242-243 (`.icon-btn` 34px), 893-894 (`.msg-actions .icon-btn` 28px), 973-974 (`.send-btn` 38px); features.css:160-161 (`.audio-toggle` 32px); admin.css:271-272 (`.admin-title-icon` 36px); App.css:914-915 (`.reaction-picker button` 36px) | Three control heights: 28 (sm), 36 (md, default), 44 (touch). Icon buttons at 34 in headers; 28 in the action bar only on pointer devices. |
| 16 | On touch devices the message action bar is always visible and sits over the message above it (`top: -8px`) | App.css:872-885 (`.msg-actions`), 1154-1158 (`@media (hover: none)`); seen in `shots/chat-dark-390.png` | Show actions on long-press or tap-to-select and place them below the bubble, or in a bottom sheet. Targets at least 36px. |
| 17 | Hover and selected states use different tokens for the same meaning | App.css:1205 (`.me-card:hover` uses `--surface-active`), features.css:38-40 (`.mention-option` hover uses `--surface-active`), App.css:471 (`.conv-item:hover` uses `--surface-hover`), App.css:1104-1108 (`.result-item:hover` `--surface-hover`, `.selected` `--surface-active`) | Hover is `--surface-hover`. Selected or active is `--accent-tint` with the accent text (section 3.1). |
| 18 | Four section-heading treatments | App.css:275-282 (`.section-title`, 12px 700 caps 0.06em faint), App.css:633-641 (`.day-divider`, 12px 600 faint), admin.css:548-554 (`.drawer-section h4`, 12px caps 0.06em faint, no weight), receipts.css:72-79 (`.receipt-section-title`, 11px 600 caps 0.04em muted); admin.css:620-626 (`.stat-label`, 12px caps 0.04em muted) | One `.eyebrow` class: `--fs-xs`, weight 700, `--ls-caps`, `--text-3`. Use it for all section titles and stat labels. |
| 19 | z-index: 8 values for 10 uses, one collision (5 used twice), and the receipts popover sits at the same level as the modal | App.css:909 and features.css:111 (both 5); receipts.css:42 and App.css:1047 (both 50); admin.css:104 (toast 70, defined in admin.css but used app-wide) | Scale in section 3.1; receipts popover to `--z-popover`; move the toast rule. |
| 20 | Motion: 5 transition durations, 3 fade-in durations; the spinner, voice pulse, flash background and reaction-picker scale are not reduced-motion guarded | App.css:14 (spinner, infinite), 363 (fade 0.25), 910 (fade 0.12), 925 (scale 1.12), 1048 (fade 0.15); features.css:124 (voice-pulse, infinite), 385 (flash-bg); admin.css:1204 (quota bar 0.3s); features.css:261 (poll bar 0.25s) | Motion tokens (section 3.1) and the global reduced-motion rule (section 3.3). |

Also noted, lower priority:
- Duplicated declarations: `.composer-wrap` and `.composer` (App.css:944-957 and features.css:4-9), `.num` (admin.css:131 and 1113), `textarea.input` (App.css:103, admin.css:988, 1021), `.role-badge` and `.badge-role`. Delete the duplicates.
- Dark palette stored twice (index.css:31-52 and 54-72). Keep, but treat as one list when editing.
- Select and input paddings differ (App.css:94 `9px 12px`, App.css:109 `8px 10px`).
- Nested panels use `--bg` inside `--surface` cards (admin.css:1130, 1158, 1178, 1215). Use `--surface-inset`.
- Shared utilities and the toast live in admin.css (admin.css:92-134). Move `.toast`, `.sr-only`, `.help-text`, `.btn-row`, `.nowrap`, `.num` to a shared file.
- Breakpoints 640, 767 and 900 (admin.css:1045, App.css:1160, admin.css:1026). Keep as documented in section 3.6.
- Avatar sizes are inline (Avatar.tsx:19) while every other component uses classes.
- Settings labels are 3px out of line in the "Avatar color" row (`settings-light-1280.png`). The `.row-2` (App.css:192) aligns to the flex end with a label of different height.
- Hard-coded white in 9 places (section 3.4).
- The `me-card` `border-top` fallback and single-line formatting (App.css:1203-1210).
- Two scrims (modal .45, drawer .4) (App.css:1043, admin.css:469).

---

## 6. Accessibility

### 6.1 Focus-visible

- Good: a global ring exists (index.css:113-116, `outline: 2px solid var(--accent)`, `outline-offset: 2px`). In the settings modal a Tab press to a button shows `outline: solid 2px` in the accent colour (measured in both themes).
- Broken: text fields have `outline: none` in four places (App.css:95, 451, 966; admin.css:408). The only cue is a border colour change (`#e1e4ee` to `#6d5efc`). Fixes are in section 3.3.
- Redundant: `receipts.css:29-32` repeats the global ring for `.receipt-button`. Remove it when the global rule is confirmed.
- The ring colour should be `--focus-ring`, which keeps 3:1 against both the surface and the accent tint (`#5b4bf0` on `#e8e6ff` is 4.6:1; dark `#a195ff` on `#2a2a5c` is 5.2:1).

### 6.2 Reduced motion

- Current: only `admin.css:1102-1111` stops the admin overlay, drawer, toast and switch animation.
- Unguarded: spinner (App.css:14, infinite), reaction-picker scale (App.css:925), fade-ins (App.css:363, 910, 1048), voice pulse (features.css:124, infinite), flash background (features.css:385), quota and poll bar width transitions (admin.css:1204, features.css:261).
- Fix: the global rule in section 3.3. The spinner keeps a static ring so the loading state is still visible. The voice pulse becomes static so the recording indicator stays on.

### 6.3 Contrast failures and fixes

Summary (full data in section 2.3 and 2.4):

| Where | Failing pair | Ratio | Fix |
|---|---|---|---|
| Timestamps, day labels, section labels, table headers | `#9a9fae` on surface (light) | 2.6 | `--text-3` (5.8:1) |
| Same, dark | `#6b7184` on surface (dark) | 3.6 | `--text-3` `#9499ac` (5.8:1) |
| Previews and help text on tint or `--bg` | `#6a7082` on `#e8e6ff` / `#eef0f6` | 4.0 / 4.3 | `--text-2` `#4f5569` (6.1 / 6.5) |
| Primary button and unread badge (dark) | white on `#8b7cff` | 3.3 | `--accent-solid` `#5b4bf0` (5.7) |
| Filter chip active (both) | `#6d5efc` / `#8b7cff` on tint | 3.7 / 4.1 | `--accent-text` `#5b4bf0` (4.6) / `#a195ff` (5.2) |
| Status text (light) | `#30a46c` on bg | 2.8 | `--success-text` `#17704a` (5.3) |
| Away status text (light) | `#f5a524` on surface | 2.0 | `--warning-text` `#975300` (5.9 on surface) |
| Danger text (light) | `#e5484d` on bg | 3.4 | `--danger-text` `#c42b31` (4.9) |
| Poll meta and totals on own bubble | white at .85 and .7 opacity on `#6d5efc` | 2.6 / 3.7 | Use full `--on-solid` and remove the opacity; keep the colour distinct with weight |
| Code on own bubble | white on `rgba(127,127,160,.18)` over accent | 4.45 | Use `rgba(255,255,255,.18)` on own bubbles, so the code block lightens rather than greys |
| Input border (light and dark) | `#e1e4ee` on white; `#272c3b` on `#161922` | 1.3; 1.3 | `--border-strong` `#7d8397` (3.8) and `#646b80` (3.3) |
| Offline dot (both), away dot (light) | `#a3a8b8` light; `#5c6275` dark; `#f5a524` light | 2.4; 2.9; 2.0 | `--offline` `#7d8397` (3.8 light, 4.7 dark); `--away` `#c77f0a` (3.3) |
| Receipt ticks (light) | `#9a9fae` sent, `#34b7f1` read on white | 2.6, 2.3 | `--receipt-sent` `#7d8397` (3.8), `--receipt-read` `#1388c2` (3.9) |
| Avatar initials on palette | white on `#eab308`, `#22c55e`, `#14b8a6`, `#f97316`, others | 1.9 to 3.8 | Ink or white by `avatarInk()`; darken `#6366f1` and `#a855f7` |
| Brand mark | white on `#c084fc` end of gradient | 2.6 | Darken the gradient end, or use ink on the mark (3:1 applies to large text; logotypes are sometimes exempt, but this one is a UI mark) |
| Quota track | `#ffffff` on `#eef0f6` | 1.1 | Track on `--border-strong` at 25% (or `--surface-inset`) so the empty part is visible |

### 6.4 Target size

- Message action buttons at 28x28 (App.css:893-894) on touch devices. WCAG 2.2 AA (2.5.8) needs 24x24 with spacing. Acceptable on pointer devices, too small for touch. Move them to 36px on `(hover: none)`.
- Small button `.btn.small` is 30px high (measured 84x30). Passes 24px; below the 44px touch recommendation for the mobile sheet actions.
- `.chip-x` (App.css:232-239) is `line-height: 1` with `padding: 0 4px` and a 16px font, so it is about 16px tall. That fails 2.5.8. Give it `min-width: 24px; min-height: 24px`.
- `.conv-menu-btn` 34x34 (measured) is fine.
- Reaction picker buttons are 36px (App.css:914-915) with 2px gaps. Passes; keep.

### 6.5 Colour-only information

- Presence: online, away, do-not-disturb and offline are dots only. Status text exists in `title` (`PresenceDot`, Avatar component), which screen readers do not reliably announce. Add visually hidden text (`.sr-only`) next to the dot, and make sure the colour pairs are distinguishable in greyscale (they are not: away and online differ by hue only).
- Receipts: "delivered" and "read" both show double ticks and differ only by colour (`receipts.ts:31-32` and `ReceiptTicks.tsx:40-45`). Add a shape or a label for read, or an `aria-label` that says the state. Also see the contrast fix above.
- Poll results: bars plus percentage text (good). Picked state is an accent border and an inset ring (features.css:248-251) that is not announced. Add `aria-pressed` or a visible "Your vote" label.

### 6.6 Dialogs

- `Modal.tsx:10-33` sets `role="dialog"`, `aria-modal="true"` and closes on Escape and scrim click. It does not move focus into the dialog on open, does not trap Tab inside it, and does not return focus to the trigger on close. Keyboard users can tab out into the page behind the scrim.
- Fix: focus the first focusable element (or the dialog) on open, trap Tab within the dialog, and restore focus to the element that opened it on close. The report toast (`role="status"`, `ReportMessage.tsx:42`) is correct.
- Admin tabs use `role="tablist"` and `role="tab"` (AdminConsole.tsx:74-79). Check that each tab has `aria-selected` and `aria-controls`, and that arrow keys move between tabs.

### 6.7 Theme

- `color-scheme` is set on `:root` in both blocks (index.css:4, 33, 55), and the page has `<meta name="color-scheme" content="light dark">` (index.html). Native controls (select, scrollbars, date pickers) follow the theme. Good.
- The dark-mode toggle and the system preference interact through `data-theme` (theme.ts). Keep the two dark blocks identical (section 3.1) so the toggle cannot produce a different palette.

---

## 7. Migration order

1. Replace the token block (section 3.1) and the base rules (section 3.3). Nothing should change visually except the fixes in section 6.3 that the aliases already apply (faint text, danger text, status text, presence dots, receipt ticks, input borders). Run `npm run build -w client` and the Playwright capture again.
2. Migrate fills (section 3.4, item 1) and danger fills (item 2). This is the only change that moves the brand purple; the new fill is `#5b4bf0`, slightly darker than `#6d5efc`.
3. Restore focus rings (section 3.3). Remove the four `outline: none` rules.
4. Consolidate the component classes: one `.tag` base, one `.count-badge`, one `.eyebrow`, one role badge, one `.toast` in the shared file (section 4).
5. Avatar ink helper and palette change (section 3.2). Server-side palette change in `routes/auth.js:14-17`.
6. Hover and motion rules (section 5 items 16, 17, 20; section 3.3).
7. Re-run `contrast.cjs` on the new values and the Playwright DOM audit (`shoot.cjs`, `shoot2.cjs`) to confirm the failing rows in section 2.3 pass.

---

## 8. Housekeeping

- The server on port 3203 is stopped at the end of this run. Caveat: the stop used `pkill -f` on the server command line, which matched two processes (PIDs 969 and 1246). One was this audit server; the other could not be confirmed. If another auditor was running `server/src/index.js` at the time, restart that server.
- Nothing in `client/src`, `server/src`, or the root was edited. `npm run build -w client` rebuilt `client/dist` (gitignored).
- The seeded database and uploads are in `/tmp/claude-0/a3/`. They were created for this audit only.
- Not verified: dark-mode hover states for every component, the admin Moderation and Audit tabs with real rows (the seed had no flags or audit entries; their chips were checked by token math, section 2.4), the Conversations admin tab, and the report and attachment flows. Checks for those states should be repeated after the migration.
