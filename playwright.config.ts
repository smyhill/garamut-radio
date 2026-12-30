import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  timeout: 45_000,
  use: { baseURL: 'http://127.0.0.1:4178' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: process.env.USE_RUNNING_SERVER ? undefined : {
    command: 'npm run local',
    url: 'http://127.0.0.1:4178/api/tracks',
    timeout: 45_000,
  },
})
