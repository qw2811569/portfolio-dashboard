// @vitest-environment jsdom

/**
 * Holdings 持倉 視覺契約 lock tests.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/HOLDINGS-PAGE-DESIGN-LOCK.md
 *   🜕 .tmp/chips-design-v2/untitled/project/v2/holdings.jsx (canonical, same
 *     handoff bundle as chips-v2.1; holdings.jsx is unchanged) —— 此路徑未進版控且已不存在（`.tmp/` 是暫存區）。
 *   tracked bundle 的 docs/design-handoff/2026-06-09設計交接檔/project/v2/holdings.jsx 是**另一版**
 *   （CHIPS LOCK 記 399 行，tracked 為 511 行），不可當同一份；
 *   本測試的契約以同目錄的 *-DESIGN-LOCK.md 為準。
 *
 * Covers §「契約 1-7」 per the LOCK. Trigger: BG drift-audit `wf_9535e63d`
 * surfaced the signal-pill HIGH drift after PR #438 chips redesign.
 */

import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { IndustryNewsCard } from '../../src/components/holdings/IndustryNewsCard.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { C } from '../../src/theme.js'

// jsdom normalizes #RRGGBB inline-style color to `rgb(r, g, b)`.
function rgbOfHex(hex) {
  const m = String(hex)
    .trim()
    .match(/^#?([0-9a-f]{6})$/i)
  if (!m) return String(hex).toLowerCase()
  const n = parseInt(m[1], 16)
  return `rgb(${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff})`
}
function canonColor(input) {
  const trimmed = String(input || '').trim()
  return trimmed.startsWith('#') ? rgbOfHex(trimmed) : trimmed.toLowerCase()
}

function emptyThesisDossierByCode(holdings) {
  return new Map(
    holdings.map((holding) => [
      holding.code,
      {
        code: holding.code,
        name: holding.name,
        thesis: { text: '', pillars: [] },
      },
    ])
  )
}

// Minimal harness — focuses purely on the visual contracts without
// dragging the full HoldingsTableHarness from tests/components/...
function MiniHarness({ holdings = [], initialExpanded = null }) {
  const [expandedStock, setExpandedStock] = useState(initialExpanded)
  return (
    <HoldingsTable
      holdings={holdings}
      totalHoldingsCount={holdings.length}
      dossierByCode={emptyThesisDossierByCode(holdings)}
      expandedStock={expandedStock}
      setExpandedStock={setExpandedStock}
      onOpenDetail={() => {}}
      thesisWriteEnabled={true}
      onOpenDirectThesisEditor={() => {}}
      detailStockCode={null}
      registerDetailTriggerRef={() => () => {}}
      filters={null}
      sort={null}
      onApplyFilter={() => {}}
      onSetSort={() => {}}
    />
  )
}

const baseStock = (overrides = {}) => ({
  code: '2330',
  name: '台積電',
  qty: 10,
  cost: 990,
  price: 1015,
  value: 10_150,
  type: '股票',
  industry: '半導體',
  ...overrides,
})

describe('Holdings · 契約 1 signal pill = SOLID tone bg + bone-soft text (HIGH)', () => {
  it('default-tone pill renders with solid var(--cta) bg and bone-soft text, NO border, padding 2px 8px', () => {
    render(
      <MiniHarness
        holdings={[
          baseStock({ tag: '主力進場' }), // explicit tag → default tone (non-cut)
        ]}
      />
    )
    const pill = screen.getByTestId('holdings-signal-pill')
    expect(pill.getAttribute('data-signal-tone')).toBe('default')
    // Solid background — direct token reference, NOT an alpha string.
    expect(canonColor(pill.style.background)).toBe(canonColor(C.cta))
    expect(canonColor(pill.style.color)).toBe(canonColor(C.boneSoft))
    // 紅線: no border on the pill.
    expect(pill.style.border).toBe('')
    expect(pill.style.padding).toBe('2px 8px')
    expect(pill.style.borderRadius).toBe('999px')
    // Qwen R1: spec lists ONLY { fontSize, padding, borderRadius, background,
    // color, letterSpacing } — fontWeight + lineHeight are unauthorized
    // additions that must NOT be set inline.
    expect(pill.style.fontWeight).toBe('')
    expect(pill.style.lineHeight).toBe('')
  })

  it('cut-tone pill renders with solid var(--negative) bg + bone-soft text', () => {
    render(
      <MiniHarness
        holdings={[
          baseStock({
            code: '3013',
            name: '晟銘電',
            tag: '停損',
            signal: 'cut',
            // Force pnl < 0 + cut signal → 'cut' tone path.
            price: 800,
            cost: 1000,
          }),
        ]}
      />
    )
    const pill = screen.getByTestId('holdings-signal-pill')
    expect(pill.getAttribute('data-signal-tone')).toBe('cut')
    expect(canonColor(pill.style.background)).toBe(canonColor(C.negative))
    expect(canonColor(pill.style.color)).toBe(canonColor(C.boneSoft))
    expect(pill.style.border).toBe('')
  })

  it('signal pill is NEVER rendered with an alpha-wash background (regression guard)', () => {
    render(<MiniHarness holdings={[baseStock({ tag: '順風' })]} />)
    const pill = screen.getByTestId('holdings-signal-pill')
    // 紅線: bg must not be an `rgba(...)` 4-arg alpha string AND must not
    // be a value computed via the project's alpha() helper (which yields
    // 8-char hex like `#EC662D29`). Qwen R1 strengthened: also catch the
    // hex-alpha form, not just the rgba(...) form.
    expect(pill.style.background).not.toMatch(/rgba\(/i)
    expect(pill.style.background).not.toMatch(/^#[0-9a-f]{8}$/i)
    // Color must NOT be a tone token (C.negative / C.cta / C.ctaSoft).
    expect(canonColor(pill.style.color)).not.toBe(canonColor(C.negative))
    expect(canonColor(pill.style.color)).not.toBe(canonColor(C.cta))
    expect(canonColor(pill.style.color)).not.toBe(canonColor(C.ctaSoft))
  })

  it('edge case · cut-signal WITHOUT explicit tag still derives a cut-tone pill via heuristic', () => {
    // Qwen R1 caught: a holding with signal='cut' but no `tag` field
    // could silently render no pill at all (signalTag becomes ''), which
    // hides the cut-tone callout the user needs. Guard: deep loss (≤-12%)
    // triggers the '停損' heuristic per getHoldingSignalTag(), so the
    // pill always renders for genuinely-cut positions.
    render(
      <MiniHarness
        holdings={[
          baseStock({
            code: '3013',
            name: '晟銘電',
            signal: 'cut',
            price: 800, // 20% loss → triggers '停損' heuristic
            cost: 1000,
            // NO `tag` field on purpose.
          }),
        ]}
      />
    )
    const pill = screen.getByTestId('holdings-signal-pill')
    expect(pill.getAttribute('data-signal-tone')).toBe('cut')
    expect(canonColor(pill.style.background)).toBe(canonColor(C.negative))
    expect(pill.textContent).toBe('停損')
  })
})

describe('Holdings · 契約 2 left color bar tone palette (HIGH)', () => {
  const cases = [
    { label: 'up', stock: { price: 1100, cost: 1000 }, expectedTone: 'up' },
    {
      label: 'down (loss, no cut)',
      stock: { price: 900, cost: 1000 },
      expectedTone: 'down',
    },
    {
      label: 'warning (loss + cut signal)',
      stock: { price: 800, cost: 1000, signal: 'cut', tag: '停損' },
      expectedTone: 'warning',
    },
    {
      label: 'flat (pnl=0)',
      stock: { price: 1000, cost: 1000 },
      expectedTone: 'flat',
    },
  ]
  for (const tc of cases) {
    it(`tone="${tc.expectedTone}" for ${tc.label}`, () => {
      render(<MiniHarness holdings={[baseStock(tc.stock)]} />)
      // The bar element carries data-row-tone-bar (per HoldingsTable.jsx:814).
      const bar = document.querySelector('[data-row-tone-bar]')
      expect(bar).not.toBeNull()
      expect(bar.getAttribute('data-row-tone-bar')).toBe(tc.expectedTone)
    })
  }
})

describe('Holdings · 契約 3 row is a LIST row, NOT card-grid (HIGH)', () => {
  it('row container uses explicit pixel/auto column template (NEVER auto-fit)', () => {
    render(<MiniHarness holdings={[baseStock()]} />)
    const row = screen.getByTestId('holding-row-2330')
    const template = row.style.gridTemplateColumns || ''
    // 紅線: row layout must NOT use card-grid auto-fit per §0.4.
    expect(template).not.toMatch(/auto-fit/i)
    expect(template).not.toMatch(/repeat\(/i)
    // Sanity: should still be a grid with several explicit tracks.
    expect(template.split(/\s+/).filter(Boolean).length).toBeGreaterThan(2)
  })
})

describe('Holdings · 契約 4 expanded panel has exactly 3 content slots (HIGH)', () => {
  it('expanded panel exposes EXACTLY 3 data-expanded-slot attrs (price-position / value-share / ai-observation)', () => {
    // Qwen R1+R2 LOCK §4 gap. §5.5 forbids 「不要加 5 個資訊欄位（保持 3
    // 個——成本/市值/AI 觀察）」. Use data-expanded-slot attributes so the
    // contract is robust against CSS-class refactors.
    render(<MiniHarness holdings={[baseStock()]} initialExpanded={'2330'} />)
    const expanded = screen.queryByTestId(/^holding-editorial-expanded-/)
    expect(expanded).not.toBeNull()
    const slots = Array.from(expanded.querySelectorAll('[data-expanded-slot]')).map((el) =>
      el.getAttribute('data-expanded-slot')
    )
    expect(slots).toEqual(
      expect.arrayContaining(['price-position', 'value-share', 'ai-observation'])
    )
    expect(slots).toHaveLength(3)
  })
})

describe('Holdings · 契約 5 one-action rule on the row (HIGH)', () => {
  it('the entire row (expanded) contains at most ONE <button> across all descendants', () => {
    // Qwen R2 strengthening: previous test scoped only to the expanded
    // panel — a 寫理由 button rendered on the row meta line OUTSIDE the
    // expanded panel would slip past. Look at the whole row wrapper now.
    render(<MiniHarness holdings={[baseStock()]} initialExpanded={'2330'} />)
    const row = screen.getByTestId('holding-row-2330')
    // The row's outer wrapper holds both the row itself and the
    // accordion (.holding-acc).
    const wrapper = row.parentElement
    const buttons = wrapper.querySelectorAll('button')
    expect(buttons.length).toBeLessThanOrEqual(1)
    expect(screen.queryByTestId('holding-write-thesis-2330')).not.toBeInTheDocument()
    expect(Array.from(buttons).map((button) => String(button.textContent || '').trim())).toEqual([
      '展開完整詳情 →',
    ])
  })

  it('expanded row (legacy scope) also limited to ONE <button>', () => {
    render(<MiniHarness holdings={[baseStock()]} initialExpanded={'2330'} />)
    const expanded = screen.queryByTestId(/holding-editorial-expanded-/)
    expect(expanded).not.toBeNull()
    const buttons = expanded.querySelectorAll('button')
    // Multiple buttons would violate the spec one-action rule. The
    // 展開完整詳情 CTA is allowed; any additional 寫理由/編輯論述 chip is not.
    expect(buttons.length).toBeLessThanOrEqual(1)
    expect(screen.queryByTestId('holding-write-thesis-2330')).not.toBeInTheDocument()
    expect(Array.from(buttons).map((button) => String(button.textContent || '').trim())).toEqual([
      '展開完整詳情 →',
    ])
  })
})

describe('Holdings · 契約 6 .serif className on the holding name', () => {
  it('name element carries the .serif class so global typography rules apply', () => {
    render(<MiniHarness holdings={[baseStock()]} />)
    // Real className per HoldingsTable.jsx:871 is `serif holdings-canonical-stock-name`.
    const name = document.querySelector('.holdings-canonical-stock-name.serif')
    expect(name).not.toBeNull()
    expect(name.textContent).toContain('台積電')
  })
})

describe('Holdings · 契約 10 詳情新聞空態', () => {
  const sentence = '系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。'
  it('renders the trimmed authority sentence and retains the quality notice', () => {
    render(
      <IndustryNewsCard
        items={[]}
        stockName="台積電"
        emptyCopy={`  ${sentence}  `}
        qualityPolicyMode="enforce"
        droppedCount={2}
      />
    )
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(sentence)
    expect(screen.getByText(sentence)).toBeVisible()
    expect(screen.queryByText('這一版沒有 台積電 的產業新聞。')).toBeNull()
    expect(screen.getByText('（本週已過濾 2 則來源品質較低的內容。）')).toBeVisible()
  })
  it.each([null, undefined, '', '  ', 0, 1, true, [], {}, new Date('2026-10-12')])(
    'uses state-only for invalid sentence %j',
    (emptyCopy) => {
      render(
        <IndustryNewsCard
          items={[]}
          stockName="台積電"
          emptyCopy={emptyCopy}
          qualityPolicyMode="enforce"
          droppedCount={2}
        />
      )
      expect(screen.getByText('這一版沒有 台積電 的產業新聞。')).toBeVisible()
      expect(screen.getByText('（本週已過濾 2 則來源品質較低的內容。）')).toBeVisible()
      expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
    }
  )
  it('keeps missing-name fallback', () => {
    render(<IndustryNewsCard items={[]} />)
    expect(screen.getByText('這一版沒有 本檔 的產業新聞。')).toBeVisible()
  })
  it('keeps real news, ready state and expansion without any empty sentence', () => {
    render(
      <IndustryNewsCard
        items={Array.from({ length: 4 }, (_, n) => ({
          id: `${n}`,
          date: '2026-10-12',
          time: '09:00',
          title: `實際新聞 ${n}`,
          source: '公開資訊觀測站',
          impactLevel: 'low',
          dayDelta: 0,
        }))}
        stockName="台積電"
        emptyCopy={sentence}
      />
    )
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByText('實際新聞 0')).toBeVisible()
    expect(screen.queryByText(sentence)).toBeNull()
    expect(screen.getByRole('button', { name: /顯示全部/ })).toBeVisible()
  })
})

// #881 contract 13: production section, expected wording fixed here.
describe('Holdings · completion details contract 13', () => {
  it('shows four summaries while collapsed, complete rows on CTA, stays open across recomputation', async () => {
    const { default: Completion } =
      await import('../../src/components/holdings/HoldingCompletionDetails.jsx')
    const { buildHoldingCompletion } = await import('../../src/lib/holdingCompletion.js')
    const { createCompletionFocusIntent } =
      await import('../../src/hooks/useCompletionFocusIntent.js')
    const { completionReadings, holding, history } =
      await import('../fixtures/holding-completion.js')
    const { fireEvent, within, waitFor } = await import('@testing-library/react')
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings(Array.from({ length: 8 }, (_, i) => holding(String(i + 1)))),
      history: history(),
    })
    const { rerender } = render(<Completion data={data} viewMode="retail" />)
    const section = screen.getByTestId('holdings-completion-details')
    expect(within(section).getByTestId('holdings-completion-aggregate').textContent).toBe(
      '待補齊 8 檔目標價缺 8 檔財報缺 8 檔狀態待確認 0 檔'
    )
    expect(within(section).queryAllByTestId('holding-completion-row')).toHaveLength(0)
    const intent = createCompletionFocusIntent(data.viewScope)
    rerender(<Completion data={data} focusIntent={intent} viewMode="retail" />)
    await waitFor(() =>
      expect(within(section).getByTestId('holdings-completion-heading')).toHaveFocus()
    )
    expect(within(section).getAllByTestId('holding-completion-row')).toHaveLength(8)
    expect(within(section).getAllByTestId('holding-completion-dataset')[0]).toHaveTextContent(
      '目標價：缺少可用資料'
    )
    rerender(<Completion data={{ ...data }} focusIntent={intent} viewMode="retail" />)
    expect(within(section).getAllByTestId('holding-completion-row')).toHaveLength(8)
    fireEvent.click(within(section).getByTestId('holdings-completion-toggle'))
    expect(within(section).queryAllByTestId('holding-completion-row')).toHaveLength(0)
  })
  it('insider HTML contains no code/name and always retains four summaries, including zero', async () => {
    const { default: Completion } =
      await import('../../src/components/holdings/HoldingCompletionDetails.jsx')
    const { buildHoldingCompletion } = await import('../../src/lib/holdingCompletion.js')
    const { completionReadings, holding, history } =
      await import('../fixtures/holding-completion.js')
    const { fireEvent, within, waitFor } = await import('@testing-library/react')
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([holding()]),
      history: history(),
    })
    render(<Completion data={data} viewMode="insider-compressed" />)
    const section = screen.getByTestId('holdings-completion-details')
    fireEvent.click(within(section).getByTestId('holdings-completion-toggle'))
    expect(section.outerHTML).not.toContain('2330')
    expect(section.outerHTML).not.toContain('名稱')
    expect(within(section).getByTestId('holdings-completion-aggregate').textContent).toBe(
      '待補齊 1 檔目標價缺 1 檔財報缺 1 檔狀態待確認 0 檔'
    )
  })
})

