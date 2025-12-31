// @ts-check

export const SCREENSHOT_PARITY_NOW_ISO = '2026-04-28T05:37:00.000Z'
export const SCREENSHOT_PARITY_NOW_MS = Date.parse(SCREENSHOT_PARITY_NOW_ISO)
export const SCREENSHOT_PARITY_MARKET_DATE = '2026-04-28'
export const SCREENSHOT_PARITY_PORTFOLIO_ID = 'me'
export const TRADE_DISCLAIMER_STORAGE_KEY = 'trade-disclaimer-v1-ack-at'

export const CANONICAL_DRAWER_STOCK = Object.freeze({
  code: '702157',
  name: '華星光元大58購',
  industry: '權證',
  kind: 'warrant',
  type: '權證',
  qty: 4000,
  shares: 4000,
  cost: 1.29,
  price: 3.35,
  value: 13400,
  market: 13400,
  pnl: 8240,
  pct: 159.69,
  badge: '本週主力',
})

export const CANONICAL_HOLDINGS = Object.freeze([
  CANONICAL_DRAWER_STOCK,
  holding('053848', '亞翔凱基5B購', '權證', 'warrant', 8000, 1.81, 2.23, 17840, 3360, 23.2),
  holding('2313', '華通', 'PCB', 'stock', 40, 187.5, 236.5, 9460, 1960, 26.13),
  holding('3017', '奇鋐', '散熱', 'stock', 2, 1400, 1905, 19050, 1010, 36.07),
  holding('3443', '創意', 'IC 設計', 'stock', 3, 2566.67, 2290, 11450, -830, -10.78),
  holding('2408', '南亞科', '記憶體', 'stock', 30, 67.2, 74.9, 2247, 231, 11.46),
  holding('4583', '台灣精銳', '機械', 'stock', 5, 734, 629, 6290, -525, -14.31),
  holding('3491', '昇達科', '射頻', 'stock', 3, 1276.67, 1445, 4335, 505, 13.19),
  holding('8227', '巨有科技', 'AI', 'stock', 3, 146.57, 128, 384, -390, -12.67),
  holding('3006', '晶豪科', '記憶體', 'stock', 12, 164, 194.5, 2334, 366, 18.6),
  holding('2308', '台達電', '電源', 'stock', 2, 1287.5, 1440, 14400, 305, 11.84),
  holding('1560', '中砂', '半導體設備', 'stock', 3, 537, 460, 1380, -231, -14.34),
  holding('6862', '三集瑞-KY', '電子零組件', 'stock', 16, 197.82, 209.5, 8380, 199, 5.9),
  holding('00637L', '滬深300正2', 'ETF', 'etf', 21, 18.99, 19.96, 4191.6, 137, 5.11),
  holding('1717', '長興', '化工', 'stock', 30, 66.1, 63.7, 6370, -103, -3.63),
  holding('6770', '力積電', '晶圓代工', 'stock', 80, 68.05, 71.7, 10755, 573, 5.36),
  holding('2543', '皇昌', '營造', 'stock', 5, 78.3, 71.6, 358, -40, -8.56),
  holding('3231', '緯創', 'AI 伺服器', 'stock', 2, 134.53, 134, 268, -6, -0.41),
  holding('6274', '台燿', 'CCL', 'stock', 1, 507, 505, 505, -6, -0.39),
  holding('705200', '加百裕國票58購', '權證', 'warrant', 10, 1.06, 1.06, 10.6, 0, 0),
])

