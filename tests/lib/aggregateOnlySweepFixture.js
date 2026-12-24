// Shared fabricated fixture and DOM/attribute/input scanner for aggregate-only sweep tests.
// Every source carries a unique code and unique Chinese name so zero-leak assertions and
// normal-mode presence parity assertions prove each path independently.

export const SWEEP_TOKENS = Object.freeze({
  holdingMain: { code: '9901', name: '甲乙丙持股' },
  holdingDup: { code: '9902', name: '丁戊二重複' },
  holdingUnpriced: { code: '9903', name: '己庚三缺價' },
  watchlist: { code: '9911', name: '辛壬觀察股' },
  soldOutLog: { code: '9912', name: '癸子賣光股' },
  eventTitle: { code: '9913', name: '丑寅事件股' },
  eventReason: { code: '9914', name: '卯辰理由股' },
  legacyReport: { code: '9915', name: '巳午報文股' },
  legacyMorning: { code: '9916', name: '未申晨報股' },
  strategyBrain: { code: '9917', name: '酉戌大腦股' },
  needsReview: { code: '9918', name: '亥甲復盤股' },
})

export const ALL_SWEEP_CODES = Object.freeze(Object.values(SWEEP_TOKENS).map((t) => t.code))
export const ALL_SWEEP_NAMES = Object.freeze(Object.values(SWEEP_TOKENS).map((t) => t.name))
export const ALL_SWEEP_STRINGS = Object.freeze([...ALL_SWEEP_CODES, ...ALL_SWEEP_NAMES])

export const SWEEP_HOLDINGS = [
  {
    code: SWEEP_TOKENS.holdingMain.code,
    name: SWEEP_TOKENS.holdingMain.name,
    qty: 1000,
    cost: 90,
    price: 100,
    value: 100000,
    pnl: 10000,
    pct: 11.11,
    industry: '半導體',
    alert: `${SWEEP_TOKENS.holdingMain.name}法說提醒`,
  },
  {
    code: SWEEP_TOKENS.holdingDup.code,
    name: SWEEP_TOKENS.holdingDup.name,
    qty: 2000,
    cost: 40,
    price: 50,
    value: 100000,
    pnl: 20000,
    pct: 25,
    industry: '電子零組件',
  },
  {
    code: SWEEP_TOKENS.holdingUnpriced.code,
    name: SWEEP_TOKENS.holdingUnpriced.name,
    qty: 500,
    cost: 100,
    price: null,
    value: null,
    pnl: null,
    integrityIssue: 'missing-price',
    industry: '其他',
  },
]

export const SWEEP_WATCHLIST = [
  {
    code: SWEEP_TOKENS.watchlist.code,
    name: SWEEP_TOKENS.watchlist.name,
    entryPrice: 120,
    currentPrice: 128,
    priceSource: 'market',
    status: '觀察中',
    note: `${SWEEP_TOKENS.watchlist.name}留意量能`,
  },
]

export const SWEEP_WATCHLIST_ROWS = SWEEP_WATCHLIST.map((item) => ({
  item,
  relatedEvents: [],
  eventsChecked: true,
  hits: 0,
  misses: 0,
  pendingCount: 0,
  trackingCount: 0,
}))

export const SWEEP_TRADE_LOG = [
  {
    id: 'sweep-log-soldout',
    date: '2026/12/20',
    time: '10:30',
    loggedAt: '2026-12-20T02:30:00Z',
    action: '賣出',
    code: SWEEP_TOKENS.soldOutLog.code,
    name: SWEEP_TOKENS.soldOutLog.name,
    qty: 1000,
    price: 60,
    amount: 60000,
    memo: `${SWEEP_TOKENS.soldOutLog.name}出清`,
  },
]

