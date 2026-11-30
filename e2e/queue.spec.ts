import { expect, test, type Page } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, login, register, uniq, usernameFor } from './helpers';

// Unified mod queue: group-by-author, keyboard triage (j/k/d with auto-advance) and a bulk action.
// Flags are created as user reports (no filter words involved): Bob reports three neutral messages from Alice.

async function api<T>(page: Page, method: 'get' | 'post', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data !== undefined ? { data } : undefined);
  expect(res.ok(), `${method} ${url} -> ${res.status()}`).toBeTruthy();
  return (await res.json()) as T;
}

test.describe('mod queue', () => {
  test.setTimeout(120_000);

  test('groups by author, keyboard triage and bulk dismiss', async ({ browser }) => {
    const s = uniq();
    const alice = await (await browser.newContext()).newPage();
    const bob = await (await browser.newContext()).newPage();
    const admin = await (await browser.newContext()).newPage();
    const aliceName = usernameFor('qalice', s);
    const bobName = usernameFor('qbob', s);
    await register(alice, { username: aliceName, displayName: `Qalice ${s}` });
    await register(bob, { username: bobName, displayName: `Qbob ${s}` });

    const bobMe = await api<{ user: { id: number } }>(bob, 'get', '/api/auth/me');
    const { conversation } = await api<{ conversation: { id: number } }>(alice, 'post', '/api/conversations', { type: 'dm', userId: bobMe.user.id });
    for (let i = 1; i <= 3; i += 1) {
      const { message } = await api<{ message: { id: number } }>(alice, 'post', `/api/conversations/${conversation.id}/messages`, { body: `queue placeholder ${i} ${s}` });
      await api(bob, 'post', `/api/conversations/${conversation.id}/messages/${message.id}/report`, { reason: `e2e report ${i}` });
    }

    await login(admin, ADMIN_USERNAME, ADMIN_PASSWORD);
    await admin.getByTestId('admin-button').click();
    await expect(admin.getByTestId('admin-console')).toBeVisible();
    // The queue is the first section for anyone with review_flags.
    await expect(admin.getByTestId('admin-tab-moderation')).toHaveAttribute('aria-selected', 'true');
    await expect(admin.getByTestId('admin-flag-keys')).toBeVisible();
    await admin.getByTestId('admin-queue-type-report').click();

    // Group by author: Alice's three reports are one item.
    const aliceItems = admin.getByTestId('admin-queue-item').filter({ hasText: `@${aliceName}` });
    await expect(aliceItems).toHaveCount(1, { timeout: 10_000 });
    await expect(aliceItems.first()).toHaveAttribute('data-count', '3');
    await expect(aliceItems.first().getByTestId('admin-queue-group-count')).toHaveText('3 flags');
    await expect(aliceItems.first().getByTestId('admin-flag-row')).toHaveCount(3);

    // One item per flag: newest first, so Alice's newest report is at the cursor.
    await admin.getByTestId('admin-queue-group').uncheck();
    await expect(aliceItems).toHaveCount(3, { timeout: 10_000 });
    const first = admin.getByTestId('admin-queue-item').first();
    await expect(first).toContainText(`queue placeholder 3 ${s}`);
    await expect(first).toHaveAttribute('aria-current', 'true');

    // j / k move the cursor; d dismisses, and the next item takes the cursor.
    await admin.locator('.admin-page-title').click();
    await admin.keyboard.press('j');
    await expect(admin.getByTestId('admin-queue-item').nth(1)).toHaveAttribute('aria-current', 'true');
    await admin.keyboard.press('k');
    await expect(first).toHaveAttribute('aria-current', 'true');
    await admin.keyboard.press('d');
    await expect(aliceItems).toHaveCount(2, { timeout: 10_000 });
    await expect(admin.getByTestId('admin-queue-item').first()).toHaveAttribute('aria-current', 'true');

    // Bulk: select Alice's two remaining items and dismiss them together.
    for (let i = 0; i < 2; i += 1) await aliceItems.nth(i).getByTestId('admin-flag-select').check();
    await expect(admin.getByTestId('admin-flag-bulk-count')).toContainText('2 items');
    await admin.getByTestId('admin-bulk-dismiss').click();
    await expect(aliceItems).toHaveCount(0, { timeout: 10_000 });

    // Leave the shared queue as it was found for later tests.
    await admin.getByTestId('admin-queue-group').check();
  });
});
