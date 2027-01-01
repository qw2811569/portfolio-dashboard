import { toNullableNumber } from '../src/lib/numericUtils.js'
import { dedupeTargetObservations, targetFirmIdentity } from '../src/lib/targetReportMerge.js'
import { parseTargetReportDay } from '../src/lib/targetEligibility.js'
import { withApiAuth } from './_lib/auth-middleware.js'
import { normalizeAnalystTargetItems, parseAnalystSourceUrl } from './_lib/analyst-target-report.js'
import { hasUsableTargetPrice } from './_lib/target-price-snapshot.js'
import { createHash } from 'crypto'
import { SaxesParser } from 'saxes'
import { CHAR, NAME_CHAR, NAME_START_CHAR, S as XML_S } from 'xmlchars/xml/1.0/ed5.js'
import {
  readAnalystReportsSnapshot as readAnalystReportsSnapshotStore,
  writeAnalystReportsSnapshot as writeAnalystReportsSnapshotStore,
} from './_lib/analyst-reports-store.js'
import supplyChain from '../src/data/supplyChain.json' with { type: 'json' }
import {
  callAiRaw,
  callGeminiGrounded,
  ensureAiConfigured,
  extractGeminiText,
} from './_lib/ai-provider.js'
import {
  buildCmoneyAggregateItem,
  buildCmoneyInsightItem,
  collectCmoneyNotes,
} from './cmoney-notes.js'
import { buildCnyesAggregateItem, fetchCnyesAggregate } from './_lib/cnyes-target-price.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'
import { INIT_HOLDINGS, INIT_HOLDINGS_DEMOINSIDER } from '../src/seedData.js'
import { applyAccuracyGatePrompt } from '../src/lib/accuracyGate.js'
import { stripBuySellForInsider } from '../src/lib/tradeAiResponse.js'

const VM_ANALYST_REPORTS_PATH = '/internal/analyst-reports'
const VM_POLL_INTERVAL_MS = 1500
const VM_POLL_REQUEST_TIMEOUT_MS = 10000 // per-poll status-check deadline (bounds one hung fetch)
// Submit the refresh job ASYNCHRONOUSLY (no ?wait=1 — the bridge returns 202 + a jobId immediately) and poll it
// under ONE total deadline. A synchronous ?wait=1 POST whose deadline is shorter than the job budget would
// abort a still-running VM job and make the caller relaunch the same expensive pipeline locally (double API
// cost + two writers racing one snapshot). The submit is a fast enqueue; VM_JOB_TOTAL_TIMEOUT_MS must exceed
// the longest LEGITIMATE job (Gemini ~55s / Anthropic ~120s) so a slow-but-valid refresh completes via polling
// instead of timing out into a duplicate. Only a job that genuinely overruns the total budget falls back.
const VM_SUBMIT_TIMEOUT_MS = 15000
// Cover the worst-case LEGITIMATE sequential pipeline (Gemini ~55s → RSS ~8s → Anthropic ~120s ≈ 183s) so a
// slow-but-valid job completes via polling. Even so, the reliable duplicate-guard is NOT this constant — it is
// that a poll-timeout is treated as "VM still running" and the handler serves cached instead of relaunching.
const VM_JOB_TOTAL_TIMEOUT_MS = 190000

const STOCK_NAME_BY_CODE = new Map(
  [
    ...Object.entries(supplyChain || {}).map(([code, value]) => ({
      code,
      name: String(value?.name || '').trim(),
    })),
    ...INIT_HOLDINGS,
    ...INIT_HOLDINGS_DEMOINSIDER,
  ]
    .map((item) => [String(item?.code || '').trim(), String(item?.name || '').trim()])
    .filter(([code, name]) => code && name)
)

