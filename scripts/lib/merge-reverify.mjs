// @ts-check
/** Fresh-branch revalidation only. The caller owns the optimistic-overlap decision.
 * Re-entry is read-only, including an absent result after an uncertain mutation.
 * Never rewrites/closes the source PR, refreshes baselines, or grants merge approval.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { parseStrictJson } from './strict-json-projection.mjs'
import { createPr } from '../pr-create.mjs'
import { parseAuthorizedScope } from '../check-pr-scope.mjs'
import { checkMainHealth } from '../check-main-health.mjs'
import { LaneStore, laneHash, defaultLanePath } from './global-path-lane.mjs'
import { assertHookHistory, reviewMechanicalReplacement } from './merge-equivalence.mjs'
import { assessOptimisticHistory } from './optimistic-merge-policy.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = 'qw2811569/portfolio-dashboard'
const SHA = /^[0-9a-f]{40}$/
const DIGEST = /^[0-9a-f]{64}$/
const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const FIELDS =
  'number,state,title,body,headRefName,headRefOid,baseRefName,headRepository,headRepositoryOwner,isCrossRepository,url'
const hash = (s) => createHash('sha256').update(s).digest('hex')

function run(bin, args, cwd, options = {}) {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  })
  const out = r.stdout || ''
  const err = r.stderr || r.error?.message || ''
  return {
    status: r.status ?? 1,
    out: options.raw ? out : out.trim(),
    err: options.raw ? err : err.trim(),
  }
}

// Atomic replacement plus file AND parent-directory fsync: intent survives a crash.
function durable(path, value) {
  const next = `${path}.next`
  const fd = openSync(next, 'w', 0o600)
  try {
    writeFileSync(fd, value)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(next, path)
  syncDirectory(dirname(path))
}

function syncDirectory(path) {
  const dir = openSync(path, 'r')
  try {
    fsyncSync(dir)
  } finally {
    closeSync(dir)
  }
}

/**
 * @param {{repo:string, pr:number, head:string, main:string, bodyDigest:string,
 *   branch:string, worktree:string, base?:string, root?:string}} input
 * @param {object} ports Trusted test/queue adapters, never supplied by PR content.
 * run: spawnSync-compatible result {status,out,err}; mainHealth({sha,repoRoot});
 * verifyRange(cwd,{oldBase,oldHead,newBase,newHead},run), same contract as queue.
 */
