// @ts-check
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { legacyMergeToolsRoot } from './helpers/legacy-merge-tools.mjs'

import { executeQueue, parseArgs } from '../../scripts/merge-queue.mjs'
import { SAFETY_TOOL_FILES } from '../../scripts/lib/main-ci-safety.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const repo = 'qw2811569/portfolio-dashboard'
const head = 'a'.repeat(40)
const main = 'b'.repeat(40)
const snapshotArgs = ['pr', 'view', '123', '--repo', repo, '--json', 'headRefOid,body']
// The snapshot must satisfy both strict JSON and the real Authorized scope parser.
// A scope declaration is not review approval; admission still belongs to the shared gate.
const sourceBody = [
  '## Authorized scope',
  '- `tests/scripts/optimistic-merge-entrypoints.test.mjs` — repair exact-head queue fixtures and retain fail-closed snapshot coverage',
].join('\n')
const sourceSnapshot = JSON.stringify({ headRefOid: head, body: sourceBody })
const snapshotCommands = [
  ['rev-parse', 'HEAD'],
  ['ls-remote', 'origin', 'refs/heads/feature'],
  ['fetch', 'origin', 'main'],
  ['rev-parse', 'origin/main'],
  snapshotArgs,
]

function exactHeadScenario(code, snapshot = { status: 0, out: sourceSnapshot, err: '' }) {
  const root = mkdtempSync(join(tmpdir(), 'optimistic-entrypoint-'))
  roots.push(root)
  const commands = [],
    merges = [],
    receipts = [],
    healthChecks = []
  // Explicitly model an enabled lane with no registered replacement. Never read
  // the operator's shared lane, and never disable the source snapshot consumer.
  const laneStore = {
    inspect: vi.fn(() => ({ enabled: true, state: Object.freeze({ entries: Object.freeze([]) }) })),
    candidate: vi.fn(() => null),
  }
  const status = executeQueue(parseArgs(['--pr', '123', '--repo', repo]), {
    laneStore,
    receiptDir: join(root, '.tmp/merge-policy'),
    acquireMergeSafety: () => ({ release() {} }),
    toolIdentity: () => ({ ok: true }),
    optimisticPolicyEnabled: () => true,
    preflight: () => ({ ok: true, branch: 'feature', base: 'main', worktree: '/fixture' }),
    run: (_bin, args, cwd) => {
      expect(cwd).toBe('/fixture')
      commands.push(args)
      // Match the actual producer command, not every gh read or non-ls-remote
      // command. Unknown commands must not silently become successful SHA reads.
      switch (args.join(' ')) {
        case 'rev-parse HEAD':
          return { status: 0, out: head, err: '' }
        case 'ls-remote origin refs/heads/feature':
          return { status: 0, out: `${head}\trefs/heads/feature`, err: '' }
        case 'fetch origin main':
          return { status: 0, out: '', err: '' }
        case 'rev-parse origin/main':
          return { status: 0, out: main, err: '' }
        case snapshotArgs.join(' '):
          return snapshot
        default:
          throw new Error(`unstubbed queue command: ${args.join(' ')}`)
      }
    },
    mainHealth: (input) => {
      healthChecks.push(input)
      return { ok: true }
    },
    merge: (args, cwd) => {
      expect(cwd).toBe('/fixture')
      merges.push(args)
      return {
        status: code,
        out: '',
        err: code ? 'optimistic overlap refused; rebase and reverify' : '',
      }
    },
    writeReceipt: (receipt) => receipts.push(receipt),
  })
  return { status, commands, merges, receipts, healthChecks, laneStore }
}

