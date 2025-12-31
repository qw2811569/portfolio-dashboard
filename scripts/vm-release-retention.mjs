// @ts-check
// Advisory snapshot planner only. No filesystem inspection, deletion, or live approval.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** @typedef {{schemaVersion: number, runId: string, targetSha: string}} Identity */
/** @typedef {{path: string, manifest: Identity | null}} Release */
/** @typedef {{runId: string, targetSha: string, outcome: string}} Outcome */
/** @typedef {{schemaVersion: number, releasesRoot: string, keep: number, releases: Release[], protectedPaths: string[], history: string | null, outcomes: Outcome[] | null}} Snapshot */

/** @param {unknown} value @returns {value is string} */
function canonicalPath(value) {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !/[\x00-\x1f\x7f:]/u.test(value) &&
    path.posix.normalize(value) === value &&
    (value === '/' || !value.endsWith('/'))
  )
}

/** @param {unknown} value @returns {value is Identity} */
function identity(value) {
  if (!value || typeof value !== 'object') return false
  const m = /** @type {Identity} */ (value)
  return (
    m.schemaVersion === 1 &&
    typeof m.runId === 'string' &&
    /^[A-Za-z0-9._-]+$/u.test(m.runId) &&
    typeof m.targetSha === 'string' &&
    /^[0-9a-f]{40}$/u.test(m.targetSha)
  )
}

/** @param {string} value */
function timestamp(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(value)) return false
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString() === value.replace('Z', '.000Z')
}

/**
 * Final, reconciled deploy outcomes define success order, not the earlier health
 * history append (which can precede a crash/recovery). Never rank by wall time.
 * Inputs are projections, not proof of filesystem identity or a held live lock.
 * @param {Snapshot} snapshot
 */
