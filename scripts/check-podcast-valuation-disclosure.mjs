#!/usr/bin/env node
// @ts-check
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run',
    'tests/scripts/podcast-valuation-disclosure.test.mjs',
  ],
  { cwd: root, stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