describe('#881 financial failure messages in completion rows', () => {
  it.each([
    ['quota-exceeded', 'FinMind 本輪查詢額度已用盡。'],
    ['api-timeout', 'FinMind 本輪查詢逾時。'],
    ['schema-error', 'FinMind 本輪回傳資料格式異常。'],
  ])(
    '%s keeps saved values / known date / unknown date / zero-history distinct',
    async (failure, prefix) => {
      const { cleanup, within } = await import('@testing-library/react')
      const { CompletionDataset } =
        await import('../../src/components/holdings/HoldingCompletionDetails.jsx')
      for (const [state, sourceDay, values, suffix] of [
        [
          'available',
          '2026-10-15',
          ['EPS 0', '2026Q2', 'MOPS'],
          '沿用已保存資料。截至 10/15。本輪未取得資料。',
        ],
        ['available', null, ['EPS 0'], '沿用已保存資料。來源日期未知。本輪未取得資料。'],
        ['missing', null, [], '本機沒有可用歷史資料，本輪未取得資料。'],
      ]) {
        cleanup()
        const { container } = render(
          <CompletionDataset
            dataset="fundamentals"
            value={{
              state,
              values,
              failures: [
                {
                  code: '2330',
                  dataset: 'financials',
                  label: '財報',
                  reason: failure,
                  history: state === 'available' ? { sourceDate: sourceDay, values } : null,
                },
              ],
            }}
          />
        )
        expect(within(container).getByTestId('finmind-degraded-message').textContent).toBe(
          prefix + suffix
        )
        if (state === 'available') expect(container).toHaveTextContent('EPS 0')
        else expect(container).not.toHaveTextContent('沿用已保存資料')
      }
    }
  )
})

