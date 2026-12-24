import { describe, it, expect } from 'vitest'
import {
  EMPTY_PORTFOLIO_LISTS,
  LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS,
  buildListsHostFingerprints,
  canonical,
  countPendingListChanges,
  isLegacySampleWatchlistRow,
  isValidPortfolioListsShape,
  legacySampleWatchlistFingerprint,
  mergeLists,
  nextStamp,
  pickActiveThesisForStock,
  prepareRestoreListsPayload,
  stripLegacySampleWatchlist,
} from '../../src/lib/portfolioListsMerge.js'

const FAKE_SAMPLE_WATCHLIST = [
  {
    code: '9901',
    name: '假股一',
    currentPrice: 100,
    entryPrice: 95,
    asOf: null,
    status: '觀察中',
    catalyst: '假催化一',
    scKey: 'warning',
    note: '假備註一',
  },
  {
    code: '9902',
    name: '假股二',
    currentPrice: 50,
    entryPrice: 45,
    asOf: null,
    status: '追蹤中',
    catalyst: '假催化二',
    scKey: 'positive',
    note: '假備註二',
  },
  {
    code: '9903',
    name: '假股三',
    currentPrice: 200,
    entryPrice: 180,
    asOf: null,
    status: '待確認',
    catalyst: '假催化三',
    scKey: 'positive',
    note: '假備註三',
  },
]
const FAKE_SAMPLE_FINGERPRINTS = new Set(
  FAKE_SAMPLE_WATCHLIST.map(legacySampleWatchlistFingerprint)
)

function createPrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function makeLists(overrides = {}) {
  return {
    schemaVersion: 1,
    watchlist: [],
    watchlistDeleted: {},
    tradeLog: [],
    theses: [],
    ...overrides,
  }
}