export const CANONICAL_NEWS_EVENTS = Object.freeze([
  {
    id: 'e01',
    lane: 'news',
    dayOffset: -1,
    time: 16.4,
    ticker: '2330',
    title: '外資連 3 日買超台積電 1.4 萬張',
    source: '工商時報',
    impact: 'med',
  },
  {
    id: 'e02',
    lane: 'institution',
    dayOffset: -1,
    time: 14.8,
    ticker: '3017',
    title: '法人買超奇鋐 1,820 張，連 5 日加碼',
    source: '集保',
    impact: 'high',
  },
  {
    id: 'e03',
    lane: 'signal',
    dayOffset: -1,
    time: 13.6,
    ticker: '702157',
    title: '華星光購爆量 +312% 突破布林上軌',
    source: 'AI 偵測',
    impact: 'high',
  },
  {
    id: 'e04',
    lane: 'news',
    dayOffset: -1,
    time: 11.2,
    ticker: '3013',
    title: '晟銘電法說：IT 訂單能見度低於預期',
    source: 'MoneyDJ',
    impact: 'high',
  },
  {
    id: 'e05',
    lane: 'signal',
    dayOffset: -1,
    time: 9.5,
    ticker: '3013',
    title: '跌破年線且跳空 -3.1%，停損預警',
    source: 'AI 偵測',
    impact: 'high',
  },
  {
    id: 'e06',
    lane: 'industry',
    dayOffset: -1,
    time: 8,
    title: '蘋果供應鏈：iPhone 17 Pro 散熱模組規格升級',
    source: 'DigiTimes',
    impact: 'med',
  },
  {
    id: 'e10',
    lane: 'policy',
    dayOffset: 0,
    time: 9,
    title: '主計總處公布 4 月 PMI 指數',
    source: '主計總處',
    impact: 'med',
  },
  {
    id: 'e11',
    lane: 'institution',
    dayOffset: 0,
    time: 13.5,
    ticker: '2330',
    title: '外資今買超台積電 4,210 張',
    source: '集保',
    impact: 'high',
  },
  {
    id: 'e12',
    lane: 'signal',
    dayOffset: 0,
    time: 13.2,
    ticker: '3017',
    title: '奇鋐 KD 高檔背離，短線過熱訊號',
    source: 'AI 偵測',
    impact: 'med',
  },
  {
    id: 'e13',
    lane: 'news',
    dayOffset: 0,
    time: 13.4,
    ticker: '2454',
    title: '聯發科衛星通訊晶片切入 Starlink',
    source: '經濟日報',
    impact: 'med',
  },
  {
    id: 'e14',
    lane: 'earnings',
    dayOffset: 0,
    time: 15,
    ticker: '2308',
    title: '台達電 Q1 法說會（盤後）',
    source: '公開資訊觀測站',
    impact: 'high',
  },
  {
    id: 'e20',
    lane: 'earnings',
    dayOffset: 1,
    time: 14,
    ticker: '3017',
    title: '奇鋐法說會',
    source: '公開資訊觀測站',
    impact: 'high',
  },
  {
    id: 'e21',
    lane: 'policy',
    dayOffset: 1,
    time: 20,
    title: '美國 4 月 ADP 就業人數',
    source: 'ADP',
    impact: 'med',
  },
  {
    id: 'e22',
    lane: 'industry',
    dayOffset: 2,
    time: 9,
    title: '台積電月營收公布（4 月）',
    source: '台積電',
    impact: 'high',
  },
  {
    id: 'e23',
    lane: 'earnings',
    dayOffset: 2,
    time: 14,
    ticker: '2330',
    title: '台積電 Q1 法說會',
    source: '公開資訊觀測站',
    impact: 'high',
  },
  {
    id: 'e24',
    lane: 'policy',
    dayOffset: 2,
    time: 2,
    title: 'Fed FOMC 利率決議（台灣時間凌晨）',
    source: 'Federal Reserve',
    impact: 'high',
  },
  {
    id: 'e25',
    lane: 'dividend',
    dayOffset: 3,
    time: 9,
    ticker: '2308',
    title: '台達電除息日（每股 7.5 元）',
    source: '公開資訊觀測站',
    impact: 'med',
  },
  {
    id: 'e26',
    lane: 'unlock',
    dayOffset: 3,
    time: 9,
    ticker: '6862',
    title: '三集瑞-KY 私募解禁（占股本 4.2%）',
    source: '公開資訊觀測站',
    impact: 'med',
  },
  {
    id: 'e27',
    lane: 'earnings',
    dayOffset: 4,
    time: 14,
    ticker: '3491',
    title: '昇達科法說會',
    source: '公開資訊觀測站',
    impact: 'med',
  },
  {
    id: 'e28',
    lane: 'policy',
    dayOffset: 4,
    time: 20.5,
    title: '美國 4 月非農就業 / 失業率',
    source: 'BLS',
    impact: 'high',
  },
  {
    id: 'e29',
    lane: 'industry',
    dayOffset: 5,
    time: 9,
    title: 'Computex 2026 開展（台北南港）',
    source: 'TAITRA',
    impact: 'high',
  },
  {
    id: 'e30',
    lane: 'dividend',
    dayOffset: 6,
    time: 9,
    ticker: '2330',
    title: '台積電除息日（每股 4.0 元）',
    source: '公開資訊觀測站',
    impact: 'high',
  },
  {
    id: 'e31',
    lane: 'earnings',
    dayOffset: 7,
    time: 15,
    ticker: '3443',
    title: '創意法說會',
    source: '公開資訊觀測站',
    impact: 'med',
  },
])

