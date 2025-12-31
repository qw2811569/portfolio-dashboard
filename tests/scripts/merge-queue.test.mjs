// @ts-check
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest'
import { LaneStore } from '../../scripts/lib/global-path-lane.mjs'
import {
  run,
  REFRESH_TIMEOUT_MS,
  parseArgs,
  worktreesHolding,
  trackedDirtyCount,
  preflight,
  executeQueue,
  isStaleBaseRefusal,
  unchangedRangeDiff,
  verifyRebasedRange,
  toolIdentity,
  runMergePr,
  MERGE_PR,
  REPO_ROOT,
  TOOL_FILES,
  MAIN_HEALTH_MAX_RETRIES,
  MAIN_HEALTH_RETRY_DELAY_MS,
} from '../../scripts/merge-queue.mjs'

// Defense in depth: a broken/missing mainHealth stub must never emit real notices.
const queueNoticeDir = mkdtempSync(join(tmpdir(), 'merge-queue-notices-'))
const previousNoticeDir = process.env.MAIN_HEALTH_NOTICE_DIR
beforeAll(() => {
  process.env.MAIN_HEALTH_NOTICE_DIR = queueNoticeDir
})
afterAll(() => {
  if (previousNoticeDir === undefined) delete process.env.MAIN_HEALTH_NOTICE_DIR
  else process.env.MAIN_HEALTH_NOTICE_DIR = previousNoticeDir
  rmSync(queueNoticeDir, { recursive: true, force: true })
})

/**
 * Merge safety stays in merge-pr.mjs. These tests drive the queue's rebase,
 * explicit lease, bounded retry, and receipt across stubbed process boundaries.
 */

/** @param {Record<string, {status?: number, out?: string, err?: string}>} table */
function stubRunner(table) {
  return (bin, args) => {
    const key = `${bin.split('/').pop()} ${args.join(' ')}`
    for (const [pattern, res] of Object.entries(table)) {
      if (key.includes(pattern))
        return { status: res.status ?? 0, out: res.out ?? '', err: res.err ?? '' }
    }
    return { status: 1, out: '', err: `unstubbed: ${key}` }
  }
}

const WT_PORCELAIN = (pairs) =>
  pairs
    .map(([path, branch]) => `worktree ${path}\nHEAD abc\nbranch refs/heads/${branch}\n`)
    .join('\n')

describe('parseArgs', () => {
  it('collects PR numbers in the order given — the queue is ordered on purpose', () => {
    expect(parseArgs(['--pr', '3', '--pr', '1', '--pr', '2']).prs).toEqual(['3', '1', '2'])
  })

  it('carries --repo and repeatable --require through', () => {
    const o = parseArgs(['--pr', '1', '--repo', 'o/n', '--require', 'test', '--require', 'lint'])
    expect(o.repo).toBe('o/n')
    expect(o.requires).toEqual(['test', 'lint'])
  })

  it('rejects a duplicated PR — the second pass would wait on an already-merged head', () => {
    expect(() => parseArgs(['--pr', '5', '--pr', '5'])).toThrow(/more than once/)
  })

  it('rejects a non-numeric --pr', () => {
    expect(() => parseArgs(['--pr', 'abc'])).toThrow(/needs a number/)
  })

  it('rejects a malformed --repo', () => {
    expect(() => parseArgs(['--pr', '1', '--repo', 'nope'])).toThrow(/owner\/name/)
  })

  it('rejects an empty queue', () => {
    expect(() => parseArgs([])).toThrow(/usage/)
  })

  it('rejects unknown flags rather than ignoring them', () => {
    expect(() => parseArgs(['--pr', '1', '--yolo'])).toThrow(/unknown argument/)
  })

  it('accepts an optional receipt path and rejects a missing one', () => {
    expect(parseArgs(['--pr', '1', '--receipt-file', '/tmp/receipt.ndjson']).receiptFile).toBe(
      '/tmp/receipt.ndjson'
    )
    expect(() => parseArgs(['--pr', '1', '--receipt-file'])).toThrow(/needs a path/)
  })

  it('--wait takes whole minutes for merge-pr; absent means merge-pr keeps its own default', () => {
    expect(parseArgs(['--pr', '1', '--wait', '90']).waitMinutes).toBe(90)
    expect(parseArgs(['--pr', '1']).waitMinutes).toBe(0)
    // '9'×400 is Infinity and 9007199254740993 rounds: both must stop here, before any rebase/push
    for (const bad of [
      [],
      ['0'],
      ['abc'],
      ['1.5'],
      ['--dry-run'],
      ['9'.repeat(400)],
      ['9007199254740993'],
    ])
      expect(() => parseArgs(['--pr', '1', '--wait', ...bad])).toThrow(/--wait needs whole minutes/)
  })
})

const sha = (digit) => digit.repeat(40)
const stale = (head = 'aaaaaaaa') => ({
  status: 1,
  out: '',
  err: `[merge-pr] REFUSED #1 (feat/x → main, head ${head})\n  ✗ origin/main is NOT an ancestor of ${head} (head is 1 commit behind).`,
})
const failed = (reason) => ({ status: 1, out: '', err: `[merge-pr] REFUSED #1 — ${reason}` })

function queueScenario(
  merges,
  {
    policy = false,
    repository = 'o/n',
    now,
    sleep,
    laneStore,
    rangeDiff = ' 1:  abcdef0 = 1:  1234567 same patch',
    moveRemote = false,
    moveMainBeforePush = false,
    mainLookupFails = false,
    baseName = 'main',
    foreignRepository = false,
    leaseFails = false,
    rebaseFails = false,
    refreshFails = false,
    refreshCommand = null,
    foldedDiff = null,
    refreshChanges = false,
    staleRefreshReceipt = false,
    receiptFile = '',
    extraArgs = [],
    mainHealth = () => ({ ok: true }),
  } = {}
) {
  const state = {
    local: sha('a'),
    remote: sha('a'),
    base: sha('b'),
    next: [sha('c'), sha('d'), sha('1')],
    pushes: [],
    merges: [],
    receipts: [],
    attempts: 0,
    events: [],
    refreshes: [],
    folds: [],
    rebases: [],
  }
  const runner = (_bin, args, cwd, options) => {
    if (args.includes('--git-common-dir'))
      return {
        status: 0,
        out: foreignRepository && cwd === '/a' ? '/foreign/.git' : '/p1/.git',
        err: '',
      }
    const [cmd] = args
    if (cmd === 'pr' && args[1] === 'view')
      return {
        status: 0,
        out: JSON.stringify({
          headRefOid: state.remote,
          body: 'reviewed\n\n## Authorized scope\n- `feature.txt`\n',
        }),
        err: '',
      }
    if (_bin === 'bash') {
      state.events.push(`refresh:${args[3]}`)
      state.refreshes.push(args)
      expect(options).toEqual({ timeout: REFRESH_TIMEOUT_MS })
      if (refreshCommand) return refreshCommand()
      const preFoldSha = state.local
      if (refreshChanges) {
        state.folds.push(args)
        state.local = sha('2')
      }
      const receipt = {
        baseSha: state.base,
        preFoldSha,
        postFoldSha: state.local,
        foldedPaths: refreshChanges ? ['config/raw-number-ratchet-baseline.json'] : [],
        changedCoverageFiles: refreshChanges
          ? [{ file: 'src/lib/a.js', before: 'a'.repeat(64), after: 'b'.repeat(64) }]
          : [],
      }
      if (staleRefreshReceipt && staleRefreshReceipt !== 'missing')
        receipt[staleRefreshReceipt] = sha('f')
      return {
        status: refreshFails ? 1 : 0,
        out:
          staleRefreshReceipt === 'missing'
            ? ''
            : 'RATCHET_REFRESH_RECEIPT ' + JSON.stringify(receipt),
        err: refreshFails ? 'unsafe delta' : '',
      }
    }
    if (cmd === 'rev-parse')
      return { status: 0, out: args[1] === 'HEAD' ? state.local : state.base, err: '' }
    if (cmd === 'ls-remote') {
      if (args.at(-1) === 'refs/heads/main') state.events.push('live-main')
      if (mainLookupFails && args.at(-1) === 'refs/heads/main')
        return { status: 1, out: '', err: 'unavailable' }
      return {
        status: 0,
        out:
          args.at(-1) === 'refs/heads/main'
            ? `${moveMainBeforePush ? sha('f') : state.base}\trefs/heads/main`
            : `${state.remote}\trefs/heads/feat/x`,
        err: '',
      }
    }
    if (cmd === 'fetch') return { status: 0, out: '', err: '' }
    if (cmd === 'merge-base') return { status: 0, out: sha('e'), err: '' }
    if (cmd === 'rebase') {
      if (args[1] === '--abort') return { status: 0, out: '', err: '' }
      state.events.push(`rebase:${args[1]}`)
      state.rebases.push(args)
      if (rebaseFails) return { status: 1, out: '', err: 'conflict' }
      state.local = state.next[state.attempts++]
      return { status: 0, out: '', err: '' }
    }
    if (cmd === 'diff') {
      state.events.push('folded-diff')
      return (
        foldedDiff || {
          status: 0,
          out: refreshChanges ? 'config/raw-number-ratchet-baseline.json' : '',
          err: '',
        }
      )
    }
    if (cmd === 'range-diff') {
      state.events.push('range-diff')
      return { status: 0, out: rangeDiff, err: '' }
    }
    if (cmd === 'push') {
      state.events.push('push')
      state.pushes.push(args)
      if (leaseFails) return { status: 1, out: '', err: 'stale info' }
      const lease = args.find((a) => a.startsWith('--force-with-lease='))
      if (lease !== `--force-with-lease=refs/heads/feat/x:${state.remote}`)
        return { status: 1, out: '', err: 'wrong lease' }
      state.remote = state.local
      if (moveRemote) state.remote = sha('f')
      return { status: 0, out: '', err: '' }
    }
    throw new Error(`unstubbed git: ${args.join(' ')}`)
  }
  const opts = parseArgs([
    '--pr',
    '1',
    '--repo',
    repository,
    '--require',
    'test',
    ...(receiptFile ? ['--receipt-file', receiptFile] : []),
    ...extraArgs,
  ])
  const code = executeQueue(opts, {
    // Legacy transport fixtures must not observe the operator's shared lane.
    // Enabled-lane behavior is exercised in global-path-lane-queue.test.mjs.
    laneStore: laneStore || new LaneStore({ path: join(queueNoticeDir, 'lane', 'state.json') }),
    optimisticPolicyEnabled: () => policy,
    now,
    sleep,
    acquireMergeSafety: () => ({ release() {} }),
    run: runner,
    // These legacy scenarios isolate transport/health/refresh. Native fixtures
    // below exercise the default proof through the real queue entrypoint.
    verifyRange: () => {
      const diff = runner('git', ['range-diff'])
      return unchangedRangeDiff(diff.out)
        ? { ok: true, rangeDiff: diff.out, evidence: { mode: 'unchanged' } }
        : { ok: false, reason: 'range-diff refused' }
    },
    toolIdentity: () => ({ ok: true }),
    mainHealth: (opts) => {
      state.events.push(`health:${opts.sha}`)
      return mainHealth(opts)
    },
    preflight: () => ({ ok: true, branch: 'feat/x', base: baseName, worktree: '/a' }),
    merge: (args) => {
      state.merges.push(args)
      const result = merges[state.merges.length - 1]
      if (result?.onCall) result.onCall(state)
      return result?.result ?? result
    },
    ...(receiptFile ? {} : { writeReceipt: (receipt) => state.receipts.push(receipt) }),
  })
  return { code, ...state }
}

