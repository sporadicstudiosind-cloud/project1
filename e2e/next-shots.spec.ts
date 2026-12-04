import { test, devices } from '@playwright/test';
import { register, uniq, usernameFor, sendMessage } from './helpers';

// 1.5 visual smoke: renders the Next UI with real data at phone and desktop sizes and saves screenshots.
for (const [name, opts] of [
  ['phone', { ...devices['iPhone 14 Pro'] }],
  ['desktop', { viewport: { width: 1440, height: 900 } }],
] as const) {
  test(`next shots: ${name}`, async ({ browser }) => {
    const setup = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page0 = await setup.newPage();
    const bctx = await browser.newContext(); const bob = await bctx.newPage();
    const s = uniq(); const bobUser = usernameFor('nxb', s);
    await register(bob, { username: bobUser, displayName: 'Bob' });
    await register(page0, { username: usernameFor('nx', s), displayName: 'Nina' });
    const page = page0;
    await page.getByTestId('new-menu').click();
    await page.getByTestId('new-dm-button').click();
    await page.getByTestId('user-search-input').fill(bobUser);
    await page.getByTestId('user-search-result').first().click();
    for (const m of ['hey!', 'did you see the cat', 'it is wearing a hat']) await sendMessage(page, m);
    await bob.reload(); await bob.getByTestId('conversation-item').first().click();
    for (const m of ['NO WAY', 'send a pic', 'immediately']) await sendMessage(bob, m);
    await bctx.close();
    await page.evaluate(() => localStorage.setItem('sc-next', '1'));
    const state = await setup.storageState(); await setup.close();
    const ctx = await browser.newContext({ ...(opts as any), storageState: state });
    const pg = await ctx.newPage(); await pg.goto('/');
    if (name === 'phone') {
      await pg.waitForTimeout(1500);
      await pg.locator('.nx-topbar button').first().click().catch(() => {});
      await pg.waitForTimeout(600);
      await pg.screenshot({ path: 'docs/screenshots/1.5-app/phone-drawer.png' });
      await pg.locator('.nx-scrim').click({ position: { x: 380, y: 400 } }).catch(() => {});
    }
    await pg.waitForTimeout(2500);
    const out = `docs/screenshots/1.5-app/${name}`;
    await pg.screenshot({ path: `${out}-home.png` });
    const row = pg.getByTestId('conversation-item').first();
    if (await row.isVisible().catch(() => false)) await row.click();
    await pg.waitForTimeout(1500);
    await pg.screenshot({ path: `${out}-chat.png` });
    await ctx.close();
  });
}
