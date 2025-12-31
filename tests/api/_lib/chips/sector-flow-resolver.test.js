// @vitest-environment node

import { readFile } from 'node:fs/promises'

import { describe, expect, it, vi } from 'vitest'

import {
  classifyVerifiedSectorFlow,
  resolveVerifiedSectorFlow,
  sectorFlowCandidateFromSnapshot,
  SECTOR_FLOW_TIER_LIVE,
  SECTOR_FLOW_TIER_LKG,
  SECTOR_FLOW_TIER_UNAVAILABLE,
} from '../../../../api/_lib/chips/sector-flow-resolver.js'
import { isVerifiedSectorFlow } from '../../../../src/lib/chipsProvenance.js'

function sectorRows(count = 2, amount = 10) {
  return Array.from({ length: count }, (_, index) => ({
    sectorCode: String(20 + index),
    sector: `產業${index + 1}`,
    amt: index % 2 === 0 ? amount : -amount,
  }))
}

function snapshot(date, sectorFlow = null) {
  return {
    date,
    generatedAt: `${date}T14:00:00.000Z`,
    holdings: {},
    sectorFlow,
  }
}

function liveFlow(overrides = {}) {
  return {
    version: 1,
    asOf: '2026-07-24T14:03:02.056Z',
    rows: sectorRows(),
    sectorIndex: { 20: 10, 21: -10 },
    provenance: { coverage: { mode: 'full' } },
    ...overrides,
  }
}

function resolverInput(overrides = {}) {
  return {
    requestedTradingDay: '2026-07-24',
    responseResolvedTradingDay: '2026-07-24',
    responseStatus: 'live',
    listSnapshotDates: vi.fn(async () => []),
    readSnapshot: vi.fn(async () => null),
    ...overrides,
  }
}

describe('sectorFlow owning-snapshot adapter', () => {
  it('uses key===snapshot.date as resolvedTradingDay and never sectorFlow.asOf', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot('2026-07-24', liveFlow()),
      '2026-07-24'
    )

    expect(candidate.resolvedTradingDay).toBe('2026-07-24')
    expect(candidate.asOf).toBe('2026-07-24T14:03:02.056Z')
    expect(isVerifiedSectorFlow(candidate)).toBe(true)
  })

  it('rejects rows owned by a mismatched snapshot date even when asOf is a valid timestamp', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot('2026-07-23', liveFlow()),
      '2026-07-24'
    )

    expect(candidate.resolvedTradingDay).toBeNull()
    expect(isVerifiedSectorFlow(candidate)).toBe(false)
  })
})