function decodeHtml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function pickTag(block, tag) {
  const match = block.match(new RegExp(`<${tag}(?:[^>]*)>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return decodeHtml(match?.[1] || '')
}

function parseRssItems(xml) {
  const items = Array.from(String(xml || '').matchAll(/<item\b[\s\S]*?<\/item>/gi)).map(
    (match) => match[0]
  )
  return items.map((item) => ({
    title: pickTag(item, 'title'),
    link: pickTag(item, 'link'),
    pubDate: pickTag(item, 'pubDate'),
    description: pickTag(item, 'description'),
    source: pickTag(item, 'source'),
  }))
}

function formatPublishedAt(value) {
  if (!value) return null
  const date = new Date(value)
  // Taipei calendar day of the feed's publish instant; without timeZone the VM (UTC) printed the
  // day before for anything published between Taipei 00:00 and 08:00 (#1105).
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })
}

function buildItemHash(item) {
  return createHash('sha1')
    .update([item.title, item.link, item.pubDate, item.source].join('|'))
    .digest('hex')
    .slice(0, 16)
}

const TARGET_CUE_REGEX =
  /(目標價|合理價|評價上修|評價下修|預估目標價|調升目標價|調降目標價|維持目標價)/
const TARGET_VALUE_REGEXES = [
  /目標價(?:[^0-9]{0,12})?([1-9]\d{1,3}(?:\.\d+)?)(?=\s*元)/,
  /合理價(?:[^0-9]{0,12})?([1-9]\d{1,3}(?:\.\d+)?)(?=\s*元)/,
  /預估目標價為\s*([1-9]\d{1,3}(?:\.\d+)?)(?=\s*元)/,
  /目標價上看\s*([1-9]\d{1,3}(?:\.\d+)?)(?=\s*元)/,
]
const RESEARCH_CUE_REGEX = /(投顧|研究報告|券商|評等|Factset|法說|理財周刊|豐雲學堂)/
const SOCIAL_NOISE_REGEX = /(股市爆料同學會|盤中快報|千張大戶|處置股|注意股|主力|漲停|鎖漲停)/

function getItemText(item) {
  return `${item?.title || ''} ${item?.snippet || ''}`
}

function parseBoolean(value) {
  return ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  )
}

function getBlobToken() {
  return String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
}

function getBridgeBaseUrl() {
  return String(process.env.BRIDGE_BASE_URL || '')
    .trim()
    .replace(/\/$/, '')
}

function getBridgeInternalToken() {
  return String(process.env.BRIDGE_INTERNAL_TOKEN || process.env.BRIDGE_AUTH_TOKEN || '').trim()
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function normalizeTicker(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
}

export function resolveStockInput(input = {}) {
  const code = normalizeTicker(input.code || input.ticker)
  const name = String(input.name || '').trim() || STOCK_NAME_BY_CODE.get(code) || ''
  return { code, name }
}

export async function readAnalystReportsSnapshot(
  code,
  { token = getBlobToken(), fetchImpl = fetch, listImpl } = {}
) {
  const storeOptions = { token, fetchImpl }
  if (listImpl) storeOptions.listImpl = listImpl
  return readAnalystReportsSnapshotStore(code, storeOptions)
}

export async function writeAnalystReportsSnapshot(
  code,
  payload,
  { token = getBlobToken(), putImpl } = {}
) {
  const storeOptions = { token }
  if (putImpl) storeOptions.putImpl = putImpl
  return writeAnalystReportsSnapshotStore(code, payload, storeOptions)
}

export function isCmoneyNotesEnabled() {
  return parseBoolean(process.env.USE_CMONEY_NOTES)
}

export function isGeminiGroundingEnabled() {
  return parseBoolean(process.env.USE_GEMINI_GROUNDING)
}

export function buildGeminiGroundingPrompt(code, name) {
  return applyAccuracyGatePrompt(
    `你是台股券商目標價蒐集器。
任務：找出「近30天，${String(code || '').trim()} ${String(name || '').trim()}」公開可驗證的券商/投顧目標價。
只接受同時滿足：
1. 有明確機構名稱 (firm)
2. 有明確 target price 數字
3. 有可追溯日期 (YYYY-MM-DD)
4. 有公開 source_url

只輸出 JSON：
{"reports":[{"firm":"", "target":0, "stance":"buy|hold|sell|outperform|neutral|underperform|unknown", "date":"YYYY-MM-DD", "source_url":"https://...", "evidence":""}]}

規則：
- 同一 firm 重複只保留最新一筆
- 若只有區間/共識均值/媒體轉述且無 firm，丟棄
- 若無法確認，不要猜
- 不要輸出 markdown`,
    {
      sourceLabel: '公開可驗證券商報告 / source_url',
    }
  )
}

function normalizeGeminiJsonText(text) {
  return String(text || '')
    .replace(/```json|```/g, '')
    .trim()
}

function normalizeSourceUrl(value) {
  const url = parseAnalystSourceUrl(value)
  return url ? new URL(url).toString() : null
}

export function normalizeReportDate(value) {
  return parseTargetReportDay(value)
}

export function dedupeLatestGeminiReports(reports = []) {
  return mergeLatestReportsByFirm(reports)
}

function buildReportId(stock, report) {
  return createHash('sha1')
    .update(
      JSON.stringify([
        stock.code,
        targetFirmIdentity(report.firm),
        report.target,
        report.date,
        report.source_url,
        report.evidence,
        ...(report.observationId ? [report.observationId] : []),
      ])
    )
    .digest('hex')
    .slice(0, 16)
}

function normalizeUnifiedStance(value) {
  const raw = String(value || '').trim()
  if (['buy', 'hold', 'sell', 'outperform', 'neutral', 'underperform', 'unknown'].includes(raw)) {
    return raw
  }
  if (raw === 'bullish') return 'buy'
  if (raw === 'neutral') return 'neutral'
  if (raw === 'bearish') return 'sell'
  return 'unknown'
}

function normalizeStructuredReport(report, source) {
  const firm = targetFirmIdentity(report?.firm)
  const target = toNullableNumber(report?.target)
  const date = normalizeReportDate(report?.date)
  const sourceUrl = normalizeSourceUrl(report?.source_url || report?.sourceUrl || report?.url)
  if (!firm || !Number.isFinite(target) || target <= 0 || !sourceUrl) return null
  return {
    ...report,
    firm,
    target,
    date,
    ...(report?.date && !date ? { rawReportDate: report.date } : {}),
    stance: normalizeUnifiedStance(report?.stance),
    source_url: sourceUrl,
    evidence: String(
      report?.evidence || report?.targetEvidence || report?.summary || report?.snippet || ''
    ).trim(),
    ...(source ? { source } : {}),
  }
}

// Historical name retained for callers; this returns observations, not a consensus projection.
export function mergeLatestReportsByFirm(sourceEntries = []) {
  return dedupeTargetObservations(
    (Array.isArray(sourceEntries) ? sourceEntries : [])
      .map((entry) => normalizeStructuredReport(entry, entry?.source))
      .filter(Boolean)
  )
}

export function parseGeminiGroundedReports(payload) {
  try {
    const parsed = JSON.parse(normalizeGeminiJsonText(payload))
    const reports = Array.isArray(parsed?.reports) ? parsed.reports : []
    return dedupeLatestGeminiReports(
      reports.map((report) => {
        const rawReportDate = typeof report?.date === 'string' ? report.date.trim() : ''
        return {
          firm: report?.firm,
          target: report?.target,
          stance: report?.stance,
          source_url: report?.source_url || report?.sourceUrl || report?.url,
          evidence: report?.evidence,
          // Keep distinct date candidates for tracing without treating them as report days.
          date: null,
          ...(rawReportDate ? { rawReportDate, observationId: rawReportDate } : {}),
          provenance: { evidenceKind: 'unknown', ingestionChannel: 'gemini' },
        }
      })
    )
  } catch {
    return []
  }
}

export function extractExplicitTarget(value) {
  const text = String(value || '')
  if (!TARGET_CUE_REGEX.test(text)) return null

  for (const regex of TARGET_VALUE_REGEXES) {
    const match = text.match(regex)
    const target = Number(match?.[1])
    if (Number.isFinite(target) && target > 0) return target
  }

  return null
}

export function rankRssItemsForExtraction(items = []) {
  return [...(Array.isArray(items) ? items : [])]
    .map((item, index) => {
      const text = getItemText(item)
      let score = 0

      if (extractExplicitTarget(text) !== null) score += 10
      else if (TARGET_CUE_REGEX.test(text)) score += 6

      if (RESEARCH_CUE_REGEX.test(text)) score += 4
      if (SOCIAL_NOISE_REGEX.test(text)) score -= 3

      return { item, index, score }
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.index - b.index
    })
    .map(({ item }) => item)
}

export function buildGoogleNewsQueries(code, name) {
  const normalizedCode = String(code || '').trim()
  const normalizedName = String(name || '').trim()
  return [
    `${normalizedCode} ${normalizedName} 目標價 when:30d`,
    `${normalizedCode} ${normalizedName} 投顧 when:30d`,
    `${normalizedCode} ${normalizedName} 研究報告 when:30d`,
  ]
}

// `kind` decides how an empty answer is read: a per-stock search ('search') can honestly find nothing for a
// quiet stock in 30 days, while a fixed category feed ('feed') with zero items is broken. The cnyes tw_stock
// (404) and udn 1001/5710 (200, empty channel) feeds were removed once this gate could report them (#1066).
export function buildRssSources(code, name) {
  return buildGoogleNewsQueries(code, name).map((query) => ({
    url: `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`,
    kind: 'search',
  }))
}

export function buildRssUrls(code, name) {
  return buildRssSources(code, name).map((source) => source.url)
}

function looksRelevant(item, code, name) {
  const haystack = `${item.title} ${item.description}`.toLowerCase()
  return (
    haystack.includes(String(code || '').toLowerCase()) ||
    haystack.includes(String(name || '').toLowerCase())
  )
}

// Health is read from a real XML parse, never from substrings: an HTML page carrying <item>s, a <channel>
// inside a comment or CDATA, and a body cut off mid-document all used to pass a token search (#1066).
// Two layers decide whether a body is XML at all, and any rejection means not-rss:
// 1. saxes (non-validating, XML 1.0 5th ed. / 1.1 per the XML declaration, Namespaces in XML 1.0) rejects the
//    well-formedness errors it checks outside the DOCTYPE — text or CDATA outside the root, a second root, an
//    XML declaration anywhere but the start, an undeclared entity, an unclosed tag. It is not a complete
//    checker: it skips the DOCTYPE by character state and validates none of it (#1066 R3).
// 2. The DOCTYPE is therefore checked here against a closed allowlist, not a list of bad shapes: the text
//    saxes hands to its doctype event must match XML 1.0 5th ed. production [28] without an internal subset,
//    S Name (S ExternalID)? S?, with ExternalID [75], SystemLiteral [11], PubidLiteral [12]/PubidChar [13] and
//    the Name/S/Char classes taken from xmlchars (the tables saxes itself uses). Anything else is rejected,
//    including every internal subset — legal ones too — because checking that grammar needs a DTD parser.
// Predefined and numeric character references are decoded; entities declared in a DTD are never registered
// (so a reference to one fails as undeclared) and no external DTD is read or fetched. Only RSS 2.0 is
// accepted — one un-namespaced <rss> root whose only child element is one <channel>; Atom stays not-rss
// because parseRssItems reads RSS <item>s only.
const XML_SPACE = `[${XML_S}]+`
const XML_SYSTEM_LITERAL = `(?:"(?:(?!")[${CHAR}])*"|'(?:(?!')[${CHAR}])*')`
const XML_PUBID_CHARS = 'a-zA-Z0-9 \\r\\n\\-()+,./:=?;!*#@$_%'
const XML_PUBID_LITERAL = `(?:"[${XML_PUBID_CHARS}']*"|'[${XML_PUBID_CHARS}]*')`
const XML_EXTERNAL_ID = `(?:SYSTEM${XML_SPACE}${XML_SYSTEM_LITERAL}|PUBLIC${XML_SPACE}${XML_PUBID_LITERAL}${XML_SPACE}${XML_SYSTEM_LITERAL})`
const DOCTYPE_WITHOUT_INTERNAL_SUBSET = new RegExp(
  `^${XML_SPACE}[${NAME_START_CHAR}][${NAME_CHAR}]*(?:${XML_SPACE}${XML_EXTERNAL_ID})?[${XML_S}]*$`,
  'u'
)
const isPlainElement = (tag, local) => tag.local === local && tag.prefix === '' && tag.uri === ''

// Returns the number of <item> children of the document's single RSS channel, or null when the body is not a
// complete, well-formed RSS 2.0 document.
function countRssChannelItems(xml) {
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0
  let rootIsRss = false
  let rssChildren = 0
  let channels = 0
  let items = 0
  let doctypeAllowed = true
  // The doctype text is everything between "<!DOCTYPE" and the closing ">", leading whitespace included.
  parser.on('doctype', (doctype) => {
    doctypeAllowed = DOCTYPE_WITHOUT_INTERNAL_SUBSET.test(doctype)
  })
  parser.on('opentag', (tag) => {
    if (depth === 0) rootIsRss = isPlainElement(tag, 'rss')
    else if (depth === 1) {
      rssChildren += 1
      if (isPlainElement(tag, 'channel')) channels += 1
    } else if (depth === 2 && channels === 1 && isPlainElement(tag, 'item')) items += 1
    depth += 1
  })
  parser.on('closetag', () => {
    depth -= 1
  })
  try {
    parser.write(String(xml || '')).close()
  } catch {
    return null
  }
  if (!doctypeAllowed || !rootIsRss || rssChildren !== 1 || channels !== 1) return null
  return items
}

// Never rejects: every source comes back as one record. itemCount is the raw <item> count, taken before the
// relevance filter, so a live feed whose items are about other stocks still reads as healthy.
async function fetchRssSource(source, timeoutMs = 8000) {
  const record = {
    url: source.url,
    kind: source.kind,
    outcome: 'fetch-error',
    httpStatus: null,
    itemCount: null,
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'portfolio-dashboard/1.0',
        Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, text/plain;q=0.8',
      },
    })
    record.httpStatus = response.status
    if (!response.ok) return { ...record, outcome: 'http-error' }
    const xml = await response.text()
    const itemCount = countRssChannelItems(xml)
    // A body that is not RSS has no RSS items to count; 0 keeps the record shape numeric once a body was read.
    if (itemCount === null) return { ...record, outcome: 'not-rss', itemCount: 0 }
    if (itemCount > 0) return { ...record, outcome: 'ok', itemCount, xml }
    return { ...record, outcome: 'empty', itemCount }
  } catch {
    return { ...record, outcome: controller.signal.aborted ? 'timeout' : 'fetch-error' }
  } finally {
    clearTimeout(timer)
  }
}

