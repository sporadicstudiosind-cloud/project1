import { expect, test as base, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, BASE_URL, login, register, uniq, usernameFor } from './helpers';

interface Party {
  ctx: BrowserContext;
  page: Page;
  username: string;
  display: string;
}

interface People {
  /** Shared suffix for every name created by this test. */
  s: string;
  user(prefix: string): Promise<Party>;
  admin(): Promise<Party>;
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

/** Per-test people. Each user gets its own browser context so live updates can be observed across sessions. */
const test = base.extend<{ people: People }>({
  people: async ({ browser }, use) => {
    const s = uniq();
    const contexts: BrowserContext[] = [];
    const newContext = async () => {
      const ctx = await browser.newContext({ baseURL: BASE_URL });
      contexts.push(ctx);
      return ctx;
    };
    const people: People = {
      s,
      async user(prefix) {
        const ctx = await newContext();
        const page = await ctx.newPage();
        const username = usernameFor(prefix, s);
        const display = `${cap(prefix)} ${s}`;
        await register(page, { username, displayName: display });
        return { ctx, page, username, display };
      },
      async admin() {
        const ctx = await newContext();
        const page = await ctx.newPage();
        await login(page, ADMIN_USERNAME, ADMIN_PASSWORD);
        await expect(page.getByTestId('admin-button')).toBeVisible();
        return { ctx, page, username: ADMIN_USERNAME, display: 'Admin' };
      },
    };
    try {
      await use(people);
    } finally {
      for (const c of contexts) await c.close();
    }
  },
});

/** Message row by id. Hidden messages have an empty body, so ids are used instead of text. */
function itemById(page: Page, id: number): Locator {
  return page.locator(`[data-testid="message-item"][data-message-id="${id}"]`);
}

/** Sends a message from the open conversation and returns its server id (from the POST response). */
async function sendText(page: Page, text: string): Promise<number> {
  const posted = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      /^\/api\/conversations\/\d+\/messages$/.test(new URL(r.url()).pathname) &&
      r.ok(),
  );
  await page.getByTestId('message-input').fill(text);
  await page.getByTestId('message-send').click();
  const res = await posted;
  const json = (await res.json()) as { message: { id: number } };
  await expect(page.getByTestId('message-input')).toHaveValue('');
  return json.message.id;
}

/** Starts a DM from `from` to `to` (via new-DM search) and waits for the composer. */
async function openDmWith(from: Page, to: Party): Promise<void> {
  await from.getByTestId('new-menu').click();
  await from.getByTestId('new-dm-button').click();
  await from.getByTestId('user-search-input').fill(to.username);
  await from.getByTestId('user-search-result').first().click();
  await expect(from.getByTestId('message-input')).toBeVisible();
}

/** Clicks the sidebar row whose title contains `title`, waiting for it to appear (live or loaded). */
async function openChat(page: Page, title: string): Promise<void> {
  const item = page.getByTestId('conversation-item').filter({ hasText: title }).first();
  await expect(item).toBeVisible({ timeout: 8000 });
  await item.click();
}

async function createGroup(page: Page, name: string, member: Party): Promise<void> {
  await page.getByTestId('new-menu').click();
  await page.getByTestId('new-group-button').click();
  await page.getByTestId('group-name-input').fill(name);
  await page.getByTestId('user-search-input').fill(member.username);
  await page.getByTestId('user-search-result').first().click();
  await page.getByTestId('group-create-submit').click();
  await expect(page.getByTestId('conversation-item').filter({ hasText: name }).first()).toBeVisible();
}

async function openAdminTab(admin: Page, tab: string): Promise<void> {
  await admin.getByTestId('admin-button').click();
  await expect(admin.getByTestId('admin-console')).toBeVisible();
  await admin.getByTestId(`admin-tab-${tab}`).click();
}