export const SWEEP_NEWS_EVENTS = [
  {
    id: 'ev-sweep-title',
    title: `${SWEEP_TOKENS.eventTitle.name}法說會登場`,
    detail: `觀察 ${SWEEP_TOKENS.eventTitle.code} 展望`,
    date: '2026/12/29',
    eventDate: '2026-12-29',
    stocks: [SWEEP_TOKENS.holdingMain.code],
    stockCodes: [SWEEP_TOKENS.holdingMain.code],
    recordType: 'event',
    status: 'pending',
    eventType: 'conference',
  },
  {
    id: 'ev-sweep-watchlist-untagged',
    title: `${SWEEP_TOKENS.watchlist.name}公布營收`,
    detail: `留意 ${SWEEP_TOKENS.watchlist.code}`,
    date: '2026/12/30',
    eventDate: '2026-12-30',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'revenue',
  },
  {
    id: 'ev-sweep-soldout-untagged',
    title: `${SWEEP_TOKENS.soldOutLog.name}股東臨時會`,
    detail: `前持股 ${SWEEP_TOKENS.soldOutLog.code}`,
    date: '2026/12/31',
    eventDate: '2026-12-31',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'shareholding-meeting',
  },
  {
    id: 'ev-sweep-reason-untagged',
    title: '供應鏈法說季觀察',
    pred: 'up',
    predReason: `${SWEEP_TOKENS.eventReason.name}（${SWEEP_TOKENS.eventReason.code}）受惠最多`,
    reason: `${SWEEP_TOKENS.holdingMain.name}毛利率受影響`,
    companyName: SWEEP_TOKENS.eventReason.name,
    date: '2027/01/02',
    eventDate: '2027-01-02',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'macro',
  },
  {
    id: 'ev-sweep-needs-review',
    title: `${SWEEP_TOKENS.needsReview.name}待復盤事件`,
    detail: `追蹤 ${SWEEP_TOKENS.needsReview.code}`,
    date: '2026/12/15',
    eventDate: '2026-12-15',
    stocks: [SWEEP_TOKENS.needsReview.code],
    stockCodes: [SWEEP_TOKENS.needsReview.code],
    recordType: 'event',
    status: 'pending',
    eventType: 'earnings',
  },
  {
    id: 'ev-sweep-macro',
    title: '美國 CPI 公布',
    detail: '總經通膨觀察',
    date: '2027/01/10',
    eventDate: '2027-01-10',
    stocks: [],
    stockCodes: [],
    recordType: 'event',
    status: 'pending',
    eventType: 'macro',
  },
]

export const SWEEP_LEGACY_REPORT = {
  id: 'legacy-sweep-report-1',
  date: '2026/12/23',
  marketDate: '2026-12-23',
  time: '15:30',
  analysisStage: 't1-confirmed',
  analysisStageLabel: '資料確認版',
  analysisStatus: 'succeeded',
  analysisVersion: 2,
  totalVal: 200000,
  totalTodayPnl: 1200,
  holdingsCount: 3,
  stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 2 },
  stockBreakdownRows: [
    {
      code: SWEEP_TOKENS.legacyReport.code,
      name: SWEEP_TOKENS.legacyReport.name,
      todayPct: 2.5,
      signal: '順風 · 觀察延續',
      rowKind: 'signal',
    },
  ],
  finmindConfirmation: {
    expectedMarketDate: '2026-12-23',
    status: 'confirmed',
    pendingCodes: [],
  },
  signalSummary: `焦點 ${SWEEP_TOKENS.legacyReport.name}（${SWEEP_TOKENS.legacyReport.code}）`,
  heroCopy: `主線延續 ${SWEEP_TOKENS.legacyReport.name}`,
  conclusionHeadline: `${SWEEP_TOKENS.legacyReport.name} 領漲`,
  conclusionAccent: SWEEP_TOKENS.legacyReport.name,
  conclusionPullquote: `${SWEEP_TOKENS.legacyReport.code} 量價齊揚`,
  pullquote: `${SWEEP_TOKENS.legacyReport.name}（${SWEEP_TOKENS.legacyReport.code}）`,
  insight: `${SWEEP_TOKENS.legacyReport.name}（${SWEEP_TOKENS.legacyReport.code}）量增`,
  aiInsight: `AI 分析：${SWEEP_TOKENS.legacyReport.name}（${SWEEP_TOKENS.legacyReport.code}）表現強勁`,
  summary: `摘要：${SWEEP_TOKENS.legacyReport.name}`,
  fundamentalSummary: `基本面：${SWEEP_TOKENS.legacyReport.name}（${SWEEP_TOKENS.legacyReport.code}）營收向上`,
  fundamentalInsight: `洞察：${SWEEP_TOKENS.legacyReport.name}`,
  aiHeadline: `${SWEEP_TOKENS.legacyReport.name} 標題`,
  verdict: `${SWEEP_TOKENS.legacyReport.name} 結論`,
  changes: [
    {
      code: SWEEP_TOKENS.legacyReport.code,
      name: SWEEP_TOKENS.legacyReport.name,
      action: '持有',
      reason: `${SWEEP_TOKENS.legacyReport.name}突破`,
    },
  ],
  needsReview: [
    {
      id: 'nr-sweep-1',
      title: `${SWEEP_TOKENS.needsReview.name}待復盤`,
      stocks: [SWEEP_TOKENS.needsReview.code],
    },
  ],
  anomalies: [
    {
      code: SWEEP_TOKENS.legacyReport.code,
      name: SWEEP_TOKENS.legacyReport.name,
      reason: `${SWEEP_TOKENS.legacyReport.name}異常放量`,
    },
  ],
  eventCorrelations: [
    {
      title: `${SWEEP_TOKENS.legacyReport.name}關聯事件`,
      date: '2026/12/23',
      relatedStocks: [
        { code: SWEEP_TOKENS.legacyReport.code, name: SWEEP_TOKENS.legacyReport.name },
      ],
    },
  ],
  eventAssessments: [
    {
      title: `${SWEEP_TOKENS.legacyReport.name}評估`,
      code: SWEEP_TOKENS.legacyReport.code,
    },
  ],
  tomorrowActionCard: {
    title: `${SWEEP_TOKENS.legacyReport.name} 明日觀察`,
    body: `${SWEEP_TOKENS.legacyReport.code} 留意量能`,
  },
  aggregateStats: {
    summary: `${SWEEP_TOKENS.legacyReport.name}貢獻最大`,
    netEffectText: `${SWEEP_TOKENS.legacyReport.code}淨影響`,
    headline: `${SWEEP_TOKENS.legacyReport.name}統計`,
  },
}