function fetchMultipleRss(sources, timeoutMs = 8000) {
  return Promise.all(sources.map((source) => fetchRssSource(source, timeoutMs)))
}

function isFailedRssSource(record) {
  if (record.outcome === 'ok') return false
  return !(record.outcome === 'empty' && record.kind === 'search')
}

function describeRssFailures(failed) {
  return failed
    .map(
      (record) =>
        `${record.url} outcome=${record.outcome} httpStatus=${record.httpStatus} itemCount=${record.itemCount}`
    )
    .join('; ')
}

export function normalizeRssItems(xmlPayloads, { code, name }) {
  const parsedItems = (Array.isArray(xmlPayloads) ? xmlPayloads : [])
    .flatMap((xml) => parseRssItems(xml))
    .filter((item) => item.title && item.link)
    .filter((item) => looksRelevant(item, code, name))
    .map((item) => ({
      ...item,
      publishedAt: formatPublishedAt(item.pubDate),
      snippet: item.description,
    }))

  const deduped = []
  const seenUrls = new Set()
  const seenHashes = new Set()

  for (const item of parsedItems) {
    const normalizedUrl = String(item.link || '').trim()
    const id = buildItemHash(item)
    if (!normalizedUrl || seenUrls.has(normalizedUrl) || seenHashes.has(id)) continue

    seenUrls.add(normalizedUrl)
    seenHashes.add(id)
    deduped.push({
      id,
      hash: id,
      title: item.title,
      url: normalizedUrl,
      source: item.source || '',
      publishedAt: item.publishedAt,
      snippet: item.snippet || '',
    })
  }

  return deduped
}

