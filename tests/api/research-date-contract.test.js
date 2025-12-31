import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #1105: the dates this API writes on research output. The data cutoff is fixed at request
// entry; every report is dated from its own timestamp, taken after its last AI response; the
// brain proposal's id, createdAt and date share one instant; the knowledge proposal is stamped
// with the instant it is built at. All of them are Taipei calendar days whatever the process TZ.
// The clock is moved from inside the mocked AI and store calls, so a run crosses Taipei
// midnight the way a slow real run can, while production keeps calling Date.now().

const put = vi.fn()
const list = vi.fn()
const del = vi.fn()
const callAiText = vi.fn()
const ensureAiConfigured = vi.fn()
const cutoffs = []
const brainProposalWrite = { hook: null }
// Moves the clock inside synchronous work between reading an instant and using it (Codex R28).
const clockHop = { afterEvaluate: null, beforeKnowledge: null }

vi.mock('@vercel/blob', () => ({ put, list, del }))

vi.mock('../../api/_lib/ai-provider.js', () => ({ callAiText, ensureAiConfigured }))

vi.mock('../../api/_lib/shared-research.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    selectSharedResearchRecords: vi.fn((packet, options) => {
      cutoffs.push(options?.asOf)
      return actual.selectSharedResearchRecords(packet, options)
    }),
  }
})

vi.mock('../../api/_lib/research-store.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    writeResearchObject: vi.fn(async () => {}),
    upsertResearchIndexReport: vi.fn(async () => {}),
    writeBrainProposal: vi.fn(async (...args) => {
      brainProposalWrite.hook?.(...args)
    }),
  }
})

vi.mock('../../src/lib/researchProposalRuntime.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    evaluateBrainProposal: vi.fn((...args) => {
      const result = actual.evaluateBrainProposal(...args)
      clockHop.afterEvaluate?.()
      return result
    }),
  }
})

vi.mock('../../src/lib/knowledgeEvolutionRuntime.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    buildKnowledgeEvolutionProposal: vi.fn((options) => {
      clockHop.beforeKnowledge?.()
      return actual.buildKnowledgeEvolutionProposal(options)
    }),
  }
})

const { default: handler } = await import('../../api/research.js')

const PRICE_NOTE = '【部位價格由請求端提供·截至日未知】'
const TZ_OFFSETS = { UTC: 0, 'Asia/Taipei': -480, 'America/Los_Angeles': 480 }
const at = (iso) => Date.parse(iso)

// Reads YYYY-MM-DD or YYYY/M/D as a calendar day, so a date that is a day off fails on this
// value check before the separate format check (a zh-TW locale string is both).
function calendarDay(value) {
  const m = String(value).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : `unparseable:${value}`
}

function expectDay(value, expected) {
  expect(calendarDay(value)).toBe(expected)
  expect(value).toBe(expected)
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    writes: [],
    headersSent: false,
    setHeader(key, value) {
      this.headers[key] = value
    },
    flushHeaders() {
      this.headersSent = true
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    write(chunk) {
      this.writes.push(String(chunk))
      return true
    },
    end() {},
  }
}

function useProcessTimeZone(tz) {
  vi.stubEnv('TZ', tz)
  // January keeps Los Angeles on standard time, so the offset is fixed.
  expect(new Date(Date.UTC(1970, 0, 1)).getTimezoneOffset()).toBe(TZ_OFFSETS[tz])
}

function startClockAt(iso) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at(iso))
}

// Each AI call moves the clock to the given instant and then answers.
function answerAiAt(steps) {
  let i = 0
  callAiText.mockImplementation(async () => {
    const step = steps[i++]
    if (!step) throw new Error(`unexpected AI call #${i}`)
    vi.setSystemTime(at(step.at))
    return step.reply
  })
  return () => i
}

// Every prompt line that prints a numeric price, from every message sent to the AI.
function pricedPromptLines() {
  return callAiText.mock.calls
    .flatMap(([input]) => `${input.system}\n${input.user}`.split('\n'))
    .filter((line) => /現價[：\s]*\d/.test(line))
}