export const CANONICAL_TRADE_ROWS = Object.freeze([
  {
    id: 'trade-20260428-3017-buy',
    code: '3017',
    name: '奇鋐',
    action: 'BUY',
    qty: 1,
    price: 1905,
    tradeDate: '2026/04/28',
    confidence: 99,
    source: 'broker-screenshot',
  },
  {
    id: 'trade-20260428-3013-sell',
    code: '3013',
    name: '晟銘電',
    action: 'SELL',
    qty: 10,
    price: 99,
    tradeDate: '2026/04/28',
    confidence: 96,
    source: 'broker-screenshot',
  },
])

export const CANONICAL_LOG_ROWS = Object.freeze([
  logRow('l1', 'BUY', '3017', '奇鋐', 1, 1905, '2026/04/28', '14:08', 'parse', {
    memo: '法人連 5 日買超，加碼一張',
    amount: 1905,
  }),
  logRow('l2', 'SELL', '3013', '晟銘電', 10, 99, '2026/04/28', '14:08', 'parse', {
    memo: '法說毛利下修，先出 1/3',
    amount: 990,
    realized: -269,
  }),
  logRow('l3', 'BUY', '8227', '巨有科技', 5, 128, '2026/04/24', '10:32', 'manual', {
    memo: 'AI 題材回檔加碼',
    amount: 640,
  }),
  logRow('l4', 'BUY', '702157', '華星光元大58購', 4000, 1.29, '2026/04/22', '13:45', 'audit', {
    memo: '主力進場那天跟到',
    amount: 5160,
  }),
  logRow('l5', 'BUY', '2308', '台達電', 1, 1287.5, '2026/04/18', '09:12', 'parse', {
    memo: '電源股長線抱',
    amount: 1287.5,
  }),
  logRow('l6', 'SELL', '6770', '力積電', 5, 71.7, '2026/04/15', '11:24', 'manual', {
    memo: '部分減碼',
    amount: 358.5,
    realized: 18,
  }),
])

const CANONICAL_WAITING_ASSESSMENTS = Object.freeze([
  waitingAssessment('2330', '台積電', '順風 · 主升段未走完', '+3.20%', true, '收 1,045 · 站穩季線'),
  waitingAssessment('3017', '奇鋐', '熱風險 · 不建議追價', '+5.40%', false, '一日噴 5%，散戶湧入'),
  waitingAssessment('2891', '中信金', '穩風 · 持續持有', '+1.22%', true, '配息題材發酵中'),
  waitingAssessment('2454', '聯發科', '逆風 · 留意停損', '-2.71%', true, '外資賣超 14 億'),
  waitingAssessment('3013', '晟銘電', '危險 · 建議停損', '-3.10%', true, '已破停損線'),
])

const CANONICAL_WAITING_TEASERS = Object.freeze([
  { tag: '法人', body: '外資從上週連 3 賣轉買超 96 億', weight: '高' },
  { tag: '個股', body: '聯發科盤中跌破季線 1,080，下殺賣壓加重', weight: '中' },
  { tag: '個股', body: '奇鋐量放大 2.3 倍，融資餘額單日 +12%', weight: '中' },
])

