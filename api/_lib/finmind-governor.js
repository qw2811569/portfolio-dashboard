import { getFinMindDatasetConfig } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { anySignal } from './abort-signals.js'
import { FinMindApiError } from './finmind-errors.js'
import { assertFinMindAvailable, isFinMindMaintenanceError } from './finmind-maintenance.js'
import { sendFinMindRequest } from './finmind-transport.js'
import { recordSilentDrop } from './silentDropLog.js'

export { FinMindApiError }

// Keep raw provider evidence through row transforms without changing the
// legacy array return value (which also coerces null/missing data to []).
const emptyEvidenceByRows = new WeakMap()

export function readFinMindEmptyEvidence(rows) {
  return Array.isArray(rows) && rows.length === 0 ? emptyEvidenceByRows.get(rows) : undefined
}

export function carryFinMindEmptyEvidence(rawRows, rows) {
  const evidence = readFinMindEmptyEvidence(rawRows)
  if (evidence && Array.isArray(rows) && rows.length === 0) {
    emptyEvidenceByRows.set(rows, evidence)
  }
  return rows
}

const FINMIND_BASE = 'https://api.finmindtrade.com/api/v4/data'
const TOKEN = String(process.env.FINMIND_TOKEN || '').trim()
// Data-source quota charter R2 (2026-05-24, Qwen R3.C6.R1 math):
// Pre-2026-05-24 the cooldown was 5 min. FinMind quota replenishes at
// ~0.44 tokens/sec (1600 / 3600), so 5 min over-blocked legitimate calls
// long after the bucket had recovered. Qwen's analysis: 60s allows ~26
// tokens to refill — enough for a meaningful batch without immediately
// re-triggering 402/upper-limit. Env-overrideable for tuning without
// redeploy.
// R4 fix (Codex R1 #3): reject non-finite env values (`Infinity`, `NaN`) and
// upper-bound at 1 hour. Pre-R4 the parser clamped low but accepted `Infinity`
// → non-expiring cooldown that JSON-serialized as `null` poisoning diagnostics.
function resolveCooldownMs() {
  const raw = Number(process.env.FINMIND_RATE_LIMIT_COOLDOWN_MS)
  if (!Number.isFinite(raw) || raw <= 0) return 60 * 1000
  return Math.max(1000, Math.min(raw, 60 * 60 * 1000))
}
const FINMIND_RATE_LIMIT_COOLDOWN_MS = resolveCooldownMs()
const FINMIND_DEFAULT_HOURLY_CAP = 1600
const FINMIND_MAX_HOURLY_CAP = 5000

function resolveHourlyCap() {
  const raw = String(process.env.FINMIND_HOURLY_CAP ?? '').trim()
  if (!/^[0-9]+$/u.test(raw)) return FINMIND_DEFAULT_HOURLY_CAP
  const parsed = parseInt(raw, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > FINMIND_MAX_HOURLY_CAP) {
    return FINMIND_DEFAULT_HOURLY_CAP
  }
  return parsed
}

const FINMIND_BUCKET_CAPACITY = resolveHourlyCap()
const FINMIND_WARNING_THRESHOLD = 600
const FINMIND_REFILL_RATE_PER_MS = FINMIND_BUCKET_CAPACITY / (60 * 60 * 1000)

// Data-source quota charter R3 (2026-05-24 · Codex VM-audit recommendation):
// per-dataset cooldown scope. Pre-R3 a single global `finmindRateLimitedUntil`
// timestamp meant ONE 402 hit on (e.g.) `TaiwanStockNews` would lock ALL
// FinMind calls for the cooldown window. VM audit measured 59 cached drops
// per real upper-limit hit — the global scope is the blast-radius multiplier.
// Per-dataset Map<datasetKey, timestamp> means a 402 on News only blocks News;
// PER/PBR/Yield continue normally.
const finmindRateLimitedUntilByDataset = new Map()
// R4 fix (Codex R1 #1 + #2): account-level signals get a SEPARATE global lock.
// FinMind's account quota is 6000/hr regardless of dataset; each process defaults
// to a 1600/hr cap (overrideable via FINMIND_HOURLY_CAP within 1..5000) to leave
// headroom for other callers. HTTP 429 and burst-cap exhaustion mean the WHOLE
// account is throttled — scoping
// these per-dataset would leak blast radius (other datasets would each try
// upstream once and probably also get 429, wasting tokens and amplifying
// silent-drop log). 402 + upper-limit body stays per-dataset because that
// branch is an optimistic bet — even if account-wide, the local fast-path
// can recover faster for unrelated datasets if the upstream classification
// was actually dataset-specific.
let finmindGlobalBlockedUntil = 0
// Bucket capacity is still shared across all datasets — FinMind's account quota
// is 6000/hr regardless of dataset, and this process caps itself at
// FINMIND_BUCKET_CAPACITY (default 1600/hr). The bucket protects against burst;
// per-dataset cooldown protects against 402 blast-radius after upper-limit.
let governorTokens = FINMIND_BUCKET_CAPACITY
let governorUpdatedAt = Date.now()
let governorWarnedForWindow = false

