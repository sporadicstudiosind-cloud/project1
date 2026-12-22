import type { SceneKind } from './scenes'

/** Compact colour seed: [bg, surface, text, accent, accent-2, accent-3, glow-1, glow-2]. tokens.ts derives every --ds-* colour from it. */
export type Seed = readonly [string, string, string, string, string, string, string, string]

export interface ThemeDef {
  id: string
  name: string
  /** One short, friendly line shown on the card. */
  blurb: string
  kind: 'regular' | 'ultra'
  light: Seed
  dark: Seed
  /** ULTRA only: which live scene to render. */
  scene?: SceneKind
}

/**
 * Ids marked (1.4) are the ids 1.4 stored in users.theme, so saved prefs keep resolving. 'bubblegum' is the default
 * "OG" theme (accent #d61f5e); applying it removes every override so the design-system tokens show through.
 * Themes marked (new) are unknown to the 1.4 server catalog (see the lead notes in the report).
 */
export const THEMES: ThemeDef[] = [
  { id: 'bubblegum', name: 'OG', blurb: 'The original bubblegum pink.', kind: 'regular',
    light: ['#f7f3fb', '#ffffff', '#2a1f45', '#d61f5e', '#7b5cff', '#2cc9e6', '#ffb3d1', '#b9a8ff'],
    dark: ['#16111f', '#1f1830', '#f1ecfa', '#d61f5e', '#9d86ff', '#4fdcf2', '#8a1f58', '#4a30b8'] },
  { id: 'ocean', name: 'Ocean', blurb: 'Cool water, clear head.', kind: 'regular',
    light: ['#eef6f9', '#ffffff', '#10303d', '#0b6e99', '#2bb3c0', '#7ee0d2', '#9fd8ee', '#a5c8ff'],
    dark: ['#08141a', '#0f212b', '#e6f4f8', '#2aa3d4', '#4fd1c5', '#7ee0d2', '#0b5f80', '#134e6b'] },
  { id: 'forest', name: 'Forest', blurb: 'Mossy, calm, a bit woodsy.', kind: 'regular',
    light: ['#f1f5ef', '#ffffff', '#1f3326', '#2f7a4b', '#8aa83a', '#e9d66b', '#b8dcae', '#d9e8a0'],
    dark: ['#0d1510', '#152119', '#e6f1e8', '#4cb06f', '#a3c957', '#e9d66b', '#1f6b3d', '#3a5a1f'] },
  { id: 'matcha', name: 'Matcha', blurb: 'Green tea and good vibes.', kind: 'regular',
    light: ['#eef3e2', '#fbfdf6', '#2a3414', '#4a6b1f', '#9bb23a', '#f3d98b', '#cfe0a0', '#efe3a8'],
    dark: ['#12160b', '#1b2112', '#edf2dc', '#8fb83f', '#c5d86a', '#f3d98b', '#3d5a14', '#5c5214'] },
  { id: 'peach', name: 'Peach Fuzz', blurb: 'Soft, warm and a little fuzzy.', kind: 'regular',
    light: ['#fff5ef', '#ffffff', '#3d1a12', '#b8432a', '#f28b6b', '#ffcba4', '#ffcba4', '#ffb3b3'],
    dark: ['#1a0f0c', '#271813', '#fceae3', '#ec7355', '#f5a88c', '#ffcba4', '#7a2f1c', '#6b3a2a'] },
  { id: 'sunset', name: 'Sunset', blurb: 'Golden hour, all day.', kind: 'regular',
    light: ['#fff4ee', '#ffffff', '#3b1d10', '#c2410c', '#e11d74', '#ffc94d', '#ffc29b', '#ffa3c3'],
    dark: ['#1a0f0b', '#26160f', '#fbebe2', '#f26a2e', '#f0589c', '#ffc94d', '#8a3010', '#8a1d52'] },
  { id: 'lagoon', name: 'Lagoon', blurb: 'Turquoise with a coral wink.', kind: 'regular',
    light: ['#e4f6f5', '#ffffff', '#0d3338', '#0b7285', '#ff8f73', '#ffd0bf', '#9bdfe0', '#ffc2b0'],
    dark: ['#071819', '#0e2628', '#e0f6f6', '#2bb5cc', '#ff9a80', '#ffd0bf', '#0b5663', '#8a3a26'] },
  { id: 'cherry', name: 'Cherry Soda', blurb: 'Fizzy, red and sweet.', kind: 'regular',
    light: ['#fff0f2', '#ffffff', '#3d0f1a', '#b91c3c', '#f06292', '#ffd1dc', '#ffb3c1', '#ffd1dc'],
    dark: ['#1a0a0e', '#27121a', '#fbe8ec', '#ef4468', '#f58aa8', '#ffd1dc', '#7a1228', '#6b2236'] },
  { id: 'candy', name: 'Candy Floss', blurb: 'Fairground purple and sky blue.', kind: 'regular',
    light: ['#fdf0fb', '#ffffff', '#3b0f3d', '#a21caf', '#38bdf8', '#7dd3fc', '#f5b3f0', '#b3e0ff'],
    dark: ['#180b1a', '#241228', '#fbe8fc', '#d452e8', '#5cc8fa', '#7dd3fc', '#6b0f75', '#0f5a80'] },
  { id: 'lavender', name: 'Lavender Haze', blurb: 'Dreamy and a bit sleepy.', kind: 'regular',
    light: ['#f6f1fc', '#ffffff', '#2c1650', '#7c3fc2', '#c084fc', '#e7d4ff', '#dcc4f8', '#f3d4ff'],
    dark: ['#130c1d', '#1e1430', '#f1e8fc', '#a263f0', '#c99cff', '#e7d4ff', '#5a2a8f', '#6b2a80'] },
  { id: 'grape', name: 'Grape Soda', blurb: 'Deep purple, hot pink fizz.', kind: 'regular',
    light: ['#f4effb', '#ffffff', '#26123f', '#6b21a8', '#e11d9a', '#f0abfc', '#d4b3f5', '#f8b3e8'],
    dark: ['#110a1c', '#1b1130', '#f0e6fb', '#a855f7', '#f06ac0', '#f0abfc', '#4c1480', '#7a1260'] },
  { id: 'aurora', name: 'Aurora', blurb: 'Northern lights on a plate.', kind: 'regular',
    light: ['#f2f5ff', '#ffffff', '#1d1b3d', '#6d28d9', '#2fb5a3', '#5eead4', '#c4b5fd', '#99f6e4'],
    dark: ['#0c0e1f', '#141733', '#ebe9ff', '#8b5cf6', '#2dd4bf', '#5eead4', '#4c1d95', '#0f766e'] },
  { id: 'glacier', name: 'Glacier', blurb: 'Crisp, icy and bright.', kind: 'regular',
    light: ['#eef5fb', '#ffffff', '#0f2a45', '#2563a8', '#38b6e0', '#bfe6ff', '#b3d6f5', '#d4efff'],
    dark: ['#08131d', '#0f2030', '#e6f1fb', '#4a95e0', '#5ccaf0', '#bfe6ff', '#1c4c85', '#0f5a80'] },
  { id: 'mint', name: 'Mint Fizz', blurb: 'Fresh and a little sparkly.', kind: 'regular',
    light: ['#effaf5', '#ffffff', '#0f3326', '#0e9f6e', '#38bdf8', '#a7f3d0', '#a7f3d0', '#bae6fd'],
    dark: ['#08150f', '#0f2219', '#e2f7ee', '#34d399', '#5ccaf5', '#a7f3d0', '#0f6b4a', '#0f4a6b'] },
  { id: 'deepsea', name: 'Deep Sea', blurb: 'Quiet, dark and glowing.', kind: 'regular',
    light: ['#e6f2f3', '#ffffff', '#052a30', '#0b7a82', '#2a9d8f', '#5eead4', '#9fd8d8', '#a0e8d8'],
    dark: ['#04141a', '#082127', '#dff4f4', '#22b8c2', '#5eead4', '#8ff5e5', '#0b5a62', '#0f4a40'] },
  { id: 'retro', name: 'Retro', blurb: 'Arcade teal and amber.', kind: 'regular',
    light: ['#eef1ea', '#ffffff', '#1f2b2a', '#127a74', '#d9822b', '#f2b632', '#b6dccc', '#f5d9a0'],
    dark: ['#0f1615', '#172220', '#e6efe9', '#2bb3a8', '#e89a45', '#f2b632', '#145a55', '#6b4a14'] },
  { id: 'neon', name: 'Neon Night', blurb: 'Hot pink and cyan after dark.', kind: 'regular',
    light: ['#f6f0fb', '#ffffff', '#220a33', '#c0166f', '#0891b2', '#22d3ee', '#f5a3d3', '#9be7f5'],
    dark: ['#0a0a14', '#12121f', '#f3eeff', '#f0309a', '#22d3ee', '#a78bfa', '#7a0f4f', '#0e6a80'] },
  { id: 'space', name: 'Space', blurb: 'Indigo sky, amber star.', kind: 'regular',
    light: ['#f1f0fb', '#ffffff', '#1a1640', '#5b3fe0', '#e8923a', '#ffb86b', '#c4baf8', '#ffd7a8'],
    dark: ['#070816', '#10122a', '#e9e8ff', '#7c5cff', '#ffb86b', '#5eead4', '#3b1fa8', '#6b3a0f'] },
  { id: 'midnight', name: 'Midnight Ink', blurb: 'Blue-black, sharp and focused.', kind: 'regular',
    light: ['#eef0f8', '#ffffff', '#12162b', '#3e5bd0', '#7a8cf0', '#c9d4ff', '#bcc6f5', '#d8ddf8'],
    dark: ['#0b0d14', '#131722', '#e8ecfb', '#6a85f2', '#9aaaf8', '#c9d4ff', '#2a3fa0', '#3a2a80'] },
  { id: 'royal', name: 'Royal', blurb: 'Navy with a gold crown.', kind: 'regular',
    light: ['#f3f5fb', '#ffffff', '#14204a', '#1e3a8a', '#c8962a', '#f5c542', '#b9c6f0', '#f6dc92'],
    dark: ['#0b1020', '#131a33', '#e8ecfb', '#5b7cf0', '#f5c542', '#ffd97a', '#1e3a8a', '#6b4e0f'] },
  { id: 'ember', name: 'Ember', blurb: 'Glowing coals, cosy room.', kind: 'regular',
    light: ['#fff1e6', '#ffffff', '#3a1708', '#c2410c', '#d97706', '#fbbf24', '#ffc0a0', '#fde08a'],
    dark: ['#150c09', '#221410', '#fbe9de', '#f06a2e', '#fbbf24', '#ffd980', '#8a2f0f', '#6b4a0f'] },
  { id: 'citrus', name: 'Citrus', blurb: 'Zesty lemon and lime.', kind: 'regular',
    light: ['#fffbe8', '#ffffff', '#33300a', '#b45309', '#65a30d', '#fde047', '#fde68a', '#d9f99d'],
    dark: ['#15140a', '#211f0e', '#fbf8dc', '#eab308', '#a3d94a', '#fde047', '#7a5a0a', '#4a6b14'] },
  { id: 'golden', name: 'Golden Hour', blurb: 'Honey light, long shadows.', kind: 'regular',
    light: ['#fff8e6', '#fffdf6', '#3a2606', '#9a5b00', '#d98a1c', '#ffd36b', '#ffe29a', '#ffc98a'],
    dark: ['#161007', '#221a0c', '#fbf0d8', '#e0a030', '#f5c35a', '#ffd36b', '#7a4f0a', '#6b3a14'] },
  { id: 'cocoa', name: 'Cocoa', blurb: 'Warm mug, soft blanket.', kind: 'regular',
    light: ['#f6efe9', '#fffcf9', '#2e1d14', '#8a4b2a', '#c08a5a', '#e6c9a8', '#e6c9a8', '#d9b8a0'],
    dark: ['#140e0a', '#201712', '#f4e8de', '#c7794a', '#dca878', '#e6c9a8', '#5a2f14', '#4a3a2a'] },
  { id: 'mono', name: 'Mono', blurb: 'Ink and paper. Nothing else.', kind: 'regular',
    light: ['#f4f4f5', '#ffffff', '#18181b', '#27272a', '#71717a', '#a1a1aa', '#e4e4e7', '#d4d4d8'],
    dark: ['#111113', '#1a1a1d', '#f4f4f5', '#e4e4e7', '#a1a1aa', '#71717a', '#2a2a2e', '#3f3f46'] },

  // ---- ULTRA: live scenes. 'ultra' is the 1.4 id (Liquid Glass); the others are new ids that unlock together with it. ----
  { id: 'ultra', name: 'Liquid Chrome', blurb: 'Slow pools of colour under a polished sheen.', kind: 'ultra', scene: 'liquid',
    light: ['#ede9fb', '#ffffff', '#1c1540', '#7c3aed', '#06b6d4', '#f0abfc', '#c4b5fd', '#a5f3fc'],
    dark: ['#07060f', '#14112a', '#eeeaff', '#8b5cf6', '#22d3ee', '#f0abfc', '#4c1d95', '#0e7490'] },
  // ---- 1.7 shop themes (credits only) ----
  { id: 'sakura', name: 'Sakura', blurb: 'Petals on fresh spring green.', kind: 'regular',
    light: ['#fdf4f3', '#ffffff', '#3a1a26', '#c2386b', '#6f9e5a', '#f7c8d6', '#ffc9d8', '#d6ebc8'],
    dark: ['#1a1013', '#27181d', '#fbeaee', '#ee7fa3', '#9cc487', '#f7c8d6', '#7a2c48', '#33502a'] },
  { id: 'blueberry', name: 'Blueberry', blurb: 'Jam-dark blue with a cream swirl.', kind: 'regular',
    light: ['#f3f3fd', '#ffffff', '#1a1a4b', '#4046c9', '#8a5cd6', '#f6dfb4', '#c3c6ff', '#f8e8c8'],
    dark: ['#0b0c1f', '#151734', '#ebecff', '#7d84f7', '#b48cf2', '#f6dfb4', '#2a2f96', '#5b4324'] },
  { id: 'lava', name: 'Lava Lamp', blurb: 'Slow orange blobs in warm glass.', kind: 'regular',
    light: ['#fff3e9', '#ffffff', '#3c1408', '#c93a0e', '#e0a100', '#ff9ecb', '#ffb48a', '#ffb3d4'],
    dark: ['#1b0a08', '#2a120e', '#ffebe2', '#ff6a2b', '#ffc02e', '#ff7ab8', '#9c2a08', '#86184e'] },
  { id: 'vapor', name: 'Vaporwave', blurb: 'Mall fountain at 2 a.m., 1989.', kind: 'regular',
    light: ['#f2f0ff', '#ffffff', '#241452', '#b5179e', '#0c9fc4', '#ffd6a5', '#ffb8f0', '#a5ecff'],
    dark: ['#120a2b', '#1e1240', '#f3ebff', '#ff6ad5', '#3fe0f0', '#ffd6a5', '#8a1a8f', '#0d6a8c'] },
  { id: 'noir', name: 'Noir', blurb: 'Black, white and one red light.', kind: 'regular',
    light: ['#f1f1f0', '#ffffff', '#141414', '#b3121d', '#3b3b3b', '#d9d9d6', '#dededb', '#f3c4c6'],
    dark: ['#080808', '#141414', '#f2f2f0', '#e5323d', '#8c8c8a', '#d9d9d6', '#2c2c2c', '#5c0d13'] },
  { id: 'prism', name: 'Prism', blurb: 'White light, split four ways.', kind: 'regular',
    light: ['#f6f8fb', '#ffffff', '#16202e', '#0077c8', '#d12f8a', '#ffc21a', '#a8f0d0', '#ffd0e8'],
    dark: ['#0a0e14', '#141b25', '#eef4fb', '#38b0ff', '#ff5cae', '#ffd34d', '#0c6b50', '#7a1b52'] },
  { id: 'ultra-aurora', name: 'Satin', blurb: 'Silky folds of your theme colours, gently moving.', kind: 'ultra', scene: 'aurora',
    light: ['#e8f7f4', '#ffffff', '#0a2a30', '#0d9488', '#7c3aed', '#5eead4', '#99f6e4', '#c4b5fd'],
    dark: ['#050b14', '#0c1626', '#e4f6f4', '#2dd4bf', '#a78bfa', '#5eead4', '#0f766e', '#5b21b6'] },
  { id: 'ultra-stardust', name: 'Stardust', blurb: 'Fine metallic motes drifting with a soft twinkle.', kind: 'ultra', scene: 'particles',
    light: ['#f3effb', '#ffffff', '#1d1440', '#6d4aff', '#ec4899', '#fbbf24', '#c4b5fd', '#fbcfe8'],
    dark: ['#05050f', '#0e0e22', '#efeaff', '#8b7bff', '#f472b6', '#fbbf24', '#3b2fa0', '#7a1d5a'] },
  { id: 'ultra-parallax', name: 'Brushed Metal', blurb: 'Brushed steel in your theme, with light that follows you.', kind: 'ultra', scene: 'parallax',
    light: ['#fdeee8', '#ffffff', '#33122a', '#c2410c', '#a21caf', '#fb923c', '#fdba74', '#f0abfc'],
    dark: ['#0d0a1a', '#191328', '#fbeaf0', '#f97316', '#c084fc', '#fb923c', '#7c2d12', '#6b21a8'] },
]

export const DEFAULT_THEME_ID = 'bubblegum'
export const THEME_BY_ID: Record<string, ThemeDef> = Object.fromEntries(THEMES.map((t) => [t.id, t]))
export const REGULAR_THEMES = THEMES.filter((t) => t.kind === 'regular')
export const ULTRA_THEMES = THEMES.filter((t) => t.kind === 'ultra')
/** The 1.4 server id every ULTRA theme unlocks with. */
export const ULTRA_GATE_ID = 'ultra'
export const themeDef = (id: string | null | undefined): ThemeDef => THEME_BY_ID[id ?? ''] ?? THEME_BY_ID[DEFAULT_THEME_ID]
