import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  rmdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { prepareReverification } from '../../scripts/lib/merge-reverify.mjs'
import {
  LaneStore,
  laneHash,
  COOLDOWN_MS,
  LANE_MS,
  admitLane,
} from '../../scripts/lib/global-path-lane.mjs'
import { verifyRebasedRange } from '../../scripts/merge-queue.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = 'qw2811569/portfolio-dashboard'
const stateParent = join(ROOT, '.tmp/merge-policy')
const stateParentExisted = existsSync(stateParent)
const tmpParentExisted = existsSync(join(ROOT, '.tmp'))
afterAll(() => {
  for (const [path, existed] of [
    [stateParent, stateParentExisted],
    [join(ROOT, '.tmp'), tmpParentExisted],
  ]) {
    if (existed) continue
    try {
      rmdirSync(path)
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error
    }
  }
})
const digest = (s) => createHash('sha256').update(s).digest('hex')
const fixtures = []
function command(bin, args, cwd, options = {}) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', ...options })
  const out = r.stdout || ''
  const err = r.stderr || r.error?.message || ''
  return {
    status: r.status ?? 1,
    out: options.raw ? out : out.trim(),
    err: options.raw ? err : err.trim(),
  }
}
function git(cwd, ...args) {
  const r = command('git', args, cwd)
  if (r.status) throw new Error(`${args.join(' ')}: ${r.err}`)
  return r.out.trim()
}

