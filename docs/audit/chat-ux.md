# Chat UX audit (A1)

Scope: the chat experience only. Auth, sidebar, chat view, composer, message items, reactions, polls, pins, forward, search, new DM and group dialogs, the settings/profile modal, mobile layout, light and dark themes. The admin console is out of scope.

## Method and limits

- Built the client (`npm run build -w client`, passes). Ran the Node server on port 3201 with a fresh database (`/tmp/claude-0/a1/chat.db`). Registered `alice` (first user, admin), `bob` and `carol` through the UI.
- Drove the app with Playwright (Chromium). Scripts are in `/tmp/claude-0/a1/` (`lib.js`, `step1.js` to `step6.js`). Viewports: desktop 1280x800, mobile 390x844 with `isMobile` and `hasTouch`. Light and dark themes.
- Measured rather than eyeballed where possible: contrast from computed styles and effective background, touch target sizes from bounding boxes, horizontal overflow from `scrollWidth`, keyboard behavior from real key presses.
- Screenshots are outside the repo, in `/tmp/claude-0/a1/shots/` (names below are relative to that folder).
- Read: `Sidebar`, `ChatView`, `MessageItem`, `Composer`, `MessageExtras`, `MentionPopup`, `PinnedBar`, `PollCard`, `PollDialog`, `ForwardDialog`, `SearchModal`, `NewDmDialog`, `NewGroupDialog`, `SettingsModal`, `GroupSettings`, `ChatMenu`, `ConvMenu`, `Modal`, `Icon`, `Avatar`, `ReceiptTicks`, `ReadByPopover`, `markdown.tsx`, `format.ts`, `conv.ts`, `realtime.ts`, `actions.ts`, `App.tsx`, `AuthPage.tsx`, `App.css`, `index.css`.
- Not covered: Safari and iOS, real touch hardware, voice recording (no microphone), member removal and account deletion (destructive flows exercised in code only), the Cloudflare worker backend (only the Node server was run).

## Summary

The core chat works end to end: DMs, groups, replies, reactions, edits, forwards, polls, pins, search, uploads, read receipts and typing, with no horizontal overflow at 390px. The main gaps are:

1. Touch users get message action pills that cover the text.
2. A real text-corruption bug when picking a @mention and typing right after.
3. Keyboard and screen-reader problems: conversation menus cannot be opened from the keyboard, dialogs do not trap focus, rows nest interactive controls.
4. Readability: timestamps and section labels are below WCAG AA contrast.
5. Missing "where am I" affordances: no jump-to-latest, no new-message signal, no unread divider, search does not open at the match, reload loses the open conversation.
6. Sending is not optimistic, and a failed message leaves no trace in the thread.

---

## 1. Top 25 issues (ranked by user impact)

Impact is High, Med or Low. "Evidence" gives the screenshot (in `/tmp/claude-0/a1/shots/`) or the repro.

**1. Message action pills always visible on touch and cover the text.** Impact: High.
- Where: `client/src/App.css:1154-1158` (`@media (hover: none) { .msg-actions { opacity: 1 } }`), applied to the absolute strip at `App.css:872-890` (`top: -8px; right: 6px`).
- Evidence: `53-mobile-chat-bottom-actions-always-visible.png`. Every bubble has a five-icon pill over its right edge that clips the text ("Bulk message 73 - lo...").
- Fix: on `hover: none`, keep the strip hidden. Reveal it on tap of a bubble (toggle a class) or on long-press, and place it above the bubble row rather than over the text. Targets should be at least 40px (see 23).

**2. Typed text is reordered after picking a @mention.** Impact: High (corrupts the sent message).
- Where: `client/src/components/MentionPopup.tsx:118-123`. `pick()` restores the caret with `window.setTimeout(..., 0)` after `setText`, so keystrokes typed in between land in the wrong place. Textarea is controlled at `Composer.tsx:172`.
- Repro (`step2.js`): type `ping @bo`, press Enter, type `thanks!`, press Enter. Sent text is `ping @bob ks!than`. Evidence: `14-dm-alice-messages-sent.png`.
- Fix: keep the target caret in a ref in `pick()`, and apply `setSelectionRange` in a `useLayoutEffect` after the value commits (or set value and selection together with `flushSync`). Remove the `setTimeout`.

