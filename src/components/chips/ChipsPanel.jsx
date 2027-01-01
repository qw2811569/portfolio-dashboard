// @ts-check
import { CHIPS_NAV_LABEL } from '../../lib/navigationTabs.js'
import { createElement as h, useMemo } from 'react'
import DailyRitualSectionTitle from '../reports/DailyRitualSectionTitle.jsx'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { ChipFlowSpine } from './ChipFlowSpine.jsx'
import { ChipInkHero } from './ChipInkHero.jsx'
import { ChipRadarCard } from './ChipRadarCard.jsx'
import { ChipFocusCard } from './ChipFocusCard.jsx'
import { ChipHoldingRow, holdingDayLag } from './ChipHoldingRow.jsx'
import { isChipsHoldingApplicable } from '../../lib/chipsClientLkg.js'
import { resolveChipsFiniteBigAsOf } from '../../lib/chipsBigAsOf.js'
import { getVerdictTone } from './chipsVerdictTone.js'
import { useChipsOverview } from '../../hooks/api/useChipsOverview.js'
import { AsOfLabel, formatAsOfMonthDay } from '../common/AsOfLabel.jsx'
import { StaleBadge } from '../common/StaleBadge.jsx'
import {
  isSectorFlowCertifiedForRequest,
  isCanonicalSectorTradingDay,
  readChipsProvenance,
  readSectorFlowAttempt,
  chipsTradingDayLag,
} from '../../lib/chipsProvenance.js'

import { classifyChipRecordGap } from '../../lib/chipsSourceResult.js'
import { parseFormattedNumber } from '../../lib/numericUtils.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

const CHIPS_FLOW_MOCK_LABEL = '示意資料 · 市場級資金流串接中'
const CHIPS_FLOW_UNAVAILABLE_COPY = '市場級資金流暫無可驗證資料。'
const CHIPS_FLOW_UNKNOWN_COPY = '資金光譜暫時無法讀取。'
const CHIPS_FLOW_ATTEMPT_COPY = {
  failed: '本次更新失敗，顯示最近一次成功的資料。',
  empty: '本次沒有可顯示的結果，顯示最近一次成功的資料。',
  skipped: '本次未完成更新，顯示最近一次成功的資料。',
  unconfirmed: '本次更新狀態未確認，顯示最近一次成功的資料。',
}
const CHIPS_HERO_UNAVAILABLE_HEADLINE = '近 5 個交易日資金流暫無可驗證資料。'
const CHIPS_HERO_UNAVAILABLE_BODY = '目前沒有可驗證的產業資金流；不以示意數字代替。'
const CHIPS_HERO_SAME_DAY_HEADLINE = '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
const CHIPS_HERO_SAME_DAY_BODY = '保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。'
const CHIPS_HERO_LKG_HEADLINE = '目前顯示前期資金流，持倉族群方向暫不延伸。'
const CHIPS_HERO_LKG_BODY =
  '這是可驗證的歷史產業資金流，非即時；不將前期資料解讀為本期近 5 個交易日的持倉方向。'
const CHIPS_HERO_NO_OVERLAY_HEADLINE = '市場資金流已更新，持倉族群判讀暫無資料。'
const CHIPS_HERO_NO_OVERLAY_BODY =
  '目前缺少可驗證的持倉族群對應；保留市場資料，不以示意持倉結論替代。'
const CHIPS_HERO_AGGREGATE_ONLY_HEADLINE = '市場資金流已更新，持倉族群不判讀。'
const CHIPS_HERO_AGGREGATE_ONLY_BODY = '這個組合只看合計，所以只列市場資金流，不說持倉在哪些族群。'

/** @param {any} provenance @returns {string | null} */
// #1338: a date key is certain only if it is a zero-padded YYYY-MM-DD string that round-trips
// through the proleptic Gregorian calendar (rejects 2026-02-30, 2026-13-01, 2025-02-29 ...).
function isCalendarDateKey(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const [year, month, date] = day.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, date))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === date
  )
}

function sectorCoverageCopy(provenance) {
  const coverage = provenance?.coverage
  if (!['full', 'partial', 'partial_missing_stocks'].includes(coverage?.mode))
    return '本期資料完整度未確認'
  const dates = provenance?.contributingDates
  const parts = []
  if (
    Array.isArray(dates?.expected) &&
    Array.isArray(dates?.actual) &&
    dates.actual.length < dates.expected.length
  ) {
    const failures = new Set([
      'close_fetch_failed',
      't86_fetch_failed',
      'timeout',
      'rate_limited',
      'rate_limited_cached',
      'governor_blocked',
      'upstream_payload_error',
      'upstream_error',
      'shape_mismatch',
      'upstream_payload_malformed',
      'upstream_schema_error',
      '23',
    ])
    const unavailable = new Set(['missing_close', 'missing_t86', 'no_joined_rows'])
    const reasons = (Array.isArray(dates.dropped) ? dates.dropped : []).map((item) => {
      const day = formatAsOfMonthDay(item?.date)
      const reason = failures.has(String(item?.reason))
        ? '抓取失敗'
        : unavailable.has(item?.reason)
          ? '沒有可用資料'
          : '原因不明'
      return `${day ? `${day} ` : ''}${reason}`
    })
    // #1338: a missing weekday outside the producer's calendar coverage may have
    // been a closed day; only a gap whose every missing date is certain is 交易日.
    const unknownDays = provenance?.calendarUnknownDates
    const calendarCertain =
      Array.isArray(unknownDays) &&
      unknownDays.every(isCalendarDateKey) &&
      !dates.expected.some((day) => !dates.actual.includes(day) && unknownDays.includes(day))
    parts.push(
      calendarCertain
        ? `近 ${dates.expected.length} 個交易日只有 ${dates.actual.length} 天有資料${reasons.length ? `（${reasons.join('、')}）` : ''}`
        : '本期資料完整度未確認'
    )
  }
  if (coverage.mode === 'partial_missing_stocks') {
    const count = coverage.droppedCodeCount
    parts.push(
      typeof count === 'number' && Number.isInteger(count) && count >= 0
        ? `本期有 ${count} 檔股票至少一天資料不齊`
        : '本期資料完整度未確認'
    )
  }
  // The unknown copy appears at most once even when both parts are unknown.
  return parts.length
    ? [...new Set(parts)].join('；')
    : coverage.mode === 'full'
      ? null
      : '本期資料完整度未確認'
}

