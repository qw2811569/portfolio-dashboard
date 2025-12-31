// @ts-check
export const STOCK_SIGNAL_SCHEMA_VERSION = 1
export const STOCK_SIGNAL_PARSER_VERSION = 1

export const STOCK_SIGNAL_LABELS = [
  '順風 · 加碼有理',
  '穩 · 按計畫檢查',
  '熱 · 不建議追價',
  '逆風 · 留意停損',
  '危險 · 建議停損',
]

export const STOCK_SIGNAL_PENDING_LABEL = '沒有個股 AI 判定'
export const STOCK_SIGNAL_PENDING_VERDICT = '這檔沒有判定說明。'
export const STOCK_SIGNAL_PENDING_LINE = '目前沒有個股 AI 判定，不做加減碼結論。'
export const STOCK_SIGNAL_BATCH_FAILED_LABEL = 'AI 分析失敗 · 點重試'
export const STOCK_SIGNAL_BATCH_FAILED_VERDICT = 'AI 個股分析失敗，沒有判定。'

/**
 * Sprint 5 Phase 0 A1 (Codex R3 follow-up) — single source of truth for the
 *「🔴 高信心整篇報告最多 N 條」 gate threshold used by the conviction-tier
 * structured field. Previously hardcoded as `3` in four places
 * (`dailyAnalysisRuntime.js` extractor, `stockSignalBatchRunner.js` combine,
 * `useDailyAnalysisWorkflow.js` merge, `stockSignalsBatch.js` prompt text);
 * changing one without the others would let saved reports / supplemental
 * batches / live workflow disagree on the gate verdict. Importing this
 * constant in all four paths keeps the contract un-drifted.
 */
export const STOCK_SIGNAL_CONVICTION_HIGH_LIMIT = 3

export const STOCK_SIGNAL_FALLBACK_TIMEOUT = '沒有個股 AI 判定。'
export const STOCK_SIGNAL_FALLBACK_MISSING_BLOCK = 'AI 已產出總結，但個股結構化判定缺漏'
export const STOCK_SIGNAL_FALLBACK_BATCH_FAILED = 'AI 分析失敗 · 點重試'
export const STOCK_SIGNAL_FALLBACK_CONTRACT_DISABLED = '個股結構化判定未啟用'
export const STOCK_SIGNAL_FALLBACK_NOT_RUN = '沒有個股 AI 判定。'
export const STOCK_SIGNAL_HEDGE_SANITIZED_FALLBACK = '暫無高信心結論，按計畫檢查。'

const STOCK_SIGNAL_FALLBACK_REASONS = Object.freeze({
  TIMEOUT: 'timeout',
  MISSING_BLOCK: 'missing-block',
  BATCH_FAILED: 'ai-batch-failed',
  CONTRACT_DISABLED: 'contract-disabled',
  NOT_RUN: 'not-run',
  LEGACY: 'legacy',
})

export { STOCK_SIGNAL_FALLBACK_REASONS }

