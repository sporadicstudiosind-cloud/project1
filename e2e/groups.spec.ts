import { test, expect, type Page } from '@playwright/test';
import { login, uniq, usernameFor, ADMIN_USERNAME, ADMIN_PASSWORD, PASSWORD } from './helpers';

// Group link: start an empty group -> share -> a new person signs up straight into it -> goals -> removed people stay out.
const next = { cookies: [], origins: [] };
const shot = (pg: Page, n: string) => (process.env.SHOTS ? pg.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : Promise.resolve(undefined));
const call = (pg: Page, method: string, path: string, data?: unknown) => pg.evaluate(async ([m, p, d]) => {
  const res = await fetch(`/api${p}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, ...(d ? { body: JSON.stringify(d) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [method, path, data] as const);

test('group link, joining, goals and removal', async ({ browser }) => {
  test.setTimeout(100_000);
  const errors: string[] = [];
  const open = async (w: number, h: number) => { const p = await (await browser.newContext({ viewport: { width: w, height: h }, storageState: next })).newPage(); p.on('pageerror', (e) => errors.push(String(e))); return p; };
  const a = await open(1280, 800);
  await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(a.locator('.nx-convs')).toBeVisible(); // signed in: before this the server would refuse the request below
  const groupName = `Lunch ${uniq()}`;
  const conv = (await call(a, 'POST', '/conversations', { type: 'group', name: groupName, memberIds: [] })).body.conversation;
  await a.locator('.nx-convs').getByText(groupName).click();
  await a.getByTestId('group-invite').click();
  await expect(a.getByTestId('group-invite')).toHaveText('Copy group link'); await shot(a, 'group-empty');
  const crew = (await call(a, 'GET', `/conversations/${conv.id}/crew`)).body;
  const link = `/?g=${crew.code}&i=${crew.ref}`;

  const people: Page[] = [];
  for (const [i, w] of [390, 1000].entries()) {
    const p = await open(w, 844); people.push(p);
    await p.goto(link);
    await expect(p.getByTestId('auth-group')).toContainText(groupName); expect(p.url()).not.toContain('g=');
    if (i === 0) { await p.waitForTimeout(500); await shot(p, 'group-signup'); }
    await p.getByTestId('auth-displayname').fill(`Pal ${i}`); await p.getByTestId('auth-next').click();
    await p.getByTestId('auth-username').fill(usernameFor(`pal${i}`, uniq())); await p.getByTestId('auth-next').click();
    await p.getByTestId('auth-password').fill(PASSWORD); await p.getByTestId('auth-next').click();
    await p.getByTestId('auth-submit').click();
    await expect(p.getByText(`Pal ${i} joined with the group link`).last()).toBeVisible(); // lands in the group
  }
  await expect(a.getByText('Pal 1 joined with the group link').last()).toBeVisible();
  for (const p of [a, ...people]) for (let i = 0; i < 3; i++) { await p.getByTestId('message-input').fill(`hey ${i}`); await p.getByTestId('message-send').click(); await p.waitForTimeout(350); }
  // Mark as unread: leaves the chat and the badge comes back, for this person only.
  await a.getByTestId('chat-menu').click(); await a.getByTestId('conv-mark-unread').click(); await expect(a.getByTestId('home-feed')).toBeVisible();
  expect((await call(a, 'GET', `/conversations/${conv.id}`)).body.conversation.unreadCount).toBe(1);
  await a.locator('.nx-convs').getByText(groupName).click(); await expect(a.getByTestId('message-input')).toBeVisible();

  await a.getByTestId('chat-header-title').click();
  await expect(a.getByTestId('group-goals').locator('[data-done]')).toHaveCount(1); await a.waitForTimeout(500); await shot(a, 'group-info');
  await expect(people[1].getByText('Everyone in the group unlocked the Inner Circle title').last()).toBeVisible();
  const items = (await call(people[0], 'GET', '/referrals')).body.items as { id: string; owned: boolean }[];
  expect(items.find((i) => i.id === 'crew')!.owned).toBe(true);
  expect((await call(people[0], 'POST', '/referrals/item', { kind: 'title', id: 'crew' })).status).toBe(200);
  expect((await call(people[0], 'POST', '/referrals/item', { kind: 'title', id: 'party', buy: true })).status).toBe(403);
  expect((await call(people[0], 'POST', `/conversations/${conv.id}/invite`, { action: 'off' })).status).toBe(403);

  // Someone removed cannot come back with the link; adding them by hand lets them in again.
  const kicked = (await call(people[0], 'GET', '/auth/me')).body.user.id as number;
  expect((await call(a, 'DELETE', `/conversations/${conv.id}/members/${kicked}`)).status).toBe(204);
  expect((await call(people[0], 'POST', `/group-invites/${crew.code}`)).status).toBe(403);
  expect((await call(people[1], 'POST', `/conversations/${conv.id}/members`, { userIds: [kicked] })).status).toBe(403); // a member cannot undo an admin's removal
  expect((await call(a, 'POST', `/conversations/${conv.id}/members`, { userIds: [kicked] })).status).toBe(200);
  // The same in the UI: top bar button -> search -> tap.
  expect((await call(a, 'DELETE', `/conversations/${conv.id}/members/${kicked}`)).status).toBe(204);
  await a.keyboard.press('Escape'); await a.getByTestId('add-people').click();
  await expect(a.getByTestId('crew-add-search')).toBeFocused();
  await a.getByTestId('crew-add-search').fill((await call(people[0], 'GET', '/auth/me')).body.user.username);
  await a.locator('.nx-crew-add').getByText('Pal 0').first().click();
  await expect(a.getByText('Pal 0 is in the group')).toBeVisible(); await shot(a, 'group-add');
  await people[0].reload(); await people[0].waitForTimeout(1200);
  await people[0].evaluate((n) => [...document.querySelectorAll<HTMLElement>('.nx-convs button')].find((x) => x.textContent?.includes(n))?.click(), groupName);
  // Phones: in the menu, so the group name keeps its room. Plain members can add too.
  await people[0].getByTestId('chat-menu').click(); await people[0].getByTestId('conv-add-people').click();
  await expect(people[0].getByTestId('crew-add-search')).toBeFocused(); await people[0].waitForTimeout(400); await shot(people[0], 'group-phone');
  await people[0].keyboard.press('Escape');
  // An existing account is asked first, and leaving by choice does not ban.
  const other = (await call(people[1], 'GET', '/auth/me')).body.user.id as number;
  expect((await call(people[1], 'DELETE', `/conversations/${conv.id}/members/${other}`)).status).toBe(204);
  expect((await call(people[0], 'POST', `/conversations/${conv.id}/members`, { userIds: [other] })).status).toBe(200); // left by choice: a member may add them
  expect((await call(people[1], 'DELETE', `/conversations/${conv.id}/members/${other}`)).status).toBe(204);
  await people[1].goto(link);
  await expect(people[1].getByText(`Join ${groupName}?`)).toBeVisible(); await shot(people[1], 'group-ask');
  await people[1].getByRole('button', { name: 'Join group' }).click();
  await expect(people[1].getByText('Pal 1 joined with the group link').last()).toBeVisible();
  // Site owner: any group, even one they are not in, through the admin console. Nobody else can.
  const priv = (await call(people[0], 'POST', '/conversations', { type: 'group', name: `Private ${uniq()}`, memberIds: [] })).body.conversation.id;
  expect((await call(people[0], 'POST', `/admin/conversations/${priv}/members`, { username: ADMIN_USERNAME })).status).toBe(403);
  expect((await call(a, 'POST', `/admin/conversations/${priv}/members`, { username: ADMIN_USERNAME })).status).toBe(201);
  expect((await call(a, 'POST', `/admin/conversations/${priv}/members`, { username: ADMIN_USERNAME })).status).toBe(409);
  await expect.poll(async () => JSON.stringify((await call(people[0], 'GET', `/conversations/${priv}/messages`)).body)).toContain('was added by the site owner');
  // As a plain member the site owner can still bring back someone the group's admin removed.
  expect((await call(a, 'POST', `/conversations/${priv}/members`, { userIds: [other] })).status).toBe(200);
  expect((await call(people[0], 'DELETE', `/conversations/${priv}/members/${other}`)).status).toBe(204);
  expect((await call(a, 'POST', `/conversations/${priv}/members`, { userIds: [other] })).status).toBe(200);
  // The site owner can also run the link in a group where they are only a member.
  expect((await call(a, 'GET', `/conversations/${priv}/crew`)).body.canManage).toBe(true);
  expect((await call(a, 'POST', `/conversations/${priv}/invite`, { action: 'on' })).status).toBe(200);
  // The same button in the admin console.
  const priv2 = `Hidden ${uniq()}`;
  await call(people[0], 'POST', '/conversations', { type: 'group', name: priv2, memberIds: [] });
  await a.keyboard.press('Escape');
  await a.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:open-admin', { detail: {} })));
  await a.getByTestId('admin-quick-search').fill('All conversations'); await a.getByTestId('admin-quick-search').press('Enter');
  await a.getByTestId('admin-conversation-search').fill(priv2);
  await a.getByTestId('admin-conversation-row').filter({ hasText: priv2 }).first().click();
  await a.getByTestId('admin-conversation-tab-members').click();
  await a.getByTestId('admin-add-member').click(); await a.getByTestId('admin-add-member-input').fill(ADMIN_USERNAME); await a.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(a.getByTestId('admin-conversation-member-row')).toHaveCount(2); await shot(a, 'admin-add');
  // Off means off.
  expect((await call(a, 'POST', `/conversations/${conv.id}/invite`, { action: 'off' })).status).toBe(200);
  expect((await call(a, 'GET', `/group-invites/${crew.code}`)).body.group).toBeNull();
  expect(errors).toEqual([]);
});
