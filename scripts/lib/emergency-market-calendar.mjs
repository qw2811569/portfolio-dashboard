// @ts-check
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'espree'
import { JSDOM } from 'jsdom'
import { validDate } from './market-calendar-source.mjs'
import { buildMarketCalendar } from '../../src/lib/twse-holidays.js'

const SOURCES = {
  TWSE: { domain: 'twse.com.tw', class: 'twse-press-notice' },
  TPEx: { domain: 'tpex.org.tw', class: 'tpex-press-notice' },
}

function requireEvidence(ok, code, context) {
  if (!ok) throw Object.assign(new Error(`${code}: ${context}`), { code })
}

function readEvidence(root, row, ref) {
  const match = /^emergency\/([a-z-]+)-(\d{8})-(detail|pdf)\.body#([a-z0-9.=]+)$/i.exec(ref)
  requireEvidence(match, 'EMERGENCY_REF', ref)
  const [, noticeClass, date, part, locator] = match
  requireEvidence(date === row.date.replaceAll('-', ''), 'EMERGENCY_REF_DATE', ref)
  const file = join(root, 'config/market-calendar', ref.split('#')[0])
  let body, metaBytes
  try {
    body = readFileSync(file)
    metaBytes = readFileSync(file.replace(/\.body$/, '.meta.json'))
  } catch (error) {
    requireEvidence(false, 'EMERGENCY_MISSING', `${ref}: ${error.code}`)
  }
  let meta
  try {
    meta = JSON.parse(metaBytes)
  } catch {
    requireEvidence(false, 'EMERGENCY_META', ref)
  }
  requireEvidence(meta?.market === row.market, 'EMERGENCY_CROSS_MARKET', ref)
  const source = SOURCES[row.market]
  requireEvidence(
    meta.class === source.class && noticeClass === source.class,
    'EMERGENCY_CLASS',
    ref
  )
  const sha256 = createHash('sha256').update(body).digest('hex')
  requireEvidence(meta.sha256 === sha256 && meta.bytes === body.length, 'EMERGENCY_SHA', ref)
  const url = URL.canParse(meta.url) ? new URL(meta.url) : null
  requireEvidence(
    url &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      (url.hostname === source.domain || url.hostname.endsWith(`.${source.domain}`)),
    'EMERGENCY_HOST',
    ref
  )
  const { acceptance } = meta
  const kind = acceptance?.kind
  const methodOK =
    row.market === 'TPEx'
      ? meta.method === 'POST' && /^id=\d+$/.test(meta.requestBody)
      : meta.method === 'GET' && meta.requestBody === null
  const receiptOK =
    methodOK &&
    meta.status === 200 &&
    Array.isArray(meta.headers) &&
    meta.headers.every(
      (pair) => Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === 'string')
    ) &&
    meta.headers.some(([name, value]) => name.toLowerCase() === 'content-type' && value.trim()) &&
    typeof meta.acquiredAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(meta.acquiredAt) &&
    Number.isFinite(Date.parse(meta.acquiredAt))
  const ownerOK =
    meta.acquiredAt === null &&
    acceptance?.sha256 === sha256 &&
    validDate(acceptance.date) &&
    [acceptance.quote, acceptance.reason].every((s) => typeof s === 'string' && s.trim())
  requireEvidence(
    (kind === 'receipt' && receiptOK) || (kind === 'owner' && ownerOK),
    'EMERGENCY_ACCEPTANCE',
    ref
  )
  return { body, url, locator, part }
}

function jsonNotice(body, context) {
  try {
    return JSON.parse(body)
  } catch {
    requireEvidence(false, 'EMERGENCY_JSON', context)
  }
}