const CANONICAL_WEEKLY_ACCOUNTABILITY = Object.freeze([
  { date: '04/22', judgment: '建議減碼權證集中部位', result: '隔日權證 -8.2%', correct: true },
  { date: '04/23', judgment: '看好半導體權值反彈', result: '次日台積電 +2.4%', correct: true },
  { date: '04/24', judgment: '中信金穩風 · 續抱', result: '近 3 日 +2.8%', correct: true },
  { date: '04/25', judgment: '聯發科警示停損', result: '今日 -2.71% · 觸發', correct: true },
  {
    date: '04/28',
    judgment: '奇鋐熱風險 · 不追價',
    result: '今日仍 +5.4% · AI 判錯',
    correct: false,
  },
])

const CANONICAL_PARTIAL_PREVIEW_EVENTS = Object.freeze([
  { tag: '異常', body: '聯發科外資賣超連 3 日，量能反向放大', weight: '高' },
  { tag: '異常', body: '奇鋐融資餘額 24 小時跳增 12%', weight: '中' },
  { tag: '法人', body: '外資從連 3 賣轉買超 96 億', weight: '高' },
  { tag: '事件', body: '台積電法說預估上修 · 5/2 公布', weight: '中' },
  { tag: '個股', body: '3013 晟銘電破預設停損線 -21.65%', weight: '高' },
])

const CANONICAL_MARKET_SNAPSHOT = Object.freeze({
  taiexValue: 21540,
  taiexPct: 0.82,
  foreignNetBuy: 96.4,
  foreignNetBuyChange: '連 3 賣轉買',
  portfolioFloat: 18420,
  portfolioFloatPct: 0.61,
  anomalyCount: 2,
  anomalySummary: '聯發科 / 3013',
})

const CANONICAL_READY_STOCKS = Object.freeze([
  readyStock(
    '2330',
    '台積電',
    3.2,
    28,
    '順風 · 加碼有理',
    'AI 判定為 順風，外資買超權值核心，主升段未走完。',
    'AI 判讀為 順風。外資買超 96 億有 41% 集中在台積電一檔，季線站穩加上 5G 終端拉貨潮，主升段未走完。',
    ['外資買超 39.4 億 · 連 7 買', '法人目標價 1,150（中信投顧）', '季線 967 已站穩 8 個交易日'],
    '結論：順風，外資買超權值核心，主升段未走完。',
    { isAnomaly: false, isTailwind: true, isHeadwind: false }
  ),
  readyStock(
    '3017',
    '奇鋐',
    5.4,
    9,
    '熱風險 · 觀察追價',
    '散熱題材一日噴 +5.4%，AI 判定為熱風險訊號。',
    '融資增 12%、外資只買 0.8 億，散戶在追。你已賺一段，不建議追價，等回測 5 日線。',
    ['融資餘額 +12% · 1 日跳增', '外資買超僅 0.8 億 · 不對稱', '建議停利提至 358（成本 +18%）'],
    '結論：熱風險，散熱題材一日噴 5%，留意尾盤鎖定。',
    { isAnomaly: false, isTailwind: true, isHeadwind: false }
  ),
  readyStock(
    '2891',
    '中信金',
    1.22,
    8,
    '穩風 · 持續持有',
    '盤整中緩漲 +1.22%，配息題材尚未發酵。',
    'AI 判定為穩風。這是部位裡的低 beta 腳，不需動作。',
    ['預估殖利率 5.8% · 高於同業', '六月除息題材 · 還有 2 個月', '法人持股比 42%（穩定）'],
    '結論：穩風，金融股低 beta 防禦腳，續抱即可。',
    { isAnomaly: false, isTailwind: true, isHeadwind: false }
  ),
  readyStock(
    '2454',
    '聯發科',
    -2.71,
    11,
    '逆風 · 檢查停損',
    '今天 -2.71%，外資賣超 14 億，是你今日最大拖累。',
    'AI 觸發 -3% Gate，建議今晚做一次部位檢查。不是叫你賣，是叫你想清楚為什麼還抱。',
    [
      '外資賣超 14.2 億 · 連 3 賣',
      '已跌破 5 日線 · 季線支撐 1,098',
      '停損預設 1,080 · 距現價 -2.4%',
    ],
    '結論：逆風，AI 觸發 -3% Gate，建議今晚審視部位。',
    { isAnomaly: true, isTailwind: false, isHeadwind: true }
  ),
  readyStock(
    '3013',
    '晟銘電',
    -3.1,
    4,
    '危險 · 已破停損',
    '從成本累計 -21.65%，已破停損線。',
    'AI 不會幫你賣，但這檔留著的成本，是讓你錯過台積電加碼。今晚請做一個決定。',
    [
      '累計虧損 -21.65% · 破預設停損 -15%',
      '產業逆風 · 同業平均 -8%',
      '機會成本：少加碼台積電 0.5%',
    ],
    '結論：危險，已破停損線 -21.65%，請今晚做決定。',
    { isAnomaly: true, isTailwind: false, isHeadwind: true }
  ),
])

