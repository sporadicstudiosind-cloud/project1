import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME, BASE_URL, login, register, uniq, usernameFor } from './helpers';

// Universal profile opening, the group "page" from the chat header, and staff actions on profile cards.
// Set SC_SHOT_DIR to also save screenshots (contexts render at deviceScaleFactor 2).

interface Party {
  ctx: BrowserContext;
  page: Page;
  username: string;
  display: string;
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
const SHOT_DIR = process.env.SC_SHOT_DIR;

const test = base.extend<{ people: { s: string; user(prefix: string): Promise<Party>; admin(): Promise<Party> } }>({
  people: async ({ browser }, use) => {
    const s = uniq();
    const contexts: BrowserContext[] = [];
    const newPage = async () => {
      const ctx = await browser.newContext({ baseURL: BASE_URL, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
      contexts.push(ctx);
      return { ctx, page: await ctx.newPage() };
    };
    try {
      await use({
        s,
        async user(prefix) {
          const { ctx, page } = await newPage();
          const username = usernameFor(prefix, s);
          const display = `${cap(prefix)} ${s}`;
          await register(page, { username, displayName: display });
          return { ctx, page, username, display };
        },
        async admin() {
          const { ctx, page } = await newPage();
          await login(page, ADMIN_USERNAME, ADMIN_PASSWORD);
          await expect(page.getByTestId('admin-button')).toBeVisible();
          return { ctx, page, username: ADMIN_USERNAME, display: 'Admin' };
        },
      });
    } finally {
      for (const c of contexts) await c.close();
    }
  },
});

async function openChat(page: Page, title: string): Promise<void> {
  const item = page.getByTestId('conversation-item').filter({ hasText: title }).first();
  await expect(item).toBeVisible({ timeout: 8000 });
  await item.click();
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('message-input').fill(text);
  await page.getByTestId('message-send').click();
  await expect(page.getByTestId('message-input')).toHaveValue('');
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

test.describe('profiles everywhere', () => {
  test('message author avatar opens the profile card; group header name opens the info panel', async ({ people }) => {
    const { s } = people;
    const alice = await people.user('alice');
    const bob = await people.user('bob');
    const groupName = `Crew ${s}`;
    await createGroup(alice.page, groupName, bob);

    await openChat(bob.page, groupName);
    await send(bob.page, `hello from bob ${s}`);

    await openChat(alice.page, groupName);
    const row = alice.page.getByTestId('message-item').filter({ hasText: `hello from bob ${s}` }).first();
    await expect(row).toBeVisible({ timeout: 8000 });

    // The avatar is a real, labelled button.
    const avatar = row.getByTestId('message-author-avatar');
    await expect(avatar).toHaveAttribute('aria-label', `Open ${bob.display}'s profile`);
    await avatar.click();
    const card = alice.page.getByTestId('profile-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText(bob.display);
    await expect(card).toContainText(`@${bob.username}`);
    // Alice owns the group, so the group's own power over Bob is on his card; she has no site powers.
    await expect(card.getByTestId('profile-group-remove')).toBeVisible();
    await expect(card.getByTestId('profile-staff')).toHaveCount(0);
    // Clicking the avatar did not open the message menu.
    await expect(alice.page.getByRole('menu')).toHaveCount(0);
    await alice.page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    // The author name works from the keyboard too.
    await row.getByTestId('message-author').focus();
    await alice.page.keyboard.press('Enter');
    await expect(card).toContainText(bob.display);
    await alice.page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    // Group header name -> the group info panel (same as the info button).
    const title = alice.page.getByTestId('chat-header-title');
    await expect(title).toHaveAttribute('aria-label', `Open ${groupName} info`);
    await title.click();
    await expect(alice.page.getByTestId('panel-group-name')).toHaveText(groupName);
    await expect(alice.page.getByTestId('panel-toggle')).toHaveAttribute('aria-pressed', 'true');
    if (SHOT_DIR) await alice.page.screenshot({ path: `${SHOT_DIR}/group-header-click.png` });

    // Member rows in the panel open profiles too.
    await alice.page.getByTestId('panel-member').filter({ hasText: bob.display }).getByTestId('panel-member-name').click();
    await expect(card).toContainText(bob.display);
  });

  test('an admin sees the Staff section on a user card; the DM header opens the other person', async ({ people }) => {
    const { s } = people;
    const carol = await people.user('carol');
    const admin = await people.admin();

    await admin.page.getByTestId('new-menu').click();
  await admin.page.getByTestId('new-dm-button').click();
    await admin.page.getByTestId('user-search-input').fill(carol.username);
    await admin.page.getByTestId('user-search-result').first().click();
    await expect(admin.page.getByTestId('message-input')).toBeVisible();
    await send(admin.page, `hi carol ${s}`);

    const staffLoaded = admin.page.waitForResponse((r) => /\/api\/users\/\d+\/staff-actions$/.test(new URL(r.url()).pathname) && r.ok());
    await admin.page.getByTestId('chat-header-avatar').click();
    await staffLoaded;
    const card = admin.page.getByTestId('profile-card');
    await expect(card).toContainText(carol.display);
    const staff = card.getByTestId('profile-staff');
    await expect(staff).toBeVisible();
    for (const id of ['staff-suspend', 'staff-ban', 'staff-logout', 'staff-reset-password', 'staff-edit', 'staff-role', 'staff-open-admin']) {
      await expect(staff.getByTestId(id)).toBeVisible();
    }
    if (SHOT_DIR) await admin.page.screenshot({ path: `${SHOT_DIR}/profile-staff.png` });

    // A destructive action asks first; cancelling leaves the card open and nothing changed.
    await staff.getByTestId('staff-logout').click();
    const confirm = admin.page.getByRole('dialog', { name: /Sign @.* out everywhere/ });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toBeVisible();

    // Deep link into the admin console's user drawer.
    await staff.getByTestId('staff-open-admin').click();
    await expect(admin.page.getByTestId('admin-console')).toBeVisible();
    await expect(admin.page.getByTestId('admin-user-drawer')).toContainText(carol.display);

    // Carol has no staff powers: her view of the admin's card has no Staff section.
    await openChat(carol.page, 'Admin');
    await carol.page.getByTestId('message-item').filter({ hasText: `hi carol ${s}` }).first().getByTestId('message-author-avatar').click();
    await expect(carol.page.getByTestId('profile-card')).toBeVisible();
    await expect(carol.page.getByTestId('profile-card').getByTestId('profile-staff')).toHaveCount(0);
  });
});
