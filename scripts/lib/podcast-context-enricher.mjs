// @ts-check
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
import {
  formatStatisticNumber,
  readTargetEligibility,
  targetCompositionLabel,
  targetConsensusLabel,
} from '../../src/lib/targetEligibility.js'
/**
 * podcast-context-enricher.mjs
 *
 * R3.3 (per Codex 5.5 push-back #3 + #4):
 * Reads existing multi-source stores to enrich trade-decision rationale.
 *
 * Sources:
 *   - api/_lib/news-feed-store.js          (Google News RSS, populated by jcv-collect-news timer)
 *   - api/_lib/target-prices-store.js      (analyst targets, populated by jcv-collect-target-prices)
 *   - src/lib/knowledge-base/*.json        (rule-based KB tags: chip / fundamental / news / industry)
 *
 * Per Codex push-back #4: rule-based first (RAG later).
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: explicit guards.
 */
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')

let kbCache = null

/**
 * 這支 loader 讀哪些 KB 檔，是**唯一的宣告來源**。
 *
 * 之前這串檔名散在四個 `tryRead('x.json')` 呼叫裡，任何想知道「這支會讀什麼」的工具
 * （例如 preflight 的 dependency collector）都只能靠 regex 去猜呼叫的形狀——
 * helper 換個名字就靜默漏掉一個檔，而且不會有任何東西叫（Codex R35 裁決 1）。
 * 匯出成 manifest 之後，那些工具直接 import 這個常數，不再需要猜。
 */
export const KNOWLEDGE_BASE_DIR = 'src/lib/knowledge-base'

/** @type {ReadonlyArray<{ key: 'chip'|'fundamental'|'industry'|'newsCorrelation', file: string }>} */
export const KNOWLEDGE_BASE_FILES = Object.freeze([
  Object.freeze({ key: 'chip', file: 'chip-analysis.json' }),
  Object.freeze({ key: 'fundamental', file: 'fundamental-analysis.json' }),
  Object.freeze({ key: 'industry', file: 'industry-trends.json' }),
  Object.freeze({ key: 'newsCorrelation', file: 'news-correlation.json' }),
])

/**
 * 給驗證用的讀取入口：回傳 loader **實際載入的內容**。
 *
 * 沒有這個 seam 的話，「manifest 宣告了 A、loader 卻讀了 B」只能靠 mock fs 去猜，
 * 而 `tagStockFromKB` 對 roster 裡的代碼一律回空集合——拿它當 oracle 是空的
 *（Codex R36 · R131；我第一版就是那樣寫，mutation 照樣全綠）。
 */
export async function loadKnowledgeBase() {
  return loadKBOnce()
}

async function loadKBOnce() {
  if (kbCache) return kbCache
  const kbDir = path.join(ROOT, KNOWLEDGE_BASE_DIR)
  /** @type {Record<string, any>} */
  const result = { chip: null, fundamental: null, industry: null, newsCorrelation: null }
  for (const { key, file } of KNOWLEDGE_BASE_FILES) {
    const p = path.join(kbDir, file)
    if (!existsSync(p)) continue
    try {
      result[key] = JSON.parse(await readFile(p, 'utf8'))
    } catch {
      result[key] = null
    }
  }
  kbCache = result
  return result
}

/**
 * Tag a stock with KB-derived industry / theme labels (rule-based).
 *
 * @param {string} code
 * @param {object} kb - loaded KB
 * @returns {{ themes: string[], catalysts: string[], risks: string[] }}
 */
export function tagStockFromKB(code, kb) {
  const themes = new Set()
  const catalysts = new Set()
  const risks = new Set()

  // 股票關聯只能來自 stocks，不能從 fact/source/noise 等任意字串猜。
  // themes 是既有明確關聯形狀；items 的 tags 也必須有同層 stocks 才能套給個股。
  const collect = (section, intoSet) => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) return
    const matches = (entry) =>
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      Array.isArray(entry.stocks) &&
      entry.stocks.includes(code)
    const add = (label) => {
      if (typeof label !== 'string' || !label.trim()) return
      intoSet.add(label.trim().slice(0, 80))
    }
    for (const entry of Array.isArray(section.themes) ? section.themes : []) {
      if (!matches(entry)) continue
      add(entry.name)
      add(entry.theme)
    }
    for (const entry of Array.isArray(section.items) ? section.items : []) {
      if (!matches(entry) || !Array.isArray(entry.tags)) continue
      for (const tag of entry.tags) add(tag)
    }
  }

  if (
    typeof code === 'string' &&
    code.trim() &&
    kb &&
    typeof kb === 'object' &&
    !Array.isArray(kb)
  ) {
    collect(kb.industry, themes)
    collect(kb.chip, catalysts)
    collect(kb.fundamental, themes)
    collect(kb.newsCorrelation, catalysts)
  }

  return {
    themes: [...themes].slice(0, 3),
    catalysts: [...catalysts].slice(0, 3),
    risks: [...risks].slice(0, 3),
  }
}

