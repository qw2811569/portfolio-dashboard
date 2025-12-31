import { describe, expect, it } from 'vitest'
import {
  applyCloseFetchCompletion,
  fetchWeeklyCloseRecord,
  initialWeeklyCloseFetchState,
} from '../../src/lib/weeklyCloseFetchState.js'
import {
  certifyClosePriceResponse,
  buildWeeklyExportViewModel,
} from '../../src/lib/weeklyExportViewModel.js'
import {
  renderWeeklyReportText,
  buildWeeklyPdfDataFromViewModel,
} from '../../src/lib/weeklyExportAdapters.js'

const start = Date.parse('2026-09-24T07:00:00.000Z') // 2026-09-24(Thu), Taipei afternoon
const day = '2026-09-24'
const prior = '2026-09-23' // 2026-09-23(Wed)
const good = (id, minutes = 0, asOf = day, prices = { 2330: { close: 100 } }) => ({
  kind: 'response',
  httpStatus: 200,
  fetchedAt: start + minutes * 60000,
  body: {
    status: 'resolved',
    serverToday: day,
    asOf,
    basis: 'shioaji-raw',
    prices,
    collectorErrorCount: 0,
    degraded: false,
    id,
  },
})
const failure = (minutes = 0) => ({ kind: 'transport-error', fetchedAt: start + minutes * 60000 })
const complete = (state, requestId, record) =>
  applyCloseFetchCompletion(state, { requestId, record })

function actualOutputs(state, at) {
  const model = buildWeeklyExportViewModel({
    holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 50, price: 999 }],
    closePrice: certifyClosePriceResponse({
      record: state.lastGood ?? state.lastAttempt ?? null,
      now: at,
    }),
    now: new Date(at),
  })
  const text = renderWeeklyReportText(model)
  const pdf = buildWeeklyPdfDataFromViewModel(model)
  const tree = JSON.stringify(pdf.content)
  return { model, text, blob: new Blob([text], { type: 'text/markdown' }), tree }
}

