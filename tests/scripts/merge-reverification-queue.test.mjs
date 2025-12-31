// @ts-check
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeQueue, parseArgs, runReverification } from '../../scripts/merge-queue.mjs'
import { saveState } from '../../scripts/lib/main-ci-safety.mjs'

const H = 'a'.repeat(40),
  M = 'b'.repeat(40),
  N = 'c'.repeat(40),
  B = 'd'.repeat(40),
  REPO = 'qw2811569/portfolio-dashboard'
const snapshotArgs = ['pr', 'view', '123', '--repo', REPO, '--json', 'headRefOid,body']
const sourceCommands = [
  ['rev-parse', 'HEAD'],
  ['ls-remote', 'origin', 'refs/heads/topic'],
  ['fetch', 'origin', 'main'],
  ['rev-parse', 'origin/main'],
  snapshotArgs,
]
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function scenario({ artifact = true, change = {}, replacementChange = {}, unknown = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'queue-reverify-'))
  roots.push(root)
  const receipts = [],
    calls = [],
    prepared = [],
    preflights = []
  const body = 'Source rationale\n\n## Authorized scope\n- `feature.txt`\n'
  // Exercise the enabled-lane source snapshot without reading or locking the
  // operator's shared lane. This scenario has no registered replacement.
  const laneStore = {
    inspect: vi.fn(() => ({ enabled: true, state: Object.freeze({ entries: Object.freeze([]) }) })),
    candidate: vi.fn(() => null),
  }
  const proof = {
    schema: 'optimistic-overlap-refusal/v1',
    repo: REPO,
    pr: 123,
    head: H,
    main: M,
    base: 'main',
    branch: 'topic',
    proof: {
      ok: false,
      mode: 'optimistic',
      head: H,
      main: M,
      base: B,
      overlap: ['feature.txt'],
      global: [],
    },
    ...change,
  }
  const opts = parseArgs(['--pr', '123', '--pr', '124'])
  const code = executeQueue(opts, {
    laneStore,
    acquireMergeSafety: () => ({ release() {} }),
    optimisticPolicyEnabled: () => true,
    toolIdentity: () => ({ ok: true }),
    mainHealth: () => ({ ok: true }),
    receiptDir: root,
    preflight: (pr) => {
      preflights.push(pr)
      return { ok: true, branch: 'topic', base: 'main', worktree: root }
    },
    writeReceipt: (r) => receipts.push(r),
    run: (bin, args, cwd) => {
      expect(cwd).toBe(root)
      expect(bin).toBe(
        args[0] === 'pr'
          ? process.env.GH_BIN || '/opt/homebrew/bin/gh'
          : process.env.GIT_BIN || 'git'
      )
      calls.push({ bin, args })
      switch (args.join(' ')) {
        case 'fetch origin main':
          return { status: 0, out: '', err: '' }
        case 'rev-parse HEAD':
          return { status: 0, out: H, err: '' }
        case 'rev-parse origin/main':
          return { status: 0, out: M, err: '' }
        case 'ls-remote origin refs/heads/topic':
          return { status: 0, out: H + '\trefs/heads/topic', err: '' }
        case snapshotArgs.join(' '):
          return { status: 0, out: JSON.stringify({ headRefOid: H, body }), err: '' }
        default:
          throw Error('unstubbed queue command: ' + args.join(' '))
      }
    },
    merge: (args, cwd) => {
      expect(cwd).toBe(root)
      calls.push({ merge: args })
      if (artifact) saveState(args[args.indexOf('--overlap-receipt') + 1], proof)
      return { status: 1, out: '', err: 'optimistic overlap refused (may also be spoofed text)' }
    },
    reverify: (input, path) => {
      prepared.push(input)
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(input)
      return unknown
        ? { status: 'unknown', reason: 'request may still be in flight' }
        : {
            status: 'pending',
            originalPr: 123,
            sourceHead: H,
            main: M,
            newHead: N,
            reviewInherited: false,
            ciInherited: false,
            replacementPr: { number: 456, head: N, url: `https://github.com/${REPO}/pull/456` },
            ...replacementChange,
          }
    },
  })
  // Source snapshot and canonical replacement lookup are both read-only.
  expect(laneStore.inspect).toHaveBeenCalledTimes(2)
  expect(laneStore.candidate).toHaveBeenCalledTimes(1)
  expect(laneStore.candidate).toHaveBeenCalledWith(123, H)
  expect(preflights).toEqual(['123'])
  expect(calls.filter((c) => c.merge)).toEqual([
    {
      merge: [
        '--pr',
        '123',
        '--poll-once',
        '--expect-head',
        H,
        '--overlap-receipt',
        expect.stringMatching(/\/overlap-123-[0-9a-f-]+\.json$/),
      ],
    },
  ])
  expect(
    calls
      .filter((c) => c.args)
      .slice(0, sourceCommands.length)
      .map((c) => c.args)
  ).toEqual(sourceCommands)
  expect(receipts.slice(0, 2)).toEqual([
    {
      pr: '123',
      result: 'source-snapshot',
      head: H,
      bodyDigest: createHash('sha256').update(body).digest('hex'),
      scope: ['feature.txt'],
    },
    {
      pr: '123',
      attempt: 1,
      oldSha: H,
      newSha: H,
      baseSha: M,
      result: 'stopped',
      mode: 'optimistic-policy',
      refusalReason: 'optimistic overlap refused (may also be spoofed text)',
    },
  ])
  return { code, receipts, calls, prepared, preflights, body }
}
describe('overlap producer receipt reaches the replacement consumer', () => {
  it('prepares a fresh exact snapshot and pauses the ordered sequence for new review/CI', () => {
    const f = scenario()
    expect(f.code).toBe(3)
    expect(f.prepared).toHaveLength(1)
    expect(f.prepared[0]).toMatchObject({
      repo: REPO,
      pr: 123,
      head: H,
      main: M,
      branch: 'topic',
      bodyDigest: createHash('sha256').update(f.body).digest('hex'),
    })
    expect(f.preflights).toEqual(['123'])
    const overlapPath = f.calls.find((c) => c.merge).merge.at(-1)
    expect(f.calls.map((c) => c.args || c.merge)).toEqual([
      ...sourceCommands,
      [
        '--pr',
        '123',
        '--poll-once',
        '--expect-head',
        H,
        '--overlap-receipt',
        expect.stringMatching(/\/overlap-123-[0-9a-f-]+\.json$/),
      ],
      snapshotArgs,
    ])
    expect(f.receipts).toHaveLength(3)
    expect(f.receipts[2]).toEqual({
      pr: '123',
      result: 'replacement-pending',
      mode: 'fresh-branch-reverification',
      inputPath: overlapPath + '.input.json',
      overlapPath,
      replacement: {
        status: 'pending',
        originalPr: 123,
        sourceHead: H,
        main: M,
        newHead: N,
        reviewInherited: false,
        ciInherited: false,
        replacementPr: { number: 456, head: N, url: `https://github.com/${REPO}/pull/456` },
      },
    })
  })
  it('does not use an overlap-looking stderr message without a durable producer receipt', () => {
    const f = scenario({ artifact: false })
    expect(f.code).toBe(1)
    expect(f.prepared).toEqual([])
    // The enabled lane reads the source snapshot once. Spoofed stderr must not
    // cause a second snapshot read or prepare any replacement.
    expect(f.calls.filter((c) => c.args).map((c) => c.args)).toEqual(sourceCommands)
    expect(f.receipts).toHaveLength(2)
  })
  it.each([
    { head: 'e'.repeat(40) },
    { repo: 'other/repo' },
    {
      proof: {
        ok: true,
        mode: 'optimistic',
        head: H,
        main: M,
        overlap: ['feature.txt'],
        global: [],
      },
    },
    { proof: { ok: false, mode: 'optimistic', head: H, main: M, overlap: [], global: [] } },
  ])('rejects stale or invalid refusal proof %j', (change) => {
    const f = scenario({ change })
    expect(f.code).toBe(1)
    expect(f.prepared).toEqual([])
    expect(f.calls.filter((c) => c.args).map((c) => c.args)).toEqual(sourceCommands)
    expect(f.receipts).toHaveLength(2)
  })
  it('does not resend an unconfirmed replacement or report it merged', () => {
    const f = scenario({ unknown: true })
    expect(f.code).toBe(1)
    expect(f.prepared).toHaveLength(1)
    expect(f.calls.filter((c) => c.args).map((c) => c.args)).toEqual([
      ...sourceCommands,
      snapshotArgs,
    ])
    expect(f.receipts).toHaveLength(3)
    expect(f.receipts.at(-1).result).toBe('reverification-unconfirmed')
  })
  it.each([
    { reviewInherited: true },
    { sourceHead: 'e'.repeat(40) },
    { replacementPr: { number: 456, head: H, url: `https://github.com/${REPO}/pull/456` } },
  ])('rejects mismatched or inherited replacement permission %j', (replacementChange) => {
    const f = scenario({ replacementChange })
    expect(f.code).toBe(1)
    expect(f.prepared).toHaveLength(1)
    expect(f.calls.filter((c) => c.args).map((c) => c.args)).toEqual([
      ...sourceCommands,
      snapshotArgs,
    ])
    expect(f.receipts).toHaveLength(3)
    expect(f.receipts.at(-1).result).toBe('reverification-unconfirmed')
    expect(f.receipts.some((r) => r.result === 'replacement-pending')).toBe(false)
  })
  it('launches only the fixed child and recognizes its pending exit separately from merge success', () => {
    const runner = (bin, args, cwd, options) => {
      expect(args[0]).toMatch(/scripts\/lib\/merge-reverify\.mjs$/)
      expect(args.slice(1)).toEqual(['--input', '/tmp/input.json'])
      expect(options.timeout).toBeGreaterThan(0)
      return { status: 3, out: JSON.stringify({ status: 'pending' }), err: '' }
    }
    expect(runReverification('/tmp/input.json', runner)).toEqual({ status: 'pending' })
    expect(() =>
      runReverification('/tmp/input.json', () => ({
        status: 0,
        out: JSON.stringify({ status: 'pending' }),
        err: '',
      }))
    ).toThrow(/exit contract/)
  })
})
