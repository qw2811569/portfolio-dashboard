import { describe, expect, it } from 'vitest'
import {
  buildEventReviewBrainSystemPrompt,
  buildEventReviewBrainUserPrompt,
  buildWeeklyReportTemplate,
} from '../../src/lib/promptTemplateCatalog.js'
import { NEWS_EVENTS } from '../../src/seedDataEvents.js'
import { filterOutBuiltInSeedEvents, normalizeNewsEvents } from '../../src/lib/eventUtils.js'
import {
  buildDailyAnalysisRequest,
  buildFallbackBrainUpdateRequest,
} from '../../src/lib/dailyAnalysisRuntime.js'

describe('SWEEP-45 · weekly-report 觀察股 keeps manual/missing price provenance explicit', () => {
  it('never promotes a missing or manual watchlist price to 現價', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/03/28',
      holdings: [],
      watchlist: [
        { code: '6488', name: '環球晶', price: 0, target: 600, status: '觀察中' }, // no close
        { code: '2454', name: '聯發科', price: 1180, target: 1300, status: '觀察中' },
        {
          code: '2330',
          name: '台積電',
          currentPrice: 1500,
          entryPrice: 1450,
          asOf: '2026-07-18',
          priceSource: 'market',
          status: '觀察中',
        },
      ],
      analysisHistory: [],
      newsEvents: [],
    })
    expect(report).toContain('環球晶(6488) | 報價未取得')
    expect(report).toContain('聯發科(2454) | 手動參考價1180（截至 日期未記錄，偏舊）')
    expect(report).toContain('台積電(2330) | 收盤價1500（截至 2026-07-18）')
    expect(report).not.toContain('現價')
  })
})