import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'

import { mergeFinmindHistory } from '../../src/lib/finmindHistory.js'

describe('#1478 · FinMind degraded 三態逐字契約', () => {
  const expected = [
    [
      'quota-exceeded',
      'FinMind 本輪查詢額度已用盡。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪查詢額度已用盡。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪查詢額度已用盡。本機沒有可用歷史資料，本輪未取得資料。',
    ],
    [
      'api-timeout',
      'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪查詢逾時。本機沒有可用歷史資料，本輪未取得資料。',
    ],
    [
      'upstream-schema-error',
      'FinMind 本輪回傳資料格式異常。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪回傳資料格式異常。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。',
    ],
  ]
  for (const [reason, ...messages] of expected) {
    for (const [index, history] of ['known', 'unknown', 'zero'].entries()) {
      it(`${reason}/${history} keeps its own value and source date`, () => {
        const data =
          history === 'zero'
            ? []
            : [{ ...(history === 'known' ? { date: '2026-10-15' } : {}), per: 20 }]
        const state = {
          error: { reason },
          degraded: true,
          fetchedAt: '2026-10-17T12:00:00+08:00',
          fallbackSnapshot: { cacheTs: Date.parse('2026-10-17T12:00:00+08:00') },
        }
        const dossier = {
          code: '2330',
          freshness: { fundamentals: 'stale' },
          finmindDegraded: { reason },
          finmind: mergeFinmindHistory(
            { valuation: data },
            { valuation: [] },
            { valuation: state },
            '2330'
          ),
        }
        render(
          <HoldingsPanel
            activePortfolioId="me"
            holdings={[{ code: '2330', name: '台積電', qty: 1 }]}
            holdingDossiers={[dossier]}
          />
        )
        const row = screen.getByTestId('finmind-degraded-row')
        expect(row.getAttribute('data-code')).toBe('2330')
        expect(row.getAttribute('data-dataset')).toBe('valuation')
        expect(row.getAttribute('data-source-date')).toBe(history === 'known' ? '2026-10-15' : null)
        expect(row.querySelector('[data-testid="finmind-degraded-message"]').textContent).toBe(
          messages[index]
        )
        expect(row.textContent).not.toMatch(/前一版|資料更新中|10\/17/)
        if (history !== 'zero')
          expect(row.querySelector('[data-testid="finmind-history-values"]').textContent).toBe(
            '本益比: 20'
          )
        else expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
        expect(row.querySelectorAll('.as-of-label')).toHaveLength(history === 'known' ? 1 : 0)
      })
    }
  }
})

