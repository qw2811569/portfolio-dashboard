// 共用選股研究 packet 接線驗收（cron daily 版）：證明 generate-daily-analysis.js 真的把
// shared-research 的內容餵進最終送給 requestAnalyze 的 payload（userPrompt），不是只 import。
//
// R6（Codex R5 finding #3）：改成「一次 select 呼叫涵蓋當天所有持股」而不是逐檔各自呼叫再把
// 文字塞進每檔 dossier text——不然小部位持股的 dossier 被 buildBudgetedHoldingSummary 依權重
// 砍掉時，裡面夾帶的共用研究會跟著消失，但 receipt 當時還是照樣記「已選」。這裡驗證：
// (a) selectSharedResearchRecords 只被呼叫一次、codes 是全部持股一起送進去
// (b) 最終 userPrompt 有獨立的 <shared_research> 段（不夾在 <portfolio_holdings> 內）
// (c) receipt 的 record_ids/excluded 就是這次 select 呼叫的真實回傳，不用另外對帳
//
// 篩選/cutoff/CAS/多樣性選取邏輯本身的單元測試在 tests/api/_lib/shared-research.test.js；
// 這裡只驗證 cron 這條 wiring。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const loadSharedResearchPacket = vi.fn()
const selectSharedResearchRecords = vi.fn()

vi.mock('../../../api/_lib/shared-research.js', () => ({
  loadSharedResearchPacket,
  selectSharedResearchRecords,
}))

const RUN_AT_1430_TPE = new Date('2026-06-05T06:30:00.000Z')

function createStorage(overrides = {}) {
  return {
    'pf-portfolios-v1': [{ id: 'me', name: '我' }],
    'pf-me-holdings-v2': [
      { code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 },
    ],
    'pf-me-holding-dossiers-v1': [
      {
        code: '2330',
        name: '台積電',
        stockMeta: { code: '2330', name: '台積電', strategy: '成長', period: '中期' },
        meta: { code: '2330', name: '台積電', strategy: '成長', industry: '半導體' },
        position: { qty: 10, cost: 900, price: 980 },
        fundamentals: { revenueMonth: '2026/05', revenueYoY: 10.5 },
        targets: [],
        events: [],
        brainContext: {},
        finmind: {},
      },
    ],
    'pf-me-news-events-v1': [],
    'pf-me-brain-v1': {
      version: 4,
      rules: [],
      candidateRules: [],
      checklists: { preEntry: [], preAdd: [], preExit: [] },
      lessons: [],
      commonMistakes: [],
      stats: {},
    },
    ...overrides,
  }
}

function createQuoteLoaderForHoldings(holdings) {
  return vi.fn(async () => ({
    quotes: Object.fromEntries(
      holdings.map((holding) => [
        holding.code,
        { price: holding.price + 2, yesterday: holding.price, change: 2, changePct: 1.8 },
      ])
    ),
    marketDate: '2026-06-05',
  }))
}

function createAiText(holdings) {
  return [
    '## 今日總結',
    '持股收盤強於成本區。',
    '',
    '## 📋 EVENT_ASSESSMENTS',
    '```json',
    '[]',
    '```',
    '',
    '## 📈 STOCK_SIGNALS',
    '```json',
    JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: holdings.map((holding) => ({
        code: holding.code,
        name: holding.name,
        signal: '順風 · 加碼有理',
        convictionTier: 'medium',
        coverageStatus: 'ok',
        verdict: `${holding.name}今日收盤轉強`,
        evidenceBullets: ['今日 +1.8%'],
        tags: ['測試'],
        missingData: [],
      })),
    }),
    '```',
  ].join('\n')
}

function markerFor(code) {
  return `SHARED_RESEARCH_MARKER_${code}`
}

// 一次 select 呼叫涵蓋所有 codes——回傳文字把每個 code 的 marker 都串進去，模擬真實
// selectSharedResearchRecords 對多股一次回傳一份合併文字的樣子。
function stubCombinedSelection(codes, { status = 'ok' } = {}) {
  if (status !== 'ok' || codes.length === 0) {
    return { status, source_sha: null, as_of: null, record_ids: [], excluded: [], text: '' }
  }
  return {
    status: 'ok',
    source_sha: 'a'.repeat(64),
    as_of: '2026-06-04',
    record_ids: codes.map((code) => `rec-${code}`),
    excluded: [],
    text: codes.map(markerFor).join('\n'),
  }
}

async function runAnalysis({ holdings, storageOverrides = {} } = {}) {
  const { generateDailyAnalysisForPortfolio } = await import(
    '../../../api/cron/generate-daily-analysis.js'
  )
  const requestAnalyze = vi.fn(async () => ({
    rawText: createAiText(holdings),
    model: 'claude-opus-4-8',
    mode: 'non-stream',
  }))
  const saveReport = vi.fn()

  const result = await generateDailyAnalysisForPortfolio('me', {
    now: RUN_AT_1430_TPE,
    origin: 'http://internal.test',
    storage: createStorage(storageOverrides),
    history: [],
    loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
    loadMarketContext: vi.fn(async () => ''),
    fetchDossierData: vi.fn(async (code) => ({ code, finmind: {} })),
    fetchMonthlyDossierData: vi.fn(async () => ({})),
    fetchMonthlyRevenueMultiSource: vi.fn(async () => null),
    requestAnalyze,
    saveReport,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  })

  return { result, requestAnalyze, saveReport }
}