// Only GitHub transport/repository identity and bounded main health are faked.
// Worktree, rebase, range proof, scope gate, pr:create and ordinary pushes are real.
function fixture({ conflict = false, body, globalPath = false, shared = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reverify-worker-fixture-'))
  mkdirSync(stateParent, { recursive: true })
  const local = join(dir, 'source')
  const bare = join(dir, 'origin.git')
  git(dir, 'init', '--bare', bare)
  git(dir, 'init', '-b', 'main', local)
  git(local, 'config', 'user.name', 'Reverify Test')
  git(local, 'config', 'user.email', 'reverify@example.invalid')
  git(local, 'config', 'commit.gpgsign', 'false')
  git(local, 'config', 'core.hooksPath', '/dev/null')
  const initialFeature = shared
    ? Array.from({ length: 30 }, (_, i) => `line${i}`).join('\n') + '\n'
    : 'first\nsecond\nthird\n'
  writeFileSync(join(local, 'feature.txt'), initialFeature)
  writeFileSync(join(local, 'identity.txt'), dir)
  git(local, 'add', '.')
  git(local, 'commit', '-m', 'base')
  const oldBase = git(local, 'rev-parse', 'HEAD')
  git(local, 'remote', 'add', 'origin', bare)
  git(local, 'push', '-u', 'origin', 'main')
  git(local, 'checkout', '-b', 'topic')
  writeFileSync(
    join(local, 'feature.txt'),
    shared ? initialFeature.replace('line0\n', 'PR change\n') : 'PR change\nsecond\nthird\n'
  )
  git(local, 'commit', '-am', 'original PR patch')
  const head = git(local, 'rev-parse', 'HEAD')
  git(local, 'push', '-u', 'origin', 'topic')
  git(local, 'checkout', 'main')
  if (shared)
    writeFileSync(join(local, 'feature.txt'), initialFeature.replace('line29', 'main tail'))
  if (conflict) writeFileSync(join(local, 'feature.txt'), 'main conflict\nsecond\nthird\n')
  else if (globalPath) {
    mkdirSync(join(local, 'docs/decisions'), { recursive: true })
    writeFileSync(join(local, 'docs/decisions/fixture-global.md'), 'new main\n')
  } else writeFileSync(join(local, 'main.txt'), 'new main\n')
  git(local, 'add', '.')
  git(local, 'commit', '-m', 'advance main')
  const main = git(local, 'rev-parse', 'HEAD')
  git(local, 'push', 'origin', 'main')
  git(local, 'checkout', 'topic')
  const originalBody =
    body || 'Original rationale.\n\n## Authorized scope\n- `feature.txt` — authorized change\n'
  const input = {
    repo: REPO,
    pr: 123,
    head,
    main,
    base: 'main',
    branch: 'topic',
    worktree: local,
    root: ROOT,
    bodyDigest: digest(originalBody),
  }
  const key = digest(`${REPO}\n${input.pr}\n${head}\n${main}`).slice(0, 24)
  const stateDir = join(ROOT, '.tmp/merge-policy', `reverify-worker-${key}`)
  const worktreeParent = local + '.worktrees'
  mkdirSync(join(worktreeParent, '_shared-deps-main'), { recursive: true })
  symlinkSync(resolve('node_modules'), join(worktreeParent, '_shared-deps-main/node_modules'))
  const candidate = join(worktreeParent, `reverify-pr-${input.pr}-${key}`)
  const meta = {
    number: 123,
    state: 'OPEN',
    title: 'Fix feature',
    body: originalBody,
    headRefName: 'topic',
    headRefOid: head,
    baseRefName: 'main',
    isCrossRepository: false,
    headRepositoryOwner: { login: 'qw2811569' },
    headRepository: { name: 'portfolio-dashboard' },
    url: `https://github.com/${REPO}/pull/123`,
  }
  const f = {
    dir,
    local,
    bare,
    input,
    stateDir,
    stateDirs: new Set([stateDir]),
    worktreeParent,
    candidate,
    oldBase,
    meta,
    created: [],
    calls: [],
    ciRequests: [],
    healthCalls: 0,
    healthHook: null,
    createUnknown: false,
    pushUnknown: false,
    pushLands: false,
    createLands: false,
    readState: () => JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')),
  }
  f.run = (bin, args, cwd, options) => {
    f.calls.push({ bin, args, cwd })
    if (bin === 'git') {
      // These two identity reads are adapter boundaries. Everything else is native Git.
      if (args.join(' ') === 'rev-parse --path-format=absolute --git-common-dir' && cwd === ROOT)
        return command('git', args, local, options)
      if (args.join(' ') === 'remote get-url origin')
        return { status: 0, out: `https://github.com/${REPO}.git\n`, err: '' }
      if (args[0] === 'push' && f.pushUnknown) {
        if (f.pushLands) command(bin, args, cwd, options)
        return { status: 1, out: '', err: 'simulated timeout' }
      }
      return command(bin, args, cwd, options)
    }
    if (args[0] === 'pr') {
      const success = (v) => ({
        status: 0,
        out: typeof v === 'string' ? v : JSON.stringify(v),
        err: '',
      })
      if (args[1] === 'view') return success(f.meta)
      if (args[1] === 'list') return success(f.created)
      if (args[1] === 'create') {
        // The genuine pr:create gate reaches this only after newcwd's scope passes.
        const state = JSON.parse(
          readFileSync(join(dirname(args[args.indexOf('--body-file') + 1]), 'state.json'), 'utf8')
        )
        expect(state.phase).toBe('create-intent')
        expect(state.intents.at(-1).command[0]).toBe('pr:create')
        if (!state.input.globalLane) expect(cwd).toBe(candidate)
        const p = {
          ...meta,
          number: 456,
          title: args[args.indexOf('--title') + 1],
          body: readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'),
          headRefName: args[args.indexOf('--head') + 1],
          headRefOid: git(cwd, 'rev-parse', 'HEAD'),
          url: `https://github.com/${REPO}/pull/456`,
        }
        if (!f.createUnknown || f.createLands) {
          f.created.push(p)
          f.ciRequests.push({ event: 'pull_request/opened', pr: p.number, exactHead: p.headRefOid })
        }
        if (f.createUnknown) return { status: 1, out: '', err: 'create timed out' }
        return success(p.url)
      }
      throw new Error(`unexpected GitHub call ${args.join(' ')}`)
    }
    return command(bin, args, cwd, options)
  }
  f.ports = {
    laneStore: new LaneStore({ path: join(dir, 'lane/state.json') }),
    run: f.run,
    verifyRange: verifyRebasedRange,
    mainHealth: () => {
      f.healthCalls++
      f.healthHook?.(f.healthCalls)
      return { ok: true, sha: main, evidence: 'fake bounded main health; not CI' }
    },
  }
  f.execute = (overrides = {}) => {
    const request = { ...input, ...overrides }
    const key = digest(`${request.repo}\n${request.pr}\n${request.head}\n${request.main}`).slice(
      0,
      24
    )
    f.stateDirs.add(join(stateParent, `reverify-worker-${key}`))
    return prepareReverification(request, f.ports)
  }
  fixtures.push(f)
  return f
}
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    appendFileSync(
      join(f.dir, 'reverify-worker-receipts.jsonl'),
      `${JSON.stringify({
        input: f.input,
        state: existsSync(join(f.stateDir, 'state.json')) ? f.readState() : null,
        githubCalls: f.calls.filter((c) => c.args[0] === 'pr'),
        ciRequests: f.ciRequests,
        createdPRs: f.created,
        readbacks: existsSync(f.stateDir)
          ? readdirSync(f.stateDir)
              .filter((name) => name.startsWith('readback-'))
              .map((name) => JSON.parse(readFileSync(join(f.stateDir, name), 'utf8')))
          : [],
        sourceLocalHead: git(f.local, 'rev-parse', 'topic'),
        sourceRemoteHead: git(f.local, 'ls-remote', 'origin', 'refs/heads/topic'),
      })}\n`
    )
    const candidates = new Set(
      f.calls
        .filter((c) => c.bin === 'git' && c.args[0] === 'worktree' && c.args[1] === 'add')
        .map((c) => c.args[4])
    )
    for (const candidate of candidates)
      if (existsSync(candidate)) git(f.local, 'worktree', 'remove', '--force', candidate)
    for (const stateDir of f.stateDirs) rmSync(stateDir, { recursive: true, force: true })
    rmSync(f.dir, { recursive: true, force: true })
  }
})
const writes = (f, operation) =>
  f.calls.filter((c) => c.args[0] === operation || (c.args[0] === 'pr' && c.args[1] === operation))