import { FinmindFailureRows } from '../../src/components/common/FinmindFailureRows.jsx'
import { AsOfLabel } from '../../src/components/common/AsOfLabel.jsx'
import { buildFinmindFailureRows } from '../../src/lib/finmindHistory.js'

it('#1478 forwards the full original ISO source date to the shared AsOfLabel', () => {
  const dossier = {
    code: '2330',
    finmind: mergeFinmindHistory(
      { valuation: [{ date: '2026-10-15', per: 20 }] },
      { valuation: [] },
      { valuation: { error: { reason: 'api-timeout' }, fetchedAt: '2026-10-17T12:00:00+08:00' } },
      '2330'
    ),
  }
  const labels = []
  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (!node || typeof node !== 'object') return
    if (node.type === AsOfLabel) labels.push(node.props)
    visit(node.props?.children)
  }
  visit(FinmindFailureRows({ rows: buildFinmindFailureRows([dossier]) }))
  expect(labels).toEqual([{ resolvedTradingDay: '2026-10-15', isFallback: false }])
})

it('#1478 compressed view preserves failure disclosure without exposing a holding code or value', () => {
  const dossier = {
    code: '2330',
    name: '台積電',
    freshness: { fundamentals: 'stale' },
    finmindDegraded: { reason: 'api-timeout' },
    finmind: mergeFinmindHistory(
      { valuation: [{ date: '2026-10-15', per: 20 }] },
      { valuation: [] },
      { valuation: { error: { reason: 'api-timeout' } } },
      '2330'
    ),
  }
  render(
    <HoldingsPanel
      activePortfolioId="me"
      viewMode="insider-compressed"
      holdingDossiers={[dossier]}
    />
  )
  const row = screen.getByTestId('finmind-degraded-row')
  expect(row.getAttribute('data-code')).toBeNull()
  expect(row.textContent).not.toMatch(/2330|台積電|本益比: 20/)
  expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
  expect(row.querySelector('[data-testid="finmind-degraded-message"]').textContent).toBe(
    'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。'
  )
})

