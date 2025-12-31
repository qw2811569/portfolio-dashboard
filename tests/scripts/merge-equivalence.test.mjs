// @vitest-environment node
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  cpSync,
  chmodSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import {
  assertNoWider,
  assertReproduced,
  assertHookHistory,
  reviewMechanicalReplacement,
} from '../../scripts/lib/merge-equivalence.mjs'
import { laneHash } from '../../scripts/lib/global-path-lane.mjs'
import { verifyRebasedRange } from '../../scripts/merge-queue.mjs'
import { fixture as rawFixture, write, commit } from '../fixtures/raw-number-ratchet/support.mjs'
const roots = []
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })))
function run(bin, args, cwd, opts = {}) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', ...opts })
  return {
    status: r.status ?? 1,
    out: opts.raw ? r.stdout || '' : (r.stdout || '').trim(),
    err: opts.raw ? r.stderr || '' : (r.stderr || '').trim(),
  }
}
function git(cwd, ...args) {
  const r = run('git', args, cwd)
  if (r.status) throw Error(r.err)
  return r.out
}
const key = '1'.repeat(64),
  key2 = '2'.repeat(64)
function doc(counts) {
  const entries = Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([debtKey, count]) => ({ debtKey, count, file: 'src/lib/x.js', family: 'C' })),
    total = entries.reduce((n, e) => n + e.count, 0)
  return JSON.stringify({
    version: 2,
    policyVersion: 'raw-number-ast-v2',
    scope: {},
    fileCoverage: [{ file: 'src/lib/x.js', sourceHash: 'a'.repeat(64) }],
    entries,
    total,
    fileCount: total ? 1 : 0,
    families: { C: total, D: 0, other: 0 },
    perFile: total ? [{ file: 'src/lib/x.js', count: total }] : [],
  })
}
describe('independent mechanical review defenses', () => {
  it('compares every key against BOTH sides; same total cannot move allowance', () => {
    expect(assertNoWider(doc({ [key]: 1 }), doc({ [key]: 2 }), doc({ [key]: 1 })).keys).toBe(1)
    expect(() => assertNoWider(doc({ [key]: 2 }), doc({ [key]: 2 }), doc({ [key]: 1 }))).toThrow(
      /widened/
    )
    expect(() => assertNoWider(doc({ [key]: 1 }), doc({ [key2]: 1 }), doc({ [key]: 1 }))).toThrow(
      /widened/
    )
    expect(() => assertNoWider(doc({ [key]: 1 }), doc({ [key]: 1 }), doc({}))).toThrow(/widened/)
  })
  it('rejects duplicate keys/counts and false summaries, without JSON numeric coercion', () => {
    expect(() =>
      assertNoWider(doc({ [key]: 1 }).replace('"count":1', '"count":true'), doc({}), doc({}))
    ).toThrow()
    expect(() =>
      assertNoWider(doc({ [key]: 1 }).replace('"total":1', '"total":1,"total":0'), doc({}), doc({}))
    ).toThrow(/重複/)
    expect(() =>
      assertNoWider(doc({ [key]: 1 }).replace('"total":1', '"total":2'), doc({}), doc({}))
    ).toThrow(/totals/)
  })
  it('binds both independent native receipts to final blob bytes, IDs and no second fold', () => {
    const ids = { newBase: 'b'.repeat(40), newHead: 'a'.repeat(40) },
      final = 'c'.repeat(40),
      bytes = 'generated\n'
    const a = {
        status: 'verified',
        baseSha: ids.newBase,
        preFoldSha: ids.newHead,
        postFoldSha: final,
        baselineSha256After: laneHash(bytes),
      },
      b = { ...a, preFoldSha: final, foldedPaths: [] }
    expect(() => assertReproduced(a, b, bytes, ids, final)).not.toThrow()
    expect(() =>
      assertReproduced(a, { ...b, baselineSha256After: laneHash('other') }, bytes, ids, final)
    ).toThrow(/bytes differ/)
    expect(() =>
      assertReproduced(a, { ...b, foldedPaths: ['changed'] }, bytes, ids, final)
    ).toThrow(/identity/)
  })
  it('rejects transient executable hook commits before ANY worktree add', () => {
    const root = mkdtempSync(join(tmpdir(), 'lane-hooks-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.name', 'Fixture')
    git(root, 'config', 'user.email', 'fixture@example.invalid')
    git(root, 'config', 'core.hooksPath', '.husky/_')
    write(root, 'safe.txt', 'base\n')
    commit(root, 'base')
    git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', '-b', 'topic')
    const sentinel = join(root, 'SENTINEL')
    for (const name of ['post-commit', 'reference-transaction']) {
      write(root, '.husky/_/' + name, `#!/bin/sh\nprintf invoked >> '${sentinel}'\n`)
      chmodSync(join(root, '.husky/_/' + name), 0o755)
      git(root, 'add', '-f', '.husky/_/' + name)
    }
    git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'transient hook')
    git(root, 'rm', '-r', '.husky')
    git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'remove hook')
    const head = git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', 'main')
    write(root, 'advance.txt', 'main advance\n')
    const main = commit(root, 'advance main')
    git(root, 'checkout', 'topic')
    expect(git(root, 'ls-tree', '-r', head, '--', '.husky/_')).toBe('')
    const calls = []
    const guarded = (args) => {
      calls.push(args)
      const r = run('git', args, root, { raw: true })
      if (r.status) throw Error(r.err)
      return r.out
    }
    let blocked = false
    try {
      assertHookHistory(guarded, main, head)
    } catch (error) {
      expect(error.message).toMatch(/history changes hook/)
      blocked = true
    }
    if (!blocked) {
      const candidate = join(root, 'candidate')
      git(root, 'worktree', 'add', '-b', 'replayed', candidate, head)
      git(candidate, 'rebase', main)
    }
    expect(existsSync(sentinel), 'PR hook must never execute in the worker').toBe(false)
    expect(blocked).toBe(true)
    expect(calls.some((a) => a[0] === 'worktree')).toBe(false)
  })
  it('runs true Git projection plus TWO native generator/checker snapshots (no mocked resolver)', () => {
    const f = rawFixture('export const identity = value => value\n')
    roots.push(f.root)
    const parent = f.root + '.worktrees'
    roots.push(parent)
    write(
      f.root,
      'package.json',
      JSON.stringify({
        type: 'module',
        scripts: {
          'update:raw-number-ratchet': 'node scripts/check-raw-number-ratchet.mjs --update',
          'check:raw-number-ratchet': 'node scripts/check-raw-number-ratchet.mjs',
        },
      })
    )
    write(f.root, 'package-lock.json', JSON.stringify({ packages: {} }))
    git(f.root, 'config', 'core.hooksPath', '.husky/_')
    commit(f.root, 'fixture native CLI')
    const base = git(f.root, 'rev-parse', 'HEAD')
    git(f.root, 'checkout', '-b', 'topic')
    write(f.root, 'feature.txt', 'reviewed patch\n')
    const oldHead = commit(f.root, 'feature')
    git(f.root, 'checkout', 'main')
    write(f.root, 'unrelated.txt', 'main advance\n')
    const main = commit(f.root, 'main')
    git(f.root, 'checkout', 'topic')
    git(f.root, 'rebase', main)
    const next = git(f.root, 'rev-parse', 'HEAD')
    const ids = { oldBase: base, oldHead, newBase: main, newHead: next },
      proof = verifyRebasedRange(f.root, ids, run)
    expect(proof.ok, proof.reason).toBe(true)
    mkdirSync(join(parent, '_shared-deps-main'), { recursive: true })
    symlinkSync(join(f.root, 'node_modules'), join(parent, '_shared-deps-main/node_modules'))
    cpSync(join(f.root, 'package-lock.json'), join(parent, '_shared-deps-main/package-lock.json'))
    let calls = 0
    const native = (bin, args, cwd, opts) => {
      if (bin === 'bash') calls++
      return run(bin, args, cwd, opts)
    }
    const r = reviewMechanicalReplacement(f.root, ids, proof, native)
    expect(r.status, r.reason).toBe('PASS')
    expect(calls).toBe(2)
    expect(r.receipts[0].baselineSha256After).toBe(r.receipts[1].baselineSha256After)
    expect(r.baselineSha256).toBe(
      laneHash(readFileSync(join(f.root, 'config/raw-number-ratchet-baseline.json')))
    )
    expect(git(f.root, 'status', '--porcelain', '--untracked-files=no')).toBe('')
  }, 120000)
})
