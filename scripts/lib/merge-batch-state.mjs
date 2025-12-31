// @ts-check
import { createHash } from 'node:crypto'
import {
  existsSync,
  openSync,
  closeSync,
  fsyncSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { BATCH_SIZE } from '../check-pr-scope.mjs'
export { BATCH_SIZE } from '../check-pr-scope.mjs'

export const DEFAULT_WAIT_MS = 2 * 60 * 60 * 1000
export const digest = (value) => createHash('sha256').update(value).digest('hex')
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const need = (ok, message) => {
  if (!ok) throw new Error(message)
}

export function validateManifest(m) {
  need(m && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(m.repo), 'repo required')
  need(typeof m.batch === 'string' && /^[A-Za-z0-9_-]+$/.test(m.batch), 'batch identifier required')
  need(
    Array.isArray(m.members) && m.members.length === BATCH_SIZE,
    `exactly ${BATCH_SIZE} members required`
  )
  need(new Set(m.members.map((x) => x.pr)).size === BATCH_SIZE, 'duplicate member')
  for (const member of m.members) {
    need(
      Number.isSafeInteger(member.pr) && member.pr > 0 && sha(member.head),
      'member PR/head invalid'
    )
    need(
      typeof member.reviewEvidence === 'string' && isAbsolute(member.reviewEvidence),
      'review evidence required'
    )
  }
  if (m.require !== undefined)
    need(
      Array.isArray(m.require) && m.require.every((x) => typeof x === 'string' && x.trim()),
      'require must be nonempty context strings'
    )
  if (m.integrationReview !== undefined) {
    const r = m.integrationReview
    need(
      r &&
        sha(r.head) &&
        typeof r.policyDigest === 'string' &&
        /^[a-f0-9]{64}$/.test(r.policyDigest) &&
        typeof r.path === 'string' &&
        isAbsolute(r.path),
      'integrationReview shape/absolute evidence path required'
    )
  }
  if (m.waitMinutes !== undefined)
    need(Number.isFinite(m.waitMinutes) && m.waitMinutes > 0, 'waitMinutes invalid')
}

/** Replace + fsync file and parent before any side effect. Caller holds the exclusive lock. */
export function saveState(path, state) {
  const tmp = `${path}.next`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(state, null, 2) + '\n')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
  const dir = openSync(dirname(path), 'r')
  try {
    fsyncSync(dir)
  } finally {
    closeSync(dir)
  }
}
export const loadState = (path) =>
  existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null

