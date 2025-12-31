// @ts-check

import { describe, expect, it } from 'vitest'
import {
  buildPdfNarrativeSections,
  buildPdfNarrativeTemplate,
} from '../../src/lib/pdfNarrativeTemplate.js'

const PAYLOAD = {
  industryAllocation: [
    { industry: '半導體', value: 1190000, weightPct: 96.4, count: 2, todayPnl: 4110 },
    { industry: '航運', value: 84500, weightPct: 6.8, count: 1, todayPnl: 450 },
    { industry: '金融', value: 50000, weightPct: 4, count: 1, todayPnl: -200 },
  ],
  changes: [
    {
      code: '2330',
      name: '台積電',
      changePct: 4.2,
      todayPnl: 4200,
      industry: '半導體',
    },
    {
      code: '2454',
      name: '聯發科',
      changePct: -3.5,
      todayPnl: -90,
      industry: '半導體',
    },
    {
      code: '2603',
      name: '長榮',
      changePct: 2.5,
      todayPnl: 450,
      industry: '航運',
    },
    {
      code: '2882',
      name: '國泰金',
      changePct: -1,
      todayPnl: -200,
      industry: '金融',
    },
  ],
}

describe('pdfNarrativeTemplate', () => {
  it('builds deterministic sections from the same payload facts', () => {
    const first = buildPdfNarrativeSections(PAYLOAD)
    const second = buildPdfNarrativeSections(structuredClone(PAYLOAD))

    expect(first).toEqual(second)
    expect(first[0].title).toBe('半導體 帶頭加分，2 檔合計 +4,110')
    expect(first[0].paragraphs.join('')).toContain('半導體 是今天 撐住整天的加分')
    expect(first[0].paragraphs.join('')).toContain('台積電 以 +4.20% 領漲，聯發科 反向收 -3.50%')
    expect(first[0].pullQuote).toBe('「台積電 +4.20% / +4,200」')
  })

  it('does not carry hardcoded mockup or LLM-style prose', () => {
    const sections = buildPdfNarrativeSections(PAYLOAD)
    const rendered = sections
      .flatMap((section) => [
        section.title,
        section.kicker,
        section.pullQuote,
        ...section.paragraphs,
      ])
      .join('\n')

    expect(rendered).not.toMatch(/AI 這一邊|主角換人|法說會|摩根|央行|想像|LLM|mockup/)
    expect(rendered).toContain('半導體')
    expect(rendered).toContain('+4,110')
    expect(rendered).toContain('國泰金')
  })

  it('handles empty payloads without crashing', () => {
    expect(() => buildPdfNarrativeSections(null)).not.toThrow()
    const sections = buildPdfNarrativeSections({})

    expect(sections).toHaveLength(3)
    expect(sections[0].title).toBe('今日無顯著主題')
    expect(sections[0].paragraphs[0]).toContain('沒有足夠的產業資料')
    expect(buildPdfNarrativeTemplate({}, 2).sectionLabel).toBe('§ 2.3')
  })

  it('labels a partial industry subtotal as 已定價 k/N 檔, never N 檔合計', () => {
    const [section] = buildPdfNarrativeSections({
      industryAllocation: [
        {
          industry: '電子',
          value: 1200,
          weightPct: 100,
          count: 2,
          pricedCount: 1,
          todayPnlCount: 1,
          todayPnl: 200,
        },
      ],
      changes: [{ code: '2317', name: '鴻海', changePct: 2, todayPnl: 200, industry: '電子' }],
    })
    const rendered = [section.title, section.kicker, ...section.paragraphs].join('\n')

    expect(rendered).toContain('已定價 1/2 檔')
    expect(rendered).not.toContain('2 檔合計')
  })

  it('SWEEP-38c: signed money and pct copy derive sign from rounded display values', () => {
    const sections = buildPdfNarrativeSections({
      industryAllocation: [
        { industry: '半導體', value: 1190000, weightPct: 96.4, count: 1, todayPnl: -0.3 },
      ],
      changes: [
        { code: '2330', name: '台積電', changePct: -0.001, todayPnl: -0.3, industry: '半導體' },
      ],
    })
    const rendered = [
      sections[0].title,
      sections[0].kicker,
      sections[0].pullQuote,
      ...sections[0].paragraphs,
    ].join('\n')

    expect(rendered).toContain('+0')
    expect(rendered).toContain('+0.00%')
    expect(rendered).not.toContain('+-0')
    expect(rendered).not.toContain('-0.00%')
  })
})
