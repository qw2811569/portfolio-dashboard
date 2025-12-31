/**
 * Authority:
 * docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md
 */
// @vitest-environment jsdom
// @ts-check
import { readFileSync } from 'node:fs'
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { disclosurePayload, attempt } from '../fixtures/chipsFlowDisclosure.mjs'
import { CHIP_FLOW, CHIP_WEEKLY_VERDICT } from '../fixtures/chips/chipsMockData.js'
const state = vi.hoisted(() => ({ data: null }))
vi.mock('../../src/hooks/api/useChipsOverview.js', () => ({
  useChipsOverview: () => ({ data: state.data, isLoading: false, isError: false }),
}))
afterEach(cleanup)
function mount(options = {}, props = {}) {
  state.data = disclosurePayload(options)
  return render(
    <ChipsPanel
      holdings={[{ code: '2330', name: '台積電', kind: 'stock' }]}
      portfolioId="me"
      {...props}
    />
  )
}
function before(a, b) {
  expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
}
const copy = [
  ['failed', '本次更新失敗，顯示最近一次成功的資料。'],
  ['empty', '本次沒有可顯示的結果，顯示最近一次成功的資料。'],
  ['skipped', '本次未完成更新，顯示最近一次成功的資料。'],
  ['unconfirmed', '本次更新狀態未確認，顯示最近一次成功的資料。'],
]
it('disclosure note CSS retains 13px body size and wraps', () => {
  const css = readFileSync('src/index.css', 'utf8')
  expect(css.match(/\.chips-flow-disclosure-note\s*\{([^}]+)\}/)[1]).toMatch(/font-size: 13px/)
})
describe('#1296 LOCK attempt / data / overlay disclosure', () => {
  it.each(copy)(
    '%s fixed safe copy precedes spine and coexists with both notes',
    (status, expected) => {
      mount({ status, overlay: 'unknown' })
      const note = screen.getByTestId('chips-flow-attempt-note')
      expect(note.textContent).toBe(expected)
      expect(note).toHaveAttribute('role', 'status')
      expect(note).toHaveClass('chips-flow-disclosure-note')
      before(note, screen.getByTestId('chips-flow-spine'))
      expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(
        '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
      )
      expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(
        '保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。'
      )
      for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg']) {
        expect(screen.getByTestId(id).textContent).toBe('可驗證資料 · 降級來源')
        expect(screen.getByTestId(id).textContent).not.toMatch(/前期|歷史/)
      }
      expect(screen.getByTestId('chips-ink-hero-headline').textContent).not.toMatch(/前期|歷史/)
      expect(document.querySelector('.chips-ink-hero-body').textContent).not.toMatch(/前期|歷史/)
      const coverage = screen.getByTestId('chips-flow-coverage-note')
      expect(coverage).toHaveTextContent('本期資料完整度未確認')
      expect(coverage).toHaveAttribute('role', 'status')
      before(coverage, screen.getByTestId('chips-flow-spine'))
      expect(screen.queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
      expect(document.querySelector('.chips-ink-hero-dot')).toBeNull()
    }
  )
  it.each(['ok', 'partial', 'unknown'])(
    'valid new %s build keeps tier1; unknown window alone is not attempt failure',
    (status) => {
      mount({ status, tier: 'tier1' })
      expect(screen.queryByTestId('chips-flow-attempt-note')).not.toBeInTheDocument()
      expect(screen.getByTestId('chips-flow-coverage-note')).toHaveTextContent(
        '本期資料完整度未確認'
      )
      expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/1')
    }
  )
  it('day and stock shortfalls coexist and open drop reasons remain neutral', () => {
    state.data = disclosurePayload({
      tier: 'tier1',
      status: 'partial',
      coverage: { mode: 'partial_missing_stocks', droppedCodeCount: 2 },
    })
    state.data.sectorFlow.provenance.contributingDates = {
      expected: ['2026-06-08', '2026-06-09', '2026-06-10'],
      actual: ['2026-06-10'],
      dropped: [
        { date: '2026-06-08', reason: 'unrecognized-upstream' },
        { date: '2026-06-09', reason: 'missing_t86' },
      ],
    }
    // Post-#1365 producer shape: every selected date is calendar-certain.
    state.data.sectorFlow.provenance.calendarUnknownDates = []
    render(<ChipsPanel portfolioId="me" />)
    const note = screen.getByTestId('chips-flow-coverage-note')
    expect(note).toHaveTextContent('近 3 個交易日只有 1 天有資料（6/8 原因不明、6/9 沒有可用資料）')
    expect(note).toHaveTextContent('本期有 2 檔股票至少一天資料不齊')
    expect(note).not.toHaveTextContent('當日')
    expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
  })
  it.each([
    'close_fetch_failed',
    't86_fetch_failed',
    'shape_mismatch',
    'upstream_payload_malformed',
    'upstream_schema_error',
    'timeout',
    'rate_limited',
    'rate_limited_cached',
    'governor_blocked',
    'upstream_payload_error',
    'upstream_error',
    '23',
  ])('declared producer failure %s is not confused with source absence', (reason) => {
    state.data = disclosurePayload({ coverage: { mode: 'partial' } })
    state.data.sectorFlow.provenance.contributingDates = {
      expected: ['2026-06-09', '2026-06-10'],
      actual: ['2026-06-10'],
      dropped: [{ date: '2026-06-09', reason }],
    }
    state.data.sectorFlow.provenance.calendarUnknownDates = []
    render(<ChipsPanel portfolioId="me" />)
    expect(screen.getByTestId('chips-flow-coverage-note')).toHaveTextContent(
      '近 2 個交易日只有 1 天有資料（6/9 抓取失敗）'
    )
  })
  describe('#1516 LOCK failure classification and calendar precedence', () => {
    for (const tier of ['tier1', 'tier2']) {
      it.each([
        ['upstream_error', '抓取失敗'],
        ['shape_mismatch', '抓取失敗'],
        ['upstream_payload_malformed', '抓取失敗'],
        ['upstream_schema_error', '抓取失敗'],
        ['missing_close', '沒有可用資料'],
        ['missing_t86', '沒有可用資料'],
        ['no_joined_rows', '沒有可用資料'],
        ['future_reason', '原因不明'],
      ])(`${tier} %s keeps its distinct copy`, (reason, copy) => {
        state.data = disclosurePayload({ tier, coverage: { mode: 'partial' } })
        state.data.sectorFlow.provenance.contributingDates = {
          expected: ['2026-06-04', '2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10'],
          actual: ['2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10'],
          dropped: [{ date: '2026-06-04', reason }],
        }
        state.data.sectorFlow.provenance.calendarUnknownDates = []
        const { rerender } = render(<ChipsPanel portfolioId="me" />)
        expect(screen.getByTestId('chips-flow-coverage-note')).toHaveTextContent(
          `近 5 個交易日只有 4 天有資料（6/4 ${copy}）`
        )
        expect(document.querySelector('.daily-ritual-section-lead').textContent).toBe(
          '三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。橘點代表你有持倉。'
        )
        expect(screen.getByTestId('chips-flow-coverage-note').textContent).not.toMatch(/[A-Za-z_]/)
        // Uncertainty wins even for upstream_error; the independent stock shortfall survives.
        state.data.sectorFlow.provenance.coverage = {
          mode: 'partial_missing_stocks',
          droppedCodeCount: 2,
        }
        for (const unknown of [['2026-06-04'], undefined, 'malformed']) {
          state.data.sectorFlow.provenance.calendarUnknownDates = unknown
          rerender(<ChipsPanel portfolioId="me" />)
          expect(screen.getByTestId('chips-flow-coverage-note').textContent).toBe(
            '本期資料完整度未確認；本期有 2 檔股票至少一天資料不齊'
          )
        }
      })
    }
  })
  it('selected day success cannot certify request day latest attempt', () => {
    state.data = disclosurePayload({ sectorDay: '2026-06-09' })
    state.data.sectorFlow.provenance.latestAttempt = attempt('ok', '2026-06-09')
    render(<ChipsPanel portfolioId="me" />)
    expect(screen.getByTestId('chips-flow-attempt-note')).toHaveTextContent(copy[3][1])
  })
  it.each(['unknown', 'wrong-day', 'missing'])(
    'valid unknown vs %s request authentication remain distinct',
    (mode) => {
      state.data = disclosurePayload({ status: 'unknown' })
      if (mode === 'wrong-day')
        state.data.sectorFlow.provenance.latestAttempt = attempt('unknown', '2026-06-09')
      if (mode === 'missing') state.data.sectorFlow.provenance.latestAttempt = null
      render(<ChipsPanel portfolioId="me" />)
      if (mode === 'unknown')
        expect(screen.queryByTestId('chips-flow-attempt-note')).not.toBeInTheDocument()
      else expect(screen.getByTestId('chips-flow-attempt-note')).toHaveTextContent(copy[3][1])
    }
  )
  it('same-day degraded rows have no previous-day claim, optimistic hero, or time display', () => {
    mount()
    expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('資金光譜 · 截至 6/10')
    expect(screen.getByTestId('chips-core-as-of')).toHaveTextContent('持倉籌碼 · 截至 6/10')
    expect(screen.getByTestId('chips-panel')).not.toHaveTextContent('停在前一交易日')
    expect(screen.getByTestId('chips-ink-hero-headline')).toHaveTextContent(
      '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
    )
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
    expect(screen.queryByTestId('chips-flow-attempt-time')).toBeNull()
    expect(screen.getByTestId('chips-panel').textContent).not.toMatch(
      /10:00|10:05|T10:|build time|建置時間/
    )
    expect(document.querySelector('time')).toBeNull()
  })
  it('older-day empty attempt retains historical headline, body and both source labels', () => {
    mount({ status: 'empty', sectorDay: '2026-06-09' })
    expect(screen.getByTestId('chips-flow-attempt-note').textContent).toBe(copy[1][1])
    expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(
      '目前顯示前期資金流，持倉族群方向暫不延伸。'
    )
    expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(
      '這是可驗證的歷史產業資金流，非即時；不將前期資料解讀為本期近 5 個交易日的持倉方向。'
    )
    for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg'])
      expect(screen.getByTestId(id).textContent).toBe('可驗證歷史資料 · 降級來源')
  })
  it('cross-day dates each use AsOfLabel and do not replace the TDCC week', () => {
    mount({ sectorDay: '2026-06-09' })
    const sector = screen.getByTestId('chips-flow-as-of')
    const core = screen.getByTestId('chips-core-as-of')
    expect(sector.querySelector('.as-of-label')).toHaveTextContent('資金光譜 · 截至 6/9')
    expect(core.querySelector('.as-of-label')).toHaveTextContent('持倉籌碼 · 截至 6/10')
    before(sector, screen.getByTestId('chips-flow-spine'))
    expect(screen.getByTestId('chips-panel')).toHaveTextContent('本期 06 / 05')
  })
  it('cross-day lag uses canonical trading calendar', () => {
    mount({ sectorDay: '2026-06-05' })
    expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('資料停在 3 個交易日前')
  })
  it.each(['zero-history', 'unknown'])(
    'tier3 %s copy preserves black anchor and removes all directional shells',
    (history) => {
      mount({ tier: 'tier3', history })
      expect(screen.getByTestId('chips-flow-unavailable').textContent).toBe(
        history === 'zero-history' ? '市場級資金流暫無可驗證資料。' : '資金光譜暫時無法讀取。'
      )
      expect(screen.getByTestId('chips-ink-hero')).toHaveStyle({ background: 'var(--ink)' })
      for (const id of [
        'chips-flow-spine',
        'chips-flow-row',
        'chips-ink-hero-stat',
        'chips-flow-attempt-note',
        'chips-flow-source-mock',
      ])
        expect(screen.queryByTestId(id)).toBeNull()
      expect(document.querySelector('[data-flow-amt], .chips-ink-hero-dot')).toBeNull()
      if (history === 'unknown') {
        const panel = screen.getByTestId('chips-panel')
        expect(panel.textContent).not.toMatch(
          /從未接通|接通前|接通後|暫無可驗證資料|本週資金流暫無資料/
        )
      }
    }
  )
  it.each(['ok', 'unknown', 'unavailable'])(
    'overlay %s never hides market rows or demotes market tier',
    (overlay) => {
      mount({ tier: 'tier1', status: 'ok', overlay, coverage: { mode: 'full' } })
      expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
      expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
      expect(document.querySelectorAll('[data-flow-held="true"]').length).toBe(
        overlay === 'ok' ? 1 : 0
      )
      expect(Boolean(screen.queryByTestId('chips-ink-hero-stat'))).toBe(overlay === 'ok')
    }
  )
  it('legacy overlay absence preserves existing held semantics', () => {
    state.data = disclosurePayload({ tier: 'tier1', status: 'ok' })
    delete state.data.sectorFlow.provenance.portfolioOverlay
    render(<ChipsPanel portfolioId="me" />)
    expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/1')
  })
  it('explicit demo is the only fixture exception', () => {
    mount({}, { isDemo: true, demoData: { flow: CHIP_FLOW, weeklyVerdict: CHIP_WEEKLY_VERDICT } })
    expect(screen.getByTestId('chips-flow-source-mock')).toHaveTextContent('示意資料')
    expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('4/4')
    cleanup()
    mount({}, { isDemo: false, demoData: { flow: CHIP_FLOW, weeklyVerdict: CHIP_WEEKLY_VERDICT } })
    expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
    expect(screen.getAllByTestId('chips-flow-row')).toHaveLength(2)
  })
})

