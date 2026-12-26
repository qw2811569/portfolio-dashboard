// @ts-check
import {
  TARGET_PRICE_STALE_DAYS,
  formatTargetPriceStaleLabel,
  readTargetEligibility,
  formatTargetReportDay,
  targetCompositionLabel,
  targetConsensusLabel,
  formatStatisticSourceLabel,
  formatStatisticNumber,
  isFutureTargetReportDay,
} from '../../lib/targetEligibility.js'
import { resolveOperationalTarget, computeTargetConsensus } from '../../lib/targetConsensus.js'
import { resolvePersonalTarget } from '../../lib/targetProvenance.js'
import { sanitizeHref } from '../../lib/safeHref.js'
import { C, alpha } from '../../theme.js'
import { DataError, SoftMessage, StaleBadge } from '../common/index.js'
import { renderTextWithNoWrapDates } from '../common/targetDateFormat.jsx'
import { useHoldingValuation } from '../../hooks/useHoldingValuation.js'
import { formatStaleBadgeRelativeLabel } from '../../lib/staleBadge.js'
import { getViewModeComplianceMessage, isViewModeEnabled } from '../../lib/viewModeContract.js'
import { normalizeDataError } from '../../lib/dataError.js'
import { roundForSignedDisplay, toNullableNumber } from '../../lib/numericUtils.js'

/**
 * @deprecated Sprint C / B11 (2026-05-11): canonical drawer is now
 * `HoldingDetailPane`. This pane stays mounted for screenshot tests and the
 * "drill" fallback path, but new wiring should use `HoldingDetailPane` +
 * `useHoldingValuation` directly (the latter was extracted from this file).
 * Plan to delete once `HoldingDetailPane` reaches feature parity.
 */

// valuationCache moved to src/hooks/useHoldingValuation.js · Sprint C / B11.

/**
 * @typedef {{ [key: string]: unknown }} UnknownRecord
 */

/**
 * @typedef {Error & { status?: number }} ErrorWithStatus
 */

/**
 * @typedef {object} HoldingLike
 * @property {string} [code]
 * @property {string} [type]
 * @property {number | string} [price]
 * @property {number | string} [currentPrice]
 * @property {number | null | undefined} [qty]
 * @property {string} [name]
 */

/**
 * @typedef {object} DossierPillar
 * @property {string} [id]
 * @property {string} [label]
 * @property {string} [text]
 * @property {string} [status]
 */

/**
 * @typedef {object} DossierThesis
 * @property {string} [statement]
 * @property {string} [reason]
 * @property {string} [summary]
 * @property {string} [text]
 * @property {string} [expectation]
 * @property {number | string} [targetPrice]
 * @property {string} [createdAt]
 * @property {string} [updatedAt]
 * @property {DossierPillar[]} [pillars]
 */

/**
 * @typedef {object} DossierFinmind
 * @property {string | null} [fallbackAt]
 * @property {string | null} [staleCopy]
 */

/**
 * @typedef {object} HoldingDossierLike
 * @property {string} [targetSource]
 * @property {DossierThesis} [thesis]
 * @property {UnknownRecord} [position]
 * @property {number | string} [currentPrice]
 * @property {UnknownRecord[]} [targets]
 * @property {UnknownRecord} [targetAggregate]
 * @property {UnknownRecord} [stockMeta]
 * @property {UnknownRecord} [fundamentals]
 * @property {UnknownRecord} [freshness]
 * @property {DossierFinmind} [finmindDegraded]
 * @property {UnknownRecord} [targetFetchError]
 */

/**
 * @typedef {object} TonePillProps
 * @property {'positive' | 'warning' | 'negative' | 'muted'} [tone]
 * @property {unknown} [children]
 */

/**
 * @typedef {object} ValuationCardProps
 * @property {HoldingLike} holding
 * @property {HoldingDossierLike} dossier
 */

