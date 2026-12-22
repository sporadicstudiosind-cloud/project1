// Shop items other than effects, name colours and themes. What someone wears is JSON in users.cosmetics: {title, bubble, send}
// (item ids). Sounds are only owned: each device picks its own. Titles are a fixed list, so nobody can write their own.
// Mirrored in server/src/cosmetics.js.
export type ItemKind = 'title' | 'bubble' | 'send' | 'sound';
export type Item = { name: string; price: number; hex?: string; goal?: number };
export const SHOP_ITEMS: Record<ItemKind, Record<string, Item>> = {
  title: {
    goose: { name: 'Silly Goose', price: 75 }, lurker: { name: 'Professional Lurker', price: 75 }, yapper: { name: 'Certified Yapper', price: 100 },
    npc: { name: 'Background NPC', price: 100 }, gremlin: { name: 'Keyboard Gremlin', price: 100 }, napper: { name: 'Elite Napper', price: 100 },
    snack: { name: 'Snack Dealer', price: 150 }, menace: { name: 'Group Chat Menace', price: 150 }, historian: { name: 'Meme Historian', price: 150 },
    main: { name: 'Main Character', price: 300 }, legend: { name: 'Local Legend', price: 400 },
    crew: { name: 'Inner Circle', price: 0, goal: 3 }, party: { name: 'Life of the Party', price: 0, goal: 20 }, // goal: unlocked by a group with this many active people, never sold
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
};
export const ITEM_KINDS = Object.keys(SHOP_ITEMS) as [ItemKind, ...ItemKind[]];
export const itemOf = (kind: ItemKind, id: string): Item | null => (Object.hasOwn(SHOP_ITEMS[kind], id) ? SHOP_ITEMS[kind][id] : null);
export const goalItem = (kind: ItemKind, id: string): Item => SHOP_ITEMS[kind][id];
export function wornOf(raw: unknown): { title?: string; bubble?: string; send?: string } {
  try { return JSON.parse(String(raw || '{}')) ?? {}; } catch { return {}; }
}
/** The part everyone sees. */
export function publicCosmetics(u: any) {
  const w = wornOf(u.cosmetics);
  return { title: (w.title && itemOf('title', w.title)?.name) || null, bubbleColor: (w.bubble && itemOf('bubble', w.bubble)?.hex) || null, sendFx: (w.send && itemOf('send', w.send) && w.send) || null };
}
