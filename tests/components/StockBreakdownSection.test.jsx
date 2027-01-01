// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import StockBreakdownSection, {
  formatBreakdownTodayPct,
  normalizeStockBreakdownRows,
  resolveBreakdownTodayPctToneClass,
  resolveLegacyMissingAiSignal,
} from '../../src/components/reports/StockBreakdownSection.jsx'
import { STOCK_SIGNAL_PENDING_LABEL } from '../../src/lib/stockSignalContract.js'
import { computeInstitutionalStreak } from '../../src/lib/institutionalStreak.js'

function boundReport(firm, target, date = '2026-10-09') {
  const sourceUrl = `https://reports.example/${firm}`
  return {
    firm,
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: firm,
      binding: { code: '2330', firm, target, reportDate: date, source: sourceUrl },
    },
  }
}
// 與 validCount===0 的 kicker、漲跌列的後綴同字（契約 10.3 no-stock-call），所以比對列的整格。
const PENDING_ONLY = new RegExp(`^${STOCK_SIGNAL_PENDING_LABEL}$`)
afterEach(() => vi.useRealTimers())

const TEST_ACCEPTED_ROW_KINDS = ['ai', 'fallback', 'error', 'legacy', 'data-evidence']

function buildDailyReport(stockBreakdownRows, overrides = {}) {
  return {
    id: 'daily-stock-breakdown-test',
    analysisStatus: 'succeeded',
    aiInsight: '個股判定完成。',
    finmindDataCount: stockBreakdownRows.length,
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: stockBreakdownRows.length,
      validCount: stockBreakdownRows.filter((row) => row.signal).length,
    },
    stockBreakdownRows,
    ...overrides,
  }
}

function renderStockBreakdownRows(stockBreakdownRows, props = {}) {
  render(
    <StockBreakdownSection
      holdings={[]}
      dailyReport={buildDailyReport(stockBreakdownRows)}
      acceptedRowKinds={TEST_ACCEPTED_ROW_KINDS}
      {...props}
    />
  )
}

function normalizeFirstStockRow(record) {
  return normalizeStockBreakdownRows([], buildDailyReport([record]))[0]
}

function getKpiCell(key) {
  const cell = screen
    .getAllByTestId('stock-breakdown-kpi-cell')
    .find((item) => item.getAttribute('data-kpi-key') === key)
  expect(cell).toBeDefined()
  return cell
}

function renderFinancialEvidenceRow(financialEvidence) {
  render(
    <StockBreakdownSection
      holdings={[]}
      dailyReport={{
        id: 'daily-financial-evidence-row',
        analysisStatus: 'succeeded',
        aiInsight: '個股判定完成。',
        finmindDataCount: 8,
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          {
            code: '2330',
            name: '台積電',
            signal: '穩 · 按計畫檢查',
            isAnomaly: true,
            todayPct: 1.2,
            weight: 0.28,
            verdict: '今天先按原計畫檢查。',
            evidenceBullets: ['今日 +1.20%'],
            rowKind: 'ai',
            financialEvidence,
          },
        ],
      }}
    />
  )
}

