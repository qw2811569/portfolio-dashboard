// @ts-check
import { describe, expect, it } from 'vitest'
import {
  STOCK_SIGNALS_BATCH_SIZE,
  buildBatchTargetContextLines,
  buildProactiveStockSignalsRequest,
  buildStockSignalsBatchRequest,
  chunkStockSignalTargets,
} from '../../src/lib/stockSignalsBatch.js'
import { STOCK_SIGNAL_CONVICTION_HIGH_LIMIT } from '../../src/lib/stockSignalContract.js'

describe('chunkStockSignalTargets', () => {
  it('exposes the default batch size of 3', () => {
    expect(STOCK_SIGNALS_BATCH_SIZE).toBe(3)
  })

  it('splits 20 targets into 7 batches with a smaller tail', () => {
    const targets = Array.from({ length: 20 }, (_, idx) => ({ code: String(2000 + idx) }))
    const batches = chunkStockSignalTargets(targets)
    expect(batches).toHaveLength(7)
    expect(batches.slice(0, 6).every((batch) => batch.length === 3)).toBe(true)
    expect(batches[6]).toHaveLength(2)
  })

  it('honours an explicit batch size', () => {
    const targets = Array.from({ length: 10 }, (_, idx) => ({ code: String(2000 + idx) }))
    expect(chunkStockSignalTargets(targets, 5)).toHaveLength(2)
    expect(chunkStockSignalTargets(targets, 4)).toHaveLength(3)
  })

  it('returns an empty array when targets are empty or non-array', () => {
    expect(chunkStockSignalTargets([])).toEqual([])
    expect(chunkStockSignalTargets(null)).toEqual([])
    expect(chunkStockSignalTargets(undefined)).toEqual([])
  })

  it('falls back to the default batch size for non-positive inputs', () => {
    const targets = [{ code: '2330' }, { code: '2454' }]
    expect(chunkStockSignalTargets(targets, 0)).toHaveLength(1)
    expect(chunkStockSignalTargets(targets, -3)).toHaveLength(1)
    expect(chunkStockSignalTargets(targets, NaN)).toHaveLength(1)
  })
})

describe('buildStockSignalsBatchRequest', () => {
  const batch = [
    { code: '2330', name: '台積電', type: 'stock' },
    { code: '2454', name: '聯發科', type: 'stock' },
    { code: '705200', name: '加百裕國票58購01', type: '權證' },
  ]

  it('produces a focused system prompt with the whitelist labels', () => {
    const req = buildStockSignalsBatchRequest({ batchTargets: batch })
    expect(req.systemPrompt).toContain('STOCK_SIGNALS')
    expect(req.systemPrompt).toContain('順風 · 加碼有理')
    expect(req.systemPrompt).toContain('穩 · 按計畫檢查')
    expect(req.systemPrompt).toContain('熱 · 不建議追價')
    expect(req.systemPrompt).toContain('逆風 · 留意停損')
    expect(req.systemPrompt).toContain('危險 · 建議停損')
  })

  it('lists the batch targets in the user prompt with code + name + type', () => {
    const req = buildStockSignalsBatchRequest({
      batchTargets: batch,
      today: '2026/05/12',
      marketContextText: '加權守住季線',
      holdingSummaryText: '20 檔 · 大盤共識看多',
    })
    expect(req.userPrompt).toContain('今日：2026/05/12')
    expect(req.userPrompt).toContain('<market_context>\n加權守住季線\n</market_context>')
    expect(req.userPrompt).toContain('<holding_summary>\n20 檔 · 大盤共識看多\n</holding_summary>')
    expect(req.userPrompt).toContain('- 2330 台積電 (stock)')
    expect(req.userPrompt).toContain('- 2454 聯發科 (stock)')
    expect(req.userPrompt).toContain('- 705200 加百裕國票58購01 (權證)')
    expect(req.userPrompt).toContain('<batch_targets>')
    expect(req.userPrompt).toContain('</batch_targets>')
  })

  it('omits optional sections when not provided', () => {
    const req = buildStockSignalsBatchRequest({ batchTargets: batch })
    expect(req.userPrompt).not.toContain('今日：')
    expect(req.userPrompt).not.toContain('<market_context>')
    expect(req.userPrompt).not.toContain('<holding_summary>')
  })

  it('filters out targets without a code', () => {
    const req = buildStockSignalsBatchRequest({
      batchTargets: [{ code: '2330', name: '台積電' }, { code: '', name: '空' }, null, undefined],
    })
    expect(req.userPrompt).toContain('- 2330 台積電')
    expect(req.userPrompt).not.toMatch(/- $/m)
  })

  it('returns a small focused max-token budget (smaller than the full daily call)', () => {
    const req = buildStockSignalsBatchRequest({ batchTargets: batch })
    expect(req.maxTokens).toBeLessThan(3000)
    expect(req.maxTokens).toBeGreaterThan(400)
    expect(req.allowThinking).toBe(false)
  })

  it('handles empty target list gracefully', () => {
    const req = buildStockSignalsBatchRequest({ batchTargets: [] })
    expect(req.systemPrompt).toContain('STOCK_SIGNALS')
    expect(req.userPrompt).toContain('<batch_targets>')
    expect(req.userPrompt).toContain('</batch_targets>')
  })

  it('Z2: indents per-target contextLines under each batch target', () => {
    const req = buildStockSignalsBatchRequest({
      batchTargets: [
        {
          code: '2330',
          name: '台積電',
          contextLines:
            '價 950 · 今日 +1.06%\n營收2026/04 YoY +25.6% MoM +3.1%\n法人5日 外資+800 投信+250',
        },
      ],
    })
    expect(req.userPrompt).toContain('- 2330 台積電')
    expect(req.userPrompt).toContain('  價 950 · 今日 +1.06%')
    expect(req.userPrompt).toContain('  營收2026/04')
    expect(req.userPrompt).toContain('  法人5日 外資+800')
    expect(req.userPrompt).toContain('signal 用「穩 · 按計畫檢查」並在 missingData 列缺口名稱')
  })

  it('hardens the batch system prompt against AI不確定 hedging', () => {
    const req = buildStockSignalsBatchRequest({
      batchTargets: [
        {
          code: '8227',
          name: '巨有科技',
          contextLines: 'ROE 不可計算（季度資料不對齊）\n資產負債表 unpublished',
        },
      ],
    })

    expect(req.systemPrompt).toContain('【最高優先級紀律】')
    expect(req.systemPrompt).toContain('verdict 嚴禁出現「AI不確定」/「AI 不確定」字面')
    expect(req.systemPrompt).toContain('請改寫具體事實')
    expect(req.systemPrompt).toContain('ROE 因季別不對齊不可計算')
    expect(req.systemPrompt).toContain('寫「AI不確定」= 不誠實 = 違反契約')
  })

  it('also hardens the proactive STOCK_SIGNALS prompt against the same hedge', () => {
    const req = buildProactiveStockSignalsRequest([
      {
        code: '8227',
        name: '巨有科技',
        contextLines: '缺營業CF\nROE 不可計算（季度資料不對齊）',
      },
    ])

    expect(req.systemPrompt).toContain('【最高優先級紀律】')
    expect(req.systemPrompt).toContain('不要 hedge')
  })
})