const position = (price) => ({ qty: 10, cost: 350, price, pnl: 300, pct: 8.5, type: 'stock' })
const singleBody = {
  target: { code: '2308', name: '台達電', price: 380, cost: 350, qty: 10, pnl: 300, pct: 8.5 },
  holdingDossiers: [{ code: '2308', name: '台達電', position: position(380) }],
  persist: false,
}
const portfolioStocks = [
  { code: '2308', name: '台達電', price: 380, cost: 350, qty: 10, pnl: 300, pct: 8.5 },
  { code: '2330', name: '台積電', price: 980, cost: 930, qty: 5, pnl: 250, pct: 5.4 },
]
const portfolioBody = (mode) => ({
  mode,
  stocks: portfolioStocks,
  holdings: portfolioStocks,
  holdingDossiers: [
    { code: '2308', name: '台達電', position: position(380) },
    { code: '2330', name: '台積電', position: { ...position(980), qty: 5, cost: 930 } },
  ],
  meta: {
    2308: { industry: '電源管理', position: '核心', strategy: '成長股' },
    2330: { industry: '半導體', position: '核心', strategy: '龍頭股' },
  },
  persist: true,
})
const scanReply = JSON.stringify([
  { code: '2308', name: '台達電', thesisStatus: 'thesis 成立', actionBias: '續抱', confidence: 7 },
  { code: '2330', name: '台積電', thesisStatus: '需求穩健', actionBias: '續抱', confidence: 8 },
])
const brainReply = JSON.stringify({
  rules: [],
  candidateRules: [{ text: '事件後量縮先減碼', confidence: 7, status: 'candidate' }],
  lessons: [],
  evolution: '收斂事件風險規則',
})

function productionEnv() {
  vi.stubEnv('APP_ENV', 'production')
  vi.stubEnv('VERCEL_ENV', 'development')
  vi.stubEnv('BRIDGE_INTERNAL_TOKEN', 'research-date-token')
  return { authorization: 'Bearer research-date-token' }
}

