// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D2; Codex R13 F4): the hero poster's evidence step, moved out of
// dashboardHeroPoster.spec.mjs so the step itself is executed by tests — tests/scripts/hero-poster-evidence.test.js
// (compare before capture, the real save on every project) and the browser witness (the real capture writes a
// receipt). The spec only calls it.
import { expect } from '@playwright/test'

import { compareThenCapture } from './evidenceConsumers.mjs'
import { saveLocatorScreenshot } from './qaHelpers.mjs'

/**
 * chromium compares the hero against the tracked baseline first; then this run's actual image is captured on every
 * project — the receipt lists only what THIS run wrote, never the baseline.
 * @param {import('@playwright/test').Locator} hero
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} fileName
 * @returns {Promise<string>} the receipt path of the actual capture
 */
export function captureHeroPosterEvidence(hero, testInfo, fileName) {
  return compareThenCapture(hero, {
    fileName,
    compare:
      testInfo.project.name === 'chromium'
        ? (target, name) => expect(target).toHaveScreenshot(name, { maxDiffPixelRatio: 0.02 })
        : null,
    save: (target, name) => saveLocatorScreenshot(target, testInfo, name),
  })
}