describe('buildBatchTargetContextLines', () => {
  it('summarizes a stock with full FinMind dossier', () => {
    const text = buildBatchTargetContextLines({
      change: { code: '2330', price: 950, changePct: 1.06, totalPct: 5.56 },
      dossier: {
        code: '2330',
        finmind: {
          revenue: [{ revenueMonth: '2026/04', revenueYoY: 25.6, revenueMoM: 3.1 }],
          institutional: [
            { date: '2026-05-11', foreign: 800_000, investment: 250_000, dealer: -50_000 },
            { date: '2026-05-08', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
          ],
          valuation: [{ date: '2026-05-11', per: 18.2, pbr: 4.5, dividendYield: 1.6 }],
        },
        targets: [{ firm: '高盛', target: 1200, date: '2026-03-20' }],
      },
    })
    expect(text).toContain('價 950')
    expect(text).toContain('今日 +1.06%')
    expect(text).toContain('累計 +5.6%')
    expect(text).toContain('YoY +25.6%')
    expect(text).toContain('法人5日 外資+800 投信+250 自營-50')
    expect(text).toContain('PER 18.2')
    expect(text).toContain('PBR 4.50')
    expect(text).toContain('殖利率 1.60%')
    expect(text).not.toContain('券商目標 ')
    expect(text).toContain('報告日期不明')
  })

  it('B7c D-181: formats numeric revenue year/month as an explicit YYYY-MM period', () => {
    const text = buildBatchTargetContextLines({
      dossier: {
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 6, revenueYoY: 12.3 }],
        },
      },
    })

    expect(text).toContain('營收2026-06')
    expect(text).not.toContain('營收6 ')
  })

  it('SWEEP-38c: signed rounded context lines do not show negative zero', () => {
    const text = buildBatchTargetContextLines({
      change: { code: '2330', price: 950, changePct: -0.004, totalPct: -0.04 },
      dossier: {
        code: '2330',
        finmind: {
          revenue: [{ revenueMonth: '2026/05', revenueYoY: -0.04, revenueMoM: -0.04 }],
          institutional: [
            { date: '2026-05-11', foreign: -300, investment: -300, dealer: -300 },
            { date: '2026-05-08', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
          ],
        },
      },
    })

    expect(text).toContain('今日 +0.00%')
    expect(text).toContain('累計 +0.0%')
    expect(text).toContain('YoY +0.0%')
    expect(text).toContain('MoM +0.0%')
    expect(text).toContain('法人5日 外資+0 投信+0 自營+0')
    expect(text).not.toContain('-0.00%')
    expect(text).not.toContain('-0.0%')
    expect(text).not.toContain('+-0')
  })

  it('flags 權證/可轉債 lack of broker target without claiming data missing', () => {
    const text = buildBatchTargetContextLines({
      change: { code: '702157', name: '華星光元大58購', type: '權證', price: 10, changePct: 18.34 },
      dossier: {
        code: '702157',
        finmind: { valuation: [{ per: 0, pbr: 0, dividendYield: 0 }] },
        targets: [],
      },
    })
    expect(text).toContain('（衍生性商品 · 無券商目標價）')
    expect(text).toContain('價 10')
    expect(text).toContain('+18.34%')
  })

  it('returns empty string when dossier is sparse and no change data', () => {
    expect(buildBatchTargetContextLines({})).toBe('')
    expect(buildBatchTargetContextLines({ dossier: {}, change: null })).toBe('')
  })

  // Audit Phase 1 R6 (Codex R5 P2) — null/false revenue YoY/MoM must NOT
  // be rendered as fabricated +0.0% in the supplemental stock-signals
  // batch prompt. Was: `Number(null)===0` finite → +0.0%.
  describe('Audit Phase 1 R6 — null/false null cascade closure', () => {
    it('omits YoY/MoM when revenueYoY is null (was +0.0% in R5)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            revenue: [{ revenueMonth: '2026-05', revenueYoY: null, revenueMoM: null }],
          },
        },
      })
      expect(text).toContain('營收2026-05')
      expect(text).not.toContain('YoY +0.0%')
      expect(text).not.toContain('MoM +0.0%')
    })

    it('omits YoY/MoM when revenueYoY is boolean false (Codex R5 P2 trap)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            revenue: [{ revenueMonth: '2026-05', revenueYoY: false, revenueMoM: false }],
          },
        },
      })
      expect(text).toContain('營收2026-05')
      expect(text).not.toContain('YoY +0.0%')
      expect(text).not.toContain('MoM +0.0%')
    })

    it('still renders real 0% YoY (zero is distinct from null/false)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            revenue: [{ revenueMonth: '2026-05', revenueYoY: 0, revenueMoM: 0 }],
          },
        },
      })
      expect(text).toContain('YoY +0.0%')
      expect(text).toContain('MoM +0.0%')
    })

    it('omits price chip when changePct is null/false (Audit Phase 1 R6 price-field migration)', () => {
      const text = buildBatchTargetContextLines({
        change: { price: 100, changePct: null, totalPct: false },
      })
      expect(text).toContain('價 100')
      expect(text).not.toContain('今日 +0.00%')
      expect(text).not.toContain('累計 +0.0%')
    })

    // Audit Phase 1.5 (Codex R9 pushback) — valuation chip used
    // `Number.isFinite(Number(x)) && Number(x) > 0` which blocked
    // `false → 0` (0 fails `> 0`) but still accepted `true → 1`
    // as PER/PBR/yield. R1.5 routes through `toNullableNumber`.
    it('rejects boolean true valuation chips (Codex R9 pushback)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            valuation: [{ date: '2026-05-11', per: true, pbr: true, dividendYield: true }],
          },
        },
      })
      expect(text).not.toContain('PER 1.0')
      expect(text).not.toContain('PBR 1.00')
      expect(text).not.toContain('殖利率 1.00%')
    })

    it('rejects boolean false valuation chips', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            valuation: [{ date: '2026-05-11', per: false, pbr: false, dividendYield: false }],
          },
        },
      })
      expect(text).not.toContain('PER 0')
      expect(text).not.toContain('PBR 0')
      expect(text).not.toContain('殖利率 0')
    })

    it('still renders real valuation values', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            valuation: [{ date: '2026-05-11', per: 15.5, pbr: 2.1, dividendYield: 3.2 }],
          },
        },
      })
      expect(text).toContain('PER 15.5')
      expect(text).toContain('PBR 2.10')
      expect(text).toContain('殖利率 3.20%')
    })

    it('rejects boolean target price in target chip', () => {
      const text = buildBatchTargetContextLines({
        dossier: { targets: [{ firm: '券商A', target: true }] },
      })
      expect(text).not.toContain('券商目標 1')
    })
  })

  // Audit Phase 2A (Qwen F2) — institutional 5-day reduce previously
  // used `Number(row?.foreign) || 0` which accepted boolean `true → 1`
  // as fake institutional flow and silently coerced `null` (no data
  // published) to `0`. Migrate to `toNullableNumber` so booleans + null
  // collapse to null; real 0 (no transaction day) still survives.
  describe('Audit Phase 2A F2 — institutional 5-day nullable reduce', () => {
    it('treats null/undefined institutional fields as no-data → OMITS the line (not a fake +0)', () => {
      // Codex 股張 adversarial R1 #2: a fabricated "+0" tells the AI net flow was flat
      // when it is simply absent. No usable actor data → no 法人5日 line at all.
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: null, investment: undefined, dealer: null },
              { date: '2026-05-10', foreign: null, investment: null, dealer: null },
            ],
          },
        },
      })
      expect(text).not.toContain('法人5日')
      expect(text).not.toContain('外資+0')
    })

    it('rejects boolean true→1 in institutional reduce (booleans → null → omitted, never fake +0)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: true, investment: true, dealer: true },
              { date: '2026-05-10', foreign: true, investment: true, dealer: true },
            ],
          },
        },
      })
      // Pre-fix: `Number(true) === 1` → `+2`. After-fix: booleans collapse to null →
      // no usable data → line omitted (NOT a fabricated +0).
      expect(text).not.toContain('外資+2')
      expect(text).not.toContain('法人5日')
    })

    it('still sums real institutional 5-day flow correctly', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: 1_000_000, investment: 500_000, dealer: 200_000 },
              { date: '2026-05-08', foreign: -300_000, investment: 100_000, dealer: -50_000 },
              { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
            ],
          },
        },
      })
      expect(text).toContain('外資+700')
      expect(text).toContain('投信+600')
      expect(text).toContain('自營+150')
    })

    it('treats any null actor day in the 5-day window as incomplete (PD-92)', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: 1_000_000, investment: null, dealer: 200_000 },
              { date: '2026-05-08', foreign: null, investment: 50_000, dealer: null },
              { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
            ],
          },
        },
      })
      expect(text).not.toContain('法人5日')
    })

    // Audit Phase 2A R2 (Codex P2 #2) — `investmentTrust` / `trust`
    // aliases were dropped in the F2 migration. Restore alias chain to
    // match the F1 path in `useDailyAnalysisWorkflow.js`.
    it('reads investmentTrust alias when investment is absent', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: 100_000, investmentTrust: 50_000, dealer: 25_000 },
              { date: '2026-05-08', foreign: 200_000, investmentTrust: 75_000, dealer: 30_000 },
              { date: '2026-05-07', foreign: 0, investmentTrust: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 0, investmentTrust: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 0, investmentTrust: 0, dealer: 0 },
            ],
          },
        },
      })
      expect(text).toContain('外資+300')
      expect(text).toContain('投信+125')
      expect(text).toContain('自營+55')
    })

    it('reads trust alias when investment + investmentTrust are absent', () => {
      const text = buildBatchTargetContextLines({
        dossier: {
          finmind: {
            institutional: [
              { date: '2026-05-11', foreign: 100_000, trust: 60_000, dealer: 25_000 },
              { date: '2026-05-08', foreign: 0, trust: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 0, trust: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 0, trust: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 0, trust: 0, dealer: 0 },
            ],
          },
        },
      })
      expect(text).toContain('投信+60')
    })
  })
})

