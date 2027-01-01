// @ts-check
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { format } from 'prettier'
import { rocYmdToIso } from '../../src/lib/rocDate.js'

export const BEGIN = '// BEGIN GENERATED MARKET CALENDAR\n'
export const END = '// END GENERATED MARKET CALENDAR\n'
export const validDate = (key) =>
  typeof key === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(key) &&
  Number.isFinite(Date.parse(`${key}T00:00:00Z`)) &&
  new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) === key
export const weekday = (key) => new Date(`${key}T00:00:00Z`).getUTCDay()
const compact = (text) => text.replace(/\s+/gu, '')
function requireThat(ok, message) {
  if (!ok) throw new Error(message)
}
function iso(year, month, day) {
  const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  requireThat(validDate(key), `invalid official date ${key}`)
  return key
}
const CLOSED_NAMES =
  /^(中華民國開國紀念日(?:\(\d+年\))?|農曆除夕(?:前一日|及春節)?|農曆春節|和平紀念日|兒童(?:節(?:及民族掃墓節|民族掃墓節)?|及民族掃墓節)|民族掃墓節|勞動節|端午節|中秋節|國慶日|孔子誕辰紀念日\/教師節|臺灣光復暨金門古寧頭大捷紀念日|行憲紀念日)$/u
// Next year's Jan1 make-up holiday falls on Dec31. TPEx 2021 suffixed the year (111年); both 2027
// sources prefix it (117年). Accept the prefix only for next year's name on that date.
const isPrefixedNextNewYear = (label, date, year) =>
  label === `${year + 1 - 1911}年中華民國開國紀念日` && date === `${year}-12-31`