const compact = (text) => text.normalize('NFKC').replace(/\s+/g, '')
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// The typhoon name is not part of what a notice must prove (contract §2: market,
// date, full-day closure, each market on its own evidence). The name slot only
// has to be bounded so that a clause cannot be absorbed into it:
// - a 2-3 Han run with no condition, negation, hedge or retraction character;
// - TPEx: delimited by 「」, optionally followed by its uppercase Latin name,
//   whose parts may be joined by single hyphens (KONG-REY).
// The name is never compared across markets: a TWSE-only or TPEx-only row is
// judged on its own notice, and two notices naming different typhoons do not
// contradict a closure.
const NAME_STOP = '若如倘假設只要萬一旦凡除僅縱即使不未無非否勿免撤消銷取恢復照常可能將擬預或停延'
const HAN_NAME = `((?:(?![${NAME_STOP}])\\p{Script=Han}){2,3})`
const LATIN_NAME = '(?:\\((?=[A-Z-]{2,20}\\))[A-Z]{2,}(?:-[A-Z]{2,})*\\))?'
const TWSE_DETAIL_FIELDS = ['html', 'lang', 'pdf', 'text']
// Top-level keys and trailing tables of the archived newsDetail format. Any
// other key or table could carry a correction, so it fails closed.
const TWSE_DETAIL_KEYS = ['date', 'head text', 'stat', 'tables']
const TWSE_AUX_TABLES = { 圖片: ['path', 'notes'], 標籤: ['tags'] }
const WEEKDAYS = '日一二三四五六'
const dec = (key) => key.split('-').map(Number)
const rocDate = ([y, m, d]) => `${y - 1911}年${m}月${d}日`
const previousDate = (date) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)

async function checkTwse(date, evidence) {
  const detail = evidence.find((entry) => entry.part === 'detail')
  const pdf = evidence.find((entry) => entry.part === 'pdf')
  requireEvidence(
    evidence.length === 2 && detail?.locator === 'tables.0' && /^page=[1-9]\d*$/.test(pdf?.locator),
    'EMERGENCY_PARTS',
    date
  )
  const json = jsonNotice(detail.body, date)
  const title = `臺灣證券交易所集中交易市場${rocDate(dec(date))}休市一天`
  const publicationDay = [date, previousDate(date)].find(
    (day) => String(json?.date).slice(0, 8) === day.replaceAll('-', '')
  )
  // Read detail fields by name, and support only the archived format
  // (text,html,pdf,lang once each). Unknown formats are not read as affirmative.
  const table = json?.tables?.[0]
  const fields = table?.fields
  const formatOK =
    Array.isArray(fields) &&
    Array.isArray(table.data) &&
    fields.length === TWSE_DETAIL_FIELDS.length &&
    table.data.length === fields.length &&
    [...fields].sort().join() === TWSE_DETAIL_FIELDS.join()
  const field = (name) => (formatOK ? table.data[fields.indexOf(name)] : undefined)
  const link = field('pdf')
  requireEvidence(
    formatOK &&
      json?.stat === 'ok' &&
      publicationDay &&
      /^\d{12}$/.test(json.date) &&
      compact(String(json.tables?.[0]?.title)) === title &&
      detail.url.pathname === '/rwd/zh/news/newsDetail' &&
      detail.url.searchParams.has('id') &&
      detail.url.searchParams.get('response') === 'json' &&
      typeof link === 'string' &&
      /^\/news\/news\/tsecnews\/[\w-]+\.pdf$/.test(link) &&
      pdf.url.origin === detail.url.origin &&
      pdf.url.pathname === `/staticFiles${link}` &&
      !pdf.url.search,
    'EMERGENCY_TWSE_DETAIL',
    date
  )
  // Every part of the detail must match the archived format: tables[0] has
  // only title/fields/data, `lang` is a hex id, `head text` is "N", and the
  // other tables are the archived empty image/tag tables. Anything else (an
  // extra key, an extra table, a filled trailing table, free text in head text
  // or lang) may be a correction that the PDF cannot override.
  const auxOK =
    Object.keys(json).sort().join() === TWSE_DETAIL_KEYS.join() &&
    json['head text'] === 'N' &&
    Object.keys(table).sort().join() === 'data,fields,title' &&
    typeof field('lang') === 'string' &&
    /^[a-f0-9]*$/i.test(field('lang')) &&
    json.tables
      .slice(1)
      .every(
        (t) =>
          t &&
          Object.keys(t).sort().join() === 'data,fields,title' &&
          Object.hasOwn(TWSE_AUX_TABLES, t.title) &&
          Array.isArray(t.fields) &&
          t.fields.join() === TWSE_AUX_TABLES[t.title].join() &&
          Array.isArray(t.data) &&
          t.data.length === 0
      )
  requireEvidence(auxOK, 'EMERGENCY_BODY', `TWSE ${date} detail prose`)
  const prose = ['text', 'html'].map((name) => {
    const value = field(name)
    requireEvidence(typeof value === 'string', 'EMERGENCY_BODY', `TWSE ${date} detail prose`)
    if (name === 'text') return compact(value)
    const fragment = JSDOM.fragment(value)
    for (const node of fragment.querySelectorAll('script, style, template, [hidden]')) node.remove()
    return compact(fragment.textContent)
  })

  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(pdf.body),
    isEvalSupported: false,
    stopAtErrors: true,
  })
  const pageNumber = Number(pdf.locator.slice(5))
  const pages = []
  try {
    const doc = await task.promise
    requireEvidence(pageNumber <= doc.numPages, 'EMERGENCY_TWSE_PDF', date)
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n)
      const raw = (await page.getTextContent()).items.map((item) => item.str ?? '').join('')
      // Drop only the running page header ("頁 N") before reading the prose.
      pages.push(compact(raw).replace(new RegExp(`^頁${n}`), ''))
    }
  } catch (error) {
    if (String(error?.code).startsWith('EMERGENCY_')) throw error
    requireEvidence(false, 'EMERGENCY_TWSE_PDF', date)
  } finally {
    await task.destroy()
  }
  // Recognize this affirmative notice format only: the whole located page must
  // be the notice, and every other page must be blank, so conditions,
  // retractions or contradictions anywhere in the PDF fail closed.
  const fullDayClosure = new RegExp(
    `^中華民國${rocDate(dec(publicationDay))}交易部${escapeRegExp(title)}` +
      `臺灣證券交易所表示,由於${HAN_NAME}颱風來襲,臺北市政府宣布全體公教機關停止上班,` +
      `${rocDate(dec(date))}集中交易市場全日休市,當日應屆交割款券順延辦理。$`,
    'u'
  )
  const pageText = pages[pageNumber - 1]
  const match = fullDayClosure.exec(pageText)
  requireEvidence(
    match && pages.every((text, i) => i === pageNumber - 1 || text === ''),
    'EMERGENCY_BODY',
    `TWSE ${date}`
  )
  // The detail's own text and html are a second authority. Each must be blank
  // or restate the affirmative notice exactly (the whole located page, or it
  // without the running header, or without the header and title). Any other
  // prose (a correction, a retraction, or text and html that disagree with the
  // PDF) is not reconciled and fails closed.
  const header = `中華民國${rocDate(dec(publicationDay))}交易部`
  const restatements = new Set([
    '',
    pageText,
    pageText.slice(header.length),
    pageText.slice(header.length + title.length),
  ])
  requireEvidence(
    prose.every((text) => restatements.has(text)),
    'EMERGENCY_BODY',
    `TWSE ${date} detail prose`
  )
}

