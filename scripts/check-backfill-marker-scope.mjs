#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
// Reuse the PR1 bounded AST inventory; new alias/value/HTTP lanes require review.
const inventory = spawnSync(
  process.execPath,
  ['scripts/check-snapshot-http-outcome.mjs', '--inventory-only'],
  { stdio: 'inherit' }
)
if (inventory.error) throw inventory.error
if (inventory.status !== 0) process.exit(inventory.status ?? 1)
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    'tests/api/backfill-marker-scope.test.js',
    'tests/api/snapshot-http-outcome.test.js',
    'tests/scripts/backfill-portfolio-snapshots.test.js',
    'tests/workers/snapshot-worker-quotes.test.js',
    'tests/scripts/server-health-report.test.js',
    'tests/scripts/deep-scan.test.js',
  ],
  { stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
