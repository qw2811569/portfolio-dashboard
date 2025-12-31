// #18 (decision 2026-10-03-e2e-evidence-output, D6): the config of the evidence-output browser witness. Run only by
// scripts/e2e-evidence-witness.mjs, which varies --output / env per case and observes the files from outside.
// Two projects on the same browser so one file name lands in two project outputs.
// FIRST: every screenshot with a path goes through the evidence guard, however the method was reached (#18 R20)
import '../e2e/support/screenshotChokepoint.mjs'
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'evidence.spec.mjs',
  outputDir: '../../.playwright-artifacts/e2e-evidence-witness',
  retries: Number(process.env.WITNESS_RETRIES || 0),
  workers: 1,
  fullyParallel: false,
  reporter: [['json', { outputFile: process.env.WITNESS_REPORT || 'e2e-evidence-witness.json' }]],
  use: { trace: 'off', video: 'off', screenshot: 'off' },
  projects: [
    { name: 'witness-alpha', use: { ...devices['Desktop Chrome'] } },
    { name: 'witness-beta', use: { ...devices['Desktop Chrome'] } },
  ],
})