**3. Deleting a message is one click and irreversible.** Impact: High.
- Where: `client/src/components/MessageItem.tsx:205-213` (the Delete button calls `actions.deleteMessage` directly, line 209). `client/src/actions.ts:189-198`.
- Evidence: reproduced in `step2.js`. One click replaces the message with "Message deleted", with no confirm and no undo.
- Fix: inline confirm ("Delete? Delete / Keep"), or a 5-second undo toast that delays the DELETE request. The delay variant needs no backend change.

**4. Keyboard users cannot open a conversation's menu.** Impact: High (blocks a feature for keyboard users).
- Where: `client/src/components/Sidebar.tsx:134-139`. The row's `onKeyDown` calls `preventDefault()` on Enter and Space for events bubbling from any descendant. The menu button is at `ConvMenu.tsx:39-51`, rendered at `Sidebar.tsx:154`.
- Repro (`step3.js`, `keyboardConvMenu`): focus the row, Tab to "Conversation options", press Enter. No menu opens, and the conversation is activated instead.
- Fix: in the row's `onKeyDown`, add `if (e.target !== e.currentTarget) return`.

**5. Interactive controls nested inside `role="button"` rows.** Impact: High (accessibility: screen readers merge the row and its menu into one control).
- Where: `Sidebar.tsx:127-129` (row is `role="button"` with `tabIndex=0`) containing `ConvMenu` at `Sidebar.tsx:154`. Flagged as `nested-interactive: conv-item` in `step3.js`.
- Fix: make the row a plain `div` containing a primary `<button>` for the title and preview, and a sibling menu button. Or use a `ul` with roving focus.

**6. Dialogs do not trap focus or restore it on close.** Impact: High (keyboard and screen-reader users).
- Where: `client/src/components/Modal.tsx:10-37`. It has an Escape listener and `aria-modal`, but no focus management.
- Repro (`step6.js`): focus Settings, press Enter, press Tab repeatedly. Focus leaves the dialog after a few presses. After Escape, focus lands on an input in the page, not on the Settings button that opened the dialog.
- Fix: on mount, focus the first control. Trap Tab and Shift+Tab inside `.modal`. Store `document.activeElement` on mount and restore focus to it in cleanup.

**7. Muted text fails WCAG AA contrast in both themes.** Impact: High (affects timestamps and labels everywhere).
- Where: `client/src/index.css:12` (light `--text-faint: #9a9fae`), `index.css:41` and `:63` (dark `#6b7184`). Used at `App.css:280` (section titles), `App.css:505` (conversation time), `App.css:638` (day dividers), `App.css:709` (message time, 11px), `App.css:749` (deleted messages).
- Measured (`step5.js`, `step6.js`): light message time 2.32:1 at 11px, conversation time 2.64:1, day divider 2.32:1, section title 2.64:1. Dark message time 3.91:1, conversation time on the selected row 2.73:1. Also the conversation preview (`--text-muted`, `App.css:509-516`) on the selected row is 4.04:1 in light.
- Fix: light `--text-faint: #5f6578` (5.80:1 on white, 5.09:1 on the page background, 4.75:1 on the selected row). Dark `--text-faint: #959bb0` (6.35:1 on the surface, 4.79:1 on the selected row). For the selected row, use `--text` for the preview or a lighter active background.

**8. Hover action strip covers content on desktop.** Impact: Med-High.
- Where: `App.css:872-890` (strip sits at `top: -8px` over the bubble header and first line).
- Evidence: `24-alice-poll-results.png` (the poll question is hidden under the strip), `29-group-pinned-bar.png` (author name, time and "Pinned" label hidden).
- Fix: anchor the strip to the header row above the bubble, or in the gutter beside it. Do not overlay the first content line.

