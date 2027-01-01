// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import handler, {
  normalizeInstitutionalData,
  TWSE_INSTITUTIONAL_TIMEOUT_MS,
} from '../../api/twse-institutional.js'
import { DEFAULT_OFFICIAL_TIMEOUT_MS } from '../../src/lib/dataAdapters/twseOfficialUtils.js'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

describe('api/twse-institutional timeout hardening', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('RC1: the server deadline stays below the official/risk client deadline', () => {
    // Fail-on-old: v3/v4 used 8000ms, longer than the client (DEFAULT_OFFICIAL_TIMEOUT_MS = 6000ms).
    expect(TWSE_INSTITUTIONAL_TIMEOUT_MS).toBeLessThan(DEFAULT_OFFICIAL_TIMEOUT_MS)
  })

  it('RC1: bounds the upstream T86 call with an AbortSignal timeout', async () => {
    global.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ data: [] }) })
    const res = createMockResponse()
    // Use a distinct date per test so the in-memory cache never short-circuits the fetch.
    await handler({ method: 'GET', query: { date: '20260601' } }, res)

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(global.fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('RC1: a timeout collapses to a stable detail — the raw DOMException must not leak', async () => {
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    })
    global.fetch.mockRejectedValueOnce(timeoutErr)
    const res = createMockResponse()
    await handler({ method: 'GET', query: { date: '20260602' } }, res)

    // The 500 is intentional (adapter's fallback contract), but the detail must be stable, not the raw abort text.
    expect(res.statusCode).toBe(500)
    expect(res.payload.detail).toBe('upstream timeout')
    // Fail-on-old: the catch returned err.message directly, leaking the raw DOMException into the response.
    expect(JSON.stringify(res.payload)).not.toContain('The operation was aborted')
  })

  it("keeps malformed net as null while preserving a real string '0'", () => {
    const normalized = normalizeInstitutionalData(
      {
        data: [
          ['外資總計', '', '1,000', '900', 'not-a-number'],
          ['投信總計', '', '0', '0', '0'],
          ['自營商總計', '', '200', '100', '100'],
        ],
      },
      '20260724'
    )

    expect(normalized.institutions).toEqual({
      foreign: { buy: 1000, sell: 900, net: null },
      investment: { buy: 0, sell: 0, net: 0 },
      dealer: { buy: 200, sell: 100, net: 100 },
    })
    expect(normalized.summary).toEqual({
      totalNet: null,
      netBuyCount: null,
    })
  })

  it('PD-105 m2: computes totalNet through institutionalRowNetShares when all three institutions are present', async () => {
    const complete = normalizeInstitutionalData(
      {
        data: [
          ['外資總計', '', '2,000', '1,000', '1,000'],
          ['投信總計', '', '500', '300', '200'],
          ['自營商總計', '', '100', '150', '-50'],
        ],
      },
      '20260724'
    )
    expect(complete.summary).toEqual({ totalNet: 1150, netBuyCount: 2 })

    // Missing dealer row -> null (canonical institutionalRowNetShares completeness rule)
    const partial = normalizeInstitutionalData(
      {
        data: [
          ['外資總計', '', '2,000', '1,000', '1,000'],
          ['投信總計', '', '500', '300', '200'],
        ],
      },
      '20260724'
    )
    expect(partial.summary).toEqual({ totalNet: null, netBuyCount: null })

    // Prove delegation to canonical institutionalRowNetShares
    vi.resetModules()
    const sentinel = vi.fn(() => 9999)
    vi.doMock('../../src/lib/institutionalUnits.js', async (importOriginal) => {
      const actual = await importOriginal()
      return { ...actual, institutionalRowNetShares: sentinel }
    })
    try {
      const { normalizeInstitutionalData: normalizeWithMock } =
        await import('../../api/twse-institutional.js')
      const res = normalizeWithMock(
        {
          data: [
            ['外資總計', '', '2,000', '1,000', '1,000'],
            ['投信總計', '', '500', '300', '200'],
            ['自營商總計', '', '100', '150', '-50'],
          ],
        },
        '20260724'
      )
      expect(sentinel).toHaveBeenCalledWith({ foreign: 1000, investment: 200, dealer: -50 })
      expect(res.summary.totalNet).toBe(9999)
    } finally {
      vi.doUnmock('../../src/lib/institutionalUnits.js')
      vi.resetModules()
    }
  })
})
