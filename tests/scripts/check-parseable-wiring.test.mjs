// Gate 的接線測試——scanner 本體正確不代表它會被跑到。
//
// 為什麼分成獨立一支（Codex review R6 · 2026-07-30）：
// check-parseable.test.mjs 四條全部只測 `findUnparseable()`。把 git pathspec 改錯、
// 拔掉 CLI entry、移除 package 接線、或讓 CI 的觸發集合小於掃描集合——四條仍全綠。
// 「掃描器會不會誤判」與「掃描器會不會被跑到」是兩個獨立的失效面，各要各的 witness。

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import picomatch from 'picomatch'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

import { trackedJs, trackedNodeModules, trackedPython } from '../../scripts/check-parseable.mjs'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/check-parseable.mjs')

describe('check-parseable 的探索集合', () => {
  it('trackedNodeModules 回的是版控中的 .mjs/.cjs，且不是空的', async () => {
    const files = await trackedNodeModules()

    // 空集合＝pathspec 打錯或不在 repo 裡。它會讓 gate 掃 0 個檔還給綠燈。
    expect(files.length, 'git ls-files 回空＝探索壞掉，gate 會 vacuous pass').toBeGreaterThan(0)
    const wrongExt = files.filter((f) => !f.endsWith('.mjs') && !f.endsWith('.cjs'))
    expect(wrongExt, `pathspec 撈進了非 Node 模組：${wrongExt.slice(0, 5)}`).toEqual([])
  })

  it.each([
    ['trackedJs', trackedJs, (f) => f.endsWith('.js')],
    ['trackedPython', trackedPython, (f) => f.endsWith('.py')],
  ])('%s 回的是版控中對應副檔名的檔，且不是空的（#935）', async (_name, discover, isRightExt) => {
    const files = await discover()
    expect(files.length, '探索回空＝gate 對這一類 vacuous pass').toBeGreaterThan(0)
    const wrongExt = files.filter((f) => !isRightExt(f))
    expect(wrongExt, `pathspec 撈進了別的副檔名：${wrongExt.slice(0, 5)}`).toEqual([])
  })

  it('只回 tracked 檔——未進版控的 .mjs 不得讓 gate 變紅', async () => {
    // 本機暫存檔／別人的 worktree 產物不該影響共用 gate。
    const stray = path.join(REPO, `__stray-${process.pid}.mjs`)
    writeFileSync(stray, 'import { a } from (1)\n') // 故意寫成 parse 不過
    try {
      const files = await trackedNodeModules()
      expect(files.some((f) => f.endsWith(path.basename(stray)))).toBe(false)
    } finally {
      rmSync(stray, { force: true })
    }
  })
})

