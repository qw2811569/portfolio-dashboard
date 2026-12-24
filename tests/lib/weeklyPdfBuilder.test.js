import { describe, expect, it } from 'vitest'
import {
  PDF_CJK_FONT_FAMILY,
  PDF_CJK_FONT_REGISTRY,
  buildWeeklyPdfData,
  buildWeeklyPdfDefinition,
} from '../../src/lib/weeklyPdfBuilder.js'

// helper used by the B-008 describe block defined below — kept top
// level so other tests can reuse the same fixture shape.

describe('lib/weeklyPdfBuilder · B-008 brand-voice register', () => {
  // B-008 (full-sweep 2026-05-25): when `narrativeAccuracyGate` fires,
  // the weekly PDF emits a fallback line in place of the narrative.
  // Pre-B-008 it read 「合規邊界：本段敘事已略過，避免輸出操作方向。」
  // (機關公文式); post-B-008 it reads 「這段敘事先保守看，這輪不輸出
  // 操作方向。」 (投資網紅式).
  function baseWeeklyData(overrides = {}) {
    const data = buildWeeklyPdfData({
      portfolioName: '示範乙',
      complianceMode: 'retail',
      now: new Date('2026-04-26T00:00:00.000Z'),
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950 }],
      newsEvents: [],
      totalVal: 95000,
      totalPnl: 5000,
      retPct: 5.55,
      isClosedEvent: () => true,
    })
    return { ...data, ...overrides }
  }

  it('B-008: narrativeAccuracyGate-true PDF uses softened fallback copy', () => {
    const data = baseWeeklyData({
      narrative: 'unused when gate is hot',
      narrativeAccuracyGate: true,
    })
    const definition = buildWeeklyPdfDefinition(data)
    const texts = definition.content.map((item) => item.text || '').join('\n')
    expect(texts).toContain('這段敘事先保守看，這輪不輸出操作方向。')
    expect(texts).not.toContain('合規邊界：本段敘事已略過')
  })

  it('B-008: narrativeAccuracyGate-false PDF still renders the actual narrative', () => {
    const data = baseWeeklyData({
      narrative: '本週實際敘事內容',
      narrativeAccuracyGate: false,
    })
    const definition = buildWeeklyPdfDefinition(data)
    const texts = definition.content.map((item) => item.text || '').join('\n')
    expect(texts).toContain('本週實際敘事內容')
    expect(texts).not.toContain('這段敘事先保守看')
  })
})