// 片語化：裸關鍵字會把「訂單下滑」判成利多、「爆量下殺」判成利多。
// `訂單` / `爆量` / `布局` 這種中性名詞一律要求搭配方向詞才算數。
const POSITIVE_KW =
  /大漲|漲停|上修|看好|突破|創新高|新高|利多|擴產|(?:訂單|接單|出貨|營收|獲利)(?:成長|增溫|增加|回流|暢旺|滿載|放大|升溫|創高)|搶單|搶進|(?:爆量|放量)(?:上攻|長紅|大漲|創高)|買超|加碼/
// 裸 `出貨` 在台股語境多半是中性甚至偏多（「出貨增溫」「出貨成長」＝營收動能），
// 只有出現「賣方主體 + 出貨」或「逢高／高檔出貨」才是負面。中間允許少量修飾語
// （「外資大舉出貨」「主力持續出貨」），但不跨句讀點，避免跨句誤配。
const NEGATIVE_KW =
  /大跌|跌停|下修|看壞|創新低|新低|失守|利空|砍單|(?:訂單|接單|營收|獲利|毛利)(?:下滑|衰退|減少|下修|轉弱)|(?:主力|法人|大戶|外資|投信|自營商?)[^，。；、\s]{0,6}出貨|(?:逢高|高檔)出貨|下殺|衰退|警示|賣超|減碼/

// `api/news-feed.js` 的 API contract 與既有 fixture 都用 `pubDate`，collect-news 寫的是
// `publishedAt`，更舊的資料還有 `published_at` / `date`。取第一個「解析得出來」的，
// 不是第一個非空的——否則一個空字串或壞值會擋掉後面正確的欄位。
const DATE_FIELDS = ['publishedAt', 'pubDate', 'published_at', 'date']

// 允許的時鐘偏移上限。超過這個未來時間的視為壞資料，否則 `2099-01-01` 會被永久留著。
const MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000

/**
 * @param {any} item
 * @returns {number|null} epoch ms，全部欄位都解析不出來時回 null
 */
export function resolveNewsTimestamp(item) {
  for (const field of DATE_FIELDS) {
    const raw = item?.[field]
    if (raw == null || raw === '') continue
    // 型別先擋：`new Date(true)` 會變 timestamp 1（1970-01-01），
    // 於是 `publishedAt: true` 這種壞資料會被當成「解析成功但超舊」而**靜默消失**，
    // 不會進 freshnessUnknown（Codex R16）。只接受字串與有限數字。
    if (typeof raw !== 'string' && !(typeof raw === 'number' && Number.isFinite(raw))) continue
    const ts = new Date(raw).getTime()
    if (Number.isFinite(ts)) return ts
  }
  return null
}

/**
 * collect-news 每筆都帶 `relatedStocks`（`api/cron/collect-news.js` 的 `fetchStockNews`）。
 * 舊版改用 `title.includes(code)` 當相關性判準，但台灣新聞標題寫「台積電」不寫「2330」，
 * 所以連 2330 都會 0 命中、整個 news context 靜默失效。
 *
 * @param {any[]} allNews
 * @param {string} code
 * @param {{ days?: number, now?: number }} [opts]
 */
