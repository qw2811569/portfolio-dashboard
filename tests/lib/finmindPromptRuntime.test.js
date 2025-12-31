import { describe, expect, it, vi } from 'vitest'
import {
  FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
  FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS,
  FINMIND_PROMPT_DATASET_KEYS,
  FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS,
  hasFinMindPromptData,
  hydrateDossiersWithFinMind,
  getFinMindPromptKeyCoverage,
  getMissingPromptKeysByCode,
  resolveConfirmationRequirement,
  resolveFinMindDailyConfirmationMarketDate,
  summarizeFinMindDailyConfirmation,
  summarizeFinMindPromptDatasets,
} from '../../src/lib/finmindPromptRuntime.js'

describe('lib/finmindPromptRuntime', () => {
  it('FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS contains revenue/financials/balanceSheet/cashFlow', () => {
    expect(FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS).toEqual([
      'revenue',
      'financials',
      'balanceSheet',
      'cashFlow',
    ])
  })

  it('FINMIND_PROMPT_DATASET_KEYS keeps the eight-key frontend prompt coverage contract', () => {
    expect(new Set(FINMIND_PROMPT_DATASET_KEYS)).toEqual(
      new Set([
        ...FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
        'revenue',
        'financials',
        'balanceSheet',
        'cashFlow',
      ])
    )
    expect(FINMIND_PROMPT_DATASET_KEYS).toContain('financials')
  })

  it('keeps daily confirmation required datasets separate from best-effort shareholding', () => {
    expect(FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS).toEqual([
      'institutional',
      'valuation',
      'margin',
    ])
    expect(FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS).not.toContain('shareholding')
  })

  it('summarizes the eight FinMind prompt datasets', () => {
    const summary = summarizeFinMindPromptDatasets({
      institutional: [{}, {}],
      valuation: [{}],
      margin: [],
      revenue: [{}],
      financials: [{}],
      balanceSheet: [{}],
      cashFlow: [],
      shareholding: [{}, {}],
    })

    expect(summary).toMatchObject({
      institutional: 2,
      valuation: 1,
      margin: 0,
      revenue: 1,
      financials: 1,
      balanceSheet: 1,
      cashFlow: 0,
      shareholding: 2,
      availableCount: 6,
      missingCount: 2,
    })
    expect(hasFinMindPromptData({ revenue: [{}] })).toBe(true)
    expect(hasFinMindPromptData(null)).toBe(false)
  })

  it('hydrates only missing prompt keys and keeps existing partial dossier data', async () => {
    const fetchStockDossierData = vi.fn(async (code) => {
      if (code === '2308') {
        return {
          institutional: [{ code: '2308' }],
          valuation: [{ per: 18 }],
          margin: [{ marginBalance: 1200 }],
          financials: [{ EPS: 2.5 }],
          balanceSheet: [{ totalAssets: 52000 }],
          cashFlow: [{ operatingCF: 18000 }],
        }
      }

      return {
        institutional: [{ code }],
        margin: [{ marginBalance: 1100 }],
        cashFlow: [{ operatingCF: 16000 }],
        valuation: [{ per: 17 }],
        financials: [{ EPS: 1.8 }],
      }
    })

    const originalMap = new Map([
      [
        '2308',
        {
          code: '2308',
          finmind: {
            revenue: [{ revenueMonth: '2026/03' }],
            shareholding: [{ foreignShareRatio: 61.5 }],
          },
        },
      ],
      ['2330', { code: '2330', finmind: { valuation: [{ per: 15 }] } }],
    ])

    const hydrated = await hydrateDossiersWithFinMind({
      codes: ['2308', '2330'],
      dossierByCode: originalMap,
      fetchStockDossierData,
      fetchOptions: { forceFresh: true, datasetKeys: FINMIND_PROMPT_DATASET_KEYS },
      logger: vi.fn(),
    })

    expect(fetchStockDossierData).toHaveBeenCalledTimes(2)
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2308',
      expect.objectContaining({
        forceFresh: true,
        datasetKeys: [
          'institutional',
          'valuation',
          'margin',
          'financials',
          'balanceSheet',
          'cashFlow',
        ],
      })
    )
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        forceFresh: true,
        datasetKeys: [
          'institutional',
          'margin',
          'revenue',
          'financials',
          'balanceSheet',
          'cashFlow',
          'shareholding',
        ],
      })
    )
    expect(hydrated.dossierByCode.get('2308')?.finmind).toMatchObject({
      revenue: [expect.objectContaining({ revenueMonth: '2026/03' })],
      shareholding: [expect.objectContaining({ foreignShareRatio: 61.5 })],
      institutional: [expect.objectContaining({ code: '2308' })],
      valuation: [expect.objectContaining({ per: 18 })],
      margin: [expect.objectContaining({ marginBalance: 1200 })],
      financials: [expect.objectContaining({ EPS: 2.5 })],
      balanceSheet: [expect.objectContaining({ totalAssets: 52000 })],
      cashFlow: [expect.objectContaining({ operatingCF: 18000 })],
    })
    expect(hydrated.coverageByKey).toMatchObject({
      institutional: { hit: true },
      valuation: { hit: true },
      margin: { hit: true },
      revenue: { hit: true },
      financials: { hit: true },
      balanceSheet: { hit: true },
      cashFlow: { hit: true },
      shareholding: { hit: true },
    })
  })

  it('does not fetch when requested dossiers already have all 8 prompt keys', async () => {
    const fetchStockDossierData = vi.fn(async () => ({ datasets: {} }))
    const hydrated = await hydrateDossiersWithFinMind({
      codes: ['2308', '2330'],
      dossierByCode: new Map([
        [
          '2308',
          {
            code: '2308',
            finmind: {
              institutional: [{ code: '2308' }],
              valuation: [{ per: 18 }],
              margin: [{ marginBalance: 1200 }],
              revenue: [{ revenueMonth: '2026/03' }],
              financials: [{ EPS: 2.5 }],
              balanceSheet: [{ totalAssets: 52000 }],
              cashFlow: [{ operatingCF: 18000 }],
              shareholding: [{ foreignShareRatio: 61.5 }],
            },
          },
        ],
        [
          '2330',
          {
            code: '2330',
            finmind: {
              institutional: [{ code: '2330' }],
              valuation: [{ per: 17 }],
              margin: [{ marginBalance: 1100 }],
              revenue: [{ revenueMonth: '2026/02' }],
              financials: [{ EPS: 1.8 }],
              balanceSheet: [{ totalAssets: 42000 }],
              cashFlow: [{ operatingCF: 9000 }],
              shareholding: [{ foreignShareRatio: 60.5 }],
            },
          },
        ],
      ]),
      fetchStockDossierData,
      fetchOptions: { forceFresh: true },
      logger: vi.fn(),
    })

    expect(fetchStockDossierData).not.toHaveBeenCalled()
    expect(hydrated.missingCodes).toEqual([])
    expect(hydrated.coverageByKey).toMatchObject({
      institutional: { hit: true },
      valuation: { hit: true },
      margin: { hit: true },
      revenue: { hit: true },
      financials: { hit: true },
      balanceSheet: { hit: true },
      cashFlow: { hit: true },
      shareholding: { hit: true },
    })
  })

  it('promotes raw FinMind cache into canonical fundamentals when all prompt keys hit without fetch', async () => {
    const fetchStockDossierData = vi.fn(async () => ({ datasets: {} }))
    const hydrated = await hydrateDossiersWithFinMind({
      codes: ['8227'],
      dossierByCode: new Map([
        [
          '8227',
          {
            code: '8227',
            fundamentals: {},
            finmind: {
              institutional: [{ date: '2026-06-05', foreign: 100 }],
              valuation: [{ date: '2026-06-05', per: 20 }],
              margin: [{ date: '2026-06-05', marginBalance: 1000 }],
              revenue: [{ revenueYear: 2026, revenueMonth: 5, revenue: 12_000_000 }],
              financials: [
                {
                  date: '2026-03-31',
                  quarter: '2026Q1',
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
              shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
            },
          },
        ],
      ]),
      fetchStockDossierData,
      fetchOptions: { forceFresh: true, datasetKeys: FINMIND_PROMPT_DATASET_KEYS },
      logger: vi.fn(),
    })

    expect(fetchStockDossierData).not.toHaveBeenCalled()
    expect(hydrated.missingCodes).toEqual([])
    const fundamentals = hydrated.dossierByCode.get('8227')?.fundamentals
    expect(fundamentals?.quarterly).toMatchObject({
      period: '2026Q1',
      eps: 2.5,
      roe: 8.7,
      source: 'finmind',
    })
    expect(fundamentals?.balanceSheet?.[0]).toMatchObject({
      quarter: '2026Q1',
      totalAssets: 8_660_949_685_000,
      shareholderEquity: 5_932_388_921_000,
    })
    expect(fundamentals?.cashFlow?.[0]).toMatchObject({
      quarter: '2026Q1',
      operatingCF: 698_976_265_000,
      cashEndOfPeriod: 1_500_000_000_000,
    })
  })

  it('re-fetches all 8 prompt keys when dossier is missing all prompt datasets', async () => {
    const fetchStockDossierData = vi
      .fn()
      .mockResolvedValue({
        institutional: [{ code: '2308' }],
        valuation: [{ per: 18 }],
        margin: [{ marginBalance: 1200 }],
        revenue: [{ revenueMonth: '2026/03' }],
        financials: [{ EPS: 2.5 }],
        balanceSheet: [{ totalAssets: 52000 }],
        cashFlow: [{ operatingCF: 18000 }],
        shareholding: [{ foreignShareRatio: 61.5 }],
      })
      .mockResolvedValue({
        institutional: [{ code: '2330' }],
        valuation: [{ per: 17 }],
        margin: [{ marginBalance: 1100 }],
        revenue: [{ revenueMonth: '2026/02' }],
        financials: [{ EPS: 1.8 }],
        balanceSheet: [{ totalAssets: 42000 }],
        cashFlow: [{ operatingCF: 9000 }],
        shareholding: [{ foreignShareRatio: 60.5 }],
      })

    const hydrated = await hydrateDossiersWithFinMind({
      codes: ['2308', '2330'],
      dossierByCode: new Map([
        ['2308', { code: '2308', finmind: {} }],
        ['2330', { code: '2330', finmind: {} }],
      ]),
      fetchStockDossierData,
      fetchOptions: { forceFresh: true, datasetKeys: FINMIND_PROMPT_DATASET_KEYS },
      logger: vi.fn(),
    })

    expect(fetchStockDossierData).toHaveBeenCalledTimes(2)
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2308',
      expect.objectContaining({
        forceFresh: true,
        datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
      })
    )
    expect(fetchStockDossierData).toHaveBeenCalledWith(
      '2330',
      expect.objectContaining({
        forceFresh: true,
        datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
      })
    )
    expect(hydrated.missingCodes).toEqual([])
    expect(hydrated.coverageByKey).toMatchObject({
      institutional: { hit: true },
      valuation: { hit: true },
      margin: { hit: true },
      revenue: { hit: true },
      financials: { hit: true },
      balanceSheet: { hit: true },
      cashFlow: { hit: true },
      shareholding: { hit: true },
    })
  })

  it('extracts per-code missing prompt keys before fetch', () => {
    expect(
      getMissingPromptKeysByCode(
        new Map([
          ['2308', { finmind: { revenue: [{}], shareholding: [{}] } }],
          ['2330', { finmind: { valuation: [{}] } }],
        ]),
        ['2308', '2330', 'empty']
      )
    ).toEqual({
      2308: ['institutional', 'valuation', 'margin', 'financials', 'balanceSheet', 'cashFlow'],
      2330: [
        'institutional',
        'margin',
        'revenue',
        'financials',
        'balanceSheet',
        'cashFlow',
        'shareholding',
      ],
    })
  })

  it('computes per-key FinMind prompt coverage', () => {
    expect(
      getFinMindPromptKeyCoverage([
        { finmind: { revenue: [{ revenueMonth: '2026/03' }], valuation: [{ per: 2 }] } },
        { finmind: { revenue: [], margin: [{ marginBalance: 100 }] } },
      ])
    ).toMatchObject({
      institutional: { hit: false },
      valuation: { hit: true },
      margin: { hit: true },
      revenue: { hit: true },
      financials: { hit: false },
      balanceSheet: { hit: false },
      cashFlow: { hit: false },
      shareholding: { hit: false },
    })
  })

  it('hydrates FinMind state envelopes without dropping quota metadata', async () => {
    const fetchStockDossierData = vi.fn(async () => ({
      data: {
        institutional: [{ code: '2308', date: '2026-04-11' }],
        valuation: [],
        margin: [],
        revenue: [],
        balanceSheet: [],
        cashFlow: [],
        shareholding: [],
      },
      datasets: {
        institutional: {
          data: [{ code: '2308', date: '2026-04-11' }],
          degraded: true,
          degradedMeta: { reason: 'quota-exceeded', recoveredFromCache: true },
          source: 'cache-quota-fallback',
          freshness: 'stale-fallback',
        },
      },
      degraded: true,
      error: { reason: 'quota-exceeded', message: 'quota upper limit reached' },
    }))

    const hydrated = await hydrateDossiersWithFinMind({
      codes: ['2308'],
      dossierByCode: new Map([['2308', { code: '2308', finmind: null }]]),
      fetchStockDossierData,
    })

    const dossier = hydrated.dossierByCode.get('2308')
    expect(dossier.finmind.datasets.institutional.degradedMeta).toMatchObject({
      reason: 'quota-exceeded',
      recoveredFromCache: true,
    })
    expect(dossier.finmindDegraded).toMatchObject({ reason: 'quota-exceeded' })
    expect(dossier.sources.finmind.degradedMeta).toMatchObject({ reason: 'quota-exceeded' })
  })

  it('summarizes whether FinMind daily datasets are confirmed for the target market date', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [{ date: '2026-04-11' }],
            shareholding: [{ date: '2026-04-11' }],
          },
        },
        {
          code: '2454',
          finmind: {
            institutional: [{ date: '2026-04-10' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [],
            shareholding: [{ date: '2026-04-09' }],
          },
        },
      ],
      '2026/04/11'
    )

    expect(summary).toMatchObject({
      expectedMarketDate: '2026-04-11',
      totalHoldings: 2,
      totalDatasets: 8,
      confirmedDatasets: 5,
      fullyConfirmedCount: 1,
      status: 'preliminary',
      pendingCodes: ['2454'],
    })
    expect(summary.coverage[1]).toMatchObject({
      code: '2454',
      confirmedCount: 1,
      fullyConfirmed: false,
      datasets: {
        institutional: { latestDate: '2026-04-10', status: 'stale' },
        valuation: { latestDate: '2026-04-11', status: 'confirmed' },
        margin: { latestDate: null, status: 'missing' },
        shareholding: { latestDate: '2026-04-09', status: 'stale' },
      },
    })
  })

  it('treats official shareholding adapter rows as confirmed when the date matches', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          finmind: {
            institutional: [{ date: '2026-05-11' }],
            valuation: [{ date: '2026-05-11' }],
            margin: [{ date: '2026-05-11' }],
            shareholding: [
              {
                date: '2026-05-11',
                stockName: '台積電',
                foreignShares: 18308634888,
                foreignRemainingShares: 7623889633,
                foreignShareRatio: 70.6,
                foreignRemainRatio: 29.39,
                foreignUpperLimitRatio: 100,
                sharesIssued: 25932524521,
                declaredAt: '2025-11-25',
                note: null,
              },
            ],
          },
        },
      ],
      '2026-05-11'
    )

    expect(summary).toMatchObject({
      status: 'confirmed',
      pendingCodes: [],
      coverage: [
        expect.objectContaining({
          code: '2330',
          datasets: expect.objectContaining({
            shareholding: { latestDate: '2026-05-11', status: 'confirmed' },
          }),
        }),
      ],
    })
  })

  it('confirms the daily core when shareholding is missing but required datasets are current', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-05-11', foreign: 120 }],
            valuation: [{ date: '2026-05-11', per: 18.2 }],
            margin: [{ date: '2026-05-11', marginBalance: 1200 }],
            shareholding: [],
          },
        },
      ],
      '2026-05-11',
      { now: '2026-05-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'confirmed',
      coreConfirmed: true,
      fullConfirmed: false,
      confirmedDatasets: 3,
      applicableDatasets: 4,
      requiredConfirmedDatasets: 3,
      requiredApplicableDatasets: 3,
      pendingCodes: ['2330'],
      shareholdingPendingCodes: ['2330'],
    })
    expect(summary.coverage[0]).toMatchObject({
      confirmedCount: 3,
      fullyConfirmed: false,
      fullConfirmed: false,
      requiredConfirmedCount: 3,
      requiredApplicableCount: 3,
      requiredFullyConfirmed: true,
      datasets: {
        shareholding: { latestDate: null, status: 'missing', reason: 'no_dataset_rows' },
      },
    })
  })

  it('a shareholding-only quota degradation does NOT block coreConfirmed (best-effort)', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-05-11', foreign: 120 }],
            valuation: [{ date: '2026-05-11', per: 18.2 }],
            margin: [{ date: '2026-05-11', marginBalance: 1200 }],
            shareholding: [],
            datasets: { shareholding: { degradedMeta: { reason: 'quota-exceeded' } } },
          },
        },
      ],
      '2026-05-11',
      { now: '2026-05-11T22:00:00+08:00' }
    )

    // Core daily datasets are in → the report confirms. The shareholding quota hit
    // is surfaced via degradedReason (honest banner) but must not stamp the report
    // 'quota_degraded' or hold it preliminary — that was the structural hole.
    expect(summary.coreConfirmed).toBe(true)
    expect(summary.status).toBe('confirmed')
    expect(summary.degradedReason).toBe('quota-exceeded')
    expect(summary.coverage[0].datasets.shareholding.status).toBe('quota_degraded')
  })

  it('a REQUIRED dataset quota degradation DOES block coreConfirmed', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-05-11', foreign: 120 }],
            valuation: [{ date: '2026-05-11', per: 18.2 }],
            margin: [],
            shareholding: [{ date: '2026-05-11', foreignShareRatio: 60 }],
            datasets: { margin: { degradedMeta: { reason: 'quota-exceeded' } } },
          },
        },
      ],
      '2026-05-11',
      { now: '2026-05-11T22:00:00+08:00' }
    )

    expect(summary.coreConfirmed).toBe(false)
    expect(summary.status).toBe('quota_degraded')
  })

  it('shareholding quota promoted to GLOBAL degradedMeta still does not block core (Codex R1 BLOCKER-1)', () => {
    // The hydration layer promotes the first degraded dataset's reason into top-level
    // finmind.degradedMeta / finmindDegraded. A 大戶-only quota must NOT leak back as
    // "global" and re-block core when all required datasets are confirmed.
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmindDegraded: { reason: 'quota-exceeded' },
          finmind: {
            institutional: [{ date: '2026-06-19' }],
            valuation: [{ date: '2026-06-19' }],
            margin: [{ date: '2026-06-19' }],
            shareholding: [],
            degradedMeta: { reason: 'quota-exceeded' },
            datasets: { shareholding: { degradedMeta: { reason: 'quota-exceeded' } } },
          },
        },
      ],
      '2026-06-19',
      { now: '2026-06-19T22:00:00+08:00' }
    )

    expect(summary.coreConfirmed).toBe(true)
    expect(summary.status).toBe('confirmed')
    expect(summary.requiredConfirmedDatasets).toBe(3)
    expect(summary.requiredApplicableDatasets).toBe(3)
    expect(summary.degradedReason).toBe('quota-exceeded') // global flag still honest for banner
  })

  it('marks ETF valuation, margin, and shareholding as not_applicable outside the denominator', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '00637L',
          name: '元大滬深300正2',
          position: { type: 'ETF' },
          finmind: {
            institutional: [{ date: '2026-04-11', foreign: 120 }],
            valuation: [],
            margin: [],
            shareholding: [],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'confirmed',
      confirmedDatasets: 1,
      totalDatasets: 1,
      applicableDatasets: 1,
      notApplicableDatasets: 3,
      pendingCodes: [],
    })
    expect(summary.coverage[0]).toMatchObject({
      code: '00637L',
      confirmedCount: 1,
      totalDatasets: 1,
      applicableDatasets: 1,
      fullyConfirmed: true,
      datasets: {
        institutional: { latestDate: '2026-04-11', status: 'confirmed' },
        valuation: {
          latestDate: null,
          status: 'not_applicable',
          reason: 'instrument_type_not_applicable',
          instrumentType: 'ETF',
          instrumentTypeKey: 'etf',
        },
        margin: { latestDate: null, status: 'not_applicable' },
        shareholding: { latestDate: null, status: 'not_applicable' },
      },
    })
  })

  it('waits for the official margin publish window before counting missing margin as blocking', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [],
            shareholding: [{ date: '2026-04-11' }],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T17:00:00+08:00' }
    )

    expect(
      resolveConfirmationRequirement({
        datasetKey: 'margin',
        marketDate: '2026-04-11',
        now: '2026-04-11T17:00:00+08:00',
      })
    ).toBe('waiting_for_publish')
    expect(summary).toMatchObject({
      status: 'preliminary',
      confirmedDatasets: 3,
      totalDatasets: 3,
      applicableDatasets: 4,
      waitingDatasets: 1,
      pendingCodes: ['2330'],
    })
    expect(summary.coverage[0].datasets.margin).toMatchObject({
      latestDate: null,
      status: 'waiting_for_publish',
      reason: 'official_publish_pending',
      publishCutoffTpe: '2026-04-11T21:00:00+08:00',
    })
  })

  it('counts missing margin as blocking after the official margin publish window', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [],
            shareholding: [{ date: '2026-04-11' }],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'preliminary',
      coreConfirmed: false,
      confirmedDatasets: 3,
      requiredConfirmedDatasets: 2,
      requiredApplicableDatasets: 3,
      totalDatasets: 4,
      applicableDatasets: 4,
      waitingDatasets: 0,
      pendingCodes: ['2330'],
    })
    expect(summary.coverage[0].datasets.margin).toMatchObject({
      latestDate: null,
      status: 'missing',
      reason: 'no_dataset_rows',
    })
  })

  it('marks quota-degraded stale daily coverage as blocking', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmindDegraded: { reason: 'quota-exceeded' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [],
            shareholding: [{ date: '2026-04-11' }],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'quota_degraded',
      coreConfirmed: false,
      degradedReason: 'quota-exceeded',
      confirmedDatasets: 3,
      requiredConfirmedDatasets: 2,
      requiredApplicableDatasets: 3,
      totalDatasets: 4,
      applicableDatasets: 4,
      pendingCodes: ['2330'],
    })
    expect(summary.coverage[0].datasets.margin).toMatchObject({
      latestDate: null,
      status: 'quota_degraded',
      reason: 'quota-exceeded',
    })
  })

  it('marks quota fallback metadata on FinMind state envelopes as degraded', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '2330',
          position: { type: '股票' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [{ date: '2026-04-11' }],
            margin: [{ date: '2026-04-11' }],
            shareholding: [{ date: '2026-04-11' }],
            degradedMeta: { reason: 'quota-exceeded' },
            datasets: {
              margin: {
                degradedMeta: { reason: 'quota-exceeded' },
                source: 'cache-quota-fallback',
                freshness: 'stale-fallback',
              },
            },
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'quota_degraded',
      degradedReason: 'quota-exceeded',
      pendingCodes: ['2330'],
    })
    expect(summary.coverage[0].datasets.margin).toMatchObject({
      latestDate: '2026-04-11',
      status: 'quota_degraded',
      reason: 'quota-exceeded',
    })
  })

  it('keeps ETF-only portfolios with at least one applicable dataset eligible for confirmation', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '0050',
          position: { type: 'ETF' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [],
            margin: [],
            shareholding: [],
          },
        },
        {
          code: '00637L',
          position: { type: 'ETF' },
          finmind: {
            institutional: [{ date: '2026-04-11' }],
            valuation: [],
            margin: [],
            shareholding: [],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T17:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'confirmed',
      coreConfirmed: true,
      confirmedDatasets: 2,
      requiredConfirmedDatasets: 2,
      requiredApplicableDatasets: 2,
      totalDatasets: 2,
      applicableDatasets: 2,
      notApplicableDatasets: 6,
      pendingCodes: [],
      shareholdingPendingCodes: [],
    })
  })

  it('does not core-confirm portfolios where every required daily dataset is not applicable', () => {
    const summary = summarizeFinMindDailyConfirmation(
      [
        {
          code: '053848',
          name: '亞翔凱基5B購',
          position: { type: '權證' },
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
          },
        },
      ],
      '2026-04-11',
      { now: '2026-04-11T22:00:00+08:00' }
    )

    expect(summary).toMatchObject({
      status: 'preliminary',
      coreConfirmed: false,
      fullConfirmed: false,
      confirmedDatasets: 0,
      applicableDatasets: 0,
      requiredConfirmedDatasets: 0,
      requiredApplicableDatasets: 0,
      notApplicableDatasets: 4,
      pendingCodes: ['053848'],
      shareholdingPendingCodes: [],
    })
    expect(summary.coverage[0]).toMatchObject({
      fullyConfirmed: false,
      requiredFullyConfirmed: false,
      datasets: {
        institutional: { status: 'not_applicable' },
        valuation: { status: 'not_applicable' },
        margin: { status: 'not_applicable' },
        shareholding: { status: 'not_applicable' },
      },
    })
  })

  it('resolves confirmation market date from available daily datasets before calendar fallback', () => {
    expect(
      resolveFinMindDailyConfirmationMarketDate(
        [
          {
            code: '2330',
            finmind: {
              institutional: [{ date: '2026-04-30' }],
              valuation: [{ date: '2026-04-30' }],
              margin: [{ date: '2026-04-29' }],
              shareholding: [{ date: '2026-04-30' }],
            },
          },
        ],
        '',
        '2026-05-02'
      )
    ).toBe('2026-04-30')

    expect(resolveFinMindDailyConfirmationMarketDate([], '', '2026-05-02')).toBe('')
  })
})
