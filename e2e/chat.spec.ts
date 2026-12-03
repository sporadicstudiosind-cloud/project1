import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import {
  BASE_URL,
  messageItem,
  openConversation,
  register,
  sendMessage,
  uniq,
  usernameFor,
} from './helpers';

interface Pair {
  s: string;
  alice: Page;
  bob: Page;
  aliceUser: string;
  bobUser: string;
  aliceDisplay: string;
  bobDisplay: string;
  /** Alice's first DM message; contains a unique word used by the search test. */
  firstText: string;
}

/**
 * Two users (two browser contexts). Bob registers first, Alice registers, opens a DM
 * with Bob and sends one message. Bob's page stays on the app (no reload) so later
 * tests can observe live delivery.
 */
const test = base.extend<{ pair: Pair }>({
  pair: async ({ browser }, use) => {
    const s = uniq();
    const ctxBob: BrowserContext = await browser.newContext({ baseURL: BASE_URL });
    const ctxAlice: BrowserContext = await browser.newContext({ baseURL: BASE_URL });
    try {
      const bob = await ctxBob.newPage();
      const alice = await ctxAlice.newPage();

      const bobUser = usernameFor('bob', s);
      const aliceUser = usernameFor('alice', s);
      const bobDisplay = `Bob ${s}`;
      const aliceDisplay = `Alice ${s}`;

      await register(bob, { username: bobUser, displayName: bobDisplay });
      await register(alice, { username: aliceUser, displayName: aliceDisplay });

      // Alice opens a DM via search.
      await alice.getByTestId('new-menu').click();
  await alice.getByTestId('new-dm-button').click();
      await alice.getByTestId('user-search-input').fill(bobUser);
      await alice.getByTestId('user-search-result').first().click();
      await expect(alice.getByTestId('message-input')).toBeVisible();

      const firstText = `Hello Bob needle${s}`;
      await sendMessage(alice, firstText);
      await expect(messageItem(alice, firstText)).toBeVisible();

      await use({ s, alice, bob, aliceUser, bobUser, aliceDisplay, bobDisplay, firstText });
    } finally {
      await ctxAlice.close();
      await ctxBob.close();
    }
  },
});

/** Bob opens the DM with Alice and waits for the first message to render. */
async function bobOpensDm(p: Pair): Promise<void> {
  await openConversation(p.bob, p.aliceDisplay);
  await expect(messageItem(p.bob, p.firstText)).toBeVisible();
}