export function planReleaseRetention(snapshot) {
  const base = {
    schemaVersion: 1,
    mode: 'advisory-snapshot',
    mutationAuthorized: false,
  }
  /** @param {string} reason */
  const stop = (reason) => ({ ...base, status: 'STOP', reason, candidates: [], retained: [] })
  if (
    !snapshot ||
    snapshot.schemaVersion !== 1 ||
    !canonicalPath(snapshot.releasesRoot) ||
    snapshot.releasesRoot === '/' ||
    !Number.isInteger(snapshot.keep) ||
    snapshot.keep < 1 ||
    snapshot.keep > 9999 ||
    !Array.isArray(snapshot.releases) ||
    !Array.isArray(snapshot.protectedPaths) ||
    !(snapshot.history === null || typeof snapshot.history === 'string') ||
    !(snapshot.outcomes === null || Array.isArray(snapshot.outcomes))
  ) {
    return stop('invalid-snapshot')
  }
  const { releasesRoot, releases, protectedPaths, keep, history, outcomes } = snapshot
  const paths = new Set()
  for (const release of releases) {
    if (
      !release ||
      !canonicalPath(release.path) ||
      path.posix.dirname(release.path) !== releasesRoot ||
      /^\..*\.partial$/u.test(path.posix.basename(release.path)) ||
      paths.has(release.path) ||
      !(release.manifest === null || identity(release.manifest))
    ) {
      return stop('invalid-release-inventory')
    }
    paths.add(release.path)
  }
  if (!protectedPaths.every(canonicalPath)) return stop('invalid-protected-path')
  if (protectedPaths.some((pin) => path.posix.dirname(pin) !== releasesRoot)) {
    return stop('protected-path-not-direct-release')
  }
  const protectedSet = new Set(protectedPaths)
  /** @type {Map<string, {runId: string, sha: string, release: string, ordinal: number}>} */
  const byRun = new Map()
  /** @type {Map<string, {runId: string, sha: string, release: string, ordinal: number}>} */
  const byRelease = new Map()
  /** @type {Map<string, Outcome & {ordinal: number}>} */
  const finalByRun = new Map()
  const warnings = []
  if (outcomes === null) warnings.push('final-outcomes-not-captured')
  else {
    for (const [ordinal, outcome] of outcomes.entries()) {
      if (
        !identity({ ...outcome, schemaVersion: 1 }) ||
        !['succeeded', 'succeeded-degraded', 'failed', 'failed-recovered'].includes(
          outcome.outcome
        ) ||
        finalByRun.has(outcome.runId)
      ) {
        return stop('invalid-or-duplicate-final-outcome')
      }
      finalByRun.set(outcome.runId, { ...outcome, ordinal })
    }
  }
  if (history === null) warnings.push('history-not-captured')
  else {
    // commit_release always writes a newline. A torn trailing record is not success.
    if (history && !history.endsWith('\n')) return stop('truncated-history')
    const lines = history ? history.slice(0, -1).split('\n') : []
    for (const [ordinal, line] of lines.entries()) {
      const v2 =
        /^(\S+) runId=([A-Za-z0-9._-]+) sha=([0-9a-f]{40}) release=(.+) verified=true$/u.exec(line)
      if (!v2) {
        // Historical v1 lines attest only a copy/swap, not successful verification.
        const legacy = /^(\S+) (?:rollback )?(\/.*)$/u.exec(line)
        if (
          !legacy ||
          !timestamp(legacy[1]) ||
          !canonicalPath(legacy[2]) ||
          path.posix.dirname(legacy[2]) !== releasesRoot
        ) {
          return stop('malformed-history')
        }
        warnings.push(`non-success-history-line:${ordinal + 1}`)
        continue
      }
      const [, at, runId, sha, release] = v2
      if (
        !timestamp(at) ||
        !canonicalPath(release) ||
        path.posix.dirname(release) !== releasesRoot
      ) {
        return stop('invalid-history-identity')
      }
      const prior = byRun.get(runId) || byRelease.get(release)
      if (prior) {
        if (prior.runId !== runId || prior.sha !== sha || prior.release !== release) {
          return stop('conflicting-history-identity')
        }
        // Idempotent retries cannot refresh an old release's retention age.
        continue
      }
      const record = { runId, sha, release, ordinal }
      byRun.set(runId, record)
      byRelease.set(release, record)
    }
  }
  const matched = []
  const unknown = new Set()
  const notSuccessful = new Set()
  for (const release of releases) {
    const record = byRelease.get(release.path)
    const outcome = record && finalByRun.get(record.runId)
    if (
      (record && outcome && record.sha !== outcome.targetSha) ||
      (record &&
        release.manifest &&
        (release.manifest.runId !== record.runId || release.manifest.targetSha !== record.sha))
    ) {
      return stop('manifest-history-outcome-mismatch')
    }
    if (!release.manifest || !record || !outcome) {
      unknown.add(release.path)
      continue
    }
    if (!['succeeded', 'succeeded-degraded'].includes(outcome.outcome)) {
      notSuccessful.add(release.path)
      continue
    }
    matched.push({ ...record, ordinal: outcome.ordinal })
  }
  matched.sort((a, b) => b.ordinal - a.ordinal)
  const recent = new Set(matched.slice(0, keep).map((record) => record.release))
  const retained = []
  const candidates = []
  for (const release of releases) {
    const reasons = []
    if (protectedSet.has(release.path)) reasons.push('protected')
    if (unknown.has(release.path)) reasons.push('unproven-success')
    if (notSuccessful.has(release.path)) reasons.push('not-successful')
    if (recent.has(release.path)) reasons.push('recent-verified')
    if (reasons.length) retained.push({ path: release.path, reasons })
    else candidates.push(release.path)
  }
  if (unknown.size) warnings.push('unproven-releases-retained')
  if (warnings.length) {
    for (const candidate of candidates) {
      retained.push({ path: candidate, reasons: ['proposal-held'] })
    }
  }
  return {
    ...base,
    status: warnings.length ? 'HELD' : 'PLANNED',
    reason: warnings.length ? 'incomplete-success-evidence' : null,
    warnings,
    verifiedNewestFirst: matched.map((record) => record.release),
    retained,
    // Even complete snapshots are advisory. HELD cannot expose a deletion proposal.
    candidates: warnings.length ? [] : candidates,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3)
      throw new Error('usage: node scripts/vm-release-retention.mjs SNAPSHOT.json')
    const result = planReleaseRetention(JSON.parse(readFileSync(process.argv[2], 'utf8')))
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.status === 'STOP' ? 2 : result.status === 'HELD' ? 3 : 0
  } catch {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, mode: 'advisory-snapshot', mutationAuthorized: false, status: 'STOP', reason: 'input-unreadable-or-invalid', candidates: [], retained: [] })}\n`
    )
    process.exitCode = 2
  }
}
