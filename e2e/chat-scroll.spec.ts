import { test, expect, devices, type Page, type Browser } from '@playwright/test';
import { register, login, uniq, usernameFor, sendMessage, ADMIN_USERNAME, ADMIN_PASSWORD } from './helpers';

/* Chat scrolling (1.5), the scenarios people actually hit:
   - a long chat opens at the newest message
   - a small scroll up stays put (it used to snap back to the bottom)
   - someone else's message arriving while you are scrolled up does not move what you are reading
   - scrolling to the top loads older messages without jumping
   - sending your own message brings you back to the bottom */

const distance = (pg: Page) => pg.getByTestId('message-list').evaluate((el) => Math.round(Math.max(0, -el.scrollTop)));

async function adminPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext();
  const pg = await ctx.newPage();
  await login(pg, ADMIN_USERNAME, ADMIN_PASSWORD);
  await pg.getByTestId('settings-button').waitFor();
  return pg;
}

async function generalId(pg: Page): Promise<number> {
  return pg.evaluate(async () => {
    const r = await fetch('/api/conversations', { credentials: 'include', headers: { Accept: 'application/json' } });
    const j = await r.json();
    const list = (j.conversations ?? j) as { id: number; globalKind?: string; isGlobal?: boolean }[];
    return (list.find((c) => c.globalKind === 'general') ?? list.find((c) => c.isGlobal))!.id;
  });
}

async function post(pg: Page, conv: number, bodies: string[]): Promise<void> {
  await pg.evaluate(async ({ conv, bodies }) => {
    for (const body of bodies) {
      await fetch(`/api/conversations/${conv}/messages`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ body }) });
    }
  }, { conv, bodies });
}

for (const [name, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', devices['iPhone 13']]] as const) {
  test(`chat scroll: ${name}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await adminPage(browser);
    const conv = await generalId(admin);
    const tag = uniq().slice(-5);
    // Long enough for two pages of history, with some tall messages.
    await post(admin, conv, Array.from({ length: 90 }, (_, i) => (i % 7 === 0 ? `${tag} long ${i}\n` + 'line '.repeat(60) : `${tag} message ${i}`)));

    const u = usernameFor('scr', uniq());
    const setup = await browser.newContext();
    const p0 = await setup.newPage(); await register(p0, { username: u, displayName: 'Scroller' });
    await p0.evaluate(() => localStorage.setItem('sc-next', '1'));
    const state = await setup.storageState(); await setup.close();
    const ctx = await browser.newContext({ ...(opts as object), storageState: state });
    const pg = await ctx.newPage(); await pg.goto('/'); await pg.waitForTimeout(1500);
    const phone = name === 'phone';
    if (phone) { await pg.getByTestId('nav-open').click(); await pg.waitForTimeout(300); }
    await pg.getByTestId('conversation-item').filter({ hasText: 'general' }).first().click();
    const list = pg.getByTestId('message-list');
    await expect(list.getByText(`${tag} message 89`)).toBeVisible();

    // 1. Opens at the newest message.
    expect(await distance(pg)).toBeLessThanOrEqual(4);

    // 2. A small scroll up stays put, through re-renders (typing in the composer).
    if (phone) await list.evaluate((el) => { el.scrollBy(0, -40); });
    else { const bb = (await list.boundingBox())!; await pg.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await pg.mouse.wheel(0, -40); }
    await pg.waitForTimeout(400);
    const d1 = await distance(pg);
    expect(d1).toBeGreaterThan(20);
    await pg.getByTestId('message-input').pressSequentially('hi', { delay: 40 }); await pg.getByTestId('message-input').fill('');
    await pg.waitForTimeout(600);
    expect(Math.abs((await distance(pg)) - d1)).toBeLessThanOrEqual(2);

    // 3. Scrolled further up, a new message from someone else does not move what is on screen.
    await list.evaluate((el) => { el.scrollBy(0, -600); });
    await pg.waitForTimeout(400);
    const probe = () => list.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const rows = [...el.querySelectorAll<HTMLElement>('[data-message-id]')];
      const r = rows.find((n) => n.getBoundingClientRect().top >= box.top + 40)!;
      return { id: r.dataset.messageId, top: Math.round(r.getBoundingClientRect().top) };
    });
    const before = await probe();
    await post(admin, conv, [`${tag} arrives while scrolled up`]);
    await expect(list.getByText(`${tag} arrives while scrolled up`)).toBeAttached();
    await pg.waitForTimeout(500);
    const after = await pg.getByTestId('message-list').evaluate((el, id) => Math.round(el.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!.getBoundingClientRect().top), before.id);
    expect(Math.abs(after - before.top)).toBeLessThanOrEqual(2);
    await expect(pg.getByTestId('jump-to-latest')).toBeVisible();

    // 4. Scrolling to the top loads older messages without jumping.
    const top0 = await list.evaluate((el) => { el.scrollTop = -(el.scrollHeight - el.clientHeight); return el.scrollHeight; });
    await expect.poll(() => list.evaluate((el) => el.scrollHeight), { timeout: 10_000 }).toBeGreaterThan(top0);
    const firstVisible = await probe();
    await pg.waitForTimeout(600);
    const again = await pg.getByTestId('message-list').evaluate((el, id) => Math.round(el.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!.getBoundingClientRect().top), firstVisible.id);
    expect(Math.abs(again - firstVisible.top)).toBeLessThanOrEqual(2);

    // 5. Sending brings you back to the newest message.
    await sendMessage(pg, `${tag} my reply`);
    await expect(list.getByText(`${tag} my reply`)).toBeVisible();
    await expect.poll(() => distance(pg)).toBeLessThanOrEqual(4);
    console.log(`CHAT-SCROLL ${name}: ok (nudge ${d1}px held)`);
    await ctx.close(); await admin.context().close();
  });
}
