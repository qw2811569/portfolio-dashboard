// @ts-check
/**
 * Semantic identity key for calendar events across different sources/runs.
 *
 * Keeps the same real-world event merged into one record when a source changes (e.g.
 * FinMind dividend vs TWSE TWT48U, TPEx decap preannouncement vs FinMind capital
 * reduction, MOPS vs FinMind news conference, or a rolled deadline/CPI release date).
 */

/** @param {unknown} value */
function normalizeDate(value) {
  const raw = String(value || '')
    .trim()
    .replace(/\//g, '-')
  const match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!match) return ''
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
}

/** @param {any} event */
function extractCodes(event) {
  const candidates = [
    ...(Array.isArray(event?.stockCodes) ? event.stockCodes : []),
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    ...(Array.isArray(event?.relatedStocks) ? event.relatedStocks : []),
    event?.code,
    event?.ticker,
    event?.stockCode,
  ]
  const seen = new Set()
  const codes = []
  for (const item of candidates) {
    const raw =
      item && typeof item === 'object'
        ? item.code || item.stockCode || item.ticker || item.id
        : item
    const match = String(raw || '')
      .trim()
      .toUpperCase()
      .match(/\d{4,6}[A-Z]?L?/)
    const code = match?.[0] || ''
    if (!code || seen.has(code)) continue
    seen.add(code)
    codes.push(code)
  }
  return codes.sort()
}

const NEWS_SOURCE_SET = new Set([
  'finmind-news',
  'vm-news-feed',
  'news-feed',
  'cbc-news',
  'fsc-rss',
])
const SCHEDULED_EVENT_SOURCE_SET = new Set([
  'auto-calendar',
  'twse-ex-rights',
  'finmind-dividend',
  'finmind-capital-reduction',
  'preannouncements',
  'dgbas-calendar',
  'cbc-board',
  'cbc-fx',
  'mof-calendar',
  'market-holidays',
  'mops',
])
const SCHEDULED_EVENT_ID_PREFIX_RE =
  /^(?:rev|earnings|div-season|dgbas|market-holiday|fomc|cbc-board|cbc-fx|mof-export|twse-ex-rights|finmind-dividend|preann|mops-conf)-/i

export const EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC = '股東臨時會|臨時股東會'
export const ANNUAL_SHAREHOLDER_KEYWORD_SRC = '(?<!臨時)股東常?會'
export const EXTRAORDINARY_SHAREHOLDER_RE = new RegExp(
  `(?:${EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC})`,
  'u'
)
export const ANNUAL_SHAREHOLDER_RE = new RegExp(`(?:${ANNUAL_SHAREHOLDER_KEYWORD_SRC})`, 'u')

/** @param {unknown} text */
export function isExtraordinaryShareholderText(text) {
  return EXTRAORDINARY_SHAREHOLDER_RE.test(String(text || ''))
}

/** @param {unknown} text */
export function isAnnualShareholderText(text) {
  return ANNUAL_SHAREHOLDER_RE.test(String(text || ''))
}

/**
 * A conference or shareholder-meeting date we derived from headlines is a calendar event, not an
 * article: several headlines describe the same meeting, so it is keyed by day and stock
 * (`conf:` / `agm:` / `egm:`), not by id.
 * @param {any} event
 * @returns {boolean}
 */
export function isDerivedMeetingEvent(event) {
  const title = String(event?.title || '')
  return (
    String(event?.source || '')
      .trim()
      .toLowerCase() === 'finmind-news' &&
    /^finmind-news-[0-9A-Z]+-(?:earnings|shareholding-meeting)-/i.test(
      String(event?.id || '').trim()
    ) &&
    (/(?:法說會|法人說明會)/.test(title) ||
      isExtraordinaryShareholderText(title) ||
      isAnnualShareholderText(title))
  )
}

/**
 * News articles (as opposed to scheduled calendar events) must never be merged
 * into another article or overwrite a scheduled event by semantic key.
 * @param {any} event
 * @returns {boolean}
 */
export function isNewsRecord(event) {
  if (!event || typeof event !== 'object') return false
  const id = String(event.id || '').trim()
  const recordType = String(event.recordType || '')
    .trim()
    .toLowerCase()
  const type = String(event.type || '')
    .trim()
    .toLowerCase()
  const source = String(event.source || '')
    .trim()
    .toLowerCase()
  if (type === 'news') return true
  if (isDerivedMeetingEvent(event)) return false
  if (source === 'rss' || source.startsWith('rss-')) return true
  if (NEWS_SOURCE_SET.has(source)) return true
  // Scheduled calendar records may carry defaulted recordType='news' when legacy pred is absent.
  if (SCHEDULED_EVENT_SOURCE_SET.has(source) || SCHEDULED_EVENT_ID_PREFIX_RE.test(id)) return false
  if (recordType === 'news') return true
  return false
}

function normalizeRocQuarterText(value) {
  return String(value || '')
    .replace(/～/g, '~')
    .replace(/(\d{3})\s*年\s*第\s*([1-4])\s*季/g, '$1Q$2')
}

/**
 * @param {any} event
 * @returns {string}
 */
