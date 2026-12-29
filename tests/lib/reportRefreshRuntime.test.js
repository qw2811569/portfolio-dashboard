import { normalizeReportRefreshMeta } from '../../src/lib/reportUtils.js'
import React, { useState } from 'react'
import { renderHook, act } from '@testing-library/react'
import { useReportRefreshWorkflow } from '../../src/hooks/useReportRefreshWorkflow.js'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { useAppRuntimeState } from '../../src/hooks/useAppRuntimeState.js'
import { savePortfolioData } from '../../src/lib/portfolioUtils.js'
// @vitest-environment jsdom
afterEach(() => vi.useRealTimers())
import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  buildAnalystTargetUpserts,
  buildReportRefreshCandidates,
  buildResearchExtractRequest,
  extractStructuredResearchRefreshPlan,
  getResearchReportText,
  mergeAnalystReportBatchStore,
  mergeReportRefreshMetaStore,
  selectReportRefreshTargets,
} from '../../src/lib/reportRefreshRuntime.js'

describe('lib/reportRefreshRuntime', () => {
  it('preserves prior stock target receipts across later merges and reload normalization', () => {
    const receipt = {
      status: 'conflict',
      transactionId: 'synthetic-tx',
      committedCount: 0,
      persistedCount: 0,
      persistenceStatus: 'saved',
      conflictPersistenceStatus: 'saved',
    }
    const first = mergeReportRefreshMetaStore(
      {},
      { code: 'SYNTH', todayRefreshKey: '2026-10-11', targetResult: receipt }
    )
    const second = mergeReportRefreshMetaStore(first, {
      code: 'OTHER',
      todayRefreshKey: '2026-10-11',
    })
    const reloaded = normalizeReportRefreshMeta(JSON.parse(JSON.stringify(second)))
    expect(reloaded.SYNTH.targetResult).toEqual(receipt)
    expect(reloaded.OTHER.targetResult).toBeUndefined()
  })

  it('extracts structured research refresh plans and research request payloads', () => {
    const plan = extractStructuredResearchRefreshPlan({
      code: '2330',
      fundamentals: { eps: 38.5 },
      targets: {
        reports: [{ firm: '外資A', target: 1180, date: '2026/03/28' }],
      },
    })
    const request = buildResearchExtractRequest({
      report: {
        name: '台積電',
        date: '2026/03/28',
        rounds: [
          { title: '產業', content: 'AI 需求持續強勁' },
          { title: '結論', content: '維持偏多' },
        ],
      },
      targetStock: { code: '2330', name: '台積電', price: 952, cost: 900, qty: 1000 },
      dossier: { code: '2330', thesis: { summary: 'AI 伺服器' } },
      todayLabel: '2026/03/28',
    })

    expect(plan).toEqual({
      code: '2330',
      fundamentals: { eps: 38.5 },
      reports: [{ firm: '外資A', target: 1180, date: '2026/03/28' }],
    })
    expect(
      getResearchReportText({
        rounds: [
          { title: '產業', content: 'AI 需求持續強勁' },
          { title: '結論', content: '維持偏多' },
        ],
      })
    ).toContain('## Round 1 產業')
    expect(request.report.text).toContain('## Round 1 產業')
    expect(request).toMatchObject({
      report: expect.objectContaining({ code: '2330', date: '2026/03/28' }),
      stock: expect.objectContaining({ code: '2330', qty: 1000 }),
      dossier: expect.objectContaining({ code: '2330' }),
    })
  })

  it('merges analyst report batches and derives target upserts', () => {
    const merged = mergeAnalystReportBatchStore(
      {
        2330: {
          items: [
            {
              id: 'old',
              title: '舊報告',
              publishedAt: '2026/03/20',
              hash: 'old',
            },
          ],
        },
      },
      '2330',
      {
        fetchedAt: '2026-03-28T00:00:00.000Z',
        items: [
          {
            id: 'new',
            title: '新報告',
            publishedAt: '2026/03/28',
            firm: '外資B',
            target: 1250,
            source: '公開來源',
            hash: 'new',
          },
        ],
      }
    )

    expect(merged.incomingItems).toHaveLength(1)
    expect(merged.nextStore['2330']).toEqual(
      expect.objectContaining({
        latestPublishedAt: '2026/03/28',
        latestTargetAt: '2026/03/28',
        lastCheckedAt: '2026-03-28T00:00:00.000Z',
      })
    )
    expect(merged.nextStore['2330'].items.map((item) => item.id)).toEqual(['new', 'old'])
    expect(
      buildAnalystTargetUpserts('2330', merged.incomingItems, { todayLabel: '2026/03/28' })
    ).toMatchObject([
      { code: '2330', firm: '外資B', target: 1250, date: null, publishedAt: '2026/03/28' },
    ])
  })

  it('updates report refresh meta for success and failure branches', () => {
    const success = mergeReportRefreshMetaStore(
      {},
      {
        code: '2330',
        todayRefreshKey: '2026/03/28',
        fetchedAt: '2026-03-28T00:00:00.000Z',
        changed: true,
        items: [{ id: 'new', hash: 'new' }],
        newCount: 1,
      }
    )
    const failed = mergeReportRefreshMetaStore(success, {
      code: '2454',
      todayRefreshKey: '2026/03/28',
      fetchedAt: '2026-03-28T01:00:00.000Z',
      errorMessage: '刷新失敗',
    })

    expect(success.__daily).toEqual(
      expect.objectContaining({
        date: '2026/03/28',
        processedCodes: ['2330'],
        runCount: 1,
      })
    )
    expect(success['2330']).toEqual(
      expect.objectContaining({
        lastStatus: 'updated',
        lastHashes: ['new'],
      })
    )
    // SWEEP-24 (#58): a FAILED refresh must NOT be added to processedCodes (nor stamped checkedDate=today)
    // — it stays eligible for retry. Only the successful 2330 is processed; the failed 2454 is not.
    expect(failed.__daily.processedCodes).toEqual(['2330'])
    expect(failed['2454']).toEqual(
      expect.objectContaining({
        lastStatus: 'failed',
        lastMessage: '刷新失敗',
        checkedDate: null, // not stamped today → checkedToday stays false → retryable
      })
    )
  })

  it('SWEEP-24 (#58): a FAILED code stays eligible for the next refresh (not suppressed as processed/checked)', () => {
    // A refresh failed for 2330 (e.g. corrupt 2xx body → fetchJsonWithTimeout re-throws → catch merges
    // with errorMessage). It must NOT be marked processed/checked-today, so the selector still picks it.
    const meta = mergeReportRefreshMetaStore(
      {},
      {
        code: '2330',
        todayRefreshKey: '2026/03/28',
        fetchedAt: '2026-03-28T00:00:00.000Z',
        errorMessage: '刷新失敗',
      }
    )
    expect(meta.__daily.processedCodes).toEqual([]) // failed → not processed
    // buildReportRefreshCandidates would derive checkedToday from checkedDate===today → false here.
    const targets = selectReportRefreshTargets({
      candidates: [{ holding: { code: '2330' }, checkedToday: false }],
      dailyMeta: meta.__daily,
      todayRefreshKey: '2026/03/28',
      limit: 5,
    })
    expect(targets.map((item) => item.holding.code)).toEqual(['2330']) // still eligible for retry
  })

  it('SWEEP-16 (#24): resets the daily accumulator on day rollover (prior codes do not suppress the new day)', () => {
    const day1 = mergeReportRefreshMetaStore(
      {},
      { code: '2330', todayRefreshKey: '2026/03/28', fetchedAt: '2026-03-28T00:00:00.000Z' }
    )
    expect(day1.__daily).toEqual(
      expect.objectContaining({ date: '2026/03/28', processedCodes: ['2330'], runCount: 1 })
    )
    // Next day: a DIFFERENT code on a NEW todayRefreshKey. Yesterday's 2330 must NOT carry over, and
    // runCount must reset — otherwise 2330 looks "already processed today" and its refresh is suppressed.
    const day2 = mergeReportRefreshMetaStore(day1, {
      code: '2454',
      todayRefreshKey: '2026/03/29',
      fetchedAt: '2026-03-29T00:00:00.000Z',
    })
    expect(day2.__daily).toEqual(
      expect.objectContaining({ date: '2026/03/29', processedCodes: ['2454'], runCount: 1 })
    )
    expect(day2.__daily.processedCodes).not.toContain('2330')
  })

  it('SWEEP-16 R2 (#24): selectReportRefreshTargets ignores a STALE (prior-day) processedCodes accumulator', () => {
    const candidates = [
      { holding: { code: '2330' }, checkedToday: false },
      { holding: { code: '2454' }, checkedToday: false },
    ]
    // The stored daily accumulator is from YESTERDAY (date mismatch) and lists both codes as processed.
    const staleDailyMeta = { date: '2026/03/28', processedCodes: ['2330', '2454'] }
    // This runs at refresh entry, BEFORE mergeReportRefreshMetaStore resets the store. Yesterday's codes
    // must NOT be suppressed on today's first refresh.
    const targets = selectReportRefreshTargets({
      candidates,
      dailyMeta: staleDailyMeta,
      todayRefreshKey: '2026/03/29',
      limit: 5,
    })
    expect(targets.map((item) => item.holding.code)).toEqual(['2330', '2454'])
  })

  it('SWEEP-16 R2 (#24): selectReportRefreshTargets honors a CURRENT-day accumulator + force + checkedToday + limit', () => {
    const candidates = [
      { holding: { code: '2330' }, checkedToday: false },
      { holding: { code: '2454' }, checkedToday: true }, // already checked today → suppressed
      { holding: { code: '2317' }, checkedToday: false },
    ]
    const currentDailyMeta = { date: '2026/03/29', processedCodes: ['2317'] } // 2317 already processed today
    // Current-day accumulator: 2317 suppressed by processedCodes, 2454 by checkedToday → only 2330 left.
    expect(
      selectReportRefreshTargets({
        candidates,
        dailyMeta: currentDailyMeta,
        todayRefreshKey: '2026/03/29',
        limit: 5,
      }).map((item) => item.holding.code)
    ).toEqual(['2330'])
    // force bypasses every gate (and respects limit).
    expect(
      selectReportRefreshTargets({
        candidates,
        dailyMeta: currentDailyMeta,
        todayRefreshKey: '2026/03/29',
        force: true,
        limit: 2,
      }).map((item) => item.holding.code)
    ).toEqual(['2330', '2454'])
    // No day key → fall back to the raw accumulator (legacy behaviour): 2317 stays suppressed.
    expect(
      selectReportRefreshTargets({
        candidates,
        dailyMeta: currentDailyMeta,
        todayRefreshKey: '',
        limit: 5,
      }).map((item) => item.holding.code)
    ).toEqual(['2330'])
  })

  it('prioritizes report refresh candidates by dossier freshness, events and size', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
    const candidates = buildReportRefreshCandidates({
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, price: 950 },
        { code: '2454', name: '聯發科', qty: 100, price: 1200 },
        { code: '2303', name: '聯電', qty: 1000, price: 50 },
      ],
      dossierByCode: new Map([
        ['2330', { code: '2330', freshness: { targets: 'missing', analyst: 'missing' } }],
        [
          '2454',
          {
            code: '2454',
            targets: [
              {
                firm: '測試來源',
                target: 120,
                date: '2026-07-01',
                sourceUrl: 'https://reports.example/original',
                provenance: {
                  evidenceKind: 'owner-attested',
                  ingestionChannel: 'owner-form',
                  attestedBy: 'owner',
                  attestationId: 'fixture',
                  binding: {
                    code: '2454',
                    firm: '測試來源',
                    target: 120,
                    reportDate: '2026-07-01',
                    source: 'https://reports.example/original',
                  },
                },
              },
            ],
            freshness: { targets: 'stale', analyst: 'fresh' },
          },
        ],
        [
          '2303',
          {
            code: '2303',
            targets: [
              {
                firm: '測試來源',
                target: 120,
                date: '2026-10-08',
                sourceUrl: 'https://reports.example/original',
                provenance: {
                  evidenceKind: 'owner-attested',
                  ingestionChannel: 'owner-form',
                  attestedBy: 'owner',
                  attestationId: 'fixture',
                  binding: {
                    code: '2303',
                    firm: '測試來源',
                    target: 120,
                    reportDate: '2026-10-08',
                    source: 'https://reports.example/original',
                  },
                },
              },
            ],
            freshness: { targets: 'fresh', analyst: 'fresh' },
          },
        ],
      ]),
      reportRefreshMeta: {
        2454: { checkedDate: '2026-04-01' },
      },
      newsEvents: [
        { id: 'e1', title: '法說會', stocks: ['台積電 2330'], status: 'tracking' },
        { id: 'e2', title: '已結案', stocks: ['聯發科 2454'], status: 'closed' },
      ],
      todayRefreshKey: '2026-04-01',
      getEventStockCodes: (event) =>
        Array.isArray(event?.stocks)
          ? event.stocks.map((item) => String(item).trim().split(/\s+/).at(-1))
          : [],
      isClosedEvent: (event) => event.status === 'closed',
      getHoldingMarketValue: (holding) => Number(holding.qty || 0) * Number(holding.price || 0),
    })

    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      holding: expect.objectContaining({ code: '2330' }),
      score: 11,
      checkedToday: false,
    })
    expect(candidates[1]).toMatchObject({
      holding: expect.objectContaining({ code: '2454' }),
      score: 3,
      checkedToday: true,
    })
  })

  it('treats owner-attested target at 90d as aging (excluded) and 91d as stale (score 3)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
    const makeReport = (code, date) => ({
      firm: '測試來源',
      target: 120,
      date,
      sourceUrl: `https://reports.example/${code}`,
      provenance: {
        evidenceKind: 'owner-attested',
        ingestionChannel: 'owner-form',
        attestedBy: 'owner',
        attestationId: `fixture-${code}`,
        binding: {
          code,
          firm: '測試來源',
          target: 120,
          reportDate: date,
          source: `https://reports.example/${code}`,
        },
      },
    })
    const candidates = buildReportRefreshCandidates({
      holdings: [
        { code: '2454', name: '聯發科', qty: 100, price: 1200 },
        { code: '2303', name: '聯電', qty: 1000, price: 50 },
      ],
      dossierByCode: new Map([
        [
          '2454',
          {
            code: '2454',
            targets: [makeReport('2454', '2026-07-11')], // exact 90 calendar days before 2026-10-09
            freshness: { analyst: 'fresh' },
          },
        ],
        [
          '2303',
          {
            code: '2303',
            targets: [makeReport('2303', '2026-07-10')], // exact 91 calendar days before 2026-10-09
            freshness: { analyst: 'fresh' },
          },
        ],
      ]),
      newsEvents: [],
      todayRefreshKey: '2026-10-09',
      getEventStockCodes: () => [],
      isClosedEvent: () => false,
      getHoldingMarketValue: (holding) => Number(holding.qty || 0) * Number(holding.price || 0),
    })

    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      holding: expect.objectContaining({ code: '2303' }),
      targetStatus: 'stale',
      score: 3,
    })
  })
})

