#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    'tests/api/finmind-snapshot-fallback-read-contract.test.js',
    'tests/api/finmind-private-boundary.test.js',
    'tests/api/finmind-day-cache-routing.test.js',
    'tests/api/finmind-shareholding-range.test.js',
    'tests/api/legacy-performance-endpoints-retired.test.js',
    'tests/api/holdings-price-index.test.js',
    'tests/api/snapshot-portfolios-silent-drop.test.js',
    'tests/api/backfill-marker-scope.test.js',
    'tests/lib/dailyPrintPayload.test.js',
    'tests/api/finmind.test.js',
    'tests/api/finmind-contract-errors.test.js',
  ],
  { stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