// Sprint 4 §1 R2 (Codex review) — supplemental batch prompt must also
// ask the AI for `convictionTier` so the gate fires on recovered rows.
describe('buildStockSignalsBatchRequest conviction tier instruction', () => {
  it('includes convictionTier schema + high<=3 gate in the system prompt', () => {
    const { systemPrompt } = buildStockSignalsBatchRequest({
      batchTargets: [{ code: '2330', name: '台積電' }],
    })
    expect(systemPrompt).toContain('convictionTier')
    expect(systemPrompt).toContain('"convictionTier":"high"')
    expect(systemPrompt).toContain(`(high) 不得超過 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT}`)
    expect(systemPrompt).toContain('too-many-high-conviction')
  })
})

describe('PD-92 · buildBatchTargetContextLines non-zero day-5 window contract', () => {
  const ROWS_5 = [
    { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
    { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
    { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
    { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
    { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
  ]

  it('includes non-zero day 5 and omits 法人5日 when an interior trading day is missing', () => {
    const complete = buildBatchTargetContextLines({
      referenceDate: '2026-11-12',
      dossier: { code: '2330', finmind: { institutional: ROWS_5 } },
    })
    expect(complete).toContain('法人5日 外資+1,300 投信+500 自營-50(截至 11/12)')

    const missing1106 = buildBatchTargetContextLines({
      referenceDate: '2026-11-12',
      dossier: {
        code: '2330',
        finmind: {
          institutional: [
            ...ROWS_5.slice(0, 4),
            { date: '2026-11-05', foreign: 900_000, investment: 100_000, dealer: 50_000 },
          ],
        },
      },
    })
    expect(missing1106).not.toContain('法人5日')
  })
})