// LOCK 契約 2 規則 6「Calendar certainty gates the day sentence（#1338）」. Boundary
// inputs only; the producer-reachable holiday / calendar-unknown cases live in
// tests/integration/chipsCoverageNote.chain.test.jsx.
describe('#1338 calendar certainty gates the day sentence', () => {
  const DAY_SENTENCE = '近 3 個交易日只有 1 天有資料（6/8 原因不明、6/9 沒有可用資料）'
  const STOCKS = '本期有 2 檔股票至少一天資料不齊'
  const UNKNOWN = '本期資料完整度未確認'
  const ABSENT = Symbol('absent')
  const tiers = [
    ['tier1', { tier: 'tier1', status: 'partial' }],
    ['tier2', { tier: 'tier2', status: 'failed' }],
  ]
  function mountCoverage(options, { calendarUnknownDates = ABSENT, coverage } = {}) {
    state.data = disclosurePayload({
      ...options,
      coverage: coverage ?? { mode: 'partial_missing_stocks', droppedCodeCount: 2 },
    })
    const section = state.data.sectorFlow.provenance
    section.contributingDates = {
      expected: ['2026-06-08', '2026-06-09', '2026-06-10'],
      actual: ['2026-06-10'],
      dropped: [
        { date: '2026-06-08', reason: 'unrecognized-upstream' },
        { date: '2026-06-09', reason: 'missing_t86' },
      ],
    }
    if (calendarUnknownDates !== ABSENT) section.calendarUnknownDates = calendarUnknownDates
    render(
      <ChipsPanel holdings={[{ code: '2330', name: '台積電', kind: 'stock' }]} portfolioId="me" />
    )
    const note = screen.getByTestId('chips-flow-coverage-note')
    expect(note).toHaveAttribute('role', 'status')
    before(note, screen.getByTestId('chips-flow-spine'))
    return note.textContent
  }
  // Calendar certainty never changes tier, hero or attempt note.
  function expectTierUnchanged(tier) {
    if (tier === 'tier1') {
      expect(screen.queryByTestId('chips-flow-attempt-note')).toBeNull()
      expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
      expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/1')
    } else {
      expect(screen.getByTestId('chips-flow-attempt-note').textContent).toBe(copy[0][1])
      expect(screen.getByTestId('chips-flow-source-lkg')).toBeInTheDocument()
      expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
    }
  }
  it.each(tiers)('%s O1 empty calendarUnknownDates keeps the day sentence', (tier, options) => {
    expect(mountCoverage(options, { calendarUnknownDates: [] })).toBe(`${DAY_SENTENCE}；${STOCKS}`)
    expectTierUnchanged(tier)
  })
  it.each(tiers)('%s O2 missing date listed as calendar-unknown', (tier, options) => {
    expect(mountCoverage(options, { calendarUnknownDates: ['2026-06-09'] })).toBe(
      `${UNKNOWN}；${STOCKS}`
    )
    expectTierUnchanged(tier)
  })
  it.each(tiers)('%s O3 absent field while a day is missing', (tier, options) => {
    expect(mountCoverage(options)).toBe(`${UNKNOWN}；${STOCKS}`)
    expectTierUnchanged(tier)
  })
  it.each(tiers)('%s O4 only a contributing date is calendar-unknown', (tier, options) => {
    expect(mountCoverage(options, { calendarUnknownDates: ['2026-06-10'] })).toBe(
      `${DAY_SENTENCE}；${STOCKS}`
    )
    expectTierUnchanged(tier)
  })
  it.each(tiers)('%s O5 unknown day and invalid stock count say unknown once', (tier, options) => {
    expect(
      mountCoverage(options, {
        calendarUnknownDates: ['2026-06-09'],
        coverage: { mode: 'partial_missing_stocks', droppedCodeCount: '2' },
      })
    ).toBe(UNKNOWN)
    expectTierUnchanged(tier)
  })
  it.each(tiers)('%s O6 partial mode without stock part', (tier, options) => {
    expect(
      mountCoverage(options, {
        calendarUnknownDates: ['2026-06-09'],
        coverage: { mode: 'partial' },
      })
    ).toBe(UNKNOWN)
    expectTierUnchanged(tier)
  })
  it.each(
    tiers.flatMap(([tier, options]) =>
      [
        '2026-06-09',
        null,
        [1],
        [{}],
        ['bad'],
        ['2026-02-30'],
        ['2026-13-01'],
        ['2026-00-10'],
        ['2026-06-00'],
        ['2025-02-29'],
        ['2026-04-31'],
      ].map((value) => [tier, options, value])
    )
  )('%s O7 malformed calendarUnknownDates %#', (tier, options, calendarUnknownDates) => {
    expect(mountCoverage(options, { calendarUnknownDates })).toBe(`${UNKNOWN}；${STOCKS}`)
    expectTierUnchanged(tier)
  })
  it.each(tiers)(
    '%s O7 control: a real leap day outside the missing set stays calendar-certain',
    (tier, options) => {
      expect(mountCoverage(options, { calendarUnknownDates: ['2024-02-29'] })).toBe(
        `近 3 個交易日只有 1 天有資料（6/8 原因不明、6/9 沒有可用資料）；${STOCKS}`
      )
      expectTierUnchanged(tier)
    }
  )
  it.each(tiers)('%s O8 full window without the field stays silent', (_tier, options) => {
    state.data = disclosurePayload({ ...options, coverage: { mode: 'full' } })
    state.data.sectorFlow.provenance.contributingDates = {
      expected: ['2026-06-09', '2026-06-10'],
      actual: ['2026-06-09', '2026-06-10'],
      dropped: [],
    }
    render(<ChipsPanel portfolioId="me" />)
    expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument()
    expect(screen.queryByTestId('chips-flow-coverage-note')).toBeNull()
  })
})

