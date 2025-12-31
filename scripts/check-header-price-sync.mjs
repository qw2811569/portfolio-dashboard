// @ts-check
import { execFileSync } from 'node:child_process'
import { spawnSync } from 'node:child_process'
const scan = spawnSync('git', ['grep', '-n', '今日收盤價', '--', 'src'], { encoding: 'utf8' })
if (scan.status !== 1) {
  process.stderr.write(scan.stdout || scan.stderr || 'Unable to verify header price copy\n')
  process.exit(1)
}
execFileSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    'tests/design-fidelity/nav-sync-status.test.jsx',
    'tests/design-fidelity/nav-sync-runtime.test.jsx',
  ],
  { stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } }
)
