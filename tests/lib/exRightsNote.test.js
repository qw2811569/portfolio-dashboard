// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildExRightsViewModel,
  canFetchExRights,
  formatExRightsNumber,
} from '../../src/lib/exRightsNote.js'

const freshSources = (through = '2026-12-30', from = '2026-07-02') => ({
  twse: { from, through, fetchedAt: '2026-12-30T08:10:00.000Z', ok: true, why: null },
  tpex: { from, through, fetchedAt: '2026-12-30T08:10:00.000Z', ok: true, why: null },
})

const readyState = (
  results,
  { startDate = '2026-07-01', through = '2026-12-30', from = '2026-07-02' } = {}
) => ({
  status: 'ready',
  data: { status: 'ready', startDate, results, sources: freshSources(through, from) },
})

describe('exRightsNote', () => {
  it('formats numbers to at most 4 decimals and strips trailing zeros', () => {
    expect(formatExRightsNumber(3.5)).toBe('3.5')
    expect(formatExRightsNumber(5.0)).toBe('5')
    expect(formatExRightsNumber(0.09401978)).toBe('0.094')
    expect(formatExRightsNumber(50)).toBe('50')
    expect(formatExRightsNumber(1.23456)).toBe('1.2346')
    expect(formatExRightsNumber(null)).toBe('')
  })

  it('Test 5: excludes ex-date equal to startDate and includes the next day', () => {
    const vm = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000, type: '股票' }],
      tradeLog: [],
      displayDate: '2026-12-30',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 3.5,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-13',
            kind: 'cash',
            cashPerShare: 4,
            stockPerThousand: null,
          },
        ],
        { startDate: '2026-08-12', from: '2026-08-13' }
      ),
    })
    expect(vm.rowBadgeByCode.get('2330')).toBe('除息 4 元')
    expect(vm.detailLinesByCode.get('2330')).toEqual(['8/13 除息 4 元，成本沒有扣這筆。'])
  })

  it('Test 6: filters using tradeLog prior-day holding check', () => {
    const holdings = [
      { code: '2330', qty: 1000, type: '股票' }, // bought on ex-date -> 0 before
      { code: '2317', qty: 2000, type: '股票' }, // added 1000 after ex-date -> 1000 before
      { code: '2454', qty: 1000, type: '股票' }, // sold out before, rebought 1000 on ex-date -> 0 before
      { code: '0050', qty: 1000, type: 'ETF' }, // not in tradeLog -> always held
    ]
    const tradeLog = [
      { code: '2330', date: '2026/08/12', action: '買進', qty: 1000 },
      { code: '2317', date: '2026/08/15', action: '買進', qty: 1000 },
      { code: '2454', date: '2026/08/10', action: '賣出', qty: 1000 },
      { code: '2454', date: '2026/08/14', action: '買進', qty: 1000 },
    ]
    const vm = buildExRightsViewModel({
      holdings,
      tradeLog,
      displayDate: '2026-12-30',
      exRightsState: readyState([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 2,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2454',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '0050',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 1,
          stockPerThousand: null,
        },
      ]),
    })
    expect(vm.rowBadgeByCode.has('2330')).toBe(false)
    expect(vm.rowBadgeByCode.get('2317')).toBe('除息 2 元')
    expect(vm.rowBadgeByCode.has('2454')).toBe(false)
    expect(vm.rowBadgeByCode.get('0050')).toBe('除息 1 元')
  })

  it('Test 7: matches every verbatim copy row in the brief', () => {
    const vm = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000, type: '股票' },
        { code: '2317', qty: 1000, type: '股票' },
        { code: '2454', qty: 1000, type: '股票' },
        { code: '0050', qty: 1000, type: 'ETF' },
      ],
      tradeLog: [],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 3.5,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 2,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-09-12',
            kind: 'cash',
            cashPerShare: 3,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2454',
            date: '2026-08-20',
            kind: 'stock',
            cashPerShare: null,
            stockPerThousand: 50,
          },
          {
            market: 'twse',
            code: '0050',
            date: '2026-08-20',
            kind: 'both',
            cashPerShare: 1.5,
            stockPerThousand: 50,
          },
        ],
        { through: '2027-01-04' }
      ),
    })

    // Row badges
    expect(vm.rowBadgeByCode.get('2330')).toBe('除息 3.5 元')
    expect(vm.rowBadgeByCode.get('2317')).toBe('除息共 5 元')
    expect(vm.rowBadgeByCode.get('2454')).toBe('配股')
    expect(vm.rowBadgeByCode.get('0050')).toBe('除權息')

    // Detail lines
    expect(vm.detailLinesByCode.get('2330')).toEqual(['8/12 除息 3.5 元，成本沒有扣這筆。'])
    expect(vm.detailLinesByCode.get('2454')).toEqual(['8/20 配股，每千股配 50 股，股數要自己加。'])
    expect(vm.detailLinesByCode.get('0050')).toEqual([
      '8/20 除權息，現金 1.5 元、每千股配 50 股，成本沒有扣，股數要自己加。',
    ])

    // Cumulative totals: both, cash-only, stock-only
    expect(vm.cumulativeLines).toEqual(['累積損益沒有算進 3 檔的股息；2 檔配過股，股數要自己加。'])

    const cashOnly = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000 },
        { code: '2317', qty: 1000 },
        { code: '2454', qty: 1000 },
      ],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 1,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 2,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2454',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 3,
            stockPerThousand: null,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(cashOnly.cumulativeLines).toEqual(['累積損益沒有算進 3 檔的股息。'])

    const stockOnly = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000 },
        { code: '2317', qty: 1000 },
      ],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-20',
            kind: 'stock',
            cashPerShare: null,
            stockPerThousand: 50,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-08-20',
            kind: 'stock',
            cashPerShare: null,
            stockPerThousand: 100,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(stockOnly.cumulativeLines).toEqual(['2 檔配過股，股數要自己加。'])

    // Unknown cash amount & unknown kind
    const unknowns = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000 },
        { code: '2317', qty: 1000 },
      ],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: null,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-08-20',
            kind: 'unknown',
            cashPerShare: null,
            stockPerThousand: null,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(unknowns.rowBadgeByCode.get('2330')).toBe('除權息')
    expect(unknowns.rowBadgeByCode.get('2317')).toBe('除權息')
    expect(unknowns.detailLinesByCode.get('2330')).toEqual([
      '8/12 除息，金額不知道，成本沒有扣這筆。',
    ])
    expect(unknowns.detailLinesByCode.get('2317')).toEqual(['8/20 除權息，內容不知道。'])

    // Same-day note
    const sameDay = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000 }],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2027-01-04',
            kind: 'cash',
            cashPerShare: 3.5,
            stockPerThousand: null,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(sameDay.todayLines).toEqual(['1/4 有 1 檔除權息，這天的漲跌可能含除權息。'])

    // Aggregate-only
    const agg = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000 }],
      displayDate: '2027-01-04',
      isAggregateOnly: true,
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2027-01-04',
            kind: 'cash',
            cashPerShare: 3.5,
            stockPerThousand: null,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(agg.rowBadgeByCode.size).toBe(0)
    expect(agg.detailLinesByCode.size).toBe(0)
    expect(agg.cumulativeLines).toEqual(['累積損益沒有算進股息和配股。'])
    expect(agg.todayLines).toEqual([])
  })

  it('Test 8: ignores warrants and rights-issue while marking ETFs', () => {
    const vm = buildExRightsViewModel({
      holdings: [
        { code: '030001', qty: 1000, type: '權證' },
        { code: '041234', qty: 1000 },
        { code: '2330', qty: 1000, type: '股票' },
        { code: '0050', qty: 1000 },
      ],
      displayDate: '2026-12-30',
      exRightsState: readyState([
        {
          market: 'twse',
          code: '030001',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 1,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '041234',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 1,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-12',
          kind: 'rights-issue',
          cashPerShare: null,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '0050',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 1.8,
          stockPerThousand: null,
        },
      ]),
    })
    expect(vm.rowBadgeByCode.has('030001')).toBe(false)
    expect(vm.rowBadgeByCode.has('041234')).toBe(false)
    expect(vm.rowBadgeByCode.has('2330')).toBe(false)
    expect(vm.rowBadgeByCode.get('0050')).toBe('除息 1.8 元')
    expect(vm.cumulativeLines).toEqual(['累積損益沒有算進 1 檔的股息。'])
  })

  it('Test 10: emits verbatim status copy for missing, error, stale through, and null startDate', () => {
    const holdings = [{ code: '2330', qty: 1000 }]
    const missing = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: { status: 'missing', data: { status: 'missing' } },
    })
    expect(missing.cumulativeLines).toEqual(['除權息資料還沒收到，累積損益可能少算股息。'])
    expect(missing.todayLines).toEqual(['除權息資料還沒收到，累積損益可能少算股息。'])

    const errored = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: { status: 'error', data: null, error: new Error('HTTP 500') },
    })
    expect(errored.cumulativeLines).toEqual(['除權息資料還沒收到，累積損益可能少算股息。'])

    // 2026-12-30(Wed) -> previous trading day is 2026-12-29(Tue), so 2026-12-28 is stale
    const stale = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: readyState([], { through: '2026-12-28' }),
    })
    expect(stale.cumulativeLines).toEqual(['除權息資料只到 12/28，之後有沒有不知道。'])
    expect(stale.todayLines).toEqual(['除權息資料只到 12/28，之後有沒有不知道。'])

    const nullStart = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: readyState([], { startDate: null, through: '2026-12-30' }),
    })
    expect(nullStart.cumulativeLines).toEqual(['不知道從哪天算起，除權息沒有標。'])
    expect(nullStart.todayLines).toEqual(['不知道從哪天算起，除權息沒有標。'])
  })

  it('Note 1-3: warns when market from is missing or later than startDate+1 while keeping captured badges', () => {
    const holdings = [{ code: '2330', qty: 1000 }]
    const events = [
      {
        market: 'twse',
        code: '2330',
        date: '2026-09-12',
        kind: 'cash',
        cashPerShare: 3.5,
        stockPerThousand: null,
      },
    ]

    const lateFrom = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: readyState(events, {
        startDate: '2026-07-01',
        from: '2026-09-01',
        through: '2026-12-30',
      }),
    })
    expect(lateFrom.rowBadgeByCode.get('2330')).toBe('除息 3.5 元')
    expect(lateFrom.detailLinesByCode.get('2330')).toEqual(['9/12 除息 3.5 元，成本沒有扣這筆。'])
    expect(lateFrom.cumulativeLines).toContain('除權息資料還沒收到，累積損益可能少算股息。')
    expect(lateFrom.todayLines).toContain('除權息資料還沒收到，累積損益可能少算股息。')

    const missingFrom = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-30',
      exRightsState: readyState(events, {
        startDate: '2026-07-01',
        from: null,
        through: '2026-12-30',
      }),
    })
    expect(missingFrom.rowBadgeByCode.get('2330')).toBe('除息 3.5 元')
    expect(missingFrom.cumulativeLines).toContain('除權息資料還沒收到，累積損益可能少算股息。')
    expect(missingFrom.todayLines).toContain('除權息資料還沒收到，累積損益可能少算股息。')
  })

  it('Note 1-4: discloses unknown-content holdings in cumulative summary while keeping unknown-amount cash in dividend segment', () => {
    const unknownOnly = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000 }],
      displayDate: '2026-12-30',
      exRightsState: readyState([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-20',
          kind: 'unknown',
          cashPerShare: null,
          stockPerThousand: null,
        },
      ]),
    })
    expect(unknownOnly.cumulativeLines).toEqual(['1 檔除權息內容不知道。'])

    const cashUnknownAmt = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000 }],
      displayDate: '2026-12-30',
      exRightsState: readyState([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: null,
          stockPerThousand: null,
        },
      ]),
    })
    expect(cashUnknownAmt.cumulativeLines).toEqual(['累積損益沒有算進 1 檔的股息。'])

    const combined = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000 },
        { code: '2317', qty: 1000 },
        { code: '2454', qty: 1000 },
      ],
      displayDate: '2026-12-30',
      exRightsState: readyState([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-20',
          kind: 'stock',
          cashPerShare: null,
          stockPerThousand: 50,
        },
        {
          market: 'twse',
          code: '2454',
          date: '2026-08-25',
          kind: 'unknown',
          cashPerShare: null,
          stockPerThousand: null,
        },
      ]),
    })
    expect(combined.cumulativeLines).toEqual([
      '累積損益沒有算進 1 檔的股息；1 檔配過股，股數要自己加；1 檔除權息內容不知道。',
    ])

    const aggUnknown = buildExRightsViewModel({
      holdings: [{ code: '2330', qty: 1000 }],
      displayDate: '2026-12-30',
      isAggregateOnly: true,
      exRightsState: readyState([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-20',
          kind: 'unknown',
          cashPerShare: null,
          stockPerThousand: null,
        },
      ]),
    })
    expect(aggUnknown.cumulativeLines).toEqual(['累積損益沒有算進股息和配股。'])
    expect(aggUnknown.todayLines).toEqual([])

    const aggNoData = buildExRightsViewModel({
      holdings: [],
      displayDate: '2026-12-30',
      isAggregateOnly: true,
      exRightsState: null,
    })
    expect(aggNoData.cumulativeLines).toEqual(['累積損益沒有算進股息和配股。'])
    expect(aggNoData.todayLines).toEqual([])

    const aggError = buildExRightsViewModel({
      holdings: [],
      displayDate: '2026-12-30',
      isAggregateOnly: true,
      exRightsState: { status: 'error', data: null },
    })
    expect(aggError.cumulativeLines).toEqual(['累積損益沒有算進股息和配股。'])
    expect(aggError.todayLines).toEqual([])
  })

  it('B1/M1: only owner portfolio me in non-aggregate mode can fetch /api/ex-rights', () => {
    expect(canFetchExRights('me', 'owner')).toBe(true)
    expect(canFetchExRights('me', 'retail')).toBe(true)
    expect(canFetchExRights('me', 'insider-compressed')).toBe(false)
    expect(canFetchExRights('p-custom', 'retail')).toBe(false)
    expect(canFetchExRights('p-demo', 'insider-compressed')).toBe(false)
    expect(canFetchExRights('9990', 'insider-compressed')).toBe(false)
  })

  it('M3: skips marking and warns when a holding with an ex-rights event has an unreadable trade entry', () => {
    const vm = buildExRightsViewModel({
      holdings: [
        { code: '2330', qty: 1000 },
        { code: '2317', qty: 1000 },
        { code: '2454', qty: 1000 },
        { code: '0050', qty: 1000 },
      ],
      tradeLog: [
        { code: '2330', action: '買進', date: '01/04', qty: 1000 },
        { code: '2454', action: '賣出', date: '2026-08-10', qty: 'abc' },
        // Held stock with bad trade but NO ex-rights event must NOT trigger warning
        { code: '0050', action: '買進', date: 'bad-date', qty: 1000 },
      ],
      displayDate: '2027-01-04',
      exRightsState: readyState(
        [
          {
            market: 'twse',
            code: '2330',
            date: '2027-01-04',
            kind: 'cash',
            cashPerShare: 3.5,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2317',
            date: '2026-08-12',
            kind: 'cash',
            cashPerShare: 2,
            stockPerThousand: null,
          },
          {
            market: 'twse',
            code: '2454',
            date: '2026-08-20',
            kind: 'stock',
            cashPerShare: null,
            stockPerThousand: 50,
          },
        ],
        { through: '2027-01-04' }
      ),
    })
    expect(vm.rowBadgeByCode.has('2330')).toBe(false)
    expect(vm.detailLinesByCode.has('2330')).toBe(false)
    expect(vm.rowBadgeByCode.has('2454')).toBe(false)
    expect(vm.detailLinesByCode.has('2454')).toBe(false)
    expect(vm.rowBadgeByCode.get('2317')).toBe('除息 2 元')
    expect(vm.todayLines).toEqual([])
    expect(vm.cumulativeLines).toEqual([
      '累積損益沒有算進 1 檔的股息；2 檔成交日期看不懂，除權息沒有標。',
    ])
  })

  it('m2: excludes events after displayDate while keeping them when displayDate is null', () => {
    const events = [
      {
        market: 'twse',
        code: '2330',
        date: '2027-01-04',
        kind: 'cash',
        cashPerShare: 3.5,
        stockPerThousand: null,
      },
    ]
    const holdings = [{ code: '2330', qty: 1000 }]
    const behind = buildExRightsViewModel({
      holdings,
      displayDate: '2026-12-31',
      exRightsState: readyState(events, { through: '2027-01-04' }),
    })
    expect(behind.rowBadgeByCode.has('2330')).toBe(false)
    expect(behind.detailLinesByCode.has('2330')).toBe(false)
    expect(behind.cumulativeLines).toEqual([])
    expect(behind.todayLines).toEqual([])

    const unknownDay = buildExRightsViewModel({
      holdings,
      displayDate: null,
      exRightsState: readyState(events, { through: '2027-01-04' }),
    })
    expect(unknownDay.rowBadgeByCode.get('2330')).toBe('除息 3.5 元')
  })
})
