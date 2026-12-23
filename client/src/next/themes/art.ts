/* What makes a theme more than a recolour: a small repeating motif, a horizon along the bottom, and its own bubble corners.
   Everything is a static SVG background in the theme's colours, painted once, so it costs nothing while scrolling. */
type Paint = { a: string; b: string; c: string }
type Draw = (p: Paint) => string

const line = (d: string, c: string, w = 2) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`
const fill = (d: string, c: string, t = '') => `<path d="${d}" fill="${c}"${t ? ` transform="${t}"` : ''}/>`
const dot = (x: number, y: number, r: number, c: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`
const ring = (x: number, y: number, r: number, c: string, w = 2) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${c}" stroke-width="${w}"/>`
const star = (x: number, y: number, r: number, c: string) => fill(`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}`, c)
const LEAF = 'M0-13C10-6 10 6 0 13C-10 6-10-6 0-13Z'
const PETAL = 'M0-10C7-10 9 0 0 9C-9 0-7-10 0-10Z'

/* ---- motifs: a 160px tile, kept sparse so messages stay easy to read ---- */
const MOTIF: Record<string, Draw> = {
  bubbles: (p) => ring(34, 40, 13, p.a) + dot(30, 35, 2.5, p.a) + ring(112, 28, 6, p.b) + ring(124, 108, 17, p.b) + dot(118, 101, 3, p.b) + ring(54, 124, 8, p.a),
  gum: (p) => ring(36, 38, 14, p.a) + star(116, 34, 9, p.b) + fill('M112 116C100 104 102 94 112 100C122 94 124 104 112 116Z', p.a) + ring(46, 122, 7, p.c) + dot(80, 78, 3, p.b),
  waves: (p) => line('M12 40q12-12 24 0t24 0t24 0', p.a) + line('M84 110q12-12 24 0t24 0', p.b) + line('M8 124q9-9 18 0t18 0', p.a),
  leaves: (p) => fill(LEAF, p.a, 'translate(36 38) rotate(35)') + fill(LEAF, p.b, 'translate(118 58) rotate(-50) scale(.8)') + fill(LEAF, p.a, 'translate(66 122) rotate(110) scale(.7)') + line('M29 48L43 28', p.c, 1),
  petals: (p) => fill(PETAL, p.a, 'translate(32 34) rotate(30)') + fill(PETAL, p.a, 'translate(120 48) rotate(-70) scale(.75)') + fill(PETAL, p.b, 'translate(74 88) rotate(150) scale(.6)') + fill(PETAL, p.a, 'translate(122 130) rotate(200)') + fill(PETAL, p.a, 'translate(30 124) rotate(80) scale(.7)'),
  stars: (p) => star(30, 34, 9, p.a) + dot(82, 22, 1.6, p.b) + star(126, 66, 6, p.b) + dot(58, 84, 1.8, p.a) + star(76, 128, 8, p.a) + dot(134, 134, 1.6, p.b) + dot(22, 108, 1.3, p.b),
  grid: (p) => line('M0 .5H160M0 40.5H160M0 80.5H160M0 120.5H160M.5 0V160M40.5 0V160M80.5 0V160M120.5 0V160', p.a, 1) + dot(80, 80, 3, p.b),
  shapes: (p) => line('M24 48L38 24L52 48Z', p.a, 2.5) + ring(118, 34, 11, p.b, 2.5) + line('M96 118q8-12 16 0t16 0t16 0', p.a, 2.5) + line('M34 112L52 130M52 112L34 130', p.b, 2.5),
  clouds: (p) => fill('M22 50a9 9 0 0 1 4-17a13 13 0 0 1 24-2a10 10 0 0 1 6 19Z', p.a) + fill('M98 120a7 7 0 0 1 3-13a10 10 0 0 1 19-2a8 8 0 0 1 5 15Z', p.b) + dot(116, 44, 2.5, p.b) + dot(40, 116, 2.5, p.a),
  snow: (p) => line('M36 20V56M20 29L52 47M52 29L20 47', p.a) + line('M118 92V120M106 99L130 113M130 99L106 113', p.b) + dot(108, 30, 2.5, p.b) + dot(48, 118, 2.5, p.a),
  citrus: (p) => ring(38, 40, 17, p.a, 3) + line('M38 28V52M28 34L48 46M48 34L28 46', p.a, 2) + ring(120, 112, 13, p.b, 3) + line('M120 103V121M112 107L128 117M128 107L112 117', p.b, 1.6) + fill(LEAF, p.b, 'translate(118 36) rotate(50) scale(.6)'),
  sparks: (p) => line('M34 48V34M34 22v-2', p.a) + dot(74, 90, 2.5, p.b) + line('M118 60V48M118 38v-2', p.b) + dot(100, 128, 3, p.a) + dot(30, 118, 2, p.b) + dot(136, 100, 1.6, p.a),
  rays: (p) => ring(38, 40, 9, p.a) + line('M38 22v-5M38 63v-5M20 40h-5M61 40h-5M25 27l-4-4M55 57l-4-4M51 27l4-4M25 53l-4 4', p.a) + dot(120, 108, 4, p.b) + dot(104, 28, 2, p.b) + dot(60, 128, 2, p.a),
  crowns: (p) => line('M24 48L20 28L32 37L38 24L44 37L56 28L52 48Z', p.b, 2.5) + star(118, 60, 6, p.a) + line('M104 126L101 112L110 118L114 109L118 118L127 112L124 126Z', p.a, 2) + dot(48, 114, 2, p.b),
  beans: (p) => [[34, 38, 30], [122, 56, -40], [62, 124, 70]].map(([x, y, r], i) => `<g transform="translate(${x} ${y}) rotate(${r})"><ellipse rx="9" ry="13" fill="${i % 2 ? p.b : p.a}"/><path d="M0-12Q5 0 0 12" fill="none" stroke="${p.c}" stroke-width="2"/></g>`).join(''),
  halftone: (p) => [0, 1, 2, 3].map((y) => [0, 1, 2, 3].map((x) => dot(20 + x * 40, 20 + y * 40, 1 + ((x + y) % 4) * 0.9, p.a)).join('')).join(''),
  blobs: (p) => fill('M26 40C22 22 48 14 54 32C58 46 34 62 26 40Z', p.a) + fill('M104 116C96 98 124 90 130 106C136 124 112 134 104 116Z', p.b) + dot(112, 42, 6, p.a) + dot(52, 118, 5, p.b),
  berries: (p) => [[36, 40, 12, p.a], [56, 50, 9, p.b], [118, 112, 11, p.a]].map(([x, y, r, c]) => dot(x as number, y as number, r as number, c as string) + star(x as number, y as number, (r as number) * 0.55, p.c)).join('') + fill(LEAF, p.b, 'translate(112 40) rotate(60) scale(.7)'),
  blinds: (p) => line('M-10 170L170-10', p.a, 1) + line('M-10 90L90-10M70 170L170 70', p.a, 1),
  facets: (p) => line('M24 56L40 24L56 56Z', p.a) + line('M40 24L46 56', p.b, 1.5) + line('M106 128L124 96L142 128Z', p.b) + line('M124 96L118 128', p.c, 1.5) + dot(116, 34, 2.5, p.c) + dot(52, 118, 2.5, p.a),
}