export function selectRelevantNews(allNews, code, opts = {}) {
  const days = opts.days || 7
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now()
  const cutoffMs = now - days * 24 * 60 * 60 * 1000
  const wanted = String(code || '').trim()
  if (!wanted) return []
  return (Array.isArray(allNews) ? allNews : []).filter((n) => {
    if (!matchesStock(n, wanted)) return false
    const ts = resolveNewsTimestamp(n)
    // 日期解析不出來 = 新鮮度不明。7 天窗的語意是「我確定它在窗內」，所以丟掉；
    // 丟掉的筆數由 countFreshnessUnknown 另外報，不會靜默消失。
    if (ts == null) return false
    if (ts > now + MAX_FUTURE_SKEW_MS) return false
    return ts >= cutoffMs
  })
}

/**
 * 多空判讀的材料：標題 + 本文。`description` 由新聞本文抓取器補上，
 * 沒有本文時就只剩標題（12 條 regex 打 20 字標題，訊號本來就弱）。
 *
 * @param {any} item
 */
function newsText(item) {
  // `description || body` 會讓兩欄並存時 body 被遮住。兩欄都串進來。
  return [item?.title, item?.description, item?.body]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
}

/**
 * **這一檔的**新聞裡，新鮮度無法確認的筆數：日期完全解析不出來、
 * 或落在時鐘偏移上限之外的未來（例如 `2099-01-01`）。兩者都被 `selectRelevantNews` 丟掉，
 * 用這個數字讓「被丟掉」可見，不然 renderer 會把它們當成不存在。
 *
 * 一定要先過 `matchesStock`：不然 2454 的壞日期新聞會被算進 2330 的「日期不明」。
 *
 * @param {any[]} allNews
 * @param {string} code
 * @param {{ now?: number }} [opts]
 */
export function countFreshnessUnknown(allNews, code, opts = {}) {
  const wanted = String(code || '').trim()
  if (!wanted) return 0
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now()
  return (Array.isArray(allNews) ? allNews : []).filter((n) => {
    if (!matchesStock(n, wanted)) return false
    const ts = resolveNewsTimestamp(n)
    // 兩種都是「新鮮度無法確認」：完全解析不出來，或落在時鐘偏移上限之外的未來。
    // 只算前者的話，`2099-01-01` 那筆會被丟掉又不出現在計數裡——那就還是靜默消失。
    return ts == null || ts > now + MAX_FUTURE_SKEW_MS
  }).length
}

/**
 * @param {any[]} relevant
 */
export function classifyNewsTone(relevant) {
  const items = Array.isArray(relevant) ? relevant : []
  let bullish = 0
  let bearish = 0
  let neutral = 0
  for (const n of items) {
    const text = newsText(n)
    const pos = POSITIVE_KW.test(text)
    const neg = NEGATIVE_KW.test(text)
    if (pos) bullish += 1
    if (neg) bearish += 1
    if (!pos && !neg) neutral += 1
  }
  return {
    total: items.length,
    bullish,
    bearish,
    // 一筆同時命中正負關鍵字時，bullish 與 bearish 都會 +1；直接相減會讓 neutral 變負數
    // （舊版就會印 -1）。neutral 的定義是「兩邊都沒命中的筆數」，所以獨立計數。
    neutral,
    latestTitle: items[0]?.title || null,
  }
}

/**
 * news-feed 的項目清單。
 *
 * 兩個必須同時對的層：
 * 1. `readNewsFeed()` 回的**就是 feed 本體**——`singleton-store.js` 的 `read()` 兩條 return
 *    都是 `primaryResult?.body ?? null`，沒有 `.payload` 外殼（`api/news-feed.js:91` 也是直接用）。
 * 2. feed 本體的清單 key 是 `items`（`api/cron/collect-news.js` 的 `collectNewsFeed`
 *    回 `{ items: merged, coverage, ... }`）。
 *
 * 舊版 enricher 寫 `result?.payload?.news`，兩層都錯，所以清單恆為 `[]`，
 * 下游的相關性判準連跑都沒機會跑。
 *
 * @param {any} feed
 * @returns {any[]}
 */
export function extractNewsItems(feed) {
  return Array.isArray(feed?.items) ? feed.items : []
}

/**
 * 一筆 relatedStocks 條目可能是 primitive，也可能是物件的 `code`/`stockCode`/`ticker`
 * （沿用 `src/lib/eventUtils.js` 的 `extractEventPrimaryStockCode` 已認的形狀）。
 *
 * @param {any} entry
 */
