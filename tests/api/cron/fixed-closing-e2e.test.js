// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  portfolioHoldingsStore,
  readBrainObjectWithMeta,
  writeBrainObject,
} from '../../../api/_lib/brain-store.js'
import { writeChipsSnapshot } from '../../../api/_lib/chips-snapshot-store.js'
import { writeClosePrices } from '../../../api/_lib/close-price-store.js'
import { writeDailyEventsSnapshot } from '../../../api/_lib/daily-events-store.js'
import {
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
} from '../../../api/_lib/analysis-history.js'
import { loadFixedMarketNoteData } from '../../../api/_lib/fixed-market-note-data.js'
import { writeNewsFeed } from '../../../api/_lib/news-feed-store.js'
import { createRemoteCorruptError } from '../../../api/_lib/store-read-errors.js'
import { writeValuationSnapshot } from '../../../api/_lib/valuation-store.js'
import generateDailyAnalysisHandler, {
  generateDailyAnalyses,
  generateFixedDailyAnalysisForPortfolio,
} from '../../../api/cron/generate-daily-analysis.js'
import { confirmDailyReports } from '../../../api/cron/confirm-daily-report.js'
import { buildFixedMarketNote } from '../../../src/lib/fixedMarketNote.js'
import { normalizeDailyReportEntry } from '../../../src/lib/reportUtils.js'
import { composeDailyReportRitual } from '../../../src/lib/dailyReportComposer.js'
import { isFixedFormatDailyReport } from '../../../src/lib/fixedClosingReport.js'
import { makeDailyEventsSourcesFailedFixture } from '../../fixtures/dailyEventsCoverageFixtures.js'

let dataDir
let origHome

const HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
  { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: '股票' },
]