describe('lib/weeklyPdfBuilder', () => {
  it('builds weekly PDF data with compliant insider section from compliance mode', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '示範乙',
      complianceMode: 'insider-compressed',
      now: new Date('2026-04-26T00:00:00.000Z'),
      holdings: [{ code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90 }],
      newsEvents: [
        { date: '2026/04/20', title: '公告', status: 'closed' },
        { date: '2026/04/29', title: '法說', status: 'pending' },
      ],
      totalVal: 90000,
      totalPnl: 10000,
      retPct: 12.5,
      isClosedEvent: (event) => event.status === 'closed',
    })

    expect(data.insiderSection.copy).toContain('不輸出 AI 買賣建議')
    expect(data.verifiedEvents).toHaveLength(1)
    expect(data.pendingEvents).toHaveLength(1)

    const definition = buildWeeklyPdfDefinition(data)
    expect(definition.content.map((item) => item.text).filter(Boolean)).toContain(
      'Insider section · 示範乙'
    )
  })

  it('does not enable insider mode just because a magic stock code appears', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '一般組合',
      complianceMode: 'retail',
      holdings: [{ code: '9990', name: '示範乙' }],
    })

    expect(data.insiderSection).toBeNull()
  })

  // Audit Phase 3A (Codex Phase 3 finding 6) — pre-fix the insider
  // section ALWAYS emitted the hardcoded rows `列入本週追蹤清單` +
  // `留意流動性、資訊揭露時點與單一事件依賴` + the public-info row,
  // regardless of whether the portfolio had any tracking events or
  // risk signals. Compliance-flavored fabrication is especially
  // dangerous. Now the rows are derived from concrete inputs.
  describe('Audit Phase 3A · insider section evidence-derived rows', () => {
    it('emits no rows when portfolio has no events and no alerts', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '示範乙',
        complianceMode: 'insider-compressed',
        holdings: [{ code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90 }],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      expect(data.insiderSection.rows).toEqual([])
    })

    it('emits status row when active events exist', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '示範乙',
        complianceMode: 'insider-compressed',
        holdings: [{ code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90 }],
        newsEvents: [
          { date: '2026/04/29', title: '法說', status: 'pending' },
          { date: '2026/04/30', title: '股東會', status: 'pending' },
        ],
        isClosedEvent: (event) => event.status === 'closed',
      })
      const rows = data.insiderSection.rows
      expect(rows.length).toBeGreaterThan(0)
      // No hardcoded "列入本週追蹤清單"; derived row uses real count.
      const statusRow = rows.find((row) => row.startsWith('狀態：'))
      expect(statusRow).toContain('2 件待追蹤事件')
      // Public-info boilerplate only appears when there's evidence.
      expect(rows.some((r) => r.startsWith('公開資訊：'))).toBe(true)
    })

    it('emits risk row when holdings carry alerts (real evidence, not boilerplate)', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '示範乙',
        complianceMode: 'insider-compressed',
        holdings: [
          {
            code: '9990',
            name: '示範乙',
            qty: 1000,
            cost: 80,
            price: 90,
            alert: '法說會待驗證',
          },
        ],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      const riskRow = data.insiderSection.rows.find((row) => row.startsWith('風險：'))
      expect(riskRow).toContain('1 檔部位')
      expect(riskRow).not.toContain('示範乙')
      expect(riskRow).not.toContain('9990')
      expect(data.topContributors).toEqual([])
      expect(data.topDrags).toEqual([])
      // Pre-fix hardcoded text MUST NOT appear when no events justify it.
      const statusRow = data.insiderSection.rows.find((row) => row.startsWith('狀態：'))
      expect(statusRow).toBeUndefined()
    })

    it('does NOT mint the hardcoded 留意流動性 boilerplate when no risk evidence exists', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '示範乙',
        complianceMode: 'insider-compressed',
        holdings: [{ code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90 }],
        newsEvents: [{ date: '2026/04/29', title: '法說', status: 'pending' }],
        isClosedEvent: () => false,
      })
      const flat = data.insiderSection.rows.join(' ')
      // Pre-fix hardcoded copy was `留意流動性、資訊揭露時點與單一事件依賴`.
      expect(flat).not.toContain('留意流動性、資訊揭露時點與單一事件依賴')
    })
  })

  // Audit Phase 3A R3 (Codex R2 P1) — pre-R3 `Number(true) === 1`
  // produced fake `市值 1，損益 1，報酬 +1.00%` lines from
  // corrupted backup inputs. Boolean `pnl` / `price` / `qty` on
  // holdings minted fake `pnl: 1` rows in top-PnL tables.
  describe('Audit Phase 3A R3 · boolean numeric inputs collapsed to honest 0', () => {
    it('boolean totalVal / totalPnl / retPct render as 0, not 1', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '小奎主要投資',
        totalVal: /** @type {any} */ (true),
        totalPnl: /** @type {any} */ (true),
        retPct: /** @type {any} */ (true),
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      const definition = buildWeeklyPdfDefinition(data)
      // Pre-fix: 市值 1 / 損益 1 / 報酬 +1.00% from boolean inputs. The three KPIs are separate
      // `columns`, so a whole-sentence negative match never matched anything (#1187 R10): check each column.
      const kpi = definition.content.find(
        (node) => Array.isArray(node?.columns) && node.columns.length === 3
      )
      const [value, pnl, ret] = (kpi?.columns ?? []).map((column) => column.text)
      expect(value).toMatch(/^持股市值 /)
      expect(value).not.toBe('持股市值 1')
      expect(pnl).toBe('未實現損益 無法計算')
      expect(ret).toBe('未實現報酬率 —')
    })

    it('boolean pnl / price / qty in topByPnl do not mint pnl: 1', () => {
      const data = buildWeeklyPdfData({
        portfolioName: 'corrupt',
        totalVal: 10000,
        totalPnl: 0,
        retPct: 0,
        holdings: [
          {
            code: '9999',
            name: '錯誤資料',
            pnl: /** @type {any} */ (true),
            price: /** @type {any} */ (true),
            cost: 0,
            qty: /** @type {any} */ (true),
          },
        ],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      // The corrupt row has no usable price/qty, so its P&L is 0 and it belongs on neither list
      // (#1186 lists only gains > 0 / losses < 0). A regressed coercion would mint pnl: 1 and list it.
      expect(data.topContributors).toEqual([])
      expect(data.topDrags).toEqual([])
    })
  })

  it('SWEEP-38c: weekly PDF return pct signs from the rounded display value', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '小奎主要投資',
      totalVal: 10000,
      totalPnl: -0.3,
      retPct: -0.004,
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 900 }],
      newsEvents: [],
      isClosedEvent: () => false,
    })
    const flat = JSON.stringify(buildWeeklyPdfDefinition(data))

    expect(flat).toContain('未實現報酬率 +0.00%')
    expect(flat).not.toContain('未實現報酬率 -0.00%')
  })

  it('uses a registered CJK font instead of Roboto-only PDF output', () => {
    const definition = buildWeeklyPdfDefinition(
      buildWeeklyPdfData({
        portfolioName: '中文組合',
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      })
    )

    expect(definition.defaultStyle.font).toBe(PDF_CJK_FONT_FAMILY)
    expect(definition.defaultStyle.font).not.toBe('Roboto')
    expect(PDF_CJK_FONT_REGISTRY[PDF_CJK_FONT_FAMILY]).toEqual(
      expect.objectContaining({
        normal: expect.stringContaining('SourceHanSansTC'),
        bold: expect.stringContaining('SourceHanSansTC'),
      })
    )
  })
})

