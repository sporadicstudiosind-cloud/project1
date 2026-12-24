import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || (process.env.NODE_ENV === 'test' ? ':memory:' : path.join(here, '..', 'data', 'sillychat.db'));
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const DB_FILE = DB_PATH;
export const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL DEFAULT '#6366f1',
  avatar_url TEXT,
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','away','dnd','invisible')),
  last_seen INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('dm','group')),
  name TEXT,
  topic TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  joined_at INTEGER NOT NULL,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members(user_id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  reply_to_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  attachment_url TEXT, attachment_name TEXT, attachment_type TEXT,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(body, content='messages', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF body ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
  INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
END;
`);

// Lightweight migrations for columns added after first release.
const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
const addCol = (table, cols, name, ddl) => { if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`); };
addCol('users', userCols, 'token_version', 'token_version INTEGER NOT NULL DEFAULT 0');
// v2: admin + moderation
addCol('users', userCols, 'role', "role TEXT NOT NULL DEFAULT 'user'");          // 'owner' | 'admin' | 'mod' | 'user' (v4)
addCol('users', userCols, 'banned_at', 'banned_at INTEGER');                     // permanent ban
addCol('users', userCols, 'ban_reason', 'ban_reason TEXT');
addCol('users', userCols, 'suspended_until', 'suspended_until INTEGER');         // temporary: cannot send messages
addCol('users', userCols, 'theme', 'theme TEXT'); // chosen palette id; NULL = site default (Auto)
addCol('users', userCols, 'granted_themes', 'granted_themes TEXT'); // JSON array of locked theme ids unlocked by staff; NULL = none
addCol('users', userCols, 'discoverable', 'discoverable INTEGER NOT NULL DEFAULT 1'); // public profile: shown in Discover + search
// ---- prefs ----
addCol('users', userCols, 'prefs', 'prefs TEXT'); // JSON appearance prefs (whitelisted, see prefs.js); NULL = none saved
addCol('users', userCols, 'banner_color', 'banner_color TEXT'); // #rrggbb profile banner; NULL = none
addCol('users', userCols, 'leaderboard_hidden', 'leaderboard_hidden INTEGER NOT NULL DEFAULT 0'); // staff-hidden from the leaderboard
// ---- end prefs ----
addCol('users', userCols, 'strikes', 'strikes INTEGER NOT NULL DEFAULT 0');      // cached count of non-dismissed flags
const convCols = db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name);
addCol('conversations', convCols, 'theme', 'theme TEXT'); // per-chat palette id; NULL = each member's own theme
const msgCols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
addCol('messages', msgCols, 'moderation_status', 'moderation_status TEXT');       // null|'pending'|'clean'|'flagged'|'error'|'skipped'
addCol('messages', msgCols, 'hidden_at', 'hidden_at INTEGER');                    // hidden by moderation/admin
addCol('messages', msgCols, 'kind', "kind TEXT NOT NULL DEFAULT 'user'");        // 'user' | 'system'
const memCols = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
addCol('conversation_members', memCols, 'last_delivered_message_id', 'last_delivered_message_id INTEGER NOT NULL DEFAULT 0');