export const SCREENSHOT_PARITY_SURFACES = Object.freeze({
  // Phase 5a (Qwen R1 R2-2 + R2 follow-up): documentation-only field
  // — NOT auto-applied by the screenshot capture harness. When manually
  // re-capturing the 01-holdings baseline, append the query string below
  // to the captured URL. Pre-Phase-5a, HoldingsTable hardcoded `702157`
  // as default-expanded; Phase 5a replaced that with `sorted[0]?.code`
  // (default sort = `code` asc, so the first row is `00637L` from
  // CANONICAL_HOLDINGS, not 702157). The URL query param documents the
  // intended expanded holding for a future canonical capture. No baseline
  // png exists yet, so there is no immediate regression. If the harness
  // ever gains a real query-applying step, rename this field to
  // `captureQuery` and wire it into `scripts/capture-screenshot-parity.mjs`.
  '/holdings-list': {
    family: 'holdings',
    reference: '01-holdings',
    captureQueryNote: 'expandedStock=702157',
    expectedSelectors: ['[data-testid="holdings-panel"]', '[data-testid="holding-row-702157"]'],
    expectedText: ['一行就是一檔。'],
  },
  '/holdings-drawer': {
    family: 'holdings',
    reference: '02-holdings-drawer',
    expectedSelectors: [
      '[data-testid="holding-detail-pane-desktop"], [data-testid="holding-detail-pane-mobile"]',
      '[data-testid="holding-drawer-canonical-title"]',
    ],
    expectedText: ['華星光元大58購'],
  },
  '/daily-waiting': {
    family: 'daily',
    reference: '03-daily-waiting',
    expectedSelectors: ['[data-testid="daily-waiting-state"]'],
    expectedText: ['目前沒有可顯示的最新收盤分析。'],
  },
  '/daily-partial': {
    family: 'daily',
    reference: '04-daily-partial',
    expectedSelectors: ['[data-testid="daily-partial-state"]'],
    expectedText: ['不是完整確認版。'],
  },
  '/daily-ready': {
    family: 'daily',
    reference: '05-daily-ready',
    expectedSelectors: ['[data-testid="daily-ready-state"]'],
    expectedText: ['盤後兩步驟。'],
  },
  '/news-stream': {
    family: 'news',
    reference: '06-news-stream',
    expectedSelectors: ['[data-testid="news-panel"]', '[data-testid="news-layout"]'],
    expectedText: ['只挑跟你持倉有關的。'],
  },
  '/news-timeline': {
    family: 'news',
    reference: '07-news-timeline',
    expectedSelectors: ['[data-testid="news-panel"]', '[data-testid="information-timeline"]'],
    expectedText: ['時間軸'],
  },
  '/trade-upload': {
    family: 'trade',
    reference: '08-trade-upload',
    expectedSelectors: ['[data-testid="trade-panel"]', '[data-testid="trade-wizard-upload-zone"]'],
    expectedText: ['把今天的成交放進來。'],
  },
  '/trade-parse': {
    family: 'trade',
    reference: '09-trade-parse',
    expectedSelectors: ['[data-testid="trade-panel"]', '[data-testid="trade-parse-results"]'],
    expectedText: ['解析'],
  },
  '/trade-preview': {
    family: 'trade',
    reference: '10-trade-preview',
    expectedSelectors: ['[data-testid="trade-panel"]', '[data-testid="trade-preview-panel"]'],
    expectedText: ['預覽'],
  },
  '/trade-done': {
    family: 'trade',
    reference: '11-trade-done',
    expectedSelectors: ['[data-testid="trade-panel"]', '[data-testid="trade-wizard-applied"]'],
    expectedText: ['完成'],
  },
  '/trade-log': {
    family: 'log',
    reference: '12-log',
    expectedSelectors: ['[data-testid="trade-log-panel"]', '[data-testid="trade-log-list"]'],
    expectedText: ['所有成交，一覽到底。'],
  },
})