test.describe('chat', () => {
  test.setTimeout(120_000);

  test('DM appears live for Bob with unread badge, and opens with message', async ({ pair: p }) => {
    const item = p.bob.getByTestId('conversation-item').filter({ hasText: p.aliceDisplay });
    await expect(item).toBeVisible();
    await expect(item.getByTestId('unread-badge')).toBeVisible();

    await item.click();
    await expect(p.bob.getByTestId('message-body').filter({ hasText: p.firstText })).toBeVisible();
  });

  test('typing indicator shows for Alice; Bob reply arrives live', async ({ pair: p }) => {
    await bobOpensDm(p);
    await openConversation(p.alice, p.bobDisplay);

    const bobInput = p.bob.getByTestId('message-input');
    await bobInput.pressSequentially('thinking about it', { delay: 40 });
    await expect(p.alice.getByTestId('typing-indicator')).toBeVisible();

    await bobInput.fill('');
    const reply = `Hi Alice reply${p.s}`;
    await sendMessage(p.bob, reply);

    await expect(p.alice.getByTestId('message-body').filter({ hasText: reply })).toBeVisible();
  });

  test('edit by Alice is shown to Bob', async ({ pair: p }) => {
    await bobOpensDm(p);

    const original = `Typo mesage${p.s}`;
    const fixed = `Typo message fixed${p.s}`;
    await sendMessage(p.alice, original);
    await expect(p.bob.getByTestId('message-body').filter({ hasText: original })).toBeVisible();

    // Locate by id: while editing, the row's body text is replaced by the textarea.
    const messageId = await messageItem(p.alice, original).getAttribute('data-message-id');
    const aliceItem = p.alice.locator(`[data-testid="message-item"][data-message-id="${messageId}"]`);
    await aliceItem.hover();
    await aliceItem.getByTestId('message-edit').click();
    const editInput = aliceItem.getByTestId('edit-input');
    await editInput.fill(fixed);
    await editInput.press('Enter');

    await expect(p.bob.getByTestId('message-body').filter({ hasText: fixed })).toBeVisible();
    await expect(p.bob.getByTestId('message-body').filter({ hasText: original })).toHaveCount(0);
  });

  test('reaction by Alice is visible to Bob', async ({ pair: p }) => {
    await bobOpensDm(p);

    const aliceItem = messageItem(p.alice, p.firstText);
    await aliceItem.hover();
    await aliceItem.getByTestId('message-react').click();
    await p.alice.getByTestId('reaction-option').first().click();

    const bobItem = messageItem(p.bob, p.firstText);
    await expect(bobItem.getByTestId('reaction-chip').first()).toBeVisible();
  });

  test('delete by Alice shows "deleted" to Bob', async ({ pair: p }) => {
    await bobOpensDm(p);

    const doomed = `Doomed message${p.s}`;
    await sendMessage(p.alice, doomed);
    await expect(p.bob.getByTestId('message-body').filter({ hasText: doomed })).toBeVisible();

    const aliceItem = messageItem(p.alice, doomed);
    const messageId = await aliceItem.getAttribute('data-message-id');
    expect(messageId).toBeTruthy();

    // Delete asks for confirmation in-app (confirmDialog); confirm with its Delete button.
    await aliceItem.hover();
    await aliceItem.getByTestId('message-delete').click();
    await p.alice.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();

    const bobDeleted = p.bob.locator(`[data-testid="message-item"][data-message-id="${messageId}"]`);
    await expect(bobDeleted).toContainText(/deleted/i);
  });

  test('group created by Alice appears live for Bob', async ({ pair: p }) => {
    const groupName = `Grp${p.s}`;

    await p.alice.getByTestId('new-menu').click();
  await p.alice.getByTestId('new-group-button').click();
    await p.alice.getByTestId('group-name-input').fill(groupName);
    await p.alice.getByTestId('user-search-input').fill(p.bobUser);
    await p.alice.getByTestId('user-search-result').first().click();
    await p.alice.getByTestId('group-create-submit').click();

    await expect(
      p.bob.getByTestId('conversation-item').filter({ hasText: groupName }),
    ).toBeVisible();
  });

  test('global search finds a message by unique word', async ({ pair: p }) => {
    await p.alice.getByTestId('more-menu').click();
  await p.alice.getByTestId('search-button').click();
    await p.alice.getByTestId('search-input').fill(`needle${p.s}`);
    await expect(p.alice.getByTestId('search-result').first()).toBeVisible();
    await expect(p.alice.getByTestId('search-result').filter({ hasText: p.firstText })).toBeVisible();
  });
});

test.describe('settings', () => {
  test('display name change is reflected in the UI and survives reload', async ({ browser }) => {
    const s = uniq();
    const ctx = await browser.newContext({ baseURL: BASE_URL });
    try {
      const page = await ctx.newPage();
      await register(page, { username: usernameFor('set', s), displayName: `Before ${s}` });

      const newName = `Renamed ${s}`;
      await page.getByTestId('settings-button').click();
      await page.getByTestId('settings-displayname').fill(newName);
      await page.getByTestId('settings-save').click();
      await expect(page.getByText('Profile saved')).toBeVisible();
      await page.getByRole('button', { name: 'Close' }).click();

      await expect(page.getByText(newName).first()).toBeVisible();

      await page.reload();
      await expect(page.getByText(newName).first()).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});
