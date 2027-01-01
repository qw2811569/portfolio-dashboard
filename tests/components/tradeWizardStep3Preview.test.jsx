// @ts-check
/**
 * ROOT-A migration: TradeWizardStep3Preview "新總部位" total honesty (canary triage cluster).
 *
 * The post-apply total used `Number(item?.value || 0)`, so a held position with no resolvable price
 * (holdings.js emits `value: null` for qty>0 && price<=0) was silently summed as 0 — understating the
 * money number the user reads to confirm their new position. It now sums only priced rows and flags when
 * any are missing, while still counting a genuine qty<=0 position whose real value is 0 (not null).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createElement } from 'react'
import { render, screen, cleanup } from '@testing-library/react'

import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'

afterEach(cleanup)

function totalSummary(after) {
  const { container } = render(
    createElement(TradeWizardStep3Preview, { preview: { trades: [{}], changes: [], after } })
  )
  const block = [...container.querySelectorAll('.trade-preview-summary > div')].find(
    (b) => b.querySelector('.caps')?.textContent === '新總部位'
  )
  return {
    value: block?.querySelector('.trade-summary-value')?.textContent ?? '',
    sub: block?.querySelector('.trade-summary-sub')?.textContent ?? '',
  }
}

function realizedSummary(realizedPnl) {
  const { container } = render(
    createElement(TradeWizardStep3Preview, {
      preview: { trades: [{}], changes: [], after: [], realizedPnl },
    })
  )
  const block = [...container.querySelectorAll('.trade-preview-summary > div')].find(
    (candidate) => candidate.querySelector('.caps')?.textContent === '實現損益'
  )
  return block?.querySelector('.trade-summary-value')
}

describe('TradeWizardStep3Preview · a blocked sale in an aggregate-only portfolio', () => {
  const total = (aggregateOnly) => {
    const { container } = render(
      createElement(TradeWizardStep3Preview, {
        aggregateOnly,
        preview: {
          trades: [{ action: '賣出' }],
          changes: [],
          after: [{ value: 1000 }, { value: 2000 }],
          blockReasons: ['賣出股數比持有的多'],
        },
      })
    )
    return [...container.querySelectorAll('.trade-preview-summary > div')].find(
      (block) => block.querySelector('.caps')?.textContent === '新總部位'
    )?.textContent
  }

  it('does not print a total that gives away how much was held', () => {
    expect(total(true)).toBe('新總部位—這批會被擋下，先不算')
  })

  it('still prints it for every other portfolio', () => {
    expect(total(false)).toContain('$3,000')
  })
})

describe('TradeWizardStep3Preview · ROOT-A 新總部位 total honesty', () => {
  it('sums all priced holdings when none are missing a price', () => {
    const t = totalSummary([{ value: 1000 }, { value: 2000 }])
    expect(t.value).toBe('$3,000')
    expect(t.sub).toBe('套用後估算')
    expect(t.sub).not.toContain('缺價')
  })

  it('excludes a missing-price holding from the total and flags it instead of silently understating', () => {
    const t = totalSummary([{ value: 1000 }, { value: null }, { value: 2000 }])
    expect(t.value).toBe('$3,000') // 1000 + 2000, the null row is NOT folded in as 0
    expect(t.sub).toContain('缺價')
  })

  it('counts a genuine qty<=0 position whose real value is 0 (not treated as missing)', () => {
    const t = totalSummary([{ value: 0 }, { value: 1500 }])
    expect(t.value).toBe('$1,500')
    expect(t.sub).toBe('套用後估算')
    expect(t.sub).not.toContain('缺價')
  })

  it('shows — / 待計算 when there is no after-snapshot at all', () => {
    const t = totalSummary(undefined)
    expect(t.value).toBe('—')
    expect(t.sub).toBe('待計算')
  })
})

describe('TradeWizardStep3Preview · realized P&L sign tone', () => {
  it('uses profit for positive, loss for negative, and neutral for zero or missing', () => {
    const profit = realizedSummary(2500)
    const loss = realizedSummary(-2500)
    const zero = realizedSummary(0)
    const missing = realizedSummary(undefined)

    expect(profit).toHaveClass('is-positive')
    expect(profit).not.toHaveClass('is-negative')
    expect(loss).toHaveClass('is-negative')
    expect(loss).not.toHaveClass('is-positive')
    expect(zero).not.toHaveClass('is-positive')
    expect(zero).not.toHaveClass('is-negative')
    expect(missing).not.toHaveClass('is-positive')
    expect(missing).not.toHaveClass('is-negative')
  })
})

// A4: the wizard computes the figure when it previews a sale; the cell has to say
// what is not in it.
describe('TradeWizardStep3Preview · A4 realised profit and loss wording', () => {
  const cell = (preview) => {
    const { container } = render(
      createElement(TradeWizardStep3Preview, {
        preview: { trades: [{}], changes: [], after: [], ...preview },
      })
    )
    return [...container.querySelectorAll('.trade-preview-summary > div')].find(
      (candidate) => candidate.querySelector('.caps')?.textContent === '實現損益'
    )?.textContent
  }

  it('states that fee and tax are not deducted', () => {
    expect(cell({ realizedPnl: 2500 })).toContain('+$2,500')
    expect(cell({ realizedPnl: 2500 })).toContain('沒扣賣出的手續費和交易稅')
  })

  it('says how many sales are missing from the figure', () => {
    const text = cell({ realizedPnl: 2500, realizedUnknownCount: 2 })
    expect(text).toContain('+$2,500')
    expect(text).toContain('另有 2 筆成本不明，沒算進去')
  })

  it('says the cost is unknown instead of promising the figure for later', () => {
    const text = cell({ realizedPnl: null, realizedUnknownCount: 1 })
    expect(text).toContain('—')
    expect(text).toContain('成本不明，算不出來')
    expect(text).not.toContain('規劃中')
  })
})

// Per-card 市值 honesty (same ROOT-A root as the total): a missing-price holding card must show
// 「市值 —」, not a fabricated 「市值 0」, so the card and the 新總部位 total tell one consistent story.
describe('TradeWizardStep3Preview · ROOT-A per-card 市值 honesty', () => {
  const cardFor = (change) => {
    const { container } = render(
      createElement(TradeWizardStep3Preview, {
        preview: { trades: [{}], changes: [change], after: [] },
      })
    )
    return container.querySelector('[data-testid="trade-wizard-diff-row"]')?.textContent ?? ''
  }

  it('shows 市值 — (not 市值 0) for a missing-price holding card', () => {
    const text = cardFor({
      code: '2330',
      name: '台積電',
      beforeQty: 100,
      afterQty: 100,
      beforeValue: null,
      afterValue: null,
    })
    expect(text).toContain('市值 —')
    expect(text).not.toContain('市值 0')
  })

  it('shows real 市值 numbers for a priced holding card', () => {
    const text = cardFor({
      code: '2330',
      name: '台積電',
      beforeQty: 100,
      afterQty: 200,
      beforeValue: 50000,
      afterValue: 100000,
    })
    expect(text).toContain('市值 50,000')
    expect(text).toContain('市值 100,000')
  })

  it('still shows 市值 0 for an explicit real 0 value (a genuinely sold-out / zero-value position)', () => {
    const text = cardFor({
      code: '2330',
      name: '台積電',
      beforeQty: 0,
      afterQty: 100,
      beforeValue: 0,
      afterValue: 95000,
    })
    expect(text).toContain('市值 0')
  })

  describe('PD-93 A3 · missing buy fee warning', () => {
    it('shows warning with .trade-action-warning when missingBuyFeeCount > 0', () => {
      render(
        <TradeWizardStep3Preview
          preview={{
            trades: [
              { code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 },
              { code: '2317', name: '鴻海', action: '買進', qty: 100, price: 180 },
            ],
            changes: [],
            after: [],
            realizedPnl: 0,
            missingBuyFeeCount: 2,
          }}
        />
      )
      const note = screen.getByTestId('trade-preview-missing-buy-fee-note')
      expect(note).toHaveClass('trade-action-warning')
      expect(note).toHaveTextContent('有 2 筆買進沒填手續費，均價沒算進去')
    })

    it('hides warning when missingBuyFeeCount is 0', () => {
      render(
        <TradeWizardStep3Preview
          preview={{
            trades: [
              { code: '2330', name: '台積電', action: '買進', qty: 100, price: 950, fee: 0 },
            ],
            changes: [],
            after: [],
            realizedPnl: 0,
            missingBuyFeeCount: 0,
          }}
        />
      )
      expect(screen.queryByTestId('trade-preview-missing-buy-fee-note')).not.toBeInTheDocument()
    })

    it('shows warning with count only (no stock codes) in aggregateOnly mode', () => {
      render(
        <TradeWizardStep3Preview
          aggregateOnly
          preview={{
            trades: [{ code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 }],
            changes: [],
            after: [],
            realizedPnl: 0,
            missingBuyFeeCount: 2,
          }}
        />
      )
      const note = screen.getByTestId('trade-preview-missing-buy-fee-note')
      expect(note).toHaveTextContent('有 2 筆買進沒填手續費，均價沒算進去')
      expect(note.textContent).not.toContain('2330')
      expect(note.textContent).not.toContain('2317')
    })

    it('still shows warning on a blocked batch', () => {
      render(
        <TradeWizardStep3Preview
          blockReason="賣出超過持有"
          preview={{
            trades: [{ code: '2330', name: '台積電', action: '買進', qty: 100, price: 950 }],
            changes: [],
            after: [],
            blockReasons: ['賣出超過持有'],
            realizedPnl: null,
            missingBuyFeeCount: 1,
          }}
        />
      )
      expect(screen.getByTestId('trade-preview-missing-buy-fee-note')).toHaveTextContent(
        '有 1 筆買進沒填手續費，均價沒算進去'
      )
    })
  })
})
