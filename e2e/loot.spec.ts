import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// Find an item by chatting, sell it, someone else buys it; hold the send button to send with an effect.
const shot = (pg: Page, n: string) => (process.env.SHOTS ? pg.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : Promise.resolve(undefined));
const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);

test('items, market and send effects', async ({ browser }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const open = async (w = 1280, h = 800) => { const p = await (await browser.newContext({ viewport: { width: w, height: h }, storageState: { cookies: [], origins: [] } })).newPage(); p.on('pageerror', (e) => errors.push(String(e))); return p; };
  const a = await open(); await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  const b = await open(390, 844); await b.goto('/');
  expect((await call(b, 'POST', '/auth/register', { username: usernameFor('trader', uniq()), password: PASSWORD, displayName: 'Trader' })).status).toBe(201);
  const id = (await call(b, 'GET', '/auth/me')).body.user.id as number;
  const conv = (await call(a, 'POST', '/conversations', { type: 'dm', userId: id })).body.conversation;
  for (const t of ['one', 'two banana', 'three hats', 'four trains', 'five clouds']) expect((await call(b, 'POST', `/conversations/${conv.id}/messages`, { body: t })).status).toBe(201);
  await b.reload(); await b.getByTestId('tab-home').click();
  await expect(b.getByTestId('find-card')).toContainText('1 item to pick up'); await b.waitForTimeout(500); await shot(b, 'loot-home');
  await b.getByTestId('find-claim').click(); await expect(b.getByText(/You found/)).toBeVisible();
  await b.getByTestId('find-card').getByRole('button').first().click();
  const sell = b.locator('[data-testid^="sell-"]').first(); await sell.click();
  await b.getByTestId('sell-price').fill('9999999'); await b.getByRole('button', { name: 'Put up for sale' }).click(); await expect(b.getByText(/Pick a whole number/)).toBeVisible();
  await sell.click(); await b.getByTestId('sell-price').fill('40'); await b.getByRole('button', { name: 'Put up for sale' }).click();
  await expect(b.getByText('For sale at 40')).toBeVisible(); await b.waitForTimeout(500); await shot(b, 'loot-phone');

  await call(a, 'POST', `/admin/x/users/${(await call(a, 'GET', '/auth/me')).body.user.id}/credits`, { amount: 500 });
  await a.reload(); await a.waitForTimeout(800);
  await a.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:credits', { detail: 'items' })));
  const buy = a.locator('[data-testid^="buy-"]').first(); await buy.scrollIntoViewIfNeeded(); await a.waitForTimeout(400); await shot(a, 'loot-items');
  await buy.click(); await a.getByRole('button', { name: 'Buy', exact: true }).click(); await expect(a.getByText(/is yours/)).toBeVisible();
  await expect(b.getByText(/bought your .*\+40 credits/)).toBeVisible();
  await a.keyboard.press('Escape');

  // Hold to send with an effect. The owner has them all; Trader only has the free two.
  await a.locator('.nx-convs').getByText('Trader').first().click();
  const hold = async (p: Page, text: string) => { await p.getByTestId('message-input').fill(text); await p.getByTestId('message-send').hover(); await p.mouse.down(); await p.waitForTimeout(700); await p.mouse.up(); await expect(p.getByTestId('fx-picker')).toBeVisible(); };
  await hold(a, 'surprise'); await a.waitForTimeout(300); await shot(a, 'fx-picker');
  await a.getByTestId('fx-confetti').click();
  await expect(a.locator('.nx-msg[data-sendfx="confetti"]', { hasText: 'surprise' })).toBeVisible(); await a.waitForTimeout(250); await shot(a, 'fx-sent');
  await expect(a.getByTestId('schedule-wheel')).toHaveCount(0);
  await b.reload(); await b.getByTestId('conversation-item').getByText('surprise').first().click();
  await hold(b, 'quiet'); await b.waitForTimeout(300); await shot(b, 'fx-phone');
  await expect(b.getByTestId('fx-slam')).toHaveAttribute('data-locked', '');
  await b.getByTestId('fx-gentle').click(); await expect(a.locator('.nx-msg[data-sendfx="gentle"]', { hasText: 'quiet' })).toBeVisible();
  expect(errors).toEqual([]);
});