function checkTpex(date, evidence) {
  const [detail] = evidence
  requireEvidence(
    evidence.length === 1 && detail.part === 'detail' && detail.locator === 'data.content',
    'EMERGENCY_PARTS',
    date
  )
  const json = jsonNotice(detail.body, date)
  const { data } = json ?? {}
  requireEvidence(
    json?.stat === 'ok' &&
      detail.url.pathname === '/www/zh-tw/news/detail' &&
      !detail.url.search &&
      [date, previousDate(date)].some((d) => data?.date === rocDate(dec(d))),
    'EMERGENCY_TPEX_DETAIL',
    date
  )
  const [, month, day] = dec(date)
  // Only the archived keys may be present, filePath must be empty, and the title
  // must be the archived closure title for this month/day: an extra key, an
  // attached file or a title carrying a correction may say something the prose
  // check cannot see.
  const title = `因颱風過境,台北市政府宣布${month}月${day}日全日停止上班,櫃檯買賣有價證券市場及衍生性金融商品市場休市一日`
  requireEvidence(
    Object.keys(json).sort().join() === 'data,stat' &&
      Object.keys(data).sort().join() === 'content,date,filePath,title' &&
      data.filePath === '' &&
      typeof data.title === 'string' &&
      compact(data.title) === title &&
      typeof data.content === 'string' &&
      data.content.trim(),
    'EMERGENCY_BODY',
    `TPEx ${date}`
  )
  const fragment = JSDOM.fragment(data.content)
  for (const node of fragment.querySelectorAll('script, style, template, [hidden]')) node.remove()
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]
  // The title is pinned above; the prose below is the affirmative evidence. The nearby ROC publication
  // date above supplies the year for the month/day stated in the prose.
  // Recognize this affirmative notice format only. Do not accept arbitrary
  // words between the instruments and the predicate (negation/conditions).
  const fullDayClosure = new RegExp(
    `^因「${HAN_NAME}${LATIN_NAME}」颱風過境,台北市政府宣布${month}月${day}日\\(週${weekday}\\)全日停止上班,` +
      '當日櫃檯買賣股票\\(含興櫃股票\\)、認購\\(售\\)權證、ETF、ETN、TDR、開放式基金受益憑證、' +
      '黃金現貨、債券、衍生性金融商品等停止交易一日,當日應屆給付結算款券順延辦理。$',
    'u'
  )
  requireEvidence(
    fullDayClosure.test(compact(fragment.textContent)),
    'EMERGENCY_BODY',
    `TPEx ${date}`
  )
}

