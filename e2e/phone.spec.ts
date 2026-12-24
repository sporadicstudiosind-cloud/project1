import { test, expect, devices, type Page } from '@playwright/test';
import { usernameFor, uniq, PASSWORD } from './helpers';

/* Phones: tabs, the Back button in every situation, press and hold, and the keyboard. */
const SHOTS = process.env.SHOTS;
const shot = async (p: Page, n: string) => { if (SHOTS) { await p.waitForTimeout(350); await p.screenshot({ path: `${SHOTS}/${n}.png` }); } };

const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);
const join = async (p: Page, username: string, displayName: string) => {
  expect((await p.context().request.post('/api/auth/register', { data: { username, displayName, password: PASSWORD } })).ok()).toBeTruthy();
  await p.goto('/');
};

test('phone: tabs, back, menus and keyboard', async ({ browser }) => {
  test.setTimeout(120_000);
  const none = { storageState: { cookies: [], origins: [] } };
  const other = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, ...none })).newPage();
  const n1 = usernameFor('pha', uniq()); const n2 = usernameFor('phb', uniq());
  await join(other, n1, 'Robin');
  const pg = await (await browser.newContext({ ...devices['iPhone 13'], ...none })).newPage();
  const errors: string[] = []; pg.on('pageerror', (e) => errors.push(e.message));
  await join(pg, n2, 'Sam');
  await pg.evaluate(() => localStorage.setItem('sc-next', '1'));
  const me = (await call(pg, 'GET', '/auth/me')).body.user.id;
  const dm = (await call(other, 'POST', '/conversations', { type: 'dm', userId: me })).body.conversation.id;
  const grp = (await call(other, 'POST', '/conversations', { type: 'group', name: 'Trip', memberIds: [me] })).body.conversation.id;
  await call(other, 'POST', `/conversations/${dm}/messages`, { body: 'hi Sam' });
  await call(other, 'POST', `/conversations/${grp}/messages`, { body: 'who is in' });

  await pg.goto('/');
  const row = (id: number) => pg.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
  const list = () => expect(pg.getByTestId('tab-chats')).toHaveAttribute('aria-current', 'page');
  const chat = async (name: string) => { await expect(pg.getByTestId('chat-header')).toContainText(name); await expect(pg.getByTestId('tab-chats')).toHaveCount(0); };
  await list(); await expect(row(dm)).toBeVisible();
  await expect(pg.getByTestId('tab-chats')).toHaveAttribute('aria-label', /unread/); await shot(pg, 'p-chats');

  // The phone's own Back returns to the list; the other unread chat is counted on the back arrow.
  await row(dm).click(); await chat('Robin');
  await expect(pg.getByTestId('nav-back')).toHaveAttribute('aria-label', 'Back, 1 unread chats'); await shot(pg, 'p-chat');
  await pg.goBack(); await list();

  // After leaving with the arrow, Back never reopens the chat that was just closed.
  await row(dm).click(); await chat('Robin');
  await pg.getByTestId('nav-back').click(); await list();
  await expect.poll(() => pg.evaluate(() => location.hash)).toBe('');
  await row(grp).click(); await chat('Trip');

  // Back closes the top thing only: page, then menu, then the chat.
  await pg.getByTestId('chat-header-title').click(); await expect(pg.getByTestId('side-panel')).toBeVisible(); await shot(pg, 'p-info');
  await pg.goBack(); await expect(pg.getByTestId('side-panel')).toHaveCount(0); await chat('Trip');
  await pg.getByTestId('chat-menu').click(); await expect(pg.getByTestId('conv-pin')).toBeVisible(); await shot(pg, 'p-menu');
  await pg.goBack(); await expect(pg.getByTestId('conv-pin')).toHaveCount(0); await chat('Trip');
  // Closing in the app, then Back: the leftover entry is gone, so one press leaves the chat.
  await pg.getByTestId('chat-header-title').click(); await pg.getByRole('button', { name: 'Close', exact: true }).click(); await expect(pg.getByTestId('side-panel')).toHaveCount(0);
  await pg.waitForTimeout(300); await pg.goBack(); await list();

  // Leaving and opening another chat at once must not mix them up.
  await row(dm).click(); await chat('Robin');
  await pg.evaluate((id) => { (document.querySelector('[data-testid="nav-back"]') as HTMLElement).click(); setTimeout(() => (document.querySelector(`[data-conversation-id="${id}"] .nx-row-main`) as HTMLElement).click(), 0); }, grp);
  await chat('Trip'); await pg.waitForTimeout(700); await chat('Trip');
  await pg.reload(); await chat('Trip'); // a reload stays where you were
  await pg.getByTestId('nav-back').click(); await list(); await pg.waitForTimeout(300); await list();

  // Press and hold a chat: its menu, not the chat. Tapping beside the menu only closes it.
  await row(dm).locator('.nx-row-main').evaluate((el) => {
    const r = el.getBoundingClientRect(); const t = new Touch({ identifier: 1, target: el, clientX: r.x + 80, clientY: r.y + 20 });
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
    setTimeout(() => el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [t] })), 600);
  });
  await expect(pg.getByTestId('conv-pin')).toBeVisible(); await pg.waitForTimeout(500); await list(); await shot(pg, 'p-hold');
  await pg.locator('.nx-menu-scrim').click({ position: { x: 200, y: 60 } }); await expect(pg.getByTestId('conv-pin')).toHaveCount(0); await list();

  // Every tab works, and a setting opens as a page that Back closes.
  await pg.getByTestId('tab-home').click(); await expect(pg.getByTestId('home-feed')).toBeVisible(); await shot(pg, 'p-home');
  await pg.getByTestId('tab-alerts').click(); await expect(pg.getByTestId('notification-center')).toBeVisible(); await shot(pg, 'p-alerts');
  await pg.getByTestId('tab-you').click(); await shot(pg, 'p-you');
  await pg.getByTestId('status-picker').click(); await pg.getByTestId('status-away').click(); await expect(pg.getByTestId('status-picker')).toContainText('Away');
  await pg.waitForTimeout(200);
  await pg.getByTestId('you-appearance').click(); await expect(pg.getByRole('dialog', { name: 'Appearance' })).toBeVisible(); await shot(pg, 'p-appearance');
  await pg.goBack(); await expect(pg.getByRole('dialog')).toHaveCount(0); await expect(pg.getByTestId('you-page')).toBeVisible();

  // Tap targets on the main screens are big enough for a thumb.
  for (const t of ['you', 'home', 'chats']) {
    await pg.getByTestId(`tab-${t}`).click(); await pg.waitForTimeout(250);
    const small = await pg.evaluate(() => [...document.querySelectorAll<HTMLElement>('.nx-tabs button, .nx-page button, .nx-main button, .nx-nav button')]
      .filter((b) => b.checkVisibility({ visibilityProperty: true }) && b.offsetHeight > 0 && b.offsetHeight < 36).map((b) => `${b.dataset.testid ?? b.textContent} ${b.offsetHeight}px`));
    expect(small, t).toEqual([]);
  }

  // Keyboard up (as iOS does it: the page keeps its size, only the visible part shrinks): name and composer both stay on screen.
  await row(dm).click(); await chat('Robin'); await pg.getByTestId('message-input').click(); await pg.waitForTimeout(400);
  await pg.evaluate(() => {
    const vv = window.visualViewport!; const h = window.innerHeight;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => h - 300 }); Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 40 });
    vv.dispatchEvent(new Event('resize'));
  });
  await pg.waitForTimeout(200); await shot(pg, 'p-keyboard');
  const fit = await pg.evaluate(() => {
    const top = document.querySelector('[data-testid="chat-header"]')!.getBoundingClientRect(); const c = document.querySelector('.nx-composer')!.getBoundingClientRect();
    return { top: top.top, bottom: c.bottom, seen: [40, 40 + window.visualViewport!.height] };
  });
  expect(fit.top).toBeGreaterThanOrEqual(fit.seen[0]); expect(fit.bottom).toBeLessThanOrEqual(fit.seen[1]);
  await pg.getByTestId('message-input').blur(); await pg.evaluate(() => window.visualViewport!.dispatchEvent(new Event('resize')));
  expect(await pg.evaluate(() => 'keyboard' in document.documentElement.dataset)).toBe(false);
  expect(errors).toEqual([]);
});