describe('sectorFlow six decided intermediate states', () => {
  it('classifies only two sectors as tier1 live', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot('2026-07-24', liveFlow({ rows: sectorRows(2) })),
      '2026-07-24'
    )

    expect(candidate.rows).toHaveLength(2)
    expect(
      classifyVerifiedSectorFlow(candidate, {
        responseResolvedTradingDay: '2026-07-24',
        responseStatus: 'live',
      })
    ).toEqual({ tier: SECTOR_FLOW_TIER_LIVE, status: 'live' })
  })

  it('classifies all-zero rows as tier1 and preserves both 0 and -0', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot(
        '2026-07-24',
        liveFlow({
          rows: [
            { sectorCode: '24', sector: '半導體業', amt: 0 },
            { sectorCode: '17', sector: '金融保險業', amt: -0 },
          ],
        })
      ),
      '2026-07-24'
    )

    expect(
      classifyVerifiedSectorFlow(candidate, {
        responseResolvedTradingDay: '2026-07-24',
        responseStatus: 'live',
      })
    ).toEqual({ tier: SECTOR_FLOW_TIER_LIVE, status: 'live' })
    expect(Object.is(candidate.rows[0].amt, 0)).toBe(true)
    expect(Object.is(candidate.rows[1].amt, -0)).toBe(true)
  })

  it('classifies a verified candidate owned three months earlier as tier2', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot('2026-04-24', liveFlow({ asOf: '2026-04-24T14:00:00.000Z' })),
      '2026-04-24'
    )

    expect(isVerifiedSectorFlow(candidate)).toBe(true)
    expect(
      classifyVerifiedSectorFlow(candidate, {
        responseResolvedTradingDay: '2026-07-24',
        responseStatus: 'live',
      })
    ).toEqual({ tier: SECTOR_FLOW_TIER_LKG, status: 'fallback' })
  })

  it('classifies partially-null sector values as tier1 without coercing null to zero', () => {
    const candidate = sectorFlowCandidateFromSnapshot(
      snapshot(
        '2026-07-24',
        liveFlow({
          rows: [
            { sectorCode: '24', sector: '半導體業', amt: 12 },
            { sectorCode: '17', sector: '金融保險業', amt: null },
          ],
          provenance: { coverage: { mode: 'partial' } },
        })
      ),
      '2026-07-24'
    )

    expect(
      classifyVerifiedSectorFlow(candidate, {
        responseResolvedTradingDay: '2026-07-24',
        responseStatus: 'live',
      })
    ).toEqual({ tier: SECTOR_FLOW_TIER_LIVE, status: 'live' })
    expect(candidate.rows[1].amt).toBeNull()
    expect(candidate.provenance.coverage.mode).toBe('partial')
  })

  it('classifies a different-day market candidate as tier2 for a new portfolio overlay', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-23',
          payload: snapshot(
            '2026-07-23',
            liveFlow({
              heldHero: { inflow: 4, total: 4 },
              rows: sectorRows().map((row) => ({ ...row, held: true })),
            })
          ),
        },
      })
    )

    expect(result.tier).toBe(SECTOR_FLOW_TIER_LKG)
    expect(result.provenance).toMatchObject({
      tier: SECTOR_FLOW_TIER_LKG,
      status: 'degraded',
      resolvedTradingDay: '2026-07-23',
      historyStatus: 'has-history',
      isFallback: true,
    })
    expect(result.sectorFlow.heldHero).toEqual({ inflow: 4, total: 4 })
  })

  it('keeps verified degraded LKG in tier2 with degraded provenance', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-23',
          payload: snapshot(
            '2026-07-23',
            liveFlow({ provenance: { status: 'degraded', coverage: { mode: 'partial' } } })
          ),
          storage: { source: 'gcs', degraded: false },
        },
      })
    )

    expect(result.tier).toBe(SECTOR_FLOW_TIER_LKG)
    expect(result.status).toBe('degraded')
    expect(result.sectorFlow.provenance).toMatchObject({
      tier: SECTOR_FLOW_TIER_LKG,
      status: 'degraded',
      resolvedTradingDay: '2026-07-23',
      coverage: { mode: 'partial' },
      storage: { source: 'gcs', degraded: false },
    })
  })
})

