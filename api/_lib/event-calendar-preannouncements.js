// @ts-check
/**
 * Read-only adapter from the 07:30 `corporate-action-preannouncements` archive
 * (`twse/TWTC9U`, `twse/TWTB7U`, `tpex/pvChgAnn`, `tpex/decap`) to event-calendar
 * records. NOTE: this archive intentionally covers splits, par-value changes and
 * TPEx capital reductions — it does NOT contain TWSE/TPEx ex-dividend schedules.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { parsePreannouncementCapture } from './corporate-action-preannouncement-projection.js'
import {
  PREANNOUNCEMENT_PREFIX,
  PREANNOUNCEMENT_TABLES,
} from './corporate-action-preannouncements-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { OFFICIAL_SECURITY_NAMES } from '../../src/lib/securityNames.js'
import { formatTaipeiDate, normalizeTradingDayKey } from '../../src/lib/datetime.js'

const ARCHIVE_LOOKBACK_DAYS = 7
const SOURCE_LINKS = Object.freeze({
  TWTC9U: 'https://www.twse.com.tw/zh/announcement/etf-split.html',
  TWTB7U: 'https://www.twse.com.tw/zh/announcement/par-value.html',
  pvChgAnn: 'https://www.tpex.org.tw/zh-tw/announce/market/pv-chg.html',
  decap: 'https://www.tpex.org.tw/zh-tw/announce/market/decap.html',
})

function addIsoDays(dateKey, offsetDays) {
  const [y, m, d] = dateKey.split('-').map((part) => Number.parseInt(part, 10))
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`
}

function resolveName(code, rawName = '') {
  const cleaned = String(rawName || '').trim()
  if (cleaned) return `${cleaned}(${code})`
  const official = OFFICIAL_SECURITY_NAMES.get(code)
  return official ? `${official}(${code})` : code
}

function readRowField(row, fields, name) {
  const idx = Array.isArray(fields) ? fields.indexOf(name) : -1
  if (idx < 0 || !Array.isArray(row)) return ''
  return String(row[idx] ?? '').trim()
}

function extractRawFields(body) {
  try {
    const payload = JSON.parse(String(body || ''))
    if (Array.isArray(payload?.fields)) return payload.fields.map((f) => String(f).trim())
    if (Array.isArray(payload?.tables?.[0]?.fields)) {
      return payload.tables[0].fields.map((f) => String(f).trim())
    }
    return []
  } catch {
    return []
  }
}

/**
 * Convert one committed preannouncement capture body into calendar events within `[startKey, endKey]`.
 * @param {'twse' | 'tpex'} market
 * @param {'TWTC9U' | 'TWTB7U' | 'pvChgAnn' | 'decap'} table
 * @param {string} body
 * @param {{ startKey: string, endKey: string, stockCodes?: string[], capturedDate?: string }} options
 */
