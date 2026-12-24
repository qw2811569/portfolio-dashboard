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

function ownerAttestedTarget(code, target, date = '2026-10-10') {
  const sourceUrl = `https://reports.example/${code}`
  return {
    code,
    firm: '測試券商',
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `test-${code}-${target}`,
      binding: { code, firm: '測試券商', target, reportDate: date, source: sourceUrl },
    },
  }
}

describe('lib/todayPriorityRanking · B-014 design (Wave 4b)', () => {
  it('exposes the canonical 6 signal kinds in scored order', () => {
    expect([...TODAY_PRIORITY_SIGNAL_KINDS]).toEqual([
      'stop-loss',
      'broken-thesis',
      'daily-move',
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
          targets: [ownerAttestedTarget('2454', 1280)],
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
          date: '2026-10-10',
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
      newsEvents: [
        { code: '2317', date: '2026-10-10', title: '鴻海與別家的新聞', priorityTier: 'holding' },
      ],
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
      newsEvents: [
        { code: '2317', date: '2026-10-10', title: '大盤雜訊', suppressImpactJudgment: true },
      ],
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
      const snapshot = expectSingleHoldingMatch([{ ...shape, date: '2026-10-10', title: '新聞' }])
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
      const snapshot = expectMatch([{ ...shape, date: '2026-10-10', title: '新聞' }])
      expect(snapshot.items, JSON.stringify(shape)).toHaveLength(1)
      expect(snapshot.items[0].kind).toBe('news-impact')
    }
  })

  it('D-3: extracts code from "甲股 1101" and blocks news older than 3 days or undated', () => {
    const holding = makeHolding('1101', 100, 100, '甲股')
    const base = {
      holdings: [holding],
      holdingDossiers: [makeDossier('1101')],
      totalVal: 10000,
      now: '2026-12-24T10:00:00+08:00',
    }
    const recentFormatted = rankTodayPriority({
      ...base,
      newsEvents: [{ stocks: ['甲股 1101'], date: '2026-12-24', title: '甲股新消息' }],
    })
    expect(recentFormatted.items).toHaveLength(1)
    expect(recentFormatted.items[0]).toMatchObject({ code: '1101', kind: 'news-impact' })

    const threeDaysAgo = rankTodayPriority({
      ...base,
      newsEvents: [{ stocks: ['甲股 1101'], date: '2026-12-21', title: '三天前消息' }],
    })
    expect(threeDaysAgo.items).toHaveLength(1)

    const fourDaysAgo = rankTodayPriority({
      ...base,
      newsEvents: [{ stocks: ['甲股 1101'], date: '2026-12-20', title: '四天前消息' }],
    })
    expect(fourDaysAgo.items).toEqual([])

    const monthOld = rankTodayPriority({
      ...base,
      newsEvents: [{ stocks: ['1101'], date: '2026-11-24', title: '一個月前消息' }],
    })
    expect(monthOld.items).toEqual([])

    const undated = rankTodayPriority({
      ...base,
      newsEvents: [{ stocks: ['甲股 1101'], title: '沒有日期的新聞' }],
    })
    expect(undated.items).toEqual([])
  })

  it('D-12: ranks stop-loss and sharp daily moves ahead of stale-data and collapses missing targets', () => {
    const snapshot = rankTodayPriority({
      holdings: [
        {
          code: '1101',
          name: '甲股',
          qty: 1000,
          cost: 100,
          price: 105,
          dayQuote: { day: '2026-12-24', current: true, price: 105, change: 6 },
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
          cost: 100,
          price: 81,
          dayQuote: { day: '2026-12-24', current: true, price: 81, change: -1 },
        },
        {
          code: '1104',
          name: '丁股',
          qty: 1000,
          cost: 100,
          price: 100,
          dayQuote: { day: '2026-12-24', current: true, price: 100, change: 0 },
        },
      ],
      holdingDossiers: ['1101', '1102', '1103', '1104'].map((code) =>
        makeDossier(code, { freshness: { targets: 'missing' } })
      ),
      totalVal: 365000,
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(snapshot.items.map((item) => [item.code, item.kind])).toEqual([
      ['1102', 'stop-loss'],
      ['1103', 'stop-loss'],
      ['1101', 'daily-move'],
    ])
    expect(snapshot.items[0].signal).toBe('從買進跌 12% 以上')
    expect(snapshot.staleDataSummary).toEqual({
      count: 4,
      codes: ['1101', '1104', '1103', '1102'],
      names: ['甲股', '丁股', '丙股', '乙股'],
    })
  })

  it('F1-fix-1: ranks tiny-weight stop-loss ahead of huge-weight news-impact', () => {
    const snapshot = rankTodayPriority({
      holdings: [
        {
          code: '1101',
          name: '大部位新聞股',
          qty: 10000,
          cost: 100,
          price: 100,
          dayQuote: { day: '2026-12-24', current: true, price: 100, change: 0 },
        },
        {
          code: '1102',
          name: '小部位停損股',
          qty: 10,
          cost: 100,
          price: 75,
          dayQuote: { day: '2026-12-24', current: true, price: 75, change: -1 },
        },
      ],
      newsEvents: [{ code: '1101', date: '2026-12-24', title: '大新聞' }],
      totalVal: 1000750,
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(snapshot.items.map((item) => [item.code, item.kind])).toEqual([
      ['1102', 'stop-loss'],
      ['1101', 'news-impact'],
    ])
  })

  it('F1-fix-1: sorts stop-loss by loss amount, daily-move by dollar impact, reserves slot 3, and reports overflow', () => {
    const snapshot = rankTodayPriority({
      holdings: [
        // stop-loss 1: loss = (100-80)*100 = 2000
        {
          code: '1101',
          name: '甲停損',
          qty: 100,
          cost: 100,
          price: 80,
          dayQuote: { day: '2026-12-24', current: true, price: 80, change: -1 },
        },
        // stop-loss 2: loss = (100-85)*1000 = 15000 (largest loss → slot 1)
        {
          code: '1102',
          name: '乙停損',
          qty: 1000,
          cost: 100,
          price: 85,
          dayQuote: { day: '2026-12-24', current: true, price: 85, change: -1 },
        },
        // stop-loss 3: loss = (100-70)*200 = 6000 (2nd largest → slot 2)
        {
          code: '1103',
          name: '丙停損',
          qty: 200,
          cost: 100,
          price: 70,
          dayQuote: { day: '2026-12-24', current: true, price: 70, change: -1 },
        },
        // daily-move 1: impact = 6 * 1000 = 6000 (largest → slot 3)
        {
          code: '2330',
          name: '大波動甲',
          qty: 1000,
          cost: 90,
          price: 106,
          dayQuote: { day: '2026-12-24', current: true, price: 106, change: 6 },
        },
        // daily-move 2: impact = 10 * 100 = 1000 (smaller → overflow)
        {
          code: '2317',
          name: '小波動乙',
          qty: 100,
          cost: 90,
          price: 110,
          dayQuote: { day: '2026-12-24', current: true, price: 110, change: 10 },
        },
      ],
      totalVal: 240000,
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(snapshot.items.map((item) => [item.code, item.kind])).toEqual([
      ['1102', 'stop-loss'],
      ['1103', 'stop-loss'],
      ['2330', 'daily-move'],
    ])
    expect(snapshot.overflowSummary).toEqual({
      stopLossCount: 1,
      dailyMoveCount: 1,
      totalCount: 2,
    })

    const masked = rankTodayPriority({
      holdings: [
        { code: '1101', name: '甲停損', qty: 100, cost: 100, price: 80 },
        { code: '1102', name: '乙停損', qty: 1000, cost: 100, price: 85 },
        { code: '1103', name: '丙停損', qty: 200, cost: 100, price: 70 },
        {
          code: '2330',
          name: '大波動甲',
          qty: 1000,
          cost: 90,
          price: 106,
          dayQuote: { day: '2026-12-24', current: true, price: 106, change: 6 },
        },
      ],
      totalVal: 229000,
      viewMode: 'insider-compressed',
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(masked.items).toEqual([])
    expect(masked.overflowSummary).toBeNull()
    expect(masked.aggregateCounts).toEqual({ 'stop-loss': 3, 'daily-move': 1 })
  })

  it('F1-fix-3 M1: stop-loss counts always match across shown + overflow and slot 3 only picks non-stop-loss daily-move', () => {
    for (const stopLossCount of [2, 3, 4, 5]) {
      for (const crashCount of [0, 1, 2]) {
        const stopLossHoldings = Array.from({ length: stopLossCount }, (_, i) => {
          // The crashing ones rank last, so a slot 3 that looks for a daily move would find them.
          const isCrash = i >= stopLossCount - crashCount
          return {
            code: String(1101 + i),
            name: `停損${i + 1}`,
            qty: 1000,
            cost: 100,
            price: 80,
            dayQuote: {
              day: '2026-12-29',
              current: true,
              price: 80,
              change: isCrash ? -8 : -1,
              changePct: isCrash ? -9.1 : -1.2,
            },
          }
        })
        // Without a separate non-stop-loss daily-move holding:
        const withoutSeparate = rankTodayPriority({
          holdings: stopLossHoldings,
          totalVal: stopLossCount * 80000,
          now: '2026-12-30T08:45:00+08:00',
        })
        const shownSL = withoutSeparate.items.filter((item) => item.kind === 'stop-loss').length
        const overflowSL = withoutSeparate.overflowSummary?.stopLossCount ?? 0
        expect(shownSL + overflowSL).toBe(stopLossCount)
        if (crashCount > 0 && stopLossCount <= 3) {
          expect(
            withoutSeparate.items.filter((item) => item.evidence.includes('· 12/29 跌 9.1%'))
          ).toHaveLength(crashCount)
        }

        // With a separate non-stop-loss daily-move holding:
        const withSeparate = rankTodayPriority({
          holdings: [
            ...stopLossHoldings,
            {
              code: '2330',
              name: '非停損大漲',
              qty: 1000,
              cost: 90,
              price: 106,
              dayQuote: {
                day: '2026-12-29',
                current: true,
                price: 106,
                change: 6,
                changePct: 6.0,
              },
            },
          ],
          totalVal: stopLossCount * 80000 + 106000,
          now: '2026-12-30T08:45:00+08:00',
        })
        const shownSL2 = withSeparate.items.filter((item) => item.kind === 'stop-loss').length
        const overflowSL2 = withSeparate.overflowSummary?.stopLossCount ?? 0
        expect(shownSL2 + overflowSL2).toBe(stopLossCount)
        if (stopLossCount >= 3) {
          expect(withSeparate.items[2].code).toBe('2330')
          expect(withSeparate.items[2].kind).toBe('daily-move')
        }
      }
    }
  })

  it.each([
    ['開盤前', '2026-12-30T08:45:00+08:00', '2026-12-29', '12/29 大跌'],
    ['盤中還沒同步', '2026-12-30T10:30:00+08:00', '2026-12-29', '12/29 大跌'],
    ['收盤後', '2026-12-30T14:30:00+08:00', '2026-12-30', '今天大跌'],
    ['週六', '2026-12-26T14:00:00+08:00', '2026-12-24', '12/24 大跌'],
    ['連假後第一天開盤前', '2027-01-04T08:30:00+08:00', '2026-12-31', '12/31 大跌'],
  ])('F1-fix-3 M2 (%s): labels daily-move with quote date', (_label, now, day, expectedSignal) => {
    const snapshot = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1000,
          cost: 90,
          price: 94,
          dayQuote: { day, current: true, price: 94, change: -6, changePct: -6.0 },
        },
      ],
      totalVal: 94000,
      now,
    })
    expect(snapshot.items).toHaveLength(1)
    expect(snapshot.items[0].signal).toBe(expectedSignal)
    expect(snapshot.items[0].evidence).toBe('漲跌幅 -6.00%')
  })

  it('F1-fix-3 M2: omits daily-move when dayQuote.day is missing', () => {
    const snapshot = rankTodayPriority({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: 1000,
          cost: 90,
          price: 94,
          dayQuote: { current: true, price: 94, change: -6, changePct: -6.0 },
        },
      ],
      totalVal: 94000,
      now: '2026-12-30T14:30:00+08:00',
    })
    expect(snapshot.items).toEqual([])
  })

  it('D-12: collapses stale-data into staleDataSummary instead of filling top-3 items', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('5876', 60, 50, '上海商銀')],
      holdingDossiers: [makeDossier('5876', { freshness: { targets: 'missing' } })],
      totalVal: 3000,
    })
    expect(snapshot.items).toEqual([])
    expect(snapshot.staleDataSummary).toEqual({
      count: 1,
      codes: ['5876'],
      names: ['上海商銀'],
    })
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
      newsEvents: [
        { code: '2330', date: '2026-10-10', title: 'news' },
        { code: '1101', date: '2026-10-10', title: '台泥新消息' },
      ],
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
        makeDossier('2454', { targets: [ownerAttestedTarget('2454', 500)] }),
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

  it('SWEEP-14 (#53): a HELD but unpriced position (qty>0, price null → weight 0) still fires stale-data summary', () => {
    const snapshot = rankTodayPriority({
      holdings: [makeHolding('2330', 100, null, '台積電')], // held (qty>0) but no resolvable price
      holdingDossiers: [makeDossier('2330', { freshness: { targets: 'missing' } })],
      totalVal: 950000,
    })
    expect(snapshot.items).toEqual([])
    expect(snapshot.staleDataSummary).toEqual({
      count: 1,
      codes: ['2330'],
      names: ['台積電'],
    })
  })

  it('SWEEP-14 (#53): a string quantity ("100") passes the canonical numeric gate', () => {
    const snapshot = rankTodayPriority({
      holdings: [{ code: '2330', qty: '100', price: null, name: '台積電' }], // qty as a string
      holdingDossiers: [makeDossier('2330', { freshness: { targets: 'missing' } })],
      totalVal: 950000,
    })
    expect(snapshot.staleDataSummary?.count).toBe(1)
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

  it('F1-fix-3: excludes future news, suppresses stop-loss/daily-move when allQuotesStale, and ignores non-current dayQuote', () => {
    const baseHolding = {
      code: '1101',
      name: '甲股',
      qty: 1000,
      cost: 100,
      price: 79,
      dayQuote: { day: '2026-12-24', current: true, price: 79, change: -10, changePct: -11.2 },
    }
    const futureNews = rankTodayPriority({
      holdings: [{ ...baseHolding, price: 100, dayQuote: null }],
      newsEvents: [{ stocks: ['甲股 1101'], date: '2026-12-26', title: '未來日期新聞' }],
      totalVal: 100000,
      now: '2026-12-24T10:00:00+08:00',
    })
    expect(futureNews.items).toEqual([])

    const staleQuotes = rankTodayPriority({
      holdings: [baseHolding],
      allQuotesStale: true,
      totalVal: 79000,
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(staleQuotes.items).toEqual([])

    const nonCurrentDayQuote = rankTodayPriority({
      holdings: [
        {
          code: '1102',
          name: '乙股',
          qty: 1000,
          cost: 100,
          price: 110,
          dayQuote: { day: '2026-12-23', current: false, price: 110, change: 10, changePct: 10 },
        },
      ],
      totalVal: 110000,
      now: '2026-12-24T15:00:00+08:00',
    })
    expect(nonCurrentDayQuote.items).toEqual([])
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