function buildGeminiInsightItem(stock, report, index) {
  const id = buildReportId(stock, report)

  return {
    ...report,
    id,
    hash: id,
    title: `${report.firm} ${stock.name}(${stock.code}) 目標價 ${report.target}`,
    url: report.source_url,
    source: report.firm,
    publishedAt: report.date,
    snippet: report.evidence,
    summary: report.evidence,
    target: report.target,
    targetType: 'price-target',
    targetEvidence: report.evidence,
    firm: report.firm,
    stance: report.stance,
    tags: ['gemini-grounding'],
    confidence: null,
    extractedAt: new Date().toISOString(),
    rank: index + 1,
  }
}

async function collectGeminiGroundedReports(stock) {
  const prompt = buildGeminiGroundingPrompt(stock.code, stock.name)
  const response = await callGeminiGrounded({ prompt })
  const reports = parseGeminiGroundedReports(extractGeminiText(response))
  const items = reports.map((report, index) => buildGeminiInsightItem(stock, report, index))

  return {
    query: { code: stock.code, name: stock.name, mode: 'gemini-grounding' },
    fetchedAt: new Date().toISOString(),
    totalFound: items.length,
    newCount: items.length,
    items,
    targetPriceSource: items.length > 0 ? 'gemini' : 'rss',
    targetPriceCount: items.length,
  }
}

async function collectRssReports(
  stock,
  knownHashes,
  maxItems,
  maxExtract,
  portfolio = null,
  rssSources = null
) {
  const sources = rssSources || buildRssSources(stock.code, stock.name)
  const rssUrls = sources.map((source) => source.url)
  const records = await fetchMultipleRss(sources)
  const sourceRecords = records.map(({ xml: _xml, ...record }) => record)
  const rssSourceHealth = {
    status: 'fetched',
    sources: sourceRecords,
    failed: sourceRecords.filter(isFailedRssSource),
  }
  if (rssSourceHealth.failed.length > 0) {
    console.warn(
      `[analyst-reports] ${stock.code} RSS sources failed: ${describeRssFailures(rssSourceHealth.failed)}`
    )
  }
  const xmlPayloads = records
    .filter((record) => record.outcome === 'ok')
    .map((record) => record.xml)
  const deduped = normalizeRssItems(xmlPayloads, { code: stock.code, name: stock.name })

  const known = new Set((Array.isArray(knownHashes) ? knownHashes : []).filter(Boolean))
  const unseenItems = deduped.filter((item) => !known.has(item.id))
  const newItems = rankRssItemsForExtraction(unseenItems).slice(
    0,
    Math.max(1, Number(maxItems) || 6)
  )
  const itemsForExtraction = newItems.slice(0, Math.max(1, Number(maxExtract) || 4))
  const insights = await extractInsights(stock, itemsForExtraction, portfolio)

  const items = newItems.map((item) => {
    const insight = insights.get(item.id)
    const targetDetails = normalizeTargetDetails(item, insight)
    const confidence = Number(insight?.confidence)
    return {
      ...item,
      date: null,
      provenance: { evidenceKind: 'unknown', ingestionChannel: 'rss' },
      summary: typeof insight?.summary === 'string' ? insight.summary.trim() : '',
      target: targetDetails.target,
      targetType: targetDetails.targetType,
      targetEvidence: targetDetails.targetEvidence,
      firm: typeof insight?.firm === 'string' ? insight.firm.trim() : '',
      stance: ['bullish', 'neutral', 'bearish', 'unknown'].includes(insight?.stance)
        ? insight.stance
        : 'unknown',
      tags: Array.isArray(insight?.tags) ? insight.tags.filter(Boolean).slice(0, 4) : [],
      confidence: Number.isFinite(confidence) ? confidence : null,
      extractedAt: new Date().toISOString(),
    }
  })

  const targetPriceCount = items.filter(
    (item) => Number.isFinite(Number(item?.target)) && Number(item.target) > 0
  ).length

  return {
    query: { code: stock.code, name: stock.name, rssUrls, mode: 'rss' },
    fetchedAt: new Date().toISOString(),
    totalFound: deduped.length,
    newCount: items.length,
    items,
    targetPriceSource: targetPriceCount > 0 ? 'rss' : 'per-band',
    targetPriceCount,
    rssSourceHealth,
  }
}

async function collectCmoneyReports(stock) {
  const payload = await collectCmoneyNotes({ code: stock.code, name: stock.name })
  const items = payload.reports.map((report, index) => buildCmoneyInsightItem(stock, report, index))

  if (payload.aggregate) {
    items.push(buildCmoneyAggregateItem(stock, payload.aggregate))
  }

  return {
    query: { code: stock.code, name: stock.name, mode: 'cmoney' },
    fetchedAt: new Date().toISOString(),
    totalFound: items.length,
    newCount: items.length,
    items,
    reports: payload.reports,
    aggregate: payload.aggregate,
    targetPriceSource: items.length > 0 ? 'cmoney' : 'per-band',
    targetPriceCount: payload.reports.length,
  }
}

async function collectCnyesReports(stock) {
  const payload = await fetchCnyesAggregate(stock.code)
  const items = payload.aggregate ? [buildCnyesAggregateItem(stock, payload.aggregate)] : []

  return {
    query: { code: stock.code, name: stock.name, mode: 'cnyes' },
    fetchedAt: new Date().toISOString(),
    totalFound: items.length,
    newCount: items.length,
    items,
    aggregate: payload.aggregate,
    reason: payload.reason || null,
    targetPriceSource: payload.aggregate ? 'cnyes' : 'per-band',
    targetPriceCount: 0,
  }
}

