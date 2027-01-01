// @ts-check
import { roundReturnPctForDisplay } from '../src/lib/holdingMath.js'
import { withPrimaryAccountOwnerAuth } from './_lib/primary-account-auth.js'
// Vercel Serverless Function — 週報素材 API
// 回傳 HTML 頁面，讓 Claude.ai 的 web fetch 能正確解析
//
// SECURITY (B1 A-#194): this page is the primary account's holdings + strategy brain + recent
// analysis in one document. withApiAuth alone only proved the caller was authenticated, so any
// second principal admitted to JCV_ALLOWED_USERS would have read the whole dossier. The stores
// behind it are global singletons, so the boundary is primary-owner/operator — not a portfolio
// scope, which would invent a scope the stores do not have.
import {
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  readBrainObjectWithMeta,
  readBrainWithMeta,
} from './_lib/brain-store.js'
import {
  readAnalysisHistoryIndexWithMeta,
  readAnalysisHistoryRecordWithMeta,
} from './_lib/analysis-history-store.js'
import { certifyClosePriceCandidate } from './_lib/close-price-read-guard.js'
import { readClosePricesWithMeta } from './_lib/close-price-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from './_lib/snapshot-walkback.js'
import { formatTaipeiClockHHMM, getTaipeiClock } from '../src/lib/datetime.js'
import { valueHoldingsFromCloseSnapshot } from '../src/lib/closeSnapshotValuation.js'
import { isClosedEvent, summarizeClosedEventHitRate } from '../src/lib/eventUtils.js'
import { isSkippedClosePriceInstrument } from '../src/lib/instrumentTypes.js'
import { resolveLastTradingDayKey } from '../src/lib/market.js'
import { parseFormattedNumber, roundDecimal, toNullableNumber } from '../src/lib/numericUtils.js'
import { readReportTodayPnl } from '../src/lib/dailyPnlAggregate.js'
import { FIXED_NO_AI_COPY, isFixedFormatDailyReport } from '../src/lib/fixedClosingReport.js'
import { renderFixedMarketNotePlainText } from '../src/lib/fixedMarketNote.js'
import {
  formatUnitCostForText,
  getHoldingDisplayMetric,
  formatHoldingDisplayValue,
  isInvalidQtyLike,
  isUnpricedAggregate,
} from '../src/lib/holdingDisplayMetrics.js'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function parseTime(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const normalized = /^\d{4}\/\d{2}\/\d{2}/.test(text) ? text.replace(/\//g, '-') : text
  const millis = Date.parse(normalized)
  return Number.isFinite(millis) ? millis : null
}

function getHistorySortTime(report) {
  for (const key of ['uploadedAt', 'updatedAt', 'createdAt', 'generatedAt']) {
    const millis = parseTime(report?.[key])
    if (millis != null) return millis
  }

  const date = String(report?.date || '').trim()
  const time = String(report?.time || '').trim()
  return parseTime([date, time].filter(Boolean).join('T'))
}

function compareHistoryRecords(left, right) {
  const leftTime = getHistorySortTime(left)
  const rightTime = getHistorySortTime(right)
  if (leftTime != null && rightTime != null && leftTime !== rightTime) {
    return rightTime - leftTime
  }
  if (leftTime != null && rightTime == null) return -1
  if (leftTime == null && rightTime != null) return 1

  const leftId = Number(left?.id)
  const rightId = Number(right?.id)
  if (Number.isFinite(leftId) && Number.isFinite(rightId) && leftId !== rightId) {
    return rightId - leftId
  }

  return 0
}

/**
 * When the rendered holdings numbers were written, as a provenance fact.
 *
 * `price`/`value`/`pnl`/`pct` are baked into the stored holdings object at write
 * time and this handler never re-prices them, so every number below is as old as
 * that write. Printing only the generation date let a five-week-old snapshot read
 * as today's material.
 *
 * This is deliberately NOT labelled as a trading-day as-of: the stored shape
 * carries no data date at all, and a cache timestamp dressed up as one would be a
 * freshness claim nothing backs. Stamping a real as-of belongs to the producer.
 */
function resolveSectionWriteTime(meta) {
  for (const key of ['asOf', 'cacheUpdatedAt']) {
    const raw = String(meta?.[key] || '').trim()
    if (raw) return raw
  }
  return null
}

function getOldestDegradedMarker(metas) {
  const markers = []
  for (const item of metas) {
    const meta = item?.meta || item
    if (meta?.degraded !== true) continue
    for (const key of ['cacheUpdatedAt', 'asOf']) {
      const raw = String(meta?.[key] || '').trim()
      if (!raw) continue
      markers.push({
        raw,
        millis: parseTime(raw),
      })
    }
  }

  const parseable = markers.filter((marker) => marker.millis != null)
  if (parseable.length > 0) {
    return parseable.sort((left, right) => left.millis - right.millis)[0].raw
  }

  return markers[0]?.raw || null
}

function createDegradedReadMeta(error) {
  return {
    source: null,
    degraded: true,
    degradedReason: error?.code || error?.name || 'read-error',
    asOf: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
    writable: false,
  }
}

async function safeReadSection(fn) {
  try {
    return await fn()
  } catch (error) {
    console.warn?.('[report] section read failed; rendering degraded empty state:', error)
    return {
      payload: null,
      meta: createDegradedReadMeta(error),
    }
  }
}

function hasDisplayedDegradedCache(items) {
  return items.some((item) => {
    const meta = item?.meta || item
    if (meta?.degraded !== true) return false
    if (item && typeof item === 'object' && 'payload' in item && item.payload != null) return true
    return String(meta?.cacheUpdatedAt || '').trim() !== ''
  })
}

function renderDegradedBanner(items) {
  const degradedItems = items.filter((item) => (item?.meta || item)?.degraded === true)
  if (degradedItems.length === 0) return ''

  if (!hasDisplayedDegradedCache(degradedItems)) {
    return '<p role="alert"><strong>⚠️ 資料暫時無法載入（GCS 短暫不可用），請稍後重整</strong></p>'
  }

  const oldest = getOldestDegradedMarker(degradedItems)
  const suffix = oldest ? `；最舊快取：${esc(oldest)}` : ''
  return `<p role="alert"><strong>⚠️ 部分資料暫以最近成功快取顯示（GCS 短暫不可用）</strong>${suffix}</p>`
}

async function readHistoryWithMeta({ limit = 7 } = {}) {
  const metas = []
  const observations = []
  let indexResult
  let indexPayloadForBanner = null

  try {
    indexResult = await readAnalysisHistoryIndexWithMeta({ includeSidecarOnMiss: true })
    indexPayloadForBanner = indexResult?.rawPayload ?? null
  } catch (error) {
    console.warn?.('[report] analysis history index read failed; rendering empty history:', error)
    indexResult = {
      payload: [],
      meta: createDegradedReadMeta(error),
    }
  }

  metas.push(indexResult?.meta)
  observations.push({
    payload: indexPayloadForBanner,
    meta: indexResult?.meta,
  })

  const recordRefs = Array.isArray(indexResult?.payload)
    ? indexResult.payload.slice().sort(compareHistoryRecords).slice(0, limit)
    : []
  const history = []

  for (const recordRef of recordRefs) {
    try {
      const recordResult = await readAnalysisHistoryRecordWithMeta(recordRef, null, {
        includeSidecarOnMiss: true,
      })
      metas.push(recordResult?.meta)
      observations.push({
        payload: recordResult?.payload ?? null,
        meta: recordResult?.meta,
      })
      if (recordResult?.payload) history.push(recordResult.payload)
    } catch (error) {
      console.warn?.('[report] analysis history record read failed; skipping record:', error)
      const meta = createDegradedReadMeta(error)
      metas.push(meta)
      observations.push({
        payload: null,
        meta,
      })
    }
  }

  return { history, metas, observations }
}

// ── Valuation as-of (freshness contract R1/R3/R5/R6) ────────────────────────────────────────
//
// The holdings object carries prices the CLIENT baked in at an unknown date, and no position date
// at all. The only market date this page can honestly print is the trading day of the close-price
// snapshot it re-prices the close-eligible holdings against — resolved through the canonical
// trading-day resolver (R5) and the bounded walk-back (R1). Weekends resolve to Friday and are not
// a fallback; a trading day whose snapshot has not landed yet walks back and says so (R6).
//
// Two things this deliberately does NOT claim: that the numbers match the dashboard (the client
// uses a composite TWSE/FinMind + Shioaji overlay; this page prices at shioaji-raw and says so), and
// that the holdings LIST is as of that day (its date is unknown — the page says that too).
const CLOSE_WALKBACK_MAX_BACK = 16
const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六']

function formatMarketDay(key) {
  const normalized = String(key || '').trim()
  const parsed = new Date(`${normalized}T00:00:00Z`)
  if (!normalized || Number.isNaN(parsed.getTime())) return normalized || '—'
  return `${normalized}(週${WEEKDAY_ZH[parsed.getUTCDay()]})`
}

function formatGenerationClock(now) {
  const clock = getTaipeiClock(now)
  return `${formatMarketDay(clock.marketDate)} ${formatTaipeiClockHHMM(now)} Asia/Taipei`
}

/**
 * Resolve the close-price snapshot this page may value holdings against.
 * Mirrors api/close-price.js: a degraded authority with a usable local copy is last-known-good;
 * a degraded authority with nothing local is a read error, never a clean miss.
 */
async function resolveValuationBasis(now) {
  const todayKey = getTaipeiClock(now).marketDate
  const requestedDate = resolveLastTradingDayKey(todayKey)
  let lastKnownGood = false
  const walk = await readLatestAvailableSnapshot(
    async (candidateDate) => {
      // Shared with /api/close-price so both certify a stored object the same way (#1103 PR-A).
      const { snapshot, storageMeta } = certifyClosePriceCandidate(
        await readClosePricesWithMeta(candidateDate),
        candidateDate,
        'report'
      )
      if (!snapshot) return null
      if (storageMeta?.degraded === true) lastKnownGood = true
      return snapshot
    },
    requestedDate,
    { maxBack: CLOSE_WALKBACK_MAX_BACK }
  )
  const base = {
    todayKey,
    requestedDate,
    scannedDates: Array.isArray(walk.scannedDates) ? walk.scannedDates : [],
    lastKnownGood,
  }
  switch (walk.status) {
    case 'resolved':
    case 'walkback-resolved':
      if (!walk.snapshot || !walk.resolvedDate) {
        throw new Error('[report] resolved walkback result violated its invariant')
      }
      return {
        ...base,
        status: 'ok',
        resolvedDate: walk.resolvedDate,
        isFallback: walk.isFallback,
        snapshot: walk.snapshot,
      }
    case 'window-exhausted':
    case 'read-error':
    case 'invalid-snapshot':
    case 'invalid-request':
      return { ...base, status: walk.status, resolvedDate: null, isFallback: false, snapshot: null }
    default:
      return assertNeverSnapshotWalkbackStatus(walk.status, 'report')
  }
}

function describeHoldingIdentity(item) {
  return `${esc(item?.name)}(${esc(item?.code)})`
}

async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')

  if (req.method !== 'GET') return res.status(405).send('Method not allowed')

  try {
    const [brainResult, evtResult, holdResult, historyResult] = await Promise.all([
      safeReadSection(() => readBrainWithMeta()),
      safeReadSection(() =>
        readBrainObjectWithMeta(LEGACY_EVENTS_KEY, { includeSidecarOnMiss: true })
      ),
      safeReadSection(() =>
        readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY, { includeSidecarOnMiss: true })
      ),
      safeReadSection(() => readHistoryWithMeta()),
    ])
    const brain = brainResult?.payload || null
    const events = evtResult?.payload || null
    const holdings = holdResult?.payload || null
    const history = Array.isArray(historyResult?.history) ? historyResult.history : []
    const storageObservations = [
      { payload: brain, meta: brainResult?.meta },
      { payload: events, meta: evtResult?.meta },
      { payload: holdings, meta: holdResult?.meta },
      ...(Array.isArray(historyResult?.observations)
        ? historyResult.observations
        : [{ payload: null, meta: historyResult?.meta }]),
    ]

    const now = new Date()
    const rawHoldings = holdings && Array.isArray(holdings) ? holdings : []
    const closeEligibleCount = rawHoldings.filter(
      (item) => !isSkippedClosePriceInstrument(item)
    ).length
    // R4: an empty list, or one the close-price universe covers nothing of, needs no market as-of —
    // do not touch the price authority for it.
    const valuation = closeEligibleCount > 0 ? await resolveValuationBasis(now) : null
    // When the list has nothing the close universe covers (e.g. warrants only) there is no market
    // date to prove, but the classification — and the cost the owner entered — is still honest to
    // print. Same helper, no prices: every row lands in `excluded` with its reason.
    const priced =
      valuation?.status === 'ok'
        ? valueHoldingsFromCloseSnapshot(rawHoldings, valuation.snapshot)
        : rawHoldings.length > 0 && closeEligibleCount === 0
          ? valueHoldingsFromCloseSnapshot(rawHoldings, null)
          : null
    const valuationUsable = valuation?.status === 'ok' && priced != null
    const collectorErrorCount = toNullableNumber(valuation?.snapshot?.meta?.errorCount) ?? 0
    const dataStatus =
      valuation == null
        ? 'not-needed'
        : valuation.status !== 'ok'
          ? valuation.status
          : priced.coverage.priced === priced.coverage.eligible && collectorErrorCount === 0
            ? 'ok'
            : 'partial'
    res.setHeader('x-report-data-status', dataStatus)
    const strict = String(req.query?.strict || '') === '1'

    const generationClock = formatGenerationClock(now)
    const holdingsCacheObservedAt = resolveSectionWriteTime(holdResult?.meta)
    const holdingsCacheSource = String(holdResult?.meta?.source || '').trim() || '不明'
    let html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>持倉看板週報素材</title></head><body>'
    html += `<h1>持倉看板週報素材</h1><p>生成時間：${generationClock}</p>`
    if (valuation?.status === 'ok') {
      html += `<p data-report-valuation-asof>持股估值價格截至：${formatMarketDay(valuation.resolvedDate)} 收盤 · 口徑 ${esc(valuation.snapshot?.basis || 'shioaji-raw')} · 覆蓋 ${priced.coverage.priced}/${priced.coverage.eligible} 檔</p>`
      if (valuation.isFallback) {
        html += `<p role="alert">要求的交易日 ${formatMarketDay(valuation.requestedDate)} 沒有完整收盤快照，退回上一完整交易日 ${formatMarketDay(valuation.resolvedDate)}。</p>`
      }
      if (valuation.lastKnownGood) {
        html += '<p role="alert">價格來源目前 degraded，本頁使用最近可用的本機快照。</p>'
      }
      if (collectorErrorCount > 0) {
        html += `<p>收盤快照收集時有 ${collectorErrorCount} 個來源錯誤，覆蓋可能不完整。</p>`
      }
      html +=
        '<p>持股清單資料日：未知（依最後同步）；本頁為該清單按上述收盤價試算，可能與首頁的複合報價口徑不同。</p>'
    } else if (valuation != null) {
      html += `<p role="alert">無法證明資料截至日（狀態：${esc(valuation.status)}；要求交易日 ${formatMarketDay(valuation.requestedDate)}；掃描 ${valuation.scannedDates.length > 0 ? valuation.scannedDates.map(esc).join('、') : '—'}）；本頁不印估值數字。</p>`
    }
    html += `<p>持股資料儲存層觀測時間（非市場截至日）：${holdingsCacheObservedAt ? esc(holdingsCacheObservedAt) : '不明'} · source=${esc(holdingsCacheSource)}</p>`
    html += renderDegradedBanner(storageObservations)

    if (strict && valuation != null && valuation.status !== 'ok') {
      html += '</body></html>'
      return res.status(503).send(html)
    }

    if (rawHoldings.length > 0 && valuationUsable) {
      const rows = priced.rows
      const agg = priced.aggregate
      const money = (v) =>
        formatHoldingDisplayValue(v, (n) => {
          const rounded = roundDecimal(n, 0)
          return rounded == null ? '—' : rounded.toLocaleString()
        })
      const signed = (v, suffix = '') =>
        formatHoldingDisplayValue(v, (n) => {
          const rounded = suffix === '%' ? roundReturnPctForDisplay(n, 2) : roundDecimal(n, 0)
          if (rounded == null) return '—'
          return `${rounded >= 0 ? '+' : ''}${rounded}${suffix}`
        })
      const roundedAggRet = roundReturnPctForDisplay(agg.retPct, 2)
      const retText =
        roundedAggRet == null ? '—' : `${roundedAggRet >= 0 ? '+' : ''}${roundedAggRet.toFixed(2)}%`
      const noClose = priced.excluded.filter((item) => item.reason === 'no-close')
      const notCovered = priced.excluded.filter((item) => item.reason === 'not-covered')
      const invalidQty = priced.excluded.filter((item) => item.reason === 'invalid-qty')
      const missingParts = [
        noClose.length > 0 ? `${noClose.length} 檔在截至日無收盤價未計入` : '',
        notCovered.length > 0 ? `${notCovered.length} 檔此來源不涵蓋未估值` : '',
        invalidQty.length > 0 ? `${invalidQty.length} 檔股數讀不到未計入` : '',
        agg.missingCostCount > 0 ? `${agg.missingCostCount} 檔缺成本未計入損益／報酬` : '',
      ].filter(Boolean)
      const missingNote = missingParts.length > 0 ? `（另有 ${missingParts.join('；')}）` : ''
      const noValuedParts = [
        noClose.length > 0 ? `${noClose.length} 檔在截至日無收盤價未計入` : '',
        notCovered.length > 0 ? `${notCovered.length} 檔此來源不涵蓋未估值` : '',
        invalidQty.length > 0 ? `${invalidQty.length} 檔股數讀不到未計入` : '',
        agg.missingCostCount > 0 ? `其中 ${agg.missingCostCount} 檔也缺成本` : '',
      ].filter(Boolean)
      const noValuedNote = noValuedParts.length > 0 ? `（${noValuedParts.join('；')}）` : ''

      const hasNoValuedHoldings =
        isUnpricedAggregate(agg) ||
        (agg.pricedCount === 0 && (agg.missingPriceCount > 0 || agg.invalidQtyCount > 0))

      html += '<h2>投資組合總覽</h2>'
      // A8 / SWEEP-41: when zero holdings could be valued (all missing-price or all invalid-qty),
      // cost / market value / P&L / return are unknown — render '—', never a fabricated 0.
      // Preserve dual missing-price + missing-cost wording (`其中 N 檔也缺成本`).
      html += hasNoValuedHoldings
        ? `<p>總成本：— | 總市值：— | 損益：—（—）${noValuedNote}</p>`
        : `<p>總成本：${money(agg.costBasis)} | 總市值：${money(agg.pricedValue)} | 損益：${signed(agg.pnl)}（${retText}）${missingNote}</p>`
      html += `<p>持股數：${rows.length} 檔</p>`
      if (noClose.length > 0) {
        html += `<p>以下 ${noClose.length} 檔在截至日無收盤價，未計入：${noClose.map(describeHoldingIdentity).join('、')}</p>`
      }
      if (notCovered.length > 0) {
        html += `<p>以下 ${notCovered.length} 檔此來源不涵蓋（權證／指數／債券），市場日期未知，未估值：${notCovered.map(describeHoldingIdentity).join('、')}</p>`
      }
      if (invalidQty.length > 0) {
        html += `<p>以下 ${invalidQty.length} 檔股數讀不到，未計入：${invalidQty.map(describeHoldingIdentity).join('、')}</p>`
      }

      html +=
        '<h2>持倉明細</h2><table><tr><th>名稱</th><th>類型</th><th>數量</th><th>成本</th><th>現價</th><th>市值</th><th>損益</th><th>報酬率</th></tr>'
      rows.forEach((holding) => {
        const m = getHoldingDisplayMetric(holding)
        // The row's own classification: two rows can share a code, so a lookup by code is wrong.
        const qtyCell =
          isInvalidQtyLike(holding) || holding.closeCoverage === 'invalid-qty'
            ? '股數讀不到'
            : `${holding.qty}股`
        const priceCell =
          holding.closeCoverage === 'not-covered'
            ? '此來源不涵蓋；市場日期未知'
            : m.hasMissingPrice || holding.price == null
              ? '無收盤價'
              : holding.price
        const costCell = m.hasMissingCost ? '資料缺失' : formatUnitCostForText(holding.cost)
        html += `<tr><td>${esc(holding.name)}(${esc(holding.code)})</td><td>${esc(holding.type)}</td><td>${qtyCell}</td><td>${costCell}</td><td>${priceCell}</td><td>${money(m.value)}</td><td>${signed(m.pnl)}</td><td>${signed(m.pct, '%')}</td></tr>`
      })
      html += '</table>'

      const withPct = rows
        .map((holding) => ({ holding, m: getHoldingDisplayMetric(holding) }))
        .filter(({ m }) => m.pnl != null && m.pct != null)
      const winners = withPct.filter(({ m }) => m.pnl > 0).sort((a, b) => b.m.pct - a.m.pct)
      const losers = withPct.filter(({ m }) => m.pnl < 0).sort((a, b) => a.m.pct - b.m.pct)
      if (winners.length > 0) {
        html += `<p><strong>獲利排行：</strong>${winners.map(({ holding, m }) => `${esc(holding.name)}(${signed(m.pct, '%')})`).join('、')}</p>`
      }
      if (losers.length > 0) {
        html += `<p><strong>虧損排行：</strong>${losers.map(({ holding, m }) => `${esc(holding.name)}(${signed(m.pct, '%')})`).join('、')}</p>`
      }
    } else if (rawHoldings.length > 0) {
      // No provable valuation date, or nothing the close universe covers: identity + the owner's
      // own cost, never a price, value or P&L. The reason column says why each row is unvalued.
      if (valuation == null) {
        html +=
          '<p>持股清單資料日：未知（依最後同步）；本清單沒有任何收盤價來源可涵蓋的持股，故不估值。</p>'
      }
      html +=
        '<h2>持股清單（未估值）</h2><table><tr><th>名稱</th><th>類型</th><th>數量</th><th>成本</th><th>未估值原因</th></tr>'
      rawHoldings.forEach((item) => {
        // Each row by the same test the valuation uses, so a warrant beside a stock still reads as
        // not covered when the date cannot be proven. No row here has a proven date, so none is
        // "no close on that date".
        const reasonCell = isSkippedClosePriceInstrument(item)
          ? '此來源不涵蓋；市場日期未知'
          : '無法證明資料截至日'
        const parsedQty = isInvalidQtyLike(item) ? null : parseFormattedNumber(item?.qty)
        const qtyCell = parsedQty != null ? `${parsedQty}股` : '股數讀不到'
        const cost = parseFormattedNumber(item?.cost)
        html += `<tr><td>${describeHoldingIdentity(item)}</td><td>${esc(item?.type)}</td><td>${qtyCell}</td><td>${cost == null ? '資料缺失' : formatUnitCostForText(cost)}</td><td>${reasonCell}</td></tr>`
      })
      html += '</table>'
    } else {
      html += '<h2>持倉明細</h2><p>（尚未同步）</p>'
    }

    if (brain) {
      html += '<h2>策略大腦</h2>'
      html += `<p>累計分析：${brain.stats?.totalAnalyses || 0} 次 | 命中率：${brain.stats?.hitRate || '計算中'} | 更新：${brain.lastUpdate || '—'}</p>`
      if (brain.rules?.length > 0) {
        html += '<h3>核心規則</h3><ol>'
        brain.rules.forEach((rule) => {
          html += `<li>${esc(rule)}</li>`
        })
        html += '</ol>'
      }
      if (brain.commonMistakes?.length > 0) {
        html += `<p><strong>常犯錯誤：</strong>${brain.commonMistakes.map(esc).join('、')}</p>`
      }
      if (brain.lessons?.length > 0) {
        html += '<h3>最近教訓</h3><ul>'
        brain.lessons.slice(-5).forEach((lesson) => {
          html += `<li>[${esc(lesson.date)}] ${esc(lesson.text)}</li>`
        })
        html += '</ul>'
      }
    } else {
      html += '<h2>策略大腦</h2><p>（尚未建立）</p>'
    }

    if (events && Array.isArray(events)) {
      const safeEvents = events.filter(Boolean)
      const past = safeEvents.filter(isClosedEvent)
      const pending = safeEvents.filter((event) => !isClosedEvent(event))
      const { hits, total } = summarizeClosedEventHitRate(safeEvents)

      html += '<h2>事件預測</h2>'
      html += `<p>命中率：${total > 0 ? `${Math.round((hits / total) * 100)}%（${hits}/${total}）` : '尚無'}</p>`

      if (past.length > 0) {
        html += '<h3>已驗證</h3><ul>'
        past.forEach((event) => {
          const verdict = event.correct === true ? '✓' : event.correct === false ? '✗' : '未判'
          html += `<li>[${verdict}] ${esc(event.date)} ${esc(event.title)} — ${event.pred === 'up' ? '看漲' : event.pred === 'down' ? '看跌' : '中性'} | ${esc(event.actualNote || '—')}</li>`
        })
        html += '</ul>'
      }

      if (pending.length > 0) {
        html += '<h3>待驗證</h3><ul>'
        pending.forEach((event) => {
          html += `<li>[⏳] ${esc(event.date)} ${esc(event.title)} — ${event.pred === 'up' ? '看漲' : event.pred === 'down' ? '看跌' : '中性'} | ${esc(event.predReason || '—')}</li>`
        })
        html += '</ul>'
      }
    }

    if (history.length > 0) {
      html += '<h2>近 7 日分析</h2>'
      history.forEach((report) => {
        // `null >= 0` is true, so the unguarded form printed the canonical
        // all-missing record as 損益+null (and a legacy missing field as
        // 損益undefined). generate-daily-analysis deliberately persists
        // `totalTodayPnl: null` when every holding lacks a quote rather than
        // fabricating a complete-looking 0 — the renderer has to say so too.
        // Same guard SWEEP-2 (#22) already put on the AI prompt path.
        const todayPnl = readReportTodayPnl(report)
        const reportPnlText =
          todayPnl.totalTodayPnl == null
            ? `—（資料缺失${todayPnl.isUnavailable ? `：${todayPnl.coverageNote}` : ''}）`
            : `${todayPnl.totalTodayPnl >= 0 ? '+' : ''}${todayPnl.totalTodayPnl}${todayPnl.coverageSuffix}`
        html += `<h3>【${esc(report.date)} ${esc(report.time)}】損益${esc(reportPnlText)}</h3>`
        if (isFixedFormatDailyReport(report)) {
          const fixedText =
            String(report.plainText || '').trim() ||
            renderFixedMarketNotePlainText(report.fixedMarketNote) ||
            String(report.summary || '').trim()
          html += `<p><strong>${esc(FIXED_NO_AI_COPY)}</strong></p>`
          if (fixedText) html += `<pre>${esc(fixedText)}</pre>`
        } else if (report.aiInsight) {
          html += `<p>${esc(report.aiInsight)}</p>`
        }
        html += '<hr>'
      })
    }

    html += '<hr><p>以上為持倉看板自動生成的週報素材。</p></body></html>'
    return res.status(200).send(html)
  } catch (error) {
    return res.status(500).send(`錯誤: ${error.message}`)
  }
}

export default withPrimaryAccountOwnerAuth(handler)
