import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// Owner gives credits from a profile card; tags need the balance and cost a tenth; the owner can hand tags out.
const shot = (pg: Page, n: string) => (process.env.SHOTS ? pg.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : Promise.resolve(undefined));
const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);

test('wealth tags and giving credits', async ({ browser }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const open = async () => { const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } })).newPage(); p.on('pageerror', (e) => errors.push(String(e))); return p; };
  const a = await open(); await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  const b = await open(); await b.goto('/');
  expect((await call(b, 'POST', '/auth/register', { username: usernameFor('rich', uniq()), password: PASSWORD, displayName: 'Richie' })).status).toBe(201);
  await b.reload(); await b.waitForTimeout(1200);
  const id = (await call(b, 'GET', '/auth/me')).body.user.id as number;
  const conv = (await call(a, 'POST', '/conversations', { type: 'dm', userId: id })).body.conversation;
  const item = (tag: string | null, buy = true) => call(b, 'POST', '/referrals/item', { kind: 'tag', id: tag, buy });

  expect((await item('w2')).status).toBe(402); // no credits
  // Late at night an achievement pays out on sign-up, so top up to exactly a million.
  const had = (await call(b, 'GET', '/referrals')).body.credits as number;
  await a.locator('.nx-convs').getByText('Richie').first().click();
  await a.getByTestId('chat-header-avatar').click();
  await a.getByTestId('profile-give-credits').click(); await a.getByTestId('give-credits-input').fill((1_000_000 - had).toLocaleString('en-US')); await a.getByRole('button', { name: 'Give', exact: true }).click();
  await expect(a.getByText('Richie now has 1,000,000 credits')).toBeVisible();
  expect((await call(b, 'POST', `/admin/x/users/${id}/credits`, { amount: 5 })).status).toBe(403);

  await b.waitForTimeout(500); await b.getByTestId('wallet').or(b.getByTestId('home-shop')).first().waitFor();
  await b.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:credits', { detail: 'shop' })));
  await b.getByTestId('tag-w7').click(); await expect(b.getByText('You need 9,000,000 more credits for that')).toBeVisible();
  await b.getByTestId('tag-w6').scrollIntoViewIfNeeded(); await b.waitForTimeout(300); await shot(b, 'wealth-shop');
  await b.getByTestId('tag-w6').click(); await b.getByRole('button', { name: 'Get it' }).click();
  await expect(b.getByTestId('tag-w6')).toHaveAttribute('aria-pressed', 'true'); await expect(b.getByTestId('invite-credits')).toHaveText('900,000');
  expect((await call(b, 'POST', `/conversations/${conv.id}/messages`, { body: 'I am rich' })).status).toBe(201);
  await a.keyboard.press('Escape');
  const row = a.locator('.nx-msg', { hasText: 'I am rich' }).last();
  await expect(row.getByTestId('wealth-tag')).toHaveText('Millionaire'); await shot(a, 'wealth-chat');

  // Tags are not a gift between members; the owner hands them out and takes them away.
  expect((await call(b, 'POST', '/referrals/gift', { conversationId: conv.id, kind: 'tag', id: 'w2' })).status).toBe(400);
  expect((await call(a, 'POST', `/admin/x/users/${id}/tag`, { tag: 'w9', on: true })).status).toBe(200);
  expect((await call(b, 'GET', '/auth/me')).body.user.wealth).toEqual({ name: 'Billionaire', level: 9 });
  expect((await call(a, 'POST', `/admin/x/users/${id}/tag`, { tag: 'w9', on: false })).status).toBe(200);
  expect((await call(b, 'GET', '/auth/me')).body.user.wealth).toBeNull();
  expect((await item('w9')).status).toBe(402);
  expect(errors).toEqual([]);
});
