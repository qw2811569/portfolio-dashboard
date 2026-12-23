// @ts-check
// Strict meeting-date parser for earnings conferences and shareholder meetings.
// Only accepts four tight headline patterns; anything ambiguous returns null (miss > wrong date).

/** @typedef {'conference' | 'shareholder'} MeetingKind */
/** @typedef {{ type: 'O' | 'D' | 'K' | 'V' | 'F' | 's' | 'h' | 'x', text: string, date?: string }} HeadlineToken */
/** @typedef {(month: number, day: number, year?: number) => string} ToIsoFn */

const KEYWORD = Object.freeze({
  conference: '法人說明會|法說會',
  shareholder: '股東(?:常|臨時)?會',
})
const VERB = /^(?:登場|召開|舉行|舉辦)/u
const QUARTER = '第?[一二三四1-4]季'
const FILLER = new RegExp(
  `^(?:將於|將在|將|訂於|訂在|訂|定於|定在|預計於|預計在|預計|預定於|預定|於|在|時間|日期|線上|實體|` +
    `(?:今|明|去)年${QUARTER}|20\\d{2}年${QUARTER}|1\\d{2}年(?=股東)|第[一二三四1-4]季|Q[1-4]|[1-4]Q(?:\\d{2})?|` +
    `今年|明年|本季|年度|公布(?:今年|去年|20\\d{2}年)?${QUARTER}(?:財報|業績|營運)(?:並|及|暨|與))`,
  'iu'
)
const CALLED_OFF =
  /取消|延期|延後|改期|改至|改到|延至|改訂|變更|順延|停開|停辦|暫緩|喊卡|提前|改(?=\d|為|在|於)/u
const OTHER_DATE =
  /^(?:最後買進|最後過戶|停止過戶|電子投票|紀念品|年報|議案|委託書|日期|時間)/u
// 「法說會前」「股東會後」: adjacent date belongs to another event.
const NOT_THE_MEETING = /^(?:前(?!瞻)|後|行情|概念|題材|效應|倒數|在即|將至|落幕|結束)/u
const TIME_SET = /^(?:時間|時程|日期|行程)?(?:出爐|確定|敲定|公布|曝光|底定)$/u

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
 * @param {string} title
 * @param {string[]} aliases
 * @param {MeetingKind} kind
 * @param {ToIsoFn} toIso
 * @returns {HeadlineToken[]}
 */
export function tokenizeHeadline(title, aliases, kind, toIso) {
  /** @type {string[]} */
  const dates = []
  /** @param {string} iso */
  const put = (iso) => `\uE000${String.fromCharCode(0xe100 + dates.push(iso) - 1)}`
  let rest = stripPublisher(title)
    .replace(/\(\d{4,6}[A-Z]?(?:[-.]TW)?\)/giu, '')
    .replace(
      /(?<![\d/.])(20\d{2}|1\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*日?(?![\d/])/gu,
      (all, rawYear, rawMonth, rawDay) => {
        const yearNum = parseIntStrict(rawYear)
        const month = parseIntStrict(rawMonth)
        const day = parseIntStrict(rawDay)
        if (!Number.isFinite(yearNum) || !isValidMonthDay(month, day)) return all
        const fullYear = yearNum < 1000 ? yearNum + 1911 : yearNum
        return put(toIso(month, day, fullYear))
      }
    )
    .replace(
      /(?<![\d/.])(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日|\/\s*(\d{1,2})(?![\d/.])(?!\s*(?:奈米|nm|%|倍|成|分)))/giu,
      (all, rawMonth, rawDay1, rawDay2) => {
        const month = parseIntStrict(rawMonth)
        const day = parseIntStrict(rawDay1 ?? rawDay2 ?? '')
        return isValidMonthDay(month, day) ? put(toIso(month, day)) : all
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
      add('D', '', dates[rest.charCodeAt(1) - 0xe100])
      size = 2
    } else if (alias) {
      add('O', alias)
      size = alias.length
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
 * Extract the meeting date from a single headline or description string.
 * Returns null when ambiguous or when the text does not match one of the four strict patterns.
 * @param {string} title
 * @param {{ aliases: string[], kind: MeetingKind, toIso: ToIsoFn }} options
 * @returns {string | null}
 */
export function readMeetingDate(title, { aliases, kind, toIso }) {
  if (!aliases.length || CALLED_OFF.test(title)) return null
  const tokens = tokenizeHeadline(title, aliases, kind, toIso)
  const shape = tokens.map((token) => token.type).join('')
  /** @type {Set<string>} */
  const found = new Set()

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
      if (dateToken?.date && accept(match, endIndex)) found.add(dateToken.date)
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

  return found.size === 1 ? [...found][0] : null
}