function relatedStockCode(entry) {
  const raw =
    typeof entry === 'string' || typeof entry === 'number'
      ? entry
      : entry?.code || entry?.stockCode || entry?.ticker || entry?.id || ''
  return String(raw || '').trim()
}

/**
 * 這一筆新聞是不是這一檔的。
 *
 * `dedupeNewsFeedItems` 保證每筆都有 relatedStocks 陣列。
 * 欄位**整個缺席**（舊資料）才退回字串比對；欄位存在就以它為準——
 * 空陣列＝「明確沒有關聯個股」，存在但不是陣列（null / 物件 / 字串）＝壞資料，fail closed 不猜。
 *
 * @param {any} item
 * @param {string} wanted 已 trim 的股票代號
 */
export function matchesStock(item, wanted) {
  if (!item || !item.title) return false
  if (!wanted) return false
  if (Object.prototype.hasOwnProperty.call(item, 'relatedStocks')) {
    if (!Array.isArray(item.relatedStocks)) return false
    return item.relatedStocks.some((entry) => relatedStockCode(entry) === wanted)
  }
  return newsText(item).includes(wanted)
}

/**
 * 讀 news-feed，挑出與該檔相關的新聞，分成 bullish / bearish / neutral 計數。
 *
 * @param {string} code
 * @param {{ days?: number, now?: number, logger?: any }} [opts]
 */
export async function fetchNewsContext(code, opts = {}) {
  try {
    const { readNewsFeed } = await import('../../api/_lib/news-feed-store.js')
    const result = await readNewsFeed({ logger: opts.logger || console })
    const allNews = extractNewsItems(result)
    return {
      ...classifyNewsTone(selectRelevantNews(allNews, code, opts)),
      freshnessUnknown: countFreshnessUnknown(allNews, code, opts),
    }
  } catch {
    return { total: 0, bullish: 0, bearish: 0, neutral: 0, latestTitle: null, freshnessUnknown: 0 }
  }
}

/**
 * Read analyst target-price snapshot for stock and compute upside vs current price.
 *
 * @param {string} code
 * @param {number|null} currentPrice
 */
/**
 * 偶數筆取中間兩筆的平均（統計上的 median）。舊版寫 `sorted[floor(len/2)]`，
 * 偶數筆會取到偏高的那一筆——那段程式從來沒跑到過，所以沒有既有行為要相容。
 *
 * @param {number[]} values
 */
function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** @param {string} code @param {number|null} currentPrice @param {{now?: number, currentPriceAsOf?: string}} [opts] */
export async function fetchTargetPriceContext(code, currentPrice, opts = {}) {
  // `lookedUpCode` 必須綁在**呼叫點本身**，不是事後重述參數。
  // 只回 `code` 的話它等於自報：把 store 呼叫寫死成 '3037'，收據照樣全對（Codex R23）。
  // 宣告放在 try 外面，catch 分支才拿得到。
  /** @type {string|null} */
  let lookedUpCode = null
  try {
    const { readTargetPriceSnapshot } = await import('../../api/_lib/target-prices-store.js')
    // 與 news 同一個 class：targetPricesStore 也是 createSingletonStore，`read()` 回的是 body 本體，
    // 沒有 `.payload` 外殼（`api/target-prices.js:21` 就是直接用回傳值）。舊版讀 `result.payload`
    // 恆為 undefined，所以這支對每一檔都回 hasTargets:false。
    // assignment expression：記下**真正傳進 store 的那個值**。
    const snapshot = await readTargetPriceSnapshot((lookedUpCode = code), {})
    // `buildTargetPriceSnapshot`（api/_lib/target-price-snapshot.js）寫的是
    // `targets: { reports: [{firm,target,date}], aggregate, coverageState, ... }`——
    // 是物件不是陣列。`api/target-prices.js` 讀的也是 `snapshot.targets.reports`。
    const targetsBlock = snapshot?.targets
    const reports = Array.isArray(targetsBlock?.reports) ? targetsBlock.reports : []
    // producer（`buildSnapshotTargetReports`）用 `toNullableNumber` 擋掉 `true` / `[1300]` /
    // `{valueOf}` / `Date`。consumer 這邊用裸 `Number()` 等於把 producer 關掉的洞重新打開
    // （`Number(true) === 1`、`Number([1500]) === 1500`），所以沿用同一支 parser。
    const today = opts.now != null ? new Date(opts.now) : null
    const state = readTargetEligibility(
      { code, targets: reports, targetAggregate: targetsBlock?.aggregate },
      { today }
    )
    const consensus = computeTargetConsensus({
      code,
      targets: reports,
      targetAggregate: targetsBlock?.aggregate,
      currentPrice,
      currentPriceAsOf: opts.currentPriceAsOf || null,
      today,
    })
    const median = consensus?.contributions?.length
      ? medianOf(
          consensus.contributions.map((row) => toNullableNumber(row.target ?? row.targetPrice))
        )
      : (consensus?.avgTarget ?? null)
    const upsidePct =
      consensus?.upside != null && median != null
        ? ((median - currentPrice) / currentPrice) * 100
        : null
    return {
      hasTargets: Boolean(consensus),
      count: consensus?.coverageCount ?? 0,
      median,
      upsidePct,
      lookedUpCode,
      targetPresence: state.targetPresence,
      evidenceKind: consensus?.evidenceKind ?? 'unknown',
      ownerAttestedFirmCount: consensus?.ownerAttestedFirmCount ?? 0,
      contributions: consensus?.contributions ?? [],
      coverageCount: consensus?.coverageCount ?? 0,
      source: consensus?.source ?? '',
      latestTargetDate: consensus?.latestTargetDate ?? null,
      statistic: consensus?.statistic ?? null,
    }
  } catch {
    return { hasTargets: false, count: 0, median: null, upsidePct: null, lookedUpCode }
  }
}