describe('optimistic queue admission and scope', () => {
  const p1 = 'qw2811569/portfolio-dashboard'
  it('waits boundedly for pending checks and temporary safety admission, then merges unchanged head', () => {
    let time = 0
    const s = queueScenario(
      [
        { status: 3, out: 'pending', err: '' },
        { status: 4, out: '', err: 'three main merges' },
        { status: 0, out: 'merged', err: '' },
      ],
      {
        policy: true,
        repository: p1,
        now: () => time,
        sleep: (ms) => {
          time += ms
        },
      }
    )
    expect(s.code).toBe(0)
    expect(s.merges).toHaveLength(3)
    expect(s.rebases).toEqual([])
    expect(s.pushes).toEqual([])
    expect(time).toBe(60000)
    expect(s.receipts[0]).toMatchObject({
      mode: 'optimistic-policy',
      result: 'merged',
      oldSha: sha('a'),
      newSha: sha('a'),
    })
  })
  it.each([3, 4])('exhausts a finite wait and receipts the actual exit %s reason', (status) => {
    let time = 0
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const s = queueScenario(
        Array.from({ length: 3 }, () => ({ status, out: '', err: 'admission reason' })),
        {
          policy: true,
          repository: p1,
          extraArgs: ['--wait', '1'],
          now: () => time,
          sleep: (ms) => {
            time += ms
          },
        }
      )
      expect(s.code).toBe(1)
      expect(time).toBe(60000)
      expect(s.receipts[0].refusalReason).toContain('wait budget exhausted')
      expect(s.receipts[0].refusalReason).toContain('admission reason')
      expect(stderr.mock.calls.flat().join(' ')).not.toContain('overlap')
    } finally {
      stderr.mockRestore()
    }
  })
  it('BLOCKED is terminal and never misreported as overlap', () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const s = queueScenario([failed('main safety is paused: BLOCKED')], {
        policy: true,
        repository: p1,
        sleep: () => {
          throw new Error('must not retry BLOCKED')
        },
      })
      expect(s.code).toBe(1)
      expect(s.merges).toHaveLength(1)
      expect(s.receipts[0].refusalReason).toContain('BLOCKED')
      expect(stderr.mock.calls.flat().join(' ')).not.toContain('overlap')
    } finally {
      stderr.mockRestore()
    }
  })
  it('activation preserves the existing preparation path for another repository', () => {
    const s = queueScenario([{ status: 0, out: 'merged', err: '' }], { policy: true })
    expect(s.code).toBe(0)
    expect(s.rebases).toHaveLength(1)
    expect(s.merges[0]).toContain('--wait')
    expect(s.merges[0]).not.toContain('--poll-once')
  })
  it('activation preserves the existing refusal for a non-main base', () => {
    const s = queueScenario([], { policy: true, repository: p1, baseName: 'release' })
    expect(s.code).toBe(1)
    expect(s.merges).toEqual([])
    expect(s.rebases).toEqual([])
  })
})

describe('the wait budget handed to merge-pr', () => {
  it('--wait 90 reaches merge-pr as --wait=90 on every attempt; without it merge-pr gets a bare --wait', () => {
    const longer = queueScenario([stale(), { status: 0, out: '[merge-pr] OK', err: '' }], {
      extraArgs: ['--wait', '90'],
    })
    expect(longer.code).toBe(0)
    expect(longer.merges.map((args) => args.at(-1))).toEqual(['--wait=90', '--wait=90'])
    const plain = queueScenario([{ status: 0, out: '[merge-pr] OK', err: '' }])
    expect(plain.merges.map((args) => args.at(-1))).toEqual(['--wait'])
  })
})

describe('stale-base retry at the merge-pr process boundary', () => {
  it('retries exactly once only for merge-pr ancestor refusal, then records both heads and exact-head handoffs', () => {
    const s = queueScenario([stale(), { status: 0, out: '[merge-pr] OK', err: '' }])
    expect(s.code).toBe(0)
    expect(s.merges).toHaveLength(2)
    expect(s.merges[0]).toEqual(['--pr', '1', '--repo', 'o/n', '--require', 'test', '--wait'])
    expect(s.pushes.map((args) => args[1])).toEqual([
      `--force-with-lease=refs/heads/feat/x:${sha('a')}`,
      `--force-with-lease=refs/heads/feat/x:${sha('c')}`,
    ])
    expect(s.receipts.map((r) => [r.oldSha, r.newSha, r.remoteHead, r.result])).toEqual([
      [sha('a'), sha('c'), sha('c'), 'stale-base'],
      [sha('c'), sha('d'), sha('d'), 'merged'],
    ])
    expect(s.receipts[0].refusalReason).toContain('is NOT an ancestor')
    expect(s.receipts[0].rangeDiff).toContain('same patch')
  })

  it('stops after the one retry when the base drifts again', () => {
    const s = queueScenario([stale(), stale('dddddddd'), { status: 0 }])
    expect(s.code).toBe(1)
    expect(s.merges).toHaveLength(2)
    expect(s.receipts.at(-1).result).toBe('stale-base')
  })

  it.each([
    ['CI green on the old head', 'head moved while waiting: aaaaaaaa → cccccccc'],
    ['required check ABSENT', 'required context "verify-local" is ABSENT on cccccccc'],
    ['required check failed', 'required check "verify-local" is completed/failure on cccccccc'],
    [
      'required check cancelled',
      'required check "verify-local" is completed/cancelled on cccccccc',
    ],
    ['other non-ancestor refusal', 'could not test whether origin/main is an ancestor of cccccccc'],
  ])('stops on %s instead of retrying', (_name, reason) => {
    const s = queueScenario([failed(reason), { status: 0, out: '', err: '' }])
    expect(s.code).toBe(1)
    expect(s.merges).toHaveLength(1)
    expect(s.pushes).toHaveLength(1)
    expect(s.receipts[0].result).toBe('stopped')
  })

  it('stops when another writer moves the remote head immediately after push', () => {
    const s = queueScenario([stale()], { moveRemote: true })
    expect(s.code).toBe(1)
    expect(s.merges).toHaveLength(0)
    expect(s.pushes).toHaveLength(1)
  })

  it('stops on lease mismatch and never calls merge-pr', () => {
    const s = queueScenario([stale()], { leaseFails: true })
    expect(s.code).toBe(1)
    expect(s.merges).toHaveLength(0)
  })

  it('stops before pushing when rebase changes the patch', () => {
    const s = queueScenario([stale()], { rangeDiff: ' 1:  abcdef0 ! 1:  1234567 changed patch' })
    expect(s.code).toBe(1)
    expect(s.pushes).toHaveLength(0)
    expect(s.merges).toHaveLength(0)
  })

  it('aborts a conflicting rebase and never pushes or calls merge-pr', () => {
    const s = queueScenario([stale()], { rebaseFails: true })
    expect(s.code).toBe(1)
    expect(s.pushes).toHaveLength(0)
    expect(s.merges).toHaveLength(0)
  })

  it('writes the receipt as NDJSON when --receipt-file is set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-queue-receipt-'))
    try {
      const path = join(dir, 'receipt.ndjson')
      const s = queueScenario([stale(), { status: 0, out: '', err: '' }], { receiptFile: path })
      expect(s.code).toBe(0)
      const lines = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse)
      expect(lines).toHaveLength(2)
      expect(lines[0]).toMatchObject({
        oldSha: sha('a'),
        newSha: sha('c'),
        remoteHead: sha('c'),
        result: 'stale-base',
      })
      expect(lines[1]).toMatchObject({
        oldSha: sha('c'),
        newSha: sha('d'),
        remoteHead: sha('d'),
        result: 'merged',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops when the requested receipt file cannot be written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-queue-receipt-'))
    try {
      const s = queueScenario([{ status: 0, out: '', err: '' }], {
        receiptFile: join(dir, 'missing', 'receipt.ndjson'),
      })
      expect(s.code).toBe(1)
      expect(s.pushes).toHaveLength(0)
      expect(s.merges).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops if another writer advances the remote head before the retry', () => {
    const s = queueScenario([
      {
        result: stale(),
        onCall: (state) => {
          state.remote = sha('f')
        },
      },
    ])
    expect(s.code).toBe(1)
    expect(s.merges).toHaveLength(1)
    expect(s.pushes).toHaveLength(1)
    expect(s.receipts[0].remoteHead).toBe(sha('f'))
  })
})

