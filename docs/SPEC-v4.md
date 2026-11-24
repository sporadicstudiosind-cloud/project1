# SillyChat v4 — Roles, permissions, guardrails, user editing, motion (contract)

Earlier specs (SPEC.md, v2, v3) still apply. 4 parallel agents: BE-NODE, BE-WORKER, CLIENT-ADMIN, MOTION. Same ground
rules as v3 (own your files; shared files additive/block-marked `// ---- v4:<WS> ----`; both backends identical JSON).

## Roles & hierarchy
`users.role`: `'owner' | 'admin' | 'mod' | 'user'`. Rank: owner 3, admin 2, mod 1, user 0. **Exactly one owner.**
Migration: if no owner exists, the lowest-id `admin` becomes `owner` (fresh DB: first registered account = owner).
`isStaff(role)` = rank ≥ 1.
**Hierarchy rule (always enforced, not configurable):** an actor may act on a target only if `rank(actor) > rank(target)`
(no acting on equals/superiors; never on the owner), and may assign only roles with rank `< rank(actor)`
(owner assigns admin/mod/user; admin assigns mod/user; mod assigns nothing). Self-actions stay forbidden as in v3.
Ownership transfer: `POST /api/admin/owner/transfer {userId, password}` — owner only, password re-check, target must be
an existing non-banned user; owner becomes admin, target becomes owner; audited; both sessions get `account:updated`.

## Permissions
Owner has every permission implicitly. Admin & mod permissions are configurable by the owner via setting
`role_permissions: { admin: string[], mod: string[] }`.
Keys (exact strings):
`view_dashboard, view_users, edit_users, ban_users, suspend_users, delete_users, reset_passwords, logout_users,
manage_roles, review_flags, view_conversations, hide_messages, delete_messages, manage_settings, manage_ai,
manage_blocklist, manage_invites, broadcast, view_audit, export_data`
Owner-only (never grantable): `manage_permissions`, `manage_safety`, `transfer_ownership`.
Defaults — admin: ALL listed keys. mod: `view_dashboard, view_users,
suspend_users, logout_users, review_flags, hide_messages, delete_messages, view_audit`.
Endpoint → permission (both backends; 403 `{error:'You do not have permission to do that', permission}`):
stats/activity/moderation stats → view_dashboard · GET users/user detail/notes → view_users · PATCH user name/username/bio
→ edit_users · ban/unban (PATCH banned, bulk ban/unban) → ban_users · suspend/unsuspend → suspend_users · DELETE user →
delete_users · reset-password → reset_passwords · logout-all & bulk logout → logout_users · role changes → manage_roles
· notes/warnings → view_users (read) / suspend_users (write warning) · flags list/review/bulk/reopen → review_flags ·
conversations list + transcripts → view_conversations · hide → hide_messages · delete message → delete_messages ·
PATCH settings (general keys) → manage_settings; AI keys/models/providers → manage_ai; blocklist (+test) →
manage_blocklist; registration/invites → manage_invites; announcement/broadcast → broadcast; `role_permissions` →
owner; `safety_*` keys → owner · audit (+csv) → view_audit · any `format=csv` → export_data.
Socket room `admins` becomes `staff` (users with review_flags); emit `moderation:flag` there.
`Me` gains `permissions: string[]` (effective list; owner = all keys incl. owner-only). PublicUser.role shows
'owner'|'admin'|'mod'|'user'. `/api/admin/*` requires auth + staff; each route its permission.

## Guardrails ("control the freedom")
Settings (owner-only to change, readable by staff in GET settings):
- `safety_require_reason` (bool, default true): ban, suspend, delete user, bulk ban/suspend require `reason` (≥3 chars) → 400 `Please give a reason`.
- `safety_destructive_per_hour` (int 0–1000, default 20; 0 = unlimited): per actor, counts bans + suspensions + user
  deletions + message deletions (+ each user in a bulk op) over a rolling hour (count from audit_log); exceeding → 429
  `{error:'Action limit reached: N per hour. Try again later or ask the owner to raise it.', retryAfter}`. Owner exempt.
- `safety_owner_only_delete` (bool, default true): deleting accounts requires owner regardless of permissions.
- `safety_transcript_reason` (bool, default false): viewing a private conversation transcript requires `?reason=` (≥3 chars) → recorded in the audit entry; 400 otherwise.
- `safety_notify_owner` (bool, default true): emit `staff:action` {admin:{id,displayName}, action, target:{type,id,label}, at} to the owner's sockets for every destructive action by others.
All of these are audited when changed.

## Edit any user
`PATCH /api/admin/users/:id` accepts `displayName` (1–40), `username` (same rules as register: 3–24 `[a-zA-Z0-9_]`,
unique case-insensitive → 409 'Username is already taken'), `bio` (≤280). Requires edit_users + hierarchy (and an
actor may edit their own name/handle here only if they are the owner; others use their own settings). Audit
`user.edit` with `{changes: {field: [old, new]}}`. Emit `user:updated` (PublicUser) to related users and
`account:updated` (Me) to the target. Users may also change their OWN username via `PATCH /api/users/me {username}`
(same validation), unless setting `allow_username_change` (bool, default true) is false.

## Also
- `GET /api/admin/roles` → `{roles:[{role, rank, count}], permissions:{admin:[...], mod:[...]}, allKeys:[...], ownerOnly:[...]}` (view_users).
- `PATCH /api/admin/settings {role_permissions}` owner-only; validates keys; ignores owner-only keys.
- Schema: no new columns needed except possibly none (role is TEXT). Worker: `worker/migrations/0004_v4.sql` for the owner promotion (`UPDATE users SET role='owner' WHERE id=(SELECT MIN(id) FROM users WHERE role='admin') AND NOT EXISTS (SELECT 1 FROM users WHERE role='owner')`). Node: same in db.js v4 block. Register: first user → 'owner'.

## Client
CLIENT-ADMIN: admin console accessible to any staff; tabs/actions hidden or disabled (with tooltip) per `me.permissions`;
new **Roles & permissions** tab (matrix: rows = permissions grouped by area with descriptions, columns Admin / Mod, owner
edits, others read-only; role member counts; ownership transfer card for the owner with type-username + password
confirm); **Safety** section in Settings (owner-only controls with explanations); user drawer: inline edit of display
name and @handle (validation, conflict error), role select limited to assignable roles, reasons required per settings,
friendly 429 limit message; role badges (Owner crown, Admin shield, Mod badge) across the app; `staff:action` toast for
the owner; own-username change field in Settings → Profile (respect `allow_username_change` via /api/meta field
`allowUsernameChange`).
MOTION: tasteful animations & transitions app-wide (see its brief), all disabled under `prefers-reduced-motion` and the
app's reduce-motion setting (`html[data-reduce-motion="true"]`).