describe('lib/promptTemplateCatalog', () => {
  it('does not stringify a missing cost when price is missing too', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/08/05',
      holdings: [
        {
          code: '2308',
          name: '台達電',
          qty: 10,
          cost: null,
          price: null,
          integrityIssue: 'missing-price',
          type: '股票',
        },
      ],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      resolveHoldingPrice: () => 0,
      getHoldingUnrealizedPnl: () => null,
      getHoldingReturnPct: () => null,
    })

    expect(report).toContain('成本資料缺失')
    expect(report).toContain('【此持股缺少成本資料·損益與報酬率無法計算】')
    expect(report).not.toMatch(/成本[：\s]*(?:null|0(?:\.0+)?)(?!\d)/u)
  })

  it('builds the event review brain prompts with stable fixed copy', () => {
    const systemPrompt = buildEventReviewBrainSystemPrompt()
    const userPrompt = buildEventReviewBrainUserPrompt({
      event: { title: '法說會', pred: 'up', predReason: '市場預期上修' },
      notesContext: '投資偏好：成長股',
      reviewDossierContext: '',
      actual: 'down',
      savedNote: '法說不如預期',
      wasCorrect: false,
      reviewedEvent: { eventDate: '2026/03/20', exitDate: '2026/03/28' },
      reviewDate: '2026/03/28',
      savedLessons: '',
      currentBrain: { rules: [{ text: '營收連增可續抱' }] },
    })

    expect(systemPrompt).toContain('你是策略知識庫管理器')
    expect(systemPrompt).toContain('【Accuracy Gate】')
    expect(systemPrompt).toContain('historicalAnalogs')
    expect(userPrompt).toContain('事件：法說會')
    expect(userPrompt).toContain('【Accuracy Gate】')
    expect(userPrompt).toContain('預測：看漲')
    expect(userPrompt).toContain('實際走勢：下跌')
    expect(userPrompt).toContain('無可用持股 dossier')
    expect(userPrompt).toContain('用戶覆盤心得：（未填）')
  })

  it('builds the weekly report template with portfolio and brain sections', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/03/28',
      holdings: [{ code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 }],
      watchlist: [{ code: '2454', name: '聯發科', price: 1180, target: 1300, status: '觀察中' }],
      analysisHistory: [
        { date: '2026/03/28', time: '14:00', totalTodayPnl: 5000, aiInsight: 'AI 看法摘要' },
      ],
      newsEvents: [
        {
          date: '2026/03/20',
          title: '法說',
          pred: 'up',
          actualNote: '結果優於預期',
          correct: true,
          status: 'closed',
        },
        {
          date: '2026/03/30',
          title: '營收',
          pred: 'down',
          predReason: '基期偏高',
          status: 'pending',
        },
      ],
      strategyBrain: {
        rules: [{ text: '規則 A' }],
        candidateRules: [],
        checklists: { preEntry: ['先看量價'], preAdd: [], preExit: [] },
        commonMistakes: ['追高'],
        stats: { hitRate: '3/4', totalAnalyses: 9 },
        lessons: [{ date: '2026/03/27', text: '不要忽略流動性' }],
      },
      totalCost: 900000,
      totalVal: 950000,
      totalPnl: 50000,
      retPct: 5.56,
      isClosedEvent: (event) => event.status === 'closed',
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
      brainRuleSummary: (rule) => rule.text,
    })

    expect(report).toContain('# 持倉看板週報素材')
    expect(report).toContain('組合：主組合')
    expect(report).toContain('持股數：1 檔')
    expect(report).toContain('事件預測命中率：100%（1/1）')
    expect(report).toContain('## Weekly Narrative')
    expect(report).toContain('台積電(2330)')
    expect(report).toContain('聯發科(2454)')
    expect(report).toContain('## 策略大腦')
    expect(report).toContain('先看量價')
  })

  it('SWEEP-2 (#22): a missing/null/NaN totalTodayPnl reads 資料缺失, never leaks undefined/null/NaN into the prompt', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/03/28',
      holdings: [{ code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 }],
      watchlist: [],
      analysisHistory: [
        { date: '2026/03/28', time: '14:00', aiInsight: '缺 pnl 欄位' }, // totalTodayPnl undefined
        { date: '2026/03/27', time: '14:00', totalTodayPnl: null, aiInsight: 'null pnl' },
        { date: '2026/03/26', time: '14:00', totalTodayPnl: NaN, aiInsight: 'NaN pnl' },
      ],
      newsEvents: [],
      strategyBrain: {
        rules: [],
        candidateRules: [],
        checklists: { preEntry: [], preAdd: [], preExit: [] },
        commonMistakes: [],
        stats: {},
        lessons: [],
      },
      totalCost: 900000,
      totalVal: 950000,
      totalPnl: 50000,
      retPct: 5.56,
      isClosedEvent: (event) => event.status === 'closed',
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
      brainRuleSummary: (rule) => rule.text,
    })

    // All 3 malformed entries render honest missing-data copy, none leak the raw JS coercion.
    expect(report).toContain('損益資料缺失')
    expect(report).not.toContain('損益undefined')
    expect(report).not.toContain('損益null')
    expect(report).not.toContain('損益NaN')
  })

  it('PD-93 A1: surfaces missing todayPnl coverage and parses formatted "1,080" in weekly report prompt', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/05/07',
      holdings: [{ code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 }],
      watchlist: [],
      analysisHistory: [
        {
          date: '2026/05/07',
          time: '15:00',
          totalTodayPnl: 0,
          changes: Array.from({ length: 20 }, (_, i) => ({
            code: String(2300 + i),
            todayPnl: null,
          })),
          aiInsight: '全缺',
        },
        {
          date: '2026/05/06',
          time: '15:00',
          totalTodayPnl: 1700,
          changes: Array.from({ length: 20 }, (_, i) => ({
            code: String(2300 + i),
            todayPnl: i < 5 ? null : 110,
          })),
          aiInsight: '部分缺',
        },
        {
          date: '2026/05/05',
          time: '15:00',
          totalTodayPnl: '1,080',
          pricedTodayPnlCount: 2,
          missingTodayPnlCount: 0,
          aiInsight: '千分位',
        },
      ],
      newsEvents: [],
      strategyBrain: {
        rules: [],
        candidateRules: [],
        checklists: { preEntry: [], preAdd: [], preExit: [] },
        commonMistakes: [],
        stats: {},
        lessons: [],
      },
      totalCost: 900000,
      totalVal: 950000,
      totalPnl: 50000,
      retPct: 5.56,
      isClosedEvent: (event) => event.status === 'closed',
      resolveHoldingPrice: (holding) => holding.price,
      getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
      getHoldingReturnPct: (holding) =>
        Math.round((holding.price / holding.cost - 1) * 10000) / 100,
      brainRuleSummary: (rule) => rule.text,
    })

    expect(report).toContain('【2026/05/07 15:00】損益資料缺失（20 檔今日無報價，未計入）')
    expect(report).toContain('【2026/05/06 15:00】損益+1700（5 檔今日無報價，未計入）')
    expect(report).toContain('【2026/05/05 15:00】損益+1080')
  })

  it('SWEEP-38c: weekly header signed values use rounded display values for the prefix', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/03/28',
      holdings: [],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      strategyBrain: null,
      totalCost: 900000,
      totalVal: 950000,
      totalPnl: -0.3,
      retPct: -0.004,
      isClosedEvent: () => false,
      resolveHoldingPrice: () => 0,
      getHoldingUnrealizedPnl: () => 0,
      getHoldingReturnPct: () => 0,
      brainRuleSummary: () => '',
    })

    expect(report).toContain('損益：+0（+0.00%）')
    expect(report).not.toContain('-0')
  })

  it('adds an insider compliance section when the weekly export is insider-scoped', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '示範乙',
      complianceMode: 'insider',
      today: '2026/03/28',
      holdings: [],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [],
      strategyBrain: null,
      totalCost: 0,
      totalVal: 0,
      totalPnl: 0,
      retPct: 0,
      isClosedEvent: () => false,
      resolveHoldingPrice: () => 0,
      getHoldingUnrealizedPnl: () => 0,
      getHoldingReturnPct: () => 0,
      brainRuleSummary: () => '',
    })

    expect(report).toContain('## Insider Compliance Notes')
    expect(report).toContain('compliance_mode: insider')
    expect(report).toContain('不提供買進 / 賣出 / 加碼 / 減碼指令')
  })

  it('uses canonical summary report selection instead of analysisHistory[0]', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/05/15',
      holdings: [],
      watchlist: [],
      analysisHistory: [
        {
          id: 10,
          date: '2026/05/12',
          time: '18:00',
          analysisStatus: 'partial',
          aiInsight: '舊的摘要不該被週報採用。',
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
          stockBreakdownRows: [],
        },
        {
          id: 20,
          date: '2026/05/14',
          time: '18:00',
          analysisStatus: 'partial',
          aiInsight: '新的 canonical 摘要應該被週報採用。',
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
          stockBreakdownRows: [],
        },
      ],
      newsEvents: [],
      strategyBrain: null,
      totalCost: 0,
      totalVal: 0,
      totalPnl: 0,
      retPct: 0,
      isClosedEvent: () => false,
      resolveHoldingPrice: () => 0,
      getHoldingUnrealizedPnl: () => 0,
      getHoldingReturnPct: () => 0,
      brainRuleSummary: () => '',
    })

    expect(report).toContain('最近一次收盤分析的主線是：新的 canonical 摘要應該被週報採用。')
    expect(report).not.toContain('最近一次收盤分析的主線是：舊的摘要不該被週報採用。')
  })
})