/**
 * High-level: build context block for a stock.
 *
 * `opts.now` 是 run 的**權威時鐘**。`runPodcastCron` 用 `opts.now` 決定 podcastDate、
 * mode、artifact 路徑；新聞的 7 日窗如果自己去讀 `Date.now()`，replay／補跑就會
 * 納入「執行當下」的新聞、排除 logical run date 附近的新聞——同一份 artifact
 * 裡兩個時間軸。所以 now 必須從 cron 一路傳到 `selectRelevantNews`。
 *
 * @param {string} code
 * @param {number|null} currentPrice
 * @param {{ now?: number, days?: number, logger?: any, currentPriceAsOf?: string }} [opts]
 */
export async function buildContext(code, currentPrice, opts = {}) {
  const kb = await loadKBOnce()
  const tags = tagStockFromKB(code, kb)
  const [news, target] = await Promise.all([
    fetchNewsContext(code, opts),
    fetchTargetPriceContext(code, currentPrice, opts),
  ])
  // `input` 是**這次呼叫實際收到的參數**，不是呼叫端事後自己講的。
  // 少了它，helper 可以「記 1500、傳 150」——收據對得上、真實用的價格卻是錯的
  //（Codex R21 實測目標價 upside 從 -67% 變成 +225%）。
  return {
    tags,
    news,
    target,
    input: Object.freeze({
      code,
      currentPrice,
      now: opts.now ?? null,
      // target 實際查的 code——證明它跟 buildContext 收到的是同一個。
      targetLookedUpCode: target?.lookedUpCode ?? null,
    }),
  }
}

/**
 * Render a 1-2 sentence rationale enrichment from context block.
 *
 * @param {{ tags: any, news: any, target: any }} ctx
 */
