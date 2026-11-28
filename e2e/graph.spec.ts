import { test, expect } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, BASE_URL, PASSWORD, login, uniq, usernameFor } from './helpers';

// Admin → Social graph: the owner (the first account, see global-setup) opens the page, a person renders as a node,
// and clicking it opens the details panel.
test('owner opens the social graph and a node opens the details panel', async ({ page, request }) => {
  const s = uniq();
  // A second person with a DM and a reply to the owner, so the owner has links in the 30-day window.
  const friend = await request.post(`${BASE_URL}/api/auth/register`, {
    data: { username: usernameFor('graph', s), password: PASSWORD, displayName: `Graph friend ${s}` },
  });
  expect(friend.ok()).toBeTruthy();
  const friendId = (await friend.json()).user.id as number;

  await login(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page.getByTestId('settings-button')).toBeVisible();
  const dm = await page.request.post('/api/conversations', { data: { type: 'dm', userId: friendId } });
  expect(dm.ok()).toBeTruthy();
  const convId = (await dm.json()).conversation.id as number;
  expect((await page.request.post(`/api/conversations/${convId}/messages`, { data: { body: 'hello for the graph' } })).ok()).toBeTruthy();

  await page.getByTestId('admin-button').click();
  await page.getByTestId('admin-tab-graph').click();
  await expect(page.getByTestId('admin-graph')).toBeVisible();
  // The graph is cached for 10 minutes; refresh so the DM made above is included (a 429 just keeps the cached one).
  await page.getByTestId('graph-refresh').click();
  const node = page.locator(`[data-testid="graph-node"][data-id="${friendId}"]`);
  await expect(node).toBeVisible();
  await node.locator('circle.sg-dot').click();
  const panel = page.getByTestId('graph-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(`Graph friend ${s}`);
  await expect(panel).toContainText('Hub score');
  await expect(panel).toContainText('Bridge score');
  await expect(panel.getByTestId('graph-open-profile')).toBeVisible();
});
