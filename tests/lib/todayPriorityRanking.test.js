// @ts-check
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  TODAY_PRIORITY_SIGNAL_KINDS,
  applyTodayPriorityFixtureOverride,
  rankTodayPriority,
} from '../../src/lib/todayPriorityRanking.js'

/**
 * B-014 design PR (full-sweep 2026-05-25): TodayPriorityList ranking
 * contract. These tests lock the signal taxonomy, scoring rules,
 * tie-break order, insider-compressed aggregate mask, empty state,
 * and the fixture override pre-empt — no UI wiring is exercised in
 * this PR.
 */

function makeHolding(code, qty, price, name = code) {
  return { code, name, qty, price, asOf: '2026-10-10', cost: price * 0.8 }
}

function makeDossier(code, overrides = {}) {
  const range = overrides.targetAggregate
  const aggregate = range
    ? {
        ...range,
        avgTarget: range.upperBound,
        firmsCount: 4,
        rateDate: '2026-10-10',
        sourceUrl: 'https://reports.example/range',
        provenance: {
          evidenceKind: 'verified-statistic',
          sampleScope: 'four firms',
          binding: {
            code,
            source: 'https://reports.example/range',
            asOf: '2026-10-10',
            value: range.upperBound,
            sampleCount: 4,
            bounds: { upperBound: range.upperBound, lowerBound: range.lowerBound },
          },
        },
      }
    : null
  return {
    code,
    name: code,
    thesis: null,
    targetAggregate: null,
    freshness: { targets: 'fresh' },
    ...overrides,
    targetAggregate: aggregate,
  }
}