describe('refusal and range-diff classification', () => {
  it('requires the exact merge-pr refusal, not a diagnostic mentioning ancestry', () => {
    expect(isStaleBaseRefusal(stale())).toBe(true)
    expect(isStaleBaseRefusal(failed('log says origin/main is NOT an ancestor of aaaaaaaa'))).toBe(
      false
    )
    expect(isStaleBaseRefusal({ ...stale(), status: 3 })).toBe(false)
  })

  it('accepts only unchanged patch rows', () => {
    expect(unchangedRangeDiff(' 1:  abcdef0 = 1:  1234567 same patch')).toBe(true)
    expect(unchangedRangeDiff(' 1:  abcdef0 ! 1:  1234567 changed patch')).toBe(false)
    expect(unchangedRangeDiff('')).toBe(false)
  })
})

describe('worktreesHolding', () => {
  it('finds every worktree with the branch checked out', () => {
    const r = stubRunner({
      'worktree list': {
        out: WT_PORCELAIN([
          ['/a', 'feat/x'],
          ['/b', 'main'],
          ['/c', 'feat/x'],
        ]),
      },
    })
    expect(worktreesHolding('feat/x', r)).toEqual(['/a', '/c'])
  })

  it('returns empty when nothing has it', () => {
    const r = stubRunner({ 'worktree list': { out: WT_PORCELAIN([['/a', 'main']]) } })
    expect(worktreesHolding('feat/x', r)).toEqual([])
  })
})

describe('trackedDirtyCount', () => {
  it('counts tracked modifications and ignores untracked scratch', () => {
    const r = stubRunner({ 'status --porcelain': { out: ' M a.js\n?? .tmp/x\n M b.js' } })
    expect(trackedDirtyCount('/a', r)).toBe(2)
  })

  it('is zero for an untracked-only worktree', () => {
    const r = stubRunner({ 'status --porcelain': { out: '?? .tmp/x\n?? node_modules' } })
    expect(trackedDirtyCount('/a', r)).toBe(0)
  })
})

