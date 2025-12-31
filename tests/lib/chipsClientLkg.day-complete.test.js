// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  parseChipsLkgContainer,
  resolveChipsLkgEntry,
  projectChipsOverview,
  encodeChipsLkgContainer,
} from '../../src/lib/chipsClientLkg.js'
import { dayPayload, dayRow, DAY, PRIOR } from '../fixtures/chipsDayDisplay.mjs'
const ID = 'me:2026-09-18:chips-overview-v2:2330|2454'
const request = { requestedCodes: ['2330', '2454'], explicitDay: DAY }
function entry(payload, schemaVersion = 4) {
  return resolveChipsLkgEntry(
    parseChipsLkgContainer({
      raw: JSON.stringify({ schemaVersion, entries: { [ID]: { payload } } }),
    }),
    { cacheIdentity: ID, explicitDay: DAY, incomingDate: DAY }
  ).entry
}
describe('#1385 LKG DC authority', () => {
  it.each([2, 3])(
    'v%s is discarded without migration, v4 DC entry survives the real codec',
    (version) => {
      const old = dayPayload()
      delete old.holdings[0].coreBuild.observations // non-DC shape v3 used to admit
      expect(entry(old, version)).toBeNull()
      const good = dayPayload()
      const projected = projectChipsOverview(good, null, request)
      const raw = encodeChipsLkgContainer(
        parseChipsLkgContainer({ raw: null }),
        ID,
        projected.stored,
        '2026-09-18T10:00:00Z'
      )
      const parsed = parseChipsLkgContainer({ raw })
      expect(parsed.schemaVersion).toBe(4)
      expect(
        resolveChipsLkgEntry(parsed, {
          cacheIdentity: ID,
          explicitDay: DAY,
          incomingDate: DAY,
        }).entry.rows.get('2330').row
      ).toEqual(good.holdings[0])
    }
  )
  it('v4 rejects unverified cached rows and does not persist an unverified incoming row', () => {
    const unverified = dayPayload()
    delete unverified.holdings[0].coreBuild.observations
    unverified.holdings = [unverified.holdings[0]]
    const incoming = dayPayload()
    incoming.holdings = []
    const projection = projectChipsOverview(incoming, entry(unverified), request)
    expect(projection.data.holdings).toEqual([])
    expect(projection.persistable).toBe(false)
    expect(projectChipsOverview(unverified, null, request).stored.payload.holdings).toEqual([])
  })
  it.each([false, true])(
    'LKG keeps original verdict isFallback=%s, and reconstructs rowDays with the newest section day',
    (isFallback) => {
      const cached = dayPayload()
      cached.holdings = [dayRow('2454', PRIOR, isFallback)]
      // An envelope section date is not the owning day of every row.
      cached.provenance.resolvedTradingDay = DAY
      const incoming = dayPayload()
      incoming.holdings = [dayRow()]
      const result = projectChipsOverview(incoming, entry(cached), request)
      expect(result.data.holdings.find((r) => r.code === '2454').isFallback).toBe(isFallback)
      expect(result.stored.payload.holdings.find((r) => r.code === '2454').isFallback).toBe(
        isFallback
      )
      expect(result.data.provenance.resolvedTradingDay).toBe(DAY)
      expect(result.data.meta.sections.holdings.dayCompleteness.rowDays).toEqual({
        2330: DAY,
        2454: PRIOR,
      })
      expect(result.data.meta.sections.holdings.dayCompleteness.awaiting).toEqual(['2454'])
    }
  )
})
it('selected read-error evidence survives rowDays projection; retry controls belong to the current request', () => {
  const cached = dayPayload()
  cached.holdings = [dayRow('2454', PRIOR)]
  cached.meta.sections.holdings.status = 'read-error'
  cached.meta.sections.holdings.dayCompleteness.readErrors = [
    { key: PRIOR, errorCode: 'SNAPSHOT_READ_ERROR' },
  ]
  cached.meta.sections.holdings.dayCompleteness.awaiting = ['stale-request']
  cached.meta.sections.holdings.dayCompleteness.retryAfterSec = 3600
  for (const awaiting of [true, false]) {
    const incoming = dayPayload({ awaiting })
    incoming.holdings = [dayRow()]
    incoming.meta.sections.holdings.dayCompleteness.readErrors = []
    const result = projectChipsOverview(incoming, entry(cached), request)
    const section = result.data.meta.sections.holdings
    expect(section.status).toBe('read-error')
    expect(section.dayCompleteness.readErrors).toEqual([
      { key: PRIOR, errorCode: 'SNAPSHOT_READ_ERROR' },
    ])
    expect(section.dayCompleteness.rowDays).toEqual({ 2330: DAY, 2454: PRIOR })
    expect(section.dayCompleteness.awaiting).toEqual(awaiting ? ['2454'] : undefined)
    expect(section.dayCompleteness.retryAfterSec).toBe(awaiting ? 600 : undefined)
  }
})
