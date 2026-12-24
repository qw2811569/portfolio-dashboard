import { buildInternalAuthHeaders } from '../_lib/auth-middleware.js'
import { getPrivateBlobToken } from '../_lib/blob-tokens.js'
import {
  withUpstreamTimeout,
  raceDeadline,
  UPSTREAM_FETCH_TIMEOUT_MS,
  isHealthyInternalJson,
} from '../_lib/upstream-timeout.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { loadLocalEnvIfPresent } from '../_lib/local-env.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { readRecentAnalysisHistory, saveAnalysisHistoryReport } from '../_lib/analysis-history.js'
import { loadFixedMarketNoteData } from '../_lib/fixed-market-note-data.js'
import { loadActivePortfolioIds } from './snapshot-portfolios.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import {
  compareDailyReportsByCanonicalPriority,
  isDiagnosticDailyReport,
} from '../../src/lib/dailyReportContract.js'
import { formatTaipeiClockHHMM } from '../../src/lib/datetime.js'
import {
  buildFixedClosingReport,
  compareFixedClosingReports,
  evaluateFixedClosingCoverage,
  isFixedFormatDailyReport,
} from '../../src/lib/fixedClosingReport.js'
import {
  FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
  FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS,
  FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS,
  isDatasetNotApplicableForDossier,
  resolveFinMindDailyConfirmationMarketDate,
  summarizeFinMindDailyConfirmation,
} from '../../src/lib/finmindPromptRuntime.js'

const DEFAULT_TIMEZONE = 'Asia/Taipei'
const OWNER_PORTFOLIO_ID = 'me'
const CONFIRM_CUTOFF_HOUR_TPE = 21
const CONFIRM_CUTOFF_MINUTE_TPE = 30
const CONFIRM_CRON_JOB = 'confirm-daily-report'
// Whole-run deadline for confirm. The unit runs under `curl --max-time 300`
// (deploy/systemd/jcv-confirm-daily-report.service, Type=oneshot). NOTE: that curl budget bounds the systemd
// CLIENT, not this handler — curl disconnecting at 300s does not abort the Node request (no `req.on('close')`
// wiring), and `markCronOutcome` runs BEFORE `res.json()`, so the freshness marker still persists even on an
// overrun. So this deadline is NOT about beating a SIGKILL; it exists to (a) keep the run PROMPT and (b) DEFER
// remaining work honestly instead of hanging or confirming on a partial dossier set.
//
// The budget is measured from request ENTRY (see `runStartMs` in confirmDailyReports) so it INCLUDES the
// registry loader — which is itself bounded (snapshot-portfolios readJsonFromFirstBlob wraps its blob list in
// raceDeadline(30s) and reads the signed blob via an upstream-timeout fetch, so the loader worst case is ≤~60s).
// Stop STARTING new codes/portfolios once 120s of wall-clock is spent; the remaining ~180s of the 300s window
// comfortably covers the worst in-flight tail — one committed code (4 datasets × the ~30s per-fetch cap from
// PR #758 = ≤120s) plus the terminal report write and marker — with real slack. Deferred reports stay
// t0-preliminary and retry the next run.
const CONFIRM_START_DEADLINE_MS = 120 * 1000

function getBlobToken() {
  return getPrivateBlobToken()
}

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function normalizeReportDateKey(value = '') {
  return String(value || '')
    .trim()
    .replace(/-/g, '/')
    .slice(0, 10)
}

function normalizeMarketDate(value = '') {
  const normalized = String(value || '')
    .trim()
    .replace(/\//g, '-')
    .slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : ''
}

function shiftMarketDateMonths(dateKey, months) {
  const normalized = normalizeMarketDate(dateKey)
  const [year, month, day] = normalized.split('-').map((part) => Number(part))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return ''

  const firstOfTargetMonth = new Date(Date.UTC(year, month - 1 + months, 1))
  const targetYear = firstOfTargetMonth.getUTCFullYear()
  const targetMonth = firstOfTargetMonth.getUTCMonth()
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const clampedDay = Math.min(day, daysInTargetMonth)
  return new Date(Date.UTC(targetYear, targetMonth, clampedDay)).toISOString().slice(0, 10)
}

export function computeMonthlyStartDate(marketDate = '', datasetKey = '') {
  const normalizedMarketDate = normalizeMarketDate(marketDate) || formatTaipeiMarketDate()
  const monthsBack = String(datasetKey || '').trim() === 'revenue' ? 13 : 12
  return shiftMarketDateMonths(normalizedMarketDate, -monthsBack)
}

function getMonthlyAvailabilityCadence(datasetKey = '') {
  return String(datasetKey || '').trim() === 'revenue' ? 'monthly' : 'quarterly'
}

function extractLatestDatasetDate(rows = []) {
  return (
    (Array.isArray(rows) ? rows : [])
      .map((row) => normalizeMarketDate(row?.date || row?.revenuePeriod || row?.revenueMonth))
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || null
  )
}

function getTaipeiClockParts(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.map((part) => [part.type, part.value]))
}

