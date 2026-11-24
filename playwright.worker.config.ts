import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Same e2e suite, but against the Cloudflare Worker running locally in workerd (wrangler dev --local),
// with a fresh local D1, uploads stored in D1, and the fake AI provider for moderation.
const PORT = 3101;
const FAKE_OR_PORT = 4010;
const STATE = '/tmp/claude-0/wr-e2e';

export default defineConfig({
  ...base,
  outputDir: '/tmp/claude-0/sc-e2e-worker-results',
  webServer: [
    {
      command: 'node scripts/fake-openrouter.mjs',
      port: FAKE_OR_PORT,
      reuseExistingServer: false,
      env: { FAKE_OR_PORT: String(FAKE_OR_PORT) },
      timeout: 30_000,
    },
    {
      command:
        `rm -rf ${STATE} && npm run build -w client && cd worker && ` +
        `CI=1 npx wrangler d1 migrations apply sillychat --local --persist-to ${STATE} && ` +
        `CI=1 npx wrangler dev --local --persist-to ${STATE} --port ${PORT} --var DEV_INSECURE_COOKIES:1 ` +
        `--var DISABLE_RATE_LIMIT:1 --var STORAGE_DRIVER:d1 --var JWT_SECRET:e2e-secret-0123456789 ` +
        `--var OPENROUTER_BASE_URL:http://localhost:${FAKE_OR_PORT}`,
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