describe('preflight', () => {
  const okView = {
    out: JSON.stringify({ headRefName: 'feat/x', baseRefName: 'main', state: 'OPEN' }),
  }

  it('passes when exactly one clean worktree holds the branch', () => {
    const res = preflight('1', '', {
      run: stubRunner({ 'pr view': okView }),
      worktreesHolding: () => ['/a'],
      trackedDirtyCount: () => 0,
    })
    expect(res).toEqual({ ok: true, branch: 'feat/x', base: 'main', worktree: '/a' })
  })

  // The 2026-08-08 incident: two worktrees on one branch, a rebase in one reset
  // the other and swept its untracked scratch.
  it('refuses when two worktrees hold the same branch', () => {
    const res = preflight('1', '', {
      run: stubRunner({ 'pr view': okView }),
      worktreesHolding: () => ['/a', '/b'],
      trackedDirtyCount: () => 0,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/checked out in 2 worktrees/)
    expect(res.reason).toMatch(/sweeps their untracked files/)
  })

  it('refuses when the worktree has tracked modifications', () => {
    const res = preflight('1', '', {
      run: stubRunner({ 'pr view': okView }),
      worktreesHolding: () => ['/a'],
      trackedDirtyCount: () => 3,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/3 tracked modification/)
  })

  it('refuses when no worktree holds the branch', () => {
    const res = preflight('1', '', {
      run: stubRunner({ 'pr view': okView }),
      worktreesHolding: () => [],
      trackedDirtyCount: () => 0,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/no worktree has/)
  })

  it('refuses a PR that is not OPEN', () => {
    const res = preflight('1', '', {
      run: stubRunner({
        'pr view': {
          out: JSON.stringify({ headRefName: 'feat/x', baseRefName: 'main', state: 'MERGED' }),
        },
      }),
      worktreesHolding: () => ['/a'],
      trackedDirtyCount: () => 0,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/is MERGED, not OPEN/)
  })

  it('refuses when gh fails rather than assuming the PR is fine', () => {
    const res = preflight('1', '', {
      run: stubRunner({ 'pr view': { status: 1, err: 'boom' } }),
      worktreesHolding: () => ['/a'],
      trackedDirtyCount: () => 0,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/gh pr view failed/)
  })

  it('passes --repo through to gh so it does not resolve the PR in the wrong repo', () => {
    /** @type {string[]} */
    let seen = []
    preflight('21', 'owner/name', {
      run: (bin, args) => {
        seen = args
        return { status: 0, out: okView.out, err: '' }
      },
      worktreesHolding: () => ['/a'],
      trackedDirtyCount: () => 0,
    })
    expect(seen).toContain('--repo')
    expect(seen).toContain('owner/name')
  })
})

// Retro 2026-10-01 (A): on 2026-09-30 the queue ran from a checkout 38 commits behind,
// without #1194's retry. The gate compares the bytes that would run with origin/main's.
describe('tool identity gate', () => {
  const ok = () => ({ status: 0, out: 'abc1234', err: '' })
  const files = [
    ['/run/merge-queue.mjs', 'scripts/merge-queue.mjs'],
    ['/run/merge-pr.mjs', 'scripts/merge-pr.mjs'],
  ]
  const same = (bytes) => ({
    run: ok,
    files,
    readFile: (path) => Buffer.from(bytes[path] ?? 'x'),
    gitBlob: (_root, spec) => Buffer.from(bytes[spec] ?? 'x'),
  })

  it('passes when both executed files equal origin/main', () => {
    expect(toolIdentity(same({})).ok).toBe(true)
  })

  it('stops when the running queue differs, naming it', () => {
    const r = toolIdentity(same({ '/run/merge-queue.mjs': 'old queue' }))
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('scripts/merge-queue.mjs')
    expect(r.reason).not.toContain('scripts/merge-pr.mjs (')
  })

  it('stops when the merge-pr it would spawn differs', () => {
    const r = toolIdentity(same({ 'origin/main:scripts/merge-pr.mjs': 'newer gate' }))
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('scripts/merge-pr.mjs')
  })

  it('stops when a file is missing on origin/main or unreadable here', () => {
    const missing = toolIdentity({ ...same({}), gitBlob: () => null })
    expect(missing.ok).toBe(false)
    expect(missing.reason).toContain('missing on origin/main')
    const unreadable = toolIdentity({
      ...same({}),
      readFile: () => {
        throw new Error('ENOENT')
      },
    })
    expect(unreadable.ok).toBe(false)
    expect(unreadable.reason).toContain('cannot read')
  })

  it('stops when origin cannot be fetched (a stale "main" is not evidence)', () => {
    const r = toolIdentity({
      ...same({}),
      run: () => ({ status: 128, out: '', err: 'no network' }),
    })
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('could not fetch')
  })

  it('checks the executed merge-pr: an absolute path in this checkout, not the PR worktree', () => {
    expect(isAbsolute(MERGE_PR)).toBe(true)
    expect(MERGE_PR).toBe(join(REPO_ROOT, 'scripts/merge-pr.mjs'))
    expect(TOOL_FILES.map(([, onMain]) => onMain)).toEqual([
      'scripts/merge-queue.mjs',
      'scripts/merge-pr.mjs',
      'scripts/lib/optimistic-merge-policy.mjs',
      'config/optimistic-merge-policy.json',
      'scripts/merge-batch.mjs',
      'scripts/lib/main-ci-safety.mjs',
      'scripts/lib/main-ci-lock-holder.mjs',
      'scripts/lib/merge-batch-state.mjs',
      'scripts/main-ci-safety.mjs',
      'scripts/with-static-slot.sh',
      'scripts/refresh-raw-number-hashes.py',
      'scripts/check-main-health.mjs',
      'scripts/lib/global-path-lane.mjs',
      'scripts/lib/merge-equivalence.mjs',
      'scripts/lib/global-path-lane-driver.mjs',
      'scripts/global-path-lane.mjs',
      'scripts/lib/merge-reverify.mjs',
      'scripts/pr-create.mjs',
      'scripts/check-pr-scope.mjs',
      'scripts/lib/gh-projected.mjs',
      'scripts/lib/gh-read-errors.mjs',
      'scripts/lib/strict-json-projection.mjs',
      'config/ci-verify-local-steps.json',
      '.github/workflows/ci.yml',
    ])
    expect(TOOL_FILES[1][0]).toBe(MERGE_PR)
  })
})

describe('tool identity gate at the queue entry', () => {
  const opts = (extra = []) => parseArgs(['--pr', '1', ...extra])
  const spies = () => {
    const calls = { run: 0, preflight: 0, merge: 0 }
    return {
      calls,
      deps: {
        laneStore: new LaneStore({ path: join(queueNoticeDir, 'lane/state.json') }),
        acquireMergeSafety: () => ({ release() {} }),
        run: () => {
          calls.run += 1
          return { status: 0, out: '', err: '' }
        },
        preflight: () => {
          calls.preflight += 1
          return { ok: true, branch: 'feat/x', base: 'main', worktree: '/a' }
        },
        merge: () => {
          calls.merge += 1
          return { status: 0, out: '', err: '' }
        },
        writeReceipt: () => {},
      },
    }
  }

  it('stops before any preflight, git command or merge when the tooling drifted', () => {
    const { calls, deps } = spies()
    const code = executeQueue(opts(), {
      ...deps,
      toolIdentity: () => ({ ok: false, reason: 'scripts/merge-queue.mjs differs' }),
    })
    expect(code).toBe(1)
    expect(calls).toEqual({ run: 0, preflight: 0, merge: 0 })
  })

  it('lets --dry-run proceed with a warning, and still merges nothing', () => {
    const { calls, deps } = spies()
    const code = executeQueue(opts(['--dry-run']), {
      ...deps,
      toolIdentity: () => ({ ok: false, reason: 'scripts/merge-queue.mjs differs' }),
    })
    expect(code).toBe(0)
    expect(calls.preflight).toBe(1)
    expect(calls.merge).toBe(0)
  })
})

// Real git, real bytes: Codex retro R2 asked for "HEAD unchanged but the working-tree queue
// edited → STOP" and "behind origin/main → STOP", neither of which HEAD:path could see.
describe('tool identity gate against a real repository', () => {
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
    })

  function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'queue-identity-'))
    const origin = join(dir, 'origin.git')
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
    const work = join(dir, 'work')
    git(dir, 'clone', '-q', origin, work)
    mkdirSync(join(work, 'scripts'))
    writeFileSync(join(work, 'scripts/merge-queue.mjs'), 'queue v1\n')
    writeFileSync(join(work, 'scripts/merge-pr.mjs'), 'gate v1\n')
    git(work, 'checkout', '-q', '-b', 'main')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'v1')
    git(work, 'push', '-q', 'origin', 'main')
    const files = [
      [join(work, 'scripts/merge-queue.mjs'), 'scripts/merge-queue.mjs'],
      [join(work, 'scripts/merge-pr.mjs'), 'scripts/merge-pr.mjs'],
    ]
    return { dir, origin, work, files }
  }

  it('passes for an up-to-date clean checkout', () => {
    const r = repo()
    try {
      expect(toolIdentity({ root: r.work, files: r.files }).ok).toBe(true)
    } finally {
      rmSync(r.dir, { recursive: true, force: true })
    }
  })

  it('stops when the working-tree queue is edited but HEAD has not moved', () => {
    const r = repo()
    try {
      writeFileSync(join(r.work, 'scripts/merge-queue.mjs'), 'queue v1 + local edit\n')
      const head = git(r.work, 'rev-parse', 'HEAD')
      const out = toolIdentity({ root: r.work, files: r.files })
      expect(git(r.work, 'rev-parse', 'HEAD')).toBe(head)
      expect(out.ok).toBe(false)
      expect(out.reason).toContain('scripts/merge-queue.mjs')
    } finally {
      rmSync(r.dir, { recursive: true, force: true })
    }
  })

  it('stops when the working-tree merge-pr is edited but HEAD has not moved', () => {
    const r = repo()
    try {
      writeFileSync(join(r.work, 'scripts/merge-pr.mjs'), 'gate v1 + local edit\n')
      const head = git(r.work, 'rev-parse', 'HEAD')
      const out = toolIdentity({ root: r.work, files: r.files })
      expect(git(r.work, 'rev-parse', 'HEAD')).toBe(head)
      expect(out.ok).toBe(false)
      expect(out.reason).toContain('scripts/merge-pr.mjs')
      expect(out.reason).not.toContain('scripts/merge-queue.mjs (')
    } finally {
      rmSync(r.dir, { recursive: true, force: true })
    }
  })

  it('stops when origin/main moved on and this checkout is behind (the 2026-09-30 case)', () => {
    const r = repo()
    try {
      const other = join(r.dir, 'other')
      git(r.dir, 'clone', '-q', r.origin, other)
      writeFileSync(join(other, 'scripts/merge-pr.mjs'), 'gate v2\n')
      git(other, 'commit', '-q', '-am', 'v2')
      git(other, 'push', '-q', 'origin', 'main')
      const out = toolIdentity({ root: r.work, files: r.files })
      expect(out.ok).toBe(false)
      expect(out.reason).toContain('scripts/merge-pr.mjs')
    } finally {
      rmSync(r.dir, { recursive: true, force: true })
    }
  })
})

