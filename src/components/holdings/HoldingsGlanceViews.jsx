// @ts-check
import { roundReturnPctForDisplay } from '../../lib/holdingMath.js'
import { useMemo, useState } from 'react'
import { AsOfLabel } from '../common/AsOfLabel.jsx'
import {
  buildHoldingGlanceRows,
  collectDangerHoldings,
  formatSignedMoney,
  formatSignedPct,
  normalizeHoldingCode,
  resolveChampionHolding,
} from '../../lib/holdingsGlanceMetrics.js'
import { isMissingPriceLike, MISSING_METRIC_LABEL } from '../../lib/holdingDisplayMetrics.js'
import { hasDayQuote, summarizeDayValuation } from '../../lib/dayValuation.js'
import { formatStalePriceSuffix } from '../../lib/asOfPresentation.js'
import { STOP_LOSS_RULE_LABEL } from '../../lib/stopLossState.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'

const SPECTRUM_TAP_TARGET_SIZE_PX = 44
const SPECTRUM_TAP_TARGET_GAP_PX = 4

function isTodayMode(metricMode) {
  return metricMode === 'today' || metricMode === 'daily'
}

function signedPctCompact(value) {
  const number = roundForSignedDisplay(value, 1) ?? 0
  // 2026-06-02 W1-D-sign: 0 must carry '+' to match canonical
  // formatSignedPct semantic (zero treated as non-negative).
  const sign = number >= 0 ? '+' : '-'
  return `${sign}${Math.abs(number).toFixed(1)}%`
}

function formatPlainNumber(value) {
  return Math.abs(roundDecimal(toNullableNumber(value) ?? 0, 0)).toLocaleString('zh-TW')
}

function formatSignedPlainMoney(value) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  const abs = Math.abs(number)
  const usesDecimals = abs > 0 && abs < 1
  const signed = roundForSignedDisplay(number, usesDecimals ? 2 : 0) ?? 0
  const sign = signed >= 0 ? '+' : '-'
  const formatted = usesDecimals
    ? Math.abs(signed).toLocaleString('zh-TW', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    : Math.abs(signed).toLocaleString('zh-TW')
  return `${sign}${formatted}`
}