**9. No jump-to-latest and no new-message signal when scrolled up.** Impact: High.
- Where: `client/src/components/ChatView.tsx:99-103` (`stickRef` only controls auto-scroll), `ChatView.tsx:79-81`.
- Evidence: `42-new-message-while-scrolled-up.png`. A new message arrived 2,011px below the viewport with no indicator (`step3.js` measured the distance).
- Fix: when `stickRef` is false and a `message:new` arrives for this conversation, show a "New messages (n)" pill that scrolls to the bottom. Show a down-arrow button whenever the distance from the bottom exceeds about 300px.

**10. Sending is not optimistic, and failed messages vanish from the thread.** Impact: High.
- Where: `client/src/actions.ts:174-182` (message appended only after the API responds). `client/src/components/Composer.tsx:86-96` (text is restored, raw server error is shown).
- Evidence: `45-send-failure-state.png` (red "Internal error, please retry" above the composer, text restored, no message in the thread). `46-network-drop-send.png` (network drop: nothing in the thread, no retry).
- Fix: insert a local message with a client id and status `sending`. On failure, mark it `failed` in the thread with Retry and Discard. Show plain-language copy ("Could not send. Check your connection.") instead of the raw error.

**11. Edit mode has no visible Save or Cancel.** Impact: Med-High (touch users and discoverability).
- Where: `client/src/components/MessageItem.tsx:104-116`. The only affordances are the keyboard handler (`onEditKey`, lines 54-61) and the hint text at line 115 ("Enter to save, Esc to cancel").
- Evidence: `32-edit-mode.png` (bare textarea and hint line, no buttons). Shift+Enter cannot be discovered either.
- Fix: render Save and Cancel buttons under the textarea (`message-edit-save`, `message-edit-cancel`). Keep Enter and Esc as shortcuts.

**12. Native browser dialogs for destructive and error flows.** Impact: Med-High.
- Where: `SettingsModal.tsx:73` (delete account confirm), `GroupSettings.tsx:62` (leave group), `ChatMenu.tsx:32` (block confirm) and `:37` (alert), `MessageExtras.tsx:40` (pin error alert).
- Fix: a shared `ConfirmDialog` component, plus the toast system in item 13.

**13. No toast system; feedback is inconsistent or missing.** Impact: Med-High.
- Where: `SettingsModal.tsx:50` and `:65` (inline notes that stay until the next action), `ChatView.tsx:141` (mute failure swallowed by `.catch(() => {})`). The only toast is local to `moderation/ReportMessage.tsx:9-45`.
- Fix: a `ToastProvider` with an `aria-live="polite"` region. Use it for mute, pin, block, profile saved, password changed and errors.

**14. Fenced code blocks do not render; sidebar previews show raw markdown.** Impact: Med.
- Where: `client/src/markdown.tsx:5` (the `TOKEN` regex handles inline code only, no triple-backtick block). `client/src/conv.ts:58-65` (`previewText` returns the raw body).
- Evidence: `14-dm-alice-messages-sent.png` (a fenced block shows as literal backticks and text). Sidebar preview "You: Check **this** out: `npm run bu..." in `13-mention-popup-open.png`.
- Fix: add a fenced-block token to `TOKEN` that renders `<pre><code>`. In `previewText`, strip `**`, `*` and backticks.

**15. Search results do not show the match or open at it.** Impact: Med-High.
- Where: `client/src/components/SearchModal.tsx:47-51` (`open()` only selects the conversation). `SearchModal.tsx:89` (raw `slice(0, 140)`, no highlight). Conversation loads the newest 50 only (`actions.ts:140-145`), so older hits cannot be reached.
- Evidence: `35-search-results.png` (no term highlighted). `36-after-search-result-click.png` (opens at the newest messages, not the match).
- Fix: `GET /api/conversations/:id/messages?around=<messageId>` (small backend change). Scroll to and flash the target. Highlight the term with `<mark>`. Use the server FTS `snippet()` for the excerpt.

