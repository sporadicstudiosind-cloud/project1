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
  await a.getByTestId('more-menu').click(); await a.getByTestId('credits-button').click();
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
  // Sidebar reads top to bottom: chats first, #general last (it was flipped by a CSS class shared with the chat list).
  const y = async (sel: string) => (await a.locator(sel).first().boundingBox())!.y;
  expect(await y('.nx-convs .nx-ul')).toBeLessThan(await y('[data-testid="general-channel"]'));
  await a.waitForTimeout(700); await shot(a, 'home-after');
  await a.emulateMedia({ colorScheme: 'dark' }); await a.waitForTimeout(500); await shot(a, 'home-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await b.waitForTimeout(300); await shot(b, 'phone-after');
  await a.getByTestId('wallet').click(); await expect(a.getByTestId('effect-gold')).toBeVisible(); await a.keyboard.press('Escape');
  await a.getByTestId('more-menu').click(); await a.getByTestId('credits-button').click();
  await expect(a.getByTestId('invite-credits')).toHaveText(/^(12[5-9]|1[3-9]\d|[2-9]\d\d)$/);
  await a.getByRole('tab', { name: 'Shop' }).click(); await a.waitForTimeout(300); await shot(a, 'shop');
  await a.getByTestId('effect-glow').click(); await a.getByRole('button', { name: 'Get it' }).click();
  await expect(a.getByTestId('effect-glow')).toHaveAttribute('aria-pressed', 'true');
  await a.getByRole('tab', { name: 'Goals' }).click(); await expect(a.getByTestId('credits-goals')).toContainText('Plus One'); await a.waitForTimeout(300); await shot(a, 'goals');
  await a.getByRole('tab', { name: 'Ranks' }).click(); await expect(a.getByTestId('credits-top')).toContainText('You'); await shot(a, 'ranks');
  await a.getByRole('tab', { name: 'Shop' }).click(); await a.getByTestId('credits-themes').click();
  await expect(a.getByTestId('theme-prism')).toBeVisible(); await a.getByTestId('theme-buy-vapor').scrollIntoViewIfNeeded(); await a.waitForTimeout(500); await shot(a, 'themes');
  expect(errors).toEqual([]);
});
