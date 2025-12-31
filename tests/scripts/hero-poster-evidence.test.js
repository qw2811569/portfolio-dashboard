// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D2; Codex R13 F4): the hero poster's evidence step, EXECUTED with its two
// outer boundaries replaced by recorders — Playwright's `expect(...).toHaveScreenshot` and the evidence helper
// `saveLocatorScreenshot`. The real capture (a receipt that cites a real file) is the browser witness's case
// "evidence witness · hero adapter capture"; the spec's call site is locked by scripts/check-e2e-evidence-output.mjs.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => /** @type {unknown[][]} */ ([]))

vi.mock('@playwright/test', () => ({
  expect: (target) => ({
    toHaveScreenshot: async (name, options) => {
      calls.push(['compare', target, name, options])
      if (name === 'mismatch.png') throw new Error('screenshot comparison failed')
    },
  }),
}))
vi.mock('../e2e/support/qaHelpers.mjs', () => ({
  saveLocatorScreenshot: async (target, testInfo, name) => {
    calls.push(['save', target, testInfo, name])
    return `receipt/${name}`
  },
}))

const { captureHeroPosterEvidence } = await import('../e2e/support/heroPosterEvidence.mjs')

beforeEach(() => {
  calls.length = 0
})

describe('captureHeroPosterEvidence (D2)', () => {
  const hero = { locator: '#hero' }

  it('chromium: compares against the baseline first, then captures this run, and returns the capture receipt', async () => {
    const testInfo = { project: { name: 'chromium' } }
    await expect(captureHeroPosterEvidence(hero, testInfo, 'hero.png')).resolves.toBe(
      'receipt/hero.png'
    )
    expect(calls).toEqual([
      ['compare', hero, 'hero.png', { maxDiffPixelRatio: 0.02 }],
      ['save', hero, testInfo, 'hero.png'],
    ])
  })

  it.each(['ios-safari', 'witness-alpha'])(
    '%s: no baseline comparison, but this run is still captured',
    async (project) => {
      const testInfo = { project: { name: project } }
      await expect(captureHeroPosterEvidence(hero, testInfo, 'hero.png')).resolves.toBe(
        'receipt/hero.png'
      )
      expect(calls).toEqual([['save', hero, testInfo, 'hero.png']])
    }
  )

  it('a failed comparison throws before anything is captured', async () => {
    await expect(
      captureHeroPosterEvidence(hero, { project: { name: 'chromium' } }, 'mismatch.png')
    ).rejects.toThrow('screenshot comparison failed')
    expect(calls.map(([step]) => step)).toEqual(['compare'])
  })
})