// Independent expected LOCK copy; never derive the oracle from the component constants.
describe('#1357 tier2 own-day and own-source contract', () => {
  const sameHeadline = '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
  const sameBody = '保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。'
  it.each([
    [
      'storage degraded',
      { sourceStatus: 'degraded', responseStatus: 'degraded' },
      '可驗證資料 · 降級來源',
    ],
    [
      'fallback different core',
      { sourceStatus: 'fallback', responseStatus: 'fallback', coreDay: '2026-06-09' },
      '可驗證資料',
    ],
    [
      'fallback same core',
      { sourceStatus: 'fallback', responseStatus: 'fallback' },
      '可驗證資料 · 備援來源',
    ],
    [
      'fallback missing core',
      { sourceStatus: 'fallback', responseStatus: 'unavailable', coreDay: null },
      '可驗證資料 · 備援來源',
    ],
    [
      'fallback unrenderable core',
      { sourceStatus: 'fallback', responseStatus: 'fallback', coreDay: '2026-02-30' },
      '可驗證資料 · 備援來源',
    ],
    [
      'fallback nontrading core',
      { sourceStatus: 'fallback', responseStatus: 'fallback', coreDay: '2026-06-07' },
      '可驗證資料 · 備援來源',
    ],
    [
      'fallback noncanonical core',
      { sourceStatus: 'fallback', responseStatus: 'fallback', coreDay: '20260609' },
      '可驗證資料 · 備援來源',
    ],
    [
      'own live despite degraded response',
      { sourceStatus: 'live', responseStatus: 'degraded' },
      '可驗證資料',
    ],
  ])('same-day successful %s uses same-day copy and own source', (_name, options, label) => {
    mount({ status: 'ok', ...options })
    expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(sameHeadline)
    expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(sameBody)
    for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg']) {
      expect(screen.getByTestId(id).textContent).toBe(label)
      expect(screen.getByTestId(id).textContent).not.toMatch(/前期|歷史/)
    }
    expect(screen.queryByTestId('chips-flow-attempt-note')).toBeNull()
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
    expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
    if (options.coreDay === '2026-06-09') {
      expect(screen.getByTestId('chips-core-as-of')).toHaveTextContent('持倉籌碼 · 截至 6/9')
      expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('資金光譜 · 截至 6/10')
    }
    if ([null, '2026-02-30', '2026-06-07', '20260609'].includes(options.coreDay))
      expect(screen.queryByTestId('chips-core-as-of')).toBeNull()
  })
  it.each([
    ['degraded', '可驗證歷史資料 · 降級來源'],
    ['fallback', '可驗證歷史資料 · 前期資料'],
  ])('older day keeps exact older copy and %s label', (sourceStatus, label) => {
    mount({ sectorDay: '2026-06-09', sourceStatus })
    expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(
      '目前顯示前期資金流，持倉族群方向暫不延伸。'
    )
    expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(
      '這是可驗證的歷史產業資金流，非即時；不將前期資料解讀為本期近 5 個交易日的持倉方向。'
    )
    for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg'])
      expect(screen.getByTestId(id).textContent).toBe(label)
  })
  it.each([
    ['future', '2026-06-11', '2026-06-10'],
    ['missing own', null, '2026-06-10'],
    ['missing request', '2026-06-10', null],
    ['malformed own', 'bad', '2026-06-10'],
    ['malformed request', '2026-06-10', 'bad'],
    ['impossible own', '2026-02-30', '2026-06-10'],
    ['impossible request', '2026-06-10', '2026-06-31'],
    ['weekend own', '2026-06-07', '2026-06-10'],
    ['weekend request', '2026-06-10', '2026-06-13'],
    ['holiday own', '2026-02-17', '2026-06-10'],
  ])(
    'rejects %s instead of displaying tier2 or claiming zero history',
    (_name, sectorDay, requestDay) => {
      mount({ sectorDay, requestDay, history: 'zero-history' })
      expect(screen.getByTestId('chips-flow-unavailable').textContent).toBe(
        '資金光譜暫時無法讀取。'
      )
      expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
      expect(screen.queryByTestId('chips-flow-spine')).toBeNull()
      expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
    }
  )
  it('core rollback with same-day sector never lies in section one kicker (C2)', () => {
    mount({
      status: 'ok',
      sourceStatus: 'fallback',
      responseStatus: 'fallback',
      coreDay: '2026-06-09',
    })
    const kicker = document.querySelector('.daily-ritual-section-kicker')
    expect(kicker.textContent).toContain('籌碼 · 截至 6/10')
    expect(kicker.textContent).not.toMatch(/停在|前期|歷史/)
  })
  it('older sector and same-day core marks its actual displayed day as fallback', () => {
    mount({
      sectorDay: '2026-06-09',
      status: 'ok',
      sourceStatus: 'fallback',
      responseStatus: 'fallback',
    })
    const kicker = document.querySelector('.daily-ritual-section-kicker')
    expect(kicker.textContent).toContain('籌碼 · 截至 6/9 · 停在前一交易日')
  })
  it('defensive resolver tier1 with nonlive response preserves rows as tier2 (C1)', () => {
    mount({ tier: 'tier1', responseStatus: 'fallback', sourceStatus: 'fallback', status: 'ok' })
    expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
    expect(screen.getByTestId('chips-flow-source-lkg')).toHaveTextContent('可驗證資料 · 備援來源')
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
  })
  it('defensive tier2 explicit non-ok overlay removes spectrum held dots (C6)', () => {
    mount({ overlay: 'unknown' })
    expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
    expect(document.querySelector('[data-flow-held="true"]')).toBeNull()
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
  })
  it.each([undefined, null, '2', true, [2], NaN, Infinity, -1, 1.5])(
    'bad dropped count %s is unknown, without coercion',
    (droppedCodeCount) => {
      mount({ coverage: { mode: 'partial_missing_stocks', droppedCodeCount } })
      expect(screen.getByTestId('chips-flow-coverage-note').textContent).toBe(
        '本期資料完整度未確認'
      )
    }
  )
  it.each([0, 2])('legal dropped count %s remains exact', (droppedCodeCount) => {
    mount({ coverage: { mode: 'partial_missing_stocks', droppedCodeCount } })
    expect(screen.getByTestId('chips-flow-coverage-note').textContent).toBe(
      `本期有 ${droppedCodeCount} 檔股票至少一天資料不齊`
    )
  })
})