/**
 * @typedef {object} TargetCardProps
 * @property {HoldingLike} holding
 * @property {HoldingDossierLike} dossier
 * @property {((code: string, value: number) => void) | null} [onConfirmPersonalTarget]
 */

/**
 * @typedef {object} FreshnessCardProps
 * @property {HoldingDossierLike} dossier
 * @property {HoldingLike} holding
 */

/**
 * @typedef {object} ThesisCardProps
 * @property {HoldingDossierLike} dossier
 */

/**
 * @typedef {object} CompressedHoldingPaneProps
 * @property {HoldingLike} holding
 * @property {HoldingDossierLike} dossier
 * @property {string} viewMode
 */

/**
 * @typedef {object} HoldingDrillPaneProps
 * @property {HoldingLike} holding
 * @property {HoldingDossierLike | null} [dossier]
 * @property {'retail' | 'professional' | string} [viewMode]
 * @property {((code: string, value: number) => void) | null} [onConfirmPersonalTarget]
 */

const panelCard = {
  background: C.card,
  border: `1px solid ${C.border}`,
  borderRadius: 12,
  padding: '12px 12px 8px',
  boxShadow: `${C.insetLine}, ${C.shadow}`,
  minHeight: 122,
}

const eyebrow = {
  fontSize: 11,
  color: C.textMute,
  letterSpacing: '0.18em',
  fontWeight: 700,
  marginBottom: 8,
}

const pillTone = {
  positive: { color: C.up, background: C.upBg, border: alpha(C.up, '28') },
  warning: { color: C.amber, background: alpha(C.amber, '12'), border: alpha(C.amber, '30') },
  negative: { color: C.down, background: C.downBg, border: alpha(C.down, '30') },
  muted: {
    color: C.textMute,
    background: alpha(C.textMute, '10'),
    border: alpha(C.textMute, '22'),
  },
}

const pillarTone = {
  intact: { dot: C.up, label: '維持' },
  weakened: { dot: C.amber, label: '轉弱' },
  broken: { dot: C.down, label: '失真' },
}

/**
 * @param {unknown} value
 * @param {{ digits?: number, fallback?: string }} [options]
 * @returns {string}
 */
function formatCurrency(value, { digits = 0, fallback = '—' } = {}) {
  const number = toNullableNumber(value)
  if (number == null) return fallback
  return `${number.toLocaleString('zh-TW', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })} 元`
}

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string | null}
 */
function formatPercent(value, digits = 1) {
  const number = toNullableNumber(value)
  if (number == null) return null
  const rounded = roundForSignedDisplay(number, digits) ?? 0
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDateLabel(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return raw.slice(0, 10).replace(/-/g, '/')
  return parsed.toISOString().slice(0, 10).replace(/-/g, '/')
}

/**
 * @param {unknown} value
 * @returns {'broken' | 'weakened' | 'intact'}
 */
function normalizePillarStatus(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()

  if (['broken', 'invalidated'].includes(normalized)) return 'broken'
  if (['watch', 'behind', 'weakened'].includes(normalized)) return 'weakened'
  return 'intact'
}

/**
 * @param {unknown} source
 * @returns {string}
 */
function resolveTargetSourceLabel(source) {
  const normalized = String(source || '')
    .trim()
    .toLowerCase()

  if (normalized === 'per-band') return '歷史 PER 區間'
  if (normalized === 'cnyes') return 'Cnyes 共識'
  if (normalized === 'cmoney') return 'CMoney 投顧'
  if (normalized === 'gemini') return 'AI 搜尋整理'
  if (normalized === 'analyst' || normalized === 'analyst-reports') return '券商報告'
  if (normalized === 'seed') return '手動 dossier'
  return ''
}

/**
 * @param {HoldingLike | null | undefined} holding
 * @param {HoldingDossierLike | null | undefined} dossier
 * @returns {number | null}
 */
function getCurrentPrice(holding, dossier) {
  return toNullableNumber(
    holding?.price ?? holding?.currentPrice ?? dossier?.position?.price ?? dossier?.currentPrice
  )
}

/**
 * @param {DossierThesis | null | undefined} thesis
 * @returns {string}
 */
function getThesisStatement(thesis) {
  return String(
    thesis?.statement ||
      thesis?.reason ||
      thesis?.summary ||
      thesis?.text ||
      thesis?.expectation ||
      ''
  )
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param {HoldingDossierLike | null | undefined} dossier
 * @returns {{ kind: string, label: string, firm: string, target: number | null, reportsCount: number | null, date: unknown } | null}
 */
// Sprint C / B11 (2026-05-11): useHoldingValuation hook + module-level
// valuationCache moved to src/hooks/useHoldingValuation.js so the canonical
// HoldingDetailPane drawer can share the same fetch path.

/**
 * @param {TonePillProps} props
 * @returns {unknown}
 */
function TonePill(props) {
  const { tone = 'muted', children } = props
  const meta = pillTone[tone] || pillTone.muted

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        border: `1px solid ${meta.border}`,
        background: meta.background,
        color: C.text,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 11,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 700,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
      }}
    >
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <span aria-hidden="true" style={{ color: meta.color, fontSize: 12 }}>
        {tone === 'positive' ? '▼' : tone === 'negative' ? '▲' : tone === 'warning' ? '▲' : '•'}
      </span>
      <span>{children}</span>
    </span>
  )
}

