// @ts-check
/** Scheduling only. Never grants content approval or bypasses merge/CI safety. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  acquireLock,
  acquireMergeSafety,
  defaultStatePath,
  SAFETY_ROOT,
  saveState,
} from './main-ci-safety.mjs'
import { parseStrictJson } from './strict-json-projection.mjs'

export const LANE_MS = 60 * 60_000
export const CI_MS = 6 * 60 * 60_000
export const COOLDOWN_MS = 15 * 60_000
export const PRIORITY_MS = 60 * 60_000
export const MAX_ATTEMPTS = 2
export const LANE_REPO = 'qw2811569/portfolio-dashboard'
const SHA = /^[a-f0-9]{40}$/
const DIGEST = /^[a-f0-9]{64}$/
export const laneHash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const need = (condition, message) => {
  if (!condition) throw new LaneRefusal(message)
}
export class LaneRefusal extends Error {
  constructor(message, code = 1) {
    super(message)
    this.code = code
    this.retryable = code === 4
  }
}
const integer = (n) => Number.isSafeInteger(n) && n >= 0
export function defaultLanePath() {
  return join(dirname(defaultStatePath()), 'global-path-lane', 'state.json')
}
function identity(x) {
  need(
    Number.isSafeInteger(x.pr) && x.pr > 0 && SHA.test(x.head) && DIGEST.test(x.bodyDigest),
    'invalid lane source identity'
  )
}
export function validateLaneState(s) {
  need(
    ['global-path-lane/v1', 'global-path-lane/v2'].includes(s?.schema) && s.repo === LANE_REPO,
    'invalid lane schema/repository'
  )
  need(
    integer(s.seq) && integer(s.updatedAt) && integer(s.cooldownUntil) && Array.isArray(s.entries),
    'invalid lane counters'
  )
  const ids = new Set(),
    orders = new Set(),
    generations = new Set(),
    requests = new Set()
  for (const e of s.entries) {
    identity(e)
    need(
      e.id === `${e.pr}:${e.head}` && !ids.has(e.id) && integer(e.order) && !orders.has(e.order),
      'duplicate lane source/order'
    )
    ids.add(e.id)
    orders.add(e.order)
    need(
      (s.schema === 'global-path-lane/v2'
        ? ['waiting', 'claimed', 'awaitingCi', 'active', 'needs-human', 'done', 'manual']
        : ['waiting', 'claimed', 'active', 'needs-human', 'done', 'manual']
      ).includes(e.status) &&
        integer(e.attempts) &&
        e.attempts <= MAX_ATTEMPTS &&
        integer(e.yieldSequence) &&
        integer(e.nextEligibleAt),
      'invalid lane entry'
    )
    need(
      (e.headReadyAt === null && e.priorityUntil === null) ||
        (integer(e.headReadyAt) && e.priorityUntil === e.headReadyAt + PRIORITY_MS),
      'invalid fixed priority deadline'
    )
    need(
      Array.isArray(e.history) && e.history.length === e.attempts,
      'incomplete lane attempt history'
    )
    for (const h of e.history) {
      const legacy = h.reservedAt === undefined
      need(
        typeof h.generation === 'string' &&
          h.generation.length > 0 &&
          !generations.has(h.generation) &&
          ['PASS', 'MANUAL'].includes(h.reviewStatus) &&
          SHA.test(h.main) &&
          typeof h.attemptPath === 'string' &&
          (legacy
            ? integer(h.started) && h.expires === h.started + LANE_MS
            : s.schema === 'global-path-lane/v2' &&
              integer(h.reservedAt) &&
              h.ciDeadline === h.reservedAt + CI_MS &&
              typeof h.requestId === 'string' &&
              h.requestId.length > 0 &&
              ((h.started === null &&
                h.expires === null &&
                h.mergeStartedAt === null &&
                h.mergeExpires === null &&
                h.reviewStatus === 'PASS') ||
                (integer(h.mergeStartedAt) &&
                  h.mergeExpires === h.mergeStartedAt + LANE_MS &&
                  h.started === h.mergeStartedAt &&
                  h.expires === h.mergeExpires))),
        'invalid lane history'
      )
      generations.add(h.generation)
      if (s.schema === 'global-path-lane/v1') {
        need(
          legacy &&
            h.requestId === undefined &&
            h.ciDeadline === undefined &&
            h.mergeStartedAt === undefined &&
            h.mergeExpires === undefined,
          'v1 state contains v2 history'
        )
      } else if (!legacy) {
        need(!requests.has(h.requestId), 'duplicate lane request identity')
        requests.add(h.requestId)
      }
      if (h.machineDigest !== undefined)
        need(DIGEST.test(h.machineDigest), 'invalid machine digest')
      if (h.candidateHead !== undefined)
        need(
          s.schema === 'global-path-lane/v2' && SHA.test(h.candidateHead),
          'invalid prepared candidate head'
        )
      if (h.replacement)
        need(
          Number.isSafeInteger(h.replacement.pr) &&
            h.replacement.pr > 0 &&
            SHA.test(h.replacement.head) &&
            (!h.candidateHead || h.candidateHead === h.replacement.head) &&
            DIGEST.test(h.replacement.bodyDigest) &&
            DIGEST.test(h.replacement.machineDigest),
          'invalid lane replacement'
        )
    }
    need(
      e.claim === null || (typeof e.claim.token === 'string' && integer(e.claim.sequence)),
      'invalid lane claim'
    )
  }
  need(
    s.entries.filter((e) => e.status === 'active').length === (s.active ? 1 : 0),
    'active lane pointer missing or duplicated'
  )
  need(
    new Set(s.entries.map((e) => e.head)).size === s.entries.length,
    'duplicate exact source head'
  )
  need(
    s.entries.every((e) => s.seq >= e.order && s.seq >= e.yieldSequence),
    'lane sequence moved backwards'
  )
  const awaiting = s.entries.filter((e) => e.status === 'awaitingCi')
  for (const e of awaiting) {
    const h = e.history.at(-1)
    need(
      h &&
        h.reviewStatus === 'PASS' &&
        h.started === null &&
        h.expires === null &&
        h.mergeStartedAt === null &&
        h.mergeExpires === null,
      'pending entry is not the latest unactivated generation'
    )
  }
  if (s.active) {
    const a = s.active,
      e = s.entries.find((e) => e.id === a.sourceId)
    need(
      e &&
        e.status === 'active' &&
        e.history.at(-1)?.generation === a.generation &&
        ['PASS', 'MANUAL'].includes(a.reviewStatus) &&
        SHA.test(a.main) &&
        integer(a.started) &&
        a.expires === a.started + LANE_MS &&
        a.main === e.history.at(-1).main &&
        a.reviewStatus === e.history.at(-1).reviewStatus &&
        a.started === e.history.at(-1).started &&
        a.expires === e.history.at(-1).expires &&
        a.pr === (e.history.at(-1).replacement?.pr ?? null) &&
        a.head === (e.history.at(-1).replacement?.head ?? null),
      'invalid active lane'
    )
    need(
      (a.pr === null && a.head === null) ||
        (Number.isSafeInteger(a.pr) && a.pr > 0 && SHA.test(a.head)),
      'invalid bound lane owner'
    )
  }
  return s
}

/** Compare JSON meaning; only the root persistence timestamp is bookkeeping. */
function semanticState(s) {
  const { updatedAt, ...state } = s
  return JSON.stringify(state, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value
  )
}

