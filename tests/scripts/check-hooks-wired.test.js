// @ts-check
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { collectProblems, orphanChecks, wiredScripts, undeclaredCheckScripts, RUNNER_MANIFEST} from '../../scripts/check-hooks-wired.mjs'

// 2026-08-25。turn contract 差一點就是「宣告了但沒接電」的教科書案例：
// PR #1025 帶進 verifier 與 Stop adapter，但沒有任何 hook 設定指向 claude-stop-guard.mjs，
// 也沒有東西會寫 contract——seam 每次都走 NO_ACTIVE_CONTRACT 放行。
// 見 docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md。

const EXEC = { mode: 0o100755 }
const NOEXEC = { mode: 0o100644 }

const tpl = (extra = {}) => ({
  hooks: {
    Stop: [{ hooks: [{ command: '${CLAUDE_PROJECT_DIR}/scripts/claude-stop-guard.mjs' }] }],
    UserPromptSubmit: [{ hooks: [{ command: '${CLAUDE_PROJECT_DIR}/scripts/turn-contract-autostart.mjs' }] }],
    ...extra,
  },
})

const allExec = () => EXEC

describe('wiredScripts', () => {
  it('只收 ${CLAUDE_PROJECT_DIR}/ 開頭的專案腳本，外部指令不管', () => {
    const t = tpl({ PreToolUse: [{ hooks: [{ command: '/usr/bin/env true' }, { command: 'echo hi' }] }] })
    expect(wiredScripts(t).map((w) => w.path).sort()).toEqual([
      'scripts/claude-stop-guard.mjs',
      'scripts/turn-contract-autostart.mjs',
    ])
  })
})

describe('collectProblems', () => {
  it('都掛好、都可執行 → 無問題', () => {
    expect(collectProblems(tpl(), allExec)).toEqual([])
  })

  it('掛了但檔案不存在 → 擋（hook 會靜默失敗）', () => {
    const p = collectProblems(tpl(), (f) => {
      if (f === 'scripts/claude-stop-guard.mjs') throw new Error('ENOENT')
      return EXEC
    })
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('靜默失敗')
  })

  it('存在但沒有執行權限 → 擋', () => {
    const p = collectProblems(tpl(), (f) => (f.endsWith('autostart.mjs') ? NOEXEC : EXEC))
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('chmod +x')
  })

  it('必掛的控制項不在 template → 擋，並明說「存在但沒接電」', () => {
    const t = tpl()
    delete t.hooks.Stop
    const p = collectProblems(t, allExec)
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('claude-stop-guard.mjs')
    expect(p[0]).toContain('沒接電')
  })

  it('掛在錯的 event 不算掛上', () => {
    const t = {
      hooks: {
        // guard 掛到 UserPromptSubmit：檔案存在、可執行，但守不到 Stop
        UserPromptSubmit: [
          { hooks: [{ command: '${CLAUDE_PROJECT_DIR}/scripts/claude-stop-guard.mjs' }, { command: '${CLAUDE_PROJECT_DIR}/scripts/turn-contract-autostart.mjs' }] },
        ],
      },
    }
    const p = collectProblems(t, allExec)
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('應該掛在 Stop')
  })
})

// 同一個 class 的另一半：`package.json` 定義了 `check:xxx`，卻不在 verify:local 的
// 可達 graph、也不在任何 workflow 的 run: 裡——寫了、有測試、永遠不跑。
describe('orphanChecks', () => {
  const SCRIPTS = {
    'verify:local': 'npm run verify:local:static && npm run verify:local:tests',
    'verify:local:static': 'npm run check:a && npm run check:b',
    'verify:local:tests': 'vitest run',
    'check:a': 'node a.mjs',
    'check:b': 'node b.mjs',
    'check:in-workflow': 'node c.mjs',
    'check:orphan': 'node d.mjs',
  }
  const WF = ['jobs:\n  x:\n    steps:\n      - run: npm run check:in-workflow\n']

  it('遞迴走 verify:local 的可達 graph', () => {
    expect(orphanChecks(SCRIPTS, WF)).toEqual(['check:orphan'])
  })

  it('只掛在 workflow 的不算孤兒 —— 只看 verify chain 會誤報，誤報會殺 gate', () => {
    expect(orphanChecks(SCRIPTS, WF)).not.toContain('check:in-workflow')
    // 拿掉那份 workflow，它就變孤兒
    expect(orphanChecks(SCRIPTS, [])).toEqual(expect.arrayContaining(['check:in-workflow', 'check:orphan']))
  })

  it('非 check: 前綴的 script 不管', () => {
    expect(orphanChecks({ ...SCRIPTS, 'audit:visual': 'node x.mjs' }, WF)).toEqual(['check:orphan'])
  })

  it('沒有 verify:local 時不當機（只回全部 check: 為孤兒）', () => {
    expect(orphanChecks({ 'check:x': 'node x.mjs' }, [])).toEqual(['check:x'])
  })
})

