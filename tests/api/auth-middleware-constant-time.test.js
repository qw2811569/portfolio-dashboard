// B2a QA (Codex-as-Qwen §4 gap 1): pin the #15 internal-token compare's security properties.
// The no-early-return property is proven DIRECTLY via the injectable `compare` seam of
// matchesAnyAcceptedToken (a spy proves every candidate is compared even after a match) — mocking the
// Node builtin `timingSafeEqual` across the module boundary is unreliable in vitest, so the seam is the
// observable proof instead. The remaining tests pin the end-to-end accept/reject/no-throw behavior.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isAuthorizedApiRequest,
  matchesAnyAcceptedToken,
} from '../../api/_lib/auth-middleware.js'

const ORIGINAL_ENV = { ...process.env }

// Three DISTINCT tokens of identical byte length (so the length guard admits each to timingSafeEqual).
const TOKEN_A = 'aaaaaaaaaaaaaaaa' // BRIDGE_INTERNAL_TOKEN (first candidate)
const TOKEN_B = 'bbbbbbbbbbbbbbbb' // BRIDGE_AUTH_TOKEN (middle candidate)
const TOKEN_C = 'cccccccccccccccc' // CRON_SECRET (last candidate)

function bearer(token) {
  // production so the VITEST bypass is closed and the internal-token path is actually exercised
  return { headers: { host: '127.0.0.1:3000', authorization: `Bearer ${token}` } }
}

describe('api/_lib/auth-middleware · #15 timing-safe internal token compare', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.NODE_ENV = 'production'
    process.env.VITEST = '1'
    process.env.BRIDGE_INTERNAL_TOKEN = TOKEN_A
    process.env.BRIDGE_AUTH_TOKEN = TOKEN_B
    process.env.CRON_SECRET = TOKEN_C
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  // Every candidate slot is checked: a token matching the FIRST, MIDDLE, or LAST accepted token all
  // authenticate. If any slot were skipped, one of these would fail.
  it.each([
    ['first', TOKEN_A],
    ['middle', TOKEN_B],
    ['last', TOKEN_C],
  ])('authenticates a token that matches the %s accepted candidate', (_slot, token) => {
    expect(isAuthorizedApiRequest(bearer(token))).toBe(true)
  })

  it('rejects an equal-length token that matches no candidate', () => {
    expect(isAuthorizedApiRequest(bearer('zzzzzzzzzzzzzzzz'))).toBe(false)
  })

  // The length guard (`tokenBuffer.length === presentedBuffer.length && timingSafeEqual(...)`) is what
  // makes timingSafeEqual safe — a raw timingSafeEqual on unequal-length buffers throws RangeError.
  it('rejects a length-mismatched token without throwing a RangeError', () => {
    expect(() => isAuthorizedApiRequest(bearer('too-short'))).not.toThrow()
    expect(isAuthorizedApiRequest(bearer('too-short'))).toBe(false)
    expect(() => isAuthorizedApiRequest(bearer(`${TOKEN_A}-way-too-long-extra`))).not.toThrow()
    expect(isAuthorizedApiRequest(bearer(`${TOKEN_A}-way-too-long-extra`))).toBe(false)
  })

  it('rejects an empty / oversized / unicode bearer without throwing or hanging', () => {
    expect(isAuthorizedApiRequest(bearer(''))).toBe(false)
    expect(() => isAuthorizedApiRequest(bearer('好'.repeat(8192)))).not.toThrow()
    expect(isAuthorizedApiRequest(bearer('好'.repeat(8192)))).toBe(false)
  })

  it('accepts an exact unicode-byte token and rejects a same-byte-length wrong one', () => {
    // 8 CJK chars = 24 UTF-8 bytes. Exact match authenticates; a same-byte-length different value does not.
    process.env.BRIDGE_INTERNAL_TOKEN = '一二三四五六七八'
    expect(isAuthorizedApiRequest(bearer('一二三四五六七八'))).toBe(true)
    expect(isAuthorizedApiRequest(bearer('八七六五四三二一'))).toBe(false)
  })
})

describe('matchesAnyAcceptedToken · no-early-return seam (#15)', () => {
  it('compares EVERY accepted token even when the FIRST candidate matches (no early return)', () => {
    const compare = vi.fn((token, presented) => token === presented)
    expect(matchesAnyAcceptedToken('a', ['a', 'b', 'c'], compare)).toBe(true)
    // A short-circuiting `.some()` would stop at the first match (1 call); the constant-time fold
    // compares all three. This is the direct, observable proof of the no-early-return property.
    expect(compare).toHaveBeenCalledTimes(3)
  })

  it('compares EVERY accepted token when NONE match (no leak of match position)', () => {
    const compare = vi.fn((token, presented) => token === presented)
    expect(matchesAnyAcceptedToken('z', ['a', 'b', 'c'], compare)).toBe(false)
    expect(compare).toHaveBeenCalledTimes(3)
  })

  it('matches a candidate in any position (first / middle / last)', () => {
    expect(matchesAnyAcceptedToken('a', ['a', 'b', 'c'])).toBe(true)
    expect(matchesAnyAcceptedToken('b', ['a', 'b', 'c'])).toBe(true)
    expect(matchesAnyAcceptedToken('c', ['a', 'b', 'c'])).toBe(true)
    expect(matchesAnyAcceptedToken('a', [])).toBe(false)
  })

  it('default compare is timing-safe: length mismatch rejects without throwing', () => {
    expect(matchesAnyAcceptedToken('abcd', ['abcd'])).toBe(true)
    expect(() => matchesAnyAcceptedToken('ab', ['abcd'])).not.toThrow()
    expect(matchesAnyAcceptedToken('ab', ['abcd'])).toBe(false)
  })
})