/**
 * @returns {unknown}
 */
function ValuationSkeleton() {
  return (
    <div style={panelCard}>
      <div style={eyebrow}>估值區間</div>
      <div
        aria-label="估值載入中"
        style={{
          display: 'grid',
          gap: 8,
        }}
      >
        {[68, 100, 84].map((width, index) => (
          <div
            key={index}
            style={{
              width: `${width}%`,
              height: 10,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              background: alpha(C.textMute, '14'),
            }}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * @param {ThesisCardProps} props
 * @returns {unknown}
 */
function ThesisCard(props) {
  const { dossier } = props
  const thesis = dossier?.thesis
  const statement = getThesisStatement(thesis)
  const pillars = Array.isArray(thesis?.pillars)
    ? thesis.pillars
        .map((pillar, index) => ({
          id:
            pillar?.id || pillar?.label || pillar?.text || `${pillar?.status || 'pillar'}-${index}`,
          label: String(pillar?.label || pillar?.text || '').trim(),
          status: normalizePillarStatus(pillar?.status),
        }))
        .filter((pillar) => pillar.label)
        .slice(0, 3)
    : []
  const hasThesis = Boolean(statement || pillars.length > 0)

  if (!hasThesis) return null

  return (
    <div style={{ ...panelCard, minHeight: 148 }}>
      <div style={eyebrow}>當初買進理由</div>
      {statement ? (
        <p
          style={{
            margin: 0,
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.6,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
          }}
        >
          {statement}
        </p>
      ) : null}
      {pillars.length > 0 ? (
        <div
          style={{
            display: 'grid',
            gap: 8,
            marginTop: 8,
          }}
        >
          {pillars.map((pillar) => {
            const meta = pillarTone[pillar.status] || pillarTone.intact
            return (
              <div
                key={pillar.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '10px minmax(0, 1fr) auto',
                  alignItems: 'center',
                  gap: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 8,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: '50%',
                    background: meta.dot,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    boxShadow: `0 0 0 2px ${alpha(meta.dot, '1c')}`,
                  }}
                />
                <span style={{ color: C.text }}>{pillar.label}</span>
                {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
                <span style={{ color: C.textMute, fontSize: 11 }}>{meta.label}</span>
              </div>
            )
          })}
        </div>
      ) : statement ? (
        <SoftMessage style={{ marginTop: 8 }}>
          買進理由還沒拆成追蹤點，先保留一句核心假設。
        </SoftMessage>
      ) : null}
    </div>
  )
}

/**
 * @param {ValuationCardProps} props
 * @returns {unknown}
 */
function ValuationCard(props) {
  const { holding, dossier } = props
  const currentPrice = getCurrentPrice(holding, dossier)
  const valuationState = useHoldingValuation(holding?.code)
  const valuation = valuationState.data

  if (valuationState.status === 'loading') {
    return <ValuationSkeleton />
  }

  if (valuationState.status === 'pending') {
    return (
      <div style={panelCard}>
        <div style={eyebrow}>估值區間</div>
        <SoftMessage>估值計算中 · 明早 06:00 自動更新</SoftMessage>
      </div>
    )
  }

  if (valuationState.status === 'error') {
    return (
      <div style={panelCard}>
        <div style={eyebrow}>估值區間</div>
        <SoftMessage>估值資料暫時還沒跟上，晚點再回來看一眼。</SoftMessage>
      </div>
    )
  }

  if (valuation?.method === 'eps-negative') {
    return (
      <div style={panelCard}>
        <div style={eyebrow}>估值區間</div>
        <SoftMessage tone="negative">EPS 負 · 本益比不適用</SoftMessage>
      </div>
    )
  }

  if (valuation?.method !== 'historical-per-band') {
    const isEmerging = String(dossier?.stockMeta?.market || '').trim() === '興櫃'
    return (
      <div style={panelCard}>
        <div style={eyebrow}>估值區間</div>
        <SoftMessage>
          {isEmerging
            ? '興櫃公開資訊少 · 本系統先不硬算估值。'
            : '財報樣本還不夠齊，這一段先保持誠實空檔。'}
        </SoftMessage>
      </div>
    )
  }

  const lowerBound = toNullableNumber(valuation?.lowerBound)
  const midPoint = toNullableNumber(valuation?.midPoint)
  const upperBound = toNullableNumber(valuation?.upperBound)
  const bandSpan =
    lowerBound != null && upperBound != null && upperBound > lowerBound
      ? upperBound - lowerBound
      : 0
  const position = String(valuation?.positionInBand || '')
    .trim()
    .toLowerCase()
  const hasKnownPosition = ['below', 'within', 'above'].includes(position)
  const markerRatio =
    hasKnownPosition && bandSpan > 0 && currentPrice != null
      ? Math.min(1, Math.max(0, (currentPrice - lowerBound) / bandSpan))
      : 0.5
  const positionTone =
    position === 'below' ? 'positive' : position === 'above' ? 'warning' : 'muted'
  const positionLabel =
    position === 'below'
      ? '偏低一點'
      : position === 'above'
        ? '偏貴'
        : hasKnownPosition
          ? '落在區間內'
          : valuation?.pricing?.degraded
            ? '價格待確認'
            : '位置待確認'

  return (
    <div style={panelCard}>
      <div style={eyebrow}>估值區間</div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
        <div style={{ color: C.text, fontSize: 12, fontWeight: 700 }}>
          {formatCurrency(lowerBound)} - {formatCurrency(upperBound)}
        </div>
        <TonePill tone={positionTone}>{positionLabel}</TonePill>
      </div>
      <div
        style={{
          position: 'relative',
          height: 8,
          marginTop: 12,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 999, // pill 999 keep: linear price-range track needs rounded caps
          background: alpha(C.up, '24'),
          overflow: 'hidden',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: -3,
            left: `calc(${markerRatio * 100}% - 5px)`,
            width: 10,
            height: 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            background: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            boxShadow: `0 0 0 2px ${C.card}`,
          }}
        />
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 4,
          marginTop: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
        }}
      >
        <div style={{ color: C.textMute }}>
          低標
          <div style={{ color: C.text, fontFamily: 'var(--font-num)', marginTop: 4 }}>
            {formatCurrency(lowerBound)}
          </div>
        </div>
        <div style={{ color: C.textMute }}>
          中位
          <div style={{ color: C.text, fontFamily: 'var(--font-num)', marginTop: 4 }}>
            {formatCurrency(midPoint)}
          </div>
        </div>
        <div style={{ color: C.textMute }}>
          現價
          <div style={{ color: C.text, fontFamily: 'var(--font-num)', marginTop: 4 }}>
            {formatCurrency(currentPrice)}
          </div>
        </div>
      </div>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ color: C.textMute, fontSize: 11, lineHeight: 1.6, marginTop: 8 }}>
        {valuation?.note || '歷史區間估值'}
      </div>
    </div>
  )
}

const SYNTHETIC_PER_BAND_FIRMS = new Set(['歷史PE低標', '歷史PE均值', '歷史PE高標'])

function isSyntheticPerBandReferenceRow(item) {
  const firm = String(item?.firm || item?.row?.firm || '').trim()
  if (SYNTHETIC_PER_BAND_FIRMS.has(firm)) return true
  const kind = String(item?.row?.targetType || item?.row?.kind || '').trim()
  if (kind === 'per-band' || kind === 'historical-per-band') return true
  const rowSource = String(item?.row?.source || '').trim()
  if (rowSource === 'per-band' || rowSource === 'finmind-per-band') return true
  return false
}

/**
 * @param {TargetCardProps} props
 * @returns {unknown}
 */
export function TargetReferenceRows({
  dossier = {},
  holding = {},
  onConfirmPersonalTarget = null,
}) {
  const state = readTargetEligibility({ ...dossier, position: holding })
  const visibleReferenceRows = state.rows.filter((item) => !isSyntheticPerBandReferenceRow(item))
  const selected = resolveOperationalTarget(holding, dossier)
  const aggregate = dossier.targetAggregate || dossier.targets?.aggregate
  const aggregateValue = toNullableNumber(
    aggregate?.avgTarget ?? aggregate?.meanTarget ?? aggregate?.medianTarget
  )
  const personalValue = toNullableNumber(holding?.targetPrice)
  const personal = resolvePersonalTarget(holding, dossier)
  const broker = computeTargetConsensus({
    code: holding?.code || dossier?.code || '',
    targets: dossier?.targets,
    targetAggregate: aggregate,
    targetConflicts: dossier?.targetConflicts,
    freshnessDaysThreshold: TARGET_PRICE_STALE_DAYS,
  })
  const expiredStatistic = !broker && state.aggregate ? state.aggregate : null
  const expiredStatStaleLabel = formatTargetPriceStaleLabel(expiredStatistic?.ageDays)
  const brokerLabel = broker
    ? targetConsensusLabel(broker) || (broker.isSingleSource ? '券商單一來源' : '合格券商共識')
    : ''
  const brokerSourceLabel =
    broker?.source === 'aggregate'
      ? formatStatisticSourceLabel(broker.statistic, dossier?.targetSource)
      : ''
  const expiredStatSourceLabel = expiredStatistic
    ? formatStatisticSourceLabel(expiredStatistic, dossier?.targetSource)
    : ''
  const distanceTargetLabel =
    selected?.source === 'broker'
      ? selected?.consensus?.source === 'aggregate'
        ? targetConsensusLabel(selected.consensus).replace(/^機構/, '')
        : '券商目標'
      : '個人目標'
  const isFutureStatDate = isFutureTargetReportDay(aggregate?.rateDate)
  const price = selected?.currentPrice ?? null
  const distance =
    selected && price != null && price > 0 ? ((selected.value - price) / price) * 100 : null
  return (
    <div
      className="holding-target-reference-list"
      style={{ gridTemplateColumns: 'minmax(0, 1fr)', overflowWrap: 'anywhere' }}
    >
      <div data-testid="holding-target-consensus">
        {broker?.highDispersion ? (
          '券商目標價差很大，不算平均'
        ) : broker ? (
          <>
            {`${brokerLabel} ${
              broker.source === 'aggregate'
                ? `${formatStatisticNumber(broker.avgTarget)} 元`
                : formatCurrency(broker.avgTarget)
            }`}
            {targetCompositionLabel(broker) ? (
              <span> · {renderTextWithNoWrapDates(targetCompositionLabel(broker))}</span>
            ) : null}
            {brokerSourceLabel ? (
              <>
                {' · '}
                <span data-testid="holding-target-source">{brokerSourceLabel}</span>
              </>
            ) : null}
          </>
        ) : expiredStatistic ? (
          <>
            {renderTextWithNoWrapDates(
              [
                `${targetConsensusLabel(expiredStatistic)} ${formatStatisticNumber(expiredStatistic.value)} 元`,
                targetCompositionLabel(expiredStatistic),
                expiredStatStaleLabel,
              ]
                .filter(Boolean)
                .join(' · ')
            )}
            {' · '}
            <span data-testid="holding-target-source">{expiredStatSourceLabel}</span>
          </>
        ) : (
          '目前無可核對的券商共識'
        )}
      </div>
      {personal ? <div>個人目標 {formatCurrency(personal.value)}</div> : null}
      {distance != null ? (
        <div data-testid="holding-target-distance">
          距{distanceTargetLabel} <span>{formatPercent(distance)}</span>
        </div>
      ) : null}
      {visibleReferenceRows.map((item, index) => (
        <div
          key={index}
          data-testid="holding-target-reference-row"
          data-date-status={item.dateStatus}
        >
          <span>
            {item.firm || '券商未確認'} ·{' '}
            {item.value == null ? '數值無效' : formatCurrency(item.value)}
          </span>
          <div data-testid="holding-target-source">
            {sanitizeHref(item.source) ? (
              <a
                href={sanitizeHref(item.source)}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  minHeight: 44,
                  minWidth: 44,
                }}
              >
                {item.source}
              </a>
            ) : (
              item.source || '來源未提供'
            )}
          </div>
          <div data-testid="holding-target-date-status">
            {item.dateStatus === 'conflict'
              ? '同日報告數值衝突，待釐清'
              : item.eligible
                ? renderTextWithNoWrapDates(`本人登錄 · ${formatTargetReportDay(item.date)}`)
                : '報告日期不明，已留作參考'}
            {!item.eligible &&
            !(item.dateStatus === 'conflict' && item.dateEvidenceKind === 'owner-attested') &&
            item.row?.date
              ? ` · 原登錄日期（未核對）${String(item.row.date)}`
              : ''}
            {item.eligible && formatTargetPriceStaleLabel(item.ageDays)
              ? ` · ${formatTargetPriceStaleLabel(item.ageDays)}`
              : ''}
          </div>
        </div>
      ))}
      {!state.aggregate && aggregateValue != null && aggregateValue > 0 ? (
        <div
          data-testid="holding-target-reference-row"
          data-date-status={isFutureStatDate ? 'invalid' : 'unknown'}
        >
          統計參考 {formatStatisticNumber(aggregateValue)} 元
          <div data-testid="holding-target-source">
            {formatStatisticSourceLabel(aggregate, dossier?.targetSource)}
          </div>
          <div data-testid="holding-target-date-status">
            {isFutureStatDate ? '統計日期在今天之後，先不用' : '報告日期不明，已留作參考'}
          </div>
        </div>
      ) : null}
      {personalValue != null && personalValue > 0 && personal?.source !== 'personal' ? (
        <div
          data-testid="holding-personal-target-reference"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
        >
          <span>個人欄位 {formatCurrency(personalValue)} · 來源未確認</span>
          {typeof onConfirmPersonalTarget === 'function' ? (
            <button
              type="button"
              data-testid="holding-confirm-personal-target-btn"
              onClick={() =>
                onConfirmPersonalTarget(String(holding?.code || dossier?.code || ''), personalValue)
              }
              style={{
                minHeight: 44,
                minWidth: 44,
                padding: '0 12px',
                border: `1px solid ${C.border}`,
                background: C.subtle,
                color: C.text,
                cursor: 'pointer',
              }}
            >
              這是我設的
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function TargetCard(props) {
  const { holding, dossier, onConfirmPersonalTarget = null } = props
  const targetFetchError = normalizeDataError(dossier?.targetFetchError, {
    resource: 'target-prices',
  })
  const state = readTargetEligibility({ ...dossier, position: holding })
  const isEmerging = String(dossier?.stockMeta?.market || '').trim() === '興櫃'
  return (
    <div style={panelCard}>
      <div style={eyebrow}>目標與空間</div>
      {targetFetchError?.status ? (
        <DataError
          status={targetFetchError.status}
          resource="target-prices"
          retryBehavior="manual"
          onRetry={() => window.location.reload()}
        />
      ) : null}
      {state.targetPresence === 'eligible-source' ? (
        <StaleBadge
          resource="targets"
          title="目標價新鮮度"
          dossier={{
            ...dossier,
            targets: state.contributions.map((item) => item.row),
            targetAggregate: state.aggregate,
            freshness: { ...dossier?.freshness, targets: state.freshness },
          }}
          data-testid={`holding-targets-stale-badge-${holding?.code || 'unknown'}`}
        />
      ) : null}
      {state.targetPresence === 'none' ? (
        <SoftMessage>
          {isEmerging ? '興櫃無券商覆蓋' : '券商目標價還沒收齊，先把買進理由與估值一起看。'}
        </SoftMessage>
      ) : (
        <TargetReferenceRows
          holding={holding || {}}
          dossier={dossier || {}}
          onConfirmPersonalTarget={onConfirmPersonalTarget}
        />
      )}
    </div>
  )
}

/**
 * @param {FreshnessCardProps} props
 * @returns {unknown}
 */
function FreshnessCard(props) {
  const { dossier, holding } = props
  const targetSourceLabel = resolveTargetSourceLabel(dossier?.targetSource)
  const thesisUpdatedAt = formatDateLabel(dossier?.thesis?.updatedAt || dossier?.thesis?.createdAt)
  const fundamentalsUpdatedAt = formatDateLabel(dossier?.fundamentals?.updatedAt)
  const holdingType = String(holding?.type || dossier?.position?.type || '').trim()
  const staleUpdatedAt =
    dossier?.finmindDegraded?.fallbackAt || dossier?.fundamentals?.updatedAt || null
  const staleAgeLabel = formatStaleBadgeRelativeLabel(staleUpdatedAt)
  const staleCopy =
    dossier?.finmindDegraded?.staleCopy ||
    ((dossier?.freshness?.fundamentals === 'stale' ||
      dossier?.freshness?.fundamentals === 'aging') &&
    staleAgeLabel
      ? `這裡的數字是 ${staleAgeLabel} · 現在的盤還沒拉到。`
      : '')

  return (
    <div style={panelCard}>
      <div style={eyebrow}>資料新鮮度</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        <StaleBadge
          dossier={dossier}
          field="targets"
          label="目標價"
          title="目標價新鮮度"
          style={{ textTransform: 'none' }}
        />
        <StaleBadge
          dossier={dossier}
          field="fundamentals"
          label="財報"
          title="基本面資料新鮮度"
          data-testid={`holding-fundamentals-stale-badge-${holding?.code || 'unknown'}`}
          style={{ textTransform: 'none' }}
        />
      </div>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 11, lineHeight: 1.6 }}>
        {targetSourceLabel ? (
          <div style={{ color: C.text }}>目標來源 · {targetSourceLabel}</div>
        ) : null}
        {fundamentalsUpdatedAt ? (
          <div style={{ color: C.textMute }}>財報更新 · {fundamentalsUpdatedAt}</div>
        ) : null}
        {thesisUpdatedAt ? (
          <div style={{ color: C.textMute }}>買進理由更新 · {thesisUpdatedAt}</div>
        ) : null}
        {holdingType ? <div style={{ color: C.textMute }}>部位類型 · {holdingType}</div> : null}
        {staleCopy ? <SoftMessage style={{ marginTop: 4 }}>{staleCopy}</SoftMessage> : null}
        {!targetSourceLabel && !fundamentalsUpdatedAt && !thesisUpdatedAt && !holdingType ? (
          <SoftMessage style={{ marginTop: 4 }}>
            這檔的基本資料還在慢慢補，先把已知資訊擺在前面。
          </SoftMessage>
        ) : null}
      </div>
    </div>
  )
}

/**
 * @param {CompressedHoldingPaneProps} props
 * @returns {unknown}
 */
function CompressedHoldingPane(props) {
  const { holding, dossier, viewMode } = props
  const pillars = Array.isArray(dossier?.thesis?.pillars) ? dossier.thesis.pillars : []
  const intactCount = pillars.filter(
    (pillar) => normalizePillarStatus(pillar?.status) === 'intact'
  ).length
  const weakenedCount = pillars.filter(
    (pillar) => normalizePillarStatus(pillar?.status) === 'weakened'
  ).length
  const brokenCount = pillars.filter(
    (pillar) => normalizePillarStatus(pillar?.status) === 'broken'
  ).length
  const complianceNote = getViewModeComplianceMessage(viewMode)
  const holdingType = String(holding?.type || dossier?.position?.type || '').trim()

  return (
    <div style={{ ...panelCard, minHeight: 0 }}>
      <div style={eyebrow}>持股整體狀態</div>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ color: C.textSec, fontSize: 12, lineHeight: 1.7, marginBottom: 8 }}>
        {complianceNote || '合規壓縮模式下只顯示組合層級摘要。'}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
        {pillars.length > 0 ? <TonePill tone="muted">追蹤點 {pillars.length} 項</TonePill> : null}
        {intactCount > 0 ? <TonePill tone="positive">維持 {intactCount}</TonePill> : null}
        {weakenedCount > 0 ? <TonePill tone="warning">轉弱 {weakenedCount}</TonePill> : null}
        {brokenCount > 0 ? <TonePill tone="negative">失真 {brokenCount}</TonePill> : null}
        {holdingType ? <TonePill tone="muted">{holdingType}</TonePill> : null}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        <StaleBadge
          dossier={dossier}
          field="targets"
          label="目標價"
          title="目標價新鮮度"
          style={{ textTransform: 'none' }}
        />
        <StaleBadge
          dossier={dossier}
          field="fundamentals"
          label="財報"
          title="基本面資料新鮮度"
          data-testid={`holding-fundamentals-stale-badge-${holding?.code || 'unknown'}`}
          style={{ textTransform: 'none' }}
        />
      </div>
      {!pillars.length && !holdingType ? (
        <SoftMessage style={{ marginTop: 8 }}>這檔目前只保留資料新鮮度與整體追蹤狀態。</SoftMessage>
      ) : null}
    </div>
  )
}

/**
 * @param {HoldingDrillPaneProps} props
 * @returns {unknown}
 */
export default function HoldingDrillPane(props) {
  const { holding, dossier = null, viewMode = 'retail', onConfirmPersonalTarget = null } = props
  const showPillarDiff = isViewModeEnabled('showPillarDiff', viewMode)
  const showValuationDetail = isViewModeEnabled('showValuationDetail', viewMode)

  if (!showPillarDiff || !showValuationDetail) {
    return (
      <div
        data-testid={`holding-drill-${holding?.code || 'unknown'}`}
        style={{
          display: 'grid',
          gap: 8,
        }}
      >
        <CompressedHoldingPane holding={holding} dossier={dossier} viewMode={viewMode} />
      </div>
    )
  }

  return (
    <div
      data-testid={`holding-drill-${holding?.code || 'unknown'}`}
      style={{
        display: 'grid',
        gap: 8,
      }}
    >
      <ThesisCard dossier={dossier} />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 8,
        }}
      >
        <ValuationCard holding={holding} dossier={dossier} />
        <TargetCard
          holding={holding}
          dossier={dossier}
          onConfirmPersonalTarget={onConfirmPersonalTarget}
        />
        <FreshnessCard holding={holding} dossier={dossier} />
      </div>
    </div>
  )
}
