// @ts-check

import fs from 'node:fs'
import path from 'node:path'
import {
  CONSENSUS_APPROVAL_QUORUM,
  norm,
  normEvidence,
  normalizeTask,
  parseConsensusDecision,
  parseStatus,
} from '../lib/task-normalizer.mjs'
import { createTaskArchiveScheduler } from '../lib/retention.mjs'
import {
  DISPATCH_DATA_ROOT,
  HARD_GATES_ENABLED,
  TASK_PERSIST_PATH,
} from './config.mjs'
import { mutableState, sessions, tasks } from './state.mjs'
import {
  sendToSession,
  setSessionLifecycleHooks,
} from './sessions.mjs'
import { broadcast } from './sessions.mjs'
import { log } from './logging.mjs'

export { normalizeTask, parseStatus }

export function persistTasks() {
  const dir = path.dirname(TASK_PERSIST_PATH)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const payload = Object.fromEntries(tasks.entries())
  // Same-directory temp → fsync → atomic rename. A direct write onto the canonical
  // path leaves a truncated file if the process or VM dies mid-write, and this file
  // is the task queue's only source.
  const tmpPath = `${TASK_PERSIST_PATH}.tmp-${process.pid}`
  const fd = fs.openSync(tmpPath, 'w')
  try {
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2))
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmpPath, TASK_PERSIST_PATH)
}

export function getTaskArchiveScheduler() {
  if (!mutableState.taskArchiveScheduler) {
    mutableState.taskArchiveScheduler = createTaskArchiveScheduler({
      tasks,
      dataRoot: DISPATCH_DATA_ROOT,
      env: process.env,
      log,
      persistTasks,
      afterRun: (plan) => {
        if (!plan.dryRun && plan.archiveCount > 0) broadcastTasksSnapshot()
      },
    })
  }
  return mutableState.taskArchiveScheduler
}

export function loadTasks() {
  tasks.clear()
  // Only stays true while nothing unreadable is sitting on the canonical path.
  let safeToPersist = true
  if (fs.existsSync(TASK_PERSIST_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(TASK_PERSIST_PATH, 'utf-8'))
      for (const [id, raw] of Object.entries(data)) {
        tasks.set(id, normalizeTask({ id, ...raw }))
      }
    } catch (e) {
      log(`Load tasks error: ${e.message}`)
      // Move the unreadable bytes aside before anything writes over them. The old
      // path logged and then persisted an empty map onto the same file, so a queue
      // that was still recoverable by hand got destroyed and the dashboard showed a
      // healthy 0 tasks instead of a degraded state. Precedent:
      // `backupCorruptedLocalActivityFile()` in server/local-activity.mjs.
      const backupPath = `${TASK_PERSIST_PATH}.corrupted-${Date.now()}`
      try {
        fs.renameSync(TASK_PERSIST_PATH, backupPath)
        log(`ERROR tasks corrupted file backed up to ${backupPath}`)
      } catch (renameError) {
        // Could not preserve them — then do not overwrite them either.
        safeToPersist = false
        log(`ERROR tasks corrupted file backup failed: ${renameError.message}`)
      }
    }
  }
  const archivePlan = getTaskArchiveScheduler().runOnce()
  if (!archivePlan.archiveCount && safeToPersist) persistTasks()
}

export function hasEvidence(t) {
  return t.evidence.changedFiles.length > 0 && t.evidence.verificationRuns.length > 0
}

export function requireCompletionEvidence(t) {
  const missing = []
  if (!t.evidence.changedFiles.length) missing.push('changedFiles')
  if (!t.evidence.verificationRuns.length) missing.push('verificationRuns')
  if (!t.evidence.risksNoted.length) missing.push('risksNoted')
  if (!t.evidence.nextStep.trim()) missing.push('nextStep')
  return missing.length ? { ok: false, error: 'hard-gate: missing completion evidence', missing } : { ok: true }
}

export function requireConsensusApproved(t) {
  if (!t.requiresConsensus) return { ok: true }
  if (t.consensusState === 'approved') return { ok: true }
  return { ok: false, error: 'hard-gate: consensus not approved', reason: t.consensusState || 'none' }
}

export function sanitize(raw) {
  const next = { ...raw }
  delete next.consensusState
  delete next.consensusReviews
  return next
}

export function findRecommendedSession(task) {
  if (task.assignedSessionId) {
    const s = sessions.get(task.assignedSessionId)
    if (s?.isActive) return s
  }
  return Array.from(sessions.values())
    .filter(s => s.isActive && s.agent.id === task.owner)
    .sort((a, b) => b.lastActivity - a.lastActivity)[0] ?? null
}

export function serializeTask(t) {
  const rec = findRecommendedSession(t)
  const ev = hasEvidence(t)
  const approvalCount = t.consensusReviews.filter(r => r.decision === 'approved').length
  const vState = t.status !== 'completed' ? 'open'
    : !ev ? 'draft'
    : t.consensusState === 'rejected' ? 'rejected'
    : t.requiresConsensus && t.consensusState !== 'approved' ? 'pending_consensus'
    : 'verified'
  return {
    ...t,
    recommendedSessionId: rec?.id ?? null,
    recommendedSessionName: rec?.terminalName ?? null,
    consensusApprovalCount: approvalCount,
    consensusRequiredCount: t.requiresConsensus ? CONSENSUS_APPROVAL_QUORUM : 0,
    verificationState: vState,
  }
}