/**
 * @param {string} surfaceId
 */
export function getScreenshotParitySurface(surfaceId) {
  return SCREENSHOT_PARITY_SURFACES[surfaceId] || null
}

export function listScreenshotParitySurfaceIds() {
  return Object.keys(SCREENSHOT_PARITY_SURFACES)
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ surfaceId: string, captureState?: Record<string, unknown> }} row
 */
export async function seedScreenshotParityState(page, row) {
  const captureState = normalizeCaptureState(row.captureState || {})
  const jsonStorage = buildJsonStorage(captureState)
  const rawStorage = buildRawStorage(captureState)

  await page.clock.install({ time: SCREENSHOT_PARITY_NOW_MS }).catch(() => {})
  await page.addInitScript(
    ({ captureState, jsonStorage, rawStorage, surfaceId }) => {
      window.localStorage.clear()
      window.sessionStorage.clear()
      window.__designState = captureState
      window.__screenshotParityState = {
        surfaceId,
        captureState,
        version: '2026-05-09-t1',
      }

      for (const [key, value] of Object.entries(jsonStorage)) {
        window.localStorage.setItem(key, JSON.stringify(value))
      }
      for (const [key, value] of Object.entries(rawStorage)) {
        window.localStorage.setItem(key, String(value))
      }
    },
    { captureState, jsonStorage, rawStorage, surfaceId: row.surfaceId }
  )

  await stubScreenshotParityApis(page)
}

/**
 * @param {import('@playwright/test').Page} page
 */
export async function stubScreenshotParityApis(page) {
  await page.route('**/api/brain**', async (route) => {
    const method = route.request().method().toUpperCase()
    if (method === 'GET') {
      await fulfillJson(route, {
        holdings: CANONICAL_HOLDINGS,
        events: CANONICAL_NEWS_EVENTS,
        history: buildDailyHistory(),
        brain: null,
      })
      return
    }
    await fulfillJson(route, { ok: true })
  })

  await page.route('**/api/research*', async (route) => {
    await fulfillJson(route, { reports: [] })
  })
  await page.route('**/api/target-prices*', async (route) => {
    const code = new URL(route.request().url()).searchParams.get('code') || ''
    await fulfillJson(route, { code, reports: [], updatedAt: null, isNew: false })
  })
  await page.route('**/api/portfolio-snapshots*', async (route) => {
    await fulfillJson(route, { snapshots: [] })
  })
  await page.route('**/api/twse-market-data*', async (route) => {
    await fulfillJson(route, { items: [] })
  })
  await page.route('**/api/analyst-reports*', async (route) => {
    await fulfillJson(route, { items: [], reports: [] })
  })
  await page.route('**/api/tracked-stocks*', async (route) => {
    await fulfillJson(route, { trackedStocks: [] })
  })
}

/**
 * @param {Record<string, unknown>} captureState
 */
function normalizeCaptureState(captureState) {
  const tab = typeof captureState.tab === 'string' && captureState.tab ? captureState.tab : 'daily'
  return {
    ...captureState,
    tab,
    device:
      typeof captureState.device === 'string' && captureState.device ? captureState.device : 'both',
  }
}

/**
 * @param {Record<string, unknown>} captureState
 */