export async function checkEmergencyEvidence({ root, records, closures }) {
  const annual = buildMarketCalendar({ records, closures: [] })
  const seen = new Set()
  for (const row of closures) {
    requireEvidence(Object.hasOwn(SOURCES, row.market), 'EMERGENCY_MARKET', row.market)
    const weekday = new Date(`${row.date}T00:00:00Z`).getUTCDay()
    requireEvidence(
      weekday >= 1 &&
        weekday <= 5 &&
        annual.classifyMarketDate(row.date).status === 'scheduled-open',
      'EMERGENCY_DATE',
      row.date
    )
    const key = `${row.date} ${row.market}`
    requireEvidence(!seen.has(key), 'EMERGENCY_DUPLICATE', key)
    seen.add(key)
    requireEvidence(
      Array.isArray(row.refs) &&
        row.refs.length > 0 &&
        row.refs.every((ref) => typeof ref === 'string'),
      'EMERGENCY_REF',
      key
    )
  }
  // Each market stands on its own notice (contract §2); no cross-market check.
  for (const row of closures) {
    const evidence = row.refs.map((ref) => readEvidence(root, row, ref))
    if (row.market === 'TWSE') await checkTwse(row.date, evidence)
    else checkTpex(row.date, evidence)
  }
}

const SCOPES = ['src', 'api', 'scripts', 'agent-bridge-standalone', 'deploy']
const DATE_LIST_EXCEPTIONS = {
  'src/lib/backtestRuntime.js': { BACKTEST_DATES: 'fixed backtest sample dates' },
  'scripts/hpi-golden-oracle.mjs': { ECONOMIC_DATES: 'independent HPI golden sample dates' },
}

function visit(node, parent, callback) {
  if (!node || typeof node.type !== 'string') return
  callback(node, parent)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) visit(child, node, callback)
    else visit(value, node, callback)
  }
}

export function checkPrivateDateLists(root) {
  function scan(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (/^\.|^(?:node_modules|tests?|__tests__)$/.test(entry.name)) continue
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) scan(path)
      else if (entry.isFile() && /(?<!\.(?:test|spec))\.[cm]?jsx?$/.test(entry.name)) {
        const ast = parse(readFileSync(join(root, path), 'utf8'), {
          ecmaVersion: 'latest',
          sourceType: entry.name.endsWith('.cjs') ? 'commonjs' : 'module',
          ecmaFeatures: { jsx: true },
          loc: true,
        })
        const parents = new WeakMap()
        visit(ast, null, (node, parent) => {
          parents.set(node, parent)
          if (
            node.type !== 'ArrayExpression' ||
            node.elements.filter(
              (el) => el?.type === 'Literal' && /^\d{4}-\d{2}-\d{2}$/.test(el.value)
            ).length < 5
          )
            return
          const declaration =
            parent?.type === 'CallExpression' &&
            parent.callee.object?.name === 'Object' &&
            parent.callee.property?.name === 'freeze'
              ? parents.get(parent)
              : parent
          const name = declaration?.type === 'VariableDeclarator' && declaration.id.name
          requireEvidence(
            Object.hasOwn(DATE_LIST_EXCEPTIONS[path] ?? {}, name),
            'PRIVATE_DATE_LIST',
            `${path}:${node.loc.start.line}`
          )
        })
      }
    }
  }
  for (const dir of SCOPES) scan(dir)
}
