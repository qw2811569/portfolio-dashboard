// @ts-check
// Strict meeting-date parser for earnings conferences, annual shareholder meetings,
// and extraordinary shareholder meetings, plus a simple segment-based change-notice
// detector. Headlines containing change words never mutate, delete, or add dates.

import {
  ANNUAL_SHAREHOLDER_KEYWORD_SRC,
  ANNUAL_SHAREHOLDER_RE,
  EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC,
  EXTRAORDINARY_SHAREHOLDER_RE,
} from '../../src/lib/eventSemanticKey.js'
import { formatTaipeiDate, normalizeTradingDayKey } from '../../src/lib/datetime.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { OFFICIAL_SECURITY_NAMES } from '../../src/lib/securityNames.js'

/** @typedef {'conference' | 'shareholder' | 'shareholder-extraordinary'} MeetingKind */
/** @typedef {{ type: 'O' | 'D' | 'K' | 'V' | 'F' | 's' | 'h' | 'x', text: string, date?: string, hasYear?: boolean }} HeadlineToken */
/** @typedef {(month: number, day: number, year?: number, relativeYearOffset?: number) => string} ToIsoFn */

const EXPLICIT_YEAR_DATE_RE =
  /(?<![\d/.])(20\d{2}|1\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*日?(?![\d/])/gu
const RELATIVE_YEAR_DATE_RE =
  /(今年|明年|去年)(?:[初中底])?(?:\s*的)?\s*(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日|\/\s*(\d{1,2})(?![\d/.])(?!\s*(?:奈米|nm|%|倍|成|分)))/giu

const NAIVE_TAIPEI_DATE_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/

const CLAUSE_SPLIT_RE = /[，,。；;！？!?\n]+/u
const NON_MEETING_DATE_BEFORE_RE =
  /(?:(?:新聞|媒體|訊息|資料)?(?:發布|發佈|公告|更新|報導|刊登|截稿|資料|上傳|申報|建檔)日(?:期)?|最後過戶|停止過戶(?:起訖|起始|截止|期間)?|最後買進|除權息(?:交易)?|除息(?:交易)?|除權(?:交易)?|(?:現金)?股利發放|配息(?:基準|發放)?|發放|(?:除權息|減資|增資|認股)?基準|(?:融券)?最後回補|融券回補|電子投票(?:起訖|期間)?|紀念品(?:發放|領取|寄發)?|董事會(?:決議|通過)?|財報公布|營收公布|減資(?:換股)?(?:停止交易|恢復交易)?)日?(?:期)?\s*(?:為|是|在|於|定於|訂於|落在|：|:)?\s*$/u
const NON_MEETING_DATE_AFTER_RE =
  /^\s*(?:為|是)?\s*(?:(?:新聞|媒體|訊息|資料)?(?:發布|發佈|公告|更新|報導|刊登|截稿|資料|上傳|申報|建檔)(?:日(?:期)?)?|最後過戶|停止過戶|最後買進|除權息|除息|除權|(?:現金)?股利發放|配息|發放日|基準日|最後回補|融券回補|電子投票|紀念品|年報|議案|委託書|公布(?:財報|營收)|收盤)/u
const MEETING_HOLD_VERB_RE = /(?:召開|舉行|舉辦|登場|開會|會議(?:日期|時間))/u
const MEETING_HOLD_VERB_AFTER_RE = /^\s*(?:召開|舉行|舉辦|登場)/u
const NOT_THE_MEETING_SRC = '(?:前(?!瞻)|後|行情|概念|題材|效應|倒數|在即|將至|落幕|結束)'
const BEFORE_NOT_THE_MEETING_RE = new RegExp(
  `(?:法人說明會|法說會|${EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC}|${ANNUAL_SHAREHOLDER_KEYWORD_SRC})${NOT_THE_MEETING_SRC}`,
  'u'
)

/**
 * Format a strict calendar ISO date (YYYY-MM-DD), or '' if the date does not exist
 * (e.g. Feb 29 in a non-leap year).
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {string}
 */
function formatStrictIsoDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return ''
  }
  const ms = Date.UTC(year, month - 1, day)
  const probe = new Date(ms)
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return ''
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Resolve a base date/timestamp into a Taipei `YYYY-MM-DD` key.
 * Naive date/datetime strings are treated as Asia/Taipei local time; timezone-bearing
 * ISO strings, `Date` instances, and finite numeric millisecond timestamps are
 * converted to Asia/Taipei.
 * @param {unknown} value
 * @returns {string}
 */