function buildClosePayload(date, prices) {
  const ts = `${date}T13:30:00+08:00`
  return {
    date,
    asOf: ts,
    basis: 'shioaji-raw',
    prices: Object.fromEntries(
      Object.entries(prices).map(([code, row]) => [
        code,
        { close: row.close, previousClose: row.previousClose, ts, exchange: 'TSE' },
      ])
    ),
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${date}T14:00:00.000Z`,
      universeCount: Object.keys(prices).length,
      trackedTotal: Object.keys(prices).length,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: Object.keys(prices).length,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  }
}

async function seedFullDay(date, prevDate, { includeTodayChips = true } = {}) {
  await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, HOLDINGS)
  await writeClosePrices(
    date,
    buildClosePayload(date, {
      2330: { close: 1020, previousClose: 1000 },
      2317: { close: 190, previousClose: 185 },
      2454: { close: 1180, previousClose: 1200 },
    })
  )
  await writeChipsSnapshot(prevDate, {
    date: prevDate,
    generatedAt: `${prevDate}T14:00:00Z`,
    holdings: {
      2330: { verdict: '中性', reason: '量縮' },
      2317: { verdict: '偏多', reason: '投信買' },
      2454: { verdict: '中性', reason: '觀望' },
    },
  })
  if (includeTodayChips) {
    await writeChipsSnapshot(date, {
      date,
      generatedAt: `${date}T14:00:00Z`,
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
  }
  await writeValuationSnapshot('2330', {
    code: '2330',
    computedAt: `${date}T00:15:00Z`,
    confidence: 'high',
    lowerBound: 800,
    upperBound: 1000,
  })
  await writeNewsFeed({
    collectedAt: `${date}T10:00:00Z`,
    items: [
      {
        title: '台積電先進製程產能滿載',
        link: 'https://example.com/tsmc-20261223',
        qualityTier: 'clean',
        publishedAt: `${date}T09:00:00+08:00`,
        relatedStocks: ['2330'],
        source: '經濟日報',
      },
    ],
  })
  await writeDailyEventsSnapshot({
    generatedAt: `${date}T08:10:00Z`,
    events: [
      {
        date: '2026-12-24',
        title: '法說會',
        impact: 'HIGH',
        stocks: ['2330'],
      },
    ],
  })
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd59-fixed-closing-'))
  origHome = process.env.HOME
  vi.stubEnv('HOME', dataDir)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', dataDir)
  vi.stubEnv('AI_API_KEY', '')
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('network disabled in fixed closing test')
    })
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  process.env.HOME = origHome
  if (dataDir && fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

describe('fixed-format closing analysis end-to-end (offline, no AI key)', () => {
  it('runs real writers -> closing generation -> history read -> UI ritual without AI or network', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const now = new Date('2026-12-23T22:35:00+08:00')

    const summary = await generateDailyAnalyses({
      now,
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary.failed).toBe(0)
    expect(summary.generated).toBe(1)
    expect(summary.results[0]).toMatchObject({
      portfolioId: 'me',
      status: 'generated',
      reportFormat: 'fixed',
      dataDate: '2026-12-23',
      analysisStatus: 'succeeded',
    })

    const history = await readRecentAnalysisHistory()
    expect(history).toHaveLength(1)
    const stored = normalizeDailyReportEntry(history[0])
    expect(isFixedFormatDailyReport(stored)).toBe(true)
    expect(stored.analysisStage).toBe('t1-confirmed')
    expect(stored.aiInsight).toBe('')
    expect(stored.predictionScores).toBeNull()
    expect(stored.hitRate).toBeNull()
    expect(stored.confidence).toBeNull()
    expect(stored.stockSignalMeta).toBeNull()
    expect(stored.stockBreakdownRows).toEqual([])
    expect(stored.fixedMarketNote?.kind).toBe('closing')
    expect(stored.plainText).toContain('沒有用 AI')

    const ritual = composeDailyReportRitual({
      dailyReport: stored,
      analysisHistory: history,
      holdings: HOLDINGS,
    })
    expect(ritual.holdingActions).toEqual([])
    expect(ritual.canShowHitRate).toBe(false)
    expect(ritual.copyText).toContain('沒有用 AI')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('produces identical 3 stats and top-6 movers ranking for closing day D and morning day D+1', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const closingData = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'closing',
    })
    const morningData = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-24',
      kind: 'morning',
    })
    expect(closingData.ok).toBe(true)
    expect(morningData.ok).toBe(true)
    expect(closingData.dataDate).toBe(morningData.dataDate)

    const closingNote = buildFixedMarketNote({ kind: 'closing', ...closingData })
    const morningNote = buildFixedMarketNote({ kind: 'morning', ...morningData })

    const closingStats = closingNote.blocks.find((b) => b.id === 'stats')
    const morningStats = morningNote.blocks.find((b) => b.id === 'stats')
    expect(closingStats.items[0].label).toBe('當日損益')
    expect(morningStats.items[0].label).toBe('12/23 損益')
    expect({
      ...closingStats,
      items: [{ ...closingStats.items[0], label: '12/23 損益' }, ...closingStats.items.slice(1)],
    }).toEqual(morningStats)

    const closingTop = closingNote.blocks.find((b) => b.id === 'top-movers')
    const morningTop = morningNote.blocks.find((b) => b.id === 'top-movers')
    expect(closingTop).toEqual(morningTop)
  })

  it('keeps partial chips or partial close at t0-preliminary and upgrades in place with the same id once complete', async () => {
    await seedFullDay('2026-12-23', '2026-12-22', { includeTodayChips: false })
    // Partial chips: only 1 of 3 eligible holdings present
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:20:00Z',
      holdings: { 2330: { verdict: '外資買超', reason: '連 3 買' } },
    })

    const gen = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(gen.results[0]).toMatchObject({ status: 'generated', analysisStatus: 'partial' })

    const beforeHistory = await readRecentAnalysisHistory()
    expect(beforeHistory).toHaveLength(1)
    const prelim = beforeHistory[0]
    expect(prelim.analysisStage).toBe('t0-preliminary')
    expect(prelim.dataCoverage).toMatchObject({
      closeCoveredCount: 3,
      closeExpectedCount: 3,
      chipsCoveredCount: 1,
      chipsExpectedCount: 3,
    })

    // Confirm while chips are still only 1/3 -> stays t0 offline
    const stillT0 = await confirmDailyReports({
      now: new Date('2026-12-23T22:45:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(stillT0.results[0]).toMatchObject({ status: 'still_t0', reason: 'datasets_not_ready' })

    // Partial upgrade (2/3 chips) stays t0 and reuses the same report id
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:48:00Z',
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
      },
    })
    const stillPartial = await confirmDailyReports({
      now: new Date('2026-12-23T22:50:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(stillPartial.results[0]).toMatchObject({
      status: 'still_t0',
      reason: 'datasets_not_ready',
      reportId: prelim.id,
    })
    const midHistory = await readRecentAnalysisHistory()
    expect(midHistory).toHaveLength(1)
    expect(midHistory[0].id).toBe(prelim.id)
    expect(midHistory[0].analysisStage).toBe('t0-preliminary')
    expect(midHistory[0].dataCoverage).toMatchObject({
      closeCoveredCount: 3,
      closeExpectedCount: 3,
      chipsCoveredCount: 2,
      chipsExpectedCount: 3,
      chipsDate: '2026-12-23',
    })
    expect(midHistory[0].generatedAt).toBe(new Date('2026-12-23T22:50:00+08:00').toISOString())
    expect(midHistory[0].generatedAt).not.toBe(prelim.generatedAt)

    // All 3/3 chips finish arriving before 22:55 confirm -> upgrades to t1-confirmed with SAME id
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:50:00Z',
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
    const confirmed = await confirmDailyReports({
      now: new Date('2026-12-23T22:55:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(confirmed.results[0]).toMatchObject({
      status: 'upgraded',
      reason: 'confirmed',
      reportId: prelim.id,
    })

    const afterHistory = await readRecentAnalysisHistory()
    expect(afterHistory).toHaveLength(1)
    const upgraded = afterHistory[0]
    expect(upgraded.id).toBe(prelim.id)
    expect(upgraded.reportFormat).toBe('fixed')
    expect(upgraded.analysisStage).toBe('t1-confirmed')
    expect(upgraded.analysisStatus).toBe('succeeded')
    expect(upgraded.dataCoverage).toMatchObject({
      closeCoveredCount: 3,
      closeExpectedCount: 3,
      chipsCoveredCount: 3,
      chipsExpectedCount: 3,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('skips saving when today close file contains zero held stocks, then succeeds once close arrives', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, HOLDINGS)
    await writeClosePrices(
      '2026-12-23',
      buildClosePayload('2026-12-23', {
        1101: { close: 35, previousClose: 34.5 },
      })
    )
    const emptyClose = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:35:00+08:00'),
      history: [],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(emptyClose).toMatchObject({
      portfolioId: 'me',
      status: 'skipped',
      reason: 'no_price_data',
      expectedDataDate: '2026-12-23',
      closeCoveredCount: 0,
      closeExpectedCount: 3,
    })
    expect(await readRecentAnalysisHistory()).toEqual([])

    // Partial close (1/3) saves as t0-preliminary, never t1-confirmed
    await writeClosePrices(
      '2026-12-23',
      buildClosePayload('2026-12-23', {
        2330: { close: 1020, previousClose: 1000 },
      })
    )
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:30:00Z',
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
    const partialClose = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:36:00+08:00'),
      history: [],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(partialClose).toMatchObject({ status: 'generated', analysisStatus: 'partial' })
    const [partialReport] = await readRecentAnalysisHistory()
    expect(partialReport.analysisStage).toBe('t0-preliminary')
    expect(partialReport.dataCoverage).toMatchObject({
      closeCoveredCount: 1,
      closeExpectedCount: 3,
      chipsCoveredCount: 3,
      chipsExpectedCount: 3,
    })
  })

  it('never reads daily-snapshot in fixed mode and records holdingsSource directly from the data loader', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const loadLatestSnapshot = vi.fn(async () => {
      throw new Error('daily-snapshot must not be called in fixed mode')
    })

    const summary = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(summary.generated).toBe(1)
    expect(loadLatestSnapshot).not.toHaveBeenCalled()

    const [report] = await readRecentAnalysisHistory()
    expect(report).not.toHaveProperty('snapshotAvailable')
    expect(report.holdingsSource).toBe('local-holdings')
    const missingBlock = report.fixedMarketNote.blocks.find((b) => b.id === 'missing')
    expect(missingBlock.items.join('\n')).not.toContain('持倉快照')
  })

  it('refuses to save a walked-back prior day close price as today', async () => {
    // Only 2026-12-22 exists, today is 2026-12-23
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, HOLDINGS)
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1000, previousClose: 990 },
      })
    )

    const result = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:35:00+08:00'),
      history: [],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(result).toMatchObject({
      portfolioId: 'me',
      status: 'skipped',
      reason: 'close_price_not_today',
      expectedDataDate: '2026-12-23',
      lastCloseDate: '2026-12-22',
    })
    expect(await readRecentAnalysisHistory()).toEqual([])
  })

  it('is deterministic on same-day rerun and refuses to overwrite a better existing report', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    vi.stubEnv('CRON_SECRET', 'fixed-closing-test-secret')
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'local-only-marker-token')
    vi.useFakeTimers({ toFake: ['Date'] })

    const invokeHandler = async () => {
      const req = {
        method: 'POST',
        headers: {
          authorization: 'Bearer fixed-closing-test-secret',
          host: '127.0.0.1:3002',
        },
        body: {},
        query: {},
      }
      const res = {
        statusCode: 0,
        body: null,
        headers: {},
        setHeader(key, value) {
          this.headers[key] = value
        },
        status(code) {
          this.statusCode = code
          return this
        },
        json(payload) {
          this.body = payload
          return this
        },
        end() {
          return this
        },
      }
      await generateDailyAnalysisHandler(req, res)
      return res
    }

    try {
      vi.setSystemTime(new Date('2026-12-23T22:35:00+08:00'))
      const firstRes = await invokeHandler()
      expect(firstRes.statusCode).toBe(200)
      expect(firstRes.body.generated).toBe(1)

      const firstHistory = await readRecentAnalysisHistory()
      vi.setSystemTime(new Date('2026-12-23T22:40:00+08:00'))
      const rerunRes = await invokeHandler()
      expect(rerunRes.statusCode).toBe(200)
      expect(rerunRes.body.results[0]).toMatchObject({
        status: 'skipped',
        reason: 'already_generated',
        reportId: firstHistory[0].id,
      })
    } finally {
      vi.useRealTimers()
    }

    // A legacy AI report on the same day must not be overwritten by a fixed rerun.
    const aiReport = {
      id: Date.parse('2026-12-23T22:45:00+08:00'),
      date: '2026/12/23',
      marketDate: '2026-12-23',
      time: '22:45',
      aiInsight: '完整舊版 AI 收盤分析',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
      aiError: null,
    }
    await saveAnalysisHistoryReport(aiReport)
    const afterAi = await readRecentAnalysisHistory()
    const guardResult = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:50:00+08:00'),
      history: afterAi,
      logger,
    })
    expect(guardResult).toMatchObject({
      status: 'skipped',
      reason: 'existing_report_better',
    })
  })

  it.each([
    ['2026-12-25', 'market_holiday'],
    ['2027-01-01', 'market_holiday'],
    ['2026-12-26', 'weekend'],
    ['2026-10-23', 'market_holiday'],
  ])('skips closed market date %s (%s)', async (date, expectedReason) => {
    const summary = await generateDailyAnalyses({
      now: new Date(`${date}T22:35:00+08:00`),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(summary.processed).toBe(0)
    expect(summary.skipped).toBe(1)
    expect(summary.results[0].reason).toMatch(
      expectedReason === 'market_holiday' ? /market_holiday|market_closed_day/ : /weekend/
    )
  })

  it('never mutates pending events or prediction correctness in events store', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const eventsBefore = [
      {
        id: 'evt-1',
        date: '2026-12-24',
        title: '台積電法說',
        status: 'pending',
        pred: 'up',
        correct: null,
      },
      {
        id: 'evt-2',
        date: '2026-12-20',
        title: '鴻海營收',
        status: 'past',
        pred: 'up',
        correct: true,
      },
    ]
    await writeBrainObject(LEGACY_EVENTS_KEY, eventsBefore)

    await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    const eventsAfter = await readBrainObjectWithMeta(LEGACY_EVENTS_KEY)
    expect(eventsAfter.payload).toEqual(eventsBefore)
  })

  it('discloses late chips using the shared PD-60 wording when today chips have not arrived', async () => {
    await seedFullDay('2026-12-23', '2026-12-22', { includeTodayChips: false })

    const summary = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(summary.generated).toBe(1)

    const [report] = await readRecentAnalysisHistory()
    expect(report.analysisStage).toBe('t0-preliminary')
    const missingBlock = report.fixedMarketNote.blocks.find((b) => b.id === 'missing')
    expect(missingBlock.items.join('\n')).toContain('缺少 12/23 籌碼資料，改用 12/22 籌碼')
  })

  it('persists honest event-source failure copy on 22:35 generation and 22:55 confirmation', async () => {
    const expectedCoverage = {
      failedSources: ['主計總處', '央行外匯存底', '證交所除權息', '財政部'],
      officialMissing: false,
      conferencesChecked: false,
    }
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    // 1. 22:35 generate-daily-analysis with failed event sources -> preliminary closing report
    await seedFullDay('2026-12-23', '2026-12-22', { includeTodayChips: false })
    await writeDailyEventsSnapshot(makeDailyEventsSourcesFailedFixture('2026-12-23'))

    const gen = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger,
    })
    expect(gen.generated).toBe(1)

    const [prelim] = await readRecentAnalysisHistory()
    expect(prelim.analysisStage).toBe('t0-preliminary')
    expect(prelim.dataCoverage.eventsCoverage).toEqual(expectedCoverage)
    expect(prelim.plainText).toContain('事件有來源沒抓到')
    expect(prelim.plainText).not.toContain('天沒有事件')

    // 2. 22:55 confirm-daily-report after today chips arrive -> confirmed closing report preserves copy
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:50:00Z',
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
    const confirmed = await confirmDailyReports({
      now: new Date('2026-12-23T22:55:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger,
    })
    expect(confirmed.results[0]).toMatchObject({ status: 'upgraded', reason: 'confirmed' })

    const [upgraded] = await readRecentAnalysisHistory()
    expect(upgraded.analysisStage).toBe('t1-confirmed')
    expect(upgraded.dataCoverage.eventsCoverage).toEqual(expectedCoverage)
    expect(upgraded.plainText).toContain('事件有來源沒抓到')
    expect(upgraded.plainText).not.toContain('天沒有事件')
  })

  it.each(['{bad', 'null'])(
    'throws corrupt error with SNAPSHOT_READ_ERROR and does not fall back to older backup when owner holdings.json is %s',
    async (raw) => {
      await seedFullDay('2026-12-23', '2026-12-22')
      await writeBrainObject('holdings-backup/2026-12/2026-12-22-120000-me.json', {
        version: 1,
        type: 'holdings-prewrite-backup',
        portfolioId: 'me',
        createdAt: '2026-12-22T04:00:00.000Z',
        previousHoldings: HOLDINGS,
      })
      fs.writeFileSync(path.join(dataDir, 'holdings.json'), raw, 'utf8')
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

      const error = await generateDailyAnalyses({
        now: new Date('2026-12-23T22:35:00+08:00'),
        token: '',
        loadActivePortfolioIdsFn: async () => ['me'],
        logger,
      }).catch((e) => e)

      expect(error).toBeInstanceOf(Error)
      expect(error.code).toBe('LOCAL_CORRUPT')
      if (raw === 'null') expect(error.cause?.code).toBe('STORED_NULL_PAYLOAD')
      const logCall = logger.error.mock.calls.find(
        (call) => call[1]?.errorCode === 'SNAPSHOT_READ_ERROR'
      )
      expect(logCall?.[1]).toMatchObject({
        portfolioId: 'me',
        errorCode: 'SNAPSHOT_READ_ERROR',
        failedDate: '2026-12-23',
        cause: error,
      })
      expect(await readRecentAnalysisHistory()).toEqual([])
    }
  )

  it('keeps generating owner closing report when a non-owner portfolio holdings read fails with corruption', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const nonOwnerError = createRemoteCorruptError(
      'local',
      'portfolios/family/holdings/latest.json',
      new SyntaxError('Unexpected end of JSON input'),
      'fixed-market-note-data'
    )

    const summary = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['family', 'me'],
      generateFixedPortfolio: async (portfolioId, opts) => {
        if (portfolioId === 'family') throw nonOwnerError
        return generateFixedDailyAnalysisForPortfolio(portfolioId, opts)
      },
      logger,
    })

    expect(summary.processed).toBe(2)
    expect(summary.failed).toBe(1)
    expect(summary.generated).toBe(1)
    expect(summary.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          portfolioId: 'family',
          status: 'failed',
          reason: 'holdings_unreadable',
        }),
        expect.objectContaining({
          portfolioId: 'me',
          status: 'generated',
          reportFormat: 'fixed',
          dataDate: '2026-12-23',
        }),
      ])
    )
    const logCall = logger.error.mock.calls.find(
      (call) => call[1]?.portfolioId === 'family' && call[1]?.errorCode === 'SNAPSHOT_READ_ERROR'
    )
    expect(logCall?.[1]).toMatchObject({
      portfolioId: 'family',
      errorCode: 'SNAPSHOT_READ_ERROR',
      cause: nonOwnerError,
    })
    const history = await readRecentAnalysisHistory()
    expect(history).toHaveLength(1)
    expect(history[0].marketDate).toBe('2026-12-23')
  })
})