describe('lib/todayPriorityRanking · B-014 design (Wave 4b)', () => {
  it('exposes the canonical 4 signal kinds in scored order', () => {
    expect([...TODAY_PRIORITY_SIGNAL_KINDS]).toEqual([
      'broken-thesis',
      'target-breach',
      'news-impact',
      'stale-data',
    ])
  })

  it('returns an empty snapshot when no holdings supplied', () => {
    const snapshot = rankTodayPriority({})
    expect(snapshot.items).toEqual([])
    expect(snapshot.insiderCompressed).toBe(false)
    expect(typeof snapshot.generatedAt).toBe('string')
  })

  it('returns an empty snapshot when no signals fire (all healthy)', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, 950)],
      holdingDossiers: [makeDossier('2330', { thesis: { pillars: [{ status: 'stable' }] } })],
      totalVal: 95000,
    })
    expect(snapshot.items).toEqual([])
  })

  it('detects a broken-thesis signal and ranks it on the holding', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, 950, '台積電')],
      holdingDossiers: [
        makeDossier('2330', {
          name: '台積電',
          thesis: { pillars: [{ status: 'broken', label: '先進製程毛利率' }] },
        }),
      ],
      totalVal: 95000,
    })
    expect(snapshot.items).toHaveLength(1)
    expect(snapshot.items[0]).toMatchObject({
      code: '2330',
      name: '台積電',
      kind: 'broken-thesis',
      // Wave 4c R2 (hostile-UX C1): softer investor-influencer signal.
      signal: '投資理由亮紅燈',
    })
    expect(snapshot.items[0].evidence).toContain('先進製程毛利率')
  })

  it('detects target-breach when current price crosses upper bound', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2454', 50, 1320, '聯發科')],
      holdingDossiers: [
        makeDossier('2454', {
          name: '聯發科',
          targetAggregate: { upperBound: 1280, lowerBound: 900 },
        }),
      ],
      totalVal: 66000,
    })
    expect(snapshot.items[0]).toMatchObject({
      kind: 'target-breach',
      // Wave 4c R2 (hostile-UX C1): single unified breach phrase;
      // direction lives in evidence so the row chip stays simple.
      signal: '價格跑出目標區',
    })
    expect(snapshot.items[0].evidence).toContain('1320')
    expect(snapshot.items[0].evidence).toContain('1280')
    expect(snapshot.items[0].evidence).toContain('超過')
  })

  it('detects target-breach below lower bound', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2308', 200, 280, '台達電')],
      holdingDossiers: [
        makeDossier('2308', { targetAggregate: { upperBound: 400, lowerBound: 320 } }),
      ],
      totalVal: 56000,
    })
    expect(snapshot.items[0]).toMatchObject({ kind: 'target-breach', signal: '價格跑出目標區' })
    expect(snapshot.items[0].evidence).toContain('跌破')
  })

  it('SWEEP-14 (#27): detects news-impact for a same-code article on real events (no fabricated priorityTier)', () => {
    // Raw newsEvents never carry priorityTier (it is a render-time field). The signal must derive the
    // holding tier from the event's own code — this fixture omits priorityTier entirely.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('3008', 30, 2400, '大立光')],
      holdingDossiers: [makeDossier('3008')],
      newsEvents: [
        {
          code: '3008',
          title: '大立光外資調升評等',
        },
      ],
      totalVal: 72000,
    })
    expect(snapshot.items[0]).toMatchObject({ kind: 'news-impact', signal: '持股有新消息' })
    expect(snapshot.items[0].evidence).toContain('外資調升評等')
  })

  it('SWEEP-14 (#27): a phantom priorityTier does NOT fire news-impact without a real code match', () => {
    // Anti-overfire guard (NOT an old-code regression — old code also returned nothing here because the
    // 2317 event is bucketed under 2317, not the held 3008). Locks that we drive off real code overlap,
    // never a fabricated priorityTier, so a phantom tier on a non-held code can never invent a signal.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('3008', 30, 2400, '大立光')],
      holdingDossiers: [makeDossier('3008')],
      newsEvents: [{ code: '2317', title: '鴻海與別家的新聞', priorityTier: 'holding' }],
      totalVal: 72000,
    })
    expect(snapshot.items.some((item) => item.kind === 'news-impact')).toBe(false)
  })

  it('SWEEP-14 (#27, R2): a suppressed-impact article on a NON-held code stays noise (no news-impact)', () => {
    // classifyNewsPriority returns 'noise' for suppressImpactJudgment events without holding overlap.
    // Locks the noise path so a future classifier refactor cannot leak background commentary into the
    // priority ranker.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('3008', 30, 2400, '大立光')],
      holdingDossiers: [makeDossier('3008')],
      newsEvents: [{ code: '2317', title: '大盤雜訊', suppressImpactJudgment: true }],
      totalVal: 72000,
    })
    expect(snapshot.items.some((item) => item.kind === 'news-impact')).toBe(false)
  })

  it('news-impact reads stock code from ticker/stockCodes/relatedStocks shapes', () => {
    // Mirrors the canonical timeline shapes (B-015 R3 classifier did the same).
    const baseHolding = makeHolding('2330', 100, 950, '台積電')
    const expectSingleHoldingMatch = (events) =>
      rankTodayPriority({
        holdings: [baseHolding],
        holdingDossiers: [makeDossier('2330')],
        newsEvents: events,
        totalVal: 95000,
      })

    for (const shape of [
      { ticker: '2330' },
      { stockCode: '2330' },
      { stockCodes: ['2330'] },
      { stocks: ['2330'] },
      { relatedStocks: [{ code: '2330' }] },
    ]) {
      const snapshot = expectSingleHoldingMatch([{ ...shape, title: '新聞' }])
      expect(snapshot.items).toHaveLength(1)
      expect(snapshot.items[0].kind).toBe('news-impact')
    }
  })

  // R2 (Codex P1): canonical news payloads nest codes inside objects
  // (`stockCodes: [{ code }]`, `stocks: [{ ticker }]`, etc.). R1
  // missed `{ code | stockCode | ticker | id }` extraction on every
  // array-typed field except `relatedStocks` — the classifier in
  // src/lib/newsPanelHelpers.js already handles all of these.
  it('R2: news-impact extracts code from object entries inside stockCodes/stocks (B-015 contract parity)', () => {
    const baseHolding = makeHolding('2330', 100, 950, '台積電')
    const expectMatch = (events) =>
      rankTodayPriority({
        holdings: [baseHolding],
        holdingDossiers: [makeDossier('2330')],
        newsEvents: events,
        totalVal: 95000,
      })

    for (const shape of [
      { stockCodes: [{ code: '2330' }] },
      { stockCodes: [{ ticker: '2330' }] },
      { stockCodes: [{ stockCode: '2330' }] },
      { stockCodes: [{ id: '2330' }] },
      { stocks: [{ code: '2330' }] },
      { stocks: [{ ticker: '2330' }] },
      { stocks: [{ stockCode: '2330' }] },
      { relatedStocks: [{ stockCode: '2330' }] },
    ]) {
      const snapshot = expectMatch([{ ...shape, title: '新聞' }])
      expect(snapshot.items, JSON.stringify(shape)).toHaveLength(1)
      expect(snapshot.items[0].kind).toBe('news-impact')
    }
  })

  it('detects stale-data when freshness.targets is missing/failed', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('5876', 60, 50, '上海商銀')],
      holdingDossiers: [makeDossier('5876', { freshness: { targets: 'missing' } })],
      totalVal: 3000,
    })
    expect(snapshot.items[0]).toMatchObject({ kind: 'stale-data', signal: '目標價還沒補齊' })
  })

  it('higher portfolio weight wins between same-kind signals (multiplier applied)', () => {
    // Both stocks have broken thesis (base 100). 2330 has 80% weight, 2454 has 5%.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 800, 1000, '台積電'), makeHolding('2454', 50, 1000, '聯發科')],
      holdingDossiers: [
        makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'A' }] } }),
        makeDossier('2454', { thesis: { pillars: [{ status: 'broken', label: 'B' }] } }),
      ],
      totalVal: 850000,
    })
    expect(snapshot.items[0].code).toBe('2330')
    expect(snapshot.items[1].code).toBe('2454')
  })

  it('takes top 3 max, with one entry per holding code (no drama-stock dominance)', () => {
    // 2330 has 4 signals firing; 2454 has 1; 3008 has 1; 1101 has 1.
    // Without per-code dedup, all 3 slots would be 2330. With dedup,
    // we get [2330, 2454-or-3008-or-1101, ...] depending on weight.
    const snapshot = rankTodayPriority({
      holdings: [
        makeHolding('2330', 100, 1000, '台積電'),
        makeHolding('2454', 50, 1000, '聯發科'),
        makeHolding('3008', 30, 1000, '大立光'),
        makeHolding('1101', 200, 100, '台泥'),
      ],
      holdingDossiers: [
        makeDossier('2330', {
          thesis: { pillars: [{ status: 'broken', label: 'pillar' }] },
          targetAggregate: { upperBound: 800, lowerBound: 500 },
          freshness: { targets: 'missing' },
        }),
        makeDossier('2454', {
          thesis: { pillars: [{ status: 'broken', label: 'pillar' }] },
        }),
        makeDossier('3008', { targetAggregate: { upperBound: 800 } }),
        makeDossier('1101', { freshness: { targets: 'missing' } }),
      ],
      newsEvents: [{ code: '2330', title: 'news' }],
      totalVal: 235000,
    })
    expect(snapshot.items).toHaveLength(3)
    const codes = snapshot.items.map((item) => item.code)
    expect(new Set(codes).size).toBe(3)
    expect(codes[0]).toBe('2330')
  })

  it('insider-compressed view returns aggregateCounts and empty items (no per-code leak)', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, 1000, '台積電'), makeHolding('2454', 50, 1000, '聯發科')],
      holdingDossiers: [
        makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        makeDossier('2454', { targetAggregate: { upperBound: 500 } }),
      ],
      totalVal: 150000,
      viewMode: 'insider-compressed',
    })
    expect(snapshot.items).toEqual([])
    expect(snapshot.insiderCompressed).toBe(true)
    expect(snapshot.aggregateCounts).toEqual({ 'broken-thesis': 1, 'target-breach': 1 })
  })

  it('insider alias resolves the same way as insider-compressed', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, 1000)],
      holdingDossiers: [
        makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
      ],
      totalVal: 100000,
      viewMode: 'insider',
    })
    expect(snapshot.insiderCompressed).toBe(true)
    expect(snapshot.items).toEqual([])
    expect(snapshot.aggregateCounts).toEqual({ 'broken-thesis': 1 })
  })

  it('zero-quantity watchlist row does NOT fire stale-data (low-material noise filter)', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 0, 950)], // qty=0 → watchlist, not material
      holdingDossiers: [makeDossier('2330', { freshness: { targets: 'missing' } })],
      totalVal: 0,
    })
    expect(snapshot.items).toEqual([])
  })

  it('SWEEP-14 (#53): a HELD but unpriced position (qty>0, price null → weight 0) still fires stale-data', () => {
    // The bug: a missing price forces positionWeight to 0, and the old `weight<=0` guard then suppressed
    // the stale-data signal for exactly the held-but-unpriced holding it should flag. Gate on qty instead.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, null, '台積電')], // held (qty>0) but no resolvable price
      holdingDossiers: [makeDossier('2330', { freshness: { targets: 'missing' } })],
      totalVal: 950000,
    })
    expect(snapshot.items.some((item) => item.kind === 'stale-data')).toBe(true)
    const stale = snapshot.items.find((item) => item.kind === 'stale-data')
    expect(stale).toMatchObject({ kind: 'stale-data', signal: '目標價還沒補齊' })
    expect(stale.weight).toBe(0) // weight genuinely 0; the signal fires on quantity, not weight
  })

  it('SWEEP-14 (#53): a string quantity ("100") passes the canonical numeric gate', () => {
    const snapshot = rankTodayPriority({
      holdings: [{ code: '2330', qty: '100', price: null, name: '台積電' }], // qty as a string
      holdingDossiers: [makeDossier('2330', { freshness: { targets: 'missing' } })],
      totalVal: 950000,
    })
    expect(snapshot.items.some((item) => item.kind === 'stale-data')).toBe(true)
  })

  it('respects deterministic tie-break (score → weight → code alpha)', () => {
    // Two identical broken-thesis signals on equal-weight holdings.
    // Alpha tie-break gives 1101 before 2330.
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, 1000), makeHolding('1101', 100, 1000)],
      holdingDossiers: [
        makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        makeDossier('1101', { thesis: { pillars: [{ status: 'broken', label: 'b' }] } }),
      ],
      totalVal: 200000,
    })
    expect(snapshot.items.map((i) => i.code)).toEqual(['1101', '2330'])
  })
})