import {
  clientStateFromRoutePayload,
  dossierFrom,
  projection,
} from '../fixtures/pd8/maintenanceProjection.mjs'

describe('PD-8 · FinMind 週日維護（HOLDINGS 契約 12.3）', () => {
  const LEAD = 'FinMind 維護中（每週日 00:00–07:00）。'
  const valuationState = () =>
    clientStateFromRoutePayload(projection.finmindValuationInWindowEmpty, {
      dataset: 'valuation',
      code: '2330',
      startDate: '2026-11-01',
      endDate: '2026-12-04',
    })

  it.each([
    ['known', [{ date: '2026-10-15', per: 20 }], `${LEAD}沿用已保存資料。截至 10/15。`],
    ['unknown', [{ per: 20 }], `${LEAD}沿用已保存資料。來源日期未知。`],
    ['zero', [], `${LEAD}本機沒有可用歷史資料。`],
  ])(
    '%s history: neutral maintenance row, no failure row, no accuracy gate',
    async (history, baseRows, message) => {
      const state = await valuationState()
      expect(state.error?.reason).toBe('finmind-maintenance') // the real normalizer kept the API's typed reason
      render(
        <HoldingsPanel
          activePortfolioId="me"
          holdings={[{ code: '2330', name: '台積電', qty: 1 }]}
          holdingDossiers={[
            dossierFrom({
              code: '2330',
              dataset: 'valuation',
              baseRows,
              state,
              mergeFinmindHistory,
            }),
          ]}
        />
      )
      const row = screen.getByTestId('finmind-maintenance-row')
      expect(row.getAttribute('data-code')).toBe('2330')
      expect(row.getAttribute('data-dataset')).toBe('valuation')
      expect(row.querySelector('[data-testid="finmind-maintenance-message"]').textContent).toBe(
        message
      )
      expect(row.querySelectorAll('.as-of-label')).toHaveLength(history === 'known' ? 1 : 0)
      if (history !== 'zero')
        expect(row.querySelector('[data-testid="finmind-history-values"]').textContent).toBe(
          '本益比: 20'
        )
      expect(screen.queryByTestId('finmind-degraded-row')).toBeNull()
      expect(document.querySelector('[data-testid="accuracy-gate-block"]')).toBeNull()
      expect(document.body.textContent).not.toMatch(
        /本輪查詢逾時|額度已用盡|格式異常|資料更新中|分析逾時/
      )
    }
  )

  it('mixed: maintenance on 2330 and a real timeout on 2454 — both visible, the real failure still raises the gate', async () => {
    const state = await valuationState()
    const timeout = {
      code: '2454',
      freshness: { fundamentals: 'stale' },
      finmindDegraded: { reason: 'api-timeout' },
      finmind: mergeFinmindHistory(
        { valuation: [{ date: '2026-10-15', per: 30 }] },
        { valuation: [] },
        { valuation: { error: { reason: 'api-timeout' }, degraded: true } },
        '2454'
      ),
    }
    render(
      <HoldingsPanel
        activePortfolioId="me"
        holdings={[
          { code: '2330', name: '台積電', qty: 1 },
          { code: '2454', name: '聯發科', qty: 1 },
        ]}
        holdingDossiers={[
          dossierFrom({
            code: '2330',
            dataset: 'valuation',
            baseRows: [{ date: '2026-10-15', per: 20 }],
            state,
            mergeFinmindHistory,
          }),
          timeout,
        ]}
      />
    )
    expect(screen.getByTestId('finmind-maintenance-row').getAttribute('data-code')).toBe('2330')
    expect(screen.getByTestId('finmind-degraded-row').getAttribute('data-code')).toBe('2454')
    expect(screen.getByTestId('finmind-degraded-message').textContent).toBe(
      'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。'
    )
    expect(document.querySelector('[data-testid="accuracy-gate-block"]')).not.toBeNull()
  })

  it('negative: a healthy weekday response shows neither row; 07:00 projection (no typed reason) shows no maintenance', async () => {
    render(
      <HoldingsPanel
        activePortfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 1 }]}
        holdingDossiers={[
          {
            code: '2330',
            freshness: { fundamentals: 'fresh' },
            finmind: mergeFinmindHistory(
              { valuation: [] },
              { valuation: [{ date: '2026-12-04', per: 21 }] },
              { valuation: { data: [] } },
              '2330'
            ),
          },
        ]}
      />
    )
    expect(screen.queryByTestId('finmind-maintenance-row')).toBeNull()
    expect(screen.queryByTestId('finmind-degraded-row')).toBeNull()
    expect(document.body.textContent).not.toContain('FinMind 維護中')
  })
})

