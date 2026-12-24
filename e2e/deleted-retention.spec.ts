import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, login, messageItem, register, sendMessage, uniq, usernameFor } from './helpers';

// ---- deleted retention ---- A deleted message is gone for members, but staff with view_deleted_messages get a "View"
// button on its placeholder that shows the kept content inline, marked as deleted, with who deleted it. Checked while
// spectating the DM (the admin is not a member) and in the admin transcript.

test('staff can view a deleted message from its placeholder; members cannot', async ({ browser }) => {
  const s = uniq();
  const userCtx = await browser.newContext();
  const user = await userCtx.newPage();
  const ann = usernameFor('dann', s);
  const ben = usernameFor('dben', s);
  await register(user, { username: ben, displayName: `Ben ${s}` });
  await user.context().clearCookies();
  await register(user, { username: ann, displayName: `Ann ${s}` });
  await user.getByTestId('new-menu').click();
  await user.getByTestId('new-dm-button').click();
  await user.getByTestId('user-search-input').fill(ben);
  await user.getByTestId('user-search-result').first().click();
  const text = `regrettable words ${s}`;
  await sendMessage(user, text);

  const item = messageItem(user, text);
  const messageId = await item.getAttribute('data-message-id');
  expect(messageId).toBeTruthy();
  await item.hover();
  await item.getByTestId('message-delete').click();
  await user.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  const gone = user.locator(`[data-testid="message-item"][data-message-id="${messageId}"]`);
  await expect(gone).toContainText(/deleted/i);
  // A plain member (even the author) gets no View button and never sees the text again.
  await expect(gone.getByTestId('deleted-content-view')).toHaveCount(0);
  await expect(gone).not.toContainText(text);

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await login(admin, ADMIN_USERNAME, ADMIN_PASSWORD);
  await admin.getByTestId('admin-button').click();
  await admin.getByTestId('admin-tab-conversations').click();
  if (!(await admin.getByTestId('admin-conversation-member').isVisible())) await admin.getByTestId('admin-conversation-more').click();
  await admin.getByTestId('admin-conversation-member').fill(ann);
  const row = admin.getByTestId('admin-conversation-row').filter({ hasText: `Ann ${s}` });
  await expect(row).toHaveCount(1);
  await row.click();

  // Admin transcript: the deleted card has the View button too.
  await admin.getByTestId('admin-conversation-tab-transcript').click();
  const card = admin.locator(`[data-testid="admin-transcript-message"][data-message-id="${messageId}"]`);
  await expect(card).toContainText('Message deleted');
  await card.getByTestId('deleted-content-view').click();
  await expect(card.getByTestId('deleted-content')).toContainText('Deleted by the author');
  await expect(card.getByTestId('deleted-content-body')).toHaveText(text);

  // Spectating: the chat placeholder shows View; clicking it reveals the content inline.
  await admin.getByTestId('admin-conversation-spectate').click();
  await expect(admin.getByTestId('spectate-banner')).toBeVisible();
  const placeholder = admin.locator(`[data-testid="message-item"][data-message-id="${messageId}"]`);
  await expect(placeholder).toContainText('Message deleted');
  await expect(placeholder).not.toContainText(text);
  await placeholder.getByTestId('deleted-content-view').click();
  const panel = placeholder.getByTestId('deleted-content');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Deleted');
  await expect(panel).toContainText('Deleted by the author');
  await expect(placeholder.getByTestId('deleted-content-body')).toHaveText(text);
  await panel.getByTestId('deleted-content-hide').click();
  await expect(placeholder.getByTestId('deleted-content')).toHaveCount(0);

  await userCtx.close();
  await adminCtx.close();
});
