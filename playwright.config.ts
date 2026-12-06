import { defineConfig } from '@playwright/test'

const url = 'http://127.0.0.1:5173'
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: 75_000,
  use: { browserName: 'chromium', baseURL: url, timezoneId: 'UTC', actionTimeout: 15_000 },
  webServer: {
    command: 'npm run dev -- --strictPort',
    url,
    reuseExistingServer: process.env.HAN_TEST_REUSE_FRONTEND === '1',
    env: {
      VITE_SUPABASE_URL: process.env.HAN_TEST_API_URL ?? '',
      VITE_SUPABASE_PUBLISHABLE_KEY: process.env.HAN_TEST_PUBLIC_KEY ?? '',
    },
  },
})
