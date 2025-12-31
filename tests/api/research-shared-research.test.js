// 共用選股研究 packet 接線驗收：證明 api/research.js 真的把 shared-research 的內容
// 餵進最終送給 LLM 的 prompt，不是只 import 沒用到。
//
// loadSharedResearchPacket / selectSharedResearchRecords 本身的篩選/cutoff/CAS 邏輯有
// 專屬單元測試（tests/api/_lib/shared-research.test.js），這裡只驗證 api/research.js
// 這條 wiring：多股 covered、no dossier covered、compact 分支 covered、缺件不擋分析、
// shared research 在 dossier 被 prompt budget 截斷時仍完整送達（不能只用短 marker 驗，
// 短 marker 測不到「dossier 被砍到尾端時，夾在裡面的 shared research 一起消失」這個
// class 的 bug——R6/R7 逐點回覆里的 local-fast/single 殘留）。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const put = vi.fn()
const list = vi.fn()
const del = vi.fn()
const callAiText = vi.fn()
const ensureAiConfigured = vi.fn()

const loadSharedResearchPacket = vi.fn()
const selectSharedResearchRecords = vi.fn()

vi.mock('@vercel/blob', () => ({ put, list, del }))

vi.mock('../../api/_lib/ai-provider.js', () => ({
  callAiText,
  ensureAiConfigured,
}))

vi.mock('../../api/_lib/shared-research.js', () => ({
  loadSharedResearchPacket,
  selectSharedResearchRecords,
}))

const { default: handler } = await import('../../api/research.js')

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    flushHeaders() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    write() {},
    end() {},
  }
}

// 每檔股票各自一個可辨識標記，證明是「這檔的」記錄被選中，不是隨便哪份文字。
function markerFor(code) {
  return `SHARED_RESEARCH_MARKER_${code}`
}

// codes 一律是陣列——single 是 [code]，local-fast portfolio 是這輪掃到的全部 codes
// 一次送進同一個 select 呼叫（R6/R7 修法：不再逐檔各打一次）。
function stubSelection(codes, { status = 'ok' } = {}) {
  if (status !== 'ok') {
    return { status, source_sha: null, as_of: null, record_ids: [], excluded: [], text: '' }
  }
  return {
    status: 'ok',
    source_sha: 'a'.repeat(64),
    as_of: '2026-09-12',
    record_ids: codes.map((code) => `rec-${code}`),
    excluded: [],
    text: codes.map(markerFor).join('\n'),
  }
}

