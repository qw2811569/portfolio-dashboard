import { createHash } from 'node:crypto'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { rocYmdToIso } from '../../src/lib/rocDate.js'

export const B1_SCHEMA = 'valuation-official-b1-v1'
export const B1_ROUTES = {
  TWSE: {
    identity: '/v1/opendata/t187ap03_L',
    latest: '/v1/exchangeReport/BWIBBU_ALL',
    history: '/exchangeReport/BWIBBU_d',
  },
  TPEx: {
    identity: '/openapi/v1/mopsfin_t187ap03_O',
    latest: '/openapi/v1/tpex_mainboard_peratio_analysis',
    history: '/www/zh-tw/afterTrading/peQryDate',
  },
}
export const rawHash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const securityCode = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9]+$/.test(value.trim())
    ? value.trim().toUpperCase()
    : null

export function officialDate(value) {
  if (typeof value !== 'string') return null
  let text = value.trim()
  if (/^\d{8}$/.test(text)) text = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`
  // Seven-digit ROC (1150909): TWSE OpenAPI 出表日期／Date, as sealed in the real catalog.
  else if (/^\d{7}$/.test(text)) text = `${text.slice(0, 3)}-${text.slice(3, 5)}-${text.slice(5)}`
  const match = text.match(/^(\d{3,4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (!match) return null
  if (match[1].length === 3) {
    return rocYmdToIso(Number(match[1]), match[2], match[3])
  }
  const year = Number(match[1])
  const iso = `${year}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
  const parsed = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null
}
export function requireDate(value) {
  if (officialDate(value) !== value) throw new Error('invalid-iso-date')
  return value
}
export function humanDate(date) {
  requireDate(date)
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`)
  )
  return `${date}(${day})`
}
export function dayKeys(start, end) {
  requireDate(start)
  requireDate(end)
  if (start > end) throw new Error('invalid-range')
  const dates = []
  const cursor = new Date(`${start}T00:00:00Z`)
  while (cursor.toISOString().slice(0, 10) <= end) {
    dates.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

// No parser-null marker can become an official '-'. Keep the original token.
export function multipleToken(token) {
  if (token === '-') return { token, value: '-', validity: 'official-dash' }
  if (typeof token !== 'string' && typeof token !== 'number')
    return { token: token ?? null, value: null, validity: 'unknown-token' }
  const text = String(token).trim()
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
    return { token, value: null, validity: text ? 'malformed-token' : 'blank-token' }
  const value = toNullableNumber(text.replaceAll(',', ''))
  if (value == null) return { token, value: null, validity: 'nonfinite-token' }
  return {
    token,
    value,
    validity: value > 0 ? 'valid' : value === 0 ? 'official-zero' : 'official-nonpositive',
  }
}
const knownToken = (value) =>
  ['valid', 'official-dash', 'official-zero', 'official-nonpositive'].includes(value.validity)
const fail = (reason) => {
  throw new Error(reason)
}
function uniqueRows(rows) {
  const indexed = new Map()
  const duplicates = []
  for (const row of rows) {
    if (!row.code) fail('invalid-security-code')
    const previous = indexed.get(row.code)
    if (previous) {
      const conflict = JSON.stringify(previous) !== JSON.stringify(row)
      duplicates.push({ code: row.code, conflict })
      if (conflict) fail('conflicting-duplicate')
    } else indexed.set(row.code, row)
  }
  return { rows: [...indexed.values()], duplicates }
}
function exactDates(dates, requestedDate) {
  if (!dates.length || dates.some((date) => date !== requestedDate)) fail('payload-date-mismatch')
}
// The undated current catalog publishes on its own day: one consistent 出表日期
// no later than the query. The identity is known as of that date, not the query.
function catalogDate(dates, requestedDate) {
  const unique = [...new Set(dates)]
  if (unique.length !== 1 || !unique[0] || unique[0] > requestedDate) fail('payload-date-mismatch')
  return unique[0]
}
function valuationRow(code, pe, pb, period = null) {
  return { code: securityCode(code), PE: multipleToken(pe), PB: multipleToken(pb), period }
}
export function parseOfficialPayload(payload, request) {
  const { market, kind, date } = request
  if (!B1_ROUTES[market]?.[kind]) fail('unsupported-official-route')
  requireDate(date)
  if (kind === 'identity') {
    if (!Array.isArray(payload) || !payload.length) fail('identity-shape')
    const dates = []
    const rows = payload.map((row) => {
      const twse = market === 'TWSE'
      const asOf = officialDate(row[twse ? '出表日期' : 'Date'])
      dates.push(asOf)
      const rawIndustry = row[twse ? '產業別' : 'SecuritiesIndustryCode']
      const industryCode =
        typeof rawIndustry === 'string' && /^\d{2}$/.test(rawIndustry.trim())
          ? rawIndustry.trim()
          : null
      return {
        code: securityCode(row[twse ? '公司代號' : 'SecuritiesCompanyCode']),
        industryCode,
        rawIndustry: rawIndustry ?? null,
        listingDate: officialDate(row[twse ? '上市日期' : 'DateOfListing']),
      }
    })
    const asOf = catalogDate(dates, date)
    return {
      ...uniqueRows(rows),
      payloadDates: [asOf],
      completenessSource: 'transport-asserted',
      rawTotal: null,
    }
  }
  if (kind === 'latest') {
    if (!Array.isArray(payload) || !payload.length) fail('latest-shape')
    const dates = payload.map((row) => officialDate(row.Date))
    exactDates(dates, date)
    const rows = payload.map((row) =>
      market === 'TWSE'
        ? valuationRow(row.Code, row.PEratio, row.PBratio)
        : valuationRow(row.SecuritiesCompanyCode, row.PriceEarningRatio, row.PriceBookRatio)
    )
    return {
      ...uniqueRows(rows),
      payloadDates: [...new Set(dates)],
      completenessSource: 'transport-asserted',
      rawTotal: null,
    }
  }
  if (market === 'TWSE' && payload?.stat !== 'OK') fail('official-response-failed')
  const table = market === 'TWSE' ? payload : payload?.tables?.[0]
  if (market === 'TPEx' && (payload?.tables?.length !== 1 || payload.stat !== 'ok'))
    fail('history-shape')
  const dates = [officialDate(payload?.date)]
  if (market === 'TPEx' && table?.date != null) dates.push(officialDate(table.date))
  exactDates(dates, date)
  if (!Array.isArray(table?.fields) || !Array.isArray(table?.data) || !table.data.length)
    fail('history-shape')
  // BWIBBU_d echoes its own row count; a missing or different total is not a
  // complete day. TPEx has no proven count field yet: transport-asserted only.
  if (market === 'TWSE' && payload.total !== table.data.length) fail('acquisition-incomplete')
  const fields = table.fields
  if (!fields.every((field) => typeof field === 'string') || new Set(fields).size !== fields.length)
    fail('history-fields')
  const index = (name) => {
    const i = fields.indexOf(name)
    if (i < 0) fail('history-fields')
    return i
  }
  const codeIndex = index(market === 'TWSE' ? '證券代號' : '股票代號')
  const peIndex = index('本益比')
  const pbIndex = index('股價淨值比')
  const periodIndex = fields.indexOf('財報年/季')
  const rows = table.data.map((row) => {
    if (!Array.isArray(row) || row.length !== fields.length) fail('truncated-row')
    return valuationRow(
      row[codeIndex],
      row[peIndex],
      row[pbIndex],
      periodIndex >= 0 ? row[periodIndex] : null
    )
  })
  return {
    ...uniqueRows(rows),
    payloadDates: [...new Set(dates)],
    completenessSource: market === 'TWSE' ? 'raw-total' : 'transport-asserted',
    rawTotal: market === 'TWSE' ? payload.total : null,
  }
}

export function validateCalendar(calendar, market, start, end) {
  if (
    !calendar ||
    calendar.market !== market ||
    calendar.verified !== true ||
    !calendar.version ||
    !calendar.source ||
    !/^[a-f0-9]{64}$/.test(calendar.rawHash || '')
  )
    fail('calendar-unverified')
  if (typeof calendar.rawBytes !== 'string' || rawHash(calendar.rawBytes) !== calendar.rawHash)
    fail('calendar-hash-mismatch')
  const sealed = JSON.parse(calendar.rawBytes)
  for (const key of ['market', 'version', 'source', 'days']) {
    if (JSON.stringify(sealed[key]) !== JSON.stringify(calendar[key]))
      fail('calendar-scope-mismatch')
  }
  const dates = dayKeys(start, end)
  const days = new Map()
  for (const entry of calendar.days || []) {
    requireDate(entry.date)
    if (days.has(entry.date) || !['open', 'closed'].includes(entry.status))
      fail('calendar-conflict')
    days.set(entry.date, entry)
  }
  if (dates.some((date) => !days.has(date))) fail('calendar-incomplete')
  return dates.map((date) => days.get(date))
}
export function datum(value, asOf, source, verified) {
  return { value, asOf, source, verified, period: null, announcedAt: null }
}

// A current company catalog proves neither instrument kind nor historical identity.
// Ancillary evidence is a sealed adapter proof, with declared fields bound to
// its bytes. Its source qualification is supplied by the upstream proof owner.
export function sealedEvidence(evidence, fields) {
  if (
    !evidence ||
    evidence.verified !== true ||
    !evidence.source ||
    typeof evidence.rawBytes !== 'string' ||
    rawHash(evidence.rawBytes) !== evidence.rawHash
  )
    return false
  try {
    const proof = JSON.parse(evidence.rawBytes)
    return (
      fields.every((field) => proof[field] === evidence[field]) && proof.source === evidence.source
    )
  } catch {
    return false
  }
}
export function projectIdentity(chunk, code, instrument) {
  code = securityCode(code)
  const row = chunk.parsed.rows.find((row) => row.code === code)
  const source = `receipt:${chunk.receipt.receiptId}`
  const [asOf, ...extra] = chunk.receipt.payloadDates ?? []
  if (extra.length || !asOf || asOf > chunk.receipt.request.date) fail('chunk-scope-mismatch')
  const supported = ['stock', 'etf', 'fund', 'warrant']
  const instrumentVerified =
    sealedEvidence(instrument, ['market', 'code', 'asOf', 'kind']) &&
    instrument.market === chunk.receipt.request.market &&
    securityCode(instrument.code) === code &&
    instrument.asOf === asOf &&
    instrument.source &&
    /^[a-f0-9]{64}$/.test(instrument.rawHash || '') &&
    supported.includes(instrument.kind)
  return {
    market: chunk.receipt.request.market,
    code,
    kind: instrumentVerified ? instrument.kind : 'unknown',
    industryCode: datum(row?.industryCode ?? null, asOf, source, row?.industryCode != null),
    listingDate: datum(row?.listingDate ?? null, asOf, source, row?.listingDate != null),
    evidence: {
      receiptId: chunk.receipt.receiptId,
      instrument: instrumentVerified ? instrument : null,
      scope: 'current-identity-only',
    },
  }
}
export function projectOfficialPe(chunk, code) {
  const row = chunk.parsed.rows.find((row) => row.code === securityCode(code))
  const token = row?.PE
  return datum(
    token?.value ?? null,
    chunk.receipt.request.date,
    `receipt:${chunk.receipt.receiptId}`,
    Boolean(token && knownToken(token))
  )
}
export function projectHistories({ code, market, start, end, calendar, chunks, absences = [] }) {
  code = securityCode(code)
  if (!code) fail('invalid-security-code')
  const days = validateCalendar(calendar, market, start, end)
  const diagnostics = []
  const histories = {}
  if (
    chunks.some((chunk) => chunk.receipt.request.date < start || chunk.receipt.request.date > end)
  )
    fail('chunk-outside-range')
  const byDay = new Map(chunks.map((chunk) => [chunk.receipt.request.date, chunk]))
  if (byDay.size !== chunks.length) fail('duplicate-day-chunk')
  for (const field of ['PE', 'PB']) {
    const rows = []
    let complete = true
    for (const day of days) {
      const chunk = byDay.get(day.date)
      if (
        chunk &&
        (chunk.receipt.request.market !== market ||
          chunk.receipt.request.kind !== 'history' ||
          chunk.receipt.status !== 'complete' ||
          chunk.receipt.payloadDates.some((date) => date !== day.date))
      )
        fail('chunk-scope-mismatch')
      if (day.status === 'closed') {
        if (chunk) {
          complete = false
          diagnostics.push({
            field,
            date: day.date,
            reason: 'calendar-conflict',
            token: null,
            absence: null,
          })
        }
        continue
      }
      const row = chunk?.parsed.rows.find((row) => row.code === code)
      const token = row?.[field]
      const absence = absences.find(
        (entry) =>
          entry.code === code &&
          entry.market === market &&
          entry.date === day.date &&
          sealedEvidence(entry, ['market', 'code', 'date', 'reason']) &&
          entry.source &&
          /^[a-f0-9]{64}$/.test(entry.rawHash || '') &&
          ['suspended', 'not-applicable', 'not-yet-listed'].includes(entry.reason)
      )
      let reason =
        token?.validity ||
        (chunk && absence ? absence.reason : chunk ? 'unknown-missing-row' : 'unfetched-day')
      if (token && !knownToken(token)) complete = false
      if (!token && !(chunk && absence)) complete = false
      if (token)
        rows.push({
          ...datum(token.value, day.date, `receipt:${chunk.receipt.receiptId}`, knownToken(token)),
          date: day.date,
          period: row.period,
          anomaly: !knownToken(token),
        })
      diagnostics.push({
        field,
        date: day.date,
        reason,
        token: token?.token ?? null,
        absence: !token && chunk && absence ? absence : null,
      })
    }
    const receiptScope = {
      schemaVersion: B1_SCHEMA,
      code,
      market,
      field,
      requestedRange: { start, end },
      calendarVersion: calendar.version,
      calendarRawHash: calendar.rawHash,
      calendarSource: calendar.source,
      windowPolicy: 'last-240-valid',
      windowDates: complete
        ? rows
            .filter((row) => typeof row.value === 'number' && row.value > 0)
            .map((row) => row.date)
            .slice(-240)
        : [],
      validCount: rows.filter((row) => typeof row.value === 'number' && row.value > 0).length,
      acquisitionQualified: complete,
      priceBasis: 'official-published-multiple; internal price basis unverified',
      chunks: chunks.map((chunk) => chunk.receipt.receiptId),
      completenessSources: [
        ...new Set(chunks.map((chunk) => chunk.receipt.completenessSource ?? 'unrecorded')),
      ].sort(),
      absences: diagnostics
        .filter((entry) => entry.field === field && entry.absence)
        .map((entry) => entry.absence),
      diagnostics: diagnostics.filter((entry) => entry.field === field),
      coverageComplete: complete,
    }
    receiptScope.windowHash = rawHash(JSON.stringify(receiptScope.windowDates))
    receiptScope.windowStart = receiptScope.windowDates[0] ?? null
    receiptScope.windowEnd = receiptScope.windowDates.at(-1) ?? null
    const receiptId = rawHash(JSON.stringify(receiptScope))
    histories[field] = {
      rows,
      provenance: {
        ...datum(null, end, `receipt:${receiptId}`, complete),
        source: `receipt:${receiptId}`,
      },
      coverageComplete: complete,
      receipt: { receiptId, ...receiptScope },
    }
  }
  return { histories, diagnostics }
}
