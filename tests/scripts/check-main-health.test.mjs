// @ts-check
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { checkMainHealth, MAIN_GATES } from '../../scripts/check-main-health.mjs'
import { executeQueue, parseArgs, REPO_ROOT } from '../../scripts/merge-queue.mjs'
import { LaneStore } from '../../scripts/lib/global-path-lane.mjs'

const root = REPO_ROOT
function fixture(red = false) {
  mkdirSync(join(root, '.tmp'), { recursive: true })
  const dir = mkdtempSync(join(root, '.tmp/main-health-fixture-'))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=f@invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim()
  git('init', '-q', '-b', 'main')
  mkdirSync(join(repo, 'scripts'))
  writeFileSync(join(repo, '.gitignore'), '.tmp/\nnode_modules\n')
  // Fixture executables deliberately test orchestration, not real gate semantics.
  for (const [i, gate] of MAIN_GATES.slice(0, -1).entries()) {
    writeFileSync(
      join(repo, gate[1]),
      i === 0 && red
        ? "console.error('ASSERT main fixture red'); process.exit(1)\n"
        : i === 0
          ? "import { execFileSync } from 'node:child_process'; console.log('GATE_HEAD ' + execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim())\n"
          : "console.log('fixture gate ' + process.argv.slice(2).join(' '))\n"
    )
  }
  git('add', '.')
  git('commit', '-q', '-m', 'main fixture')
  const sha = git('rev-parse', 'HEAD')
  mkdirSync(join(repo, '.tmp/tools'), { recursive: true })
  writeFileSync(join(repo, '.tmp/tools/static-slot.sh'), '#!/bin/bash\nexec "$@"\n')
  const deps = join(`${repo}.worktrees`, '_shared-deps-main/node_modules/.bin')
  mkdirSync(deps, { recursive: true })
  writeFileSync(join(deps, 'vitest'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return { dir, repo, sha, git, noticeDir: join(dir, 'notices') }
}

describe('real detached worktree main-health process boundary', () => {
  it('runs gates at exact SHA, records commands and cleans its worktree', () => {
    const f = fixture()
    try {
      // The checked commit must differ from the checkout's HEAD, as it can in queue.
      writeFileSync(join(f.repo, 'later.txt'), 'not part of the pinned main\n')
      f.git('add', 'later.txt')
      f.git('commit', '-qm', 'advance checkout beyond pin')
      expect(f.git('rev-parse', 'HEAD')).not.toBe(f.sha)
      const r = checkMainHealth({ sha: f.sha, repoRoot: f.repo, noticeDir: f.noticeDir })
      expect(r.ok).toBe(true)
      expect(r.checks).toHaveLength(MAIN_GATES.length)
      expect(r.checks[2].command).toContain(`--base ${f.sha}`)
      expect(r.mainSha).toBe(f.sha)
      expect(readFileSync(r.checks[0].log, 'utf8')).toContain(`GATE_HEAD ${f.sha}`)
      expect(existsSync(r.worktree)).toBe(false)
      expect(JSON.parse(readFileSync(r.receiptPath, 'utf8')).ok).toBe(true)
      expect(f.git('status', '--porcelain')).toBe('')
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
  it('main red exits queue before rebase/push/merge/next PR and appends exact failure to both inboxes', () => {
    const f = fixture(true)
    try {
      const origin = join(f.dir, 'origin.git')
      f.git('clone', '-q', '--bare', f.repo, origin)
      f.git('remote', 'add', 'origin', origin)
      f.git('checkout', '-q', '-b', 'feat/x')
      f.git('push', '-q', 'origin', 'feat/x')
      const calls = []
      const prs = []
      const runner = (bin, args, cwd) => {
        calls.push(args)
        const r = spawnSync(bin, args, { cwd, encoding: 'utf8' })
        return { status: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
      }
      let receipt
      const code = executeQueue(parseArgs(['--pr', '1', '--pr', '2']), {
        laneStore: new LaneStore({ path: join(f.dir, 'lane/state.json') }),
        acquireMergeSafety: () => ({ release() {} }),
        optimisticPolicyEnabled: () => false,
        run: runner,
        root: f.repo,
        toolIdentity: () => ({ ok: true }),
        preflight: (pr) => {
          prs.push(pr)
          return { ok: true, branch: 'feat/x', base: 'main', worktree: f.repo }
        },
        mainHealth: (opts) =>
          (receipt = checkMainHealth({ ...opts, repoRoot: f.repo, noticeDir: f.noticeDir })),
        merge: () => {
          throw new Error('merge must be unreachable')
        },
      })
      expect(code).toBe(1)
      expect(prs).toEqual(['1'])
      expect(calls.some((args) => ['rebase', 'push'].includes(args[0]))).toBe(false)
      expect(receipt.ok).toBe(false)
      expect(receipt.kind).toBe('MAIN_RED')
      expect(receipt.firstAssertion).toBe('ASSERT main fixture red')
      expect(receipt.checks).toHaveLength(1)
      for (const name of ['session-coordination.md', 'test-3d-inbox.md']) {
        const notice = readFileSync(join(f.noticeDir, name), 'utf8')
        expect(notice).toContain('[MAIN_RED] main=')
        expect(notice).toContain(`main=${f.sha}`)
        expect(notice).toContain('command=node scripts/check-doc-freshness-stamp.mjs')
        expect(notice).toContain('first=ASSERT main fixture red')
        expect(notice).toContain(receipt.receiptPath)
      }
      expect(existsSync(receipt.worktree)).toBe(false)
      expect(f.git('rev-parse', 'HEAD')).toBe(f.sha)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it.each(['setup', 'gate'])(
    'redirects CLI %s failure notices without writing either real inbox',
    (phase) => {
      const f = fixture(true)
      try {
        // Run outside Vitest mocks. Guard actual appends before they happen, so a
        // regression fails the test without polluting the very inboxes it protects.
        const helper = join(f.repo, 'scripts/check-main-health.mjs')
        writeFileSync(helper, readFileSync(resolve(root, 'scripts/check-main-health.mjs')))
        const script = `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        import { join, resolve } from 'node:path';
        const noticeDir = resolve(process.env.MAIN_HEALTH_NOTICE_DIR);
        const expected = ['session-coordination.md', 'test-3d-inbox.md'].map(n => join(noticeDir, n));
        const common = ${JSON.stringify(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim())};
        const real = expected.map(p => join(common, '..', '.tmp', p.split('/').at(-1)));
        const attempted = [];
        const append = fs.appendFileSync;
        fs.appendFileSync = (p, ...args) => {
          attempted.push(resolve(p));
          if (!expected.includes(resolve(p))) throw new Error('non-fixture notice write refused');
          return append(p, ...args);
        };
        syncBuiltinESMExports();
        process.argv = [process.execPath, ${JSON.stringify(helper)}, '--base-sha', ${JSON.stringify(phase === 'setup' ? '0'.repeat(40) : f.sha)}];
        await import(${JSON.stringify(helper)});
        const after = real.map(p => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
        console.log(JSON.stringify({ attempted, expected, noFixtureNotices: after.every(text => !text?.includes(${JSON.stringify(f.dir)})) }));
      `
        const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
          cwd: f.repo,
          encoding: 'utf8',
          env: { ...process.env, MAIN_HEALTH_NOTICE_DIR: f.noticeDir },
        })
        expect(r.status).toBe(1)
        const lines = r.stdout.trim().split('\n')
        const receipt = JSON.parse(lines.at(-2))
        const witness = JSON.parse(lines.at(-1))
        const kind = phase === 'setup' ? 'MAIN_HEALTH_UNVERIFIED' : 'MAIN_RED'
        expect(receipt.kind).toBe(kind)
        expect(receipt.worktree.startsWith(f.repo + '.worktrees/')).toBe(true)
        expect(existsSync(receipt.worktree)).toBe(false)
        expect(receipt.recordingErrors).toEqual([])
        expect(receipt.receiptPath.startsWith(f.repo + '/')).toBe(true)
        expect(witness.attempted).toEqual(witness.expected)
        expect(witness.noFixtureNotices).toBe(true)
        for (const name of ['session-coordination.md', 'test-3d-inbox.md']) {
          expect(readFileSync(join(f.noticeDir, name), 'utf8')).toContain(`[${kind}]`)
        }
        rmSync(resolve(receipt.receiptPath, '..'), { recursive: true, force: true })
      } finally {
        rmSync(f.dir, { recursive: true, force: true })
      }
    }
  )
  it('missing static-slot is failure, never PASS', () => {
    const f = fixture()
    try {
      rmSync(join(f.repo, '.tmp/tools/static-slot.sh'))
      const r = checkMainHealth({ sha: f.sha, repoRoot: f.repo, noticeDir: f.noticeDir })
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('MAIN_HEALTH_UNVERIFIED')
      expect(existsSync(r.worktree)).toBe(false)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
  it('a locked disposable worktree makes cleanup fail closed', () => {
    const f = fixture()
    let r
    try {
      writeFileSync(
        join(f.repo, MAIN_GATES[0][1]),
        "import { execFileSync } from 'node:child_process'; execFileSync('git', ['worktree', 'lock', '.'])\n"
      )
      f.git('commit', '-qam', 'lock from gate')
      f.sha = f.git('rev-parse', 'HEAD')
      r = checkMainHealth({ sha: f.sha, repoRoot: f.repo, noticeDir: f.noticeDir })
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('MAIN_HEALTH_UNVERIFIED')
      expect(r.command).toBe('git worktree remove')
      expect(existsSync(r.worktree)).toBe(true)
    } finally {
      if (r?.worktree && existsSync(r.worktree)) {
        f.git('worktree', 'unlock', r.worktree)
        f.git('worktree', 'remove', '--force', r.worktree)
      }
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
  it('a nonzero static-slot cannot claim gates PASS', () => {
    const f = fixture()
    try {
      writeFileSync(join(f.repo, '.tmp/tools/static-slot.sh'), '#!/bin/bash\n"$@"\nexit 3\n')
      const r = checkMainHealth({ sha: f.sha, repoRoot: f.repo, noticeDir: f.noticeDir })
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('MAIN_HEALTH_UNVERIFIED')
      expect(r.firstAssertion).toContain('static-slot exited 3')
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
  it('a gate that edits tracked main files is unverified', () => {
    const f = fixture()
    try {
      writeFileSync(
        join(f.repo, MAIN_GATES[0][1]),
        "import { appendFileSync } from 'node:fs'; appendFileSync('scripts/check-doc-freshness-stamp.mjs', '// drift\\n')\n"
      )
      f.git('commit', '-qam', 'edit from gate')
      f.sha = f.git('rev-parse', 'HEAD')
      const r = checkMainHealth({ sha: f.sha, repoRoot: f.repo, noticeDir: f.noticeDir })
      expect(r.ok).toBe(false)
      expect(r.kind).toBe('MAIN_HEALTH_UNVERIFIED')
      expect(r.firstAssertion).toContain('gate modified main worktree')
      expect(existsSync(r.worktree)).toBe(false)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
  it('missing dependencies and setup failures are UNVERIFIED with receipts, not MAIN_RED', () => {
    const f = fixture()
    try {
      rmSync(join(`${f.repo}.worktrees`, '_shared-deps-main/node_modules/.bin/vitest'))
      for (const repoRoot of [f.repo, join(f.repo, 'initially-missing')]) {
        const r = checkMainHealth({ sha: f.sha, repoRoot, noticeDir: f.noticeDir })
        expect(r.ok).toBe(false)
        expect(r.kind).toBe('MAIN_HEALTH_UNVERIFIED')
        expect(existsSync(r.receiptPath)).toBe(true)
        expect(r.reason).not.toContain('MAIN_RED')
      }
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
})
