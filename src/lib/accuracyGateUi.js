import { FINMIND_MAINTENANCE_REASON, buildFinmindFailureRows } from './finmindHistory.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { readStockSignalConvictionGateState } from './stockSignalContract.js'
import { toNullableNumber } from './numericUtils.js'
import { formatTaipeiMonthDayClock } from './datetime.js'

const ACCURACY_GATE_HEADLINE = '這段分析暫時不給 · 為避免幻覺'
const LONG_RETRY_BACKOFF_MS = 5 * 60 * 1000
const AUTH_REQUIRED_HEADLINE = '需要重新登入 · 前往登入'
const AUTH_RETRY_HEADLINE = '這輪分析沒有完成 · 可以重試'

// P5 #3 R2 (Codex hostile-UX P1): standalone `布局/佈局` matched neutral
// factual mentions like `公司 AI 伺服器布局完整` and over-gated the new
// detail/tomorrow surfaces. Tightened to require explicit investor-action
// prefixes (先/分批/重新/逢低/逐步) before `布局/佈局` so company-operation
// language stays visible.
const INSIDER_ACTION_CUE =
  /(操作建議|買賣策略|買進|買入|賣出|加碼|減碼|停損|出場|持倉調整|資金調度|最需要行動|(?:先|分批|重新|逢低|逐步|建議)(?:布局|佈局)|續抱|\bbuy\b|\bsell\b|\btrim\b|\bexit\b|\baccumulate\b|\brebalance\b|\baction\b|\blong\b|\bshort\b)/iu

const REASON_LABELS = {
  'auth-required': '需要重新登入',
  'stale-data': '資料不足以支持完整分析',
  'fundamentals-incomplete': '財報 / 營收未齊',
  'insider-compliance': '先保守看',
  'prompt-injection-detected': '輸入安全檢查',
  'quota-exceeded': '模型額度',
  'api-timeout': '分析逾時',
  'schema-error': '資料格式異常',
  'analysis-unavailable': '分析依據不足',
  // Audit Phase 2A (Codex E3+F1) — `accuracyDebriefAudit.complied === false`
  // means the report carried a debrief but the AI never cited a past
  // mistake marker `[#debrief:N]` inside `## 🎯 明日觀察與操作建議`.
  // Surface as a gate so visible UI + PDF stop rendering `DD ✓` /
  // `準確性閘門 ✓` when the saved audit says the gate failed.
  'accuracy-debrief-ignored': 'AI 未引用過往誤判',
  // Audit Phase 2A (Codex D1) — `convictionGateStatus === 'too-many-high-conviction'`
  // means the AI emitted more than STOCK_SIGNAL_CONVICTION_HIGH_LIMIT
  // high-conviction rows. Surface as a gate instead of rendering FULL
  // with the contract violation invisible.
  'conviction-gate-failed': '高信心數量超出限制',
}

const RESOURCE_LABELS = {
  daily: '收盤分析',
  research: '深度研究',
  thesis: '投資理由',
  dashboard: '首頁 headline',
  detail: '個股摘要',
  tomorrow: '明日行動',
  weekly: '週報敘事',
}

function toText(value) {
  return String(value || '').trim()
}

function toErrorText(value) {
  if (!value) return ''
  if (typeof value === 'object') {
    return [
      value.message,
      value.serverMessage,
      value.detail,
      value.error,
      value.code,
      value.status,
      value.name,
    ]
      .map((item) => toText(item))
      .filter(Boolean)
      .join(' ')
  }
  return toText(value)
}

function readErrorStatus(value) {
  if (!value || typeof value !== 'object') return null
  const status = Number(value.status ?? value.response?.status ?? value.cause?.status)
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
}

function readErrorCode(value) {
  if (!value || typeof value !== 'object') return ''
  return toText(value.code)
}

function formatSlashDate(value) {
  const normalized = toText(value).replace(/-/g, '/').slice(0, 10)
  return /^\d{4}\/\d{2}\/\d{2}$/.test(normalized) ? normalized : ''
}