describe('fresh-branch P1 revalidation (real Git / fake GitHub)', () => {
  it('rebases a fresh branch, uses trusted pr:create in newcwd, and requires new exact-head CI/review', async () => {
    const f = fixture()
    delete f.ports.verifyRange // Exercise the production default, not a passing stub.
    const r = await f.execute()
    expect(r).toMatchObject({
      ok: true,
      status: 'pending',
      originalPr: 123,
      sourceHead: f.input.head,
      action: 'WAIT_NEW_EXACT_HEAD_REVIEW_AND_CI',
      reviewInherited: false,
      ciInherited: false,
      replacementPr: { number: 456 },
    })
    expect(r.newHead).not.toBe(f.input.head)
    expect(r.worktree.startsWith(f.worktreeParent + '/')).toBe(true)
    expect(readlinkSync(join(r.worktree, 'node_modules'))).toBe('../_shared-deps-main/node_modules')
    expect(existsSync(join(r.worktree, 'node_modules'))).toBe(true)
    expect(git(f.local, 'rev-parse', 'topic')).toBe(f.input.head)
    expect(git(f.local, 'ls-remote', 'origin', 'refs/heads/topic').split(/\s+/)[0]).toBe(
      f.input.head
    )
    expect(git(f.candidate, 'rev-parse', 'HEAD^')).toBe(f.input.main)
    expect(git(f.candidate, 'show', 'HEAD:feature.txt')).toBe('PR change\nsecond\nthird')
    expect(f.ciRequests).toEqual([{ event: 'pull_request/opened', pr: 456, exactHead: r.newHead }])
    expect(f.created[0].body).toContain('Revalidates #123')
    const state = f.readState()
    expect(state.originalBodyDigest).toBe(f.input.bodyDigest)
    expect(state.originalScope).toEqual(['feature.txt'])
    expect(state.rangeProof.ok).toBe(true)
    expect(state.intents.map((i) => i.phase)).toEqual([
      'fetch-intent',
      'worktree-intent',
      'rebase-intent',
      'push-intent',
      'create-intent',
    ])
    expect(writes(f, 'push')[0].args).toEqual([
      'push',
      'origin',
      `${r.newHead}:refs/heads/${r.branch}`,
    ])
    const mutations = f.calls.length
    expect((await f.execute()).status).toBe('pending')
    expect(
      f.calls
        .slice(mutations)
        .some(
          (c) =>
            ['push', 'fetch', 'worktree', 'rebase'].includes(c.args[0]) || c.args[1] === 'create'
        )
    ).toBe(false)
    expect(writes(f, 'create')).toHaveLength(1)
    const journalBeforeDrift = readFileSync(r.statePath, 'utf8')
    f.meta.body += '\nconcurrent edit'
    expect((await f.execute()).status).toBe('blocked')
    expect(readFileSync(r.statePath, 'utf8')).toBe(journalBeforeDrift)
  })

  it('does not classify overlap: the caller owns refusal; this module only prepares revalidation', async () => {
    const f = fixture()
    // Fixture main.txt and PR feature.txt do not overlap. This worker makes no overlap decision.
    expect((await f.execute()).status).toBe('pending')
  })

  it('aborts a real rebase conflict, preserves source branch and receipt, never pushes', async () => {
    const f = fixture({ conflict: true })
    expect(await f.execute()).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('conflict'),
    })
    expect(f.readState().abort.status).toBe(0)
    expect(git(f.candidate, 'rev-parse', 'HEAD')).toBe(f.input.head)
    expect(git(f.local, 'rev-parse', 'topic')).toBe(f.input.head)
    expect(writes(f, 'push')).toHaveLength(0)
    expect(writes(f, 'create')).toHaveLength(0)
  })

  it.each(['main', 'head', 'body'])('stops %s drift immediately before push', async (kind) => {
    const f = fixture()
    f.healthHook = (n) => {
      if (n !== 2) return
      if (kind === 'main')
        git(f.local, '--git-dir', f.bare, 'update-ref', 'refs/heads/main', f.oldBase)
      if (kind === 'head') f.meta.headRefOid = f.oldBase
      if (kind === 'body') f.meta.body += '\nscope changed'
    }
    expect((await f.execute()).status).toBe('blocked')
    expect(writes(f, 'push')).toHaveLength(0)
    expect(writes(f, 'create')).toHaveLength(0)
  })

  it('rejects scope mismatch with the real gate, without preparing or refreshing any baseline', async () => {
    const f = fixture({ body: '## Authorized scope\n- `config/baseline.json` — unrelated\n' })
    expect(await f.execute()).toMatchObject({ status: 'blocked', reason: 'scope gate refused' })
    expect(writes(f, 'worktree')).toHaveLength(0)
    expect(writes(f, 'push')).toHaveLength(0)
    expect(f.readState().scopeChecks[0].status).not.toBe(0)
  })

  it.each([false, true])(
    'never replays unknown create (lands=%s), only recognizes exact unique readback',
    async (lands) => {
      const f = fixture()
      f.createUnknown = true
      f.createLands = lands
      expect((await f.execute()).status).toBe('unknown')
      const readback = await f.execute()
      expect(readback.status).toBe(lands ? 'pending' : 'unknown')
      expect(JSON.parse(readFileSync(readback.readbackPath, 'utf8')).status).toBe(readback.status)
      expect((await f.execute()).status).toBe(lands ? 'pending' : 'unknown')
      expect(writes(f, 'create')).toHaveLength(1)
      expect(writes(f, 'push')).toHaveLength(1)
    }
  )

  it.each([false, true])(
    'never replays unknown push or proceeds to create (lands=%s)',
    async (lands) => {
      const f = fixture()
      f.pushUnknown = true
      f.pushLands = lands
      expect((await f.execute()).status).toBe('unknown')
      expect((await f.execute()).status).toBe('unknown')
      expect(writes(f, 'push')).toHaveLength(1)
      expect(writes(f, 'create')).toHaveLength(0)
    }
  )

  it.each(['head', 'body', 'duplicate', 'closed'])(
    'rejects %s mismatch in replacement readback',
    async (kind) => {
      const f = fixture()
      f.createUnknown = true
      f.createLands = true
      expect((await f.execute()).status).toBe('unknown')
      if (kind === 'head') f.created[0].headRefOid = f.input.head
      if (kind === 'body') f.created[0].body += '\nchanged'
      if (kind === 'closed') f.created[0].state = 'CLOSED'
      if (kind === 'duplicate') f.created.push({ ...f.created[0], number: 457 })
      expect((await f.execute()).status).toBe('blocked')
      expect(writes(f, 'create')).toHaveLength(1)
    }
  )

  it('rejects range proof, unhealthy main, foreign repo/base and mismatched original snapshot', async () => {
    const f = fixture()
    expect((await f.execute({ repo: 'other/repo' })).status).toBe('blocked')
    expect((await f.execute({ base: 'develop' })).status).toBe('blocked')
    expect((await f.execute({ head: f.oldBase })).status).toBe('blocked')
    // Separate deterministic attempt: the correct source identity reaches the real rebase.
    f.ports.verifyRange = () => ({ ok: false, reason: 'injected non-equivalent patch' })
    expect(await f.execute()).toMatchObject({
      status: 'blocked',
      reason: 'injected non-equivalent patch',
    })
    expect(writes(f, 'push')).toHaveLength(0)
    const g = fixture()
    g.ports.mainHealth = () => ({ ok: false, reason: 'main red' })
    expect(await g.execute()).toMatchObject({ status: 'blocked', reason: 'main red' })
    expect(writes(g, 'worktree')).toHaveLength(0)
  })
})

