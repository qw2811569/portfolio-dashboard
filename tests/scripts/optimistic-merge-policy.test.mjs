// @ts-check
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  assessOptimisticHistory,
  evaluatePathOverlap,
  isGlobalPath,
} from '../../scripts/lib/optimistic-merge-policy.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function graph() {
  const root = mkdtempSync(join(tmpdir(), 'optimistic-merge-'))
  roots.push(root)
  function run(args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout
  }
  run(['init', '-b', 'main'])
  run(['config', 'user.name', 'Test'])
  run(['config', 'user.email', 'test@example.invalid'])
  function commit(file, value) {
    writeFileSync(join(root, file), value)
    run(['add', '.'])
    run(['commit', '-m', `change ${file}`])
    return run(['rev-parse', 'HEAD']).trim()
  }
  commit('a.txt', '1')
  const base = commit('b.txt', '1')
  run(['checkout', '-b', 'pr'])
  const head = commit('a.txt', '2')
  run(['checkout', 'main'])
  return { root, run, commit, head, base }
}

describe('optimistic history and shared registries', () => {
  it('accepts disjoint files without rebasing the exact tested head', () => {
    const f = graph(),
      main = f.commit('b.txt', '2')
    const result = assessOptimisticHistory(f.head, main, f.run)
    expect(result).toMatchObject({
      ok: true,
      base: f.base,
      head: f.head,
      main,
      prPaths: ['a.txt'],
      mainPaths: ['b.txt'],
    })
  })
  it('rejects the same file even when the edits would merge cleanly', () => {
    const f = graph(),
      main = f.commit('a.txt', '1\nnew independent line')
    expect(assessOptimisticHistory(f.head, main, f.run)).toMatchObject({
      ok: false,
      overlap: ['a.txt'],
    })
  })
  it('counts a main modification that was subsequently reverted', () => {
    const f = graph()
    f.commit('a.txt', 'temporary')
    const main = f.commit('a.txt', '1')
    expect(f.run(['diff', '--name-only', f.base, main]).trim()).toBe('')
    expect(assessOptimisticHistory(f.head, main, f.run)).toMatchObject({
      ok: false,
      overlap: ['a.txt'],
    })
  })
  it('counts both sides of a PR rename', () => {
    const f = graph()
    f.run(['checkout', 'pr'])
    f.run(['reset', '--hard', f.base])
    f.run(['mv', 'a.txt', 'renamed.txt'])
    f.run(['commit', '-m', 'PR rename'])
    const head = f.run(['rev-parse', 'HEAD']).trim()
    f.run(['checkout', 'main'])
    const main = f.commit('a.txt', 'main change')
    expect(assessOptimisticHistory(head, main, f.run)).toMatchObject({
      ok: false,
      prPaths: ['a.txt', 'renamed.txt'],
      overlap: ['a.txt'],
    })
  })
  it('includes merge-only resolution paths against every parent', () => {
    const f = graph()
    f.run(['checkout', '-b', 'side'])
    f.commit('b.txt', 'side')
    f.run(['checkout', 'main'])
    f.commit('c.txt', 'main')
    f.run(['merge', '--no-ff', '--no-commit', 'side'])
    const main = f.commit('a.txt', 'merge resolution')
    expect(assessOptimisticHistory(f.head, main, f.run)).toMatchObject({
      ok: false,
      overlap: ['a.txt'],
    })
  })
  it('default git transport inventories the whole repository from a relative subdirectory', () => {
    const f = graph()
    f.run(['checkout', 'pr'])
    mkdirSync(join(f.root, 'config'))
    const head = f.commit('config/x.json', '{}')
    f.run(['checkout', 'main'])
    const main = f.commit('b.txt', 'main')
    mkdirSync(join(f.root, 'src'))
    const env = {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'diff.relative',
      GIT_CONFIG_VALUE_0: 'true',
    }
    delete env.GIT_BIN
    const r = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {assessOptimisticHistory} from ${JSON.stringify(resolve('scripts/lib/optimistic-merge-policy.mjs'))}; console.log(JSON.stringify(assessOptimisticHistory(${JSON.stringify(head)},${JSON.stringify(main)})))`,
      ],
      { cwd: join(f.root, 'src'), encoding: 'utf8', env }
    )
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, global: ['config/x.json'] })
  })
  it('counts both sides of a main rename', () => {
    const f = graph()
    f.run(['mv', 'a.txt', 'renamed.txt'])
    f.run(['commit', '-m', 'rename'])
    const main = f.run(['rev-parse', 'HEAD']).trim()
    expect(assessOptimisticHistory(f.head, main, f.run)).toMatchObject({
      ok: false,
      mainPaths: ['a.txt', 'renamed.txt'],
    })
  })
  it.each([
    'package.json',
    'package-lock.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lockb',
    '.npmrc',
    '.nvmrc',
    'config/new-registry.json',
    'new-ratchet.json',
    'tests/a-baseline.txt',
    '.github/workflows/new.yml',
    'CLAUDE.md',
    'claude.md',
    'nested/AGENTS.md',
    'docs/decisions/new.md',
    '.agents/new/SKILL.md',
    'scripts/check-new.mjs',
    'scripts/lib/new.mjs',
    'scripts/merge-queue.mjs',
    'scripts/ci-new.mjs',
    'tsconfig.new.json',
    'nested/eslint.config.js',
    'vitest.config.mjs',
    'playwright.config.mjs',
    '.prettierignore',
    'agent-bridge-standalone/new.mjs',
    'tests/agent-bridge/new.mjs',
    'tests/setup.js',
    'TESTS/SETUP.JS',
  ])('global registry forces revalidation on either side: %s', (path) => {
    expect(isGlobalPath(path)).toBe(true)
    expect(evaluatePathOverlap([path], ['src/unrelated.js']).ok).toBe(false)
    expect(evaluatePathOverlap(['src/unrelated.js'], [path]).ok).toBe(false)
  })
  it('does not classify all code and product design documents as global registries', () => {
    for (const path of [
      'src/lib/example.js',
      'tests/lib/example.test.js',
      'docs/design-handoff/a.md',
      'scripts/report-preview.mjs',
    ])
      expect(isGlobalPath(path)).toBe(false)
  })
  it('up-to-date heads use the existing strict case', () => {
    const f = graph()
    expect(assessOptimisticHistory(f.head, f.base, f.run)).toMatchObject({
      ok: true,
      mode: 'current',
    })
  })
  it('fails closed on ambiguous history and unreadable inventories', () => {
    expect(() =>
      assessOptimisticHistory(
        'a'.repeat(40),
        'b'.repeat(40),
        () => `${'c'.repeat(40)}\n${'d'.repeat(40)}\n`
      )
    ).toThrow(/unique/)
    expect(() =>
      assessOptimisticHistory('a'.repeat(40), 'b'.repeat(40), () => {
        throw new Error('missing history')
      })
    ).toThrow(/missing history/)
  })
  it('mutation: the same overlap assertion fails when the overlap predicate is disconnected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'overlap-mutant-'))
    roots.push(root)
    const source = readFileSync(resolve('scripts/lib/optimistic-merge-policy.mjs'), 'utf8')
    const mutant = join(root, 'mutant.mjs')
    writeFileSync(
      mutant,
      source.replace('ok: overlap.length === 0 && global.length === 0', 'ok: global.length === 0')
    )
    const acceptance = (path) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {evaluatePathOverlap} from ${JSON.stringify(path)}; if(evaluatePathOverlap(['src/a.js'], ['src/a.js']).ok) process.exit(1)`,
        ],
        { encoding: 'utf8' }
      )
    expect(acceptance(resolve('scripts/lib/optimistic-merge-policy.mjs')).status).toBe(0)
    expect(acceptance(mutant).status).toBe(1)
  })
})
