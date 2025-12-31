import { describe, expect, it } from 'vitest'
import { render, within, fireEvent } from '@testing-library/react'
import {
  buildHoldingCompletion,
  buildCompletionWorkflowCue,
} from '../../src/lib/holdingCompletion.js'
import { sanitizePortfolioField } from '../../src/lib/portfolioUtils.js'
import HoldingCompletionDetails from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

const build = (rows, extra = {}) =>
  buildHoldingCompletion({
    portfolioId: 'me',
    readings: completionReadings(rows),
    history: history(),
    ...extra,
  })
describe('#1635 B03 all valid canonical positions contribute target presence', () => {
  it.each([false, true])(
    'reads target only on second imported row through canonical sanitize (reverse=%s)',
    (reverse) => {
      const rows = [
        holding('2330', { cost: 100, price: 100 }),
        holding('2330', { cost: 100, price: 100, targetPrice: 150 }),
      ]
      if (reverse) rows.reverse()
      const canonical = sanitizePortfolioField('holdings-v2', rows)
      expect(canonical).toHaveLength(2)
      expect(canonical.map((r) => r.targetPrice)).toEqual(reverse ? [150, null] : [null, 150])
      const data = build(canonical)
      expect([data.count, data.targetCount, data.financialCount]).toEqual([1, 0, 1])
      expect(data.rows).toHaveLength(1)
      expect(data.rows[0].target.state).toBe('reference-only')
      expect(data.rows[0].target.values.join(' ')).toContain('150')
      expect(buildCompletionWorkflowCue(data).completion.targetCount).toBe(0)
      const { container } = render(<HoldingCompletionDetails data={data} viewMode="retail" />)
      fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
      expect(within(container).getAllByTestId('holding-completion-row')).toHaveLength(1)
      expect(within(container).getByTestId('holdings-completion-aggregate')).toHaveTextContent(
        '目標價缺 0 檔'
      )
    }
  )
  it('combines distinct values rather than picking a winning reference row; never rewrites original positions', () => {
    const rows = [
      holding('2330', { targetPrice: 150 }),
      holding('2330', { targetMeanPrice: 160 }),
      holding('2330'),
    ]
    const before = JSON.stringify(rows)
    const a = build(rows),
      b = build([...rows].reverse())
    expect(a.rows[0].target.values.slice().sort()).toEqual(b.rows[0].target.values.slice().sort())
    expect(a.rows[0].target.values.join(' ')).toMatch(/150.*160/)
    expect(JSON.stringify(rows)).toBe(before)
    const withEps = build(rows, {
      history: history({
        fundamentals: { terminal: true, value: { 2330: { code: '2330', eps: 0 } } },
      }),
    })
    expect([withEps.count, withEps.targetCount, withEps.financialCount]).toEqual([0, 0, 0])
  })
  it.each([NaN, Infinity, -1, 'bad'])(
    'retains unknown for an invalid quantity %s even with another valid row',
    (qty) => {
      for (const rows of [
        [holding(), holding('2330', { qty, targetPrice: 150 })],
        [holding('2330', { qty }), holding('2330', { targetPrice: 150 })],
      ]) {
        const data = build(rows)
        expect([data.count, data.unknownCount]).toEqual([0, 1])
        expect(data.unknownRows[0].target.state).toBe('unknown')
        expect(data.unknownRows[0].fundamentals.state).toBe('unknown')
      }
    }
  )
  it.each([0, null, true, [1500], new Date('2026-10-17'), NaN, Infinity])(
    'does not count malformed target %s or borrow another code',
    (value) => {
      const data = build([
        holding(),
        holding('2330', { targetPrice: value }),
        holding('2317', { targetPrice: 150 }),
      ])
      expect(data.targetCount).toBe(1)
      expect(data.rows.find((r) => r.code === '2330').target.state).toBe('missing')
    }
  )
  it('keeps genuine missing targets positive and excludes closed/inapplicable references', () => {
    for (const position of [
      holding('2330', { qty: 0, targetPrice: 150 }),
      holding('2330', { type: 'ETF', targetPrice: 150 }),
    ]) {
      const data = build([holding(), position])
      expect([data.count, data.targetCount, data.financialCount]).toEqual([1, 1, 1])
    }
  })
})