/**
 * Resolver-owned tier values are strings in production. Numeric values remain
 * accepted only for the sealed lock-first fixtures that landed before #858.
 *
 * @param {unknown} value
 * @returns {'tier1' | 'tier2' | 'tier3' | null}
 */
function normalizeSectorFlowTier(value) {
  switch (value) {
    case 'tier1':
    case 1:
    case '1':
      return 'tier1'
    case 'tier2':
    case 2:
    case '2':
      return 'tier2'
    case 'tier3':
    case 3:
    case '3':
      return 'tier3'
    default:
      return null
  }
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function finiteCount(value) {
  const n = parseFormattedNumber(value)
  return n != null && n >= 0 ? Math.trunc(n) : null
}

/**
 * @param {unknown} hero
 * @returns {{ inflow: number, total: number } | null}
 */
function normalizeHeldHero(hero) {
  const inflow = finiteCount(hero?.inflow)
  const total = finiteCount(hero?.total)
  if (inflow == null || total == null) return null
  return { inflow: Math.min(inflow, total), total }
}

/**
 * @param {{ inflow: number, total: number }} hero
 * @returns {string}
 */
function buildLiveHeroBody(hero) {
  if (hero.total <= 0) {
    return '本期無可計算的持倉族群；下方只呈現可驗證的市場資金流。'
  }
  if (hero.inflow === hero.total) {
    return `你的 ${hero.total} 個持倉族群近 5 個交易日都在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。`
  }
  return `你的 ${hero.total} 個持倉族群中，有 ${hero.inflow} 個近 5 個交易日在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。`
}

/**
 * Honest live hero headline — adapts to the held-sector inflow ratio so it can
 * NOT claim「錢還在你的場子裡」when the user's groups are mostly flowing OUT
 * (Qwen W2-C review #1). This is the live counterpart of LOCK 契約 2's fixed
 * mock headline, made conditional like the §3 大戶 kicker (契約 6). `highlight`
 * is the cta-coloured span; `remainder` follows after the <br/>.
 * @param {{ inflow: number, total: number }} hero
 * @returns {{ highlight: string, remainder: string }}
 */
function buildLiveHeroHeadline(hero) {
  // No held sector maps to an industry → describe the market flow, claim nothing
  // about "your" exposure (there are no held dots to back it up).
  if (hero.total <= 0) return { highlight: '近 5 個交易日主力資金', remainder: '攤在下方光譜上。' }
  // All held groups on the inflow side → the optimistic mock framing is earned.
  if (hero.inflow === hero.total)
    return { highlight: '主流還沒換邊', remainder: '錢還在你的場子裡。' }
  // Strict majority inflow → positive but honest that money is splitting.
  if (hero.inflow * 2 > hero.total) {
    return { highlight: '多數持倉仍在流入側', remainder: '但資金開始分流。' }
  }
  // Half or fewer on the inflow side → no false optimism.
  return { highlight: '持倉資金出現分歧', remainder: '部分族群的錢正在離開。' }
}

/**
 * v2 chips page — per CHIPS-PAGE-DESIGN-LOCK.md §「契約 1-7」.
 *
 * Section order is part of the editorial DNA (chats/chat5.md):
 *   §1 錢往哪裡跑 — 資金光譜 + ink hero 4/4
 *   §2 誰在悄悄買 — radar cards (histogram + 4 stats); hidden until it has a producer
 *   §3 你的股票，誰在買賣 — focus cards (雙線圖) + holdings table
 *
 * Downstream tickets MUST NOT reorder these.
 *
 * @param {{
 *   holdings?: ReadonlyArray<Record<string, any>>,
 *   portfolioId?: string,
 *   isDemo?: boolean,
 *   demoData?: {
 *     flow?: ReadonlyArray<Record<string, any>>,
 *     weeklyVerdict?: Record<string, any>,
 *     radarCards?: ReadonlyArray<Record<string, any>>,
 *     focusCards?: ReadonlyArray<Record<string, any>>,
 *     holdingsByCode?: Record<string, any>,
 *   } | null,
 *   resolvedTradingDay?: string | null,
 *   asOfIsFallback?: boolean,
 *   viewMode?: string,
 * }} props
 */
export function ChipsPanel({
  holdings = [],
  portfolioId = '',
  isDemo = false,
  demoData = null,
  resolvedTradingDay = null,
  viewMode = 'retail',
}) {
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  // Qwen R1 #8: spec footnote says「手機版省略大戶與融資欄」 — the
  // shipped page must actually drop those columns at mobile widths,
  // otherwise the 6-col grid overflows on iPhone-class viewports.
  const isMobile = useIsMobile()
  const holdingsGridColumns = isMobile
    ? '56px minmax(0, 1fr) minmax(0, 1fr) 64px'
    : '64px 1fr 110px 92px 92px 92px'
  const codes = useMemo(
    () =>
      Array.from(
        new Set((holdings || []).map((h2) => String(h2?.code || '').trim()).filter(Boolean))
      ),
    [holdings]
  )

  const {
    data: live,
    isLoading,
    isError,
  } = useChipsOverview({
    codes,
    portfolioId,
    date: resolvedTradingDay,
  })
  const holdingsAdmission = useMemo(() => {
    const byCode = new Map()
    const rowDays = {}
    const dc = live?.meta?.sections?.holdings?.dayCompleteness
    for (const row of Array.isArray(live?.holdings) ? live.holdings : []) {
      const code = String(row?.code || '').trim()
      if (!isChipsHoldingApplicable(row, code, live?.date)) continue
      const ownDay = row.coreBuild.domain.snapshotDay
      if (dc && dc.rowDays?.[code] !== ownDay) continue
      byCode.set(code, row)
      rowDays[code] = ownDay
    }
    const requested = new Set(
      (holdings || [])
        .filter((item) => !item?.kind || item.kind === 'stock')
        .map((item) => String(item?.code || '').trim())
    )
    const rejected = (Array.isArray(live?.holdings) ? live.holdings : []).some(
      (row) =>
        requested.has(String(row?.code || '').trim()) && !byCode.has(String(row?.code || '').trim())
    )
    return { byCode, rowDays, day: Object.values(rowDays).sort().at(-1) || null, rejected }
  }, [live, holdings])
  const responseProvenance = readChipsProvenance(live)
  const isStorageDegraded = live?.meta?.storage?.degraded === true
  const isResponseDegraded = responseProvenance.status === 'degraded' || holdingsAdmission.rejected
  const isSnapshotStale =
    !isResponseDegraded && String(live?.meta?.freshness?.status || '') === 'stale'
  const liveSectorRows = Array.isArray(live?.sectorFlow?.rows) ? live.sectorFlow.rows : []
  const sectorSectionProvenance =
    live?.sectorFlow?.provenance &&
    typeof live.sectorFlow.provenance === 'object' &&
    !Array.isArray(live.sectorFlow.provenance)
      ? live.sectorFlow.provenance
      : live?.meta?.sections?.sectorFlow
  const sectorResolvedTradingDay =
    live?.sectorFlow?.resolvedTradingDay || sectorSectionProvenance?.resolvedTradingDay || null
  const resolverTier = normalizeSectorFlowTier(sectorSectionProvenance?.tier)
  const hasVerifiedSectorFlow = isSectorFlowCertifiedForRequest(
    {
      rows: liveSectorRows,
      resolvedTradingDay: sectorResolvedTradingDay,
    },
    live?.date
  )
  const demoFlow = isDemo && Array.isArray(demoData?.flow) ? demoData.flow : []
  const demoWeeklyVerdict =
    isDemo &&
    demoData?.weeklyVerdict &&
    typeof demoData.weeklyVerdict === 'object' &&
    !Array.isArray(demoData.weeklyVerdict)
      ? demoData.weeklyVerdict
      : null
  const flowTier =
    isDemo && demoFlow.length > 0 && demoWeeklyVerdict
      ? 'tier4'
      : hasVerifiedSectorFlow && resolverTier === 'tier1' && responseProvenance.status === 'live'
        ? 'tier1'
        : hasVerifiedSectorFlow && (resolverTier === 'tier1' || resolverTier === 'tier2')
          ? 'tier2'
          : 'tier3'
  // Absence retains the legacy overlay contract; explicit non-ok never certifies held dots.
  const overlayUnavailable =
    sectorSectionProvenance?.portfolioOverlay != null &&
    sectorSectionProvenance.portfolioOverlay.status !== 'ok'
  const sectorHistoryUnknown =
    (liveSectorRows.length > 0 && !hasVerifiedSectorFlow) ||
    sectorSectionProvenance?.historyStatus !== 'zero-history'
  const latestAttempt = readSectorFlowAttempt(sectorSectionProvenance?.latestAttempt, live?.date)
  const attemptCopy =
    flowTier === 'tier2'
      ? latestAttempt
        ? CHIPS_FLOW_ATTEMPT_COPY[latestAttempt.status] || null
        : CHIPS_FLOW_ATTEMPT_COPY.unconfirmed
      : null
  const coverageCopy = sectorCoverageCopy(sectorSectionProvenance)
  const visibleFlowRows =
    flowTier === 'tier4'
      ? !showHoldingsRows
        ? demoFlow.map((row) => ({ ...row, held: false }))
        : demoFlow
      : flowTier === 'tier1' || flowTier === 'tier2'
        ? overlayUnavailable || !showHoldingsRows
          ? liveSectorRows.map((row) => ({ ...row, held: false }))
          : liveSectorRows
        : []
  const measuredFlowAmounts = visibleFlowRows
    .map((row) => row?.amt)
    .filter((amount) => typeof amount === 'number' && Number.isFinite(amount))
  const hasDirectionalFlow = measuredFlowAmounts.some((amount) => amount !== 0)
  const hasMeasuredFlow = measuredFlowAmounts.length > 0
  const heldHero =
    flowTier === 'tier1' && !overlayUnavailable && showHoldingsRows
      ? normalizeHeldHero(live?.sectorFlow?.heldHero)
      : null
  const sectorSourceStatus = String(sectorSectionProvenance?.status || '')
  const sectorSameDay = sectorResolvedTradingDay === live?.date
  const rawCoreDay = holdingsAdmission.day
  const coreDayCanDisplay =
    isCanonicalSectorTradingDay(rawCoreDay) && Boolean(formatAsOfMonthDay(rawCoreDay))
  const tierTwoDisclosure = sectorSameDay
    ? `可驗證資料${
        sectorSourceStatus === 'degraded'
          ? ' · 降級來源'
          : sectorSourceStatus === 'fallback' &&
              (!coreDayCanDisplay || rawCoreDay === sectorResolvedTradingDay)
            ? ' · 備援來源'
            : ''
      }`
    : sectorSourceStatus === 'degraded'
      ? '可驗證歷史資料 · 降級來源'
      : '可驗證歷史資料 · 前期資料'

  /** @type {Record<string, any>} */
  let heroProps
  if (flowTier === 'tier4') {
    heroProps = {
      headlineHighlight: String(demoWeeklyVerdict?.highlight || ''),
      headlineRemainder: String(demoWeeklyVerdict?.remainder || ''),
      body: String(demoWeeklyVerdict?.body || ''),
      statNumerator: demoWeeklyVerdict?.statNumerator,
      statDenominator: demoWeeklyVerdict?.statDenominator,
      statCaption: String(demoWeeklyVerdict?.statCaption || ''),
      sourceLabel: CHIPS_FLOW_MOCK_LABEL,
      showDirectionalShell: true,
      showStat: true,
    }
  } else if (flowTier === 'tier1' && !hasDirectionalFlow) {
    heroProps = {
      headline: hasMeasuredFlow
        ? '近 5 個交易日產業資金流為零，持倉族群方向不延伸。'
        : '產業資金流數值未提供，持倉族群方向不延伸。',
      body: hasMeasuredFlow
        ? '本期可驗證的產業資金流皆為 0 億；零值不解讀為流入或流出。'
        : '產業列已通過來源與日期驗證，但數值仍未知；不以零值或示意方向代替。',
      showDirectionalShell: false,
      showStat: false,
    }
  } else if (flowTier === 'tier1' && heldHero?.total > 0) {
    const liveHeadline = buildLiveHeroHeadline(heldHero)
    heroProps = {
      headlineHighlight: liveHeadline.highlight,
      headlineRemainder: liveHeadline.remainder,
      body: buildLiveHeroBody(heldHero),
      statNumerator: heldHero.inflow,
      statDenominator: heldHero.total,
      statCaption: '持倉族群在流入側',
      showDirectionalShell: true,
      showStat: true,
    }
  } else if (flowTier === 'tier1' && heldHero?.total === 0) {
    const liveHeadline = buildLiveHeroHeadline(heldHero)
    heroProps = {
      headlineHighlight: liveHeadline.highlight,
      headlineRemainder: liveHeadline.remainder,
      body: buildLiveHeroBody(heldHero),
      showDirectionalShell: true,
      showStat: false,
    }
  } else if (flowTier === 'tier1') {
    heroProps = {
      headline: showHoldingsRows
        ? CHIPS_HERO_NO_OVERLAY_HEADLINE
        : CHIPS_HERO_AGGREGATE_ONLY_HEADLINE,
      body: showHoldingsRows ? CHIPS_HERO_NO_OVERLAY_BODY : CHIPS_HERO_AGGREGATE_ONLY_BODY,
      showDirectionalShell: false,
      showStat: false,
    }
  } else if (flowTier === 'tier2') {
    heroProps = {
      headline: sectorSameDay ? CHIPS_HERO_SAME_DAY_HEADLINE : CHIPS_HERO_LKG_HEADLINE,
      body: sectorSameDay ? CHIPS_HERO_SAME_DAY_BODY : CHIPS_HERO_LKG_BODY,
      sourceLabel: tierTwoDisclosure,
      sourceTestId: 'chips-ink-hero-source-lkg',
      showDirectionalShell: false,
      showStat: false,
    }
  } else {
    heroProps = {
      headline: sectorHistoryUnknown ? CHIPS_FLOW_UNKNOWN_COPY : CHIPS_HERO_UNAVAILABLE_HEADLINE,
      body: sectorHistoryUnknown
        ? '暫時無法確認產業資金流的讀取狀態；不以示意數字代替。'
        : CHIPS_HERO_UNAVAILABLE_BODY,
      showDirectionalShell: false,
      showStat: false,
    }
  }

  const liveByCode = holdingsAdmission.byCode

  const demoFocusCards = isDemo && Array.isArray(demoData?.focusCards) ? demoData.focusCards : null
  const demoHoldingsByCode =
    isDemo && demoData?.holdingsByCode && typeof demoData.holdingsByCode === 'object'
      ? demoData.holdingsByCode
      : null
  const demoRadarCards =
    showHoldingsRows && isDemo && Array.isArray(demoData?.radarCards) ? demoData.radarCards : null
  const { stocks, skipped } = showHoldingsRows
    ? partitionHoldingsForChips(holdings, liveByCode, demoHoldingsByCode)
    : { stocks: [], skipped: 0 }
  // §1 盤後更新 = daily snapshot date (法人/融資). §3 大戶 本期 = TDCC weekly
  // date from meta.bigAsOf — a SEPARATE date, shown ONLY when the API resolved a
  // single consistent 大戶 week (all dated holdings agree). When absent/mixed the
  // §3 kicker drops the「（本期 …）」rather than inherit today's date and lie about
  // weekly 大戶 freshness (Codex R11 honesty fix; the footnote「N 檔大戶資料補齊中」
  // carries the missing/partial state).
  const rawSnapshotDate = holdingsAdmission.day
  const snapshotDate =
    (flowTier !== 'tier2' || coreDayCanDisplay) && formatAsOfMonthDay(rawSnapshotDate)
      ? rawSnapshotDate
      : null
  const fallbackTradingDay =
    typeof resolvedTradingDay === 'string' && formatAsOfMonthDay(resolvedTradingDay)
      ? resolvedTradingDay
      : null
  // A route-level date describes the requested page, not the chips payload. It
  // remains useful for a healthy live-only response, but a degraded response
  // may borrow it only after the hook has restored an actual chips LKG date.
  const sectionOneKickerDate =
    flowTier === 'tier1' || flowTier === 'tier2'
      ? sectorResolvedTradingDay
      : snapshotDate || (!isResponseDegraded ? fallbackTradingDay : null)
  // Compare the displayed owning day with the request bound's expected close.
  // A route fallback flag alone does not prove lag; Friday on Saturday is current.
  const kickerIsFallback = chipsTradingDayLag(sectionOneKickerDate, live?.date) > 0
  const bigAsOf = holdingsAdmission.rejected
    ? resolveChipsFiniteBigAsOf([...liveByCode.values()]).date
    : live?.meta?.bigAsOf
  const bigAsOfMonthDay = typeof bigAsOf === 'string' ? formatMonthDayIso(bigAsOf) : null
  const bigBadgeMonthDay = typeof bigAsOf === 'string' ? formatAsOfMonthDay(bigAsOf) : null
  const hasCacheSource =
    live?.meta?.storage?.source === 'local-cache' || live?.meta?.cacheHit === true
  const hasServedHoldings = liveByCode.size > 0
  const hasRetainedData =
    hasServedHoldings &&
    (hasCacheSource ||
      Boolean(formatAsOfMonthDay(live?.meta?.snapshotDate)) ||
      live?.meta?.clientLastGood?.sections?.includes('holdings') === true)
  // This badge describes daily holdings. Focus/sector retained data has its
  // own disclosure; never pair their retention with the daily owning date.
  const badgeDailyMonthDay = hasServedHoldings ? formatAsOfMonthDay(snapshotDate) : null
  const retainedDataCopy = hasRetainedData
    ? `，顯示最近一次成功${hasCacheSource ? '快取' : '資料'}，非即時`
    : ''
  const badgeDateCopy = `${badgeDailyMonthDay ? `截至 ${badgeDailyMonthDay}` : '資料日期未確認'}${
    bigBadgeMonthDay ? `（大戶資料截至 ${bigBadgeMonthDay}）` : ''
  }`
  // The response has no evidenced schedule/timer receipt. Do not infer a next
  // attempt from cache/build timestamps or promise that an update will succeed.
  const degradedBadgeLabel = `${isStorageDegraded ? '雲端暫時不可用' : '籌碼資料暫時無法更新'}${retainedDataCopy}；${badgeDateCopy}`
  const staleBadgeLabel = `每日籌碼快照偏舊${retainedDataCopy}；${badgeDateCopy}`
  const bigKicker = bigAsOfMonthDay
    ? `持倉籌碼 · 大戶資料集保每週五更新（本期 ${bigAsOfMonthDay}）`
    : '持倉籌碼 · 大戶資料集保每週五更新'
  const focusSeries =
    live?.focusSeries && typeof live.focusSeries === 'object' ? live.focusSeries : null
  // §3 focus (W1): API serves scope-checked per-portfolio cards or null.
  // Production only renders real, non-empty card arrays. Missing/empty focus
  // data becomes neutral unavailable copy, never named mock stock stories.
  const focusCards = Array.isArray(focusSeries?.cards) ? focusSeries.cards : null
  const showLiveBadge = !isResponseDegraded && stocks.some((s) => s.source === 'live')
  const focusHistoryStatus = String(live?.meta?.sections?.focus?.historyStatus || '')
  const focusTemporarilyUnavailable =
    isResponseDegraded &&
    (!focusSeries || focusCards?.length === 0) &&
    focusHistoryStatus !== 'zero-history'
  const uniqueStocks = [...new Map(stocks.map((s) => [s.code, s])).values()]
  const gapStocks = uniqueStocks.filter(
    (s) => !['fetch_failed', 'no_coverage', 'demo'].includes(s.status)
  )
  const partialCount = gapStocks.filter((s) => classifyChipRecordGap(s.chip) === 'tdcc').length
  const coreGapCount = gapStocks.filter((s) => classifyChipRecordGap(s.chip) === 'core').length
  const failedCount = uniqueStocks.filter(
    (s) => s.status === 'no_coverage' || s.status === 'fetch_failed'
  ).length
  const rowDays = holdingsAdmission.rowDays
  const dayLagCount = gapStocks.filter((s) => holdingDayLag(rowDays[s.code], snapshotDate)).length

  // Per-column max for the MetricCell axes — fall back to 1 when no data.
  // `stocks` is a cheap derived array rebuilt by partitionHoldingsForChips; an
  // extra useMemo around it creates an unstable manual-memo boundary.
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const maxInst = Math.max(1, ...stocks.map((s) => Math.abs(Number(s.chip?.inst) || 0)))
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const maxBig = Math.max(1, ...stocks.map((s) => Math.abs(Number(s.chip?.big) || 0)))
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const maxMargin = Math.max(1, ...stocks.map((s) => Math.abs(Number(s.chip?.margin) || 0)))
  const maxes = { inst: maxInst, big: maxBig, margin: maxMargin }

  return h(
    'section',
    {
      className: 'chips-panel',
      'data-testid': 'chips-panel',
      'aria-labelledby': 'chips-section-1-heading',
    },
    h(
      'div',
      { className: 'shell chips-panel-shell' },

      // ── §1 錢往哪裡跑 ──
      h(DailyRitualSectionTitle, {
        id: 'chips-section-1-heading',
        kicker: h(
          'span',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          formatAsOfMonthDay(sectionOneKickerDate)
            ? h(AsOfLabel, {
                resolvedTradingDay: sectionOneKickerDate,
                isFallback:
                  !isResponseDegraded &&
                  !isSnapshotStale &&
                  kickerIsFallback &&
                  sectionOneKickerDate !== live?.date,
                fallbackLag: chipsTradingDayLag(sectionOneKickerDate, live?.date),
                label: `${CHIPS_NAV_LABEL} ·`,
              })
            : CHIPS_NAV_LABEL,
          isResponseDegraded
            ? h(
                'span',
                { 'data-testid': 'chips-degraded-badge' },
                h(StaleBadge, {
                  status: 'degraded',
                  label: degradedBadgeLabel,
                  title: degradedBadgeLabel,
                  'aria-label': degradedBadgeLabel,
                  className: 'chips-storage-degraded-badge',
                  'data-testid': 'chips-storage-degraded-badge',
                })
              )
            : isSnapshotStale
              ? h(StaleBadge, {
                  status: 'stale',
                  label: staleBadgeLabel,
                  title: staleBadgeLabel,
                  'aria-label': staleBadgeLabel,
                  className: 'chips-storage-degraded-badge',
                  'data-testid': 'chips-storage-stale-badge',
                })
              : null
        ),
        title: '錢往哪裡跑。',
        lead:
          flowTier === 'tier3'
            ? sectorHistoryUnknown
              ? '產業資金流的讀取狀態暫時未確認；不以示意數字替代。'
              : '無可驗證的市場級資料時，不以示意數字替代。'
            : showHoldingsRows
              ? '三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。橘點代表你有持倉。'
              : '三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。',
      }),
      flowTier === 'tier4'
        ? h(
            'span',
            {
              className: 'caps',
              'data-testid': 'chips-flow-source-mock',
              style: { display: 'inline-block', marginTop: 16, color: 'var(--iron)' },
            },
            CHIPS_FLOW_MOCK_LABEL
          )
        : null,
      flowTier === 'tier2'
        ? h(
            'span',
            {
              className: 'caps',
              'data-testid': 'chips-flow-source-lkg',
              style: { display: 'inline-block', marginTop: 16, color: 'var(--iron)' },
            },
            tierTwoDisclosure
          )
        : null,
      flowTier === 'tier1' || flowTier === 'tier2'
        ? h(
            'div',
            { 'data-testid': 'chips-flow-as-of', style: { marginTop: 16 } },
            h(AsOfLabel, {
              resolvedTradingDay: sectorResolvedTradingDay,
              label: '資金光譜 ·',
              isFallback: chipsTradingDayLag(sectorResolvedTradingDay, live?.date) > 0,
              fallbackLag: chipsTradingDayLag(sectorResolvedTradingDay, live?.date),
            })
          )
        : null,
      attemptCopy
        ? h(
            'p',
            {
              'data-testid': 'chips-flow-attempt-note',
              role: 'status',
              className: 'chips-flow-disclosure-note',
            },
            attemptCopy
          )
        : null,
      (flowTier === 'tier1' || flowTier === 'tier2') && coverageCopy
        ? h(
            'p',
            {
              'data-testid': 'chips-flow-coverage-note',
              role: 'status',
              className: 'chips-flow-disclosure-note',
            },
            coverageCopy
          )
        : null,
      flowTier !== 'tier3'
        ? h('div', { style: { marginTop: 24 } }, h(ChipFlowSpine, { flow: visibleFlowRows }))
        : h(
            'div',
            {
              'data-testid': 'chips-flow-unavailable',
              className: 'chips-flow-unavailable chips-holdings-footnote-text',
              role: 'status',
              style: {
                marginTop: 24,
                padding: '18px 0',
                borderTop: '1px solid rgba(11,18,14,0.08)',
                color: 'var(--iron)',
              },
            },
            sectorHistoryUnknown ? CHIPS_FLOW_UNKNOWN_COPY : CHIPS_FLOW_UNAVAILABLE_COPY
          ),
      h(ChipInkHero, heroProps),

      h('div', { className: 'divider chips-section-divider' }),

      // ── §2 悄悄佈局雷達 ──
      // HONESTY: §2 has no production producer yet, so production hides the whole
      // block, title included. Named radar mocks stay behind explicit demo/design
      // mode. Bring the block back together with a real producer.
      demoRadarCards
        ? [
            h(DailyRitualSectionTitle, {
              key: 'radar-title',
              kicker: '悄悄佈局雷達 · 量價未動 · 籌碼先行',
              title: '誰在悄悄買。',
              lead: '量還沒爆、價還沒動，但籌碼已經在集中的標的。每檔都標注它跟你持倉的關係——這是觀察名單，不是買進建議。',
            }),
            h(
              'span',
              {
                key: 'radar-demo-marker',
                className: 'caps',
                'data-testid': 'chips-radar-source-mock',
                style: { display: 'inline-block', marginTop: 16, color: 'var(--iron)' },
              },
              '示意資料 · 偵測演算法回測中'
            ),
            h(
              'div',
              {
                key: 'radar-demo-grid',
                'data-testid': 'chips-radar-grid',
                style: {
                  marginTop: 44,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                  gap: 14,
                },
              },
              demoRadarCards.map((item, i) => h(ChipRadarCard, { key: item.code, item, idx: i }))
            ),
            h('div', { key: 'radar-divider', className: 'divider chips-section-divider' }),
          ]
        : null,

      // ── §3 你的股票，誰在買賣 ──
      showHoldingsRows
        ? [
            h(DailyRitualSectionTitle, {
              key: 'chips-section-3-title',
              kicker: focusSeries
                ? h(
                    'span',
                    null,
                    h(AsOfLabel, {
                      resolvedTradingDay: focusSeries.asOf,
                      isFallback: chipsTradingDayLag(focusSeries.asOf, live?.date) > 0,
                      fallbackLag: chipsTradingDayLag(focusSeries.asOf, live?.date),
                      label: '籌碼焦點 ·',
                    }),
                    ` · ${bigKicker}`
                  )
                : bigKicker,
              title: '你的股票，誰在買賣。',
              // 「不是買進建議」disclaimer required by the focus honesty contract
              // (Qwen R27 AV6 — §2 had it, §3 didn't).
              lead: '先看「價」和「籌碼」說不同故事的——黑線是股價、橘虛線是籌碼，兩條線分岔就是故事——再掃一遍全部持倉的籌碼體檢。這是觀察名單，不是買進建議。',
            }),
            snapshotDate
              ? h(
                  'div',
                  {
                    key: 'chips-core-as-of',
                    'data-testid': 'chips-core-as-of',
                    style: { marginTop: 16 },
                  },
                  h(AsOfLabel, {
                    resolvedTradingDay: snapshotDate,
                    label: '持倉籌碼 ·',
                    isFallback:
                      !isResponseDegraded && chipsTradingDayLag(snapshotDate, live?.date) > 0,
                    fallbackLag: chipsTradingDayLag(snapshotDate, live?.date),
                  })
                )
              : null,
            // §3 focus cards (W1): production honest states.
            //   live cards  → render them (real, per-portfolio, scope-checked by API)
            //   empty/missing → unavailable, no named fake stock stories
            //   isDemo        → optional fixture cards for visual contract tests only
            focusCards && focusCards.length > 0
              ? h(
                  'div',
                  {
                    key: 'chips-focus-list-live',
                    'data-testid': 'chips-focus-list',
                    'data-focus-source': 'live',
                    style: { marginTop: 40 },
                  },
                  // Partial-scan honesty (Qwen R46 #1): a budget-cut scan may have
                  // ranked only part of the holdings — say so above the cards.
                  focusSeries?.provenance?.coverage?.mode === 'sampled'
                    ? h(
                        'span',
                        {
                          className: 'caps',
                          'data-testid': 'chips-focus-sampled',
                          style: {
                            display: 'inline-block',
                            marginBottom: 16,
                            color: 'var(--iron)',
                          },
                        },
                        `本期僅掃描 ${focusSeries.provenance.coverage.scanned ?? '?'}/${focusSeries.provenance.coverage.of ?? '?'} 檔持倉`
                      )
                    : null,
                  focusCards.map((item, i) => h(ChipFocusCard, { key: item.code, item, idx: i }))
                )
              : focusTemporarilyUnavailable
                ? h(
                    'div',
                    {
                      key: 'chips-focus-degraded',
                      'data-testid': 'chips-focus-degraded',
                      'data-focus-source': 'degraded',
                      className: 'chips-focus-unavailable chips-holdings-footnote-text',
                      style: {
                        marginTop: 40,
                        padding: '18px 0',
                        borderTop: '1px solid rgba(11,18,14,0.08)',
                        color: 'var(--iron)',
                      },
                    },
                    h(
                      'span',
                      {
                        className: 'caps',
                        style: { display: 'inline-block', marginBottom: 8, color: 'var(--iron)' },
                      },
                      '盤後更新'
                    ),
                    h(
                      'p',
                      { style: { margin: 0 } },
                      '焦點資料暫時無法更新；上次成功內容可用時會自動顯示。'
                    )
                  )
                : demoFocusCards && demoFocusCards.length > 0
                  ? h(
                      'div',
                      {
                        key: 'chips-focus-list-demo',
                        'data-testid': 'chips-focus-list',
                        'data-focus-source': 'demo',
                        style: { marginTop: 40 },
                      },
                      h(
                        'span',
                        {
                          className: 'caps',
                          'data-testid': 'chips-focus-source-demo',
                          style: {
                            display: 'inline-block',
                            marginBottom: 16,
                            color: 'var(--iron)',
                          },
                        },
                        '視覺契約資料'
                      ),
                      demoFocusCards.map((item, i) =>
                        h(ChipFocusCard, { key: item.code, item, idx: i })
                      )
                    )
                  : Array.isArray(focusCards) && focusCards.length === 0
                    ? // cron RAN and found no qualified divergence — honest "nothing to
                      // flag" message. Distinct from null (cron has not run / unavailable);
                      // collapsing the two would tell a clean portfolio "尚未產出" (Qwen
                      // C1: a mild honesty lie). Restores the pre-leak-fix distinction.
                      h(
                        'div',
                        {
                          key: 'chips-focus-empty',
                          'data-testid': 'chips-focus-empty',
                          'data-focus-source': 'empty',
                          className: 'chips-focus-unavailable chips-holdings-footnote-text',
                          style: {
                            marginTop: 40,
                            padding: '18px 0',
                            borderTop: '1px solid rgba(11,18,14,0.08)',
                            color: 'var(--iron)',
                          },
                        },
                        h(
                          'span',
                          {
                            className: 'caps',
                            'data-testid': 'chips-focus-empty-kicker',
                            style: {
                              display: 'inline-block',
                              marginBottom: 8,
                              color: 'var(--iron)',
                            },
                          },
                          '盤後掃描'
                        ),
                        h('p', { style: { margin: 0 } }, '本期持倉中沒有價與籌碼明顯背離的標的。')
                      )
                    : h(
                        'div',
                        {
                          key: 'chips-focus-unavailable',
                          'data-testid': 'chips-focus-unavailable',
                          'data-focus-source': 'unavailable',
                          className: 'chips-focus-unavailable chips-holdings-footnote-text',
                          style: {
                            marginTop: 40,
                            padding: '18px 0',
                            borderTop: '1px solid rgba(11,18,14,0.08)',
                            color: 'var(--iron)',
                          },
                        },
                        h(
                          'span',
                          {
                            className: 'caps',
                            'data-testid': 'chips-focus-unavailable-kicker',
                            style: {
                              display: 'inline-block',
                              marginBottom: 8,
                              color: 'var(--iron)',
                            },
                          },
                          isLoading ? '資料更新中' : '盤後更新'
                        ),
                        h(
                          'p',
                          { style: { margin: 0 } },
                          isLoading
                            ? '本期焦點分析尚未產出（盤後更新），資料更新中。'
                            : '本期焦點分析尚未產出（盤後更新）。'
                        )
                      ),
            h(
              'div',
              {
                key: 'chips-holdings-section',
                'data-testid': 'chips-holdings-section',
                style: { marginTop: 56 },
              },
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 8,
                    marginBottom: 16,
                    flexWrap: 'wrap',
                  },
                },
                h(
                  'span',
                  { className: 'caps chips-holdings-kicker' },
                  `全持倉籌碼體檢 · ${stocks.length} 檔`
                ),
                showLiveBadge
                  ? h(
                      'span',
                      {
                        className: 'caps',
                        'data-testid': 'chips-holdings-source-live',
                        style: { color: 'var(--cta)' },
                      },
                      '已驗證盤後資料'
                    )
                  : null,
                isLoading
                  ? h(
                      'span',
                      {
                        className: 'caps',
                        'data-testid': 'chips-holdings-loading',
                        style: { color: 'var(--iron)' },
                      },
                      '更新中…'
                    )
                  : null,
                isError
                  ? h(
                      'span',
                      {
                        className: 'caps',
                        'data-testid': 'chips-holdings-error',
                        style: { color: 'var(--negative, #3C3C3C)' },
                      },
                      '連線異常，資料未齊'
                    )
                  : null
              ),
              // Header row. Mobile drops 大戶 + 融資 columns per footnote spec.
              h(
                'div',
                {
                  className: 'chip-grid chips-holdings-header',
                  'data-testid': 'chips-holdings-header',
                  'data-mobile': isMobile ? 'true' : 'false',
                  role: 'row',
                  'aria-hidden': 'true',
                  style: {
                    display: 'grid',
                    gridTemplateColumns: holdingsGridColumns,
                    gap: 14,
                    padding: '0 4px 10px',
                    borderBottom: '1px solid rgba(11,18,14,0.12)',
                  },
                },
                h('span', { className: 'caps' }, '代號'),
                h('span', { className: 'caps' }, '個股'),
                h('span', { className: 'caps', style: { textAlign: 'right' } }, '法人 5 日'),
                isMobile
                  ? null
                  : h(
                      'span',
                      { className: 'caps', 'data-chip-col': 'big', style: { textAlign: 'right' } },
                      '大戶 3 週'
                    ),
                isMobile
                  ? null
                  : h(
                      'span',
                      {
                        className: 'caps',
                        'data-chip-col': 'margin',
                        style: { textAlign: 'right' },
                      },
                      '融資 5 日'
                    ),
                h('span', { className: 'caps', style: { textAlign: 'right' } }, '評語')
              ),
              h(
                'div',
                { className: 'chips-holdings-rows', role: 'rowgroup' },
                stocks.length === 0
                  ? h('div', { className: 'chips-holdings-empty' }, '尚無可顯示的持倉股票籌碼資料')
                  : stocks.map((row) =>
                      h(ChipHoldingRow, {
                        key: row.code,
                        h: { code: row.code, name: row.name },
                        c: row.chip,
                        maxes,
                        verdictTone: row.verdictTone,
                        isMobile,
                        isFallback: row.isFallback === true,
                        owningDay: liveByCode.has(row.code) ? rowDays[row.code] : null,
                        sectionDay: snapshotDate,
                      })
                    )
              ),
              h(
                'p',
                {
                  'data-testid': 'chips-holdings-footnote',
                  className: 'chips-holdings-footnote chips-holdings-footnote-text',
                },
                '每格下方的小軸線以 0 為中心，右為增、左為減；橘色代表籌碼往健康方向走（融資以「減少」為健康）。',
                skipped > 0 ? `權證與 ETF 不適用個股籌碼，已略過 ${skipped} 檔。` : '',
                coreGapCount > 0 ? `${coreGapCount} 檔法人／融資資料未齊或來源完整度未確認。` : '',
                partialCount > 0 ? `${partialCount} 檔大戶資料補齊中（TDCC 週更）。` : '',
                failedCount > 0 ? `${failedCount} 檔籌碼資料未齊。` : '',
                dayLagCount > 0 ? `${dayLagCount} 檔法人／融資停在較早交易日，已逐列標示。` : '',
                h(
                  'span',
                  { className: 'chip-mobile-note' },
                  ' 手機版省略大戶與融資欄，轉橫向或桌機看完整體檢。'
                )
              )
            ),
          ]
        : h(
            'div',
            {
              'data-testid': 'chips-aggregate-only-notice',
              role: 'status',
              className: 'chips-focus-unavailable chips-holdings-footnote-text',
              style: {
                marginTop: 24,
                padding: '18px 0',
                borderTop: '1px solid rgba(11,18,14,0.08)',
                color: 'var(--iron)',
              },
            },
            h('p', { style: { margin: 0 } }, '這個組合只看合計，不列個股籌碼。')
          )
    )
  )
}