/** Ports are trusted fixture adapters; no environment/CLI state-path override exists. */
export class LaneStore {
  constructor(ports = {}) {
    this.canonicalSafety = () =>
      need(
        ports.safety ||
          !process.env.MERGE_SAFETY_STATE ||
          resolve(process.env.MERGE_SAFETY_STATE) === defaultStatePath(),
        'initialized lane requires the canonical shared safety journal'
      )
    this.path = ports.path || defaultLanePath()
    this.dir = dirname(this.path)
    this.now = ports.now || Date.now
    this.write = ports.write || saveState
    this.verifyMain =
      ports.verifyMain ||
      ((main) => {
        const r = spawnSync('git', ['rev-parse', 'origin/main'], {
          cwd: SAFETY_ROOT,
          encoding: 'utf8',
          timeout: 5000,
        })
        return r.status === 0 && r.stdout.trim() === main
      })
    this.requireArmed = !ports.safety
    this.safety = ports.safety || (() => acquireMergeSafety(LANE_REPO))
    // Metadata release/yield must remain possible while watch is paused or main has 3 pending merges.
    // Same kernel mutation lock; no safety journal read/write and no main admission granted.
    this.metadataSafety =
      ports.metadataSafety ||
      ports.safety ||
      (() => ({ release: acquireLock(defaultStatePath() + '.lock', 1000) }))
    this.lock =
      ports.lock ||
      ((p) => {
        try {
          return acquireLock(p, 1000)
        } catch (error) {
          throw new LaneRefusal(error.message, 4)
        }
      })
  }
  load() {
    if (!existsSync(this.dir)) return null
    need(
      existsSync(join(this.dir, 'enabled.json')) &&
        existsSync(this.path) &&
        existsSync(join(this.dir, 'tip.json')),
      'lane state missing after initialization; recover from receipt, never delete/reset'
    )
    const bytes = readFileSync(this.path, 'utf8')
    const tip = parseStrictJson(readFileSync(join(this.dir, 'tip.json'), 'utf8'))
    need(tip.digest === laneHash(bytes), 'lane state/archive mismatch; operator recovery required')
    need(
      readFileSync(join(this.dir, 'receipts', tip.digest + '.json'), 'utf8') === bytes,
      'latest lane archive missing or changed'
    )
    const state = validateLaneState(structuredClone(parseStrictJson(bytes)))
    need(this.now() >= state.updatedAt, 'lane clock moved backwards')
    return state
  }
  persist(s) {
    s.updatedAt = this.now()
    validateLaneState(s)
    const bytes = JSON.stringify(s, null, 2) + '\n',
      digest = laneHash(bytes)
    const archive = join(this.dir, 'receipts', digest + '.json')
    mkdirSync(dirname(archive), { recursive: true })
    if (existsSync(archive)) need(readFileSync(archive, 'utf8') === bytes, 'lane receipt collision')
    else this.write(archive, s)
    // Archive and pointer precede publication: interrupted publication fails closed.
    this.write(join(this.dir, 'tip.json'), { digest })
    this.write(this.path, s)
    return digest
  }
  change(fn, beforeGuard, admission = false, heldLease) {
    if (!existsSync(this.dir)) return { enabled: false }
    this.canonicalSafety()
    const reuse = heldLease?.armed === true
    const lease = reuse ? heldLease : admission ? this.safety() : this.metadataSafety()
    let release
    try {
      if (admission)
        need(!this.requireArmed || lease.armed, 'reservation requires an armed safety watch')
      if (!existsSync(this.dir)) return { enabled: false }
      beforeGuard?.()
      release = this.lock(this.path + '.lock')
      const s = this.load()
      need(s.schema === 'global-path-lane/v2', 'lane v1 requires explicit reviewed migration')
      const before = semanticState(s)
      this.advance(s)
      const result = fn(s)
      validateLaneState(s)
      // Keep the operator's receipt stable across idle polls, under the same locks.
      const digest =
        semanticState(s) === before ? laneHash(readFileSync(this.path)) : this.persist(s)
      return { enabled: true, ...result, digest }
    } finally {
      release?.()
      if (!reuse) lease.release()
    }
  }
  inspect() {
    if (!existsSync(this.dir)) return { enabled: false }
    const release = this.lock(this.path + '.lock')
    try {
      const state = this.load()
      return { enabled: true, state, digest: laneHash(readFileSync(this.path)) }
    } finally {
      release()
    }
  }
  init() {
    this.canonicalSafety()
    const lease = this.safety()
    try {
      need(!this.requireArmed || lease.armed, 'lane initialization requires an armed safety watch')
      need(
        !existsSync(this.dir),
        'lane already initialized or interrupted; init never resets history'
      )
      mkdirSync(this.dir, { mode: 0o700 })
      saveState(join(this.dir, 'enabled.json'), {
        repo: LANE_REPO,
        schema: 'global-path-lane-enabled/v1',
      })
      const s = {
        schema: 'global-path-lane/v2',
        repo: LANE_REPO,
        seq: 0,
        updatedAt: this.now(),
        cooldownUntil: 0,
        active: null,
        entries: [],
      }
      return { enabled: true, digest: this.persist(s) }
    } finally {
      lease.release()
    }
  }
  /** Read-only upgrade diagnosis; no safety lease, acknowledgement or state advancement. */
  migratePreflight() {
    const seen = this.inspect()
    if (!seen.enabled) return { enabled: false, ready: false }
    need(seen.state.schema === 'global-path-lane/v1', 'migration preflight requires v1')
    const unresolved = migrationBlockers(seen.state)
    return {
      enabled: true,
      schema: seen.state.schema,
      digest: seen.digest,
      ready: unresolved.length === 0,
      unresolved: unresolved.map((entry) => ({
        pr: entry.pr,
        head: entry.head,
        generations: entry.history
          .filter(
            (h) => h.reviewStatus === 'PASS' && !h.replacement && !unpublishedLegacy(entry, h)
          )
          .map((h) => h.generation),
      })),
    }
  }
  migrate(digest) {
    this.canonicalSafety()
    const lease = this.safety()
    let release
    try {
      need(!this.requireArmed || lease.armed, 'migration requires an armed safety watch')
      release = this.lock(this.path + '.lock')
      const bytes = readFileSync(this.path)
      need(laneHash(bytes) === digest, 'migration acknowledgement changed')
      const s = this.load()
      need(s.schema === 'global-path-lane/v1', 'migration requires v1')
      const unresolved = migrationBlockers(s)
      need(
        unresolved.length === 0,
        `legacy unconfirmed publication blocks migration: ${unresolved.map((e) => '#' + e.pr + ':' + e.head).join(', ')}; reconcile before switching tools`
      )
      s.schema = 'global-path-lane/v2'
      s.migration = { from: 'global-path-lane/v1', digest, at: this.now() }
      return { enabled: true, digest: this.persist(s) }
    } finally {
      release?.()
      lease.release()
    }
  }
  recover(ack, candidate) {
    this.canonicalSafety()
    const lease = this.safety()
    let release
    try {
      need(existsSync(join(this.dir, 'enabled.json')), 'cannot recover an uninitialized lane')
      release = this.lock(this.path + '.lock')
      const broken = existsSync(this.path) ? readFileSync(this.path) : Buffer.from('MISSING')
      need(DIGEST.test(ack) && laneHash(broken) === ack, 'broken-state acknowledgement changed')
      const tip = parseStrictJson(readFileSync(join(this.dir, 'tip.json'), 'utf8'))
      const bytes = readFileSync(candidate, 'utf8')
      need(
        laneHash(bytes) === tip.digest &&
          readFileSync(join(this.dir, 'receipts', tip.digest + '.json'), 'utf8') === bytes,
        'recovery must equal the latest immutable receipt; no counter reset'
      )
      const state = validateLaneState(structuredClone(parseStrictJson(bytes)))
      need(this.now() >= state.updatedAt, 'recovery clock moved backwards')
      saveState(this.path, state)
      return { digest: tip.digest }
    } finally {
      release?.()
      lease.release()
    }
  }
  advance(s) {
    const now = this.now()
    for (const e of s.entries.filter((e) => e.status === 'awaitingCi')) {
      const h = e.history.at(-1)
      if (now >= h.ciDeadline) {
        e.status = 'needs-human'
        e.reason = 'CI/publication deadline expired'
        e.nextEligibleAt = h.ciDeadline + COOLDOWN_MS
        s.cooldownUntil = Math.max(s.cooldownUntil, e.nextEligibleAt)
      }
    }
    if (s.active && now >= s.active.expires) {
      const a = s.active,
        e = s.entries.find((e) => e.id === a.sourceId)
      e.status =
        a.reviewStatus === 'MANUAL'
          ? 'manual'
          : e.stopAutomatic || e.mergeIntent
            ? 'needs-human'
            : e.attempts >= MAX_ATTEMPTS
              ? 'needs-human'
              : 'waiting'
      e.reason = 'lane expired'
      if (a.reviewStatus !== 'MANUAL') e.yieldSequence = ++s.seq
      e.nextEligibleAt = a.expires + COOLDOWN_MS
      s.cooldownUntil = Math.max(s.cooldownUntil, e.nextEligibleAt)
      s.active = null
    }
    if (s.active || now < s.cooldownUntil) return
    for (;;) {
      const e = this.front(s)
      if (!e) return
      if (e.headReadyAt === null) {
        e.headReadyAt = now
        e.priorityUntil = now + PRIORITY_MS
      }
      if (now < e.priorityUntil) return
      e.status = 'needs-human'
      e.reason = 'priority lapsed'
    }
  }
  front(s) {
    return s.entries
      .filter((e) => ['waiting', 'claimed'].includes(e.status))
      .sort((a, b) => a.order - b.order)[0]
  }
  entry(s, source) {
    identity(source)
    let e = s.entries.find((e) => e.id === `${source.pr}:${source.head}`)
    if (!e) {
      // A source with the same exact head cannot reset its budget by changing PR number.
      need(
        !s.entries.some((e) => e.head === source.head),
        'source head already belongs to another lane receipt'
      )
      e = {
        id: `${source.pr}:${source.head}`,
        ...source,
        order: ++s.seq,
        yieldSequence: 0,
        status: 'waiting',
        attempts: 0,
        headReadyAt: null,
        priorityUntil: null,
        nextEligibleAt: 0,
        claim: null,
        history: [],
      }
      s.entries.push(e)
    }
    need(e.bodyDigest === source.bodyDigest, 'source body changed; manual review required')
    return e
  }
  candidate(pr, head) {
    const seen = this.inspect()
    if (!seen.enabled) return null
    for (const e of seen.state.entries) {
      const history = e.history.findLast((h) => h.replacement?.pr === pr)
      if (!history) continue
      if (history.replacement.head !== head)
        throw new LaneRefusal('registered replacement head changed; readback only', 5)
      const active =
        seen.state.active?.generation === history.generation &&
        this.now() < seen.state.active.expires
      const latest = e.history.at(-1)?.generation === history.generation
      const reservation = latest ? this.reservationFrom(seen.state, history.generation) : null
      return {
        source: { pr: e.pr, head: e.head, bodyDigest: e.bodyDigest },
        replacement: history.replacement,
        lane: active ? seen.state.active : null,
        reservation,
        history: structuredClone(history),
        phase: active ? 'active' : reservation ? 'awaitingCi' : e.status,
        generation: history.generation,
        manual: e.manualAck === true && latest,
        reviewStatus: history.reviewStatus || history.replacement.reviewStatus || 'PASS',
        ordinaryManual:
          latest && (history.reviewStatus || history.replacement.reviewStatus) === 'MANUAL',
        blocked: !!(e.stopAutomatic || e.mergeIntent),
        receipt: this.path,
      }
    }
    return null
  }
  /** Read-only recovery by the durable request identity. Never reserves or advances state. */
  lookupRequest(source, requestId) {
    identity(source)
    need(typeof requestId === 'string' && requestId.length > 0, 'invalid request identity')
    const seen = this.inspect()
    if (!seen.enabled) return null
    const e = seen.state.entries.find((entry) => entry.id === `${source.pr}:${source.head}`)
    if (!e) return null
    need(e.bodyDigest === source.bodyDigest, 'source body changed; manual review required')
    const h = e.history.find((history) => history.requestId === requestId)
    if (!h) return null
    const latest = e.history.at(-1)?.generation === h.generation
    return {
      generation: h.generation,
      latest,
      status: e.status,
      ended: !latest || !this.reservationFrom(seen.state, h.generation),
      lane: latest ? this.reservationFrom(seen.state, h.generation) : null,
      history: structuredClone(h),
    }
  }
  availability(source) {
    return this.change((s) => {
      const e = s.entries.find((e) => e.id === `${source.pr}:${source.head}`)
      if (
        e?.history.some(
          (h) =>
            !h.replacement &&
            (!existsSync(h.attemptPath) ||
              parseStrictJson(readFileSync(h.attemptPath, 'utf8')).intents?.some((i) =>
                ['push-intent', 'create-intent'].includes(i.phase)
              ))
        )
      )
        return { code: 6, reason: 'publication intent unconfirmed; canonical readback only' }
      if (e?.stopAutomatic || e?.mergeIntent)
        return { code: 6, reason: 'terminal/unknown merge outcome; manual readback required' }
      if (e && e.bodyDigest !== source.bodyDigest) return { code: 6, reason: 'source body changed' }
      if (e?.status === 'manual') return { code: 3, manual: true, entry: e }
      if (e && this.reservationFrom(s, e.history.at(-1)?.generation))
        return { code: 0, entry: e, resume: true }
      if (['needs-human', 'done'].includes(e?.status) || e?.attempts >= MAX_ATTEMPTS)
        return { code: 6, reason: e.reason || 'two lane attempts exhausted' }
      const front = this.front(s)
      if (e && s.active?.sourceId === e.id) return { code: 0, entry: e, resume: true }
      if (s.active || this.now() < s.cooldownUntil || (front && front.id !== e?.id))
        return {
          code: 5,
          reason: 'lane busy, cooling down, or earlier source has priority',
          priorityOwner: front?.pr ?? s.active?.pr ?? null,
          priorityUntil: front?.priorityUntil ?? null,
        }
      return { code: 0, entry: e || null }
    })
  }
  yield(source, reason, generation, heldLease) {
    return this.change(
      (s) => {
        const e = this.entry(s, source)
        need(
          !generation || e.history.at(-1)?.generation === generation,
          'stale generation cannot change current owner'
        )
        if (!generation && ['awaitingCi', 'active'].includes(e.status))
          return { code: 5, reason: 'existing reservation requires generation-scoped follow' }
        need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')
        const terminal =
          ['manual', 'needs-human', 'done'].includes(e.status) ||
          e.history.at(-1)?.reviewStatus === 'MANUAL'
        if (terminal) {
          if (s.active?.sourceId === e.id) {
            s.active = null
            s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
            e.status = 'manual'
          }
          return {
            code: e.status === 'manual' ? 3 : 6,
            reason: 'automatic lane requires human review',
          }
        }
        if (s.active?.sourceId === e.id || e.status === 'awaitingCi') {
          s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
          if (s.active?.sourceId === e.id) s.active = null
        }
        e.status = e.attempts >= MAX_ATTEMPTS ? 'needs-human' : 'waiting'
        e.reason = reason
        e.yieldSequence = ++s.seq
        e.nextEligibleAt = Math.max(e.nextEligibleAt, this.now() + COOLDOWN_MS)
        if (e.status === 'waiting' && e.priorityUntil !== null && this.now() >= e.priorityUntil) {
          e.status = 'needs-human'
          e.reason = 'priority lapsed'
        }
        const front = this.front(s)
        return {
          code: e.status === 'needs-human' ? 6 : 5,
          reason: e.reason,
          priorityOwner: front?.pr ?? null,
          laneOwner: s.active?.pr ?? s.active?.sourceId ?? null,
          laneExpires: s.active?.expires ?? null,
          headReadyAt: front?.headReadyAt ?? null,
          priorityUntil: front?.priorityUntil ?? null,
        }
      },
      undefined,
      false,
      heldLease
    )
  }
  needsHuman(source, reason, generation) {
    return this.change((s) => {
      const e = this.entry(s, source)
      if (['done', 'manual'].includes(e.status)) return { code: e.status === 'done' ? 0 : 3 }
      need(
        !generation || e.history.at(-1)?.generation === generation,
        'stale generation cannot change current owner'
      )
      if (!generation && ['awaitingCi', 'active'].includes(e.status))
        return { code: 5, reason: 'existing reservation requires generation-scoped follow' }
      need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')
      if (s.active?.sourceId === e.id || e.status === 'awaitingCi') {
        if (s.active?.sourceId === e.id) s.active = null
        s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
      }
      e.status = 'needs-human'
      e.reason = reason
      return { code: 6, reason }
    })
  }
  needsHumanGeneration(generation, reason, heldLease) {
    return this.change(
      (s) => {
        const e = s.entries.find((entry) => entry.history.at(-1)?.generation === generation)
        need(e, 'stale generation cannot change current owner')
        if (e.status === 'done') return { code: 0 }
        if (e.status === 'manual') return { code: 3 }
        need(!e.mergeIntent && !e.stopAutomatic, 'unknown merge outcome; readback only')
        if (e.status === 'needs-human') return { code: 6, reason: e.reason }
        if (s.active?.sourceId === e.id) {
          need(s.active.generation === generation, 'stale generation cannot release current owner')
          s.active = null
        }
        if (['awaitingCi', 'active'].includes(e.status))
          s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
        e.status = 'needs-human'
        e.reason = reason
        return { code: 6, reason }
      },
      undefined,
      false,
      heldLease
    )
  }
  reserve(
    source,
    main,
    attemptPath,
    machineDigest,
    reviewStatus = 'PASS',
    requestId = randomUUID(),
    candidateHead
  ) {
    return this.change(
      (s) => {
        need(
          SHA.test(main) &&
            typeof attemptPath === 'string' &&
            (candidateHead === undefined || SHA.test(candidateHead)) &&
            ['PASS', 'MANUAL'].includes(reviewStatus),
          'invalid reservation inputs'
        )
        const e = this.entry(s, source),
          front = this.front(s)
        const previous = e.history.find((h) => h.requestId === requestId)
        if (previous) {
          need(
            previous.main === main &&
              previous.attemptPath === attemptPath &&
              previous.machineDigest === machineDigest &&
              previous.candidateHead === candidateHead &&
              previous.reviewStatus === reviewStatus,
            'reservation request identity changed'
          )
          const lane = this.reservationFrom(s, previous.generation)
          return lane ? { code: 0, lane, resumed: true } : { code: 6, reason: 'reservation ended' }
        }
        if (['needs-human', 'manual', 'done'].includes(e.status) || e.attempts >= MAX_ATTEMPTS)
          return { code: 6, reason: 'automatic lane requires human review' }
        if (['awaitingCi', 'active'].includes(e.status))
          return { code: 5, reason: 'existing reservation requires generation-scoped follow' }
        if (
          s.active ||
          s.entries.some((other) => other.status === 'awaitingCi') ||
          this.now() < s.cooldownUntil ||
          (front && front.id !== e.id) ||
          this.now() < e.nextEligibleAt
        )
          return { code: 5, reason: 'reservation unavailable' }
        const reservedAt = this.now()
        const started = reviewStatus === 'MANUAL' ? reservedAt : null
        const a = {
          generation: randomUUID(),
          reviewStatus,
          sourceId: e.id,
          main,
          started,
          expires: started === null ? null : started + LANE_MS,
          reservedAt,
          ciDeadline: reservedAt + CI_MS,
          mergeStartedAt: started,
          mergeExpires: started === null ? null : started + LANE_MS,
          requestId,
          attemptPath,
          ...(candidateHead ? { candidateHead } : {}),
          pr: null,
          head: null,
        }
        e.history.push({
          generation: a.generation,
          reviewStatus,
          main,
          started: a.started,
          expires: a.expires,
          reservedAt,
          ciDeadline: a.ciDeadline,
          mergeStartedAt: a.mergeStartedAt,
          mergeExpires: a.mergeExpires,
          requestId,
          attemptPath,
          ...(candidateHead ? { candidateHead } : {}),
          ...(machineDigest ? { machineDigest } : {}),
        })
        e.attempts++
        e.status = reviewStatus === 'MANUAL' ? 'active' : 'awaitingCi'
        if (e.status === 'active') s.active = a
        return { code: 0, lane: a }
      },
      () => need(this.verifyMain(main), 'main drift before reservation'),
      true
    )
  }
  bind(generation, replacement) {
    return this.change((s) => {
      const reservation = this.reservationFrom(s, generation)
      need(reservation, 'reservation changed/expired before binding')
      need(
        Number.isSafeInteger(replacement.pr) &&
          SHA.test(replacement.head) &&
          DIGEST.test(replacement.bodyDigest) &&
          DIGEST.test(replacement.machineDigest),
        'invalid replacement binding'
      )
      const e = s.entries.find((e) => e.id === reservation.sourceId)
      const h = e.history.at(-1)
      need(
        !h.candidateHead || h.candidateHead === replacement.head,
        'replacement differs from prepared head'
      )
      need(
        !h.machineDigest || h.machineDigest === replacement.machineDigest,
        'mechanical binding changed'
      )
      const bound = { ...replacement, reviewStatus: reservation.reviewStatus }
      if (h.replacement)
        need(semanticState(h.replacement) === semanticState(bound), 'replacement binding changed')
      else h.replacement = bound
      if (s.active?.generation === generation)
        Object.assign(s.active, { pr: replacement.pr, head: replacement.head })
      return { lane: this.reservationFrom(s, generation) }
    })
  }
  reservationFrom(s, generation) {
    const e = s.entries.find((entry) => entry.history.at(-1)?.generation === generation)
    if (!e || e.stopAutomatic || e.mergeIntent) return null
    const h = e.history.at(-1)
    if (
      e.status === 'active' &&
      s.active?.generation === generation &&
      this.now() < s.active.expires
    )
      return s.active
    if (e.status !== 'awaitingCi' || this.now() >= h.ciDeadline) return null
    return {
      ...h,
      sourceId: e.id,
      pr: h.replacement?.pr ?? null,
      head: h.replacement?.head ?? null,
    }
  }
  assertReservation(generation) {
    const r = this.inspect(),
      a = r.enabled ? this.reservationFrom(r.state, generation) : null
    need(a?.generation === generation, 'reservation unavailable before mutation')
    return a
  }
  activate(generation, expected, heldLease) {
    need(heldLease?.armed === true, 'activation requires existing armed safety lease')
    return this.change(
      (s) => {
        const r = this.reservationFrom(s, generation)
        need(
          r &&
            (!expected.generation || expected.generation === generation) &&
            r.pr === Number(expected.pr) &&
            r.head === expected.head &&
            r.main === expected.main,
          'activation identity/main changed'
        )
        const e = s.entries.find((entry) => entry.id === r.sourceId)
        const h = e.history.at(-1)
        need(
          h.replacement && (!h.machineDigest || h.machineDigest === h.replacement.machineDigest),
          'activation requires confirmed mechanical binding'
        )
        if (s.active?.generation === generation) return { lane: s.active }
        need(
          e.status === 'awaitingCi' &&
            !s.active &&
            this.now() >= s.cooldownUntil &&
            this.now() < h.ciDeadline,
          'activation unavailable'
        )
        const started = this.now()
        h.started = h.mergeStartedAt = started
        h.expires = h.mergeExpires = started + LANE_MS
        e.status = 'active'
        s.active = {
          ...r,
          started,
          expires: h.expires,
          mergeStartedAt: started,
          mergeExpires: h.expires,
        }
        return { lane: s.active }
      },
      () => need(this.verifyMain(expected.main), 'main drift before activation'),
      true,
      heldLease
    )
  }
  beginMerge(generation, heldLease) {
    return this.change(
      (s) => {
        const e = s.entries.find((e) => e.history.at(-1)?.generation === generation)
        const ordinaryManual =
          e?.status === 'manual' && e.history.at(-1).reviewStatus === 'MANUAL' && !s.active
        need(
          e &&
            !e.mergeIntent &&
            ((s.active?.generation === generation && this.now() < s.active.expires) ||
              ordinaryManual),
          'merge intent already exists or lane inactive; readback only'
        )
        e.mergeIntent = true
        return {}
      },
      undefined,
      false,
      heldLease
    )
  }
  stop(generation, reason, heldLease) {
    return this.change(
      (s) => {
        const e = s.entries.find((e) => e.history.at(-1)?.generation === generation)
        need(e, 'unknown or stale stopped generation')
        if (e.status === 'done') return { code: 0 }
        need(
          !s.active || s.active.sourceId !== e.id || s.active.generation === generation,
          'stale generation cannot stop current owner'
        )
        e.stopAutomatic = true
        e.reason = reason
        return { code: 6 }
      },
      undefined,
      false,
      heldLease
    )
  }
  complete(generation, heldLease) {
    return this.change(
      (s) => {
        const e = s.entries.find((e) => e.history.some((h) => h.generation === generation))
        need(e, 'unknown completed generation')
        need(e.history.at(-1)?.generation === generation, 'cannot complete a newer generation')
        if (e.status === 'done') return { code: 0 }
        need(
          Number.isSafeInteger(e.history.at(-1).started),
          'cannot complete an unactivated reservation'
        )
        need(
          !s.active || s.active.sourceId !== e.id || s.active.generation === generation,
          'cannot release a newer generation'
        )
        e.status = 'done'
        e.mergeIntent = false
        e.stopAutomatic = false
        if (s.active?.generation === generation) s.active = null
        s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
        return { code: 0 }
      },
      undefined,
      false,
      heldLease
    )
  }
  claimNext() {
    const seen = this.inspect()
    if (seen.enabled && seen.state.schema === 'global-path-lane/v1') {
      const message =
        '[global-path-lane] v1 compatibility: no lane claims; ordinary queue continues; explicit reviewed migration required'
      // The frozen runner deletes successful stderr. This diagnostic is not lane state
      // or admission authority; one atomic receipt per state digest survives that cleanup.
      const compatibilityReceipt = join(this.dir, 'compatibility', seen.digest + '.json')
      try {
        if (!existsSync(compatibilityReceipt))
          saveState(compatibilityReceipt, {
            schema: 'global-path-lane-compatibility/v1',
            stateDigest: seen.digest,
            message,
          })
      } catch (error) {
        // Diagnostic I/O must not disable the ordinary queue.
        console.error(
          `[global-path-lane] compatibility receipt unavailable: ${error.code || error.message}`
        )
      }
      console.error(message)
      return { enabled: true, digest: seen.digest, compatibilityReceipt }
    }
    return this.change((s) => {
      if (s.active || this.now() < s.cooldownUntil) return {}
      const e = this.front(s)
      // Pending generations are excluded from preparation FIFO. Resume them by generation,
      // never convert an existing CI wait into a fresh driver claim.
      if (
        !e ||
        e.claim ||
        ['claimed', 'awaitingCi'].includes(e.status) ||
        this.now() < e.nextEligibleAt
      )
        return {}
      e.claim = { token: randomUUID(), sequence: e.yieldSequence }
      e.status = 'claimed'
      return { pr: e.pr, token: e.claim.token }
    })
  }
  finishClaim(token, success) {
    const seen = this.inspect()
    if (seen.enabled && seen.state.schema === 'global-path-lane/v1') {
      const entry = seen.state.entries.find((e) => e.claim?.token === token)
      need(entry, 'claim is absent or already consumed')
      console.error(
        '[global-path-lane] v1 compatibility: finish-claim is readback only; claim retained for explicit acknowledgement or migration'
      )
      return { enabled: true, status: entry.status, digest: seen.digest, readOnly: true }
    }
    return this.change((s) => {
      const e = s.entries.find((e) => e.claim?.token === token)
      need(e, 'claim is absent or already consumed')
      if (s.active?.sourceId === e.id || e.status === 'awaitingCi') {
        e.claim = null
        return { status: e.status }
      }
      if (
        !['done', 'manual', 'needs-human'].includes(e.status) &&
        e.yieldSequence <= e.claim.sequence
      ) {
        e.status = success ? 'done' : 'needs-human'
        e.reason = success ? 'completed' : 'priority driver stopped before a fresh yield'
      }
      e.claim = null
      return { status: e.status }
    })
  }
  ack(pr, head, digest, { legacyOnly = false } = {}) {
    need(existsSync(this.path), 'ack requires initialized lane state')
    this.canonicalSafety()
    // Compare BEFORE advance/persist; an ack can never recreate a clock/budget.
    const lease = legacyOnly ? this.metadataSafety() : this.safety()
    let release
    try {
      release = this.lock(this.path + '.lock')
      const s = this.load()
      need(!legacyOnly || s.schema === 'global-path-lane/v1', 'legacy acknowledgement requires v1')
      need(
        s && DIGEST.test(digest) && laneHash(readFileSync(this.path)) === digest,
        'lane acknowledgement is stale or mismatched'
      )
      const e = s.entries.find(
        (e) =>
          (e.pr === pr && e.head === head) ||
          (!legacyOnly &&
            e.history.at(-1)?.replacement?.pr === pr &&
            e.history.at(-1)?.replacement?.head === head)
      )
      // Only an explicit digest-pinned acknowledgement may retire an unpublished v1
      // attempt before its old status lapses. Keep every history/counter; never replay it.
      const legacyPending = legacyAckPending(s, e)
      need(
        e && (e.status === 'needs-human' || legacyPending),
        'ack requires NEEDS_HUMAN or a proven unpublished v1 entry'
      )
      if (s.active?.sourceId === e.id)
        need(
          s.schema === 'global-path-lane/v1' &&
            legacyPending &&
            s.active.pr === null &&
            this.now() >= s.active.expires,
          'own active acknowledgement requires an expired unbound v1 window'
        )
      else
        need(
          !s.active || (s.schema === 'global-path-lane/v1' && this.now() >= s.active.expires),
          'another active lane must expire before legacy acknowledgement'
        )
      need(
        !e.stopAutomatic && !e.mergeIntent,
        'terminal/unknown merge outcome cannot be acknowledged away'
      )
      for (const h of e.history)
        if (!h.replacement) {
          need(
            existsSync(h.attemptPath),
            'unresolved attempt requires canonical readback before acknowledgement'
          )
          const attempt = parseStrictJson(readFileSync(h.attemptPath, 'utf8'))
          need(
            Array.isArray(attempt.intents) &&
              !attempt.intents.some((i) => ['push-intent', 'create-intent'].includes(i.phase)),
            'unresolved mutation intent cannot be acknowledged away'
          )
        }
      e.status = 'manual'
      e.manualAck = true
      e.claim = null
      if (legacyPending && s.active?.sourceId === e.id) {
        s.cooldownUntil = Math.max(s.cooldownUntil, s.active.expires + COOLDOWN_MS)
        s.active = null
      }
      return { digest: this.persist(s), sourceId: e.id }
    } finally {
      release?.()
      lease.release()
    }
  }
}

