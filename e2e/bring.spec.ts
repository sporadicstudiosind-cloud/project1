import { test, expect } from '@playwright/test';
import { login, uniq, ADMIN_USERNAME, ADMIN_PASSWORD } from './helpers';

// Name a group -> one message with the link -> open it -> the notification nudge after the first message.
for (const [name, w, h] of [['desktop', 1280, 800], ['phone', 390, 844]] as const) {
  test(`bring your friend group: ${name}`, async ({ browser }) => {
    test.setTimeout(80_000);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, storageState: { cookies: [], origins: [] } });
    await ctx.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default' })); // headless always says denied
    const pg = await ctx.newPage(); const errors: string[] = []; pg.on('pageerror', (e) => errors.push(String(e)));
    const shot = async (n: string) => { if (process.env.SHOTS) { await pg.waitForTimeout(500); await pg.screenshot({ path: `${process.env.SHOTS}/bring-${name}-${n}.png` }); } };
    await pg.route('**/api/push/key', (r) => r.fulfill({ json: { enabled: true, publicKey: 'x' } }));
    await login(pg, ADMIN_USERNAME, ADMIN_PASSWORD); await shot('home');
    if (name === 'phone') { await pg.getByTestId('nav-open').click(); } { await pg.getByTestId('new-menu').click(); await pg.getByTestId('bring-button').click(); }
    const group = `Lunch ${uniq()}`;
    await pg.getByTestId('bring-name').fill(group); await pg.getByTestId('bring-create').click();
    await expect(pg.getByTestId('bring-message')).toContainText(group); await expect(pg.getByTestId('bring-message')).toContainText('?g='); await shot('link');
    await pg.getByTestId('bring-open').click();
    await expect(pg.getByTestId('push-nudge')).toHaveCount(0);
    await pg.getByTestId('message-input').fill('hello'); await pg.getByTestId('message-send').click();
    await expect(pg.getByTestId('push-nudge')).toBeVisible(); await shot('nudge');
    await pg.getByTestId('push-nudge').getByRole('button', { name: 'Not now' }).click(); await expect(pg.getByTestId('push-nudge')).toHaveCount(0);
    await pg.reload(); await pg.getByTestId('message-input').fill('again'); await pg.getByTestId('message-send').click(); await pg.waitForTimeout(800);
    await expect(pg.getByTestId('push-nudge')).toHaveCount(0); 
    // A plan: poll with the date, plus a scheduled reminder.
    if (name === 'phone') await pg.getByTestId('composer-more').click();
    await pg.getByTestId('plan-create').click(); await pg.getByTestId('plan-what').fill('Basketball'); await pg.getByTestId('plan-where').fill('the park'); await shot('plan');
    await pg.getByTestId('plan-submit').click(); await expect(pg.getByText('Plan posted. The reminder is set.')).toBeVisible();
    await expect(pg.getByText('Basketball at the park').last()).toBeVisible(); await shot('plan-posted');
    expect(errors).toEqual([]); await ctx.close();
  });
}