/**
 * Format an ISO YYYY-MM-DD as `MM / DD`, or null when the input is not a real
 * dated value. This NEVER falls back to today — the §3 大戶 kicker must show no
 * date rather than fabricate one for weekly TDCC data that hasn't resolved a
 * single 本期.
 *
 * @param {unknown} iso
 * @returns {string | null}
 */
function formatMonthDayIso(iso) {
  if (typeof iso !== 'string') return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  // Reject impossible calendar dates (e.g. 2026-02-31) so a malformed upstream
  // 大戶 date never renders as a nonsensical「本期 02 / 31」. bigAsOf flows from
  // latestRowDate (raw row dates), which is less validated than §1's snapshot
  // date — mirrors the API's isRealCalendarDate guard at the UI boundary.
  const t = Date.parse(`${iso}T00:00:00Z`)
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null
  const [, mm, dd] = iso.split('-')
  return `${mm} / ${dd}`
}

/**
 * §3 holding ↔ chip-record join. Live wins; demo fixtures are gated by isDemo.
 * Production gaps render with em-dashes — never named mock numbers.
 *
 * @param {ReadonlyArray<{ code: string, name?: string, kind?: string }>} holdings
 * @param {Map<string, any>} liveByCode
 * @param {Record<string, any> | null} [demoHoldingsByCode]
 */