function formatRetryAt(value) {
  const timestamp = Number(value)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  // SWEEP-45: canonical Taipei stamp so a midnight retry time ("...6/15 00:07 之後再看...") never
  // renders the CI/VM h24 "24:07". formatTaipeiMonthDayClock is viewer-TZ-forced.
  return formatTaipeiMonthDayClock(new Date(timestamp), { padDate: false })
}

function readPendingCount(context = {}) {
  if (toNullableNumber(context.pendingCount) != null)
    return Math.max(0, Number(context.pendingCount))
  if (Array.isArray(context.pendingCodes)) return context.pendingCodes.filter(Boolean).length
  return 0
}

function buildDailyStaleBody(context = {}) {
  const marketDate = formatSlashDate(context.expectedMarketDate || context.date)
  const pendingCount = readPendingCount(context)
  const baseLead = marketDate ? `${marketDate} 這輪先停在這裡` : '這輪先停在這裡'
  const pendingDetail =
    pendingCount > 0 ? `，還有 ${pendingCount} 檔尚未完成資料確認` : '，資料狀態未通過檢查'
  const retryAt = formatRetryAt(context.nextRetryAt)
  const retryNote =
    context.retryCoolingDown && retryAt
      ? ` 目前暫停重試，可於 ${retryAt} 之後重新檢查。`
      : context.retryCoolingDown
        ? ' 目前暫停重試，不重複計算這段分析。'
        : ''
  return `${baseLead}${pendingDetail}。現有資料不足以支持完整結論。${retryNote}`.trim()
}

function buildResearchFundamentalsBody(context = {}) {
  const stockLabel =
    context.name && context.code
      ? `${context.name} (${context.code})`
      : context.name || context.code || '這檔'
  const hasTargetGap = toText(context.targetStatus) && toText(context.targetStatus) !== '已補'
  const targetNote = hasTargetGap ? '，目標價欄位也缺資料' : ''
  return `${stockLabel} 這輪先停在這裡，財報 / 營收欄位缺資料${targetNote}。現有資料不足以支持完整投資理由。`
}

function buildFinMindFallbackPhrase(context = {}) {
  const ageLabel = toText(context.fallbackAgeLabel)
  if (ageLabel) return `我先用 ${ageLabel} 前那份數字先撐`
  return '我先用前一版數字先撐'
}

function buildFinMindQuotaBody() {
  return 'FinMind 本輪查詢額度已用盡。本輪未取得資料。'
}

function buildFinMindTimeoutBody() {
  return 'FinMind 本輪查詢逾時。本輪未取得資料。'
}

function buildAuthRequiredBody(context = {}) {
  if (context.loginAvailable === false) {
    if (context.provider === 'FinMind') {
      return `這輪 FinMind 授權沒有跟上，${buildFinMindFallbackPhrase(context)}。這不是你需要手動登入的步驟，重試後會重新檢查資料。`
    }

    return '這輪分析授權沒有跟上，但這不是你需要手動登入的步驟。重試後會重新檢查資料；我先不把錯誤訊息當成結論顯示。'
  }

  if (context.provider === 'FinMind') {
    return `這輪登入 session 沒帶到 FinMind 資料，${buildFinMindFallbackPhrase(context)}。請重新登入後再試一次。`
  }

  return '這輪登入 session 沒跟上，我先沿用前一版數字。請重新登入後再試一次。'
}

function buildDashboardBody(reason, context = {}) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const holdingCount = Math.max(0, Number(context.holdingCount) || 0)
  const lead =
    holdingCount > 0 ? `目前有 ${holdingCount} 檔持倉的首頁依據還沒站穩` : '首頁依據還沒站穩'
  if (reason === 'auth-required') {
    if (context.loginAvailable === false) {
      return `首頁這輪授權沒有跟上，${buildFinMindFallbackPhrase(context)}。這不是你需要手動登入的步驟，重試後會重新檢查資料。`
    }
    return `首頁這輪沒帶到可用的登入 session，${buildFinMindFallbackPhrase(context)}。請重新登入後再試一次。`
  }
  if (context.provider === 'FinMind' && reason === 'quota-exceeded') {
    return buildFinMindQuotaBody(context)
  }
  if (context.provider === 'FinMind' && reason === 'api-timeout') {
    return buildFinMindTimeoutBody(context)
  }
  if (reason === 'fundamentals-incomplete') {
    return `${lead}，財報 / 營收欄位缺資料，現有依據不足以支持首頁重點。`
  }
  return `${lead}，現有資料不足以支持首頁重點。`
}

