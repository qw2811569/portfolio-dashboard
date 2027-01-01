import { describe, expect, it, vi } from 'vitest'
import {
  formatDossierPositionLine,
  formatPromptHoldingQty,
  formatRound2HoldingLine,
  formatStockPnlSummary,
} from '../../api/research.js'
import {
  normalizeResearchRequestInput,
  resolveResearchMode,
  summarizeResearchRequestInput,
  validateResearchRequestInput,
} from '../../src/lib/researchRequestRuntime.js'

describe('lib/researchRequestRuntime', () => {
  it('defaults legacy target-only requests to single mode with one stock', () => {
    const normalized = normalizeResearchRequestInput({
      target: {
        code: '2308',
        name: '台達電',
        price: 380,
      },
    })

    expect(normalized.mode).toBe('single')
    expect(normalized.stocks).toEqual([
      expect.objectContaining({
        code: '2308',
        name: '台達電',
        price: 380,
      }),
    ])
  })

  it('promotes holdings into research universe for portfolio mode', () => {
    const normalized = normalizeResearchRequestInput({
      mode: 'portfolio',
      holdings: [
        { code: '2308', name: '台達電', price: 380, qty: 10 },
        { code: '2330', name: '台積電', price: 900, qty: 2 },
      ],
    })

    expect(normalized.mode).toBe('portfolio')
    expect(normalized.stocks).toHaveLength(2)
    expect(normalized.stocks[0]).toMatchObject({ code: '2308' })
  })

  it('rejects single-mode requests without a target stock', () => {
    expect(
      validateResearchRequestInput({
        mode: 'single',
        stocks: [],
        holdings: [],
      })
    ).toBe('深度研究缺少目標股票')
  })

  it('summarizes request diagnostics for logging', () => {
    expect(
      summarizeResearchRequestInput({
        mode: resolveResearchMode({
          mode: 'evolve',
          stocks: [{ code: '2308' }],
          holdings: [{ code: '2308' }],
        }),
        stocks: [{ code: '2308' }],
        holdings: [{ code: '2308' }],
        holdingDossiers: [{ code: '2308' }],
        events: [{ id: 1 }],
        analysisHistory: [{ id: 2 }],
        persist: false,
      })
    ).toEqual({
      mode: 'evolve',
      stockCount: 1,
      holdingCount: 1,
      dossierCount: 1,
      eventCount: 1,
      analysisHistoryCount: 1,
      persist: false,
    })
  })

  it.each(['—', '', null, '12%'])(
    'preserves unreadable qty (%j) as null without fabricating 0 or null%% (C-fix-5 #3)',
    (rawQty) => {
      const normalized = normalizeResearchRequestInput({
        stocks: [
          {
            code: '9901',
            name: '測試甲',
            qty: rawQty,
            cost: 90,
            price: 100,
            pnl: null,
            pct: null,
          },
        ],
      })
      expect(normalized.stocks[0]).toMatchObject({
        code: '9901',
        qty: null,
        cost: 90,
        value: null,
        pnl: null,
        pct: null,
      })

      const summary = formatStockPnlSummary(normalized.stocks[0])
      expect(summary).toContain('損益：股數讀不到，無法計算')
      expect(summary).not.toContain('null%')
      expect(summary).not.toContain('+0')
    }
  )

  it('parses formatted qty and keeps normal stock summary verbatim (C-fix-5 #3)', () => {
    const normalized = normalizeResearchRequestInput({
      stocks: [
        {
          code: '9902',
          name: '測試乙',
          qty: '1,000',
          cost: 50,
          price: 55,
          value: 55000,
          pnl: 5000,
          pct: 10,
        },
      ],
    })
    expect(normalized.stocks[0]).toMatchObject({
      qty: 1000,
      cost: 50,
      value: 55000,
      pnl: 5000,
      pct: 10,
    })
    expect(formatStockPnlSummary(normalized.stocks[0])).toBe(
      '現價：55 | 成本：50 | 損益：+5000(10%) | 【部位價格由請求端提供·截至日未知】'
    )
  })

  it.each(['—', '', null, '12%'])(
    'formats dossier position line honestly for unreadable qty (%j) (C-fix-7 #1)',
    (rawQty) => {
      const pos = { type: '股票', price: 100, cost: 90, pct: null, qty: rawQty }
      expect(formatPromptHoldingQty(pos)).toBe('股數 讀不到')
      const line = formatDossierPositionLine(pos)
      expect(line).toContain('股數 讀不到')
      expect(line).toContain('累計 無法計算')
      expect(line).not.toContain('股數 0')
      expect(line).not.toContain('+0.00%')
      expect(line).not.toContain('+—%')
    }
  )

  it('keeps normal dossier position line verbatim and avoids 現價 0.0 when unpriced + unreadable (C-fix-7 #1)', () => {
    const unpricedInvalid = { type: '股票', price: 0, cost: 90, pct: null, qty: null }
    const unpricedLine = formatDossierPositionLine(unpricedInvalid)
    expect(unpricedLine).toContain('現價 無收盤價')
    expect(unpricedLine).toContain('股數 讀不到')
    expect(unpricedLine).toContain('累計 無法計算')
    expect(unpricedLine).not.toContain('現價 0.0')
    expect(unpricedLine).not.toContain('股數 0')
    expect(unpricedLine).not.toContain('+—%')

    expect(
      formatDossierPositionLine({ type: '股票', price: 55, cost: 50, pct: 10, qty: 1000 })
    ).toBe(
      '持倉：股票 | 現價 55.0 成本 50.0 | 累計 +10.00% | 股數 1000 | 【部位價格由請求端提供·截至日未知】'
    )
    expect(
      formatRound2HoldingLine(
        { code: '9901', name: '測試甲', price: 100, cost: 90, qty: null, pnl: null, pct: null },
        { code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 }
      )
    ).toBe(
      '現有持倉：9901 股數 讀不到，現價：100 | 成本：90 | 損益：股數讀不到，無法計算 | 【此持股股數無法判讀·市值與損益無法計算】 | 【部位價格由請求端提供·截至日未知】'
    )
    expect(
      formatRound2HoldingLine(
        { code: '9902', name: '測試乙', price: 55, cost: 50, qty: 1000, pnl: 5000, pct: 10 },
        { code: '9902', name: '測試乙', qty: 1000, cost: 50, price: 55 }
      )
    ).toBe(
      '現有持倉：9902 持有 1000股，現價：55 | 成本：50 | 損益：+5000(10%) | 【部位價格由請求端提供·截至日未知】'
    )
  })

  it('C-fix-7 #4c: formatStockPnlSummary omits percentage cleanly when pct is null', () => {
    expect(
      formatStockPnlSummary({
        code: '9902',
        name: '測試乙',
        qty: 1000,
        cost: 50,
        price: 55,
        pnl: 5000,
        pct: null,
      })
    ).toBe('現價：55 | 成本：50 | 損益：+5000 | 【部位價格由請求端提供·截至日未知】')
  })

  it.each([
    ['missing pnl/pct fields', {}],
    ['null pnl/pct', { pnl: null, pct: null }],
    ['empty string pnl/pct', { pnl: '', pct: '' }],
    ['em-dash pnl/pct', { pnl: '—', pct: '—' }],
  ])(
    'PD-96 B4: keeps blank %s as null and formats 損益未知 instead of +0',
    (_label, pnlOverrides) => {
      const normalized = normalizeResearchRequestInput({
        target: {
          code: '2330',
          name: '台積電',
          qty: 1000,
          cost: 900,
          price: 950,
          ...pnlOverrides,
        },
      })
      expect(normalized.stocks[0].pnl).toBeNull()
      expect(normalized.stocks[0].pct).toBeNull()
      const summary = formatStockPnlSummary(normalized.stocks[0])
      expect(summary).toBe('現價：950 | 成本：900 | 損益未知 | 【部位價格由請求端提供·截至日未知】')
      expect(summary).not.toContain('+0')
    }
  )

  it('PD-96 B4: parses formatted pnl "1,080" and preserves genuine 0 pnl/pct（原本就對、不能弄壞）', () => {
    const formatted = normalizeResearchRequestInput({
      target: {
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: 900,
        price: 950,
        pnl: '1,080',
        pct: '1,080',
      },
    })
    expect(formatted.stocks[0].pnl).toBe(1080)
    expect(formatted.stocks[0].pct).toBe(1080)
    expect(formatStockPnlSummary(formatted.stocks[0])).toBe(
      '現價：950 | 成本：900 | 損益：+1080(1080%) | 【部位價格由請求端提供·截至日未知】'
    )

    const zero = normalizeResearchRequestInput({
      target: {
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: 950,
        price: 950,
        pnl: 0,
        pct: 0,
      },
    })
    expect(zero.stocks[0].pnl).toBe(0)
    expect(zero.stocks[0].pct).toBe(0)
    expect(formatStockPnlSummary(zero.stocks[0])).toBe(
      '現價：950 | 成本：950 | 損益：+0(0%) | 【部位價格由請求端提供·截至日未知】'
    )
  })

  it('PD-96 M4: preserves null price/cost/qty/value instead of coercing to 0 when fields are missing or unheld', () => {
    const missingHeld = normalizeResearchRequestInput({
      stocks: [{ code: '2330', name: '台積電', qty: 10 }],
    })
    expect(missingHeld.stocks[0]).toMatchObject({
      price: null,
      cost: null,
      qty: 10,
      value: null,
      pnl: null,
      pct: null,
    })

    const unheld = normalizeResearchRequestInput({
      stocks: [{ code: '2317', name: '鴻海', qty: 0 }],
    })
    expect(unheld.stocks[0]).toMatchObject({
      price: null,
      cost: null,
      qty: 0,
      value: null,
      pnl: null,
      pct: null,
    })
    expect(formatStockPnlSummary(unheld.stocks[0])).toBe(
      '現價：資料缺失 | 成本：資料缺失 | 損益未知 | 【部位價格由請求端提供·截至日未知】'
    )

    const missingQty = normalizeResearchRequestInput({
      stocks: [{ code: '2454', name: '聯發科', price: 1000 }],
    })
    expect(missingQty.stocks[0]).toMatchObject({
      price: 1000,
      cost: null,
      qty: null,
      value: null,
    })
  })

  it('PD-105 D3: delegates unrounded market value to holdingMath while keeping explicit value precedence', () => {
    const derived = normalizeResearchRequestInput({
      stocks: [{ code: '2330', name: '台積電', price: 10.4, qty: 1, cost: 10 }],
    })
    expect(derived.stocks[0].value).toBe(10.4)

    const explicit = normalizeResearchRequestInput({
      stocks: [{ code: '2330', name: '台積電', price: 10.4, qty: 1, cost: 10, value: 99.5 }],
    })
    expect(explicit.stocks[0].value).toBe(99.5)
  })

  it('PD-105 M3: follows calculateHoldingMarketValue output when value is omitted while keeping explicit value unchanged', async () => {
    vi.resetModules()
    const sentinel = vi.fn(() => 777.25)
    vi.doMock('../../src/lib/holdingMath.js', async (importOriginal) => {
      const actual = await importOriginal()
      return { ...actual, calculateHoldingMarketValue: sentinel }
    })
    try {
      const { normalizeResearchRequestInput: normalizeWithMock } =
        await import('../../src/lib/researchRequestRuntime.js')
      const derived = normalizeWithMock({
        stocks: [{ code: '2330', name: '台積電', price: 10.4, qty: 1, cost: 10 }],
      })
      expect(sentinel).toHaveBeenCalledWith(10.4, 1)
      expect(derived.stocks[0].value).toBe(777.25)

      sentinel.mockClear()
      const explicit = normalizeWithMock({
        stocks: [{ code: '2330', name: '台積電', price: 10.4, qty: 1, cost: 10, value: 99.5 }],
      })
      expect(sentinel).not.toHaveBeenCalled()
      expect(explicit.stocks[0].value).toBe(99.5)
    } finally {
      vi.doUnmock('../../src/lib/holdingMath.js')
      vi.resetModules()
    }
  })
})
