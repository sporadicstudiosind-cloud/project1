import { test, expect, type Browser, type Page } from '@playwright/test';
import { devices } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// Replies in the 1.5 look: the quote on its author's side with a line to the reply, and the blurred view of one message's replies.
const next = { cookies: [], origins: [] };
const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);
const shot = (p: Page, n: string) => (process.env.SHOTS ? p.waitForTimeout(500).then(() => p.screenshot({ path: `${process.env.SHOTS}/${n}.png` })) : undefined);

async function setup(browser: Browser, ctxOpts: object) {
  const a = await (await browser.newContext({ ...ctxOpts, storageState: next })).newPage();
  const errors: string[] = []; a.on('pageerror', (e) => errors.push(String(e)));
  await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(a.getByTestId('settings-button').or(a.getByTestId('home-feed')).or(a.getByTestId('tab-chats')).first()).toBeVisible();
  const s = uniq(); const people: Page[] = []; const ids: number[] = [];
  for (const n of ['June', 'Kai']) {
    const p = await (await browser.newContext({ storageState: next })).newPage(); await p.goto('/');
    ids.push((await call(p, 'POST', '/auth/register', { username: usernameFor(n.toLowerCase(), s), displayName: n, password: PASSWORD })).body.user.id);
    people.push(p);
  }
  const name = `Lunch ${s}`;
  const conv = (await call(a, 'POST', '/conversations', { type: 'group', name, memberIds: ids })).body.conversation;
  const say = async (p: Page, body: string, replyToId?: number): Promise<number> => {
    const r = await call(p, 'POST', `/conversations/${conv.id}/messages`, { body, ...(replyToId ? { replyToId } : {}) });
    expect(r.status).toBe(201); return r.body.message.id;
  };
  const [june, kai] = people;
  const plan = await say(june, 'who is bringing the speaker on friday?');
  const mine = await say(a, 'I can do snacks and drinks for everyone');
  await say(kai, 'nice one');
  await say(a, 'I have a speaker, it is loud', plan);      // mine -> June's, across
  await say(june, 'perfect', plan);                         // same thread right after: line only
  await say(kai, 'get the good crisps please', mine);       // theirs -> mine, across
  await say(kai, 'and lemonade');
  await say(june, 'is the park even open that late?', plan); // theirs -> theirs, straight down
  return { a, june, kai, conv, plan, mine, say, name, errors };
}

