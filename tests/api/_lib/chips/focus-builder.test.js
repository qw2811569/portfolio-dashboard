// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  buildFocusCard,
  buildFocusCards,
  MIN_FOCUS_DIVERGENCE,
} from '../../../../api/_lib/chips/focus-builder.js'

// 8 weekly chips dates; price sampled daily but we only need closes on/before
// each chips date. Price rising, chips falling → 出貨 divergence.
function weeklyDates(n) {
  return Array.from({ length: n }, (_, i) => `2026-04-${String(1 + i * 3).padStart(2, '0')}`)
}
function priceSeries(values, dates) {
  return values.map((close, i) => ({ date: dates[i], close }))
}
function chipsSeries(values, dates) {
  return values.map((value, i) => ({ date: dates[i], value }))
}

describe('buildFocusCard', () => {
  const dates = weeklyDates(8)

  it('builds a 出貨 card for price-up / chips-down divergence', () => {
    const card = buildFocusCard({
      code: '3017',
      name: '奇鋐',
      priceSeries: priceSeries([100, 110, 120, 130, 140, 150, 160, 170], dates),
      chipsSeries: chipsSeries([60, 58, 56, 54, 52, 50, 48, 46], dates), // 大戶 pp falling
      chipsSource: 'tdcc',
      asOf: { price: '2026-06-12', chips: '2026-06-05' },
    })
    expect(card).not.toBeNull()
    expect(card.tone).toBe('warn')
    expect(card.tag).toBe('出貨嫌疑')
    expect(card.chartLabel).toBe('大戶持股（週）')
    expect(card.price).toHaveLength(10)
    expect(card.chips).toHaveLength(10)
    expect(card.metrics.price.deltaPct).toBeCloseTo(70, 0) // 100→170
    expect(card.metrics.chips.delta).toBeCloseTo(-14, 5) // 60→46
  })

  it('HONESTY: every number in headline + body traces to a metricRefs.text', () => {
    const card = buildFocusCard({
      code: '3017',
      name: '奇鋐',
      priceSeries: priceSeries([100, 110, 120, 130, 140, 150, 160, 170], dates),
      chipsSeries: chipsSeries([60, 58, 56, 54, 52, 50, 48, 46], dates),
      chipsSource: 'tdcc',
    })
    const refTexts = card.metricRefs.map((r) => r.text)
    // Every metricRef text actually appears in the headline.
    for (const t of [refTexts[1], refTexts[2]]) expect(card.headline).toContain(t)
    // Pull every numeric token out of the headline; each must be a metricRef
    // text (no fabricated/inferred number). Dates in the body are allowed.
    const headlineNums = card.headline.match(/[+\-−]?\d[\d,]*\.?\d*(?:%|pp|張|期)?/g) || []
    for (const tok of headlineNums) {
      const matched = refTexts.some(
        (t) => t.includes(tok) || tok.includes(t) || `${tok}期`.includes(tok)
      )
      expect(matched, `headline token "${tok}" must trace to a metricRef`).toBe(true)
    }
    // No predictive / advice language (the forbidden-phrase guard).
    for (const banned of ['主力', '發動', '接刀', '恐慌', '翻多', '獲利', '該買', '該賣', '建議']) {
      expect(card.headline + card.body).not.toContain(banned)
    }
  })

  it('chartLabel + unit honest for institutional_daily source (張, not 大戶)', () => {
    const card = buildFocusCard({
      code: '2330',
      priceSeries: priceSeries([100, 95, 90, 85, 80, 75, 70, 65], dates),
      chipsSeries: chipsSeries([0, 200, 400, 700, 1000, 1400, 1900, 2500], dates), // 法人累計張 rising
      chipsSource: 'institutional_daily',
    })
    expect(card).not.toBeNull()
    expect(card.chartLabel).toBe('法人累計買賣超（日）')
    expect(card.tag).toBe('有人低接') // price down, chips up
    expect(card.headline).toContain('張')
    expect(card.headline).not.toContain('大戶')
  })

  it('returns null for a weak signal (score < MIN_FOCUS_DIVERGENCE)', () => {
    // price and chips both gently rising together → aligned, low divergence.
    const card = buildFocusCard({
      code: '2330',
      priceSeries: priceSeries([100, 102, 104, 106, 108, 110, 112, 114], dates),
      chipsSeries: chipsSeries([50, 51, 52, 53, 54, 55, 56, 57], dates),
      chipsSource: 'tdcc',
    })
    expect(card).toBeNull()
  })

  it('returns null when chips series is too sparse (< minPoints)', () => {
    const card = buildFocusCard({
      code: '2330',
      priceSeries: priceSeries([100, 110, 120, 130, 140, 150, 160, 170], dates),
      chipsSeries: chipsSeries([60, 50, 40], dates.slice(0, 3)), // only 3 points
      chipsSource: 'tdcc',
    })
    expect(card).toBeNull()
  })

  it('MIN_FOCUS_DIVERGENCE floor is the documented 0.2', () => {
    expect(MIN_FOCUS_DIVERGENCE).toBe(0.2)
  })

  it('C12: keeps tag and body aligned when both price and chips move net positive out of sync', () => {
    const card = buildFocusCard({
      code: '2330',
      name: '台積電',
      priceSeries: priceSeries([100, 130, 125, 120, 115, 110, 108, 105], dates),
      chipsSeries: chipsSeries([50, 40, 42, 45, 48, 52, 55, 58], dates),
      chipsSource: 'tdcc',
    })
    expect(card).not.toBeNull()
    expect(card.tone).toBe('good')
    expect(card.tag).toBe('籌碼健康')
    expect(card.body).toContain('同向走高')
    expect(card.body).not.toContain('背離')
    for (const banned of ['主力', '發動', '接刀', '恐慌', '翻多', '獲利', '該買', '該賣', '建議']) {
      expect(card.headline + card.body).not.toContain(banned)
    }
  })

  it('C12: labels net-negative same-direction series 價籌同弱 without claiming 量價背離', () => {
    const card = buildFocusCard({
      code: '2317',
      name: '鴻海',
      priceSeries: priceSeries([100, 70, 75, 80, 85, 90, 92, 95], dates),
      chipsSeries: chipsSeries([50, 60, 58, 55, 52, 48, 45, 42], dates),
      chipsSource: 'tdcc',
    })
    expect(card).not.toBeNull()
    expect(card.tone).toBe('warn')
    expect(card.tag).toBe('價籌同弱')
    expect(card.tag).not.toBe('量價背離')
    expect(card.body).toContain('同向走弱')
    expect(card.body).not.toContain('背離')
    expect(card.body).not.toContain('量')
    for (const banned of ['主力', '發動', '接刀', '恐慌', '翻多', '獲利', '該買', '該賣', '建議']) {
      expect(card.headline + card.body).not.toContain(banned)
    }
  })

  it('C12: keeps 價與籌碼背離 for opposite-direction cards (出貨嫌疑 and 有人低接)', () => {
    const distribution = buildFocusCard({
      code: '3017',
      name: '奇鋐',
      priceSeries: priceSeries([100, 110, 120, 130, 140, 150, 160, 170], dates),
      chipsSeries: chipsSeries([60, 58, 56, 54, 52, 50, 48, 46], dates),
      chipsSource: 'tdcc',
    })
    expect(distribution.tag).toBe('出貨嫌疑')
    expect(distribution.body).toContain('價與籌碼背離')

    const accumulation = buildFocusCard({
      code: '2330',
      name: '台積電',
      priceSeries: priceSeries([100, 95, 90, 85, 80, 75, 70, 65], dates),
      chipsSeries: chipsSeries([0, 200, 400, 700, 1000, 1400, 1900, 2500], dates),
      chipsSource: 'institutional_daily',
    })
    expect(accumulation.tag).toBe('有人低接')
    expect(accumulation.body).toContain('價與籌碼背離')
  })

  it('C12: does not claim both series are flat when only one side returns to its start', () => {
    const sixDates = weeklyDates(6)
    const priceFlat = buildFocusCard({
      code: '2330',
      name: '台積電',
      priceSeries: priceSeries([100, 160, 150, 140, 130, 100], sixDates),
      chipsSeries: chipsSeries([50, 52, 54, 56, 58, 60], sixDates),
      chipsSource: 'tdcc',
    })
    expect(priceFlat).not.toBeNull()
    expect(priceFlat.tag).toBe('走勢不同步')
    expect(priceFlat.body).toContain('價與籌碼走勢不同步，僅供判讀。')
    expect(priceFlat.body).not.toContain('起訖持平')

    const chipsFlat = buildFocusCard({
      code: '2317',
      name: '鴻海',
      priceSeries: priceSeries([100, 110, 120, 130, 140, 150], sixDates),
      chipsSeries: chipsSeries([50, 60, 58, 56, 54, 50], sixDates),
      chipsSource: 'tdcc',
    })
    expect(chipsFlat).not.toBeNull()
    expect(chipsFlat.tag).toBe('走勢不同步')
    expect(chipsFlat.body).toContain('價與籌碼走勢不同步，僅供判讀。')
    expect(chipsFlat.body).not.toContain('起訖持平')
  })
})

describe('buildFocusCards', () => {
  const dates = weeklyDates(8)
  it('ranks by divergence, drops unqualified, caps at topN', () => {
    const cards = buildFocusCards(
      [
        {
          code: 'DIVERGE',
          priceSeries: priceSeries([100, 110, 120, 130, 140, 150, 160, 170], dates),
          chipsSeries: chipsSeries([60, 58, 56, 54, 52, 50, 48, 46], dates),
          chipsSource: 'tdcc',
        },
        {
          code: 'WEAK',
          priceSeries: priceSeries([100, 102, 104, 106, 108, 110, 112, 114], dates),
          chipsSeries: chipsSeries([50, 51, 52, 53, 54, 55, 56, 57], dates),
          chipsSource: 'tdcc',
        },
      ],
      { topN: 3 }
    )
    expect(cards.map((c) => c.code)).toEqual(['DIVERGE']) // WEAK dropped
  })
})