function resolveTaipeiBaseDateKey(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    const naiveMatch = NAIVE_TAIPEI_DATE_RE.exec(trimmed)
    if (naiveMatch) {
      return formatStrictIsoDate(
        Number.parseInt(naiveMatch[1], 10),
        Number.parseInt(naiveMatch[2], 10),
        Number.parseInt(naiveMatch[3], 10)
      )
    }
    const direct = normalizeTradingDayKey(trimmed)
    if (direct) return direct
    const parsedMs = Date.parse(trimmed)
    return Number.isFinite(parsedMs) ? formatTaipeiDate(new Date(parsedMs)) : ''
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return formatTaipeiDate(new Date(value))
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return formatTaipeiDate(value)
  }
  const direct = normalizeTradingDayKey(value)
  if (direct) return direct
  return ''
}

/**
 * Resolve a yearless month/day against `[baseYear - 1, baseYear, baseYear + 1]`,
 * picking the calendar date closest to the Taipei base date (future wins on tie).
 * Nonexistent candidates (e.g. Feb 29 in a non-leap year) are skipped.
 * @param {unknown} month
 * @param {unknown} day
 * @param {unknown} [baseDate]
 * @returns {string | null}
 */
export function coerceMonthDayToIso(month, day, baseDate = new Date()) {
  const m = toNullableNumber(month)
  const d = toNullableNumber(day)
  if (
    m == null ||
    d == null ||
    !Number.isInteger(m) ||
    !Number.isInteger(d) ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > 31
  ) {
    return null
  }
  const baseKey = resolveTaipeiBaseDateKey(baseDate)
  if (!baseKey) return null
  const [baseYear, baseMonth, baseDay] = baseKey.split('-').map((part) => Number.parseInt(part, 10))
  const baseMs = Date.UTC(baseYear, baseMonth - 1, baseDay)

  /** @type {string | null} */
  let bestIso = null
  let bestAbsDiff = Infinity
  let bestMs = -Infinity

  for (const year of [baseYear - 1, baseYear, baseYear + 1]) {
    const iso = formatStrictIsoDate(year, m, d)
    if (!iso) continue
    const candidateMs = Date.UTC(year, m - 1, d)
    const absDiff = Math.abs(candidateMs - baseMs)
    if (absDiff < bestAbsDiff || (absDiff === bestAbsDiff && candidateMs > bestMs)) {
      bestAbsDiff = absDiff
      bestMs = candidateMs
      bestIso = iso
    }
  }

  return bestIso
}

/**
 * Build a `ToIsoFn` anchored to `baseDate` (Asia/Taipei) for `readMeetingDate`.
 * @param {unknown} [baseDate]
 * @returns {ToIsoFn}
 */
export function makeMeetingDateToIso(baseDate = new Date()) {
  const baseKey = resolveTaipeiBaseDateKey(baseDate)
  const baseYear = baseKey ? Number.parseInt(baseKey.slice(0, 4), 10) : null
  return (month, day, year, relativeYearOffset) => {
    if (year != null) {
      return formatStrictIsoDate(year, month, day)
    }
    if (relativeYearOffset != null) {
      return baseYear != null ? formatStrictIsoDate(baseYear + relativeYearOffset, month, day) : ''
    }
    return coerceMonthDayToIso(month, day, baseKey || baseDate) || ''
  }
}