describe('lib/todayPriorityRanking · applyTodayPriorityFixtureOverride (Wave 4b)', () => {
  it('returns null when flag is null/undefined (no fixture override)', () => {
    expect(applyTodayPriorityFixtureOverride(null)).toBeNull()
    expect(applyTodayPriorityFixtureOverride(undefined)).toBeNull()
  })

  it('flag=off returns null (UI suppresses the mount)', () => {
    expect(applyTodayPriorityFixtureOverride('off')).toBeNull()
  })

  it('flag=empty returns an empty snapshot (UI shows empty state copy)', () => {
    const snapshot = applyTodayPriorityFixtureOverride('empty')
    expect(snapshot).not.toBeNull()
    expect(snapshot.items).toEqual([])
    expect(snapshot.insiderCompressed).toBe(false)
  })

  it('flag=demo returns 3 deterministic items with all required fields', () => {
    const snapshot = applyTodayPriorityFixtureOverride('demo', {
      now: '2026-05-25T08:00:00.000Z',
    })
    expect(snapshot).not.toBeNull()
    expect(snapshot.items).toHaveLength(3)
    expect(snapshot.generatedAt).toBe('2026-05-25T08:00:00.000Z')
    for (const item of snapshot.items) {
      expect(item).toMatchObject({
        code: expect.any(String),
        name: expect.any(String),
        kind: expect.stringMatching(/^(broken-thesis|target-breach|news-impact|stale-data)$/),
        signal: expect.any(String),
        evidence: expect.any(String),
      })
      expect(typeof item.score).toBe('number')
      expect(typeof item.weight).toBe('number')
    }
  })

  it('flag=demo items are sorted by score desc (deterministic screenshot order)', () => {
    const snapshot = applyTodayPriorityFixtureOverride('demo')
    const scores = snapshot.items.map((item) => item.score)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  // Wave 4c R2 (hostile-UX E2): demo fixture must NOT use real Taiwan
  // stock codes — screenshots taken with `?todayPriority=demo` should
  // never be mistakable for a real user's portfolio.
  it('Wave 4c R2: demo fixture uses anonymised DEMO_* codes, no real Taiwan codes', () => {
    const snapshot = applyTodayPriorityFixtureOverride('demo')
    for (const item of snapshot.items) {
      expect(item.code).toMatch(/^DEMO_/)
      expect(item.name).toContain('範例')
    }
    const allCodes = snapshot.items.map((i) => i.code).join(',')
    expect(allCodes).not.toMatch(/2330|2454|3008/)
  })

  // R2 (Codex P2): full fixture snapshot must be identical across
  // calls without an explicit `options.now`. Without a fixed default
  // `generatedAt`, two same-flag calls returned different objects
  // because `generatedAt` defaulted to `new Date().toISOString()`,
  // breaking screenshot tooling that serializes the full snapshot.
  it('R2: demo fixture snapshot is fully identical across calls without options.now', () => {
    const a = applyTodayPriorityFixtureOverride('demo')
    const b = applyTodayPriorityFixtureOverride('demo')
    expect(a).toEqual(b)
    expect(a.generatedAt).toBe(b.generatedAt)
  })

  it('R2: empty fixture snapshot is fully identical across calls without options.now', () => {
    const a = applyTodayPriorityFixtureOverride('empty')
    const b = applyTodayPriorityFixtureOverride('empty')
    expect(a).toEqual(b)
  })

  it('R2: options.now still overrides the fixed default timestamp', () => {
    const snapshot = applyTodayPriorityFixtureOverride('demo', {
      now: '2027-01-01T00:00:00.000Z',
    })
    expect(snapshot.generatedAt).toBe('2027-01-01T00:00:00.000Z')
  })
})

// Qualification reads have a fixed calendar; future CI dates must not expire this synthetic source.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
})
afterEach(() => vi.useRealTimers())
