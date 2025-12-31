// @ts-check
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('P1 canonical identity cannot bypass the default safety journal', () => {
  it.each(
    ['merge-pr', 'merge-queue', 'merge-batch'].flatMap((entry) => [
      [entry, false],
      [entry, true],
    ])
  )('%s reads a real default journal, alias=%s, before gh or journal mutation', (entry, alias) => {
    const root = mkdtempSync(join(tmpdir(), 'safety-repo-case-'))
    try {
      cpSync(resolve('scripts'), join(root, 'scripts'), { recursive: true })
      const init = spawnSync('git', ['init', '--quiet', '-b', 'main'], {
        cwd: root,
        encoding: 'utf8',
      })
      expect(init.status, init.stderr).toBe(0)
      spawnSync(
        'git',
        ['remote', 'add', 'origin', 'git@github.com:qw2811569/portfolio-dashboard.git'],
        { cwd: root }
      )
      symlinkSync(resolve('node_modules'), join(root, 'node_modules'))
      const journal = join(root, '.git/jcv-main-safety.json')
      const original = JSON.stringify({
        schema: 'main-ci-safety/v1',
        repo: 'qw2811569/portfolio-dashboard',
        phase: 'PAUSED',
        baseline: 'b'.repeat(40),
        pending: {},
        events: [],
      })
      writeFileSync(journal, original)
      const gh = join(root, 'gh.sh'),
        calls = join(root, 'gh-calls')
      writeFileSync(gh, '#!/bin/sh\nprintf unexpected >> "' + calls + '"\nexit 91\n', {
        mode: 0o755,
      })
      const repo = alias ? 'QW2811569/portfolio-dashboard' : 'qw2811569/portfolio-dashboard'
      const manifest = join(root, 'manifest.json')
      writeFileSync(
        manifest,
        JSON.stringify({
          repo,
          batch: 'case-identity',
          members: [
            { pr: 11, head: 'a'.repeat(40), reviewEvidence: join(root, 'a.md') },
            { pr: 12, head: 'b'.repeat(40), reviewEvidence: join(root, 'b.md') },
          ],
        })
      )
      const args =
        entry === 'merge-batch'
          ? ['--manifest', manifest, '--state', join(root, 'batch.json'), '--execute']
          : ['--pr', '999', '--repo', repo]
      const env = { ...process.env, VITEST: undefined, GH_BIN: gh, GIT_BIN: 'git' }
      delete env.MERGE_SAFETY_STATE
      const result = spawnSync(process.execPath, [join(root, 'scripts', entry + '.mjs'), ...args], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 10000,
      })
      expect(result.status, result.stderr).toBe(!alias && entry === 'merge-pr' ? 4 : 1)
      expect(result.stderr).toContain(
        alias ? 'use the canonical repository name' : 'main safety is paused'
      )
      expect(existsSync(calls)).toBe(false)
      expect(readFileSync(journal, 'utf8')).toBe(original)
      expect(existsSync(join(root, 'batch.json'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const sh = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw Error(r.stderr)
  return r.stdout.trim()
}
const journal = JSON.stringify({
  schema: 'main-ci-safety/v1',
  repo: 'qw2811569/portfolio-dashboard',
  phase: 'PAUSED',
  baseline: 'b'.repeat(40),
  pending: {},
  events: [],
})

function runEntry(toolRoot, entry, root) {
  const file = join(toolRoot, 'scripts/lib/main-ci-safety.mjs')
  const mutations = {
    d1: ['statePath = defaultStatePath()', 'return { armed: false, release() {} }'],
    d2: [
      "common = resolve(gitdir, readFileSync(resolve(gitdir, 'commondir'), 'utf8').trim())",
      'common = gitdir',
    ],
  }
  const mutant = process.env.DEFAULT_JOURNAL_MUTANT
  if (mutant) {
    const [from, to] = mutations[mutant] || []
    if (!from) throw Error('unknown default journal mutant')
    const source = readFileSync(file, 'utf8')
    if (source.split(from).length !== 2) throw Error('mutation anchor mismatch')
    writeFileSync(file, source.replace(from, to))
  }
  const gh = join(root, 'gh.sh'),
    calls = join(root, 'gh-calls')
  writeFileSync(gh, '#!/bin/sh\nprintf "%s\\n" "$*" >> "' + calls + '"\nexit 91\n', { mode: 0o755 })
  const manifest = join(root, 'manifest.json')
  writeFileSync(
    manifest,
    JSON.stringify({
      repo: 'qw2811569/portfolio-dashboard',
      batch: 'canon',
      members: [
        { pr: 11, head: 'a'.repeat(40), reviewEvidence: join(root, 'a.md') },
        { pr: 12, head: 'b'.repeat(40), reviewEvidence: join(root, 'b.md') },
      ],
    })
  )
  const args =
    entry === 'merge-batch'
      ? ['--manifest', manifest, '--state', join(root, 'batch.json'), '--execute']
      : ['--pr', '999']
  const env = { ...process.env, VITEST: undefined, GH_BIN: gh }
  delete env.MERGE_SAFETY_STATE
  const result = spawnSync(process.execPath, [join(toolRoot, 'scripts', entry + '.mjs'), ...args], {
    cwd: toolRoot,
    env,
    encoding: 'utf8',
    timeout: 20000,
  })
  return { result, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' }
}

describe('Canonical P1 shared journal admission', () => {
  it.each(['merge-queue', 'merge-batch'])(
    'W5 plain checkout %s refuses PAUSED default journal',
    (entry) => {
      const root = mkdtempSync(join(tmpdir(), 'r3-canon-'))
      try {
        cpSync(resolve('scripts'), join(root, 'scripts'), { recursive: true })
        sh('git', ['init', '-q', '-b', 'main'], root)
        sh(
          'git',
          ['remote', 'add', 'origin', 'https://github.com/qw2811569/portfolio-dashboard.git'],
          root
        )
        symlinkSync(resolve('node_modules'), join(root, 'node_modules'))
        writeFileSync(join(root, '.git/jcv-main-safety.json'), journal)
        const { result, calls } = runEntry(root, entry, root)
        expect(result.status, result.stderr).toBe(1)
        expect(calls).toBe('')
        expect(result.stderr + result.stdout).toContain('main safety is paused')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    },
    60_000
  )
  it('W5b linked worktree resolves the shared common-dir journal', () => {
    const root = mkdtempSync(join(tmpdir(), 'r3-wt-'))
    try {
      const repo = join(root, 'repo'),
        wt = join(root, 'wt')
      mkdirSync(repo)
      sh('git', ['init', '-q', '-b', 'main'], repo)
      sh(
        'git',
        ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'x'],
        repo
      )
      sh(
        'git',
        ['remote', 'add', 'origin', 'https://github.com/qw2811569/portfolio-dashboard.git'],
        repo
      )
      sh('git', ['worktree', 'add', '-q', wt, '-b', 'w'], repo)
      cpSync(resolve('scripts'), join(wt, 'scripts'), { recursive: true })
      symlinkSync(resolve('node_modules'), join(wt, 'node_modules'))
      writeFileSync(join(repo, '.git/jcv-main-safety.json'), journal)
      const { result, calls } = runEntry(wt, 'merge-queue', root)
      expect(result.status, result.stderr).toBe(1)
      expect(calls).toBe('')
      expect(result.stderr + result.stdout).toContain('main safety is paused')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