export function containsInsiderActionCue(value = '') {
  return INSIDER_ACTION_CUE.test(toText(value))
}

/** @param {unknown} value */
export function classifyAccuracyGateReasonFromError(value = '') {
  const status = readErrorStatus(value)
  const code = readErrorCode(value)
  if (
    status === 401 ||
    status === 403 ||
    /^(missing_auth_claim|portfolio_forbidden)$/i.test(code)
  ) {
    return 'auth-required'
  }
  const text = toErrorText(value)
  if (!text) return 'analysis-unavailable'
  if (
    /unauthorized|forbidden|401|403|登入|session|auth\s*claim|missing or invalid auth claim/i.test(
      text
    )
  ) {
    return 'auth-required'
  }
  if (/prompt-injection|blocked prompt-injection|不安全/i.test(text)) {
    return 'prompt-injection-detected'
  }
  if (/quota|rate limit|429|resource exhausted|too many requests/i.test(text)) {
    return 'quota-exceeded'
  }
  if (/timeout|timed out|逾時/i.test(text)) {
    return 'api-timeout'
  }
  return 'analysis-unavailable'
}

export function shouldDisableAccuracyGateRetry(context = {}) {
  if (context.retryDisabled === true) return true
  const nextRetryAt = Number(context.nextRetryAt)
  if (!Number.isFinite(nextRetryAt) || nextRetryAt <= 0) return false
  return nextRetryAt - Date.now() > LONG_RETRY_BACKOFF_MS
}

/**
 * @param {{
 *   reason?: string,
 *   resource?: string,
 *   context?: {
 *     loginAvailable?: boolean,
 *     portfolioLabel?: string,
 *     provider?: string,
 *     [key: string]: any,
 *   },
 * }} [options]
 */
export function buildAccuracyGateBlockModel({ reason = '', resource = '', context = {} } = {}) {
  const normalizedReason = REASON_LABELS[reason] ? reason : 'analysis-unavailable'
  const normalizedResource = RESOURCE_LABELS[resource] ? resource : 'thesis'
  const loginAvailable = context.loginAvailable !== false

  let body = '這輪資料還沒整理到可以安心下結論的程度，我先停在這裡。'
  let headline = ACCURACY_GATE_HEADLINE

  if (normalizedReason === 'auth-required') {
    headline = loginAvailable ? AUTH_REQUIRED_HEADLINE : AUTH_RETRY_HEADLINE
    body =
      normalizedResource === 'dashboard'
        ? buildDashboardBody(normalizedReason, context)
        : buildAuthRequiredBody(context)
  } else if (normalizedReason === 'stale-data' && normalizedResource === 'daily') {
    body = buildDailyStaleBody(context)
  } else if (
    normalizedReason === 'fundamentals-incomplete' &&
    (normalizedResource === 'research' || normalizedResource === 'thesis')
  ) {
    body = buildResearchFundamentalsBody(context)
  } else if (normalizedReason === 'insider-compliance') {
    const label = context.portfolioLabel ? `${context.portfolioLabel} 這段內容` : '這段內容'
    // B-008 (full-sweep 2026-05-25): insider-compliance body migrated
    // to the investor-influencer register defined in
    // `memory/project_soft_language_style` — describe what we're
    // doing instead of citing internal-policy framing. Pre-migration
    // bureaucratic phrasing intentionally not echoed in comments so
    // the source-token grep gate stays clean.
    body = `${label}先保守看，我只留狀態與風險，不把語氣往買賣建議延伸。`
  } else if (normalizedResource === 'dashboard') {
    body = buildDashboardBody(normalizedReason, context)
  } else if (context.provider === 'FinMind' && normalizedReason === 'quota-exceeded') {
    body = buildFinMindQuotaBody(context)
  } else if (context.provider === 'FinMind' && normalizedReason === 'api-timeout') {
    body = buildFinMindTimeoutBody(context)
  } else if (normalizedReason === 'prompt-injection-detected') {
    body = '這輪輸入混進了不該跟著走的指令片段，我先把分析停在這裡，避免把外來要求誤當成事實。'
  } else if (normalizedReason === 'quota-exceeded') {
    body = '這輪模型額度已達上限，現有回覆不足以支持完整結論。'
  } else if (normalizedReason === 'api-timeout') {
    body = '這輪分析還沒在可用時間內收斂，我先不拿半段內容硬湊結論。'
  }

  if (
    context.provider === 'FinMind' &&
    normalizedReason !== 'auth-required' &&
    context.failureRows?.length
  ) {
    body = '本輪資料查詢未完成，請參閱各筆來源與狀態。'
  }

  return {
    headline,
    body,
    reason: normalizedReason,
    resource: normalizedResource,
    reasonLabel:
      normalizedReason === 'auth-required' && !loginAvailable
        ? '授權沒跟上'
        : context.provider === 'FinMind' && normalizedReason === 'quota-exceeded'
          ? '查詢額度已用盡'
          : REASON_LABELS[normalizedReason],
    resourceLabel: RESOURCE_LABELS[normalizedResource],
    retryDisabled: shouldDisableAccuracyGateRetry(context),
    requiresLogin: normalizedReason === 'auth-required' && loginAvailable,
  }
}