describe('portfolioListsMerge', () => {
  it('Test #0: stores only hashed fingerprints and strips exact matches while keeping any 1-char edit or stamped row', () => {
    expect(LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS.size).toBe(3)

    const modified = { ...FAKE_SAMPLE_WATCHLIST[0], note: `${FAKE_SAMPLE_WATCHLIST[0].note}!` }
    const stamped = { ...FAKE_SAMPLE_WATCHLIST[1], createdAt: '2026-12-24T00:00:00.000Z' }
    const typed = { ...FAKE_SAMPLE_WATCHLIST[2], type: '股票' }
    const userRow = { code: '9904', name: '假股四', entryPrice: 100, currentPrice: 105 }

    expect(
      FAKE_SAMPLE_WATCHLIST.every((row) =>
        isLegacySampleWatchlistRow(row, FAKE_SAMPLE_FINGERPRINTS)
      )
    ).toBe(true)
    expect(isLegacySampleWatchlistRow(modified, FAKE_SAMPLE_FINGERPRINTS)).toBe(false)
    expect(isLegacySampleWatchlistRow(stamped, FAKE_SAMPLE_FINGERPRINTS)).toBe(false)
    expect(isLegacySampleWatchlistRow(typed, FAKE_SAMPLE_FINGERPRINTS)).toBe(false)

    const stripped = stripLegacySampleWatchlist(
      [...FAKE_SAMPLE_WATCHLIST, modified, userRow],
      FAKE_SAMPLE_FINGERPRINTS
    )
    expect(stripped).toHaveLength(2)
    expect(stripped.map((row) => row.code)).toEqual(['9901', '9904'])

    const merged = mergeLists(
      makeLists({ watchlist: [...FAKE_SAMPLE_WATCHLIST] }),
      EMPTY_PORTFOLIO_LISTS,
      { sampleFingerprints: FAKE_SAMPLE_FINGERPRINTS }
    )
    expect(merged.watchlist).toEqual([])
    expect(merged.watchlistDeleted).toEqual({})
  })

  it('Test #1: randomized merge is commutative, associative, and idempotent with deterministic tie-breaking', () => {
    const rand = createPrng(20261224)
    const codes = ['2330', '2317', '2454', '9901']
    const times = [
      undefined,
      '2026-12-20T01:00:00.000Z',
      '2026-12-20T02:00:00.000Z',
      '2026-12-20T03:00:00.000Z',
    ]

    const pick = (arr) => arr[Math.floor(rand() * arr.length)]
    const randomSide = () => {
      const watchlist = Array.from({ length: Math.floor(rand() * 4) }, () => {
        const updatedAt = pick(times)
        return {
          code: pick(codes),
          name: pick(['A', 'AB', 'ABC']),
          note: pick(['', 'short', 'longer note']),
          ...(updatedAt ? { updatedAt } : {}),
        }
      })
      const watchlistDeleted = {}
      if (rand() > 0.5) watchlistDeleted[pick(codes)] = pick(times.filter(Boolean))
      const theses = Array.from({ length: Math.floor(rand() * 4) }, () => {
        const id = rand() > 0.4 ? pick(['t1', 't2']) : undefined
        const updatedAt = pick(times)
        return {
          ...(id ? { id } : {}),
          stockId: pick(codes),
          reason: pick(['r1', 'longer reason']),
          ...(rand() > 0.5 ? { createdAt: pick(times.filter(Boolean)) } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        }
      })
      const tradeLog = Array.from({ length: Math.floor(rand() * 4) }, () => ({
        ...(rand() > 0.5 ? { id: pick(['1', '2']) } : {}),
        date: pick(['2026-12-01', '2026-12-02', '3/12', '3/15']),
        time: pick(['09:30', '10:10', '13:00', '']),
        action: pick(['買進', '賣出']),
        code: pick(codes),
        qty: pick([1000, 2000]),
        price: pick([100, 200]),
      }))
      return makeLists({ watchlist, watchlistDeleted, tradeLog, theses })
    }

    for (let i = 0; i < 300; i += 1) {
      const a = randomSide()
      const b = randomSide()
      const c = randomSide()
      expect(canonical(mergeLists(a, b))).toBe(canonical(mergeLists(b, a)))
      expect(canonical(mergeLists(mergeLists(a, b), c))).toBe(
        canonical(mergeLists(a, mergeLists(b, c)))
      )
      const ab = mergeLists(a, b)
      expect(canonical(mergeLists(ab, ab))).toBe(canonical(ab))
    }

    // Explicit same-updatedAt tie-breaker: longer JSON wins, regardless of argument order.
    const shortRow = { code: '9901', name: 'A', note: 'x', updatedAt: '2026-12-20T01:00:00.000Z' }
    const longRow = {
      code: '9901',
      name: 'A',
      note: 'much longer note',
      updatedAt: '2026-12-20T01:00:00.000Z',
    }
    expect(
      mergeLists(makeLists({ watchlist: [shortRow] }), makeLists({ watchlist: [longRow] }))
        .watchlist[0].note
    ).toBe('much longer note')
    expect(
      mergeLists(makeLists({ watchlist: [longRow] }), makeLists({ watchlist: [shortRow] }))
        .watchlist[0].note
    ).toBe('much longer note')
  })

  it('Test #2: rename with tombstone prevents old code from resurrecting on merge', () => {
    const oldRow = {
      code: '9901',
      name: 'Old',
      createdAt: '2026-12-20T01:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
    }
    const renamedRow = {
      code: '9902',
      name: 'New',
      createdAt: '2026-12-20T01:00:00.000Z',
      updatedAt: nextStamp(Date.parse('2026-12-20T02:00:00.000Z'), oldRow.updatedAt),
    }
    const tombstone = nextStamp(Date.parse('2026-12-20T02:00:00.000Z'), oldRow.updatedAt)

    const host = makeLists({ watchlist: [oldRow] })
    const renamed = makeLists({
      watchlist: [renamedRow],
      watchlistDeleted: { 9901: tombstone },
    })

    const merged = mergeLists(host, renamed)
    expect(merged.watchlist.map((row) => row.code)).toEqual(['9902'])
    expect(merged.watchlistDeleted['9901']).toBe(tombstone)
  })

  it('Test #3: phone clock 10 minutes slow still wins when editing after seeing desktop version', () => {
    const desktopTime = Date.parse('2026-12-24T05:00:00.000Z')
    const desktopRow = {
      code: '2330',
      name: '台積電',
      note: 'desktop',
      updatedAt: new Date(desktopTime).toISOString(),
    }
    const phoneNow = desktopTime - 10 * 60 * 1000
    const phoneRow = {
      code: '2330',
      name: '台積電',
      note: 'phone',
      updatedAt: nextStamp(phoneNow, desktopRow.updatedAt),
    }

    expect(Date.parse(phoneRow.updatedAt)).toBeGreaterThan(Date.parse(desktopRow.updatedAt))
    const merged = mergeLists(
      makeLists({ watchlist: [desktopRow] }),
      makeLists({ watchlist: [phoneRow] })
    )
    expect(merged.watchlist[0].note).toBe('phone')
  })

  it('Test #4: preserves two distinct id-less trades across devices AND two identical trades on one side', () => {
    const tradeA = {
      date: '2026-12-20',
      time: '09:30',
      action: '買進',
      code: '2330',
      qty: 1000,
      price: 900,
    }
    const tradeB = {
      date: '2026-12-20',
      time: '10:00',
      action: '買進',
      code: '2317',
      qty: 1000,
      price: 200,
    }

    const acrossDevices = mergeLists(
      makeLists({ tradeLog: [tradeA] }),
      makeLists({ tradeLog: [tradeB] })
    )
    expect(acrossDevices.tradeLog).toHaveLength(2)

    const duplicatesSameSide = mergeLists(
      makeLists({ tradeLog: [tradeA, { ...tradeA }] }),
      EMPTY_PORTFOLIO_LISTS
    )
    expect(duplicatesSameSide.tradeLog).toHaveLength(2)
  })

  it('B9: preserves two id-less createdAt-less theses for the same stock with different reasons', () => {
    const t1 = { stockId: '2330', reason: 'reason alpha' }
    const t2 = { stockId: '2330', reason: 'reason beta' }
    const merged = mergeLists(makeLists({ theses: [t1] }), makeLists({ theses: [t2] }))
    expect(merged.theses).toHaveLength(2)
  })

  it('preserves two theses with the same id when stockId differs', () => {
    const t1 = {
      id: 't-dup',
      stockId: '2330',
      reason: 'stock A',
      updatedAt: '2026-12-24T01:00:00.000Z',
    }
    const t2 = {
      id: 't-dup',
      stockId: '2317',
      reason: 'stock B',
      updatedAt: '2026-12-24T02:00:00.000Z',
    }
    const ab = mergeLists(makeLists({ theses: [t1] }), makeLists({ theses: [t2] }))
    const ba = mergeLists(makeLists({ theses: [t2] }), makeLists({ theses: [t1] }))
    expect(ab.theses).toHaveLength(2)
    expect(ba.theses).toHaveLength(2)
    expect(ab.theses.map((t) => t.stockId).sort()).toEqual(['2317', '2330'])
    expect(canonical(ab)).toBe(canonical(ba))
  })

  it('B-T9: sorts yearless dates and same-day times descending without loggedAt', () => {
    const trades = [
      { date: '3/12', time: '', action: '買進', code: '2330', qty: 100, price: 100 },
      { date: '3/15', time: '09:30', action: '買進', code: '2454', qty: 100, price: 100 },
      { date: '3/15', time: '13:00', action: '賣出', code: '2317', qty: 100, price: 100 },
      { date: '3/15', time: '10:10', action: '買進', code: '2330', qty: 100, price: 100 },
      { date: '3/14', time: '', action: '賣出', code: '2317', qty: 100, price: 100 },
      { date: '3/13', time: '', action: '買進', code: '9901', qty: 100, price: 100 },
    ]
    const merged = mergeLists(makeLists({ tradeLog: trades }), EMPTY_PORTFOLIO_LISTS)
    expect(merged.tradeLog.map((t) => `${t.date} ${t.time}`.trim())).toEqual([
      '3/15 13:00',
      '3/15 10:10',
      '3/15 09:30',
      '3/14',
      '3/13',
      '3/12',
    ])
  })

  it('B-T12: reports 0 pending changes when local storage holds only untouched sample rows', () => {
    const localOnlyLegacy = makeLists({ watchlist: [...FAKE_SAMPLE_WATCHLIST] })
    const hostFp = buildListsHostFingerprints(EMPTY_PORTFOLIO_LISTS)
    expect(
      countPendingListChanges(localOnlyLegacy, hostFp, {
        sampleFingerprints: FAKE_SAMPLE_FINGERPRINTS,
      })
    ).toBe(0)
  })

  it('Fix 2: buildListsHostFingerprints stores compact cyrb53 hashes without raw row text', () => {
    const secretMarker = 'UNIQUE-NOTE-CONTENT-MARKER'
    const lists = makeLists({
      watchlist: [
        { code: '2330', name: '台積電', note: secretMarker, updatedAt: '2026-12-24T01:00:00.000Z' },
      ],
      tradeLog: [
        {
          id: 't1',
          date: '2026-12-24',
          time: '09:30',
          action: '買進',
          code: '2330',
          qty: 1000,
          price: 900,
          note: secretMarker,
        },
      ],
      theses: [
        { id: 'th1', stockId: '2330', reason: secretMarker, updatedAt: '2026-12-24T01:00:00.000Z' },
      ],
    })
    const fp = buildListsHostFingerprints(lists)
    const serialized = JSON.stringify(fp)
    expect(serialized).not.toContain(secretMarker)
    for (const field of ['watchlist', 'tradeLog', 'theses']) {
      const values = Object.values(fp[field])
      expect(values).toHaveLength(1)
      expect(values[0]).toMatch(/^[0-9a-f]{14}$/)
    }
    const mutated = makeLists({
      ...lists,
      watchlist: [{ ...lists.watchlist[0], note: `${secretMarker}!` }],
    })
    expect(countPendingListChanges(mutated, fp)).toBe(1)
  })

  it('B-T5: prepareRestoreListsPayload re-stamps rows so deleted watchlist and overwritten thesis recover', () => {
    const backup = makeLists({
      watchlist: [{ code: '9901', name: 'Test', updatedAt: '2026-12-20T01:00:00.000Z' }],
      theses: [
        { id: 't1', stockId: '9901', reason: 'original', updatedAt: '2026-12-20T01:00:00.000Z' },
      ],
    })
    const current = makeLists({
      watchlist: [],
      watchlistDeleted: { 9901: '2026-12-24T01:00:00.000Z' },
      theses: [
        { id: 't1', stockId: '9901', reason: 'corrupted', updatedAt: '2026-12-24T02:00:00.000Z' },
      ],
    })
    const restorePatch = prepareRestoreListsPayload(
      backup,
      current,
      Date.parse('2026-12-24T03:00:00.000Z')
    )
    const afterRestore = mergeLists(current, restorePatch)
    expect(afterRestore.watchlist.map((r) => r.code)).toEqual(['9901'])
    expect(afterRestore.theses[0].reason).toBe('original')
    expect(pickActiveThesisForStock(afterRestore.theses, '9901')?.reason).toBe('original')
  })

  it('validates shape strictly', () => {
    expect(isValidPortfolioListsShape(EMPTY_PORTFOLIO_LISTS)).toBe(true)
    expect(isValidPortfolioListsShape(null)).toBe(false)
    expect(isValidPortfolioListsShape([])).toBe(false)
    expect(isValidPortfolioListsShape({})).toBe(false)
    expect(isValidPortfolioListsShape({ ...EMPTY_PORTFOLIO_LISTS, schemaVersion: 2 })).toBe(false)
    expect(
      isValidPortfolioListsShape({ ...EMPTY_PORTFOLIO_LISTS, watchlistDeleted: { 2330: 123 } })
    ).toBe(false)
  })
})
