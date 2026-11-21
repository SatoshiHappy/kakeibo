// 速さの基準(e2e-speed/。基盤 §8.3 の段 0)。本番のビルドを手元で配信して測る(playwright.preview.config.ts と同じ立て方)
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e-speed',
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4174', browserName: 'webkit' },
  webServer: { command: 'npx vite build && npx vite preview --host 127.0.0.1 --port 4174 --strictPort', url: 'http://127.0.0.1:4174', reuseExistingServer: false, timeout: 180_000 },
})