export function resolveDailyAccuracyGate({
  report = null,
  staleStatus = 'fresh',
  staleStatusScope = 'report',
  viewMode = 'retail',
  autoConfirmState = null,
} = {}) {
  if (!report || typeof report !== 'object') return null
  if (isFixedFormatDailyReport(report)) return null

  const insight = toText(report.aiInsight)
  const error = report.aiError
  const errorText = toErrorText(report.aiError)
  const pendingCodes = Array.isArray(autoConfirmState?.confirmation?.pendingCodes)
    ? autoConfirmState.confirmation.pendingCodes
    : Array.isArray(report?.finmindConfirmation?.pendingCodes)
      ? report.finmindConfirmation.pendingCodes
      : []

  if (viewMode === 'insider-compressed' && containsInsiderActionCue(insight)) {
    return {
      reason: 'insider-compliance',
      resource: 'daily',
      context: {
        portfolioLabel: report?.portfolioLabel,
      },
    }
  }

  if (!insight && errorText) {
    const reason = classifyAccuracyGateReasonFromError(error)
    if (reason === 'analysis-unavailable') return null
    return {
      reason,
      resource: 'daily',
      context: {
        date: report?.date,
      },
    }
  }

  const staleStatusBlocksReport = staleStatus === 'stale' || staleStatus === 'missing'
  const confirmedReportOnlyHasHoldingStaleness =
    report.analysisStage === 't1-confirmed' && staleStatusScope === 'holdings'

  if (
    report.analysisStage === 't0-preliminary' ||
    (staleStatusBlocksReport && !confirmedReportOnlyHasHoldingStaleness)
  ) {
    return {
      reason: 'stale-data',
      resource: 'daily',
      context: {
        date: report?.date,
        expectedMarketDate: report?.finmindConfirmation?.expectedMarketDate,
        pendingCodes,
        retryCoolingDown: autoConfirmState?.status === 'cooldown',
        nextRetryAt: autoConfirmState?.nextProbeAt,
      },
    }
  }

  // Audit Phase 2A (Codex E3 + F1) — surface accuracyDebriefAudit
  // failure. `provided: true, complied: false` means a debrief was
  // injected into the prompt but the AI did NOT cite a past mistake
  // marker in `## 🎯 明日觀察與操作建議`. Previously the visible UI
  // and PDF both rendered `DD ✓` / `準確性閘門 ✓` ignoring this
  // saved audit. Now route to a distinct gate so the user sees that
  // the AI ignored the required debrief.
  const accuracyDebriefAudit =
    report?.accuracyDebriefAudit && typeof report.accuracyDebriefAudit === 'object'
      ? report.accuracyDebriefAudit
      : null
  // Audit Phase 2A R2 (Codex P2) — flipped the explicit-fail gate to an
  // explicit-pass gate. Previous logic only fired on `complied === false`;
  // `complied: null` / `undefined` / future `partiallyComplied: true` slipped
  // through as passing. Now the gate fires unless `complied === true`.
  if (
    accuracyDebriefAudit &&
    accuracyDebriefAudit.provided === true &&
    accuracyDebriefAudit.complied !== true
  ) {
    return {
      reason: 'accuracy-debrief-ignored',
      resource: 'daily',
      context: {
        date: report?.date,
        citedDates: Array.isArray(accuracyDebriefAudit.citedDates)
          ? accuracyDebriefAudit.citedDates
          : [],
        citedTitles: Array.isArray(accuracyDebriefAudit.citedTitles)
          ? accuracyDebriefAudit.citedTitles
          : [],
      },
    }
  }

  // Audit Phase 2A (Codex D1) — surface conviction gate failure.
  // `stockSignalMeta.convictionGateStatus === 'too-many-high-conviction'`
  // means the AI emitted more than `STOCK_SIGNAL_CONVICTION_HIGH_LIMIT`
  // high-conviction rows. The contract is enforced silently by the
  // batch runner but never surfaced to the user. Route to a gate so
  // the report does not render as FULL with the violation invisible.
  // Audit Phase 2A R2 (Codex P3) — use the canonical helper from
  // `stockSignalContract.js` instead of inlining the magic string.
  // The helper also defaults `convictionGateLimit` to
  // `STOCK_SIGNAL_CONVICTION_HIGH_LIMIT` (not 0), which is the correct
  // fallback when persisted meta omits the limit field.
  const convictionGate = readStockSignalConvictionGateState(report?.stockSignalMeta)
  if (convictionGate.state === 'measured-failed') {
    return {
      reason: 'conviction-gate-failed',
      resource: 'daily',
      context: {
        date: report?.date,
        convictionHighCount: convictionGate.convictionHighCount,
        convictionGateLimit: convictionGate.convictionGateLimit,
      },
    }
  }

  return null
}