describe('independent sectorFlow authority walk-back', () => {
  it('walks back despite a current holdings snapshot with sectorFlow:null', async () => {
    const current = snapshot('2026-07-24', null)
    const previous = snapshot('2026-07-23', liveFlow())
    const readSnapshot = vi.fn(async (date) => ({
      payload: date === '2026-07-23' ? previous : current,
      storage: { source: 'gcs', degraded: false },
    }))
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-24',
          payload: current,
          storage: { source: 'gcs', degraded: false },
        },
        listSnapshotDates: vi.fn(async () => ['2026-07-23', '2026-07-24']),
        readSnapshot,
      })
    )

    expect(result.tier).toBe(SECTOR_FLOW_TIER_LKG)
    expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-23')
    expect(result.provenance.scannedDates).toEqual(['2026-07-24', '2026-07-23'])
    expect(readSnapshot).toHaveBeenCalledTimes(1)
    expect(readSnapshot).toHaveBeenCalledWith('2026-07-23')
  })

  it('survives the observed five-trading-day producer gap and returns the 07-07 owner', async () => {
    const dates = [
      '2026-07-14',
      '2026-07-13',
      '2026-07-10',
      '2026-07-09',
      '2026-07-08',
      '2026-07-07',
    ]
    const snapshots = new Map(
      dates.map((date) => [date, snapshot(date, date === '2026-07-07' ? liveFlow() : null)])
    )
    const readSnapshot = vi.fn(async (date) => ({ payload: snapshots.get(date) }))
    const result = await resolveVerifiedSectorFlow({
      ...resolverInput(),
      requestedTradingDay: '2026-07-14',
      responseResolvedTradingDay: '2026-07-14',
      seedSnapshot: { keyDate: '2026-07-14', payload: snapshots.get('2026-07-14') },
      listSnapshotDates: vi.fn(async () => dates),
      readSnapshot,
    })

    expect(result.tier).toBe(SECTOR_FLOW_TIER_LKG)
    expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-07')
    expect(result.provenance.scannedDates).toEqual(dates)
    expect(readSnapshot.mock.calls.map(([date]) => date)).toEqual(dates.slice(1))
  })

  it('skips a corrupt inventory candidate, records it, and resolves the older verified owner', async () => {
    const dates = ['2026-07-22', '2026-07-21', '2026-07-15']
    const snapshots = new Map([
      ['2026-07-22', snapshot('2026-07-22', null)],
      ['2026-07-21', snapshot('2026-07-20', liveFlow())],
      ['2026-07-15', snapshot('2026-07-15', liveFlow())],
    ])
    const readSnapshot = vi.fn(async (date) => ({ payload: snapshots.get(date) }))
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        listSnapshotDates: vi.fn(async () => dates),
        readSnapshot,
      })
    )

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_LKG,
      status: 'degraded',
      sectorFlow: {
        resolvedTradingDay: '2026-07-15',
      },
      provenance: {
        resolvedTradingDay: '2026-07-15',
        scannedDates: ['2026-07-24', ...dates],
        failedDate: '2026-07-21',
        errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
        errors: [
          {
            date: '2026-07-21',
            errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
          },
        ],
        skippedCorruptCount: 1,
      },
    })
    expect(readSnapshot.mock.calls.map(([date]) => date)).toEqual(['2026-07-24', ...dates])
  })

  it('also skips a corrupt seed before resolving an older inventory candidate', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-24',
          payload: snapshot('2026-07-23', liveFlow()),
        },
        listSnapshotDates: vi.fn(async () => ['2026-07-24', '2026-07-15']),
        readSnapshot: vi.fn(async () => ({
          payload: snapshot('2026-07-15', liveFlow()),
        })),
      })
    )

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_LKG,
      sectorFlow: { resolvedTradingDay: '2026-07-15' },
      provenance: {
        errors: [
          {
            date: '2026-07-24',
            errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
          },
        ],
        skippedCorruptCount: 1,
      },
    })
  })

  it('sends null/empty rows through the tier3 no-history path', async () => {
    const snapshots = new Map([
      ['2026-07-24', snapshot('2026-07-24', liveFlow({ rows: [] }))],
      ['2026-07-23', snapshot('2026-07-23', liveFlow({ rows: null }))],
    ])
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: { keyDate: '2026-07-24', payload: snapshots.get('2026-07-24') },
        listSnapshotDates: vi.fn(async () => [...snapshots.keys()]),
        readSnapshot: vi.fn(async (date) => ({ payload: snapshots.get(date) })),
      })
    )

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_UNAVAILABLE,
      status: 'unavailable',
      sectorFlow: null,
      provenance: {
        tier: SECTOR_FLOW_TIER_UNAVAILABLE,
        resolvedTradingDay: null,
        historyStatus: 'zero-history',
        reason: 'no-verified-sector-history',
        scannedDates: ['2026-07-24', '2026-07-23'],
      },
    })
  })

  it('routes an owning key/date mismatch to tier3 history-unknown', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-24',
          payload: snapshot('2026-07-23', liveFlow()),
        },
      })
    )

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_UNAVAILABLE,
      sectorFlow: null,
      provenance: {
        historyStatus: 'unknown',
        reason: 'history-read-error',
        failedDate: '2026-07-24',
        errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
      },
    })
  })

  it('keeps inventory read failure distinct from proven no-history', async () => {
    const error = Object.assign(new Error('GCS list unavailable'), { code: 'GCS_LIST_FAILED' })
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: {
          keyDate: '2026-07-24',
          payload: snapshot('2026-07-24', null),
        },
        listSnapshotDates: vi.fn(async () => {
          throw error
        }),
      })
    )

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_UNAVAILABLE,
      sectorFlow: null,
      provenance: {
        historyStatus: 'unknown',
        reason: 'history-read-error',
        errorCode: 'SECTOR_FLOW_HISTORY_READ_ERROR',
      },
    })
  })

  it('returns tier3 when the latest rows are 25 calendar days outside 20-day authority', async () => {
    const fixture = JSON.parse(
      await readFile(
        new URL('../../../fixtures/chips-sector-flow-temporal-gap-2026-07.json', import.meta.url),
        'utf8'
      )
    )
    expect(fixture).toHaveLength(31)
    const requestedTradingDay = fixture.at(-1).date
    const latestRowsDate = fixture.findLast((entry) => entry.rows > 0).date
    expect(
      (Date.parse(`${requestedTradingDay}T00:00:00Z`) - Date.parse(`${latestRowsDate}T00:00:00Z`)) /
        86_400_000
    ).toBe(25)

    const snapshots = new Map(
      fixture.map((entry) => [
        entry.date,
        snapshot(entry.date, entry.rows > 0 ? liveFlow({ rows: sectorRows(entry.rows) }) : null),
      ])
    )
    const readSnapshot = vi.fn(async (date) => ({ payload: snapshots.get(date) }))
    const result = await resolveVerifiedSectorFlow({
      ...resolverInput(),
      requestedTradingDay,
      responseResolvedTradingDay: requestedTradingDay,
      seedSnapshot: {
        keyDate: requestedTradingDay,
        payload: snapshots.get(requestedTradingDay),
      },
      listSnapshotDates: vi.fn(async () => fixture.map((entry) => entry.date)),
      readSnapshot,
    })

    expect(result).toMatchObject({
      tier: SECTOR_FLOW_TIER_UNAVAILABLE,
      sectorFlow: null,
      provenance: {
        historyStatus: 'zero-history',
        reason: 'no-verified-sector-history',
      },
    })
    expect(result.provenance.scannedDates).toHaveLength(20)
    expect(readSnapshot).not.toHaveBeenCalledWith(latestRowsDate)
  })
})