describe('check-parseable 的 CLI', () => {
  it('探索到 0 個檔時拒絕給綠燈', () => {
    // 掃 0 個檔跟「282 個全過」不能給同一種結果——後者是驗證，前者是壞掉。
    const dir = mkdtempSync(path.join(tmpdir(), 'parse-gate-empty-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir })
      writeFileSync(path.join(dir, 'readme.md'), '# no node modules here\n')
      execFileSync('git', ['add', '-A'], { cwd: dir })

      let exitCode = 0
      let stderr = ''
      try {
        execFileSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' })
      } catch (error) {
        exitCode = error.status
        stderr = String(error.stderr ?? '')
      }

      expect(exitCode, '零探索必須非零離開').not.toBe(0)
      expect(stderr).toMatch(/找不到任何 \.mjs\/\.cjs/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // 2026-08-24：這條在 CI 兩次假紅（#1012、#1015），都是 `Test timed out in 15000ms`。
  // 它 spawn 一個子行程去 parse 全 repo 三百多個檔，而 self-hosted runner 是序列的、
  // 同一台機器還跑著 live VM stack；整輪 vitest 實測 803 秒時，這一條要 19 秒。
  // 15 秒卡的是機器負載，不是被測行為——斷言本身（exit 0 且印出檔數）一個字沒動。
  // 誤報殺掉的 gate 比沒有 gate 更糟，所以放寬 timeout 而不是放寬斷言。
  it(
    '本 repo 全數 parse OK 時 exit 0 並印出掃了幾個檔',
    () => {
      // 沒有這條，一個「永遠 exit 1」的實作也能讓上面那條通過。
      const out = execFileSync(process.execPath, [SCRIPT], { cwd: REPO, encoding: 'utf8' })
      expect(out).toMatch(
        /個 \.mjs\/\.cjs、\d+ 個 \.js（其中 \d+ 個 classic script）、\d+ 個 \.py（Python [\d.]+）全部 parse OK/
      )
    },
    120_000,
  )
})

describe('check-parseable 的接線', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))

  it('package.json 有 check:parseable 且掛在 verify:local:static 上', () => {
    expect(pkg.scripts['check:parseable']).toBe('node scripts/check-parseable.mjs')
    expect(
      pkg.scripts['verify:local:static'],
      'gate 存在但沒接上 static 鏈＝本機與 CI 都不會跑到',
    ).toContain('check:parseable')
  })

  const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8')

  const doc = YAML.parse(ci)
  const filters = YAML.parse(
    String(doc.jobs['detect-paths'].steps.find((s) => s?.id === 'filter').with.filters)
  )
  const agentBridgeRunsGate = (doc.jobs['verify-agent-bridge']?.steps ?? []).some(
    (s) => String(s?.run ?? '').trim() === 'npm run check:parseable'
  )

  it('agent-bridge job 也跑 parse gate', () => {
    // 那個 job 只跑 eslint src/ api/、typecheck 與自己的 vitest，
    // 全都碰不到 agent-bridge-standalone/ 底下的 .mjs／.js。
    expect(
      agentBridgeRunsGate,
      'verify-agent-bridge 沒有 `run: npm run check:parseable` 的 step'
    ).toBe(true)
    expect(ci).toMatch(
      /Parse gate \(tracked \.mjs\/\.cjs\/\.js\/\.py\)\n\s*run: npm run check:parseable/
    )
  })

  it('CI 的觸發集合涵蓋掃描集合：每一個被掃的檔都有 filter 命中（#935）', async () => {
    // 掃什麼就要被什麼觸發。只改 eslint-rules/*.js 時若 dashboard=false，
    // static 整段跳過——那 gate 對那次改動等於不存在。
    // 逐檔用 picomatch 對 filter，而不是比字串：字串在不代表 glob 真的命中。
    // 被 agent-bridge filter 命中也算，前提是那個 job 真的跑 parse gate（上一條）。
    const dashboard = picomatch(filters.dashboard, { dot: true })
    const agentBridge = picomatch(filters['agent-bridge'], { dot: true })
    const scanned = [
      ...(await trackedNodeModules()),
      ...(await trackedJs()),
      ...(await trackedPython()),
    ]
    expect(scanned.length).toBeGreaterThan(0)

    const uncovered = scanned.filter(
      (f) => !dashboard(f) && !(agentBridgeRunsGate && agentBridge(f))
    )
    expect(
      uncovered,
      `這些被 parse gate 掃的檔，改了它們不會觸發任何跑 parse gate 的 job：\n  ${uncovered.slice(0, 20).join('\n  ')}`
    ).toEqual([])
  })
})

describe('run-guard', () => {
  it('路徑含空白或經 symlink 時 main() 仍然要跑', () => {
    // 兩層陷阱（Qwen review R7 · P2，加上實測補的第二層）：
    //   1. import.meta.url 會 percent-encode 空白／CJK，字串拼 `file://` 不會
    //   2. import.meta.url 已是 realpath（macOS 的 /tmp 實為 /private/tmp），
    //      process.argv[1] 保持使用者打的樣子
    // 任一層對不上，main() 不跑而 exit 0——gate 自己產生假綠。
    const dir = mkdtempSync(path.join(tmpdir(), 'parse gate 空白-'))
    try {
      const copied = path.join(dir, 'check-parseable.mjs')
      writeFileSync(copied, readFileSync(path.join(REPO, 'scripts/check-parseable.mjs'), 'utf8'))
      execFileSync('git', ['init', '-q'], { cwd: dir })
      writeFileSync(path.join(dir, 'readme.md'), '# no node modules\n')
      // 只 add readme：`git add -A` 會把複製過去的腳本自己也納入版控，
      // 於是 gate 掃到 1 個檔、parse OK、exit 0——測試就驗不到零探索那條路徑了。
      execFileSync('git', ['add', 'readme.md'], { cwd: dir })

      let exitCode = 0
      try {
        execFileSync(process.execPath, [copied], { cwd: dir, encoding: 'utf8' })
      } catch (error) {
        exitCode = error.status
      }
      // main() 真的跑到了，才會因為「零探索」而非零離開。
      expect(exitCode, 'run-guard 在含空白／symlink 的路徑下沒讓 main() 跑起來').not.toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