function asStringMaybe(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Choose the right fallback verdict string for stock cards that did not get a
 * real AI signal. Discriminates timeout vs missing-block vs disabled vs not-yet-run.
 *
 * @param {object} [context]
 * @param {string|null} [context.analysisStatus]
 * @param {{ message?: unknown, code?: unknown }|null} [context.aiError]
 * @param {{ contractEnabled?: boolean, source?: string }|null} [context.stockSignalMeta]
 * @param {boolean} [context.hasInsight]
 * @returns {{ verdict: string, reason: string }}
 */
export function resolveStockSignalFallbackCopy({
  analysisStatus = null,
  aiError = null,
  stockSignalMeta = null,
  hasInsight = false,
} = {}) {
  // safe-error-render: presence check only, never rendered to UI
  const errorMessage = asStringMaybe(aiError?.message)
  const status = asStringMaybe(analysisStatus)
  const meta = stockSignalMeta && typeof stockSignalMeta === 'object' ? stockSignalMeta : null
  const contractEnabledExplicit =
    meta && Object.prototype.hasOwnProperty.call(meta, 'contractEnabled')
      ? meta.contractEnabled === true
        ? true
        : meta.contractEnabled === false
          ? false
          : null
      : null
  const metaSource = asStringMaybe(meta?.source)

  // Precedence (most-specific first): an explicitly-disabled contract → a hard batch/parse failure →
  // the generic failed/error catch-all → partial → pending. The batch/parse-failed discriminator MUST
  // sit above the generic `status === 'failed'` branch: inferAnalysisStatus returns 'failed' whenever a
  // STOCK_SIGNALS batch yields zero valid rows, so a generic-first order shadowed it and told the user
  // 「AI 分析逾時」(timeout) instead of the correct「AI 分析失敗 · 點重試」(#50). Disabled stays on top so
  // an explicitly off feature never surfaces a failure (this combo is unreachable today — the disabled
  // producer uses source 'disabled-by-flag', not a batch source — but pinning it keeps the order honest).
  if (contractEnabledExplicit === false) {
    return {
      verdict: STOCK_SIGNAL_FALLBACK_CONTRACT_DISABLED,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.CONTRACT_DISABLED,
    }
  }

  if (metaSource === 'ai-batch-failed' || metaSource === 'stock-signals-parse-failed') {
    return {
      verdict: STOCK_SIGNAL_FALLBACK_BATCH_FAILED,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.BATCH_FAILED,
    }
  }

  if (status === 'failed' || (errorMessage && !hasInsight)) {
    return {
      verdict: STOCK_SIGNAL_FALLBACK_TIMEOUT,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.TIMEOUT,
    }
  }

  if (status === 'partial' || metaSource === 'missing-stock-signals-block') {
    return {
      verdict: STOCK_SIGNAL_FALLBACK_MISSING_BLOCK,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.MISSING_BLOCK,
    }
  }

  if (status === 'pending' || (!hasInsight && !errorMessage)) {
    return {
      verdict: STOCK_SIGNAL_FALLBACK_NOT_RUN,
      reason: STOCK_SIGNAL_FALLBACK_REASONS.NOT_RUN,
    }
  }

  return {
    verdict: STOCK_SIGNAL_PENDING_VERDICT,
    reason: STOCK_SIGNAL_FALLBACK_REASONS.LEGACY,
  }
}

const STOCK_SIGNAL_LABEL_SET = new Set(STOCK_SIGNAL_LABELS)

function normalizeText(value) {
  return String(value || '').trim()
}

// Prevent invisible Unicode format controls from splitting forbidden prose.
const INVISIBLE_FORMAT_CHARS = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu

function normalizeForDetection(value) {
  return normalizeText(value).normalize('NFC').replace(INVISIBLE_FORMAT_CHARS, '')
}

const VERDICT_HEDGE_WS = '[\\s\\u00a0\\u3000]*'
const VERDICT_HEDGE_PATTERN_SOURCE = `AI${VERDICT_HEDGE_WS}不${VERDICT_HEDGE_WS}確定(?!性)`
const DANGLING_VERDICT_PREFIX =
  /^[，,。；;、:：\s\u00a0\u3000]*(?:的|了|是|然後|且|但)[\s\u00a0\u3000]*/u
const MIN_SANITIZED_VERDICT_LENGTH = 5

function capText(value, maxLength) {
  const text = normalizeText(value)
  if (!text) return ''
  if (!Number.isFinite(maxLength) || text.length <= maxLength) return text
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`
}

const MISSING_DATA_PREFIX_VERB_STEMS = ['缺(?!口)', '未提供', '沒有提供', '無從(?:判斷|查證)']
const MISSING_DATA_SUFFIX_VERB_STEMS = ['未提供', '沒有提供', '不足(?!以)', '無從(?:判斷|查證)']
const MISSING_DATA_NOUNS = ['資料', '數據', '訊息', '資訊', '數字']
const MISSING_DATA_DOMAIN_HINTS = [
  '季度ROE',
  '月營收',
  '營收',
  'ROE',
  '事件',
  '題材',
  '基本面',
  '訊號',
  '訂單',
]
const MISSING_DATA_COMPACT_DOMAIN_HINTS = ['季度ROE', '月營收', '營收', '事件', '題材', '基本面']
const MISSING_DATA_COMPACT_SUFFIX = '(?:未提供|沒有提供|不足(?!以))(?=$|[，。；、,.!?！？])'
const MISSING_DATA_INSUFFICIENT_DOMAIN_HINTS = [
  '營收動能',
  '月營收',
  '季度ROE',
  '營收',
  '事件',
  '題材',
  '基本面',
  '訊號',
  '訂單',
  'ROE',
]
const ASCII_DOMAIN_FOR_INSUFFICIENT = ['ROE', 'PER', 'PBR', 'EPS', 'YoY']
const MISSING_DATA_BRIDGE_STOP_TOKENS = [...MISSING_DATA_NOUNS, '且', '但']
const MISSING_DATA_SHORT_BRIDGE = `(?:(?!${MISSING_DATA_BRIDGE_STOP_TOKENS.join(
  '|'
)})[\\s一-龥A-Za-z0-9]){0,8}`

const FORBIDDEN_PROSE_PATTERNS = [
  new RegExp(VERDICT_HEDGE_PATTERN_SOURCE, 'u'),
  /我\s*[「『“"'"]不確定[」』”"'"]/u,
  /我\s*[「『“"'"]?不確定[」』”"'"]?(?=[催,，。； ]|$)/u,
  /難以判斷/u,
  /無從判斷/u,
  /無法判斷/u,
  /無法確認/u,
  // Missing-data prose shapes:
  // 1. verb-first: 缺營收數據 / 未提供ROE資訊 / 無從查證訂單資料
  // 2. domain-noun-verb: 營收訊息不足 / 營收數字未提供 / ROE資料不足
  // 3. compact domain-verb: 營收不足 / 事件未提供 / 季度ROE不足
  // 4. noun-first: ROE 數據缺 / 資料缺一個欄位
  // Keep 不足 out of the verb-first shape so ordinary prose like
  // 「動能不足但法人數據轉強」 does not become a missing-data warning.
  new RegExp(
    `(?:${MISSING_DATA_PREFIX_VERB_STEMS.join('|')})${MISSING_DATA_SHORT_BRIDGE}(?:${MISSING_DATA_NOUNS.join('|')})`,
    'u'
  ),
  new RegExp(
    `沒有\\s*(?:${MISSING_DATA_DOMAIN_HINTS.join('|')})${MISSING_DATA_SHORT_BRIDGE}(?:${MISSING_DATA_NOUNS.join('|')})`,
    'u'
  ),
  new RegExp(
    `(?:${MISSING_DATA_DOMAIN_HINTS.join('|')})${MISSING_DATA_SHORT_BRIDGE}(?:${MISSING_DATA_NOUNS.join('|')})(?:${MISSING_DATA_SUFFIX_VERB_STEMS.join('|')})`,
    'u'
  ),
  new RegExp(
    `(?:${MISSING_DATA_COMPACT_DOMAIN_HINTS.join('|')})${MISSING_DATA_COMPACT_SUFFIX}`,
    'u'
  ),
  new RegExp(
    `(?:${MISSING_DATA_INSUFFICIENT_DOMAIN_HINTS.join('|')})\\s*(?:不足(?!以)|缺|未提供)(?=$|[，。；、,.!?！？])`,
    'u'
  ),
  new RegExp(
    `(?:${ASCII_DOMAIN_FOR_INSUFFICIENT.join('|')})\\s+(?:不足(?!以)|缺)(?=$|[，。；、,.!?！？])`,
    'iu'
  ),
  new RegExp(
    `(?:(?:${MISSING_DATA_DOMAIN_HINTS.join('|')})\\s*)?(?:${MISSING_DATA_NOUNS.join('|')})\\s*缺`,
    'u'
  ),
  /缺(?!口)[^,。；\s]{1,5}資料/u,
  /缺(?!口)[^,。；\s]{1,5}動能資料/u,
  /(無|沒有|缺)\s*(季財報|季財務|EPS|ROE)(?:\s*(?:可用|可參考|資料|數據|訊息|資訊))?/iu,
  /缺基本面/u,
  /無基本面支撐/u,
  /沒有基本面/u,
  /基本面(缺陷|不明|不清|不足)/u,
  /缺事件佐證/u,
  /缺題材/u,
]

function isWarrantInstrument(instrumentType) {
  const type = normalizeText(instrumentType).toLowerCase()
  return type === '權證' || type === 'warrant' || type === 'warrants'
}

function createVerdictHedgePattern() {
  return new RegExp(VERDICT_HEDGE_PATTERN_SOURCE, 'gu')
}

function collectVerdictHedgeHits(text) {
  const hits = []
  const seen = new Set()
  for (const match of normalizeForDetection(text).matchAll(createVerdictHedgePattern())) {
    const hit = match[0]
    if (!hit || seen.has(hit)) continue
    seen.add(hit)
    hits.push(hit)
  }
  return hits
}

function cleanupSanitizedVerdict(text) {
  return normalizeText(text)
    .replace(/\s+/gu, ' ')
    .replace(/^[，,；;、:：。]\s*/u, '')
    .replace(/\s*[，,；;、:：]\s*$/u, '')
    .replace(/[，,]\s*([。])/gu, '$1')
    .replace(/[；;]\s*([。])/gu, '$1')
    .replace(/([，,；;、])\s*([，,；;、])/gu, '$2')
    .trim()
}

function postSanitizeTrim(stripped) {
  let cleaned = cleanupSanitizedVerdict(stripped)
  while (cleaned && DANGLING_VERDICT_PREFIX.test(cleaned)) {
    cleaned = cleanupSanitizedVerdict(cleaned.replace(DANGLING_VERDICT_PREFIX, ''))
  }
  return Array.from(cleaned).length < MIN_SANITIZED_VERDICT_LENGTH ? '' : cleaned
}

export function sanitizeVerdictHedge(verdict, { instrumentType } = {}) {
  const text = normalizeForDetection(verdict)
  if (!text || isWarrantInstrument(instrumentType)) {
    return { verdict: text, hits: [], sanitized: false }
  }

  const hits = collectVerdictHedgeHits(text)
  if (hits.length === 0) return { verdict: text, hits: [], sanitized: false }

  let sanitized = text
    .replace(
      new RegExp(
        `${VERDICT_HEDGE_PATTERN_SOURCE}${VERDICT_HEDGE_WS}[：:]${VERDICT_HEDGE_WS}`,
        'gu'
      ),
      ''
    )
    .replace(
      new RegExp(
        `([，,；;、])${VERDICT_HEDGE_WS}${VERDICT_HEDGE_PATTERN_SOURCE}${VERDICT_HEDGE_WS}([，,；;、])`,
        'gu'
      ),
      '$1'
    )
    .replace(
      new RegExp(
        `([，,；;、])${VERDICT_HEDGE_WS}${VERDICT_HEDGE_PATTERN_SOURCE}${VERDICT_HEDGE_WS}$`,
        'gu'
      ),
      ''
    )
    .replace(
      new RegExp(
        `^${VERDICT_HEDGE_PATTERN_SOURCE}${VERDICT_HEDGE_WS}[：:，,；;、。]?${VERDICT_HEDGE_WS}`,
        'gu'
      ),
      ''
    )
    .replace(
      new RegExp(
        `${VERDICT_HEDGE_PATTERN_SOURCE}${VERDICT_HEDGE_WS}[：:，,；;、。]?${VERDICT_HEDGE_WS}`,
        'gu'
      ),
      ''
    )
  sanitized = postSanitizeTrim(sanitized)

  return {
    verdict: sanitized || STOCK_SIGNAL_HEDGE_SANITIZED_FALLBACK,
    hits,
    sanitized: true,
  }
}

export function detectForbiddenProse(text, instrumentType) {
  if (isWarrantInstrument(instrumentType)) return []
  const candidates = []
  const seen = new Set()
  const prose = normalizeForDetection(text)
  if (!prose) return []
  for (const pattern of FORBIDDEN_PROSE_PATTERNS) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    const matcher = new RegExp(pattern.source, flags)
    for (const match of prose.matchAll(matcher)) {
      const value = match[0]
      const start = match.index
      const key = `${start}:${value}`
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ value, start, end: start + value.length })
    }
  }
  return candidates
    .filter(
      (hit, index) =>
        !candidates.some(
          (other, otherIndex) =>
            otherIndex !== index &&
            other.value.length > hit.value.length &&
            other.start <= hit.start &&
            other.end >= hit.end
        )
    )
    .map((hit) => hit.value)
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function normalizeStringList(value, { itemMaxLength, maxItems }) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return item
      const record = asRecord(item)
      return (
        record.text ||
        record.label ||
        record.title ||
        record.summary ||
        record.reason ||
        record.body
      )
    })
    .map((item) => capText(item, itemMaxLength))
    .filter(Boolean)
    .slice(0, maxItems)
}

export function normalizeStockSignalLabel(value) {
  const label = normalizeText(value)
  return STOCK_SIGNAL_LABEL_SET.has(label) ? label : ''
}

/**
 * Sprint 4 §1 R1 (Codex review) — normalize the Sprint 4 conviction
 * tier on a STOCK_SIGNALS row. Accepts the canonical strings
 * `high/medium/low`, common synonyms (高/中/低 信心), and the 🔴🟡🟢
 * markers from the human-readable prose. Returns one of:
 *   `'high' | 'medium' | 'low' | ''`
 * Empty string means the AI did not (or refused to) self-tag the row.
 */
export const STOCK_SIGNAL_CONVICTION_TIERS = ['high', 'medium', 'low']

/**
 * Sprint 5 Phase 0 A3 R1 (Codex review fix 3) — executable form of the
 * tri-state contract documented in
 * `docs/decisions/2026-05-20-conviction-tier-three-state-contract.md`.
 *
 * UI / print / chip / badge consumers MUST go through this helper instead
 * of reading `meta?.convictionGateStatus` directly with a boolean check —
 * the boolean form lets "absent" silently render as "passed".
 *
 * Returns one of:
 *   - `{ state: 'absent' }` — gate not measured (AI did not emit convictionTier)
 *   - `{ state: 'measured-ok' }` — gate measured, high <= limit
 *   - `{ state: 'measured-failed', convictionHighCount, convictionGateLimit }` — gate measured, over limit
 *   - `{ state: 'unknown' }` — non-empty status that doesn't match the enum
 *     (defensive fallback; should never happen in production)
 *
 * @typedef {{ state: 'absent' } |
 *           { state: 'measured-ok' } |
 *           { state: 'measured-failed', convictionHighCount: number, convictionGateLimit: number } |
 *           { state: 'unknown' }} StockSignalConvictionGateState
 *
 * @param {Record<string, unknown> | null | undefined} meta
 * @returns {StockSignalConvictionGateState}
 */
export const STOCK_SIGNAL_CONVICTION_GATE_STATUS = Object.freeze({
  OK: 'ok',
  TOO_MANY_HIGH: 'too-many-high-conviction',
})

export function readStockSignalConvictionGateState(meta) {
  const status = meta?.convictionGateStatus
  if (status == null || status === '') return { state: 'absent' }
  if (status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.OK) return { state: 'measured-ok' }
  if (status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.TOO_MANY_HIGH) {
    return {
      state: 'measured-failed',
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      convictionHighCount: Number(meta?.convictionHighCount) || 0,
      convictionGateLimit: Number(meta?.convictionGateLimit) || STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
    }
  }
  return { state: 'unknown' }
}

export function normalizeStockSignalConvictionTier(value) {
  const raw = normalizeText(value).toLowerCase()
  if (STOCK_SIGNAL_CONVICTION_TIERS.includes(raw)) return raw
  if (
    raw.includes('high') ||
    raw.includes('🔴') ||
    raw.includes('高信心') ||
    raw.includes('高信')
  ) {
    return 'high'
  }
  if (
    raw.includes('medium') ||
    raw.includes('🟡') ||
    raw.includes('中信心') ||
    raw.includes('中信')
  ) {
    return 'medium'
  }
  if (raw.includes('low') || raw.includes('🟢') || raw.includes('低信心') || raw.includes('低信')) {
    return 'low'
  }
  return ''
}

export function normalizeStockSignalRow(row, { targetCodes, instrumentType } = {}) {
  const record = asRecord(row)
  if (!record || Object.keys(record).length === 0) return null

  const code = normalizeText(record.code || record.stockCode || record.symbol || record.ticker)
  if (!code) return null

  const normalizedTargetCodes = Array.isArray(targetCodes)
    ? new Set(targetCodes.map((item) => normalizeText(item)).filter(Boolean))
    : null
  if (normalizedTargetCodes?.size && !normalizedTargetCodes.has(code)) return null

  const rawSignal = normalizeText(
    record.signal || record.aiSignal || record.toneSignal || record.signalLabel
  )
  const signal = normalizeStockSignalLabel(rawSignal)
  const explicitStatus = normalizeText(record.signalStatus || record.coverageStatus)
  const signalStatus = signal
    ? explicitStatus && explicitStatus !== 'invalid-ai-label'
      ? explicitStatus
      : 'ok'
    : rawSignal
      ? 'invalid-ai-label'
      : explicitStatus || 'missing-ai-signal'

  const rawVerdict = normalizeText(
    record.verdict ||
      record.aiJudgment ||
      record.judgment ||
      record.summary ||
      record.reason ||
      record.note
  )
  const baseVerdict =
    signalStatus === 'invalid-ai-label' && (!rawVerdict || rawVerdict.includes(rawSignal))
      ? STOCK_SIGNAL_PENDING_VERDICT
      : rawVerdict || STOCK_SIGNAL_PENDING_VERDICT
  const normalizedInstrumentType = normalizeText(
    instrumentType || record.instrumentType || record.type || record.kind
  )
  const sanitizedVerdict = sanitizeVerdictHedge(baseVerdict, {
    instrumentType: normalizedInstrumentType,
  })
  const userFacingVerdict = capText(sanitizedVerdict.verdict, 80) || STOCK_SIGNAL_PENDING_VERDICT
  const forbiddenHits = detectForbiddenProse(userFacingVerdict, normalizedInstrumentType)
  const qualityWarningHits = [...sanitizedVerdict.hits, ...forbiddenHits]

  return {
    ...record,
    schemaVersion: STOCK_SIGNAL_SCHEMA_VERSION,
    code,
    name: normalizeText(record.name || record.stockName || record.title),
    type: normalizeText(record.type || record.kind || record.instrumentType || instrumentType),
    signal,
    convictionTier: normalizeStockSignalConvictionTier(
      record.convictionTier || record.conviction || record.confidenceTier
    ),
    aiStatus: normalizeText(record.aiStatus || record.ai_status) || (signal ? 'ok' : signalStatus),
    signalStatus,
    coverageStatus: normalizeText(record.coverageStatus) || (signal ? 'ok' : signalStatus),
    verdict: userFacingVerdict,
    ...(sanitizedVerdict.sanitized ? { rawVerdict: baseVerdict } : {}),
    evidenceBullets: normalizeStringList(
      record.evidenceBullets || record.evidence || record.reasons,
      {
        itemMaxLength: 48,
        maxItems: 3,
      }
    ),
    tags: normalizeStringList(record.tags || record.signalTags || record.anomalyTags, {
      itemMaxLength: 12,
      maxItems: 4,
    }),
    missingData: normalizeStringList(record.missingData || record.missing_data, {
      itemMaxLength: 24,
      maxItems: 4,
    }),
    ...(qualityWarningHits.length > 0
      ? {
          qualityWarning: `${sanitizedVerdict.sanitized ? 'verdict sanitized forbidden phrases' : 'verdict contains forbidden phrases'}: ${qualityWarningHits.join(', ')}`,
        }
      : {}),
  }
}

export function buildLegacyStockSignalRow(change, reason) {
  const record = asRecord(change)
  const code = normalizeText(record.code || record.stockCode || record.symbol || record.ticker)
  const signal = normalizeStockSignalLabel(record.signal)
  return {
    code,
    name: normalizeText(record.name || record.stockName || record.title || code),
    type: normalizeText(record.type || record.kind || record.instrumentType),
    price: record.price ?? null,
    todayPct: record.todayPct ?? record.changePct ?? record.change_pct ?? null,
    changePct: record.changePct ?? record.todayPct ?? record.change_pct ?? null,
    todayPnl: record.todayPnl ?? null,
    totalPct: record.totalPct ?? null,
    weight: record.weight ?? record.weightPct ?? record.portfolioWeight ?? null,
    signal,
    aiStatus: signal
      ? normalizeText(record.aiStatus || record.ai_status || record.signalStatus) || 'ok'
      : normalizeText(record.aiStatus || record.ai_status || record.signalStatus) ||
        'legacy-missing-ai',
    signalStatus: signal
      ? normalizeText(record.signalStatus || record.coverageStatus) || 'ok'
      : normalizeText(record.signalStatus || record.coverageStatus) || 'legacy-missing-ai',
    coverageStatus: normalizeText(record.coverageStatus) || (signal ? 'ok' : 'legacy-missing-ai'),
    verdict:
      capText(record.verdict || record.reason || record.summary || record.note || reason, 80) ||
      STOCK_SIGNAL_PENDING_VERDICT,
    verdictLine: normalizeText(record.verdictLine || record.tailLine || record.conclusionLine),
    evidenceBullets: normalizeStringList(
      record.evidenceBullets || record.evidence || record.reasons,
      {
        itemMaxLength: 48,
        maxItems: 3,
      }
    ),
    tags: normalizeStringList(record.tags || record.signalTags || record.anomalyTags, {
      itemMaxLength: 12,
      maxItems: 4,
    }),
  }
}