for (const [device, opts] of [['desktop', { viewport: { width: 1360, height: 850 } }], ['phone', { ...devices['iPhone 14 Pro'] }]] as const) {
  test(`replies look and work like iMessage: ${device}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const phone = device === 'phone';
    const { a, june, kai, plan, mine, say, name, errors } = await setup(browser, opts);
    await a.reload();
    if (phone) await a.getByTestId('tab-chats').click();
    await a.locator('.nx-convs').getByText(name).click();
    const list = a.getByTestId('message-list');
    const row = (text: string) => list.getByTestId('message-item').filter({ has: a.getByTestId('message-body').getByText(text, { exact: true }) });
    await expect(row('is the park even open that late?')).toBeVisible();
    await shot(a, `replies-${device}-chat`);

    // The quote sits on its author's side: June's on the left of my reply, mine on the right of Kai's.
    const side = async (text: string) => {
      await a.waitForTimeout(400); const q = (await row(text).getByTestId('reply-quote').boundingBox())!, b = (await row(text).locator('.ds-bubble').boundingBox())!, l = (await list.locator('.nx-list-inner').boundingBox())!;
      expect(q.x).toBeGreaterThanOrEqual(l.x); expect(q.x + q.width).toBeLessThanOrEqual(l.x + l.width);
      expect(q.y + q.height).toBeLessThanOrEqual(b.y + 1);
      return l.x + l.width - q.x - q.width < 24 ? 'right' : q.x - l.x < 90 ? 'left' : 'middle';
    };
    expect(await side('I have a speaker, it is loud')).toBe('left');
    expect(await side('get the good crisps please')).toBe('right');
    expect(await side('is the park even open that late?')).toBe('left');
    await expect(row('perfect').getByTestId('reply-quote')).toHaveCount(1); // first unread: the quote is shown again

    // Tapping the quote opens that message's replies over the chat.
    await row('I have a speaker, it is loud').getByTestId('reply-quote').click();
    const view = a.getByTestId('replies-sheet');
    await expect(view.getByTestId('replies-parent')).toContainText('who is bringing the speaker');
    await expect(view.getByTestId('replies-count')).toHaveText('3 Replies');
    await expect(view.getByTestId('replies-item')).toHaveCount(3);
    await shot(a, `replies-${device}-open`);
    // The chat's own message box answers it, and the view stays.
    await a.getByTestId('message-input').fill('ends at ten I think'); await a.getByTestId('message-send').click();
    await expect(view.getByTestId('replies-count')).toHaveText('4 Replies');
    await expect(view.getByTestId('replies-item').last()).toContainText('ends at ten I think');
    await say(kai, 'ten is fine', plan); // someone else's arrives live
    await expect(view.getByTestId('replies-count')).toHaveText('5 Replies');
    await view.click({ position: { x: 6, y: 300 } }); // outside the bubbles
    await expect(view).toHaveCount(0);
    await expect(row('ten is fine').locator('.nx-trail--line')).toHaveCount(1); // same original as the one above: just the line
    await expect(row('ten is fine').getByTestId('reply-quote')).toHaveCount(0);
    expect((await row('ten is fine').locator('.nx-trail-line').boundingBox())!.height).toBeGreaterThan(24); // and it shows

    // Reply to one message: the same view, and sending goes straight back to the chat.
    if (phone) {
      await row('nice one').locator('.ds-bubble').dispatchEvent('contextmenu', { bubbles: true, cancelable: true });
      await a.getByTestId('msg-action-reply').click();
    } else { await row('nice one').hover(); await row('nice one').getByTestId('message-reply').click(); }
    await expect(view.getByTestId('replies-parent')).toContainText('nice one');
    await expect(a.getByTestId('message-input')).toBeFocused();
    await shot(a, `replies-${device}-compose`);
    await a.getByTestId('message-input').fill('thank you!'); await a.getByTestId('message-send').click();
    await expect(view).toHaveCount(0);
    await expect(row('thank you!').getByTestId('reply-quote')).toHaveText('nice one');
    expect((await call(june, 'GET', `/conversations/${(await call(june, 'GET', '/conversations')).body.conversations.find((c: { name: string }) => c.name === name).id}/messages`)).body.messages.at(-1).replyTo.body).toBe('nice one');

    // Escape (or Back on a phone) closes it; nothing is left answering the message.
    await row('I can do snacks and drinks for everyone').getByTestId('message-replies').click();
    await expect(view.getByTestId('replies-count')).toHaveText('1 Reply');
    if (phone) await a.goBack(); else await a.keyboard.press('Escape');
    await expect(view).toHaveCount(0);
    await expect(a.getByTestId('chat-root')).toBeVisible();
    await a.getByTestId('message-input').fill('plain one'); await a.getByTestId('message-send').click();
    await expect(row('plain one').locator('.nx-trail')).toHaveCount(0);
    await shot(a, `replies-${device}-after`);
    expect(mine).toBeGreaterThan(0); expect(errors).toEqual([]);
  });
}

// The app shell must stay small: rare screens are separate downloads, and the main stylesheet has two versions.
test('admin and the classic look are only downloaded when opened', async ({ browser }) => {
  const p = await (await browser.newContext({ storageState: next, serviceWorkers: 'block' })).newPage();
  const got: string[] = []; p.on('request', (r) => { if (r.url().includes('/assets/')) got.push(r.url().split('/').pop()!); });
  await login(p, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(p.getByTestId('settings-button').first()).toBeVisible();
  await p.waitForTimeout(6000); // past the quiet fetch of the common dialogs
  expect(got.filter((f) => /^(AdminApp|ClassicApp|AuthPage)-/.test(f))).toEqual([]);
  expect(got.filter((f) => /^main-.*css$/.test(f))).toHaveLength(1);
  expect(got.filter((f) => /^index-.*css$/.test(f))).toEqual([]);
  const order = () => p.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].filter((l) => !l.disabled).map((l) => l.href.split('/').pop()!.replace(/-.*/, '')));
  const before = await order();
  expect(before[0]).toBe('main');
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:open-admin', { detail: {} })));
  await expect.poll(async () => (await order()).slice(0, 1)).toEqual(['index']); // the complete one, in the same place
  await expect.poll(order).toContain('AdminApp');
});
