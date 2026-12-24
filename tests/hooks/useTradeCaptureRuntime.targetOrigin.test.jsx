// @vitest-environment jsdom
import React from 'react'
import { render, screen, renderHook, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useTradeCaptureRuntime } from '../../src/hooks/useTradeCaptureRuntime.js'
import { normalizeTradeParseResult } from '../../src/lib/tradeParseUtils.js'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { createTargetReportStore } from '../../src/lib/targetReportMerge.js'
import {
  readTargetEligibility,
  summarizeTargetReadForPrompt,
} from '../../src/lib/targetEligibility.js'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})
describe('OCR natural confirmation boundary', () => {
  it('keeps broker observation, trade audit and holdings writes without personal scalar writes', async () => {
    const updateTargetPrice = vi.fn(),
      upsertTargetReport = vi.fn(),
      setHoldings = vi.fn(),
      setTradeLog = vi.fn()
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() =>
      useTradeCaptureRuntime({
        portfolioId: 'me',
        holdings: [{ code: 'SYNTH', qty: 1000, cost: 80, price: 100, targetPrice: 120 }],
        updateTargetPrice,
        upsertTargetReport,
        setHoldings,
        setTradeLog,
      })
    )
    act(() => result.current.acknowledgeTradeDisclaimer())
    const observation = { code: 'SYNTH', firm: 'OCR reference', target: 150, date: '' }
    act(() =>
      result.current.setParsed({
        trades: [
          { code: 'SYNTH', name: '合成資料', action: '買進', qty: 1000, price: 100, kind: 'trade' },
        ],
        targetPriceUpdates: [observation],
      })
    )
    act(() => result.current.skipMemo())
    await act(async () => result.current.confirmTradePreview())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(setHoldings).toHaveBeenCalledTimes(1)
    expect(setTradeLog).toHaveBeenCalledTimes(1)
    expect(upsertTargetReport).toHaveBeenCalledWith([observation])
    expect(updateTargetPrice).not.toHaveBeenCalled()
    expect(result.current.uploadCount).toBe(0)
    const audit = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(audit.after.targetPriceUpdates).toEqual([observation])
  })
})

const reference = (patch = {}) => ({
  code: 'SYNTH',
  firm: 'Firm A',
  target: 150,
  date: null,
  sourceUrl: 'https://reports.example/ocr',
  sourceDocumentId: 'fixture-shot-1',
  documentHash: 'fixture-image-hash',
  observationId: 'fixture-row-1',
  ...patch,
})
const parsedShot = (rows) =>
  normalizeTradeParseResult(
    {
      trades: [{ code: 'SYNTH', name: '合成資料', action: '買進', qty: 1, price: 100 }],
      targetPriceUpdates: rows,
    },
    '2026/10/12'
  )
function setupCapture(initial = {}, persistenceStatus = 'saved') {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-12T04:00:00Z'))
  vi.stubGlobal('localStorage', window.sessionStorage)
  localStorage.clear()
  const store = createTargetReportStore(initial, 'me')
  const flashSaved = vi.fn()
  const persist = vi.fn(async (r) => {
    localStorage.setItem('fixture-targets', JSON.stringify(store.getState()))
    return {
      ...r,
      persistenceStatus,
      persistedCount: persistenceStatus === 'saved' ? r.committedCount : 0,
    }
  })
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
  vi.stubGlobal('fetch', fetchMock)
  const hook = renderHook(() => {
    const actions = usePortfolioDossierActions({
      targetStore: store,
      activePortfolioId: 'me',
      persistTargetTransaction: persist,
      flashSaved,
    })
    return useTradeCaptureRuntime({ portfolioId: 'me', ...actions, flashSaved })
  })
  act(() => hook.result.current.acknowledgeTradeDisclaimer())
  return { ...hook, store, flashSaved, persist, fetchMock }
}
async function confirm(capture, rows) {
  act(() => capture.result.current.setParsed(parsedShot(rows)))
  act(() => capture.result.current.skipMemo())
  await act(async () => capture.result.current.confirmTradePreview())
}
function dossier(store) {
  const entry = store.getState().SYNTH
  return {
    code: 'SYNTH',
    targets: entry.reports || [],
    targetConflicts: entry.targetConflicts || [],
  }
}

