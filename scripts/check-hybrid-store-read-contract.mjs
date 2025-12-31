#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    'tests/api/hybrid-store-read-contract.test.js',
    'tests/api/hybrid-store.test.js',
    'tests/api/hybrid-store.signal.test.js',
    'tests/api/_lib/hybrid-store-read-with-meta.test.js',
    'tests/api/_lib/hybrid-store-remote-cas.test.js',
    'tests/storage/hybrid-store-breaker.test.js',
    'tests/storage/hybrid-store-divergence.test.js',
    'tests/api/_lib/analysis-history.test.js',
    'tests/api/analysis-history-store.test.js',
    'tests/api/brain-handler-storage-contract.test.js',
    'tests/api/close-price.test.js',
    'tests/api/_lib/close-price-store.test.js',
    'tests/api/benchmark-price-return-writer.test.js',
    'tests/api/telemetry-cas.test.js',
    'tests/api/finmind-health-remote-flip.test.js',
    'tests/api/hybrid-store-consumers.test.js',
  ],
  { stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