describe('weekly close fetch completion, R29 D-9', () => {
  it.each([
    [502, 'http-status'],
    [200, 'endpoint-status'],
  ])('keeps HTTP %i with a non-JSON body as a response (%s)', async (status, reason) => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      status,
      json: async () => {
        throw new SyntaxError('HTML')
      },
    })
    try {
      const record = await fetchWeeklyCloseRecord()
      expect(record).toMatchObject({ kind: 'response', httpStatus: status, body: null })
      expect(certifyClosePriceResponse({ record, now: record.fetchedAt }).reason).toBe(reason)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('classifies a rejected fetch as transport-error', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => {
      throw new Error('network')
    }
    try {
      const record = await fetchWeeklyCloseRecord()
      expect(record.kind).toBe('transport-error')
      expect(certifyClosePriceResponse({ record, now: record.fetchedAt }).reason).toBe(
        'transport-error'
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('1a: same day later completion wins lastGood while newer request keeps lastAttempt', () => {
    const b = good('B', 0)
    const a = good('A', 5)
    const state = complete(complete(initialWeeklyCloseFetchState(), 2, b), 1, a)
    expect(state.lastAttempt).toBe(b)
    expect(state.lastGood).toBe(a)
    expect(certifyClosePriceResponse({ record: b, now: start + 600001 }).reason).toBe('expired')
    expect(actualOutputs(state, start + 600001).model.closePrice.state).toBe('certified')
  })

  it('1b: later B completion owns both columns', () => {
    const a = good('A', 0)
    const b = good('B', 5)
    const state = complete(complete(initialWeeklyCloseFetchState(), 1, a), 2, b)
    expect(state.lastAttempt).toBe(b)
    expect(state.lastGood).toBe(b)
  })

  it('2 and 3: failed newer request cannot clear a late or prior success', () => {
    const b = failure(0)
    const a = good('A', 1)
    const late = complete(complete(initialWeeklyCloseFetchState(), 2, b), 1, a)
    expect(late.lastAttempt).toBe(b)
    expect(late.lastGood).toBe(a)
    const priorSuccess = complete(complete(initialWeeklyCloseFetchState(), 1, a), 2, failure(2))
    expect(priorSuccess.lastAttempt.kind).toBe('transport-error')
    expect(priorSuccess.lastGood).toBe(a)
    expect(actualOutputs(priorSuccess, start + 3 * 60000).model.closePrice.state).toBe('certified')
    expect(actualOutputs(priorSuccess, start + 12 * 60000).model.closePrice.reason).toBe('expired')
    const variant = complete(
      complete(complete(initialWeeklyCloseFetchState(), 1, good('S', 0)), 3, b),
      2,
      a
    )
    expect(variant.lastAttempt).toBe(b)
    expect(variant.lastGood).toBe(a)
  })

  it('4 and 5: newer market day wins in both completion orders', () => {
    const t1 = good('T1', 0)
    const t0 = good('T0', 1, prior)
    for (const state of [
      complete(complete(initialWeeklyCloseFetchState(), 1, t1), 2, t0),
      complete(complete(initialWeeklyCloseFetchState(), 2, t0), 1, t1),
    ]) {
      expect(state.lastAttempt).toBe(t0)
      expect(state.lastGood).toBe(t1)
      expect(actualOutputs(state, start + 2 * 60000).text).toContain('截至 9/24')
    }
  })

  it('6: an expired best response does not fall back to an older saved candidate', () => {
    const state = complete(
      complete(initialWeeklyCloseFetchState(), 1, good('T1')),
      2,
      good('T0', 1, prior)
    )
    const { text, tree, model } = actualOutputs(state, start + 600001)
    expect(model.closePrice.reason).toBe('expired')
    expect(text).toContain('本次匯出不含當期估值數字')
    expect(tree).toContain('持股市值 無法計算')
    expect(text).not.toContain('現價100')
  })

  it('7: clock rewind replaces invalid existing with certified newer arrival; priced and 0/M', async () => {
    for (const prices of [{ 2330: { close: 100 } }, { 9999: { close: 321 } }]) {
      const a = good('A', 5)
      const b = good('B', 1, day, prices)
      const state = complete(complete(initialWeeklyCloseFetchState(), 1, a), 2, b)
      expect(state.lastAttempt).toBe(b)
      expect(state.lastGood).toBe(b)
      const { text, blob, tree } = actualOutputs(state, start + 2 * 60000)
      expect(text).toContain('截至 9/24')
      expect(await blob.text()).toBe(text)
      expect(tree).toContain('截至 9/24')
      if (prices[2330]) {
        expect(text).toContain('1/1 檔有收盤價')
        expect(tree).toContain('持股市值 200')
      } else {
        expect(text).toContain('0/1 檔有收盤價')
        expect(tree).toContain('持股市值 無法計算')
        expect(text).not.toContain('現價999')
      }
    }
  })

  it('8: valid T1 blocks T0; expired T1 unavailable until new certified T0 arrives', () => {
    for (const prices of [{ 2330: { close: 100 } }, { 9999: { close: 321 } }]) {
      const s = good('S', 0)
      const n = good('N', 11, prior, prices)
      const before = complete(initialWeeklyCloseFetchState(), 1, s)
      expect(complete(before, 2, good('early', 1, prior)).lastGood).toBe(s)
      expect(actualOutputs(before, start + 600001).model.closePrice.reason).toBe('expired')
      const after = complete(before, 2, n)
      expect(after.lastAttempt).toBe(n)
      expect(after.lastGood).toBe(n)
      const { text, tree } = actualOutputs(after, start + 12 * 60000)
      expect(text).toContain('截至 9/23')
      expect(text).toContain('停在前一交易日')
      expect(tree).toContain('截至 9/23')
      if (prices[2330]) expect(tree).toContain('持股市值 200')
      else {
        expect(text).toContain('0/1 檔有收盤價')
        expect(tree).toContain('持股市值 無法計算')
      }
    }
  })
})