function buildRawStorage(captureState) {
  return {
    'pf-onboarding-completed-v1': SCREENSHOT_PARITY_NOW_ISO,
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-last-active-tab-v1`]: captureState.tab,
    [TRADE_DISCLAIMER_STORAGE_KEY]: SCREENSHOT_PARITY_NOW_ISO,
  }
}

/**
 * @param {Record<string, unknown>} captureState
 */
function buildJsonStorage(captureState) {
  return {
    'pf-portfolios-v1': [
      {
        id: SCREENSHOT_PARITY_PORTFOLIO_ID,
        name: '小奎主要投資',
        isOwner: true,
        createdAt: '2026-04-01',
      },
    ],
    'pf-active-portfolio-v1': SCREENSHOT_PARITY_PORTFOLIO_ID,
    'pf-view-mode-v1': 'portfolio',
    'pf-schema-version': 3,
    'pf-cloud-sync-at': String(SCREENSHOT_PARITY_NOW_MS),
    'pf-analysis-cloud-sync-at': String(SCREENSHOT_PARITY_NOW_MS),
    'pf-research-cloud-sync-at': String(SCREENSHOT_PARITY_NOW_MS),
    'pf-market-price-cache-v1': {
      marketDate: SCREENSHOT_PARITY_MARKET_DATE,
      syncedAt: SCREENSHOT_PARITY_NOW_ISO,
      source: 'twse',
      status: 'success',
      prices: Object.fromEntries(
        CANONICAL_HOLDINGS.map((holdingItem) => [
          holdingItem.code,
          {
            price: holdingItem.price,
            yesterday: Number((holdingItem.price - holdingItem.price * 0.008).toFixed(2)),
            change: Number((holdingItem.price * 0.008).toFixed(2)),
            changePct: 0.8,
          },
        ])
      ),
    },
    'pf-market-price-sync-v1': {
      marketDate: SCREENSHOT_PARITY_MARKET_DATE,
      syncedAt: SCREENSHOT_PARITY_NOW_ISO,
      status: 'success',
      codes: CANONICAL_HOLDINGS.map((item) => item.code),
      failedCodes: [],
    },
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-holdings-v2`]: CANONICAL_HOLDINGS,
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-watchlist-v1`]: [],
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-news-events-v1`]: CANONICAL_NEWS_EVENTS,
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-daily-report-v1`]: resolveDailyReportSeed(captureState),
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-analysis-history-v1`]: buildDailyHistory(),
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-research-history-v1`]: [],
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-brain-v1`]: null,
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-targets-v1`]: {},
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-fundamentals-v1`]: {},
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-analyst-reports-v1`]: {},
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-holding-dossiers-v1`]: [],
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-log-v2`]: CANONICAL_LOG_ROWS,
    [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-report-refresh-meta-v1`]: {},
    'pf-applied-trade-patches-v1': ['2026-03-25-sell-039108-5000'],
    'screenshot-parity-trade-rows-v1': CANONICAL_TRADE_ROWS,
  }
}

/**
 * @param {Record<string, unknown>} captureState
 */
