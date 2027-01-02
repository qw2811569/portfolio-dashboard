import { describe, it, expect, vi } from 'vitest'
import {
  buildDailyHoldingDossierContext,
  buildFinMindChipContext,
  buildHoldingDossiers,
  buildResearchHoldingDossierContext,
} from '../../src/lib/dossierUtils.js'

describe('dossierUtils - buildHoldingDossiers', () => {
  const mockHoldings = [
    { code: '2330', name: '台積電', qty: 1000, cost: 550 },
    { code: '2382', name: '廣達', qty: 500, cost: 1400 },
  ]

  const mockStockMeta = {
    2330: {
      strategy: '成長股',
      industry: '半導體',
      leader: '龍頭',
      position: '核心',
      period: '中長',
      themes: ['AI 伺服器', '先進製程'],
    },
    2382: {
      strategy: '成長股',
      industry: 'AI/伺服器',
      leader: '小龍頭',
      position: '衛星',
      period: '中',
      themes: ['AI 伺服器'],
    },
  }

  describe('basic dossier building', () => {
    it('should build dossiers from holdings array', () => {
      const dossiers = buildHoldingDossiers(mockHoldings)

      expect(dossiers).toHaveLength(2)
      expect(dossiers[0].code).toBe('2330')
      expect(dossiers[0].name).toBe('台積電')
    })

    it('should build dossiers with config object', () => {
      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        targets: { 2330: { reports: [] } },
      })

      expect(dossiers).toHaveLength(2)
      expect(dossiers[0].targets).toEqual([])
    })

    it('should handle empty holdings', () => {
      const dossiers = buildHoldingDossiers([])
      expect(dossiers).toHaveLength(0)
    })

    it('should handle null input', () => {
      const dossiers = buildHoldingDossiers(null)
      expect(dossiers).toHaveLength(0)
    })
  })

  describe('stockMeta wiring (regression test for critical bug)', () => {
    it('should attach stockMeta to each dossier', () => {
      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        stockMeta: mockStockMeta,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      expect(tsmc.stockMeta).toBeDefined()
      expect(tsmc.stockMeta.strategy).toBe('成長股')
      expect(tsmc.stockMeta.industry).toBe('半導體')
    })

    it('should attach themes from stockMeta', () => {
      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        stockMeta: mockStockMeta,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      expect(tsmc.stockMeta.themes).toContain('AI 伺服器')
      expect(tsmc.stockMeta.themes).toContain('先進製程')
    })

    it('should handle missing stockMeta gracefully', () => {
      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        stockMeta: {},
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      expect(tsmc.stockMeta).toBeNull()
    })

    it('should handle partial stockMeta', () => {
      const partialMeta = {
        2330: mockStockMeta['2330'],
        // 2382 is missing
      }

      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        stockMeta: partialMeta,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      const quanta = dossiers.find((d) => d.code === '2382')

      expect(tsmc.stockMeta).toBeDefined()
      expect(quanta.stockMeta).toBeNull()
    })
  })

  describe('finmind field initialization', () => {
    it('should initialize finmind as null', () => {
      const dossiers = buildHoldingDossiers(mockHoldings)
      expect(dossiers[0].finmind).toBeNull()
    })

    it('should allow finmind to be populated later', () => {
      const dossiers = buildHoldingDossiers(mockHoldings)
      dossiers[0].finmind = { institutional: [] }
      expect(dossiers[0].finmind).toBeDefined()
    })
  })

  function attestedReport(firm, target, date) {
    const sourceUrl = `https://reports.example/${firm}`
    return {
      firm,
      target,
      date,
      sourceUrl,
      provenance: {
        evidenceKind: 'owner-attested',
        ingestionChannel: 'owner-form',
        attestedBy: 'owner',
        attestationId: firm,
        binding: {
          code: String(mockHoldings[0].code),
          firm,
          target,
          reportDate: date,
          source: sourceUrl,
        },
      },
    }
  }
  describe('freshness derivation', () => {
    const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000
    function daysAgoSlashDate(days) {
      const d = new Date(Date.now() + TAIPEI_OFFSET_MS - days * 24 * 60 * 60 * 1000)
      return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`
    }

    it('sets freshness.targets = fresh when the latest report is within 7 days', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(5))] } },
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
    })

    it('sets freshness.targets = aging when the latest report is 8-90 days old', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(15))] } },
      })
      expect(dossiers[0].freshness.targets).toBe('aging')
      const day35 = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(35))] } },
      })
      expect(day35[0].freshness.targets).toBe('aging')
      const day90 = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(90))] } },
      })
      expect(day90[0].freshness.targets).toBe('aging')
    })

    it('sets freshness.targets = stale when the latest report is >90 days old', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: {
          2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(91))] },
        },
      })
      expect(dossiers[0].freshness.targets).toBe('stale')
    })

    it('preserves 7/8/90/91 day freshness boundaries at Taipei 02:00', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-12-31T02:00:00+08:00'))
        const check = (days) =>
          buildHoldingDossiers({
            holdings: [mockHoldings[0]],
            targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(days))] } },
          })[0].freshness.targets

        expect(check(7)).toBe('fresh')
        expect(check(8)).toBe('aging')
        expect(check(90)).toBe('aging')
        expect(check(91)).toBe('stale')
      } finally {
        vi.useRealTimers()
      }
    })

    it('preserves 7/8/90/91 day freshness boundaries at Taipei 14:00', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-12-31T14:00:00+08:00'))
        const check = (days) =>
          buildHoldingDossiers({
            holdings: [mockHoldings[0]],
            targets: { 2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(days))] } },
          })[0].freshness.targets

        expect(check(7)).toBe('fresh')
        expect(check(8)).toBe('aging')
        expect(check(90)).toBe('aging')
        expect(check(91)).toBe('stale')
      } finally {
        vi.useRealTimers()
      }
    })

    it('classifies very old reports as stale', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: {
          2330: { reports: [attestedReport('元大', 700, daysAgoSlashDate(200))] },
        },
      })
      expect(dossiers[0].freshness.targets).toBe('stale')
    })

    it('sets freshness.targets = missing when the holding has no target reports', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: {},
      })
      expect(dossiers[0].freshness.targets).toBe('missing')
    })

    it('ignores malformed date strings when picking the latest report', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: {
          2330: {
            reports: [
              attestedReport('元大', 700, '2026/13/01'),
              attestedReport('富邦', 650, daysAgoSlashDate(5)),
            ],
          },
        },
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
    })

    it('picks the most recent report when multiple valid dates are present', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        targets: {
          2330: {
            reports: [
              attestedReport('元大', 700, daysAgoSlashDate(100)),
              attestedReport('富邦', 720, daysAgoSlashDate(5)),
              attestedReport('凱基', 680, daysAgoSlashDate(50)),
            ],
          },
        },
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
    })

    it('derives freshness.fundamentals from entry.updatedAt when present', () => {
      const recentIso = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString()
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        fundamentals: {
          2330: {
            revenueMonth: '2026-03',
            revenueYoY: 12.5,
            updatedAt: recentIso,
          },
        },
      })
      expect(dossiers[0].freshness.fundamentals).toBe('fresh')
    })

    it('sets freshness.fundamentals = missing when entry is absent', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        fundamentals: {},
      })
      expect(dossiers[0].freshness.fundamentals).toBe('missing')
    })

    it('sets freshness.fundamentals = missing when entry has no updatedAt', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [mockHoldings[0]],
        fundamentals: { 2330: { revenueMonth: '2026-03', revenueYoY: 12.5 } },
      })
      expect(dossiers[0].freshness.fundamentals).toBe('missing')
    })

    it('marks ETF holdings as fresh targets + fresh fundamentals (no company-level data applicable)', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: '0056', name: '元大高股息', type: 'ETF' }],
        targets: {},
        fundamentals: {},
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
      expect(dossiers[0].freshness.fundamentals).toBe('fresh')
    })

    it('marks 權證 (warrant) holdings as fresh targets + fresh fundamentals', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: '053848', name: '元大台積電購 01', type: '權證' }],
        targets: {},
        fundamentals: {},
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
      expect(dossiers[0].freshness.fundamentals).toBe('fresh')
    })

    it('marks 指數 (index) holdings as fresh targets + fresh fundamentals', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: '^TWII', name: '台股加權指數', type: '指數' }],
        targets: {},
        fundamentals: {},
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
      expect(dossiers[0].freshness.fundamentals).toBe('fresh')
    })

    it('marks 債券 (bond) holdings as fresh targets + fresh fundamentals', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: 'B-123', name: '台灣政府債', type: '債券' }],
        targets: {},
        fundamentals: {},
      })
      expect(dossiers[0].freshness.targets).toBe('fresh')
      expect(dossiers[0].freshness.fundamentals).toBe('fresh')
    })

    it('still derives freshness from real data for 股票 type holdings', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: '2330', name: '台積電', type: '股票' }],
        targets: {},
        fundamentals: {},
      })
      // 股票 with no seed data → missing, NOT auto-marked fresh
      expect(dossiers[0].freshness.targets).toBe('missing')
      expect(dossiers[0].freshness.fundamentals).toBe('missing')
    })

    it('treats holdings with no type as 股票 (regular stock) for severity purposes', () => {
      const dossiers = buildHoldingDossiers({
        holdings: [{ code: '2330', name: '台積電' }], // no type
        targets: {},
        fundamentals: {},
      })
      expect(dossiers[0].freshness.targets).toBe('missing')
      expect(dossiers[0].freshness.fundamentals).toBe('missing')
    })
  })

  describe('other dossier fields', () => {
    it('should attach theses to dossiers by stock code', () => {
      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        theses: [
          {
            id: 'thesis-2330',
            stockId: '2330',
            statement: '先進製程與 AI 需求持續推升獲利。',
            pillars: [{ id: 'p-1', text: 'CoWoS 持續擴產', status: 'on_track' }],
          },
        ],
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      const quanta = dossiers.find((d) => d.code === '2382')

      expect(tsmc.thesis).toMatchObject({
        stockId: '2330',
        statement: '先進製程與 AI 需求持續推升獲利。',
      })
      expect(quanta.thesis).toBeNull()
    })

    it('should attach targets to dossiers', () => {
      const mockTargets = {
        2330: { reports: [{ firm: '高盛', target: 700 }] },
      }

      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        targets: mockTargets,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      expect(tsmc.targets).toHaveLength(1)
    })

    it('should attach fundamentals to dossiers', () => {
      const mockFundamentals = {
        2330: { revenueMonth: '2000 億', revenueYoY: 15 },
      }

      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        fundamentals: mockFundamentals,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      expect(tsmc.fundamentals.revenueMonth).toBe('2000 億')
    })

    it('should filter events by stock code', () => {
      const mockEvents = [{ id: 'evt-001', date: '2026-04-15', title: '法說會', stocks: ['2330'] }]

      const dossiers = buildHoldingDossiers({
        holdings: mockHoldings,
        newsEvents: mockEvents,
      })

      const tsmc = dossiers.find((d) => d.code === '2330')
      const quanta = dossiers.find((d) => d.code === '2382')

      expect(tsmc.events).toHaveLength(1)
      expect(quanta.events).toHaveLength(0)
    })
  })

  describe('compact prompt summary', () => {
    it('builds a shorter compact holding summary for daily analysis prompts', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, value: 952000, pnl: 402000, pct: 73.09, price: 952 },
        thesis: {
          statement: 'AI 需求帶動先進製程與 CoWoS 產能持續吃緊，月營收維持高增速。',
          conviction: 'high',
          targetPrice: 1080,
          stopLoss: 900,
        },
        targets: [{ firm: '高盛', target: 1100 }],
        fundamentals: { revenueMonth: '2026/03', revenueYoY: 32, revenueMoM: 8 },
        events: [{ date: '2026/04/18', title: '法說會' }],
        brainContext: {
          matchedRules: [{ text: '法說前兩週可布局，若未超預期則事件後減碼。' }],
        },
        stockMeta: { strategy: '成長股' },
        finmind: {
          institutional: [
            { date: '2026-04-17', foreign: 6_824_000, investment: 80_000, dealer: -20_000 },
            { date: '2026-04-16', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-04-15', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-04-14', foreign: 0, investment: 0, dealer: 0 },
            { date: '2026-04-13', foreign: 0, investment: 0, dealer: 0 },
          ],
          valuation: [{ date: '2026-04-17', per: 24.3, pbr: 7.12 }],
          margin: [
            { date: '2026-04-17', marginBalance: 15000 },
            { date: '2026-04-16', marginBalance: 15300 },
          ],
          revenue: [{ revenueMonth: '2026/03', revenueYoY: 32, revenueMoM: 8 }],
          balanceSheet: [
            {
              totalAssets: 520000,
              totalLiabilities: 210000,
              shareholderEquity: 310000,
              debtRatio: 40.4,
            },
          ],
          cashFlow: [{ operatingCF: 62000, investingCF: -18000, financingCF: -9000 }],
          shareholding: [
            { date: '2026-04-17', foreignShareRatio: 72.5 },
            { date: '2026-04-16', foreignShareRatio: 71.8 },
          ],
        },
        freshness: { fundamentals: 'fresh', targets: 'fresh', events: 'tracking' },
      }
      const change = { changePct: 2.18 }

      const verbose = buildDailyHoldingDossierContext(dossier, change)
      const compact = buildDailyHoldingDossierContext(dossier, change, { compact: true })

      expect(verbose).toContain('股票代碼: 2330')
      expect(verbose).toContain('=== 知識庫參考 ===')
      expect(verbose).toContain('月營收：月營收 2026/03')
      expect(verbose).toContain('資產負債表：')
      expect(verbose).toContain('現金流量表：')
      expect(verbose).toContain('外資持股比')
      expect(compact).toContain('<holding code="2330"')
      expect(compact).toContain('snapshot=')
      expect(compact).toContain('knowledge=')
      expect(compact).toContain('finmind=')
      expect(verbose).toContain('三大法人近 5 日：外資+6824張、投信+80張、自營商-20張')
      expect(compact).toContain('法人5日 外資+6824 投信+80')
      expect(compact).toContain('營收2026/03')
      expect(compact).toContain('資產負債')
      expect(compact).toContain('現金流')
      expect(compact).toContain('外資持股')
      expect(compact.length).toBeLessThan(verbose.length)
    })

    // ROOT-B: when the canonical fundamentals revenue (MOPS-primary) and the lagging
    // FinMind revenue are DIFFERENT months, the AI was fed two contradictory monthly
    // revenues. The FinMind one must be suppressed; the canonical one stays.
    it('suppresses the FinMind revenue when it is a different month from the canonical fundamentals', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, value: 952000, pnl: 402000, pct: 73.09, price: 952 },
        fundamentals: { revenueMonth: '2026/05', revenueYoY: 28 }, // MOPS-primary, current
        finmind: { revenue: [{ revenueMonth: '2026/01', revenueYoY: 12, revenueMoM: 3 }] }, // lagging, DIFFERENT month
      }
      const verbose = buildDailyHoldingDossierContext(dossier, {})
      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true })
      // canonical (fundamentals) month present; the conflicting FinMind month is gone
      // from BOTH prompts (compact fundamentals format is 「月營收 2026/05」).
      expect(compact).toContain('月營收 2026/05')
      expect(compact).not.toContain('2026/01')
      expect(verbose).not.toContain('2026/01')
    })

    it('does NOT suppress a valid FinMind revenue when the fundamentals month is dirty/non-month', () => {
      // Codex #602: a garbage fundamentals.revenueMonth ('2000 億') must not count as a
      // comparable month — else it "differs" from a valid FinMind month and hides it.
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, value: 952000, pnl: 402000, pct: 73.09, price: 952 },
        fundamentals: { revenueMonth: '2000 億', revenueYoY: 15 }, // dirty, not a real month
        finmind: { revenue: [{ revenueMonth: '2026/05', revenueYoY: 28, revenueMoM: 5 }] },
      }
      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true })
      expect(compact).toContain('營收2026/05') // FinMind revenue kept (fundamentals month unusable)
    })

    it('keeps the FinMind revenue when it is the SAME month (corroboration, carries MoM)', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, value: 952000, pnl: 402000, pct: 73.09, price: 952 },
        fundamentals: { revenueMonth: '2026/05', revenueYoY: 28 },
        finmind: { revenue: [{ revenueMonth: '2026/05', revenueYoY: 28, revenueMoM: 5 }] }, // SAME month
      }
      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true })
      expect(compact).toContain('營收2026/05') // not suppressed — same month, corroborates
    })

    it('formats FinMind chip context institutional flow as lots, not raw shares', () => {
      const text = buildFinMindChipContext({
        institutional: [
          { date: '2026-05-08', foreign: 6_824_000, investmentTrust: 120_000, dealer: -44_000 },
          { date: '2026-05-07', foreign: -300_000, trust: 80_000, dealer: 20_000 },
          { date: '2026-05-06', foreign: 0, investmentTrust: 0, dealer: 0 },
          { date: '2026-05-05', foreign: 0, investmentTrust: 0, dealer: 0 },
          { date: '2026-05-04', foreign: 0, investmentTrust: 0, dealer: 0 },
        ],
      })

      expect(text).toContain('三大法人近 5 日：外資+6524張、投信+200張、自營商-24張')
      expect(text).not.toContain('外資+6524000張')
    })

    it('SWEEP-38c: signed rounded FinMind ratios do not display negative zero', () => {
      const text = buildFinMindChipContext({
        revenue: [{ revenueMonth: '2026-05', revenueYoY: -0.04, revenueMoM: -0.04 }],
        shareholding: [
          { date: '2026-05-16', foreignShareRatio: 72.124 },
          { date: '2026-05-09', foreignShareRatio: 72.128 },
        ],
      })

      expect(text).toContain('YoY +0.0%')
      expect(text).toContain('MoM +0.0%')
      expect(text).toContain('（+0.00pp，截至 5/16')
      expect(text).not.toContain('-0.0%')
      expect(text).not.toContain('-0.00pp')
    })

    it('family D: non-positive FinMind PER (0 / negative) is not stringified into the AI chip context', () => {
      // FinMind emits PER=0 for loss-making stocks; a negative PER is equally meaningless — neither
      // should reach the AI prompt as a real multiple (per > 0 guard, parity with the UI fixes).
      expect(
        buildFinMindChipContext({ valuation: [{ date: '2026-05-16', per: 0, pbr: 3.1 }] })
      ).not.toContain('PER=')
      // fail-on-old: the old `per !== 0` guard rendered a negative PER as a real number
      expect(
        buildFinMindChipContext({ valuation: [{ date: '2026-05-16', per: -5, pbr: 3.1 }] })
      ).not.toContain('PER=')
      // positive PER still renders (guard does not over-suppress)
      expect(
        buildFinMindChipContext({ valuation: [{ date: '2026-05-16', per: 15, pbr: 3.1 }] })
      ).toContain('PER=15.0')
    })

    it('SWEEP-38c: daily dossier context pct signs follow rounded display values', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, value: 550000, pnl: -0.3, pct: -0.004, price: 550 },
        targets: [],
        fundamentals: {},
        events: [],
        finmind: {},
      }

      const verbose = buildDailyHoldingDossierContext(dossier, { changePct: -0.004 })
      const compact = buildDailyHoldingDossierContext(
        dossier,
        { changePct: -0.004 },
        { compact: true }
      )

      expect(verbose).toContain('收盤價: 550 (+0.00%)')
      expect(verbose).toContain('未實現損益: 0 (+0.00%)')
      expect(compact).toContain('收盤:550(+0.00%)')
      expect(compact).toContain('損益:0(+0.00%)')
      expect(`${verbose}\n${compact}`).not.toMatch(/損益: ?-0/)
      expect(`${verbose}\n${compact}`).not.toContain('-0.00%')
    })

    it('omits 外資持股比 when foreignShareRatio is null — no fabricated 0.00% / fake delta (deep-scan R5)', () => {
      // A shareholding row can carry a date but a null ratio. Number(null)===0 would fabricate
      // 外資持股比：0.00%, and a null prev would print a fake one-night surge (delta = latest - 0).
      // toNullableNumber keeps null absent so the AI prompt never sees invented foreign-holding data.
      const text = buildFinMindChipContext({
        shareholding: [
          { date: '2026-05-16', foreignShareRatio: null },
          { date: '2026-05-09', foreignShareRatio: null },
        ],
      })
      expect(text).not.toContain('外資持股比')
      expect(text).not.toContain('0.00%')
    })

    it('does not throw when daily quote change percent or position pct is missing', () => {
      const dossier = {
        code: '9999',
        name: '缺報價測試',
        position: {
          qty: 10,
          cost: 100,
          price: 100,
          value: 1000,
          pnl: 0,
          pct: null,
        },
        targets: [],
        fundamentals: {},
        events: [],
        stockMeta: {},
        finmind: {},
      }
      const change = { changePct: null }

      expect(() => buildDailyHoldingDossierContext(dossier, change)).not.toThrow()
      expect(() =>
        buildDailyHoldingDossierContext(dossier, change, { compact: true })
      ).not.toThrow()
      expect(buildDailyHoldingDossierContext(dossier, change)).toContain('無漲跌資料')
      expect(buildDailyHoldingDossierContext(dossier, change)).toContain('無損益比例資料')
      expect(buildDailyHoldingDossierContext(dossier, change, { compact: true })).toContain(
        '無漲跌資料'
      )
      expect(buildDailyHoldingDossierContext(dossier, change, { compact: true })).toContain(
        '無損益比例資料'
      )
    })
  })

  describe('event review compact context', () => {
    it('injects compact knowledge when stockMeta exists', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, price: 952, pnl: 402000, pct: 73.09 },
        stockMeta: mockStockMeta['2330'],
      }

      const compact = buildResearchHoldingDossierContext(dossier, { compact: true })

      expect(compact).toContain('台積電(2330)')
      expect(compact).toContain('知識:')
    })

    it('keeps compact event-review context stable when stockMeta is missing', () => {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 1000, cost: 550, price: 952, pnl: 402000, pct: 73.09 },
        stockMeta: null,
      }

      const compact = buildResearchHoldingDossierContext(dossier, { compact: true })

      expect(compact).toContain('台積電(2330)')
      expect(typeof compact).toBe('string')
      expect(compact.length).toBeGreaterThan(0)
    })
  })

  // Audit Phase 1 R6 (Codex R5 P1) — `buildCompactFinMindSummary` was the
  // last compact prompt path still using bare `Number(x)` and
  // `x != null ? Number(x) : null` guards. Both let boolean `false` and
  // the original `null` cascade through to fabricated `+0.0%`, `0M`,
  // `負債比 0.0%` etc. R6 migrates to `toNullableNumber`.
  describe('Audit Phase 1 R6 — buildCompactFinMindSummary null/false cascade closure', () => {
    function compactFor(finmind) {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 100, cost: 500, price: 510, pnl: 1000 },
        finmind,
      }
      // buildDailyHoldingDossierContext signature: (dossier, change, options)
      return buildDailyHoldingDossierContext(dossier, null, { compact: true })
    }

    it('omits revenue YoY/MoM when both are null (was +0.0% in R5)', () => {
      const text = compactFor({
        revenue: [{ revenueMonth: '2026-05', revenueYoY: null, revenueMoM: null }],
      })
      expect(text).toContain('營收2026-05')
      expect(text).not.toContain('YoY +0.0%')
      expect(text).not.toContain('MoM +0.0%')
    })

    it('omits revenue YoY/MoM when both are boolean false (Codex R5 trap)', () => {
      const text = compactFor({
        revenue: [{ revenueMonth: '2026-05', revenueYoY: false, revenueMoM: false }],
      })
      expect(text).toContain('營收2026-05')
      expect(text).not.toContain('YoY +0.0%')
      expect(text).not.toContain('MoM +0.0%')
    })

    it('omits balance-sheet fields when null/false (no 總負債0M / 負債比0.0%)', () => {
      const text = compactFor({
        balanceSheet: [
          {
            totalAssets: 1000,
            totalLiabilities: false,
            debtRatio: false,
            shareholderEquity: 567,
          },
        ],
      })
      expect(text).toContain('總資產1,000')
      expect(text).toContain('股東權益567')
      expect(text).not.toContain('總負債0M')
      expect(text).not.toContain('負債比0.0%')
    })

    it('omits cash-flow fields when null/false (no 投資0M / 籌資0M fabrication)', () => {
      const text = compactFor({
        cashFlow: [{ operatingCF: false, investingCF: null, financingCF: -42 }],
      })
      expect(text).toContain('籌資-42')
      expect(text).not.toContain('營業0M')
      expect(text).not.toContain('投資0M')
    })

    it('still renders real 0% / 0 amount (zero is data, distinct from null/false)', () => {
      const text = compactFor({
        revenue: [{ revenueMonth: '2026-05', revenueYoY: 0, revenueMoM: 0 }],
        balanceSheet: [
          { totalAssets: 1000, totalLiabilities: 0, debtRatio: 0, shareholderEquity: 1000 },
        ],
      })
      expect(text).toContain('YoY +0.0%')
      expect(text).toContain('MoM +0.0%')
      expect(text).toContain('總負債0')
      expect(text).toContain('負債比0.0%')
    })
  })

  describe('SWEEP-5 financial magnitude formatting', () => {
    function compactFor(finmind) {
      const dossier = {
        code: '2330',
        name: '台積電',
        position: { qty: 100, cost: 500, price: 510, pnl: 1000 },
        finmind,
      }
      return buildDailyHoldingDossierContext(dossier, null, { compact: true })
    }

    it('scales raw-TWD balance-sheet values instead of suffixing raw integers with M', () => {
      const finmind = {
        balanceSheet: [
          {
            totalAssets: 8_660_000_000_000,
            totalLiabilities: 2_730_000_000_000,
            debtRatio: 31.5,
            shareholderEquity: 5_930_000_000_000,
          },
        ],
        cashFlow: [
          {
            operatingCF: 699_000_000_000,
            investingCF: -356_900_000_000,
            financingCF: -119_900_000_000,
          },
        ],
      }
      const compact = compactFor(finmind)
      const verbose = buildFinMindChipContext(finmind)

      expect(compact).toContain('總資產8.66T')
      expect(compact).toContain('總負債2.73T')
      expect(compact).toContain('股東權益5.93T')
      expect(compact).toContain('營業699.0B')
      expect(compact).not.toMatch(/\d{13,}M/)
      expect(verbose).toContain('總資產 8.66T')
      expect(verbose).toContain('總負債 2.73T')
      expect(verbose).toContain('股東權益 5.93T')
      expect(verbose).toContain('營業 699.0B')
      expect(verbose).not.toMatch(/\d{13,}M/)
    })
  })
})
