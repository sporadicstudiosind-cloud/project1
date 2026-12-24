import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// Look check: home and a chat in several themes, light and dark. Set SHOTS to save the pictures.
const next = { cookies: [], origins: [] };
const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);
const THEMES = (process.env.THEMES ?? 'bubblegum,ocean,sakura,space').split(',');

test('themes on home and in a chat', async ({ browser }) => {
  test.setTimeout(200_000);
  const errors: string[] = [];
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 850 }, storageState: next });
  const a = await ctx.newPage(); a.on('pageerror', (e) => errors.push(String(e)));
  await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(a.getByTestId('settings-button').or(a.getByTestId('home-feed')).first()).toBeVisible();
  expect((await call(a, 'PATCH', '/admin/settings', { themes_unlock_all: true })).status).toBe(200);
  const s = uniq(); const ids: number[] = []; const people: Page[] = [];
  for (const n of ['Milo', 'June', 'Kai']) {
    const p = await (await browser.newContext({ storageState: next })).newPage(); await p.goto('/');
    ids.push((await call(p, 'POST', '/auth/register', { username: usernameFor(n.toLowerCase(), s), displayName: n, password: PASSWORD })).body.user.id);
    people.push(p);
  }
  const conv = (await call(a, 'POST', '/conversations', { type: 'group', name: 'Lunch table', memberIds: ids })).body.conversation;
  for (const id of ids) await call(a, 'POST', '/conversations', { type: 'dm', userId: id });
  await a.reload();
  await a.locator('.nx-convs').getByText('Lunch table').click();
  for (const m of ['who is coming to the park after school?', 'bringing snacks', 'ok see you at 4 🎉']) { await a.getByTestId('message-input').fill(m); await a.getByTestId('message-send').click(); await a.waitForTimeout(300); }
  const say = async (i: number, body: string) => { expect((await call(people[i], 'POST', `/conversations/${conv.id}/messages`, { body })).status).toBe(201); await a.waitForTimeout(150); };
  await say(0, 'me!'); await say(0, 'can we bring the speaker'); await say(1, 'only if Kai picks the music'); await say(2, 'finally some respect');
  await a.getByTestId('message-input').fill('deal'); await a.getByTestId('message-send').click(); await a.waitForTimeout(400);
  for (const p of people) await p.context().close();
  // The staff channels are there for the owner, and work like any chat.
  await a.getByTestId('staff-channel-court').click(); await expect(a.getByTestId('chat-header-title')).toContainText('court');
  await a.getByTestId('message-input').fill('First case'); await a.getByTestId('message-send').click(); await expect(a.getByTestId('message-list').getByText('First case')).toBeVisible();
  await a.getByTestId('staff-channel-mods').click(); await expect(a.getByTestId('chat-header-title')).toContainText('mods');
  for (const t of THEMES) for (const mode of ['light', 'dark']) {
    expect((await call(a, 'PATCH', '/users/me', { theme: t, prefs: { mode } })).status).toBe(200);
    await a.evaluate((m) => localStorage.setItem('sillychat-theme', m), mode);
    await a.goto('/#home'); await a.reload();
    await a.getByTestId('rail-home').click(); await expect(a.getByTestId('home-feed')).toBeVisible(); await a.waitForTimeout(900);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/${t}-${mode}-home.png` });
    await a.locator('.nx-convs').getByText('Lunch table').click(); await expect(a.getByTestId('message-input')).toBeVisible(); await a.waitForTimeout(700);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/${t}-${mode}-chat.png` });
  }
  // The picker itself, with every theme's artwork.
  if (process.env.SHOTS) {
    await a.getByTestId('rail-home').click(); await a.getByRole('button', { name: 'Themes' }).first().click(); await expect(a.getByTestId('theme-picker')).toBeVisible(); await a.waitForTimeout(700);
    await a.getByTestId('theme-picker').screenshot({ path: `${process.env.SHOTS}/picker-${THEMES[0]}.png` }); await a.keyboard.press('Escape');
    await a.locator('.nx-convs').getByText('Lunch table').click(); await expect(a.getByTestId('message-input')).toBeVisible();
  }
  // Menus: sidebar, chat, message, details, admin.
  const pic = async (n: string) => { await a.waitForTimeout(450); if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/menu-${n}.png` }); };
  await a.getByTestId('more-menu').click(); await pic('sidebar'); await a.keyboard.press('Escape');
  await a.getByTestId('chat-menu').click(); await pic('chat'); await a.keyboard.press('Escape');
  const last = a.getByTestId('message-item').last();
  await last.hover(); await last.getByTestId('message-more').click(); await pic('message');
  await a.getByTestId('msg-more').click(); await expect(a.getByTestId('msg-action-star')).toBeVisible(); await pic('message-more'); await a.keyboard.press('Escape');
  await a.getByTestId('panel-toggle').click(); await expect(a.getByTestId('chat-actions')).toBeVisible(); await pic('details'); await a.keyboard.press('Escape');
  await a.getByTestId('admin-button').click(); await expect(a.getByTestId('admin-console')).toBeVisible(); await a.waitForTimeout(900); await pic('admin');
  await a.getByTestId('admin-page-safety').click(); await a.waitForTimeout(900); await pic('admin-safety');
  await a.getByTestId('admin-close').click(); await expect(a.getByTestId('admin-console')).toHaveCount(0);
  // Phone: Home, the drawer, a chat, and the plus menu.
  await a.setViewportSize({ width: 390, height: 844 }); await a.reload(); await pic('phone-chat');
  await a.getByTestId('composer-more').click(); await expect(a.getByTestId('poll-create')).toBeVisible(); await pic('phone-plus'); await a.keyboard.press('Escape'); await expect(a.getByTestId('poll-create')).toHaveCount(0);
  await a.getByTestId('nav-back').click(); await pic('phone-chats');
  for (const t of ['home', 'alerts', 'you']) { await a.getByTestId(`tab-${t}`).click(); await pic(`phone-${t}`); }
  expect(errors).toEqual([]);
});