export function buildInsightExtractionPromptPayload(stock, items, portfolio = null) {
  const sourceLabel = '提供的標題 / 摘要 / publishedAt / source'
  return {
    system: applyAccuracyGatePrompt(
      stripBuySellForInsider(
        `你是台股公開報告索引整理器。你會從新聞標題與摘要中，抽出對持股 dossier 最有價值的結構化資訊。
只根據提供的標題與摘要判斷，不可編造全文內容。
回傳純 JSON，不要 markdown。格式：
{"items":[{"id":"原樣回傳","summary":"一句話摘要","target":數字或null,"targetType":"price-target/range/narrative/none","targetEvidence":"原文中的目標價短語或空字串","firm":"券商/來源或空字串","stance":"bullish/neutral/bearish/unknown","tags":["標籤1","標籤2"],"confidence":0到1}]}

規則：
- 只有原文明確提到「目標價 / 合理價 / 預估目標價」才可填 target
- 「漲停至 42.9 元 / 股價來到 61.2 元 / EPS 1.68 元 / 營收 7.73 億」都不是 target，target 必須填 null
- 若提到目標區間但不是單一數字，target 填 null，targetType = "range"，targetEvidence 保留原句
- 若只是偏多/偏空但沒有目標價數字，targetType = "narrative" 或 "none"
- firm 優先抽券商/研究機構，抓不到就留空
- summary 必須短，聚焦這份報告/新聞對投資判斷的意義`,
        portfolio
      ),
      { portfolio, sourceLabel }
    ),
    user: applyAccuracyGatePrompt(
      stripBuySellForInsider(
        `股票：${stock.name}(${stock.code})
請整理以下公開報告索引：
${items.map((item) => `- [${item.id}] ${item.title}\n  來源：${item.source || '未知'} | 日期：${item.publishedAt || '未知'}\n  摘要：${item.snippet || '無'}`).join('\n\n')}`,
        portfolio
      ),
      { portfolio, sourceLabel }
    ),
  }
}

async function extractInsights(stock, items, portfolio = null) {
  if (!Array.isArray(items) || items.length === 0) return new Map()
  try {
    ensureAiConfigured()
  } catch {
    return new Map()
  }

  try {
    const prompts = buildInsightExtractionPromptPayload(stock, items, portfolio)
    const data = await callAiRaw({
      system: prompts.system,
      allowThinking: false,
      maxTokens: 900,
      messages: [
        {
          role: 'user',
          content: prompts.user,
        },
      ],
    })
    const text = Array.isArray(data?.content)
      ? data.content
          .filter((item) => item?.type === 'text')
          .map((item) => item.text)
          .join('\n\n')
      : ''
    const parsed = JSON.parse(text.replace(/```json|```/g, '').trim())
    return new Map(
      (Array.isArray(parsed?.items) ? parsed.items : [])
        .filter((item) => item && typeof item.id === 'string')
        .map((item) => [item.id, item])
    )
  } catch {
    return new Map()
  }
}

function normalizeTargetDetails(item, insight) {
  const itemText = getItemText(item)
  const targetFromText = extractExplicitTarget(itemText)
  const targetFromInsight = Number(insight?.target)
  const targetType = ['price-target', 'range', 'narrative', 'none'].includes(insight?.targetType)
    ? insight.targetType
    : targetFromText !== null
      ? 'price-target'
      : TARGET_CUE_REGEX.test(itemText)
        ? 'narrative'
        : 'none'

  if (Number.isFinite(targetFromText) && targetFromText > 0) {
    return {
      target: targetFromText,
      targetType: 'price-target',
      targetEvidence:
        typeof insight?.targetEvidence === 'string' && insight.targetEvidence.trim()
          ? insight.targetEvidence.trim()
          : item.title,
    }
  }

  if (
    Number.isFinite(targetFromInsight) &&
    targetFromInsight > 0 &&
    (targetType === 'price-target' || TARGET_CUE_REGEX.test(itemText))
  ) {
    return {
      target: targetFromInsight,
      targetType: 'price-target',
      targetEvidence:
        typeof insight?.targetEvidence === 'string' && insight.targetEvidence.trim()
          ? insight.targetEvidence.trim()
          : item.title,
    }
  }

  return {
    target: null,
    targetType,
    targetEvidence:
      typeof insight?.targetEvidence === 'string' && insight.targetEvidence.trim()
        ? insight.targetEvidence.trim()
        : '',
  }
}

export const ALL_TARGET_SOURCES_FAILED_CODE = 'ALL_TARGET_SOURCES_FAILED'

export function hasHealthyRssSource(rssSourceHealth) {
  if (!rssSourceHealth || rssSourceHealth.status !== 'fetched') return false
  const sources = Array.isArray(rssSourceHealth.sources) ? rssSourceHealth.sources : []
  const failed = Array.isArray(rssSourceHealth.failed) ? rssSourceHealth.failed : []
  return sources.length > 0 && failed.length < sources.length
}

// When every RSS query fails (or throws), only an actual positive target price (report or aggregate)
// proves the refresh succeeded — never trust an empty answer from other sources without RSS corroboration.
export function assertAnalystSourcesAvailable(payload, code = '') {
  if (!payload?.rssSourceHealth) return payload
  if (hasHealthyRssSource(payload.rssSourceHealth)) return payload
  if (hasUsableTargetPrice(payload)) return payload
  const stockCode = String(code || payload?.query?.code || '').trim() || 'unknown'
  const error = new Error(`[analyst-reports] ${stockCode} all target-price sources failed`)
  error.code = ALL_TARGET_SOURCES_FAILED_CODE
  error.status = 503
  error.rssSourceHealth = payload.rssSourceHealth
  throw error
}

