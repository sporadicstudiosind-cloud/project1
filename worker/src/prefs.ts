import { z } from 'zod';

// ---- prefs ---- Account-synced appearance preferences (users.prefs, JSON). Mirrored from server/src/prefs.js.
export const CHAT_BG_IDS = ['none', 'dots', 'grid', 'waves', 'confetti', 'glow', 'stripes'];
export const PREFS_MAX_BYTES = 2048;

/** Strict whitelist: unknown keys are rejected. reduceMotion null = follow the operating system. */
export const prefsSchema = z.object({
  mode: z.enum(['system', 'light', 'dark']),
  chatBg: z.enum(CHAT_BG_IDS),
  density: z.enum(['comfortable', 'compact']),
  fontSize: z.enum(['S', 'M', 'L', 'XL']),
  // My own accent colour over any theme (null = the theme's), bubble shape and lettering.
  accent: z.string().regex(/^#[0-9a-f]{6}$/).nullable(),
  bubble: z.enum(['round', 'soft', 'square']),
  font: z.enum(['default', 'round', 'serif', 'mono']),
  reduceMotion: z.boolean().nullable(),
  // 1.5: graphics level and ULTRA effect follow the account across devices.
  motion: z.enum(['lite', 'full', 'max']),
  ultra: z.enum(['off', 'liquid', 'aurora', 'particles', 'parallax']),
  homeWidgets: z.array(z.string().regex(/^[a-z][a-zA-Z]{1,23}$/)).max(16), // 1.5 Home quick buttons, in order
  homeBlocks: z.array(z.string().regex(/^-?[a-z]{2,12}(:h)?$/)).max(14), // Home blocks, in order: '-' hidden, ':h' half width
}).partial().strict();
export type Prefs = z.infer<typeof prefsSchema>;

/** Stored JSON -> a clean object containing only valid whitelisted keys ({} when unset or corrupt). */
export function parsePrefs(raw: string | null | undefined): Prefs {
  if (!raw) return {};
  try {
    const r = prefsSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : {};
  } catch { return {}; }
}

/** Merges a validated partial patch over the stored prefs; returns the JSON string to store. */
export function mergePrefs(raw: string | null | undefined, patch: Prefs): string | null {
  const json = JSON.stringify({ ...parsePrefs(raw), ...patch });
  return json.length <= PREFS_MAX_BYTES ? json : null;
}

export const bannerColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').transform((s) => s.toLowerCase());
