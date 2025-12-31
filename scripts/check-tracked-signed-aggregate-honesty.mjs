#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// D2 does not replace D1: every invocation rechecks the signed provenance gate.
const commands = [
  [fileURLToPath(new URL('./check-signed-direct-consumer-provenance.mjs', import.meta.url))],
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)), 'run',
    'tests/api/tracked-signed-aggregate-honesty.test.js',
    'tests/api/tracked-stocks.test.js',
    'tests/api/cron/warm-finmind-dataset.test.js',
  ],
]
for (const args of commands) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