const KEYWORD = Object.freeze({
  conference: '法人說明會|法說會',
  shareholder: ANNUAL_SHAREHOLDER_KEYWORD_SRC,
  'shareholder-extraordinary': EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC,
})
const EXTRAORDINARY_PREFIX_RE = new RegExp(`^(?:${EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC})`, 'u')
const VERB = /^(?:登場|召開|舉行|舉辦)/u
const QUARTER = '第?[一二三四1-4]季'
const FILLER = new RegExp(
  `^(?:將於|將在|將|訂於|訂在|訂|定於|定在|預計於|預計在|預計|預定於|預定|於|在|時間|日期|線上|實體|` +
    `(?:今|明|去)年${QUARTER}|20\\d{2}年${QUARTER}|1\\d{2}年(?=股東)|第[一二三四1-4]季|Q[1-4]|[1-4]Q(?:\\d{2})?|` +
    `今年|明年|本季|年度|公布(?:今年|去年|20\\d{2}年)?${QUARTER}(?:財報|業績|營運)(?:並|及|暨|與))`,
  'iu'
)
const OTHER_DATE = /^(?:最後買進|最後過戶|停止過戶|電子投票|紀念品|年報|議案|委託書|日期|時間)/u
// 「法說會前」「股東會後」: adjacent date belongs to another event.
const NOT_THE_MEETING = /^(?:前(?!瞻)|後|行情|概念|題材|效應|倒數|在即|將至|落幕|結束)/u
const TIME_SET = /^(?:時間|時程|日期|行程)?(?:出爐|確定|敲定|公布|曝光|底定)$/u

const CHANGE_DATE_PREFIX_SRC =
  '(?:(?:20\\d{2}|1\\d{2})\\s*[年/.-]\\s*\\d{1,2}\\s*[月/.-]\\s*\\d{1,2}|\\d{1,2}\\s*(?:月\\s*\\d{1,2}|/\\s*\\d{1,2}))'
const CHANGE_RELATIVE_TIME_PREFIX_SRC =
  '(?:下[週周]|本[週周]|明天|後天|(?:1[0-2]|0?[1-9])\\s*月底|上午|下午)'
const CHANGE_TARGET_TIME_PREFIX_SRC = `(?:${CHANGE_DATE_PREFIX_SRC}|${CHANGE_RELATIVE_TIME_PREFIX_SRC})`
const MEETING_CHANGE_WORD_SRC =
  '改期|延期|延後|延至|延到|推遲|順延|改到|改至|改訂|改為|變更|取消|喊卡|暫緩|停辦|停開|' +
  `(?:調整為|移至|移到|挪至|挪到)(?=\\s*${CHANGE_TARGET_TIME_PREFIX_SRC})|` +
  '提前(?=\\s*(?:至|到|於|在|為|舉行|召開|登場|舉辦|\\d|[一二兩三四五六七八九十數半]+(?:天|日|週|周|個月)|$))|' +
  `改(?=\\s*${CHANGE_DATE_PREFIX_SRC}|[在於])`