describe('real 30-day producer manifest replay', () => {
  it('keeps legacy lineage unconfirmed: tier1=0 / tier2=29 / tier3=1 (holiday request rejected) under the shared 20-calendar-day retention', async () => {
    const manifest = JSON.parse(
      await readFile(
        new URL(
          '../../../fixtures/chips-sector-flow-replay-2026-06-15_2026-07-24.json',
          import.meta.url
        ),
        'utf8'
      )
    )
    expect(manifest).toHaveLength(30)
    expect(manifest.filter((entry) => entry.rows > 0)).toHaveLength(20)

    const snapshots = new Map(
      manifest
        .filter((entry) => entry.snapshot !== false)
        .map((entry) => [
          entry.date,
          snapshot(
            entry.date,
            entry.rows > 0
              ? liveFlow({
                  asOf: `${entry.date}T14:03:02.056Z`,
                  rows: sectorRows(entry.rows),
                })
              : null
          ),
        ])
    )
    const counts = { tier1: 0, tier2: 0, tier3: 0 }
    const degradedLkgResults = []
    const rejectedRequests = []

    for (const entry of manifest) {
      const result = await resolveVerifiedSectorFlow({
        requestedTradingDay: entry.date,
        responseResolvedTradingDay: entry.date,
        responseStatus: 'live',
        seedSnapshot: snapshots.has(entry.date)
          ? {
              keyDate: entry.date,
              payload: snapshots.get(entry.date),
              storage: entry.storage ?? null,
            }
          : null,
        listSnapshotDates: async () => [...snapshots.keys()],
        readSnapshot: async (date) => ({
          payload: snapshots.get(date) ?? null,
          storage: entry.storage ?? null,
        }),
      })
      counts[result.tier] += 1
      if (result.tier === 'tier3')
        rejectedRequests.push({ day: entry.date, history: result.provenance.historyStatus })
      if (entry.storage?.degraded === true) {
        degradedLkgResults.push({
          requestedTradingDay: entry.date,
          tier: result.tier,
          status: result.status,
          storageDegraded: result.provenance.storage?.degraded,
        })
      }
    }

    console.info(
      `[sector-flow-replay] tier1=${counts.tier1} tier2=${counts.tier2} tier3=${counts.tier3}`
    )
    expect(degradedLkgResults).toEqual([
      {
        requestedTradingDay: '2026-07-08',
        tier: SECTOR_FLOW_TIER_LKG,
        status: 'degraded',
        storageDegraded: true,
      },
      {
        requestedTradingDay: '2026-07-09',
        tier: SECTOR_FLOW_TIER_LKG,
        status: 'degraded',
        storageDegraded: true,
      },
    ])
    expect(counts).toEqual({ tier1: 0, tier2: 29, tier3: 1 })
    expect(rejectedRequests).toEqual([{ day: '2026-06-19', history: 'unknown' }])
  })
})