describe('components/StockBreakdownSection', () => {
  it('defaults to strict AI rows and excludes fallback rows', () => {
    const { container } = render(
      <StockBreakdownSection
        holdings={[]}
        dailyReport={{
          id: 'daily-fallback-default-hidden',
          analysisStatus: 'succeeded',
          aiInsight: 'summary',
          finmindDataCount: 3,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            {
              code: '2330',
              name: '台積電',
              rowKind: 'fallback',
              signal: '順風 · 加碼有理',
              todayPct: 0.8,
            },
          ],
        }}
      />
    )

    expect(container.firstChild).toBeNull()
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })

  it('renders fallback row with FinMind 本期未涵蓋 chip when rowKind=fallback', () => {
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['ai', 'fallback']}
        dailyReport={{
          id: 'daily-fallback-row',
          analysisStatus: 'succeeded',
          aiInsight: null,
          finmindDataCount: 3,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
          stockBreakdownRows: [
            {
              code: '2330',
              name: '台積電',
              rowKind: 'fallback',
              fallbackReason: 'timeout',
              thesis: '原始 thesis：先看先進製程需求是否延續。',
              todayPct: 0.8,
              weight: 0.28,
            },
          ],
        }}
      />
    )

    expect(screen.getByTestId('stock-breakdown-section')).toBeInTheDocument()
    // Freshness contract: validCount===0 shows a no-AI-verdict label, not a
    // "data being completed" promise (the resolved-day data IS present).
    expect(screen.getByText('沒有個股 AI 判定')).toBeInTheDocument()
    expect(screen.queryByText('FinMind 資料補齊中')).not.toBeInTheDocument()
    // Fallback row now colours by today's move (todayPct 0.8 → flat band →
    // 平盤, neutral) instead of flattening to the pending label. The honest
    // chip still explains the data gap. (Pre-fix this asserted the pending
    // label — that was the monochrome bug.)
    expect(screen.getByText('平盤 0.80% · 沒有個股 AI 判定')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-signal')).not.toHaveTextContent(PENDING_ONLY)
    expect(screen.getByText('原始 thesis：先看先進製程需求是否延續。')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-fallback-chip')).toHaveTextContent(
      'FinMind 本期未涵蓋（reason: timeout）'
    )
  })

  it('renders data-only row chip when row signal missing', () => {
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['data-evidence']}
        dailyReport={{
          id: 'daily-data-only-row',
          analysisStatus: 'succeeded',
          aiInsight: null,
          finmind: { revenue: [{ revenue: 1000 }] },
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
          stockBreakdownRows: [
            {
              code: '2330',
              name: '台積電',
              rowKind: 'data-evidence',
              isAnomaly: true,
              todayPct: 0.8,
              weight: 0.28,
              verdict: '月營收資料已收錄，等待 AI 評論補齊。',
              evidenceBullets: ['月營收 YoY +18%'],
            },
          ],
        }}
      />
    )

    expect(screen.getByTestId('stock-breakdown-section')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-data-only-chip')).toHaveTextContent(/^資料證據$/)
    expect(screen.queryByTestId('stock-breakdown-fallback-chip')).not.toBeInTheDocument()
  })

  it('renders three KPI cells (v2 spec: 外資 / 法人目標 / 估值) with an honest 本期未涵蓋 placeholder when evidence is missing', () => {
    // 2026-06-11 RETIRED the pre-fix assertion: the prior test on
    // {todayPnl, changePct, weight} actually locked in the drift the user
    // caught on 2026-06-10 (panes.jsx:843-846 says KPI strip = AI evidence
    // not user-account metrics). The lock test lives under
    // tests/design-fidelity/daily.test.jsx; this case keeps the
    // missing-data path covered alongside the rest of this file.
    renderStockBreakdownRows([
      {
        code: '2330',
        name: '台積電',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        isAnomaly: true,
        verdict: 'AI 判斷已回來，但行情與部位資料仍在補齊。',
      },
    ])

    expect(screen.getAllByTestId('stock-breakdown-kpi-cell')).toHaveLength(3)
    expect(getKpiCell('foreignStreak').textContent).toMatch(/外資買賣超/)
    expect(getKpiCell('analystTarget').textContent).toMatch(/法人目標/)
    expect(getKpiCell('valuation').textContent).toMatch(/估值/)
    expect(getKpiCell('foreignStreak')).toHaveTextContent('本期未涵蓋')
    expect(getKpiCell('analystTarget')).toHaveTextContent('本期未涵蓋')
    expect(getKpiCell('valuation')).toHaveTextContent('本期未涵蓋')
    // Freshness contract: never the "data being backfilled" promise on a resolved card.
    expect(getKpiCell('foreignStreak')).not.toHaveTextContent('資料補齊中')
    // dateLabel never made it to the KPI strip — should not regress.
    expect(screen.queryByTestId('stock-breakdown-kpi-cell[data-kpi-key="dateLabel"]')).toBeNull()
  })

  it('loss-making holding (FinMind PER=0) shows 不適用 / — , never a fabricated 「PER 0.0」 (family D)', () => {
    // FinMind's daily TaiwanStockPER emits PER=0 for loss-making / zero-EPS stocks. Old code guarded
    // with `per != null` (0 passes) → the strip rendered 「PER 0.0（…）」 and the KPI cell 「0.0」 — a
    // fabricated ultra-cheap valuation for a company that is actually losing money.
    renderFinancialEvidenceRow({
      metadata: { type: '股票' },
      valuation: { per: 0, perPercentile: null, dividendYield: null },
    })
    const body = document.body.textContent || ''
    // fail-on-old: neither the strip nor the KPI may print a fabricated PER 0.0
    expect(body).not.toMatch(/PER\s*0\.0/)
    expect(body).toContain('PER 不適用')
    // KPI valuation cell falls through to 估值 — (not a fabricated 0.0)
    expect(getKpiCell('valuation')).not.toHaveTextContent('0.0')
  })

  it('valid PER still renders the number (guard does not over-suppress) (family D)', () => {
    renderFinancialEvidenceRow({
      metadata: { type: '股票' },
      valuation: { per: 18.4, perPercentile: null, dividendYield: null },
    })
    expect(document.body.textContent || '').toMatch(/PER\s*18\.4/)
  })

  it('renders explicit zero-coverage financial evidence as 此股未蒐集 without hiding unknown hydration gaps', () => {
    renderStockBreakdownRows([
      {
        code: '1404',
        name: '遠東新',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        isAnomaly: true,
        verdict: '此股本期沒有可用的金融證據列，僅保留收盤判定。',
        financialEvidence: {
          metadata: {
            type: '股票',
            sourceAvailability: {
              institutional: 'uncovered',
              target: 'uncovered',
              valuation: 'uncovered',
            },
          },
          targetConsensus: null,
          valuation: {},
          institutionalStreak: {
            rowCount: 0,
            latestDate: null,
          },
        },
      },
    ])

    const card = screen.getByTestId('stock-breakdown-card')
    expect(card).toHaveTextContent('此股未蒐集')
    expect(getKpiCell('foreignStreak')).toHaveTextContent('此股未蒐集')
    expect(getKpiCell('analystTarget')).toHaveTextContent('此股未蒐集')
    expect(getKpiCell('valuation')).toHaveTextContent('此股未蒐集')
    expect(card).toHaveTextContent('目標價：此股未蒐集')
    expect(card).not.toHaveTextContent('資料補齊中')
  })

  it('renders the v2 editorial card structure (name + signal + meta stats on the left, AI 判定為 verdict heading + serif lead + 3-col KPIS on the right)', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          isAnomaly: true,
          todayPct: 3.2,
          todayPnl: 4200,
          weight: 0.28,
          industry: '半導體',
          verdict: '外資續買權值核心，先看主升段是否延續。',
        },
      ],
      { focusedStockCode: '2330' }
    )

    const card = screen.getByTestId('stock-breakdown-card')
    expect(card).toHaveAttribute('data-tone', 'pos')
    expect(card).toHaveAttribute('data-anomaly', 'true')
    expect(card).toHaveAttribute('data-focused', 'true')
    expect(card.querySelector('.stock-breakdown-anomaly-dot')).toBeInTheDocument()
    expect(card.querySelector('.stock-breakdown-tone-pill')).toBeNull()
    // 2026-06-11 (user: 冗詞): verdict heading no longer carries the "AI 判定為"
    // lead-in; it opens directly with the colour-coded word (first token of
    // `row.signal`, so "順風 · 加碼有理" → "順風").
    expect(within(card).getByTestId('stock-breakdown-verdict-heading')).not.toHaveTextContent(
      'AI 判定為'
    )
    expect(within(card).getByTestId('stock-breakdown-verdict-word')).toHaveTextContent('順風')
    // Left-column meta carries the stock name + the 今日 / 權重 stat row.
    expect(within(card).getByTestId('stock-breakdown-name')).toHaveTextContent('台積電')
    expect(within(card).getByTestId('stock-breakdown-meta-stats')).toHaveTextContent('今日')
    expect(within(card).getByTestId('stock-breakdown-meta-stats')).toHaveTextContent('權重')
    expect(within(card).getByText('半導體')).toBeInTheDocument()
    // Right column: lead paragraph (plain text, no
    // dangerouslySetInnerHTML — Qwen R3 #3 security guard).
    expect(within(card).getByTestId('stock-breakdown-lead')).toHaveTextContent(
      '外資續買權值核心，先看主升段是否延續。'
    )
    // KPIs: exactly 3 cells (todayPnl / changePct / weight).
    expect(within(card).getAllByTestId('stock-breakdown-kpi-cell')).toHaveLength(3)
  })

  it('PR #420 + Qwen R0 mitigation: verdict heading reads "AI 判定為 [word]" (no period, no tail echo) when AI did not produce verdictLine', () => {
    // Pre-PR #420 the fallback `resolveVerdictLine` returned
    // `結論：${signal}，${name} 明天先看原 thesis 是否延續。` and the
    // heading read "AI 判定為 [word]，結論：[signal]，[name] 明天先看原
    // thesis 是否延續。" — the verdict word, the full signal, and the
    // stock name were all echoed twice.
    //
    // Qwen R0 independent review (2026-06-09) NEEDS-CHANGES mitigation 1:
    // when AI did not emit a structured tail, do NOT synthesize a trailing
    // period either — match v2 ref impl (docs/design-handoff/.../v2/
    // panes.jsx) which renders just "AI 判定為 [word]" without implicit
    // punctuation. Period implies a complete sentence; rendering it on a
    // bare word is dishonest UX.
    renderStockBreakdownRows([
      {
        code: '3017',
        name: '奇鋐',
        signal: '熱 · 不建議追價',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: -1.15,
        todayPnl: -60,
        weight: 0,
        industry: '散熱',
        verdict: '累計+83.6%漲幅高，今日-1.15%。',
        // No `verdictLine`, `tail`, `tailLine`, or `conclusionLine` —
        // the fallback path used to invent the verbose echo here.
      },
    ])

    const heading = screen.getByTestId('stock-breakdown-verdict-heading')
    // "AI 判定為" lead-in removed (user: 冗詞) — heading opens with the word.
    expect(heading).not.toHaveTextContent('AI 判定為')
    expect(heading).toHaveTextContent('熱')
    // Lock cleaner behavior: no verbose echo and no synthesized period.
    expect(heading.textContent || '').not.toContain('結論：')
    expect(heading.textContent || '').not.toContain('明天先看原 thesis')
    expect(heading.textContent || '').not.toContain('，奇鋐')
    // Heading text is exactly the colored word — no lead-in, no trailing
    // period from the empty `verdict-tail` slot.
    const trimmed = (heading.textContent || '').replace(/\s+/g, '').trim()
    expect(trimmed).toBe('熱')
  })

  it('PR #420: verdict heading still renders verdictLine when AI provides one (no regression)', () => {
    renderStockBreakdownRows([
      {
        code: '3017',
        name: '奇鋐',
        signal: '熱 · 不建議追價',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: -1.15,
        todayPnl: -60,
        weight: 0,
        industry: '散熱',
        verdict: '累計+83.6%漲幅高。',
        verdictLine: '散熱題材一日噴 5%，留意尾盤鎖定。',
      },
    ])

    const heading = screen.getByTestId('stock-breakdown-verdict-heading')
    expect(heading).not.toHaveTextContent('AI 判定為')
    expect(heading).toHaveTextContent('熱')
    expect(heading).toHaveTextContent('，散熱題材一日噴 5%')
  })

  it('legacy-missing-ai row uses FinMind tone + 沒有個股 AI 判定 chip when todayPct present', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signalStatus: 'legacy-missing-ai',
          todayPct: 1.2,
          weight: 0.28,
        },
      ],
      { focusedStockCode: '2330' }
    )

    const chipText = screen.getByText('順風 +1.20% · 沒有個股 AI 判定')
    const card = chipText.closest('.stock-breakdown-card')
    expect(card).toHaveAttribute('data-tone', 'pos')
    expect(card).toHaveAttribute('data-anomaly', 'false')
    expect(screen.queryByText('●')).not.toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-signal')).not.toHaveTextContent(PENDING_ONLY)
  })

  it('no-signal-for-this-stock row renders as fallback with 本期未涵蓋 chip', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2454',
          name: '聯發科',
          signalStatus: 'missing-ai-row',
          aiStatus: 'no-signal-for-this-stock',
          todayPct: -1.4,
          weight: 0.18,
        },
      ],
      { focusedStockCode: '2454' }
    )

    // A down stock with no AI signal must read 逆風 (warn → black border), not
    // the neutral pending grey. (Pre-fix this asserted the OPPOSITE — that the
    // 逆風 label was NOT shown — which is exactly the monochrome bug.)
    expect(screen.getByText('逆風 -1.40% · 沒有個股 AI 判定')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-signal')).not.toHaveTextContent(PENDING_ONLY)
    expect(screen.getByTestId('stock-breakdown-fallback-chip')).toHaveTextContent(
      'FinMind 本期未涵蓋（reason: missing-ai-row）'
    )
  })

  it('ai-batch-failed row renders retry copy instead of legacy pending', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signalStatus: 'ai-batch-failed',
          aiStatus: 'ai-batch-failed',
          todayPct: 1.2,
          weight: 0.28,
        },
      ],
      { focusedStockCode: '2330' }
    )

    expect(screen.getByText('AI 分析失敗 · 點重試')).toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-signal')).not.toHaveTextContent(PENDING_ONLY)
  })

  it('legacy-missing-ai row falls back to pending label when todayPct missing', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signalStatus: 'legacy-missing-ai',
          weight: 0.28,
        },
      ],
      { focusedStockCode: '2330' }
    )

    expect(screen.getByTestId('stock-breakdown-signal')).toHaveTextContent(PENDING_ONLY)
    // todayPct missing → the ROW uses the pending label, not a move-band signal.
    // The move-band signal uniquely carries the "· 沒有個股 AI 判定" suffix; the
    // validCount===0 header kicker is just "沒有個股 AI 判定" (no "· "), and the
    // 順風/逆風/平盤 filter chips always render — so discriminate on the suffix.
    expect(screen.queryByText(/· 沒有個股 AI 判定/)).not.toBeInTheDocument()
  })

  it('rowKind=fallback colours by todayPct instead of flattening to pending (monochrome fix)', () => {
    // Root cause of the live 個股拆解 monochrome bug: fallback/error rows were
    // forced to the pending label (→ neutral grey) regardless of today's move,
    // because the per-pct branch was gated behind `!hasFallback`. A fallback row
    // that is up ≥1% must read 順風 (pos → orange border), not pending grey.
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      rowKind: 'fallback',
      signalStatus: 'legacy-missing-ai',
      todayPct: 1.2,
    })

    expect(row.signal).toBe('順風 +1.20% · 沒有個股 AI 判定')
    expect(row.tone).toBe('pos')
    expect(row.hasFallback).toBe(true)
    expect(row.tailwind).toBe(true)
  })

  it('rowKind=fallback with no todayPct still falls back to pending label (honest grey)', () => {
    // The carve-out is narrow: only colour by pct when we actually have a pct.
    // No AI signal AND no today-pct → genuinely nothing to colour → pending.
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      rowKind: 'fallback',
      signalStatus: 'legacy-missing-ai',
      todayPct: null,
    })

    expect(row.signal).toBe(STOCK_SIGNAL_PENDING_LABEL)
    expect(row.tone).toBe('neutral')
    expect(row.hasFallback).toBe(true)
  })

  it('writes missing metrics for hostile AI numeric fields instead of 100% / 0% / $0', () => {
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      rowKind: 'ai',
      signal: '穩 · 按計畫檢查',
      weight: true,
      todayPct: false,
      todayPnl: [],
    })

    expect(row).toMatchObject({
      weight: null,
      todayPct: null,
      todayPnl: null,
    })
    expect(row.evidenceBullets).toEqual(['本期沒有 AI 拆解'])
  })

  it('prints the thesis as is, without claiming an ongoing verification (契約 10.4 D534)', () => {
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      rowKind: 'ai',
      signal: '穩 · 按計畫檢查',
      thesis: '先進製程需求',
    })
    expect(row.evidenceBullets).toEqual(['先進製程需求'])
  })

  it('positive todayPct >=1 shows 順風 chip', () => {
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      signalStatus: 'legacy-missing-ai',
      todayPct: 1,
    })

    expect(row.signal).toBe('順風 +1.00% · 沒有個股 AI 判定')
    expect(row.tone).toBe('pos')
    expect(row.tailwind).toBe(true)
    expect(row.headwind).toBe(false)
    expect(row.anomaly).toBe(false)
  })

  it('negative todayPct <=-1 shows 逆風 chip', () => {
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      signalStatus: 'legacy-missing-ai',
      todayPct: -1,
    })

    expect(row.signal).toBe('逆風 -1.00% · 沒有個股 AI 判定')
    expect(row.tone).toBe('warn')
    expect(row.tailwind).toBe(false)
    expect(row.headwind).toBe(true)
    expect(row.anomaly).toBe(false)
  })

  it('todayPct between -1 and 1 shows 平盤 chip', () => {
    const row = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      signalStatus: 'legacy-missing-ai',
      todayPct: 0.5,
    })

    expect(row.signal).toBe('平盤 0.50% · 沒有個股 AI 判定')
    expect(row.tone).toBe('neutral')
    expect(row.tailwind).toBe(false)
    expect(row.headwind).toBe(false)
    expect(row.anomaly).toBe(false)
  })

  it('renders target consensus strip when avgTarget present', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
    renderFinancialEvidenceRow({
      targetConsensus: {
        code: '2330',
        currentPrice: 1030.0,
        currentPriceAsOf: '2026-10-09',
        contributions: [
          boundReport('來源A', 1175.0),
          boundReport('來源B', 1177.0),
          boundReport('來源C', 1179.0),
          boundReport('來源D', 1181.0),
          boundReport('來源E', 1183.0),
          boundReport('來源F', 1185.0),
        ],
      },
      valuation: {},
      institutionalStreak: {},
    })

    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent(
      '均目標 1,180 · 現價 1,030 · +14.6% · 6 家'
    )
  })

  it('SWEEP-38: target upside rounds before choosing the sign in strip and KPI subtext', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
    renderFinancialEvidenceRow({
      targetConsensus: {
        code: '2330',
        currentPrice: 100.001,
        currentPriceAsOf: '2026-10-09',
        contributions: [boundReport('來源A', 99.0), boundReport('來源B', 101.0)],
      },
      valuation: {},
      institutionalStreak: {},
    })

    const strip = screen.getByTestId('stock-breakdown-evidence-strip')
    const targetCell = getKpiCell('analystTarget')
    expect(strip).toHaveTextContent('低覆蓋均值 100 · 現價 100 · +0.0% · 2 家')
    expect(targetCell).toHaveTextContent('2 家 · +0.0%')
    expect(`${strip.textContent || ''} ${targetCell.textContent || ''}`).not.toMatch(/[−-]0\.0%/)
  })

  it('renders stale target with "距今 X 天" not upside %', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
    renderStockBreakdownRows([
      {
        code: '2330',
        name: '台積電',
        signal: '穩 · 按計畫檢查',
        isAnomaly: true,
        todayPct: 1.2,
        weight: 0.28,
        verdict: '今天先按原計畫檢查。',
        evidenceBullets: ['今日 +1.20%'],
        evidenceStrip: {
          targetConsensus: {
            code: '2330',
            contributions: [boundReport('合格來源', 200.0, '2025-05-27')],
          },
          valuation: {},
          institutionalStreak: {},
        },
      },
    ])

    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent(
      '目標價：報告日 2025-05-27(Tue) · 距今 500 天 · 已過 90 天，只供參考'
    )
    expect(getKpiCell('analystTarget')).toHaveTextContent(
      '報告日 2025-05-27(Tue) · 已過 90 天，只供參考'
    )
    expect(screen.queryByText(/\+100\.0%/)).not.toBeInTheDocument()
  })

  it('renders percentile strip with 5y PR', () => {
    renderFinancialEvidenceRow({
      targetConsensus: null,
      valuation: {
        per: 18.2,
        perPercentile: 30,
        dividendYield: 3.5,
        dividendYieldPercentile: 60,
        pbr: 2.14,
        pbrPercentile: 45,
      },
      institutionalStreak: {},
    })

    const strip = screen.getByTestId('stock-breakdown-evidence-strip')
    expect(strip).toHaveTextContent('PER 18.2（5y 30 分位）')
    expect(strip).toHaveTextContent('殖利率 3.5%（5y 60 分位）')
    expect(strip).toHaveTextContent('PBR 2.14（5y 45 分位）')
  })

  it('does not show PER missing copy for warrant valuation evidence', () => {
    renderFinancialEvidenceRow({
      metadata: { type: '權證' },
      targetConsensus: null,
      valuation: {
        per: null,
      },
      institutionalStreak: {},
    })

    const strip = screen.getByTestId('stock-breakdown-evidence-strip')
    expect(strip).not.toHaveTextContent('PER 缺 5y 資料')
    expect(strip).not.toHaveTextContent('PER')
  })

  it('renders insufficient historical PER samples when current PER exists without a percentile', () => {
    renderFinancialEvidenceRow({
      metadata: { type: '股票' },
      targetConsensus: null,
      valuation: {
        per: 15.3,
        perPercentile: {
          percentile: null,
          method: 'insufficient-data',
          sampleSize: 30,
        },
      },
      institutionalStreak: {},
    })

    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent(
      'PER 15.3（歷史樣本不足）'
    )
  })

  it('renders institutional streak chip', () => {
    renderFinancialEvidenceRow({
      targetConsensus: null,
      valuation: {},
      institutionalStreak: {
        foreignStreakDays: 5,
        trustStreakDays: -3,
        dealerStreakDays: 0,
      },
    })

    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent(
      '外資連 5 買 / 投信連 3 賣'
    )
  })

  it('falls back to neutral text when target missing', () => {
    renderFinancialEvidenceRow({
      targetConsensus: null,
      valuation: {},
      institutionalStreak: {},
    })

    const strip = screen.getByTestId('stock-breakdown-evidence-strip')
    expect(strip).toHaveTextContent('目標價：本期未涵蓋')
    expect(strip).toHaveTextContent('PER 缺 5y 資料')
  })

  // B-NEW-004 (Wave 4c-2, full-sweep 2026-05-25): on mobile the
  // section defaults to the top 3 cards from the active filter, with
  // a "看其他 N 檔" toggle to reveal the rest. Desktop renders the
  // full list as before.
  describe('B-NEW-004 mobile default-show top 3', () => {
    function mockMatchMedia(matches) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: (query) => ({
          matches,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          onchange: null,
          dispatchEvent: () => false,
        }),
      })
    }

    function buildRow(code, name, todayPct, isAnomaly = true) {
      return {
        code,
        name,
        signal: '穩 · 按計畫檢查',
        isAnomaly,
        todayPct,
        weight: 0.1,
        verdict: '今天先按原計畫檢查。',
        evidenceBullets: [`今日 ${todayPct > 0 ? '+' : ''}${todayPct.toFixed(2)}%`],
      }
    }

    const sevenRows = [
      buildRow('2330', '台積電', 1.2),
      buildRow('2454', '聯發科', -0.8),
      buildRow('3008', '大立光', 0.5),
      buildRow('1101', '台泥', 0.3),
      buildRow('1216', '統一', 0.2),
      buildRow('2317', '鴻海', -0.4),
      buildRow('2412', '中華電', -0.1),
    ]

    it('mobile: renders only the top 3 cards by default with a 看其他 N 檔 toggle', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows)
      const cards = screen.getAllByTestId('stock-breakdown-card')
      expect(cards).toHaveLength(3)
      const showAll = screen.getByTestId('stock-breakdown-mobile-show-all')
      expect(showAll).toBeInTheDocument()
      expect(showAll.textContent).toContain('看其他 4 檔')
    })

    it('mobile: clicking 看其他 reveals all rows + swaps the toggle to 只看前 3', async () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows)
      fireEvent.click(screen.getByTestId('stock-breakdown-mobile-show-all'))
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(7)
      expect(screen.getByTestId('stock-breakdown-mobile-show-fewer')).toBeInTheDocument()
      expect(screen.queryByTestId('stock-breakdown-mobile-show-all')).toBeNull()
    })

    it('mobile: prioritizes danger/anomaly rows before slicing the top 3', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows([
        buildRow('1101', '台泥', 0.3),
        buildRow('1216', '統一', 0.2),
        buildRow('2317', '鴻海', -0.4),
        buildRow('2412', '中華電', -0.1),
        buildRow('2303', '聯電', 0.1),
        {
          ...buildRow('3013', '晟銘電', -0.7),
          signal: '危險 · 建議停損',
        },
      ])

      const cardTexts = screen
        .getAllByTestId('stock-breakdown-card')
        .map((card) => card.textContent || '')
      expect(cardTexts).toHaveLength(3)
      expect(cardTexts.some((text) => text.includes('3013'))).toBe(true)
      expect(screen.getByTestId('stock-breakdown-mobile-show-all')).toHaveTextContent('看其他 3 檔')
    })

    it('mobile: switching filter after show-all re-collapses by filterKey', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows)

      fireEvent.click(screen.getByTestId('stock-breakdown-mobile-show-all'))
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(7)

      fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(3)
      expect(screen.getByTestId('stock-breakdown-mobile-show-all')).toHaveTextContent('看其他 4 檔')
    })

    it('mobile: toggle does NOT appear when filtered list is ≤ 3 cards', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows.slice(0, 3))
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(3)
      expect(screen.queryByTestId('stock-breakdown-mobile-show-all')).toBeNull()
    })

    it('desktop: full list renders, no mobile toggle', () => {
      mockMatchMedia(false)
      renderStockBreakdownRows(sevenRows)
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(7)
      expect(screen.queryByTestId('stock-breakdown-mobile-show-all')).toBeNull()
    })

    it('mobile: focused-stock deep-link forces its card visible even if outside top 3', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows, { focusedStockCode: '2412' })
      const cards = screen.getAllByTestId('stock-breakdown-card')
      // Top 3 + focused stock (2412 from row index 6).
      expect(cards.length).toBe(4)
      // Cards expose row.code via the second .num span; concatenate text
      // content per card so we don't rely on ordering of multiple .num
      // children (first .num is the row index).
      const cardTexts = cards.map((card) => card.textContent || '')
      expect(cardTexts.some((text) => text.includes('2412'))).toBe(true)
    })

    // R2 (Codex Wave 4c-2 R1 P2): the toggle count must reflect the
    // ACTUAL hidden rows, not `filteredRows.length - 3`. When a
    // focused-row pulls a card from outside the top 3 into the visible
    // set, `mobileHiddenCount` should drop by one to match.
    it('R2: focused-row deep-link reduces the "看其他 N 檔" toggle count by one', () => {
      mockMatchMedia(true)
      renderStockBreakdownRows(sevenRows, { focusedStockCode: '2412' })
      const toggle = screen.getByTestId('stock-breakdown-mobile-show-all')
      // 7 rows total · 4 visible (top 3 + focused) · 3 hidden.
      expect(toggle.textContent).toContain('看其他 3 檔')
    })

    // R2 (Codex Wave 4c-2 R1 P2): if focused-row is at index 4 of a
    // 4-row list, all 4 cards already render — the show-all toggle
    // must NOT appear, otherwise clicking it is a no-op.
    it('R2: 4 rows with focused row at index 3 suppresses the toggle (no no-op button)', () => {
      mockMatchMedia(true)
      const fourRows = sevenRows.slice(0, 4)
      renderStockBreakdownRows(fourRows, { focusedStockCode: '1101' })
      expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(4)
      expect(screen.queryByTestId('stock-breakdown-mobile-show-all')).toBeNull()
    })
  })
})