function partitionHoldingsForChips(holdings, liveByCode, demoHoldingsByCode = null) {
  const stocks = []
  let skipped = 0
  for (const item of holdings || []) {
    const code = String(item?.code || '').trim()
    if (!code) continue
    const kind = String(item?.kind || '').toLowerCase()
    if (kind && kind !== 'stock') {
      skipped += 1
      continue
    }
    const live = liveByCode.get(code)
    if (live && live.status !== 'fetch_failed') {
      stocks.push({
        code,
        name: String(item?.name || ''),
        chip: {
          status: live.status,
          sources: live.sources,
          inst: live.inst,
          big: live.big,
          margin: live.margin,
          verdict: live.verdict,
        },
        verdictTone: live.tone || getVerdictTone(live.verdict),
        status: live.status,
        source: 'live',
        // Per CHIPS-PAGE-SPEC §4.5: a verdict computed from incomplete
        // data (e.g. TDCC 大戶 unavailable for register-tier accounts)
        // carries isFallback:true so the row can flag 推估結果，僅供參考.
        isFallback:
          typeof live.isFallback === 'boolean' ? live.isFallback : live.status === 'partial',
      })
      continue
    }
    const demo = demoHoldingsByCode?.[code]
    if (demo) {
      stocks.push({
        code,
        name: String(item?.name || ''),
        chip: demo,
        verdictTone: getVerdictTone(demo.verdict),
        status: 'demo',
        source: 'demo',
        isFallback: true,
      })
      continue
    }

    stocks.push({
      code,
      name: String(item?.name || ''),
      chip: { inst: null, big: null, margin: null, verdict: '資料未齊' },
      verdictTone: 'iron',
      status: live?.status || 'no_coverage',
      source: live?.status === 'fetch_failed' ? 'fetch_failed' : 'unavailable',
      isFallback: true,
    })
  }
  return { stocks, skipped }
}

export default ChipsPanel