export const SWEEP_LEGACY_MORNING_NOTE = {
  id: 'morning-sweep-1',
  date: '2026/12/24',
  marketDate: '2026-12-24',
  headline: `今早看 ${SWEEP_TOKENS.legacyMorning.name}（${SWEEP_TOKENS.legacyMorning.code}）`,
  summary: `${SWEEP_TOKENS.legacyMorning.name} 值得追蹤`,
  lead: `${SWEEP_TOKENS.legacyMorning.code} 盤前焦點`,
  focusPoints: [`${SWEEP_TOKENS.legacyMorning.name} 留意開盤量`],
  sections: {
    todayEvents: [
      {
        title: `${SWEEP_TOKENS.legacyMorning.name}法說會`,
        stocks: [SWEEP_TOKENS.legacyMorning.code],
      },
      {
        title: '美國 CPI 公布',
        stocks: [],
      },
    ],
    holdingStatus: [
      {
        code: SWEEP_TOKENS.holdingMain.code,
        name: SWEEP_TOKENS.holdingMain.name,
        conviction: 'HIGH',
        pillarSummary: '核心持股',
      },
    ],
    watchlistAlerts: [
      {
        code: SWEEP_TOKENS.watchlist.code,
        name: SWEEP_TOKENS.watchlist.name,
        entryPrice: 120,
        currentPrice: 128,
        priceSource: 'market',
      },
    ],
  },
}

export const SWEEP_STRATEGY_BRAIN = {
  rules: [
    {
      text: `${SWEEP_TOKENS.strategyBrain.name}（${SWEEP_TOKENS.strategyBrain.code}）跌破月線減碼`,
    },
  ],
  candidateRules: [{ text: `觀察 ${SWEEP_TOKENS.strategyBrain.name}` }],
  checklists: {
    preEntry: [`進場前先看 ${SWEEP_TOKENS.strategyBrain.name}`],
    preAdd: [],
    preExit: [],
  },
  commonMistakes: [`追高 ${SWEEP_TOKENS.strategyBrain.name}`],
  lessons: [{ date: '2026/12/20', text: `${SWEEP_TOKENS.strategyBrain.name} 太早賣` }],
  stats: { hitRate: '60%', totalAnalyses: 10 },
}

export const SWEEP_MARKET_QUOTES = {
  [SWEEP_TOKENS.holdingMain.code]: {
    code: SWEEP_TOKENS.holdingMain.code,
    name: SWEEP_TOKENS.holdingMain.name,
    price: 100,
    close: 100,
  },
  [SWEEP_TOKENS.holdingDup.code]: {
    code: SWEEP_TOKENS.holdingDup.code,
    name: SWEEP_TOKENS.holdingDup.name,
    price: 50,
    close: 50,
  },
  [SWEEP_TOKENS.watchlist.code]: {
    code: SWEEP_TOKENS.watchlist.code,
    name: SWEEP_TOKENS.watchlist.name,
    price: 128,
    close: 128,
  },
}

export function collectAllExposedSurfaceStrings(root) {
  const values = [root.textContent || '']
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let node = root
  while (node) {
    if (node instanceof Element) {
      for (const attr of node.attributes) {
        if (
          attr.name === 'title' ||
          attr.name === 'aria-label' ||
          attr.name === 'placeholder' ||
          attr.name.startsWith('data-')
        ) {
          values.push(attr.value)
        }
      }
      if (
        node instanceof HTMLInputElement ||
        node instanceof HTMLTextAreaElement ||
        node instanceof HTMLSelectElement
      ) {
        values.push(node.value || '')
      }
    }
    node = walker.nextNode()
  }
  return values.join('\n')
}

export function findLeakedTokens(text, tokens = ALL_SWEEP_STRINGS) {
  return tokens.filter((token) => text.includes(token))
}