export function formatTaipeiMarketDate(value = new Date()) {
  const parts = getTaipeiClockParts(value)
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function isPastDailyConfirmationCutoff(value = new Date()) {
  const parts = getTaipeiClockParts(value)
  const hour = Number(parts.hour)
  const minute = Number(parts.minute)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return false
  return hour * 60 + minute >= CONFIRM_CUTOFF_HOUR_TPE * 60 + CONFIRM_CUTOFF_MINUTE_TPE
}

function shiftMarketDate(dateKey, days) {
  const [year, month, day] = String(dateKey || '')
    .split('-')
    .map((part) => Number(part))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return ''
  }
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

export function resolveDailyConfirmationTargetMarketDate(value = new Date()) {
  const taipeiMarketDate = formatTaipeiMarketDate(value)
  return isPastDailyConfirmationCutoff(value)
    ? taipeiMarketDate
    : shiftMarketDate(taipeiMarketDate, -1)
}

function dedupeStrings(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )
  )
}

function resolveReportCodeMeta(report, code) {
  const changes = Array.isArray(report?.changes) ? report.changes : []
  const coverage = Array.isArray(report?.finmindConfirmation?.coverage)
    ? report.finmindConfirmation.coverage
    : []
  const change = changes.find((item) => String(item?.code || '').trim() === code) || {}
  const coverageRow = coverage.find((item) => String(item?.code || '').trim() === code) || {}
  const type =
    String(change.type || change.instrumentType || coverageRow.instrumentTypeKey || '').trim() ||
    String(coverageRow.instrumentType || '').trim()

  return {
    code,
    name: String(change.name || coverageRow.name || code).trim() || code,
    type,
    position: {
      type,
    },
  }
}

function extractReportCodes(report) {
  const changeCodes = (Array.isArray(report?.changes) ? report.changes : []).map(
    (item) => item?.code
  )
  const pendingCodes = Array.isArray(report?.finmindConfirmation?.pendingCodes)
    ? report.finmindConfirmation.pendingCodes
    : []
  return dedupeStrings([...changeCodes, ...pendingCodes])
}

function countApplicableDatasets(report) {
  const direct = Number(report?.finmindConfirmation?.applicableDatasets)
  if (Number.isFinite(direct) && direct >= 0) return direct

  return (
    Array.isArray(report?.finmindConfirmation?.coverage) ? report.finmindConfirmation.coverage : []
  ).reduce((sum, item) => {
    const applicableDatasets = Number(item?.applicableDatasets)
    if (Number.isFinite(applicableDatasets) && applicableDatasets >= 0) {
      return sum + applicableDatasets
    }

    const totalDatasets = Number(item?.totalDatasets)
    return sum + (Number.isFinite(totalDatasets) && totalDatasets >= 0 ? totalDatasets : 0)
  }, 0)
}

function classifyFetchError(error) {
  const text = [error?.message, error?.name, error?.code, error]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ')
  if (/quota|upper limit|rate limit|429|402|governor blocked/i.test(text)) {
    return 'quota-exceeded'
  }
  if (/timeout|timed out|503|504|502|abort/i.test(text)) return 'api-timeout'
  return 'analysis-unavailable'
}

