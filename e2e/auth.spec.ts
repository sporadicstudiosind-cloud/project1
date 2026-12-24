import { expect, test } from '@playwright/test';
import { PASSWORD, login, logout, register, uniq, usernameFor } from './helpers';

test.describe('auth', () => {
  test('register lands in the app', async ({ page }) => {
    const s = uniq();
    await register(page, { username: usernameFor('reg', s), displayName: `Reg ${s}` });
    await expect(page.getByTestId('settings-button')).toBeVisible();
    await expect(page.getByTestId('auth-username')).toHaveCount(0);
  });

  test('reload keeps the session', async ({ page }) => {
    const s = uniq();
    await register(page, { username: usernameFor('rl', s) });
    await page.reload();
    await expect(page.getByTestId('settings-button')).toBeVisible();
    await expect(page.getByTestId('auth-username')).toHaveCount(0);
  });

  test('logout returns to auth page, login works again', async ({ page }) => {
    const s = uniq();
    const username = usernameFor('lo', s);
    await register(page, { username });
    await logout(page);
    await expect(page.getByTestId('auth-username')).toBeVisible();

    await login(page, username);
    await expect(page.getByTestId('settings-button')).toBeVisible();
  });

  test('wrong password shows auth-error', async ({ page }) => {
    const s = uniq();
    const username = usernameFor('wp', s);
    await register(page, { username });
    await logout(page);

    await login(page, username, 'not-the-password');
    await expect(page.getByTestId('auth-error')).toBeVisible();
    await expect(page.getByTestId('settings-button')).toHaveCount(0);
  });

  test('registering a duplicate username shows auth-error', async ({ page }) => {
    const s = uniq();
    const username = usernameFor('dup', s);
    await register(page, { username });
    await logout(page);

    // Switch to register mode (the toggle is shown on the login form) and submit the same username.
    if (!(await page.getByTestId('auth-displayname').isVisible())) {
      await page.getByTestId('auth-toggle').click();
    }
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-password').fill(PASSWORD);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-error')).toBeVisible();
    await expect(page.getByTestId('settings-button')).toHaveCount(0);
  });

  test('sign-up form links the Terms of Service and Privacy Policy', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('auth-submit').waitFor({ state: 'visible' });
    if (!(await page.getByTestId('auth-displayname').isVisible())) {
      await page.getByTestId('auth-toggle').click();
    }
    await expect(page.getByTestId('auth-terms-note')).toContainText("13 or older");
    await page.getByTestId('auth-terms-link').click();
    const tos = page.getByTestId('terms-of-service');
    await expect(tos).toBeVisible();
    await expect(tos).toContainText('Last updated: November 30, 2026');
    await tos.getByTestId('tos-privacy-link').click();
    await expect(page.getByTestId('terms-of-service')).toHaveCount(0);
    const pp = page.getByTestId('privacy-policy');
    await expect(pp).toBeVisible();
    await expect(pp).toContainText("We don't sell your data");
    await pp.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('privacy-policy')).toHaveCount(0);
  });
});

// Sign-up is one screen: name, colour, handle (made from the name), password.
test.describe('auth one-screen sign-up', () => {
  async function openSignup(page: import('@playwright/test').Page) {
    await page.goto('/?next=1');
    await page.getByTestId('auth-toggle').waitFor({ state: 'visible' });
    if (!(await page.getByTestId('auth-register-form').isVisible())) await page.getByTestId('auth-toggle').click();
    await page.getByTestId('auth-register-form').waitFor();
  }
  async function answer(page: import('@playwright/test').Page, name: string, username: string) {
    await page.getByTestId('auth-displayname').fill(name);
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-password').fill(PASSWORD);
    if (await page.getByTestId('auth-invite').isVisible().catch(() => false)) test.skip(true, 'server is invite-only');
    await page.getByTestId('auth-submit').waitFor({ state: 'visible' });
  }

  test('register lands in the app', async ({ page }) => {
    const s = uniq();
    await openSignup(page);
    await answer(page, `Chat ${s}`, usernameFor('chat', s));
    await expect(page.getByTestId('auth-terms-note')).toContainText('13 or older');
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-register-form')).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByTestId('auth-username')).toHaveCount(0);
  });

  test('an invalid handle is stopped beside its field', async ({ page }) => {
    await openSignup(page);
    await page.getByTestId('auth-username').fill('x');
    await page.getByTestId('auth-password').fill(PASSWORD);
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-username')).toBeFocused();
    await expect(page.getByTestId('auth-username')).toHaveAttribute('aria-invalid', 'true');
  });

  test('the handle follows the name, and a taken one offers a free one', async ({ page }) => {
    const s = uniq();
    const username = usernameFor('taken', s);
    await register(page, { username, displayName: `Taken ${s}` });
    await page.context().clearCookies();
    await openSignup(page);
    await page.getByTestId('auth-displayname').fill(`Zoë & Max ${s}`);
    await expect(page.getByTestId('auth-username')).toHaveValue(`zoe_max_${s}`.slice(0, 20).replace(/_+$/, ''));
    await expect(page.getByTestId('auth-handle-free')).toBeVisible();
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-password').fill(PASSWORD);
    await expect(page.getByTestId('auth-handle-suggest')).toBeVisible();
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-username')).toHaveAttribute('aria-invalid', 'true');
    await page.getByTestId('auth-handle-suggest').click();
    await page.getByTestId('auth-color-green').click();
    await page.getByTestId('auth-submit').click();
    await expect(page.getByTestId('auth-register-form')).toHaveCount(0, { timeout: 15000 });
    expect(await page.evaluate(() => JSON.parse(localStorage['sillychat-look']).accent)).toBe('#15803d');
  });
});
