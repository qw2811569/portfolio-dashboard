#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    'tests/api/prefix-store-read-contract.test.js',
    'tests/api/prefix-store.test.js',
    'tests/api/snapshot-portfolio-state-store.test.js',
    'tests/api/snapshot-brain-store.test.js',
    'tests/api/snapshot-research-store.test.js',
    'tests/api/cron/generate-daily-analysis.test.js',
    'tests/api/cron/generate-daily-analysis.integration.test.js',
    'tests/scripts/backfill-portfolio-snapshots.test.js',
    'tests/scripts/verify-chain-wiring.test.js',
  ],
  { stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