function resolveDatasetKey(rawKey) {
  return String(rawKey || '').trim() || '__unknown__'
}

function getMaxBlockedUntil() {
  let max = finmindGlobalBlockedUntil
  for (const ts of finmindRateLimitedUntilByDataset.values()) {
    if (ts > max) max = ts
  }
  return max
}

function refillGovernor(now = Date.now()) {
  const elapsed = Math.max(0, now - governorUpdatedAt)
  governorTokens = Math.min(
    FINMIND_BUCKET_CAPACITY,
    governorTokens + elapsed * FINMIND_REFILL_RATE_PER_MS
  )
  governorUpdatedAt = now
  if (governorTokens >= FINMIND_WARNING_THRESHOLD) {
    governorWarnedForWindow = false
  }
}

function consumeGovernorToken(datasetKey) {
  const now = Date.now()
  const key = resolveDatasetKey(datasetKey)

  // R4 fix (Codex R1 #1): global block takes priority. Account-level signals
  // (HTTP 429, burst-cap exhaustion) lock ALL datasets — short-circuit before
  // checking per-dataset entry.
  if (now < finmindGlobalBlockedUntil) {
    throw new FinMindApiError('FinMind requests temporarily rate limited (global)', {
      status: 429,
      code: 'rate_limited_cached',
    })
  }
  if (finmindGlobalBlockedUntil !== 0 && now >= finmindGlobalBlockedUntil) {
    finmindGlobalBlockedUntil = 0
  }

  const blockedUntilForDataset = finmindRateLimitedUntilByDataset.get(key) || 0

  // R3 per-dataset scope: only short-circuit when THIS dataset is on cooldown.
  // Other datasets continue normally even if one is locked.
  if (now < blockedUntilForDataset) {
    throw new FinMindApiError(`FinMind ${key} temporarily rate limited`, {
      status: 402,
      code: 'rate_limited_cached',
    })
  }

  // R2 fix (Codex B.2): clear stale per-dataset timestamp once window passes.
  // Keeps `getFinMindGovernorState()` diagnostics honest — the entry stays
  // in the map at 0 (effectively cleared) so future iterations don't see
  // stale data.
  if (blockedUntilForDataset !== 0 && now >= blockedUntilForDataset) {
    finmindRateLimitedUntilByDataset.delete(key)
  }

  refillGovernor(now)

  if (governorTokens < 1) {
    // R4 fix (Codex R1 #2): burst-cap exhaustion is account-level (shared
    // bucket). Pre-R4 only the current dataset was marked, so a different
    // dataset arriving 2-3s later could pass after a single token refilled,
    // breaking the "cooldown window" semantic. R4 writes the GLOBAL lock so
    // all FinMind datasets pause for the full cooldown window — preserving
    // the burst-protection invariant without enumerating all dataset keys.
    finmindGlobalBlockedUntil = now + FINMIND_RATE_LIMIT_COOLDOWN_MS
    throw new FinMindApiError('FinMind governor blocked request burst', {
      status: 429,
      code: 'governor_blocked',
    })
  }

  governorTokens -= 1

  if (
    !governorWarnedForWindow &&
    FINMIND_BUCKET_CAPACITY - governorTokens >= FINMIND_WARNING_THRESHOLD
  ) {
    governorWarnedForWindow = true
    console.warn(
      `[finmind-governor] warning threshold crossed for current hour window (${FINMIND_WARNING_THRESHOLD}/${FINMIND_BUCKET_CAPACITY}) on ${datasetKey}`
    )
  }
}

// PD-8 R3: a request admitted (token taken) whose dispatch is then refused by the maintenance window sent
// nothing upstream — give the token back so the window can never drain the bucket.
function refundGovernorToken() {
  governorTokens = Math.min(FINMIND_BUCKET_CAPACITY, governorTokens + 1)
}

function isUpperLimitMessage(value = '') {
  return /upper limit/i.test(String(value || ''))
}

export function isFinMindRateLimitError(error) {
  return error instanceof FinMindApiError && String(error.code || '').startsWith('rate_limited')
}