it('omits a node_modules link when the shared target is absent', async () => {
  const f = fixture()
  rmSync(join(f.worktreeParent, '_shared-deps-main/node_modules'))
  const r = await f.execute()
  expect(r.status).toBe('pending')
  expect(r.worktree.startsWith(f.worktreeParent + '/')).toBe(true)
  expect(existsSync(join(r.worktree, 'node_modules'))).toBe(false)
  expect(readdirSync(r.worktree)).not.toContain('node_modules')
})

describe('lane worker uses canonical receipts without source rewrites', () => {
  function activate(f) {
    git(f.local, 'config', 'core.hooksPath', '.husky/_')
    let time = Date.now()
    const store = new LaneStore({
      path: join(f.dir, 'lane/state.json'),
      now: () => time,
      safety: () => ({ release() {} }),
      verifyMain: () => true,
    })
    store.init()
    f.ports.laneStore = store
    f.ports.mechanicalReview = (cwd, ids, proof) => {
      expect(proof.ok).toBe(true)
      expect(proof.evidence.mode).toBe('unchanged')
      expect(store.inspect().state.active).toBeNull()
      return {
        status: 'PASS',
        schema: 'mechanical-rebase-review/v1',
        ...ids,
        finalHead: ids.newHead,
      }
    }
    return { store, tick: (n) => (time += n) }
  }
  it.each(['awaitingCi', 'active'])(
    'an unowned stale-main worker cannot release the current %s generation',
    async (phase) => {
      const f = fixture({ globalPath: true }),
        lane = activate(f)
      const source = { pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest },
        currentMain = 'e'.repeat(40)
      const r = lane.store.reserve(
        source,
        currentMain,
        join(f.dir, 'owned-attempt'),
        laneHash('proof'),
        'PASS',
        'owned-request',
        'c'.repeat(40)
      )
      lane.store.bind(r.lane.generation, {
        pr: 456,
        head: 'c'.repeat(40),
        bodyDigest: laneHash('candidate'),
        machineDigest: laneHash('proof'),
      })
      if (phase === 'active')
        lane.store.activate(
          r.lane.generation,
          { pr: 456, head: 'c'.repeat(40), main: currentMain },
          { armed: true }
        )
      const before = lane.store.inspect().digest
      f.ports.run = (bin, args, ...rest) =>
        bin === 'git' && args[0] === 'ls-remote' && args.at(-1) === 'refs/heads/main'
          ? { status: 0, out: currentMain + '\trefs/heads/main', err: '' }
          : f.run(bin, args, ...rest)
      const result = await f.execute({ globalLane: true })
      expect(result.status, result.reason).toBe('yielded')
      expect(lane.store.inspect().digest).toBe(before)
      expect(lane.store.inspect().state.entries[0]).toMatchObject({ status: phase, attempts: 1 })
      expect(writes(f, 'push')).toHaveLength(0)
      expect(writes(f, 'create')).toHaveLength(0)
    }
  )
  it('prepares before reserve, ordinary-pushes one fresh head, then rebinds the SAME candidate without another mutation', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    const result = await f.execute({ globalLane: true })
    expect(result.status, result.reason).toBe('pending')
    expect(result.mechanicalReview.status).toBe('PASS')
    expect(result.lane.pr).toBe(456)
    expect(lane.store.inspect().state.entries[0].history[0].candidateHead).toBe(result.newHead)
    const mutations = () =>
      f.calls.filter((c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create'))
    expect(mutations()).toHaveLength(2)
    expect(
      f.calls
        .filter((c) => c.args[0] === 'push')
        .every((c) => !c.args.some((a) => a.includes('force')))
    ).toBe(true)
    lane.store.yield(
      { pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest },
      'CI slow',
      result.lane.generation
    )
    lane.tick(COOLDOWN_MS)
    const again = await f.execute({ globalLane: true })
    expect(again.status, again.reason).toBe('pending')
    expect(again.newHead).toBe(result.newHead)
    expect(again.lane.generation).not.toBe(result.lane.generation)
    expect(mutations()).toHaveLength(2)
    expect(lane.store.inspect().state.entries[0].attempts).toBe(2)
    expect(
      lane.store.inspect().state.entries[0].history.every((h) => h.candidateHead === result.newHead)
    ).toBe(true)
  })
  it('an uncertain ordinary push remains readback-only on reentry', async () => {
    const f = fixture({ globalPath: true })
    const lane = activate(f)
    f.pushUnknown = true
    const first = await f.execute({ globalLane: true })
    expect(first.status).toBe('unknown')
    const pushes = f.calls.filter((c) => c.args[0] === 'push').length
    lane.tick(6 * 60 * 60_000 + COOLDOWN_MS)
    lane.store.availability({ pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest })
    const again = await f.execute({ globalLane: true })
    expect(again.status).toBe('unknown')
    expect(f.calls.filter((c) => c.args[0] === 'push')).toHaveLength(pushes)
    expect(f.created).toHaveLength(0)
  })
  it('a live reservation and its second generation restart by request without reserving again', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    const first = await f.execute({ globalLane: true })
    const reserve = lane.store.reserve.bind(lane.store)
    let reserves = 0
    lane.store.reserve = (...args) => {
      reserves++
      return reserve(...args)
    }
    const before = lane.store.inspect().digest
    const resumed = await f.execute({ globalLane: true })
    expect(resumed.status, resumed.reason).toBe('pending')
    expect(resumed.lane.generation).toBe(first.lane.generation)
    expect(lane.store.inspect().digest).toBe(before)
    expect(reserves).toBe(0)
    lane.store.yield(
      { pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest },
      'known drift',
      first.lane.generation
    )
    lane.tick(COOLDOWN_MS)
    const second = await f.execute({ globalLane: true })
    expect(second.status, second.reason).toBe('pending')
    expect(reserves).toBe(1)
    const secondDigest = lane.store.inspect().digest
    const restarted = await f.execute({ globalLane: true })
    expect(restarted.lane.generation).toBe(second.lane.generation)
    expect(reserves).toBe(1)
    expect(lane.store.inspect().digest).toBe(secondDigest)
    expect(lane.store.inspect().state.entries[0].attempts).toBe(2)
    expect(writes(f, 'push')).toHaveLength(1)
    expect(writes(f, 'create')).toHaveLength(1)
  })
  it.each(['reserve', 'push-intent', 'push', 'create', 'bind'])(
    'SIGKILL after %s response loss recovers the same request without publication replay',
    async (checkpoint) => {
      const f = fixture({ globalPath: true }),
        lane = activate(f)
      const ready = join(f.dir, 'checkpoint-ready'),
        ledger = join(f.dir, 'transport.json'),
        entry = join(f.dir, 'checkpoint.mjs')
      writeFileSync(
        entry,
        `import {spawnSync} from 'node:child_process';import {readFileSync,writeFileSync} from 'node:fs';import {join,dirname} from 'node:path';import assert from 'node:assert/strict';
import {prepareReverification} from ${JSON.stringify(join(ROOT, 'scripts/lib/merge-reverify.mjs'))};import {LaneStore} from ${JSON.stringify(join(ROOT, 'scripts/lib/global-path-lane.mjs'))};
const ROOT=${JSON.stringify(ROOT)},REPO=${JSON.stringify(REPO)},local=${JSON.stringify(f.local)},candidate=${JSON.stringify(f.candidate)},meta=${JSON.stringify(f.meta)},main=${JSON.stringify(f.input.main)},f=${JSON.stringify({ ...f, ports: undefined })};
const expect=(actual)=>({toBe:(expected)=>assert.equal(actual,expected)});
${command.toString()}
${git.toString()}
const nativeRun=${f.run.toString().replace(/__vite_ssr_import_\d+__\.expect/g, 'expect')};
const pause=()=>{writeFileSync(${JSON.stringify(ledger)},JSON.stringify({calls:f.calls,created:f.created,ciRequests:f.ciRequests}));writeFileSync(${JSON.stringify(ready)},'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,120000)};
const store=new LaneStore({path:${JSON.stringify(lane.store.path)},now:()=>${lane.store.now()},safety:()=>({release(){}}),verifyMain:()=>true});
for(const method of ['reserve','bind']){const original=store[method].bind(store);store[method]=(...args)=>{const result=original(...args);if(method===${JSON.stringify(checkpoint)})pause();return result}};
const outcome=await prepareReverification(${JSON.stringify({ ...f.input, globalLane: true })},{laneStore:store,mainHealth:()=>({ok:true}),mechanicalReview:()=>({status:'PASS',schema:'mechanical-rebase-review/v1'}),run:(bin,args,cwd,options)=>{if(args[0]==='push'&&${JSON.stringify(checkpoint)}==='push-intent')pause();const result=nativeRun(bin,args,cwd,options);if(args[0]===${JSON.stringify(checkpoint)} || (args[0]==='pr'&&args[1]===${JSON.stringify(checkpoint)}))pause();return result}});console.log(JSON.stringify(outcome));`
      )
      const child = spawn(process.execPath, [entry], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      })
      let childOutput = ''
      child.stdout.on('data', (b) => {
        childOutput += b
      })
      child.stderr.on('data', (b) => {
        childOutput += b
      })
      try {
        const until = Date.now() + 45000
        while (!existsSync(ready) && child.exitCode === null && Date.now() < until)
          await new Promise((r) => setTimeout(r, 25))
        expect(existsSync(ready), childOutput).toBe(true)
        const exited = new Promise((r) => child.once('exit', r))
        process.kill(-child.pid, 'SIGKILL')
        await exited
        Object.assign(f, JSON.parse(readFileSync(ledger, 'utf8')))
        const before = {
          push: writes(f, 'push').length,
          create: writes(f, 'create').length,
          generation: lane.store.inspect().state.entries[0].history[0].generation,
        }
        const result = await f.execute({ globalLane: true })
        expect(result.status, result.reason).toBe(
          ['create', 'bind'].includes(checkpoint) ? 'pending' : 'unknown'
        )
        expect(writes(f, 'push')).toHaveLength(before.push)
        expect(writes(f, 'create')).toHaveLength(before.create)
        expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
        expect(lane.store.inspect().state.entries[0].history[0].generation).toBe(before.generation)
      } finally {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }
    },
    60000
  )
  it('a second physical tool checkout reuses the canonical candidate without push/create', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    const first = await f.execute({ globalLane: true })
    expect(first.status, first.reason).toBe('pending')
    lane.store.yield(
      { pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest },
      'CI slow',
      first.lane.generation
    )
    lane.tick(COOLDOWN_MS)
    const second = join(f.dir, 'second-tools')
    cpSync(join(ROOT, 'scripts'), join(second, 'scripts'), { recursive: true })
    symlinkSync(join(ROOT, 'node_modules'), join(second, 'node_modules'))
    const before = f.calls.filter(
      (c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create')
    ).length
    const entry = join(f.dir, 'second-checkout.mjs')
    const script = `import {spawnSync} from 'node:child_process';import {readFileSync} from 'node:fs';import {join,dirname} from 'node:path';
import {prepareReverification} from ${JSON.stringify(join(second, 'scripts/lib/merge-reverify.mjs'))};import {LaneStore} from ${JSON.stringify(join(second, 'scripts/lib/global-path-lane.mjs'))};
const ROOT=${JSON.stringify(second)},REPO=${JSON.stringify(REPO)},local=${JSON.stringify(f.local)},candidate=${JSON.stringify(f.candidate)},meta=${JSON.stringify(f.meta)},main=${JSON.stringify(f.input.main)};const f=${JSON.stringify({ ...f, ports: undefined })};
${command.toString()}
${git.toString()}
const nativeRun=${f.run.toString()};
const store=new LaneStore({path:${JSON.stringify(lane.store.path)},now:()=>${lane.store.now()},safety:()=>({release(){}}),verifyMain:()=>true});
const result=await prepareReverification(${JSON.stringify({ ...f.input, root: second, globalLane: true })},{laneStore:store,mainHealth:()=>({ok:true}),run:nativeRun});console.log(JSON.stringify({result,mutations:f.calls.filter(c=>c.args[0]==='push'||c.args[0]==='pr'&&c.args[1]==='create').length}));`
    writeFileSync(entry, script)
    const child = spawnSync(process.execPath, [entry], { encoding: 'utf8', timeout: 15000 })
    expect(child.status, child.stderr).toBe(0)
    const observed = JSON.parse(child.stdout)
    expect(observed.result.status, observed.result.reason).toBe('pending')
    expect(observed.result.newHead).toBe(first.newHead)
    expect(observed.mutations).toBe(before)
  })
  it('failed reservation before push can prepare a NEW nonce at the same main', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    lane.store.verifyMain = () => false
    const first = await f.execute({ globalLane: true })
    expect(first.status, first.reason).toBe('yielded')
    expect(git(f.local, 'ls-remote', 'origin', 'refs/heads/reverify/*')).toBe('')
    lane.tick(COOLDOWN_MS)
    lane.store.verifyMain = () => true
    const second = await f.execute({ globalLane: true })
    expect(second.status, second.reason).toBe('pending')
    expect(second.statePath).not.toBe(first.statePath)
    expect(existsSync(first.statePath)).toBe(true)
    expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
  })
  it('SIGKILL before reserve leaves zero active windows and permits a new local nonce', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f),
      ready = join(f.dir, 'child-ready'),
      entry = join(f.dir, 'worker-child.mjs')
    const script = `import {spawnSync} from 'node:child_process';import {readFileSync,writeFileSync} from 'node:fs';import {join,dirname} from 'node:path';
import {prepareReverification} from ${JSON.stringify(join(ROOT, 'scripts/lib/merge-reverify.mjs'))};import {LaneStore} from ${JSON.stringify(join(ROOT, 'scripts/lib/global-path-lane.mjs'))};
const ROOT=${JSON.stringify(ROOT)},REPO=${JSON.stringify(REPO)},local=${JSON.stringify(f.local)},candidate=${JSON.stringify(f.candidate)},meta=${JSON.stringify(f.meta)},main=${JSON.stringify(f.input.main)};
const f=${JSON.stringify({ ...f, ports: undefined })};
${command.toString()}
${git.toString()}
const nativeRun=${f.run.toString()};
const store=new LaneStore({path:${JSON.stringify(lane.store.path)},safety:()=>({release(){}}),verifyMain:()=>true});
await prepareReverification(${JSON.stringify({ ...f.input, globalLane: true })},{laneStore:store,mainHealth:()=>({ok:true}),run:(bin,args,cwd,opts)=>{if(args[0]==='rebase'){writeFileSync(${JSON.stringify(ready)},'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000)}return nativeRun(bin,args,cwd,opts)}});`
    writeFileSync(entry, script)
    const child = spawn(process.execPath, [entry], { stdio: 'ignore', detached: true })
    try {
      const deadline = Date.now() + 10000
      while (!existsSync(ready) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 25))
      expect(existsSync(ready)).toBe(true)
      process.kill(-child.pid, 'SIGKILL')
      await new Promise((r) => child.once('exit', r))
      expect(lane.store.inspect().state.active).toBeNull()
      expect(lane.store.inspect().state.entries).toHaveLength(0)
      expect(git(f.local, 'ls-remote', 'origin', 'refs/heads/reverify/*')).toBe('')
      const result = await f.execute({ globalLane: true })
      expect(result.status, result.reason).toBe('pending')
      expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
    } finally {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
  }, 30000)
  it('unsupported mechanical review keeps the original manual replacement path', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    f.ports.mechanicalReview = () => ({ status: 'MANUAL', reason: 'unsupported frozen input' })
    const first = await f.execute({ globalLane: true })
    expect(first.status, first.reason).toBe('pending')
    expect(first.mechanicalReview.status).toBe('MANUAL')
    expect(first.lane.reviewStatus).toBe('MANUAL')
    const before = f.calls.filter(
      (c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create')
    ).length
    const again = await f.execute({ globalLane: true })
    expect(again.status).toBe('pending')
    expect(again.mechanicalReview.status).toBe('MANUAL')
    expect(
      f.calls.filter((c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create'))
    ).toHaveLength(before)
    expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
  })
  it('global PLUS shared paths obtains a window but can never get mechanical PASS', async () => {
    const f = fixture({ globalPath: true, shared: true }),
      lane = activate(f)
    f.ports.mechanicalReview = () => {
      throw Error('overlap must not run mechanical approval')
    }
    const r = await f.execute({ globalLane: true })
    expect(r.status, r.reason).toBe('pending')
    expect(r.mechanicalReview.status).toBe('MANUAL')
    expect(r.lane.reviewStatus).toBe('MANUAL')
    expect(lane.store.inspect().state.active.pr).toBe(456)
  })
  it.each([false, true])(
    'MANUAL main drift never re-FIFOs source (expired=%s)',
    async (expired) => {
      const f = fixture({ globalPath: true }),
        lane = activate(f)
      f.ports.mechanicalReview = () => ({ status: 'MANUAL', reason: 'unsupported' })
      const first = await f.execute({ globalLane: true })
      expect(first.status, first.reason).toBe('pending')
      if (expired) {
        lane.tick(LANE_MS)
        lane.store.availability({
          pr: f.input.pr,
          head: f.input.head,
          bodyDigest: f.input.bodyDigest,
        })
      }
      git(f.local, 'checkout', 'main')
      writeFileSync(join(f.local, 'docs/decisions/later.md'), 'later main\n')
      git(f.local, 'add', '.')
      git(f.local, 'commit', '-m', 'later main')
      git(f.local, 'push', 'origin', 'main')
      const main = git(f.local, 'rev-parse', 'HEAD')
      git(f.local, 'checkout', 'topic')
      const before = f.calls.filter(
        (c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create')
      ).length
      const again = await f.execute({ globalLane: true, main })
      expect(again.status).toBe('blocked')
      lane.tick(COOLDOWN_MS)
      expect(lane.store.inspect().state.entries[0].status).toBe('manual')
      expect(lane.store.claimNext().pr).toBeUndefined()
      expect(
        f.calls.filter(
          (c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create')
        )
      ).toHaveLength(before)
      expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
    }
  )
  it('post-reserve source drift releases the empty window before any publication intent', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f),
      reserve = lane.store.reserve.bind(lane.store)
    lane.store.reserve = (...args) => {
      const r = reserve(...args)
      f.meta.body += ' changed'
      return r
    }
    const r = await f.execute({ globalLane: true })
    expect(r.status).toBe('blocked')
    expect(r.mutationStarted).toBe(false)
    expect(lane.store.inspect().state.active).toBeNull()
    expect(lane.store.inspect().state.entries[0].status).toBe('needs-human')
    expect(() =>
      admitLane({ pr: 999, head: 'f'.repeat(40), main: f.input.main }, lane.store, () => false)
    ).not.toThrow()
    expect(
      f.calls.filter((c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create'))
    ).toHaveLength(0)
  })
  it('permanent reservation refusal never becomes a new yield or publication', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    lane.store.reserve = () => ({ code: 6, reason: 'human required' })
    const r = await f.execute({ globalLane: true })
    expect(r.status).toBe('blocked')
    expect(lane.store.inspect().state.entries).toHaveLength(0)
    expect(
      f.calls.filter((c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create'))
    ).toHaveLength(0)
  })
  it('missing attempt after main drift blocks a direct worker before a new reservation', async () => {
    const f = fixture({ globalPath: true }),
      lane = activate(f)
    const r0 = lane.store.reserve(
      { pr: f.input.pr, head: f.input.head, bodyDigest: f.input.bodyDigest },
      f.input.main,
      join(f.dir, 'gone/state.json')
    )
    expect(r0.code).toBe(0)
    lane.tick(LANE_MS + COOLDOWN_MS)
    git(f.local, 'checkout', 'main')
    writeFileSync(join(f.local, 'docs/decisions/later.md'), 'later main\n')
    git(f.local, 'add', '.')
    git(f.local, 'commit', '-m', 'later main')
    git(f.local, 'push', 'origin', 'main')
    const main = git(f.local, 'rev-parse', 'HEAD')
    git(f.local, 'checkout', 'topic')
    const r = await f.execute({ globalLane: true, main })
    expect(r.status).toBe('blocked')
    expect(lane.store.inspect().state.entries[0].attempts).toBe(1)
    expect(
      f.calls.filter((c) => c.args[0] === 'push' || (c.args[0] === 'pr' && c.args[1] === 'create'))
    ).toHaveLength(0)
  })
})