export function renderContextSummary(ctx) {
  const parts = []
  if (ctx.tags?.themes?.length) {
    parts.push(`產業: ${ctx.tags.themes[0]}`)
  }
  const newsTotal = Number(ctx.news?.total) || 0
  // 日期解析不出來的筆數不計入 7 日窗，但要講出來——不然「近 7 日新聞 N 則」
  // 看起來像完整覆蓋，實際上有一批被靜默丟掉。
  const unknown = Number(ctx.news?.freshnessUnknown) || 0
  if (newsTotal > 0) {
    const tone =
      ctx.news.bullish > ctx.news.bearish
        ? '偏多'
        : ctx.news.bearish > ctx.news.bullish
          ? '偏空'
          : '中性'
    const unknownNote = unknown > 0 ? `, ${unknown} 則日期不明未計入` : ''
    parts.push(
      `近 7 日新聞 ${newsTotal} 則 (${tone}: ${ctx.news.bullish}+/${ctx.news.bearish}-${unknownNote})`
    )
  } else if (unknown > 0) {
    // 全部都是壞日期時，舊寫法（要求 total > 0）會讓整段消失，看起來像「沒有新聞」。
    parts.push(`近 7 日新聞 可確認 0 則, ${unknown} 則日期不明未計入`)
  }
  if (ctx.target?.hasTargets) {
    const sign = ctx.target.upsidePct >= 0 ? '+' : ''
    const distance =
      ctx.target.upsidePct != null
        ? ` (${sign}${ctx.target.upsidePct.toFixed(0)}%)`
        : '（現價日期未確認，不計算距離）'
    const statLabel = targetConsensusLabel(ctx.target)
    const label = statLabel || '分析師目標中位'
    const valueText = statLabel ? formatStatisticNumber(ctx.target.median) : ctx.target.median
    const composition = targetCompositionLabel(ctx.target)
    parts.push(`${label} ${valueText}${distance}${composition ? ` · ${composition}` : ''}`)
  } else if (ctx.target?.targetPresence === 'reference-only') {
    parts.push('目標價：報告日期不明，僅供參考，不計算距離')
  }
  return parts.length > 0 ? parts.join(' / ') : ''
}

/**
 * 為一批 `code → price` 產生脈絡摘要。
 *
 * **刻意只收兩個純資料參數**（Codex R16 指定的 capability boundary）：
 * 不收 `tradeDecisions`、不收 `qualityGate`、不收 source Sets、不收 `opts`、不收 callback。
 * 這樣「依脈絡去改 decision row / 降 run level」在這支函式裡連寫都寫不出來——
 * 它手上根本沒有那些東西。
 *
 * @param {Iterable<[string, number|null|undefined]>} priceEntries
 * @param {number} nowMs run 的權威時鐘
 * @returns {Promise<{byCode: Map<string, string>, consumed: Array<[string, number|null, string|null, number|null, string|null]>}>}
 */
export async function buildContextSummaryByCode(priceEntries, nowMs) {
  /** @type {Map<string, string>} */
  const byCode = new Map()
  // `processed` 是給呼叫端對帳用的：**每一個輸入 code 都必須被走過**。
  // 少了它，任何 `if (<某個 ctx 條件>) return byCode` 的早退都看不出來——
  // 早退只是讓後面的股票沒有摘要，而「沒有摘要」本來就是合法狀態
  //（Codex R17 用 `neutral === 2`、R18 用 `neutral === 4` 與 `target.hasTargets` 各穿一次）。
  // 有了計數，早退就變成**對帳對不上**，跟它用什麼條件無關。
  // `consumed` 記下**實際用過的每一組五元組**：
  //   [code, price, summary, usedNow, targetLookedUpCode]
  // 只回數量的話，「早退 + 把數字補滿」「換一檔的 price」「綁錯 code」都繞得過去
  //（Codex R19）。身分對帳才擋得住——跟 mutant 挑什麼條件無關。
  /** @type {Array<[string, number|null, string|null, number|null, string|null]>} */
  const consumed = []
  for (const [code, price] of priceEntries) {
    const usedPrice = price ?? null
    let summary = null
    /** @type {{code: string, currentPrice: number|null, now: number|null, targetLookedUpCode: string|null} | null} */
    let actualInput = null
    try {
      const ctx = await buildContext(code, usedPrice, { now: nowMs })
      actualInput = ctx?.input ?? null
      summary = renderContextSummary(ctx) || null
      if (summary) byCode.set(code, summary)
    } catch {
      // non-fatal：脈絡拿不到不影響這次 run
    }
    // **算完才簽收**，而且記的是 `ctx.input`——也就是 `buildContext` 回報它**實際收到**的參數，
    // 不是這裡自己重述一次。自報的話「記 1500 傳 150」對得上收據卻用錯價（Codex R21）。
    consumed.push([
      actualInput ? actualInput.code : code,
      actualInput ? actualInput.currentPrice : usedPrice,
      summary,
      // `now` 與 target 查的 code 也要進收據：
      // 只對 (code, price) 的話，「單獨把某一檔的 now 加 1」或「target 查別檔」都對得上（Codex R22）。
      actualInput ? actualInput.now : null,
      actualInput ? actualInput.targetLookedUpCode : null,
    ])
  }
  return { byCode, consumed }
}