export function getFinMindGovernorState() {
  const now = Date.now()
  refillGovernor(now)
  // R3 per-dataset scope: also clean up any per-dataset entries whose window
  // has passed so the returned snapshot reflects current reality.
  for (const [key, ts] of [...finmindRateLimitedUntilByDataset.entries()]) {
    if (ts !== 0 && now >= ts) finmindRateLimitedUntilByDataset.delete(key)
  }
  // R4: clean up stale global lock too for diag honesty.
  if (finmindGlobalBlockedUntil !== 0 && now >= finmindGlobalBlockedUntil) {
    finmindGlobalBlockedUntil = 0
  }
  const blockedUntilByDataset = Object.fromEntries(finmindRateLimitedUntilByDataset)
  return {
    tokens: governorTokens,
    capacity: FINMIND_BUCKET_CAPACITY,
    // R3: backward-compat field — max of any active per-dataset cooldown OR
    // the R4 global lock. Existing diagnostics that check `blockedUntil > 0`
    // still detect any lock (global or per-dataset).
    blockedUntil: getMaxBlockedUntil(),
    blockedUntilByDataset,
    // R4: separate field for account-level locks (429 / burst-cap).
    globalBlockedUntil: finmindGlobalBlockedUntil,
  }
}

export async function queryFinMindDataset(
  datasetKey,
  {
    code,
    startDate = '',
    endDate = '',
    fetchImpl = fetch,
    timeoutMs = 8000,
    requireComplete = false,
    signal = null,
    // #1118: a failed query is appended to the silent-drop log store by default; a read-only caller
    // (scripts/hpi-history-export.mjs) passes a recorder that persists nothing
    silentDropRecorder = recordSilentDrop,
  } = {}
) {
  const config = getFinMindDatasetConfig(datasetKey)
  if (!config) {
    throw new FinMindApiError(`Unsupported FinMind dataset: ${datasetKey}`, {
      status: 400,
      code: 'unsupported_dataset',
    })
  }
  if (typeof silentDropRecorder !== 'function')
    throw new TypeError('queryFinMindDataset: silentDropRecorder must be a function')

  try {
    // a caller that already cancelled gets its own reason back before a governor token or a fetch is spent
    if (signal?.aborted) throw signal.reason
    // PD-8 R3 admission: inside the Sunday 00:00–07:00 (Asia/Taipei) window a request is refused BEFORE it
    // can take a token, hit a cooldown or record a failure. This is not the outbound guard — the transport
    // below re-checks at the moment of dispatch.
    assertFinMindAvailable(undefined, { context: `governor admission ${datasetKey}` })
    consumeGovernorToken(datasetKey)

    const searchParams = new URLSearchParams({
      dataset: config.finmindDataset,
      ...Object.fromEntries(
        Object.entries({
          data_id: String(code || '').trim(),
          start_date: startDate,
          end_date: endDate,
        }).filter(([, value]) => value != null && String(value).trim() !== '')
      ),
    })

    const headers = { 'User-Agent': 'portfolio-dashboard/1.0' }
    if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`

    // the caller's signal AND this request's own timeout (composed by hand where `AbortSignal.any` is missing —
    // the old `signal || timeoutSignal` fallback dropped the timeout whenever a caller signal was passed)
    const requestSignal = anySignal([signal, AbortSignal.timeout(timeoutMs)])

    // PD-8: the one outbound point — the Sunday 00:00–07:00 (Asia/Taipei) window is checked here, after the
    // token bucket and the signal/timeout are prepared, with nothing awaited between the check and the fetch
    let response
    try {
      response = await sendFinMindRequest(
        fetchImpl,
        `${FINMIND_BASE}?${searchParams.toString()}`,
        { headers, signal: requestSignal },
        { context: `governor ${datasetKey}` }
      )
    } catch (error) {
      // admitted before midnight, refused at dispatch: the token was not spent upstream
      if (isFinMindMaintenanceError(error)) refundGovernorToken()
      throw error
    }

    if (!response.ok) {
      const text = await response.text()
      const snippet = text.slice(0, 160)

      if (response.status === 402 && isUpperLimitMessage(text)) {
        // R3 per-dataset scope: only lock the dataset that 402'd, not all FinMind.
        // R3: write uses the SAME key the read does (the caller's lookup key,
        // not `config.finmindDataset`). Mismatched keys silently broke
        // per-dataset caching during initial R3 implementation.
        finmindRateLimitedUntilByDataset.set(
          resolveDatasetKey(datasetKey),
          Date.now() + FINMIND_RATE_LIMIT_COOLDOWN_MS
        )
        throw new FinMindApiError(`FinMind ${config.finmindDataset} requests reached upper limit`, {
          status: 402,
          code: 'rate_limited',
          body: snippet,
        })
      }

      // R2 (Codex B.6) + R4 (Codex R1 #1): HTTP 429 is account-level
      // (auth/IP/datacenter throttle), not dataset-specific. R4 writes the
      // GLOBAL lock so other datasets don't get to retry upstream during the
      // window. 402 + 'upper limit' stays per-dataset because that branch is
      // explicitly the FinMind dataset-quota signal (optimistic fast-path
      // for unrelated datasets if the classification was actually local).
      if (response.status === 429) {
        finmindGlobalBlockedUntil = Date.now() + FINMIND_RATE_LIMIT_COOLDOWN_MS
        throw new FinMindApiError(
          `FinMind ${config.finmindDataset} rate limited (429): ${snippet}`,
          {
            status: 429,
            code: 'rate_limited',
            body: snippet,
          }
        )
      }

      throw new FinMindApiError(
        `FinMind ${config.finmindDataset} failed (${response.status}): ${snippet}`,
        {
          status: response.status,
          code: 'upstream_error',
          body: snippet,
        }
      )
    }

    const payload = await response.json()
    if (Number(payload?.status) !== 200 && String(payload?.msg || '').trim() !== 'success') {
      const message = String(payload?.msg || '')
      if (Number(payload?.status) === 402 || isUpperLimitMessage(message)) {
        // R3 per-dataset scope: only lock this dataset.
        // R3: write uses the SAME key the read does (the caller's lookup key,
        // not `config.finmindDataset`). Mismatched keys silently broke
        // per-dataset caching during initial R3 implementation.
        finmindRateLimitedUntilByDataset.set(
          resolveDatasetKey(datasetKey),
          Date.now() + FINMIND_RATE_LIMIT_COOLDOWN_MS
        )
        throw new FinMindApiError(`FinMind ${config.finmindDataset} requests reached upper limit`, {
          status: 402,
          code: 'rate_limited',
          body: message.slice(0, 160),
        })
      }

      // #15: only a usable payload status is upstream's word (`upstream_payload_error`, 503 stays transient). An
      // error payload without one is a contract failure with NO status — the old `|| 500` made it read as an
      // upstream outage and be retried.
      const payloadStatus = Number(payload?.status)
      if (Number.isInteger(payloadStatus) && payloadStatus >= 100 && payloadStatus <= 599) {
        throw new FinMindApiError(
          `FinMind ${config.finmindDataset}: ${message || 'unknown error'}`,
          {
            status: payloadStatus,
            code: 'upstream_payload_error',
            body: message.slice(0, 160),
          }
        )
      }
      throw new FinMindApiError(
        `FinMind ${config.finmindDataset}: error payload without a usable status: ${message || 'no message'}`,
        { status: null, code: 'upstream_payload_malformed', body: message.slice(0, 160) }
      )
    }

    // A success payload whose `data` is PRESENT but not an array is schema drift, not
    // "no rows". Silently coercing it to [] lets a corporate-action outage read as
    // "zero events, fully covered" downstream (Codex U1 non-array-payload variant).
    // null/undefined data stays a legitimate empty result. #15: a contract failure, status null (not a synthetic 500).
    if (payload?.data != null && !Array.isArray(payload.data)) {
      throw new FinMindApiError(
        `FinMind ${config.finmindDataset}: non-array data payload (schema drift)`,
        {
          status: null,
          code: 'upstream_schema_error',
        }
      )
    }
    const rows = Array.isArray(payload?.data) ? payload.data : []
    // Only a complete provider envelope can prove absence. A partial
    // instrument list could omit a newer issue of the same code.
    const complete =
      response.status === 200 &&
      !Array.isArray(payload) &&
      payload?.status === 200 &&
      payload?.msg === 'success' &&
      (payload.success === undefined || payload.success === true) &&
      (payload.degraded === undefined || payload.degraded === false) &&
      (payload.isPartial === undefined || payload.isPartial === false) &&
      (payload.errors === undefined ||
        (Array.isArray(payload.errors) && payload.errors.length === 0)) &&
      payload.rangeCoverage === undefined &&
      Array.isArray(payload.data)
    if (requireComplete && !complete) {
      throw new FinMindApiError('Incomplete FinMind evidence response', {
        status: null,
        code: 'upstream_schema_error',
      })
    }
    if (complete && rows.length === 0) {
      emptyEvidenceByRows.set(
        rows,
        Object.freeze({
          kind: 'provider-reported-empty',
          source: 'finmind',
          httpStatus: 200,
          providerStatus: 200,
          count: 0,
          dataset: datasetKey,
          code: String(code || '').trim(),
          startDate,
          endDate,
          fetchedAt: new Date().toISOString(),
        })
      )
    }
    if (payload?.isPartial === true) {
      Object.defineProperty(rows, 'isPartial', {
        value: true,
        enumerable: false,
        configurable: true,
        writable: true,
      })
    }
    return rows
  } catch (error) {
    // PD-8: a maintenance refusal sent nothing upstream; it is not a silent drop (ops error surface)
    if (isFinMindMaintenanceError(error)) throw error
    await silentDropRecorder({
      context: 'finmind-governor.queryFinMindDataset',
      reason: error?.code || 'fetch-failed',
      code: String(code || '').trim() || null,
      dataset: config.finmindDataset,
      error,
    })
    throw error
  }
}
