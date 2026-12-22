import { test, expect } from '@playwright/test';
import { login, ADMIN_USERNAME, ADMIN_PASSWORD } from './helpers';

test('the owner turns off slow mode in #general and the speed limit in chats', async ({ browser }) => {
  const a = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } })).newPage();
  const shot = (n: string) => (process.env.SHOTS ? a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : undefined);
  await login(a, ADMIN_USERNAME, ADMIN_PASSWORD);
  await a.getByTestId('general-channel').click();
  await a.getByTestId('chat-header-avatar').click();
  const slow = a.getByTestId('slow-mode-select');
  await slow.selectOption('10'); await expect(slow).toHaveValue('10');
  await slow.selectOption('0'); await a.waitForTimeout(600); await expect(slow).toHaveValue('0'); await slow.scrollIntoViewIfNeeded(); await shot('slow-info');
  await a.keyboard.press('Escape');
  await a.evaluate(() => window.dispatchEvent(new CustomEvent('sillychat:open-admin', { detail: {} })));
  await a.getByTestId('admin-quick-search').fill('All conversations'); await a.getByTestId('admin-quick-search').press('Enter');
  const t = a.getByTestId('admin-chat-limit-toggle');
  await expect(t).toBeChecked(); await t.uncheck(); await a.waitForTimeout(500); await shot('slow-admin');
  expect(await a.evaluate(async () => (await (await fetch('/api/admin/settings')).json()).chat_send_limit)).toBe(false);
  await t.check(); await a.waitForTimeout(300);
});
