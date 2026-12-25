import type { ChatHub } from './hub';

export interface Env {
  DB: D1Database;
  /** Set for a request that views as someone (view-as.ts): the DB handle drops writes. */
  VIEW_ONLY?: boolean;
  HUB: DurableObjectNamespace<ChatHub>;
  ASSETS?: Fetcher;              // Workers Static Assets (absent in embedded deploys)
  AI?: Ai;                       // Workers AI binding (free daily allocation)
  CF_VERSION_METADATA?: WorkerVersionMetadata; // version_metadata binding: deploy id / tag / time
  UPLOADS?: R2Bucket;            // optional R2 binding (STORAGE_DRIVER=r2)
  // vars / secrets
  JWT_SECRET?: string;
  PUBLIC_URL?: string;
  STORAGE_DRIVER?: 'r2' | 's3' | 'd1';
  CF_ACCOUNT_ID?: string;        // for the D1 usage card (Cloudflare GraphQL analytics)
  D1_DATABASE_ID?: string;
  S3_ENDPOINT?: string;          // e.g. https://s3.us-west-004.backblazeb2.com
  S3_BUCKET?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_BASE_URL?: string;  // tests / local fake
  GEMINI_BASE_URL?: string;
  GROQ_API_KEY?: string;
  CEREBRAS_API_KEY?: string;
  MISTRAL_API_KEY?: string;
  GROQ_BASE_URL?: string;        // tests / local fake
  CEREBRAS_BASE_URL?: string;
  MISTRAL_BASE_URL?: string;
  DEV_INSECURE_COOKIES?: string; // "1" in local dev (http)
  VAPID_PUBLIC_KEY?: string;     // Web Push (secrets); push is disabled when either key is missing
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;        // default: the site origin
  KLIPY_API_KEY?: string;        // GIF search key (fallback when the admin has not set one)
  TURN_KEY_ID?: string;          // Cloudflare Realtime TURN key (secrets); voice calls are off when either is missing
  TURN_KEY_TOKEN?: string;
  KLIPY_BASE_URL?: string;       // tests / local fake; default https://api.klipy.com
}

export interface UserRow {
  id: number; username: string; display_name: string; password_hash: string; bio: string;
  avatar_color: string; avatar_url: string | null; status: string; last_seen: number | null; created_at: number;
  token_version: number; role: string; banned_at: number | null; ban_reason: string | null;
  suspended_until: number | null; strikes: number; read_receipts: number; discoverable?: number; theme?: string | null; granted_themes?: string | null;
  prefs?: string | null; banner_color?: string | null; leaderboard_hidden?: number; // ---- prefs ----
  ai_exempt?: number; // the owner let them skip the AI check (0053)
  deleted_at?: number | null; // on hold before being erased (0052, account-holds.ts)
  name_held_at?: number | null; name_held_reason?: string | null; name_locked?: number; verified_at?: number | null; // name holds / locks (0027)
  powers_frozen_at?: number | null; lent_json?: string | null; // owner powers (0051, see permissions.ts)
  custom_roles_json?: string | null; // custom roles (see custom-roles.ts crCol); present when the query selected it
}

// perms: the signed-in staff user's effective permissions (base + custom roles); basePerms: from the base role alone
// (both set by requireStaff on /api/admin routes).
export type AppEnv = { Bindings: Env; Variables: { user: UserRow; online: Set<number> | undefined; perms: string[]; basePerms: string[] } };