describe('api/research dates (#1105)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cutoffs.length = 0
    brainProposalWrite.hook = null
    clockHop.afterEvaluate = null
    clockHop.beforeKnowledge = null
    ensureAiConfigured.mockReturnValue({ provider: 'anthropic' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  // [request entry, AI response, expected cutoff, expected report date] — Taipei wall clock.
  const singleCases = [
    ['crosses Taipei midnight', '2026-09-27T23:59:00+08:00', '2026-09-28T00:30:00+08:00', '2026-09-27', '2026-09-28'],
    ['Taipei 07:59 (UTC is the day before)', '2026-09-28T07:58:00+08:00', '2026-09-28T07:59:00+08:00', '2026-09-28', '2026-09-28'],
    ['Taipei 08:00 (UTC midnight)', '2026-09-28T07:59:30+08:00', '2026-09-28T08:00:00+08:00', '2026-09-28', '2026-09-28'],
    ['Taipei 10:00', '2026-09-28T09:59:00+08:00', '2026-09-28T10:00:00+08:00', '2026-09-28', '2026-09-28'],
    ['crosses the year', '2026-12-31T23:59:00+08:00', '2027-01-01T00:30:00+08:00', '2026-12-31', '2027-01-01'],
  ]

  describe.each(Object.keys(TZ_OFFSETS))('process TZ %s', (tz) => {
    it.each(singleCases)(
      'single local-fast: %s',
      async (_label, entry, done, expectedCutoff, expectedDate) => {
        useProcessTimeZone(tz)
        startClockAt(entry)
        answerAiAt([{ at: done, reply: 'single pass 結論' }])
        const res = createMockResponse()

        await handler({ method: 'POST', body: singleBody }, res)

        expect(res.statusCode).toBe(200)
        const [report] = res.payload.results
        expect(report.roundMode).toBe('local-fast')
        expect(cutoffs).toEqual([expectedCutoff])
        expect(report.timestamp).toBe(at(done))
        expectDay(report.date, expectedDate)
      }
    )

    it('single full: the date is the day the third round came back', async () => {
      useProcessTimeZone(tz)
      const headers = productionEnv()
      startClockAt('2026-09-27T23:50:00+08:00')
      answerAiAt([
        { at: '2026-09-27T23:55:00+08:00', reply: 'round1 基本面' },
        { at: '2026-09-27T23:58:00+08:00', reply: 'round2 風險' },
        { at: '2026-09-28T00:10:00+08:00', reply: 'round3 結論' },
      ])
      const res = createMockResponse()

      await handler({ method: 'POST', headers, body: singleBody }, res)

      expect(res.statusCode).toBe(200)
      const [report] = res.payload.results
      expect(report.roundMode).toBe('full')
      expect(cutoffs).toEqual(['2026-09-27'])
      expect(report.timestamp).toBe(at('2026-09-28T00:10:00+08:00'))
      expectDay(report.date, '2026-09-28')
    })

    it.each(['portfolio', 'evolve'])(
      '%s local-fast: cutoff, brain proposal, knowledge proposal and report each carry their own instant',
      async (mode) => {
        useProcessTimeZone(tz)
        startClockAt('2026-09-26T23:55:00+08:00')
        const proposalBuiltAt = '2026-09-27T23:58:00+08:00'
        const reportBuiltAt = '2026-09-28T00:05:00+08:00'
        answerAiAt([
          { at: '2026-09-27T12:00:00+08:00', reply: scanReply },
          { at: '2026-09-27T12:05:00+08:00', reply: 'diag 系統診斷' },
          { at: '2026-09-27T12:10:00+08:00', reply: 'advice 進化建議' },
          { at: proposalBuiltAt, reply: brainReply },
        ])
        // The brain proposal is written before the report is built; move the clock in between.
        brainProposalWrite.hook = () => vi.setSystemTime(at(reportBuiltAt))
        const res = createMockResponse()

        await handler({ method: 'POST', body: portfolioBody(mode) }, res)

        expect(res.statusCode).toBe(200)
        const [report] = res.payload.results
        expect(report.roundMode).toBe('local-fast')
        expect(cutoffs.length).toBeGreaterThan(0)
        expect(new Set(cutoffs)).toEqual(new Set(['2026-09-26']))

        const { brainProposal, knowledgeProposal } = report
        expect(brainProposal).toBeTruthy()
        expect(brainProposal.id).toBe(`brain-proposal-${at(proposalBuiltAt)}`)
        expect(brainProposal.createdAt).toBe(new Date(at(proposalBuiltAt)).toISOString())
        expectDay(brainProposal.date, '2026-09-27')
        expect(knowledgeProposal.createdAt).toBe(new Date(at(proposalBuiltAt)).toISOString())

        expect(report.timestamp).toBe(at(reportBuiltAt))
        expectDay(report.date, '2026-09-28')

        // The evolve prompt names the day it was composed on (after the advice round).
        const brainPrompt = callAiText.mock.calls[3][0].user
        expect(brainPrompt).toContain('本次研究執行時（台北）：2026-09-27')
        expect(brainPrompt).not.toContain('今天是')
      }
    )
  })

  // A proposal's time fields come from the instant it was built, not from a second clock read
  // after other work: here the clock crosses Taipei midnight in between (Codex R28).
  describe('proposal instants survive the clock moving during synchronous work', () => {
    const builtAt = '2026-09-27T23:59:59.999+08:00'
    const afterMidnight = '2026-09-28T00:00:00.000+08:00'

    function runEvolve() {
      startClockAt('2026-09-27T12:00:00+08:00')
      answerAiAt([
        { at: '2026-09-27T12:01:00+08:00', reply: scanReply },
        { at: '2026-09-27T12:02:00+08:00', reply: 'diag 系統診斷' },
        { at: '2026-09-27T12:03:00+08:00', reply: 'advice 進化建議' },
        { at: builtAt, reply: brainReply },
      ])
      const res = createMockResponse()
      return handler({ method: 'POST', body: portfolioBody('evolve') }, res).then(() => res)
    }

    it('brain proposal: evaluation moves the clock, id/createdAt/date stay on the built instant', async () => {
      clockHop.afterEvaluate = () => vi.setSystemTime(at(afterMidnight))
      const res = await runEvolve()
      const { brainProposal } = res.payload.results[0]
      expect(brainProposal.id).toBe(`brain-proposal-${at(builtAt)}`)
      expect(brainProposal.createdAt).toBe(new Date(at(builtAt)).toISOString())
      expectDay(brainProposal.date, '2026-09-27')
    })

    it('knowledge proposal: the clock moves on the way into the helper, createdAt stays on the instant passed in', async () => {
      clockHop.beforeKnowledge = () => vi.setSystemTime(at(afterMidnight))
      const res = await runEvolve()
      const { knowledgeProposal } = res.payload.results[0]
      expect(knowledgeProposal.createdAt).toBe(new Date(at(builtAt)).toISOString())
    })
  })

  describe('every prompt line with a numeric price says the price date is unknown', () => {
    beforeEach(() => {
      startClockAt('2026-09-28T10:00:00+08:00')
    })

    it('single local-fast: 2 priced lines', async () => {
      answerAiAt([{ at: '2026-09-28T10:01:00+08:00', reply: 'single pass 結論' }])
      await handler({ method: 'POST', body: singleBody }, createMockResponse())
      const lines = pricedPromptLines()
      expect(lines).toHaveLength(2)
      for (const line of lines) expect(line).toContain(PRICE_NOTE)
    })

    // The missing-cost and zero-cost branches of both price formatters print their own lines.
    it.each([
      ['missing cost', { cost: null, pnl: null, pct: null }, '缺少成本資料'],
      ['zero cost', { cost: 0, pnl: 3800, pct: null }, '成本基準為零'],
    ])('single local-fast with %s: 2 priced lines', async (_label, overrides, branchNote) => {
      answerAiAt([{ at: '2026-09-28T10:01:00+08:00', reply: 'single pass 結論' }])
      const body = {
        ...singleBody,
        target: { ...singleBody.target, ...overrides },
        holdingDossiers: [
          { code: '2308', name: '台達電', position: { ...position(380), ...overrides } },
        ],
      }
      await handler({ method: 'POST', body }, createMockResponse())
      const lines = pricedPromptLines()
      expect(lines).toHaveLength(2)
      for (const line of lines) {
        // Both lines come from the branch under test, not the ordinary one.
        expect(line).toContain(branchNote)
        expect(line).toContain(PRICE_NOTE)
      }
    })

    it('single full: 5 priced lines across the three rounds', async () => {
      const headers = productionEnv()
      answerAiAt([
        { at: '2026-09-28T10:01:00+08:00', reply: 'round1 基本面' },
        { at: '2026-09-28T10:02:00+08:00', reply: 'round2 風險' },
        { at: '2026-09-28T10:03:00+08:00', reply: 'round3 結論' },
      ])
      await handler({ method: 'POST', headers, body: singleBody }, createMockResponse())
      expect(callAiText).toHaveBeenCalledTimes(3)
      const lines = pricedPromptLines()
      expect(lines).toHaveLength(5)
      for (const line of lines) expect(line).toContain(PRICE_NOTE)
    })

    it.each(['portfolio', 'evolve'])('%s local-fast: 2 priced lines in the scan', async (mode) => {
      answerAiAt([
        { at: '2026-09-28T10:01:00+08:00', reply: scanReply },
        { at: '2026-09-28T10:02:00+08:00', reply: 'diag 系統診斷' },
        { at: '2026-09-28T10:03:00+08:00', reply: 'advice 進化建議' },
        { at: '2026-09-28T10:04:00+08:00', reply: brainReply },
      ])
      await handler({ method: 'POST', body: portfolioBody(mode) }, createMockResponse())
      const lines = pricedPromptLines()
      expect(lines).toHaveLength(2)
      for (const line of lines) expect(line).toContain(PRICE_NOTE)
    })
  })
})