export function resolveResearchAccuracyGate({
  results = null,
  dataRefreshRows = [],
  viewMode = 'retail',
} = {}) {
  if (!results || typeof results !== 'object') return null

  const text = [
    toText(results.summary),
    ...(Array.isArray(results.rounds) ? results.rounds.map((round) => round?.content) : []),
  ]
    .filter(Boolean)
    .join('\n')

  if (viewMode === 'insider-compressed' && containsInsiderActionCue(text)) {
    return {
      reason: 'insider-compliance',
      resource: 'research',
      context: {},
    }
  }

  const matchedRow = (Array.isArray(dataRefreshRows) ? dataRefreshRows : []).find(
    (item) => toText(item?.code) && toText(item?.code) === toText(results.code)
  )

  if (matchedRow && readFundamentalFreshness(matchedRow.fundamentalStatus) !== 'fresh') {
    if (matchedRow.degradedReason) {
      return {
        reason: matchedRow.degradedReason,
        resource: 'research',
        context: {
          provider: 'FinMind',
          code: matchedRow.code,
          name: matchedRow.name || results.name,
          fallbackAgeLabel: matchedRow.fallbackAgeLabel,
          fallbackAt: matchedRow.fallbackAt,
        },
      }
    }

    return {
      reason: 'fundamentals-incomplete',
      resource: 'research',
      context: {
        code: matchedRow.code,
        name: matchedRow.name || results.name,
        fundamentalStatus: matchedRow.fundamentalStatus,
        targetStatus: matchedRow.targetStatus,
      },
    }
  }

  return null
}

function readFundamentalFreshness(value = '') {
  const normalized = toText(value).toLowerCase()
  if (!normalized) return 'missing'
  if (['fresh', '新鮮', '已補', 'ok', '正常'].includes(normalized)) return 'fresh'
  if (['aging', 'stale', '有點舊了', '過期'].includes(normalized)) return 'stale'
  if (['missing', '缺失', '缺少', '還在補'].includes(normalized)) return 'missing'
  return normalized
}

