import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    env: {
      NODE_ENV: 'test',
      DB_PATH: ':memory:',
      UPLOAD_DIR: '/tmp/claude-0/sc-test-uploads',
    },
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 15000,
  },
});