// 2026-08-25 Codex Round 3：orphan 判定原本用「字串包含」，五種洗白全部放行。
// 改成走 YAML AST，並排除只是印出來、被吞掉、永遠不跑的那些。
describe('workflowRunsCheck（Round 3 補的洗白）', () => {
  const SCRIPTS = {
    'verify:local': 'npm run verify:local:static',
    'verify:local:static': 'npm run check:a',
    'check:a': 'node a.mjs',
    'check:ghost': 'node scripts/ghost.mjs',
  }
  const orphaned = (wf) => orphanChecks(SCRIPTS, wf).includes('check:ghost')
  const job = (body) => [`jobs:\n  x:\n${body}`]

  it('註解掉的 run 不算數', () => {
    expect(orphaned(job('    steps:\n      # - run: npm run check:ghost\n      - run: echo hi\n'))).toBe(true)
  })

  it('prefix 撞名不算數（check:ghost-other ≠ check:ghost）', () => {
    expect(orphaned(job('    steps:\n      - run: npm run check:ghost-other\n'))).toBe(true)
  })

  it('echo / printf 只是把指令印出來，不是執行', () => {
    expect(orphaned(job('    steps:\n      - run: echo "npm run check:ghost"\n'))).toBe(true)
    expect(orphaned(job('    steps:\n      - run: printf "npm run check:ghost"\n'))).toBe(true)
  })

  it('|| true 把失敗吞掉，不算「會擋」', () => {
    expect(orphaned(job('    steps:\n      - run: npm run check:ghost || true\n'))).toBe(true)
  })

  it('job 或 step 的 if 恆假，永遠不會跑', () => {
    expect(orphaned(job('    if: false\n    steps:\n      - run: npm run check:ghost\n'))).toBe(true)
    expect(orphaned(job('    steps:\n      - if: false\n        run: npm run check:ghost\n'))).toBe(true)
  })

  it('continue-on-error: true 不算「會擋」', () => {
    expect(orphaned(job('    steps:\n      - continue-on-error: true\n        run: npm run check:ghost\n'))).toBe(true)
  })

  it('真的 npm run → 不是孤兒', () => {
    expect(orphaned(job('    steps:\n      - run: npm run check:ghost\n'))).toBe(false)
  })

  it('workflow 直接跑底層腳本也算數（ci-queue-slo.yml 就是這樣寫）', () => {
    expect(orphaned(job('    steps:\n      - run: node scripts/ghost.mjs --json\n'))).toBe(false)
  })

  it('多行 run：有 echo 也有真跑 → 不是孤兒', () => {
    expect(orphaned(job('    steps:\n      - run: |\n          echo "about to run"\n          npm run check:ghost\n'))).toBe(false)
  })

  it('parse 不了的 workflow 不採信（fail closed，寧可誤報也不假設有接上）', () => {
    expect(orphaned(['這不是 YAML: [[[['])).toBe(true)
  })
})