describe('#884 LOCK 0 page name / owning date / badge matrix', () => {
  for (const status of ['live', 'stale', 'degraded']) {
    it.each(['2026-06-10', null, 'not-a-date'])(
      `${status} with date %s keeps the page name`,
      (day) => {
        state.data = disclosurePayload({
          tier: 'tier3',
          responseStatus: status === 'degraded' ? 'degraded' : 'live',
          coreDay: day,
        })
        state.data.meta.bigAsOf = null
        if (status === 'stale') state.data.meta.freshness = { status: 'stale' }
        render(<ChipsPanel portfolioId="me" resolvedTradingDay={null} />)
        const kicker = document
          .querySelector('#chips-section-1-heading')
          .closest('.daily-ritual-section-title')
          .querySelector('.daily-ritual-section-kicker')
        const badgeText = kicker.querySelector('[data-testid^="chips-storage-"]')?.textContent || ''
        expect(kicker.textContent).toBe(
          (day === '2026-06-10' ? '籌碼 · 截至 6/10' : '籌碼') + badgeText
        )
        expect(kicker).not.toHaveTextContent('籌碼面')
        if (day === '2026-06-10') {
          expect(kicker).toHaveTextContent('籌碼 · 截至 6/10')
          expect(kicker.querySelectorAll('.as-of-label')).toHaveLength(1)
        } else {
          expect(kicker.textContent).toMatch(/^籌碼(?! ·)/)
          expect(kicker.querySelector('.as-of-label')).toBeNull()
          expect(kicker).not.toHaveTextContent('截至')
        }
        if (status === 'live') {
          expect(kicker.querySelector('[data-testid*="badge"]')).toBeNull()
          if (!day || day === 'not-a-date') expect(kicker.textContent).toBe('籌碼')
        } else {
          const badge = screen.getByTestId(`chips-storage-${status}-badge`)
          expect(kicker).toContainElement(badge)
          expect(badge).toHaveTextContent(day === '2026-06-10' ? '截至 6/10' : '資料日期未確認')
          expect(badge).toHaveTextContent(
            status === 'stale' ? '每日籌碼快照偏舊' : '籌碼資料暫時無法更新'
          )
        }
      }
    )
  }
})