export function buildPreannouncementCalendarEventsFromBody(
  market,
  table,
  body,
  { startKey, endKey, stockCodes = [], capturedDate = '' }
) {
  const parsedRows = parsePreannouncementCapture(table, body)
  if (!parsedRows) return null
  const fields = extractRawFields(body)
  const filterSet =
    Array.isArray(stockCodes) && stockCodes.length > 0
      ? new Set(
          stockCodes
            .map((c) =>
              String(c || '')
                .trim()
                .toUpperCase()
            )
            .filter(Boolean)
        )
      : null
  const events = []

  for (const item of parsedRows) {
    const date = normalizeTradingDayKey(item?.effectiveDate)
    if (!date || date < startKey || date > endKey) continue
    const code = String(item?.code || '')
      .trim()
      .toUpperCase()
    if (!code) continue
    if (filterSet && !filterSet.has(code)) continue

    const rawRow = item?.row
    const name =
      table === 'pvChgAnn'
        ? readRowField(rawRow, fields, '證券名稱')
        : readRowField(rawRow, fields, '名稱')
    const label = resolveName(code, name)
    const haltPart = item?.haltDate ? `停止買賣 ${item.haltDate}` : ''
    const link = SOURCE_LINKS[table]

    if (table === 'decap') {
      const reason = readRowField(rawRow, fields, '減資原因')
      const refund = readRowField(rawRow, fields, '每股退還股款(元)')
      const ratio = item?.capitalReductionRatio || readRowField(rawRow, fields, '減資換股率')
      const detailParts = [
        reason ? `減資原因 ${reason}` : null,
        ratio ? `減資換股率 ${ratio}` : null,
        refund ? `每股退還股款 ${refund} 元` : null,
        haltPart || null,
        capturedDate ? `預告快照 ${capturedDate}` : null,
      ].filter(Boolean)
      events.push({
        id: `preann-decap-${code}-${date}`,
        date,
        eventDate: date,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'capital-reduction',
        recordType: 'event',
        source: 'preannouncements',
        canonicalSource: `tpex:${table}`,
        title: `${label} 減資恢復買賣`,
        detail: detailParts.join(' · ') || 'TPEx 減資恢復買賣預告',
        stocks: [code],
        status: 'pending',
        pred: 'neutral',
        predReason: '櫃買中心減資恢復買賣預告',
        catalystType: 'corporate',
        impact: 'high',
        link,
        marketSegment: 'calendar',
        needsThesisReview: true,
        reasonForCapitalReduction: reason || null,
        marketContext: false,
      })
      continue
    }

    if (table === 'TWTC9U') {
      const splitKind = readRowField(rawRow, fields, '分割(反分割)') || '分割'
      const ratio = item?.ratio || readRowField(rawRow, fields, '分割(反分割)比率')
      const detailParts = [
        `${splitKind}比率 ${ratio || '待確認'}`,
        haltPart || null,
        capturedDate ? `預告快照 ${capturedDate}` : null,
      ].filter(Boolean)
      events.push({
        id: `preann-split-${code}-${date}`,
        date,
        eventDate: date,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'etf-split',
        recordType: 'event',
        source: 'preannouncements',
        canonicalSource: `twse:${table}`,
        title: `${label} ETF ${splitKind}恢復買賣`,
        detail: detailParts.join(' · '),
        stocks: [code],
        status: 'pending',
        pred: 'neutral',
        predReason: '證交所 ETF 分割／反分割預告',
        catalystType: 'corporate',
        impact: 'high',
        link,
        marketSegment: 'calendar',
        needsThesisReview: true,
        marketContext: false,
      })
      continue
    }

    // TWTB7U / pvChgAnn: par-value change
    const exchangeRatio = item?.exchangeRatio || ''
    const oldPar = item?.oldPar || ''
    const newPar = item?.newPar || ''
    const detailParts = [
      oldPar && newPar ? `面額 ${oldPar} → ${newPar}` : null,
      exchangeRatio ? `換股率 ${exchangeRatio}` : null,
      haltPart || null,
      capturedDate ? `預告快照 ${capturedDate}` : null,
    ].filter(Boolean)
    events.push({
      id: `preann-par-${market}-${code}-${date}`,
      date,
      eventDate: date,
      type: 'dividend',
      eventType: 'ex-dividend',
      eventSubType: 'par-value-change',
      recordType: 'event',
      source: 'preannouncements',
      canonicalSource: `${market}:${table}`,
      title: `${label} 變更面額恢復買賣`,
      detail: detailParts.join(' · ') || '官方變更股票面額恢復買賣預告',
      stocks: [code],
      status: 'pending',
      pred: 'neutral',
      predReason: `${market === 'twse' ? '證交所' : '櫃買中心'}變更股票面額預告`,
      catalystType: 'corporate',
      impact: 'high',
      link,
      marketSegment: 'calendar',
      needsThesisReview: true,
      marketContext: false,
    })
  }

  return events
}

