import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// 1.7: invite link -> sign-up in the new UI (the default) -> credits, goals, shop, ranks.
const next = { cookies: [], origins: [] }; // no sc-next: proves the new UI is the default
const shot = (pg: Page, n: string) => (process.env.SHOTS ? pg.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : Promise.resolve(undefined));

test('invite link, sign-up, credits and shop', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: next })).newPage();
  const errors: string[] = []; a.on('pageerror', (e) => errors.push(String(e)));
  await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(a.getByTestId('home-feed')).toBeVisible();
  await a.waitForTimeout(1500); await shot(a, 'home');
  await a.getByTestId('wallet').click(); await a.getByRole('tab', { name: 'Invite' }).click();
  const link = await a.getByTestId('invite-link').inputValue();
  expect(link).toMatch(/\/\?i=[a-z0-9]{7}$/);
  await a.getByTestId('invite-qr-toggle').click(); await expect(a.getByTestId('invite-qr').locator('svg')).toBeVisible();
  await a.waitForTimeout(500); await shot(a, 'invite');

  const b = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: next })).newPage();
  b.on('pageerror', (e) => errors.push(String(e)));
  await b.goto(link);
  await expect(b.getByTestId('auth-inviter')).toContainText('invited you');
  expect(b.url()).not.toContain('i=');
  await b.waitForTimeout(800); await shot(b, 'signup-phone');
  const name = usernameFor('inv', uniq());
  await b.getByTestId('auth-displayname').fill('Newbie'); await b.getByTestId('auth-next').click();
  await b.getByTestId('auth-username').fill(name); await b.getByTestId('auth-next').click();
  await b.getByTestId('auth-password').fill(PASSWORD); await b.getByTestId('auth-next').click();
  await b.getByTestId('auth-submit').click();
  await expect(b.getByTestId('invited-by')).toBeVisible();
  await b.waitForTimeout(800); await shot(b, 'home-phone');
  await b.getByTestId('invited-by-hi').click();
  await b.getByTestId('message-input').waitFor();
  for (let i = 0; i < 5; i++) { await b.getByTestId('message-input').fill(`hello ${i}`); await b.getByTestId('message-send').click(); await b.waitForTimeout(350); }
  await b.reload(); await b.waitForTimeout(1500);
  expect(await b.evaluate(async () => (await (await fetch('/api/referrals')).json()).credits)).toBe(50);

  await a.reload(); await expect(a.getByTestId('home-shop')).toBeVisible(); await expect(a.getByTestId('home-online')).toContainText('Newbie');
  // Sidebar: #general and the suggestion box share the first line, chats come after.
  const y = async (sel: string) => (await a.locator(sel).first().boundingBox())!.y;
  expect(await y('[data-testid="suggestion-box"]')).toBe(await y('[data-testid="general-channel"]'));
  expect(await y('[data-testid="general-channel"]')).toBeLessThan(await y('.nx-convs .nx-ul'));
  await a.waitForTimeout(700); await shot(a, 'home-after');
  await a.emulateMedia({ colorScheme: 'dark' }); await a.waitForTimeout(500); await shot(a, 'home-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await b.waitForTimeout(300); await shot(b, 'phone-after');
  await a.getByTestId('wallet').click(); await expect(a.getByTestId('effect-gold')).toBeVisible(); await a.keyboard.press('Escape');
  await a.getByTestId('wallet').click(); await a.getByRole('tab', { name: 'Invite' }).click();
  await expect(a.getByTestId('invite-credits')).toHaveText(/^(12[5-9]|1[3-9]\d|[2-9]\d\d)$/);
  await a.getByRole('tab', { name: 'Shop' }).click(); await a.waitForTimeout(300); await shot(a, 'shop');
  await a.getByTestId('effect-glow').click(); await a.getByRole('button', { name: 'Get it' }).click();
  await expect(a.getByTestId('effect-glow')).toHaveAttribute('aria-pressed', 'true');
  await a.getByRole('tab', { name: 'Goals' }).click(); await expect(a.getByTestId('credits-goals')).toContainText('Plus One'); await a.waitForTimeout(300); await shot(a, 'goals');
  await a.getByRole('tab', { name: 'Ranks' }).click(); await expect(a.getByTestId('credits-top')).toContainText('You'); await shot(a, 'ranks');
  await a.getByRole('tab', { name: 'Shop' }).click(); await a.getByTestId('credits-themes').click();
  await expect(a.getByTestId('theme-prism')).toBeVisible(); await a.getByTestId('theme-buy-vapor').scrollIntoViewIfNeeded(); await a.waitForTimeout(500); await shot(a, 'themes');
  // Any side panel can be dragged wider and remembers it.
  const w = async () => Math.round((await a.locator('.ds-sheet--right').boundingBox())!.width);
  await a.keyboard.press('Escape'); await a.getByTestId('more-menu').waitFor();
  await a.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:credits', { detail: 'shop' }))); await a.waitForTimeout(500);
  const before = await w();
  const edge = (await a.locator('.ds-sheet-edge [data-testid="resize-edge"]').boundingBox())!;
  await a.mouse.move(edge.x + 7, 400); await a.mouse.down(); await a.mouse.move(edge.x - 143, 400, { steps: 4 }); await a.mouse.up();
  expect(await w()).toBe(before + 150); await shot(a, 'shop-wide');
  await a.keyboard.press('Escape'); await a.locator('.nx-side-edge').focus(); await a.keyboard.press('ArrowRight');
  expect(Math.round((await a.locator('.nx-sidebar').boundingBox())!.width)).toBe(352);
  // The owner gives credits; they can be spent on a name colour but do not count toward Ranks.
  const bid = await b.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.id);
  const give = (amount: number) => a.evaluate(async ([id, n]) => (await fetch(`/api/admin/x/users/${id}/credits`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: n }) })).status, [bid, amount]);
  expect(await give(500)).toBe(200); await expect(b.getByText('You got 500 credits from the owner')).toBeVisible();
  expect(await give(-5000)).toBe(400);
  expect(await b.evaluate(async (id) => (await fetch(`/api/admin/x/users/${id}/credits`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"amount":5}' })).status, bid)).toBe(403);
  expect(await b.evaluate(async () => { const r = await (await fetch('/api/referrals')).json(); return [r.credits, r.earned]; })).toEqual([550, 50]);
  await b.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:credits', { detail: 'shop' })));
  await b.getByTestId('color-grape').click(); await b.getByRole('button', { name: 'Get it' }).click();
  await expect(b.getByTestId('color-grape')).toHaveAttribute('aria-pressed', 'true'); await shot(b, 'shop-phone');
  expect(await b.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.nameColor)).toBe('#9333ea');
  // Looks other people see: title, bubble colour, send animation. Then a gift back to the inviter.
  for (const [id, btn] of [['title-goose', 1], ['bubble-ocean', 1]] as const) { await b.getByTestId(id).click(); if (btn) { await b.getByRole('button', { name: 'Get it' }).click(); await expect(b.getByTestId(id)).toHaveAttribute('aria-pressed', 'true'); } }
  expect(await give(900)).toBe(200); await b.waitForTimeout(600);
  await b.getByTestId('send-confetti').click(); await b.getByRole('button', { name: 'Get it' }).click(); await expect(b.getByTestId('send-confetti')).toHaveAttribute('aria-pressed', 'true');
  await b.getByRole('tab', { name: 'Send a gift' }).click(); await b.getByTestId('gift-friends').getByRole('radio').first().click(); await shot(b, 'gift-phone');
  await b.getByTestId('sound-duck').click(); await b.getByRole('button', { name: 'Send gift' }).click();
  await expect(a.getByText('gave you the Duck sound')).toBeVisible();
  await b.waitForTimeout(400); await b.getByTestId('sound-duck').click(); await b.getByRole('button', { name: 'Send gift' }).click(); await expect(b.getByText('They already have that one')).toBeVisible();
  expect(await a.evaluate(async () => (await (await fetch('/api/referrals')).json()).items.find((i: { id: string }) => i.id === 'duck').owned)).toBe(true);
  await b.keyboard.press('Escape');
  await a.locator('.nx-convs').getByText('Newbie').first().click(); await expect(a.getByText('gave the Duck sound as a gift').last()).toBeVisible();
  if (!(await b.getByTestId('message-input').isVisible())) { await b.evaluate(() => (document.querySelector('.nx-convs button') as HTMLElement)?.click()); }
  await b.getByTestId('message-input').fill('party time, everyone'); await b.getByTestId('message-send').click();
  const row = a.locator('.nx-msg--tint', { hasText: 'party time' });
  await expect(row).toBeVisible(); await expect(row.locator('.nx-bits i').first()).toBeAttached(); await a.waitForTimeout(450); await shot(a, 'fx-confetti');
  await expect(row.getByTestId('message-title')).toHaveText('Silly Goose');
  expect(errors).toEqual([]);
});
