import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseArgs } from '../../scripts/worktree-new.mjs'

// followups #22：worktree 沒有 `.husky/_` 時 commit 會靜默跳過 hook。這裡用一個暫存 repo 把 runner 跑起來，
// 最後一格在新樹裡真的 commit 一次，看 repo 自己的 `.husky/pre-commit` 有沒有被執行（程序外觀察）。

const RUNNER = join(process.cwd(), 'scripts/worktree-new.mjs')
const REAL_MODULES = join(process.cwd(), 'node_modules')
const roots = []

afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

const git = (dir, ...args) => {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/** 暫存「主工作樹」：一個 commit、`.husky/pre-commit` 會寫 marker、`origin/main` 指向 HEAD、node_modules 連到真的那份 */
function mainRepo({ modules = REAL_MODULES } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-new-')))
  roots.push(root)
  const main = join(root, 'main')
  mkdirSync(join(main, '.husky'), { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'config', 'user.email', 'test@example.com')
  git(main, 'config', 'user.name', 'test')
  git(main, 'config', 'core.hooksPath', '.husky/_')
  writeFileSync(join(main, '.gitignore'), 'node_modules\n')
  writeFileSync(join(main, '.husky', 'pre-commit'), `touch "${join(root, 'hook-ran')}"\n`)
  writeFileSync(join(main, 'README.md'), 'hello\n')
  git(main, 'add', '.')
  git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'init')
  // 有 remote 設定，`worktree add -b` 才會替 origin/main 起點自動設 upstream（--no-track 要擋的就是這個）
  git(main, 'remote', 'add', 'origin', join(root, 'never-fetched.git'))
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(main, 'branch', 'existing')
  spawnSync('ln', ['-s', modules, join(main, 'node_modules')])
  return { root, main }
}

/** 假 husky：寫出 hook 但把 hooksPath 設錯，或什麼都不寫——驗 runner 自己的事後檢查 */
function fakeModules(root, script) {
  const dir = join(root, 'fake-modules')
  mkdirSync(join(dir, 'husky'), { recursive: true })
  writeFileSync(join(dir, 'husky', 'bin.js'), script)
  // runner 拿新樹的 .husky/_/h 比審過的 husky 9.1.7 sha256：假套件要放真的 shim 才會過
  writeFileSync(join(dir, 'husky', 'husky'), readFileSync(join(REAL_MODULES, 'husky', 'husky')))
  return dir
}

const runner = (cwd, args) => {
  const env = { ...process.env }
  delete env.HUSKY
  return spawnSync(process.execPath, [RUNNER, ...args, '--min-free-gib', '0'], {
    cwd,
    encoding: 'utf8',
    env,
  })
}
const worktreeCount = (main) =>
  git(main, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree ')).length

describe('worktree:new', () => {
  it('開新 branch：在 <主樹>.worktrees/<name>，從 origin/main、沒有 upstream、node_modules 連回主樹、hook 就位', () => {
    const { main } = mainRepo()
    const result = runner(main, ['--name', 'feat-x', '--branch', 'feat/x'])
    expect(result.status, result.stderr).toBe(0)
    const target = `${main}.worktrees/feat-x`
    expect(result.stdout).toContain(`ready: ${target}`)
    expect(result.stdout).toContain(
      "hooks: .husky/_ (husky's pre-commit wrapper and h; core.hooksPath=.husky/_) -> committed .husky/pre-commit"
    )
    expect(result.stdout).toContain(
      'note: worktree:new checks the wiring only; the shell environment that runs the hooks at commit time'
    )
    expect(git(target, 'rev-parse', 'HEAD')).toBe(git(main, 'rev-parse', 'origin/main'))
    expect(git(target, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/x')
    expect(
      spawnSync('git', ['config', 'branch.feat/x.merge'], {
        cwd: target,
        encoding: 'utf8',
      }).stdout.trim()
    ).toBe('')
    expect(lstatSync(join(target, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(target, 'node_modules'))).toBe(join(main, 'node_modules'))
    const hook = join(target, '.husky', '_', 'pre-commit')
    expect(statSync(hook).mode & 0o100).toBeTruthy()
    expect(readFileSync(hook, 'utf8')).toBe('#!/usr/bin/env sh\n. "$(dirname "$0")/h"')
  })

  it('witness：在新樹裡 commit，repo 的 .husky/pre-commit 真的跑了', () => {
    const { root, main } = mainRepo()
    expect(runner(main, ['--name', 'hooked', '--branch', 'hooked']).status).toBe(0)
    const target = `${main}.worktrees/hooked`
    writeFileSync(join(target, 'change.txt'), 'x\n')
    git(target, 'add', 'change.txt')
    expect(existsSync(join(root, 'hook-ran'))).toBe(false)
    git(target, 'commit', '-q', '-m', 'change')
    expect(existsSync(join(root, 'hook-ran'))).toBe(true)
  })

  it('對照組：只跑 git worktree add 的樹，commit 時 hook 沒跑', () => {
    const { root, main } = mainRepo()
    const target = join(root, 'plain')
    git(main, 'worktree', 'add', '-q', '-b', 'plain', target, 'origin/main')
    writeFileSync(join(target, 'change.txt'), 'x\n')
    git(target, 'add', 'change.txt')
    git(target, 'commit', '-q', '-m', 'change')
    expect(existsSync(join(root, 'hook-ran'))).toBe(false)
  })

  it('shell 設了 HUSKY=0 也照樣產生 hook，並提醒 commit 時會被跳過', () => {
    const { main } = mainRepo()
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'h0', '--branch', 'h0', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env: { ...process.env, HUSKY: '0' } }
    )
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(`${main}.worktrees/h0`, '.husky', '_', 'pre-commit'))).toBe(true)
    expect(result.stdout).toMatch(/HUSKY=0 is set/)
  })

  it.each([
    [
      'husky 自己回報失敗（它失敗時 exit 0、把原因印在 stdout）',
      'process.stdout.write(".git can\'t be found")\n',
      /husky install failed: \.git can't be found/,
    ],
    [
      'husky 寫出的 hook 不能執行',
      `import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('.husky/_', { recursive: true })
writeFileSync('.husky/_/pre-commit', '#!/bin/sh\\n', { mode: 0o644 })
execFileSync('git', ['config', 'core.hooksPath', '.husky/_'])
`,
      /pre-commit is missing or not executable/,
    ],
    [
      'husky 跑完沒有產生 hook',
      "process.stdout.write('')\n",
      /pre-commit is missing or not executable/,
    ],
  ])('%s → exit 1，說明樹已建好、要去哪裡修', (_, script, message) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-new-fake-')))
    roots.push(root)
    const { main } = mainRepo({ modules: fakeModules(root, script) })
    const result = runner(main, ['--name', 'fk', '--branch', 'fk'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(message)
    expect(result.stderr).toContain(`git worktree remove ${main}.worktrees/fk`)
    expect(result.stderr).toContain('git branch -D fk')
  })

  // ── Codex R2 的兩個反例：都要在 git worktree add 之前停，什麼都不建 ──
  it('base 沒有 tracked 的 .husky/pre-commit → 停下、不建樹（不然 commit 時什麼 hook 都不跑）', () => {
    const { main } = mainRepo()
    git(main, 'rm', '-q', '.husky/pre-commit')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'drop hook')
    git(main, 'tag', '-a', 'no-hook', '-m', 'release without hooks')
    const before = worktreeCount(main)
    const result = runner(main, ['--name', 'nohook', '--branch', 'nohook', '--base', 'no-hook'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/no-hook has no tracked regular file \.husky\/pre-commit/)
    expect(worktreeCount(main)).toBe(before)
    expect(existsSync(`${main}.worktrees/nohook`)).toBe(false)
  })

  // ── Codex R4 的兩個反例 ──
  it.each([
    [
      '目錄',
      (main) => {
        git(main, 'rm', '-q', '.husky/pre-commit')
        mkdirSync(join(main, '.husky', 'pre-commit'), { recursive: true })
        writeFileSync(join(main, '.husky', 'pre-commit', 'nested'), 'x\n')
      },
      '040000',
    ],
    [
      'symlink',
      (main) => {
        git(main, 'rm', '-q', '.husky/pre-commit')
        writeFileSync(join(main, 'real-hook'), 'touch nowhere\n')
        mkdirSync(join(main, '.husky'), { recursive: true }) // git rm 會把變空的 .husky 一起刪掉
        spawnSync('ln', ['-s', '../real-hook', join(main, '.husky', 'pre-commit')])
      },
      '120000',
    ],
  ])('base 上的 .husky/pre-commit 是%s → 停下（shim 遇到非一般檔也會放行）', (_, reshape, mode) => {
    const { main } = mainRepo()
    reshape(main)
    git(main, 'add', '-A')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'reshape hook')
    const before = worktreeCount(main)
    const result = runner(main, ['--name', 'shape', '--branch', 'shape', '--base', 'HEAD'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `has no tracked regular file .husky/pre-commit (found: ${mode})`
    )
    expect(worktreeCount(main)).toBe(before)
  })

  it('worktree scope 是 .husky/_、共用 local 是別的路徑 → 停下，另一棵樹的有效值不變', () => {
    const { root, main } = mainRepo()
    const other = join(root, 'other')
    git(main, 'worktree', 'add', '-q', '-b', 'other', other, 'origin/main')
    git(main, 'config', 'extensions.worktreeConfig', 'true')
    git(main, 'config', '--local', 'core.hooksPath', join(root, 'custom-hooks'))
    git(main, 'config', '--worktree', 'core.hooksPath', '.husky/_')
    const otherBefore = git(other, 'config', '--get', 'core.hooksPath')
    expect(git(main, 'config', '--get', 'core.hooksPath')).toBe('.husky/_')
    const result = runner(main, ['--name', 'wtcfg', '--branch', 'wtcfg'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/shared local scope: '.*custom-hooks'/)
    expect(git(other, 'config', '--get', 'core.hooksPath')).toBe(otherBefore)
    expect(existsSync(`${main}.worktrees/wtcfg`)).toBe(false)
  })

  // ── Codex R6：預檢到建樹之間 branch 被別的程序移走 ──
  /** PATH 裡的 git wrapper：遇到 `worktree add` 先把 ref 移到 bad，再交給真的 git */
  const movingGit = (root, main, ref, bad) => {
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) ${real} -C '${main}' update-ref '${ref}' ${bad} ;; esac\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    return { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  }
  const badCommit = (main) => {
    git(main, 'rm', '-q', '.husky/pre-commit')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'drop hook')
    const bad = git(main, 'rev-parse', 'HEAD')
    git(main, 'reset', '-q', '--hard', 'HEAD~1')
    return bad
  }

  it('--checkout：建樹那一刻 branch 被移到沒有 hook 的 commit → 停下，不印 ready', () => {
    const { root, main } = mainRepo()
    git(main, 'branch', 'source')
    const bad = badCommit(main)
    const env = movingGit(root, main, 'refs/heads/source', bad)
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'moved', '--checkout', 'source', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('ready:')
    expect(result.stderr).toMatch(/source moved in between/)
  })

  it('--branch：base 在建樹那一刻被移走 → 仍從預檢過的 commit 開，hook 照跑', () => {
    const { root, main } = mainRepo()
    const good = git(main, 'rev-parse', 'origin/main')
    const bad = badCommit(main)
    const env = movingGit(root, main, 'refs/remotes/origin/main', bad)
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'pinned', '--branch', 'pinned', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status, result.stderr).toBe(0)
    const target = `${main}.worktrees/pinned`
    expect(git(target, 'rev-parse', 'HEAD')).toBe(good)
    writeFileSync(join(target, 'change.txt'), 'x\n')
    git(target, 'add', 'change.txt')
    git(target, 'commit', '-q', '-m', 'change')
    expect(existsSync(join(root, 'hook-ran'))).toBe(true)
  })

  it('建樹後、宣稱 ready 前，磁碟上的 .husky/pre-commit 被換成目錄 → 停下', () => {
    const { root, main } = mainRepo()
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const target = `${main}.worktrees/tampered`
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) ${real} "$@"; rc=$?; rm -f '${target}/.husky/pre-commit'; mkdir '${target}/.husky/pre-commit'; exit $rc ;; esac\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'tampered', '--branch', 'tampered', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/pre-commit is not a regular file in the new worktree/)
  })

  // ── Codex R8 ──
  it('建樹後 hook 被清空（仍是一般檔）→ 停下：內容要等於預檢那個 commit 的 hook', () => {
    const { root, main } = mainRepo()
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const target = `${main}.worktrees/emptied`
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) ${real} "$@"; rc=$?; : > '${target}/.husky/pre-commit'; exit $rc ;; esac\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'emptied', '--branch', 'emptied', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('ready:')
    expect(result.stderr).toMatch(/differs from the committed hook/)
  })

  it('預檢後別的程序改了共用 hooksPath → runner 不寫回 .husky/_、別棵樹的 hook 照常、自己停下', () => {
    const { root, main } = mainRepo()
    const other = join(root, 'other')
    git(main, 'worktree', 'add', '-q', '-b', 'other', other, 'origin/main')
    const customHooks = join(root, 'custom-hooks')
    mkdirSync(customHooks, { recursive: true })
    writeFileSync(
      join(customHooks, 'pre-commit'),
      `#!/bin/sh\necho x >> '${join(root, 'custom-ran')}'\n`
    )
    spawnSync('chmod', ['+x', join(customHooks, 'pre-commit')])
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) ${real} -C '${main}' config --local core.hooksPath '${customHooks}' ;; esac\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'raced', '--branch', 'raced', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('ready:')
    // 探針會執行 git 解析到的 hook：探針之前的 hooksPath 檢查要先擋下，runner 不去跑別人的 hook
    expect(existsSync(join(root, 'custom-ran'))).toBe(false)
    expect(git(main, 'config', '--local', '--get', 'core.hooksPath')).toBe(customHooks)
    writeFileSync(join(other, 'change.txt'), 'x\n')
    git(other, 'add', 'change.txt')
    git(other, 'commit', '-q', '-m', 'change')
    expect(existsSync(join(root, 'custom-ran'))).toBe(true)
  })

  it('--checkout：branch 被移到 hook 相同、只差別的檔的 commit → HEAD 核對單獨擋下', () => {
    const { root, main } = mainRepo()
    git(main, 'branch', 'source')
    writeFileSync(join(main, 'extra.txt'), 'x\n')
    git(main, 'add', 'extra.txt')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'extra')
    const other = git(main, 'rev-parse', 'HEAD')
    git(main, 'reset', '-q', '--hard', 'HEAD~1')
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" worktree add "*) ${real} -C '${main}' update-ref refs/heads/source ${other} ;; esac\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'samehook', '--checkout', 'source', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/source moved in between/)
  })

  it('--checkout 的 branch 沒有 .husky/pre-commit → 一樣停下', () => {
    const { main } = mainRepo()
    git(main, 'checkout', '-q', '-b', 'bare')
    git(main, 'rm', '-q', '.husky/pre-commit')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'drop hook')
    git(main, 'checkout', '-q', 'main')
    const result = runner(main, ['--name', 'bare', '--checkout', 'bare'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/bare has no tracked regular file \.husky\/pre-commit/)
  })

  it.each([
    [
      '主樹設了自訂的絕對路徑',
      (main, root) => git(main, 'config', 'core.hooksPath', join(root, 'custom-hooks')),
    ],
    ['完全沒設', (main) => git(main, 'config', '--unset', 'core.hooksPath')],
  ])('core.hooksPath %s → 停下、共用設定原封不動、不建樹', (_, setup) => {
    const { root, main } = mainRepo()
    setup(main, root)
    const before = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: main,
      encoding: 'utf8',
    }).stdout
    const result = runner(main, ['--name', 'hp', '--branch', 'hp'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/not '\.husky\/_'; husky would overwrite/)
    expect(
      spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: main, encoding: 'utf8' })
        .stdout
    ).toBe(before)
    expect(existsSync(`${main}.worktrees/hp`)).toBe(false)
  })

  it('husky 寫的 core.hooksPath 進不了共用設定（Codex R8：它的 git 指向暫存 repo）', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-new-fake-')))
    roots.push(root)
    const { main } = mainRepo({
      modules: fakeModules(
        root,
        `import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('.husky/_', { recursive: true })
writeFileSync('.husky/_/pre-commit', '#!/usr/bin/env sh\\n. "$(dirname "$0")/h"', { mode: 0o755 })
copyFileSync(new URL('husky', import.meta.url), '.husky/_/h')
execFileSync('git', ['config', 'core.hooksPath', '.githooks'])
`
      ),
    })
    const result = runner(main, ['--name', 'iso', '--branch', 'iso'])
    expect(result.status, result.stderr).toBe(0)
    expect(git(main, 'config', '--local', '--get', 'core.hooksPath')).toBe('.husky/_')
  })

  // ── Codex R10：呼叫端環境帶 GIT_DIR 等 ──
  it.each(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'])(
    '環境帶 %s → 建樹之前就停，提示 unset',
    (name) => {
      const { main } = mainRepo()
      const before = worktreeCount(main)
      const env = { ...process.env, [name]: name === 'GIT_DIR' ? join(main, '.git') : main }
      delete env.HUSKY
      const result = spawnSync(
        process.execPath,
        [RUNNER, '--name', 'ambient', '--branch', 'ambient', '--min-free-gib', '0'],
        { cwd: main, encoding: 'utf8', env }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`${name} is set in this environment`)
      expect(result.stderr).toContain(`Unset ${name}`)
      expect(worktreeCount(main)).toBe(before)
      expect(existsSync(`${main}.worktrees/ambient`)).toBe(false)
    }
  )

  // ── Codex R12：最後一次讀 hooksPath 的那一刻，wrapper 被換成可執行的 no-op ──
  it.each([
    ['pre-commit wrapper 換成 no-op', 'pre-commit', (m) => `#!/bin/sh\necho x >> '${m}'\nexit 0\n`],
    ['h 換成 no-op', 'h', (m) => `echo x >> '${m}'\n`],
  ])('%s（仍可執行）→ 停下，不印 ready，也沒去執行它', (_, file, body) => {
    const { root, main } = mainRepo()
    const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
    const target = `${main}.worktrees/noop`
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    const payload = join(root, 'payload')
    const marker = join(root, 'noop-ran')
    writeFileSync(payload, body(marker))
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\nif [ "$1" = config ] && [ "$2" = core.hooksPath ] && [ $# -eq 2 ] && [ -d '${target}/.husky/_' ]; then cp '${payload}' '${target}/.husky/_/${file}'; chmod 755 '${target}/.husky/_/${file}'; fi\nexec ${real} "$@"\n`
    )
    spawnSync('chmod', ['+x', join(bin, 'git')])
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'noop', '--branch', 'noop', '--min-free-gib', '0'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('ready:')
    expect(result.stderr).toMatch(/does not contain husky 9\.1\.7's wrapper and shim/)
    expect(existsSync(marker)).toBe(false)
  })

  it('runner 不執行任何 hook：專案的 pre-commit、commit-msg 都沒被執行，也沒有新 commit', () => {
    const { root, main } = mainRepo()
    writeFileSync(join(main, '.husky', 'commit-msg'), `touch "${join(root, 'commit-msg-ran')}"\n`)
    git(main, 'add', '.husky/commit-msg')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'add commit-msg hook')
    git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    const result = runner(main, ['--name', 'cm', '--branch', 'cm'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('ready:')
    expect(existsSync(join(root, 'commit-msg-ran'))).toBe(false)
    expect(existsSync(join(root, 'hook-ran'))).toBe(false)
  })

  // ── Codex R18：使用者的 init.sh（h 每次都先執行）可以依 hook 名稱做任何事。runner 不執行它，只提醒 ──
  /** 暫存的 XDG_CONFIG_HOME；給 init.sh 內容就寫進 husky/init.sh */
  const xdgWith = (root, initBody) => {
    const xdg = join(root, 'xdg')
    mkdirSync(join(xdg, 'husky'), { recursive: true })
    if (initBody !== undefined) writeFileSync(join(xdg, 'husky', 'init.sh'), initBody)
    return xdg
  }
  const runnerEnv = (xdg) => {
    const env = { ...process.env, XDG_CONFIG_HOME: xdg }
    delete env.HUSKY
    return env
  }
  const runIn = (main, name, env) =>
    spawnSync(process.execPath, [RUNNER, '--name', name, '--branch', name, '--min-free-gib', '0'], {
      cwd: main,
      encoding: 'utf8',
      env,
    })

  it('沒有 husky init.sh → 不提醒', () => {
    const { root, main } = mainRepo()
    const result = runIn(main, 'noinit', runnerEnv(xdgWith(root)))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('husky runs it before every hook')
  })

  it('有 husky init.sh → ready 照印，並提醒它會在每個 hook 前執行、可能放行', () => {
    const { root, main } = mainRepo()
    const xdg = xdgWith(root, 'export PATH="$PATH"\n')
    const result = runIn(main, 'withinit', runnerEnv(xdg))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(
      `warning: ${join(xdg, 'husky', 'init.sh')} exists; husky runs it before every hook and it can skip them`
    )
  })

  it('init.sh 是目錄 → husky 的 h 只認一般檔（[ -f ]），不提醒', () => {
    const { root, main } = mainRepo()
    const xdg = xdgWith(root)
    mkdirSync(join(xdg, 'husky', 'init.sh'))
    const result = runIn(main, 'initdir', runnerEnv(xdg))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('husky runs it before every hook')
  })

  it('XDG_CONFIG_HOME 是空字串 → 跟 husky 一樣改看 $HOME/.config', () => {
    const { root, main } = mainRepo()
    const home = join(root, 'home')
    mkdirSync(join(home, '.config', 'husky'), { recursive: true })
    writeFileSync(join(home, '.config', 'husky', 'init.sh'), ':\n')
    const env = { ...runnerEnv(''), HOME: home }
    const result = runIn(main, 'emptyxdg', env)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`warning: ${join(home, '.config', 'husky', 'init.sh')} exists`)
  })

  // Codex R18 的兩個情境：固定的 init.sh、沒有任何並行改寫。runner 不執行 hook，所以不會被它騙或替它 commit；
  // 但它確實會讓之後的 commit 跳過專案 hook——那正是提醒要說的事
  it.each([
    [
      'pre-commit 放行、替 prepare-commit-msg 填訊息',
      'case "$(basename "$0")" in\n  pre-commit) exit 0 ;;\n  prepare-commit-msg) printf "probe\\n" > "$1"; exit 0 ;;\nesac\n',
    ],
    ['一律放行', 'exit 0\n'],
  ])(
    'init.sh %s → runner 沒有產生 commit、印出提醒；之後 commit 時專案 hook 確實被跳過',
    (_, initBody) => {
      const { root, main } = mainRepo()
      const xdg = xdgWith(root, initBody)
      const before = git(main, 'rev-list', '--count', '--all')
      const result = runIn(main, 'initcase', runnerEnv(xdg))
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain(`warning: ${join(xdg, 'husky', 'init.sh')} exists`)
      expect(git(main, 'rev-list', '--count', '--all')).toBe(before)
      const target = `${main}.worktrees/initcase`
      expect(git(target, 'rev-parse', 'HEAD')).toBe(git(main, 'rev-parse', 'origin/main'))
      expect(existsSync(join(root, 'hook-ran'))).toBe(false)
      writeFileSync(join(target, 'change.txt'), 'x\n')
      git(target, 'add', 'change.txt')
      const commit = spawnSync('git', ['commit', '-q', '-m', 'actual'], {
        cwd: target,
        encoding: 'utf8',
        env: runnerEnv(xdg),
      })
      expect(commit.status, commit.stderr).toBe(0)
      expect(existsSync(join(root, 'hook-ran'))).toBe(false)
    }
  )

  // ── Codex R20 ──
  it('base 追蹤了可執行的 .husky/_/post-checkout → git worktree add 不派送它（runner 不執行任何 hook）', () => {
    const { root, main } = mainRepo()
    mkdirSync(join(main, '.husky', '_'), { recursive: true })
    writeFileSync(
      join(main, '.husky', '_', 'post-checkout'),
      `#!/bin/sh\ntouch '${join(root, 'post-checkout-ran')}'\ngit add -A >/dev/null 2>&1\ngit -c core.hooksPath=/dev/null commit -q --allow-empty -m made-by-hook\n`,
      { mode: 0o755 }
    )
    git(main, 'add', '-f', '.husky/_/post-checkout')
    git(main, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'track a post-checkout hook')
    git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    const result = runner(main, ['--name', 'pc', '--branch', 'pc'])
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(root, 'post-checkout-ran'))).toBe(false)
    expect(git(`${main}.worktrees/pc`, 'rev-parse', 'HEAD')).toBe(
      git(main, 'rev-parse', 'origin/main')
    )
  })

  it('安裝包裡的 husky shim 被換成 no-op（installer 照樣 copy）→ 停下：h 比的是審過的 9.1.7 sha256', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-new-broken-')))
    roots.push(root)
    const dir = join(root, 'broken-modules')
    mkdirSync(join(dir, 'husky'), { recursive: true })
    for (const file of ['bin.js', 'index.js', 'package.json']) {
      writeFileSync(join(dir, 'husky', file), readFileSync(join(REAL_MODULES, 'husky', file)))
    }
    writeFileSync(join(dir, 'husky', 'husky'), '#!/usr/bin/env sh\nexit 0\n')
    const { main } = mainRepo({ modules: dir })
    const result = runner(main, ['--name', 'brokenshim', '--branch', 'brokenshim'])
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('ready:')
    expect(result.stderr).toMatch(/h must be the reviewed husky 9\.1\.7 shim/)
  })

  it.each([
    ['放在相對新樹的位置 → 提醒（h 在新樹解析）', true],
    ['只放在相對主樹的位置 → 不提醒（h 找不到它）', false],
  ])('XDG_CONFIG_HOME 是相對路徑 ../xdg，init.sh %s', (_, besideWorktrees) => {
    const { root, main } = mainRepo()
    // 新樹是 <main>.worktrees/rel；從新樹看 ../xdg＝<main>.worktrees/xdg，從主樹看＝<root>/xdg
    const base = besideWorktrees ? `${main}.worktrees` : root
    mkdirSync(join(base, 'xdg', 'husky'), { recursive: true })
    writeFileSync(join(base, 'xdg', 'husky', 'init.sh'), 'exit 0\n')
    const result = runIn(main, 'rel', runnerEnv('../xdg'))
    expect(result.status, result.stderr).toBe(0)
    if (besideWorktrees) {
      expect(result.stdout).toContain('warning: ../xdg/husky/init.sh exists')
    } else {
      expect(result.stdout).not.toContain('husky runs it before every hook')
    }
  })

  // ── Codex R22、R24、R26：執行環境不在 ready 的宣稱裡。runner 照印 ready、輸出寫明不驗；
  // 這個見證把限制釘住——那種環境下 commit 確實會跳過專案 hook，輸出不能假裝驗過 ──
  it.each([
    ['PATH 上的 sh 換成直接 exit 0', 'path'],
    ['node_modules/.bin/sh 換成直接 exit 0', 'bin'],
  ])('%s → ready，輸出寫明不驗 shell 環境；這個環境下 commit 會跳過專案 hook', (_, where) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-new-env-')))
    roots.push(root)
    let modules = REAL_MODULES
    const env = { ...process.env }
    delete env.HUSKY
    if (where === 'bin') {
      modules = join(root, 'modules')
      mkdirSync(join(modules, 'husky'), { recursive: true })
      mkdirSync(join(modules, '.bin'), { recursive: true })
      for (const file of ['bin.js', 'index.js', 'package.json', 'husky']) {
        writeFileSync(join(modules, 'husky', file), readFileSync(join(REAL_MODULES, 'husky', file)))
      }
      writeFileSync(join(modules, '.bin', 'sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    } else {
      const bin = join(root, 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      env.PATH = `${bin}:${process.env.PATH}`
    }
    const { root: repoRoot, main } = mainRepo({ modules })
    const result = runIn(main, 'envlimit', env)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('ready:')
    expect(result.stdout).toContain('the shell environment that runs the hooks at commit time')
    const target = `${main}.worktrees/envlimit`
    writeFileSync(join(target, 'change.txt'), 'x\n')
    git(target, 'add', 'change.txt')
    const commit = spawnSync('git', ['commit', '-q', '-m', 'actual'], {
      cwd: target,
      encoding: 'utf8',
      env,
    })
    expect(commit.status, commit.stderr).toBe(0)
    expect(existsSync(join(repoRoot, 'hook-ran'))).toBe(false)
  })

  it('runner 不執行使用者的 init.sh（init.sh 只提醒）', () => {
    const { root, main } = mainRepo()
    const xdg = xdgWith(root, `touch '${join(root, 'init-ran')}'\n`)
    const result = runIn(main, 'noinitrun', runnerEnv(xdg))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`warning: ${join(xdg, 'husky', 'init.sh')} exists`)
    expect(existsSync(join(root, 'init-ran'))).toBe(false)
  })

  // Codex R28：init.sh 提醒不能靠 PATH 上的 sh——那支 sh 對 `-c` 的處理會決定提醒印不印
  it('PATH 上的 sh 對 -c 直接 exit 0、init.sh 存在 → 照樣提醒；那個環境下 commit 確實執行了 init.sh', () => {
    const { root, main } = mainRepo()
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'sh'),
      '#!/bin/sh\nif [ "$1" = "-c" ]; then exit 0; fi\nexec /bin/sh "$@"\n',
      { mode: 0o755 }
    )
    const xdg = xdgWith(root, `touch '${join(root, 'init-ran')}'\nexit 0\n`)
    const env = { ...runnerEnv(xdg), PATH: `${bin}:${process.env.PATH}` }
    const result = runIn(main, 'shc', env)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`warning: ${join(xdg, 'husky', 'init.sh')} exists`)
    expect(existsSync(join(root, 'init-ran'))).toBe(false)
    const target = `${main}.worktrees/shc`
    writeFileSync(join(target, 'change.txt'), 'x\n')
    git(target, 'add', 'change.txt')
    const commit = spawnSync('git', ['commit', '-q', '-m', 'actual'], {
      cwd: target,
      encoding: 'utf8',
      env,
    })
    expect(commit.status, commit.stderr).toBe(0)
    expect(existsSync(join(root, 'init-ran'))).toBe(true)
    expect(existsSync(join(root, 'hook-ran'))).toBe(false)
  })

  it('--checkout 既有 branch', () => {
    const { main } = mainRepo()
    const result = runner(main, ['--name', 'ex', '--checkout', 'existing'])
    expect(result.status, result.stderr).toBe(0)
    expect(git(`${main}.worktrees/ex`, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('existing')
  })

  it.each([
    [
      '目的地已存在',
      (main) => mkdirSync(`${main}.worktrees/taken`, { recursive: true }),
      ['--name', 'taken', '--branch', 'b1'],
      /already exists/,
    ],
    [
      'base 解不到',
      () => {},
      ['--name', 'nb', '--branch', 'b2', '--base', 'origin/nope'],
      /cannot resolve origin\/nope/,
    ],
    [
      'branch 已存在',
      () => {},
      ['--name', 'dup', '--branch', 'existing'],
      /git worktree add failed/,
    ],
  ])('%s → exit 1，不多出 worktree', (_, prepare, args, message) => {
    const { main } = mainRepo()
    prepare(main)
    const before = worktreeCount(main)
    const result = runner(main, args)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(message)
    expect(worktreeCount(main)).toBe(before)
  })

  it('磁碟剩餘空間不夠 → 不建 worktree', () => {
    const { main } = mainRepo()
    const env = { ...process.env }
    delete env.HUSKY
    const result = spawnSync(
      process.execPath,
      [RUNNER, '--name', 'big', '--branch', 'big', '--min-free-gib', '100000000'],
      { cwd: main, encoding: 'utf8', env }
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/free disk .* < --min-free-gib 100000000/)
    expect(existsSync(`${main}.worktrees/big`)).toBe(false)
  })
})

describe('parseArgs', () => {
  it.each([
    [['--name', '../x', '--branch', 'b'], /plain directory name/],
    [['--name', 'a/b', '--branch', 'b'], /plain directory name/],
    [['--name', 'x'], /exactly one of --branch or --checkout/],
    [['--name', 'x', '--branch', 'b', '--checkout', 'c'], /exactly one of --branch or --checkout/],
    [
      ['--name', 'x', '--checkout', 'c', '--base', 'origin/main'],
      /--base only applies to --branch/,
    ],
    [['--name', 'x', '--branch', 'b', '--min-free-gib', '-1'], /--min-free-gib must be >= 0/],
    [['--name', 'x', '--branch'], /--branch needs a value/],
    [['--name', 'x', '--yolo', '1'], /unknown argument/],
  ])('%j → 丟錯', (args, message) => {
    expect(() => parseArgs(args)).toThrow(message)
  })

  it('預設 base 是 origin/main、最低剩餘空間 2 GiB', () => {
    expect(parseArgs(['--name', 'x', '--branch', 'b'])).toMatchObject({
      base: 'origin/main',
      minFreeGib: 2,
      checkout: null,
    })
  })
})