async function readLatestCaptureFromLocalDir(archiveRoot, market, table, todayKey) {
  for (let offset = 0; offset < ARCHIVE_LOOKBACK_DAYS; offset += 1) {
    const capturedDate = addIsoDays(todayKey, -offset)
    const dir = path.join(archiveRoot, PREANNOUNCEMENT_PREFIX, market, table, capturedDate)
    const indexPath = path.join(dir, 'index.json')
    let indexRaw
    try {
      indexRaw = await fs.readFile(indexPath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue
      return { status: 'failed', reason: 'read_failed', capturedDate, body: null }
    }
    try {
      const index = JSON.parse(indexRaw)
      const entries = Array.isArray(index?.entries) ? index.entries : []
      if (entries.length === 0) continue
      const lastEntry = entries[entries.length - 1]
      const sha = String(lastEntry?.contentSha256 || '').trim()
      if (!/^[0-9a-f]{64}$/u.test(sha)) {
        return { status: 'failed', reason: 'invalid_index', capturedDate, body: null }
      }
      const captureRaw = await fs.readFile(path.join(dir, `${sha}.json`), 'utf8')
      const capture = JSON.parse(captureRaw)
      if (typeof capture?.body !== 'string' || capture.body.length === 0) {
        return { status: 'failed', reason: 'invalid_capture', capturedDate, body: null }
      }
      return { status: 'ok', capturedDate, body: capture.body }
    } catch {
      return { status: 'failed', reason: 'invalid_capture', capturedDate, body: null }
    }
  }
  return { status: 'absent', capturedDate: '', body: null }
}

/**
 * Load preannouncement calendar events from the local 07:30 archive (read-only).
 * Returns `{ events, status: 'ok' | 'empty' | 'failed', count, reason? }`.
 *
 * @param {{
 *   today?: Date | string,
 *   rangeDays?: number,
 *   stockCodes?: string[],
 *   dataDir?: string,
 * }} [options]
 */
export async function loadPreannouncementCalendarEvents({
  today = new Date(),
  rangeDays = 30,
  stockCodes = [],
  dataDir = '',
} = {}) {
  const todayKey =
    normalizeTradingDayKey(today) ||
    formatTaipeiDate(today instanceof Date ? today : new Date(today))
  if (!todayKey) {
    return { events: [], status: 'failed', count: 0, reason: 'invalid_date' }
  }
  const endKey = addIsoDays(todayKey, Math.max(0, Math.trunc(rangeDays)))
  const baseDataDir = String(dataDir || '').trim() || resolveStorageLocalDataDir()
  const archiveRoot = path.join(baseDataDir, 'corporate-actions')

  const events = []
  let foundValidTable = 0
  let failedTables = 0
  let lastReason = ''

  for (const [market, tables] of Object.entries(PREANNOUNCEMENT_TABLES)) {
    for (const table of tables) {
      const read = await readLatestCaptureFromLocalDir(archiveRoot, market, table, todayKey)
      if (read.status === 'absent') continue
      if (read.status === 'failed' || !read.body) {
        failedTables += 1
        lastReason = read.reason || 'read_failed'
        continue
      }
      const tableEvents = buildPreannouncementCalendarEventsFromBody(market, table, read.body, {
        startKey: todayKey,
        endKey,
        stockCodes,
        capturedDate: read.capturedDate,
      })
      if (tableEvents === null) {
        failedTables += 1
        lastReason = 'invalid_capture'
        continue
      }
      foundValidTable += 1
      events.push(...tableEvents)
    }
  }

  if (foundValidTable === 0 && failedTables > 0) {
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: lastReason || 'read_failed',
    }
  }
  if (events.length > 0) {
    return {
      events,
      status: 'ok',
      count: events.length,
      ...(failedTables > 0 ? { reason: `partial_failed:${failedTables}` } : {}),
    }
  }
  if (failedTables > 0) {
    return {
      events: [],
      status: 'failed',
      count: 0,
      reason: lastReason || 'partial_failed',
    }
  }
  return { events: [], status: 'empty', count: 0 }
}
