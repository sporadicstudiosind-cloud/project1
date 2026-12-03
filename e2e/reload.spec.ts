import { expect, test } from '@playwright/test';
import { BASE_URL, login, logout, messageItem, register, sendMessage, uniq, usernameFor } from './helpers';

// Chromebooks discard background tabs, so SillyChat reloads often. A reload must land back in the same chat
// with the unsent draft intact, and the remembered chat belongs to one account only.
test('reload keeps you in the same chat, with your draft; another account does not inherit it', async ({ browser }) => {
  test.setTimeout(120_000);
  const s = uniq();
  const bobUser = usernameFor('rlb', s);
  const aliceUser = usernameFor('rla', s);
  const carolUser = usernameFor('rlc', s);

  const other = await browser.newContext({ baseURL: BASE_URL });
  const ctx = await browser.newContext({ baseURL: BASE_URL });
  try {
    const bobPage = await other.newPage();
    await register(bobPage, { username: bobUser, displayName: `Bob ${s}` });

    const page = await ctx.newPage();
    await register(page, { username: carolUser, displayName: `Carol ${s}` });
    await logout(page);
    await register(page, { username: aliceUser, displayName: `Alice ${s}` });

    await page.getByTestId('new-menu').click();
  await page.getByTestId('new-dm-button').click();
    await page.getByTestId('user-search-input').fill(bobUser);
    await page.getByTestId('user-search-result').first().click();
    const text = `before reload ${s}`;
    await sendMessage(page, text);
    await expect(messageItem(page, text)).toBeVisible();
    const draft = `unsent draft ${s}`;
    await page.getByTestId('message-input').fill(draft);

    // A plain reload (what a discarded tab does) returns to the chat and the draft.
    await page.reload();
    await expect(messageItem(page, text)).toBeVisible();
    await expect(page.getByTestId('message-input')).toHaveValue(draft);

    // Even without the #c/<id> hash, the last open conversation is restored for this account.
    await page.goto('/');
    await expect(messageItem(page, text)).toBeVisible();
    await expect(page.getByTestId('message-input')).toHaveValue(draft);

    // Sending clears the draft, also across a reload.
    await page.getByTestId('message-send').click();
    await expect(page.getByTestId('message-input')).toHaveValue('');
    await expect(messageItem(page, draft)).toBeVisible();
    await page.reload();
    await expect(messageItem(page, draft)).toBeVisible();
    await expect(page.getByTestId('message-input')).toHaveValue('');

    // Signing out removes this account's drafts from the browser.
    await page.getByTestId('message-input').fill(`left behind ${s}`);
    await expect
      .poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sc_draft_')).length))
      .toBe(1);
    await logout(page);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sc_draft_')))).toEqual([]);

    // Another account on the same browser lands on home, not in Alice's chat.
    await page.goto('/');
    await login(page, carolUser);
    await expect(page.getByTestId('settings-button')).toBeVisible();
    await expect(page.getByTestId('message-input')).toHaveCount(0);
    await expect(messageItem(page, text)).toHaveCount(0);
  } finally {
    await ctx.close();
    await other.close();
  }
});
