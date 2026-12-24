import { test, expect, devices, type Page } from '@playwright/test';
import { register, login, uniq, usernameFor, sendMessage, ADMIN_USERNAME, ADMIN_PASSWORD } from './helpers';

// 1.5 visual spec: renders the Next UI with real data at phone and desktop sizes and saves screenshots.
const OUT = 'docs/screenshots/1.5-app';
const LONG = 'This is a deliberately long message with averyveryveryveryveryveryveryveryverylongunbrokenwordtotestwrapping and a lot of regular text after it so that it must wrap across several lines on a phone.';
const MULTI = 'line one\nline two\n\nline four after a blank line';

async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}
async function overflow(page: Page, label: string) {
  const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  if (w.sw > w.cw) console.log(`OVERFLOW ${label}: scrollWidth ${w.sw} > ${w.cw}`);
}
async function closeOverlay(page: Page) {
  await page.keyboard.press('Escape'); await page.waitForTimeout(350);
}

for (const [device, opts, scheme] of [
  ['phone', { ...devices['iPhone 14 Pro'] }, 'light'],
  ['desktop', { viewport: { width: 1440, height: 900 } }, 'light'],
  ['phone', { ...devices['iPhone 14 Pro'] }, 'dark'],
  ['desktop', { viewport: { width: 1440, height: 900 } }, 'dark'],
] as const) {
  const phone = device === 'phone';
  const name = scheme === 'dark' ? `${device}-dark` : device;
  const dark = async (ctx: any) => { if (scheme === 'dark') await ctx.addInitScript(() => localStorage.setItem('sillychat-theme', 'dark')); };
  test(`next shots: ${name}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const setup = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page0 = await setup.newPage();
    const bctx = await browser.newContext(); const bob = await bctx.newPage();
    const s = uniq(); const bobUser = usernameFor('nxb', s);
    await register(bob, { username: bobUser, displayName: 'Bob' });
    await register(page0, { username: usernameFor('nx', s), displayName: 'Nina' });
    await page0.getByTestId('new-menu').click();
    await page0.getByTestId('new-dm-button').click();
    await page0.getByTestId('user-search-input').fill(bobUser);
    await page0.getByTestId('user-search-result').first().click();
    for (const m of ['hey!', 'did you see the cat', LONG, MULTI]) await sendMessage(page0, m);
    await bob.reload(); await bob.getByTestId('conversation-item').first().click();
    for (const m of ['NO WAY', 'ok', LONG, MULTI]) await sendMessage(bob, m);
    // reply + reaction from bob
    const target = bob.getByTestId('message-item').filter({ hasText: 'did you see the cat' }).first();
    await target.hover();
    await target.getByTestId('message-reply').click().catch(async () => { await target.getByTestId('message-more').click(); await bob.getByTestId('msg-action-reply').click(); });
    await sendMessage(bob, 'yes, a reply to the cat message');
    const t2 = bob.getByTestId('message-item').filter({ hasText: 'hey!' }).first();
    await t2.hover(); await t2.getByTestId('message-react').click(); await bob.getByTestId('reaction-option').first().click();
    await bob.waitForTimeout(800);
    await bctx.close();
    await page0.evaluate(() => localStorage.setItem('sc-next', '1'));
    const state = await setup.storageState(); await setup.close();

    const ctx = await browser.newContext({ ...(opts as any), storageState: state });
    await dark(ctx); const pg = await ctx.newPage(); await pg.goto('/');
    await pg.waitForTimeout(2500);
    await shot(pg, `${name}-home`); await overflow(pg, `${name} home`);
    if (phone) { await pg.getByTestId('nav-open').click(); await pg.waitForTimeout(400); }
    await pg.getByTestId('rail-home').click();
    await pg.getByTestId('home-feed').waitFor({ timeout: 10_000 });
    await shot(pg, `${name}-home-feed`); await overflow(pg, `${name} home feed`);
    await pg.getByTestId('home-customize').click(); await pg.waitForTimeout(500);
    await shot(pg, `${name}-home-customize`);
    await pg.getByTestId('home-opt-saved').click(); await pg.getByTestId('home-customize').click(); await pg.waitForTimeout(800);
    await pg.getByTestId('home-saved').waitFor({ timeout: 5000 });
    console.log(`HOME ${name}: ${JSON.stringify(await pg.getByTestId('home-feed').evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, hero: (el.querySelector('.nx-home-hero') as HTMLElement).offsetHeight })))}`);

    // open drawer on phone: home view of conversation list
    if (phone) {
      await pg.getByTestId('nav-open').click();
      await shot(pg, `${name}-drawer`); await overflow(pg, 'drawer');
    }
    await pg.getByTestId('conversation-item').first().click();
    await pg.waitForTimeout(1500);
    await shot(pg, `${name}-chat`); await overflow(pg, 'chat');
    // Regression: with MY message newest, scrolling up used to snap back to the bottom on every re-render.
    await sendMessage(pg, 'my message is the newest one'); await pg.waitForTimeout(800);
    const sc = await pg.getByTestId('message-list').evaluate(async (el) => {
      // Phones use a bottom-anchored (column-reverse) list where scrollTop is 0 at the bottom; report distance from the top.
      const rev = getComputedStyle(el).flexDirection === 'column-reverse';
      const top = () => (rev ? -(el.scrollHeight - el.clientHeight) : 0);
      const fromTop = () => Math.round(rev ? el.scrollTop + el.scrollHeight - el.clientHeight : el.scrollTop);
      const before = fromTop(); el.scrollTop = top(); await new Promise((r) => setTimeout(r, 300));
      el.scrollTop = top() + 5; await new Promise((r) => setTimeout(r, 300)); el.scrollTop = top(); await new Promise((r) => setTimeout(r, 600));
      return { rev, before, after: fromTop(), focused: document.activeElement?.tagName };
    });
    console.log(`SCROLL ${name}: ${JSON.stringify(sc)}`);
    // Regression: a small upward nudge (still inside the "near bottom" zone) must not snap back when the pane re-renders.
    const list = pg.getByTestId('message-list');
    if (phone) await list.evaluate((el) => { el.scrollTop = -30; });
    else { await list.evaluate((el) => { el.scrollTop = el.scrollHeight; }); await pg.waitForTimeout(300); const bb = (await list.boundingBox())!; await pg.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await pg.mouse.wheel(0, -30); }
    await pg.waitForTimeout(200);
    await pg.getByTestId('message-input').pressSequentially('abc', { delay: 50 }).catch(() => {}); await pg.keyboard.press('Control+A').catch(() => {}); await pg.keyboard.press('Delete').catch(() => {});
    await pg.waitForTimeout(500);
    const nudge = await list.evaluate((el) => { const rev = getComputedStyle(el).flexDirection === 'column-reverse'; return Math.round(rev ? -el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight); });
    console.log(`NUDGE ${name}: ${nudge}`);
    expect(nudge).toBeGreaterThan(15);
    await pg.getByTestId('message-list').evaluate((el) => { el.scrollTop = el.scrollHeight; });

    // chat info
    await pg.getByTestId('chat-header-title').click();
    await shot(pg, `${name}-chat-info`); await overflow(pg, 'chat-info'); await closeOverlay(pg);

    // drawer-hosted controls
    const openNav = async () => { if (phone) { await pg.getByTestId('nav-open').click(); await pg.waitForTimeout(400); } };
    await openNav();
    await pg.getByTestId('notification-center-button').click();
    await shot(pg, `${name}-notifications`); await overflow(pg, 'notifications'); await closeOverlay(pg);
    if (phone && !(await pg.getByTestId('status-picker').isVisible())) await openNav();
    await pg.getByTestId('status-picker').click();
    await shot(pg, `${name}-status-picker`); await closeOverlay(pg);
    if (phone && !(await pg.getByTestId('settings-button').isVisible())) await openNav();
    await pg.getByTestId('settings-button').click();
    await shot(pg, `${name}-settings-first`);
    const tabs = pg.locator('[data-testid^="settings-tab-"]');
    const n = await tabs.count();
    for (let i = 0; i < n; i++) {
      const tb = tabs.nth(i); const id = (await tb.getAttribute('data-testid'))!.replace('settings-tab-', '');
      await tb.scrollIntoViewIfNeeded(); await tb.click();
      await shot(pg, `${name}-settings-${id}`); await overflow(pg, `settings ${id}`);
    }
    await closeOverlay(pg);
    if (phone) { await pg.keyboard.press('Escape'); await pg.locator('.nx-scrim').click({ position: { x: 385, y: 400 } }).catch(() => {}); await pg.waitForTimeout(500); }

    // message action menu
    const msg = pg.getByTestId('message-item').filter({ hasText: 'did you see the cat' }).first();
    await msg.scrollIntoViewIfNeeded();
    if (phone) {
      const box = (await msg.boundingBox())!;
      await msg.dispatchEvent('contextmenu', { clientX: box.x + 60, clientY: box.y + 20, bubbles: true, cancelable: true });
    } else {
      await msg.hover(); await msg.getByTestId('message-more').click();
    }
    await pg.getByTestId('msg-action-delete').click({ trial: true, timeout: 5000 }); // nothing (composer, top bar) covers the open menu
    await shot(pg, `${name}-message-menu`); await overflow(pg, 'message-menu'); await closeOverlay(pg);
    if (!phone) {
      await msg.hover(); await msg.getByTestId('message-react').click(); await shot(pg, `${name}-reaction-picker`); await closeOverlay(pg);
    }

    // pickers
    await pg.getByTestId('emoji-button').click(); await shot(pg, `${name}-emoji-picker`); await overflow(pg, 'emoji'); await closeOverlay(pg);
    if (await pg.getByTestId('gif-button').count()) { await pg.getByTestId('gif-button').click(); await shot(pg, `${name}-gif-picker`); await overflow(pg, 'gif'); await closeOverlay(pg); } else console.log('NOTE: GIF button absent (no KLIPY key in test backend)');
    await pg.getByTestId('composer-more').click(); await shot(pg, `${name}-composer-extras`);
    await ctx.close();
  });

  test(`next shots admin: ${name}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const setup = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p0 = await setup.newPage(); await login(p0, ADMIN_USERNAME, ADMIN_PASSWORD);
    await p0.getByTestId('settings-button').waitFor();
    await p0.evaluate(() => localStorage.setItem('sc-next', '1'));
    const state = await setup.storageState(); await setup.close();
    const ctx = await browser.newContext({ ...(opts as any), storageState: state });
    await dark(ctx); const pg = await ctx.newPage(); await pg.goto('/'); await pg.waitForTimeout(2000);
    if (phone) { await pg.getByTestId('nav-open').click(); await pg.waitForTimeout(400); }
    await shot(pg, `${name}-admin-home`);
    await pg.getByTestId('more-menu').click(); await pg.waitForTimeout(300);
    await shot(pg, `${name}-sidebar-dock`); await pg.keyboard.press('Escape');
    const ab = pg.getByTestId('admin-button');
    if (!(await ab.isVisible().catch(() => false))) await pg.getByTestId('settings-button').click();
    await pg.getByTestId('admin-button').click({ timeout: 8000 });
    await pg.getByTestId('admin-console').waitFor(); await pg.waitForTimeout(1500);
    await shot(pg, `${name}-admin-overview`); await overflow(pg, 'admin overview');
    await pg.getByTestId('admin-page-people').click(); await pg.getByTestId(phone ? 'admin-chip-users' : 'admin-tab-users').click({ timeout: 8000 });
    await pg.waitForTimeout(1500);
    await shot(pg, `${name}-admin-people`); await overflow(pg, 'admin people');
    await pg.getByTestId('admin-user-row').first().click();
    await pg.getByTestId('admin-user-drawer').waitFor();
    await shot(pg, `${name}-admin-user-drawer`); await overflow(pg, 'admin drawer');
    await pg.keyboard.press('Escape'); await pg.waitForTimeout(300);
    for (const id of ['people', 'safety', 'site', 'logs']) {
      const b = pg.getByTestId(`admin-page-${id}`);
      if (!(await b.count())) continue;
      await b.first().click().catch(() => {}); await pg.waitForTimeout(1200);
      await shot(pg, `${name}-admin-legacy-${id}`); await overflow(pg, `admin ${id}`);
    }
    await ctx.close();
  });
}