function formatCompactWan(value, signed = false) {
  const number = toNullableNumber(value)
  if (number == null) return '—'
  if (Math.abs(number) < 10000) {
    return signed ? formatSignedPlainMoney(number) : formatPlainNumber(number)
  }
  const wan = roundForSignedDisplay(number / 10000, 1) ?? 0
  const sign = signed ? (wan >= 0 ? '+' : '-') : ''
  const formatted = Math.abs(wan).toLocaleString('zh-TW', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
  return `${sign}${formatted}萬`
}

function formatSignedPlainPct(value) {
  // Round before choosing the sign so a fractionally-negative percent that rounds to 0.0 renders "+0.0%",
  // not a misleading "-0.0" (SCAN-R4 signed-zero root cause).
  const number = roundForSignedDisplay(value, 1)
  if (number == null) return MISSING_METRIC_LABEL
  const sign = number >= 0 ? '+' : '-'
  return `${sign}${Math.abs(number).toFixed(1)}%`
}

function getNullableMetricPnl(row) {
  return parseFormattedNumber(row?.metric?.pnl)
}

function getNullableMetricPct(row) {
  return parseFormattedNumber(row?.metric?.pct)
}

function getMetricPct(row) {
  return getNullableMetricPct(row) ?? 0
}

function comparePctAsc(left, right) {
  const leftPct = left?.metric?.pct
  const rightPct = right?.metric?.pct
  const leftHasPct = Number.isFinite(leftPct)
  const rightHasPct = Number.isFinite(rightPct)
  if (leftHasPct && rightHasPct && leftPct !== rightPct) return leftPct - rightPct
  if (leftHasPct !== rightHasPct) return leftHasPct ? -1 : 1
  return String(left?.code || '').localeCompare(String(right?.code || ''), 'zh-Hant')
}

function comparePnlDesc(left, right) {
  const leftPnl = left?.metric?.pnl
  const rightPnl = right?.metric?.pnl
  const leftHasPnl = Number.isFinite(leftPnl)
  const rightHasPnl = Number.isFinite(rightPnl)
  if (leftHasPnl && rightHasPnl && leftPnl !== rightPnl) return rightPnl - leftPnl
  if (leftHasPnl !== rightHasPnl) return leftHasPnl ? -1 : 1
  return String(left?.code || '').localeCompare(String(right?.code || ''), 'zh-Hant')
}

function openHolding(onOpenDetail, code) {
  const normalizedCode = normalizeHoldingCode(code)
  if (!normalizedCode || typeof onOpenDetail !== 'function') return
  onOpenDetail(normalizedCode)
}

function resolveTone(row, championCode, dangerCodes) {
  if (dangerCodes.has(row.code)) return 'danger'
  if (row.code === championCode) return 'champ'
  const pnl = getNullableMetricPnl(row)
  if (pnl == null) return 'flat'
  if (pnl > 0) return 'pos'
  if (pnl < 0) return 'neg'
  return 'flat'
}

// Exported for the ROOT-A missing-data fidelity test (it's the default glance view).
export function SpectrumView({
  rows = [],
  holdings = [],
  dailyReport = null,
  metricMode = 'cumulative',
  allQuotesStale = false,
  onOpenDetail = () => {},
  registerDetailTriggerRef = () => () => {},
}) {
  const isMobile = useIsMobile()
  const [hoveredCode, setHoveredCode] = useState('')
  const [selectedMobileCode, setSelectedMobileCode] = useState('')
  const sortedRows = useMemo(() => [...rows].sort(comparePctAsc), [rows])
  const champion = resolveChampionHolding(holdings, metricMode, dailyReport)
  const dangerCodes = allQuotesStale
    ? new Set()
    : new Set(
        collectDangerHoldings(holdings)
          .map((item) => normalizeHoldingCode(item?.code))
          .filter(Boolean)
      )
  const championCode = normalizeHoldingCode(champion?.code)
  const maxMarket = Math.max(0, ...sortedRows.map((row) => toNullableNumber(row.marketValue) ?? 0))
  const maxDailyPct = Math.max(0, ...sortedRows.map((row) => Math.abs(getMetricPct(row))))
  const cap = isTodayMode(metricMode) && maxDailyPct > 0 ? maxDailyPct * 1.08 : 45
  const half = 140
  const spectrumTrackMinWidth =
    SPECTRUM_TAP_TARGET_SIZE_PX +
    Math.max(0, sortedRows.length - 1) * (SPECTRUM_TAP_TARGET_SIZE_PX + SPECTRUM_TAP_TARGET_GAP_PX)

  return (
    <>
      {isMobile && (
        <div
          className="caps holdings-glance-spectrum-hint"
          data-testid="holdings-glance-spectrum-hint"
        >
          點一根看名稱，再點一次打開
        </div>
      )}
      <div
        className="holdings-glance-surface holdings-glance-spectrum"
        data-testid="holdings-glance-spectrum"
        style={{ '--spectrum-half': `${half}px`, '--spectrum-height': `${half * 2 + 76}px` }}
      >
        <div
          className="holdings-glance-spectrum-track"
          data-testid="holdings-glance-spectrum-track"
          style={{ minWidth: `${spectrumTrackMinWidth}px` }}
        >
          <div className="holdings-glance-spectrum-baseline" aria-hidden="true">
            <span className="caps holdings-glance-spectrum-balance">損益平衡</span>
            <span className="caps holdings-glance-spectrum-up">↑ 賺</span>
            <span className="caps holdings-glance-spectrum-down">↓ 賠</span>
          </div>
          {sortedRows.map((row, index) => {
            // ROOT-A: a holding whose quote the feed missed has metric.pct/pnl = null.
            // getMetricPct/Pnl coerce that to 0, which would render a fake "+0.0% ↑賺"
            // on the break-even line (the default Spectrum view's most-prominent lie) —
            // the sibling AgateRow already shows "—" for the same null row.
            const nullablePct = getNullableMetricPct(row)
            const nullablePnl = getNullableMetricPnl(row)
            const hasData = nullablePct != null
            const pct = getMetricPct(row)
            const up = pct >= 0
            const ratio = sortedRows.length > 1 ? index / (sortedRows.length - 1) : 0.5
            const x = 3 + ratio * 94
            const itemEdgeInset = SPECTRUM_TAP_TARGET_SIZE_PX / 2
            const leftInset = itemEdgeInset - ratio * SPECTRUM_TAP_TARGET_SIZE_PX
            const len = Math.min(1, Math.abs(pct) / Math.max(cap, 1)) * half * 0.9
            const marketRatio =
              maxMarket > 0
                ? Math.sqrt(toNullableNumber(row.marketValue) ?? 0) / Math.sqrt(maxMarket)
                : 0
            const width = 3 + marketRatio * 8
            const tone = resolveTone(row, championCode, dangerCodes)
            const showCallout = isMobile
              ? selectedMobileCode === row.code
              : tone === 'champ' || tone === 'danger' || hoveredCode === row.code
            const align = x > 84 ? 'right' : x < 16 ? 'left' : 'center'
            const calloutTop = up
              ? Math.max(0, half - len - 44)
              : Math.min(half * 2 + 30, half + len + 12)
            const today = isTodayMode(metricMode)
            const compactPct = today ? nullablePct : roundReturnPctForDisplay(nullablePct, 1)
            const formattedPnl = formatSignedMoney(
              today && Math.abs(nullablePnl) < 1 ? nullablePnl : roundDecimal(nullablePnl, 0)
            )
            const formattedPct = formatSignedPct(
              today ? nullablePct : roundReturnPctForDisplay(nullablePct, 2)
            )
            const staleLabel =
              !isMissingPriceLike(row.holding) && !hasDayQuote(row.holding)
                ? formatStalePriceSuffix(row.holding?.asOf)
                : ''

            return (
              <button
                key={row.code}
                type="button"
                className="holdings-glance-spectrum-item"
                data-testid={`holdings-glance-spectrum-bar-${row.code}`}
                data-code={row.code}
                data-tone={tone}
                data-missing={hasData ? undefined : 'true'}
                aria-label={`${row.name} ${row.code} · ${formattedPnl} · ${formattedPct}${staleLabel}`}
                aria-pressed={isMobile ? selectedMobileCode === row.code : undefined}
                ref={registerDetailTriggerRef(row.code)}
                onMouseEnter={() => setHoveredCode(row.code)}
                onMouseLeave={() => setHoveredCode('')}
                onFocus={() => setHoveredCode(row.code)}
                onBlur={() => setHoveredCode('')}
                onClick={() => {
                  if (isMobile && selectedMobileCode !== row.code) {
                    setSelectedMobileCode(row.code)
                    return
                  }
                  openHolding(onOpenDetail, row.code)
                }}
                style={{
                  '--bar-left':
                    sortedRows.length === 1 ? '50%' : `calc(${ratio * 100}% + ${leftInset}px)`,
                  '--bar-top': `${up ? half - len : half}px`,
                  '--bar-height': `${len}px`,
                  '--bar-width': `${width}px`,
                  '--dot-top': `${(up ? half - len : half + len) - 3}px`,
                  '--callout-top': `${calloutTop}px`,
                  '--callout-transform':
                    align === 'right'
                      ? 'translateX(-100%)'
                      : align === 'left'
                        ? 'none'
                        : 'translateX(-50%)',
                  '--callout-align': align,
                }}
              >
                <span className="holdings-glance-spectrum-bar" aria-hidden="true" />
                <span className="holdings-glance-spectrum-dot" aria-hidden="true" />
                <span
                  className={
                    showCallout
                      ? 'holdings-glance-spectrum-callout is-visible'
                      : 'holdings-glance-spectrum-callout'
                  }
                >
                  <span className="serif holdings-glance-spectrum-callout-name">
                    {row.name.length > 5 ? row.name.slice(0, 5) : row.name}
                    {tone === 'danger' && (
                      <span
                        className="caps holdings-glance-danger-chip"
                        title={STOP_LOSS_RULE_LABEL}
                      >
                        停損
                      </span>
                    )}
                  </span>
                  <span className="num holdings-glance-spectrum-callout-pct">
                    {compactPct != null
                      ? nullablePnl == null
                        ? signedPctCompact(compactPct)
                        : nullablePnl === 0
                          ? '0.0% 打平'
                          : `${signedPctCompact(compactPct)} ${nullablePnl > 0 ? '↑賺' : '↓賠'}`
                      : '—'}
                    {staleLabel}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

function AgateHead() {
  return (
    <div className="holdings-glance-agate-head" role="row">
      {['代碼', '名稱', '市值', '損益', '報酬'].map((label, index) => (
        <span key={label} className="caps" style={{ textAlign: index >= 2 ? 'right' : 'left' }}>
          {label}
        </span>
      ))}
    </div>
  )
}

function AgateRow({
  row,
  isDanger = false,
  compactNumbers = false,
  onOpenDetail,
  registerDetailTriggerRef,
}) {
  const today = isTodayMode(row.metric.mode)
  const rawPnl = getNullableMetricPnl(row)
  const pnl = today && Math.abs(rawPnl) < 1 ? rawPnl : roundDecimal(rawPnl, 0)
  const pct = getNullableMetricPct(row)
  const positive = pnl != null && pnl > 0
  const danger = Boolean(isDanger)
  const tone = danger ? 'danger' : pnl == null || pnl === 0 ? 'flat' : positive ? 'pos' : 'neg'
  const staleSuffix =
    !isMissingPriceLike(row.holding) && !hasDayQuote(row.holding)
      ? formatStalePriceSuffix(row.holding?.asOf)
      : ''
  const marketText =
    row.marketValue == null
      ? '—'
      : compactNumbers
        ? formatCompactWan(row.marketValue, false)
        : formatPlainNumber(row.marketValue)
  const pnlText = compactNumbers ? formatCompactWan(pnl, true) : formatSignedPlainMoney(pnl)

  return (
    <button
      type="button"
      className="holdings-glance-agate-row"
      data-testid={`holdings-glance-agate-row-${row.code}`}
      data-code={row.code}
      data-tone={tone}
      aria-label={`${row.name} ${row.code} · ${formatSignedMoney(pnl)} · ${formatSignedPct(today ? pct : roundReturnPctForDisplay(pct, 2))}`}
      ref={registerDetailTriggerRef(row.code)}
      onClick={() => openHolding(onOpenDetail, row.code)}
    >
      <span className="num holdings-glance-agate-code">{row.code}</span>
      <span className="serif holdings-glance-agate-name">
        <span className="holdings-glance-agate-name-text">{row.name}</span>
        {danger && (
          <span className="caps holdings-glance-danger-chip" title={STOP_LOSS_RULE_LABEL}>
            停損
          </span>
        )}
        {staleSuffix && (
          <span
            className="caps holdings-glance-agate-stale"
            style={{ marginLeft: 6, color: 'var(--iron, #6b7672)' }}
          >
            {staleSuffix}
          </span>
        )}
      </span>
      <span className="num holdings-glance-agate-market">{marketText}</span>
      <span className="num holdings-glance-agate-pnl">{pnlText}</span>
      <span className="num holdings-glance-agate-pct">
        {formatSignedPlainPct(today ? pct : roundReturnPctForDisplay(pct, 1))}
      </span>
    </button>
  )
}

function AgateView({
  rows = [],
  holdings = [],
  metricMode = 'cumulative',
  allQuotesStale = false,
  onOpenDetail = () => {},
  registerDetailTriggerRef = () => () => {},
}) {
  const isMobile = useIsMobile()
  const sortedRows = useMemo(() => [...rows].sort(comparePnlDesc), [rows])
  const half = Math.ceil(sortedRows.length / 2)
  const columns = [sortedRows.slice(0, half), sortedRows.slice(half)]
  const dangerCodes = allQuotesStale
    ? new Set()
    : new Set(
        collectDangerHoldings(holdings)
          .map((item) => normalizeHoldingCode(item?.code))
          .filter(Boolean)
      )
  const valuation = summarizeDayValuation(holdings)
  const quotedRows = sortedRows.filter(
    (row) => !isMissingPriceLike(row.holding) && hasDayQuote(row.holding)
  )
  const pricedCount = quotedRows.length
  const marketTotal = sortedRows.length > 0 ? valuation.totalValue : null
  const todayMode = isTodayMode(metricMode)
  const todayQuotedPnlValues = sortedRows
    .filter((row) => hasDayQuote(row.holding))
    .map(getNullableMetricPnl)
    .filter((pnl) => pnl != null)
  const pnlTotal = todayMode
    ? todayQuotedPnlValues.length > 0
      ? todayQuotedPnlValues.reduce((sum, pnl) => sum + pnl, 0)
      : null
    : sortedRows.length > 0
      ? valuation.totalPnl
      : null
  const hasPnlTotal = pnlTotal != null
  const hasIncompletePriceCoverage = valuation.leftOutCount > 0 || pricedCount < sortedRows.length
  const hasIncompletePnlCoverage = todayMode
    ? todayQuotedPnlValues.length < sortedRows.length
    : hasIncompletePriceCoverage || valuation.hasIncompletePnl
  const missingCostQuotedCount = valuation.missingCostHoldings.filter(
    (row) => !isMissingPriceLike(row) && hasDayQuote(row)
  ).length
  const cumulativePnlCount = Math.max(0, pricedCount - missingCostQuotedCount)
  const coverageParts = [
    hasIncompletePriceCoverage
      ? `已定價 ${pricedCount}/${sortedRows.length} 檔 · 只算有報價的`
      : null,
    todayMode && todayQuotedPnlValues.length !== pricedCount
      ? `損益可計 ${todayQuotedPnlValues.length}/${sortedRows.length} 檔`
      : !todayMode && cumulativePnlCount !== pricedCount
        ? `損益可計 ${cumulativePnlCount}/${sortedRows.length} 檔`
        : null,
  ].filter(Boolean)

  return (
    <div
      className="holdings-glance-surface holdings-glance-agate"
      data-testid="holdings-glance-agate"
    >
      <div className="holdings-glance-agate-col" data-testid="holdings-glance-agate-left">
        <AgateHead />
        {columns[0].map((row) => (
          <AgateRow
            key={row.code}
            row={row}
            isDanger={dangerCodes.has(row.code)}
            compactNumbers={isMobile}
            onOpenDetail={onOpenDetail}
            registerDetailTriggerRef={registerDetailTriggerRef}
          />
        ))}
      </div>
      <div className="holdings-glance-agate-divider" aria-hidden="true" />
      <div className="holdings-glance-agate-col" data-testid="holdings-glance-agate-right">
        <AgateHead />
        {columns[1].map((row) => (
          <AgateRow
            key={row.code}
            row={row}
            isDanger={dangerCodes.has(row.code)}
            compactNumbers={isMobile}
            onOpenDetail={onOpenDetail}
            registerDetailTriggerRef={registerDetailTriggerRef}
          />
        ))}
      </div>
      <div className="holdings-glance-agate-footer" data-testid="holdings-glance-agate-footer">
        {coverageParts.length > 0 && (
          <div
            className="holdings-glance-agate-coverage"
            data-testid="holdings-glance-agate-coverage"
          >
            <span className="caps">{coverageParts.join(' · ')}</span>
          </div>
        )}
        <div>
          <span className="caps">{hasIncompletePriceCoverage ? '已知市值' : '合計市值'}</span>
          <span className="num">
            {marketTotal == null ? MISSING_METRIC_LABEL : `$${formatPlainNumber(marketTotal)}`}
          </span>
        </div>
        <div>
          <span className="caps">{hasIncompletePnlCoverage ? '已知損益' : '合計損益'}</span>
          <span
            className={
              hasPnlTotal ? (/** @type {number} */ (pnlTotal) >= 0 ? 'num pos' : 'num neg') : 'num'
            }
          >
            {hasPnlTotal ? formatSignedMoney(pnlTotal) : MISSING_METRIC_LABEL}
          </span>
        </div>
      </div>
    </div>
  )
}

export function HoldingsGlanceViews({
  viewMode = 'spectrum',
  holdings = [],
  dailyReport = null,
  metricMode = 'cumulative',
  portfolioTotalValue = 0,
  dossierByCode = new Map(),
  resolvedTradingDay = null,
  isFallback = false,
  fallbackLag = null,
  allQuotesStale = false,
  onOpenDetail = () => {},
  registerDetailTriggerRef = () => () => {},
}) {
  const rows = useMemo(
    () =>
      buildHoldingGlanceRows({
        holdings,
        dailyReport,
        metricMode,
        portfolioTotalValue,
        dossierByCode,
      }),
    [dailyReport, dossierByCode, holdings, metricMode, portfolioTotalValue]
  )

  const isIntraday = useMemo(() => summarizeDayValuation(holdings).isIntraday, [holdings])

  if (rows.length === 0) {
    return (
      <div className="holdings-glance-empty" data-testid="holdings-glance-empty">
        目前沒有符合的持股
      </div>
    )
  }

  const withAsOf = (content) =>
    isTodayMode(metricMode) && resolvedTradingDay ? (
      <>
        <div className="holdings-glance-as-of caps" data-testid="holdings-glance-as-of">
          <AsOfLabel
            resolvedTradingDay={resolvedTradingDay}
            isFallback={isFallback}
            fallbackLag={fallbackLag}
          />
          {isIntraday ? ' 盤中' : null}
        </div>
        {content}
      </>
    ) : (
      content
    )

  if (viewMode === 'agate' || viewMode === 'broadsheet') {
    return withAsOf(
      <AgateView
        rows={rows}
        holdings={holdings}
        metricMode={metricMode}
        allQuotesStale={allQuotesStale}
        onOpenDetail={onOpenDetail}
        registerDetailTriggerRef={registerDetailTriggerRef}
      />
    )
  }

  return withAsOf(
    <SpectrumView
      rows={rows}
      holdings={holdings}
      dailyReport={dailyReport}
      metricMode={metricMode}
      allQuotesStale={allQuotesStale}
      onOpenDetail={onOpenDetail}
      registerDetailTriggerRef={registerDetailTriggerRef}
    />
  )
}