**16. Open conversation is lost on reload; no URL routing.** Impact: Med.
- Where: `client/src/App.tsx:43-44` and `:59`. `actions.ts:140-145` (`activeId` lives only in memory).
- Evidence: `39b-after-reload-no-open-conversation.png` (reload lands on the Welcome panel). Opening a chat pushes nothing onto browser history (no routing in the code), so Back leaves the app rather than returning to the list.
- Fix: persist the active id in the URL hash (`#/c/<id>`) or in `sessionStorage`. Handle `popstate`.

**17. Timestamps only on the first message of each run; reply quotes do not link.** Impact: Med.
- Where: `MessageItem.tsx:86-93` (time rendered only when `first`). `MessageItem.tsx:97-102` (reply quote is not clickable).
- Evidence: `43-loading-older-messages.png` shows a run of bulk messages with one time stamp for the whole run.
- Fix: on hover, show the time in the left gutter for continuation rows, with the full date as the `title`. Make the quote a button that loads and scrolls to the parent (same endpoint as item 15).

**18. Reaction picker is a fixed six-emoji strip and does not close on Escape.** Impact: Med.
- Where: `MessageItem.tsx:15` (fixed list), `MessageItem.tsx:217-231` (picker, no Escape or outside-click close). Reaction chips at `MessageItem.tsx:157` use the title "React" even when the viewer has not reacted, which is misleading.
- Evidence: `60-reaction-picker-first-message.png`. `step6.js` shows the picker still open after Escape.
- Fix: a real emoji picker (see improvement 8 below). Close on Escape and outside click. Set `aria-expanded` on the trigger.

**19. Images open the raw file in a new tab; no lightbox; no size reserved.** Impact: Med.
- Where: `MessageItem.tsx:240-245` (`<a target="_blank">` wrapping the image). `App.css:802-808` (no width or height, so the list jumps as images load).
- Fix: a lightbox with Escape and arrow keys, plus download. Store width and height at upload and set them on `<img>`.

**20. Composer has no paste or drag-and-drop upload.** Impact: Med.
- Where: `Composer.tsx:108-124` (`onFile` only fed by the hidden input). `Composer.tsx:154-164` (no drop or paste handlers anywhere in the client).
- Fix: `onPaste` (files from `clipboardData`) and `onDrop` on the composer, with a drop overlay. Reuse `onFile`.

**21. Menus and popups do not follow ARIA menu and listbox patterns.** Impact: Med.
- Where: `ConvMenu.tsx:53-66` (`role="menu"`, but focus is not moved in and there are no arrow keys). `ChatMenu.tsx:18-25` (no Escape). `MentionPopup.tsx:56` and `Composer.tsx:165-175` (listbox without `aria-activedescendant` on the textarea). `MentionPopup.tsx:138` (Tab accepts a suggestion, which traps focus).
- Fix: focus the first item on open, support arrows, Home and End, and Escape returning focus to the trigger. Set `aria-activedescendant` on the textarea.

**22. No live region for new messages or typing; the typing row shifts the list.** Impact: Med.
- Where: `ChatView.tsx:155` (no `role="log"` or `aria-live`). `ChatView.tsx:176-180` (the indicator is mounted only while someone types, so the list height changes). `App.css:935-941` already reserves `min-height: 20px`, which the conditional render defeats.
- Fix: always render `.typing` at fixed height. Put `role="log" aria-live="polite"` on the transcript, or use a separate announcer for new messages in the open conversation.

