import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/lib/dataAdapters/finmindClient.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchFinMindDataset: vi.fn(async () => []),
  }
})

const RUN_AT_1430_TPE = new Date('2026-06-05T06:30:00.000Z')
const INTERNAL_ORIGIN = 'http://127.0.0.1:3000'

function stubRevenueAuth() {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('BRIDGE_INTERNAL_TOKEN', 'revenue-test-only')
  vi.stubEnv('INTERNAL_API_ORIGIN', INTERNAL_ORIGIN)
}

async function guardedRevenueFetch(handler) {
  const { withApiAuth } = await import('../../../api/_lib/auth-middleware.js')
  const route = withApiAuth(handler)
  return async (input, init) => {
    const url = new URL(normalizeFetchUrl(input))
    const headers = new Headers(init?.headers)
    headers.set('host', url.host)
    let status
    const res = {
      status(code) {
        status = code
        return this
      },
      json: (payload) => Response.json(payload, { status }),
    }
    return route({ method: 'GET', url, headers }, res)
  }
}

function createStorage() {
  return {
    'pf-portfolios-v1': [{ id: 'me', name: 'me' }],
    'pf-me-holdings-v2': [
      {
        code: '8227',
        name: '巨有科技',
        type: '股票',
        qty: 10,
        cost: 300,
        price: 310,
      },
    ],
    'pf-me-holding-dossiers-v1': [
      {
        code: '8227',
        name: '巨有科技',
        stockMeta: { code: '8227', name: '巨有科技', strategy: '成長', period: '中期' },
        meta: { code: '8227', name: '巨有科技', strategy: '成長', industry: '半導體' },
        position: { qty: 10, cost: 300, price: 310 },
        fundamentals: {},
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
  }
}

function createAiText({
  verdict = '巨有科技今日收盤轉強，月營收 YoY 已補齊，明天先檢查量能延續。',
  evidenceBullets = ['今日 +1.8%', '月營收 YoY +25.3%'],
  missingData = [],
} = {}) {
  return [
    '## 今日總結',
    '巨有科技收盤強於成本區，明天先檢查量能延續。',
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
      STOCK_SIGNALS: [
        {
          code: '8227',
          name: '巨有科技',
          signal: '順風 · 加碼有理',
          convictionTier: 'medium',
          coverageStatus: 'ok',
          verdict,
          evidenceBullets,
          tags: ['測試'],
          missingData,
        },
      ],
    }),
    '```',
  ].join('\n')
}

function normalizeFetchUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  if (input && typeof input.url === 'string') return input.url
  return String(input)
}

