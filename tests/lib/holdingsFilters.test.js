import { describe, expect, it, vi } from 'vitest'
import {
  applyHoldingsFilterStateToSearchParams,
  buildHoldingsFilterModel,
  buildHoldingsIndustryFilterChips,
  buildHoldingsQuickFilterChips,
  createDefaultHoldingsFilterState,
  deriveRetailIntent,
  filterHoldingsByChipState,
  HOLDINGS_FILTER_QUICK_ORDER,
  normalizeHoldingsFilterState,
  readHoldingsFilterStateFromSearch,
} from '../../src/lib/holdingsFilters.js'

describe('lib/holdingsFilters', () => {
  it('derives urgent retail intent and KB-driven risk tags from concentration plus stop-loss pressure', () => {
    const result = deriveRetailIntent(
      { code: '2308', name: '台達電', qty: 1, cost: 100, price: 89 },
      {
        weightsByCode: new Map([['2308', 0.24]]),
        sectorWeights: new Map([['AI/伺服器', 0.52]]),
        eventContextByCode: new Map(),
      },
      {
        code: '2308',
        stockMeta: { industry: 'AI/伺服器', strategy: '成長股', themes: ['AI'] },
        thesis: {
          pillars: [{ id: 'p1', label: 'AI 電源', status: 'on_track' }],
        },
        freshness: { fundamentals: 'fresh', targets: 'fresh' },
      }
    )

    expect(result.intent).toBe('需關注')
    expect(result.riskFlags).toEqual(
      expect.arrayContaining(['singleOver20', 'sectorOver40', 'nearStopLoss'])
    )
    expect(result.tags).toEqual(expect.arrayContaining(['集中度警示', '產業集中', 'AI']))
  })

  it('C1: a missing-price holding is not classified as 近停損 / 賠 / 需關注 from its fabricated -100%', () => {
    // price=0 would otherwise read as at/below the stop and pct=-100 as a loss.
    const holding = {
      code: '6488',
      name: '環球晶',
      qty: 100,
      cost: 600,
      price: 0,
      value: 0,
      pnl: -60000,
      pct: -100,
      integrityIssue: 'missing-price',
      type: '股票',
    }
    const intent = deriveRetailIntent(
      holding,
      { weightsByCode: new Map(), sectorWeights: new Map(), eventContextByCode: new Map() },
      { code: '6488', stockMeta: {}, freshness: {} }
    )
    expect(intent.riskFlags).not.toContain('nearStopLoss') // price=0 isn't a real stop breach
    expect(intent.intent).not.toBe('需關注') // not flagged 需關注 from a fabricated loss/stop

    // The filter-model row's pnlKey must be 'flat', not 'negative' → excluded from 賠 chip.
    const row = buildHoldingsFilterModel({ holdings: [holding] }).rows.find(
      (r) => r.code === '6488'
    )
    expect(row.pnlKey).toBe('flat')
  })

  it('C1: structurally missing price without integrityIssue is also excluded from loss and stop filters', () => {
    const holding = {
      code: '9999',
      name: '未計價股',
      qty: 50,
      cost: 100,
      price: 0,
      value: null,
      pnl: null,
      pct: null,
      type: '股票',
    }

    const intent = deriveRetailIntent(
      holding,
      { weightsByCode: new Map(), sectorWeights: new Map(), eventContextByCode: new Map() },
      { code: '9999', stockMeta: {}, freshness: {} }
    )
    expect(intent.riskFlags).not.toContain('nearStopLoss')
    expect(intent.intent).not.toBe('需關注')

    const row = buildHoldingsFilterModel({ holdings: [holding] }).rows.find(
      (r) => r.code === '9999'
    )
    expect(row.pnlKey).toBe('flat')
  })

  it('marks intact + profitable + fresh holdings with no nearby events as stable', () => {
    const result = deriveRetailIntent(
      { code: '3017', name: '奇鋐', qty: 1, cost: 100, price: 135 },
      {
        weightsByCode: new Map([['3017', 0.14]]),
        sectorWeights: new Map([['AI/伺服器', 0.28]]),
        eventContextByCode: new Map([
          [
            '3017',
            {
              hasUpcomingWeekEvent: false,
              hasNearbyEvent: false,
              hasMonthDividend: false,
              hasRecentNews3d: false,
            },
          ],
        ]),
      },
      {
        code: '3017',
        stockMeta: { industry: 'AI/伺服器', strategy: '成長股', themes: ['AI', '散熱'] },
        thesis: {
          pillars: [{ id: 'p1', label: '散熱主線', status: 'on_track' }],
        },
        freshness: { fundamentals: 'fresh', targets: 'fresh' },
      }
    )

    expect(result.intent).toBe('穩的')
    expect(result.riskFlags).toEqual([])
  })

  it('migrates legacy R141b filter state into the v2 intent/type schema', () => {
    const migrated = normalizeHoldingsFilterState({
      focusedPrimaryKey: 'growth',
      selectedPrimaryKeys: ['growth', 'event'],
      secondaryFilters: {
        all: ['weakened'],
        growth: ['AI/伺服器'],
        event: ['upcoming'],
      },
    })

    expect(migrated.intentKey).toBe('action')
    expect(migrated.filterGroups.type).toEqual(['growth', 'event'])
    expect(migrated.filterGroups.sector).toEqual(['AI/伺服器'])
    expect(migrated.filterGroups.eventWindow).toEqual(['weekEvent'])
    expect(migrated.selectedPrimaryKeys).toEqual(['growth', 'event'])
  })

  it('keeps legacy all-pillars selections at the v2 all-intent instead of collapsing to attention', () => {
    const migrated = normalizeHoldingsFilterState({
      focusedPrimaryKey: 'all',
      selectedPrimaryKeys: [],
      secondaryFilters: {
        all: ['broken', 'weakened', 'intact'],
        growth: [],
        event: [],
      },
    })

    expect(migrated.intentKey).toBe('all')
    expect(migrated.filterGroups).toEqual({
      sector: [],
      type: [],
      eventWindow: [],
      pnl: [],
      risk: [],
      aiSignal: [],
      conviction: [],
      dataStatus: [],
      review: [],
    })
  })

  it('filters holdings with intent + secondary AND search working together', () => {
    const holdings = [
      { code: '2308', name: '台達電', qty: 1, cost: 100, price: 120, value: 120, type: '股票' },
      { code: '3017', name: '奇鋐', qty: 1, cost: 100, price: 96, value: 96, type: '股票' },
      { code: '00637L', name: '滬深300正2', qty: 1, cost: 20, price: 20, value: 20, type: 'ETF' },
    ]
    const holdingDossiers = [
      {
        code: '2308',
        stockMeta: { industry: 'AI/伺服器', strategy: '成長股', themes: ['AI'] },
        thesis: { statement: 'AI 電源與液冷主線', pillars: [{ status: 'on_track' }] },
        freshness: { fundamentals: 'fresh', targets: 'fresh' },
      },
      {
        code: '3017',
        stockMeta: { industry: 'AI/伺服器', strategy: '成長股', themes: ['AI', '散熱'] },
        thesis: { statement: '散熱仍看主線', pillars: [{ status: 'watch' }] },
        freshness: { fundamentals: 'stale', targets: 'fresh' },
      },
    ]
    const filterState = normalizeHoldingsFilterState({
      version: 2,
      intentKey: 'all',
      filterGroups: {
        sector: ['AI/伺服器'],
        type: ['growth'],
        eventWindow: [],
        pnl: [],
        risk: ['stale'],
      },
    })

    const model = buildHoldingsFilterModel({
      holdings,
      holdingDossiers,
      newsEvents: [],
      state: filterState,
      searchQuery: 'AI',
    })
    const visible = filterHoldingsByChipState(model.rows, filterState, 'AI')

    expect(visible.map((item) => item.code)).toEqual(['3017'])
  })

  it('aggregates industry chips and refreshes secondary counts under the selected industry', () => {
    const holdings = [
      {
        code: '2308',
        name: '台達電',
        qty: 1,
        cost: 100,
        price: 120,
        type: '股票',
        industry: '半導體',
      },
      {
        code: '3017',
        name: '奇鋐',
        qty: 1,
        cost: 100,
        price: 96,
        type: '股票',
        industry: '半導體',
      },
      {
        code: '702157',
        name: '華星光元大58購',
        qty: 1000,
        cost: 3.2,
        price: 3.62,
        type: '權證',
        industry: '半導體',
      },
      {
        code: '2881',
        name: '富邦金',
        qty: 1,
        cost: 70,
        price: 74,
        type: '股票',
        industry: '金融',
      },
    ]
    const state = normalizeHoldingsFilterState({
      version: 2,
      intentKey: 'all',
      filterGroups: { sector: ['半導體'], type: [], eventWindow: [], pnl: [], risk: [] },
    })
    const model = buildHoldingsFilterModel({ holdings, holdingDossiers: [], state })

    expect(
      buildHoldingsIndustryFilterChips(model.rows, state).map(({ label, count, active }) => ({
        label,
        count,
        active,
      }))
    ).toEqual([
      { label: '半導體', count: 3, active: true },
      { label: '金融', count: 1, active: false },
    ])
    expect(
      buildHoldingsQuickFilterChips(model.rows, state).map(({ key, count, active }) => ({
        key,
        count,
        active,
      }))
    ).toEqual([
      { key: 'all', count: 3, active: true },
      { key: 'stock', count: 2, active: false },
      { key: 'warrant', count: 1, active: false },
      { key: 'etf', count: 0, active: false },
      { key: 'positive', count: 2, active: false },
      { key: 'negative', count: 1, active: false },
    ])
    // 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.3 — quick chip rail is locked
    // to exactly the six spec tabs (全部 / 個股 / 權證 / ETF / 賺 / 賠).
    // aiBullish / aiBearish / highConviction / dataPending / needsReview
    // remain URL-routable via the filter model but no longer render as
    // chips in the dogfood-facing surface.
    expect(HOLDINGS_FILTER_QUICK_ORDER).toEqual([
      'all',
      'stock',
      'warrant',
      'etf',
      'positive',
      'negative',
    ])
  })

  it('applies industry, type, and P&L as cross-layer AND filters', () => {
    const holdings = [
      {
        code: '2308',
        name: '台達電',
        qty: 1,
        cost: 100,
        price: 120,
        type: '股票',
        industry: '半導體',
      },
      {
        code: '3017',
        name: '奇鋐',
        qty: 1,
        cost: 100,
        price: 96,
        type: '股票',
        industry: '半導體',
      },
      {
        code: '702157',
        name: '華星光元大58購',
        qty: 1000,
        cost: 3.2,
        price: 3.62,
        type: '權證',
        industry: '半導體',
      },
      { code: '2881', name: '富邦金', qty: 1, cost: 70, price: 74, type: '股票', industry: '金融' },
    ]
    const state = normalizeHoldingsFilterState({
      version: 2,
      intentKey: 'all',
      filterGroups: {
        sector: ['半導體'],
        type: ['warrant'],
        eventWindow: [],
        pnl: ['positive'],
        risk: [],
      },
    })
    const model = buildHoldingsFilterModel({ holdings, holdingDossiers: [], state })

    expect(filterHoldingsByChipState(model.rows, state).map((item) => item.code)).toEqual([
      '702157',
    ])
  })

  it('derives AI signal, conviction, fallback, and review filter dimensions from daily data', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 1, cost: 900, price: 990, value: 990, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1, cost: 1300, price: 1220, value: 1220, type: '股票' },
      { code: '2603', name: '長榮', qty: 1, cost: 150, price: 148, value: 148, type: '股票' },
      {
        code: '2881',
        name: '富邦金',
        qty: 1,
        cost: 70,
        price: 82,
        value: 82,
        type: '股票',
        targetPrice: 80,
        asOf: '2026-10-08',
        targetOrigin: {
          kind: 'owner-personal',
          code: '2881',
          value: 80,
          entryPoint: 'personal-target-field',
        },
      },
    ]
    const dailyReport = {
      stockSignalMeta: {
        contractEnabled: true,
        convictionGateStatus: 'ok',
        convictionHighCount: 1,
        convictionGateLimit: 3,
      },
      stockBreakdownRows: [
        {
          code: '2330',
          name: '台積電',
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          aiStatus: 'ok',
          convictionTier: 'high',
        },
        {
          code: '2454',
          name: '聯發科',
          signal: '逆風 · 留意停損',
          rowKind: 'ai',
          aiStatus: 'ok',
          convictionTier: 'medium',
        },
        {
          code: '2603',
          name: '長榮',
          signal: '',
          rowKind: 'fallback',
          signalStatus: 'missing-ai-row',
        },
      ],
    }
    const model = buildHoldingsFilterModel({
      holdings,
      dailyReport,
      reversalConditions: {
        2454: { signal: '跌破月線要復盤' },
      },
    })

    expect(model.rows.find((row) => row.code === '2330')).toMatchObject({
      aiSignalKey: 'bullish',
      convictionKey: 'high',
    })
    expect(model.rows.find((row) => row.code === '2454')).toMatchObject({
      aiSignalKey: 'bearish',
      reviewFlags: ['needsReview'],
    })
    expect(model.rows.find((row) => row.code === '2603')).toMatchObject({
      dataStatusKeys: ['fallback'],
    })
    expect(model.rows.find((row) => row.code === '2881')).toMatchObject({
      reviewFlags: ['needsReview'],
    })

    // 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.3 — quick chip rail no longer
    // renders aiBullish / aiBearish / highConviction / dataPending /
    // needsReview chips. The underlying filterModel selectors still
    // populate `aiSignalKey`, `convictionKey`, `dataStatusKeys`, and
    // `reviewFlags` per-row (assertions above) so URL-driven filters
    // continue to work; the chip-row count map only covers the six
    // canonical labels.
    const quickCounts = Object.fromEntries(
      buildHoldingsQuickFilterChips(model.rows, createDefaultHoldingsFilterState()).map((chip) => [
        chip.key,
        chip.count,
      ])
    )
    expect(Object.keys(quickCounts).sort()).toEqual(
      ['all', 'stock', 'warrant', 'etf', 'positive', 'negative'].sort()
    )
    expect(quickCounts).not.toHaveProperty('aiBullish')
    expect(quickCounts).not.toHaveProperty('aiBearish')
    expect(quickCounts).not.toHaveProperty('highConviction')
    expect(quickCounts).not.toHaveProperty('dataPending')
    expect(quickCounts).not.toHaveProperty('needsReview')

    const bearishState = normalizeHoldingsFilterState({
      version: 2,
      intentKey: 'all',
      filterGroups: {
        sector: [],
        type: [],
        eventWindow: [],
        pnl: [],
        risk: [],
        aiSignal: ['bearish'],
        conviction: [],
        dataStatus: [],
        review: [],
      },
    })
    expect(filterHoldingsByChipState(model.rows, bearishState).map((item) => item.code)).toEqual([
      '2454',
    ])
  })

  it('locks volatility fallback precedence: null falls through, but a real zero wins', () => {
    const buildIntent = (changePct3d) =>
      buildHoldingsFilterModel({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            qty: 1,
            cost: 100,
            price: 100,
            value: 100,
            type: '股票',
            changePct3d,
            changePct: 6,
          },
        ],
      }).rows[0].intentKey

    expect(buildIntent(null)).toBe('attention')
    expect(buildIntent(0)).toBe('all')
  })

  it('uses occurrence dates for event windows and publish dates for news recency', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-24T12:00:00+08:00'))

    try {
      const holdings = [
        {
          code: '4583',
          name: '台灣精銳',
          qty: 1,
          cost: 100,
          price: 120,
          value: 120,
          type: '股票',
        },
        {
          code: '00637L',
          name: '滬深300正2',
          qty: 1,
          cost: 20,
          price: 21,
          value: 21,
          type: 'ETF',
        },
        {
          code: '3017',
          name: '奇鋐',
          qty: 1,
          cost: 100,
          price: 110,
          value: 110,
          type: '股票',
        },
      ]
      const holdingDossiers = [
        {
          code: '4583',
          stockMeta: { industry: '精密機械', strategy: '事件驅動' },
          thesis: { pillars: [{ status: 'on_track' }] },
          freshness: { fundamentals: 'fresh', targets: 'fresh' },
          position: { price: 120 },
        },
      ]
      const newsEvents = [
        {
          id: 'evt-4583-earnings',
          eventType: 'earnings',
          eventDate: '2026-05-24',
          sourceUpdatedAt: '2026-04-24T09:00:00+08:00',
          title: '台灣精銳法說',
          stocks: ['台灣精銳 4583'],
        },
        {
          id: 'evt-00637L-dividend',
          eventType: 'ex-dividend',
          eventDate: '2026-05-20',
          sourceUpdatedAt: '2026-04-24T09:00:00+08:00',
          title: 'ETF 除權息窗口',
          stocks: ['滬深300正2 00637L'],
        },
        {
          id: 'evt-3017-news',
          recordType: 'news',
          source: 'finmind-news',
          publishedAt: '2026-04-23T09:00:00+08:00',
          eventDate: '2026-05-24',
          title: '散熱族群近 3 日新聞',
          stocks: ['奇鋐 3017'],
        },
      ]

      const model = buildHoldingsFilterModel({ holdings, holdingDossiers, newsEvents })
      const rowsByCode = new Map(model.rows.map((row) => [row.code, row]))

      expect(rowsByCode.get('4583')?.eventWindowKeys).not.toContain('weekEvent')
      expect(rowsByCode.get('4583')?.intentKey).toBe('stable')
      expect(rowsByCode.get('00637L')?.eventWindowKeys).not.toContain('monthDividend')
      expect(rowsByCode.get('3017')?.eventWindowKeys).toContain('news3d')
    } finally {
      vi.useRealTimers()
    }
  })

  it('round-trips URL state while preserving unrelated params like stock', () => {
    const state = normalizeHoldingsFilterState({
      version: 2,
      intentKey: 'attention',
      filterGroups: {
        sector: ['AI/伺服器'],
        type: ['growth'],
        eventWindow: [],
        pnl: [],
        risk: ['singleOver20'],
        aiSignal: ['bearish'],
        conviction: ['high'],
        dataStatus: ['fallback'],
        review: ['needsReview'],
      },
    })
    const params = applyHoldingsFilterStateToSearchParams(
      new URLSearchParams('stock=2308'),
      state,
      'AI',
      { activePortfolioId: 'me' }
    )
    const parsed = readHoldingsFilterStateFromSearch(`?${params.toString()}`, {
      activePortfolioId: 'me',
    })

    expect(params.get('stock')).toBe('2308')
    expect(params.get('holdingsPid')).toBe('me')
    expect(parsed.filterState.intentKey).toBe('attention')
    expect(parsed.filterState.filterGroups.sector).toEqual(['AI/伺服器'])
    expect(parsed.filterState.filterGroups.type).toEqual(['growth'])
    expect(parsed.filterState.filterGroups.risk).toEqual(['singleOver20'])
    expect(parsed.filterState.filterGroups.aiSignal).toEqual(['bearish'])
    expect(parsed.filterState.filterGroups.conviction).toEqual(['high'])
    expect(parsed.filterState.filterGroups.dataStatus).toEqual(['fallback'])
    expect(parsed.filterState.filterGroups.review).toEqual(['needsReview'])
    expect(parsed.searchQuery).toBe('AI')
  })

  it('ignores URL filter state when it belongs to a different portfolio', () => {
    const params = new URLSearchParams(
      'holdingsPid=me&intent=attention&sector=AI%2F%E4%BC%BA%E6%9C%8D%E5%99%A8&q=AI'
    )
    const parsed = readHoldingsFilterStateFromSearch(`?${params.toString()}`, {
      activePortfolioId: '9990',
    })

    expect(parsed.hasFilterParams).toBe(false)
    expect(parsed.filterState.intentKey).toBe('all')
    expect(parsed.filterState.filterGroups.sector).toEqual([])
    expect(parsed.searchQuery).toBe('')
  })

  it('defaults to the empty v2 state when given nothing', () => {
    expect(createDefaultHoldingsFilterState()).toMatchObject({
      version: 2,
      intentKey: 'all',
      filterGroups: {
        sector: [],
        type: [],
        eventWindow: [],
        pnl: [],
        risk: [],
        aiSignal: [],
        conviction: [],
        dataStatus: [],
        review: [],
      },
    })
  })

  it('H-14: excludes unquoted warrants from win/loss filter chips to match glance headline counts', () => {
    const holdings = [
      {
        code: '1101',
        name: '甲股',
        qty: 1000,
        cost: 100,
        price: 112,
        dayQuote: { day: '2026-12-24', current: true, price: 112, change: 2 },
      },
      {
        code: '1102',
        name: '乙股',
        qty: 1000,
        cost: 100,
        price: 79,
        dayQuote: { day: '2026-12-24', current: true, price: 79, change: -1 },
      },
      {
        code: '1103',
        name: '丙股',
        qty: 1000,
        cost: 50,
        price: 40,
        dayQuote: { day: '2026-12-24', current: true, price: 40, change: -1 },
      },
      {
        code: '1104',
        name: '丁股',
        qty: 1000,
        cost: 200,
        price: 198,
        dayQuote: { day: '2026-12-24', current: true, price: 198, change: 1 },
      },
      {
        code: '1105',
        name: '戊股',
        qty: 1000,
        cost: 60,
        price: 60,
        dayQuote: { day: '2026-12-24', current: true, price: 60, change: 0 },
      },
      {
        code: '030001',
        name: '權證一',
        type: '權證',
        qty: 10000,
        cost: 1,
        price: 1.5,
        dayQuote: { day: '2026-12-24', current: false, price: null, change: null },
      },
      {
        code: '030002',
        name: '權證二',
        type: '權證',
        qty: 10000,
        cost: 2,
        price: 0.85,
        dayQuote: { day: '2026-12-24', current: false, price: null, change: null },
      },
    ]
    const model = buildHoldingsFilterModel({ holdings, metricMode: 'cumulative' })
    const pnlGroup = model.filterGroups.find((group) => group.key === 'pnl')
    const positiveChip = pnlGroup?.chips.find((chip) => chip.key === 'positive')
    const negativeChip = pnlGroup?.chips.find((chip) => chip.key === 'negative')
    expect(positiveChip?.count).toBe(1)
    expect(negativeChip?.count).toBe(3)
  })

  describe('PD-96 B2: formatted and missing stopLoss / cost in buildHoldingsFilterModel', () => {
    function evaluateWithStopLoss(stopLossValue, { hasStopLossField = true, price = 1050 } = {}) {
      const holding = {
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: '1,000',
        price,
      }
      const thesis = {
        pillars: [{ id: 'p1', label: '先進製程', status: 'on_track' }],
        ...(hasStopLossField ? { stopLoss: stopLossValue } : {}),
      }
      const model = buildHoldingsFilterModel({
        holdings: [holding],
        holdingDossiers: [
          {
            code: '2330',
            stockMeta: { industry: '半導體', strategy: '成長股' },
            thesis,
            freshness: { fundamentals: 'fresh', targets: 'fresh' },
          },
        ],
      })
      return model.rows.find((row) => row.code === '2330')
    }

    it('reads formatted stopLoss "1,080" identically to numeric 1080', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        const formattedRow = evaluateWithStopLoss('1,080', { price: 1050 })
        const numericRow = evaluateWithStopLoss(1080, { price: 1050 })
        expect(formattedRow.intentKey).toBe(numericRow.intentKey)
        expect(formattedRow.riskFlags).toEqual(numericRow.riskFlags)
        expect(formattedRow.riskFlags).toContain('nearStopLoss')
        expect(formattedRow.intentKey).toBe('attention')
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([
      ['missing field', undefined, false],
      ['null', null, true],
      ['empty string', '', true],
      ['em-dash', '—', true],
      ['genuine 0', 0, true],
    ])(
      'falls back to 90%% of cost when stopLoss is %s (breached at 890, safe at 1050)',
      (_label, rawStopLoss, hasStopLossField) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
        try {
          const safeRow = evaluateWithStopLoss(rawStopLoss, { hasStopLossField, price: 1050 })
          expect(safeRow.riskFlags).not.toContain('nearStopLoss')

          const breachedRow = evaluateWithStopLoss(rawStopLoss, { hasStopLossField, price: 890 })
          expect(breachedRow.riskFlags).toContain('nearStopLoss')
          expect(breachedRow.intentKey).toBe('attention')
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it('treats missing/unreadable cost as null rather than coercing to zero（原本就對、不能弄壞）', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-24T07:00:00Z'))
      try {
        for (const badCost of [undefined, null, '', '—']) {
          const holding = {
            code: '2454',
            name: '聯發科',
            qty: 1000,
            price: 1000,
            ...(badCost !== undefined ? { cost: badCost } : {}),
          }
          const model = buildHoldingsFilterModel({
            holdings: [holding],
            holdingDossiers: [
              {
                code: '2454',
                stockMeta: { industry: 'IC設計', strategy: '成長股' },
                thesis: { pillars: [{ id: 'p1', label: 'AI晶片', status: 'on_track' }] },
                freshness: { fundamentals: 'fresh', targets: 'fresh' },
              },
            ],
          })
          expect(model.rows[0].riskFlags).not.toContain('nearStopLoss')
        }
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
