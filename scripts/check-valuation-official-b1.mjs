import { spawnSync } from 'node:child_process'

// Offline producer-to-PR-A and native CLI/cache witnesses. No provider traffic.
const child = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', 'tests/api/valuation-official-b1.test.js', '--maxWorkers=2',
], { stdio: 'inherit' })
if (child.error || child.status !== 0) process.exit(child.status || 1)