// The process boundary itself: a PR worktree that carries its own scripts/merge-pr.mjs must not
// get to run it. With the old relative path, spawnSync resolved it against that cwd.
describe('merge-pr spawn: the script from this checkout, the PR worktree as cwd', () => {
  function prWorktree() {
    const dir = mkdtempSync(join(tmpdir(), 'queue-pr-wt-'))
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'scripts/merge-pr.mjs'), "console.log('DECOY merge-pr from the PR')\n")
    return dir
  }

  it('runs the merge-pr of this checkout even when the cwd has its own', () => {
    const dir = prWorktree()
    try {
      const r = runMergePr([], dir) // no --pr: the real merge-pr prints its usage and exits 1
      expect(`${r.out}\n${r.err}`).not.toContain('DECOY')
      expect(r.err).toContain('usage: node scripts/merge-pr.mjs --pr <number>')
      expect(r.status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('still gives merge-pr the PR worktree as its cwd (its git checks read that branch)', () => {
    const dir = prWorktree()
    const probe = join(mkdtempSync(join(tmpdir(), 'queue-probe-')), 'print-cwd.mjs')
    try {
      writeFileSync(probe, 'console.log(process.cwd())\n')
      const r = runMergePr([], dir, probe)
      expect(realpathSync(r.out)).toBe(realpathSync(dir))
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(dirname(probe), { recursive: true, force: true })
    }
  })
})

describe('ratchet refresh on the common successful rebase path', () => {
  it('refreshes clean rebases before push and merge', () => {
    const s = queueScenario([{ status: 0, out: 'OK', err: '' }])
    expect(s.code).toBe(0)
    expect(s.refreshes).toHaveLength(1)
    expect(s.refreshes[0]).toEqual([
      join(REPO_ROOT, 'scripts/with-static-slot.sh'),
      'python3',
      join(REPO_ROOT, 'scripts/refresh-raw-number-hashes.py'),
      sha('b'),
      '--fold',
      '--base-ref',
      'origin/main',
    ])
    expect(s.folds).toHaveLength(0)
  })
  it('refuses without push or merge when the helper fails', () => {
    const s = queueScenario([], { refreshFails: true })
    expect(s.code).toBe(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })
  it('folds only baseline then uses the refreshed head for push and receipts', () => {
    const s = queueScenario([{ status: 0, out: 'OK', err: '' }], { refreshChanges: true })
    expect(s.code).toBe(0)
    expect(s.folds).toHaveLength(1)
    expect(s.receipts[0].rangeDiffHead).toBe(sha('c'))
    expect(s.receipts[0].ratchetRefresh.preFoldSha).toBe(sha('c'))
    expect(s.receipts[0].ratchetRefresh.postFoldSha).toBe(sha('2'))
    expect(s.receipts[0].ratchetRefresh.foldedPaths).toEqual([
      'config/raw-number-ratchet-baseline.json',
    ])
    expect(s.remote).toBe(sha('2'))
    expect(s.receipts[0].newSha).toBe(sha('2'))
  })
  it.each(['baseSha', 'preFoldSha', 'postFoldSha', 'missing'])(
    'refuses stale/missing receipt field %s',
    (field) => {
      const s = queueScenario([{ status: 0, out: 'OK', err: '' }], { staleRefreshReceipt: field })
      expect(s.code).toBe(1)
      expect(s.pushes).toEqual([])
      expect(s.merges).toEqual([])
    }
  )
  it('never refreshes a rebase whose range-diff failed', () => {
    const s = queueScenario([], { rangeDiff: '1: abc ! 1: def altered' })
    expect(s.code).toBe(1)
    expect(s.refreshes).toEqual([])
  })
  it('checks the Python helper contract in real isolated git/npm processes', () => {
    execFileSync('python3', [join(REPO_ROOT, 'tests/scripts/test_refresh_raw_number_hashes.py')], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    })
  }, 60000)
})

describe('bounded refresh refusal', () => {
  it('times out a real hung subprocess, refuses without push/merge, and returns control for the next invocation', () => {
    const started = Date.now()
    const s = queueScenario([], {
      refreshCommand: () =>
        run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], undefined, { timeout: 100 }),
    })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(s.code).toBe(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
    expect(queueScenario([{ status: 0, out: 'OK', err: '' }]).code).toBe(0)
  })
  it('names the timed out step even if the child already printed stderr', () => {
    const r = run(
      process.execPath,
      ['-e', 'console.error("starting");setInterval(() => {}, 1000)'],
      undefined,
      { timeout: 150 }
    )
    expect(r.status).not.toBe(0)
    expect(r.err).toContain('step timed out after 150ms')
    expect(r.err).toContain('starting')
  })
  it('refuses a timeout even when the child handles SIGTERM by exiting zero', () => {
    const r = run(
      process.execPath,
      ['-e', 'process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)'],
      undefined,
      { timeout: 250 }
    )
    expect(r.status).not.toBe(0)
    expect(r.err).toContain('step timed out after 250ms')
  })
  it.each([
    { status: 1, out: '', err: 'git failed' },
    { status: 0, out: 'README.md', err: '' },
    { status: 0, out: 'config/raw-number-ratchet-baseline.json\nother.js', err: '' },
    { status: 0, out: '', err: '' },
  ])('independently rejects an unexpected folded diff: %j', (foldedDiff) => {
    const s = queueScenario([], { refreshChanges: true, foldedDiff })
    expect(s.code).toBe(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })
  it('refuses an empty-tree amend even with a matching helper receipt', () => {
    const s = queueScenario([], { foldedDiff: { status: 0, out: 'other.js', err: '' } })
    expect(s.code).toBe(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })
  it('bounds slot contention without running the command, then can acquire a free slot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-deadline-'))
    try {
      // Isolate lock contention from other agents with a flock boundary fixture.
      const flock = join(dir, 'flock')
      writeFileSync(flock, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const opts = {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STATIC_SLOT_WAIT_SECONDS: '1' },
        timeout: 3000,
      }
      const started = Date.now()
      const r = spawnSync(
        'bash',
        [join(REPO_ROOT, 'scripts/with-static-slot.sh'), 'touch', join(dir, 'ran')],
        opts
      )
      expect(Date.now() - started).toBeLessThan(3000)
      expect(r.status).toBe(124)
      expect(r.stderr).toContain('static slot acquisition timed out after 1s')
      expect(() => readFileSync(join(dir, 'ran'))).toThrow()
      writeFileSync(flock, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      expect(
        spawnSync('bash', [join(REPO_ROOT, 'scripts/with-static-slot.sh'), 'true'], opts).status
      ).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('main health before rebase and push', () => {
  const unverified = (n) => ({
    ok: false,
    kind: 'MAIN_HEALTH_UNVERIFIED',
    reason: 'vitest timeout only',
    receiptPath: `/fixture/health-${n}.json`,
  })
  const red = { ok: false, kind: 'MAIN_RED', reason: 'real assertion failed' }

  it.each([false, true])('retries UNVERIFIED then continues (optimistic=%s)', (policy) => {
    const sleeps = [],
      pins = []
    const s = queueScenario([{ status: 0 }], {
      policy,
      repository: 'qw2811569/portfolio-dashboard',
      sleep: (ms) => sleeps.push(ms),
      mainHealth: ({ sha: pin }) => {
        pins.push(pin)
        return pins.length === 1 ? unverified(1) : { ok: true }
      },
    })
    expect(s.code).toBe(0)
    expect(sleeps).toEqual([MAIN_HEALTH_RETRY_DELAY_MS])
    expect(pins.every((pin) => pin === sha('b'))).toBe(true)
    expect(s.merges).toHaveLength(1)
  })

  it.each([false, true])(
    'exhaustion STOP stays exit 1 with human-readable receipt (optimistic=%s)',
    (policy) => {
      const sleeps = []
      let calls = 0
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const s = queueScenario([], {
          policy,
          repository: 'qw2811569/portfolio-dashboard',
          sleep: (ms) => sleeps.push(ms),
          mainHealth: () => unverified(++calls),
        })
        expect(s.code).toBe(1)
        expect(calls).toBe(MAIN_HEALTH_MAX_RETRIES + 1)
        expect(sleeps).toEqual([MAIN_HEALTH_RETRY_DELAY_MS])
        expect(s.rebases).toEqual([])
        expect(s.pushes).toEqual([])
        expect(s.merges).toEqual([])
        expect(s.receipts).toEqual([
          expect.objectContaining({
            result: 'stopped',
            healthKind: 'MAIN_HEALTH_UNVERIFIED',
            needsHuman: true,
            healthAttempts: [
              expect.objectContaining({ receiptPath: '/fixture/health-1.json' }),
              expect.objectContaining({ receiptPath: '/fixture/health-2.json' }),
            ],
          }),
        ])
        expect(stderr.mock.calls.flat().join(' ')).toContain('needs human inspection')
      } finally {
        stderr.mockRestore()
      }
    }
  )

  it.each([false, true])('MAIN_RED never retries and keeps its label (optimistic=%s)', (policy) => {
    let calls = 0
    const s = queueScenario([], {
      policy,
      repository: 'qw2811569/portfolio-dashboard',
      mainHealth: () => {
        calls++
        return red
      },
      sleep: () => {
        throw Error('RED must not sleep')
      },
    })
    expect(s.code).toBe(1)
    expect(calls).toBe(1)
    expect(s.receipts[0]).toMatchObject({ healthKind: 'MAIN_RED', needsHuman: false })
  })

  it('a retry that becomes RED stops immediately', () => {
    let calls = 0
    const s = queueScenario([], {
      mainHealth: () => (++calls === 1 ? unverified(1) : red),
      sleep: () => {},
    })
    expect(s.code).toBe(1)
    expect(calls).toBe(2)
    expect(s.receipts[0].healthAttempts.map((a) => a.kind)).toEqual([
      'MAIN_HEALTH_UNVERIFIED',
      'MAIN_RED',
    ])
  })

  it('pre-push UNVERIFIED is retried independently and still refuses push on exhaustion', () => {
    let calls = 0
    const sleeps = []
    const s = queueScenario([], {
      mainHealth: () => (++calls === 1 ? { ok: true } : unverified(calls)),
      sleep: (ms) => sleeps.push(ms),
    })
    expect(s.code).toBe(1)
    expect(calls).toBe(3)
    expect(sleeps).toEqual([MAIN_HEALTH_RETRY_DELAY_MS])
    expect(s.rebases).toHaveLength(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })

  it('finishes all retries before acknowledging the exact operator digest once', () => {
    const events = []
    const digest = 'd'.repeat(64)
    let calls = 0
    const ack = vi.fn(() => events.push('ack'))
    const s = queueScenario([{ status: 0 }], {
      policy: true,
      repository: 'qw2811569/portfolio-dashboard',
      extraArgs: ['--ack-lane-receipt', digest],
      laneStore: {
        inspect: () => ({
          enabled: true,
          digest,
          state: {
            schema: 'global-path-lane/v2',
            entries: [{ pr: 1, head: sha('a'), status: 'needs-human', history: [] }],
          },
        }),
        ack,
        candidate: () => null,
      },
      mainHealth: () => {
        events.push('health')
        return ++calls === 1 ? unverified(1) : { ok: true }
      },
      sleep: () => events.push('sleep'),
    })
    expect(s.code).toBe(0)
    expect(events).toEqual(['health', 'sleep', 'health', 'ack'])
    expect(ack).toHaveBeenCalledExactlyOnceWith(1, sha('a'), digest)
  })

  it('checks the pinned main around rebase/range-diff and the verified hash fold', () => {
    const s = queueScenario([{ status: 0, out: 'OK', err: '' }], { refreshChanges: true })
    expect(s.code).toBe(0)
    expect(s.events).toEqual([
      `health:${sha('b')}`,
      `rebase:${sha('b')}`,
      'range-diff',
      `refresh:${sha('b')}`,
      'folded-diff',
      `health:${sha('b')}`,
      'live-main',
      'push',
    ])
    expect(s.refreshes[0][3]).toBe(sha('b'))
    expect(s.receipts[0].ratchetRefresh.baseSha).toBe(sha('b'))
    expect(s.receipts[0].newSha).toBe(sha('2'))
  })
  it('main red stops before any rebase, push, merge or next PR', () => {
    const calls = []
    const s = queueScenario([], {
      mainHealth: ({ sha: base }) => {
        calls.push(base)
        return { ok: false, reason: 'MAIN_RED fixture assertion' }
      },
    })
    expect(s.code).toBe(1)
    expect(calls).toEqual([sha('b')])
    expect(s.rebases).toEqual([])
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })
  it('same SHA is used by health checks, rebase and receipt; never origin/main for rebase', () => {
    const calls = []
    const s = queueScenario([{ status: 0 }], {
      mainHealth: ({ sha: base }) => {
        calls.push(base)
        return { ok: true }
      },
    })
    expect(s.code).toBe(0)
    expect(calls).toEqual([sha('b'), sha('b')])
    expect(s.rebases).toEqual([['rebase', sha('b')]])
    expect(s.receipts[0].baseSha).toBe(sha('b'))
  })
  it('a pre-push failure cannot reuse a pre-rebase PASS', () => {
    let calls = 0
    const s = queueScenario([], {
      mainHealth: () => (++calls === 1 ? { ok: true } : { ok: false, reason: 'MAIN_RED pre-push' }),
    })
    expect(s.code).toBe(1)
    expect(s.rebases).toHaveLength(1)
    expect(s.pushes).toEqual([])
    expect(s.merges).toEqual([])
  })

  it('main advancing after verification invalidates the attempt before push', () => {
    const s = queueScenario([], { moveMainBeforePush: true })
    expect(s.code).toBe(1)
    expect(s.rebases).toHaveLength(1)
    expect(s.pushes).toEqual([])
  })
  it('an unavailable live main refuses push after both pinned checks', () => {
    const s = queueScenario([], { mainLookupFails: true })
    expect(s.code).toBe(1)
    expect(s.events.slice(-2)).toEqual([`health:${sha('b')}`, 'live-main'])
    expect(s.pushes).toEqual([])
  })
  it('stale retry checks the new main before rebasing again', () => {
    const seen = []
    const s = queueScenario(
      [
        {
          result: stale(),
          onCall: (state) => {
            state.base = sha('f')
          },
        },
      ],
      {
        mainHealth: ({ sha: base }) => {
          seen.push(base)
          return base === sha('f') ? { ok: false, reason: 'MAIN_RED advanced main' } : { ok: true }
        },
      }
    )
    expect(s.code).toBe(1)
    expect(seen).toEqual([sha('b'), sha('b'), sha('f')])
    expect(s.rebases).toHaveLength(1)
    expect(s.pushes).toHaveLength(1)
  })

  it('non-main bases and foreign repositories stop before rebase/push', () => {
    for (const options of [{ baseName: 'release' }, { foreignRepository: true }]) {
      const s = queueScenario([], options)
      expect(s.code).toBe(1)
      expect(s.rebases).toEqual([])
      expect(s.pushes).toEqual([])
    }
  })
})

// Real Git histories; no network, refresh generator or push is executed.
describe('native range proof before queue push', () => {
  const roots = []
  afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))
  function history({ contained = true, pair = false, special = '' } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'queue-range-native-'))
    roots.push(root)
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 'fixture@example.invalid')
    git('config', 'user.name', 'Fixture')
    writeFileSync(
      join(root, 'drop.txt'),
      special === 'late-nul' ? 'before\n' + 'text\n'.repeat(2000) + '\0tail\n' : 'before\n'
    )
    writeFileSync(join(root, 'keep.txt'), 'keep before\n')
    git('add', '.')
    git('commit', '-m', 'base')
    const oldBase = git('rev-parse', 'HEAD')
    git('checkout', '-b', 'pr')
    if (special === 'add') writeFileSync(join(root, 'new.txt'), 'new\n')
    else if (special === 'late-nul')
      writeFileSync(join(root, 'drop.txt'), 'after\n' + 'text\n'.repeat(2000) + '\0tail\n')
    else if (special === 'binary') writeFileSync(join(root, 'drop.txt'), Buffer.from([0, 1, 2]))
    else if (special === 'rename') git('mv', 'drop.txt', 'renamed.txt')
    else if (special === 'mode') git('update-index', '--chmod=+x', 'drop.txt')
    else writeFileSync(join(root, 'drop.txt'), 'after\n')
    if (special !== 'mode') git('add', '.')
    git('commit', '-m', 'drop subject')
    const dropped = git('rev-parse', 'HEAD')
    if (pair) git('revert', '--no-edit', dropped)
    writeFileSync(join(root, 'keep.txt'), 'keep after\n')
    git('add', '.')
    git('commit', '-m', 'keep subject')
    const oldHead = git('rev-parse', 'HEAD')
    git('checkout', 'main')
    if (contained && !pair) {
      git('cherry-pick', '--no-commit', dropped)
      // Different subject/OID, as with a squash into main.
      git('commit', '-m', 'absorbed change in main')
    } else {
      writeFileSync(join(root, 'main.txt'), 'unrelated base advance\n')
      git('add', '.')
      git('commit', '-m', 'advance main')
    }
    const newBase = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/remotes/origin/main', newBase)
    git('checkout', 'pr')
    const rebase = () => {
      git('rebase', newBase)
      return git('rev-parse', 'HEAD')
    }
    return { root, git, oldBase, oldHead, newBase, dropped, rebase }
  }
  const proof = (h, newHead, runner = run) =>
    verifyRebasedRange(
      h.root,
      {
        oldBase: h.oldBase,
        oldHead: h.oldHead,
        newBase: h.newBase,
        newHead,
      },
      runner
    )
  function queue(h, { failRange = false } = {}) {
    const receipts = [],
      pushes = [],
      refreshes = [],
      merges = []
    let remote = h.oldHead
    const runner = (bin, args, cwd, options) => {
      if (bin === 'bash') {
        refreshes.push(args)
        const head = h.git('rev-parse', 'HEAD')
        return {
          status: 0,
          out:
            'RATCHET_REFRESH_RECEIPT ' +
            JSON.stringify({ baseSha: h.newBase, preFoldSha: head, postFoldSha: head }),
          err: '',
        }
      }
      if (args[0] === 'fetch') return { status: 0, out: '', err: '' }
      if (args[0] === 'ls-remote')
        return {
          status: 0,
          out: `${args.at(-1).endsWith('/main') ? h.newBase : remote}\t${args.at(-1)}`,
          err: '',
        }
      if (args[0] === 'push') {
        pushes.push(args)
        remote = h.git('rev-parse', 'HEAD')
        return { status: 0, out: '', err: '' }
      }
      if (failRange && args.includes('range-diff'))
        return { status: 1, out: '', err: 'fixture command failure' }
      return run(bin, args, cwd, options)
    }
    const code = executeQueue(parseArgs(['--pr', '1']), {
      laneStore: new LaneStore({ path: join(h.root, 'lane/state.json') }),
      acquireMergeSafety: () => ({ release() {} }),
      optimisticPolicyEnabled: () => false,
      root: h.root,
      run: runner,
      toolIdentity: () => ({ ok: true }),
      mainHealth: () => ({ ok: true }),
      preflight: () => ({ ok: true, branch: 'pr', base: 'main', worktree: h.root }),
      merge: () => {
        merges.push(true)
        return { status: 0, out: '', err: '' }
      },
      writeReceipt: (r) => receipts.push(r),
    })
    return { code, receipts, pushes, refreshes, merges }
  }
  it('allows a dropped commit already in main and binds the reason to the queue receipt', () => {
    const h = history()
    const result = queue(h)
    expect(result.code).toBe(0)
    expect(result.pushes).toHaveLength(1)
    const receipt = result.receipts[0]
    expect(receipt.rangeProof.mode).toBe('base-contained-drops')
    expect(receipt.rangeProof.dropped[0].commit).toBe(h.dropped)
    expect(receipt.rangeProof.dropped[0].reason).toContain('reverse-applies independently')
    expect(receipt.rangeProof.projectedTree).toBe(h.git('rev-parse', 'HEAD^{tree}'))
    expect(receipt.rangeProof.newHead).toBe(receipt.rangeDiffHead)
    expect(receipt.rangeProof.commands.every((c) => c.status === 0)).toBe(true)
  })
  it('stops when a dropped commit is absent from main, even if all remaining rows are unchanged', () => {
    const h = history({ contained: false })
    h.git('checkout', '-b', 'bad', h.newBase)
    h.git('cherry-pick', h.oldHead)
    const result = proof(h, h.git('rev-parse', 'HEAD'))
    expect(result.rangeDiff).toContain(' < ')
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('apply')
  })
  it('stops a commit/revert pair dropped despite identical net effect: each drop needs base evidence', () => {
    const h = history({ pair: true })
    h.git('checkout', '-b', 'bad', h.newBase)
    h.git('cherry-pick', h.oldHead)
    expect(h.git('diff', h.oldBase, h.oldHead, '--', 'drop.txt')).toBe('')
    const result = proof(h, h.git('rev-parse', 'HEAD'))
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('apply')
  })
  it('stops range-diff command failure before refresh, push or merge', () => {
    const h = history()
    const result = queue(h, { failRange: true })
    expect(result.code).toBe(1)
    expect(result.refreshes).toEqual([])
    expect(result.pushes).toEqual([])
    expect(result.merges).toEqual([])
  })
  it('accepts ordinary unchanged commits with the full net projection', () => {
    const h = history({ contained: false })
    const result = proof(h, h.rebase())
    expect(result.ok).toBe(true)
    expect(result.evidence.mode).toBe('unchanged')
  })
  it('identifies the exact missing commit and Git subcommand', () => {
    const h = history({ contained: false })
    const missing = '0'.repeat(40)
    const result = proof(h, missing)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('"rev-parse" "--verify"')
    expect(result.reason).toContain(`${missing}^{commit}`)
    expect(result.reason).toMatch(
      /git "--git-dir" "[^"]+proof\.git" "-c" "core\.attributesFile=\/dev\/null" "-c" "merge\.renormalize=false" "rev-parse" "--verify" /
    )
    expect(result.reason).toContain('stderr:')
    expect(result.evidence.commands.at(-1).status).not.toBe(0)
  })
  it.each(['stdout', 'stderr', 'empty'])('bounds and labels %s failure output', (stream) => {
    const h = history({ contained: false })
    const head = h.rebase()
    const result = proof(h, head, (bin, args, cwd, options) =>
      args.includes('--verify')
        ? {
            status: 1,
            out: stream === 'stdout' ? 'x'.repeat(10000) : '',
            err: stream === 'stderr' ? 'e'.repeat(10000) : '',
          }
        : run(bin, args, cwd, options)
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('"rev-parse" "--verify"')
    expect(result.reason).toContain(`${h.oldBase}^{commit}`)
    expect(result.reason).toContain('stdout:')
    expect(result.reason).toContain('stderr:')
    expect(result.reason).toContain(stream === 'empty' ? '(empty)' : '[truncated]')
    expect(result.reason.length).toBeLessThan(5000)
    if (stream !== 'empty') {
      const char = stream === 'stdout' ? 'x' : 'e'
      expect(result.reason).toContain(`${stream}: ${char.repeat(2048)} [truncated]`)
      expect(result.reason).not.toContain(char.repeat(2049))
      expect(result.reason).toContain(`${stream === 'stdout' ? 'stderr' : 'stdout'}: (empty)`)
    }
  })
  it.each(['stdout', 'stderr'])(
    'preserves exactly 2048 characters of %s without truncation',
    (stream) => {
      const h = history({ contained: false })
      const text = 'x'.repeat(2048)
      const result = proof(h, h.oldHead, (bin, args, cwd, options) =>
        args.includes('--verify')
          ? {
              status: 1,
              out: stream === 'stdout' ? text : '',
              err: stream === 'stderr' ? text : '',
            }
          : run(bin, args, cwd, options)
      )
      expect(result.ok).toBe(false)
      expect(result.reason).toContain(`${stream}: ${text}`)
      expect(result.reason).not.toContain('[truncated]')
    }
  )
  it.each(['stdout', 'stderr'])('marks %s truncation at 2049 characters', (stream) => {
    const h = history({ contained: false })
    const text = 'x'.repeat(2048) + '!'
    const result = proof(h, h.oldHead, (bin, args, cwd, options) =>
      args.includes('--verify')
        ? { status: 1, out: stream === 'stdout' ? text : '', err: stream === 'stderr' ? text : '' }
        : run(bin, args, cwd, options)
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toContain(`${stream}: ${'x'.repeat(2048)} [truncated]`)
    expect(result.reason).not.toContain(text)
  })
  it.each(['add', 'binary', 'mode', 'rename', 'late-nul'])(
    'rejects %s in dropped commits',
    (special) => {
      const h = history({ special })
      const result = proof(h, h.rebase())
      expect(result.ok).toBe(false)
      expect(result.reason).toMatch(/special|binary|non-text/)
    }
  )
  it('rejects changed (!) and introduced (>) commits', () => {
    const h = history()
    const head = h.rebase()
    writeFileSync(join(h.root, 'keep.txt'), 'unauthorized edit\n')
    h.git('add', '.')
    h.git('commit', '--amend', '--no-edit')
    expect(proof(h, h.git('rev-parse', 'HEAD')).ok).toBe(false)
    h.git('checkout', '--detach', head)
    writeFileSync(join(h.root, 'extra.txt'), 'unauthorized new commit\n')
    h.git('add', '.')
    h.git('commit', '-m', 'introduced')
    expect(proof(h, h.git('rev-parse', 'HEAD')).ok).toBe(false)
  })
  it.each(['empty', 'truncated', 'unknown', 'duplicate'])('rejects %s range output', (kind) => {
    const h = history()
    const head = h.rebase()
    const runner = (bin, args, cwd, options) => {
      const result = run(bin, args, cwd, options)
      if (args.includes('range-diff')) {
        const rows = result.out.trim().split('\n')
        result.out =
          kind === 'empty'
            ? ''
            : kind === 'truncated'
              ? rows[0] + '\n'
              : kind === 'duplicate'
                ? result.out + rows[0] + '\n'
                : result.out + 'unknown line\n'
      }
      return result
    }
    expect(proof(h, head, runner).ok).toBe(false)
  })
  it('refuses a projection mismatch even when range-diff reports unchanged rows', () => {
    const h = history({ contained: false })
    const head = h.rebase()
    const runner = (bin, args, cwd, options) => {
      const result = run(bin, args, cwd, options)
      if (args.includes('merge-tree')) result.out = h.git('rev-parse', `${h.oldBase}^{tree}`) + '\n'
      return result
    }
    const result = proof(h, head, runner)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('projection')
    expect(result.rangeDiff).not.toContain(' < ')
  })
})

describe('native range proof adversarial histories', () => {
  const roots = []
  afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))
  function repo() {
    const root = mkdtempSync(join(tmpdir(), 'queue-range-adversarial-'))
    roots.push(root)
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'fixture@example.invalid')
    git('config', 'user.name', 'Fixture')
    const write = (name, content) => writeFileSync(join(root, name), content)
    const commit = (subject) => {
      git('add', '.')
      git('commit', '-qm', subject)
      return git('rev-parse', 'HEAD')
    }
    write('a.txt', 'a0\n')
    write('b.txt', 'b0\n')
    const base = commit('base')
    return { root, git, write, commit, base }
  }
  it('reports a real stdout-only merge-tree conflict after a successful rebase', () => {
    const r = repo()
    r.git('checkout', '-qb', 'side')
    r.write('b.txt', 'absorbed side change\n')
    const side = r.commit('side')
    r.git('checkout', '-qb', 'pr', r.base)
    r.write('keep.txt', 'keep change\n')
    r.commit('keep')
    r.git('merge', '-q', '--no-ff', '-m', 'merge side', side)
    // A merge-only edit disappears on rebase but must remain in the net proof.
    r.write('a.txt', 'merge-only edit\n')
    r.git('add', '.')
    r.git('commit', '--amend', '--no-edit')
    const oldHead = r.git('rev-parse', 'HEAD')
    r.git('checkout', '-q', 'main')
    r.git('cherry-pick', '--no-commit', side)
    r.commit('absorbed side in main')
    r.write('a.txt', 'new base edit\n')
    const newBase = r.commit('advance base')
    r.git('checkout', '-q', 'pr')
    r.git('rebase', newBase)
    const newHead = r.git('rev-parse', 'HEAD')
    const refs = r.git('show-ref')
    const index = readFileSync(join(r.root, '.git/index'))
    const result = verifyRebasedRange(r.root, { oldBase: r.base, oldHead, newBase, newHead })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('"merge-tree" "--write-tree"')
    expect(result.reason).toContain(`--merge-base=${r.base}`)
    expect(result.reason).toContain(newBase)
    expect(result.reason).toContain(oldHead)
    expect(result.reason).toContain('stderr: (empty)')
    expect(result.reason).toMatch(/stdout:.*[\s\S]*100644 .*a\.txt/)
    expect(result.evidence.commands.at(-1).status).toBe(1)
    expect(result.evidence.commands.at(-1).stderrSha256).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
    expect(r.git('show-ref')).toBe(refs)
    expect(readFileSync(join(r.root, '.git/index'))).toEqual(index)
    expect(r.git('status', '--porcelain')).toBe('')
  })
  it('keeps range-diff date order when a side commit predates its parent', () => {
    const r = repo()
    let timestamp = '2026-10-01T00:00:00Z'
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: r.root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_COMMITTER_DATE: timestamp, GIT_AUTHOR_DATE: timestamp },
      }).trim()
    const commit = (subject, date) => {
      timestamp = date
      git('add', '.')
      git('commit', '-qm', subject)
      return git('rev-parse', 'HEAD')
    }
    git('checkout', '-qb', 'pr')
    r.write('x.txt', 'X\n')
    const x = commit('X', '2026-10-01T00:00:00Z')
    r.write('y.txt', 'Y\n')
    const y = commit('Y', '2026-10-02T00:00:00Z')
    git('checkout', '-qb', 'side', x)
    r.write('z.txt', 'Z\n')
    const z = commit('Z skew older than parent', '2026-09-30T00:00:00Z')
    git('checkout', '-q', 'pr')
    timestamp = '2026-10-03T00:00:00Z'
    git('merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    r.write('p.txt', 'P\n')
    const oldHead = commit('P', '2026-10-04T00:00:00Z')
    git('checkout', '-q', 'main')
    r.write('main.txt', 'new base\n')
    const newBase = commit('M', '2026-10-05T00:00:00Z')
    git('checkout', '-q', 'pr')
    git('rebase', newBase)
    const newHead = git('rev-parse', 'HEAD')
    const range = `${r.base}..${oldHead}`
    expect(git('rev-list', '--reverse', '--no-merges', range).split('\n')).not.toEqual([
      x,
      z,
      y,
      oldHead,
    ])
    expect(git('rev-list', '--reverse', '--no-merges', '--date-order', range).split('\n')).toEqual([
      x,
      z,
      y,
      oldHead,
    ])
    const result = verifyRebasedRange(r.root, { oldBase: r.base, oldHead, newBase, newHead })
    expect(result.ok).toBe(true)
    expect(result.evidence.mode).toBe('unchanged')
    // Rows are emitted by new index; match the old date-order index explicitly.
    expect(
      result.rangeDiff
        .trim()
        .split('\n')
        .find((row) => /^2:/.test(row))
    ).toContain(z)
  })
  it.each([false, true])('preserves merge-from-main behavior, evil merge=%s', (evil) => {
    const r = repo()
    r.git('checkout', '-qb', 'pr')
    r.write('a.txt', 'a1\n')
    r.commit('P1')
    r.git('checkout', '-q', 'main')
    r.write('b.txt', 'b1\n')
    const oldBase = r.commit('M1')
    r.git('checkout', '-q', 'pr')
    r.git('merge', '-q', '--no-ff', '--no-commit', 'main')
    if (evil) r.write('evil.txt', 'merge-only unauthorized content\n')
    r.commit('merge main')
    r.write('kept.txt', 'kept\n')
    const oldHead = r.commit('P2')
    r.git('checkout', '-q', 'main')
    r.write('advance.txt', 'main advances\n')
    const newBase = r.commit('M2')
    r.git('checkout', '-q', 'pr')
    r.git('rebase', newBase)
    const newHead = r.git('rev-parse', 'HEAD')
    const indexBefore = readFileSync(join(r.root, '.git/index'))
    const result = verifyRebasedRange(r.root, { oldBase, oldHead, newBase, newHead })
    expect(result.ok).toBe(!evil)
    expect(unchangedRangeDiff(result.rangeDiff)).toBe(true)
    expect(readFileSync(join(r.root, '.git/index'))).toEqual(indexBefore)
    if (evil) expect(result.reason).toContain('projection')
    else expect(result.evidence.mode).toBe('unchanged')
  })
  it('proves multiple drops independently when one main squash absorbs both', () => {
    const r = repo()
    const oldBase = r.base
    r.git('checkout', '-qb', 'pr')
    r.write('a.txt', 'a1\n')
    const first = r.commit('A1')
    r.write('b.txt', 'b1\n')
    const second = r.commit('A2')
    r.write('kept.txt', 'kept\n')
    const oldHead = r.commit('K')
    r.git('checkout', '-q', 'main')
    r.git('cherry-pick', '--no-commit', first, second)
    const newBase = r.commit('squash A1+A2')
    r.git('checkout', '-q', 'pr')
    r.git('rebase', newBase)
    const newHead = r.git('rev-parse', 'HEAD')
    const result = verifyRebasedRange(r.root, { oldBase, oldHead, newBase, newHead })
    expect(result.ok).toBe(true)
    expect(result.evidence.dropped.map((drop) => drop.commit)).toEqual([first, second])
    expect(
      result.evidence.dropped.every((drop) => drop.restoredTree === result.evidence.baseTree)
    ).toBe(true)
  })
  it('rejects custom merge attributes', () => {
    const r = repo()
    r.write('.gitattributes', '*.txt merge=union\n')
    const oldBase = r.commit('custom attributes')
    r.git('checkout', '-qb', 'pr')
    r.write('a.txt', 'a1\n')
    const oldHead = r.commit('P')
    r.git('checkout', '-q', 'main')
    r.write('b.txt', 'b1\n')
    const newBase = r.commit('M')
    r.git('checkout', '-q', 'pr')
    r.git('rebase', newBase)
    const result = verifyRebasedRange(r.root, {
      oldBase,
      oldHead,
      newBase,
      newHead: r.git('rev-parse', 'HEAD'),
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('unsupported merge attributes')
  })
  it('rejects an ambiguous criss-cross merge base', () => {
    const r = repo()
    r.git('checkout', '-qb', 'pr')
    r.write('a.txt', 'a1\n')
    const a = r.commit('A')
    r.git('checkout', '-q', 'main')
    r.write('b.txt', 'b1\n')
    const b = r.commit('B')
    r.git('checkout', '-q', 'pr')
    r.git('merge', '-q', '--no-ff', '-m', 'merge B into A', b)
    const oldHead = r.git('rev-parse', 'HEAD')
    r.git('checkout', '-q', 'main')
    r.git('merge', '-q', '--no-ff', '-m', 'merge A into B', a)
    const newBase = r.git('rev-parse', 'HEAD')
    expect(r.git('merge-base', '--all', oldHead, newBase).split('\n').sort()).toEqual([a, b].sort())
    const result = verifyRebasedRange(r.root, { oldBase: a, oldHead, newBase, newHead: newBase })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('ambiguous or changed merge base')
  })
  it('rejects a real merge-tree conflict even when the retained patch is unchanged', () => {
    const r = repo()
    r.write('a.txt', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n')
    const oldBase = r.commit('spaced contexts')
    r.git('checkout', '-qb', 'pr')
    const update = (at, text) => {
      const lines = readFileSync(join(r.root, 'a.txt'), 'utf8').split('\n')
      lines[at] = text
      r.write('a.txt', lines.join('\n'))
    }
    update(2, 'PR A')
    const first = r.commit('A')
    update(30, 'PR K')
    const oldHead = r.commit('K')
    r.git('checkout', '-q', 'main')
    r.git('cherry-pick', '--no-commit', first)
    r.commit('absorbed A')
    update(30, 'main conflicting K')
    const newBase = r.commit('conflicting base')
    r.git('checkout', '-qb', 'forged')
    r.write('kept.txt', 'kept\n')
    // Control only the range rows to isolate the later conflict gate. Histories,
    // drop roundtrip and merge-tree conflict are real native Git operations.
    const newHead = r.commit('forged resolved head')
    const runner = (bin, args, cwd, options) => {
      const result = run(bin, args, cwd, options)
      if (args.includes('range-diff'))
        result.out = `1: ${first} < -: ${'-'.repeat(40)} A\n2: ${oldHead} = 1: ${newHead} K\n`
      return result
    }
    const result = verifyRebasedRange(r.root, { oldBase, oldHead, newBase, newHead }, runner)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('failed (1)')
    expect(
      result.evidence.commands.some(
        (command) => command.args.includes('merge-tree') && command.status === 1
      )
    ).toBe(true)
  })
})