test.describe('v2: admin, moderation, receipts and popular features', () => {
  test.setTimeout(120_000);

  test('admin badge is shown to admins only', async ({ people }) => {
    const admin = await people.admin();
    await expect(admin.page.getByTestId('admin-button')).toBeVisible();

    const plain = await people.user('plain');
    await expect(plain.page.getByTestId('settings-button')).toBeVisible();
    await expect(plain.page.getByTestId('admin-button')).toHaveCount(0);
  });

  test('moderation: flagged message is hidden, strikes suspend, admin dismiss un-hides', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');
    const admin = await people.admin();

    await openDmWith(alice.page, bob);
    const cleanId = await sendText(alice.page, `Clean hello ${s}`);
    await openChat(bob.page, alice.display);
    await expect(itemById(bob.page, cleanId).getByTestId('message-body')).toContainText(`Clean hello ${s}`);

    const firstText = `you are a MEANWORD ${s}`;
    const firstId = await sendText(alice.page, firstText);
    await expect(itemById(bob.page, firstId).getByTestId('moderated-notice')).toBeVisible({ timeout: 8000 });

    const secondText = `you are a MEANWORD two ${s}`;
    const secondId = await sendText(alice.page, secondText);
    await expect(itemById(bob.page, secondId).getByTestId('moderated-notice')).toBeVisible({ timeout: 8000 });

    // strike_threshold is 2: the second flag suspends Alice, live.
    await expect(alice.page.getByTestId('suspended-banner')).toBeVisible({ timeout: 8000 });
    await expect(alice.page.getByTestId('message-input')).toBeDisabled();
    await expect(alice.page.getByTestId('message-send')).toBeDisabled();

    await openAdminTab(admin.page, 'moderation');
    // The queue shows neighbouring messages as context, so the row is found by its message id, not its text.
    const row = admin.page.locator(`[data-testid="admin-flag-row"][data-message-id="${firstId}"]`);
    await expect(row).toHaveCount(1, { timeout: 8000 });
    await expect(row).toContainText(firstText);
    await row.getByTestId('admin-flag-dismiss').click();
    await expect(admin.page.locator(`[data-testid="admin-flag-row"][data-message-id="${firstId}"]`)).toHaveCount(0, {
      timeout: 8000,
    });

    // Dismissing the flag un-hides the message for Bob.
    await expect(itemById(bob.page, firstId).getByTestId('message-body')).toContainText(firstText, { timeout: 8000 });
    await expect(itemById(bob.page, firstId).getByTestId('moderated-notice')).toHaveCount(0);
  });

  test('user report creates a moderation queue flag', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');
    const admin = await people.admin();

    await openDmWith(alice.page, bob);
    const text = `Clean report target ${s}`;
    const id = await sendText(alice.page, text);
    await openChat(bob.page, alice.display);
    await expect(itemById(bob.page, id).getByTestId('message-body')).toContainText(text);

    const target = itemById(bob.page, id);
    await target.hover();
    await target.getByTestId('message-report').click();
    await bob.page.getByTestId('report-reason').fill(`Reported in e2e ${s}`);
    await bob.page.getByTestId('report-submit').click();
    await expect(bob.page.getByTestId('report-toast')).toBeVisible({ timeout: 5000 });

    // A report does not hide the message.
    await expect(itemById(bob.page, id).getByTestId('message-body')).toContainText(text);

    await openAdminTab(admin.page, 'moderation');
    const row = admin.page.locator(`[data-testid="admin-flag-row"][data-message-id="${id}"]`);
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(row).toContainText(text);
    await expect(row).toContainText('Reported by');
  });

  test('admin bans and unbans a user, banned user is logged out live', async ({ people }) => {
    const { s } = people;
    const admin = await people.admin();
    const carol = await people.user('carol');

    await openAdminTab(admin.page, 'users');
    await admin.page.getByTestId('admin-user-search').fill(carol.username);
    const row = admin.page.getByTestId('admin-user-row').filter({ hasText: carol.username });
    await expect(row).toBeVisible({ timeout: 8000 });
    await row.click();

    await admin.page.getByTestId('admin-ban').click();
    await admin.page.getByLabel(/Ban reason/).fill(`e2e ban ${s}`);
    await admin.page.getByTestId('admin-ban-submit').click();

    // The ban disconnects her sockets; her app drops to the auth page with the ban message.
    await expect(carol.page.getByTestId('auth-error')).toContainText(/banned/i, { timeout: 10_000 });

    // Logging in while banned is refused with the same message.
    await login(carol.page, carol.username);
    await expect(carol.page.getByTestId('auth-error')).toContainText(/banned/i, { timeout: 8000 });

    await admin.page.getByTestId('admin-unban').click();
    await expect(admin.page.getByTestId('admin-ban')).toBeVisible({ timeout: 8000 });

    await login(carol.page, carol.username);
    await expect(carol.page.getByTestId('settings-button')).toBeVisible({ timeout: 10_000 });
  });

  test('admin broadcast shows an announcement banner live', async ({ people }) => {
    const { s } = people;
    const admin = await people.admin();
    const bob = await people.user('bob');

    const text = `Maintenance window ${s}`;
    await openAdminTab(admin.page, 'announce');
    await admin.page.getByTestId('admin-announcement').fill(text);
    await admin.page.getByTestId('admin-broadcast').click();

    await expect(bob.page.getByTestId('announcement-banner')).toContainText(text, { timeout: 8000 });

    // Clear it so the banner does not overlay later tests.
    await admin.ctx.request.patch('/api/admin/settings', { data: { announcement: '' } });
  });

  test('read receipts: delivered when Bob is online, read once he opens the chat', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    // Bob stays on the app with no chat open.
    await expect(bob.page.getByTestId('settings-button')).toBeVisible();

    const id = await sendText(alice.page, `Receipt check ${s}`);
    const ticks = itemById(alice.page, id).getByTestId('receipt-ticks');
    await expect(ticks).toHaveAttribute('data-state', 'delivered', { timeout: 8000 });

    await openChat(bob.page, alice.display);
    await expect(ticks).toHaveAttribute('data-state', 'read', { timeout: 8000 });
  });

  test('mentions autocomplete and highlight for the mentioned user', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    const groupName = `Grp ${s}`;
    await createGroup(alice.page, groupName, bob);
    await openChat(bob.page, groupName);
    await openChat(alice.page, groupName);

    const input = alice.page.getByTestId('message-input');
    await input.click();
    await input.pressSequentially(`hey @${bob.username.slice(0, 6)}`, { delay: 30 });
    const suggestion = alice.page.locator(`[data-testid="mention-suggestion"][data-username="${bob.username}"]`);
    await expect(suggestion).toBeVisible({ timeout: 8000 });
    await suggestion.click();

    const draft = await input.inputValue();
    expect(draft).toContain(`@${bob.username}`);
    const id = await sendText(alice.page, `${draft.trim()} look ${s}`);

    await openChat(bob.page, groupName);
    const bobItem = itemById(bob.page, id);
    await expect(bobItem.getByTestId('message-body')).toContainText(`look ${s}`, { timeout: 8000 });
    await expect(bobItem).toHaveClass(/mentioned/);
    await expect(bobItem.locator('.mention').first()).toContainText(bob.username);
  });

  test('polls: create, Bob votes, Alice sees the count', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    await openChat(bob.page, alice.display);

    const question = `Pick one ${s}`;
    await alice.page.getByTestId('poll-create').click();
    await alice.page.getByTestId('poll-question').fill(question);
    const optionInputs = alice.page.getByTestId('poll-option-input');
    await optionInputs.nth(0).fill('Yes');
    await optionInputs.nth(1).fill('No');
    await alice.page.getByTestId('poll-submit').click();

    const bobCard = bob.page.getByTestId('poll-card').filter({ hasText: question });
    await expect(bobCard).toBeVisible({ timeout: 8000 });
    await bobCard.getByTestId('poll-option').filter({ hasText: 'Yes' }).click();

    const aliceCard = alice.page.getByTestId('poll-card').filter({ hasText: question });
    await expect(aliceCard.locator('.poll-total')).toHaveText('1 vote', { timeout: 8000 });
    await expect(aliceCard.getByTestId('poll-option').filter({ hasText: 'Yes' })).toContainText('100%');
  });

  test('pinned message shows the pinned bar for both users', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    const text = `Pin me ${s}`;
    const id = await sendText(alice.page, text);
    await openChat(bob.page, alice.display);
    await expect(itemById(bob.page, id)).toBeVisible();

    const target = itemById(alice.page, id);
    await target.hover();
    await target.getByTestId('message-pin').click();

    await expect(alice.page.getByTestId('pinned-bar')).toContainText(text, { timeout: 8000 });
    await expect(bob.page.getByTestId('pinned-bar')).toContainText(text, { timeout: 8000 });
  });

  test('forward a message into another conversation', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    const text = `Forward me ${s}`;
    const id = await sendText(alice.page, text);

    const groupName = `Fwd ${s}`;
    await createGroup(alice.page, groupName, bob);

    await openChat(alice.page, bob.display);
    const target = itemById(alice.page, id);
    await target.hover();
    await target.getByTestId('message-forward').click();
    await alice.page
      .locator('.forward-row')
      .filter({ hasText: groupName })
      .getByTestId('forward-target')
      .check();
    await alice.page.getByTestId('forward-submit').click();

    await openChat(alice.page, groupName);
    const forwarded = alice.page.getByTestId('message-item').filter({ hasText: text }).first();
    await expect(forwarded).toBeVisible({ timeout: 8000 });
    await expect(forwarded.getByTestId('forwarded-label')).toBeVisible();

    await openChat(bob.page, groupName);
    const bobForwarded = bob.page.getByTestId('message-item').filter({ hasText: text }).first();
    await expect(bobForwarded.getByTestId('forwarded-label')).toBeVisible({ timeout: 8000 });
  });

  test('block: blocked sender gets an error and the message is not delivered', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    await sendText(alice.page, `Before block ${s}`);
    await openChat(bob.page, alice.display);

    await bob.page.getByTestId('chat-menu').click();
    await bob.page.getByTestId('block-user').click();
    // Blocking asks for confirmation in the app's dialog (not a native one).
    await bob.page.getByRole('dialog').getByRole('button', { name: 'Block', exact: true }).click();
    await expect(bob.page.getByTestId('blocked-notice')).toBeVisible({ timeout: 8000 });

    const blockedText = `After block ${s}`;
    await alice.page.getByTestId('message-input').fill(blockedText);
    await alice.page.getByTestId('message-send').click();
    await expect(alice.page.locator('.composer-error')).toContainText(/cannot message/i, { timeout: 8000 });

    await expect(bob.page.getByTestId('message-body').filter({ hasText: blockedText })).toHaveCount(0);
  });

  test('archive: archived chat moves under the archived toggle', async ({ people }) => {
    const alice = await people.user('alice');
    const bob = await people.user('bob');

    await openDmWith(alice.page, bob);
    const row = alice.page.getByTestId('conversation-item').filter({ hasText: bob.display });
    await expect(row).toBeVisible();
    await row.hover();
    await row.getByTestId('conv-menu').click();
    await alice.page.getByTestId('conv-archive').click();

    await expect(row).toHaveCount(0, { timeout: 8000 });
    const toggle = alice.page.getByTestId('archived-toggle');
    await expect(toggle).toContainText('Archived (1)', { timeout: 8000 });

    await toggle.click();
    const archived = alice.page.getByTestId('conversation-item').filter({ hasText: bob.display });
    await expect(archived).toBeVisible();
    const [toggleBox, rowBox] = await Promise.all([toggle.boundingBox(), archived.boundingBox()]);
    expect(rowBox!.y).toBeGreaterThan(toggleBox!.y);
  });
});
