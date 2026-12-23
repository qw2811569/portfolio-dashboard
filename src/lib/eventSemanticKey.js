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

/**
 * @param {any} event
 * @returns {string}
 */
export function buildCanonicalEventSemanticKey(event) {
  if (!event || typeof event !== 'object') return ''
  const id = String(event.id || '').trim()
  const date = normalizeDate(event.eventDate || event.date)
  const title = String(event.title || event.label || '').trim()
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

  // Monthly revenue: keyed by the stats month (YYYY/MM) so rolled deadlines merge cleanly.
  if (id.startsWith('rev-') || /月營收/.test(title)) {
    const monthMatch = title.match(/(20\d{2})\/(\d{2})/)
    if (monthMatch) return `rev:${monthMatch[1]}/${monthMatch[2]}`
  }

  // DGBAS CPI/PPI: keyed by the stats month (YYYY/MM) so corrected dates merge cleanly.
  if (id.startsWith('dgbas-cpi-') || /CPI\s*\/\s*PPI/.test(title)) {
    const monthMatch = title.match(/(20\d{2})\/(\d{2})/)
    if (monthMatch) return `cpi:${monthMatch[1]}/${monthMatch[2]}`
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
    if (eventType === 'shareholding-meeting' || /股東(?:常|臨時)?會/.test(title)) {
      return `agm:${date}:${code}`
    }
  }

  return [date, eventType, title, codes.join(',')].join('|')
}