export async function prepareReverification(input, ports = {}) {
  const runner = ports.run || run
  let state
  let statePath
  let ownsAttempt = false
  let sharedPaths = false
  const laneStore = ports.laneStore || new LaneStore()
  const laneSource = { pr: input.pr, head: input.head, bodyDigest: input.bodyDigest }
  const started = Date.now()
  const remainingMs = () =>
    Math.min(
      60 * 60_000 - (Date.now() - started),
      input.deadline === undefined ? Infinity : input.deadline - Date.now()
    )
  const temporary = (reason) => ({
    ...result('yielded', reason),
    laneYield: laneStore.yield(laneSource, reason, state?.lane?.generation),
  })
  const must = (bin, args, cwd = input.worktree) => {
    const r = runner(bin, args, cwd, { timeout: Math.max(1, Math.min(120000, remainingMs())) })
    if (r.status !== 0) throw new Error(`${args[0]}: ${r.err || r.out}`)
    return r.out.trim()
  }
  const git = (args, cwd) => must('git', args, cwd)
  const remote = (branch) => {
    const text = git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`])
    if (!text) return ''
    const lines = text.split('\n')
    const [sha, ref] = lines[0].split(/\s+/)
    if (lines.length !== 1 || !SHA.test(sha) || ref !== `refs/heads/${branch}`)
      throw new Error('ambiguous remote ref')
    return sha
  }
  const save = () => durable(statePath, `${JSON.stringify(state, null, 2)}\n`)
  const intent = (phase, command) => {
    state.phase = phase
    state.intents.push({ phase, command })
    save()
  }
  const view = () =>
    JSON.parse(must(GH, ['pr', 'view', String(input.pr), '--repo', REPO, '--json', FIELDS]))
  const identity = (p, branch, head) => {
    if (
      p.state !== 'OPEN' ||
      p.baseRefName !== 'main' ||
      p.headRefName !== branch ||
      p.headRefOid !== head ||
      p.isCrossRepository !== false ||
      p.headRepositoryOwner?.login !== 'qw2811569' ||
      p.headRepository?.name !== 'portfolio-dashboard'
    )
      throw new Error('PR identity/head/state/base drift')
  }
  const source = () => {
    const p = view()
    identity(p, input.branch, input.head)
    if (p.number !== input.pr || hash(p.body) !== input.bodyDigest)
      throw new Error('original PR number/body/scope drift')
    if (remote('main') !== input.main) throw new Error('main drift')
    if (
      remote(input.branch) !== input.head ||
      git(['rev-parse', `refs/heads/${input.branch}`]) !== input.head ||
      git(['rev-parse', 'HEAD']) !== input.head ||
      git(['symbolic-ref', '--short', 'HEAD']) !== input.branch
    )
      throw new Error('original local/remote head drift')
    return p
  }
  const scope = (cwd, base, bodyFile) => {
    const r = runner(
      process.execPath,
      [join(ROOT, 'scripts/check-pr-scope.mjs'), '--base', base, '--body-file', bodyFile],
      cwd
    )
    state.scopeChecks.push({ cwd, base, ...r })
    save()
    if (r.status !== 0 || !/SUMMARY: PASS/.test(r.out)) throw new Error('scope gate refused')
  }
  const result = (status, reason = '') => ({
    ok: status === 'pending',
    status,
    reason,
    statePath,
    originalPr: input.pr,
    sourceHead: input.head,
    main: input.main,
    newHead: state?.newHead,
    branch: state?.branch,
    worktree: state?.worktree,
    replacementPr: state?.replacementPr,
    mechanicalReview: state?.mechanicalReview,
    mutationStarted: !!state?.intents.some((i) =>
      ['push-intent', 'create-intent'].includes(i.phase)
    ),
    lane: state?.lane,
    replacementBodyDigest: state?.body ? hash(state.body) : undefined,
    // These requirements are instructions to the queue, never inherited attestations.
    action: status === 'pending' ? 'WAIT_NEW_EXACT_HEAD_REVIEW_AND_CI' : 'STOP',
    reviewInherited: false,
    ciInherited: false,
  })
  const reconcile = () => {
    source()
    if (!state.newHead) return result('blocked', 'local preparation interrupted; inspect receipt')
    if (remote(state.branch) !== state.newHead)
      return result('unknown', 'push result absent or different; no mutation replay')
    if (!['create-intent', 'pending'].includes(state.phase))
      return result('unknown', 'push read back; no create replay on recovery')
    const prs = JSON.parse(
      must(GH, [
        'pr',
        'list',
        '--repo',
        REPO,
        '--head',
        state.branch,
        '--state',
        'all',
        '--limit',
        '100',
        '--json',
        FIELDS,
      ])
    )
    if (!Array.isArray(prs) || prs.length > 1) throw new Error('ambiguous replacement PR')
    if (!prs.length) return result('unknown', 'create not observed; never resend')
    const p = prs[0]
    identity(p, state.branch, state.newHead)
    if (
      !Number.isSafeInteger(p.number) ||
      p.number === input.pr ||
      p.body !== state.body ||
      p.title !== state.title ||
      p.url !== `https://github.com/${REPO}/pull/${p.number}`
    )
      throw new Error('replacement PR content/identity mismatch')
    state.replacementPr = { number: p.number, url: p.url, head: p.headRefOid }
    return result('pending')
  }

  try {
    if (
      input.repo !== REPO ||
      (input.base || 'main') !== 'main' ||
      !Number.isSafeInteger(input.pr) ||
      input.pr <= 0 ||
      !SHA.test(input.head) ||
      !SHA.test(input.main) ||
      !DIGEST.test(input.bodyDigest) ||
      (input.deadline !== undefined &&
        (!Number.isSafeInteger(input.deadline) || input.deadline <= Date.now())) ||
      resolve(input.root || ROOT) !== ROOT
    )
      throw new Error('only pinned P1/main at the fixed toolroot is supported')
    git(['check-ref-format', '--branch', input.branch])
    if (input.branch === 'main' || input.branch.startsWith('-'))
      throw new Error('invalid source branch')
    const common = ['rev-parse', '--path-format=absolute', '--git-common-dir']
    const commonDirectory = git(common, ROOT)
    if (commonDirectory !== git(common)) throw new Error('foreign git repository')
    const worktreeParent = dirname(commonDirectory) + '.worktrees'
    const origin = git(['remote', 'get-url', 'origin'])
    if (
      !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)qw2811569\/portfolio-dashboard(?:\.git)?$/.test(
        origin
      )
    )
      throw new Error('origin is not P1')
    if (input.globalLane) {
      const history = assessOptimisticHistory(input.head, input.main, (args) => {
        const r = runner('git', args, input.worktree, { raw: true })
        if (r.status !== 0) throw new Error('lane history unavailable')
        return r.out
      })
      if (history.mode !== 'optimistic' || history.global.length === 0)
        throw new Error('lane qualification requires global history; input flag is not authority')
      sharedPaths = history.overlap.length > 0
    }
    const key = hash(`${REPO}\n${input.pr}\n${input.head}\n${input.main}`).slice(0, 24)
    let stateDir = join(ROOT, '.tmp/merge-policy', `reverify-worker-${key}`)
    if (input.globalLane) {
      const seen = laneStore.inspect()
      if (!seen.enabled) throw new Error('lane not initialized')
      const entry = seen.state.entries.find((e) => e.id === `${input.pr}:${input.head}`)
      const history = entry?.history.at(-1)
      if (history?.reviewStatus === 'MANUAL' && history.main !== input.main) {
        laneStore.yield(
          laneSource,
          'MANUAL source main drift; human review required',
          history.generation
        )
        return result(
          'blocked',
          'MANUAL source never automatically restarts; inspect latest candidate'
        )
      }
      if (history && history.main !== input.main) {
        const available = laneStore.availability(laneSource)
        if (available.code === 6) return result('blocked', available.reason)
      }
      if (history?.attemptPath && history.main === input.main)
        stateDir = dirname(history.attemptPath)
      else
        stateDir = join(dirname(laneStore.path || defaultLanePath()), 'attempts', key, randomUUID())
    }
    statePath = join(stateDir, 'state.json')
    mkdirSync(dirname(stateDir), { recursive: true })
    try {
      mkdirSync(stateDir, { mode: 0o700 })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      // Existing attempts are read-only. Concurrent/crashed initialization cannot retry.
      state = structuredClone(parseStrictJson(readFileSync(statePath, 'utf8')))
      if (input.globalLane) {
        const history = laneStore
          .inspect()
          .state.entries.find((e) => e.id === `${input.pr}:${input.head}`)
          ?.history.filter((h) => h.main === input.main)
          .at(-1)
        if (
          history?.machineDigest &&
          history.machineDigest !== laneHash(JSON.stringify(state.mechanicalReview))
        )
          throw new Error('canonical mechanical receipt digest changed')
        if (
          state.input.pr !== input.pr ||
          state.input.head !== input.head ||
          state.input.main !== input.main
        )
          throw new Error('canonical attempt identity changed')
      }
      if (
        state.input.bodyDigest !== input.bodyDigest ||
        state.input.branch !== input.branch ||
        state.input.worktree !== realpathSync(input.worktree)
      )
        throw new Error('attempt input changed')
      const observed = reconcile()
      if (input.globalLane && observed.status === 'pending') {
        if (state.mechanicalReview?.status === 'MANUAL') return observed
        if (state.mechanicalReview?.status !== 'PASS' || state.input.main !== input.main)
          return result('blocked', 'existing candidate requires manual review')
        let recovered = laneStore.lookupRequest(laneSource, state.reservationRequestId)
        let reserved
        if (recovered) {
          const h = recovered.history
          if (
            h.main !== input.main ||
            h.attemptPath !== statePath ||
            h.machineDigest !== laneHash(JSON.stringify(state.mechanicalReview)) ||
            (h.candidateHead !== undefined && h.candidateHead !== state.newHead) ||
            h.reviewStatus !== state.mechanicalReview.status
          )
            throw new Error('canonical reservation request identity changed')
        }
        if (recovered?.lane) {
          // A restart or lost response is recovery, not another reservation transaction.
          reserved = { code: 0, lane: recovered.lane, resumed: true }
        } else {
          const available = laneStore.availability(laneSource)
          if (available.code)
            return available.code === 5
              ? temporary(available.reason || 'lane unavailable')
              : result('blocked', available.reason || 'manual readback required')
          // A confirmed candidate may consume its second generation after a real yield. The new
          // request identity is durable before reserve, so a lost response remains read-only.
          if (recovered?.ended) {
            state.reservationRequestId = randomUUID()
            save()
            recovered = null
          }
          reserved = laneStore.reserve(
            laneSource,
            input.main,
            statePath,
            laneHash(JSON.stringify(state.mechanicalReview)),
            state.mechanicalReview.status,
            state.reservationRequestId,
            state.newHead
          )
        }
        if (reserved.code)
          return reserved.code === 5
            ? temporary(reserved.reason)
            : result('blocked', reserved.reason)
        state.lane = reserved.lane
        const bound = laneStore.bind(state.lane.generation, {
          pr: state.replacementPr.number,
          head: state.newHead,
          bodyDigest: hash(state.body),
          machineDigest: laneHash(JSON.stringify(state.mechanicalReview)),
          branch: state.branch,
          worktree: state.worktree,
        })
        state.lane = bound.lane
        observed.lane = state.lane
      }
      observed.readbackPath = join(stateDir, `readback-${randomUUID()}.json`)
      durable(observed.readbackPath, `${JSON.stringify(observed, null, 2)}\n`)
      return observed
    }
    ownsAttempt = true
    syncDirectory(dirname(stateDir))
    state = {
      schema: 'p1-reverification/v1',
      input: { ...input, worktree: realpathSync(input.worktree) },
      phase: 'initial',
      intents: [],
      reservationRequestId: randomUUID(),
      scopeChecks: [],
      branch: `reverify/pr-${input.pr}-${key}${input.globalLane ? '-' + basename(stateDir).slice(0, 8) : ''}`,
      worktree: join(
        worktreeParent,
        `reverify-pr-${input.pr}-${key}${input.globalLane ? '-' + basename(stateDir).slice(0, 8) : ''}`
      ),
    }
    save()
    const original = source()
    state.originalBody = original.body
    state.originalBodyDigest = hash(original.body)
    state.originalScope = parseAuthorizedScope(original.body).map((d) => d.pattern)
    state.originalScopeDigest = hash(JSON.stringify(state.originalScope))
    state.body = `${original.body}\n\n## Revalidation\nRevalidates #${input.pr}\n\nSource head: ${input.head}\nPinned main: ${input.main}\nRequires new exact-head review and CI.\n`
    state.title = `Revalidates #${input.pr}: ${original.title}`
    save()
    const bodyFile = join(stateDir, 'body.md')
    const originalBodyFile = join(stateDir, 'original-body.md')
    durable(originalBodyFile, original.body)
    durable(bodyFile, state.body)
    if (git(['status', '--porcelain', '--untracked-files=no']))
      throw new Error('source worktree dirty')
    scope(input.worktree, input.main, originalBodyFile)
    const health = ports.mainHealth || checkMainHealth
    const healthy = () => {
      const h = health({ sha: input.main, repoRoot: ROOT })
      state.mainHealth = h
      save()
      if (!h.ok) throw new Error(h.reason || 'main health refused')
    }
    healthy()
    intent('fetch-intent', ['git', 'fetch', 'origin', 'main'])
    git(['fetch', 'origin', 'main'])
    if (git(['rev-parse', 'origin/main']) !== input.main) throw new Error('fetched main drift')
    const oldBase = git(['merge-base', '--all', input.head, input.main])
    if (!SHA.test(oldBase)) throw new Error('ambiguous merge base')
    if (input.globalLane)
      assertHookHistory((args) => git(args, input.worktree), input.main, input.head)
    if (remote(state.branch)) throw new Error('replacement branch already exists without receipt')
    intent('worktree-intent', [
      'git',
      'worktree',
      'add',
      '-b',
      state.branch,
      state.worktree,
      input.head,
    ])
    mkdirSync(worktreeParent, { recursive: true })
    git(['worktree', 'add', '-b', state.branch, state.worktree, input.head])
    if (existsSync(join(worktreeParent, '_shared-deps-main/node_modules')))
      symlinkSync('../_shared-deps-main/node_modules', join(state.worktree, 'node_modules'))
    intent('rebase-intent', ['git', 'rebase', input.main])
    const rebased = runner('git', ['rebase', input.main], state.worktree)
    state.rebase = rebased
    save()
    if (rebased.status !== 0) {
      intent('abort-intent', ['git', 'rebase', '--abort'])
      state.abort = runner('git', ['rebase', '--abort'], state.worktree)
      save()
      throw new Error('rebase conflict/failure; abort receipt retained')
    }
    state.newHead = git(['rev-parse', 'HEAD'], state.worktree)
    if (!SHA.test(state.newHead)) throw new Error('invalid new head')
    const verify = ports.verifyRange || (await import('../merge-queue.mjs')).verifyRebasedRange
    state.rangeProof = await verify(
      state.worktree,
      {
        oldBase,
        oldHead: input.head,
        newBase: input.main,
        newHead: state.newHead,
      },
      runner
    )
    save()
    if (!state.rangeProof.ok) throw new Error(state.rangeProof.reason || 'range proof refused')
    if (input.globalLane) {
      state.mechanicalReview = sharedPaths
        ? { status: 'MANUAL', reason: 'shared paths require new semantic review' }
        : (ports.mechanicalReview || reviewMechanicalReplacement)(
            state.worktree,
            { oldBase, oldHead: input.head, newBase: input.main, newHead: state.newHead },
            state.rangeProof,
            runner,
            { remainingMs }
          )
      state.newHead = git(['rev-parse', 'HEAD'], state.worktree)
      if (
        !SHA.test(state.newHead) ||
        git(['status', '--porcelain', '--untracked-files=no'], state.worktree)
      )
        throw new Error('review left an unsafe candidate')
      save()
      if (state.mechanicalReview.temporary) return temporary(state.mechanicalReview.reason)
    }
    scope(state.worktree, input.main, bodyFile)
    healthy()
    source()
    if (remote(state.branch)) throw new Error('replacement branch appeared before push')
    if (
      git(['rev-parse', 'HEAD'], state.worktree) !== state.newHead ||
      git(['status', '--porcelain', '--untracked-files=no'], state.worktree)
    )
      throw new Error('candidate changed before push')
    if (input.globalLane) {
      if (remainingMs() < 10 * 60_000)
        return temporary('preparation budget exhausted before reserve')
      const reserved = laneStore.reserve(
        laneSource,
        input.main,
        statePath,
        laneHash(JSON.stringify(state.mechanicalReview)),
        state.mechanicalReview.status,
        state.reservationRequestId,
        state.newHead
      )
      if (reserved.code)
        return reserved.code === 5 ? temporary(reserved.reason) : result('blocked', reserved.reason)
      state.lane = reserved.lane
      save()
      source()
      laneStore.assertReservation(state.lane.generation)
    }
    intent('push-intent', ['git', 'push', 'origin', `${state.newHead}:refs/heads/${state.branch}`])
    state.push = runner(
      'git',
      ['push', 'origin', `${state.newHead}:refs/heads/${state.branch}`],
      state.worktree
    )
    save()
    if (state.push.status !== 0)
      return result('unknown', 'push outcome unconfirmed; readback only on next call')
    if (remote(state.branch) !== state.newHead) return result('unknown', 'push readback mismatch')
    source()
    scope(state.worktree, input.main, bodyFile)
    if (state.lane) laneStore.assertReservation(state.lane.generation)
    intent('create-intent', [
      'pr:create',
      '--base',
      'main',
      '--title',
      state.title,
      '--body-file',
      bodyFile,
    ])
    // Use the trusted toolroot implementation, judging Git from the new worktree.
    state.create = createPr(
      {
        base: 'main',
        title: state.title,
        bodyFile,
        draft: false,
        dryRun: false,
      },
      { cwd: state.worktree, run: runner }
    )
    save()
    if (!state.create.ok)
      return result('unknown', 'create outcome unconfirmed; readback only on next call')
    const final = reconcile()
    if (final.status === 'pending') {
      if (state.lane) {
        state.lane = laneStore.bind(state.lane.generation, {
          pr: state.replacementPr.number,
          head: state.newHead,
          bodyDigest: hash(state.body),
          machineDigest: laneHash(JSON.stringify(state.mechanicalReview)),
          branch: state.branch,
          worktree: state.worktree,
        }).lane
        final.lane = state.lane
      }
      state.phase = 'pending'
      save()
    }
    return final
  } catch (e) {
    if (state && ownsAttempt) {
      state.error = String(e.message || e)
      // Do not erase a possibly in-flight push/create intent.
      try {
        save()
      } catch {
        /* original error remains fail closed */
      }
    }
    if (
      input.globalLane &&
      (!state || !state.intents.some((i) => ['push-intent', 'create-intent'].includes(i.phase))) &&
      (e.retryable === true ||
        /main drift|lane unavailable|preparation budget/.test(e.message || ''))
    )
      return temporary(String(e.message))
    if (
      input.globalLane &&
      state?.lane &&
      !state.intents.some((i) => ['push-intent', 'create-intent'].includes(i.phase))
    )
      laneStore.needsHuman(laneSource, String(e.message || e), state.lane.generation)
    return result('blocked', String(e.message || e))
  }
}

// Queue launches this fixed module as a child so its synchronous API never runs PR code.
const direct = (() => {
  try {
    return (
      process.argv[1] &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return false
  }
})()
if (direct) {
  try {
    const { values } = parseArgs({
      options: { input: { type: 'string' } },
      allowPositionals: false,
    })
    if (!values.input) throw new Error('--input requires a durable queue refusal snapshot')
    const result = await prepareReverification(
      parseStrictJson(readFileSync(resolve(values.input), 'utf8'), 'reverify input')
    )
    console.log(JSON.stringify(result))
    process.exitCode = result.status === 'pending' ? 3 : result.status === 'yielded' ? 5 : 1
  } catch (error) {
    console.error(`[merge-reverify] REFUSED: ${error.message}`)
    process.exitCode = 1
  }
}