/** Stable identity for the already projected required-check policy. */
export function lanePolicyDigest(value) {
  return createHash('sha256')
    .update(JSON.stringify([...value].sort((a, b) => a.context.localeCompare(b.context))))
    .digest('hex')
}

/** The observer emits evidence, never an admission/activation token. */
export function printLaneCiObservation(status, input, store) {
  let lane = null
  if (!input.skipLane && input.repository === LANE_REPO) {
    try {
      lane = (store ?? new LaneStore()).candidate(Number(input.pr), input.head)
    } catch (error) {
      status = 'unverified'
      input.reason = error.message
    }
  }
  const source = lane?.source ?? null
  console.log(
    JSON.stringify({
      schema: 'merge-pr-ci-observation/v1',
      admission: false,
      status,
      repo: input.repository,
      sourcePr: source?.pr ?? null,
      sourceHead: source?.head ?? null,
      sourceBodyDigest: source?.bodyDigest ?? null,
      candidatePr: Number(input.pr),
      candidateHead: input.head,
      candidateBodyDigest: lane?.replacement?.bodyDigest ?? null,
      reservedMain: lane?.reservation?.main ?? lane?.lane?.main ?? input.baseHead,
      generation: lane?.generation ?? null,
      mechanicalDigest:
        lane?.reservation?.machineDigest ?? lane?.replacement?.machineDigest ?? null,
      policyDigest: lanePolicyDigest(input.required),
      observedAt: new Date().toISOString(),
      requiredContexts: input.required,
      checkRunMetadata: input.verdict
        ? { runs: input.verdict.runs, statuses: input.verdict.statuses }
        : null,
      unsettled: input.unsettled ?? [],
      reason: input.reason ?? null,
    })
  )
}