describe('buildWeeklyReportTemplate · SWEEP-9 (#23) unresolved event verdict', () => {
  it('renders a closed-but-unresolved event (correct:null) as ⏳未結, not a fabricated ✗失誤', () => {
    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/03/28',
      holdings: [{ code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 }],
      watchlist: [],
      analysisHistory: [],
      newsEvents: [
        {
          date: '2026/03/20',
          title: '法說',
          pred: 'up',
          correct: true,
          status: 'closed',
          actualNote: '優於預期',
        },
        {
          date: '2026/03/22',
          title: '除息',
          pred: 'down',
          correct: null,
          status: 'closed',
          actualNote: '',
        },
      ],
      strategyBrain: {
        rules: [],
        candidateRules: [],
        checklists: { preEntry: [], preAdd: [], preExit: [] },
        commonMistakes: [],
        stats: {},
        lessons: [],
      },
      totalCost: 900000,
      totalVal: 950000,
      totalPnl: 50000,
      retPct: 5.56,
      isClosedEvent: (event) => event.status === 'closed',
      resolveHoldingPrice: (h) => h.price,
      getHoldingUnrealizedPnl: (h) => (h.price - h.cost) * h.qty,
      getHoldingReturnPct: (h) => Math.round((h.price / h.cost - 1) * 10000) / 100,
      brainRuleSummary: (rule) => rule.text,
    })
    // Unresolved → ⏳未結 (not ✗失誤), and its 結果 reads 尚未驗證.
    expect(report).toContain('⏳未結] 2026/03/22 除息')
    expect(report).not.toContain('✗失誤] 2026/03/22 除息')
    expect(report).toContain('尚未驗證')
    // Hit-rate denominator excludes correct:null → 1/1, matching the detail rows (no fabricated miss).
    expect(report).toContain('事件預測命中率：100%（1/1）')
  })

  it('C-fix-14 item 3: strips built-in 12 seed events and omits hit rate when no predictions are scored', () => {
    const userEvent = {
      id: 1,
      title: '我自己記的事件',
      date: '2026/12/28',
      status: 'pending',
      pred: 'up',
      stocks: ['台積電 2330'],
    }
    const filtered = filterOutBuiltInSeedEvents([...NEWS_EVENTS, userEvent])
    expect(filtered).toEqual([userEvent])

    const normalized = normalizeNewsEvents([...NEWS_EVENTS, userEvent])
    expect(normalized).toHaveLength(1)
    expect(normalized[0].title).toBe('我自己記的事件')

    const report = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      complianceMode: 'retail',
      today: '2026/12/24',
      holdings: [{ code: '2330', name: '台積電', cost: 900, qty: 1000, type: '股票', price: 950 }],
      newsEvents: normalized,
      isClosedEvent: (event) => event.status === 'closed',
    })
    expect(report).toContain('還沒有可以計分的預測')
    expect(report).not.toContain('100%')

    const dailyEmpty = buildDailyAnalysisRequest({ predictionHitRate: '' })
    const dailyZero = buildDailyAnalysisRequest({ predictionHitRate: '0/0' })
    expect(dailyEmpty.userPrompt).not.toContain('prediction_hit_rate')
    expect(dailyZero.userPrompt).not.toContain('prediction_hit_rate')

    const brainZero = buildFallbackBrainUpdateRequest({ hits: 0, total: 0 })
    expect(brainZero.userPrompt).not.toContain('預測命中率：')
  })
})