export const MEETING_CHANGE_WORD_RE = new RegExp(`(?:${MEETING_CHANGE_WORD_SRC})`, 'u')
const MEETING_CHANGE_WORD_START_RE = new RegExp(`^(?:${MEETING_CHANGE_WORD_SRC})`, 'u')
const DATE_SEGMENT_START_RE = new RegExp(`^${CHANGE_TARGET_TIME_PREFIX_SRC}`, 'u')
const SEGMENT_SPLIT_RE = /[\s,，、；;：:。！？!?｜|／()（）[\]【】「」『』《》〈〉"“”‘’]+/u

/** @param {string} raw */
function parseIntStrict(raw) {
  return Number.parseInt(raw, 10)
}

/** @param {number} month @param {number} day */
function isValidMonthDay(month, day) {
  return (
    Number.isFinite(month) &&
    Number.isFinite(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  )
}

/**
 * Strip trailing " - 媒體名" publisher tags so company names matching media outlets
 * (e.g. 時報, 聯合, 東森) never contaminate headline parsing.
 * @param {string} title
 * @returns {string}
 */
export function stripPublisher(title) {
  let text = String(title || '')
    .normalize('NFKC')
    .trim()
  for (let i = 0; i < 2; i += 1) {
    const match = text.match(/^(.*\S)\s+[-–—|]\s+([^-–—|]{1,24})$/u)
    if (!match || /\d\s*[/月]\s*\d|法說|法人說明|股東/u.test(match[2])) break
    text = match[1]
  }
  return text
}

/**
 * Common headline aliases for an official security name (longest first, >= 2 chars).
 * @param {string} officialName
 * @returns {string[]}
 */
export function companyAliases(officialName) {
  const name = String(officialName || '')
    .normalize('NFKC')
    .trim()
  const base = name.replace(/-KY$/iu, '')
  const all = [name, base, base.replace(/(?:投控|控股)$/u, ''), base.replace(/^台灣/u, '')]
  return [...new Set(all)].filter((item) => item.length >= 2).sort((a, b) => b.length - a.length)
}

/**
 * Escape a string for safe inclusion inside a RegExp literal.
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Precompute 4-digit official security names & aliases once at module load.
const FOUR_DIGIT_OFFICIAL_NAMES = [...OFFICIAL_SECURITY_NAMES.entries()]
  .filter(([code]) => /^\d{4}$/.test(code))
  .map(([, rawName]) => {
    const name = String(rawName || '')
      .normalize('NFKC')
      .trim()
    return { name, aliases: companyAliases(name) }
  })

/** @type {Map<string, RegExp | null>} */
const OTHER_COMPANY_MASK_CACHE = new Map()

/**
 * Build (and cache) a regex matching any 4-digit official company name/alias
 * that strictly contains one of `aliases` as a substring.
 * @param {string[]} aliases
 * @returns {RegExp | null}
 */
function getOtherCompanyMaskRe(aliases) {
  if (!Array.isArray(aliases) || aliases.length === 0) return null
  const cacheKey = aliases.join('\0')
  if (OTHER_COMPANY_MASK_CACHE.has(cacheKey)) {
    return OTHER_COMPANY_MASK_CACHE.get(cacheKey) || null
  }
  const ownSet = new Set(aliases)
  /** @type {Set<string>} */
  const candidates = new Set()
  for (const entry of FOUR_DIGIT_OFFICIAL_NAMES) {
    for (const cand of entry.aliases) {
      if (ownSet.has(cand)) continue
      if (aliases.some((own) => own.includes(cand))) continue
      if (aliases.some((own) => cand.includes(own))) {
        candidates.add(cand)
      }
    }
  }
  const sorted = [...candidates].sort((a, b) => b.length - a.length)
  const re = sorted.length > 0 ? new RegExp(sorted.map(escapeRegExp).join('|'), 'gu') : null
  OTHER_COMPANY_MASK_CACHE.set(cacheKey, re)
  return re
}

/**
 * Replace any other 4-digit official company name that contains one of `aliases`
 * with an inert ASCII sentinel so both date parsing and notice matching share
 * one protection path (e.g. `中華電` never triggers `華電`).
 * @param {string} text
 * @param {string[]} [aliases]
 * @returns {string}
 */
export function maskOtherCompanyNames(text, aliases = []) {
  const cleaned = stripPublisher(text)
  const re = getOtherCompanyMaskRe(aliases)
  if (!re) return cleaned
  return cleaned.replace(re, 'OTHERCO')
}

/**
 * @param {string} title
 * @param {string[]} aliases
 * @param {MeetingKind} kind
 * @param {ToIsoFn} toIso
 * @returns {HeadlineToken[]}
 */
export function tokenizeHeadline(title, aliases, kind, toIso) {
  /** @type {Array<{ date: string, hasYear: boolean }>} */
  const dates = []
  /**
   * @param {string} iso
   * @param {boolean} hasYear
   */
  const put = (iso, hasYear) =>
    `\uE000${String.fromCharCode(0xe100 + dates.push({ date: iso, hasYear }) - 1)}`
  let rest = maskOtherCompanyNames(title, aliases)
    .replace(/\(\d{4,6}[A-Z]?(?:[-.]TW)?\)/giu, '')
    .replace(EXPLICIT_YEAR_DATE_RE, (all, rawYear, rawMonth, rawDay) => {
      const yearNum = parseIntStrict(rawYear)
      const month = parseIntStrict(rawMonth)
      const day = parseIntStrict(rawDay)
      if (!Number.isFinite(yearNum) || !isValidMonthDay(month, day)) return all
      const fullYear = yearNum < 1000 ? yearNum + 1911 : yearNum
      return put(toIso(month, day, fullYear), true)
    })
    .replace(RELATIVE_YEAR_DATE_RE, (all, relYear, rawMonth, rawDay1, rawDay2) => {
      const month = parseIntStrict(rawMonth)
      const day = parseIntStrict(rawDay1 ?? rawDay2 ?? '')
      if (!isValidMonthDay(month, day)) return all
      const relOffset = relYear === '明年' ? 1 : relYear === '去年' ? -1 : 0
      return put(toIso(month, day, undefined, relOffset), true)
    })
    .replace(
      /(?<![\d/.])(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日|\/\s*(\d{1,2})(?![\d/.])(?!\s*(?:奈米|nm|%|倍|成|分)))/giu,
      (all, rawMonth, rawDay1, rawDay2) => {
        const month = parseIntStrict(rawMonth)
        const day = parseIntStrict(rawDay1 ?? rawDay2 ?? '')
        return isValidMonthDay(month, day) ? put(toIso(month, day), false) : all
      }
    )
    .replace(
      /(\uE000.)\s*(?:\((?:週|周|星期|禮拜)?[一二三四五六日]\)|(?:週|周|星期|禮拜)[一二三四五六日])/gu,
      '$1'
    )
    .replace(
      /(\uE000.)\s*(?:(?:上午|下午|早上|中午|晚間|晚上)?\s*\d{1,2}(?::\d{2}|點(?:半|\d{1,2}分)?)|(?:上午|下午|早上|中午|晚間|晚上))/gu,
      '$1'
    )
    .replace(/\s*\(\s*(\uE000.)\s*\)\s*/gu, '$1 ')
    .replace(/(\uE000.)\s+(?=登場|召開|舉行|舉辦)/gu, '$1')

  const keyword = new RegExp(`^(?:${KEYWORD[kind]})`, 'u')
  /** @type {HeadlineToken[]} */
  const tokens = []
  /**
   * @param {HeadlineToken['type']} type
   * @param {string} text
   * @param {string} [date]
   */
  const add = (type, text, date) => {
    tokens.push(date ? { type, text, date } : { type, text })
  }

  while (rest) {
    /** @type {RegExpMatchArray | null} */
    let match = null
    let size = 1
    const alias = aliases.find((item) => rest.startsWith(item))
    if (rest[0] === '\uE000') {
      const entry = dates[rest.charCodeAt(1) - 0xe100]
      if (entry?.date) {
        tokens.push({ type: 'D', text: '', date: entry.date, hasYear: entry.hasYear })
      } else {
        tokens.push({ type: 'D', text: '' })
      }
      size = 2
    } else if (alias) {
      add('O', alias)
      size = alias.length
    } else if (kind === 'shareholder' && (match = rest.match(EXTRAORDINARY_PREFIX_RE))) {
      // Consume 臨時股東會 / 股東臨時會 intact so slicing off 臨時 never lets 股東會 match as annual.
      add('x', match[0])
      size = match[0].length
    } else if ((match = rest.match(keyword))) {
      add('K', match[0])
      size = match[0].length
    } else if ((match = rest.match(VERB))) {
      add('V', match[0])
      size = match[0].length
    } else if ((match = rest.match(FILLER))) {
      add('F', match[0])
      size = match[0].length
    } else if ((match = rest.match(/^\s+/u))) {
      add('s', ' ')
      size = match[0].length
    } else if (/^[^\p{L}\p{N}]/u.test(rest)) {
      add('h', rest[0])
    } else if (tokens.at(-1)?.type === 'x') {
      const last = tokens.at(-1)
      if (last) last.text += rest[0]
    } else {
      add('x', rest[0])
    }
    rest = rest.slice(size)
  }

  return tokens
}

/**
 * Extract the meeting date (and whether the text supplied an explicit/relative year)
 * from a single headline or description string.
 * @param {string} title
 * @param {{ aliases: string[], kind: MeetingKind, toIso: ToIsoFn }} options
 * @returns {{ date: string, hasYear: boolean } | null}
 */
function readMeetingDateMatch(title, { aliases, kind, toIso }) {
  if (!aliases.length) return null
  const masked = maskOtherCompanyNames(title, aliases)
  if (MEETING_CHANGE_WORD_RE.test(masked)) return null
  const tokens = tokenizeHeadline(title, aliases, kind, toIso)
  const shape = tokens.map((token) => token.type).join('')
  /** @type {Map<string, boolean>} */
  const found = new Map()

  /**
   * @param {RegExp} pattern
   * @param {(match: RegExpMatchArray, end: number) => boolean} accept
   */
  const scan = (pattern, accept) => {
    for (const match of shape.matchAll(pattern)) {
      const startIndex = match.index ?? 0
      const endIndex = startIndex + match[0].length
      const part = tokens.slice(startIndex, endIndex)
      const dateToken = part.find((token) => token.type === 'D')
      if (dateToken?.date && accept(match, endIndex)) {
        const prev = found.get(dateToken.date) || false
        found.set(dateToken.date, prev || Boolean(dateToken.hasYear))
      }
    }
  }
  /** @param {number} index */
  const textAt = (index) => (tokens[index]?.type === 'x' ? tokens[index].text : '')
  /** @param {number} index */
  const sharedWithAnother = (index) =>
    /^[、&,]$/u.test(tokens[index - 1]?.text || '') || /[與和及跟]$/u.test(textAt(index - 1))

  // 1. Company + date + meeting: 台積電1/14（召開）法說會
  scan(
    /O[sF]*D[sFV]*K/g,
    (match, end) =>
      !OTHER_DATE.test(tokens[end]?.text || '') &&
      !(/D.*s/.test(match[0]) && NOT_THE_MEETING.test(textAt(end)))
  )
  // 2. Company + meeting + date: 台積電法說會（將於）1/14（登場）
  scan(/O[sF]*K([sF]*)D(?=V(?:[sh]|$)|s|h|$)/g, (match, end) => {
    if (sharedWithAnother(match.index ?? 0)) return false
    if (/^h?D/.test(shape.slice(end))) return false
    return !match[1].includes('s') || /^(?:V(?:[sh]|$)|h|$)/.test(shape.slice(end))
  })
  // 3. Preceding clause names own company's meeting, next clause is date + verb
  scan(/O[sF]*K([xF]*)([sh])s?F*DV(?=[sh]|$)/g, (match) => {
    const startIndex = match.index ?? 0
    if (sharedWithAnother(startIndex)) return false
    const start = startIndex + match[0].indexOf('K') + 1
    const tail = tokens
      .slice(start, start + match[1].length)
      .map((token) => token.text)
      .join('')
    if (NOT_THE_MEETING.test(tail)) return false
    return match[2] === 'h' || TIME_SET.test(tail)
  })
  // 4. Clause starts with date immediately followed by company + meeting: 1/14台積電法說會
  scan(/(?<=^|h)DO[sF]*K/g, (_match, end) => !NOT_THE_MEETING.test(textAt(end)))

  if (found.size !== 1) return null
  const [entry] = found.entries()
  return { date: entry[0], hasYear: entry[1] }
}

/**
 * Extract the meeting date from a single headline or description string.
 * Returns null when ambiguous or when the text does not match one of the four strict patterns.
 * @param {string} title
 * @param {{ aliases: string[], kind: MeetingKind, toIso: ToIsoFn }} options
 * @returns {string | null}
 */
export function readMeetingDate(title, options) {
  return readMeetingDateMatch(title, options)?.date ?? null
}

/**
 * Return whether `text` contains a positive (non-before/after) keyword for `meetingKind`.
 * @param {string} text
 * @param {MeetingKind} meetingKind
 * @returns {boolean}
 */
function hasMeetingKindContext(text, meetingKind) {
  if (meetingKind === 'conference') {
    return new RegExp(`(?:法人說明會|法說會)(?!${NOT_THE_MEETING_SRC})`, 'u').test(text)
  }
  if (meetingKind === 'shareholder-extraordinary') {
    return new RegExp(
      `(?:${EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC})(?!${NOT_THE_MEETING_SRC})`,
      'u'
    ).test(text)
  }
  const withoutExtraordinary = text.replace(
    new RegExp(EXTRAORDINARY_SHAREHOLDER_KEYWORD_SRC, 'gu'),
    ' '
  )
  return new RegExp(`(?:${ANNUAL_SHAREHOLDER_KEYWORD_SRC})(?!${NOT_THE_MEETING_SRC})`, 'u').test(
    withoutExtraordinary
  )
}

/**
 * Check whether `local` mentions another meeting kind without mentioning `ownKind`.
 * @param {string} local
 * @param {MeetingKind} ownKind
 * @returns {boolean}
 */
function mentionsOnlyOtherMeetingKind(local, ownKind) {
  if (hasMeetingKindContext(local, ownKind)) return false
  /** @type {MeetingKind[]} */
  const allKinds = ['conference', 'shareholder', 'shareholder-extraordinary']
  return allKinds.some(
    (candidate) => candidate !== ownKind && hasMeetingKindContext(local, candidate)
  )
}

/**
 * Find a unique explicit or relative year in `detail` matching `targetMonthDay` (`MM-DD`)
 * whose local clause context genuinely describes the target meeting (never publish dates,
 * last transfer dates, ex-dividend dates, record dates, etc.).
 * Returns null when absent or ambiguous (conflicting years for the same month/day).
 * @param {string} detail
 * @param {string} targetMonthDay
 * @param {MeetingKind} kind
 * @param {ToIsoFn} toIso
 * @returns {string | null}
 */
function findMatchingYearDateInDetail(detail, targetMonthDay, kind, toIso) {
  const cleaned = stripPublisher(detail).replace(/\(\d{4,6}[A-Z]?(?:[-.]TW)?\)/giu, '')
  const clauses = cleaned
    .split(CLAUSE_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean)
  /** @type {Set<string>} */
  const matches = new Set()

  for (const clause of clauses) {
    if (MEETING_CHANGE_WORD_RE.test(clause)) continue
    /** @type {Array<{ start: number, end: number, iso: string }>} */
    const spans = []

    for (const match of clause.matchAll(EXPLICIT_YEAR_DATE_RE)) {
      const start = match.index ?? 0
      const yearNum = parseIntStrict(match[1])
      const month = parseIntStrict(match[2])
      const day = parseIntStrict(match[3])
      if (!Number.isFinite(yearNum) || !isValidMonthDay(month, day)) continue
      const fullYear = yearNum < 1000 ? yearNum + 1911 : yearNum
      const iso = toIso(month, day, fullYear)
      if (iso) spans.push({ start, end: start + match[0].length, iso })
    }

    for (const match of clause.matchAll(RELATIVE_YEAR_DATE_RE)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      if (spans.some((existing) => start < existing.end && end > existing.start)) continue
      const relYear = match[1]
      const month = parseIntStrict(match[2])
      const day = parseIntStrict(match[3] ?? match[4] ?? '')
      if (!isValidMonthDay(month, day)) continue
      const relOffset = relYear === '明年' ? 1 : relYear === '去年' ? -1 : 0
      const iso = toIso(month, day, undefined, relOffset)
      if (iso) spans.push({ start, end, iso })
    }

    spans.sort((a, b) => a.start - b.start)
    for (let i = 0; i < spans.length; i += 1) {
      const span = spans[i]
      if (span.iso.slice(5) !== targetMonthDay) continue
      const prevEnd = i > 0 ? spans[i - 1].end : 0
      const nextStart = i + 1 < spans.length ? spans[i + 1].start : clause.length
      const before = clause.slice(prevEnd, span.start)
      const after = clause.slice(span.end, nextStart)

      if (NON_MEETING_DATE_BEFORE_RE.test(before) || NON_MEETING_DATE_AFTER_RE.test(after)) continue
      if (BEFORE_NOT_THE_MEETING_RE.test(before) && !MEETING_HOLD_VERB_AFTER_RE.test(after)) {
        continue
      }

      const local = `${before} ${after}`
      if (mentionsOnlyOtherMeetingKind(local, kind)) continue
      if (!MEETING_HOLD_VERB_RE.test(local) && !hasMeetingKindContext(local, kind)) continue

      matches.add(span.iso)
    }
  }

  return matches.size === 1 ? [...matches][0] : null
}

/**
 * Single shared entry point for resolving a company's meeting date from title/detail
 * anchored to `anchorDate` (Asia/Taipei). When `title` resolves only a yearless
 * month/day and `detail` uniquely states a full/relative year for the same month/day
 * in a meeting-purpose clause, prefer `detail`'s explicit year.
 * @param {{ code: string, kind: MeetingKind, title: string, detail?: string, anchorDate: unknown }} params
 * @returns {string | null}
 */
export function resolveMeetingDateForCompany({ code, kind, title, detail = '', anchorDate }) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
  const companyName = OFFICIAL_SECURITY_NAMES.get(normalizedCode) || ''
  const aliases = companyAliases(companyName)
  if (!aliases.length) return null
  const toIso = makeMeetingDateToIso(anchorDate)
  const cleanTitle = String(title || '').trim()
  const cleanDetail = String(detail || '').trim()
  if (cleanTitle) {
    const titleMatch = readMeetingDateMatch(cleanTitle, { aliases, kind, toIso })
    if (titleMatch) {
      if (!titleMatch.hasYear && cleanDetail) {
        const strictDetailMatch = readMeetingDateMatch(cleanDetail, { aliases, kind, toIso })
        if (
          strictDetailMatch?.hasYear &&
          strictDetailMatch.date.slice(5) === titleMatch.date.slice(5)
        ) {
          return strictDetailMatch.date
        }
        const detailDate = findMatchingYearDateInDetail(
          cleanDetail,
          titleMatch.date.slice(5),
          kind,
          toIso
        )
        if (detailDate) return detailDate
      }
      return titleMatch.date
    }
  }
  return cleanDetail ? readMeetingDate(cleanDetail, { aliases, kind, toIso }) : null
}

/**
 * Split a headline into clause segments on whitespace and punctuation.
 * If a segment begins with a meeting change word, attach it to the previous segment
 * (e.g. `台積電1/14法說會 延至1/21` stays in one segment).
 * @param {string} title
 * @param {string[]} [aliases]
 * @returns {string[]}
 */
export function splitHeadlineChangeSegments(title, aliases = []) {
  const normalized = maskOtherCompanyNames(title, aliases)
    .replace(/\(\d{4,6}[A-Z]?(?:[-.]TW)?\)/giu, '')
    .replace(/\((?:週|周|星期|禮拜)?[一二三四五六日]\)/gu, '')
    .replace(/\((\d{1,2}\s*[/月]\s*\d{1,2}\s*日?)\)/gu, ' $1 ')
  const rawSegments = normalized
    .split(SEGMENT_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean)

  /** @type {string[]} */
  const merged = []
  for (const segment of rawSegments) {
    if (
      merged.length > 0 &&
      (MEETING_CHANGE_WORD_START_RE.test(segment) ||
        (/(?:提前|改|調整為|移至|移到|挪至|挪到)$/u.test(merged[merged.length - 1]) &&
          DATE_SEGMENT_START_RE.test(segment)))
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${segment}`
    } else {
      merged.push(segment)
    }
  }
  return merged
}

/**
 * Whether a headline contains own company alias + meeting keyword + change word
 * in the same segment. This only emits a reminder notice; it never alters dates.
 * @param {string} title
 * @param {{ aliases: string[], kind: MeetingKind }} options
 * @returns {boolean}
 */
export function hasMeetingChangeNotice(title, { aliases, kind }) {
  if (!Array.isArray(aliases) || aliases.length === 0 || !title) return false
  const keywordRe =
    kind === 'shareholder'
      ? ANNUAL_SHAREHOLDER_RE
      : kind === 'shareholder-extraordinary'
        ? EXTRAORDINARY_SHAREHOLDER_RE
        : kind === 'conference'
          ? /法人說明會|法說會/u
          : null
  if (!keywordRe) return false
  const segments = splitHeadlineChangeSegments(title, aliases)
  return segments.some(
    (segment) =>
      aliases.some((alias) => segment.includes(alias)) &&
      keywordRe.test(segment) &&
      MEETING_CHANGE_WORD_RE.test(segment)
  )
}