/** Called WITH the existing safety lease. Guard never spans Git/network/child work. */
export function admitLane(
  input,
  store = new LaneStore(),
  git = (args) => {
    const r = spawnSync('git', args, { encoding: 'utf8', timeout: 5000 })
    if (r.status === 128 && args[0] === 'merge-base') {
      const run = (a) => spawnSync('git', a, { encoding: 'utf8', timeout: 5000 })
      const shallow = run(['rev-parse', '--is-shallow-repository'])
      // Do not infer absence from cat-file -e's generic error. Batch-check prints explicit missing.
      const absent = spawnSync('git', ['cat-file', '--batch-check'], {
        encoding: 'utf8',
        timeout: 5000,
        input: `${args[2]}^{commit}\n`,
      })
      // Only graph integrity matters here; object listings can exceed spawnSync's buffer.
      const graph = spawnSync(
        'git',
        ['rev-list', '--objects', '--missing=error', input.main, input.head],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'ignore', 'pipe'] }
      )
      if (
        shallow.status === 0 &&
        shallow.stdout.trim() === 'false' &&
        absent.status === 0 &&
        absent.stdout.trim() === `${args[2]}^{commit} missing` &&
        graph.status === 0
      )
        return false
    }
    if (![0, 1].includes(r.status)) throw new LaneRefusal('lane ancestry unreadable')
    return r.status === 0
  }
) {
  const seen = store.inspect()
  if (!seen.enabled) {
    if (input.generation) throw new LaneRefusal('requested lane generation is unavailable', 5)
    return { assertLive() {}, remainingMs: () => Infinity }
  }
  store.canonicalSafety()
  const s = seen.state,
    now = store.now(),
    active = s.active
  if (
    s.schema === 'global-path-lane/v1' &&
    (input.generation ||
      s.entries.some(
        (e) =>
          (e.pr === Number(input.pr) && e.head === input.head) ||
          e.history.some((h) => h.replacement?.pr === Number(input.pr))
      ))
  )
    throw new LaneRefusal(
      'v1 global source/candidate requires explicit reviewed migration; readback only',
      5
    )
  if (s.schema !== 'global-path-lane/v1' && unconfirmedHead(s, input.head))
    throw new LaneRefusal('unconfirmed replacement publication; readback only', 5)
  const registered = s.entries
    .map((e) => ({
      e,
      h: e.history.findLast((h) => h.replacement?.pr === Number(input.pr)),
    }))
    .find((x) => x.h)
  if (registered && registered.h.replacement.head !== input.head)
    throw new LaneRefusal('registered replacement head changed; readback only', 5)
  if (registered?.e.stopAutomatic || registered?.e.mergeIntent)
    throw new LaneRefusal('terminal/unknown merge outcome; readback only, never resend')
  const latestManual =
    registered &&
    registered.e.history.at(-1)?.generation === registered.h.generation &&
    registered.h.reviewStatus === 'MANUAL'
  const pending =
    registered &&
    registered.e.status === 'awaitingCi' &&
    registered.e.history.at(-1)?.generation === registered.h.generation &&
    store.reservationFrom(s, registered.h.generation)
  if (pending && (pending.main !== input.main || input.preflight !== true))
    throw new LaneRefusal('awaitingCi requires exact-main activation admission', 5)
  const own =
    active?.pr === Number(input.pr) &&
    active?.head === input.head &&
    !(latestManual && now >= active.expires)
  if (input.generation && (registered?.h.generation !== input.generation || (!own && !pending)))
    throw new LaneRefusal('requested lane generation changed; readback only', 5)
  if (active && now < active.expires) {
    if (!own)
      throw new LaneRefusal(
        `global lane held by ${active.pr || active.sourceId} until ${active.expires}`,
        4
      )
    if (active.main !== input.main || active.expires - now < 45_000)
      throw new LaneRefusal('owner main drifted or lane deadline reached', 5)
  } else if (own)
    throw new LaneRefusal('old lane owner expired; yield, never renew from merge-pr', 5)
  for (const e of s.entries) {
    const known = e.history.findLast(
      (h) => h.replacement?.pr === Number(input.pr) && h.replacement?.head === input.head
    )
    if (
      known &&
      !(
        (e.manualAck || known.reviewStatus === 'MANUAL') &&
        e.history.at(-1)?.generation === known.generation
      ) &&
      !own &&
      !pending
    )
      throw new LaneRefusal(`inactive lane candidate; manual receipt required: ${store.path}`)
    if (
      e.status === 'done' ||
      (e.pr === Number(input.pr) && e.head === input.head) ||
      (own && active.sourceId === e.id) ||
      (pending && pending.sourceId === e.id)
    )
      continue
    const manualCandidate =
      known &&
      (e.manualAck || known.reviewStatus === 'MANUAL') &&
      e.history.at(-1)?.generation === known.generation
    const heldHeads = new Set([
      e.head,
      ...e.history.flatMap((h) => [h.candidateHead, h.replacement?.head]).filter(Boolean),
    ])
    for (const heldHead of heldHeads) {
      // The explicit latest MANUAL/ack path retains its existing ordinary admission.
      if (heldHead !== e.head && manualCandidate) continue
      if (
        !git(['merge-base', '--is-ancestor', heldHead, input.main]) &&
        git(['merge-base', '--is-ancestor', heldHead, input.head])
      )
        throw new LaneRefusal(
          `candidate contains held source #${e.pr} ${heldHead}; receipt ${store.path}; restack onto main`,
          heldHead === e.head ? 1 : 5
        )
    }
  }
  let activated = own ? active : null
  return {
    source: own
      ? s.entries.find((e) => e.id === active.sourceId)
      : pending
        ? registered.e
        : latestManual
          ? registered.e
          : null,
    generation: own
      ? active.generation
      : pending
        ? pending.generation
        : latestManual
          ? registered.h.generation
          : null,
    awaitingCi: !!pending,
    replacement: registered?.h.replacement,
    rejectKnown(reason, heldLease) {
      const generation = own ? active.generation : pending?.generation
      if (generation && registered.h.reviewStatus === 'PASS')
        return store.needsHumanGeneration(generation, reason, heldLease)
      return null
    },
    yieldKnown(reason, heldLease) {
      const generation = own ? active.generation : pending?.generation
      if (generation && registered.h.reviewStatus === 'PASS')
        return store.yield(registered.e, reason, generation, heldLease)
      return null
    },
    activate(heldLease) {
      if (pending) activated = store.activate(pending.generation, input, heldLease).lane
    },
    remainingMs: () => (activated ? activated.expires - store.now() : Infinity),
    assertLive() {
      if (pending && !activated) throw new LaneRefusal('awaitingCi candidate is not activated', 5)
      if (activated && (store.now() < now || activated.expires - store.now() < 45_000))
        throw new LaneRefusal('lane deadline reached before merge submission', 5)
    },
  }
}