async function readJsonSafely(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function fetchFinMindDatasetViaApi(
  datasetKey,
  code,
  {
    origin = 'http://127.0.0.1:3002',
    fetchImpl = fetch,
    marketDate = '',
    endDate = '',
    signal = null,
  } = {}
) {
  const url = new URL('/api/finmind', origin)
  url.searchParams.set('dataset', datasetKey)
  url.searchParams.set('code', code)
  url.searchParams.set('cache_ok', '1')
  const startDate = normalizeMarketDate(marketDate)
  const normalizedEndDate = normalizeMarketDate(endDate)
  if (startDate) {
    url.searchParams.set('start_date', startDate)
    url.searchParams.set('end_date', normalizedEndDate || startDate)
  } else if (normalizedEndDate) {
    url.searchParams.set('end_date', normalizedEndDate)
  }

  const response = await fetchImpl(
    url,
    withUpstreamTimeout({
      headers: buildInternalAuthHeaders(),
      ...(signal ? { signal } : {}),
    })
  )
  const payload = await readJsonSafely(response)
  if (!response.ok) {
    throw new Error(payload?.error || `FinMind ${datasetKey} failed (${response.status})`)
  }
  // A 2xx whose body did not parse or lacks the `data` array is a BROKEN response (proxy HTML / captcha /
  // truncation), not a valid-empty dataset. Throwing here surfaces it as a dataset fetch error → fetchOutage →
  // still_t0, instead of silently confirming on fake-empty data and stamping a stale-green marker.
  if (!isHealthyInternalJson(payload, 'data')) {
    throw new Error(`FinMind ${datasetKey} returned a malformed 2xx body (no data array)`)
  }

  return {
    data: payload.data,
    source: String(payload?.source || '').trim() || 'finmind-route',
    freshness:
      String(payload?.provenance?.freshness || '').trim() ||
      (String(payload?.source || '').includes('cache') ? 'cached' : 'live'),
    degradedMeta:
      payload?.degradedMeta && typeof payload.degradedMeta === 'object'
        ? payload.degradedMeta
        : null,
    fetchedAt: String(payload?.fetchedAt || '').trim() || null,
    provenance:
      payload?.provenance && typeof payload.provenance === 'object' ? payload.provenance : null,
    fallbackSnapshot:
      payload?.fallbackSnapshot && typeof payload.fallbackSnapshot === 'object'
        ? payload.fallbackSnapshot
        : null,
    error:
      payload?.degraded === true
        ? {
            reason:
              String(payload?.degradedMeta?.reason || payload?.reason || '').trim() ||
              'analysis-unavailable',
            message:
              String(
                payload?.degradedMeta?.liveError || payload?.warning || payload?.error || ''
              ).trim() || null,
          }
        : null,
  }
}

export async function fetchDailyConfirmationDossier(
  code,
  { origin, fetchImpl = fetch, marketDate = '', report, signal = null } = {}
) {
  const finmind = {}
  const datasets = {}

  for (const datasetKey of FINMIND_DAILY_CONFIRMATION_DATASET_KEYS) {
    try {
      const state = await fetchFinMindDatasetViaApi(datasetKey, code, {
        origin,
        fetchImpl,
        marketDate,
        signal,
      })
      finmind[datasetKey] = state.data
      datasets[datasetKey] = {
        data: state.data,
        isStale: false,
        error: state.error,
        degraded: Boolean(state.error || state.degradedMeta),
        degradedMeta: state.degradedMeta,
        fetchedAt: state.fetchedAt,
        freshness: state.freshness,
        source: state.source,
        provenance: state.provenance,
        fallbackSnapshot: state.fallbackSnapshot,
      }
    } catch (error) {
      finmind[datasetKey] = []
      datasets[datasetKey] = {
        data: [],
        isStale: false,
        error: {
          reason: classifyFetchError(error),
          message: String(error?.message || error || '').trim() || null,
        },
        degraded: false,
        fetchedAt: null,
        source: 'finmind-route',
        fallbackSnapshot: null,
      }
    }
  }

  return {
    ...resolveReportCodeMeta(report, code),
    finmind: {
      ...finmind,
      datasets,
    },
  }
}

export async function fetchMonthlyAvailabilityDossier(
  code,
  { origin, fetchImpl = fetch, marketDate = '', report, signal = null } = {}
) {
  const finmind = {}
  const datasets = {}
  const endDate = normalizeMarketDate(marketDate) || formatTaipeiMarketDate()

  for (const datasetKey of FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS) {
    try {
      const startDate = computeMonthlyStartDate(endDate, datasetKey)
      const state = await fetchFinMindDatasetViaApi(datasetKey, code, {
        origin,
        fetchImpl,
        marketDate: startDate,
        endDate,
        signal,
      })
      finmind[datasetKey] = state.data
      datasets[datasetKey] = {
        data: state.data,
        latestDate: extractLatestDatasetDate(state.data),
        cadence: getMonthlyAvailabilityCadence(datasetKey),
        error: state.error,
        degraded: Boolean(state.error || state.degradedMeta),
        degradedMeta: state.degradedMeta,
        fetchedAt: state.fetchedAt,
        freshness: state.freshness,
        source: state.source,
        provenance: state.provenance,
        fallbackSnapshot: state.fallbackSnapshot,
      }
    } catch (error) {
      finmind[datasetKey] = []
      datasets[datasetKey] = {
        data: [],
        latestDate: null,
        cadence: getMonthlyAvailabilityCadence(datasetKey),
        error: {
          reason: classifyFetchError(error),
          message: String(error?.message || error || '').trim() || null,
        },
        degraded: false,
        fetchedAt: null,
        source: 'finmind-route',
        fallbackSnapshot: null,
      }
    }
  }

  return {
    ...resolveReportCodeMeta(report, code),
    finmind: {
      ...finmind,
      datasets,
    },
  }
}

export async function loadServerDailyReport(portfolioId, { dateSlash } = {}) {
  if (String(portfolioId || '').trim() !== OWNER_PORTFOLIO_ID) {
    return { report: null, reason: 'unsupported_portfolio_storage' }
  }

  const history = await readRecentAnalysisHistory()
  const todayReports = (Array.isArray(history) ? history : []).filter(
    (report) => normalizeReportDateKey(report?.date || report?.marketDate || '') === dateSlash
  )

  return {
    report: todayReports.slice().sort(compareDailyReportsByCanonicalPriority)[0] || null,
  }
}

export async function writeServerDailyReport(portfolioId, report) {
  if (String(portfolioId || '').trim() !== OWNER_PORTFOLIO_ID) {
    throw new Error('unsupported portfolio storage')
  }
  await saveAnalysisHistoryReport(report)
}

function buildConfirmedReport(report, confirmation, { now = new Date() } = {}) {
  const nextReport = {
    ...report,
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    finmindConfirmation: confirmation,
  }

  if (report?.stockSignalMeta && typeof report.stockSignalMeta === 'object') {
    nextReport.stockSignalMeta = {
      ...report.stockSignalMeta,
      analysisStage: 't1-confirmed',
      finmindConfirmationStatus: confirmation?.status || 'confirmed',
      finmindConfirmedAt: new Date(now).toISOString(),
    }
  }

  return nextReport
}

function normalizeLoadedReport(value) {
  if (!value) return { report: null, reason: '' }
  if (Object.prototype.hasOwnProperty.call(value, 'report')) {
    return {
      report: value.report || null,
      reason: String(value.reason || '').trim(),
    }
  }
  return { report: value, reason: '' }
}

async function confirmDailyReportForPortfolio(
  portfolioId,
  {
    now = new Date(),
    origin = 'http://127.0.0.1:3002',
    todayMarketDate = formatTaipeiMarketDate(now),
    loadDailyReport = loadServerDailyReport,
    writeDailyReport = writeServerDailyReport,
    fetchDossierData = fetchDailyConfirmationDossier,
    loadFixedData = loadFixedMarketNoteData,
    startDeadlineMs = Infinity,
    nowMsFn = () => Date.now(),
    logger = console,
  } = {}
) {
  const dateSlash = todayMarketDate.replace(/-/g, '/')
  // Bound the pre-code report READ. The whole-run deadline only guards the loop START gates, so once a portfolio
  // is admitted this blob read (loadServerDailyReport → readRecentAnalysisHistory → raw blobGet, no per-call
  // timeout) would otherwise hang the handler past the deadline with no chance to defer (Codex PR-A3 P1).
  // raceDeadline ABANDONS a stalled read — safe because the read is idempotent (no partial write to leave behind);
  // a timeout throws and the caller records this portfolio as a hard failure (honest: a storage stall is an
  // outage, and the report stays t0-preliminary to retry next run).
  const loaded = normalizeLoadedReport(
    await raceDeadline(
      loadDailyReport(portfolioId, { now, todayMarketDate, dateSlash, origin }),
      UPSTREAM_FETCH_TIMEOUT_MS,
      `confirm loadDailyReport ${portfolioId}`
    )
  )

  if (loaded.reason) {
    return { portfolioId, status: 'skipped', reason: loaded.reason }
  }

  const report = loaded.report
  if (!report) return { portfolioId, status: 'skipped', reason: 'no_report' }
  if (isDiagnosticDailyReport(report) || report.analysisStatus === 'failed') {
    return {
      portfolioId,
      status: 'skipped',
      reason: 'diagnostic_report',
      reportId: report.id || null,
    }
  }
  if (report.analysisStage !== 't0-preliminary') {
    return {
      portfolioId,
      status: 'skipped',
      reason: report.analysisStage === 't1-confirmed' ? 'already_confirmed' : 'not_preliminary',
      reportId: report.id || null,
    }
  }

  const reportDate = normalizeReportDateKey(report.date || report.marketDate || '')
  if (reportDate !== dateSlash) {
    return { portfolioId, status: 'skipped', reason: 'not_today', reportId: report.id || null }
  }

  if (isFixedFormatDailyReport(report)) {
    const loadedFixed = await loadFixedData({
      portfolioKey: portfolioId,
      targetDate: todayMarketDate,
      kind: 'closing',
      logger,
    })
    if (!loadedFixed || loadedFixed.ok === false) {
      const code = String(loadedFixed?.failureCode || 'no_price_data')
      const reason =
        code === 'holdings_unreadable'
          ? 'holdings_unreadable'
          : code === 'holdings_missing'
            ? 'no_holdings'
            : 'no_price_data'
      return {
        portfolioId,
        status: 'still_t0',
        reason,
        fetchOutage: false,
        reportId: report.id || null,
      }
    }
    if (loadedFixed.dataDate !== todayMarketDate || loadedFixed.closeIsStale) {
      return {
        portfolioId,
        status: 'still_t0',
        reason: 'close_price_not_today',
        fetchOutage: false,
        reportId: report.id || null,
      }
    }
    const coverage = evaluateFixedClosingCoverage({
      holdings: loadedFixed.holdings,
      closePrices: loadedFixed.closePrices,
      chips: loadedFixed.chips ?? null,
      chipsDate: loadedFixed.chipsDate ?? null,
      dataDate: todayMarketDate,
    })
    if (!coverage.hasAnyClose) {
      return {
        portfolioId,
        status: 'still_t0',
        reason: 'no_price_data',
        fetchOutage: false,
        reportId: report.id || null,
      }
    }
    const loadedFixedAny = /** @type {any} */ (loadedFixed)
    const nextStage = coverage.isConfirmed ? 't1-confirmed' : 't0-preliminary'
    const nextStatus = coverage.isConfirmed ? 'succeeded' : 'partial'
    const nextReport = buildFixedClosingReport({
      dataDate: todayMarketDate,
      targetDate: loadedFixedAny.targetDate || todayMarketDate,
      expectedDataDate: loadedFixedAny.expectedDataDate || todayMarketDate,
      closeDate: loadedFixed.closeDate || todayMarketDate,
      complianceMode: loadedFixed.complianceMode === 'insider' ? 'insider' : 'retail',
      holdings: loadedFixed.holdings,
      holdingsSource: loadedFixed.holdingsSource,
      holdingsLastChangedDate: loadedFixed.holdingsLastChangedDate ?? null,
      holdingsLastChangedExact: loadedFixed.holdingsLastChangedExact,
      closePrices: loadedFixed.closePrices,
      chips: loadedFixed.chips ?? null,
      chipsDate: loadedFixed.chipsDate ?? null,
      previousChips: loadedFixed.previousChips ?? null,
      previousChipsDate: loadedFixed.previousChipsDate ?? null,
      valuations: loadedFixed.valuations ?? null,
      newsItems: loadedFixed.newsItems ?? null,
      newsCollectedDate: loadedFixedAny.newsCollectedDate ?? null,
      newsCollectedAt: loadedFixedAny.newsCollectedAt ?? null,
      events: loadedFixed.events ?? null,
      sameDayCorporateActions: loadedFixedAny.sameDayCorporateActions ?? [],
      eventsGeneratedDate: loadedFixedAny.eventsGeneratedDate ?? null,
      eventsStatus: loadedFixed.eventsStatus,
      eventsCoverage: loadedFixedAny.eventsCoverage ?? null,
      analysisStage: nextStage,
      analysisStatus: nextStatus,
      // Reuse the preliminary report's id so one trading day keeps one entry in analysis-history.
      id: report.id ?? now.getTime(),
      time: formatTaipeiClockHHMM(now),
      generatedAt: now.toISOString(),
      triggerSource: 'confirm-cron',
      rerunReason: coverage.isConfirmed ? 'chips-confirmed' : 'partial-refresh',
    })
    const comparison = compareFixedClosingReports(report, nextReport)
    if (!coverage.isConfirmed) {
      if (comparison === 'upgraded') {
        await writeDailyReport(portfolioId, nextReport, {
          now,
          previousReport: report,
          confirmation: nextReport.finmindConfirmation,
          origin,
        })
      }
      return {
        portfolioId,
        status: 'still_t0',
        reason: 'datasets_not_ready',
        fetchOutage: false,
        reportId: nextReport.id || null,
      }
    }
    if (comparison === 'regressed') {
      return {
        portfolioId,
        status: 'skipped',
        reason: 'existing_report_better',
        reportId: report.id || null,
      }
    }
    await writeDailyReport(portfolioId, nextReport, {
      now,
      previousReport: report,
      confirmation: nextReport.finmindConfirmation,
      origin,
    })
    return {
      portfolioId,
      status: 'upgraded',
      reason: 'confirmed',
      reportId: nextReport.id || null,
      confirmation: nextReport.finmindConfirmation,
    }
  }

  const codes = extractReportCodes(report)
  if (countApplicableDatasets(report) <= 0) {
    // A report that HAS codes/holdings but reports ZERO applicable datasets is MALFORMED — its
    // finmindConfirmation metadata is missing/corrupt, so it can never confirm and no fetch even runs. Fail
    // closed (hard failure). Only a truly code-less report (e.g. cash-only) is a legit no-op.
    const reason = codes.length > 0 ? 'malformed_confirmation_metadata' : 'no_applicable_datasets'
    return { portfolioId, status: 'still_t0', reason, reportId: report.id || null }
  }

  if (codes.length === 0) {
    return { portfolioId, status: 'still_t0', reason: 'no_codes', reportId: report.id || null }
  }

  const expectedMarketDate =
    normalizeMarketDate(report?.finmindConfirmation?.expectedMarketDate) || todayMarketDate
  const dossiers = []
  for (const code of codes) {
    if (nowMsFn() >= startDeadlineMs) {
      // Ran out of the whole-run budget mid-confirmation. Leave the report t0-preliminary (do NOT confirm on a
      // partial dossier set) so it retries next run — this is a deferral, not an outage or a failure.
      return {
        portfolioId,
        status: 'deferred',
        reason: 'run_deadline_deferred',
        reportId: report.id || null,
      }
    }
    const dossier = await fetchDossierData(code, {
      now,
      origin,
      marketDate: expectedMarketDate,
      report,
      logger,
    })
    dossiers.push(dossier)
  }

  const confirmationMarketDate = resolveFinMindDailyConfirmationMarketDate(
    dossiers,
    expectedMarketDate,
    todayMarketDate
  )
  const confirmation = summarizeFinMindDailyConfirmation(dossiers, confirmationMarketDate, {
    now,
  })
  const fullyConfirmed = Boolean(confirmation.coreConfirmed)

  if (!fullyConfirmed) {
    const datasetStates = dossiers.flatMap((dossier) =>
      Object.values(dossier?.finmind?.datasets || {})
    )
    const hasFetchError = datasetStates.some((state) => state?.error?.reason)
    // fetchOutage = a REQUIRED confirmation dataset (institutional/valuation/margin) that is APPLICABLE for the
    // instrument had a fetch error — i.e. a real upstream outage is blocking core confirmation. We deliberately
    // do NOT use "every dataset errored": (a) optional/non-required datasets (large-holder shareholding) are
    // chronically Sponsor-gated and would never be part of an all-error set anyway; (b) for an ETF only some
    // datasets are applicable, so "all raw datasets errored" is unreachable and a timed-out REQUIRED dataset
    // would slip through as green. Only REQUIRED + applicable + errored = a blocking outage the marker must show.
    const fetchOutage = dossiers.some((dossier) => {
      const datasets = dossier?.finmind?.datasets || {}
      return FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS.some((key) => {
        const state = datasets[key]
        return Boolean(state?.error?.reason) && !isDatasetNotApplicableForDossier(key, dossier)
      })
    })
    return {
      portfolioId,
      status: 'still_t0',
      reason: hasFetchError ? 'fetch_or_quota_pending' : 'datasets_not_ready',
      fetchOutage,
      reportId: report.id || null,
      confirmation,
    }
  }

  const nextReport = buildConfirmedReport(report, confirmation, { now })
  await writeDailyReport(portfolioId, nextReport, {
    now,
    previousReport: report,
    confirmation,
    origin,
  })

  return {
    portfolioId,
    status: 'upgraded',
    reason: 'confirmed',
    reportId: report.id || null,
    confirmation,
  }
}

function createSummary(portfolioIds = []) {
  return {
    processed: 0,
    upgraded: 0,
    stillT0: 0,
    skipped: 0,
    deferred: 0,
    failed: 0,
    requestedPortfolioIds: portfolioIds,
    portfolioIds: [],
    reasons: {},
    results: [],
  }
}

function recordReason(summary, reason) {
  const key = String(reason || 'unknown').trim() || 'unknown'
  summary.reasons[key] = (summary.reasons[key] || 0) + 1
}

export async function confirmDailyReports({
  portfolioIds = [],
  now = new Date(),
  origin = 'http://127.0.0.1:3002',
  token = getBlobToken(),
  loadActivePortfolioIdsFn = loadActivePortfolioIds,
  loadDailyReport = loadServerDailyReport,
  writeDailyReport = writeServerDailyReport,
  fetchDossierData = fetchDailyConfirmationDossier,
  loadFixedData = loadFixedMarketNoteData,
  nowMsFn = () => Date.now(),
  logger = console,
} = {}) {
  // Anchor the whole-run deadline at request ENTRY — BEFORE the registry loader — so the loader's (bounded) time
  // counts against the 120s budget instead of being free. A deadline started after the loader would let a slow
  // loader silently push the true wall-clock past the intended window.
  const startDeadlineMs = nowMsFn() + CONFIRM_START_DEADLINE_MS

  const requestedPortfolioIds = dedupeStrings(portfolioIds)
  const resolvedPortfolioIds = await loadActivePortfolioIdsFn({
    requestedPortfolioIds,
    token,
    origin,
  })
  const summary = createSummary(requestedPortfolioIds)
  summary.portfolioIds = resolvedPortfolioIds

  const todayMarketDate = resolveDailyConfirmationTargetMarketDate(now)

  for (let index = 0; index < resolvedPortfolioIds.length; index += 1) {
    const portfolioId = resolvedPortfolioIds[index]
    if (nowMsFn() >= startDeadlineMs) {
      // Not enough of the run budget remains to safely start another portfolio — defer the rest (they stay
      // t0-preliminary and retry next run) so this run RETURNS instead of overrunning. RECORD each un-started
      // portfolio as an explicit `deferred` result: without it, resolveConfirmCronOutcome would see deferred===0
      // and — if the portfolios that DID run were merely skipped (e.g. not_today) — advance lastSuccessAt to a
      // FALSE green even though real confirmation work was left undone (Codex PR-A3 P1).
      const deferredIds = resolvedPortfolioIds.slice(index)
      for (const deferredId of deferredIds) {
        const result = {
          portfolioId: deferredId,
          status: 'deferred',
          reason: 'run_deadline_deferred',
        }
        summary.deferred += 1
        summary.results.push(result)
        recordReason(summary, result.reason)
      }
      logger.info?.(
        `[confirm-daily-report] deferred ${deferredIds.length} portfolio(s) at the run deadline`
      )
      break
    }
    summary.processed += 1
    try {
      const result = await confirmDailyReportForPortfolio(portfolioId, {
        now,
        origin,
        todayMarketDate,
        loadDailyReport,
        writeDailyReport,
        fetchDossierData,
        loadFixedData,
        startDeadlineMs,
        nowMsFn,
        logger,
      })
      summary.results.push(result)
      recordReason(summary, result.reason)
      if (result.status === 'upgraded') summary.upgraded += 1
      else if (result.status === 'still_t0') summary.stillT0 += 1
      else if (result.status === 'deferred') summary.deferred += 1
      else summary.skipped += 1
      logger.info?.(`[confirm-daily-report] ${portfolioId} ${result.status}:${result.reason}`)
    } catch (error) {
      const result = {
        portfolioId,
        status: 'failed',
        reason: 'exception',
        error: error?.message || String(error),
      }
      summary.failed += 1
      summary.results.push(result)
      recordReason(summary, result.reason)
      logger.error?.(`[confirm-daily-report] ${portfolioId} failed:`, error)
    }
  }

  logger.info?.(`[confirm-daily-report] summary ${JSON.stringify(summary)}`)
  return summary
}

/**
 * Freshness-marker decision (3-state) for a confirm-daily-report run. Pure so the predicate is unit-testable
 * without the handler's mock graph.
 *
 * Advance lastSuccessAt when at least one portfolio made legitimate progress; mark FAILURE only when EVERY
 * processed portfolio hit a HARD failure so server-health surfaces the outage instead of a stale-green marker;
 * return null (leave the marker untouched) when nothing was processed.
 *
 * "Hard failure" for a portfolio =
 *   • a thrown exception (result.status==='failed'); OR
 *   • a `still_t0` whose confirmation is blocked by a REQUIRED + applicable dataset fetch error
 *     (result.fetchOutage===true — a true upstream outage). A `still_t0` does NOT increment summary.failed, so
 *     a FinMind outage surfaces as all-`still_t0`, which a naive `failed===processed` would miss and stamp
 *     green. We use the precise per-portfolio `fetchOutage` flag (a REQUIRED applicable dataset errored) — NOT
 *     reason==='fetch_or_quota_pending', which fires when ANY dataset (incl. the chronically Sponsor-gated
 *     large-holder) errored and would false-alarm every still_t0 run; OR
 *   • a `still_t0/no_codes` (the T0 report claims applicableDatasets>0 but carries zero codes — a broken report
 *     that can never confirm; advancing the marker would hide it forever).
 * Legitimate non-failures (`upgraded`, `datasets_not_ready`, `no_applicable_datasets`, partial-dataset-error
 * still_t0, every other `skipped` reason) mean at least one required fetch SUCCEEDED (data just isn't published
 * yet) and must NOT count as failure.
 *
 * @param {{ processed?: number, failed?: number, results?: Array<{status?: string, reason?: string, fetchOutage?: boolean}> }} summary
 * @returns {{ produced: boolean, error: Error | null } | null} null = leave marker (nothing processed)
 */
export function resolveConfirmCronOutcome(summary) {
  const results = Array.isArray(summary?.results) ? summary.results : []
  if (results.length <= 0) return null
  const isHardFailure = (result) =>
    result?.status === 'failed' ||
    result?.fetchOutage === true ||
    result?.reason === 'no_codes' ||
    result?.reason === 'malformed_confirmation_metadata'
  // "Progress" = a portfolio whose REQUIRED fetch actually succeeded: an upgrade, or a still_t0 whose reason is
  // datasets_not_ready (data just isn't published yet). Legitimate skips (not_today / no_report /
  // already_confirmed / no_applicable_datasets) are neither failure nor progress.
  const isProgress = (result) =>
    result?.status === 'upgraded' ||
    (result?.status === 'still_t0' &&
      result?.reason === 'datasets_not_ready' &&
      result?.fetchOutage !== true)
  const hardFailures = results.filter(isHardFailure).length
  const progressed = results.filter(isProgress).length
  const deferred = results.filter((result) => result?.reason === 'run_deadline_deferred').length
  const threw = results.filter((result) => result?.status === 'failed').length
  // Mark FAILURE when at least one portfolio hard-failed AND NO portfolio made progress. Counting progress
  // (not `hardFailures === processed`) is what fixes the skip-denominator hole: a run where the only executable
  // portfolio is a fetch outage but another portfolio is legitimately skipped would otherwise dilute the
  // denominator (hardFailures < processed) and stamp green.
  const allFailed = hardFailures > 0 && progressed === 0
  if (allFailed) {
    return {
      produced: false,
      error: new Error(
        `confirmation made no progress (${hardFailures} hard failure(s): ${threw} threw, ${hardFailures - threw} blocked/malformed; 0 progressed)`
      ),
    }
  }
  // A run that DEFERRED confirmation work (whole-run deadline) but made NO progress is INCOMPLETE, not a clean
  // success — leave the marker (return null) rather than advance lastSuccessAt to a fresh-green. It is also NOT a
  // hard failure: deadline deferral is not an outage, and the deferred reports stay honestly t0-preliminary and
  // retry next run. Freshness monitoring surfaces sustained overload via the stale marker. If ANY portfolio made
  // progress, the run counts as produced (the deferred remainder converges next run).
  if (deferred > 0 && progressed === 0) return null
  return { produced: true, error: null }
}

function isAuthorized(req) {
  const cronSecret = getCronSecret()
  if (!cronSecret) return false
  return req?.headers?.authorization === `Bearer ${cronSecret}`
}

function parsePortfolioIds(req) {
  const bodyIds = dedupeStrings(req.body?.portfolioIds)
  const queryIds = dedupeStrings(String(req.query?.portfolioIds || '').split(','))
  return bodyIds.length > 0 ? bodyIds : queryIds
}

export default async function handler(req, res) {
  loadLocalEnvIfPresent()

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  try {
    const token = getBlobToken()
    const summary = await confirmDailyReports({
      portfolioIds: parsePortfolioIds(req),
      origin: resolveInternalApiOrigin(req),
      token,
      logger: console,
    })

    const cronOutcome = resolveConfirmCronOutcome(summary)
    if (token && cronOutcome) {
      await markCronOutcome(CONFIRM_CRON_JOB, {
        ...cronOutcome,
        token,
        access: 'private',
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      })
    }

    // Return non-2xx on a total outage (every processed portfolio a hard failure) so the systemd `curl -f`
    // runner surfaces it immediately — parity with collect-news; a completed-with-progress run stays 200.
    const runFailed = cronOutcome?.produced === false
    return res
      .status(runFailed ? 500 : 200)
      .json({ ok: !runFailed && summary.failed === 0, ...summary })
  } catch (error) {
    console.error('[confirm-daily-report] handler failed:', error)
    const token = getBlobToken()
    if (token) {
      await markCronOutcome(CONFIRM_CRON_JOB, {
        produced: false,
        error,
        token,
        access: 'private',
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      }).catch((markError) =>
        console.error('[confirm-daily-report] markCronFailure failed:', markError)
      )
    }
    return res.status(500).json({ error: error?.message || 'confirm daily report failed' })
  }
}
