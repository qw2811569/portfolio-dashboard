// @ts-check
import { describe, it, expect } from 'vitest'
import { scannerSuite, witnessSuite } from '../fixtures/raw-number-ratchet/run.mjs'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import picomatch from 'picomatch'

describe('raw Number AST policy and actual CI routing', () => {
  it('checks hand-written syntax/binding/reference/count and finite witness oracles', () => {
    expect(scannerSuite().status).toBe('PASS')
    expect(witnessSuite().status).toBe('PASS')
  })
  it('routes every singleton tool/schema/census/fixture/runner diff and preserves immutable base', () => {
    const w = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
    const filter = w.jobs['detect-paths'].steps.find((s) => s.id === 'filter')
    const matches = picomatch(parse(filter.with.filters).dashboard, { dot: true })
    for (const file of [
      'scripts/check-raw-number-ratchet.mjs',
      'scripts/lib/raw-number-inventory.mjs',
      'scripts/lib/raw-number-retirement.mjs',
      'scripts/lib/raw-number-source.mjs',
      'scripts/lib/raw-number-state.mjs',
      'config/raw-number-c-census.json',
      'config/raw-number-ratchet-dispositions.json',
      'tests/fixtures/raw-number-ratchet/run.mjs',
      'tests/fixtures/raw-number-ratchet/scoped.mjs',
      'tests/fixtures/raw-number-ratchet/oracle.mjs',
      'tests/scripts/check-raw-number-ratchet.test.mjs',
      'scripts/test-raw-number-ratchet-mutations.mjs',
      'package.json',
      'package-lock.json',
      '.github/workflows/ci.yml',
    ])
      expect(matches(file), file).toBe(true)
    const step = w.jobs['verify-static'].steps.find((s) => s.id === 'static')
    expect(step.env.RAW_NUMBER_RATCHET_BASE_REF).toBe(
      "${{ github.event_name == 'push' && github.event.before || github.event.pull_request.base.sha || inputs.source_base }}"
    )
    expect(step.run).toContain('node scripts/ci-static-without-launcher.mjs')
    expect(step.run).toContain('npm run check:raw-number-ratchet-closure')
    expect(step.env.RAW_NUMBER_RATCHET_CLOSURE).toBe('${{ inputs.raw_number_closure || false }}')
  })
})