**23. Touch targets are below 44px.** Impact: Med (mobile).
- Where: `App.css:241-247` (icon buttons 34px), `App.css:892-896` (message actions 28px), `App.css:972-976` (send button 38px).
- Measured (`step5.js`): header icons 34px, composer icons 34px, message actions 28px.
- Fix: `@media (pointer: coarse) { .icon-btn { width: 44px; height: 44px } }`, and 40px or more for message actions.

**24. No connection-state UI.** Impact: Med.
- Where: `realtime.ts:32-35` (reconnect only triggers a resync). `realtime.ts:104-115` (no `disconnect` listener). No banner exists in the client.
- Evidence: `step4.js` (`socketDrop`). Offline for 2.5 seconds with no indicator (`48-offline-no-indicator.png`).
- Fix: subscribe to socket `connect` and `disconnect`, show a slim "Reconnecting..." banner, and explain failed sends (item 10).

**25. Pins are hard to manage.** Impact: Med.
- Where: `client/src/components/PinnedBar.tsx:18-27` (a pin not in memory only flashes the bar; the message is never loaded). `PinnedBar.tsx:30-36` (no unpin, no list, each click just cycles).
- Evidence: `29-group-pinned-bar.png`.
- Fix: a pinned-messages sheet with Jump and Unpin actions. Use the load-around endpoint from item 15 for pins outside the loaded window.

### Also noted (below the top 25)

- Single-choice poll votes fire on click with no confirm or undo (`PollCard.tsx:40-47`).
- Voter avatars identify voters only through a `title` tooltip (`PollCard.tsx:85-91`), with no keyboard access.
- Every remove-option button in the poll dialog has the same label, "Remove option" (`PollDialog.tsx:89-92`).
- Forward dialog shows no preview of the forwarded message, no filter, and no comment field (`ForwardDialog.tsx:43-66`). Confirmed visually in `30-forward-dialog.png`.
- Removing a group member has no confirm (`GroupSettings.tsx:146-148`), while leaving the group does (`:62`).
- "Log out" sits inside the Danger zone (`SettingsModal.tsx:188-210`, button at `:205-208`).
- Save profile has no dirty state, and the "Profile saved" note persists (`SettingsModal.tsx:50`, `:136-139`).
- Auth: no hint for username rules (3-24 letters, digits or underscore) or password length (8 or more). The register password input has no `minLength` (`AuthPage.tsx:44-80`, password input `:71-79`).
- Conversation menu: Mute has no icon while Pin and Archive do (`ConvMenu.tsx:54-64`).
- Placeholders used as the only label: `NewDmDialog.tsx:27-34`, `NewGroupDialog.tsx:73-79`, `SearchModal.tsx:55-62`.
- Header icon buttons (`Sidebar.tsx:43-54`) are icon-only, with `title` as the only visible hint.
- No `prefers-reduced-motion` in the chat styles (spinner `App.css:8-15`, fade-in `:23-30`, reaction picker `:910`, modal backdrop `:1048`). `admin.css:1102` has one.
- Empty main panel (`App.tsx:63-69`) is text only, with no call to action.

### Verified working (no action needed)

- Auth: inline duplicate-username error (`05-register-duplicate-error.png`), inline wrong-password error, first user gets the admin badge.
- Presence dots, "Last seen" in the chat header (`53-mobile-chat-bottom-actions-always-visible.png`), date dividers ("Today"), author grouping with a 5-minute gap.
- Read receipts: sent, delivered and read ticks; group "Read by" popover; "seen by" avatar stack.
- Typing indicator appears and clears (`19-alice-typing-indicator-and-receipts.png`).
- Reply, reactions, edit, delete, pin, forward, polls (create, vote, close), image upload, search and sidebar unread badges all work end to end.
- Failed sends keep the draft instead of losing it.
- No horizontal overflow at 390px (`scrollWidth` equals `clientWidth` on the list and the chat). Long URLs wrap inside bubbles.
- Escape closes modals (exercised in the scripts). A global focus ring is defined (`index.css:113-116`).
- Dark theme is coherent (`39-dark-mode-dm.png`, `50-dark-system-pref-desktop.png`).