describe('PD-8 R2 · 壓縮模式／07:00 撤下／根頁 hydration 邊界', () => {
  const baseRows = [{ date: '2026-10-15', per: 20 }]
  const maintenanceDossier = async () =>
    dossierFrom({
      code: '2330',
      dataset: 'valuation',
      baseRows,
      state: await clientStateFromRoutePayload(projection.finmindValuationInWindowEmpty, {
        dataset: 'valuation',
        code: '2330',
        startDate: '2026-11-01',
        endDate: '2026-12-04',
      }),
      mergeFinmindHistory,
    })

  it('insider-compressed (示範乙): neutral maintenance message without stock name, code, data-code or values', async () => {
    render(
      <HoldingsPanel
        activePortfolioId="9990"
        viewMode="insider-compressed"
        holdingDossiers={[{ ...(await maintenanceDossier()), name: '台積電' }]}
      />
    )
    const row = screen.getByTestId('finmind-maintenance-row')
    expect(row.getAttribute('data-code')).toBeNull()
    expect(row.getAttribute('data-dataset')).toBe('valuation')
    expect(row.textContent).not.toMatch(/2330|台積電|本益比: 20/)
    expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
    expect(row.querySelector('[data-testid="finmind-maintenance-message"]').textContent).toBe(
      'FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。截至 10/15。'
    )
    expect(document.querySelector('[data-code]')).toBeNull()
  })

  it('07:00 refresh: a healthy response for the same dataset replaces the maintenance state and the row is gone', async () => {
    const inWindow = await maintenanceDossier()
    const healthy = await clientStateFromRoutePayload(
      {
        success: true,
        dataset: 'valuation',
        code: '2330',
        data: [{ date: '2026-12-04', per: 21 }],
      },
      { dataset: 'valuation', code: '2330', startDate: '2026-11-01', endDate: '2026-12-04' }
    )
    const refreshed = {
      ...inWindow,
      finmindDegraded: null,
      finmind: mergeFinmindHistory(
        inWindow.finmind,
        { valuation: healthy.data },
        { valuation: healthy },
        '2330'
      ),
    }
    render(
      <HoldingsPanel
        activePortfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 1 }]}
        holdingDossiers={[refreshed]}
      />
    )
    expect(screen.queryByTestId('finmind-maintenance-row')).toBeNull()
    expect(document.body.textContent).not.toContain('FinMind 維護中')
  })

  it('root-page boundary: a stored dossier carries no FinMind persistence — buildHoldingDossiers resets finmind', async () => {
    // Refutes "the jsdom history row proves the root page keeps old data": the root app rebuilds dossiers
    // from holdings/targets/fundamentals (usePortfolioPersistence → buildHoldingDossiers) with finmind: null
    // and re-enriches it from /api/finmind. Rows saved inside `pf-<pid>-holding-dossiers-v1` never come back.
    const { buildHoldingDossiers } = await import('../../src/lib/dossierUtils.js')
    const [rebuilt] = buildHoldingDossiers({
      holdings: [{ code: '2330', name: '台積電', qty: 1, price: 1000, cost: 900, type: '股票' }],
      watchlist: [],
      targets: {},
      fundamentals: {},
      analystReports: {},
      newsEvents: [],
      researchHistory: [],
      strategyBrain: null,
      marketPriceCache: null,
      marketPriceSync: null,
      stockMeta: {},
    })
    expect(rebuilt.code).toBe('2330')
    expect(rebuilt.finmind ?? null).toBeNull()
  })
})

