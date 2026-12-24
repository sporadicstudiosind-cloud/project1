import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, login, messageItem, register, sendMessage, uniq, usernameFor } from './helpers';

// Live spectating: staff open a DM they are not in from Admin → Conversations, watch it read-only in the normal chat
// view (banner, no composer, not in the sidebar), see new messages arrive live, and exit.

test('admin spectates a DM live, read-only, and exits', async ({ browser }) => {
  const s = uniq();
  const userCtx = await browser.newContext();
  const user = await userCtx.newPage();
  const ann = usernameFor('sann', s);
  const ben = usernameFor('sben', s);
  await register(user, { username: ben, displayName: `Ben ${s}` });
  await user.context().clearCookies();
  await register(user, { username: ann, displayName: `Ann ${s}` });
  await user.getByTestId('new-menu').click();
  await user.getByTestId('new-dm-button').click();
  await user.getByTestId('user-search-input').fill(ben);
  await user.getByTestId('user-search-result').first().click();
  await sendMessage(user, `before spectate ${s}`);

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await login(admin, ADMIN_USERNAME, ADMIN_PASSWORD);
  await admin.getByTestId('admin-button').click();
  await admin.getByTestId('admin-tab-conversations').click();
  if (!(await admin.getByTestId('admin-conversation-member').isVisible())) await admin.getByTestId('admin-conversation-more').click();
  await admin.getByTestId('admin-conversation-member').fill(ann);
  const row = admin.getByTestId('admin-conversation-row').filter({ hasText: `Ann ${s}` });
  await expect(row).toHaveCount(1);
  // The list row offers the action too; open the detail and use its button.
  await expect(admin.locator('tr', { has: row }).getByTestId('admin-conversation-row-spectate')).toBeVisible();
  await row.click();
  await admin.getByTestId('admin-conversation-spectate').click();

  // The normal chat view, read-only.
  const banner = admin.getByTestId('spectate-banner');
  await expect(banner).toContainText("Spectating — read-only. Members can't see you.");
  await expect(messageItem(admin, `before spectate ${s}`)).toBeVisible();
  await expect(admin.getByTestId('spectate-readonly')).toBeVisible();
  await expect(admin.getByTestId('message-input')).toHaveCount(0);
  await expect(admin.getByTestId('mute-toggle')).toHaveCount(0);
  await messageItem(admin, `before spectate ${s}`).hover();
  await expect(admin.getByTestId('message-react')).toHaveCount(0);
  await expect(admin.getByTestId('message-reply')).toHaveCount(0);
  // Not added to the spectator's own conversation list.
  await expect(admin.getByTestId('conversation-item').filter({ hasText: `Ann ${s}` })).toHaveCount(0);
  await expect(admin.getByTestId('conversation-item').filter({ hasText: `Ben ${s}` })).toHaveCount(0);

  // Live: a new message from the member appears without reloading.
  await sendMessage(user, `while watching ${s}`);
  await expect(messageItem(admin, `while watching ${s}`)).toBeVisible();

  await admin.getByTestId('spectate-exit').click();
  await expect(banner).toHaveCount(0);
  await expect(admin.getByTestId('conversation-item').filter({ hasText: `Ann ${s}` })).toHaveCount(0);

  await userCtx.close();
  await adminCtx.close();
});
