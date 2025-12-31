// @ts-check
/**
 * Pure task normalization helpers extracted from server.mjs.
 *
 * Why: server.mjs is 2454 lines of HTTP server + WS + dispatcher + task
 * store. Tests for the pure task normalizer should not need to import
 * that whole surface. This module is dependency-free (just standard JS),
 * so unit tests are cheap and side-effect free.
 *
 * Codex audit PR #293 R1 finding B4 — even though the main-module guard
 * at the bottom of server.mjs prevents server.listen() from firing under
 * vitest (verified locally), it's better hygiene to expose the pure
 * helpers through a separate module.
 */

export const CONSENSUS_APPROVAL_QUORUM = 2

export function norm(v) {
  return typeof v === 'string' ? v.trim() : ''
}

export function normArr(v) {
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []
}

export function normTs(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function parseStatus(v) {
  if (['pending', 'in_progress', 'blocked', 'completed'].includes(v)) return v
  if (v === 'in-progress') return 'in_progress'
  if (v === 'queued') return 'pending'
  if (v === 'done') return 'completed'
  return 'pending'
}

export function parsePriority(v) {
  return ['low', 'medium', 'high', 'critical'].includes(v) ? v : 'medium'
}

export function parseConsensusState(v) {
  return ['pending', 'approved', 'rejected'].includes(v) ? v : 'none'
}

export function parseConsensusDecision(v) {
  return ['approved', 'rejected'].includes(v) ? v : null
}

export function normEvidence(raw, cur) {
  const r = raw && typeof raw === 'object' ? raw : {}
  return {
    changedFiles: normArr(r.changedFiles ?? cur?.changedFiles),
    verificationRuns: normArr(r.verificationRuns ?? cur?.verificationRuns),
    risksNoted: normArr(r.risksNoted ?? cur?.risksNoted),
    nextStep: norm(r.nextStep ?? cur?.nextStep),
  }
}

export function normReviews(raw, cur = []) {
  const src = Array.isArray(raw) ? raw : cur
  const map = new Map()
  for (const item of src) {
    if (!item || typeof item !== 'object') continue
    const agentId = norm(item.agentId)
    const decision = parseConsensusDecision(item.decision)
    if (!agentId || !decision) continue
    map.set(agentId, {
      agentId,
      decision,
      summary: norm(item.summary),
      updatedAt: normTs(item.updatedAt) ?? Date.now(),
    })
  }
  return Array.from(map.values()).sort((a, b) => a.agentId.localeCompare(b.agentId))
}

export function deriveConsensus(req, reviews) {
  if (!req) return 'none'
  if (reviews.some((r) => r.decision === 'rejected')) return 'rejected'
  return reviews.filter((r) => r.decision === 'approved').length >= CONSENSUS_APPROVAL_QUORUM
    ? 'approved'
    : 'pending'
}

/**
 * Normalize a task record (loaded from disk OR being mutated).
 *
 * Behavior on `updatedAt`:
 *   - Preserves `raw.updatedAt ?? cur?.updatedAt` when set (LOAD path).
 *   - Falls back to `Date.now()` for genuinely new tasks (no prior ts).
 *   - Mutation callers MUST pass `updatedAt: Date.now()` explicitly
 *     (upsertTask / applyConsensusReview / completeTask all do).
 *
 * This shape was the source of the pm2-restart audit-trail bug: the
 * earlier inline version set `updatedAt: now` unconditionally during
 * load → every restart rewrote every task's timestamp.
 */
export function normalizeTask(raw, cur) {
  const now = Date.now()
  const id = norm(raw.id) || cur?.id || `task-${now}`
  const owner = norm(raw.owner) || norm(raw.preferredAgentId) || cur?.owner || 'unknown'
  const requiresConsensus = Boolean(raw.requiresConsensus ?? cur?.requiresConsensus)
  const reviews = normReviews(raw.consensusReviews, cur?.consensusReviews)
  return {
    id,
    owner,
    requiresConsensus,
    consensusReviews: reviews,
    title: norm(raw.title) || cur?.title || 'Untitled',
    lane: norm(raw.lane) || cur?.lane || 'general',
    status: parseStatus(raw.status ?? cur?.status),
    priority: parsePriority(raw.priority ?? cur?.priority),
    dependsOn: normArr(raw.dependsOn ?? cur?.dependsOn),
    writeScope: normArr(raw.writeScope ?? cur?.writeScope),
    sourcePlanRef: norm(raw.sourcePlanRef) || cur?.sourcePlanRef || '',
    summary: norm(raw.summary) || cur?.summary || '',
    dispatchPrompt:
      norm(raw.dispatchPrompt) ||
      cur?.dispatchPrompt ||
      norm(raw.summary) ||
      cur?.summary ||
      norm(raw.title) ||
      cur?.title ||
      '',
    assignedSessionId: norm(raw.assignedSessionId) || cur?.assignedSessionId || null,
    lastDispatchedAt: normTs(raw.lastDispatchedAt) ?? cur?.lastDispatchedAt ?? null,
    dispatchCount:
      typeof raw.dispatchCount === 'number' ? raw.dispatchCount : cur?.dispatchCount ?? 0,
    evidence: normEvidence(raw.evidence, cur?.evidence),
    completedAt: normTs(raw.completedAt) ?? cur?.completedAt ?? null,
    consensusState: deriveConsensus(requiresConsensus, reviews),
    createdAt: normTs(raw.createdAt) ?? cur?.createdAt ?? now,
    updatedAt: normTs(raw.updatedAt) ?? cur?.updatedAt ?? now,
  }
}
