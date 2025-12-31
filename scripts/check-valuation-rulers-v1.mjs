// @ts-check
import { spawnSync } from 'node:child_process'

// These are deterministic, offline pure-engine and legacy regression witnesses.
for (const args of [
  ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.valuation-rulers.json'],
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    'tests/lib/valuationRulers.test.js',
    'tests/lib/valuationEngine.test.js',
  ],
]) {
  const child = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (child.error || child.status !== 0) process.exit(child.status || 1)
}