describe('api/research.js — shared research packet wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureAiConfigured.mockReturnValue({ provider: 'anthropic' })
    delete process.env.APP_ENV
    delete process.env.VERCEL_ENV
    delete process.env.BRIDGE_INTERNAL_TOKEN
    loadSharedResearchPacket.mockResolvedValue({
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-09-12',
      packet: { schema_version: 'shared-research/v1' },
    })
    selectSharedResearchRecords.mockImplementation((loaded, { codes }) => {
      if (!loaded || loaded.status !== 'ok') {
        return {
          status: loaded?.status || 'missing',
          source_sha: null,
          as_of: null,
          record_ids: [],
          excluded: [],
          text: '',
        }
      }
      return stubSelection(codes)
    })
  })

  it('embeds the shared research record in the single-mode prompt when a dossier exists', async () => {
    callAiText.mockResolvedValueOnce('single pass 結論')
    const req = {
      method: 'POST',
      body: {
        target: { code: '2330', name: '台積電', price: 1000, qty: 10 },
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { qty: 10, cost: 900, price: 1000, type: '股票' },
            stockMeta: { strategy: '成長股', industry: '半導體' },
          },
        ],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(loadSharedResearchPacket).toHaveBeenCalledTimes(1)
    expect(selectSharedResearchRecords).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ok' }),
      expect.objectContaining({ codes: ['2330'] })
    )
    expect(callAiText).toHaveBeenCalledTimes(1)
    expect(callAiText.mock.calls[0][0].user).toContain(markerFor('2330'))
    expect(res.payload.results[0].sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ code: '2330', status: 'ok', record_ids: ['rec-2330'] })
    )
  })

  it('still embeds the shared research record when there is NO dossier for the requested code', async () => {
    callAiText.mockResolvedValueOnce('single pass 結論')
    const req = {
      method: 'POST',
      body: {
        target: { code: '2330', name: '台積電', price: 1000, qty: 10 },
        holdingDossiers: [],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(callAiText.mock.calls[0][0].user).toContain('無 dossier，可依持倉與 meta 基本資料分析。')
    expect(callAiText.mock.calls[0][0].user).toContain(markerFor('2330'))
  })

  it('covers multiple stocks in one packet load (portfolio local-fast mode)', async () => {
    callAiText
      .mockResolvedValueOnce('[]') // Round 1 個股快掃
      .mockResolvedValueOnce('系統診斷')
      .mockResolvedValueOnce('進化建議')

    const req = {
      method: 'POST',
      body: {
        mode: 'portfolio',
        stocks: [
          { code: '2330', name: '台積電', price: 1000, qty: 10 },
          { code: '8227', name: '巨有科技', price: 50, qty: 100 },
        ],
        holdingDossiers: [
          { code: '2330', name: '台積電', position: { qty: 10, price: 1000 } },
          { code: '8227', name: '巨有科技', position: { qty: 100, price: 50 } },
        ],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    // 一次 request 只載一次 packet，且掃到的全部 codes 只打一次 select（不是逐檔各打一
    // 次再各自被塞進 dossier text——那樣 receipt 記的是「選了什麼」不是「送到了什麼」，
    // R6/R7 逐點指出的 local-fast 殘留）。
    expect(loadSharedResearchPacket).toHaveBeenCalledTimes(1)
    expect(selectSharedResearchRecords).toHaveBeenCalledTimes(1)
    expect(selectSharedResearchRecords).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ok' }),
      expect.objectContaining({ codes: ['2330', '8227'], maxChars: 1800 })
    )
    const round1Prompt = callAiText.mock.calls[0][0].user
    expect(round1Prompt).toContain(markerFor('2330'))
    expect(round1Prompt).toContain(markerFor('8227'))
    expect(res.payload.results[0].sharedResearchReceipts).toContainEqual(
      expect.objectContaining({
        codes: ['2330', '8227'],
        status: 'ok',
        record_ids: ['rec-2330', 'rec-8227'],
        excluded: [],
      })
    )
  })

  it('keeps the shared research section in the single-mode prompt even when the huge dossier itself gets truncated', async () => {
    callAiText.mockResolvedValueOnce('single pass 結論')
    // 單檔 thesis.summary 撐到遠超 single 的 3000 字/1 檔預算——修法前 shared research
    // 是嵌在 dossier text 尾端（freshness 行前面），dossier 被砍到尾端時會跟著消失；
    // 修法後 shared research 接在 dossier budget 算完「之後」，budget 砍多兇都不影響它。
    const hugeSummary = 'X'.repeat(6000)
    const req = {
      method: 'POST',
      body: {
        target: { code: '2330', name: '台積電', price: 1000, qty: 10 },
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { qty: 10, cost: 900, price: 1000, type: '股票' },
            stockMeta: { strategy: '成長股', industry: '半導體' },
            thesis: { summary: hugeSummary },
          },
        ],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    const userPrompt = callAiText.mock.calls[0][0].user
    // 先確認 dossier 真的被砍了（否則這支測試沒測到 truncation 這條路）。
    expect(userPrompt).toContain('已截斷')
    expect(userPrompt).toContain(markerFor('2330'))
    expect(res.payload.results[0].sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ code: '2330', status: 'ok', record_ids: ['rec-2330'] })
    )
  })

  it('keeps every stock’s shared research marker in a multi-stock scan even when one dossier alone blows the scan budget', async () => {
    callAiText
      .mockResolvedValueOnce('[]') // Round 1 個股快掃
      .mockResolvedValueOnce('系統診斷')
      .mockResolvedValueOnce('進化建議')

    // 單一持股的 thesis.summary 就超過 local-fast 的 12000 字/25 檔預算，逼真實
    // buildBudgetedHoldingSummary 對這批 dossier 做砍尾——修法前 shared research 是逐檔
    // 塞進各自 dossier text 再一起被砍，這裡驗證修法後兩檔的 marker 都還在最終 prompt。
    const hugeSummary = 'Y'.repeat(13000)
    const req = {
      method: 'POST',
      body: {
        mode: 'portfolio',
        stocks: [
          { code: '2330', name: '台積電', price: 1000, qty: 10 },
          { code: '8227', name: '巨有科技', price: 50, qty: 100 },
        ],
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { qty: 10, price: 1000 },
            thesis: { summary: hugeSummary },
          },
          { code: '8227', name: '巨有科技', position: { qty: 100, price: 50 } },
        ],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    const round1Prompt = callAiText.mock.calls[0][0].user
    expect(round1Prompt).toContain('已截斷')
    expect(round1Prompt).toContain(markerFor('2330'))
    expect(round1Prompt).toContain(markerFor('8227'))
  })

  it('covers the compact per-stock loop branch (production round mode)', async () => {
    process.env.APP_ENV = 'production'
    process.env.VERCEL_ENV = 'development'
    process.env.BRIDGE_INTERNAL_TOKEN = 'research-test-token'
    callAiText
      .mockResolvedValueOnce('2330 摘要') // per-stock compact loop, stock 1
      .mockResolvedValueOnce('8227 摘要') // per-stock compact loop, stock 2
      .mockResolvedValueOnce('系統診斷')
      .mockResolvedValueOnce('進化建議')

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer research-test-token' },
      body: {
        mode: 'portfolio',
        stocks: [
          { code: '2330', name: '台積電', price: 1000, qty: 10 },
          { code: '8227', name: '巨有科技', price: 50, qty: 100 },
        ],
        holdingDossiers: [],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(callAiText.mock.calls[0][0].user).toContain(markerFor('2330'))
    expect(callAiText.mock.calls[1][0].user).toContain(markerFor('8227'))

    delete process.env.APP_ENV
  })

  it('does not block analysis when the shared research packet is missing — observes, does not adopt', async () => {
    loadSharedResearchPacket.mockResolvedValue({
      status: 'missing',
      source_sha: null,
      as_of: null,
      packet: null,
    })
    selectSharedResearchRecords.mockReturnValue({
      status: 'missing',
      source_sha: null,
      as_of: null,
      record_ids: [],
      text: '',
    })
    callAiText.mockResolvedValueOnce('single pass 結論')

    const req = {
      method: 'POST',
      body: {
        target: { code: '2330', name: '台積電', price: 1000, qty: 10 },
        holdingDossiers: [],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(callAiText.mock.calls[0][0].user).not.toContain('SHARED_RESEARCH_MARKER')
    expect(res.payload.results[0].sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ code: '2330', status: 'missing', record_ids: [] })
    )
  })

  it('does not adopt a shared research read that throws — observes as corrupt, does not fabricate success', async () => {
    loadSharedResearchPacket.mockRejectedValue(new Error('gcs unavailable'))
    callAiText.mockResolvedValueOnce('single pass 結論')

    const req = {
      method: 'POST',
      body: {
        target: { code: '2330', name: '台積電', price: 1000, qty: 10 },
        holdingDossiers: [],
        persist: false,
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(callAiText.mock.calls[0][0].user).not.toContain('SHARED_RESEARCH_MARKER')
    expect(res.payload.results[0].sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ code: '2330', status: 'corrupt' })
    )
  })
})