function twseRows(body, year) {
  const data = JSON.parse(body)
  requireThat(
    data.stat === 'ok' &&
      data.queryYear === year &&
      data.date === `${year}0101` &&
      data.title === `${year - 1911} 年市場開休市日期`,
    `TWSE wrong year/schema ${year}`
  )
  requireThat(
    JSON.stringify(data.fields) === JSON.stringify(['日期', '名稱', '說明']) &&
      data.total === data.data?.length &&
      data.total > 10,
    'TWSE fields/row count drift'
  )
  return data.data.map((row, index) => {
    requireThat(
      row.length === 3 &&
        row.every((s) => typeof s === 'string') &&
        validDate(row[0]) &&
        row[0].startsWith(`${year}-`),
      'TWSE invalid row'
    )
    const [date, label, note] = row.map(compact)
    let status
    // Last-trading-day notes mention FUTURE settlement dates: label alone is insufficient.
    if (/開始交易日$/.test(label)) status = 'open'
    else if (/最後交易日$/.test(label) && /最後交易。/.test(note)) status = 'open'
    else if (/市場無交易/.test(label + note) && /僅辦理/.test(label + note))
      status = 'settlement-only'
    else if (
      (CLOSED_NAMES.test(label) || isPrefixedNextNewYear(label, date, year)) &&
      /放假|補假/.test(note)
    )
      status = 'closed'
    else throw new Error(`TWSE unknown row ${year}:${index} ${label}`)
    return { date, status, row: index }
  })
}
/** DOM parses the archived fragment only. No scripts or remote resources run. */
function tpexRows(body, year) {
  const document = new JSDOM(body).window.document
  const tables = [...document.querySelectorAll('table')]
  requireThat(
    tables.length === 2 &&
      compact(tables[0].textContent) ===
        `中華民國${year - 1911}年有價證券櫃檯買賣市場開（休）市日期表`,
    `TPEx wrong title/schema ${year}`
  )
  const rows = [...tables[1].querySelectorAll('tr')]
  requireThat(
    JSON.stringify([...rows[0].cells].map((c) => compact(c.textContent))) ===
      JSON.stringify(['紀念節日名稱', '日期', '星期', '說明']),
    'TPEx headers drift'
  )
  const pending = new Map()
  const result = []
  let stockRows = 0
  for (let index = 1; index < rows.length; index += 1) {
    const cells = []
    let column = 0
    for (const cell of rows[index].cells) {
      while (pending.has(column)) {
        cells[column] = pending.get(column).text
        column += 1
      }
      requireThat(cell.colSpan === 1 && cell.rowSpan >= 1 && cell.rowSpan < 10, 'TPEx span drift')
      const text = compact(cell.textContent)
      cells[column] = text
      if (cell.rowSpan > 1) pending.set(column, { text, remaining: cell.rowSpan })
      column += 1
    }
    while (pending.has(column)) {
      cells[column] = pending.get(column).text
      column += 1
    }
    for (const [col, span] of pending) {
      span.remaining -= 1
      if (!span.remaining) pending.delete(col)
    }
    requireThat(
      cells.length === 4 && cells.every((c) => typeof c === 'string'),
      `TPEx width drift ${year}:${index}`
    )
    const [name, dates, weekdays, note] = cells
    const matches = [...dates.matchAll(/(?:(\d+)年)?(\d+)月(\d+)日/gu)]
    requireThat(
      matches.length > 0 && dates.replace(/(?:(\d+)年)?(\d+)月(\d+)日/gu, '') === '',
      `TPEx date grammar ${year}:${index}`
    )
    requireThat(matches.length === weekdays.length, 'TPEx weekday count drift')
    const keys = matches.map((m, i) => {
      const key = m[1]
        ? (() => {
            const resolved = rocYmdToIso(Number(m[1]), m[2], m[3])
            requireThat(Boolean(resolved), `invalid official date ${m[1]}-${m[2]}-${m[3]}`)
            return /** @type {string} */ (resolved)
          })()
        : iso(year, m[2], m[3])
      requireThat('日一二三四五六'[weekday(key)] === weekdays[i], `TPEx weekday mismatch ${key}`)
      // Annual2021 includes next year's Jan1. Validate it but never widen coverage.
      requireThat(
        Number(key.slice(0, 4)) === year ||
          ([`${year + 1}-01-01`, `${year - 1}-12-31`].includes(key) && name.includes('開國紀念日')),
        `TPEx unexpected cross-year date ${year} ${key} ${name}`
      )
      return key
    })
    if (/國際債券交易系統|債券等殖成交系統|債券處所議價/.test(name)) continue
    let status
    if (/股票交易系統.*最後交易日/.test(name)) {
      stockRows += 1
      status = 'open'
      requireThat(/市場無交易，僅辦理給付結算。/.test(note), 'TPEx stock settlement note drift')
      const settlement = note.split('市場無交易')[0]
      const settlementMatches = [...settlement.matchAll(/(\d+)月(\d+)日/gu)]
      requireThat(
        settlementMatches.length === 2 &&
          settlement.replace(/\d+月\d+日/gu, '').replace(/[及、]/gu, '') === '',
        'TPEx settlement date grammar drift'
      )
      for (const m of settlementMatches)
        result.push({ date: iso(year, m[1], m[2]), status: 'settlement-only', row: index })
    } else if (/開始交易日$/.test(name)) status = 'open'
    else if (
      (CLOSED_NAMES.test(name) || keys.every((key) => isPrefixedNextNewYear(name, key, year))) &&
      /放假|補假/.test(note)
    )
      status = 'closed'
    else throw new Error(`TPEx unknown row ${year}:${index} ${name}`)
    for (const key of keys.filter((key) => key.startsWith(`${year}-`)))
      result.push({ date: key, status, row: index })
  }
  requireThat(stockRows === 1 && pending.size === 0, 'TPEx missing stock row/unfinished span')
  return result
}
export function parseAnnualSource(exchange, body, year) {
  if (exchange === 'twse') return twseRows(body, year)
  if (exchange === 'tpex-html') return tpexRows(body, year)
  throw new Error('unsupported annual source')
}
export function loadCalendarEvidence(root = process.cwd()) {
  const dir = join(root, 'config/market-calendar/raw')
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.meta.json'))
    .sort()
  const years = [...new Set(files.map((name) => Number(name.match(/-(\d{4})\.meta/)[1])))].sort()
  requireThat(years[0] === 2021 && years.every((y, i) => y === 2021 + i), 'calendar year gap')
  const records = []
  const sources = []
  for (const year of years) {
    const markets = []
    for (const exchange of ['twse', 'tpex-html']) {
      const id = `${exchange}-${year}`
      const body = readFileSync(join(dir, `${id}.body`))
      const meta = JSON.parse(readFileSync(join(dir, `${id}.meta.json`), 'utf8'))
      const expectedUrl =
        exchange === 'twse'
          ? `https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=${year}0101`
          : `https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_${year - 1911}.htm`
      requireThat(
        meta.exchange === exchange &&
          meta.year === year &&
          meta.url === expectedUrl &&
          meta.status === 200 &&
          Array.isArray(meta.headers) &&
          meta.headers.length > 0 &&
          Number.isFinite(Date.parse(meta.acquiredAt)),
        `invalid source receipt ${id}`
      )
      requireThat(
        createHash('sha256').update(body).digest('hex') === meta.sha256,
        `raw SHA mismatch ${id}`
      )
      const rows = parseAnnualSource(exchange, body.toString('utf8'), year).sort((a, b) =>
        a.date.localeCompare(b.date)
      )
      requireThat(
        new Set(rows.map((r) => r.date)).size === rows.length,
        `duplicate annual date ${id}`
      )
      markets.push(rows)
      sources.push({ id, url: meta.url, sha256: meta.sha256, acquiredAt: meta.acquiredAt })
    }
    requireThat(
      JSON.stringify(markets[0].map(({ date, status }) => [date, status])) ===
        JSON.stringify(markets[1].map(({ date, status }) => [date, status])),
      `TWSE/TPEx stock schedule disagreement ${year}`
    )
    for (let i = 0; i < markets[0].length; i += 1)
      records.push({
        date: markets[0][i].date,
        status: markets[0][i].status,
        refs: [
          `twse-${year}#row=${markets[0][i].row}`,
          `tpex-html-${year}#row=${markets[1][i].row}`,
        ],
      })
  }
  const compatibility = JSON.parse(
    readFileSync(join(root, 'config/market-calendar/2026-compatibility.json'), 'utf8')
  )
  const weekdayProjection = records
    .filter(
      (r) => r.date.startsWith('2026-') && r.status !== 'open' && ![0, 6].includes(weekday(r.date))
    )
    .map((r) => r.date)
  requireThat(
    JSON.stringify(weekdayProjection) === JSON.stringify(compatibility.nonTradingWeekdays),
    '2026 official/base conflict: STOP and resolve authorization; do not generate'
  )
  return { years, records, sources }
}
export async function renderEvidenceRegion(root = process.cwd()) {
  const { years, records, sources } = loadCalendarEvidence(root)
  const source = `export const MARKET_CALENDAR_YEARS = ${JSON.stringify(years)}\nexport const MARKET_CALENDAR_RECORDS = ${JSON.stringify(records)}\nexport const MARKET_CALENDAR_SOURCES = ${JSON.stringify(sources)}\n`
  return (
    BEGIN +
    (await format(source, { parser: 'babel', semi: false, singleQuote: true, printWidth: 100 })) +
    END
  )
}