describe('PR3b parser -> confirmation -> real action/store -> eligibility', () => {
  it.each([undefined, '2026-02-30', '2026/10/09'])(
    'saves OCR references without granting consensus or distance (%s)',
    async (date) => {
      const capture = setupCapture()
      await confirm(capture, [reference({ date })])
      const saved = JSON.parse(localStorage.getItem('fixture-targets')).SYNTH.reports[0]
      expect(saved).toMatchObject({
        date: date === '2026/10/09' ? '2026-10-09' : null,
        sourceDocumentId: 'fixture-shot-1',
        sourceUrl: 'https://reports.example/ocr',
        documentHash: 'fixture-image-hash',
        provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
      })
      render(
        <TargetReferenceRows
          dossier={dossier(capture.store)}
          holding={{ code: 'SYNTH', price: 100, asOf: '2026-10-12' }}
        />
      )
      expect(screen.getByTestId('holding-target-date-status')).toHaveTextContent(
        '報告日期不明，已留作參考'
      )
      expect(screen.getByTestId('holding-target-source')).toHaveTextContent(
        'https://reports.example/ocr'
      )
      expect(screen.queryByTestId('holding-target-distance')).toBeNull()
      expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent(
        '目前無可核對的券商共識'
      )
      const read = readTargetEligibility(dossier(capture.store), { today: '2026-10-12' })
      expect(read.targetPresence).toBe('reference-only')
      expect(read.contributions).toEqual([])
      expect(read.rows[0].eligible).toBe(false)
      expect(
        computeTargetConsensus({
          ...dossier(capture.store),
          today: '2026-10-12',
          currentPrice: 100,
          currentPriceAsOf: '2026-10-12',
        })
      ).toBeNull()
      expect(
        summarizeTargetReadForPrompt(dossier(capture.store), { today: '2026-10-12' })
      ).toContain('報告日期不明，僅供參考，不可計算距離')
      expect(capture.flashSaved).toHaveBeenLastCalledWith(
        date === '2026/10/09'
          ? '已保存為參考，未納入券商資料'
          : '已保存為參考，報告日期或來源尚未核對',
        2200
      )
    }
  )
  it.each([false, true])(
    'preserves dated owner evidence and an unknown of the same firm (unknown first=%s)',
    async (unknownFirst) => {
      const owner = {
        code: 'SYNTH',
        firm: 'Firm A',
        target: 120,
        date: '2026-10-09',
        sourceUrl: 'https://reports.example/owner',
        provenance: {
          evidenceKind: 'owner-attested',
          ingestionChannel: 'owner-form',
          attestedBy: 'owner',
          attestationId: 'fixture-owner',
          binding: {
            code: 'SYNTH',
            firm: 'Firm A',
            target: 120,
            reportDate: '2026-10-09',
            source: 'https://reports.example/owner',
          },
        },
      }
      const capture = setupCapture(unknownFirst ? {} : { SYNTH: { reports: [owner] } })
      await confirm(capture, [reference()])
      if (unknownFirst) expect(capture.store.commitBatch([owner]).status).toBe('saved')
      expect(capture.store.getState().SYNTH.reports).toHaveLength(2)
      expect(capture.store.getState().SYNTH.reports.find((r) => r.date === '2026-10-09')).toEqual(
        owner
      )
      expect(capture.store.getState().SYNTH.reports.find((r) => r.date === null)).toMatchObject({
        target: 150,
        provenance: { ingestionChannel: 'ocr' },
      })
      expect(
        computeTargetConsensus({
          ...dossier(capture.store),
          today: '2026-10-12',
          currentPrice: 100,
          currentPriceAsOf: '2026-10-12',
        })
      ).toMatchObject({ avgTarget: 120, coverageCount: 1, upside: 20 })
    }
  )
  it('replays an identifiable existing unknown without duplicating or dating it', async () => {
    const capture = setupCapture()
    await confirm(capture, [reference()])
    await confirm(capture, [reference()])
    expect(capture.store.getState().SYNTH.reports).toHaveLength(1)
    expect(capture.store.getState().SYNTH.reports[0].date).toBeNull()
    expect(capture.flashSaved).toHaveBeenLastCalledWith('資料相同，未新增', 2200)
  })
  it('retains separate unknown observations when the original document cannot identify a replay', async () => {
    const capture = setupCapture()
    const unknown = reference({
      sourceDocumentId: undefined,
      documentHash: undefined,
      observationId: undefined,
    })
    await confirm(capture, [unknown])
    await confirm(capture, [unknown])
    expect(capture.store.getState().SYNTH.reports).toHaveLength(2)
    expect(capture.store.getState().SYNTH.reports.map((r) => r.date)).toEqual([null, null])
  })
  it.each([false, true])(
    'keeps same-day OCR values as references: the prompt does not say whose day it read (reverse=%s)',
    async (reverse) => {
      const capture = setupCapture()
      const rows = [
        reference({ target: 150, date: '2026-10-09' }),
        reference({ target: 170, date: '2026/10/09', observationId: 'fixture-row-2' }),
        reference({ code: 'OTHER', firm: 'Firm B' }),
      ]
      await confirm(capture, reverse ? [...rows].reverse() : rows)
      expect(capture.persist).toHaveBeenCalledTimes(1)
      const saved = JSON.parse(localStorage.getItem('fixture-targets'))
      expect(saved.SYNTH.targetConflicts).toBeUndefined()
      expect(saved.SYNTH.reports.map((r) => [r.target, r.date]).sort(([a], [b]) => a - b)).toEqual([
        [150, '2026-10-09'],
        [170, '2026-10-09'],
      ])
      expect(saved.OTHER.reports).toHaveLength(1)
      expect(capture.flashSaved).toHaveBeenCalledWith(
        '✅ 已寫入 1 筆成交；目標價：已提交，保存待確認',
        3000
      )
      expect(
        computeTargetConsensus({
          ...dossier(capture.store),
          today: '2026-10-12',
          currentPrice: 100,
          currentPriceAsOf: '2026-10-12',
        })
      ).toBeNull()
    }
  )
  it('reports a rejected target batch next to the trade without calling it saved', async () => {
    const flashSaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
    )
    const attested = (target) => ({
      code: 'SYNTH',
      firm: 'Firm A',
      target,
      date: '2026-10-09',
      sourceUrl: `https://reports.example/${target}`,
      provenance: {
        evidenceKind: 'owner-attested',
        ingestionChannel: 'owner-form',
        attestedBy: 'owner',
        attestationId: 'fixture',
        binding: {
          code: 'SYNTH',
          firm: 'Firm A',
          target,
          reportDate: '2026-10-09',
          source: `https://reports.example/${target}`,
        },
      },
    })
    const rejected = createTargetReportStore({}).commitBatch([attested(150), attested(170)])
    expect(rejected.status).toBe('conflict')
    const hook = renderHook(() =>
      useTradeCaptureRuntime({
        portfolioId: 'me',
        upsertTargetReport: () => rejected,
        setHoldings: () => {},
        setTradeLog: () => {},
        flashSaved,
      })
    )
    act(() => hook.result.current.acknowledgeTradeDisclaimer())
    await confirm(hook, [reference()])
    expect(flashSaved).toHaveBeenCalledWith(
      '✅ 已寫入 1 筆成交；目標價：SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標',
      3000
    )
  })
  it('keeps a failed target persistence visible after a successful trade audit', async () => {
    const capture = setupCapture({}, 'failed')
    await confirm(capture, [reference()])
    expect(capture.flashSaved).toHaveBeenLastCalledWith('保存未完成，請重試', 2200)
  })
})
