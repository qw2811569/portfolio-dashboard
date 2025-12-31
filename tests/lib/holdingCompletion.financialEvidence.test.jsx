import { describe, expect, it } from 'vitest'
import { render, within, cleanup } from '@testing-library/react'
import {
  buildHoldingCompletion,
  completionBook,
  readCompletionFinancialErrors,
} from '../../src/lib/holdingCompletion.js'
import HoldingCompletionDetails from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { fireEvent } from '@testing-library/react'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

const keys = ['revenue', 'financials', 'balanceSheet', 'cashFlow']
const build = ({ mapped, raw = {}, errors, code = '2330', pid = 'me' }) => {
  const readings = completionReadings([holding(code)], pid)
  const scope = completionBook(readings, pid).scope
  return buildHoldingCompletion({
    portfolioId: pid,
    readings,
    history: history({
      fundamentals: { terminal: true, value: mapped ? { [code]: mapped } : {} },
      holdingDossiers: { terminal: true, value: [{ code, finmind: raw }] },
    }),
    live: { portfolioId: pid, scope, dossiers: [{ code, completionFinancialErrors: errors }] },
  })
}
function messages(data) {
  const { container } = render(<HoldingCompletionDetails data={data} viewMode="retail" />)
  fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
  return within(container)
}

describe('#1635 B01 same code × dataset financial evidence', () => {
  it.each(['me', '9990'])(
    'preserves both failures and EPS zero without lending it to revenue (%s)',
    (pid) => {
      const errors = readCompletionFinancialErrors(
        {
          datasets: {
            revenue: { error: { reason: 'schema-error' } },
            financials: { error: { reason: 'api-timeout' } },
          },
        },
        ['revenue', 'financials']
      )
      expect(Object.keys(errors)).toEqual(['revenue', 'financials'])
      const data = build({ pid, mapped: { code: '2330', eps: 0, updatedAt: '2026-10-17' }, errors })
      expect([data.count, data.targetCount, data.financialCount]).toEqual([1, 1, 0])
      const ui = messages(data)
      expect(ui.getAllByTestId('finmind-degraded-message').map((n) => n.textContent)).toEqual([
        'FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。',
        'FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。',
      ])
      expect(ui.getByTestId('finmind-history-values')).toHaveTextContent('EPS 0')
      expect(ui.queryByText(/截至/)).toBeNull()
      cleanup()
    }
  )
  it.each([
    ['quota-exceeded', 'FinMind 本輪查詢額度已用盡。'],
    ['api-timeout', 'FinMind 本輪查詢逾時。'],
    ['schema-error', 'FinMind 本輪回傳資料格式異常。'],
  ])('pairs %s with known, unknown and absent history through the projection', (reason, prefix) => {
    for (const [rows, suffix] of [
      [
        [{ code: '2330', EPS: 0, date: '2026-10-15' }],
        '沿用已保存資料。截至 10/15。本輪未取得資料。',
      ],
      [[{ code: '2330', EPS: 0 }], '沿用已保存資料。來源日期未知。本輪未取得資料。'],
      [[], '本機沒有可用歷史資料，本輪未取得資料。'],
    ]) {
      const data = build({ raw: { financials: rows }, errors: { financials: { reason } } })
      const ui = messages(data)
      expect(ui.getByTestId('finmind-degraded-message').textContent).toBe(prefix + suffix)
      const row = ui.getByTestId('finmind-degraded-row')
      expect(row.dataset.code).toBe('2330')
      expect(row.dataset.dataset).toBe('financials')
      expect(row.dataset.sourceDate).toBe(rows[0]?.date)
      cleanup()
    }
  })
  it('does not lend mapped EPS to three sibling datasets; ignores health and unrequested errors', () => {
    const errors = readCompletionFinancialErrors(
      {
        datasets: Object.fromEntries(
          keys.concat('valuation').map((key) => [key, { error: { reason: 'api-timeout' } }])
        ),
      },
      keys
    )
    const data = build({ mapped: { code: '2330', eps: 0 }, errors })
    expect(data.rows[0].fundamentals.failures.map((r) => Boolean(r.history))).toEqual([
      false,
      true,
      false,
      false,
    ])
    expect(
      readCompletionFinancialErrors(
        { datasets: { revenue: { error: null } }, error: { reason: 'quota-exceeded' } },
        ['revenue']
      )
    ).toEqual({})
  })
  it.each([null, NaN, Infinity, true, [1500], new Date('2026-10-15'), undefined])(
    'rejects malformed history %s',
    (eps) => {
      const data = build({
        mapped: { code: '2330', eps },
        raw: { financials: [{ EPS: eps }] },
        errors: { financials: { reason: 'schema-error' } },
      })
      expect(data.financialCount).toBe(1)
      expect(data.rows[0].fundamentals.failures[0].history).toBeNull()
    }
  )
  it('keeps each raw dataset separate, rejects foreign code, and keeps newer/undated base', () => {
    const raw = {
      revenue: [{ code: '2317', revenue: 9 }],
      balanceSheet: [{ totalAssets: 0 }],
      cashFlow: [{ operatingCF: 0 }],
    }
    const data = build({
      raw,
      errors: Object.fromEntries(keys.map((k) => [k, { reason: 'schema-error' }])),
    })
    expect(data.rows[0].fundamentals.failures.map((r) => Boolean(r.history))).toEqual([
      false,
      false,
      true,
      true,
    ])
    expect(data.financialCount).toBe(0)
  })
})