describe('generate-daily-analysis.js — shared research packet wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loadSharedResearchPacket.mockResolvedValue({
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-06-04',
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
      return stubCombinedSelection(codes)
    })
  })

  it('embeds the shared research record into the final requestAnalyze payload as an independent section', async () => {
    const holdings = [{ code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 }]
    const { result, requestAnalyze, saveReport } = await runAnalysis({ holdings })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    expect(loadSharedResearchPacket).toHaveBeenCalledTimes(1)
    // one call, all held codes together — not one call per stock.
    expect(selectSharedResearchRecords).toHaveBeenCalledTimes(1)
    expect(selectSharedResearchRecords).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ok' }),
      expect.objectContaining({ codes: ['2330'] })
    )
    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain(markerFor('2330'))
    // it must be its own tagged section, not appended inside <portfolio_holdings>.
    expect(userPrompt).toMatch(/<shared_research>[\s\S]*SHARED_RESEARCH_MARKER_2330[\s\S]*<\/shared_research>/)

    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ codes: ['2330'], status: 'ok', record_ids: ['rec-2330'], excluded: [] })
    )
  })

  it('covers multiple holdings from a single packet load and a single select call', async () => {
    const holdings = [
      { code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 },
      { code: '8227', name: '巨有科技', type: '股票', qty: 100, cost: 40, price: 50 },
    ]
    const { requestAnalyze, saveReport } = await runAnalysis({
      holdings,
      storageOverrides: {
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': holdings.map((holding) => ({
          code: holding.code,
          name: holding.name,
          stockMeta: { code: holding.code, name: holding.name, strategy: '成長', period: '中期' },
          meta: { code: holding.code, name: holding.name, strategy: '成長', industry: '半導體' },
          position: { qty: holding.qty, cost: holding.cost, price: holding.price },
          fundamentals: {},
          targets: [],
          events: [],
          brainContext: {},
          finmind: {},
        })),
      },
    })

    expect(loadSharedResearchPacket).toHaveBeenCalledTimes(1)
    // R4 called this once per holding (2 calls); R6 fix collapses it to one call covering
    // both codes so a shared budget/round-robin can be applied across the whole portfolio.
    expect(selectSharedResearchRecords).toHaveBeenCalledTimes(1)
    expect(selectSharedResearchRecords).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ codes: ['2330', '8227'] })
    )
    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain(markerFor('2330'))
    expect(userPrompt).toContain(markerFor('8227'))
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.sharedResearchReceipts).toContainEqual(
      expect.objectContaining({
        codes: ['2330', '8227'],
        record_ids: ['rec-2330', 'rec-8227'],
      })
    )
  })

  it('does not block the daily run when the shared research packet is missing', async () => {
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
      excluded: [],
      text: '',
    })
    const holdings = [{ code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 }]

    const { result, requestAnalyze, saveReport } = await runAnalysis({ holdings })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    expect(requestAnalyze.mock.calls[0][0].userPrompt).not.toContain('SHARED_RESEARCH_MARKER')
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ codes: ['2330'], status: 'missing', record_ids: [] })
    )
  })

  it('does not adopt a shared research load that throws — observes as corrupt, keeps running', async () => {
    loadSharedResearchPacket.mockRejectedValue(new Error('gcs unavailable'))
    const holdings = [{ code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 }]

    const { result, requestAnalyze, saveReport } = await runAnalysis({ holdings })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    expect(requestAnalyze.mock.calls[0][0].userPrompt).not.toContain('SHARED_RESEARCH_MARKER')
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.sharedResearchReceipts).toContainEqual(
      expect.objectContaining({ codes: ['2330'], status: 'corrupt' })
    )
  })

  it('drops a truncation-excluded record from the report receipt instead of overclaiming delivery', async () => {
    // The receipt must reflect what selectSharedResearchRecords ACTUALLY returned (post
    // maxChars truncation), not a pre-truncation "selected" list — this is the honesty
    // property Codex R5 finding #3 asked for.
    selectSharedResearchRecords.mockImplementation((loaded, { codes }) => ({
      status: 'ok',
      source_sha: 'a'.repeat(64),
      as_of: '2026-06-04',
      record_ids: ['rec-2330'],
      excluded: [{ id: 'rec-2330-overflow', reason: 'maxChars-exceeded' }],
      text: codes.map(markerFor).join('\n'),
    }))
    const holdings = [{ code: '2330', name: '台積電', type: '股票', qty: 10, cost: 900, price: 980 }]
    const { saveReport } = await runAnalysis({ holdings })

    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.sharedResearchReceipts[0].record_ids).toEqual(['rec-2330'])
    expect(savedReport.sharedResearchReceipts[0].excluded).toEqual([
      { id: 'rec-2330-overflow', reason: 'maxChars-exceeded' },
    ])
  })
})
