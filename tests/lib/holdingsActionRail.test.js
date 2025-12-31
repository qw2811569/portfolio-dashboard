// @ts-check
import { describe, expect, it } from 'vitest'
import { buildTodayActions } from '../../src/lib/holdingsActionRail.js'

describe('lib/holdingsActionRail', () => {
  it('builds do, dont, and risk actions from alerts, targets, thesis, and concentration', () => {
    const actions = buildTodayActions({
      now: new Date('2026-04-26T04:00:00.000Z'),
      holdings: [
        {
          code: '2308',
          name: '台達電',
          price: 96,
          targetPrice: 100,
          value: 600000,
          pct: 12,
          alert: '⚡ 法說會後確認毛利率',
        },
        {
          code: '3037',
          name: '欣興',
          price: 80,
          value: 200000,
          pct: -12,
          createdAt: '2026-04-25',
        },
      ],
      dossiers: [
        {
          code: '3037',
          thesis: {
            targetPrice: 82,
            pillars: [{ id: 'p1', label: 'ABF 報價', status: 'at_risk' }],
          },
          events: [{ date: '2026-04-30', title: '法說會', stocks: ['3037'] }],
        },
      ],
    })

    expect(actions.doItems.some((item) => item.body.includes('法說會後確認'))).toBe(true)
    expect(actions.doItems.some((item) => item.body.includes('ABF 報價'))).toBe(true)
    expect(actions.dontItems.some((item) => item.body.includes('剛漲多'))).toBe(true)
    expect(actions.riskItems.some((item) => item.body.includes('單一部位'))).toBe(true)
    expect(actions.riskItems.some((item) => item.body.includes('回撤'))).toBe(true)
  })

  it('returns usable fallback actions when no rule is triggered', () => {
    const actions = buildTodayActions({
      holdings: [{ code: '0050', name: '元大台灣50', price: 100, value: 100000, pct: 1 }],
    })

    expect(actions.doItems).toHaveLength(1)
    expect(actions.dontItems.length).toBeGreaterThanOrEqual(1)
    expect(actions.riskItems).toHaveLength(1)
  })

  it('does not leak yesterday events into upcoming risk items', () => {
    const actions = buildTodayActions({
      now: new Date('2026-04-26T12:00:00+08:00'),
      holdings: [{ code: '2330', name: '台積電', price: 950, value: 100000, pct: 0 }],
      dossiers: [
        {
          code: '2330',
          events: [
            { date: '2026-04-25', title: '昨天公告', stocks: ['2330'] },
            { date: '2026-04-26', title: '今天法說', stocks: ['2330'] },
          ],
        },
      ],
    })

    expect(actions.riskItems.some((item) => item.body.includes('昨天公告'))).toBe(false)
    expect(actions.riskItems.some((item) => item.body.includes('今天法說'))).toBe(true)
  })

  it('does not emit a fake 100% concentration action for a partially priced portfolio', () => {
    const actions = buildTodayActions({
      holdings: [
        { code: 'MISSING', name: '缺價股', qty: 10, price: null, value: null, pct: null },
        { code: 'PRICED', name: '有價股', qty: 10, price: 100, value: 1000, pct: 0 },
      ],
    })

    expect(actions.riskItems.some((item) => item.body.includes('單一部位 100.0%'))).toBe(false)
  })

  it('keeps a real 100% concentration action for a fully priced single position', () => {
    const actions = buildTodayActions({
      holdings: [{ code: '2330', name: '台積電', qty: 10, price: 100, value: 1000, pct: 0 }],
    })

    expect(actions.riskItems.some((item) => item.body.includes('單一部位 100.0%'))).toBe(true)
  })

  it('keeps the existing stop-loss gate closed for a missing-price position', () => {
    const actions = buildTodayActions({
      holdings: [{ code: 'MISSING', name: '缺價股', qty: 10, price: null, value: null, pct: -15 }],
    })

    expect(actions.riskItems.some((item) => item.body.startsWith('回撤 '))).toBe(false)
  })

  // B6b-2 QA F1 (Qwen): a priced holding that IS genuinely ≥25% of the PRICED subset must still have its
  // concentration warning SUPPRESSED while the book is incomplete — the real weight is unknown until the
  // missing legs are priced, so claiming "先檢查集中度" on an incomplete book would be a fabricated ratio.
  it('suppresses a ≥25% concentration warning while the book is incomplete', () => {
    const actions = buildTodayActions({
      holdings: [
        { code: 'MISSING', name: '缺價股', qty: 10, price: null, value: null, pct: null },
        { code: 'BIG', name: '大部位', qty: 10, price: 100, value: 1000, pct: 0 },
        { code: 'SMALL', name: '小部位', qty: 10, price: 20, value: 200, pct: 0 },
      ],
    })

    // BIG is 1000/1200 ≈ 83% of the PRICED subset (≥25%), but the missing leg means the true weight is
    // unknown → no concentration warning is emitted.
    expect(actions.riskItems.some((item) => item.body.includes('先檢查集中度'))).toBe(false)
  })
})
