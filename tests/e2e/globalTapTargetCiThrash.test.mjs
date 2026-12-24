// @vitest-environment node
// @ts-check

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
import playwrightConfig from '../../playwright.config.mjs'
import viteConfig from '../../vite.config.js'
import { handleApiFallbackRoute } from './helpers/globalTapTargetFixtures.mjs'
import { resolveBudgetLane } from '../../scripts/lib/ci-verify-local-steps.mjs'

const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const globalTapTargetSpecSource = readFileSync(
  new URL('./globalTapTargets.spec.mjs', import.meta.url),
  'utf8'
)
const ciWorkflow = parseYaml(
  readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
)

function fakeRoute(resourceType) {
  const fallback = vi.fn(async () => {})
  const fulfill = vi.fn(async () => {})
  return {
    fallback,
    fulfill,
    route: {
      fallback,
      fulfill,
      request: () => ({ resourceType: () => resourceType }),
    },
  }
}

describe('Playwright artifact watcher isolation', () => {
  it('keeps Playwright outputDir outside Vite HMR', () => {
    const outputDir = String(playwrightConfig.outputDir || '')
      .replaceAll('\\', '/')
      .replace(/^\.\//u, '')
      .replace(/\/+$/u, '')
    const expectedIgnoreGlob = `**/${outputDir}/**`
    const ignored = viteConfig.server?.watch?.ignored || []

    expect(outputDir, 'playwright.config.mjs must declare a non-empty outputDir').not.toBe('')
    expect(
      ignored,
      `Vite must ignore Playwright outputDir "${outputDir}": writing trace resources during a test otherwise triggers an HMR reload`
    ).toContain(expectedIgnoreGlob)
  })
})

describe('global tap-target CI resource budget', () => {
  it('records this spec only on retry and never records video', () => {
    expect(globalTapTargetSpecSource).toContain(`test.use({
  trace: 'on-first-retry',
  video: 'off',
})`)
  })

  // The invariant is "never silently drop back under the measured VM floor",
  // NOT "must equal today's number". Pinning the exact value makes every
  // evidence-backed adjustment red, and the cheapest way to green a red tooth
  // is to edit the number it pins — which turns the tooth into an obstacle
  // instead of a guard. 34 is the floor the 2026-07-28 VM run established
  // (28/39 cases reached when the 30m cap fired, remaining 11 at the observed
  // rate); raising the cap above it is always allowed, lowering it is not.
  const VM_MEASURED_TIMEOUT_FLOOR_MINUTES = 34

  it.each([false, true])(
    'hosted=%s never drops verify-browser under the measured floor',
    (hosted) => {
      const budget = resolveBudgetLane(ciWorkflow, hosted, 'verify-browser').jobs?.[
        'verify-browser'
      ]?.['timeout-minutes']

      expect(typeof budget, 'verify-browser must declare an explicit timeout-minutes').toBe(
        'number'
      )
      expect(
        budget,
        `verify-browser timeout-minutes must stay >= ${VM_MEASURED_TIMEOUT_FLOOR_MINUTES}: the 2026-07-28 VM run exhausted a 30m cap at 28/39 tap-target cases`
      ).toBeGreaterThanOrEqual(VM_MEASURED_TIMEOUT_FLOOR_MINUTES)
    }
  )
})

describe('global tap-target API fallback resource split', () => {
  it.each(['fetch', 'xhr'])('%s requests receive the deterministic API response', async (type) => {
    const { route, fallback, fulfill } = fakeRoute(type)

    await handleApiFallbackRoute(route)

    expect(
      fulfill,
      `${type} is runtime API data and must be isolated from the live Vite bridge`
    ).toHaveBeenCalledWith({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
    expect(fallback).not.toHaveBeenCalled()
  })

  it.each(['script', 'document'])('%s requests continue through Vite', async (type) => {
    const { route, fallback, fulfill } = fakeRoute(type)

    await handleApiFallbackRoute(route)

    expect(
      fallback,
      `${type} must reach Vite; fulfilling it as JSON prevents the app from loading`
    ).toHaveBeenCalledOnce()
    expect(fulfill).not.toHaveBeenCalled()
  })
})

describe('Vite optimizeDeps CI reload guard', () => {
  it('only pre-bundles packages declared by package.json', () => {
    const declaredPackages = new Set([
      ...Object.keys(packageJson.dependencies || {}),
      ...Object.keys(packageJson.devDependencies || {}),
    ])
    const includedPackages = viteConfig.optimizeDeps?.include || []
    const missingPackages = includedPackages.filter(
      (packageName) => !declaredPackages.has(packageName)
    )

    expect(
      missingPackages,
      'Every optimizeDeps.include entry must be installed; an unresolved late dependency can restore the Playwright full-page reload loop'
    ).toEqual([])
  })
})
