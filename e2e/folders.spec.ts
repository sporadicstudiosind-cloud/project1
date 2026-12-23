import { test, expect } from '@playwright/test';
import { register, uniq, usernameFor, ADMIN_USERNAME } from './helpers';

// 1.5 sidebar: quick pin, categories (create, file a chat, fold), #general seen-by endpoint.
test('categories, quick pin, general seen-by', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pg = await ctx.newPage();
  await register(pg, { username: usernameFor('fld', uniq()), displayName: 'Folders' });
  await pg.evaluate(() => localStorage.setItem('sc-next', '1'));
  // a DM to file
  await pg.evaluate(async (admin) => {
    const u = await (await fetch(`/api/users/search?q=${admin}`, { credentials: 'include' })).json();
    const id = (u.users ?? u)[0].id;
    await fetch('/api/conversations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'dm', userId: id }) });
  }, ADMIN_USERNAME);
  await pg.goto('/'); await pg.waitForTimeout(1500);
  const row = pg.getByTestId('conversation-item').first();
  await row.hover(); await row.getByTestId('conv-quick-pin').click();
  await expect(row.getByTestId('conv-quick-pin')).toHaveAttribute('aria-pressed', 'true');
  await row.getByTestId('conv-quick-pin').click();
  await pg.getByTestId('more-menu').click(); await pg.getByTestId('folder-new').click();
  await pg.getByTestId('folder-name-input').fill('Friends'); await pg.keyboard.press('Enter');
  await expect(pg.getByTestId('folder')).toContainText('Friends');
  await pg.getByTestId('conversation-item').first().getByTestId('conv-menu').click();
  await pg.getByTestId('conv-move-folder').first().click();
  await expect(pg.getByTestId('folder').getByTestId('conversation-item')).toHaveCount(1);
  await pg.getByTestId('folder-toggle').click();
  await expect(pg.getByTestId('folder').getByTestId('conversation-item')).toHaveCount(0);
  await pg.reload(); await pg.waitForTimeout(1500);
  await expect(pg.getByTestId('folder-toggle')).toHaveAttribute('aria-expanded', 'false');
  const seen = await pg.evaluate(async () => {
    const list = await (await fetch('/api/conversations', { credentials: 'include' })).json();
    const g = (list.conversations ?? list).find((c: any) => c.globalKind === 'general');
    const r = await fetch(`/api/conversations/${g.id}/seen?messageId=1`, { credentials: 'include' });
    return { status: r.status, body: await r.json() };
  });
  expect(seen.status).toBe(200); expect(typeof seen.body.count).toBe('number');
  console.log('FOLDERS: ok', JSON.stringify({ seenCount: seen.body.count }));
  await ctx.close();
});