describe('lib/weeklyPdfBuilder · missing-price boundary (ROOT)', () => {
  const findKpiColumns = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const r = findKpiColumns(child)
        if (r) return r
      }
    } else if (node && typeof node === 'object') {
      if (
        Array.isArray(node.columns) &&
        node.columns.some((c) => String(c?.text || '').includes('持股市值'))
      ) {
        return node.columns
      }
      for (const k of Object.keys(node)) {
        const r = findKpiColumns(node[k])
        if (r) return r
      }
    }
    return null
  }

  it('all-missing portfolio: KPI columns render 無法計算 / —, not fabricated 0 / +0.00%', () => {
    const data = buildWeeklyPdfData({
      holdings: [
        {
          code: '9999',
          name: '缺價股',
          qty: 1000,
          cost: 25,
          price: 0,
          integrityIssue: 'missing-price',
        },
      ],
      totalVal: 0,
      totalPnl: 0,
      retPct: 0,
      missingPriceCount: 1,
    })
    expect(data.pnl.allMissing).toBe(true)
    const cols = findKpiColumns(buildWeeklyPdfDefinition(data)).map((c) => c.text)
    expect(cols.join(' ')).toContain('持股市值 無法計算')
    expect(cols.join(' ')).toContain('未實現報酬率 —')
    expect(cols.join(' ')).not.toContain('+0.00%')
  })

  it('all-missing portfolio keeps missing price and cost as independent disclosure axes', () => {
    const data = buildWeeklyPdfData({
      holdings: [
        {
          code: '2308',
          name: '台達電',
          qty: 10,
          cost: null,
          price: null,
          integrityIssue: 'missing-price',
        },
      ],
      totalVal: 0,
      totalPnl: null,
      retPct: null,
    })

    expect(data.pnl).toMatchObject({
      allMissing: true,
      missingPriceCount: 1,
      missingCostCount: 1,
    })
    expect(data.narrative).toContain('其中 1 檔也缺成本')
  })

  it('priced portfolio: KPI columns still render real numbers (no regression)', () => {
    const data = buildWeeklyPdfData({
      holdings: [{ code: '2330', qty: 10, cost: 100, price: 120 }],
      totalVal: 1200,
      totalPnl: 200,
      retPct: 20,
      missingPriceCount: 0,
    })
    expect(data.pnl.allMissing).toBe(false)
    const cols = findKpiColumns(buildWeeklyPdfDefinition(data)).map((c) => c.text)
    expect(cols.join(' ')).toContain('持股市值')
    expect(cols.join(' ')).not.toContain('無法計算')
  })

  it('SWEEP-19 (#29): DERIVES the count from holdings when the caller omits missingPriceCount', () => {
    // The sole production caller (useWeeklyReportClipboard) never passed missingPriceCount, so with the
    // old 0 default the disclosure was permanently dead. It must now be derived from the holdings.
    const data = buildWeeklyPdfData({
      holdings: [
        { code: '2330', name: '台積電', qty: 10, cost: 100, price: 120 },
        {
          code: '9999',
          name: '缺價股',
          qty: 1000,
          cost: 25,
          price: 0,
          integrityIssue: 'missing-price',
        },
      ],
      totalVal: 1200,
      totalPnl: 200,
      retPct: 20,
      // no missingPriceCount — must be derived (was 0/dead on old code).
    })
    expect(data.pnl.missingPriceCount).toBe(1)
    expect(data.pnl.allMissing).toBe(false)
    // The disclosure lives in the weekly narrative (not the KPI columns), so search the full definition.
    expect(JSON.stringify(buildWeeklyPdfDefinition(data))).toContain('另有 1 檔缺收盤價未計入')
  })

  it('SWEEP-19 (#29): derived count counts a structurally-unpriced holding (qty>0, no price) even without integrityIssue', () => {
    const data = buildWeeklyPdfData({
      holdings: [
        { code: '2330', name: '台積電', qty: 10, cost: 100, price: 120 },
        { code: '8888', name: '無價股', qty: 500, cost: 30, price: 0 }, // held but no positive price
      ],
      totalVal: 1200,
      totalPnl: 200,
      retPct: 20,
    })
    expect(data.pnl.missingPriceCount).toBe(1)
  })

  it('SWEEP-19 (#29): all-missing portfolio derives allMissing without an explicit count', () => {
    const data = buildWeeklyPdfData({
      holdings: [
        {
          code: '9999',
          name: '缺價股',
          qty: 1000,
          cost: 25,
          price: 0,
          integrityIssue: 'missing-price',
        },
      ],
      totalVal: 0,
      totalPnl: 0,
      retPct: 0,
    })
    expect(data.pnl.missingPriceCount).toBe(1)
    expect(data.pnl.allMissing).toBe(true)
    const cols = findKpiColumns(buildWeeklyPdfDefinition(data)).map((c) => c.text)
    expect(cols.join(' ')).toContain('持股市值 無法計算')
  })

  it('SWEEP-19 (#29): an explicit numeric count still overrides the derivation', () => {
    const data = buildWeeklyPdfData({
      holdings: [{ code: '2330', qty: 10, cost: 100, price: 120 }], // no missing-price holdings
      totalVal: 1200,
      missingPriceCount: 3, // explicit override
    })
    expect(data.pnl.missingPriceCount).toBe(3)
  })
})