// Public dashboard task shape: metadata only, hides dispatchPrompt / writeScope / sourcePlanRef / evidence.
export function serializeTaskPublic(t) {
  const full = serializeTask(t)
  return {
    id: full.id,
    title: full.title,
    summary: full.summary?.slice(0, 200) || '',
    owner: full.owner,
    status: full.status,
    lane: full.lane,
    priority: full.priority,
    requiresConsensus: full.requiresConsensus,
    consensusState: full.consensusState,
    consensusApprovalCount: full.consensusApprovalCount,
    consensusRequiredCount: full.consensusRequiredCount,
    verificationState: full.verificationState,
    dependsOn: full.dependsOn || [],
    completedAt: full.completedAt,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    recommendedSessionId: full.recommendedSessionId,
    recommendedSessionName: full.recommendedSessionName,
  }
}

export function upsertTask(raw) {
  const id = norm(raw.id)
  const cur = id ? tasks.get(id) : undefined
  const next = normalizeTask({ ...raw, updatedAt: Date.now() }, cur)
  tasks.set(next.id, next)
  persistTasks()
  broadcast({ type: cur ? 'task:updated' : 'task:created', task: serializeTask(next) })
  return next
}

export function applyConsensusReview(taskId, raw) {
  const cur = tasks.get(taskId)
  if (!cur) return { ok: false, error: 'Task not found' }
  if (!cur.requiresConsensus) return { ok: false, error: 'Task does not require consensus' }
  const agentId = norm(raw.agentId)
  const decision = parseConsensusDecision(raw.decision)
  if (!agentId || !decision) return { ok: false, error: 'Need agentId and decision' }
  const reviews = cur.consensusReviews.filter(r => r.agentId !== agentId)
  reviews.push({ agentId, decision, summary: norm(raw.summary), updatedAt: Date.now() })
  const t = normalizeTask({ ...cur, id: taskId, consensusReviews: reviews, updatedAt: Date.now() }, cur)
  tasks.set(taskId, t)
  persistTasks()
  broadcast({ type: 'task:consensus', task: serializeTask(t) })
  return { ok: true, task: serializeTask(t) }
}

export function completeTask(taskId, raw) {
  const cur = tasks.get(taskId)
  if (!cur) return { ok: false, error: 'Task not found' }
  const t = normalizeTask({
    ...cur, ...sanitize(raw), id: taskId, status: 'completed',
    evidence: normEvidence(raw.evidence, cur.evidence),
    completedAt: Date.now(),
    updatedAt: Date.now(),
  }, cur)
  if (HARD_GATES_ENABLED) {
    const er = requireCompletionEvidence(t); if (!er.ok) return er
    const cr = requireConsensusApproved(t); if (!cr.ok) return cr
  }
  tasks.set(taskId, t)
  persistTasks()
  broadcast({ type: 'task:completed', task: serializeTask(t) })
  return { ok: true, task: serializeTask(t) }
}

export function dispatchTask(taskId, reqSessionId) {
  const t = tasks.get(taskId)
  if (!t) return { ok: false, error: 'Task not found' }
  for (const depId of t.dependsOn) {
    const dep = tasks.get(depId)
    if (!dep) continue
    if (dep.status !== 'completed') return { ok: false, error: `Dependency ${depId} not completed` }
    if (dep.requiresConsensus && dep.consensusState !== 'approved') return { ok: false, error: `Dependency ${depId} waiting consensus` }
  }
  const target = (reqSessionId ? sessions.get(reqSessionId) : null) ?? findRecommendedSession(t)
  if (!target?.isActive) return { ok: false, error: 'No active session' }
  const text = t.dispatchPrompt || t.summary || t.title
  if (!sendToSession(target.id, text)) return { ok: false, error: 'Failed to send' }
  t.assignedSessionId = target.id
  t.status = 'in_progress'
  t.dispatchCount += 1
  t.lastDispatchedAt = Date.now()
  t.updatedAt = Date.now()
  persistTasks()
  broadcast({ type: 'task:dispatched', task: serializeTask(t) })
  return { ok: true, task: serializeTask(t), sessionId: target.id }
}

export function reconcileTaskAssignments() {
  let changed = false
  for (const t of tasks.values()) {
    if (!t.assignedSessionId) continue
    const s = sessions.get(t.assignedSessionId)
    if (s?.isActive) continue
    t.assignedSessionId = null
    if (t.status === 'in_progress') t.status = 'pending'
    t.updatedAt = Date.now()
    changed = true
  }
  if (changed) { persistTasks(); broadcastTasksSnapshot() }
}

export function broadcastTasksSnapshot() {
  broadcast({ type: 'tasks:snapshot', tasks: Array.from(tasks.values()).map(serializeTask) })
}

setSessionLifecycleHooks({
  onSessionOpened: broadcastTasksSnapshot,
  onSessionClosed: () => {
    reconcileTaskAssignments()
    broadcastTasksSnapshot()
  },
})