db.exec(`
CREATE TABLE IF NOT EXISTS moderation_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  message_body TEXT NOT NULL DEFAULT '',            -- snapshot at flag time (survives edits/deletes)
  categories TEXT NOT NULL DEFAULT '[]',            -- JSON array of strings
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high')),
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('ai','report','admin')),
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','dismissed')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flags_status ON moderation_flags(status, id);
CREATE INDEX IF NOT EXISTS idx_flags_user ON moderation_flags(user_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT, target_id INTEGER,
  details TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
`);
// v2 features
addCol('users', db.prepare('PRAGMA table_info(users)').all().map((c) => c.name), 'read_receipts', 'read_receipts INTEGER NOT NULL DEFAULT 1');
const memCols2 = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
addCol('conversation_members', memCols2, 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');     // chat pinned in my sidebar
addCol('conversation_members', memCols2, 'archived', 'archived INTEGER NOT NULL DEFAULT 0'); // chat archived for me
const msgCols2 = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
addCol('messages', msgCols2, 'forwarded_from_id', 'forwarded_from_id INTEGER');               // original message id
addCol('messages', msgCols2, 'pinned_at', 'pinned_at INTEGER');
addCol('messages', msgCols2, 'pinned_by', 'pinned_by INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS polls (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  multiple INTEGER NOT NULL DEFAULT 0,
  anonymous INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS poll_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS poll_votes (
  option_id INTEGER NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (option_id, user_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
`);

// v3: chat + admin. Columns and tables used by routes/messages, conversations, users, features and admin.
{
  const v3Msg = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  addCol('messages', v3Msg, 'fx', 'fx TEXT'); // one-off send effect
  addCol('messages', v3Msg, 'client_id', 'client_id TEXT');                       // sender-generated idempotency key
  const v3Mem = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
  if (!v3Mem.includes('notify')) {
    db.exec(`ALTER TABLE conversation_members ADD COLUMN notify TEXT NOT NULL DEFAULT 'all' CHECK (notify IN ('all','mentions','none'))`);
    db.exec("UPDATE conversation_members SET notify = 'none' WHERE muted = 1");   // muted stays in sync with notify
  }
  const v3Conv = db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name);
  addCol('conversations', v3Conv, 'slow_mode_seconds', 'slow_mode_seconds INTEGER NOT NULL DEFAULT 0');
  addCol('conversations', v3Conv, 'avatar_url', 'avatar_url TEXT'); // group photo (an /uploads/ path)
  const v3User = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  addCol('users', v3User, 'status_text', 'status_text TEXT');
  addCol('users', v3User, 'status_emoji', 'status_emoji TEXT');
  addCol('users', v3User, 'status_expires_at', 'status_expires_at INTEGER');
}
// Nicknames (per conversation) and the global suggestion box.
{
  const nickMem = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
  addCol('conversation_members', nickMem, 'nickname', 'nickname TEXT');
  const nickConv = db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name);
  addCol('conversations', nickConv, 'is_global', 'is_global INTEGER NOT NULL DEFAULT 0');
  // Several site-wide channels now exist: 'suggestions' and 'general' (one row per global_kind).
  addCol('conversations', nickConv, 'global_kind', 'global_kind TEXT');
  db.exec("UPDATE conversations SET global_kind = 'suggestions' WHERE is_global = 1 AND global_kind IS NULL");
  db.exec('DROP INDEX IF EXISTS idx_conv_global');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_global_kind ON conversations(global_kind) WHERE global_kind IS NOT NULL');
}
db.exec(`
CREATE INDEX IF NOT EXISTS idx_messages_client ON messages(user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_messages_reply ON messages(reply_to_id);
CREATE TABLE IF NOT EXISTS stars (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_stars_message ON stars(message_id);
-- Bookmarks ("Saved"): private per-user saved messages. Same table as worker/migrations/0029_bookmarks.sql.
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_message ON bookmarks(message_id);
CREATE TABLE IF NOT EXISTS user_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','warning')),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_notes_user ON user_notes(user_id, id);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  max_uses INTEGER,                 -- NULL = unlimited
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,               -- NULL = never
  created_at INTEGER NOT NULL
);
`);

// ---- emoji ---- custom server emoji + quiz polls
{
  db.exec(`CREATE TABLE IF NOT EXISTS custom_emoji (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shortcode TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  )`);
  const pollCols = db.prepare('PRAGMA table_info(polls)').all().map((c) => c.name);
  addCol('polls', pollCols, 'quiz_correct', 'quiz_correct INTEGER');       // index of the correct option; NULL = not a quiz
  addCol('polls', pollCols, 'quiz_explanation', 'quiz_explanation TEXT');
}
// ---- end emoji ----

// Guarantee a staff account: the first account ever created (lowest id) is admin if no owner or admin exists.
if (!db.prepare("SELECT 1 FROM users WHERE role IN ('owner', 'admin')").get()) {
  db.exec("UPDATE users SET role = 'admin' WHERE id = (SELECT MIN(id) FROM users)");
}

// v4: exactly one owner. The lowest-id admin becomes the owner when no owner exists (a fresh database gets its
// first account as admin above, then owner here). Registration makes the first account owner directly.
db.exec(`UPDATE users SET role = 'owner'
  WHERE id = (SELECT MIN(id) FROM users WHERE role = 'admin')
    AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`);

// Web Push subscriptions (one row per browser endpoint).
db.exec(`
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  previews INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
`);

export const now = () => Date.now();

export const SUGGESTION_BOX_NAME = 'Suggestion box';
export const GENERAL_NAME = 'general';
const GLOBALS = [
  { kind: 'suggestions', name: SUGGESTION_BOX_NAME, topic: 'Ideas, feedback and feature requests for everyone', slow: 10 },
  { kind: 'general', name: GENERAL_NAME, topic: 'Hang out and say hi 👋', slow: 5 },
  // Private channels: membership follows the site role (see STAFF_TRIGGERS), never everyone.
  { kind: 'court', name: 'court', topic: 'Owner and admins only: cases, appeals and big decisions', slow: 0, roles: ['owner', 'admin'] },
  { kind: 'mods', name: 'mods', topic: 'Owner, admins and mods: day-to-day moderation', slow: 0, roles: ['owner', 'admin', 'mod'] },
];
// Same triggers as worker/migrations/0050_staff_channels.sql: any write that changes a role also moves the person in or out.
db.exec(`CREATE TRIGGER IF NOT EXISTS staff_channels_au AFTER UPDATE OF role ON users WHEN old.role IS NOT new.role BEGIN
  DELETE FROM conversation_members WHERE user_id = new.id AND conversation_id IN (SELECT id FROM conversations
    WHERE (global_kind = 'court' AND new.role NOT IN ('owner', 'admin')) OR (global_kind = 'mods' AND new.role NOT IN ('owner', 'admin', 'mod')));
  INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, new.id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'all' FROM conversations
    WHERE (global_kind = 'court' AND new.role IN ('owner', 'admin')) OR (global_kind = 'mods' AND new.role IN ('owner', 'admin', 'mod'));
END;
CREATE TRIGGER IF NOT EXISTS staff_channels_ai AFTER INSERT ON users WHEN new.role IN ('owner', 'admin', 'mod') BEGIN
  INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, new.id, 'member', CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'all' FROM conversations
    WHERE (global_kind = 'court' AND new.role IN ('owner', 'admin')) OR global_kind = 'mods';
END;`);
/** Id of the site-wide conversation of this kind ('suggestions' | 'general'), or null. */
export function globalConversationId(kind) {
  return db.prepare('SELECT id FROM conversations WHERE global_kind = ?').get(kind)?.id ?? null;
}
/** Creates the site-wide conversations ("Suggestion box", "#general") if missing and makes every user a member (idempotent). Returns the suggestion box id. */
export function ensureGlobalConversation() {
  const t = Date.now();
  for (const g of GLOBALS) {
    let id = globalConversationId(g.kind);
    if (!id) {
      const r = db.prepare(`INSERT INTO conversations (type, name, topic, created_by, created_at, updated_at, slow_mode_seconds, is_global, global_kind)
        VALUES ('group', ?, ?, NULL, ?, ?, ?, 1, ?)`).run(g.name, g.topic, t, t, g.slow, g.kind);
      id = Number(r.lastInsertRowid);
    }
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
      SELECT ?, id, 'member', ?, ? FROM users WHERE ? OR role IN (SELECT value FROM json_each(?))`)
      .run(id, t, g.roles ? 'all' : 'mentions', g.roles ? 0 : 1, JSON.stringify(g.roles ?? []));
  }
  return globalConversationId('suggestions');
}
/** Adds one user to every site-wide conversation (no-op when they are already in). */
export function joinGlobalConversation(userId) {
  db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, notify)
    SELECT id, ?, 'member', ?, 'mentions' FROM conversations WHERE global_kind IN ('suggestions', 'general')`).run(userId, Date.now());
}
/** Human label of a site-wide conversation for error messages. */
export const globalLabel = (conv) => (conv?.global_kind === 'suggestions' || !conv?.global_kind ? 'the suggestion box' : `#${conv.global_kind}`);
/** The private site channels: 'court' (owner + admins) and 'mods' (owner, admins, mods). */
export const isStaffChannel = (conv) => conv?.global_kind === 'court' || conv?.global_kind === 'mods';
/** Why nobody can be added to or removed from a site channel by hand. */
export const globalMembersNote = (conv) => (isStaffChannel(conv) ? `${globalLabel(conv)} follows people's site role` : `Everyone is in ${globalLabel(conv)}`);
/** #court is for the owner and admins: staff tools never open it for anyone else. */
export const courtHidden = (conv, role) => conv?.global_kind === 'court' && role !== 'owner' && role !== 'admin';
ensureGlobalConversation();

// ---- chatfx ---- fun commands, edit history, staff-set chat themes
{
  addCol('messages', db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name), 'command', 'command TEXT'); // 'roll'|'flip'|'8ball'|'shrug'
  addCol('conversations', db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name), 'theme_by_staff', 'theme_by_staff INTEGER DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS message_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    edited_at INTEGER NOT NULL,
    editor_id INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_message_edits_msg ON message_edits(message_id, id);`);
}
// ---- /chatfx ----

let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  depth++;
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { depth--; }
}

// ---- perf ---- same indexes as worker/migrations/0016_perf_indexes.sql
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_voice_age ON messages(created_at) WHERE deleted_at IS NULL AND attachment_type LIKE 'audio/%';
CREATE INDEX IF NOT EXISTS idx_reactions_user ON reactions(user_id, message_id);
CREATE INDEX IF NOT EXISTS idx_conversations_creator ON conversations(created_by, type);`);

// ---- analytics ---- same indexes as worker/migrations/0017_analytics_indexes.sql
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at, user_id, kind);
CREATE INDEX IF NOT EXISTS idx_messages_user_time ON messages(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_user_time ON moderation_flags(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_conv_time ON moderation_flags(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flags_created ON moderation_flags(created_at);
CREATE INDEX IF NOT EXISTS idx_flags_reporter ON moderation_flags(reporter_id) WHERE reporter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_target_time ON audit_log(target_type, target_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON message_mentions(user_id);
CREATE INDEX IF NOT EXISTS idx_message_edits_editor ON message_edits(editor_id);`);

// ---- perms ---- same as worker/migrations/0018_view_system_default.sql (idempotent)
db.exec(`UPDATE settings SET value = json_insert(value, '$.admin[#]', 'view_system')
  WHERE key = 'role_permissions' AND json_type(value, '$.admin') = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'view_system');`);

// ---- custom roles ---- same tables as worker/migrations/0020_custom_roles.sql (idempotent)
db.exec(`CREATE TABLE IF NOT EXISTS custom_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6366f1',
  position INTEGER NOT NULL DEFAULT 0,
  permissions TEXT NOT NULL DEFAULT '[]',
  perks TEXT NOT NULL DEFAULT '{}',
  stats TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_custom_roles (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES custom_roles(id) ON DELETE CASCADE,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_user_custom_roles_role ON user_custom_roles(role_id);
UPDATE settings SET value = json_insert(value, '$.admin[#]', 'assign_custom_roles')
  WHERE key = 'role_permissions' AND json_type(value, '$.admin') = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'assign_custom_roles');`);

// ---- profile staff actions ---- same as worker/migrations/0022_profile_staff_actions.sql (idempotent): saved admin
// role_permissions predate profile_staff_actions; admins get it (as the default does), mods do not.
db.exec(`UPDATE settings SET value = json_insert(value, '$.admin[#]', 'profile_staff_actions')
  WHERE key = 'role_permissions' AND json_type(value, '$.admin') = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'profile_staff_actions');`);

// ---- spectate ---- same as worker/migrations/0030_spectate_conversations.sql (idempotent): saved admin role_permissions
// predate spectate_conversations; admins get it (as the default does), mods do not.
db.exec(`UPDATE settings SET value = json_insert(value, '$.admin[#]', 'spectate_conversations')
  WHERE key = 'role_permissions' AND json_type(value, '$.admin') = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.admin')) WHERE json_each.value = 'spectate_conversations');`);

// ---- announcements ---- same as worker/migrations/0036_announcements.sql (idempotent): the feed, one reply per user, and
// the mod grant of broadcast for saved role_permissions that predate it.
db.exec(`CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  ask_reply INTEGER NOT NULL DEFAULT 0,
  reply_prompt TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_announcements_live ON announcements(id) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS announcement_replies (
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (announcement_id, user_id)
);`);
db.exec(`UPDATE settings SET value = json_insert(value, '$.mod[#]', 'broadcast')
  WHERE key = 'role_permissions' AND json_type(value, '$.mod') = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(json_extract(settings.value, '$.mod')) WHERE json_each.value = 'broadcast');`);

// ---- algo ---- same as worker/migrations/0023_suggestion_votes.sql (idempotent): one 👍/👎 per user per Suggestion box
// message (value 1 or -1). Ranked by the Wilson score lower bound (algo/wilson.js).
db.exec(`CREATE TABLE IF NOT EXISTS suggestion_votes (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_suggestion_votes_user ON suggestion_votes(user_id);`);

// ---- admin conversations ---- same as worker/migrations/0024_admin_conversations.sql (idempotent): a per-conversation
// message counter kept by triggers, and partial indexes for the hidden/deleted/attachment/system message lookups.
{
  const cols = db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name);
  if (!cols.includes('message_count')) {
    db.exec('ALTER TABLE conversations ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE conversations SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = conversations.id)');
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS messages_count_ai AFTER INSERT ON messages BEGIN
  UPDATE conversations SET message_count = message_count + 1 WHERE id = new.conversation_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_count_ad AFTER DELETE ON messages BEGIN
  UPDATE conversations SET message_count = message_count - 1 WHERE id = old.conversation_id;
END;
CREATE INDEX IF NOT EXISTS idx_messages_conv_hidden ON messages(conversation_id, id) WHERE hidden_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_deleted ON messages(conversation_id, id) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_attach ON messages(conversation_id, id) WHERE attachment_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv_system ON messages(conversation_id, id) WHERE kind = 'system';`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_pending ON messages(id) WHERE moderation_status = 'pending' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(conversation_id, pinned_at) WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_poll_options_message ON poll_options(message_id, position);`);
}

// ---- device bans ---- same as worker/migrations/0026_device_links.sql (idempotent): which accounts signed in from which
// device (SHA-256 of the random sc_dev cookie id; the raw id is never stored). Used only to pause new sign-ups from a
// device while an account on it is banned or suspended. exempt = staff chose to ignore this link.
db.exec(`CREATE TABLE IF NOT EXISTS device_links (
  device_hash TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  exempt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_hash, user_id)
);
CREATE INDEX IF NOT EXISTS idx_device_links_user ON device_links(user_id);`);

// ---- device ban ---- same as worker/migrations/0028_device_bans.sql (idempotent): devices the owner blocked outright
// (no register, login or session). user_id = account the ban was issued through (no FK: deleting it keeps the ban).
db.exec(`CREATE TABLE IF NOT EXISTS device_bans (
  device_hash TEXT PRIMARY KEY,
  user_id INTEGER,
  banned_by INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_device_bans_user ON device_bans(user_id);`);

// ---- name holds ---- same as worker/migrations/0027_name_holds.sql (idempotent): an account whose username or display
// name failed the word filter / AI name check is "name-held": hidden from everyone else ("Hidden user") and limited to
// renaming itself until the new name passes or staff approve / reset it. Plus name locks (name_locked).
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  addCol('users', cols, 'name_held_at', 'name_held_at INTEGER');
  addCol('users', cols, 'name_held_reason', 'name_held_reason TEXT');
  // name_locked = staff locked the username + display name: the user cannot change either (staff still can).
  addCol('users', cols, 'name_locked', 'name_locked INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_name_held ON users(name_held_at) WHERE name_held_at IS NOT NULL');
}

