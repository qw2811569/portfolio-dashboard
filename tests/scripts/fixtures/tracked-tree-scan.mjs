// @ts-check
// Test-only contract shared by the real tracked-tree case and its boundary witness.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'

// #1364: CPU 0 + two competing workers, 2026-10-12(Mon), scanner/case seconds:
// 13 samples in fix1/budget-calculation.json; max 76.85s unchanged.
// ceil(max 76.85 × 3 / 30) × 30 = 240s child; runner adds 30s for diagnostics.
// Claude's independent CI anchor was 24.904s; this is a local budget, not a CI guarantee.
export function createTrackedTreeTest(execute = execFile) {
  return {
    timeout: 270000,
    async run() {
      const out = await new Promise((resolve, reject) => {
        execute(
          process.execPath,
          ['scripts/check-e2e-evidence-output.mjs'],
          { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' },
          (error, stdout, stderr) => {
            if (error) {
              // killed describes Node-initiated termination (also maxBuffer), not a proven timeout.
              const reason = error.killed
                ? 'terminated (budget 240000ms)'
                : `failed (${error.signal ? `signal ${error.signal}` : `exit ${error.code}`})`
              reject(
                new Error(
                  `check-e2e-evidence-output tracked-tree scan ${reason}: ${stderr || error.message}`,
                  { cause: error }
                )
              )
            } else {
              resolve(stdout)
            }
          }
        )
      })
      assert.match(
        out,
        /OK · \d+ tracked test sources · \d+ path-writing \.screenshot calls, all through guardScreenshotOptions\(…\) · 2 consumer wirings intact · \d+ Playwright configs load the screenshot chokepoint first · \d+ repo modules imported by browser code checked under rule 3 \(\d+ npm packages \/ Node built-ins not followed\)/u
      )
    },
  }
}

export const trackedTreeTest = createTrackedTreeTest()