// ── 2026-08-25：檔案在、但沒有任何東西呼叫它 ──────────────────────────────
// `orphanChecks` 只看得到「`check:*` 還在 package.json、卻不在可達 graph」。
// 校準時發現：**同時**刪掉 script 定義與 `verify:local:static` 的引用，
// 整支 gate 回 exit 0 全綠——腳本檔留在 repo 變成沒人呼叫的孤兒。
// 一次改動能同時拆掉「控制項」與「發現控制項不見了的機制」，那個控制項等於沒有。
describe('RUNNER_MANIFEST（宣告模型，不是偵測）', () => {
  // 前兩版都在偵測「哪一行會執行這個檔」，兩次都被 Codex 打穿：
  //   R7: `haystack.includes(f)` —— 一行 `# TODO: scripts/x.mjs needs a runner` 就洗白
  //   R8: 加了 `VAR=path` 形狀之後，保留賦值、刪掉真正執行的 `node "$gate_source"`，仍 exit 0
  // 他列的追不完的形狀：`node --no-warnings x`、`/usr/bin/node /abs/x`、`bash -eu x`、
  // `GATE=…; node "$GATE"`、`spawnSync(process.execPath, [GATE])`。結論：不要再擴 regex。

  it('manifest 沒宣告的 check script 會被報出來', () => {
    expect(undeclaredCheckScripts(['scripts/check-nobody-declared.mjs'], new Map())).toEqual([
      'scripts/check-nobody-declared.mjs',
    ])
  })

  it('宣告過的就放行', () => {
    const m = new Map([['scripts/check-a.mjs', { kind: 'npm', runner: 'check:a', why: '理由' }]])
    expect(undeclaredCheckScripts(['scripts/check-a.mjs'], m)).toEqual([])
  })

  it('每一筆都要有 kind / runner / why，debt 還要有退出條件', () => {
    for (const [file, spec] of RUNNER_MANIFEST) {
      expect(['npm', 'workflow', 'test', 'debt'], `${file} 的 kind 非法`).toContain(spec.kind)
      expect(String(spec.why).trim().length, `${file} 沒寫 why`).toBeGreaterThan(10)
      if (spec.kind !== 'debt') {
        expect(String(spec.runner).trim().length, `${file} 沒寫 runner`).toBeGreaterThan(0)
      } else {
        expect(String(spec.why), `${file} 標成 debt 卻沒寫退出條件`).toMatch(/退出條件/u)
      }
    }
  })

  it('manifest 覆蓋版控裡每一支 scripts/check-*（新增 gate 忘了宣告 → 紅）', () => {
    const tracked = execSync('git ls-files -z scripts/', { maxBuffer: 1 << 28 })
      .toString()
      .split('\0')
      .filter((f) => /^scripts\/check-[a-z0-9-]+\.(mjs|js|sh)$/u.test(f))
    expect(undeclaredCheckScripts(tracked, RUNNER_MANIFEST)).toEqual([])
  })

  // 這條原本寫成 `toMatch(/不證明.*真的會執行/)`——把註解跟 stdout 都算數，
  // 於是 mutation「把成功訊息改成『保證全部接線完成』」仍然綠。
  // gate 對使用者說的話要驗使用者**看得到的那句**，不是 code 裡任何一處字串。
  // 2026-08-25 Codex R9：函式原本叫 `uncalledCheckScripts`、JSDoc 寫「沒有任何
  // npm script / workflow 呼叫它」——**那是 execution 的語氣，這支只驗宣告**。
  // 他實測把某個 npm runner 的內容改成 `node --version`：gate 仍 exit 0、25/25 全綠。
  // 宣告的 key 在、目標存在，但那個 runner 根本不跑這支 gate。
  // **名字寫成 caller 就是在暗示一個沒有做到的保證。**
  it('對外的名字與訊息不得用 execution 語氣（這支只驗 declaration inventory）', () => {
    const src = readFileSync('scripts/check-hooks-wired.mjs', 'utf8')
    const emitted = src
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/u.test(l))
      .join('\n')
    expect(emitted, '函式名回到 caller 語氣了').not.toMatch(/\buncalledCheckScripts\b/u)
    expect(emitted, '訊息不得說「沒有任何東西呼叫它」——那是這支驗不到的').not.toMatch(
      /沒有任何 npm script[^—\n]*呼叫它/u
    )
    // 反面：必須用宣告語氣，且成功訊息要說明界線
    expect(src).toMatch(/\bundeclaredCheckScripts\b/u)
    expect(emitted).toMatch(/RUNNER_MANIFEST 沒有它/u)
  })

  it('**成功訊息本身**要說清楚不證明什麼（不是只寫在註解裡）', () => {
    const out = execSync('node scripts/check-hooks-wired.mjs', { encoding: 'utf8' })
    expect(out, 'gate 印給人看的那句話不能比它實際保證的更強').toMatch(
      /不.{0,4}證明.{0,20}真的會執行/u
    )
    expect(out, '不得宣稱「全部接線完成」——那是這支 gate 驗不到的').not.toMatch(
      /保證.*接線完成|全部.*接線完成/u
    )
  })
})