describe('integration: multi-source revenue without mocking fetchImpl', () => {
  it('authenticates MOPS primary and FinMind shadow at the internal origin', async () => {
    vi.resetModules()
    const calls = []
    const realFetch = globalThis.fetch
    stubRevenueAuth()

    const dispatch = await guardedRevenueFetch((req, res) => {
      if (req.url.pathname === '/api/mops-revenue') {
        return res.status(200).json({
          source: 'MOPS',
          available: true,
          value: {
            revenue: 12_000_000,
            value: 12_000_000,
            revenueYoY: 25.3,
            revenueMoM: 4.3,
            period: '2026-05',
          },
          revenue: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
          freshness: 'fresh',
          fetchedAt: '2026-06-07T02:30:00.000Z',
        })
      }
      return res.status(200).json({ data: [] })
    })

    try {
      for (const path of ['/api/mops-revenue', '/api/finmind']) {
        expect((await dispatch(`${INTERNAL_ORIGIN}${path}`)).status).toBe(401)
      }
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = normalizeFetchUrl(input)
        if (!/^http:\/\/127\.0\.0\.1:3000\/api\/(mops-revenue|finmind)\?/.test(url)) {
          return new Response(null, { status: 404 })
        }
        const response = await dispatch(input, init)
        calls.push({
          url,
          status: response.status,
          headers: new Headers(init?.headers),
          redirect: init?.redirect,
        })
        return response
      })
      const { generateDailyAnalysisForPortfolio } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const saveReport = vi.fn()

      const result = await generateDailyAnalysisForPortfolio('me', {
        now: RUN_AT_1430_TPE,
        origin: INTERNAL_ORIGIN,
        storage: createStorage(),
        history: [],
        loadMarketQuotes: vi.fn(async () => ({
          quotes: {
            8227: {
              price: 312,
              yesterday: 310,
              change: 2,
              changePct: 0.645,
            },
          },
          marketDate: '2026-06-05',
        })),
        loadMarketContext: vi.fn(async () => ''),
        fetchDossierData: vi.fn(async (code) => ({
          code,
          finmind: {
            institutional: [{ date: '2026-06-05', foreign: 100 }],
            valuation: [{ date: '2026-06-05', per: 20 }],
            margin: [{ date: '2026-06-05', marginBalance: 1000 }],
            shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
            datasets: {},
          },
        })),
        fetchMonthlyDossierData: vi.fn(async (code) => ({ code, finmind: {} })),
        requestAnalyze: vi.fn(async () => ({
          rawText: createAiText(),
          model: 'test-model',
          mode: 'non-stream',
        })),
        saveReport,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(result).toMatchObject({
        status: 'generated',
        analysisStatus: 'succeeded',
      })
      const mops = calls.find(({ url }) =>
        /^http:\/\/127\.0\.0\.1:3000\/api\/mops-revenue\?stockId=8227&year=2026&month=5$/.test(url)
      )
      const finmind = calls.find(({ url }) =>
        /^http:\/\/127\.0\.0\.1:3000\/api\/finmind\?dataset=revenue&code=8227&start_date=2026-05-01&end_date=2026-06-15$/.test(
          url
        )
      )
      expect(mops?.status).toBe(200)
      expect(finmind?.status).toBe(200)
      for (const { headers, redirect } of calls) {
        expect(headers.get('authorization')).toBe('Bearer revenue-test-only')
        expect(redirect).toBe('error')
      }
      expect(finmind.headers.get('accept')).toBe('application/json')

      const savedReport = saveReport.mock.calls[0][0]
      expect(
        savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.revenue
          .provenance
      ).toMatchObject({
        source: 'mops',
        period: '2026-05',
        freshness: 'fresh',
        fallbackRank: 0,
      })
      expect(savedReport.stockBreakdownRows[0].verdict).not.toMatch(/營收YoY缺|缺月營收 YoY/)
    } finally {
      globalThis.fetch = realFetch
      vi.unstubAllEnvs()
    }
  })

  it('does not add the internal bearer to other origins or paths', async () => {
    stubRevenueAuth()
    try {
      const { fetchMonthlyRevenueWithFallback } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }))
      const otherTargets = [
        'https://upstream.invalid/api/finmind?dataset=revenue',
        `${INTERNAL_ORIGIN}/api/other`,
      ]
      const init = { headers: new Headers({ Accept: 'application/json' }) }
      await fetchMonthlyRevenueWithFallback({
        code: '8227',
        year: 2026,
        month: 5,
        retries: 0,
        origin: INTERNAL_ORIGIN,
        fetchImpl,
        fetchMonthlyRevenueMultiSource: async (
          _code,
          _year,
          _month,
          { fetchImpl: fetchRevenue }
        ) => {
          for (const url of otherTargets) await fetchRevenue(url, init)
          return { freshness: 'unpublished' }
        },
      })
      expect(fetchImpl.mock.calls).toEqual(otherTargets.map((url) => [url, init]))
      expect(init.headers.has('authorization')).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('withholds the bearer when the caller overrides the revenue origin', async () => {
    stubRevenueAuth()
    try {
      const { fetchMonthlyRevenueWithFallback } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const origin = 'https://external.invalid'
      const calls = new Map()
      await fetchMonthlyRevenueWithFallback({
        code: '8227',
        year: 2026,
        month: 5,
        retries: 0,
        origin,
        fetchImpl: async (input, init) => {
          const url = new URL(normalizeFetchUrl(input))
          calls.set(`${url.origin}${url.pathname}`, new Headers(init?.headers).has('Authorization'))
          return new Response(null, { status: 404 })
        },
      })
      expect(calls).toEqual(
        new Map([
          [`${origin}/api/mops-revenue`, false],
          [`${origin}/api/finmind`, false],
        ])
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('authenticates both routes again on a prior-month retry and uses FinMind', async () => {
    stubRevenueAuth()
    try {
      const { fetchMonthlyRevenueWithFallback } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const dispatch = await guardedRevenueFetch(({ url }, res) => {
        if (url.pathname === '/api/mops-revenue') {
          return res.status(200).json({ source: 'MOPS', available: false, value: null })
        }
        const data =
          url.searchParams.get('start_date') === '2026-04-01'
            ? [{ revenue_year: 2026, revenue_month: 4, revenue: 272_523_000 }]
            : []
        return res.status(200).json({ data })
      })
      const statuses = new Map()
      const result = await fetchMonthlyRevenueWithFallback({
        code: '8227',
        year: 2026,
        month: 5,
        retries: 1,
        origin: INTERNAL_ORIGIN,
        fetchImpl: async (input, init) => {
          const url = new URL(normalizeFetchUrl(input))
          const res = await dispatch(input, init)
          const month = url.searchParams.get('month') || url.searchParams.get('start_date')
          statuses.set(`${url.pathname}:${month}`, res.status)
          return res
        },
      })
      expect(statuses).toEqual(
        new Map([
          ['/api/mops-revenue:5', 200],
          ['/api/finmind:2026-05-01', 200],
          ['/api/mops-revenue:4', 200],
          ['/api/finmind:2026-04-01', 200],
        ])
      )
      expect(result).toMatchObject({
        source: 'finmind',
        fallbackRank: 1,
        originalRequestedMonth: '2026-05',
        effectiveMonth: '2026-04',
        monthsBack: 1,
        value: { revenue: 272_523_000 },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('integration: 8227 fundamentals reach prompt with ROE/EPS/BS/CF', async () => {
    vi.resetModules()
    const calls = []
    const realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (urlOrRequest) => {
      const url = normalizeFetchUrl(urlOrRequest)
      calls.push(url)

      if (url.startsWith(`${INTERNAL_ORIGIN}/api/mops-revenue`)) {
        return new Response(
          JSON.stringify({
            source: 'MOPS',
            available: true,
            value: {
              revenue: 12_000_000,
              value: 12_000_000,
              revenueYoY: 25.3,
              revenueMoM: 4.3,
              period: '2026-05',
            },
            revenue: 12_000_000,
            revenueYoY: 25.3,
            revenueMoM: 4.3,
            period: '2026-05',
            freshness: 'fresh',
            fetchedAt: '2026-06-07T02:30:00.000Z',
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.startsWith(`${INTERNAL_ORIGIN}/api/finmind`)) {
        const parsed = new URL(url)
        const dataset = parsed.searchParams.get('dataset')
        const dataByDataset = {
          revenue: [
            {
              date: '2026-06-01',
              revenue_year: 2026,
              revenue_month: 5,
              revenue: 12_000_000,
              revenue_year_growth_rate: 25.3,
              revenue_month_growth_rate: 4.3,
            },
          ],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 2.5,
              Revenue: 1_000,
              GrossProfit: 500,
              NetIncome: 516_117_836_127,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              TotalAssets: 8_660_949_685_000,
              Liabilities: 2_728_560_764_000,
              Equity: 5_932_388_921_000,
              Liabilities_per: 31.5,
              Equity_per: 68.5,
            },
          ],
          cashFlow: [
            {
              date: '2026-03-31',
              NetCashInflowFromOperatingActivities: 698_976_265_000,
              CashProvidedByInvestingActivities: -356_853_756_000,
              CashFlowsProvidedFromFinancingActivities: -119_910_612_000,
              CashBalancesEndOfPeriod: 1_500_000_000_000,
            },
          ],
        }
        return new Response(
          JSON.stringify({
            success: true,
            source: 'finmind',
            fetchedAt: '2026-06-07T02:30:00.000Z',
            provenance: {
              source: 'finmind',
              freshness: 'fresh',
              fetchedAt: '2026-06-07T02:30:00.000Z',
            },
            data: dataByDataset[dataset] || [],
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      }

      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    try {
      const { generateDailyAnalysisForPortfolio } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const saveReport = vi.fn()
      const requestAnalyze = vi.fn(async () => ({
        rawText: createAiText({
          verdict: '巨有科技季財務 ROE 8.7% 且 EPS 2.5，搭配現金流轉強，明天看量能延續。',
          evidenceBullets: ['ROE 8.7%', 'EPS 2.5', '營業CF 699.0B'],
          missingData: [],
        }),
        model: 'test-model',
        mode: 'non-stream',
      }))

      const result = await generateDailyAnalysisForPortfolio('me', {
        now: RUN_AT_1430_TPE,
        origin: INTERNAL_ORIGIN,
        storage: createStorage(),
        history: [],
        loadMarketQuotes: vi.fn(async () => ({
          quotes: {
            8227: {
              price: 312,
              yesterday: 310,
              change: 2,
              changePct: 0.645,
            },
          },
          marketDate: '2026-06-05',
        })),
        loadMarketContext: vi.fn(async () => ''),
        fetchDossierData: vi.fn(async (code) => ({
          code,
          finmind: {
            institutional: [{ date: '2026-06-05', foreign: 100 }],
            valuation: [{ date: '2026-06-05', per: 20 }],
            margin: [{ date: '2026-06-05', marginBalance: 1000 }],
            shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
            datasets: {},
          },
        })),
        requestAnalyze,
        saveReport,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(result).toMatchObject({
        status: 'generated',
        analysisStatus: 'succeeded',
      })
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/\/api\/finmind\?dataset=financials&code=8227/),
          expect.stringMatching(/\/api\/finmind\?dataset=balanceSheet&code=8227/),
          expect.stringMatching(/\/api\/finmind\?dataset=cashFlow&code=8227/),
        ])
      )

      const prompt = requestAnalyze.mock.calls[0][0].userPrompt
      expect(prompt).toContain('季財務 2026Q1 季EPS=2.5 單季ROE=8.7%')
      expect(prompt).toContain('資產負債表 2026Q1 總資產=8.66T 股東權益=5.93T')
      expect(prompt).toContain('股東權益比=68.5%')
      expect(prompt).toContain('現金流量表 2026Q1 營業CF=699.0B 投資CF=-356.9B 融資CF=-119.9B')
      expect(prompt).not.toContain('總資產=86.6T')
      expect(prompt).not.toMatch(/缺ROE資料|無 EPS 可用|無EPS|缺季財報/)

      const savedReport = saveReport.mock.calls[0][0]
      const trace = savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric
      expect(trace.financials).toMatchObject({
        source: 'finmind',
        period: '2026Q1',
        value: { eps: 2.5, roe: 8.7 },
      })
      expect(trace.balanceSheet.value).toMatchObject({
        totalAssets: 8_660_949_685_000,
        totalLiabilities: 2_728_560_764_000,
        shareholderEquity: 5_932_388_921_000,
        debtRatio: 31.5,
        equityRatio: 68.5,
      })
      expect(trace.cashFlow.value).toMatchObject({
        operatingCF: 698_976_265_000,
        investingCF: -356_853_756_000,
        financingCF: -119_910_612_000,
        cashEndOfPeriod: 1_500_000_000_000,
      })
      const row = savedReport.stockBreakdownRows.find((entry) => entry.code === '8227')
      expect(row?.verdict).toContain('ROE 8.7%')
      expect(row?.verdict).not.toMatch(/AI ?不確定|無 EPS 可用|缺季財報/)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('e2e: cron prompt equityRatio-only balance sheet row is not flagged unpublished', async () => {
    vi.resetModules()
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText({
        verdict: '巨有科技股東權益比已有揭露，但資產負債細項尚缺。',
        evidenceBullets: ['股東權益比 68.5%', '缺總資產/總負債/股東權益/負債比'],
        missingData: [],
      }),
      model: 'test-model',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: INTERNAL_ORIGIN,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          8227: {
            price: 312,
            yesterday: 310,
            change: 2,
            changePct: 0.645,
          },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
          datasets: {},
        },
      })),
      fetchMonthlyDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 1.2,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 100,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              TotalAssets: null,
              Liabilities: null,
              Equity: null,
              Liabilities_per: null,
              Equity_per: 68.5,
            },
          ],
          cashFlow: [],
          datasets: {},
        },
      })),
      fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
        source: 'MOPS',
        available: true,
        value: {
          revenue: 12_000_000,
          value: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
        },
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        freshness: 'fresh',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      })),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })

    const prompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(prompt).toContain('資產負債表 2026Q1 股東權益比=68.5%')
    expect(prompt).toContain('缺總資產/總負債/股東權益/負債比')
    expect(prompt).not.toContain('資產負債表 unpublished')
    expect(prompt).not.toContain('資產負債表 unpublished · 已過 2026-05-15 公布期限')

    const savedReport = saveReport.mock.calls[0][0]
    const trace = savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric
    expect(trace.balanceSheet.value).toMatchObject({
      totalAssets: null,
      totalLiabilities: null,
      shareholderEquity: null,
      debtRatio: null,
      equityRatio: 68.5,
    })
  })

  it('e2e: cron prompt cashEnd-only row is not flagged unpublished', async () => {
    vi.resetModules()
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText({
        verdict: '巨有科技期末現金仍有揭露，但三項現金流量明細尚缺。',
        evidenceBullets: ['期末現金 1.5T', '缺營業CF/投資CF/融資CF'],
        missingData: [],
      }),
      model: 'test-model',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: INTERNAL_ORIGIN,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          8227: {
            price: 312,
            yesterday: 310,
            change: 2,
            changePct: 0.645,
          },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
          datasets: {},
        },
      })),
      fetchMonthlyDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 1.2,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 100,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              TotalAssets: 2000,
              Liabilities: 1000,
              Equity: 1000,
            },
          ],
          cashFlow: [
            {
              date: '2026-03-31',
              NetCashInflowFromOperatingActivities: null,
              CashProvidedByInvestingActivities: null,
              CashFlowsProvidedFromFinancingActivities: null,
              CashBalancesEndOfPeriod: 1_500_000_000_000,
            },
          ],
          datasets: {},
        },
      })),
      fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
        source: 'MOPS',
        available: true,
        value: {
          revenue: 12_000_000,
          value: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
        },
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        freshness: 'fresh',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      })),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })

    const prompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(prompt).toContain('現金流量表 2026Q1 期末現金=1.5T')
    expect(prompt).toContain('缺營業CF/投資CF/融資CF')
    expect(prompt).not.toContain('現金流量表 unpublished')
    expect(prompt).not.toContain('現金流量表 unpublished · 已過 2026-05-15 公布期限')

    const savedReport = saveReport.mock.calls[0][0]
    const trace = savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric
    expect(trace.cashFlow.value).toMatchObject({
      operatingCF: null,
      investingCF: null,
      financingCF: null,
      cashEndOfPeriod: 1_500_000_000_000,
    })
  })

  it('preserves ROE period-mismatch provenance through saved analysisTrace', async () => {
    vi.resetModules()
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText({
        verdict: '巨有科技 EPS 2.5，ROE 因財報與資產負債表季度不一致暫不顯示。',
        evidenceBullets: ['EPS 2.5', 'ROE period mismatch'],
        missingData: [],
      }),
      model: 'test-model',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: INTERNAL_ORIGIN,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          8227: {
            price: 312,
            yesterday: 310,
            change: 2,
            changePct: 0.645,
          },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
          datasets: {},
        },
      })),
      fetchMonthlyDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
          financials: [
            {
              date: '2025-12-31',
              quarter: '2025Q4',
              EPS: 2.5,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 516_117_836_127,
            },
          ],
          balanceSheet: [
            {
              date: '2026-03-31',
              TotalAssets: 8_660_949_685_000,
              Liabilities: 2_728_560_764_000,
              Equity: 5_932_388_921_000,
            },
          ],
          cashFlow: [
            {
              date: '2026-03-31',
              NetCashInflowFromOperatingActivities: 698_976_265_000,
              CashProvidedByInvestingActivities: -356_853_756_000,
              CashFlowsProvidedFromFinancingActivities: -119_910_612_000,
            },
          ],
          datasets: {},
        },
      })),
      fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
        source: 'MOPS',
        available: true,
        value: {
          revenue: 12_000_000,
          value: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
        },
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        freshness: 'fresh',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      })),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })

    const prompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(prompt).toMatch(/ROE 不可計算/)
    expect(prompt).toContain('2025Q4 淨利')
    expect(prompt).toContain('2026Q1 股東權益')
    expect(prompt).toContain('季別不對齊')

    const savedReport = saveReport.mock.calls[0][0]
    const financialsTrace =
      savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.financials
    expect(financialsTrace).toMatchObject({
      source: 'finmind',
      period: '2025Q4',
      value: { eps: 2.5, roe: null },
    })
    expect(financialsTrace.value.provenance.roe).toMatchObject({
      suppressedReason: 'period_mismatch',
      finQuarter: '2025Q4',
      bsQuarter: '2026Q1',
    })
  })

  it('e2e: cron prompt explains ROE when balanceSheet is missing', async () => {
    vi.resetModules()
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText({
        verdict: '巨有科技 EPS 1.2，資產負債表尚未公布，所以 ROE 暫不顯示。',
        evidenceBullets: ['EPS 1.2', '資產負債表未公布'],
        missingData: [],
      }),
      model: 'test-model',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: INTERNAL_ORIGIN,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          8227: {
            price: 312,
            yesterday: 310,
            change: 2,
            changePct: 0.645,
          },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
          datasets: {},
        },
      })),
      fetchMonthlyDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
          financials: [
            {
              date: '2026-03-31',
              quarter: '2026Q1',
              EPS: 1.2,
              Revenue: 1000,
              GrossProfit: 500,
              NetIncome: 100,
            },
          ],
          balanceSheet: [],
          cashFlow: [],
          datasets: {},
        },
      })),
      fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
        source: 'MOPS',
        available: true,
        value: {
          revenue: 12_000_000,
          value: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
        },
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        freshness: 'fresh',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      })),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })

    const prompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(prompt).toMatch(/ROE 不可計算/)
    expect(prompt).toContain('2026Q1 財報已公布')
    expect(prompt).toContain('資產負債表未公布')

    const savedReport = saveReport.mock.calls[0][0]
    const financialsTrace =
      savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.financials
    expect(financialsTrace).toMatchObject({
      source: 'finmind',
      period: '2026Q1',
      value: { eps: 1.2, roe: null },
    })
    expect(financialsTrace.value.provenance.roe).toMatchObject({
      suppressedReason: 'missing_balance_sheet',
      finQuarter: '2026Q1',
    })
  })

  it.each([
    [
      'missing_net_income',
      { NetIncome: null, EPS: 1.2 },
      { TotalAssets: 2000, Liabilities: 1000, Equity: 1000 },
      '淨利欄缺',
    ],
    [
      'missing_equity',
      { NetIncome: 100, EPS: 1.2 },
      { TotalAssets: 2000, Liabilities: 1000, Equity: null },
      '資產負債表股東權益欄缺',
    ],
    [
      'nonpositive_equity',
      { NetIncome: 100, EPS: 1.2 },
      { TotalAssets: 2000, Liabilities: 2500, Equity: -500 },
      '股東權益為負',
    ],
  ])('e2e: cron prompt explains %s ROE suppression', async (reason, fin, bs, expectedText) => {
    vi.resetModules()
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText({
        verdict: `巨有科技 EPS 1.2，ROE 因${expectedText}暫不顯示。`,
        evidenceBullets: ['EPS 1.2', expectedText],
        missingData: [],
      }),
      model: 'test-model',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: INTERNAL_ORIGIN,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          8227: {
            price: 312,
            yesterday: 310,
            change: 2,
            changePct: 0.645,
          },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
          datasets: {},
        },
      })),
      fetchMonthlyDossierData: vi.fn(async (code) => ({
        code,
        finmind: {
          revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
          financials: [
            {
              ...fin,
              date: '2026-03-31',
              quarter: '2026Q1',
              Revenue: 1000,
              GrossProfit: 500,
            },
          ],
          balanceSheet: [
            {
              ...bs,
              date: '2026-03-31',
              quarter: '2026Q1',
            },
          ],
          cashFlow: [],
          datasets: {},
        },
      })),
      fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
        source: 'MOPS',
        available: true,
        value: {
          revenue: 12_000_000,
          value: 12_000_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period: '2026-05',
        },
        revenue: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        freshness: 'fresh',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      })),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })

    const prompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(prompt).toMatch(/ROE 不可計算/)
    expect(prompt).toContain(expectedText)

    const savedReport = saveReport.mock.calls[0][0]
    const financialsTrace =
      savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.financials
    expect(financialsTrace).toMatchObject({
      source: 'finmind',
      period: '2026Q1',
      value: { eps: 1.2, roe: null },
    })
    expect(financialsTrace.value.provenance.roe).toMatchObject({
      suppressedReason: reason,
      finQuarter: '2026Q1',
    })
  })

  it('e2e: fallback prompt contains requested and effective revenue months when target is unpublished', async () => {
    vi.resetModules()
    const calls = []
    const realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (urlOrRequest) => {
      const url = normalizeFetchUrl(urlOrRequest)
      calls.push(url)

      if (url.startsWith(`${INTERNAL_ORIGIN}/api/mops-revenue`)) {
        const parsed = new URL(url)
        const period = `${parsed.searchParams.get('year')}-${String(
          parsed.searchParams.get('month')
        ).padStart(2, '0')}`

        if (period === '2026-05') {
          return new Response(
            JSON.stringify({
              source: 'MOPS',
              available: false,
              value: null,
              revenue: null,
              revenueYoY: null,
              revenueMoM: null,
              period,
              freshness: 'unpublished',
              reason: 'mops-empty',
              fetchedAt: '2026-06-07T02:30:00.000Z',
            }),
            { headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (period === '2026-04') {
          return new Response(
            JSON.stringify({
              source: 'MOPS',
              available: true,
              value: {
                revenue: 272_523_000,
                value: 272_523_000,
                revenueYoY: 25.3,
                revenueMoM: 79.7,
                period,
              },
              revenue: 272_523_000,
              revenueYoY: 25.3,
              revenueMoM: 79.7,
              period,
              freshness: 'fresh',
              fetchedAt: '2026-05-10T11:00:00.000Z',
            }),
            { headers: { 'Content-Type': 'application/json' } }
          )
        }
      }

      if (url.startsWith(`${INTERNAL_ORIGIN}/api/finmind`)) {
        const parsed = new URL(url)
        const startDate = parsed.searchParams.get('start_date')
        const data =
          startDate === '2026-04-01'
            ? [
                {
                  revenue_year: 2026,
                  revenue_month: 4,
                  revenue: 272_523_000,
                  revenue_year_growth_rate: 25.3,
                  revenue_month_growth_rate: 79.7,
                  date: '2026-05-10',
                },
              ]
            : []
        return new Response(JSON.stringify({ data }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }

      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    try {
      const { generateDailyAnalysisForPortfolio } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const saveReport = vi.fn()
      const requestAnalyze = vi.fn(async () => ({
        rawText: createAiText({
          verdict: '外資5日小幅買超90,211，但僅4月營收且PER81偏高，AI不確定，按計畫檢查。',
          evidenceBullets: ['今日 +1.8%', '營收僅至4月'],
          missingData: ['5月營收'],
        }),
        model: 'test-model',
        mode: 'non-stream',
      }))

      const result = await generateDailyAnalysisForPortfolio('me', {
        now: RUN_AT_1430_TPE,
        origin: INTERNAL_ORIGIN,
        storage: createStorage(),
        history: [],
        loadMarketQuotes: vi.fn(async () => ({
          quotes: {
            8227: {
              price: 312,
              yesterday: 310,
              change: 2,
              changePct: 0.645,
            },
          },
          marketDate: '2026-06-05',
        })),
        loadMarketContext: vi.fn(async () => ''),
        fetchDossierData: vi.fn(async (code) => ({
          code,
          finmind: {
            institutional: [{ date: '2026-06-05', foreign: 100 }],
            valuation: [{ date: '2026-06-05', per: 20 }],
            margin: [{ date: '2026-06-05', marginBalance: 1000 }],
            shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
            datasets: {},
          },
        })),
        fetchMonthlyDossierData: vi.fn(async (code) => ({ code, finmind: {} })),
        requestAnalyze,
        saveReport,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(result).toMatchObject({
        status: 'generated',
        analysisStatus: 'succeeded',
      })
      expect(calls).toContainEqual(
        expect.stringMatching(
          /^http:\/\/127\.0\.0\.1:3000\/api\/mops-revenue\?stockId=8227&year=2026&month=5$/
        )
      )
      expect(calls).toContainEqual(
        expect.stringMatching(
          /^http:\/\/127\.0\.0\.1:3000\/api\/mops-revenue\?stockId=8227&year=2026&month=4$/
        )
      )

      const prompt = requestAnalyze.mock.calls[0][0].userPrompt
      const fallbackLine = prompt.match(
        /8227 巨有科技｜(?<revenueText>月營收 2026-05 publish window 6\/1-10 · 以 2026-04 \(revenue=272523000, YoY=25\.3%, MoM=79\.7%\) 為最新)｜/
      )
      expect(fallbackLine?.groups).toEqual({
        revenueText:
          '月營收 2026-05 publish window 6/1-10 · 以 2026-04 (revenue=272523000, YoY=25.3%, MoM=79.7%) 為最新',
      })
      expect(fallbackLine?.groups?.revenueText).not.toMatch(
        /營收YoY缺|缺月營收 YoY|月營收[:：]\s*暫?無資料/
      )

      const savedReport = saveReport.mock.calls[0][0]
      const revenueTrace =
        savedReport.analysisTrace.steps.fundamentalHydration.byCode['8227'].byMetric.revenue
      expect(revenueTrace).toMatchObject({
        source: 'mops',
        period: '2026-04',
        freshness: 'fresh',
        value: 272_523_000,
        originalRequestedMonth: '2026-05',
        effectiveMonth: '2026-04',
        monthsBack: 1,
        revenueYoY: 25.3,
        revenueMoM: 79.7,
      })
      expect(revenueTrace.provenance).toMatchObject({
        source: 'mops',
        period: '2026-04',
        value: 272_523_000,
        originalRequestedMonth: '2026-05',
        effectiveMonth: '2026-04',
        monthsBack: 1,
      })
      const row = savedReport.stockBreakdownRows.find((entry) => entry.code === '8227')
      expect(row?.missingData).not.toContain('最新月營收')
      expect(row?.missingData).not.toContain('營收YoY')
      expect(row?.missingData).toContain('5月營收')
      expect(row?.verdict).not.toMatch(/AI ?不確定|資料有限/)
      expect(row?.verdict).toBe('外資5日小幅買超90,211，但僅4月營收且PER81偏高，按計畫檢查。')
      expect(row?.rawVerdict).toContain('AI不確定')
      expect(row?.qualityWarning).toContain('AI不確定')
      expect(savedReport.analysisTrace.steps.qualityWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: 'verdict',
            code: '8227',
            hits: expect.arrayContaining(['AI不確定']),
          }),
        ])
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

// This composes a remote prefix reader with the existing LOCAL selector seam.
// The default non-local cron handler uses a different reader; no remote-handler claim.
describe('daily-portfolio-state-corrupt/remote-reader-seam', () => {
  it.each(['{bad', 'null'])(
    'propagates real remote bytes %s through build/walkback/generate without older fallback or portfolio work',
    async (raw) => {
      const { generateDailyAnalyses, loadLatestLocalStorageSnapshot } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const { readSnapshotPortfolioStateObject } =
        await import('../../../api/_lib/snapshot-portfolio-state-store.js')
      const { RemoteCorruptError } = await import('../../../api/_lib/store-read-errors.js')
      const dates = ['2026-06-15', '2026-06-12'] // Mon target, Fri valid fallback fixture.
      const paths = [
        'holdings.json',
        'tradeLog.json',
        'targets.json',
        'fundamentals.json',
        'newsEvents.json',
      ]
      const items = dates.flatMap((date) =>
        paths.map((file) => ({
          key: `snapshot/portfolio-state/${date}/me/${file}`,
          uploadedAt: `${date}T06:25:00.000Z`,
        }))
      )
      const readKeys = []
      let parseError
      const getImpl = vi.fn(async (key) => {
        readKeys.push(key)
        const bytes =
          key.endsWith('/holdings.json') && key.includes('/2026-06-15/')
            ? raw
            : key.endsWith('/holdings.json')
              ? '[{"code":"2330","qty":1,"price":600}]'
              : '{}'
        return { stream: new Response(bytes).body }
      })
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
      const generatePortfolio = vi.fn()
      const writes = vi.fn()
      const error = await generateDailyAnalyses({
        token: 'fixture',
        mode: 'ai',
        now: new Date('2026-06-15T06:30:00.000Z'),
        logger,
        loadActivePortfolioIdsFn: async () => ['me'],
        loadHistory: async () => [],
        readLastSuccessImpl: async () => null,
        writeLastSuccessImpl: writes,
        generatePortfolio,
        loadLatestSnapshot: (o) =>
          loadLatestLocalStorageSnapshot({
            ...o,
            storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false },
            listSnapshotPortfolioStateObjectsImpl: async () => ({ items, hasMore: false }),
            readSnapshotPortfolioStateObjectImpl: async (key) => {
              try {
                return await readSnapshotPortfolioStateObject(key, {
                  token: 'fixture',
                  getImpl,
                  storagePolicyOverride: {
                    primary: 'vercel',
                    shadowRead: false,
                    shadowWrite: false,
                  },
                })
              } catch (error) {
                parseError = error
                throw error
              }
            },
          }),
      }).catch((e) => e)
      expect(error).toBeInstanceOf(RemoteCorruptError)
      expect(error).toBe(parseError)
      if (raw === 'null') expect(error.cause.code).toBe('STORED_NULL_PAYLOAD')
      expect(logger.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          errorCode: 'SNAPSHOT_READ_ERROR',
          cause: error,
          failedDate: '2026-06-15',
        })
      )
      expect(readKeys).toContain('snapshot/portfolio-state/2026-06-15/me/holdings.json')
      expect(readKeys.some((key) => key.includes('/2026-06-12/'))).toBe(false)
      expect(generatePortfolio).not.toHaveBeenCalled()
      // Attempt/running IO is allowed; terminal failure marker is proven by local-production.
      expect(writes.mock.calls.every((call) => call[2].lastAttemptStatus === 'running')).toBe(true)
    }
  )
})
