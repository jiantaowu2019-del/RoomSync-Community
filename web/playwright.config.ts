import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './browser',
  workers: 1,
  timeout: 90_000,
  outputDir: '../work/playwright',
  use: {
    baseURL: process.env.ROOMSYNC_BROWSER_URL ?? 'http://127.0.0.1:8766',
    channel: 'chrome',
    timezoneId: 'America/New_York',
    locale: 'zh-CN',
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
})
