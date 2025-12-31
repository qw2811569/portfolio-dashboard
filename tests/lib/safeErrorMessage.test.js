// @ts-check
import { describe, expect, it } from 'vitest'
import { isAuthLikeError } from '../../src/lib/safeErrorMessage.js'

describe('safeErrorMessage · isAuthLikeError', () => {
  it('matches the reliable primary signals (status + code + keywords)', () => {
    expect(isAuthLikeError({ status: 401 })).toBe(true)
    expect(isAuthLikeError({ status: 403 })).toBe(true)
    expect(isAuthLikeError({ code: 'missing_auth_claim' })).toBe(true)
    expect(isAuthLikeError({ code: 'portfolio_forbidden' })).toBe(true)
    expect(isAuthLikeError({ serverMessage: 'Unauthorized' })).toBe(true)
    expect(isAuthLikeError({ serverMessage: 'Forbidden' })).toBe(true)
    expect(isAuthLikeError({ serverMessage: 'missing or invalid auth claim' })).toBe(true)
  })

  it('SWEEP-21 (#48): matches 401/403 only as a standalone status token, not an embedded digit run', () => {
    // Standalone status codes → auth.
    expect(isAuthLikeError({ serverMessage: 'server returned 401' })).toBe(true)
    expect(isAuthLikeError({ serverMessage: '403 Forbidden' })).toBe(true)
    expect(isAuthLikeError({ serverMessage: 'HTTP/401: token expired' })).toBe(true)
    // Embedded in a larger number → NOT auth (these were false positives on the old bare `401|403`).
    expect(isAuthLikeError({ serverMessage: 'product code 1401 out of stock' })).toBe(false)
    expect(isAuthLikeError({ serverMessage: 'order 40100 failed' })).toBe(false)
    expect(isAuthLikeError({ serverMessage: 'error 40340' })).toBe(false)
    expect(isAuthLikeError({ serverMessage: 'sku 1403 backordered' })).toBe(false)
  })

  it('returns false for unrelated errors and empty input', () => {
    expect(isAuthLikeError({ status: 500, serverMessage: 'internal server error' })).toBe(false)
    expect(isAuthLikeError({ serverMessage: 'network timeout' })).toBe(false)
    expect(isAuthLikeError({})).toBe(false)
    expect(isAuthLikeError()).toBe(false)
  })
})