// ---- chat folders ---- same as worker/migrations/0044_chat_folders.sql (idempotent): per-user sidebar categories.
db.exec(`CREATE TABLE IF NOT EXISTS chat_folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_folders_user ON chat_folders(user_id, position);`);
{
  const cols = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
  addCol('conversation_members', cols, 'folder_id', 'folder_id INTEGER');
}

// ---- referrals + credits ---- same as worker/migrations/0045_referrals.sql (idempotent).
addCol('users', db.prepare('PRAGMA table_info(users)').all().map((c) => c.name), 'ref_code', 'ref_code TEXT');
addCol('users', db.prepare('PRAGMA table_info(users)').all().map((c) => c.name), 'pfp_effect', 'pfp_effect TEXT');
addCol('users', db.prepare('PRAGMA table_info(users)').all().map((c) => c.name), 'name_color', 'name_color TEXT');
addCol('users', db.prepare('PRAGMA table_info(users)').all().map((c) => c.name), 'cosmetics', 'cosmetics TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ref_code ON users(ref_code) WHERE ref_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  inviter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  eligible INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  rewarded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_referrals_inviter ON referrals(inviter_id, created_at);
CREATE TABLE IF NOT EXISTS credit_ledger (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, ref)
) WITHOUT ROWID;`);

// ---- items ---- same as worker/migrations/0049_loot.sql (idempotent).
db.exec(`CREATE TABLE IF NOT EXISTS loot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  source TEXT NOT NULL UNIQUE,
  price INTEGER,
  listed_at INTEGER,
  mark TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loot_owner ON loot(owner_id);
CREATE INDEX IF NOT EXISTS idx_loot_market ON loot(listed_at) WHERE price IS NOT NULL;`);

// ---- group invite links + goals ---- same as worker/migrations/0048_group_invites.sql (idempotent).
addCol('conversations', db.prepare('PRAGMA table_info(conversations)').all().map((c) => c.name), 'invite_code', 'invite_code TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_invite ON conversations(invite_code) WHERE invite_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS group_bans (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_goals (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  people INTEGER NOT NULL,
  reached_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, people)
) WITHOUT ROWID;`);