describe('#1525 cross-week hero window', () => {
  it.each([
    [1, 1],
    [1, 2],
    [0, 0],
  ])('inflow %s / total %s uses the five-day window', (inflow, total) => {
    state.data = disclosurePayload({ tier: 'tier1', status: 'ok' })
    state.data.sectorFlow.heldHero = { inflow, total }
    state.data.sectorFlow.provenance.contributingDates = {
      expected: ['2026-06-04', '2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10'],
      actual: ['2026-06-04', '2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10'],
      dropped: [],
    }
    render(<ChipsPanel portfolioId="me" />)
    const hero = screen.getByTestId('chips-ink-hero')
    expect(hero.textContent).not.toContain('本週')
    expect(document.querySelector('.chips-ink-hero-kicker').textContent).toBe('近 5 個交易日判讀')
    if (!total)
      expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(
        '近 5 個交易日主力資金，攤在下方光譜上。'
      )
    else
      expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(
        total === inflow
          ? '你的 1 個持倉族群近 5 個交易日都在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。'
          : '你的 2 個持倉族群中，有 1 個近 5 個交易日在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。'
      )
  })
  it('verified zero amounts retain neutral shell and exact window headline', () => {
    state.data = disclosurePayload({ tier: 'tier1', status: 'ok' })
    state.data.sectorFlow.rows = state.data.sectorFlow.rows.map((row) => ({ ...row, amt: 0 }))
    render(<ChipsPanel portfolioId="me" />)
    expect(screen.getByTestId('chips-ink-hero-headline').textContent).toBe(
      '近 5 個交易日產業資金流為零，持倉族群方向不延伸。'
    )
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
  })
})
