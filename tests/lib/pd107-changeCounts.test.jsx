// @ts-check
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AnomaliesSection,
  EventCorrelations,
} from '../../src/components/reports/DailyReportSections.jsx'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'

const MISSING_DELTA_CASES = [
  { label: 'blank string', makeField: () => ({ change: '', changePct: '' }) },
  { label: 'em-dash', makeField: () => ({ change: '—', changePct: '—' }) },
  { label: 'boolean true', makeField: () => ({ change: true, changePct: true }) },
  { label: 'missing field', makeField: () => ({}) },
]

afterEach(() => {
  cleanup()
})

describe('PD-107 Group B · missing change counts disclosed without counting as up/down/flat', () => {
  describe('fixedMarketNote (morning & closing)', () => {
    it.each(MISSING_DELTA_CASES)(
      'discloses missing change count for $label in closing and morning notes',
      ({ makeField }) => {
        const missing = makeField()
        for (const kind of ['closing', 'morning']) {
          const note = buildFixedMarketNote({
            kind,
            dataDate: '2026-12-30',
            closeDate: '2026-12-30',
            holdings: [
              { code: '2330', name: '台積電', qty: 100, cost: 900, price: 1000 },
              { code: '2317', name: '鴻海', qty: 100, cost: 150, price: 160 },
            ],
            closePrices: {
              2330: { price: 1000, change: 10, changePct: 1.01, asOf: '2026-12-30' },
              2317: {
                price: 160,
                ...('change' in missing ? { change: missing.change } : {}),
                asOf: '2026-12-30',
              },
            },
          })
          const summary = note.blocks.find((b) => b.id === 'summary')?.text || ''
          expect(summary).toContain('1 檔漲、0 檔跌')
          expect(summary).not.toContain('平盤')
          expect(summary).toContain('另有 1 檔沒有漲跌資料')
        }
      }
    )

    it('control group: omits missing-change phrase when all quoted holdings have valid change', () => {
      const note = buildFixedMarketNote({
        kind: 'closing',
        dataDate: '2026-12-30',
        closeDate: '2026-12-30',
        holdings: [
          { code: '2330', name: '台積電', qty: 100, cost: 900, price: 1000 },
          { code: '2317', name: '鴻海', qty: 100, cost: 150, price: 160 },
        ],
        closePrices: {
          2330: { price: 1000, change: 10, changePct: 1.01, asOf: '2026-12-30' },
          2317: { price: 160, change: -2, changePct: -1.23, asOf: '2026-12-30' },
        },
      })
      const summary = note.blocks.find((b) => b.id === 'summary')?.text || ''
      expect(summary).toContain('1 檔漲、1 檔跌')
      expect(summary).not.toContain('沒有漲跌資料')
    })

    it('deduplicates change direction and missing-change counts by normalized code for split rows', () => {
      const note = buildFixedMarketNote({
        kind: 'closing',
        dataDate: '2026-12-30',
        closeDate: '2026-12-30',
        holdings: [
          { code: '2330', name: '台積電', qty: 100, cost: 8, price: 10 },
          { code: ' 2330 ', name: '台積電', qty: 50, cost: 8, price: 10 },
          { code: '2317', name: '鴻海', qty: 100, cost: 8, price: 10 },
        ],
        closePrices: {
          2330: { price: 10, asOf: '2026-12-30' },
          2317: { price: 10, change: 1, changePct: 11.11, asOf: '2026-12-30' },
        },
      })
      const summary = note.blocks.find((b) => b.id === 'summary')?.text || ''
      expect(summary).toContain('1 檔漲、0 檔跌')
      expect(summary).toContain('另有 1 檔沒有漲跌資料')
      expect(summary).not.toContain('另有 2 檔沒有漲跌資料')
    })
  })

  describe('DailyReportSections AnomaliesSection (compressed)', () => {
    it.each(MISSING_DELTA_CASES)(
      'discloses missing change count for $label without counting as up/down/flat',
      ({ makeField }) => {
        const missing = makeField()
        const anomalies = [
          { code: '2330', name: '台積電', changePct: 4.5 },
          {
            code: '2317',
            name: '鴻海',
            ...('changePct' in missing ? { changePct: missing.changePct } : {}),
          },
        ]
        render(<AnomaliesSection anomalies={anomalies} viewMode="insider-compressed" />)
        const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
        expect(text).toContain('上漲 1')
        expect(text).not.toContain('下跌')
        expect(text).not.toContain('持平')
        expect(text).toContain('另有 1 檔沒有漲跌資料')
      }
    )

    it('control group: omits missing-change phrase when all anomalies have valid changePct', () => {
      render(
        <AnomaliesSection
          anomalies={[
            { code: '2330', name: '台積電', changePct: 4.5 },
            { code: '2317', name: '鴻海', changePct: -3.8 },
          ]}
          viewMode="insider-compressed"
        />
      )
      const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
      expect(text).toContain('上漲 1')
      expect(text).toContain('下跌 1')
      expect(text).not.toContain('沒有漲跌資料')
    })

    it('deduplicates anomaly counts by normalized code in compressed view', () => {
      render(
        <AnomaliesSection
          anomalies={[
            { code: '2330', name: '台積電', changePct: 4.5 },
            { code: '2317', name: '鴻海', changePct: null },
            { code: ' 2317 ', name: '鴻海', changePct: null },
          ]}
          viewMode="insider-compressed"
        />
      )
      const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
      expect(text).toContain('2 檔')
      expect(text).toContain('上漲 1')
      expect(text).toContain('另有 1 檔沒有漲跌資料')
      expect(text).not.toContain('另有 2 檔沒有漲跌資料')
    })
  })

  describe('DailyReportSections EventCorrelations (compressed)', () => {
    it.each(MISSING_DELTA_CASES)(
      'discloses missing change count for $label without counting as up/down/flat',
      ({ makeField }) => {
        const missing = makeField()
        const correlations = [
          {
            id: 'ev-1',
            title: '法說會',
            date: '2026-12-30',
            relatedStocks: [
              { code: '2330', name: '台積電', changePct: 2.1 },
              {
                code: '2317',
                name: '鴻海',
                ...('changePct' in missing ? { changePct: missing.changePct } : {}),
              },
            ],
          },
        ]
        render(<EventCorrelations correlations={correlations} viewMode="insider-compressed" />)
        const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
        expect(text).toContain('上漲 1')
        expect(text).not.toContain('下跌')
        expect(text).not.toContain('持平')
        expect(text).toContain('另有 1 檔沒有漲跌資料')
      }
    )

    it('control group: omits missing-change phrase when all correlated stocks have valid changePct', () => {
      render(
        <EventCorrelations
          correlations={[
            {
              id: 'ev-1',
              title: '法說會',
              date: '2026-12-30',
              relatedStocks: [
                { code: '2330', name: '台積電', changePct: 2.1 },
                { code: '2317', name: '鴻海', changePct: -1.5 },
              ],
            },
          ]}
          viewMode="insider-compressed"
        />
      )
      const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
      expect(text).toContain('上漲 1')
      expect(text).toContain('下跌 1')
      expect(text).not.toContain('沒有漲跌資料')
    })

    it('deduplicates correlated stocks across whitespace and case variants across multiple events', () => {
      render(
        <EventCorrelations
          correlations={[
            {
              id: 'ev-1',
              title: '法說會',
              date: '2026-12-30',
              relatedStocks: [
                { code: '0050l', name: '正二測試', changePct: 2.1 },
                { code: '2317', name: '鴻海', changePct: null },
              ],
            },
            {
              id: 'ev-2',
              title: '營收更新',
              date: '2026-12-30',
              relatedStocks: [
                { code: ' 0050L ', name: '正二測試', changePct: 2.1 },
                { code: ' 2317 ', name: '鴻海', changePct: null },
              ],
            },
          ]}
          viewMode="insider-compressed"
        />
      )
      const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
      expect(text).toContain('2 檔')
      expect(text).toContain('上漲 1')
      expect(text).not.toContain('上漲 2')
      expect(text).toContain('另有 1 檔沒有漲跌資料')
      expect(text).not.toContain('另有 2 檔沒有漲跌資料')
    })

    it('deduplicates up/down/flat counts by stock code across multiple correlations to match 追蹤 N 檔', () => {
      render(
        <EventCorrelations
          correlations={[
            {
              id: 'ev-1',
              title: '法說會',
              date: '2026-12-30',
              relatedStocks: [
                { code: '2330', name: '台積電', changePct: 2.1 },
                { code: '2317', name: '鴻海', changePct: null },
              ],
            },
            {
              id: 'ev-2',
              title: '資本支出更新',
              date: '2026-12-30',
              relatedStocks: [{ code: '2330', name: '台積電', changePct: 2.1 }],
            },
          ]}
          viewMode="insider-compressed"
        />
      )
      const text = screen.getByTestId('aggregate-daily-summary').textContent || ''
      expect(text).toContain('2 檔')
      expect(text).toContain('上漲 1')
      expect(text).not.toContain('上漲 2')
      expect(text).toContain('另有 1 檔沒有漲跌資料')
    })
  })
})
