// FIRST: every screenshot with a path goes through the evidence guard, however the method was reached (#18 R20)
import './tests/e2e/support/screenshotChokepoint.mjs'
import { defineConfig, devices } from '@playwright/test'

const canonicalVisualExpect = {
  toHaveScreenshot: {
    maxDiffPixels: 0,
    scale: 'device',
  },
}
// The reference is captured from the pinned PR base in this run, never the head.
const canonicalSnapshots = {
  snapshotDir: process.env.VISUAL_BASELINE_DIR || '.tmp/visual-regression/baselines',
  snapshotPathTemplate: '{snapshotDir}/{arg}{ext}',
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 120000,
  reporter: [
    ['html', { outputFolder: 'test-results', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  outputDir: '.playwright-artifacts',
  // 不讓 Playwright 在 CI 抓 PR 的 diff：沒設時，它在 GitHub Actions 的 PR 事件裡跑
  // `git fetch origin <PR base> --depth=1`（playwright/lib/plugins/gitCommitInfoPlugin.js），
  // 把 self-hosted runner 共用的完整 .git 變 shallow；下一支 fetch-depth: 0 的 job 再 unshallow，
  // 每來回一次多一個 ~680MB 的 pack（#1137；2026-10-02 23:35Z 的 shallow 就是它）。commit 資訊只跑 git log，照收。
  captureGitInfo: { diff: false },
  expect: {
    toHaveScreenshot: {
      pathTemplate: '{testDir}/snapshots/{projectName}/{arg}{ext}',
    },
  },
  use: {
    actionTimeout: 20000,
    navigationTimeout: 60000,
    ignoreHTTPSErrors: true,
    trace: process.env.PLAYWRIGHT_TRACE_MODE || 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: process.env.PLAYWRIGHT_VIDEO_MODE || 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'ios-safari', use: { ...devices['iPhone 14'] } },
    {
      name: 'canonical-chromium',
      testDir: './tests/visual/canonical',
      testMatch: '**/*.spec.mjs',
      outputDir: 'tests/visual/diffs/chromium',
      ...canonicalSnapshots,
      expect: canonicalVisualExpect,
      use: { browserName: 'chromium' },
    },
    {
      name: 'canonical-webkit',
      testDir: './tests/visual/canonical',
      testMatch: '**/*.spec.mjs',
      outputDir: 'tests/visual/diffs/webkit',
      ...canonicalSnapshots,
      expect: canonicalVisualExpect,
      use: { browserName: 'webkit' },
    },
  ],
})