it('#1635 R1 F1 normalizes only persisted completion inputs, preserving legal raw history', () => {
  for (const raw of [true, [1500], 'bad', { datasets: null }]) {
    let data
    expect(() => {
      data = build({ raw, errors: { financials: { reason: 'schema-error' } } })
    }).not.toThrow()
    expect(data.financialCount).toBe(1)
    expect(data.rows[0].fundamentals.failures[0].history).toBeNull()
  }
  const valid = build({
    raw: { datasets: null, financials: [{ EPS: 0 }] },
    errors: { financials: { reason: 'api-timeout' } },
  })
  expect(valid.financialCount).toBe(0)
  expect(valid.rows[0].fundamentals.failures[0].history.values.join(' ')).toContain('0')
})
it('#1635 R1 F2 healthy fallback provenance and noncontract errors never become a failure sentence', () => {
  for (const state of [
    { freshness: 'fallback' },
    { provenance: { fallbackReason: 'warning-only' } },
    { error: { reason: 'analysis-unavailable' } },
  ]) {
    const errors = readCompletionFinancialErrors(
      { data: { revenue: [{ revenue: 1 }] }, datasets: { revenue: state } },
      ['revenue']
    )
    expect(errors).toEqual({})
    const ui = messages(build({ mapped: { code: '2330', revenueYoY: 0 }, errors }))
    expect(ui.queryByTestId('finmind-degraded-row')).toBeNull()
    expect(ui.queryByText(/本輪.*失敗|FinMind 本輪/)).toBeNull()
    cleanup()
  }
})
it('#1635 R1 F3 dataset periods do not borrow a sibling period', () => {
  const data = build({
    mapped: { code: '2330', revenueMonth: '2026-09', quarter: '2026Q2', revenueYoY: 5, eps: 2 },
    errors: { revenue: { reason: 'api-timeout' }, financials: { reason: 'api-timeout' } },
  })
  const [revenue, financials] = data.rows[0].fundamentals.failures
  expect(revenue.history.values.join(' ')).toContain('2026-09')
  expect(revenue.history.values.join(' ')).not.toContain('2026Q2')
  expect(financials.history.values.join(' ')).toContain('2026Q2')
  expect(financials.history.values.join(' ')).not.toContain('2026-09')
})
