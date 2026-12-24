import { test, expect, devices, type Page } from '@playwright/test';
import { usernameFor, uniq, PASSWORD } from './helpers';

/* Things animate out when they close, then are really gone. (Other tests run without exits; this one turns them on.) */
const SHOTS = process.env.SHOTS;
const none = { storageState: { cookies: [], origins: [] } };
const start = async (pg: Page, name: string) => {
  await pg.addInitScript(() => sessionStorage.setItem('sc-test-motion', '1'));
  expect((await pg.context().request.post('/api/auth/register', { data: { username: usernameFor('mo', uniq()), displayName: name, password: PASSWORD } })).ok()).toBeTruthy();
  await pg.goto('/');
};
/** Runs `act`, and reports what was seen leaving, what glided, and whether it was all cleaned up. */
const watch = async (pg: Page, name: string, act: () => Promise<unknown>) => {
  await pg.evaluate(() => {
    const w = window as unknown as { left: string[] };
    w.left = [];
    new MutationObserver((rs) => { for (const r of rs) if ((r.target as Element).hasAttribute('data-leaving')) w.left.push((r.target as Element).className); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-leaving'] });
  });
  await act();
  if (SHOTS) for (let i = 0; i < 3; i++) await pg.screenshot({ path: `${SHOTS}/${name}-${i}.png` });
  await expect(pg.locator('[data-leaving]')).toHaveCount(0);
  return pg.evaluate(() => (window as unknown as { left: string[] }).left.join(' | '));
};

test('motion: desktop', async ({ browser }) => {
  const pg = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, ...none })).newPage();
  const errors: string[] = []; pg.on('pageerror', (e) => errors.push(e.message));
  await start(pg, 'Mo');
  await pg.getByTestId('nav-general').or(pg.locator('.nx-place').first()).first().click();
  await expect(pg.getByTestId('message-input')).toBeVisible();
  await pg.getByTestId('chat-menu').click(); await expect(pg.getByRole('menu')).toBeVisible();
  expect(await watch(pg, 'mo-menu', () => pg.keyboard.press('Escape'))).toContain('nx-floatmenu');
  await pg.getByTestId('chat-header-title').click(); await expect(pg.getByTestId('side-panel')).toBeVisible();
  expect(await watch(pg, 'mo-sheet', () => pg.keyboard.press('Escape'))).toContain('ds-overlay--sheet');
  // Opening it again straight away works, and there is only ever one live copy.
  await pg.getByTestId('chat-header-title').click(); await pg.keyboard.press('Escape'); await pg.getByTestId('chat-header-title').click();
  await expect(pg.locator('.ds-sheet:not([data-leaving] *)')).toHaveCount(1); await pg.waitForTimeout(400);
  await expect(pg.getByTestId('side-panel')).toHaveCount(1); await pg.keyboard.press('Escape'); await expect(pg.getByTestId('side-panel')).toHaveCount(0);
  // The chosen filter's highlight glides over.
  const moved = await pg.evaluate(async () => {
    const tabs = [...document.querySelectorAll<HTMLElement>('.nx-folders .nx-folder')];
    tabs[1].click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement === '::before' && (a.effect as KeyframeEffect).target === tabs[1]);
  });
  expect(moved).toBe(true); if (SHOTS) await pg.screenshot({ path: `${SHOTS}/mo-glide.png` });
  // Reduced motion: nothing lingers.
  await pg.emulateMedia({ reducedMotion: 'reduce' });
  await pg.getByTestId('chat-header-title').click(); await expect(pg.getByTestId('side-panel')).toBeVisible();
  expect(await watch(pg, 'mo-calm', () => pg.keyboard.press('Escape'))).toBe('');
  expect(errors).toEqual([]);
});

test('motion: phone', async ({ browser }) => {
  const pg = await (await browser.newContext({ ...devices['iPhone 13'], ...none })).newPage();
  const errors: string[] = []; pg.on('pageerror', (e) => errors.push(e.message));
  await start(pg, 'Pip');
  await pg.getByTestId('tab-you').click(); await pg.getByTestId('tab-chats').click();
  await expect(pg.locator('.nx-shell')).toHaveAttribute('data-go', 'back');
  await pg.locator('.nx-place').first().click(); await expect(pg.getByTestId('chat-header')).toBeVisible(); await pg.waitForTimeout(500);
  await pg.getByTestId('chat-menu').click(); await expect(pg.getByRole('menu')).toBeVisible();
  expect(await watch(pg, 'mo-p-menu', () => pg.goBack())).toContain('nx-menu-scrim');
  expect(await watch(pg, 'mo-p-back', () => pg.getByTestId('nav-back').click())).toContain('nx-main');
  await expect(pg.getByTestId('tab-chats')).toHaveAttribute('aria-current', 'page');
  await pg.locator('.nx-place').first().click(); await expect(pg.getByTestId('chat-header')).toHaveCount(1); // tappable again at once
  expect(errors).toEqual([]);
});