// `options` is not reachable from the HTTP body (the handler and the VM worker pass `input` only); tests use
// `rssSources` to replay retired feeds through the real fetch path.
export async function runAnalystReportsPipeline(input = {}, { rssSources = null } = {}) {
  const { code, name } = resolveStockInput(input)
  const { knownHashes = [], maxItems = 6, maxExtract = 4, portfolio = null } = input || {}
  if (!code || !name) throw new Error('缺少 code 或 name')

  const stock = { code, name }
  let geminiPayload = null
  let rssPayload = null
  let cmoneyPayload = null
  let cnyesPayload = null

  if (isGeminiGroundingEnabled()) {
    try {
      geminiPayload = await collectGeminiGroundedReports(stock)
    } catch {
      geminiPayload = null
    }
  }

  if (!geminiPayload || geminiPayload.targetPriceCount === 0) {
    try {
      rssPayload = await collectRssReports(
        stock,
        knownHashes,
        maxItems,
        maxExtract,
        portfolio,
        rssSources
      )
    } catch (error) {
      const message = String(error?.message || error).replace(/\s+/g, ' ')
      console.warn(
        `[analyst-reports] ${stock.code} RSS sources failed: outcome=exception error=${message}`
      )
      rssPayload = {
        query: { code: stock.code, name: stock.name, mode: 'rss' },
        fetchedAt: new Date().toISOString(),
        totalFound: 0,
        newCount: 0,
        items: [],
        targetPriceSource: 'per-band',
        targetPriceCount: 0,
        rssSourceHealth: {
          status: 'exception',
          error: message,
          sources: [],
          // Listed as a failure so `failed.length` alone tells a reader the RSS lane is not healthy.
          failed: [
            { url: null, kind: null, outcome: 'exception', httpStatus: null, itemCount: null },
          ],
        },
      }
    }
  }

  if (
    isCmoneyNotesEnabled() &&
    (!geminiPayload || geminiPayload.targetPriceCount === 0) &&
    (!rssPayload || rssPayload.targetPriceCount === 0)
  ) {
    try {
      cmoneyPayload = await collectCmoneyReports(stock)
    } catch {
      cmoneyPayload = null
    }
  }

  try {
    cnyesPayload = await collectCnyesReports(stock)
  } catch {
    cnyesPayload = null
  }

  const rssSourceHealth = rssPayload
    ? rssPayload.rssSourceHealth
    : { status: 'skipped', sources: [], failed: [] }

  const rssTargets = (rssPayload?.items || []).filter(
    (item) => Number.isFinite(item.target) && item.target > 0
  )
  const rssTargetsById = new Map(rssTargets.map((item) => [item.id, item]))
  const collectedReports = normalizeAnalystTargetItems({
    items: [
      ...(geminiPayload?.reports || geminiPayload?.items || []).map((item) => ({
        ...item,
        source: 'gemini',
      })),
      ...rssTargets.map((item) => ({ ...item, source: 'rss' })),
      ...(cmoneyPayload?.reports || cmoneyPayload?.items || []).map((item) => ({
        ...item,
        source: 'cmoney',
      })),
    ].map((row) => ({ ...row, code: stock.code })),
  })
  const mergedReports = mergeLatestReportsByFirm(collectedReports.items)

  let payload = null
  if (mergedReports.length > 0) {
    const primarySource = mergedReports[0]?.source || 'rss'
    const reportItems = mergedReports.map((report, index) => {
      const id = buildReportId(stock, report)
      if (report.source === 'rss') {
        const article = rssTargetsById.get(report.id)
        rssTargetsById.delete(report.id)
        return { ...article, code: stock.code, id, hash: id, observationId: article.id }
      }
      return {
        ...report,
        id,
        hash: id,
        title: `${report.firm} ${stock.name}(${stock.code}) 目標價 ${report.target}`,
        url: report.source_url,
        source: report.firm,
        publishedAt: report.publishedAt ?? null,
        snippet: report.evidence,
        summary: report.evidence,
        target: report.target,
        targetType: 'price-target',
        targetEvidence: report.evidence,
        firm: report.firm,
        stance: report.stance,
        tags: [`${report.source}-merged`],
        confidence: null,
        extractedAt: new Date().toISOString(),
        rank: index + 1,
      }
    })
    // RSS targets without a normalized firm still belong in the article index.
    reportItems.push(...rssTargetsById.values())
    const items = [...reportItems, ...(cnyesPayload?.items || [])]

    payload = {
      targetConflicts: [],
      query: {
        code: stock.code,
        name: stock.name,
        mode: 'merged',
      },
      fetchedAt:
        geminiPayload?.fetchedAt ||
        rssPayload?.fetchedAt ||
        cmoneyPayload?.fetchedAt ||
        cnyesPayload?.fetchedAt ||
        new Date().toISOString(),
      totalFound: items.length,
      newCount: items.length,
      items,
      aggregate: cnyesPayload?.aggregate || cmoneyPayload?.aggregate || null,
      targetPriceSource: primarySource,
      targetPriceCount: reportItems.length,
    }
  } else if (rssPayload?.targetPriceCount > 0) {
    payload = {
      ...rssPayload,
      items: [...(rssPayload.items || []), ...(cnyesPayload?.items || [])],
      aggregate: cnyesPayload?.aggregate || null,
      totalFound: (rssPayload.items || []).length + (cnyesPayload?.items || []).length,
      newCount: (rssPayload.items || []).length + (cnyesPayload?.items || []).length,
      targetPriceSource: 'rss',
      targetPriceCount: rssPayload.targetPriceCount,
    }
  } else if (cnyesPayload?.aggregate) {
    payload = {
      ...cnyesPayload,
      targetPriceSource: 'cnyes',
      targetPriceCount: 0,
    }
  } else if (cmoneyPayload?.aggregate) {
    payload = {
      ...cmoneyPayload,
      targetPriceSource: 'cmoney',
      targetPriceCount: 0,
    }
  } else if (rssPayload) {
    payload = rssPayload
  } else {
    payload = {
      query: { code: stock.code, name: stock.name, mode: 'per-band' },
      fetchedAt: new Date().toISOString(),
      totalFound: 0,
      newCount: 0,
      items: [],
      targetPriceSource: 'per-band',
      targetPriceCount: 0,
    }
  }

  // Attached once after branch selection so every branch carries it — the merged branch rebuilds `query`
  // and the aggregate branches spread other payloads, so RSS health cannot ride inside either (#1066).
  return {
    ...payload,
    rssSourceHealth,
  }
}

// A marker error meaning "the VM job is (or may be) still running" — the caller must serve a retry-later
// response, NOT relaunch the same pipeline locally (which risks double provider cost + a snapshot-write race).
function vmStillProcessingError(message) {
  const err = new Error(message)
  err.vmStillRunning = true
  return err
}

// A provably PRE-CONNECT failure: the request never reached the bridge, so no job was created and local
// fallback is safe (no duplicate). Any other transport error is outcome-unknown (the enqueue may have landed).
function isPreConnectError(err) {
  const code = err?.code || err?.cause?.code
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN'
}

// A completed job's result is usable only if it actually carries the analyst-reports shape. A truthy-but-empty
// result ({} / a scalar / a version-skew shape) is NOT a success — returning it would surface empty data as a
// successful refresh.
function hasUsableAnalystResult(result) {
  return !!result && typeof result === 'object' && Array.isArray(result.items)
}

