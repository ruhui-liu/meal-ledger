import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  webServer: undefined,
  testMatch: /together\.e2e\.ts$/,
  // The multi-device flows may run on a single shared CPU, with 3 engines.
  timeout: 240_000,
  use: { ...config.use, actionTimeout: 45_000 },
  expect: { timeout: 30_000 },
})