describe('focused-row scrollIntoView (2026-06-10 user wheel-lock fix)', () => {
  // The previous useEffect deps were `[focusedRow]` (an object). Because
  // `focusedRow` is re-derived via useMemo from `rows`, ANY parent re-render
  // that produced a new rows array would surface a new focusedRow reference
  // and re-fire the effect — each fire restarts a smooth scrollIntoView,
  // and the browser cancels user wheel events to honor the restart. User
  // reported it as "滑鼠無法滾動上下" on /portfolio/me/daily?expandedStock=3017.
  //
  // Fix locks: depend on `normalizedFocusCode` (stable string) + skip when
  // the card is already in view.

  it('calls scrollIntoView once when focusedStockCode is set and card is out of view', () => {
    const calls = []
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function spy(opts) {
      calls.push(opts)
    }
    try {
      // Pretend the card is OFF-screen by mocking getBoundingClientRect.
      const originalGBCR = HTMLElement.prototype.getBoundingClientRect
      HTMLElement.prototype.getBoundingClientRect = function () {
        // top below viewport bottom → not in view
        return {
          top: 5000,
          bottom: 5400,
          left: 0,
          right: 100,
          width: 100,
          height: 400,
          x: 0,
          y: 5000,
          toJSON() {},
        }
      }
      try {
        renderStockBreakdownRows(
          [
            {
              code: '3017',
              name: '奇鋐',
              signal: '熱 · 不建議追價',
              rowKind: 'ai',
              isAnomaly: true,
              todayPct: -1.15,
              todayPnl: -60,
              weight: 0,
              industry: '散熱',
              verdict: '累計+83.6%漲幅高，今日-1.15%。',
            },
          ],
          { focusedStockCode: '3017' }
        )
        expect(calls.length).toBe(1)
        expect(calls[0]).toMatchObject({ behavior: 'smooth', block: 'center' })
      } finally {
        HTMLElement.prototype.getBoundingClientRect = originalGBCR
      }
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })

  it('does NOT call scrollIntoView when card is already in viewport (avoids layout thrash)', () => {
    const calls = []
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function spy(opts) {
      calls.push(opts)
    }
    try {
      const originalGBCR = HTMLElement.prototype.getBoundingClientRect
      HTMLElement.prototype.getBoundingClientRect = function () {
        // entirely inside the 768-px JSDOM default viewport
        return {
          top: 100,
          bottom: 400,
          left: 0,
          right: 100,
          width: 100,
          height: 300,
          x: 0,
          y: 100,
          toJSON() {},
        }
      }
      try {
        renderStockBreakdownRows(
          [
            {
              code: '3017',
              name: '奇鋐',
              signal: '熱 · 不建議追價',
              rowKind: 'ai',
              isAnomaly: true,
              todayPct: -1.15,
              todayPnl: -60,
              weight: 0,
              industry: '散熱',
              verdict: '累計+83.6%漲幅高，今日-1.15%。',
            },
          ],
          { focusedStockCode: '3017' }
        )
        expect(calls.length).toBe(0)
      } finally {
        HTMLElement.prototype.getBoundingClientRect = originalGBCR
      }
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })
})

describe('resolveLegacyMissingAiSignal · round-first tone/magnitude (SWEEP-35 display honesty)', () => {
  // The ±1% tone band and the shown magnitude must come from the SAME rounded value. Before the fix the
  // band read the RAW todayPct while the magnitude was toFixed(2)-rounded, so 0.996 rendered a
  // self-contradictory "平盤 1.00%" (flat label, +1% shown) and -0.004 rendered a signed "平盤 -0.00%".
  it('labels a value that rounds to 1.00% as 順風, matching its +1.004 sibling (was 平盤 1.00%)', () => {
    expect(resolveLegacyMissingAiSignal(0.996)).toBe('順風 +1.00% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(1.004)).toBe('順風 +1.00% · 沒有個股 AI 判定')
    // same displayed number → same tone (previously 0.996 was 平盤, 1.004 was 順風)
    expect(resolveLegacyMissingAiSignal(0.996).slice(0, 2)).toBe(
      resolveLegacyMissingAiSignal(1.004).slice(0, 2)
    )
  })

  it('renders a value that rounds to zero as "0.00%" with no signed zero (was 平盤 -0.00%)', () => {
    expect(resolveLegacyMissingAiSignal(-0.004)).toBe('平盤 0.00% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(0.004)).toBe('平盤 0.00% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(-0.004)).not.toContain('-0.00')
  })

  it('preserves genuine magnitudes and the ±1% boundaries', () => {
    expect(resolveLegacyMissingAiSignal(0.5)).toBe('平盤 0.50% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(-0.5)).toBe('平盤 -0.50% · 沒有個股 AI 判定') // honest small negative
    expect(resolveLegacyMissingAiSignal(0.994)).toBe('平盤 0.99% · 沒有個股 AI 判定') // rounds below 1 → still flat
    expect(resolveLegacyMissingAiSignal(1)).toBe('順風 +1.00% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(-1)).toBe('逆風 -1.00% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(1.5)).toBe('順風 +1.50% · 沒有個股 AI 判定')
    expect(resolveLegacyMissingAiSignal(-1.5)).toBe('逆風 -1.50% · 沒有個股 AI 判定')
  })
})

describe('breakdown 今日 meta-stat KPI · round-first, no signed-zero (SWEEP-35 R2 · Codex same-card dock)', () => {
  // The same card's 今日 meta stat derived its sign AND its pos/neg colour from the RAW todayPct while the
  // magnitude was toFixed(2)-rounded, so a value that rounds to zero showed a red "-0.00%". Round-first +
  // the W1-D-sign convention (a zero magnitude is non-negative → "+0.00%" / pos) removes the misleading
  // signed zero while leaving exact-zero and genuine magnitudes unchanged.
  it('renders a negative value that rounds to zero as "+0.00%" / pos, not "-0.00%" / neg', () => {
    expect(formatBreakdownTodayPct(-0.004)).toBe('+0.00%')
    expect(formatBreakdownTodayPct(-0.004)).not.toContain('-0.00')
    expect(resolveBreakdownTodayPctToneClass(-0.004)).toBe(' pos') // was ' neg' (red)
  })

  it('keeps exact zero as "+0.00%" / pos (W1-D-sign preserved — no regression)', () => {
    expect(formatBreakdownTodayPct(0)).toBe('+0.00%')
    expect(resolveBreakdownTodayPctToneClass(0)).toBe(' pos')
  })

  it('keeps genuine magnitudes and their tone', () => {
    expect(formatBreakdownTodayPct(1.5)).toBe('+1.50%')
    expect(resolveBreakdownTodayPctToneClass(1.5)).toBe(' pos')
    expect(formatBreakdownTodayPct(-0.5)).toBe('-0.50%')
    expect(resolveBreakdownTodayPctToneClass(-0.5)).toBe(' neg')
    expect(formatBreakdownTodayPct(-12.34)).toBe('-12.34%')
    expect(resolveBreakdownTodayPctToneClass(-12.34)).toBe(' neg')
  })

  it('renders missing/non-finite as the "—" placeholder with no tone', () => {
    expect(formatBreakdownTodayPct(null)).toBe('—')
    expect(formatBreakdownTodayPct(undefined)).toBe('—')
    expect(formatBreakdownTodayPct(NaN)).toBe('—')
    expect(resolveBreakdownTodayPctToneClass(null)).toBe('')
    expect(resolveBreakdownTodayPctToneClass(NaN)).toBe('')
  })

  it('the rendered desktop card meta stat shows "+0.00%" / pos (not "-0.00%" / neg) for a -0.004 mover', () => {
    renderStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signal: '順風 · 加碼有理',
          rowKind: 'ai',
          todayPct: -0.004,
          todayPnl: -60,
          weight: 12,
          industry: '半導體',
          verdict: '今日走勢持平。',
        },
      ],
      { focusedStockCode: '2330' }
    )
    const card = screen.getByTestId('stock-breakdown-card')
    const metaStats = within(card).getByTestId('stock-breakdown-meta-stats')
    const valueCell = metaStats.querySelector('.stock-breakdown-meta-stat-value')
    expect(valueCell).toBeTruthy()
    expect(valueCell.textContent).toBe('+0.00%')
    expect(valueCell.textContent).not.toContain('-0.00')
    // an effectively-flat mover must not carry the red `neg` tone
    expect(valueCell.classList.contains('neg')).toBe(false)
    expect(valueCell.classList.contains('pos')).toBe(true)
  })
})

describe('D7 collapsed-row summary copy describes actual moves truthfully', () => {
  it('never says 跟你預期一樣，沒有異動 when collapsed rows include +3.20% and +4.76% anomalies under 逆風', () => {
    renderStockBreakdownRows([
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: 3.2,
        weight: 0.2,
        verdict: '漲幅顯著。',
      },
      {
        code: '2317',
        name: '鴻海',
        signal: '順風 · 加碼有理',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: 4.76,
        weight: 0.2,
        verdict: '放量上漲。',
      },
      {
        code: '2454',
        name: '聯發科',
        signal: '逆風 · 留意停損',
        rowKind: 'ai',
        isAnomaly: false,
        todayPct: -1.5,
        weight: 0.2,
        verdict: '小幅回檔。',
      },
    ])

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-headwind'))
    const collapsed = screen.getByTestId('stock-breakdown-collapsed')
    expect(collapsed.textContent).toContain('另外 2 檔')
    expect(collapsed.textContent).not.toContain('跟你預期一樣')
    expect(collapsed.textContent).not.toContain('沒有異動')
    expect(collapsed.textContent).toContain('不在「逆風」分類')
    expect(collapsed.textContent).toContain('含 2 檔今日異常')
    expect(collapsed.textContent).toContain('2 檔上漲')
  })

  it('reports missing percentage data truthfully when collapsed rows lack todayPct', () => {
    renderStockBreakdownRows([
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: 3.2,
        weight: 0.2,
        verdict: '漲幅顯著。',
      },
      {
        code: '2317',
        name: '鴻海',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        isAnomaly: false,
        todayPct: null,
        weight: 0.2,
        verdict: '缺當日漲跌。',
      },
    ])

    const collapsed = screen.getByTestId('stock-breakdown-collapsed')
    expect(collapsed.textContent).not.toContain('跟你預期一樣')
    expect(collapsed.textContent).toContain('未列入「今日異常」')
    expect(collapsed.textContent).toContain('1 檔缺少漲跌資料')
  })

  it('normal control: summarizes flat/small non-anomaly collapsed rows accurately', () => {
    renderStockBreakdownRows([
      {
        code: '2330',
        name: '台積電',
        signal: '順風 · 加碼有理',
        rowKind: 'ai',
        isAnomaly: true,
        todayPct: 3.5,
        weight: 0.2,
        verdict: '漲幅顯著。',
      },
      {
        code: '1101',
        name: '台泥',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        isAnomaly: false,
        todayPct: 0,
        weight: 0.1,
        verdict: '平盤。',
      },
      {
        code: '1102',
        name: '亞泥',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        isAnomaly: false,
        todayPct: -0.4,
        weight: 0.1,
        verdict: '小跌。',
      },
    ])

    const collapsed = screen.getByTestId('stock-breakdown-collapsed')
    expect(collapsed.textContent).toContain('未列入「今日異常」：1 檔下跌、1 檔平盤。')
  })

  it('M3: renders 資料不足 instead of 無連續 when latest institutional actor is null, while preserving 無連續 for genuine 0 and saved legacy reports', () => {
    // 1. Latest day foreign is null (from real computeInstitutionalStreak) and other actors are 0
    const missingStreak = computeInstitutionalStreak([
      { date: '2026-12-31', foreign: null, trust: 0, dealer: 0 },
      { date: '2026-12-30', foreign: 500, trust: 100, dealer: 50 },
    ])
    const { unmount } = render(
      <StockBreakdownSection
        holdings={[]}
        dailyReport={buildDailyReport([
          {
            code: '2330',
            name: '台積電',
            signal: '穩 · 按計畫檢查',
            isAnomaly: true,
            todayPct: 1.2,
            weight: 0.28,
            verdict: '法人缺外資數字。',
            rowKind: 'ai',
            financialEvidence: {
              targetConsensus: null,
              valuation: {},
              institutionalStreak: {
                ...missingStreak,
                rowCount: 2,
                latestDate: '2026-12-31',
              },
            },
          },
        ])}
      />
    )
    const missingKpi = getKpiCell('foreignStreak')
    expect(missingKpi).toHaveTextContent('資料不足')
    expect(missingKpi).not.toHaveTextContent('無連續')
    const missingStrip = screen.getByTestId('stock-breakdown-evidence-strip')
    expect(missingStrip).toHaveTextContent('法人買賣超：資料不足')
    expect(missingStrip).not.toHaveTextContent('無連續買賣')
    unmount()

    // 2. Genuine 0 on latest day (and saved old reports with 0) still shows 無連續 / 無連續買賣
    const zeroStreak = computeInstitutionalStreak([
      { date: '2026-12-31', foreign: 0, trust: 0, dealer: 0 },
      { date: '2026-12-30', foreign: 500, trust: 100, dealer: 50 },
    ])
    const renderedZero = render(
      <StockBreakdownSection
        holdings={[]}
        dailyReport={buildDailyReport([
          {
            code: '2317',
            name: '鴻海',
            signal: '穩 · 按計畫檢查',
            isAnomaly: true,
            todayPct: 0,
            weight: 0.15,
            verdict: '當日法人皆無買賣超。',
            rowKind: 'ai',
            financialEvidence: {
              targetConsensus: null,
              valuation: {},
              institutionalStreak: {
                ...zeroStreak,
                rowCount: 2,
                latestDate: '2026-12-31',
              },
            },
          },
        ])}
      />
    )
    const zeroKpi = getKpiCell('foreignStreak')
    expect(zeroKpi).toHaveTextContent('無連續')
    expect(zeroKpi).not.toHaveTextContent('資料不足')
    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent(
      '法人買賣超：無連續買賣'
    )
    renderedZero.unmount()

    // 3. Mixed: foreign null (資料不足 in KPI) while trust has a 2-day streak (shown in strip)
    renderFinancialEvidenceRow({
      targetConsensus: null,
      valuation: {},
      institutionalStreak: {
        foreignStreakDays: null,
        trustStreakDays: 2,
        dealerStreakDays: 0,
        rowCount: 2,
        latestDate: '2026-12-31',
      },
    })
    expect(getKpiCell('foreignStreak')).toHaveTextContent('資料不足')
    expect(screen.getByTestId('stock-breakdown-evidence-strip')).toHaveTextContent('投信連 2 買')
  })

  it('Fix-10 Major 2: parses comma-formatted todayPnl "1,080" identically to 1080 and keeps true/—/"" null', () => {
    const formattedRow = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      signal: '穩 · 按計畫檢查',
      todayPct: 2.16,
      todayPnl: '1,080',
      rowKind: 'ai',
    })
    const numericRow = normalizeFirstStockRow({
      code: '2330',
      name: '台積電',
      signal: '穩 · 按計畫檢查',
      todayPct: 2.16,
      todayPnl: 1080,
      rowKind: 'ai',
    })
    expect(formattedRow.todayPnl).toBe(1080)
    expect(formattedRow.todayPnl).toBe(numericRow.todayPnl)

    for (const badPnl of [true, '—', '']) {
      const invalidRow = normalizeFirstStockRow({
        code: '2330',
        name: '台積電',
        signal: '穩 · 按計畫檢查',
        todayPct: 2.16,
        todayPnl: badPnl,
        rowKind: 'ai',
      })
      expect(invalidRow.todayPnl).toBeNull()
    }
  })
})