function resolveDailyReportSeed(captureState) {
  const dailyState = captureState.dailyState || 'ready'
  const common = {
    id: `screenshot-daily-${dailyState}-20260428`,
    date: '2026/04/28',
    weeklyHitRate: 80,
    weeklyHitRateBreakdown: { hits: 4, total: 5 },
    eventAssessments: CANONICAL_WAITING_ASSESSMENTS,
  }

  if (dailyState === 'waiting') {
    return {
      ...common,
      time: '13:42',
      totalTodayPnl: 12840,
      totalTodayPnlPct: 0.42,
      weeklyHitRate: 78,
      countdownToOpenMs: 17 * 60 * 60 * 1000 + 42 * 60 * 1000 + 8 * 1000,
      nextRitualLabel: '4/29（三）08:30 · 約 17 小時',
      waitingAssessments: CANONICAL_WAITING_ASSESSMENTS,
      waitingTeasers: CANONICAL_WAITING_TEASERS,
      analysisStage: 'waiting',
      analysisStageLabel: '等待收盤',
      analysisVersion: 3,
    }
  }

  if (dailyState === 'partial') {
    return {
      ...common,
      time: '13:36',
      generationMs: 2400,
      totalTodayPnl: 18420,
      totalTodayPnlPct: 0.61,
      weeklyAccountability: CANONICAL_WEEKLY_ACCOUNTABILITY,
      marketSnapshot: CANONICAL_MARKET_SNAPSHOT,
      previewEvents: CANONICAL_PARTIAL_PREVIEW_EVENTS,
      aiInsight: '',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '資料收齊',
      analysisVersion: 3,
    }
  }

  return {
    ...common,
    time: '13:36',
    generationMs: 2400,
    totalTodayPnl: 18420,
    totalTodayPnlPct: 0.61,
    changes: CANONICAL_READY_STOCKS,
    perfRows: CANONICAL_READY_STOCKS,
    stockBreakdownRows: CANONICAL_READY_STOCKS,
    signalSummary: '大盤站穩季線，\n半導體權值股 再度引領反彈。',
    aiInsight:
      '外資買超 96 億，集中在台積電、聯電、世界先進。你的部位在這波是順風 — 但建議檢查聯發科停損點。',
    conclusionHeadline: '今天，半導體權值\n幫你扛住了一檔該賣的。',
    conclusionAccent: '幫你扛住',
    conclusionPullquote:
      '台積電、奇鋐、中信金順風推 5 檔權重；聯發科逆風扣 1 檔；3013 晟銘電破停損 — 淨效應 +0.82%，但若 3013 沒破線，你今天會多賺 0.34%。明天起，每多抱一天 3013，就少賺一份。',
    confidencePct: 88,
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisVersion: 3,
  }
}

function buildDailyHistory() {
  return [
    {
      id: 'daily-history-20260427',
      date: '2026/04/27',
      time: '18:40',
      totalTodayPnl: 12840,
      totalTodayPnlPct: 0.42,
      changes: [
        {
          code: '2330',
          name: '台積電',
          price: 958,
          changePct: 1.2,
          todayPnl: 760,
          aiSummary: '權值股續強，隔日先確認量能。',
        },
      ],
      eventAssessments: CANONICAL_WAITING_ASSESSMENTS,
      aiInsight: '昨日判斷命中，今天先等盤後資料完成再做新結論。',
      analysisStage: 'legacy',
      analysisStageLabel: '既有版本',
      analysisVersion: 2,
    },
  ]
}

/**
 * @param {import('@playwright/test').Route} route
 * @param {unknown} payload
 */
async function fulfillJson(route, payload) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  })
}

function holding(code, name, industry, kind, shares, cost, price, market, pnl, pct) {
  const type = kind === 'warrant' ? '權證' : kind === 'etf' ? 'ETF' : '股票'
  return {
    code,
    name,
    industry,
    kind,
    type,
    qty: shares,
    shares,
    cost,
    price,
    value: market,
    market,
    pnl,
    pct,
  }
}

function waitingAssessment(code, name, judgment, actual, correct, outcome) {
  return {
    eventId: `waiting-${code}`,
    code,
    name,
    judgment,
    today_pct: actual,
    today_outcome: outcome,
    correct,
  }
}

function readyStock(
  code,
  name,
  pct,
  weight,
  signal,
  verdict,
  pullquote,
  bullets,
  verdictLine,
  flags
) {
  return {
    code,
    name,
    changePct: pct,
    todayPct: pct,
    weight,
    signal,
    aiJudgment: verdict,
    pullquote,
    evidenceBullets: bullets,
    verdictLine,
    ...flags,
  }
}

function logRow(id, action, code, name, qty, price, date, time, source, overrides = {}) {
  return {
    id,
    action,
    code,
    name,
    qty,
    shares: qty,
    price,
    date,
    tradeDate: date,
    time,
    source,
    amount: Number((qty * price).toFixed(2)),
    memo: source === 'manual' ? '手動補登' : '券商截圖匯入',
    ...overrides,
  }
}
