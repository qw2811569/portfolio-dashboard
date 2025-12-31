// @ts-check
//
// `scripts/sandbox-gc.mjs` 的行為驗證。
//
// 這支會刪目錄，所以測試要證的不只是「該刪的有刪」，更重要的是**不該刪的一個都沒動**。
// 一律從程序外觀察：假的 `git`／`gh`／`lsof`／`df`／`du` 走 PATH，讀 exit code、
// stdout、以及假指令收到的序列。`rm` 的 shim 是真的刪——不然「刪完驗屍」那段驗不到。

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// SANDBOX_GC_SCRIPT_UNDER_TEST：mutation／修前見證拿同一組測試跑另一份 gc（gc 不靠自己的位置找任何東西）
const SCRIPT =
  process.env.SANDBOX_GC_SCRIPT_UNDER_TEST || path.join(REPO_ROOT, 'scripts', 'sandbox-gc.mjs')
// Pin the same Node binary as the GC child without a second PATH lookup for each fake command.
// Keep the portable env form if the executable cannot be represented in a short shebang.
const SHIM_INTERPRETER =
  process.execPath.length < 120 && !/\s/u.test(process.execPath)
    ? process.execPath
    : '/usr/bin/env node'

/** @type {string} */
let sandbox

beforeEach(() => {
  // realpath：macOS 的 tmpdir 在 /var 底下，而 /var 是 symlink——gc 只刪字面路徑上的樹（見 sandbox-gc.mjs 檔頭）
  sandbox = realpathSync(mkdtempSync(path.join(tmpdir(), 'sandbox-gc-test-')))
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

/**
 * 造一個真的存在的工作樹目錄，並把**根目錄**的 mtime 往回撥。
 *
 * @param {string} name
 * @param {number} ageHours
 * @param {string[]} [subdirs] 要先建好的子目錄（建目錄會改到根目錄 mtime，所以
 *   必須在撥老之前建完）
 */
function worktreeDir(name, ageHours = 48, subdirs = []) {
  const dir = path.join(sandbox, 'wt', name)
  mkdirSync(dir, { recursive: true })
  for (const sub of subdirs) mkdirSync(path.join(dir, sub), { recursive: true })
  const when = new Date(Date.now() - ageHours * 3600000)
  utimesSync(dir, when, when)
  return dir
}

/** @param {Record<string, unknown>} scenario */
function installFakes(scenario) {
  const binDir = path.join(sandbox, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(sandbox, 'scenario.json'), JSON.stringify(scenario))

  const shim = `#!${SHIM_INTERPRETER}
const fs = require('node:fs')
const path = require('node:path')
const SANDBOX = ${JSON.stringify(sandbox)}
const name = process.env.SANDBOX_SHIM_NAME || path.basename(process.argv[1])
const argv = process.argv.slice(2)
const scenario = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'scenario.json'), 'utf8'))
fs.appendFileSync(path.join(SANDBOX, 'calls.log'), name + ' ' + argv.join(' ') + '\\n')
const joined = argv.join(' ')
// scenario.snapshotOnRemove：第一次 worktree remove／rm 的那一刻，把 gc 寫進 stdout 檔的內容複製一份——
// 從程序外看「刪之前印了什麼」，不拿 stdout 字串的位置代替（#29 R29 c3）
const gate = scenario.gateConfigOn
if (gate && name === gate.name && joined.includes(gate.pattern)) {
  fs.mkdirSync(path.dirname(gate.file), { recursive: true })
  fs.writeFileSync(gate.file, JSON.stringify(gate.config))
}
const snap = scenario.snapshotOnRemove
if (snap && !fs.existsSync(snap.to) && (name === 'rm' || (name === 'git' && joined.includes('worktree remove')))) {
  fs.copyFileSync(snap.from, snap.to)
}
// 從 prune 子程序入口取證：最新失效註冊必須在 prune 開始前已送出。
const pruneSnap = scenario.snapshotOnPrune
if (pruneSnap && name === 'git' && joined === 'worktree prune') {
  fs.copyFileSync(pruneSnap.from, pruneSnap.to)
}
// rm 的 shim 真的刪：script 刪完會 existsSync 驗屍，假 rm 會讓那段永遠報失敗，
// 「有沒有真的驗屍」就測不到了。
if (name === 'rm') {
  // scenario.rm.fail：模擬刪不掉（例如權限），什麼都不動、回傳失敗
  if (scenario.rm && scenario.rm.fail) process.exit(1)
  for (const target of argv.filter((a) => !a.startsWith('-'))) {
    fs.rmSync(target, { recursive: true, force: true })
  }
  process.exit(0)
}
const table = scenario[name] || {}
const keys = Object.keys(table).sort((a, b) => b.length - a.length)
// scenario.realGit：指定的 git 指令交給真 git（同一個 cwd、同一份環境變數），從外面驗 git 自己會怎麼回（#29 R14）
if (name === 'git' && scenario.realGit && scenario.realGit.patterns.some((p) => joined.includes(p))) {
  const real = require('node:child_process').spawnSync(scenario.realGit.bin, argv, { stdio: 'inherit' })
  // scenario.realGit.afterFirstConfig：第一次讀設定（config --show-origin）完成後，改寫指定的設定檔一次（#29 R34 F4）
  const rotate = scenario.realGit.afterFirstConfig
  const rotated = path.join(SANDBOX, 'config-rotated')
  if (rotate && joined.includes('config --show-origin') && !fs.existsSync(rotated)) {
    fs.writeFileSync(rotated, '1')
    fs.writeFileSync(rotate.file, fs.readFileSync(rotate.file, 'utf8').replace(rotate.from, rotate.to))
  }
  process.exit(real.status === null ? 1 : real.status)
}
const hit = keys.find((key) => joined.includes(key))
if (!hit) { process.exit(0) }
const entry = table[hit]
if (typeof entry === 'string') {
  // 真 git 的 --porcelain -z：屬性以 NUL 結尾。情境用換行寫；本身已含 NUL 的（測路徑裡的換行）照原樣
  const zOut = argv.includes('-z') && !entry.includes('\\0') ? entry.replace(/\\n/g, '\\0') : entry
  process.stdout.write(zOut)
  process.exit(0)
}
// 模擬「這個指令執行期間有別人寫／刪了檔」：touch 建檔、removePaths 刪路徑
for (const file of entry.touch || []) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'written during the command\\n')
}
for (const target of entry.removePaths || []) fs.rmSync(target, { recursive: true, force: true })
for (const dir of entry.mkdir || []) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
if (entry.sequence) {
  const counterFile = path.join(SANDBOX, 'seq-' + name + '.txt')
  let n = 0
  try { n = Number(fs.readFileSync(counterFile, 'utf8')) || 0 } catch { n = 0 }
  fs.writeFileSync(counterFile, String(n + 1))
  process.stdout.write(entry.sequence[Math.min(n, entry.sequence.length - 1)])
  process.exit(0)
}
if (entry.stdout) process.stdout.write(entry.stdout)
if (entry.stderr) process.stderr.write(entry.stderr)
process.exit(entry.exit || 0)
`
  // scenario.unlimitShims：gc 跑在 `ulimit -S -f` 底下時（見 runScript 的 fileLimitKib），假指令繼承了那個上限，
  // calls.log 會先寫不進去。改成先把軟上限調回來再跑同一份 shim
  const shimFile = path.join(binDir, 'shim.cjs')
  if (scenario.unlimitShims) writeFileSync(shimFile, shim.replace(/^#!.*\n/u, ''))
  for (const name of ['git', 'gh', 'lsof', 'df', 'du', 'rm']) {
    const wrapper =
      '#!/bin/sh\nulimit -S -f unlimited\n' +
      `SANDBOX_SHIM_NAME=${name} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(shimFile)} "$@"\n`
    writeFileSync(path.join(binDir, name), scenario.unlimitShims ? wrapper : shim, { mode: 0o755 })
  }
  return binDir
}

/**
 * @param {Record<string, unknown>} scenario
 * @param {string[]} [argv]
 */
/** 測試本身可能跑在 git hook 裡（帶著 GIT_DIR、GIT_INDEX_FILE）；gc 遇到會拒跑，真 git 也會讀錯 repo，所以不繼承 */
const GIT_LOCATION_RE =
  /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/u
const inheritedEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCATION_RE.test(name)))

/**
 * @param {Record<string, unknown>} scenario
 * @param {string[]} [argv]
 * @param {{cwd?: string, env?: Record<string, string>, pathEntries?: string[], stdoutFile?: string | null,
 *   fileLimitKib?: number | null}} [options]
 *   pathEntries：接在假指令目錄後面的 PATH 項；pathAppend：接在 PATH 最後面的項；stdoutFile：gc 的 stdout 直接寫進這個檔（不經 pipe）；
 *   fileLimitKib：用 `ulimit -f` 限制 gc 寫檔的大小（單位 1024 bytes），造「stdout 寫不出去」
 */
function runScript(
  scenario,
  argv = [],
  {
    cwd = sandbox,
    env = {},
    pathEntries = [],
    pathAppend = [],
    stdoutFile = null,
    fileLimitKib = null,
  } = {}
) {
  const binDir = installFakes(scenario)
  let stdout = ''
  let stderr = ''
  let status = 0
  const out = stdoutFile === null ? 'pipe' : openSync(stdoutFile, 'w')
  const [bin, args] =
    fileLimitKib === null
      ? [process.execPath, [SCRIPT, ...argv]]
      : // bash 的 ulimit -f 單位是 1024 bytes（POSIX sh 有的是 512）；只設軟上限，假指令才調得回來
        [
          '/bin/bash',
          ['-c', `ulimit -S -f ${fileLimitKib}; exec "$0" "$@"`, process.execPath, SCRIPT, ...argv],
        ]
  try {
    stdout = execFileSync(bin, args, {
      encoding: 'utf8',
      cwd,
      env: {
        ...inheritedEnv(),
        // 不讀這台電腦的 git 設定：真設定裡的 credential.helper、hooksPath 是 UNKNOWN，會讓每個對照組都留著（#29）
        HOME: path.join(sandbox, 'home'),
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        PATH: [binDir, ...pathEntries, process.env.PATH, ...pathAppend].join(':'),
        SANDBOX_GC_GH: path.join(binDir, 'gh'),
        ...env,
      },
      stdio: ['ignore', out, 'pipe'],
    })
  } catch (error) {
    const err = /** @type {{status?: number, stdout?: string, stderr?: string}} */ (error)
    status = err.status ?? -1
    stdout = err.stdout || ''
    stderr = err.stderr || ''
  } finally {
    if (typeof out === 'number') closeSync(out)
  }
  if (stdoutFile !== null) stdout = readFileSync(stdoutFile, 'utf8')
  const callsFile = path.join(sandbox, 'calls.log')
  const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n') : []
  return { status, stdout, stderr, calls }
}

/**
 * 一個「主工作樹 + 一個候選」的 scenario。候選預設每一項都命中，
 * 所以每個 case 只要覆寫它想測的那一項。
 * @param {{dir: string, branch?: string | null, overrides?: Record<string, unknown>}} spec
 */
function scenarioFor(spec) {
  const mainDir = path.join(sandbox, 'wt', '_main')
  mkdirSync(mainDir, { recursive: true })
  const branchLine =
    spec.branch === null ? '' : `branch refs/heads/${spec.branch || 'feature/done'}\n`
  return {
    gh: {
      '--version': 'gh 2.0\n',
      'pr list': JSON.stringify([{ number: 700, state: 'MERGED' }]),
    },
    lsof: { '-d cwd': 'n/somewhere/else\n' },
    df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
    du: { '-sk': '350000\t' + spec.dir + '\n' },
    git: {
      'worktree list': `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\nworktree ${spec.dir}\nHEAD bbb\n${branchLine}\n`,
      'status --porcelain': '',
      'ls-files --others --ignored': 'node_modules/vitest/index.js\n',
      'for-each-ref': 'refs/remotes/origin/main\nrefs/remotes/origin/feature/done\n',
      'rev-parse HEAD': 'bbbbbbbbbbbb\n',
      'merge-base --is-ancestor': { exit: 0 },
      ...(spec.overrides || {}),
    },
  }
}

// 大小寫不敏感的檔案系統（macOS 預設）：兩個字串不同、卻是同一個目錄。比 inode 才抓得到。
// 大小寫敏感的檔案系統（CI 的 Linux）造不出這種別名，用到它的格子在那裡明講跳過
const caseInsensitive = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), 'sandbox-gc-case-'))
  try {
    return existsSync(probe.toUpperCase()) && existsSync(probe.toLowerCase())
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()
/** @param {string} dir 同一個目錄的另一種大小寫寫法（最後一段轉大寫） */
const upperOf = (dir) => path.join(path.dirname(dir), path.basename(dir).toUpperCase())
// root 不受目錄權限限制，造不出「讀不到」
const isRoot = process.getuid?.() === 0
/** 真 git（測試程序自己的 PATH 沒有 shim）：scenario.realGit 指定的指令由 shim 轉交給它，從外面驗 git 自己的行為 */
const REAL_GIT = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()

describe('sandbox-gc', () => {
  it('active gate config retains a pin without process references, even with --apply', () => {
    const dir = worktreeDir('gate-pin', 48)
    const state = path.join(sandbox, 'gate-state')
    mkdirSync(state)
    writeFileSync(
      path.join(state, 'config.json'),
      JSON.stringify({
        version: 1,
        state: 'PROPOSED_NOT_ACTIVE',
        entries: [
          {
            entry: 'P1:entry.mjs',
            sourcePath: path.join(dir, 'entry.mjs'),
            sourceSha256: 'a'.repeat(64),
          },
        ],
      })
    )
    // No source file and no process: config still retains its approved location.
    const result = runScript(scenarioFor({ dir }), ['--apply', '--accept-unverified-config'], {
      env: { JCV_FINMIND_RESEARCH_STATE: state },
    })
    expect(result.status).toBe(0)
    expect(existsSync(dir)).toBe(true)
    expect(result.stdout).toContain('FINMIND_GATE_CONFIG_DEPENDENCY')
    expect(result.calls.some((c) => c.includes('worktree remove'))).toBe(false)
  })

  it('unreadable gate config stops cleanup before any removal', () => {
    const dir = worktreeDir('gate-untrusted', 48)
    const state = path.join(sandbox, 'gate-state')
    mkdirSync(state)
    writeFileSync(path.join(state, 'config.json'), '{')
    const result = runScript(scenarioFor({ dir }), ['--apply', '--accept-unverified-config'], {
      env: { JCV_FINMIND_RESEARCH_STATE: state },
    })
    expect(result.status).toBe(3)
    expect(existsSync(dir)).toBe(true)
    expect(result.calls.some((c) => c.includes('worktree remove'))).toBe(false)
  })

  for (const phase of ['df', 'git']) {
    it(`gate config added during ${phase} blocks apply-stage cleanup`, () => {
      const dir = worktreeDir('gate-late', 48)
      const state = path.join(sandbox, 'gate-state')
      const scenario = scenarioFor({ dir })
      scenario.gateConfigOn = {
        name: phase,
        pattern: phase === 'df' ? '-k /' : 'worktree remove',
        file: path.join(state, 'config.json'),
        config: {
          version: 1,
          entries: [
            {
              entry: 'P1:entry.mjs',
              sourcePath: path.join(dir, 'entry.mjs'),
              sourceSha256: 'a'.repeat(64),
            },
          ],
        },
      }
      const result = runScript(scenario, ['--apply', '--accept-unverified-config'], {
        env: { JCV_FINMIND_RESEARCH_STATE: state },
      })
      expect(result.status).toBe(1)
      expect(existsSync(dir)).toBe(true)
      expect(result.calls.some((c) => c.startsWith('rm '))).toBe(false)
      if (phase === 'df')
        expect(result.calls.some((c) => c.includes('worktree remove'))).toBe(false)
    })
  }

  it('PR 還開著就留著，而且完全不呼叫 worktree remove', () => {
    const dir = worktreeDir('open')
    const result = runScript(
      {
        ...scenarioFor({ dir }),
        gh: {
          '--version': 'gh 2.0\n',
          'pr list': JSON.stringify([{ number: 701, state: 'OPEN' }]),
        },
        lsof: { '-d cwd': 'n/somewhere/else\n' },
        df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
      },
      ['--apply']
    )
    expect(result.stdout).toContain('#701 還開著')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(dir)).toBe(true)
  })

  it('HEAD 沒被任何 origin ref 涵蓋就留著——這是唯一擋得住「刪掉會弄丟 commit」的那道', () => {
    const dir = worktreeDir('orphan')
    const result = runScript(
      scenarioFor({ dir, overrides: { 'merge-base --is-ancestor': { exit: 1 } } }),
      ['--apply']
    )
    expect(result.stdout).toContain('沒有被任何 origin ref 涵蓋')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(dir)).toBe(true)
  })

  it('detached HEAD 只要被 origin ref 涵蓋就可回收，理由要指名是哪個 ref', () => {
    const dir = worktreeDir('detached')
    const result = runScript(scenarioFor({ dir, branch: null }))
    expect(result.stdout).toContain('可回收')
    expect(result.stdout).toContain('detached bbbbbbbb')
    expect(result.stdout).toContain('origin/main')
  })

  it('查不到 PR 就留著——「沒有 PR」不是「已經結束」', () => {
    const dir = worktreeDir('nopr')
    const result = runScript(
      { ...scenarioFor({ dir }), gh: { '--version': 'gh 2.0\n', 'pr list': '[]' } },
      ['--apply']
    )
    expect(result.stdout).toContain('沒有對應的 PR，狀態未知')
    expect(existsSync(dir)).toBe(true)
  })

  it('還有 process 的 cwd 在裡面就留著', () => {
    const dir = worktreeDir('busy')
    const result = runScript({ ...scenarioFor({ dir }), lsof: { '-d cwd': `n${dir}/sub\n` } }, [
      '--apply',
    ])
    expect(result.stdout).toContain('還有 process 的 cwd 在')
    expect(existsSync(dir)).toBe(true)
  })

  it('太新就留著，門檻吃 --min-age-hours', () => {
    const dir = worktreeDir('fresh', 1)
    const kept = runScript(scenarioFor({ dir }), ['--min-age-hours', '6'])
    expect(kept.stdout).toContain('門檻 6')
    const reclaimable = runScript(scenarioFor({ dir }), ['--min-age-hours', '0.5'])
    expect(reclaimable.stdout).toContain('可回收')
  })

  it('--min-age-hours 空字串 exit 2，不會靜默變成零門檻', () => {
    // Number('') === 0：不擋的話「--min-age-hours=」等於把年齡門檻整個關掉，
    // 而輸出看起來一切正常（`feedback_number_null_zero_trap` 同型）。
    const dir = worktreeDir('x')
    const result = runScript(scenarioFor({ dir }), ['--min-age-hours='])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--min-age-hours')
  })

  it('dry-run 不刪，且明講 du 不等於可回收空間', () => {
    const dir = worktreeDir('dry')
    const result = runScript(scenarioFor({ dir }))
    expect(result.stdout).toContain('可回收')
    expect(result.stdout).toContain('dry-run，什麼都沒動')
    expect(result.stdout).toContain('APFS')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(dir)).toBe(true)
    expect(result.status).toBe(0)
  })

  it('--apply 真的刪掉，回收量報的是 df 前後差不是 du', () => {
    const dir = worktreeDir('gone')
    const scenario = scenarioFor({ dir })
    // df 前後差 = (2097152 - 1048576) KiB = 1.00 GiB；du 說 350000 KiB = 0.33 GiB。
    // 斷言必須釘住 1.00：只斷言「回收 1/1 個」的話，把回收量改成 du 加總
    // 這個 case 仍會綠——mutation 驗過，那樣寫等於沒有牙。
    scenario.df = {
      '-k /': {
        sequence: [
          'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n',
          'Filesystem 1024-blocks Used Available\n/dev/x 100 50 2097152\n',
        ],
      },
    }
    const result = runScript(scenario, ['--apply'])
    expect(existsSync(dir)).toBe(false)
    expect(result.stdout).toMatch(/回收 1\/1 個/)
    expect(result.stdout).toContain('+1.00 GiB')
    expect(result.status).toBe(0)
  })

  it('巢狀子目錄裡的新檔案算「還在用」—— 只看根目錄 mtime 會漏掉整棵樹的活動', () => {
    // POSIX 的目錄 mtime 只在該目錄的直接 entry 增刪時更新。實測對一棵樹寫
    // src/deep/file.js，根目錄 mtime 一秒都沒變。所以只看根目錄的話，一個持續
    // 在 src/** 或 .tmp/<topic>/ 內工作六小時的 review 沙箱，根目錄 mtime 會凍結
    // 在建立後不久，「夠舊」這道門檻直接放行。
    // 先建子目錄再撥老根目錄：建目錄會把 src 加成根目錄的直接 entry。
    const dir = worktreeDir('nested', 48, ['src/deep'])
    // 前提檢查：根目錄自己確實是舊的，所以下面若判成「還在用」只可能是巢狀檔案造成的
    expect((Date.now() - statSync(dir).mtimeMs) / 3600000).toBeGreaterThan(24)
    writeFileSync(path.join(dir, 'src', 'deep', 'just-written.js'), 'x\n')
    // 再確認一次：寫巢狀檔案沒有改到根目錄 mtime
    expect((Date.now() - statSync(dir).mtimeMs) / 3600000).toBeGreaterThan(24)

    const result = runScript(scenarioFor({ dir }), ['--min-age-hours', '6'])
    expect(result.stdout).toContain('門檻 6')
    // 不能寫 not.toContain('可回收')——結尾那句「沒有可回收的」**包含**這三個字，
    // 斷言會以錯誤的理由紅（子字串比對的老陷阱）。釘住結論那一句。
    expect(result.stdout).toContain('沒有可回收的')
  })

  it('走訪跳過 node_modules —— 那裡的 mtime 不代表有人在用這棵樹', () => {
    // 反向對照：少了 SKIP_DIRS，一次 npm ci 就會讓每棵樹永遠「很新」，
    // 這支 runner 就再也刪不掉任何東西。
    const dir = worktreeDir('skipped', 48, ['node_modules/somepkg'])
    writeFileSync(path.join(dir, 'node_modules', 'somepkg', 'index.js'), 'x\n')

    const result = runScript(scenarioFor({ dir }), ['--min-age-hours', '6'])
    expect(result.stdout).toContain('可回收')
  })

  it('被 git worktree lock 鎖住就留著 —— 那是唯一的「不要回收我」機制', () => {
    const dir = worktreeDir('locked')
    const mainDir = path.join(sandbox, 'wt', '_main')
    mkdirSync(mainDir, { recursive: true })
    const result = runScript(
      {
        gh: {
          '--version': 'gh 2.0\n',
          'pr list': JSON.stringify([{ number: 700, state: 'MERGED' }]),
        },
        lsof: { '-d cwd': 'n/somewhere/else\n' },
        df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
        du: { '-sk': '350000\t' + dir + '\n' },
        git: {
          // porcelain 的 locked 欄位；舊版 parser 整個丟掉，於是它在判準裡不存在
          'worktree list': `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\nworktree ${dir}\nHEAD bbb\nbranch refs/heads/feature/done\nlocked 正在跑 VM 驗證\n\n`,
          'status --porcelain': '',
          'ls-files --others --ignored': 'node_modules/vitest/index.js\n',
          'for-each-ref': 'refs/remotes/origin/main\nrefs/remotes/origin/feature/done\n',
          'rev-parse HEAD': 'bbbbbbbbbbbb\n',
          'merge-base --is-ancestor': { exit: 0 },
        },
      },
      ['--apply']
    )
    expect(result.stdout).toContain('被 git worktree lock 鎖住')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(result.calls.join('\n')).not.toMatch(/^rm -rf/m)
    expect(existsSync(dir)).toBe(true)
  })

  it('worktree remove 因 lock 被拒時不補 rm -rf —— 硬刪等於繞過 lock', () => {
    // 第二道：即使某個 locked 的樹通過了前面的判準（例如 porcelain 沒印 locked），
    // remove 被 git 拒絕之後也不能硬刪。
    const dir = worktreeDir('lockrefuse')
    const result = runScript(
      scenarioFor({
        dir,
        overrides: {
          'worktree remove': {
            exit: 1,
            stderr: "fatal: '" + dir + "' is locked; use --force twice\n",
          },
        },
      }),
      ['--apply']
    )
    expect(result.stdout).toContain('被 lock，未刪')
    expect(result.calls.join('\n')).not.toMatch(/^rm -rf/m)
    expect(existsSync(dir)).toBe(true)
    expect(result.status).toBe(1)
  })

  it('有值錢的 gitignored 檔案就留著 —— porcelain 看不到它們，而回收是 rm -rf', () => {
    // 這是 P0：`git status --porcelain` 預設不列被 ignore 的路徑，所以
    // `.env.local`（本機 secret）與 `.tmp/<topic>/`（CLAUDE.md 明定多 LLM round 的
    // brief 與 consensus 只住這裡、不進 git）對舊判準完全隱形，會被 rm -rf 連坐刪掉。
    const dir = worktreeDir('precious')
    const result = runScript(
      scenarioFor({
        dir,
        overrides: {
          'ls-files --others --ignored':
            '.env.local\n.tmp/round-3/brief.md\nnode_modules/vitest/index.js\n',
        },
      }),
      ['--apply']
    )
    expect(result.stdout).toContain('不在可拋棄清單裡的 ignored 路徑')
    expect(result.stdout).toContain('.env.local')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(dir)).toBe(true)
  })

  it('可拋棄目錄裡的檔案仍以 leaf 比對 —— status --ignored=matching 只報到目錄層會漏', () => {
    // 實測：一棵樹放 dist/local.key，`git status --porcelain --ignored=matching` 只印
    // `!! dist/`，而 dist 在可拋棄清單裡 —— 那個 key 會被 rm -rf 帶走而判準全程看不到。
    // `git ls-files --others --ignored` 印的是 leaf，所以比對作用在真正的路徑上。
    // （dist/ 底下的東西仍判為可拋棄是刻意的：建置產物不該放要保護的東西。
    //   真正的分界是 .tmp/ 與 .env*，它們不在清單裡——下面兩條就是。）
    const dir = worktreeDir('leafcheck')
    const result = runScript(
      scenarioFor({
        dir,
        overrides: {
          'ls-files --others --ignored': 'dist/local.key\n.tmp/round-9/consensus.md\n',
        },
      }),
      ['--apply']
    )
    expect(result.stdout).toContain('不在可拋棄清單裡的 ignored 路徑')
    expect(result.stdout).toContain('.tmp/round-9/consensus.md')
    expect(existsSync(dir)).toBe(true)
  })

  it('只有可拋棄的 ignored 產物時照樣回收 —— 否則這支永遠刪不掉任何東西', () => {
    // 反向對照：少了這一條，上面那條可以靠「永遠留著」通過，等於沒有鑑別力。
    const dir = worktreeDir('disposable')
    const result = runScript(
      scenarioFor({
        dir,
        overrides: {
          'ls-files --others --ignored':
            'node_modules/vitest/index.js\ndist/bundle.js\ncoverage/lcov.info\n',
        },
      })
    )
    expect(result.stdout).toContain('可回收')
    expect(result.stdout).not.toContain('ignored 路徑')
  })

  // 2026-10-01：替 worktree 補 `npx husky` 之後，6 棵樹都只因為 `.husky/_/` 的 17 個產生檔被判成回收不了。
  // 「證明重建得回來」被打穿四次（主樹副本、權限與 hardlink、自訂 xattr、群組；Codex R2–R8），
  // 改成保存：`--apply` 刪樹前把整個 `.husky/_` rename 到旁邊的 `.sandbox-gc-archive/`。
  // 同一個磁碟內 rename 不換 inode，所以下面直接比 inode：同一個 inode＝什麼 metadata 都沒丟。
  describe('`.husky/_/` 刪樹前整個搬去封存', () => {
    const old = () => new Date(Date.now() - 48 * 3600000)
    /** 寫真檔，再把檔與上層目錄的時間撥回 48 小時前，免得「最近有人動過」先擋下 */
    const writeHooks = (root, files) => {
      const hooks = path.join(root, '.husky', '_')
      mkdirSync(hooks, { recursive: true })
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(path.join(hooks, name), content)
        utimesSync(path.join(hooks, name), old(), old())
      }
      for (const dir of [hooks, path.join(root, '.husky'), root]) utimesSync(dir, old(), old())
    }
    const listed = (names) => names.map((name) => `.husky/_/${name}`).join('\n') + '\n'
    const scenarioWith = (dir, lines, overrides = {}) =>
      scenarioFor({ dir, overrides: { 'ls-files --others --ignored': lines, ...overrides } })
    const archiveRoot = (dir) => path.join(path.dirname(dir), '.sandbox-gc-archive')

    it('dry-run：不管內容，`.husky/_` 不擋回收、說明刪樹前會搬去哪，而且什麼都沒動', () => {
      const dir = worktreeDir('husky-dry')
      writeHooks(dir, { 'pre-commit': 'custom hook', 'notes.txt': 'mine' })
      const result = runScript(scenarioWith(dir, listed(['pre-commit', 'notes.txt'])))
      expect(result.stdout).toContain('可回收')
      expect(result.stdout).toContain(`刪樹前先搬到 ${archiveRoot(dir)}/`)
      expect(existsSync(path.join(dir, '.husky', '_', 'notes.txt'))).toBe(true)
      expect(existsSync(archiveRoot(dir))).toBe(false)
    })

    it('--apply：整個目錄搬進封存，每個檔還是同一個 inode（內容、權限、owner 都沒變），樹刪掉', () => {
      const dir = worktreeDir('husky-apply')
      writeHooks(dir, {
        'pre-commit': '#!/usr/bin/env sh\n. "$(dirname "$0")/h"',
        'notes.txt': 'mine',
      })
      chmodSync(path.join(dir, '.husky', '_', 'pre-commit'), 0o777)
      utimesSync(path.join(dir, '.husky', '_', 'pre-commit'), old(), old())
      const before = Object.fromEntries(
        ['pre-commit', 'notes.txt'].map((name) => {
          const file = path.join(dir, '.husky', '_', name)
          const stat = lstatSync(file)
          return [
            name,
            {
              ino: stat.ino,
              mode: stat.mode,
              uid: stat.uid,
              gid: stat.gid,
              bytes: readFileSync(file),
            },
          ]
        })
      )
      const result = runScript(scenarioWith(dir, listed(['pre-commit', 'notes.txt'])), ['--apply'])
      expect(result.status, result.stdout).toBe(0)
      expect(existsSync(dir)).toBe(false)
      const slots = readdirSync(archiveRoot(dir))
      expect(slots).toHaveLength(1)
      const archived = path.join(archiveRoot(dir), slots[0], '_')
      expect(result.stdout).toContain(`封存 ${path.join(dir, '.husky', '_')} → ${archived}`)
      for (const [name, expected] of Object.entries(before)) {
        const file = path.join(archived, name)
        const stat = lstatSync(file)
        expect({
          ino: stat.ino,
          mode: stat.mode,
          uid: stat.uid,
          gid: stat.gid,
          bytes: readFileSync(file),
        }).toEqual(expected)
      }
    })

    it('封存目錄建不起來 → 那棵樹不刪、`.husky/_` 原地不動、根本不呼叫 worktree remove', () => {
      const dir = worktreeDir('husky-no-archive')
      writeHooks(dir, { 'pre-commit': 'x' })
      writeFileSync(archiveRoot(dir), 'a file where the archive directory should be')
      const result = runScript(scenarioWith(dir, listed(['pre-commit'])), ['--apply'])
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('封存失敗')
      expect(existsSync(path.join(dir, '.husky', '_', 'pre-commit'))).toBe(true)
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('late gate config restores archived husky hooks with the original inode', () => {
      const dir = worktreeDir('husky-gate-refusal')
      writeHooks(dir, { 'pre-commit': 'x' })
      const hook = path.join(dir, '.husky', '_', 'pre-commit')
      const ino = lstatSync(hook).ino
      const state = path.join(sandbox, 'gate-state')
      const scenario = scenarioWith(dir, listed(['pre-commit']))
      scenario.gateConfigOn = {
        name: 'git',
        pattern: 'worktree remove',
        file: path.join(state, 'config.json'),
        config: {
          version: 1,
          entries: [
            {
              entry: 'P1:entry.mjs',
              sourcePath: path.join(dir, 'entry.mjs'),
              sourceSha256: 'a'.repeat(64),
            },
          ],
        },
      }
      const result = runScript(scenario, ['--apply', '--accept-unverified-config'], {
        env: { JCV_FINMIND_RESEARCH_STATE: state },
      })
      expect(result.status).toBe(1)
      expect(existsSync(hook)).toBe(true)
      expect(lstatSync(hook).ino).toBe(ino)
      expect(result.stdout).toContain('搬回')
      expect(result.calls.some((c) => c.startsWith('rm '))).toBe(false)
    })

    it('樹因為被 lock 沒刪 → `.husky/_` 搬回原處', () => {
      const dir = worktreeDir('husky-locked')
      writeHooks(dir, { 'pre-commit': 'x' })
      const ino = lstatSync(path.join(dir, '.husky', '_', 'pre-commit')).ino
      const result = runScript(
        scenarioWith(dir, listed(['pre-commit']), {
          'worktree remove': { exit: 128, stderr: 'fatal: cannot remove a locked working tree\n' },
        }),
        ['--apply']
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('搬回')
      expect(lstatSync(path.join(dir, '.husky', '_', 'pre-commit')).ino).toBe(ino)
    })

    it('worktree remove 與 rm 都沒刪掉 → `.husky/_` 也搬回原處', () => {
      const dir = worktreeDir('husky-undeletable')
      writeHooks(dir, { 'pre-commit': 'x' })
      const ino = lstatSync(path.join(dir, '.husky', '_', 'pre-commit')).ino
      const result = runScript(
        { ...scenarioWith(dir, listed(['pre-commit'])), rm: { fail: true } },
        ['--apply']
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('搬回')
      expect(lstatSync(path.join(dir, '.husky', '_', 'pre-commit')).ino).toBe(ino)
    })

    // ── Codex R10 的四個反例 ──
    it('封存根目錄是指回候選樹的 symlink → 不刪那棵樹，`.husky/_` 原地不動', () => {
      const dir = worktreeDir('husky-archive-symlink')
      writeHooks(dir, { 'pre-commit': 'only copy' })
      mkdirSync(path.join(dir, 'staging'), { recursive: true })
      symlinkSync(path.join(dir, 'staging'), archiveRoot(dir))
      for (const each of [path.join(dir, 'staging'), dir]) utimesSync(each, old(), old())
      const result = runScript(scenarioWith(dir, listed(['pre-commit'])), ['--apply'])
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('封存失敗')
      expect(readFileSync(path.join(dir, '.husky', '_', 'pre-commit'), 'utf8')).toBe('only copy')
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('巢狀：內層的 `.husky/_` 在外層裡 → 外層留著；內層照常封存、刪掉，封存讀得到', () => {
      const outer = worktreeDir('husky-outer')
      const inner = path.join(outer, 'inner')
      writeHooks(inner, { 'pre-commit': 'inner hook' })
      utimesSync(outer, old(), old())
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioWith(inner, listed(['pre-commit']), {
          // 內層排在前面：處理它的時候外層還在、也在這一輪要刪的名單裡
          'worktree list':
            `worktree ${mainDir}
HEAD aaa
branch refs/heads/main

` +
            `worktree ${inner}
HEAD bbb
branch refs/heads/feature/done

` +
            `worktree ${outer}
HEAD bbb
branch refs/heads/feature/done

`,
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(
        `${path.join(inner, '.husky', '_')} 與這棵樹重疊（巢狀）：刪這棵會刪到它`
      )
      expect(existsSync(outer)).toBe(true)
      expect(existsSync(inner)).toBe(false)
      const [slot] = readdirSync(archiveRoot(inner))
      expect(readFileSync(path.join(archiveRoot(inner), slot, '_', 'pre-commit'), 'utf8')).toBe(
        'inner hook'
      )
    })

    it('空的 `.husky/_`（git 列不到任何檔）也整個搬，目錄的權限一起保存', () => {
      const dir = worktreeDir('husky-empty')
      writeHooks(dir, {})
      chmodSync(path.join(dir, '.husky', '_'), 0o700)
      utimesSync(path.join(dir, '.husky', '_'), old(), old())
      const before = lstatSync(path.join(dir, '.husky', '_'))
      const result = runScript(scenarioWith(dir, 'node_modules/vitest/index.js\n'), ['--apply'])
      expect(result.status, result.stdout).toBe(0)
      expect(existsSync(dir)).toBe(false)
      const [slot] = readdirSync(archiveRoot(dir))
      const archived = lstatSync(path.join(archiveRoot(dir), slot, '_'))
      expect({ ino: archived.ino, mode: archived.mode }).toEqual({
        ino: before.ino,
        mode: before.mode,
      })
    })

    it('封存之後、刪樹之前 `.husky/_` 又被寫進東西 → 不 rm，新檔留著、原內容在封存', () => {
      const dir = worktreeDir('husky-late-writer')
      writeHooks(dir, { 'pre-commit': 'original' })
      const late = path.join(dir, '.husky', '_', 'late-note.txt')
      const result = runScript(
        scenarioWith(dir, listed(['pre-commit']), { 'worktree remove': { touch: [late] } }),
        ['--apply']
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('又出現了')
      expect(existsSync(late)).toBe(true)
      const [slot] = readdirSync(archiveRoot(dir))
      expect(readFileSync(path.join(archiveRoot(dir), slot, '_', 'pre-commit'), 'utf8')).toBe(
        'original'
      )
      expect(result.stdout).toContain(path.join(archiveRoot(dir), slot, '_'))
      expect(result.calls.some((call) => call.startsWith('rm '))).toBe(false)
    })

    it('樹沒刪成、而且 `.husky` 上層也被刪掉了 → 補建上層再搬回', () => {
      const dir = worktreeDir('husky-parent-gone')
      writeHooks(dir, { 'pre-commit': 'original' })
      const result = runScript(
        {
          ...scenarioWith(dir, listed(['pre-commit']), {
            'worktree remove': { removePaths: [path.join(dir, '.husky')] },
          }),
          rm: { fail: true },
        },
        ['--apply']
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('搬回')
      expect(readFileSync(path.join(dir, '.husky', '_', 'pre-commit'), 'utf8')).toBe('original')
    })

    it('搬不回去（目的地被非空目錄佔住）→ 印出封存的絕對路徑', () => {
      const dir = worktreeDir('husky-restore-conflict')
      writeHooks(dir, { 'pre-commit': 'original' })
      const result = runScript(
        scenarioWith(dir, listed(['pre-commit']), {
          'worktree remove': {
            exit: 128,
            stderr: 'fatal: cannot remove a locked working tree\n',
            touch: [path.join(dir, '.husky', '_', 'someone-else.txt')],
          },
        }),
        ['--apply']
      )
      expect(result.status).toBe(1)
      const [slot] = readdirSync(archiveRoot(dir))
      const archived = path.join(archiveRoot(dir), slot, '_')
      expect(result.stdout).toContain(`沒搬回去`)
      expect(result.stdout).toContain(`原本的內容在 ${archived}`)
      expect(readFileSync(path.join(archived, 'pre-commit'), 'utf8')).toBe('original')
    })

    // ── Codex R12 的兩個反例 ──
    it('`.husky/_` 裡的 hook 是 symlink、指到樹裡別處 → 這一輪不刪任何樹（封存只保存指標）', () => {
      const dir = worktreeDir('husky-inner-symlink')
      mkdirSync(path.join(dir, 'dist'), { recursive: true })
      writeFileSync(path.join(dir, 'dist', 'unique-hook-body'), 'only copy of custom hook')
      writeHooks(dir, {})
      symlinkSync('../../dist/unique-hook-body', path.join(dir, '.husky', '_', 'pre-commit'))
      for (const each of [path.join(dir, 'dist'), path.join(dir, '.husky', '_'), dir]) {
        utimesSync(each, old(), old())
      }
      const result = runScript(
        scenarioWith(dir, `${listed(['pre-commit'])}dist/unique-hook-body\n`),
        ['--apply']
      )
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain(
        `${path.join(dir, '.husky', '_', 'pre-commit')} 不是一般檔（symlink 或特殊檔）`
      )
      expect(readFileSync(path.join(dir, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'only copy of custom hook'
      )
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('原路徑被重建成空目錄 → 不覆蓋它（保留新目錄的 inode／權限），原內容留在封存', () => {
      const dir = worktreeDir('husky-reappear-empty')
      writeHooks(dir, { 'pre-commit': 'original' })
      const result = runScript(
        scenarioWith(dir, listed(['pre-commit']), {
          'worktree remove': { mkdir: [path.join(dir, '.husky', '_')] },
        }),
        ['--apply']
      )
      expect(result.status).toBe(1)
      const recreated = lstatSync(path.join(dir, '.husky', '_'))
      expect(readdirSync(path.join(dir, '.husky', '_'))).toEqual([])
      expect(recreated.mode & 0o777).toBe(0o700)
      const [slot] = readdirSync(archiveRoot(dir))
      const archived = path.join(archiveRoot(dir), slot, '_')
      expect(readFileSync(path.join(archived, 'pre-commit'), 'utf8')).toBe('original')
      expect(result.stdout).toContain(`原本的內容在 ${archived}`)
    })

    // ── Codex R14 的反例 ──
    it('`.husky/_` 裡的檔與樹裡別處是同一個 inode（hardlink）→ 這一輪不刪任何樹', () => {
      const dir = worktreeDir('husky-outer-hardlink')
      mkdirSync(path.join(dir, 'dist'), { recursive: true })
      writeFileSync(path.join(dir, 'dist', 'unique-hook-body'), 'only copy of custom hook')
      writeHooks(dir, {})
      linkSync(
        path.join(dir, 'dist', 'unique-hook-body'),
        path.join(dir, '.husky', '_', 'pre-commit')
      )
      for (const each of [
        path.join(dir, 'dist', 'unique-hook-body'),
        path.join(dir, 'dist'),
        path.join(dir, '.husky', '_'),
        dir,
      ]) {
        utimesSync(each, old(), old())
      }
      const result = runScript(
        scenarioWith(dir, `${listed(['pre-commit'])}dist/unique-hook-body\n`),
        ['--apply']
      )
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain(
        `${path.join(dir, '.husky', '_', 'pre-commit')} 有 2 個 hardlink`
      )
      expect(lstatSync(path.join(dir, '.husky', '_', 'pre-commit')).nlink).toBe(2)
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('`_` 內彼此的 hardlink（husky 不會產生）→ 不是 husky 形狀，這一輪不刪任何樹', () => {
      const dir = worktreeDir('husky-inner-hardlink')
      writeHooks(dir, { 'pre-commit': 'shared body' })
      linkSync(
        path.join(dir, '.husky', '_', 'pre-commit'),
        path.join(dir, '.husky', '_', 'pre-push')
      )
      for (const each of [
        path.join(dir, '.husky', '_', 'pre-push'),
        path.join(dir, '.husky', '_'),
        dir,
      ]) {
        utimesSync(each, old(), old())
      }
      const result = runScript(scenarioWith(dir, listed(['pre-commit', 'pre-push'])), ['--apply'])
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain('有 2 個 hardlink')
      expect(existsSync(dir)).toBe(true)
      expect(existsSync(archiveRoot(dir))).toBe(false)
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    // ── Codex R16：跨樹 hardlink ──
    const twoTrees = ({ lockA = false } = {}) => {
      const a = worktreeDir('husky-cross-a')
      const b = worktreeDir('husky-cross-b')
      writeHooks(a, {})
      writeHooks(b, { 'pre-commit': 'b own hook' })
      mkdirSync(path.join(b, 'dist'), { recursive: true })
      writeFileSync(path.join(b, 'dist', 'unique-hook-body'), 'only copy of custom hook')
      linkSync(path.join(b, 'dist', 'unique-hook-body'), path.join(a, '.husky', '_', 'pre-commit'))
      for (const each of [
        path.join(b, 'dist', 'unique-hook-body'),
        path.join(b, 'dist'),
        path.join(a, '.husky', '_'),
        a,
        b,
      ]) {
        utimesSync(each, old(), old())
      }
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const scenario = scenarioWith(a, `${listed(['pre-commit'])}dist/unique-hook-body\n`, {
        'worktree list':
          `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
          `worktree ${a}\nHEAD bbb\nbranch refs/heads/feature/a\n${lockA ? 'locked\n' : ''}\n` +
          `worktree ${b}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
      })
      return { a, b, scenario }
    }

    it('A 的 hook 與 B 的檔是同一個 inode → 這一輪不刪任何樹，B 留著、連結還在', () => {
      const { a, b, scenario } = twoTrees()
      const result = runScript(scenario, ['--apply'])
      expect(existsSync(b)).toBe(true)
      expect(lstatSync(path.join(a, '.husky', '_', 'pre-commit')).nlink).toBe(2)
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain(
        `${path.join(a, '.husky', '_', 'pre-commit')} 有 2 個 hardlink`
      )
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('A 因為別的原因（被 lock）先留著，它的 `_` 一樣被檢查，B 一樣留著', () => {
      const { a, b, scenario } = twoTrees({ lockA: true })
      const result = runScript(scenario, ['--apply'])
      expect(result.stdout).toContain('被 git worktree lock 鎖住')
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(existsSync(b)).toBe(true)
      expect(lstatSync(path.join(a, '.husky', '_', 'pre-commit')).nlink).toBe(2)
    })

    // ── Codex R18：保留樹的 hook 是 symlink、指到候選樹 ──
    const symlinkTrees = (linkTarget) => {
      const a = worktreeDir('husky-ref-a')
      const b = worktreeDir('husky-ref-b')
      writeHooks(a, {})
      writeHooks(b, { 'pre-commit': 'b own hook' })
      mkdirSync(path.join(b, 'dist'), { recursive: true })
      writeFileSync(path.join(b, 'dist', 'unique-hook-body'), 'only copy of custom hook')
      symlinkSync(linkTarget(b), path.join(a, '.husky', '_', 'pre-commit'))
      for (const each of [
        path.join(b, 'dist', 'unique-hook-body'),
        path.join(b, 'dist'),
        path.join(a, '.husky', '_'),
        a,
        b,
      ]) {
        utimesSync(each, old(), old())
      }
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const scenario = scenarioWith(a, `${listed(['pre-commit'])}dist/unique-hook-body\n`, {
        'worktree list':
          `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
          `worktree ${a}\nHEAD bbb\nbranch refs/heads/feature/a\nlocked\n\n` +
          `worktree ${b}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
      })
      return { a, b, scenario }
    }

    it('留著的 A，hook 是 symlink 指到候選樹 B 裡 → B 也留著，A 的 hook 讀得到', () => {
      const { a, b, scenario } = symlinkTrees((b) => path.join(b, 'dist', 'unique-hook-body'))
      const result = runScript(scenario, ['--apply'])
      expect(existsSync(b)).toBe(true)
      expect(readFileSync(path.join(a, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'only copy of custom hook'
      )
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('symlink 經過另一個 symlink 才指到 B（鏈）→ 一樣認得', () => {
      const hop = path.join(sandbox, 'hop-link')
      const { a, b, scenario } = symlinkTrees((b) => {
        symlinkSync(path.join(b, 'dist'), hop)
        return path.join(hop, 'unique-hook-body')
      })
      runScript(scenario, ['--apply'])
      expect(existsSync(b)).toBe(true)
      expect(readFileSync(path.join(a, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'only copy of custom hook'
      )
    })

    it('A 的 hook 是斷鏈 symlink → 一樣不是 husky 形狀，這一輪不刪（不判斷 symlink 指到哪）', () => {
      const { b, scenario } = symlinkTrees(() => path.join(sandbox, 'nowhere', 'missing'))
      const result = runScript(scenario, ['--apply'])
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(existsSync(b)).toBe(true)
    })

    // ── Codex R20：鏈上的中繼點在 B 裡、終點在兩棵樹之外——參照圖只記終點所以漏掉 ──
    it('A 的 hook → B 裡的 symlink → 兩棵樹之外的檔：這一輪不刪，B 留著，A 的 hook 讀得到', () => {
      const outside = path.join(sandbox, 'outside-hook-body')
      writeFileSync(outside, 'only copy of custom hook')
      const { a, b, scenario } = symlinkTrees((b) => {
        rmSync(path.join(b, 'dist', 'unique-hook-body'))
        symlinkSync(outside, path.join(b, 'dist', 'unique-hook-body'))
        return path.join(b, 'dist', 'unique-hook-body')
      })
      const result = runScript(scenario, ['--apply'])
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(existsSync(b)).toBe(true)
      expect(readFileSync(path.join(a, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'only copy of custom hook'
      )
    })

    it('A 的 `.husky` 目錄本身是 symlink、指到 B 裡（目錄層的中繼點）→ 這一輪不刪，B 留著', () => {
      const a = worktreeDir('husky-dirhop-a')
      const b = worktreeDir('husky-dirhop-b')
      writeHooks(b, { 'pre-commit': 'b own hook' })
      const store = path.join(b, 'hook-store')
      mkdirSync(path.join(store, '_'), { recursive: true })
      writeFileSync(path.join(store, '_', 'pre-commit'), 'a hook lives in b')
      symlinkSync(store, path.join(a, '.husky'))
      for (const each of [
        path.join(store, '_', 'pre-commit'),
        path.join(store, '_'),
        store,
        a,
        b,
      ]) {
        utimesSync(each, old(), old())
      }
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioWith(a, listed(['pre-commit']), {
          'worktree list':
            `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
            `worktree ${a}\nHEAD bbb\nbranch refs/heads/feature/a\nlocked\n\n` +
            `worktree ${b}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
        }),
        ['--apply']
      )
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain(`${path.join(a, '.husky')} 是 symlink`)
      expect(existsSync(b)).toBe(true)
      expect(readFileSync(path.join(a, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'a hook lives in b'
      )
    })

    it('候選樹是經過 symlink 的路徑 → 那棵留著：刪它實際刪到哪裡沒辦法用路徑判斷', () => {
      // 沒有 `.husky/_`：有的話全域檢查會先因「`_` 的路徑上有 symlink」整輪不刪，走不到這一條
      const real = worktreeDir('husky-real-target')
      const alias = path.join(sandbox, 'wt', 'husky-alias')
      symlinkSync(real, alias)
      // symlink 自己的 mtime 是剛建的；年齡不是這格要測的
      const result = runScript(scenarioFor({ dir: alias }), ['--apply', '--min-age-hours', '0'])
      expect(result.stdout).toContain(`這棵樹的路徑不是字面路徑（${alias} 是 symlink）`)
      expect(existsSync(real)).toBe(true)
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it('留著的樹 T 巢狀在候選樹 B 裡、T 有 `.husky/_` → B 留著（刪 B 會刪到 T 的 hook）', () => {
      const b = worktreeDir('husky-nest-b')
      const tree = path.join(b, 'nested-t')
      writeHooks(tree, { 'pre-commit': 'nested hook' })
      utimesSync(b, old(), old())
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioWith(b, listed(['pre-commit']), {
          'worktree list':
            `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
            `worktree ${tree}\nHEAD bbb\nbranch refs/heads/feature/t\nlocked\n\n` +
            `worktree ${b}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(
        `${path.join(tree, '.husky', '_')} 與這棵樹重疊（巢狀）：刪這棵會刪到它`
      )
      expect(readFileSync(path.join(tree, '.husky', '_', 'pre-commit'), 'utf8')).toBe('nested hook')
    })

    it('反方向：候選樹 B 註冊在留著的 T 的 `.husky/_` 底下 → B 留著（刪 B 會刪掉 T 的 `_` 一部分）', () => {
      const tree = worktreeDir('husky-holder-t')
      writeHooks(tree, { 'pre-commit': 't hook' })
      const b = path.join(tree, '.husky', '_', 'nested-b')
      mkdirSync(b, { recursive: true })
      writeFileSync(path.join(b, 'note'), 'part of t hooks dir')
      for (const each of [path.join(b, 'note'), b, path.join(tree, '.husky', '_'), tree]) {
        utimesSync(each, old(), old())
      }
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list':
              `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
              `worktree ${tree}\nHEAD bbb\nbranch refs/heads/feature/t\nlocked\n\n` +
              `worktree ${b}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(
        `${path.join(tree, '.husky', '_')} 與這棵樹重疊（巢狀）：刪這棵會刪到它`
      )
      expect(readFileSync(path.join(b, 'note'), 'utf8')).toBe('part of t hooks dir')
    })

    // ── Codex R22：註冊路徑帶 `symlink/..`，字串正規化會指到別處 ──
    it('主樹註冊成 alias-parent/alias/../main（alias 指進候選樹）→ 這一輪不刪任何樹，主樹的 hook 讀得到', () => {
      const cand = worktreeDir('husky-cand')
      mkdirSync(path.join(cand, 'hop'), { recursive: true })
      writeHooks(path.join(cand, 'main'), { 'pre-commit': 'only hook bytes' })
      for (const each of [path.join(cand, 'hop'), cand]) utimesSync(each, old(), old())
      const aliasParent = path.join(sandbox, 'wt', 'alias-parent')
      mkdirSync(aliasParent, { recursive: true })
      symlinkSync(path.join(cand, 'hop'), path.join(aliasParent, 'alias'))
      // 刻意用字串接、不用 path.join：path.join 會把 `alias/..` 消掉
      const rawMain = `${aliasParent}/alias/../main`
      const mainHook = `${rawMain}/.husky/_/pre-commit`
      expect(readFileSync(mainHook, 'utf8')).toBe('only hook bytes')
      const result = runScript(
        scenarioWith(cand, listed(['pre-commit']), {
          'worktree list':
            `worktree ${rawMain}\nHEAD aaa\nbranch refs/heads/main\n\n` +
            `worktree ${cand}\nHEAD bbb\nbranch refs/heads/feature/cand\n\n`,
        }),
        ['--apply']
      )
      expect(existsSync(cand)).toBe(true)
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).toContain(`${rawMain} 不是絕對、正規化的路徑`)
      expect(readFileSync(mainHook, 'utf8')).toBe('only hook bytes')
    })

    // ── Codex R24：路徑裡有換行，不加 -z 的 porcelain 會把它截斷、那棵樹從判定裡消失 ──
    it('留著的主樹路徑含換行、在候選樹裡面，hook 也在 → 用 -z 讀到完整路徑，候選樹留著', () => {
      const cand = worktreeDir('husky-lf-cand')
      const mainDir = path.join(cand, 'main\nsecond-line')
      writeHooks(mainDir, { 'pre-commit': 'only hook bytes' })
      utimesSync(cand, old(), old())
      const result = runScript(
        scenarioWith(cand, listed(['pre-commit']), {
          'worktree list':
            `worktree ${mainDir}\0HEAD aaa\0branch refs/heads/main\0\0` +
            `worktree ${cand}\0HEAD bbb\0branch refs/heads/feature/cand\0\0`,
        }),
        ['--apply', '--min-age-hours', '0']
      )
      expect(existsSync(cand)).toBe(true)
      expect(result.stdout).toContain(
        `${path.join(mainDir, '.husky', '_')} 與這棵樹重疊（巢狀）：刪這棵會刪到它`
      )
      expect(readFileSync(path.join(mainDir, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
        'only hook bytes'
      )
    })

    it.each([
      [
        '輸出沒有以 NUL 結尾',
        (main, dir) => `worktree ${main}\0HEAD aaa\0\0worktree ${dir}\0HEAD bbb`,
      ],
      [
        'record 不是 worktree 開頭',
        (main, dir) => `HEAD aaa\0\0worktree ${main}\0\0worktree ${dir}\0\0`,
      ],
      [
        '兩個 record 之間少了分隔',
        (main, dir) => `worktree ${main}\0HEAD aaa\0worktree ${dir}\0\0`,
      ],
    ])('worktree 清單%s → BLOCKED，什麼都不刪', (_, listing) => {
      const dir = worktreeDir('husky-bad-listing')
      writeHooks(dir, { 'pre-commit': 'x' })
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioWith(dir, listed(['pre-commit']), { 'worktree list': listing(mainDir, dir) }),
        ['--apply']
      )
      expect(result.status).toBe(3)
      expect(`${result.stdout}${result.stderr}`).toContain('讀不完整就不能刪')
      expect(existsSync(dir)).toBe(true)
      expect(result.calls.some((call) => call.startsWith('git worktree remove'))).toBe(false)
    })

    it.skipIf(!caseInsensitive)(
      '大小寫別名：候選樹寫成 CaseOuter、留著的樹在 caseouter/inner 裡 → 比 inode 認得是同一個目錄，候選樹留著',
      () => {
        const outer = worktreeDir('caseouter')
        const tree = path.join(outer, 'inner')
        writeHooks(tree, { 'pre-commit': 'inner hook' })
        utimesSync(outer, old(), old())
        const alias = path.join(sandbox, 'wt', 'CaseOuter')
        const mainDir = path.join(sandbox, 'wt', '_main')
        mkdirSync(mainDir, { recursive: true })
        const result = runScript(
          scenarioWith(alias, listed(['pre-commit']), {
            'worktree list':
              `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
              `worktree ${tree}\nHEAD bbb\nbranch refs/heads/feature/t\nlocked\n\n` +
              `worktree ${alias}\nHEAD bbb\nbranch refs/heads/feature/b\n\n`,
          }),
          ['--apply']
        )
        expect(result.stdout).toContain('與這棵樹重疊（巢狀）')
        expect(readFileSync(path.join(tree, '.husky', '_', 'pre-commit'), 'utf8')).toBe(
          'inner hook'
        )
      }
    )

    it('封存目錄本身被註冊成另一棵要刪的樹 → 不往裡面封存，這棵不刪，hook 還讀得到', () => {
      const x = worktreeDir('husky-x')
      writeHooks(x, { 'pre-commit': 'x hook' })
      const y = archiveRoot(x)
      mkdirSync(y, { recursive: true })
      utimesSync(y, old(), old())
      const mainDir = path.join(sandbox, 'wt', '_main')
      mkdirSync(mainDir, { recursive: true })
      const result = runScript(
        scenarioWith(x, listed(['pre-commit']), {
          // x 排在前面：處理 x 的時候 y 還在、也在這一輪要刪的名單裡
          'worktree list':
            `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\n` +
            `worktree ${x}\nHEAD bbb\nbranch refs/heads/feature/x\n\n` +
            `worktree ${y}\nHEAD bbb\nbranch refs/heads/feature/y\n\n`,
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`${y} 在這一輪要刪的樹裡`)
      expect(readFileSync(path.join(x, '.husky', '_', 'pre-commit'), 'utf8')).toBe('x hook')
    })

    it('`.husky/_` 是 symlink → 這一輪不刪任何樹：搬 symlink 只保存了指標，內容還在別處', () => {
      const dir = worktreeDir('husky-symlink-dir')
      const elsewhere = path.join(sandbox, 'elsewhere-hooks')
      mkdirSync(elsewhere, { recursive: true })
      writeFileSync(path.join(elsewhere, 'pre-commit'), 'x')
      mkdirSync(path.join(dir, '.husky'), { recursive: true })
      symlinkSync(elsewhere, path.join(dir, '.husky', '_'))
      for (const each of [path.join(dir, '.husky'), dir]) utimesSync(each, old(), old())
      const result = runScript(scenarioWith(dir, listed(['pre-commit'])))
      expect(result.stdout).toContain(`${path.join(dir, '.husky', '_')} 是 symlink`)
      expect(result.stdout).toContain('這一輪不刪任何樹')
      expect(result.stdout).not.toMatch(/^\s+可回收 /m)
    })

    it('`.husky/_` 之外還有值錢的 ignored 檔 → 留著，只列那個檔', () => {
      const dir = worktreeDir('husky-plus-log')
      writeHooks(dir, { 'pre-commit': 'x' })
      const result = runScript(scenarioWith(dir, `${listed(['pre-commit'])}logs/run.jsonl\n`))
      expect(result.stdout).toContain('有 1 個不在可拋棄清單裡的 ignored 路徑（logs/run.jsonl）')
    })

    it('只是前綴相同的目錄（`.husky/_notes/`）不算', () => {
      const result = runScript(
        scenarioFor({
          dir: worktreeDir('huskylike'),
          overrides: { 'ls-files --others --ignored': '.husky/_notes/todo.md\n' },
        })
      )
      expect(result.stdout).toContain('不在可拋棄清單裡的 ignored 路徑')
      expect(result.stdout).toContain('.husky/_notes/todo.md')
    })
  })

  it('列不出 ignored 檔案就留著，不是當成沒有', () => {
    const dir = worktreeDir('noignore')
    const result = runScript(
      scenarioFor({
        dir,
        overrides: { 'ls-files --others --ignored': { exit: 1 } },
      }),
      ['--apply']
    )
    expect(result.stdout).toContain('列不出被 ignore 的檔案')
    expect(existsSync(dir)).toBe(true)
  })

  it('工作樹有未提交的改動就留著，而且完全不呼叫 remove', () => {
    // 這道保護原本零測試覆蓋：把 `if (dirtyCheck.stdout.trim())` 拿掉，
    // 11/11 全綠而別人正在改的東西會被 rm -rf。
    const dir = worktreeDir('dirty')
    const result = runScript(
      scenarioFor({ dir, overrides: { 'status --porcelain': ' M src/a.js\n?? note.md\n' } }),
      ['--apply']
    )
    expect(result.stdout).toContain('2 個未提交的改動')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(dir)).toBe(true)
  })

  it('讀不到 git status 就留著', () => {
    const dir = worktreeDir('nostatus')
    const result = runScript(
      scenarioFor({ dir, overrides: { 'status --porcelain': { exit: 128 } } }),
      ['--apply']
    )
    expect(result.stdout).toContain('讀不到 git status')
    expect(existsSync(dir)).toBe(true)
  })

  it('主工作樹永遠不刪 —— 即使它每一項判準都命中', () => {
    // 這道保護原本零測試覆蓋。主工作樹被 rm -rf 是不可逆的。
    const mainDir = worktreeDir('themain')
    const result = runScript(
      {
        gh: {
          '--version': 'gh 2.0\n',
          'pr list': JSON.stringify([{ number: 700, state: 'MERGED' }]),
        },
        lsof: { '-d cwd': 'n/somewhere/else\n' },
        df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
        du: { '-sk': '350000\t' + mainDir + '\n' },
        git: {
          // 主工作樹排第一，而且它每一項都命中
          'worktree list': `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/feature/done\n\n`,
          'status --porcelain': '',
          'ls-files --others --ignored': '',
          'for-each-ref': 'refs/remotes/origin/main\nrefs/remotes/origin/feature/done\n',
          'rev-parse HEAD': 'aaaaaaaaaaaa\n',
          'merge-base --is-ancestor': { exit: 0 },
        },
      },
      ['--apply']
    )
    expect(result.stdout).toContain('主工作樹')
    expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    expect(existsSync(mainDir)).toBe(true)
  })

  it('detached 沙箱一樣要過「還有人在用」與「夠舊」兩關 —— 那是這支真正要刪的東西', () => {
    // detached 是 review 沙箱的常態形狀（script 檔頭自己這樣寫），但原本
    // 只有 dry-run 覆蓋，兩道保護都沒有牙。
    const busy = worktreeDir('det-busy')
    const busyResult = runScript(
      { ...scenarioFor({ dir: busy, branch: null }), lsof: { '-d cwd': `n${busy}/sub\n` } },
      ['--apply']
    )
    expect(busyResult.stdout).toContain('還有 process 的 cwd 在')
    expect(existsSync(busy)).toBe(true)

    const fresh = worktreeDir('det-fresh', 0.2)
    const freshResult = runScript(scenarioFor({ dir: fresh, branch: null }), [
      '--apply',
      '--min-age-hours',
      '6',
    ])
    expect(freshResult.stdout).toContain('門檻 6')
    expect(existsSync(fresh)).toBe(true)
  })

  for (const { label, noReclaimable, argv } of [
    { label: 'dry-run', noReclaimable: false, argv: [] },
    { label: '零可回收 dry-run', noReclaimable: true, argv: [] },
    { label: '零可回收 --apply', noReclaimable: true, argv: ['--apply'] },
  ]) {
    it(`CR36-1061-B ${label} 也列失效註冊，remove／prune 都是零次`, () => {
      const dir = worktreeDir('diagnostic-candidate')
      const ghost = path.join(sandbox, 'wt', 'diagnostic-ghost')
      const scenario = scenarioFor({
        dir,
        overrides: noReclaimable ? { 'status --porcelain': ' M keep.txt\n' } : {},
      })
      scenario.git['worktree list'] += `worktree ${ghost}\nHEAD ccc\n\n`
      const result = runScript(scenario, argv)
      expect(result.status).toBe(0)
      expect(result.stdout).toContain(
        '[sandbox-gc] 另外有 1 筆註冊指向已經不存在的目錄——' +
          '不是這一輪刪的；這一輪不會 prune（dry-run 或沒有可回收的），之後 --apply 跑到 prune 時才會一併清掉。' +
          '先列出來，因為那是事後追查「誰刪的」唯一的線索：'
      )
      // 這條路不 prune，文案不能說「接下來的 prune 會一併清掉」
      expect(result.stdout).not.toContain('接下來的 prune')
      expect(result.stdout).toContain(`\n  ${ghost}\n`)
      expect(result.stdout).toContain(noReclaimable ? '沒有可回收的' : 'dry-run，什麼都沒動')
      expect(result.calls.filter((c) => c.includes('worktree list'))).toHaveLength(1)
      expect(result.calls.filter((c) => c.includes('worktree remove'))).toHaveLength(0)
      expect(result.calls.filter((c) => c.includes('worktree prune'))).toHaveLength(0)
      expect(result.calls.filter((c) => c.startsWith('rm '))).toHaveLength(0)
      expect(existsSync(dir)).toBe(true)
    })
  }

  it('CR36-1061-B apply 在診斷後重新觀察註冊與目錄，再列出最新失效註冊並 prune', () => {
    const dir = worktreeDir('diagnostic-apply')
    const restored = path.join(sandbox, 'wt', 'restored-after-diagnostic')
    const lateGhost = path.join(sandbox, 'wt', 'registered-after-diagnostic')
    const scenario = scenarioFor({ dir })
    const registry = scenario.git['worktree list']
    scenario.git['worktree list'] = {
      sequence: [
        `${registry}worktree ${restored}\nHEAD ccc\n\n`.replace(/\n/g, '\0'),
        `${registry}worktree ${restored}\nHEAD ccc\n\nworktree ${lateGhost}\nHEAD ddd\n\n`.replace(
          /\n/g,
          '\0'
        ),
      ],
    }
    // df 在診斷之後、remove／prune 之前：原本消失的目錄已被還原。
    scenario.df['-k /'] = { stdout: scenario.df['-k /'], mkdir: [restored] }
    const stdoutFile = path.join(sandbox, 'stdout.txt')
    const beforeRemove = path.join(sandbox, 'before-remove.txt')
    const beforePrune = path.join(sandbox, 'before-prune.txt')
    scenario.snapshotOnRemove = { from: stdoutFile, to: beforeRemove }
    scenario.snapshotOnPrune = { from: stdoutFile, to: beforePrune }
    const result = runScript(scenario, ['--apply'], { stdoutFile })
    expect(result.status).toBe(0)
    // --apply 有可回收時只在 prune 前印一次（用重新讀取的清單），remove 之前不印舊觀察
    expect(readFileSync(beforeRemove, 'utf8')).not.toContain('[sandbox-gc] 另外有')
    expect(result.stdout.split('[sandbox-gc] 另外有')).toHaveLength(2)
    const atPrune = readFileSync(beforePrune, 'utf8')
    expect(atPrune.split('[sandbox-gc] 另外有')).toHaveLength(2)
    const latest = atPrune.slice(atPrune.lastIndexOf('[sandbox-gc] 另外有'))
    expect(latest).toContain('接下來的 prune 會一併清掉')
    expect(latest).toContain(`\n  ${lateGhost}\n`)
    expect(latest).not.toContain(`\n  ${restored}\n`)
    expect(latest).not.toContain(`\n  ${dir}\n`)
    expect(existsSync(restored)).toBe(true)
    expect(result.calls.filter((c) => c.includes('worktree list'))).toHaveLength(2)
    const remove = result.calls.findIndex((c) => c.includes('worktree remove'))
    const reread = result.calls.findLastIndex((c) => c.includes('worktree list'))
    const prune = result.calls.findIndex((c) => c.includes('worktree prune'))
    expect(remove).toBeGreaterThan(-1)
    expect(reread).toBeGreaterThan(remove)
    expect(prune).toBeGreaterThan(reread)
    expect(result.calls.filter((c) => c.includes('worktree prune'))).toHaveLength(1)
  })

  it('別人留下的失效註冊要印出來再 prune —— 靜默清掉會抹掉追查線索', () => {
    // 2026-09-01：另一個 session 正在用的工作樹被第三方刪掉，事後要追「誰刪的」時
    // `git worktree list` 已經是空的——因為 `--apply` 尾端無條件 prune，把那筆
    // 失效註冊也清了。清掉的正是唯一的線索。
    const alive = worktreeDir('alive')
    const mainDir = path.join(sandbox, 'wt', '_main')
    mkdirSync(mainDir, { recursive: true })
    const ghost = path.join(sandbox, 'wt', '別人的樹-已被刪')
    // 註冊在 worktree list 裡，但目錄不存在，而且不是這一輪要回收的
    const result = runScript(
      {
        gh: {
          '--version': 'gh 2.0\n',
          'pr list': JSON.stringify([{ number: 700, state: 'MERGED' }]),
        },
        lsof: { '-d cwd': 'n/somewhere/else\n' },
        df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
        du: { '-sk': '350000\t' + alive + '\n' },
        git: {
          'worktree list': `worktree ${mainDir}\nHEAD aaa\nbranch refs/heads/main\n\nworktree ${alive}\nHEAD bbb\nbranch refs/heads/feature/done\n\nworktree ${ghost}\nHEAD ccc\n\n`,
          'status --porcelain': '',
          'ls-files --others --ignored': 'node_modules/vitest/index.js\n',
          'for-each-ref': 'refs/remotes/origin/main\nrefs/remotes/origin/feature/done\n',
          'rev-parse HEAD': 'bbbbbbbbbbbb\n',
          'merge-base --is-ancestor': { exit: 0 },
        },
      },
      ['--apply']
    )
    expect(result.stdout).toContain('唯一的線索')
    expect(result.stdout).toContain('別人的樹-已被刪')
    // prune 還是要跑（不然自己刪的會留成殘骸），只是不再靜默
    expect(result.calls.join('\n')).toMatch(/^git worktree prune/m)
  })

  it('lsof 拿不到 cwd 就 BLOCKED，不是當成沒人在用', () => {
    const dir = worktreeDir('nolsof')
    const result = runScript({ ...scenarioFor({ dir }), lsof: { '-d cwd': { exit: 1 } } })
    expect(result.status).toBe(3)
    expect(result.stderr).toContain('BLOCKED')
    expect(result.stderr).toContain('不等於「沒有可回收的」')
  })

  it('一個 origin ref 都讀不到就 BLOCKED——涵蓋性驗不了不能刪', () => {
    const dir = worktreeDir('norefs')
    const result = runScript(scenarioFor({ dir, overrides: { 'for-each-ref': '' } }), ['--apply'])
    expect(result.status).toBe(3)
    expect(result.stderr).toContain('涵蓋性驗不了')
    expect(existsSync(dir)).toBe(true)
  })

  // followups #29：原本只對有 `.husky/_` 的樹查重疊，沒有 hook 的巢狀工作樹會被外層一起刪掉
  // #29 R12：gc 的 git 子程序會繼承環境；帶著改寫 repo 位置的 GIT_*（例如在 git hook 裡跑），讀到的就不是這個 repo
  it.each([['GIT_DIR'], ['GIT_OBJECT_DIRECTORY'], ['GIT_INDEX_FILE']])(
    '環境帶著 %s → 不跑（BLOCKED）、什麼都不刪',
    (name) => {
      const b = worktreeDir('envgit-b')
      const result = runScript(scenarioFor({ dir: b }), ['--apply'], {
        env: { [name]: path.join(sandbox, 'elsewhere') },
      })
      expect(result.status).toBe(3)
      expect(result.stderr).toContain(`環境變數 ${name} 會讓 git 改讀別的 repo 或物件庫`)
      expect(existsSync(b)).toBe(true)
      expect(result.calls).toEqual([])
    }
  )

  describe('刪外層不能連帶刪到巢狀的已登記工作樹（followups #29）', () => {
    const old = () => new Date(Date.now() - 48 * 3600000)
    const listing = (entries) => {
      const main = path.join(sandbox, 'wt', '_main')
      mkdirSync(main, { recursive: true })
      return (
        `worktree ${main}\nHEAD aaa\nbranch refs/heads/main\n\n` +
        entries
          .map(
            ({ dir, branch, locked }) =>
              `worktree ${dir}\nHEAD bbb\nbranch refs/heads/${branch}\n${locked ? 'locked\n' : ''}\n`
          )
          .join('')
      )
    }

    it('留著的樹 T（沒有 `.husky/_`）在候選樹 B 裡 → B 留著、T 的檔案還在', () => {
      const b = worktreeDir('nest-b', 48, ['nested-t'])
      const tree = path.join(b, 'nested-t')
      writeFileSync(path.join(tree, 'work.txt'), 't 還在用的檔')
      for (const each of [path.join(tree, 'work.txt'), tree, b]) utimesSync(each, old(), old())
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: tree, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 在這棵裡面（巢狀）`)
      expect(readFileSync(path.join(tree, 'work.txt'), 'utf8')).toBe('t 還在用的檔')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('T 經過 symlink 登記、真實位置在 B 裡 → B 留著', () => {
      const b = worktreeDir('nest-b-alias', 48, ['real-t'])
      const real = path.join(b, 'real-t')
      for (const each of [real, b]) utimesSync(each, old(), old())
      const alias = path.join(sandbox, 'wt', 'alias-t')
      symlinkSync(real, alias)
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: alias, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`已登記的工作樹 ${alias} 在這棵裡面（巢狀）`)
      expect(existsSync(real)).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('同一個真實目錄登記兩次（一個經 symlink）→ 不刪', () => {
      const b = worktreeDir('dup-b')
      const alias = path.join(sandbox, 'wt', 'dup-alias')
      symlinkSync(b, alias)
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: alias, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`已登記的工作樹 ${alias} 跟這棵是同一個目錄（路徑寫法不同）`)
      expect(existsSync(b)).toBe(true)
    })

    // #29 R2：macOS 預設不分大小寫，`CASE-B/t` 就是 `case-b/t`，`realpathSync` 卻照登記的大小寫回傳
    it.skipIf(!caseInsensitive)(
      '不分大小寫：T 登記成另一種大小寫、實際在 B 裡 → B 留著、T 的檔案還在',
      () => {
        const b = worktreeDir('case-b', 48, ['nested-t'])
        const upper = upperOf(b)
        const tree = path.join(b, 'nested-t')
        writeFileSync(path.join(tree, 'work.txt'), 't 還在用的檔')
        for (const each of [path.join(tree, 'work.txt'), tree, b]) utimesSync(each, old(), old())
        const alias = path.join(upper, 'nested-t')
        const result = runScript(
          scenarioFor({
            dir: b,
            overrides: {
              'worktree list': listing([
                { dir: alias, branch: 'feature/t', locked: true },
                { dir: b, branch: 'feature/b' },
              ]),
            },
          }),
          ['--apply']
        )
        expect(result.stdout).toContain(`已登記的工作樹 ${alias} 在這棵裡面（巢狀）`)
        expect(readFileSync(path.join(tree, 'work.txt'), 'utf8')).toBe('t 還在用的檔')
        expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      }
    )

    it.skipIf(!caseInsensitive)(
      '不分大小寫：另一棵登記成 B 的另一種大小寫（同一個目錄）→ B 留著',
      () => {
        const b = worktreeDir('case-same')
        const upper = upperOf(b)
        writeFileSync(path.join(b, 'work.txt'), '還在用的檔')
        for (const each of [path.join(b, 'work.txt'), b]) utimesSync(each, old(), old())
        const result = runScript(
          scenarioFor({
            dir: b,
            overrides: {
              'worktree list': listing([
                { dir: upper, branch: 'feature/t', locked: true },
                { dir: b, branch: 'feature/b' },
              ]),
            },
          }),
          ['--apply']
        )
        expect(result.stdout).toContain(
          `已登記的工作樹 ${upper} 跟這棵是同一個目錄（路徑寫法不同）`
        )
        expect(readFileSync(path.join(b, 'work.txt'), 'utf8')).toBe('還在用的檔')
        expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      }
    )

    it('T 的登記路徑含 `..`、實際在 B 裡 → 整輪不刪（正規化路徑那道先擋），B 留著', () => {
      const b = worktreeDir('dotdot-b', 48, ['holder', 'nested-t'])
      const tree = path.join(b, 'nested-t')
      writeFileSync(path.join(tree, 'work.txt'), 't 還在用的檔')
      for (const each of [path.join(tree, 'work.txt'), tree, path.join(b, 'holder'), b])
        utimesSync(each, old(), old())
      const registered = `${b}/holder/../nested-t`
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: registered, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`這一輪不刪任何樹：${registered} 不是絕對、正規化的路徑`)
      expect(readFileSync(path.join(tree, 'work.txt'), 'utf8')).toBe('t 還在用的檔')
      expect(existsSync(b)).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.calls.join('\n')).not.toMatch(/^rm /m)
    })

    it('process 的 cwd 用另一個路徑寫法（symlink 別名）指到這棵 → 留著', () => {
      const dir = worktreeDir('held-alias', 48, ['sub'])
      const alias = path.join(sandbox, 'wt', 'held-alias-link')
      symlinkSync(dir, alias)
      const result = runScript({ ...scenarioFor({ dir }), lsof: { '-d cwd': `n${alias}/sub\n` } }, [
        '--apply',
      ])
      expect(result.stdout).toContain(`還有 process 的 cwd 在 ${alias}/sub`)
      expect(existsSync(dir)).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('process 的 cwd 在這棵裡一個已被刪的子目錄（經別名）→ 往上找到這棵，留著', () => {
      const dir = worktreeDir('held-gone')
      const alias = path.join(sandbox, 'wt', 'held-gone-link')
      symlinkSync(dir, alias)
      const result = runScript(
        { ...scenarioFor({ dir }), lsof: { '-d cwd': `n${alias}/deleted/deeper\n` } },
        ['--apply']
      )
      expect(result.stdout).toContain(`還有 process 的 cwd 在 ${alias}/deleted/deeper`)
      expect(existsSync(dir)).toBe(true)
    })

    it('cwd 字串在這棵裡、經裡面的 symlink 實際在外面 → 仍當作有人在用（字串或身分任一成立就算）', () => {
      const dir = worktreeDir('held-string')
      const outside = path.join(sandbox, 'outside-target')
      mkdirSync(path.join(outside, 'y'), { recursive: true })
      symlinkSync(outside, path.join(dir, 'link-out'))
      const result = runScript(
        { ...scenarioFor({ dir }), lsof: { '-d cwd': `n${dir}/link-out/y\n` } },
        ['--apply']
      )
      expect(result.stdout).toContain(`還有 process 的 cwd 在 ${dir}/link-out/y`)
      expect(existsSync(dir)).toBe(true)
    })

    it.skipIf(!caseInsensitive)('不分大小寫：process 的 cwd 用另一種大小寫指到這棵 → 留著', () => {
      const dir = worktreeDir('held-case', 48, ['sub'])
      const upper = upperOf(dir)
      const result = runScript({ ...scenarioFor({ dir }), lsof: { '-d cwd': `n${upper}/sub\n` } }, [
        '--apply',
      ])
      expect(result.stdout).toContain(`還有 process 的 cwd 在 ${upper}/sub`)
      expect(existsSync(dir)).toBe(true)
    })

    it('gc 自己就站在這棵裡 → 留著', () => {
      const dir = worktreeDir('held-self')
      const result = runScript(scenarioFor({ dir }), ['--apply'], { cwd: dir })
      expect(result.stdout).toContain('現在就站在裡面')
      expect(existsSync(dir)).toBe(true)
    })

    it.skipIf(!caseInsensitive)(
      '不分大小寫：這棵登記成另一種大小寫、gc 自己就站在裡面 → 留著',
      () => {
        const dir = worktreeDir('held-self-case')
        const result = runScript(scenarioFor({ dir: upperOf(dir) }), ['--apply'], { cwd: dir })
        expect(result.stdout).toContain('現在就站在裡面')
        expect(existsSync(dir)).toBe(true)
      }
    )

    // 巢狀檢查自己也有「讀不到就留著」，但目前輪不到它：讀 `.husky/_` 那道先讓整輪不刪。這格釘的是
    // 「B 留著」與目前是哪一道擋下；那道日後改掉，這格會紅，提醒來看巢狀檢查的退路
    it.skipIf(isRoot)('讀不到另一棵已登記工作樹（權限）→ 整輪不刪，B 留著', () => {
      const b = worktreeDir('perm-b')
      const parent = path.join(sandbox, 'wt', 'perm-parent')
      const tree = path.join(parent, 't')
      mkdirSync(tree, { recursive: true })
      chmodSync(parent, 0)
      let result
      try {
        result = runScript(
          scenarioFor({
            dir: b,
            overrides: {
              'worktree list': listing([
                { dir: tree, branch: 'feature/t', locked: true },
                { dir: b, branch: 'feature/b' },
              ]),
            },
          }),
          ['--apply']
        )
      } finally {
        chmodSync(parent, 0o755)
      }
      expect(result.stdout).toContain(`這一輪不刪任何樹：讀不到 ${path.join(tree, '.husky', '_')}`)
      expect(existsSync(b)).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('T 的登記路徑穿過一般檔（ENOTDIR）→ 跟不在一樣，B 照常回收', () => {
      const b = worktreeDir('notdir-b')
      const file = path.join(sandbox, 'wt', 'plain-file')
      writeFileSync(file, '不是目錄')
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: path.join(file, 't'), branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).not.toContain('讀不到已登記的工作樹')
      expect(existsSync(b)).toBe(false)
    })

    it.skipIf(isRoot)('讀不到這棵樹（上層沒有權限）→ 留著，訊息講讀不到、不說「已經不在」', () => {
      const parent = path.join(sandbox, 'wt', 'perm-self')
      const dir = path.join(parent, 'b')
      mkdirSync(dir, { recursive: true })
      chmodSync(parent, 0)
      let result
      try {
        result = runScript(scenarioFor({ dir }), ['--apply'])
      } finally {
        chmodSync(parent, 0o755)
      }
      expect(result.stdout).toContain('讀不到這棵樹的目錄身分（EACCES）')
      expect(result.stdout).not.toContain('目錄已經不在了')
      expect(existsSync(dir)).toBe(true)
    })

    // #29 R4：T 登記成 B 裡的 symlink、實體在 B 外。rm -rf B 不碰實體，但會刪掉登記入口，T 的登記就失效
    it('T 的登記入口是 B 裡的 symlink、實體在 B 外 → B 留著，入口與實體都還在', () => {
      const b = worktreeDir('entry-b')
      const real = worktreeDir('entry-real-t')
      writeFileSync(path.join(real, 'work.txt'), 't 還在用的檔')
      const entry = path.join(b, 'nested-t')
      symlinkSync(real, entry)
      utimesSync(b, old(), old())
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: entry, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(`已登記的工作樹 ${entry} 的登記路徑經過這棵（實體在外面）`)
      expect(lstatSync(entry).isSymbolicLink()).toBe(true)
      expect(readFileSync(path.join(real, 'work.txt'), 'utf8')).toBe('t 還在用的檔')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.calls.join('\n')).not.toMatch(/^rm /m)
    })

    it('登記路徑的上一層是 B 外的 symlink、指進 B 裡 → B 留著（前綴的整條身分鏈都要看）', () => {
      const b = worktreeDir('via-link-b', 48, ['inner'])
      const real = worktreeDir('via-link-real-t')
      writeFileSync(path.join(real, 'work.txt'), 't 還在用的檔')
      symlinkSync(real, path.join(b, 'inner', 't'))
      const linkIntoB = path.join(sandbox, 'wt', 'link-into-b')
      symlinkSync(path.join(b, 'inner'), linkIntoB)
      for (const each of [path.join(b, 'inner'), b]) utimesSync(each, old(), old())
      const registered = path.join(linkIntoB, 't')
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: registered, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).toContain(
        `已登記的工作樹 ${registered} 的登記路徑經過這棵（實體在外面）`
      )
      expect(lstatSync(path.join(b, 'inner', 't')).isSymbolicLink()).toBe(true)
      expect(readFileSync(path.join(real, 'work.txt'), 'utf8')).toBe('t 還在用的檔')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    // #29 R6：T 的實體與登記入口都在 B 外，但 git 依賴（gitdir、commondir、alternates）在 B 裡
    /**
     * run：argv（預設 `--apply`）、pathEntries、stdoutFile、fileLimitKib（見 runScript）、scenario（再疊一層）
     */
    const gitDepCase = (name, setup, extraScenario = {}, envOf = () => ({}), run = {}) => {
      const b = worktreeDir(run.bName ?? `${name}-b`, 48, ['dep'])
      const tree = worktreeDir(`${name}-t`)
      writeFileSync(path.join(tree, 'work.txt'), 't 還在用的檔')
      const dep = path.join(b, 'dep')
      setup({ b, tree, dep })
      for (const each of [dep, b]) utimesSync(each, old(), old())
      const {
        argv = ['--apply'],
        scenarioOf = () => ({}),
        pathEntries = [],
        pathAppend = [],
        bName: _bName,
        ...options
      } = run
      const scenario = {
        ...scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: tree, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ...extraScenario,
        ...scenarioOf({ b, tree, dep }),
      }
      const result = runScript(scenario, argv, {
        env: envOf({ b, tree, dep }),
        // PATH 項可以是 setup 之後才知道的值（函式）
        pathEntries: pathEntries.map((entry) => (typeof entry === 'function' ? entry() : entry)),
        pathAppend: pathAppend.map((entry) => (typeof entry === 'function' ? entry() : entry)),
        ...options,
      })
      return { b, tree, dep, result, scenario }
    }
    const gitDirOutside = (name) => {
      const dir = path.join(sandbox, 'wt', `${name}-admin`)
      mkdirSync(dir, { recursive: true })
      return dir
    }

    it('T 的 gitdir 在 B 裡（.git 指進 B）→ B 留著', () => {
      const { b, tree, result } = gitDepCase('gd', ({ tree, dep }) =>
        writeFileSync(path.join(tree, '.git'), `gitdir: ${dep}\n`)
      )
      expect(result.stdout).toContain(
        `已登記的工作樹 ${tree} 的 git 管理目錄（gitdir／commondir／alternates）在這棵裡面`
      )
      expect(existsSync(path.join(b, 'dep'))).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('T 的 commondir 在 B 裡 → B 留著', () => {
      const { result, tree } = gitDepCase('cd', ({ tree, dep }) => {
        const admin = gitDirOutside('cd')
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'commondir'), `${path.relative(admin, dep)}\n`)
      })
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('T 的共用物件庫 alternates 指進 B 裡 → B 留著', () => {
      const { result, tree } = gitDepCase('alt', ({ tree, dep }) => {
        const admin = gitDirOutside('alt')
        mkdirSync(path.join(admin, 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'objects', 'info', 'alternates'), `# 註解\n${dep}\n`)
      })
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('.git 不是 gitdir 指標（git 本來就讀不了那棵）→ 刪 B 碰不到它，B 照常回收（R8：一棵壞樹不該卡住所有候選）', () => {
      const { b, result } = gitDepCase('badgit', ({ tree }) =>
        writeFileSync(path.join(tree, '.git'), '這不是 gitdir\n')
      )
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(result.stdout).not.toContain('讀不到已登記的工作樹')
      expect(existsSync(b)).toBe(false)
    })

    // #29 R8：alternates 會一層接一層（A→M→B）；描述檔本身也可能是 symlink 指進 B
    const objectsWithAlternates = (name, target) => {
      const dir = gitDirOutside(name)
      mkdirSync(path.join(dir, 'objects', 'info'), { recursive: true })
      writeFileSync(path.join(dir, 'objects', 'info', 'alternates'), `${target}\n`)
      return path.join(dir, 'objects')
    }

    it('第二層 alternates 在 B 裡（A→M→B）→ B 留著', () => {
      const { result, tree } = gitDepCase('alt2', ({ tree, dep }) => {
        const middle = objectsWithAlternates('alt2-m', dep)
        const admin = gitDirOutside('alt2')
        mkdirSync(path.join(admin, 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'objects', 'info', 'alternates'), `${middle}\n`)
      })
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    // #29 R10：主工作樹的 `.git` 是目錄，原本一看到 EISDIR 就當成「依賴都在樹裡」，沒讀它的 alternates。
    // 用真 git 造依賴：見證物件只寫進 B（GIT_OBJECT_DIRECTORY），T 經 M 借過去；gc 跑完從外面再用真 git 讀一次
    const realGit = (args, env = {}, input = undefined) =>
      execFileSync('git', args, {
        encoding: 'utf8',
        input,
        // 跟 runScript 一樣不讀這台電腦的 git 設定（例如全域 hooksPath 會在測試的 commit 裡跑）
        env: {
          ...inheritedEnv(),
          HOME: path.join(sandbox, 'home'),
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          ...env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim()
    /** 把剛寫的物件檔也調舊：只讓「依賴」決定 B 留不留 */
    const ageAll = (dir) => {
      for (const entry of readdirSync(dir, { recursive: true }))
        utimesSync(path.join(dir, String(entry)), old(), old())
      utimesSync(dir, old(), old())
    }
    const mainWorktreeCase = (name, storeOf) => {
      let oid = ''
      const res = gitDepCase(name, ({ tree, dep }) => {
        realGit(['init', '-q', tree])
        const store = storeOf(dep)
        oid = realGit(
          ['-C', tree, 'hash-object', '-w', '--stdin'],
          { GIT_OBJECT_DIRECTORY: store },
          `${name} witness\n`
        )
        ageAll(store)
        // 前提：物件不在 T 自己的物件庫，T 要經 alternates 才讀得到
        expect(() => realGit(['-C', tree, 'cat-file', '-e', oid])).toThrow()
        const middle = objectsWithAlternates(`${name}-m`, store)
        writeFileSync(path.join(tree, '.git', 'objects', 'info', 'alternates'), `${middle}\n`)
        expect(realGit(['-C', tree, 'cat-file', '-p', oid])).toBe(`${name} witness`)
      })
      return { ...res, oid }
    }

    it('T 的 .git 是目錄（主工作樹）、alternates 經 M 指進 B（#29 R10，真 git）→ B 留著，T 照樣讀得到物件', () => {
      const { b, tree, result, oid } = mainWorktreeCase('maindir', (dep) => dep)
      // 先看後果（B 還在、T 讀得到），再看理由：修前這裡是 B 被刪、T 讀物件 exit 128
      expect(existsSync(path.join(b, 'dep'))).toBe(true)
      expect(realGit(['-C', tree, 'cat-file', '-p', oid])).toBe('maindir witness')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.stdout).toContain(
        `已登記的工作樹 ${tree} 的 git 管理目錄（gitdir／commondir／alternates）在這棵裡面`
      )
    })

    it('T 的 .git 本身是指進 B 的 symlink（目錄）→ B 留著', () => {
      const { b, result, tree } = gitDepCase('mainlink', ({ tree, dep }) => {
        const real = path.join(dep, 'gitdir-real')
        mkdirSync(path.join(real, 'objects', 'info'), { recursive: true })
        for (const each of [path.join(real, 'objects', 'info'), path.join(real, 'objects'), real])
          utimesSync(each, old(), old())
        symlinkSync(real, path.join(tree, '.git'))
      })
      expect(existsSync(path.join(b, 'dep', 'gitdir-real'))).toBe(true)
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('對照組：T 的 .git 是目錄、alternates 鏈都在 B 外（真 git）→ B 照常回收，T 照樣讀得到物件', () => {
      const { b, tree, result, oid } = mainWorktreeCase('mainfree', () =>
        gitDirOutside('mainfree-store')
      )
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(existsSync(b)).toBe(false)
      expect(realGit(['-C', tree, 'cat-file', '-p', oid])).toBe('mainfree witness')
    })

    it('T 的 .git 是目錄、它的 alternates 檔本身是 symlink 指進 B → B 留著', () => {
      const { result, tree } = gitDepCase('mainmeta', ({ tree, dep }) => {
        mkdirSync(path.join(tree, '.git', 'objects', 'info'), { recursive: true })
        const real = path.join(dep, 'alternates-real')
        writeFileSync(real, `${gitDirOutside('mainmeta-alt')}\n`)
        utimesSync(real, old(), old())
        symlinkSync(real, path.join(tree, '.git', 'objects', 'info', 'alternates'))
      })
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    // #29 R12：git 讀 objects、config、refs……都會跟著 symlink 走；gitdir 底下任何一個 symlink 指進 B 都是依賴
    it('T 的 .git/objects 本身是指進 B 的 symlink（#29 R12，真 git）→ B 留著，T 照樣讀得到物件', () => {
      let oid = ''
      const { b, tree, result } = gitDepCase('objlink', ({ tree, dep }) => {
        realGit(['init', '-q', tree])
        const store = path.join(dep, 'objects')
        renameSync(path.join(tree, '.git', 'objects'), store)
        symlinkSync(store, path.join(tree, '.git', 'objects'))
        oid = realGit(['-C', tree, 'hash-object', '-w', '--stdin'], {}, 'objlink witness\n')
        ageAll(store)
        expect(realGit(['-C', tree, 'cat-file', '-p', oid])).toBe('objlink witness')
      })
      expect(existsSync(path.join(b, 'dep', 'objects'))).toBe(true)
      expect(realGit(['-C', tree, 'cat-file', '-p', oid])).toBe('objlink witness')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
    })

    it('T 的 .git/config 本身是指進 B 的 symlink（#29 R12，真 git）→ B 留著，T 照樣讀得到設定', () => {
      const { b, tree, result } = gitDepCase('cfglink', ({ tree, dep }) => {
        realGit(['init', '-q', tree])
        const moved = path.join(dep, 'config')
        renameSync(path.join(tree, '.git', 'config'), moved)
        utimesSync(moved, old(), old())
        symlinkSync(moved, path.join(tree, '.git', 'config'))
        expect(realGit(['-C', tree, 'config', '--local', 'core.repositoryformatversion'])).toBe('0')
      })
      expect(existsSync(path.join(b, 'dep', 'config'))).toBe(true)
      expect(realGit(['-C', tree, 'config', '--local', 'core.repositoryformatversion'])).toBe('0')
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
    })

    it('T 的 .git/refs 指到 B 外的 R、R 裡的 symlink 再指進 B → B 留著（指到目錄的 symlink 也跟進去）', () => {
      const { b, result, tree } = gitDepCase('reflink', ({ tree, dep }) => {
        mkdirSync(path.join(tree, '.git'), { recursive: true })
        const outside = gitDirOutside('reflink-r')
        const real = path.join(dep, 'heads-real')
        mkdirSync(real)
        utimesSync(real, old(), old())
        symlinkSync(real, path.join(outside, 'heads'))
        symlinkSync(outside, path.join(tree, '.git', 'refs'))
      })
      expect(existsSync(path.join(b, 'dep', 'heads-real'))).toBe(true)
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('alternate 物件庫（在 B 外）裡的 pack 是指進 B 的 symlink → B 留著', () => {
      const { b, result, tree } = gitDepCase('altpack', ({ tree, dep }) => {
        const middle = objectsWithAlternates('altpack-m', gitDirOutside('altpack-far'))
        const real = path.join(dep, 'pack-real')
        mkdirSync(real)
        utimesSync(real, old(), old())
        symlinkSync(real, path.join(middle, 'pack'))
        mkdirSync(path.join(tree, '.git', 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git', 'objects', 'info', 'alternates'), `${middle}\n`)
      })
      expect(existsSync(path.join(b, 'dep', 'pack-real'))).toBe(true)
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('對照組：.git 底下的 symlink 都指到 B 外，另有壞掉、繞圈、指回上層的 symlink → B 照常回收', () => {
      const { b, result } = gitDepCase('linkfree', ({ tree }) => {
        mkdirSync(path.join(tree, '.git', 'objects'), { recursive: true })
        symlinkSync(gitDirOutside('linkfree-x'), path.join(tree, '.git', 'objects', 'pack'))
        symlinkSync(path.join(sandbox, 'wt', 'no-such-target'), path.join(tree, '.git', 'dangling'))
        symlinkSync(path.join(tree, '.git', 'loop'), path.join(tree, '.git', 'loop'))
        // 兩個指回上層的目錄 symlink：只有一個時，作業系統跟 32 層 symlink 就回 ELOOP 自己停；兩個就是 2 的 32 次方條路徑，
        // 一定要靠目錄身分（seen）停下來
        symlinkSync(path.join(tree, '.git'), path.join(tree, '.git', 'objects', 'up'))
        symlinkSync(path.join(tree, '.git'), path.join(tree, '.git', 'objects', 'up2'))
      })
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(result.stdout).not.toContain('讀不到已登記的工作樹')
      expect(existsSync(b)).toBe(false)
    })

    // #29 R14：git 設定裡的 core.worktree／core.hooksPath、include 進來的設定檔，git 真的會用到。
    // gc 讀設定用的 `git config --show-origin` 交給真 git，設定也是真 git 寫的
    const configCase = (name, setup, run = {}) =>
      gitDepCase(
        name,
        (ctx) => {
          realGit(['init', '-q', ctx.tree])
          setup(ctx)
        },
        { realGit: { bin: REAL_GIT, patterns: ['config --show-origin'] } },
        () => ({}),
        run
      )
    // #29 R18 finding 1：filter 的 clean 指令是 B 裡含空白的腳本；真 git hash-object 有跑 filter（SECRET→SAFE）時
    // 跟 --no-filters 的 hash 不同，B 被刪後 git 只報錯、退回原文
    const filteredHash = (tree) =>
      realGit(['-C', tree, 'hash-object', '--path=sample.txt', 'sample.txt'])
    const rawHash = (tree) => realGit(['-C', tree, 'hash-object', '--no-filters', 'sample.txt'])
    const filterSetup =
      (commandOf) =>
      ({ tree, dep }) => {
        const script = path.join(dep, 'my clean.sh')
        writeFileSync(script, '#!/bin/sh\nsed s/SECRET/SAFE/\n', { mode: 0o755 })
        utimesSync(script, old(), old())
        writeFileSync(path.join(tree, '.gitattributes'), '*.txt filter=r19\n')
        writeFileSync(path.join(tree, 'sample.txt'), 'SECRET\n')
        realGit(['-C', tree, 'config', 'filter.r19.clean', commandOf(script)])
        expect(filteredHash(tree)).not.toBe(rawHash(tree)) // gc 前：filter 真的有跑
      }
    const filterStillRuns = (tree) => expect(filteredHash(tree)).not.toBe(rawHash(tree))

    // #29 契約 R27＋R29：每一格記「留住 B 的是哪一層」——precise＝git 依賴（gitdir、讀到的設定檔、manifest 裡
    // 路徑型 key 的值），name＝名字絆線（key 是遮蔽後的寫法）。兩層都不因 --accept-unverified-config 豁免，
    // 所以每格兩種模式各跑一次：預設模式下別的 UNKNOWN 會先擋住，看不到這兩層的 mutant（R29 c2）
    const APPLY = ['--apply']
    const ACCEPT = ['--apply', '--accept-unverified-config']
    const MODES = [
      ['預設', APPLY],
      ['旗標', ACCEPT],
    ]
    const inBothModes = (rows) =>
      rows.flatMap(([name, label, ...rest]) =>
        MODES.map(([mode, argv]) => [
          `${name}${mode === '預設' ? 'd' : 'f'}`,
          label,
          mode,
          argv,
          ...rest,
        ])
      )
    const keptReason = (tree, layer, key) =>
      layer === 'precise'
        ? `已登記的工作樹 ${tree} 的 git 管理目錄`
        : `已登記的工作樹 ${tree} 的 git 設定（${key}）提到這棵的目錄名稱`
    /** 從程序外看：沒有呼叫 worktree remove，也沒有呼叫 rm */
    const noRemove = (result) => {
      const calls = result.calls.join('\n')
      expect(calls).not.toMatch(/^git worktree remove/m)
      expect(calls).not.toMatch(/^rm /m)
    }

    it.each(
      inBothModes([
        [
          'cfgwt',
          'core.worktree 指進 B（真 git：刪 B 後 T 的 status exit 128）',
          'precise',
          null,
          ({ tree, dep }) => realGit(['-C', tree, 'config', 'core.worktree', dep]),
        ],
        [
          'cfgwtw',
          'config.worktree 裡的 core.worktree 指進 B',
          'precise',
          null,
          ({ tree, dep }) => {
            realGit(['-C', tree, 'config', 'extensions.worktreeConfig', 'true'])
            realGit(['-C', tree, 'config', '--worktree', 'core.worktree', dep])
          },
        ],
        [
          'cfgwtrel',
          'core.worktree 用相對路徑（以管理目錄為準）指進 B',
          'precise',
          null,
          ({ tree, dep }) =>
            realGit([
              '-C',
              tree,
              'config',
              'core.worktree',
              path.relative(path.join(tree, '.git'), dep),
            ]),
        ],
        [
          'cfginc',
          'include 進來的設定檔在 B 裡',
          'precise',
          null,
          ({ tree, dep }) => {
            const extra = path.join(dep, 'extra.cfg')
            writeFileSync(extra, '[user]\n  name = r14\n')
            utimesSync(extra, old(), old())
            realGit(['-C', tree, 'config', 'include.path', extra])
          },
        ],
        // 以下的 key 都不在 manifest（UNKNOWN），值裡寫著 B 的路徑：留住 B 的是名字絆線，不是去解析值
        [
          'cfghooksrel',
          'core.hooksPath 用相對路徑（以工作樹為準）指進 B',
          'name',
          'core.hookspath',
          ({ tree, dep }) =>
            realGit(['-C', tree, 'config', 'core.hooksPath', path.relative(tree, dep)]),
        ],
        [
          'cfghooks',
          'core.hooksPath 指進 B',
          'name',
          'core.hookspath',
          ({ tree, dep }) => realGit(['-C', tree, 'config', 'core.hooksPath', dep]),
        ],
        [
          'cfgexcl',
          'core.excludesFile 指進 B（R16：B 不在時原本忽略的檔冒出來）',
          'name',
          'core.excludesfile',
          ({ tree, dep }) => {
            const ignore = path.join(dep, 'ignore')
            writeFileSync(ignore, 'private.env\n')
            utimesSync(ignore, old(), old())
            writeFileSync(path.join(tree, 'private.env'), 'x\n')
            realGit(['-C', tree, 'config', 'core.excludesFile', ignore])
          },
          (tree) =>
            expect(realGit(['-C', tree, 'status', '--porcelain'])).not.toContain('private.env'),
        ],
        [
          'cfgattr',
          'core.attributesFile 指進 B（R16：B 不在時 filter 不再轉換）',
          'name',
          'core.attributesfile',
          ({ tree, dep }) => {
            const attrs = path.join(dep, 'attrs')
            writeFileSync(attrs, '*.txt filter=scrub\n')
            utimesSync(attrs, old(), old())
            realGit(['-C', tree, 'config', 'core.attributesFile', attrs])
          },
          (tree) =>
            expect(realGit(['-C', tree, 'check-attr', 'filter', '--', 'sample.txt'])).toBe(
              'sample.txt: filter: scrub'
            ),
        ],
        [
          'cfgurl',
          'remote URL 用 file:// 指到 B 裡的 repo',
          'name',
          'remote.<…>.url',
          ({ tree, dep }) => {
            const remote = path.join(dep, 'origin.git')
            realGit(['init', '-q', '--bare', remote])
            ageAll(remote)
            realGit(['-C', tree, 'remote', 'add', 'r16', `file://${remote}`])
          },
        ],
        [
          'cfgspace',
          'core.hooksPath 是含空白的路徑、指進 B',
          'name',
          'core.hookspath',
          ({ tree, dep }) => {
            const hooks = path.join(dep, 'my hooks')
            mkdirSync(hooks)
            utimesSync(hooks, old(), old())
            realGit(['-C', tree, 'config', 'core.hooksPath', hooks])
          },
        ],
        [
          'cfgcred',
          'credential.helper 的程式在 B 裡',
          'name',
          'credential.helper',
          ({ tree, dep }) => {
            const helper = path.join(dep, 'helper.sh')
            writeFileSync(helper, '#!/bin/sh\n', { mode: 0o755 })
            utimesSync(helper, old(), old())
            realGit(['-C', tree, 'config', 'credential.helper', `!${helper} get`])
          },
        ],
        [
          'cfgquote',
          'filter 指令用單引號包住 B 裡含空白的腳本',
          'name',
          'filter.<…>.clean',
          filterSetup((script) => `'${script}'`),
          filterStillRuns,
        ],
        [
          'cfgescape',
          'filter 指令用反斜線跳脫 B 裡腳本路徑的空白',
          'name',
          'filter.<…>.clean',
          filterSetup((script) => script.replace(/ /gu, () => '\\ ')),
          filterStillRuns,
        ],
        [
          'cfgnest',
          'filter 指令是 sh -c 裡再包單引號的 B 裡腳本',
          'name',
          'filter.<…>.clean',
          filterSetup((script) => `sh -c "exec '${script}'"`),
          filterStillRuns,
        ],
        [
          'cfgdq',
          'filter 指令在雙引號裡用 \\" 包住 B 裡含空白的腳本',
          'name',
          'filter.<…>.clean',
          filterSetup((script) => `sh -c "exec \\"${script}\\""`),
          filterStillRuns,
        ],
        [
          'cfgmidquote',
          "filter 指令的引號把檔名切開（my' 'clean.sh）",
          'name',
          'filter.<…>.clean',
          filterSetup((script) => script.replace(' ', () => "' '")),
          filterStillRuns,
        ],
        [
          'cfgprose',
          '保守、刻意：branch 描述只是提到 B 裡的路徑也算（寧可少回收；R18 finding 2）',
          'name',
          'branch.<…>.description',
          ({ tree, dep }) =>
            realGit([
              '-C',
              tree,
              'config',
              'branch.feature/t.description',
              `Review notes mention ${dep} only as text`,
            ]),
        ],
      ])
    )(
      '%s：%s（%s模式）→ B 留著',
      (name, _label, _mode, argv, layer, key, setup, after = () => {}) => {
        const { b, tree, result } = configCase(name, setup, { argv })
        expect(existsSync(path.join(b, 'dep'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, layer, key))
        expect(() => realGit(['-C', tree, 'status', '--porcelain'])).not.toThrow()
        after(tree)
      }
    )

    it.each(MODES)(
      'gc 執行時的 GIT_CONFIG_GLOBAL 指到 B 裡的設定檔（git 為 T 讀到它，沒有設定值指向它；%s模式）→ B 留著',
      (mode, argv) => {
        const { b, tree, result } = gitDepCase(
          `cfgglobal${mode === '預設' ? 'd' : 'f'}`,
          ({ tree, dep }) => {
            realGit(['init', '-q', tree])
            const global = path.join(dep, 'global.cfg')
            writeFileSync(global, '[r17]\n  mark = 1\n')
            utimesSync(global, old(), old())
          },
          { realGit: { bin: REAL_GIT, patterns: ['config --show-origin'] } },
          ({ dep }) => ({ GIT_CONFIG_GLOBAL: path.join(dep, 'global.cfg') }),
          { argv }
        )
        expect(existsSync(path.join(b, 'dep', 'global.cfg'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, 'precise'))
      }
    )

    it.each(MODES)(
      'core.worktree 指到 B 外的 W、相對的 core.hooksPath 以 W 為準指進 B（R16，真 hook；%s模式）→ B 留著、hook 照樣擋 commit',
      (mode, argv) => {
        const commit = (tree) =>
          realGit([
            '-C',
            tree,
            '-c',
            'user.name=t',
            '-c',
            'user.email=t@t',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'x',
          ])
        const name = `cfghookswt${mode === '預設' ? 'd' : 'f'}`
        const { b, tree, result } = configCase(
          name,
          ({ tree, dep }) => {
            // W 比 T 深兩層：從 W 算的相對路徑，拿 T 當基準會解到別處
            const w = path.join(gitDirOutside(`${name}-w`), 'nested', 'deeper')
            mkdirSync(w, { recursive: true })
            const hooks = path.join(dep, 'hooks')
            mkdirSync(hooks)
            writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 77\n', { mode: 0o755 })
            ageAll(hooks)
            realGit(['-C', tree, 'config', 'core.worktree', w])
            realGit(['-C', tree, 'config', 'core.hooksPath', path.relative(w, hooks)])
            // 前提：hook 在作用（commit 被擋）
            expect(() => commit(tree)).toThrow()
          },
          { argv }
        )
        expect(existsSync(path.join(b, 'dep', 'hooks'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, 'name', 'core.hookspath'))
        expect(() => commit(tree)).toThrow()
      }
    )

    it('對照組（只有 manifest 裡的 key）：core.worktree、include 指到 B 外，include 進來的只有身分設定（真 git）→ 預設模式照常回收', () => {
      const { b, result } = configCase('cfgknown', ({ tree }) => {
        const outside = gitDirOutside('cfgknown-x')
        const extra = path.join(outside, 'extra.cfg')
        writeFileSync(extra, '[user]\n  name = r29\n  email = r29@example.invalid\n')
        realGit(['-C', tree, 'config', 'include.path', extra])
        realGit(['-C', tree, 'config', 'core.worktree', gitDirOutside('cfgknown-wt')])
      })
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(result.stdout).not.toContain('讀不到已登記的工作樹')
      expect(result.stdout).not.toContain('沒模擬')
      expect(existsSync(b)).toBe(false)
    })

    it.each(MODES)(
      'T 的 git 設定讀不了（語法壞掉；%s模式）→ 讀不到，B 寧可留著（旗標不是 force）',
      (mode, argv) => {
        const { b, result, tree } = configCase(
          `cfgbroken${mode === '預設' ? 'd' : 'f'}`,
          ({ tree }) => {
            writeFileSync(path.join(tree, '.git', 'config'), '[core\n  bare = false\n')
          },
          { argv }
        )
        expect(existsSync(b)).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(`讀不到已登記的工作樹 ${tree} 的實際位置或 git 管理目錄`)
      }
    )

    it.each(MODES)(
      'include.path 指到繞圈的 symlink 裡（git 自己讀設定就失敗；%s模式）→ 讀不到，B 寧可留著（旗標不是 force）',
      (mode, argv) => {
        const { b, result, tree } = configCase(
          `cfgloop${mode === '預設' ? 'd' : 'f'}`,
          ({ tree }) => {
            symlinkSync('loop', path.join(tree, 'loop'))
            // 用 git config 寫會先讀到壞掉的 include 而失敗，所以直接接在設定檔後面
            writeFileSync(
              path.join(tree, '.git', 'config'),
              `[include]\n\tpath = ${tree}/loop/x.cfg\n`,
              {
                flag: 'a',
              }
            )
          },
          { argv }
        )
        expect(existsSync(b)).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(`讀不到已登記的工作樹 ${tree} 的實際位置或 git 管理目錄`)
      }
    )

    // native 解析（R21–R30）：基準目錄＋原始值直接接起來交給作業系統，`..` 照實體路徑走；路徑的每一層字面前綴都收身分。
    // symlink 放在 T 的工作樹（gitdir 的 symlink 掃描看不到），值裡沒有 B 的名字（絆線看不到）：只剩這兩條抓得到
    it.each(MODES)(
      'include.path 是 ../jump/../extra.cfg、jump 是 T 裡指進 B 的 symlink（%s模式）→ B 留著（git 照實體路徑讀 B 裡的檔）',
      (mode, argv) => {
        const { b, tree, result } = configCase(
          `nativeinc${mode === '預設' ? 'd' : 'f'}`,
          ({ tree, dep }) => {
            mkdirSync(path.join(dep, 'inner'))
            writeFileSync(path.join(dep, 'extra.cfg'), '[user]\n  name = r29native\n')
            ageAll(dep)
            symlinkSync(path.join(dep, 'inner'), path.join(tree, 'jump'))
            realGit(['-C', tree, 'config', 'include.path', '../jump/../extra.cfg'])
            // 前提：git 真的經過 B 讀到這個檔（照字面消掉 `..` 會變成 T/extra.cfg，不存在）
            expect(realGit(['-C', tree, 'config', 'user.name'])).toBe('r29native')
            expect(existsSync(path.join(tree, 'extra.cfg'))).toBe(false)
          },
          { argv }
        )
        expect(existsSync(path.join(b, 'dep', 'extra.cfg'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, 'precise'))
      }
    )

    it.each(MODES)(
      'include.path 經 T 裡的 hop（指進 B）再經 B 裡的 out（指回 B 外）（%s模式）→ B 留著：終點在 B 外，路上經過 B',
      (mode, argv) => {
        const name = `unionhop${mode === '預設' ? 'd' : 'f'}`
        const { b, tree, result } = configCase(
          name,
          (ctx) => {
            const { tree, dep } = ctx
            const outside = gitDirOutside(`${name}-x`)
            writeFileSync(path.join(outside, 'extra.cfg'), '[user]\n  name = r29hop\n')
            const out = path.join(dep, 'out')
            symlinkSync(outside, out)
            lutimesSync(out, old(), old()) // symlink 自己的 mtime 也調舊：只讓依賴決定 B 留不留
            symlinkSync(dep, path.join(tree, 'hop'))
            realGit([
              '-C',
              tree,
              'config',
              'include.path',
              path.join(tree, 'hop', 'out', 'extra.cfg'),
            ])
            // 前提：git 讀得到（經 hop→B→out→B 外）；終點不在 B 裡
            expect(realGit(['-C', tree, 'config', 'user.name'])).toBe('r29hop')
            expect(realpathSync(path.join(tree, 'hop', 'out', 'extra.cfg')).startsWith(ctx.b)).toBe(
              false
            )
          },
          { argv }
        )
        expect(lstatSync(path.join(b, 'dep', 'out')).isSymbolicLink()).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, 'precise'))
      }
    )

    // UNKNOWN（manifest 沒涵蓋、或值不在支援範圍）：預設留著；旗標模式照常回收、刪之前列出這幾筆（R27 B、R29）。
    // 每格的設定都不提 B 的名字、也不經過 B 的身分，所以除了 UNKNOWN 沒有別的保留理由（R29 c1 的對照前提）。
    // items：[遮蔽後的 key, 種類, 寫這一筆的設定檔（預設 T 的 .git/config）]，照 git 列出的順序
    const pctEncoded = (text) =>
      [...Buffer.from(text)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')
    const includedFrom = (tree) =>
      path.join(sandbox, 'wt', `${path.basename(tree)}-x-admin`, 'extra.cfg')
    it.each(
      inBothModes([
        [
          'unkhook',
          'core.hooksPath 用相對路徑、hook 檔是指進 B 的 symlink（設定文字與 PATH 都沒有 B 的名字；R28 外部 hook）',
          ({ tree, dep }) => {
            const script = path.join(dep, 'pre-commit')
            writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
            utimesSync(script, old(), old())
            mkdirSync(path.join(tree, 'hooks'))
            symlinkSync(script, path.join(tree, 'hooks', 'pre-commit'))
            realGit(['-C', tree, 'config', 'core.hooksPath', 'hooks'])
          },
          [['core.hookspath', 'hook']],
        ],
        [
          'unkremote',
          'branch 的 remote 走 remote helper',
          ({ tree }) => {
            realGit(['-C', tree, 'config', 'branch.feature/t.remote', 'r29h'])
            realGit(['-C', tree, 'config', 'remote.r29h.url', 'r29h::opaque'])
          },
          [
            ['branch.<…>.remote', 'URL／remote'],
            ['remote.<…>.url', 'URL／remote'],
          ],
        ],
        [
          'unkpct',
          'file URL 用 %xx 寫 B 的目錄名稱（git 會解碼；名字絆線看不到）',
          ({ tree, b }) =>
            realGit([
              '-C',
              tree,
              'config',
              'remote.pct.url',
              `file://${path.dirname(b)}/${pctEncoded(path.basename(b))}/dep/r.git`,
            ]),
          [['remote.<…>.url', 'URL／remote']],
        ],
        [
          'unkkey',
          '沒審過的 key',
          ({ tree }) => realGit(['-C', tree, 'config', 'r29.mark', '1']),
          [['r29.mark', '未審的 key']],
        ],
        [
          'unkinc',
          'include 讀進來的設定檔（在 B 外）裡有沒審過的 key',
          ({ tree }) => {
            const extra = includedFrom(tree)
            mkdirSync(path.dirname(extra), { recursive: true })
            writeFileSync(extra, '[r29]\n  mark = 1\n')
            realGit(['-C', tree, 'config', 'include.path', extra])
          },
          [['r29.mark', '未審的 key', includedFrom]],
        ],
        [
          'unkrange',
          'manifest 裡的 key、值不在支援範圍（logAllRefUpdates=always）',
          ({ tree }) => realGit(['-C', tree, 'config', 'core.logAllRefUpdates', 'always']),
          [['core.logallrefupdates', '值不在支援範圍']],
        ],
        [
          'unktilde',
          'include.path 用 ~ 開頭（git 會展開；不在字面路徑子集）',
          ({ tree }) => realGit(['-C', tree, 'config', 'include.path', '~/r29-no-such.cfg']),
          [['include.path', '值不在支援範圍']],
        ],
        [
          'unkcred',
          'credential 的 subsection 是 URL（只印結構）',
          ({ tree }) =>
            realGit([
              '-C',
              tree,
              'config',
              'credential.https://r29.example.invalid.helper',
              'r29-secret-store',
            ]),
          [['credential.<…>.helper', '指令']],
        ],
        [
          'unktwo',
          '同一個檔裡兩筆沒審過的 key（預設模式兩筆都要列，R32 F2）',
          ({ tree }) => {
            realGit(['-C', tree, 'config', 'r32.first', '1'])
            realGit(['-C', tree, 'config', 'r32.second', '1'])
          },
          [
            ['r32.first', '未審的 key'],
            ['r32.second', '未審的 key'],
          ],
        ],
        [
          'unkcreduser',
          'credential.username 不是指令（種類只標已知會執行的 key，R32）',
          ({ tree }) => realGit(['-C', tree, 'config', 'credential.username', 'r32user']),
          [['credential.username', '未審的 key']],
        ],
        [
          'unklong',
          '很長、很多空白、還有一段超過檔名上限的描述（新版不拿 UNKNOWN 的值當路徑）',
          ({ tree }) =>
            realGit([
              '-C',
              tree,
              'config',
              'branch.feature/t.description',
              `${'x '.repeat(300)}${'y'.repeat(300)}`,
            ]),
          [['branch.<…>.description', '未審的 key']],
        ],
        [
          'unkfilter',
          'filter 指令的腳本在 B 外（真 git filter 照跑）',
          ({ tree }) =>
            filterSetup((script) => `'${script}'`)({
              tree,
              dep: gitDirOutside(`${path.basename(tree)}-x`),
            }),
          [['filter.<…>.clean', '指令']],
          filterStillRuns,
        ],
      ])
    )('UNKNOWN：%s：%s（%s模式）', (name, _label, mode, argv, setup, items, after = () => {}) => {
      const { b, tree, result } = configCase(name, setup, { argv })
      const kinds = [...new Set(items.map(([, kind]) => kind))].join('、')
      const expectedLines = (label) =>
        items.map(
          ([key, kind, originOf = (t) => path.join(t, '.git', 'config')]) =>
            `  ${label}  ${tree} · ${key} · ${kind} · ${originOf(tree)}`
        )
      const linesWith = (label) =>
        result.stdout.split('\n').filter((line) => line.startsWith(`  ${label}  `))
      if (mode === '預設') {
        expect(existsSync(path.join(b, 'dep'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(
          `其他已登記的工作樹有 ${items.length} 筆 git 設定的用途這支沒模擬（${kinds}；逐筆列在下方「沒模擬的 git 設定」）：它們可能用到這棵，預設留著`
        )
        // 每一筆都列出來，不是只給第一筆當例子（R32 F2）
        expect(result.stdout).toContain(`沒模擬的 git 設定（${items.length} 筆，不印值`)
        expect(linesWith('未模擬').sort()).toEqual(expectedLines('未模擬').sort())
        expect(result.stdout).not.toContain('  接受  ')
      } else {
        expect(existsSync(b)).toBe(false)
        expect(linesWith('接受').sort()).toEqual(expectedLines('接受').sort())
        expect(result.stdout).not.toContain('  未模擬  ')
        expect(result.stdout).toContain(
          `--accept-unverified-config：下面 ${items.length} 筆 git 設定的用途這支沒模擬`
        )
        expect(result.stdout).not.toContain('安全')
      }
      expect(result.stdout).not.toContain('r29.example.invalid')
      expect(result.stdout).not.toContain('r29-secret')
      if (name.startsWith('unkhook') && mode === '旗標') {
        // 接受的代價（R29 b）：hook 檔指進 B，B 刪掉之後 T 的 hook 斷了——旗標模式不宣稱「安全」
        expect(lstatSync(path.join(tree, 'hooks', 'pre-commit')).isSymbolicLink()).toBe(true)
        expect(existsSync(path.join(tree, 'hooks', 'pre-commit'))).toBe(false)
      }
      after(tree)
    })

    it.each(MODES)(
      'B 的目錄名稱就是一整個 key（叫 `user.name` 的目錄、T 有 user.name）→ 名字絆線留著（%s模式；R32 F1）',
      (mode, argv) => {
        const { b, tree, result } = configCase(
          `wholekey${mode === '預設' ? 'd' : 'f'}`,
          ({ tree }) => realGit(['-C', tree, 'config', 'user.name', 'PlainName']),
          { argv, bName: 'user.name' }
        )
        expect(path.basename(b)).toBe('user.name')
        expect(existsSync(path.join(b, 'dep'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(keptReason(tree, 'name', 'user.name'))
      }
    )

    it.each(MODES)(
      '遮蔽後長得一樣的兩筆（兩個網址不同的 credential helper）照樣算兩筆，刪之前就印出真實筆數（%s模式；R32 F2）',
      (mode, argv) => {
        const out = path.join(sandbox, 'gc-stdout.txt')
        const snapshot = path.join(sandbox, 'stdout-at-first-remove.txt')
        const { b, tree, result } = configCase(
          `twocred${mode === '預設' ? 'd' : 'f'}`,
          ({ tree }) => {
            realGit(['-C', tree, 'config', 'credential.https://one.invalid.helper', 'r32-one'])
            realGit(['-C', tree, 'config', 'credential.https://two.invalid.helper', 'r32-two'])
          },
          {
            argv,
            stdoutFile: out,
            scenarioOf: () => ({ snapshotOnRemove: { from: out, to: snapshot } }),
          }
        )
        const line = (label) =>
          `  ${label}  ${tree} · credential.<…>.helper · 指令 · ${tree}/.git/config（2 筆）`
        if (mode === '預設') {
          expect(existsSync(path.join(b, 'dep'))).toBe(true)
          noRemove(result)
          expect(result.stdout).toContain('其他已登記的工作樹有 2 筆')
          expect(result.stdout).toContain('沒模擬的 git 設定（2 筆，不印值')
          expect(result.stdout.split('\n')).toContain(line('未模擬'))
        } else {
          expect(existsSync(b)).toBe(false)
          const before = readFileSync(snapshot, 'utf8')
          expect(before).toContain('--accept-unverified-config：下面 2 筆')
          expect(before.split('\n')).toContain(line('接受'))
        }
        for (const secret of ['one.invalid', 'two.invalid', 'r32-one', 'r32-two'])
          expect(result.stdout).not.toContain(secret)
      }
    )

    it.each(
      [
        ['barelong', '超長元件', (tree) => `${tree}/${'y'.repeat(300)}/wt`],
        [
          'bareloop',
          '繞圈的 symlink',
          (tree) => {
            symlinkSync('loop', path.join(tree, 'loop'))
            return `${tree}/loop/wt`
          },
        ],
      ].flatMap(([name, label, valueOf]) =>
        MODES.map(([mode, argv]) => [
          `${name}${mode === '預設' ? 'd' : 'f'}`,
          label,
          mode,
          argv,
          valueOf,
        ])
      )
    )(
      '%s：bare 的 T 帶 core.worktree 指到%s（git 讀設定照樣成功；%s模式）→ 讀不到，B 留著（R32 F3）',
      (name, _label, _mode, argv, valueOf) => {
        const { b, tree, result } = configCase(
          name,
          ({ tree }) => {
            realGit(['-C', tree, 'config', 'core.bare', 'true'])
            realGit(['-C', tree, 'config', 'core.worktree', valueOf(tree)])
            // 前提：git 讀設定照樣成功（R32 的 bare-path-probes），所以這不是「git 自己也打不開」
            expect(() =>
              realGit(['-C', tree, 'config', '--show-origin', '--null', '--list'])
            ).not.toThrow()
          },
          { argv }
        )
        expect(existsSync(path.join(b, 'dep'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(`讀不到已登記的工作樹 ${tree} 的實際位置或 git 管理目錄`)
      }
    )

    it.each(MODES)(
      '同一棵樹的設定一次執行只讀一次、兩個候選共用；讀完之後設定被改，清單仍是 gc 拿來判決的那一份（%s模式；R34 F4）',
      (mode, argv) => {
        const tree = worktreeDir('snap-t')
        realGit(['init', '-q', tree])
        realGit(['-C', tree, 'config', 'r34.first', 'secret-one'])
        const b = worktreeDir('snap-b', 48, ['dep'])
        const c = worktreeDir('snap-c', 48, ['dep'])
        for (const each of [path.join(b, 'dep'), b, path.join(c, 'dep'), c])
          utimesSync(each, old(), old())
        const configFile = path.join(tree, '.git', 'config')
        const out = path.join(sandbox, 'gc-stdout.txt')
        const snapshot = path.join(sandbox, 'stdout-at-first-remove.txt')
        const result = runScript(
          {
            ...scenarioFor({
              dir: b,
              overrides: {
                'worktree list': listing([
                  { dir: tree, branch: 'feature/t', locked: true },
                  { dir: b, branch: 'feature/b' },
                  { dir: c, branch: 'feature/c' },
                ]),
              },
            }),
            realGit: {
              bin: REAL_GIT,
              patterns: ['config --show-origin'],
              afterFirstConfig: {
                file: configFile,
                from: 'first = secret-one',
                to: 'second = secret-two',
              },
            },
            snapshotOnRemove: { from: out, to: snapshot },
          },
          argv,
          { stdoutFile: out }
        )
        // 兩個候選、只讀一次；改寫真的發生了（不是空轉）
        expect(
          result.calls.filter((line) => line.startsWith(`git -C ${tree} config --show-origin`))
        ).toHaveLength(1)
        expect(readFileSync(configFile, 'utf8')).toContain('second = secret-two')
        const line = (label) => `  ${label}  ${tree} · r34.first · 未審的 key · ${tree}/.git/config`
        if (mode === '預設') {
          expect([b, c].map((dir) => existsSync(path.join(dir, 'dep')))).toEqual([true, true])
          noRemove(result)
          expect(result.stdout).toContain('沒模擬的 git 設定（1 筆，不印值')
          expect(result.stdout.split('\n').filter((l) => l.startsWith('  未模擬  '))).toEqual([
            line('未模擬'),
          ])
        } else {
          expect([b, c].map(existsSync)).toEqual([false, false])
          const before = readFileSync(snapshot, 'utf8')
          expect(before).toContain('--accept-unverified-config：下面 1 筆')
          expect(before.split('\n').filter((l) => l.startsWith('  接受  '))).toEqual([line('接受')])
        }
        expect(result.stdout).not.toContain('r34.second')
        expect(result.stdout).not.toContain('secret')
      }
    )

    it('布林設定的別名與兩種空值都是 KNOWN（yes／on／1、只寫 key、寫了 = 沒值）→ 預設模式照常回收（R32）', () => {
      const { b, result } = configCase('boolalias', ({ tree }) => {
        realGit(['-C', tree, 'config', 'core.filemode', 'yes'])
        realGit(['-C', tree, 'config', 'core.symlinks', 'on'])
        realGit(['-C', tree, 'config', 'core.ignorecase', '1'])
        writeFileSync(
          path.join(tree, '.git', 'config'),
          '[user]\n\tuseConfigOnly\n[core]\n\tprecomposeunicode =\n',
          { flag: 'a' }
        )
        // 前提：git 把只寫 key 讀成 true、寫了 = 沒值讀成 false
        expect(realGit(['-C', tree, 'config', '--type=bool', 'user.useconfigonly'])).toBe('true')
        expect(realGit(['-C', tree, 'config', '--type=bool', 'core.precomposeunicode'])).toBe(
          'false'
        )
      })
      expect(result.stdout).not.toContain('沒模擬')
      expect(result.stdout).not.toContain('讀不到已登記的工作樹')
      expect(existsSync(b)).toBe(false)
    })

    // 名字絆線（R23–R30）：B 的目錄名稱以完整路徑元件出現在 T 任何一筆設定的 key 或值（原文，或拿掉 shell 引號後）
    // → 留著。只在旗標模式驗：預設模式下這些 UNKNOWN 本來就會留住 B，看不到絆線的 mutant（R29 c2）
    const SEPARATORS = ['=', ',', ';', ':', '(', ')', '|', '&', '<', '>', '`', "'", '"', ' ', '/']
    it.each([
      ...SEPARATORS.map((sep, index) => [
        `值裡只靠 ${sep} 跟前後隔開`,
        `tripsep${index}`,
        (bname) => ['branch.feature/t.description', `x${sep}${bname}${sep}y`],
      ]),
      [
        '值是大寫寫法（macOS 預設的檔案系統上是同一個目錄）',
        'tripupper',
        (bname) => ['branch.feature/t.description', `x/${bname.toUpperCase()}/y`],
      ],
      [
        '值裡的名字被單引號切開（拿掉引號才相連）',
        'tripquote',
        (bname) => [
          'branch.feature/t.description',
          `sh '${bname.slice(0, 3)}''${bname.slice(3)}'/run`,
        ],
      ],
      [
        '值裡的名字中間有反斜線跳脫',
        'tripescape',
        (bname) => [
          'branch.feature/t.description',
          `sh ${bname.slice(0, 3)}\\${bname.slice(3)}/run`,
        ],
      ],
      [
        '只出現在 key 的 subsection',
        'tripkey',
        (bname) => [`branch.${bname}.description`, 'nothing here'],
      ],
    ])('名字絆線：%s → 旗標模式也留著', (_label, name, entryOf) => {
      const { b, tree, result } = configCase(
        name,
        ({ tree, b }) => {
          const [key, value] = entryOf(path.basename(b))
          realGit(['-C', tree, 'config', key, value])
        },
        { argv: ACCEPT }
      )
      expect(existsSync(path.join(b, 'dep'))).toBe(true)
      noRemove(result)
      expect(result.stdout).toContain(keptReason(tree, 'name', 'branch.<…>.description'))
    })

    it.each([
      ['前面接著名字會用的字', 'tripokpre', (bname) => `x${bname}`],
      ['後面接 .bak', 'tripokbak', (bname) => `${bname}.bak`],
      ['後面接 _2', 'tripokund', (bname) => `${bname}_2`],
      ['後面接 -old', 'tripokdash', (bname) => `${bname}-old`],
    ])('名字絆線的對照組：%s（不是完整的路徑元件）→ 旗標模式照常回收', (_label, name, valueOf) => {
      const { b, tree, result } = configCase(
        name,
        ({ tree, b }) =>
          realGit([
            '-C',
            tree,
            'config',
            'branch.feature/t.description',
            `/x/${valueOf(path.basename(b))}/y`,
          ]),
        { argv: ACCEPT }
      )
      expect(result.stdout).not.toContain('提到這棵的目錄名稱')
      expect(result.stdout).toContain(`  接受  ${tree} · branch.<…>.description · 未審的 key`)
      expect(existsSync(b)).toBe(false)
    })

    // 旗標模式的接受清單（R27 D、R29 c3）：完整、刪之前就已經印出、印不出來就不刪。
    // 期望值從這裡寫進 T 的設定推出來，不從 gc 的輸出取
    const ACCEPT_KEYS = Array.from({ length: 8 }, (_, i) => `r29.k${i}`)
    const acceptListSetup = ({ tree }) => {
      for (const key of ACCEPT_KEYS) realGit(['-C', tree, 'config', key, '1'])
      realGit([
        '-C',
        tree,
        'config',
        'credential.https://r29.example.invalid.helper',
        'r29-secret-store',
      ])
    }
    const acceptExpected = (tree) => [
      ...ACCEPT_KEYS.map((key) => `  接受  ${tree} · ${key} · 未審的 key · ${tree}/.git/config`),
      `  接受  ${tree} · credential.<…>.helper · 指令 · ${tree}/.git/config`,
    ]
    const acceptLines = (text) => text.split('\n').filter((line) => line.startsWith('  接受  '))

    it('旗標模式：完整接受清單在第一個 remove／rm 之前就已經寫進 stdout（程序外快照）', () => {
      const out = path.join(sandbox, 'gc-stdout.txt')
      const snapshot = path.join(sandbox, 'stdout-at-first-remove.txt')
      const { b, tree, result } = configCase('acceptorder', acceptListSetup, {
        argv: ACCEPT,
        stdoutFile: out,
        scenarioOf: () => ({ snapshotOnRemove: { from: out, to: snapshot } }),
      })
      expect(existsSync(b)).toBe(false)
      expect(existsSync(snapshot)).toBe(true)
      expect(acceptLines(readFileSync(snapshot, 'utf8')).sort()).toEqual(
        acceptExpected(tree).sort()
      )
      expect(result.stdout).not.toContain('r29.example.invalid')
      expect(result.stdout).not.toContain('r29-secret')
    })

    it('旗標模式：接受清單寫不出去（stdout 檔撞到大小上限）→ 不刪、BLOCKED', () => {
      const {
        b,
        result: dry,
        scenario,
      } = configCase('acceptfail', acceptListSetup, {
        argv: ['--accept-unverified-config'],
      })
      expect(existsSync(b)).toBe(true)
      const header = '\n[sandbox-gc] --accept-unverified-config：'
      const at = dry.stdout.indexOf(header)
      const prefix = Buffer.from(dry.stdout.slice(0, at))
      const listBytes = Buffer.byteLength(
        dry.stdout.slice(at, dry.stdout.indexOf('\n[sandbox-gc]', at + 1))
      )
      const limitKib = Math.max(1, Math.ceil(prefix.length / 1024))
      // 前提：上限放得下清單之前的輸出，放不下清單（--apply 的清單標頭比 dry-run 少「（dry-run）」幾個 byte）
      expect(limitKib * 1024).toBeGreaterThanOrEqual(prefix.length)
      expect(limitKib * 1024).toBeLessThan(prefix.length + listBytes - 64)
      rmSync(path.join(sandbox, 'calls.log'), { force: true })
      const out = path.join(sandbox, 'gc-stdout.txt')
      const result = runScript({ ...scenario, unlimitShims: true }, ACCEPT, {
        stdoutFile: out,
        fileLimitKib: limitKib,
      })
      expect(result.status).toBe(3)
      expect(result.stderr).toContain('接受清單寫不出去')
      expect(existsSync(b)).toBe(true)
      expect(result.calls.join('\n')).toMatch(/^git .*config --show-origin/m) // 假指令照常在跑
      noRemove(result)
      // 失敗發生在清單：清單之前的輸出完整寫出，檔案停在上限
      expect(readFileSync(out).subarray(0, prefix.length).equals(prefix)).toBe(true)
      expect(statSync(out).size).toBe(limitKib * 1024)
    })

    // PATH gate（R27 E）：本次 gc 的 PATH 任何一項（空項＝cwd、相對項以 cwd 為準）經過 B → 留著。
    // T 沒有設定（假 git 不回 config），所以除了 PATH 沒有別的保留理由
    it.each([
      ['絕對路徑', 'pathabs', ({ dep }) => path.join(dep, 'bin')],
      ['相對 cwd 的路徑', 'pathrel', ({ b }) => path.join('wt', path.basename(b), 'dep', 'bin')],
      [
        'B 外的 symlink、指進 B',
        'pathlink',
        ({ dep }) => {
          const link = path.join(sandbox, 'path-link')
          symlinkSync(path.join(dep, 'bin'), link)
          return link
        },
      ],
    ])('本次 gc 的 PATH 有一項經過 B（%s）→ 兩種模式都留著', (_label, name, entryOf) => {
      for (const [mode, argv] of MODES) {
        let entry = ''
        const { b, result } = gitDepCase(
          `${name}${mode === '預設' ? 'd' : 'f'}`,
          (ctx) => {
            mkdirSync(path.join(ctx.dep, 'bin'))
            utimesSync(path.join(ctx.dep, 'bin'), old(), old()) // 只讓 PATH 決定 B 留不留
            rmSync(path.join(sandbox, 'path-link'), { force: true })
            entry = entryOf(ctx)
          },
          {},
          () => ({}),
          { argv, pathEntries: [() => entry] }
        )
        expect(existsSync(path.join(b, 'dep', 'bin'))).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain(`本次 gc 的 PATH 入口依賴這棵（`)
      }
    })

    it.skipIf(isRoot)('本次 gc 的 PATH 有一項讀不到（權限）→ B 寧可留著', () => {
      const locked = path.join(sandbox, 'locked')
      mkdirSync(path.join(locked, 'bin'), { recursive: true })
      chmodSync(locked, 0)
      try {
        const { b, result } = gitDepCase(
          'pathperm',
          () => {},
          {},
          () => ({}),
          {
            argv: ACCEPT,
            pathEntries: [() => path.join(locked, 'bin')],
          }
        )
        expect(existsSync(b)).toBe(true)
        noRemove(result)
        expect(result.stdout).toContain('本次 gc 的 PATH 入口依賴這棵（')
        expect(result.stdout).toContain('讀不到')
      } finally {
        chmodSync(locked, 0o755)
      }
    })

    it('本次 gc 的 PATH 有一項是繞圈的 symlink（ELOOP）→ 讀不到，B 寧可留著（跟 F3 同一套，R32）', () => {
      const loop = path.join(sandbox, 'pathloop')
      symlinkSync('pathloop', loop)
      const { b, result } = gitDepCase(
        'pathelooop',
        () => {},
        {},
        () => ({}),
        {
          argv: ACCEPT,
          // 放 PATH 最後面：Linux（glibc）的 execvp 碰到 ELOOP 的 PATH 項就停，不再往後找，假指令
          // `#!/usr/bin/env node` 會找不到 node（macOS 會繼續找）。gc 自己檢查 PATH 的每一項，位置不影響
          pathAppend: [() => path.join(loop, 'bin')],
        }
      )
      expect(existsSync(b)).toBe(true)
      noRemove(result)
      expect(result.stdout).toContain('本次 gc 的 PATH 入口依賴這棵（')
      expect(result.stdout).toContain('讀不到：ELOOP')
    })

    it('對照組：PATH 項都在 B 外（含一項不存在的路徑）→ B 照常回收', () => {
      const elsewhere = path.join(sandbox, 'elsewhere', 'bin')
      mkdirSync(elsewhere, { recursive: true })
      const { b, result } = gitDepCase(
        'pathfree',
        () => {},
        {},
        () => ({}),
        {
          pathEntries: [() => elsewhere, () => path.join(sandbox, 'no-such', 'bin')],
        }
      )
      expect(result.stdout).not.toContain('PATH 入口')
      expect(existsSync(b)).toBe(false)
    })

    // #29 R16：登記、列表、判斷、刪除全部走真 git（scenario.realGit 的 pattern 空字串＝每個 git 指令都交給真 git）。
    // origin 是本機的 bare repo；B 的 HEAD 就是 origin/main（被涵蓋），T 鎖住
    const realRegisteredTrees = (name) => {
      const origin = path.join(sandbox, `${name}-origin.git`)
      realGit(['init', '-q', '--bare', origin])
      const repo = path.join(sandbox, 'wt', `${name}-repo`)
      realGit(['init', '-q', '-b', 'main', repo])
      realGit([
        '-C',
        repo,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'A',
      ])
      realGit(['-C', repo, 'remote', 'add', 'origin', origin])
      realGit(['-C', repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main'])
      realGit(['-C', repo, 'fetch', '-q', 'origin'])
      const b = path.join(sandbox, 'wt', `${name}-b`)
      realGit(['-C', repo, 'worktree', 'add', '-q', '-b', 'feature/done', b, 'origin/main'])
      mkdirSync(path.join(b, 'dep'))
      const t = path.join(sandbox, 'wt', `${name}-t`)
      realGit(['-C', repo, 'worktree', 'add', '-q', '-b', 'feature/t', t, 'origin/main'])
      realGit(['-C', repo, 'worktree', 'lock', t])
      return { repo, b, t, bReal: realpathSync(b) }
    }
    /** `git worktree list -z` 從 Git 2.36 才有；CI runner 是 2.34.1，gc 在那裡一開頭就 BLOCKED（不刪任何東西） */
    const gitVersion = execFileSync(REAL_GIT, ['version'], { encoding: 'utf8' })
      .match(/(\d+)\.(\d+)/u)
      .slice(1)
      .map(Number)
    const GIT_HAS_WORKTREE_LIST_Z =
      gitVersion[0] > 2 || (gitVersion[0] === 2 && gitVersion[1] >= 36)
    /** 舊 git：gc BLOCKED（exit 3、說是哪條 git 指令失敗）、B 在、沒有 remove／rm——fail-closed 的見證 */
    const expectBlockedOnOldGit = (result, b) => {
      expect(result.status).toBe(3)
      expect(result.stderr).toContain('git worktree list --porcelain -z')
      expect(existsSync(b)).toBe(true)
      noRemove(result)
    }
    const realGitScenario = (b) => ({
      gh: {
        '--version': 'gh 2.0\n',
        'pr list': JSON.stringify([{ number: 700, state: 'MERGED' }]),
      },
      lsof: { '-d cwd': 'n/somewhere/else\n' },
      df: { '-k /': 'Filesystem 1024-blocks Used Available\n/dev/x 100 50 1048576\n' },
      du: { '-sk': `350000\t${b}\n` },
      git: {},
      realGit: { bin: REAL_GIT, patterns: [''] },
    })

    it.each(MODES)(
      '真 git 登記的三棵樹：T 的 core.worktree 指進 B（%s模式）→ B 留著，真 git 列表照舊（#29 R16）',
      (mode, argv) => {
        const { repo, b, t, bReal } = realRegisteredTrees(`e2ekeep${mode === '預設' ? 'd' : 'f'}`)
        realGit(['-C', t, 'config', 'extensions.worktreeConfig', 'true'])
        realGit(['-C', t, 'config', '--worktree', 'core.worktree', path.join(b, 'dep')])
        ageAll(b)
        const result = runScript(realGitScenario(b), argv, { cwd: repo })
        if (!GIT_HAS_WORKTREE_LIST_Z) {
          expectBlockedOnOldGit(result, b)
          return
        }
        expect(existsSync(b)).toBe(true)
        expect(realGit(['-C', repo, 'worktree', 'list', '--porcelain'])).toContain(
          `worktree ${bReal}\n`
        )
        expect(() => realGit(['-C', t, 'status', '--porcelain'])).not.toThrow()
        noRemove(result)
        expect(result.stdout).toContain('的 git 管理目錄')
      }
    )

    it('真 git 登記、只有 remote 設定（UNKNOWN）：預設模式留著；同一組加旗標 → 真 git worktree remove 回收，T 照常', () => {
      const { repo, b, t, bReal } = realRegisteredTrees('e2efree')
      ageAll(b)
      const kept = runScript(realGitScenario(b), APPLY, { cwd: repo })
      if (!GIT_HAS_WORKTREE_LIST_Z) {
        expectBlockedOnOldGit(kept, b)
        expectBlockedOnOldGit(runScript(realGitScenario(b), ACCEPT, { cwd: repo }), b)
        return
      }
      expect(existsSync(b)).toBe(true)
      noRemove(kept)
      expect(kept.stdout).toContain('筆 git 設定的用途這支沒模擬（URL／remote')
      rmSync(path.join(sandbox, 'calls.log'), { force: true })
      const result = runScript(realGitScenario(b), ACCEPT, { cwd: repo })
      expect(result.calls.join('\n')).toMatch(/^git worktree remove --force /m)
      expect(existsSync(b)).toBe(false)
      expect(realGit(['-C', repo, 'worktree', 'list', '--porcelain'])).not.toContain(
        `worktree ${bReal}\n`
      )
      expect(() => realGit(['-C', t, 'status', '--porcelain'])).not.toThrow()
      for (const tree of [realpathSync(repo), realpathSync(t)])
        expect(result.stdout).toContain(`  接受  ${tree} · remote.<…>.url · URL／remote`)
    })

    // #29 R14：replace ref 能把 origin/main 指的 commit 換成一個以 HEAD 為祖先的 commit，讓「HEAD 被 origin 涵蓋」變假。
    // gc 的 rev-parse／merge-base 交給真 git；候選 B 本身是真 repo：A ← HEAD ← C，origin 只到 A
    it.each([
      ['預設的 refs/replace/', {}],
      ['GIT_REPLACE_REF_BASE 指的地方', { GIT_REPLACE_REF_BASE: 'refs/r14replace/' }],
    ])('HEAD 只靠 replace ref（%s）看起來被 origin 涵蓋（真 git）→ 不回收', (_label, env) => {
      const b = worktreeDir(`replace-${Object.keys(env).length}`)
      realGit(['init', '-q', b])
      const commit = (message) => {
        realGit([
          '-C',
          b,
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@t',
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          message,
        ])
        return realGit(['-C', b, 'rev-parse', 'HEAD'])
      }
      const a = commit('A')
      const head = commit('B')
      const c = commit('C')
      for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/feature/done'])
        realGit(['-C', b, 'update-ref', ref, a])
      realGit(['-C', b, 'checkout', '-q', '--detach', head])
      realGit(['-C', b, 'update-ref', `${env.GIT_REPLACE_REF_BASE ?? 'refs/replace/'}${a}`, c])
      // 前提：真 git 不關 replace 時，HEAD 看起來被 origin/main 涵蓋
      expect(() =>
        realGit(['-C', b, 'merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'], env)
      ).not.toThrow()
      ageAll(b)
      const result = runScript(
        {
          ...scenarioFor({ dir: b }),
          realGit: { bin: REAL_GIT, patterns: ['rev-parse HEAD', 'merge-base'] },
        },
        ['--apply'],
        { env }
      )
      expect(existsSync(b)).toBe(true)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
      expect(result.stdout).toContain(`${head.slice(0, 8)} 沒有被任何 origin ref 涵蓋`)
    })

    it('alternates 鏈有循環（A→M→A）、都在 B 外 → 不會卡住，B 照常回收', () => {
      const { b, result } = gitDepCase('altloop', ({ tree }) => {
        const admin = gitDirOutside('altloop')
        mkdirSync(path.join(admin, 'objects', 'info'), { recursive: true })
        const middle = objectsWithAlternates('altloop-m', path.join(admin, 'objects'))
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'objects', 'info', 'alternates'), `${middle}\n`)
      })
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(existsSync(b)).toBe(false)
    })

    it.each([
      ['commondir 檔', (admin) => path.join(admin, 'commondir')],
      ['alternates 檔', (admin) => path.join(admin, 'objects', 'info', 'alternates')],
    ])('描述檔（%s）本身是 symlink 指進 B → B 留著', (_, fileOf) => {
      const { result, tree } = gitDepCase(`meta-${_.length}`, ({ tree, dep }) => {
        const admin = gitDirOutside(`meta-${_.length}`)
        mkdirSync(path.join(admin, 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        // 真的內容放在 B 裡，描述檔是指過去的 symlink；內容指回 B 外（commondir 指 admin 自己、alternates 指 B 外）
        const real = path.join(dep, 'meta-real')
        writeFileSync(
          real,
          fileOf(admin).endsWith('commondir') ? '.\n' : `${gitDirOutside(`meta-${_.length}-alt`)}\n`
        )
        utimesSync(real, old(), old()) // 只讓「依賴」決定 B 留不留，不讓剛寫的檔以「最近動過」留住 B
        symlinkSync(real, fileOf(admin))
      })
      expect(result.stdout).toContain(`已登記的工作樹 ${tree} 的 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it.skipIf(isRoot)('讀 alternates 遇到權限錯誤 → 讀不到，B 寧可留著', () => {
      let locked
      const { result, tree } = gitDepCase('altperm', ({ tree }) => {
        const admin = gitDirOutside('altperm')
        mkdirSync(path.join(admin, 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'objects', 'info', 'alternates'), '/somewhere\n')
        locked = path.join(admin, 'objects', 'info')
        chmodSync(locked, 0)
      })
      chmodSync(locked, 0o755)
      expect(result.stdout).toContain(`讀不到已登記的工作樹 ${tree} 的實際位置或 git 管理目錄`)
      expect(result.calls.join('\n')).not.toMatch(/^git worktree remove/m)
    })

    it('對照組：T 的 gitdir 已經不存在（那棵的 git 本來就壞了）→ 刪 B 碰不到它，B 照常回收', () => {
      const { b, result } = gitDepCase('gdgone', ({ tree }) =>
        writeFileSync(
          path.join(tree, '.git'),
          `gitdir: ${path.join(sandbox, 'wt', 'no-such-admin')}\n`
        )
      )
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(existsSync(b)).toBe(false)
    })

    it('對照組：T 的 gitdir、commondir、alternates 都在 B 外 → B 照常回收', () => {
      const { b, result } = gitDepCase('gitfree', ({ tree }) => {
        const admin = gitDirOutside('gitfree')
        const common = gitDirOutside('gitfree-common')
        mkdirSync(path.join(common, 'objects', 'info'), { recursive: true })
        writeFileSync(path.join(tree, '.git'), `gitdir: ${admin}\n`)
        writeFileSync(path.join(admin, 'commondir'), `${path.relative(admin, common)}\n`)
        writeFileSync(
          path.join(common, 'objects', 'info', 'alternates'),
          `${gitDirOutside('gitfree-alt')}\n`
        )
      })
      expect(result.stdout).not.toContain('git 管理目錄')
      expect(existsSync(b)).toBe(false)
    })

    it('對照組：T 的登記入口是 B 外的 symlink、實體也在 B 外 → B 照常回收', () => {
      const b = worktreeDir('entry-free-b')
      const real = worktreeDir('entry-free-real-t')
      const entry = path.join(sandbox, 'wt', 'entry-free-link')
      symlinkSync(real, entry)
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: entry, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).not.toContain('登記路徑經過這棵')
      expect(result.stdout).not.toContain('在這棵裡面（巢狀）')
      expect(existsSync(b)).toBe(false)
      expect(existsSync(real)).toBe(true)
      expect(lstatSync(entry).isSymbolicLink()).toBe(true)
    })

    it('登記在 B 裡面、但目錄已經不在的工作樹 → 刪 B 碰不到它，B 照常回收', () => {
      const b = worktreeDir('gone-inside-b')
      const ghost = path.join(b, 'pruned-t')
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: ghost, branch: 'feature/t' },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).not.toContain('在這棵裡面（巢狀）')
      expect(existsSync(b)).toBe(false)
    })

    it('對照組：T 在 B 旁邊、不在裡面 → B 照常回收', () => {
      const b = worktreeDir('side-b')
      const tree = worktreeDir('side-t')
      const result = runScript(
        scenarioFor({
          dir: b,
          overrides: {
            'worktree list': listing([
              { dir: tree, branch: 'feature/t', locked: true },
              { dir: b, branch: 'feature/b' },
            ]),
          },
        }),
        ['--apply']
      )
      expect(result.stdout).not.toContain('在這棵裡面（巢狀）')
      expect(existsSync(b)).toBe(false)
      expect(existsSync(tree)).toBe(true)
    })
  })
})
