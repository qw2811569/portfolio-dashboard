// @ts-check

const CONFLICT_RETRIES = 3
const DEFAULT_READ_TIMEOUT_MS = 8000

// A comparable "generation" timestamp for a stored analyst-reports / target-prices snapshot. Both snapshots
// carry the data-fetch time; the CAS uses it so an OLDER generation can never overwrite a newer one
// (out-of-order writes from overlapping refreshes of the same code — VM worker, cron, backfill).
export function snapshotGeneration(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return NaN
  return Date.parse(
    snapshot.analystReports?.fetchedAt || snapshot.fetchedAt || snapshot.collectedAt || ''
  )
}

// A backend precondition failure (GCS ifGenerationMatch / hybrid version conflict) — i.e. someone else wrote
// between our read and our conditional write. The CAS re-reads the authoritative version and retries.
function isVersionConflict(err) {
  return (
    err?.name === 'ConditionFailed' ||
    err?.code === 'PRECONDITION_FAILED' ||
    err?.name === 'VersionConflictError' ||
    err?.code === 'VERSION_CONFLICT' ||
    err?.status === 409
  )
}

async function readWithVersionBounded(store, descriptor, options) {
  const timeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS
  let timer
  try {
    return await Promise.race([
      store.readWithVersion(descriptor, options),
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('[snapshot-generation] version read timed out')),
          timeoutMs
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Compare-and-swap write with retry. Reads the current snapshot + its version, skips if the stored snapshot is a
// NEWER generation, otherwise writes conditionally on that version. On a precondition failure (concurrent write)
// it re-reads the authoritative version and retries — so on GCS this is a true backend-native atomic CAS, not a
// read-then-unconditional-write. Every writer (VM worker, cron, backfill) routes through the store wrappers that
// call this, so none can bypass the guard. It is FAIL-CLOSED: if the version read errors/times out, the write
// throws rather than blindly overwriting unvalidated data (all callers treat the write as best-effort). Pass
// `guardStale: false` to force an unconditional write (e.g. an intentional reset).
export async function writeSnapshotIfNotStale(store, descriptor, payload, options = {}) {
  if (options.guardStale === false) {
    return store.write(descriptor, payload, options)
  }

  let lastError
  for (let attempt = 0; attempt <= CONFLICT_RETRIES; attempt += 1) {
    const { body: existing, versionToken } = await readWithVersionBounded(
      store,
      descriptor,
      options
    )
    // An INCOMING payload with no orderable generation must NEVER be written — not even as a first create.
    // Writing an unorderable snapshot poisons the key: every later valid refresh would then read an invalid
    // STORED generation and fail closed forever (recoverable only via an explicit guardStale:false reset). So we
    // reject an invalid incoming generation regardless of whether an object already exists.
    const nextGen = snapshotGeneration(payload)
    if (!Number.isFinite(nextGen)) {
      throw new Error(
        `[snapshot-generation] refusing snapshot write for ${descriptor?.code ?? 'unknown'}: ` +
          `incoming generation invalid/unparseable (fetchedAt/collectedAt)`
      )
    }
    if (existing) {
      const existingGen = snapshotGeneration(existing)
      // A stored snapshot with an invalid generation is a pre-existing poison state we cannot order against —
      // fail closed rather than clobber a snapshot of unknown age (recover with guardStale:false).
      if (!Number.isFinite(existingGen)) {
        throw new Error(
          `[snapshot-generation] refusing unorderable snapshot write for ${descriptor?.code ?? 'unknown'}: ` +
            `stored generation invalid/unparseable (fetchedAt/collectedAt)`
        )
      }
      if (nextGen < existingGen) {
        return { skipped: true, reason: 'stale-generation' }
      }
    }
    try {
      // requireNativeCas: this is a guarded production publish — the backend MUST honor the version precondition
      // atomically (GCS ifGenerationMatch). A non-GCS primary fail-closes rather than silently downgrading to a
      // last-writer-wins unconditional write. An intentional unconditional reset uses guardStale:false above.
      return await store.writeIfVersion(descriptor, payload, versionToken, {
        ...options,
        requireNativeCas: true,
      })
    } catch (err) {
      if (isVersionConflict(err) && attempt < CONFLICT_RETRIES) {
        lastError = err
        continue // concurrent write — re-read the authoritative version and re-compare/retry
      }
      throw err
    }
  }
  throw lastError || new Error('[snapshot-generation] CAS exhausted retries')
}