export function resolveHoldingsAccuracyGate({ holdingDossiers = [] } = {}) {
  const safeDossiers = Array.isArray(holdingDossiers) ? holdingDossiers.filter(Boolean) : []
  const degraded = safeDossiers
    .map((item) =>
      item?.finmindDegraded && typeof item.finmindDegraded === 'object'
        ? item.finmindDegraded
        : null
    )
    // PD-8: FinMind's scheduled maintenance is not a failed request; it is shown by its own neutral rows
    // and must not raise the gate (the old fallback turned it into a false 「FinMind 本輪查詢逾時」 card)
    .filter((item) => item && item.reason !== FINMIND_MAINTENANCE_REASON)

  const failureRows = buildFinmindFailureRows(safeDossiers)
  if (degraded.length === 0 && failureRows.length === 0) return null

  const authCount = degraded.filter((item) => item.reason === 'auth-required').length
  const quotaCount = degraded.filter((item) => item.reason === 'quota-exceeded').length
  const primary = degraded[0] || null

  return {
    reason:
      authCount > 0
        ? 'auth-required'
        : quotaCount > 0
          ? 'quota-exceeded'
          : failureRows[0]?.reason ||
            (primary?.reason === 'analysis-unavailable' ? 'analysis-unavailable' : 'api-timeout'),
    resource: 'thesis',
    context: {
      provider: 'FinMind',
      failureRows,
      holdingCount: safeDossiers.length,
      fallbackAgeLabel: primary?.fallbackAgeLabel || '',
      fallbackAt: primary?.fallbackAt || null,
    },
  }
}

export function resolveDashboardAccuracyGate({ holdingDossiers = [], dataRefreshRows = [] } = {}) {
  const safeDossiers = Array.isArray(holdingDossiers) ? holdingDossiers.filter(Boolean) : []
  if (safeDossiers.length === 0) return null

  const freshness = safeDossiers.map((item) =>
    readFundamentalFreshness(item?.freshness?.fundamentals)
  )
  const missingCount = freshness.filter((status) => status === 'missing').length
  const staleCount = freshness.filter((status) => status === 'stale' || status === 'aging').length
  const blockedCount = missingCount + staleCount

  if (blockedCount !== safeDossiers.length) return null

  const degradedRows = (Array.isArray(dataRefreshRows) ? dataRefreshRows : []).filter(
    (item) => toText(item?.degradedReason) && item.degradedReason !== FINMIND_MAINTENANCE_REASON
  )
  const failureRows = buildFinmindFailureRows(safeDossiers)
  if (degradedRows.length > 0 || failureRows.length > 0) {
    const authCount = degradedRows.filter((item) => item.degradedReason === 'auth-required').length
    const quotaCount = degradedRows.filter(
      (item) => item.degradedReason === 'quota-exceeded'
    ).length
    return {
      reason:
        authCount > 0
          ? 'auth-required'
          : quotaCount > 0
            ? 'quota-exceeded'
            : failureRows[0]?.reason ||
              (degradedRows.some((row) => row.degradedReason === 'analysis-unavailable')
                ? 'analysis-unavailable'
                : 'api-timeout'),
      resource: 'dashboard',
      context: {
        provider: 'FinMind',
        failureRows: buildFinmindFailureRows(safeDossiers),
        holdingCount: safeDossiers.length,
        pendingCount: Array.isArray(dataRefreshRows) ? dataRefreshRows.length : 0,
        fallbackAgeLabel: degradedRows[0]?.fallbackAgeLabel || '',
        fallbackAt: degradedRows[0]?.fallbackAt || null,
      },
    }
  }

  return {
    reason: missingCount > 0 ? 'fundamentals-incomplete' : 'stale-data',
    resource: 'dashboard',
    context: {
      holdingCount: safeDossiers.length,
      pendingCount: Array.isArray(dataRefreshRows) ? dataRefreshRows.length : 0,
    },
  }
}