export function buildCanonicalEventSemanticKey(event) {
  if (!event || typeof event !== 'object') return ''
  const id = String(event.id || '').trim()
  const date = normalizeDate(event.eventDate || event.date)
  const title = String(event.title || event.label || '').trim()
  const link = String(event.link || event.url || '').trim()
  const type = String(event.type || '')
    .trim()
    .toLowerCase()
  const eventType = String(event.eventType || type || '')
    .trim()
    .toLowerCase()
  const eventSubType = String(event.eventSubType || '')
    .trim()
    .toLowerCase()
  const source = String(event.source || '')
    .trim()
    .toLowerCase()
  const codes = extractCodes(event)

  // News records stay keyed strictly by their own id/link — never matched by topic keywords.
  if (isNewsRecord(event)) {
    if (id) return `news:id:${id}`
    if (link) return `news:link:${link}`
    return `news:${[date, source, title].join('|')}`
  }

  // Monthly revenue: keyed by the stats month (YYYY/MM) so rolled deadlines merge cleanly.
  if (id.startsWith('rev-') || /月營收/.test(title)) {
    const monthMatch = title.match(/(20\d{2})\/(\d{2})/)
    if (monthMatch) return `rev:${monthMatch[1]}/${monthMatch[2]}`
  }

  // Statutory earnings deadlines: keyed by report period so rolled deadlines/batches merge cleanly.
  if (id.startsWith('earnings-')) {
    const periodMatch = title.match(/(20\d{2})\s*(Q[1-4]|H1|年報)/i)
    if (periodMatch) return `earnings:${periodMatch[1]}:${periodMatch[2].toUpperCase()}`
    if (title) return `earnings:${title}`
  }

  // DGBAS CPI/PPI: keyed by the stats month (YYYY/MM) so corrected dates merge cleanly.
  if (id.startsWith('dgbas-cpi-') || /CPI\s*\/\s*PPI/.test(title)) {
    const monthMatch = title.match(/(20\d{2})\/(\d{2})/)
    if (monthMatch) return `cpi:${monthMatch[1]}/${monthMatch[2]}`
  }

  // DGBAS GDP: keyed by quarter/range token so date shifts (e.g. 2/26 -> 2/12) never duplicate.
  if (id.startsWith('dgbas-gdp-advance-')) {
    const normalizedTitle = normalizeRocQuarterText(title)
    const normalizedId = normalizeRocQuarterText(id.replace(/^dgbas-gdp-advance-/i, ''))
    const tokenMatch =
      normalizedTitle.match(/(\d{3}Q[1-4])/i) || normalizedId.match(/(\d{3}Q[1-4])/i)
    if (tokenMatch) return `gdp-advance:${tokenMatch[1].toUpperCase()}`
  }
  if (id.startsWith('dgbas-gdp-final-')) {
    const normalizedTitle = normalizeRocQuarterText(title)
    const normalizedId = normalizeRocQuarterText(id.replace(/^dgbas-gdp-final-/i, ''))
    const tokenMatch =
      normalizedTitle.match(/(\d{3}(?:Q[1-4]|年)?(?:~\d{3}(?:Q[1-4]|年))?)/i) ||
      normalizedId.match(/(\d{3}(?:Q[1-4]|年)?(?:~\d{3}(?:Q[1-4]|年))?)/i)
    if (tokenMatch) return `gdp-final:${tokenMatch[1].toUpperCase()}`
  }

  if (id.startsWith('market-holiday-') || source === 'market-holidays') {
    if (date) return `holiday:${date}`
  }
  if (id.startsWith('fomc-')) {
    if (date) return `fomc:${date}`
  }
  if (id.startsWith('cbc-board-')) {
    if (date) return `cbc-board:${date}`
  }
  if (id.startsWith('cbc-fx-')) {
    if (date) return `cbc-fx:${date}`
  }
  if (id.startsWith('mof-export-')) {
    if (date) return `mof-export:${date}`
  }
  if (id.startsWith('div-season-')) {
    const yearMatch = title.match(/(20\d{2})/) || (date ? [null, date.slice(0, 4)] : null)
    if (yearMatch?.[1]) return `div-season:${yearMatch[1]}`
  }

  // Single-stock corporate actions & scheduled company events.
  if (codes.length === 1 && date) {
    const code = codes[0]
    if (eventSubType === 'capital-reduction' || /減資/.test(title)) {
      return `corp:${date}:${code}:capital-reduction`
    }
    if (eventSubType === 'par-value-change' || /面額/.test(title)) {
      return `corp:${date}:${code}:par-value-change`
    }
    if (eventSubType === 'etf-split' || /分割/.test(title)) {
      return `corp:${date}:${code}:etf-split`
    }
    if (
      eventType === 'ex-dividend' ||
      eventSubType === 'ex-dividend' ||
      eventSubType === 'ex-rights' ||
      source === 'twse-ex-rights' ||
      source === 'finmind-dividend'
    ) {
      return `corp:${date}:${code}:ex-dividend`
    }
    if (type === 'conference' || /法說會|法人說明會/.test(title)) {
      return `conf:${date}:${code}`
    }
    if (eventSubType === 'extraordinary' || isExtraordinaryShareholderText(title)) {
      return `egm:${date}:${code}`
    }
    if (eventType === 'shareholding-meeting' || isAnnualShareholderText(title)) {
      return `agm:${date}:${code}`
    }
  }

  return [date, eventType, title, codes.join(',')].join('|')
}