// Cap consecutive control-plane (status-poll) failures so a persistently-broken bridge returns "still running"
// (503) early, bounding ONE stock's poll latency rather than burning the whole job deadline. Note: this bounds
// per-stock latency, NOT the serial cron's total batch time — a batch of many slow stocks can still exceed the
// cron's 300s systemd TimeoutStartSec. That is safe now: the VM worker materializes each slow stock's
// target-prices itself (see analyst-reports-worker), so a batch killed mid-run simply re-processes the remaining
// stocks next cycle without losing data.
const MAX_CONTROL_PLANE_FAILURES = 5

export async function triggerVmRefresh(
  input = {},
  { fetchImpl = fetch, totalTimeoutMs = VM_JOB_TOTAL_TIMEOUT_MS } = {}
) {
  const baseUrl = getBridgeBaseUrl()
  const token = getBridgeInternalToken()
  if (!baseUrl || !token) throw new Error('VM bridge config missing')

  // Async submit (no ?wait=1): the bridge enqueues the job and returns 202 + a jobId immediately, so this POST
  // is a fast round-trip — not a connection held for the whole pipeline. Bound it modestly.
  let response
  try {
    response = await fetchImpl(`${baseUrl}${VM_ANALYST_REPORTS_PATH}`, {
      method: 'POST',
      signal: AbortSignal.timeout(VM_SUBMIT_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    })
  } catch (err) {
    // Only a PROVABLY pre-connect failure (ECONNREFUSED/ENOTFOUND/EAI_AGAIN) means the bridge never received the
    // request → no job was created → safe to fall back locally. Everything else (timeout, socket reset
    // UND_ERR_SOCKET/ECONNRESET, or any other outcome-unknown error) may have reached the worker and enqueued a
    // job, so treat it as "still running" to avoid duplicating the whole pipeline locally.
    if (isPreConnectError(err)) throw err
    throw vmStillProcessingError(
      `VM analyst-reports submit outcome unknown (${err?.name || 'error'})`
    )
  }

  // We already have response headers here, so the job was very likely created. If the body can't be read/parsed
  // (truncated, non-JSON), that is outcome-unknown — treat as "still running" rather than falling back (which
  // could duplicate the running job).
  let payload
  try {
    payload = await response.json()
  } catch {
    // Body unreadable: a 4xx is a DEFINITIVE rejection (the bridge refused the request → no job) so fall back;
    // anything else (2xx / 5xx) is outcome-unknown — the job may already be enqueued — so treat as still-running.
    if (response.status >= 400 && response.status < 500) {
      throw new Error(`VM analyst-reports rejected the request (${response.status})`)
    }
    throw vmStillProcessingError('VM analyst-reports submit body unreadable (job may be running)')
  }
  if (!response.ok) {
    // A 4xx means the bridge REJECTED the request → no job was created → safe to fall back locally. A 5xx is a
    // bridge/infra error where the job MAY already have been enqueued (jobs.set() runs before the worker even
    // starts, and async submit returns 202 — it never 500s for a job-failure), so it is outcome-unknown: treat
    // as still-running rather than relaunching (which could duplicate the pipeline).
    if (response.status >= 500) {
      throw vmStillProcessingError(
        `VM analyst-reports submit failed (${response.status}) — job may be running`
      )
    }
    throw new Error(
      payload?.detail || payload?.error || `VM analyst-reports failed (${response.status})`
    )
  }
  // A job that already finished (or a legacy synchronous bridge) may carry the result inline.
  if (payload?.status === 'completed') {
    if (hasUsableAnalystResult(payload.result)) return payload.result
    // Completed with an unusable result is TERMINAL — re-polling won't change it — so surface an ordinary error
    // and let the caller fall back locally (which yields real data), NOT a "still running" state.
    throw new Error('VM analyst-reports completed with an unusable result')
  }
  if (payload?.status === 'failed') {
    throw new Error(payload?.error || 'VM analyst-reports job failed')
  }
  // Only a LEGACY synchronous bridge (no status field) returns the result inline. A status of queued/running
  // must NOT be treated as success just because a partial `result` is present — the job isn't done; fall through
  // to polling by jobId.
  if (payload?.status == null && hasUsableAnalystResult(payload?.result)) return payload.result

  const jobId = String(payload?.jobId || '').trim()
  // A 200 with no jobId (truncated/malformed body) most likely still enqueued a job — outcome-unknown, so treat
  // it as still-running rather than falling back (which could duplicate the running job).
  if (!jobId)
    throw vmStillProcessingError('VM analyst-reports response missing jobId (job may be running)')

  const deadline = Date.now() + totalTimeoutMs
  let controlPlaneFailures = 0
  while (Date.now() < deadline) {
    // Cap BOTH the inter-poll sleep and the per-poll request to whatever remains of the outer budget, so the
    // loop is a genuinely HARD total deadline — otherwise the unconditional 1.5s sleep (or a full 10s poll that
    // starts just before `deadline`) could overshoot it.
    const beforeSleep = deadline - Date.now()
    if (beforeSleep <= 0) break
    await sleep(Math.min(VM_POLL_INTERVAL_MS, beforeSleep))
    const remainingBudget = deadline - Date.now()
    if (remainingBudget <= 0) break
    let pollResponse
    try {
      pollResponse = await fetchImpl(
        `${baseUrl}${VM_ANALYST_REPORTS_PATH}/${encodeURIComponent(jobId)}`,
        {
          // Per-poll deadline so a single hung status check can't stall the whole poll loop (the outer
          // `deadline` only bounds total elapsed time between iterations, not a fetch that never returns).
          signal: AbortSignal.timeout(Math.min(VM_POLL_REQUEST_TIMEOUT_MS, remainingBudget)),
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      )
    } catch {
      // A status-poll transport error is outcome-unknown (the worker runs independently). Retry a BOUNDED number
      // of times, then return "still running" (503) so a persistently-broken control plane bounds this stock's
      // poll latency instead of burning the full deadline.
      if ((controlPlaneFailures += 1) >= MAX_CONTROL_PLANE_FAILURES) {
        throw vmStillProcessingError('VM analyst-reports status poll persistently failing')
      }
      continue
    }
    // Check the STATUS before reading the body: a 404 is terminal, and an empty/truncated 404 body must not be
    // miscounted as a transient parse failure. Holding this jobId proves the (single-process, in-memory) worker
    // registered it, so a 404 now = the bridge RESTARTED and lost the in-memory job (and its runJob). No VM job
    // is running → local fallback is safe AND needed (not a duplicate).
    if (pollResponse.status === 404) {
      throw new Error(`VM analyst-reports job lost — bridge restarted (${jobId})`)
    }
    let pollPayload
    try {
      pollPayload = await pollResponse.json()
    } catch {
      if ((controlPlaneFailures += 1) >= MAX_CONTROL_PLANE_FAILURES) {
        throw vmStillProcessingError('VM analyst-reports status poll body persistently failing')
      }
      continue
    }
    if (!pollResponse.ok) {
      // Other non-2xx (500/502/503) is a transient control-plane error; the worker runs independently. Retry
      // within the bounded budget, then return "still running".
      if ((controlPlaneFailures += 1) >= MAX_CONTROL_PLANE_FAILURES) {
        throw vmStillProcessingError(
          `VM analyst-reports status poll failing (${pollResponse.status})`
        )
      }
      continue
    }
    // Only a 2xx carrying a KNOWN job status is a genuinely healthy control-plane response.
    if (pollPayload?.status === 'completed') {
      if (hasUsableAnalystResult(pollPayload.result)) return pollPayload.result
      // Completed but the result is unusable — the job is DONE (re-polling won't fix it), so this is terminal:
      // surface an ordinary error → the caller falls back locally, NOT a fake "still running" 503.
      throw new Error('VM analyst-reports completed with an unusable result')
    }
    if (pollPayload?.status === 'failed') {
      throw new Error(pollPayload?.error || 'VM analyst-reports job failed')
    }
    if (pollPayload?.status === 'queued' || pollPayload?.status === 'running') {
      controlPlaneFailures = 0 // healthy, known in-progress status → reset the transient-failure budget
      continue
    }
    // A 2xx with an UNKNOWN/missing status ({}, a scalar, a version-skew shape) is NOT healthy — count it against
    // the budget so a malformed-200 loop returns "still running" early instead of burning the whole deadline.
    if ((controlPlaneFailures += 1) >= MAX_CONTROL_PLANE_FAILURES) {
      throw vmStillProcessingError('VM analyst-reports malformed status response')
    }
  }

  // Deadline reached while the job was still queued/running — NOT a failure. The VM job keeps running and will
  // write the snapshot when it finishes; mark this so the caller returns retry-later instead of relaunching the
  // same pipeline locally (which would double the API cost and race the snapshot write).
  throw vmStillProcessingError('VM analyst-reports still processing')
}

async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    if (req.method === 'GET') {
      const { code } = resolveStockInput(req.query || {})
      if (!code) return res.status(400).json({ error: '缺少 code 或 ticker' })

      const snapshot = await readAnalystReportsSnapshot(code)
      if (!snapshot) {
        return res.status(404).json({ error: `no analyst-reports snapshot for ${code}` })
      }

      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300')
      res.setHeader('x-target-price-source', snapshot?.targetPriceSource || 'rss')
      res.setHeader('x-target-price-count', String(snapshot?.targetPriceCount || 0))
      return res.status(200).json(normalizeAnalystTargetItems(snapshot))
    }

    const refresh = parseBoolean(req.query?.refresh)
    const input = req.body || {}
    const { code, name } = resolveStockInput(input)
    if (!code || !name) {
      return res.status(400).json({ error: '缺少 code 或 name' })
    }

    let portfolio = null
    try {
      portfolio = requirePortfolioOrLocalDev(req, input.portfolioId, { allowMissing: true })
    } catch (error) {
      if (error instanceof PortfolioAccessError) {
        return res.status(error.status).json({ error: error.message, code: error.code })
      }
      throw error
    }

    let payload = null
    if (refresh && portfolio?.compliance_mode !== 'insider') {
      try {
        payload = await triggerVmRefresh({ ...input, code, name })
      } catch (vmError) {
        if (vmError?.vmStillRunning) {
          // The VM job is (or may be) still running. Relaunching the same pipeline locally would double the
          // provider cost and race the snapshot write, so DON'T fall back. Return 503 (not a 2xx): cron
          // consumers treat a non-2xx as "no fresh data this run" and skip persisting — and the browser can
          // retry / fall back to the GET snapshot. A 2xx pending/cached body here would instead be persisted by
          // collect-target-prices as empty/stale data.
          // Convergence is GUARANTEED without re-running the pipeline: the VM worker materializes this stock's
          // target-prices snapshot itself when the still-running job completes (see analyst-reports-worker), so a
          // 503 here loses no data — a later cron/browser read sees the fresh snapshot. Falling back to a local
          // pipeline instead would double the provider cost and race that write.
          res.setHeader('Retry-After', '30')
          return res.status(503).json({
            code,
            name,
            status: 'vm-processing',
            error: 'analyst-reports refresh still processing on the VM; retry shortly',
          })
        }
        // A genuine VM failure (job status 'failed', or the VM was unreachable so no job was created) — local
        // fallback is correct here and does NOT duplicate, because the VM will not produce a result.
        payload = await runAnalystReportsPipeline({ ...input, code, name, portfolio })
        assertAnalystSourcesAvailable(payload, code)
        try {
          await writeAnalystReportsSnapshot(code, payload)
        } catch {
          // best effort: fallback path should still return fresh payload even if blob write fails
        }
        res.setHeader('x-analyst-reports-fallback', 'local')
        res.setHeader('x-analyst-reports-vm-error', String(vmError?.message || 'unknown'))
      }
    } else {
      payload = await runAnalystReportsPipeline({ ...input, code, name, portfolio })
      assertAnalystSourcesAvailable(payload, code)
      if (refresh && portfolio?.compliance_mode === 'insider') {
        res.setHeader('x-analyst-reports-policy', 'insider-local')
      }
    }

    // Fall back the same way the GET path does — an older cached snapshot served on the vm-pending path may
    // predate these fields, and a bare `undefined` would serialize into the header as the string "undefined".
    res.setHeader('x-target-price-source', payload.targetPriceSource || 'rss')
    res.setHeader('x-target-price-count', String(payload.targetPriceCount || 0))
    return res.status(200).json(normalizeAnalystTargetItems(payload))
  } catch (err) {
    if (err?.code === ALL_TARGET_SOURCES_FAILED_CODE) {
      return res.status(503).json({
        ok: false,
        code: err.code,
        error: '公開報告索引抓取失敗',
        detail: err.message,
        rssSourceHealth: err.rssSourceHealth,
      })
    }
    return res.status(500).json({ error: '公開報告索引抓取失敗', detail: err.message })
  }
}

export default withApiAuth(handler)
