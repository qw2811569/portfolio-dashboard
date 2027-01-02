import { defineConfig } from 'vite'
import os from 'node:os'

// 2026-06-01 CI speed: bump forks pool maxForks to all CPUs. Default
// concurrency (~CPU/2) only used half of jcv-dev's 4 cores; vitest run
// was ~110s with 4377 tests. Earlier attempts at maxForks=cpuCount
// blew up tests/api/finmind-day-cache-routing.test.js because it shared
// `data/finmind-cache/day/` root with the production cwd. Companion fix
// in this PR makes that test use a per-worker tmpdir via
// `FINMIND_CACHE_DIR` env override (api/finmind.js + test top-level),
// so all-CPU forks no longer race.
//
// 2026-06-13 CI speed REGRESSION FIX: Vitest 4 REMOVED `poolOptions` — the
// block below was silently ignored since the upgrade, dropping back to the
// default ~half-CPU concurrency. That regressed CI's vitest step to ~503s of
// the 10-min verify-local wall (every run printed the
// `DEPRECATED test.poolOptions` warning as evidence). Vitest 4 reads the
// TOP-LEVEL `minWorkers`/`maxWorkers` instead — same all-CPU intent, options
// that are actually honored.
// 2026-11-17 PD-35: os.cpus() exposed 12 host CPUs to the four-core runner.
// The workflow caps self-hosted jobs at two workers; hosted leaves the override
// empty to use available parallelism. CPU binding remains extra protection.
const workerOverride = process.env.VITEST_MAX_WORKERS || undefined
const requestedWorkers =
  workerOverride === undefined ? os.availableParallelism() : Number(workerOverride)
if (
  workerOverride !== undefined &&
  (!/^[0-9]+$/.test(workerOverride) ||
    !Number.isSafeInteger(requestedWorkers) ||
    requestedWorkers < 1)
)
  throw new Error(
    `VITEST_MAX_WORKERS must be a positive integer; received ${JSON.stringify(workerOverride)}`
  )
const cpuCount = Math.max(2, requestedWorkers)

export default defineConfig({
  test: {
    globals: true,
    // Heavy jsdom component/render tests (full <AppPanels> renders, real-PDF builds) run ~2-6s on a
    // loaded CI runner but well under 1s of headroom past vitest's 5000ms default — they intermittently
    // time out and block unrelated verified PRs (weeklyPdf, AppPanels.contexts). Raise the global floor
    // so a real hang still fails while exceptional tests like the real-PDF render keep their own
    // larger per-test timeout. Surgical per-test bumps were whack-a-mole; this fixes the class.
    // 2027-01-02：15 秒改 30 秒。一支測試裡連開好幾個子程序的，平常就要 9 到 14 秒，GitHub 機器慢一倍
    // 就超過，主線因此紅過一次（run 53190243451，27,868 支只有這 1 支失敗，斷言沒有錯）。
    testTimeout: 30000,
    environment: 'jsdom',
    setupFiles: './tests/setup.js',
    include: ['tests/**/*.test.{js,jsx,mjs}'],
    exclude: ['tests/old/**', 'node_modules/**'],
    pool: 'forks',
    minWorkers: 2,
    maxWorkers: cpuCount,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/lib/**/*.{js,jsx}', 'src/stores/**/*.{js,jsx}', 'src/hooks/**/*.{js,jsx}'],
    },
  },
})
