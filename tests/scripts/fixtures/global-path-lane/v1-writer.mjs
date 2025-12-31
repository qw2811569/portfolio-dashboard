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
    s?.schema === 'global-path-lane/v1' && s.repo === LANE_REPO,
    'invalid lane schema/repository'
  )
  need(
    integer(s.seq) && integer(s.updatedAt) && integer(s.cooldownUntil) && Array.isArray(s.entries),
    'invalid lane counters'
  )
  const ids = new Set(),
    orders = new Set()
  for (const e of s.entries) {
    identity(e)
    need(
      e.id === `${e.pr}:${e.head}` && !ids.has(e.id) && integer(e.order) && !orders.has(e.order),
      'duplicate lane source/order'
    )
    ids.add(e.id)
    orders.add(e.order)
    need(
      ['waiting', 'claimed', 'active', 'needs-human', 'done', 'manual'].includes(e.status) &&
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
      need(
        typeof h.generation === 'string' &&
          ['PASS', 'MANUAL'].includes(h.reviewStatus) &&
          SHA.test(h.main) &&
          typeof h.attemptPath === 'string' &&
          integer(h.started) &&
          h.expires === h.started + LANE_MS,
        'invalid lane history'
      )
      if (h.replacement)
        need(
          Number.isSafeInteger(h.replacement.pr) &&
            h.replacement.pr > 0 &&
            SHA.test(h.replacement.head) &&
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
        a.expires === a.started + LANE_MS,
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
    else saveState(archive, s)
    // Archive and pointer precede publication: interrupted publication fails closed.
    saveState(join(this.dir, 'tip.json'), { digest })
    saveState(this.path, s)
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
        schema: 'global-path-lane/v1',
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
      e.claim = null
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
      const history = e.history.findLast(
        (h) => h.replacement?.pr === pr && h.replacement?.head === head
      )
      if (!history) continue
      const active =
        seen.state.active?.generation === history.generation &&
        this.now() < seen.state.active.expires
      const latest = e.history.at(-1)?.generation === history.generation
      return {
        source: { pr: e.pr, head: e.head, bodyDigest: e.bodyDigest },
        replacement: history.replacement,
        lane: active ? seen.state.active : null,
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
      if (e?.status === 'needs-human' || e?.attempts >= MAX_ATTEMPTS)
        return { code: 6, reason: e.reason || 'two lane attempts exhausted' }
      const front = this.front(s)
      if (s.active?.sourceId === e?.id) return { code: 0, entry: e, resume: true }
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
  yield(source, reason) {
    return this.change((s) => {
      const e = this.entry(s, source)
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
      if (s.active?.sourceId === e.id) {
        s.cooldownUntil = Math.max(s.cooldownUntil, this.now() + COOLDOWN_MS)
        s.active = null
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
    })
  }
  needsHuman(source, reason) {
    return this.change((s) => {
      const e = this.entry(s, source)
      if (s.active?.sourceId === e.id) {
        s.active = null
        s.cooldownUntil = this.now() + COOLDOWN_MS
      }
      e.status = 'needs-human'
      e.reason = reason
      return { code: 6, reason }
    })
  }
  reserve(source, main, attemptPath, machineDigest, reviewStatus = 'PASS') {
    return this.change(
      (s) => {
        need(
          SHA.test(main) &&
            typeof attemptPath === 'string' &&
            ['PASS', 'MANUAL'].includes(reviewStatus),
          'invalid reservation inputs'
        )
        const e = this.entry(s, source),
          front = this.front(s)
        if (e.status === 'needs-human' || e.status === 'manual' || e.attempts >= MAX_ATTEMPTS)
          return { code: 6, reason: 'automatic lane requires human review' }
        if (
          s.active ||
          this.now() < s.cooldownUntil ||
          (front && front.id !== e.id) ||
          this.now() < e.nextEligibleAt
        )
          return { code: 5, reason: 'reservation unavailable' }
        const started = this.now()
        const a = {
          generation: randomUUID(),
          reviewStatus,
          sourceId: e.id,
          main,
          started,
          expires: started + LANE_MS,
          attemptPath,
          pr: null,
          head: null,
        }
        e.history.push({
          generation: a.generation,
          reviewStatus,
          main,
          started: a.started,
          expires: a.expires,
          attemptPath,
          ...(machineDigest ? { machineDigest } : {}),
        })
        e.attempts++
        e.status = 'active'
        s.active = a
        return { code: 0, lane: a }
      },
      () => need(this.verifyMain(main), 'main drift before reservation'),
      true
    )
  }
  bind(generation, replacement) {
    return this.change((s) => {
      need(
        s.active?.generation === generation && this.now() < s.active.expires,
        'reservation changed/expired before binding'
      )
      need(
        Number.isSafeInteger(replacement.pr) &&
          SHA.test(replacement.head) &&
          DIGEST.test(replacement.bodyDigest) &&
          DIGEST.test(replacement.machineDigest),
        'invalid replacement binding'
      )
      const e = s.entries.find((e) => e.id === s.active.sourceId)
      e.history.at(-1).replacement = { ...replacement, reviewStatus: s.active.reviewStatus }
      s.active.pr = replacement.pr
      s.active.head = replacement.head
      return { lane: s.active }
    })
  }
  assertReservation(generation) {
    const r = this.inspect(),
      a = r.state?.active
    need(
      a?.generation === generation && this.now() < a.expires,
      'reservation unavailable before mutation'
    )
    return a
  }
  beginMerge(generation, heldLease) {
    return this.change(
      (s) => {
        const e = s.entries.find((e) => e.history.at(-1)?.generation === generation)
        need(e && !e.mergeIntent, 'merge intent already exists; readback only')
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
        const e = s.entries.find((e) => e.history.some((h) => h.generation === generation))
        need(e, 'unknown stopped generation')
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
        if (e.status === 'done') return { code: 0 }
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
    return this.change((s) => {
      if (s.active || this.now() < s.cooldownUntil) return {}
      const e = this.front(s)
      if (!e || e.claim || e.status === 'claimed' || this.now() < e.nextEligibleAt) return {}
      e.claim = { token: randomUUID(), sequence: e.yieldSequence }
      e.status = 'claimed'
      return { pr: e.pr, token: e.claim.token }
    })
  }
  finishClaim(token, success) {
    return this.change((s) => {
      const e = s.entries.find((e) => e.claim?.token === token)
      need(e, 'claim is absent or already consumed')
      if (s.active?.sourceId === e.id) {
        e.claim = null
        return { status: 'active' }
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
  ack(pr, head, digest) {
    this.canonicalSafety()
    // Compare BEFORE advance/persist; an ack can never recreate a clock/budget.
    const lease = this.safety()
    let release
    try {
      release = this.lock(this.path + '.lock')
      const s = this.load()
      need(
        s && DIGEST.test(digest) && laneHash(readFileSync(this.path)) === digest,
        'lane acknowledgement is stale or mismatched'
      )
      const e = s.entries.find(
        (e) =>
          (e.pr === pr && e.head === head) ||
          (e.history.at(-1)?.replacement?.pr === pr && e.history.at(-1)?.replacement?.head === head)
      )
      need(
        e && e.status === 'needs-human' && !s.active,
        'ack requires source/latest candidate NEEDS_HUMAN and no active lane'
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
      return { digest: this.persist(s), sourceId: e.id }
    } finally {
      release?.()
      lease.release()
    }
  }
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
      const graph = run(['rev-list', '--objects', '--missing=error', input.main, input.head])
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
  if (!seen.enabled) return { assertLive() {}, remainingMs: () => Infinity }
  store.canonicalSafety()
  const s = seen.state,
    now = store.now(),
    active = s.active
  const registered = s.entries
    .map((e) => ({
      e,
      h: e.history.findLast(
        (h) => h.replacement?.pr === Number(input.pr) && h.replacement?.head === input.head
      ),
    }))
    .find((x) => x.h)
  if (registered?.e.stopAutomatic || registered?.e.mergeIntent)
    throw new LaneRefusal('terminal/unknown merge outcome; readback only, never resend')
  const latestManual =
    registered &&
    registered.e.history.at(-1)?.generation === registered.h.generation &&
    registered.h.reviewStatus === 'MANUAL'
  const own =
    active?.pr === Number(input.pr) &&
    active?.head === input.head &&
    !(latestManual && now >= active.expires)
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
      !own
    )
      throw new LaneRefusal(`inactive lane candidate; manual receipt required: ${store.path}`)
    if (
      e.status === 'done' ||
      (e.pr === Number(input.pr) && e.head === input.head) ||
      (own && active.sourceId === e.id)
    )
      continue
    if (
      !git(['merge-base', '--is-ancestor', e.head, input.main]) &&
      git(['merge-base', '--is-ancestor', e.head, input.head])
    )
      throw new LaneRefusal(
        `candidate contains held source #${e.pr} ${e.head}; receipt ${store.path}; restack onto main`
      )
  }
  return {
    source: own
      ? s.entries.find((e) => e.id === active.sourceId)
      : latestManual
        ? registered.e
        : null,
    generation: own ? active.generation : latestManual ? registered.h.generation : null,
    remainingMs: () => (own ? active.expires - store.now() : Infinity),
    assertLive() {
      if (own && (store.now() < now || active.expires - store.now() < 45_000))
        throw new LaneRefusal('lane deadline reached before merge submission', 5)
    },
  }
}
