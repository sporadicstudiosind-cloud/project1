// Shop items other than effects, name colours and themes. What someone wears is JSON in users.cosmetics: {title, bubble, send, tag}
// (item ids). Sounds are only owned: each device picks its own. Titles are a fixed list, so nobody can write their own.
// Mirrored in server/src/cosmetics.js.
export type ItemKind = 'title' | 'bubble' | 'send' | 'sound' | 'tag';
export type Item = { name: string; price: number; hex?: string; goal?: number; set?: string; tier?: number };
export const SHOP_ITEMS: Record<ItemKind, Record<string, Item>> = {
  title: {
    goose: { name: 'Silly Goose', price: 75 }, lurker: { name: 'Professional Lurker', price: 75 }, yapper: { name: 'Certified Yapper', price: 100 },
    npc: { name: 'Background NPC', price: 100 }, gremlin: { name: 'Keyboard Gremlin', price: 100 }, napper: { name: 'Elite Napper', price: 100 },
    snack: { name: 'Snack Dealer', price: 150 }, menace: { name: 'Group Chat Menace', price: 150 }, historian: { name: 'Meme Historian', price: 150 },
    main: { name: 'Main Character', price: 300 }, legend: { name: 'Local Legend', price: 400 },
    crew: { name: 'Inner Circle', price: 0, goal: 3 }, party: { name: 'Life of the Party', price: 0, goal: 20 }, // goal: unlocked by a group with this many active people, never sold
    // set: earned by trading in a full set of items (loot).
    snacklord: { name: 'Snack Lord', price: 0, set: 'Snacks' }, pondboss: { name: 'Pond Boss', price: 0, set: 'Pond' },
    cadet: { name: 'Space Cadet', price: 0, set: 'Space' }, living: { name: 'Living Legend', price: 0, set: 'Legends' },
  },
  // Every bubble colour keeps white text readable (4.5:1 or better).
  bubble: {
    ocean: { name: 'Ocean', hex: '#0369a1', price: 150 }, forest: { name: 'Forest', hex: '#15803d', price: 150 }, ember: { name: 'Ember', hex: '#c2410c', price: 150 },
    berry: { name: 'Berry', hex: '#be185d', price: 200 }, ruby: { name: 'Ruby', hex: '#b91c1c', price: 200 }, teal: { name: 'Lagoon', hex: '#0f766e', price: 200 },
    violet: { name: 'Violet', hex: '#7e22ce', price: 250 }, midnight: { name: 'Midnight', hex: '#1e293b', price: 300 },
    trophy: { name: 'Trophy', hex: '#92600a', price: 0, goal: 10 },
  },
  send: {
    slam: { name: 'Slam', price: 100 }, spin: { name: 'Flip', price: 100 }, hearts: { name: 'Hearts', price: 200 },
    stars: { name: 'Stars', price: 200 }, confetti: { name: 'Confetti', price: 300 }, fireworks: { name: 'Fireworks', price: 0, goal: 5 },
  },
  sound: {
    duck: { name: 'Duck', price: 75 }, boing: { name: 'Boing', price: 75 }, laser: { name: 'Laser', price: 75 },
    arcade: { name: 'Arcade', price: 100 }, harp: { name: 'Harp', price: 100 },
  },
  // Wealth tags: you must hold `tier` credits when you get one, and it costs a tenth of that. Yours to keep after. Never a
  // gift between members; the site owner can hand them out.
  tag: {
    w2: { name: 'Centenaire', tier: 100, price: 10 }, w3: { name: 'Thousandaire', tier: 1000, price: 100 }, w4: { name: 'Ten-Thousandaire', tier: 10_000, price: 1000 },
    w5: { name: 'Hundred-Thousandaire', tier: 100_000, price: 10_000 }, w6: { name: 'Millionaire', tier: 1e6, price: 100_000 }, w7: { name: 'Decamillionaire', tier: 1e7, price: 1e6 },
    w8: { name: 'Centimillionaire', tier: 1e8, price: 1e7 }, w9: { name: 'Billionaire', tier: 1e9, price: 1e8 },
  },
};
export const ITEM_KINDS = Object.keys(SHOP_ITEMS) as [ItemKind, ...ItemKind[]];
export const itemOf = (kind: ItemKind, id: string): Item | null => (Object.hasOwn(SHOP_ITEMS[kind], id) ? SHOP_ITEMS[kind][id] : null);
export const goalItem = (kind: ItemKind, id: string): Item => SHOP_ITEMS[kind][id];
export function wornOf(raw: unknown): { title?: string; bubble?: string; send?: string; tag?: string } {
  try { return JSON.parse(String(raw || '{}')) ?? {}; } catch { return {}; }
}
/** The part everyone sees. */
export function publicCosmetics(u: any) {
  const w = wornOf(u.cosmetics);
  return { title: (w.title && itemOf('title', w.title)?.name) || null, bubbleColor: (w.bubble && itemOf('bubble', w.bubble)?.hex) || null, sendFx: (w.send && itemOf('send', w.send) && w.send) || null, wealth: (w.tag && itemOf('tag', w.tag) && { name: itemOf('tag', w.tag)!.name, level: Number(w.tag.slice(1)) }) || null };
}