function compactAttempt(day, status = 'ok', id = 'A') {
  return {
    schemaVersion: 1,
    attemptId: id,
    requestedTradingDay: day,
    attemptedAt: `${day}T08:00:00.000Z`,
    completedAt: `${day}T08:01:00.000Z`,
    status,
    isPartial: status === 'ok' ? false : status === 'partial' ? true : null,
    failedStage: status === 'failed' ? 'build' : null,
    errors: [],
    sources: {
      catalog: 'twse:t187ap03_L',
      close: 'finmind:TaiwanStockPrice',
      institutional: 'twse:T86',
    },
  }
}
function pairedSnapshot(day, latest = compactAttempt(day), build = compactAttempt(day)) {
  return {
    ...snapshot(
      day,
      liveFlow({
        asOf: '2030-01-01T00:00:00.000Z',
        provenance: {
          buildResult: build,
          coverage: { mode: build.status === 'unknown' ? 'unknown' : 'full' },
        },
      })
    ),
    sectorFlowSource: latest,
  }
}

describe('#1296 retained authority and attempt contracts', () => {
  it('includes the first retained date, excludes the previous date and future, and bounds even seed candidates', async () => {
    const snapshots = new Map([
      ['2026-07-08', pairedSnapshot('2026-07-08')],
      ['2026-07-07', pairedSnapshot('2026-07-07')],
      ['2026-07-28', pairedSnapshot('2026-07-28')],
    ])
    const read = vi.fn(async (day) => snapshots.get(day) ?? null)
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        requestedTradingDay: '2026-07-27',
        seedSnapshot: { keyDate: '2026-07-28', payload: snapshots.get('2026-07-28') },
        listSnapshotDates: async () => [...snapshots.keys()],
        readSnapshot: read,
      })
    )
    expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-08')
    expect(result.provenance.scannedDates).toEqual(['2026-07-27', '2026-07-08'])
    expect(read.mock.calls.map(([day]) => day)).toEqual(['2026-07-27', '2026-07-08'])
    snapshots.delete('2026-07-08')
    const excluded = await resolveVerifiedSectorFlow(
      resolverInput({
        requestedTradingDay: '2026-07-27',
        seedSnapshot: { keyDate: '2026-07-07', payload: snapshots.get('2026-07-07') },
        listSnapshotDates: async () => [...snapshots.keys()],
        readSnapshot: read,
      })
    )
    expect(excluded.sectorFlow).toBeNull()
    expect(excluded.provenance.historyStatus).toBe('zero-history')
  })

  it('sorts the full inventory newest-first and does not let an older seed win', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: { keyDate: '2026-07-10', payload: pairedSnapshot('2026-07-10') },
        listSnapshotDates: async () => ['2026-07-10', '2026-07-21', '2026-07-23', '2026-07-21'],
        readSnapshot: async (day) => (day === '2026-07-24' ? snapshot(day) : pairedSnapshot(day)),
      })
    )
    expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-23')
    expect(result.sectorFlow.asOf).toBe('2030-01-01T00:00:00.000Z')
    expect(result.provenance.scannedDates).toEqual(['2026-07-24', '2026-07-23'])
  })

  it.each(['bad-key', '2026-02-30'])(
    'malformed inventory %s retains a D−3 verified pair with inventory unknown, never zero',
    async (badDay) => {
      const day = '2026-07-21'
      const read = vi.fn(async (candidateDay) =>
        candidateDay === day ? pairedSnapshot(day) : null
      )
      const result = await resolveVerifiedSectorFlow(
        resolverInput({
          listSnapshotDates: async () => [badDay, day],
          readSnapshot: read,
        })
      )
      expect(result.sectorFlow).not.toBeNull()
      expect(result.sectorFlow.resolvedTradingDay).toBe(day)
      expect(result.sectorFlow.provenance.buildResult).toEqual(compactAttempt(day))
      expect(result.provenance).toMatchObject({
        tier: 'tier2',
        status: 'degraded',
        historyStatus: 'unknown',
        errors: [{ date: null, errorCode: 'SECTOR_FLOW_INVENTORY_READ_ERROR' }],
        scannedDates: ['2026-07-24', day],
      })
      expect(read.mock.calls.map(([candidateDay]) => candidateDay)).toEqual(['2026-07-24', day])
      expect(JSON.stringify(result)).not.toContain(badDay)
    }
  )

  it.each(['bad-key', '2026-02-30'])(
    'malformed inventory %s without a pair remains unknown, never zero',
    async (badDay) => {
      const read = vi.fn(async () => null)
      const result = await resolveVerifiedSectorFlow(
        resolverInput({
          listSnapshotDates: async () => [badDay, '2026-07-21'],
          readSnapshot: read,
        })
      )
      expect(result.sectorFlow).toBeNull()
      expect(result.provenance).toMatchObject({
        tier: 'tier3',
        historyStatus: 'unknown',
        reason: 'history-read-error',
        errors: [{ date: null, errorCode: 'SECTOR_FLOW_INVENTORY_READ_ERROR' }],
        scannedDates: ['2026-07-24', '2026-07-21'],
      })
      expect(read.mock.calls.map(([candidateDay]) => candidateDay)).toEqual([
        '2026-07-24',
        '2026-07-21',
      ])
      expect(JSON.stringify(result)).not.toContain(badDay)
    }
  )

  it('continues after read errors to another verified pair, preserving history unknown', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        listSnapshotDates: async () => ['2026-07-23', '2026-07-22'],
        readSnapshot: async (day) => {
          if (day === '2026-07-23') throw new Error('sensitive URL')
          return day === '2026-07-22' ? pairedSnapshot(day) : null
        },
      })
    )
    expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-22')
    expect(result.provenance).toMatchObject({
      tier: 'tier2',
      status: 'degraded',
      historyStatus: 'unknown',
      errors: [{ date: '2026-07-23', errorCode: 'SECTOR_FLOW_HISTORY_READ_ERROR' }],
    })
    expect(JSON.stringify(result)).not.toContain('sensitive URL')
  })

  it.each(['list-error', 'incomplete-list', 'read-error'])(
    '%s never becomes zero history',
    async (mode) => {
      const result = await resolveVerifiedSectorFlow(
        resolverInput({
          listSnapshotDates: async () => {
            if (mode === 'list-error') throw new Error('list error')
            if (mode === 'incomplete-list') return { dates: [], complete: false }
            return ['2026-07-23']
          },
          readSnapshot: async (day) => {
            if (mode === 'read-error' && day === '2026-07-23') throw new Error('read error')
            return null
          },
        })
      )
      expect(result.sectorFlow).toBeNull()
      expect(result.provenance.historyStatus).toBe('unknown')
      expect(result.provenance.reason).toBe('history-read-error')
    }
  )

  it('list failure can serve a seed pair degraded, with unknown inventory and confirmed latest separately', async () => {
    const result = await resolveVerifiedSectorFlow(
      resolverInput({
        seedSnapshot: { keyDate: '2026-07-24', payload: pairedSnapshot('2026-07-24') },
        listSnapshotDates: async () => {
          throw new Error('list error')
        },
      })
    )
    expect(result.provenance).toMatchObject({
      tier: 'tier2',
      status: 'degraded',
      historyStatus: 'unknown',
      latestAttemptStatus: 'ok',
      candidateSource: { attemptId: 'A' },
    })
  })

  it.each(['failed', 'empty', 'skipped', 'invalid', 'missing', 'different-build'])(
    'same-day %s latest keeps A pair degraded',
    async (status) => {
      const day = '2026-07-24'
      const latest =
        status === 'missing'
          ? null
          : status === 'invalid'
            ? { status: 'ok' }
            : compactAttempt(day, status === 'different-build' ? 'ok' : status, 'B')
      const result = await resolveVerifiedSectorFlow(
        resolverInput({
          seedSnapshot: { keyDate: day, payload: pairedSnapshot(day, latest) },
        })
      )
      expect(result.provenance).toMatchObject({
        tier: 'tier2',
        status: 'degraded',
        candidateSource: { attemptId: 'A' },
      })
      expect(result.provenance.latestAttemptStatus).toBe(
        ['missing', 'invalid'].includes(status)
          ? 'unknown'
          : status === 'different-build'
            ? 'ok'
            : status
      )
      expect(result.sectorFlow.provenance.buildResult.attemptId).toBe('A')
    }
  )

  it.each(['ok', 'partial', 'unknown'])(
    'new %s window build is tier1 with matching latest, preserving completeness axis',
    async (status) => {
      const day = '2026-07-24'
      const build = compactAttempt(day, status)
      const result = await resolveVerifiedSectorFlow(
        resolverInput({
          seedSnapshot: { keyDate: day, payload: pairedSnapshot(day, build, build) },
        })
      )
      expect(result.provenance.tier).toBe('tier1')
      expect(result.provenance.latestAttemptStatus).toBe(status)
      expect(result.sectorFlow.provenance.buildResult).toEqual(build)
    }
  )
})

