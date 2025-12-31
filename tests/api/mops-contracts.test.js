import { afterEach, describe, expect, it } from 'vitest'

import {
  mapFinMindAnnouncementFallbackRows,
  normalizeAnnouncementDateInput,
  parseMopsAnnouncementHtml,
  withMopsAnnouncementsProvenance,
} from '../../api/mops-announcements.js'
import {
  mapFinMindRevenueFallback,
  parseMopsRevenueHtml,
  parseRevenueRowCells,
  withMopsRevenueProvenance,
} from '../../api/mops-revenue.js'

describe('api/mops-announcements helpers', () => {
  afterEach(() => {
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  it('accepts three date formats and normalizes to YYYYMMDD', () => {
    expect(normalizeAnnouncementDateInput('20260418')).toBe('20260418')
    expect(normalizeAnnouncementDateInput('2026-04-18')).toBe('20260418')
    expect(normalizeAnnouncementDateInput('2026/04/18')).toBe('20260418')
    expect(normalizeAnnouncementDateInput('2026-02-30')).toBeNull()
  })

  it('parses announcement rows from variable-width MOPS tables', () => {
    const html = `
      <table>
        <tr><th>公司代號</th><th>公司名稱</th><th>時間</th><th>主旨</th><th>備註</th></tr>
        <tr>
          <td>2330</td>
          <td>台積電</td>
          <td>17:30</td>
          <td>法人說明會將於 2026/04/20 召開</td>
          <td>說明營運概況</td>
        </tr>
      </table>
    `

    expect(parseMopsAnnouncementHtml(html)).toEqual([
      {
        code: '2330',
        name: '台積電',
        time: '17:30',
        title: '法人說明會將於 2026/04/20 召開',
        type: 'conference',
      },
    ])
  })

  it('maps same-day FinMind news into announcement fallback rows', () => {
    const rows = [
      {
        date: '2026-04-18',
        title: '台達電法說會將於下週舉行',
        link: 'https://example.com/news',
      },
      {
        date: '2026-04-17',
        title: '舊聞',
      },
    ]

    expect(mapFinMindAnnouncementFallbackRows(rows, { code: '2308', date: '20260418' })).toEqual([
      expect.objectContaining({
        code: '2308',
        title: '台達電法說會將於下週舉行',
        type: 'conference',
        source: 'finmind-fallback',
      }),
    ])
  })

  it('drops hard FinMind fallback rows in enforce mode', () => {
    process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
    const rows = [
      {
        date: '2026-04-18',
        title: '台達電法說會將於下週舉行 今日股價與討論-股市爆料同學會',
        link: 'https://www.cmoney.tw/forum/article/1',
      },
      {
        date: '2026-04-18',
        title: '台達電法說會將於下週舉行',
        link: 'https://example.com/news',
      },
    ]

    expect(mapFinMindAnnouncementFallbackRows(rows, { code: '2308', date: '20260418' })).toEqual([
      expect.objectContaining({
        code: '2308',
        title: '台達電法說會將於下週舉行',
      }),
    ])
  })

  it('adds source-state provenance to MOPS announcement payloads', () => {
    const result = withMopsAnnouncementsProvenance({
      date: '20260418',
      announcements: [],
      available: false,
      source: 'finmind-fallback',
      degraded: true,
      reason: 'MOPS responded with 503',
      fetchedAt: '2026-05-17T08:00:00.000Z',
    })

    expect(result.provenance).toMatchObject({
      source: 'fallback',
      freshness: 'fallback',
      preliminary: false,
      fallbackReason: 'mops-failed',
    })
  })
})

describe('api/mops-revenue helpers', () => {
  it('parses the core MOPS monthly revenue columns from a company row', () => {
    const cells = [
      '2330',
      '台積電',
      '195,211,000',
      '180,000,000',
      '160,000,000',
      '8.45%',
      '22.01%',
      '520,000,000',
      '480,000,000',
      '8.33%',
    ]

    expect(parseRevenueRowCells(cells, { code: '2330' })).toEqual({
      available: true,
      code: '2330',
      name: '台積電',
      revenue: 195211000,
      revenueYoY: 22.01,
      revenueMoM: 8.45,
      cumulativeRevenue: 520000000,
      cumulativeYoY: 8.33,
    })
  })

  it('finds the matching row inside a MOPS revenue HTML table', () => {
    const html = `
      <table>
        <tr><th>公司代號</th><th>公司名稱</th></tr>
        <tr>
          <td>2308</td><td>台達電</td><td>40,000</td><td>38,000</td><td>35,000</td><td>5.26%</td><td>14.29%</td><td>120,000</td><td>108,000</td><td>11.11%</td>
        </tr>
      </table>
    `

    expect(parseMopsRevenueHtml(html, { code: '2308' })).toEqual({
      available: true,
      code: '2308',
      name: '台達電',
      revenue: 40000,
      revenueYoY: 14.29,
      revenueMoM: 5.26,
      cumulativeRevenue: 120000,
      cumulativeYoY: 11.11,
    })
  })

  it('B7c Z-154: scales list-row 仟元 revenue into 元', () => {
    const html = `
      <div>單位：新台幣仟元</div>
      <table>
        <tr><th>公司代號</th><th>公司名稱</th></tr>
        <tr>
          <td>2308</td><td>台達電</td><td>123</td><td>100</td><td>90</td><td>23%</td><td>36.67%</td><td>500</td><td>450</td><td>11.11%</td>
        </tr>
      </table>
    `

    expect(parseMopsRevenueHtml(html, { code: '2308' })).toMatchObject({
      available: true,
      revenue: 123000,
      cumulativeRevenue: 500000,
    })
  })

  it('B7c Z-154: 千元 is a valid thousands synonym (would be 1000x under-reported if missed)', () => {
    const html = `
      <div>單位：千元</div>
      <table>
        <tr><th>公司代號</th><th>公司名稱</th></tr>
        <tr>
          <td>2308</td><td>台達電</td><td>123</td><td>100</td><td>90</td><td>23%</td><td>36.67%</td><td>500</td><td>450</td><td>11.11%</td>
        </tr>
      </table>
    `

    expect(parseMopsRevenueHtml(html, { code: '2308' })).toMatchObject({
      available: true,
      revenue: 123000,
      cumulativeRevenue: 500000,
    })
  })

  it('does not accept a wrong company row even when the cell is a valid stock code', () => {
    const wrongCompanyHtml = `
      <table>
        <tr><th>公司代號</th><th>公司名稱</th></tr>
        <tr>
          <td>2308</td><td>台達電</td><td>40,000</td><td>38,000</td><td>35,000</td><td>5.26%</td><td>14.29%</td><td>120,000</td><td>108,000</td><td>11.11%</td>
        </tr>
      </table>
    `

    expect(parseMopsRevenueHtml(wrongCompanyHtml, { code: '2330' })).toMatchObject({
      available: false,
    })
  })

  it('does not parse revenue row cells when the exact expected code is absent', () => {
    expect(
      parseRevenueRowCells(['2308', '台達電', '40,000', '38,000', '35,000', '5.26%', '14.29%'], {
        code: '2330',
      })
    ).toBeNull()
  })

  it('maps raw FinMind revenue rows into the shared fallback contract', () => {
    expect(
      mapFinMindRevenueFallback(
        {
          revenue_year: 2026,
          revenue_month: 3,
          revenue: 180817000,
          revenue_year_growth_rate: -16.9,
          revenue_month_growth_rate: 68.3,
          accumulated_revenue: 288217000,
          accumulated_revenue_growth_rate: -8.5,
        },
        { year: 2026, month: 3 }
      )
    ).toEqual({
      available: true,
      revenue: 180817000,
      revenueYoY: -16.9,
      revenueMoM: 68.3,
      cumulativeRevenue: 288217000,
      cumulativeYoY: -8.5,
    })
  })

  it('adds source-state provenance to MOPS revenue payloads', () => {
    const result = withMopsRevenueProvenance({
      stockId: '2330',
      year: '2026',
      month: 4,
      revenueMonth: '2026/04',
      available: true,
      source: 'MOPS',
      degraded: false,
      fetchedAt: '2026-05-17T08:00:00.000Z',
    })

    expect(result.provenance).toMatchObject({
      source: 'mops',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
  })

  it('marks MOPS revenue fetch failure as fallback provenance', () => {
    const result = withMopsRevenueProvenance({
      stockId: '2330',
      year: '2026',
      month: 4,
      revenueMonth: '2026/04',
      available: false,
      source: 'degraded',
      degraded: true,
      reason: 'MOPS 回應錯誤：503',
      fetchedAt: '2026-05-17T08:00:00.000Z',
    })

    expect(result.provenance).toMatchObject({
      source: 'fallback',
      freshness: 'fallback',
      preliminary: false,
      fallbackReason: 'mops-failed',
    })
  })
})
