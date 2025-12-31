// @ts-check
import { describe, it, expect } from 'vitest'
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'

/** Build a fetchImpl stub that returns a given FinMind JSON payload. */
function stubFetch(payload) {
  return async () => ({
    ok: true,
    status: 200,
    async json() {
      return payload
    },
    async text() {
      return JSON.stringify(payload)
    },
  })
}

describe('finmind-governor · non-array success payload is schema drift, not empty (Codex U1)', () => {
  it('throws when a success payload has a PRESENT but non-array data (never coerces to ok-empty)', async () => {
    const fetchImpl = stubFetch({ status: 200, msg: 'success', data: { schema: 'drifted' } })
    await expect(
      queryFinMindDataset('dividendResult', { code: '2330', startDate: '2025-01-01', endDate: '2025-07-22', fetchImpl })
    ).rejects.toThrow(/non-array data payload/)
  })

  it('a normal array payload returns the rows', async () => {
    const rows = [{ date: '2025-06-01', before_price: 100, after_price: 99 }]
    const fetchImpl = stubFetch({ status: 200, msg: 'success', data: rows })
    const out = await queryFinMindDataset('dividendResult', {
      code: '2330',
      startDate: '2025-01-01',
      endDate: '2025-07-22',
      fetchImpl,
    })
    expect(out).toEqual(rows)
  })

  it('a null/absent data stays a legitimate empty result', async () => {
    const fetchImpl = stubFetch({ status: 200, msg: 'success', data: null })
    const out = await queryFinMindDataset('dividendResult', {
      code: '2330',
      startDate: '2025-01-01',
      endDate: '2025-07-22',
      fetchImpl,
    })
    expect(out).toEqual([])
  })
})
