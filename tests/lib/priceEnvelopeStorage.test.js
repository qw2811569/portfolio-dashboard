import { describe, it, expect, vi } from 'vitest'
import { buildOfficialPriceRows } from '../../src/lib/officialCloseOverlay.js'
import { createPriceAttempt, reconcilePriceEnvelope } from '../../src/lib/priceEnvelope.js'
import {
  readPriceEnvelope,
  writePriceEnvelope,
  PRICE_ENVELOPE_STORAGE_KEY,
} from '../../src/lib/priceEnvelopeStorage.js'
import { officialFixture } from '../fixtures/price-envelope.js'

function record() {
  const rows = buildOfficialPriceRows(officialFixture(), ['2330'])
  const attempt = createPriceAttempt({
    requestId: 'r1',
    generation: 'g1',
    requestedCodes: ['2330'],
    rows,
    settledAt: '2026-10-07T22:01:00+08:00',
  })
  return reconcilePriceEnvelope(null, attempt, { requestId: 'r1', generation: 'g1' })
}
function store() {
  const values = new Map()
  return {
    getItem: vi.fn((key) => values.get(key) || null),
    setItem: vi.fn((key, value) => values.set(key, value)),
  }
}
describe('price envelope atomic shadow storage', () => {
  it('one v2 record write/readback/reload preserves proof and LKG; no legacy mirror', () => {
    const storage = store()
    const value = record()
    expect(writePriceEnvelope(value, storage)).toEqual({ ok: true, record: value, errorCode: null })
    expect(storage.setItem).toHaveBeenCalledTimes(1)
    expect(storage.setItem.mock.calls[0][0]).toBe(PRICE_ENVELOPE_STORAGE_KEY)
    expect(storage.getItem).toHaveBeenCalledWith(PRICE_ENVELOPE_STORAGE_KEY)
    expect(readPriceEnvelope(storage)).toEqual(value)
    expect(readPriceEnvelope(storage).lastComplete.rows['2330'].priceKind).toBe('close')
  })
  it('a rejected single write leaves the previous complete record', () => {
    const storage = store()
    const value = record()
    writePriceEnvelope(value, storage)
    storage.setItem.mockImplementationOnce(() => {
      throw new Error('quota')
    })
    expect(
      writePriceEnvelope(
        { ...value, generation: 'g2', latestAttempt: { ...value.latestAttempt, generation: 'g2' } },
        storage
      ).ok
    ).toBe(false)
    expect(readPriceEnvelope(storage)).toEqual(value)
  })
  it('interrupted/torn/corrupt readback is never acknowledged', () => {
    const storage = store()
    storage.getItem.mockReturnValueOnce(JSON.stringify({ ...record(), generation: 'other' }))
    expect(writePriceEnvelope(record(), storage)).toMatchObject({
      ok: false,
      errorCode: 'PRICE_ENVELOPE_READBACK_MISMATCH',
    })
    storage.getItem.mockReturnValueOnce('{')
    expect(readPriceEnvelope(storage)).toBe(null)
    storage.getItem.mockReturnValueOnce(JSON.stringify({ ...record(), generation: 'other' }))
    expect(readPriceEnvelope(storage)).toBe(null)
  })
  it('reload drops rejected complete proofs while retaining the validated attempt/budget; unknown schema rejects', () => {
    const value = record()
    value.retry = { day: '2026-10-07', attempts: 3, lastAttemptAt: '2026-10-07T22:01:00+08:00' }
    value.lastComplete.rows['2330'].evidence.eligibility.status = 'unverified'
    value.lastVerifiedCandidate.rows['2330'].evidence.eligibility.status = 'unverified'
    const storage = store()
    storage.getItem.mockReturnValue(JSON.stringify(value))
    expect(readPriceEnvelope(storage)).toMatchObject({
      lastComplete: null,
      lastVerifiedCandidate: null,
      retry: { attempts: 3 },
      latestAttempt: { valuationComplete: false },
    })
    storage.getItem.mockReturnValue(JSON.stringify({ ...record(), schemaVersion: 99 }))
    expect(readPriceEnvelope(storage)).toBe(null)
  })
  it('storage getter and readback failures settle without throwing', () => {
    const storage = {
      getItem() {
        throw new Error('blocked')
      },
      setItem() {
        throw new Error('blocked')
      },
    }
    expect(readPriceEnvelope(storage)).toBe(null)
    expect(writePriceEnvelope(record(), storage)).toMatchObject({
      ok: false,
      errorCode: 'PRICE_ENVELOPE_STORAGE_FAILED',
    })
  })
})