it('invalid trading-day candidate yields to the next eligible inventory pair', async () => {
  const result = await resolveVerifiedSectorFlow(
    resolverInput({
      listSnapshotDates: async () => ['2026-07-19', '2026-07-17'],
      readSnapshot: async (day) => (day === '2026-07-24' ? snapshot(day) : pairedSnapshot(day)),
    })
  )
  expect(result.sectorFlow.resolvedTradingDay).toBe('2026-07-17')
  expect(result.provenance.tier).toBe('tier2')
  expect(result.provenance.scannedDates).toEqual(['2026-07-24', '2026-07-19', '2026-07-17'])
  expect(result.provenance.errors).toContainEqual({
    date: '2026-07-19',
    errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
  })
})
it.each([null, 'bad', '2026-07-25', '2026-02-30', '2026-02-17'])(
  'invalid request %s is history unknown without reading inventory',
  async (requestedTradingDay) => {
    const listSnapshotDates = vi.fn(async () => ['2026-07-24'])
    const result = await resolveVerifiedSectorFlow(
      resolverInput({ requestedTradingDay, listSnapshotDates })
    )
    expect(result.sectorFlow).toBeNull()
    expect(result.provenance.historyStatus).toBe('unknown')
    expect(listSnapshotDates).not.toHaveBeenCalled()
  }
)