describe('refresh real workflow receipts and deferred updater', () => {
  it('commits news separately and reports target conflict without overwriting or false saved toast', async () => {
    const data = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
      clear: () => data.clear(),
      key: (i) => [...data.keys()][i] ?? null,
      get length() {
        return data.size
      },
    })
    const flashSaved = vi.fn()
    // No current automatic source proves its day; this keeps the receipt path covered for one
    // that does. Unproven days are covered in targetReportDayEvidence.test.js.
    const proven = (target) => ({
      code: 'SYNTH',
      firm: 'Firm A',
      target,
      date: '2026-10-09',
      sourceUrl: 'https://example.test/original',
      provenance: {
        evidenceKind: 'original-source-matched',
        binding: {
          code: 'SYNTH',
          firm: 'Firm A',
          target,
          reportDate: '2026-10-09',
          source: 'https://example.test/original',
        },
      },
    })
    const report = proven(120)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          fetchedAt: '2026-10-11T00:00:00Z',
          newCount: 1,
          items: [
            {
              ...proven(140),
              id: 'news',
              title: 'Synthetic news',
              url: 'https://example.test/new',
              publishedAt: '2026-10-11',
            },
          ],
        }),
      }))
    )
    const { result } = renderHook(() => {
      const state = useAppRuntimeState()
      const [news, setNews] = useState({})
      const [meta, setMeta] = useState({})
      const persistence = usePortfolioPersistence({
        activePortfolioId: 'pr2-refresh',
        canPersistPortfolioData: true,
        canUseCloud: false,
        cloudSaveTimersRef: { current: {} },
        cloudSyncStateRef: { current: {} },
        readSyncAt: () => 0,
        writeSyncAt: () => {},
        savePortfolioData,
      })
      const actions = usePortfolioDossierActions({
        targetStore: state.refs.targetStore,
        activePortfolioId: 'pr2-refresh',
        persistTargetTransaction: persistence.persistTargetTransaction,
      })
      const workflow = useReportRefreshWorkflow({
        activePortfolioId: 'pr2-refresh',
        analystReports: news,
        reportRefreshMeta: meta,
        reportRefreshCandidates: [{ holding: { code: 'SYNTH', name: 'Synthetic' } }],
        upsertTargetReport: actions.upsertTargetReport,
        setAnalystReports: setNews,
        setReportRefreshMeta: setMeta,
        flashSaved,
        todayRefreshKey: '2026/10/11',
      })
      return { ...state, ...actions, ...workflow, news, meta }
    })
    act(() =>
      result.current.refs.targetStore.hydrate('pr2-refresh', { SYNTH: { reports: [report] } })
    )
    await act(async () => {
      expect(await result.current.refreshAnalystReports({ force: true })).toBe(true)
    })
    expect(result.current.news.SYNTH.items[0].id).toBe('news')
    expect(result.current.targets.SYNTH.reports.map((r) => r.target)).toEqual([120])
    expect(result.current.targets.SYNTH.targetConflicts).toHaveLength(1)
    expect(result.current.meta.SYNTH.targetResult).toMatchObject({
      status: 'conflict',
      committedCount: 0,
      persistedCount: 0,
      conflictPersistenceStatus: 'saved',
    })
    expect(flashSaved.mock.calls.at(-1)[0]).toContain('目標：SYNTH：同日報告數值衝突，待釐清')
    expect(flashSaved.mock.calls.at(-1)[0]).toContain('這次沒有寫入任何目標')
    expect(flashSaved.mock.calls.at(-1)[0]).not.toContain('其他券商')
    expect(flashSaved.mock.calls.at(-1)[0]).not.toContain('之後刷新')
    expect(flashSaved.mock.calls.at(-1)[0]).not.toContain('目標：已保存')
    vi.unstubAllGlobals()
  })
})