function resolveTextEntryAccuracyGate({
  text = '',
  error = '',
  resource = 'thesis',
  viewMode = 'retail',
  context = {},
} = {}) {
  const normalizedText = toText(text)
  // P5 #3 R2 (Codex R1 P1 + P1): pass raw error to the classifier so it
  // can read structured `status` / `code` fields; pre-R2 we stringified
  // via `toText()` which lost the structure and forced everything to
  // `analysis-unavailable`. Also flip precedence — hard errors (timeout/
  // auth/quota) MUST gate even when text is non-empty (pre-R2 only
  // gated when text was empty, so a populated-but-stale card silenced
  // the timeout signal).
  const hasError = Boolean(toErrorText(error))

  // Insider compliance wins above all — it's mandatory regardless of error.
  if (viewMode === 'insider-compressed' && containsInsiderActionCue(normalizedText)) {
    return {
      reason: 'insider-compliance',
      resource,
      context,
    }
  }

  if (hasError) {
    return {
      reason: classifyAccuracyGateReasonFromError(error),
      resource,
      context,
    }
  }

  return null
}

export function resolveDetailSummaryAccuracyGate({
  summary = '',
  error = '',
  viewMode = 'retail',
  context = {},
} = {}) {
  return resolveTextEntryAccuracyGate({
    text: summary,
    error,
    resource: 'detail',
    viewMode,
    context,
  })
}

/**
 * Resolve the AccuracyGate verdict for a "tomorrow actions" surface.
 *
 * `actions` accepts three shapes (P5 #3 Codex R0 design discovery):
 *   1. Object-array (legacy): `[{title, label, body, reason, action}, ...]`
 *   2. `tomorrowActionCard` shape: `{ title?, summary?, immediateActions: string[],
 *      watchlist: string[], notes: string[], sourceSection? }`
 *   3. Plain string / null
 *
 * The card shape is what `dailyAnalysisRuntime.js:2111-2201` produces via
 * `## 明日觀察與操作建議` extraction and what `RitualModeCard.jsx`
 * renders. Pre-P5 #3 the resolver mapped `item?.title/body/action` over
 * string entries → empty text → false negatives on AI-error gating.
 */
export function resolveTomorrowActionsAccuracyGate({
  actions = [],
  error = '',
  viewMode = 'retail',
  context = {},
} = {}) {
  const text = buildTomorrowActionsText(actions)
  return resolveTextEntryAccuracyGate({
    text,
    error,
    resource: 'tomorrow',
    viewMode,
    context,
  })
}

function buildTomorrowActionsText(actions) {
  if (actions == null) return ''
  if (typeof actions === 'string') return actions
  // tomorrowActionCard object shape.
  if (!Array.isArray(actions) && typeof actions === 'object') {
    const parts = []
    if (actions.title) parts.push(String(actions.title))
    if (actions.summary) parts.push(String(actions.summary))
    if (actions.sourceSection) parts.push(String(actions.sourceSection))
    for (const key of ['immediateActions', 'watchlist', 'notes']) {
      const list = Array.isArray(actions[key]) ? actions[key] : []
      for (const item of list) {
        if (item == null) continue
        if (typeof item === 'string') parts.push(item)
        else if (typeof item === 'object') {
          parts.push(
            [item.title, item.label, item.body, item.reason, item.action].filter(Boolean).join(' ')
          )
        }
      }
    }
    return parts.filter(Boolean).join('\n')
  }
  // Legacy object-array shape (each item has title/body/etc.) AND
  // tolerant string-array — mixed support.
  if (Array.isArray(actions)) {
    return actions
      .map((item) => {
        if (item == null) return ''
        if (typeof item === 'string') return item
        if (typeof item === 'object') {
          return [item.title, item.label, item.body, item.reason, item.action]
            .filter(Boolean)
            .join(' ')
        }
        return String(item)
      })
      .filter(Boolean)
      .join('\n')
  }
  return toText(actions)
}

export function resolveWeeklyPdfNarrativeAccuracyGate({
  narrative = '',
  error = '',
  viewMode = 'retail',
  context = {},
} = {}) {
  return resolveTextEntryAccuracyGate({
    text: narrative,
    error,
    resource: 'weekly',
    viewMode,
    context,
  })
}