/* ---- horizons: 1200 x 300, sitting on the bottom edge ---- */
const pine = (x: number, h: number, c: string) => fill(`M${x} ${300 - h}L${x + h * 0.26} 300H${x - h * 0.26}Z`, c)
const SCENE: Record<string, Draw> = {
  sea: (p) => fill('M0 150C200 90 340 210 600 150S1000 90 1200 150V300H0Z', p.a) + fill('M0 200C160 250 360 150 600 200S1040 250 1200 200V300H0Z', p.b) + fill('M0 252C200 220 400 284 600 252S1000 220 1200 252V300H0Z', p.c),
  hills: (p) => fill('M0 190C220 60 420 130 620 190S1040 90 1200 170V300H0Z', p.a) + fill('M0 240C260 150 520 250 760 220S1100 190 1200 230V300H0Z', p.b),
  pines: (p) => fill('M0 200C300 120 700 190 1200 130V300H0Z', p.a) + [40, 130, 205, 330, 470, 560, 690, 800, 905, 1010, 1100, 1180].map((x, i) => pine(x, 90 + ((i * 47) % 80), i % 3 ? p.b : p.c)).join(''),
  peaks: (p) => fill('M0 260L180 90L300 200L460 40L640 220L800 110L960 230L1090 130L1200 220V300H0Z', p.a) + fill('M0 290L260 190L420 260L700 180L930 270L1200 200V300H0Z', p.b),
  dunes: (p) => dot(900, 130, 80, p.c) + fill('M0 210C300 110 560 260 1200 160V300H0Z', p.a) + fill('M0 260C420 200 700 290 1200 230V300H0Z', p.b),
  city: (p) => fill('M0 300V170H70V110H140V190H190V80H260V150H320V210H380V60H400V40H420V60H450V180H520V120H600V200H650V90H730V160H790V210H840V70H920V140H980V190H1040V110H1110V170H1200V300Z', p.a) + fill('M0 300V240H110V200H200V250H330V190H420V240H560V210H680V255H800V200H900V240H1030V205H1200V300Z', p.b),
  suns: (p) => `<clipPath id="s"><path d="M380 0H820V152H380ZM380 160H820V182H380ZM380 192H820V210H380ZM380 224H820V238H380ZM380 254H820V264H380Z"/></clipPath><circle cx="600" cy="190" r="150" fill="${p.b}" clip-path="url(#s)"/>` + line('M0 270H1200M600 270L560 300M600 270L640 300M600 270L430 300M600 270L770 300M600 270L250 300M600 270L950 300M600 270L20 300M600 270L1180 300', p.a, 2),
  puffs: (p) => fill('M0 300V210a70 70 0 0 1 120-30a95 95 0 0 1 170 0a80 80 0 0 1 140 20a90 90 0 0 1 170-10a75 75 0 0 1 135 10a100 100 0 0 1 185-20a80 80 0 0 1 145 20a70 70 0 0 1 135 20V300Z', p.a) + fill('M0 300V260a60 60 0 0 1 110-10a80 80 0 0 1 150 0a70 70 0 0 1 130 5a85 85 0 0 1 160-5a70 70 0 0 1 130 5a90 90 0 0 1 165-5a75 75 0 0 1 140 5a80 80 0 0 1 145 0a50 50 0 0 1 70 15V300Z', p.b),
  kelp: (p) => [60, 150, 290, 430, 640, 780, 930, 1040, 1150].map((x, i) => line(`M${x} 310q${i % 2 ? 28 : -28}-40 0-80t0-${50 + ((i * 37) % 70)}`, i % 2 ? p.a : p.b, 12)).join('') + fill('M0 270C300 230 800 300 1200 250V300H0Z', p.c),
  lamp: (p) => fill('M0 300V240C80 240 90 120 170 130S230 250 330 250S430 60 520 80S590 250 700 250S800 150 870 150S950 250 1040 250S1110 190 1200 200V300Z', p.a) + dot(300, 90, 34, p.b) + dot(690, 60, 24, p.a) + dot(1010, 80, 38, p.b),
  none: () => '',
}