describe('activated policy entrypoints', () => {
  it.each(['merge-pr', 'merge-queue', 'merge-batch'])(
    '%s refuses a shared pause before any remote mutation',
    (tool) => {
      const root = legacyMergeToolsRoot()
      roots.push(root)
      const state = join(root, 'safety.json'),
        manifest = join(root, 'batch.json')
      writeFileSync(
        state,
        JSON.stringify({
          schema: 'main-ci-safety/v1',
          repo,
          phase: 'PAUSED',
          baseline: head,
          pending: {},
          events: [],
        })
      )
      writeFileSync(
        manifest,
        JSON.stringify({
          repo,
          batch: 'pause-witness',
          members: [
            { pr: 1, head, reviewEvidence: join(root, 'review-a.md') },
            { pr: 2, head: 'b'.repeat(40), reviewEvidence: join(root, 'review-b.md') },
          ],
        })
      )
      const git = join(root, 'git.sh'),
        gh = join(root, 'gh.sh')
      writeFileSync(
        git,
        '#!/bin/sh\nif [ "$1" = remote ]; then echo git@github.com:qw2811569/portfolio-dashboard.git; exit 0; fi\nexit 91\n',
        { mode: 0o755 }
      )
      writeFileSync(gh, '#!/bin/sh\necho unexpected-gh >&2\nexit 91\n', { mode: 0o755 })
      const args =
        tool === 'merge-batch'
          ? ['--manifest', manifest, '--state', join(root, 'batch-state.json'), '--execute']
          : ['--pr', '999999']
      const result = spawnSync(process.execPath, [join(root, `scripts/${tool}.mjs`), ...args], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, MERGE_SAFETY_STATE: state, GH_BIN: gh, GIT_BIN: git },
      })
      expect(result.status, result.stderr).toBe(tool === 'merge-pr' ? 4 : 1)
      expect(result.stderr).toContain('main safety is paused')
    }
  )

  it('real worktrees resolve the same git-common-dir journal', () => {
    const root = mkdtempSync(join(tmpdir(), 'shared-merge-journal-'))
    roots.push(root)
    const first = join(root, 'first'),
      second = join(root, 'second')
    const git = (args) => {
      const result = spawnSync('git', args, { encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
    }
    git(['init', '--quiet', '-b', 'main', first])
    git(['-C', first, 'config', 'user.name', 'Witness'])
    git(['-C', first, 'config', 'user.email', 'witness@example.invalid'])
    writeFileSync(join(first, 'stub.txt'), 'witness')
    git(['-C', first, 'add', 'stub.txt'])
    git(['-C', first, 'commit', '-m', 'initial'])
    git(['-C', first, 'worktree', 'add', '--detach', second, 'HEAD'])
    const paths = [first, second].map((tree) => {
      for (const path of SAFETY_TOOL_FILES) {
        mkdirSync(dirname(join(tree, path)), { recursive: true })
        cpSync(resolve(path), join(tree, path))
      }
      const lib = join(tree, 'scripts/lib/main-ci-safety.mjs')
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {defaultStatePath} from ${JSON.stringify(lib)}; console.log(defaultStatePath())`,
        ],
        { encoding: 'utf8' }
      )
      expect(child.status, child.stderr).toBe(0)
      return child.stdout.trim()
    })
    expect(paths[0]).toBe(paths[1])
    expect(paths[0]).toBe(join(first, '.git/jcv-main-safety.json'))
  })

  it.each([0, 1])(
    'queue hands the exact head to the shared gate, and never rewrites branches (gate exit %s)',
    (code) => {
      const { status, commands, merges, receipts, healthChecks, laneStore } =
        exactHeadScenario(code)
      expect(status).toBe(code)
      expect(merges).toHaveLength(1)
      expect(merges[0]).toEqual([
        '--pr',
        '123',
        '--repo',
        repo,
        '--poll-once',
        '--expect-head',
        head,
        '--overlap-receipt',
        expect.stringMatching(/\.tmp\/merge-policy\/overlap-123-[0-9a-f-]+\.json$/),
      ])
      expect(commands).toEqual(snapshotCommands)
      expect(commands.some((args) => ['rebase', 'push', 'merge'].includes(args[0]))).toBe(false)
      expect(healthChecks).toEqual([{ sha: main }])
      // Source snapshot and canonical replacement lookup are both read-only.
      expect(laneStore.inspect).toHaveBeenCalledTimes(2)
      expect(laneStore.candidate).toHaveBeenCalledTimes(1)
      expect(laneStore.candidate).toHaveBeenCalledWith(123, head)
      expect(receipts).toHaveLength(2)
      expect(receipts[0]).toEqual({
        pr: '123',
        result: 'source-snapshot',
        head,
        bodyDigest: createHash('sha256').update(sourceBody).digest('hex'),
        scope: ['tests/scripts/optimistic-merge-entrypoints.test.mjs'],
      })
      expect(receipts[1]).toEqual({
        pr: '123',
        attempt: 1,
        oldSha: head,
        newSha: head,
        baseSha: main,
        result: code === 0 ? 'merged' : 'stopped',
        mode: 'optimistic-policy',
        refusalReason: code === 0 ? null : 'optimistic overlap refused; rebase and reverify',
      })
    }
  )

  it.each([
    [
      'unavailable',
      { status: 1, out: sourceSnapshot, err: 'remote unavailable' },
      'source snapshot unavailable',
    ],
    ['empty', { status: 0, out: '', err: '' }, 'source review snapshot'],
    ['bare SHA', { status: 0, out: head, err: '' }, 'source review snapshot'],
    [
      'duplicate key',
      { status: 0, out: `{"headRefOid":"${head}","headRefOid":"${head}","body":""}`, err: '' },
      'source review snapshot',
    ],
    [
      'missing head',
      { status: 0, out: JSON.stringify({ body: '' }), err: '' },
      'source snapshot drift',
    ],
    [
      'missing body',
      { status: 0, out: JSON.stringify({ headRefOid: head }), err: '' },
      'source snapshot drift',
    ],
    [
      'null body',
      { status: 0, out: JSON.stringify({ headRefOid: head, body: null }), err: '' },
      'source snapshot drift',
    ],
    [
      'missing scope',
      { status: 0, out: JSON.stringify({ headRefOid: head, body: '' }), err: '' },
      'PR body is missing "## Authorized scope"',
    ],
    [
      'moved head',
      { status: 0, out: JSON.stringify({ headRefOid: main, body: '' }), err: '' },
      'source snapshot drift',
    ],
  ])(
    'queue refuses a %s source snapshot before the shared merge gate',
    (_name, snapshot, reason) => {
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const { status, commands, merges, receipts, laneStore } = exactHeadScenario(0, snapshot)
        expect(status).toBe(1)
        expect(commands).toEqual(snapshotCommands)
        expect(merges).toEqual([])
        expect(receipts).toEqual([])
        // An invalid source snapshot stops before the canonical replacement lookup.
        expect(laneStore.inspect).toHaveBeenCalledTimes(1)
        expect(laneStore.candidate).not.toHaveBeenCalled()
        expect(stderr.mock.calls.flat().join(' ')).toContain(reason)
        expect(commands.some((args) => ['rebase', 'push', 'merge'].includes(args[0]))).toBe(false)
      } finally {
        stderr.mockRestore()
      }
    }
  )
})