---

## 2. High-value improvements and missing features

Size: S (under a day), M (a few days), L (a week or more). Backend column says what the Node server needs. The worker has the same contract and would need the same change.

| # | Improvement | Size | Backend | Notes |
|---|---|---|---|---|
| 1 | Message context menu and mobile long-press action sheet (copy text, reply, react, edit, delete, pin, forward, report, select) | M | No | Replaces five to six icon buttons. Fixes items 1 and 8 together. |
| 2 | Jump-to-latest button and "New messages (n)" pill | S | No | Uses `stickRef` plus `message:new` (item 9). |
| 3 | Unread divider ("New messages") and mark as unread | S | Divider: no. Mark unread: S | `conversation_members.last_read_message_id` already exists. The current read endpoint only moves forward, so mark-unread needs a small endpoint. |
| 4 | Full timestamps: gutter time on hover, full date tooltip, "edited at" | S | No | Fixes the time gap in item 17. |
| 5 | Image lightbox with arrows, zoom and download; a per-conversation media gallery | M | Optional S (dimensions at upload) | Fixes item 19. The gallery needs a `kind=image` filter on messages. |
| 6 | Drag-and-drop, paste-to-upload, staged multi-file with thumbnails | M | No for one file. L for multiple attachments per message | Single-file paste and drop need no backend change. Multiple files need an `attachments[]` schema change. |
| 7 | Link previews (title, description, image card) | L | Yes | Server-side fetch with SSRF protection, timeouts, caching. Moderation should see the URL text, not only the card. |
| 8 | Full emoji picker with search, categories, recents and skin tones | M | No (recents can live in localStorage) | Replaces the six fixed reactions (item 18). Also used by the composer. |
| 9 | Keyboard shortcuts: Ctrl/Cmd+K quick switcher, Up to edit your last message, Esc cancels reply or edit, Alt+Up/Down between chats, "?" for a cheat sheet | S-M | No | The switcher reuses the conversation list and search. |
| 10 | Notification controls: per-conversation level (all, mentions only, off), sound toggle, quiet hours, test notification | M | Per-conversation level: S (column plus PATCH). Sound and quiet hours: No (localStorage is enough to start) | `notify.ts` already gates on `document.hidden` and mute. |
| 11 | Profile popover on avatar or name click (bio, status, last seen, mutual groups, Message, Block) | S | Mutual groups: S (small endpoint) | Uses the existing `GET /users/:id` for the basics. |
| 12 | Group info side panel: members with roles and presence, search, add, remove, promote, leave | M | Promote: M (role-change endpoint if not present) | Most actions exist already. The member list is currently only in the settings dialog. |
| 13 | Optimistic sending with pending and failed states, Retry, Discard | M | S (idempotency: accept a client id and return the existing message on repeat) | Fixes item 10. Required for safe retry. |
| 14 | Connection banner and resync feedback ("Reconnecting...", "Showing saved messages") | S | No | Socket events already exist (item 24). |
| 15 | Toast system, skeleton loaders for the conversation list and transcript, undo for delete and mute | S-M | Undo delete with restore: M. Delayed-send undo: No | Covers items 12, 13 and 3. Skeletons replace the bare "Loading messages..." text. |

---

## 3. Notes for the team

- Items 2, 3 and 4 in the top 25 (mention caret race, delete with no confirm, keyboard menu) are small, low-risk fixes. They are good first candidates.
- Items 7, 8 and 23 (contrast, hover strip placement, touch targets) are mostly CSS and can ship together in one pass. Item 1 needs a small amount of JS for tap-to-reveal.
- Items 15, 17 and 25 share one backend change: an `around=<messageId>` read of a conversation's messages. Land it once.
- Reproduction scripts and screenshots are under `/tmp/claude-0/a1/` and are not committed. Re-running `step2.js` onwards needs a fresh database, and `step2.js` creates the seed conversations.
