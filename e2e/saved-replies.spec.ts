import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { BASE_URL, messageItem, openConversation, register, sendMessage, uniq, usernameFor } from './helpers';

interface Pair {
  s: string;
  alice: Page;
  bob: Page;
  aliceDisplay: string;
  bobDisplay: string;
  firstText: string;
}

/** Bob and Alice in a DM (two contexts); Alice has sent one message and both have the chat open. */
const test = base.extend<{ pair: Pair }>({
  pair: async ({ browser }, use) => {
    const s = uniq();
    const ctxBob: BrowserContext = await browser.newContext({ baseURL: BASE_URL });
    const ctxAlice: BrowserContext = await browser.newContext({ baseURL: BASE_URL });
    try {
      const bob = await ctxBob.newPage();
      const alice = await ctxAlice.newPage();
      const bobUser = usernameFor('bob', s);
      const bobDisplay = `Bob ${s}`;
      const aliceDisplay = `Alice ${s}`;
      await register(bob, { username: bobUser, displayName: bobDisplay });
      await register(alice, { username: usernameFor('alice', s), displayName: aliceDisplay });

      await alice.getByTestId('new-menu').click();
  await alice.getByTestId('new-dm-button').click();
      await alice.getByTestId('user-search-input').fill(bobUser);
      await alice.getByTestId('user-search-result').first().click();
      const firstText = `Keep this one ${s}`;
      await sendMessage(alice, firstText);
      await openConversation(bob, aliceDisplay);
      await expect(messageItem(bob, firstText)).toBeVisible();

      await use({ s, alice, bob, aliceDisplay, bobDisplay, firstText });
    } finally {
      await ctxAlice.close();
      await ctxBob.close();
    }
  },
});

async function openMenu(page: Page, text: string) {
  const item = messageItem(page, text);
  await item.hover();
  await item.getByTestId('message-more').click();
}

test.describe('saved messages and replies', () => {
  test.setTimeout(120_000);

  test('Bob saves a message, finds it under Saved, and jumps to it; Alice sees nothing saved', async ({ pair: p }) => {
    await openMenu(p.bob, p.firstText);
    await p.bob.getByTestId('msg-action-bookmark').click();

    // The menu now offers to remove it.
    await openMenu(p.bob, p.firstText);
    await expect(p.bob.getByTestId('msg-action-bookmark')).toHaveText(/Remove from Saved/);
    await p.bob.keyboard.press('Escape');

    // A newer message, so the saved one is not the latest.
    const other = `Something newer ${p.s}`;
    await sendMessage(p.bob, other);

    await p.bob.getByTestId('more-menu').click();
  await p.bob.getByTestId('saved-button').click();
    const row = p.bob.getByTestId('saved-item').filter({ hasText: p.firstText });
    await expect(row).toBeVisible();
    await expect(row.getByTestId('saved-conv')).toHaveText(p.aliceDisplay);
    await expect(row.getByTestId('saved-author')).toHaveText(p.aliceDisplay);
    await row.getByRole('button', { name: /Keep this one/ }).click();
    await expect(p.bob.getByTestId('saved-dialog')).toHaveCount(0);
    await expect(messageItem(p.bob, p.firstText)).toBeInViewport();

    // Private: Alice's Saved list is empty.
    await p.alice.getByTestId('more-menu').click();
  await p.alice.getByTestId('saved-button').click();
    await expect(p.alice.getByTestId('saved-empty')).toBeVisible();
  });

  test('"N Replies" opens the replies sheet; replies sent there show live everywhere', async ({ pair: p }) => {
    // Bob replies from the main composer.
    const bobItem = messageItem(p.bob, p.firstText);
    await bobItem.hover();
    await bobItem.getByTestId('message-reply').click();
    const firstReply = `First reply ${p.s}`;
    await sendMessage(p.bob, firstReply);

    // Alice's copy of the original gets a live "1 Reply" link.
    const aliceParent = messageItem(p.alice, p.firstText);
    await expect(aliceParent.getByTestId('message-replies')).toHaveText('1 Reply');
    await aliceParent.getByTestId('message-replies').click();

    const sheet = p.alice.getByTestId('replies-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('replies-parent')).toContainText(p.firstText);
    await expect(sheet.getByTestId('replies-item')).toHaveText([new RegExp(firstReply)]);

    // Alice replies from the sheet.
    const secondReply = `Second reply ${p.s}`;
    await sheet.getByTestId('replies-input').fill(secondReply);
    await sheet.getByTestId('replies-input').press('Enter');
    await expect(sheet.getByTestId('replies-item')).toHaveText([new RegExp(firstReply), new RegExp(secondReply)]);
    await expect(sheet.getByTestId('replies-count')).toHaveText('2 Replies');

    // Bob gets it in the main chat, and his count updates live.
    await expect(messageItem(p.bob, secondReply)).toBeVisible();
    await expect(messageItem(p.bob, p.firstText).getByTestId('message-replies')).toHaveText('2 Replies');

    // A deleted reply drops out of the count live.
    await sheet.getByTestId('replies-close').click();
    const id = await messageItem(p.alice, secondReply).getAttribute('data-message-id');
    const mine = p.alice.locator(`[data-testid="message-item"][data-message-id="${id}"]`);
    await openMenu(p.alice, secondReply);
    await p.alice.getByTestId('msg-action-delete').click();
    await p.alice.getByRole('button', { name: 'Delete', exact: true }).last().click();
    await expect(mine.getByTestId('message-body')).toHaveText('Message deleted');
    await expect(messageItem(p.bob, p.firstText).getByTestId('message-replies')).toHaveText('1 Reply');
  });
});