it('PD-8 R2 · root-page path: rebuilt dossier (finmind null) + the API serving its day-cache last-good rows → 沿用已保存資料 with the row date', async () => {
  const payload = projection.finmindValuationInWindowLastGood
  expect(payload.source).toBe('day-cache-maintenance')
  const state = await clientStateFromRoutePayload(payload, {
    dataset: 'valuation',
    code: '2330',
    startDate: '2026-11-01',
    endDate: '2026-12-04',
  })
  const dossier = dossierFrom({
    code: '2330',
    dataset: 'valuation',
    baseRows: [],
    state,
    mergeFinmindHistory,
  })
  render(
    <HoldingsPanel
      activePortfolioId="me"
      holdings={[{ code: '2330', name: '台積電', qty: 1 }]}
      holdingDossiers={[dossier]}
    />
  )
  const row = screen.getByTestId('finmind-maintenance-row')
  expect(row.getAttribute('data-source-date')).toBe('2026-12-03')
  expect(row.querySelector('[data-testid="finmind-maintenance-message"]').textContent).toBe(
    'FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。截至 12/3。'
  )
  expect(row.querySelector('[data-testid="finmind-history-values"]').textContent).toContain(
    '本益比: 20.1'
  )
})

describe('Holdings · 契約 14 抽屜法人動向 5 日累計與不齊規則 (PD-92)', () => {
  const drawerBase = {
    code: '2330',
    displayName: '台積電',
    position: { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 },
    freshness: {
      targets: '2026-11-12',
      fundamentals: '2026-11-12',
      daily: '2026-11-12',
      events: '2026-11-12',
      statuses: { targets: 'fresh', fundamentals: 'fresh', daily: 'fresh', events: 'fresh' },
    },
    thesis: { text: '', pillars: [] },
    recentDailyMentions: [],
    relatedEvents: [],
    shareholdingFlow: null,
  }

  it('5 complete trading days keep exact copy with as-of label', () => {
    render(
      <HoldingDetailPane
        open
        detail={{
          ...drawerBase,
          institutionalFlow: {
            lastUpdated: '2026-11-12',
            total5d: 1750,
            series: [
              { date: '2026-11-06', value: 20 },
              { date: '2026-11-09', value: 260 },
              { date: '2026-11-10', value: 500 },
              { date: '2026-11-11', value: -180 },
              { date: '2026-11-12', value: 1150 },
            ],
          },
        }}
        onClose={() => {}}
      />
    )
    expect(screen.getByText('三大法人 5 日累計 +1,750 張')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
  })

  it('4 days present shows honest incomplete copy and keeps as-of label', () => {
    render(
      <HoldingDetailPane
        open
        detail={{
          ...drawerBase,
          institutionalFlow: {
            lastUpdated: '2026-11-12',
            total5d: null,
            series: [
              { date: '2026-11-09', value: 260 },
              { date: '2026-11-10', value: 500 },
              { date: '2026-11-11', value: -180 },
              { date: '2026-11-12', value: 1150 },
            ],
          },
        }}
        onClose={() => {}}
      />
    )
    expect(screen.getByText('近 5 個交易日只有 4 天資料，不算累計')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
    expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
  })

  it('5 bars without total5d never self-sums', () => {
    render(
      <HoldingDetailPane
        open
        detail={{
          ...drawerBase,
          institutionalFlow: {
            lastUpdated: '2026-11-12',
            series: [
              { date: '2026-11-06', value: 20 },
              { date: '2026-11-09', value: 260 },
              { date: '2026-11-10', value: 500 },
              { date: '2026-11-11', value: -180 },
              { date: '2026-11-12', value: 1150 },
            ],
          },
        }}
        onClose={() => {}}
      />
    )
    expect(screen.getByText('近 5 個交易日資料不齊，不算累計')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
    expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
  })
})
