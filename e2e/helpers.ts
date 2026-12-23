import { expect, type Page } from '@playwright/test';

export const BASE_URL = `http://localhost:${3101 + Number(process.env.E2E_SLOT ?? 0)}`;
export const PASSWORD = 'password123';
/** Registered by e2e/global-setup.ts (first account = admin). */
export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = 'adminpass123';

/** Short unique suffix (alphanumeric only) so names never collide between tests or runs. */
export function uniq(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

/** Usernames must match [a-zA-Z0-9_]{3,24}. */
export function usernameFor(prefix: string, s: string): string {
  return `${prefix}${s}`.slice(0, 24);
}

async function setAuthMode(page: Page, mode: 'login' | 'register'): Promise<void> {
  await page.getByTestId('auth-submit').waitFor({ state: 'visible' });
  const isRegister = await page.getByTestId('auth-displayname').isVisible();
  if ((mode === 'register') !== isRegister) {
    await page.getByTestId('auth-toggle').click();
  }
}

export async function register(
  page: Page,
  opts: { username: string; displayName?: string; password?: string },
): Promise<void> {
  await page.goto('/');
  await setAuthMode(page, 'register');
  await page.getByTestId('auth-username').fill(opts.username);
  await page.getByTestId('auth-password').fill(opts.password ?? PASSWORD);
  if (opts.displayName !== undefined && (await page.getByTestId('auth-displayname').isVisible())) {
    await page.getByTestId('auth-displayname').fill(opts.displayName);
  }
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('settings-button')).toBeVisible();
}

export async function login(page: Page, username: string, password = PASSWORD): Promise<void> {
  await page.goto('/');
  await setAuthMode(page, 'login');
  await page.getByTestId('auth-username').fill(username);
  await page.getByTestId('auth-password').fill(password);
  await page.getByTestId('auth-submit').click();
}

export async function logout(page: Page): Promise<void> {
  const logoutBtn = page.getByTestId('logout-button');
  if (!(await logoutBtn.isVisible())) {
    await page.getByTestId('settings-button').click();
    // v3 settings are tabbed: Log out lives on the Account tab.
    const accountTab = page.getByTestId('settings-tab-account');
    if (await accountTab.isVisible().catch(() => false)) await accountTab.click();
  }
  await logoutBtn.click();
  await expect(page.getByTestId('auth-username')).toBeVisible();
}

/** Opens the sidebar conversation whose row contains `text`. */
export async function openConversation(page: Page, text: string): Promise<void> {
  await page.getByTestId('conversation-item').filter({ hasText: text }).first().click();
}

/** Sends a message from the open conversation. */
export async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByTestId('message-input').fill(text);
  await page.getByTestId('message-send').click();
  await expect(page.getByTestId('message-input')).toHaveValue('');
}

/** Message row (by visible text) on a page. */
export function messageItem(page: Page, text: string) {
  return page.getByTestId('message-item').filter({ hasText: text }).first();
}
