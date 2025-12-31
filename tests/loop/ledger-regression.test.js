// @ts-check
/**
 * Marathon CLASS LEDGER regression gate (CI teeth for scripts/loop/ledger.json).
 *
 * Every entry in the ledger is a bug class that was killed and fenced with a permanent gate (an ESLint
 * rule or a canonical helper + tests). This test fails if any of those fences is removed — e.g. a gate
 * rule deleted from eslint.config.js, or a gate/helper/test file deleted — so the loop's structural
 * protections cannot silently rot. It runs inside the normal vitest suite, so plain CI enforces it.
 */
import { describe, expect, it } from 'vitest'

import { checkLedger } from '../../scripts/loop/regression-check.mjs'

describe('marathon class ledger · regression-check', () => {
  it('keeps every killed-class gate wired (rule enabled at error + gate/helper/test files present)', async () => {
    const { ok, failures, checked } = await checkLedger()
    // Surface exactly which fence broke, not just a boolean.
    expect(failures, failures.join('\n')).toEqual([])
    expect(ok).toBe(true)
    expect(checked).toBeGreaterThanOrEqual(6)
  })
})
