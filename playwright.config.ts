import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
const engine =
  process.env.TEST_BROWSER === 'firefox' || process.env.TEST_BROWSER === 'webkit'
    ? process.env.TEST_BROWSER
    : 'chromium'
const localBrowser =
  process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const baseURL = 'http://127.0.0.1:' + (Number(process.env.TEST_PORT) || 4175) + '/'
export default defineConfig({
  testDir: './e2e',
  timeout: 100000,
  expect: { timeout: 10000 },
  workers: 2,
  forbidOnly: !!process.env.CI,
  use: {
    baseURL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 1366, height: 920 },
    actionTimeout: 22000,
    trace: process.env.PW_TRACE ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    browserName: engine,
    launchOptions:
      engine === 'chromium' ? { executablePath: localBrowser, args: ['--disable-dev-shm-usage'] } : {},
  },
  webServer: {
    command: 'node e2e/server.mjs',
    url: baseURL,
    timeout: 60000,
    reuseExistingServer: !process.env.CI,
  },
})
