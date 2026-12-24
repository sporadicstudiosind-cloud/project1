import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, PASSWORD } from './helpers';

// 1.7 voice: ring, answer, audio really flows, mute, report, leave; blocked people cannot call.
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] } });
const shot = (pg: Page, n: string) => (process.env.SHOTS ? pg.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : Promise.resolve(undefined));

test('voice call between two people', async ({ browser }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const open = async (name: string, viewport: { width: number; height: number }) => {
    const pg = await (await browser.newContext({ viewport, permissions: ['microphone'], storageState: { cookies: [], origins: [] } })).newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    await login(pg, name, PASSWORD);
    await expect(pg.getByTestId('conversation-list').or(pg.getByTestId('home-feed')).first()).toBeVisible();
    return pg;
  };
  const [n1, n2] = [usernameFor('va', uniq()), usernameFor('vb', uniq())];
  for (const [u, d] of [[n1, 'Vera'], [n2, 'Vic']]) {
    const c = await browser.newContext(); await c.request.post('/api/auth/register', { data: { username: u, displayName: d, password: PASSWORD } }); await c.close();
  }
  const a = await open(n1, { width: 1280, height: 800 });
  const b = await open(n2, { width: 390, height: 844 });
  const bId = await b.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.id);
  const convId = await a.evaluate(async (id) => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'dm', userId: id }) })).json()).conversation?.id, bId);
  expect(convId).toBeTruthy();
  await a.reload(); await b.reload(); await expect(b.getByTestId('tab-chats')).toHaveAttribute('aria-current', 'page');
  await a.locator('.nx-convs').getByText('Vic').first().click();
  await a.getByTestId('call-start').click();
  await expect(b.getByTestId('call-ring')).toContainText('Vera'); await shot(b, 'voice-ring');
  await b.getByTestId('call-accept').click();
  await expect(a.locator('.nx-call-who[data-connected]')).toHaveCount(1, { timeout: 15_000 });
  await expect(b.locator('.nx-call-who[data-connected]')).toHaveCount(1);
  await expect(a.locator('.nx-call-who[data-connected][data-speaking]')).toHaveCount(1); // the fake microphone beeps: sound arrived
  await expect(a.getByTestId('message-list')).toContainText('started a voice call');
  expect((await a.getByTestId('call-bar').boundingBox())!.height).toBeLessThan(80);
  await shot(a, 'voice-desktop'); await shot(b, 'voice-phone');
  // Back to the tabs mid-call: the strip comes along and the call goes on.
  await b.getByTestId('nav-back').click(); await expect(b.getByTestId('tab-chats')).toBeVisible();
  for (const t of ['you', 'home', 'chats']) { await b.getByTestId(`tab-${t}`).click(); await expect(b.getByTestId('call-bar')).toHaveCount(1); }
  await b.waitForTimeout(300); await shot(b, 'voice-phone-tabs'); await expect(b.locator('.nx-call-who[data-connected]')).toHaveCount(1);
  await b.locator('.nx-call-title').click(); await expect(b.getByTestId('chat-header')).toContainText('Vera');
  await b.getByTestId('call-mute').click();
  await expect(a.locator('.nx-call-who[data-connected][data-speaking]')).toHaveCount(0);
  await a.waitForTimeout(2000); await expect(a.locator('.nx-call-who[data-connected][data-speaking]')).toHaveCount(0);
  await a.getByTestId('call-report').click(); await a.getByRole('menuitem', { name: 'Report Vic' }).click();
  await a.getByRole('dialog').getByRole('textbox').fill('test report'); await a.getByRole('button', { name: 'Send report' }).click();
  await expect(a.getByText('Report sent to staff')).toBeVisible();
  await b.getByTestId('call-leave').click();
  await expect(b.getByTestId('call-bar')).toHaveCount(0);
  await expect(a.getByTestId('call-bar')).toContainText('Waiting for others');
  await expect(b.getByTestId('call-join')).toBeVisible();
  await a.getByTestId('call-leave').click(); await expect(b.getByTestId('call-start')).toBeVisible();
  await b.evaluate(async (id) => { await fetch(`/api/blocks/${id}`, { method: 'POST' }) }, await a.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.id));
  await a.getByTestId('call-start').click();
  await expect(a.getByText('You cannot call this person')).toBeVisible(); await expect(b.getByTestId('call-ring')).toHaveCount(0);
  // Big groups can call too (the button used to vanish at 11 people).
  const ids: number[] = [];
  for (let i = 0; i < 11; i++) {
    const c = await browser.newContext(); const r = await c.request.post('/api/auth/register', { data: { username: usernameFor('vg', uniq()), displayName: `Guest ${i}`, password: PASSWORD } });
    ids.push((await r.json()).user.id); await c.close();
  }
  await a.evaluate(async (memberIds) => { await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'group', name: 'Big crew', memberIds }) }) }, ids);
  await a.locator('.nx-convs').getByText('Big crew').first().click();
  await expect(a.getByTestId('chat-header')).toContainText('12 members');
  await a.getByTestId('call-start').click(); await expect(a.getByTestId('call-bar')).toContainText('Waiting for others');
  expect(errors).toEqual([]);
});
