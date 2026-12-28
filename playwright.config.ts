import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  globalSetup: ['./build.ts', './database.ts'],
  timeout: 30_000,
  expect: { timeout: 8000 },
  workers: Number(process.env.WORKERS ?? 2),
  fullyParallel: true,
  // 失敗就是失敗，不重試，也不允許留下只跑一個案例的設定。
  retries: 0,
  forbidOnly: true,
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'results.json' }]],
  // 每個案例都留操作紀錄。這裡只送請求，不開瀏覽器。
  use: { trace: 'on' },
});
