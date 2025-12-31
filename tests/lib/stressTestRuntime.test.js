import { describe, expect, it } from 'vitest'
import { buildDailyHoldingDossierContext } from '../../src/lib/dossierUtils.js'
import { buildStressTestUserPrompt } from '../../src/lib/promptTemplateCatalog.js'
import {
  buildStressTestRequestBody,
  buildStressTestSnapshot,
  getStressTestText,
} from '../../src/lib/stressTestRuntime.js'

describe('lib/stressTestRuntime', () => {
  it('builds a stress-test snapshot from holdings and dossiers', () => {
    const holdings = [
      { code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 },
      { code: '2454', name: '聯發科', cost: 1200, qty: 500, type: '股票', price: 1180 },
    ]
    const priceMap = {
      2330: { price: 952, yesterday: 948, change: 4, changePct: 0.42 },
      2454: { price: 1182, yesterday: 1190, change: -8, changePct: -0.67 },
    }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, value: 952000, pnl: 52000, pct: 5.78 },
        },
      ],
      [
        '2454',
        {
          code: '2454',
          name: '聯發科',
          position: { qty: 500, cost: 1200, value: 591000, pnl: -9000, pct: -1.5 },
        },
      ],
    ])

    const snapshot = buildStressTestSnapshot({
      holdings,
      priceMap,
      dossierByCode,
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
      buildDailyHoldingDossierContext,
    })

    expect(snapshot.totalValue).toBe(1543000)
    expect(snapshot.changes).toHaveLength(2)
    expect(snapshot.dailyDossiers).toHaveLength(2)
    expect(snapshot.holdingSummary).toContain('股票代碼: 2330')
    expect(snapshot.holdingSummary).toContain('股票名稱: 聯發科')
  })

  it('缺價→假損失: an all-missing-price book yields totalValue null (not 0), so the prompt says 未知 not 約 0 元', () => {
    // Every holding is unpriced (no priceMap quote, resolveHoldingPrice→0). Old code summed
    // `(Number(price)||0)*(qty||0)` = 0 for each → totalValue 0 (finite), so buildStressTestUserPrompt's
    // `totalValueNum == null ? '未知'` guard never fired and the AI was told「總市值約 0 元」as if the book
    // were empty. Now the reduce excludes unpriced legs and emits null when none priced.
    const holdings = [
      { code: '9999', name: '缺價股A', cost: 900, qty: 1000, type: '股票' },
      { code: '8888', name: '缺價股B', cost: 160, qty: 500, type: '股票' },
    ]
    const snapshot = buildStressTestSnapshot({
      holdings,
      priceMap: {}, // no quotes → missing price
      dossierByCode: new Map(),
      resolveHoldingPrice: () => 0, // unresolved price → 0
      getHoldingUnrealizedPnl: () => null,
      getHoldingReturnPct: () => null,
      buildDailyHoldingDossierContext,
    })

    expect(snapshot.totalValue).toBeNull() // NOT 0 (old code) → prompt guard fires
    expect(snapshot.missingPriceCount).toBe(2)

    const body = buildStressTestRequestBody({
      holdingSummary: snapshot.holdingSummary,
      totalValue: snapshot.totalValue,
      missingPriceCount: snapshot.missingPriceCount,
      buildSystemPrompt: () => 'SYSTEM',
      buildUserPrompt: buildStressTestUserPrompt,
    })
    expect(body.userPrompt).toContain('目前組合總市值未知')
    expect(body.userPrompt).toContain('2 檔缺價')
    expect(body.userPrompt).not.toContain('約 0 元')
  })

  it('缺價→假損失: partial-missing book sums only priced legs AND the prompt discloses the excluded count (not labelled as full 總市值)', () => {
    const holdings = [
      { code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 },
      { code: '9999', name: '缺價股', cost: 600, qty: 100, type: '股票' }, // unpriced
    ]
    const snapshot = buildStressTestSnapshot({
      holdings,
      priceMap: { 2330: { price: 950, yesterday: 948, change: 2, changePct: 0.21 } },
      dossierByCode: new Map(),
      resolveHoldingPrice: (holding) => (holding.code === '2330' ? 950 : 0),
      getHoldingUnrealizedPnl: () => null,
      getHoldingReturnPct: () => null,
      buildDailyHoldingDossierContext,
    })
    // priced leg only: 950 * 1000 = 950,000; the unpriced leg is excluded and surfaced as a count.
    expect(snapshot.totalValue).toBe(950000)
    expect(snapshot.missingPriceCount).toBe(1)

    const body = buildStressTestRequestBody({
      holdingSummary: snapshot.holdingSummary,
      totalValue: snapshot.totalValue,
      missingPriceCount: snapshot.missingPriceCount,
      buildSystemPrompt: () => 'SYSTEM',
      buildUserPrompt: buildStressTestUserPrompt,
    })
    // fail-on-old: old code had no missingPriceCount, so the prompt said「約 950,000 元」with no
    // disclosure and labelled the priced subset as the full 總市值. Now it discloses the excluded leg.
    expect(body.userPrompt).toContain('已知約 950,000 元')
    expect(body.userPrompt).toContain('另有 1 檔缺價未納入')
  })

  it('builds request bodies and extracts fallback text safely', () => {
    const body = buildStressTestRequestBody({
      holdingSummary: '股票代碼: 2330',
      totalValue: 1234567,
      buildSystemPrompt: () => 'SYSTEM',
      buildUserPrompt: buildStressTestUserPrompt,
    })

    expect(body).toEqual({
      systemPrompt: 'SYSTEM',
      userPrompt: expect.stringContaining('目前組合總市值約 1,234,567 元'),
      untrustedSlices: [
        {
          field: 'portfolio_holdings',
          text: '股票代碼: 2330',
        },
      ],
    })
    expect(getStressTestText({ content: [{ text: '風險結果' }] }, 'fallback')).toBe('風險結果')
    expect(getStressTestText({}, 'fallback')).toBe('fallback')
  })
})