/** Batch cannot hide a registered replacement behind a new integration PR/head. */
export function assertOrdinaryLaneMembers(members, store = new LaneStore(), main) {
  const seen = store.inspect()
  if (!seen.enabled) return
  for (const member of members) {
    if (
      (seen.state.schema !== 'global-path-lane/v1' && unconfirmedHead(seen.state, member.head)) ||
      store.candidate(member.pr, member.head)
    )
      throw new LaneRefusal(
        `registered replacement member #${member.pr} requires the merge-pr protocol`,
        5
      )
    if (!SHA.test(main)) throw new LaneRefusal('batch member main identity unavailable', 5)
    admitLane({ pr: member.pr, head: member.head, main }, store).assertLive()
  }
}

// Before bind, the PR number is unknown but its prepared exact head is already durable.
// Old incomplete reservations without that identity require readback before ordinary admission.
function unconfirmedHead(state, head) {
  return state.entries.some((entry) => {
    const h = entry.history.at(-1)
    return (
      !entry.manualAck &&
      h?.reviewStatus === 'PASS' &&
      !h.replacement &&
      (h.candidateHead === undefined
        ? h.reservedAt !== undefined || !unpublishedLegacy(entry, h)
        : h.candidateHead === head)
    )
  })
}

// A legacy journal can positively prove that a terminal, unclaimed attempt never published.
// Missing/malformed journals, foreign identity and unknown intent remain quarantined.
function unpublishedLegacy(entry, history) {
  if (
    history.reservedAt !== undefined ||
    !['needs-human', 'done'].includes(entry.status) ||
    entry.claim !== null ||
    entry.mergeIntent ||
    entry.stopAutomatic
  )
    return false
  return unpublishedLegacyJournal(entry, history)
}

