import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, login, register, sendMessage, uniq, usernameFor } from './helpers';

// Admin → Conversations: member filter, the tabbed detail view, transcript filter chips and "Show in context".

test('admin filters conversations by member and reads a hidden message in context', async ({ browser }) => {
  const s = uniq();
  const userCtx = await browser.newContext();
  const user = await userCtx.newPage();
  const ann = usernameFor('ann', s);
  const ben = usernameFor('ben', s);
  await register(user, { username: ben, displayName: `Ben ${s}` });
  await user.context().clearCookies();
  await register(user, { username: ann, displayName: `Ann ${s}` });
  await user.getByTestId('new-menu').click();
  await user.getByTestId('new-dm-button').click();
  await user.getByTestId('user-search-input').fill(ben);
  await user.getByTestId('user-search-result').first().click();
  await sendMessage(user, `first note ${s}`);
  await sendMessage(user, `second note ${s}`);

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await login(admin, ADMIN_USERNAME, ADMIN_PASSWORD);
  await admin.getByTestId('admin-button').click();
  await admin.getByTestId('admin-tab-conversations').click();
  if (!(await admin.getByTestId('admin-conversation-member').isVisible())) await admin.getByTestId('admin-conversation-more').click();
  await admin.getByTestId('admin-conversation-member').fill(ann);
  const row = admin.getByTestId('admin-conversation-row').filter({ hasText: `Ann ${s}` });
  await expect(row).toHaveCount(1);
  await expect(admin.getByTestId('admin-conversation-row')).toHaveCount(3); // the DM plus #general and the suggestion box
  await row.click();
  await expect(admin.getByTestId('admin-conversation-overview')).toBeVisible();

  await admin.getByTestId('admin-conversation-tab-transcript').click();
  const msg = admin.getByTestId('admin-transcript-message').filter({ hasText: `first note ${s}` });
  await msg.getByTestId('admin-msg-hide').click();
  await admin.getByRole('dialog', { name: 'Hide this message?' }).getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(msg.getByTestId('admin-msg-hidden-tag')).toBeVisible();

  await admin.getByTestId('admin-transcript-filter-hidden').click();
  await expect(admin.getByTestId('admin-transcript-message')).toHaveCount(1);
  await admin.getByTestId('admin-msg-context').click();
  await expect(admin.locator('.ux2-msg-focus')).toContainText(`first note ${s}`);
  await expect(admin.getByTestId('admin-transcript-message')).toHaveCount(2);

  await admin.getByTestId('admin-conversation-tab-settings').click();
  await expect(admin.getByTestId('admin-conversation-delete')).toBeDisabled();
  await admin.getByTestId('admin-conversation-delete-confirm').fill('delete');
  await expect(admin.getByTestId('admin-conversation-delete')).toBeEnabled();

  await userCtx.close();
  await adminCtx.close();
});
