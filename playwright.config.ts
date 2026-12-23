import { defineConfig, devices } from '@playwright/test';

// E2E_SLOT=1,2,… runs several suites side by side (own ports, database and results). E2E_NOBUILD=1 reuses client/dist.
const SLOT = Number(process.env.E2E_SLOT ?? 0);
const PORT = 3101 + SLOT;
const FAKE_OR_PORT = 4010 + SLOT;
const TMP = `/tmp/claude-0/sc-e2e${SLOT || ''}`;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Keep artifacts out of the repo.
  outputDir: `${TMP}-results`,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${PORT}`,
    // 1.5 is the default UI now. These specs drive classic 1.4 unless they set sc-next=1 themselves.
    storageState: { cookies: [], origins: [{ origin: `http://localhost:${PORT}`, localStorage: [{ name: 'sc-next', value: '0' }] }] },
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    // Browser is pre-installed globally (PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers).
    // PW_CHROMIUM overrides the binary if the default lookup fails, e.g. /opt/pw-browsers/chromium-1243/chrome-linux64/chrome.
    launchOptions: {
      executablePath: process.env.PW_CHROMIUM || undefined,
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      // Stand-in for OpenRouter's /chat/completions (words in a message decide the verdict).
      command: 'node scripts/fake-openrouter.mjs',
      port: FAKE_OR_PORT,
      reuseExistingServer: false,
      env: { FAKE_OR_PORT: String(FAKE_OR_PORT) },
      timeout: 30_000,
    },
    {
      // The e2e database is deleted on every run so tests start from a clean state.
      command:
        `rm -f ${TMP}.db* && mkdir -p ${TMP}-uploads && ${process.env.E2E_NOBUILD ? '' : 'npm run build -w client && '}` +
        `PORT=${PORT} NODE_ENV=test DB_PATH=${TMP}.db UPLOAD_DIR=${TMP}-uploads JWT_SECRET=e2e VOICE_DIRECT=1 ` +
        `OPENROUTER_BASE_URL=http://localhost:${FAKE_OR_PORT} node --no-warnings server/src/index.js`,
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
