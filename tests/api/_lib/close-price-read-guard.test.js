// @ts-check
import { describe, expect, it } from 'vitest'
import { buildCloseEvidence } from '../../../api/_lib/close-price-evidence.js'
import { certifyClosePriceCandidate } from '../../../api/_lib/close-price-read-guard.js'
const row = { close: 241.5, ts: '2026-06-18T10:00:00+08:00', exchange: 'TSE' }
function snapshot() {
  return {
    date: '2026-06-18',
    asOf: row.ts,
    basis: 'shioaji-raw',
    prices: { 1503: row },
    meta: {
      source: 'shioaji',
      sourceUniverse: 'test',
      collector: 'test',
      collectedAt: '2026-06-18T14:00:00Z',
      universeCount: 1,
      priceCount: 1,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  }
}
describe('read guard separates usability from finality', () => {
  it('legacy missing proof does not invalidate a usable 10:00 snapshot', () => {
    const stored = snapshot()
    const result = certifyClosePriceCandidate(
      { payload: stored, meta: { degraded: true, source: 'local' } },
      stored.date,
      'test'
    )
    expect(result.snapshot).toBe(stored)
    expect(result.storageMeta.degraded).toBe(true)
    expect(result.evidence.rows['1503']).toEqual({
      proof: null,
      eligibility: { status: 'unverified', reason: 'EVIDENCE_MISSING' },
    })
  })
  it('S4 semantic binding refusal leaves price usable; structural corruption still fails', () => {
    const stored = snapshot()
    Object.assign(stored.meta, {
      trackedTotal: 1,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
    })
    stored.meta.closeEvidence = {
      schemaVersion: 1,
      rows: { 1503: buildCloseEvidence('2330', row, stored.date) },
    }
    const result = certifyClosePriceCandidate({ payload: stored }, stored.date, 'test')
    expect(result.snapshot.prices).toEqual({ 1503: row })
    expect(result.evidence.rows['1503'].eligibility.reason).toBe('ROW_MISMATCH')
    stored.meta.closeEvidence.extra = true
    expect(() => certifyClosePriceCandidate({ payload: stored }, stored.date, 'test')).toThrow(
      /schema/
    )
  })
})