/** motif, horizon, bubble corner radius (px). Ids come from data.ts. */
const LOOK: Record<string, [keyof typeof MOTIF, keyof typeof SCENE, number?]> = {
  bubblegum: ['gum', 'none'], ocean: ['waves', 'sea'], forest: ['leaves', 'pines'], matcha: ['leaves', 'hills'], peach: ['clouds', 'dunes'],
  sunset: ['rays', 'dunes'], lagoon: ['waves', 'sea'], cherry: ['bubbles', 'none'], candy: ['clouds', 'puffs', 24], lavender: ['petals', 'hills'],
  grape: ['bubbles', 'puffs'], aurora: ['stars', 'peaks'], glacier: ['snow', 'peaks', 14], mint: ['bubbles', 'hills'], deepsea: ['bubbles', 'kelp'],
  retro: ['shapes', 'none', 8], neon: ['grid', 'city', 8], space: ['stars', 'none'], midnight: ['stars', 'city'], royal: ['crowns', 'none', 14],
  ember: ['sparks', 'peaks'], citrus: ['citrus', 'none'], golden: ['rays', 'hills'], cocoa: ['beans', 'none'], mono: ['halftone', 'none', 6],
  sakura: ['petals', 'hills'], blueberry: ['berries', 'puffs'], lava: ['blobs', 'lamp', 26], vapor: ['shapes', 'suns', 8], noir: ['blinds', 'city', 4], prism: ['facets', 'none', 14],
}

const url = (w: number, h: number, body: string, extra = '') => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"${extra}>${body}</svg>`)}")`

export const ART_NAMES = ['--nx-tile', '--nx-scene', '--nx-bubble-r'] as const
/** `strong` = motif colours, `soft` = horizon colours (already close to the background so text over them stays readable). */
export function artTokens(id: string, strong: Paint, soft: Paint): Record<string, string> {
  const look = LOOK[id]
  if (!look) return {}
  const scene = SCENE[look[1]](soft)
  return {
    '--nx-tile': url(160, 160, MOTIF[look[0]](strong)),
    '--nx-scene': scene ? url(1200, 300, scene, ' preserveAspectRatio="xMidYMax slice"') : 'none',
    '--nx-bubble-r': `${look[2] ?? 20}px`,
  }
}
