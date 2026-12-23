import type { FullConfig } from '@playwright/test';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers';

const BASE = `http://localhost:${3101 + Number(process.env.E2E_SLOT ?? 0)}`;

/**
 * Runs after the webServers are up. The first registered account becomes ADMIN, so this registers
 * the admin before any spec does, then enables AI moderation against the fake OpenRouter server.
 */
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD, displayName: 'Admin' }),
  });
  if (!reg.ok) throw new Error(`admin register failed: ${reg.status} ${await reg.text()}`);
  const cookie = reg.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  if (!cookie) throw new Error('admin register returned no session cookie');

  const patch = await fetch(`${BASE}/api/admin/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      openrouter_api_key: 'test-key',
      moderation_enabled: true,
      strike_threshold: 2,
      suspension_hours: 1,
      ban_threshold: 0,
      // Flags appear after a batch is scanned; don't let batch-filling delay the e2e timing.
      moderation_batch_wait_seconds: 0,
      // The Worker defaults to Cloudflare Workers AI, which isn't reachable in local tests: use the fake OpenRouter.
      moderation_provider: 'openrouter',
    }),
  });
  if (!patch.ok) throw new Error(`settings patch failed: ${patch.status} ${await patch.text()}`);
}