/** Read-only eligibility shared by queue selection and digest-locked acknowledgement. */
export function legacyAckPending(s, e) {
  return (
    s.schema === 'global-path-lane/v1' &&
    e &&
    ['waiting', 'claimed', 'active'].includes(e.status) &&
    !e.history.at(-1)?.replacement &&
    e.history.every(
      (h) =>
        h.reservedAt === undefined &&
        h.reviewStatus === 'PASS' &&
        (h.replacement || unpublishedLegacyJournal(e, h))
    )
  )
}

function migrationBlockers(state) {
  return state.entries.filter(
    (entry) =>
      !entry.manualAck &&
      entry.history.some(
        (history) =>
          history.reviewStatus === 'PASS' &&
          !history.replacement &&
          !unpublishedLegacy(entry, history)
      )
  )
}

// This identity-pinned journal is also the evidence for the explicit v1-only ack exit.
function unpublishedLegacyJournal(entry, history) {
  try {
    const attempt = parseStrictJson(readFileSync(history.attemptPath, 'utf8'))
    return (
      attempt.schema === 'p1-reverification/v1' &&
      attempt.input?.pr === entry.pr &&
      attempt.input.head === entry.head &&
      attempt.input.bodyDigest === entry.bodyDigest &&
      attempt.input.main === history.main &&
      Array.isArray(attempt.intents) &&
      attempt.intents.every((intent) =>
        ['fetch-intent', 'worktree-intent', 'rebase-intent', 'abort-intent'].includes(intent?.phase)
      )
    )
  } catch {
    return false
  }
}