/** One resumable poll; ports are production operations, replaced only by fixtures in tests. */
export function executeBatch(manifest, state, io) {
  let releaseMerge = () => {}
  try {
    validateManifest(manifest)
    const identity = digest(
      JSON.stringify({ repo: manifest.repo, batch: manifest.batch, members: manifest.members })
    )
    if (!state) {
      state = {
        version: 1,
        identity,
        repo: manifest.repo,
        batch: manifest.batch,
        startedAt: io.now(),
        base: io.main(),
        members: [],
        phase: 'assembling',
        operations: {},
      }
      io.save(state)
    }
    need(
      state.version === 1 && state.identity === identity,
      'state/manifest drift: rebuild with a new batch/state'
    )
    const persist = () => io.save(state)
    delete state.notice
    persist()
    const stable = () => {
      need(io.main() === state.base, 'main advanced: rebuild batch')
      for (const member of state.members) {
        const current = io.member(member.pr)
        need(
          current.state === 'OPEN' &&
            current.baseRefName === 'main' &&
            current.headRefOid === member.head,
          'member head/state changed: rebuild batch'
        )
        const evidence = io.evidence(member.reviewEvidence)
        need(evidence === member.reviewDigest, 'review evidence changed: review and rebuild')
      }
      need(io.policy() === state.policyDigest, 'required policy changed: review and rebuild')
    }
    const integration = () => {
      const p = io.integration(state.branch)
      need(
        p &&
          p.number === state.integrationPr &&
          p.headRefOid === state.head &&
          p.baseRefName === 'main',
        'integration wrong SHA/identity'
      )
      need(p.body === state.body, 'integration scope/body changed: rebuild')
      return p
    }
    // Once merge intent is durable, resume only reads its result. Never send again.
    if (!['merge-intent', 'verified', 'done'].includes(state.phase)) {
      if (state.phase === 'assembling') {
        state.policyDigest = io.policy()
        state.members = manifest.members.map((m) => {
          const p = io.member(m.pr)
          need(
            p.state === 'OPEN' && p.baseRefName === 'main' && p.headRefOid === m.head,
            'member head/state changed: rebuild batch'
          )
          const ci = io.ci(m.head)
          need(ci.policyDigest === state.policyDigest, 'member CI policy changed: rebuild')
          need(ci.failures.length === 0, `member CI non-success: ${ci.failures.join('; ')}`)
          return { ...m, reviewDigest: io.evidence(m.reviewEvidence), scope: io.scope(p.body), ci }
        })
        persist()
        stable()
        Object.assign(state, io.assemble(state))
        state.phase = 'prepared'
        persist()
      }
      stable()
      if (state.phase === 'prepared') {
        // Journal before PR create: a crash between server acceptance and local receipt must not duplicate it.
        state.phase = 'create-intent'
        persist()
        io.create(state)
      }
      if (state.phase === 'create-intent') {
        const p = io.integration(state.branch)
        need(
          p && sha(p.headRefOid) && p.headRefOid === state.head,
          'PR create result unknown: only read; do not resend'
        )
        state.integrationPr = p.number
        state.phase = 'waiting'
        persist()
      }
      const p = integration()
      need(p.state === 'OPEN', 'integration not OPEN')
      if (
        io.now() - state.startedAt >=
        (manifest.waitMinutes ?? DEFAULT_WAIT_MS / 60_000) * 60_000
      ) {
        state.notice = 'action: wait limit: consider single PR path; no automatic fallback'
        persist()
        return { code: 3, state }
      }
      const ci = io.ci(state.head)
      need(ci.policyDigest === state.policyDigest, 'integration CI policy changed: rebuild')
      state.ci = ci
      persist()
      if (ci.pending) return { code: 3, state }
      need(ci.failures.length === 0, `integration CI non-success: ${ci.failures.join('; ')}`)
      const review = manifest.integrationReview
      if (!review) {
        state.notice = 'action: integration exact-head review evidence required'
        persist()
        return { code: 3, state }
      }
      need(
        review.head === state.head && review.policyDigest === state.policyDigest,
        'integration review wrong SHA/policy'
      )
      state.integrationReview = { ...review, digest: io.evidence(review.path) }
      stable()
      integration()
      const mergeable = io.mergeable(state.integrationPr, state.head)
      if (mergeable === null) {
        state.notice = 'pending: merge-state UNKNOWN after bounded shared rereads'
        persist()
        return { code: 3, state }
      }
      need(mergeable, 'integration not mergeable')
      // Narrow client TOCTOU window; does not claim server-side base CAS.
      stable()
      need(typeof io.admitMerge === 'function', 'batch merge admission port missing')
      releaseMerge = io.admitMerge(state.integrationPr, state.head)
      need(
        typeof releaseMerge === 'function',
        'batch merge admission must return a release function'
      )
      stable()
      integration()
      state.phase = 'merge-intent'
      persist()
      io.merge(state.integrationPr, state.head)
    }
    if (state.phase === 'merge-intent') {
      const p = integration()
      need(
        p.state === 'MERGED' && sha(p.mergeCommit?.oid),
        'merge result unknown: STOP; do not resend'
      )
      const receipt = io.readMain(p.mergeCommit.oid)
      need(
        receipt.tree === state.tree &&
          receipt.mergeTree === state.tree &&
          receipt.parent === state.base,
        'post-merge tree/base mismatch: STOP'
      )
      state.mergeReceipt = receipt
      state.phase = 'verified'
      persist()
      releaseMerge()
      releaseMerge = () => {}
    }
    if (state.phase === 'verified') {
      for (const member of state.members) {
        const p = io.member(member.pr)
        need(
          p.headRefOid === member.head && p.state !== 'MERGED',
          'member changed after merge: manual reconciliation'
        )
        const key = `close-${member.pr}`
        const comment = `已由 batch #${state.integrationPr} 交付（batch ${state.batch}）`
        if (p.state === 'OPEN' && !state.operations[key]) {
          state.operations[key] = 'intent'
          persist()
          io.close(member.pr)
        }
        need(
          io.member(member.pr).state === 'CLOSED',
          'close result unknown: only read; do not resend'
        )
        state.operations[key] = 'confirmed'
        persist()
        const noteKey = `comment-${member.pr}`
        if (!io.hasComment(member.pr, comment) && !state.operations[noteKey]) {
          state.operations[noteKey] = 'intent'
          persist()
          io.comment(member.pr, comment)
        }
        need(io.hasComment(member.pr, comment), 'comment result unknown: only read; do not resend')
        state.operations[noteKey] = 'confirmed'
        persist()
      }
      delete state.notice
      state.completedAt = io.now()
      state.phase = 'done'
      persist()
    }
    return { code: 0, state }
  } finally {
    releaseMerge()
  }
}

/** Summarize only observed receipt data; no extrapolation to unobserved GitHub attempts. */
export function reportBatches(states) {
  const done = states.filter((s) => s.version === 1 && s.phase === 'done')
  const inventory = new Map()
  for (const s of states) {
    if (s.version !== 1) throw new Error('unsupported report state')
    for (const [kind, ci] of [...s.members.map((m) => ['member', m.ci]), ['integration', s.ci]]) {
      for (const r of ci?.runs ?? []) inventory.set(`${s.repo}:${ci.head}:${r.id}`, { ...r, kind })
    }
  }
  const runs = [...inventory.values()]
  return {
    completedBatches: done.length,
    deliveredMemberPRs: done.reduce((n, s) => n + s.members.length, 0),
    observedFullCheckRuns: {
      member: runs.filter((r) => r.kind === 'member' && r.name === 'verify-local').length,
      integration: runs.filter((r) => r.kind === 'integration' && r.name === 'verify-local').length,
    },
    elapsedMinutes: done.map((s) => ({
      batch: s.batch,
      minutes: (s.completedAt - s.startedAt) / 60_000,
    })),
    observedCancelled: runs.filter((r) => r.conclusion === 'cancelled').length,
    observedFailed: runs.filter((r) => ['failure', 'timed_out'].includes(r.conclusion)).length,
    humanActionPending: states.filter((s) => s.phase !== 'done' && s.notice?.startsWith('action:'))
      .length,
    limits: [
      'only supplied states and captured check-run inventory',
      'queue time before registration and unobserved reruns are unknown',
    ],
  }
}
