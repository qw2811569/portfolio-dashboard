// @ts-check
import { execFileSync, execSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatVerdict, parseArgs } from '../../scripts/turn-contract.mjs'
import {
  decide as decideAutostart,
  entryReason,
  rootGoalFrom,
} from '../../scripts/turn-contract-autostart.mjs'

// 2026-08-25。PR #1025 帶進了裁決模組與 Stop hook adapter，但**沒有東西會寫 contract**，
// 於是 guard 每次都走 NO_ACTIVE_CONTRACT 放行——seam 在跑而從未裁決過任何事。
// 這支測 producer 端：登記事實、拒絕不合法的宣稱、把裁決留給 verifier。

const CLI = path.resolve('scripts/turn-contract.mjs')
let root

// ── 2026-08-28 R16：token-level 的註解掃描器**整支刪掉** ──────────────────
//
// 上一輪為了「註解跟 code 同行」寫了一支逐字元掃描器（`stripComments`，約 90 行，
// 要自己處理字串／樣板／regex 字面值）。它存在的唯一理由是 gate 的偵測單位是
// 「行」——而那個前提在這一輪被推翻了：偵測改用 TypeScript AST，註解在 AST 裡
// 根本不存在，所以那支掃描器沒有任何呼叫端了。
//
// 為什麼是刪掉而不是留著當退路：複審實測「拿掉退路」的 mutant **零紅**，
// 也就是它已經是走不到的分支——那正是這一輪明令要處理的裝飾。
// parser 看不懂某個檔案時的正確行為不是偷偷換一個較弱的判準（那會讓 gate 在
// 沒人知道的情況下降級），是**直接紅**：見 `importsStoreSource`。

/**
 * ── 2026-08-28 R16：偵測單位從「行」換成「語句」 ──────────────────────────
 *
 * 上一輪把註解過濾從 line-level 換成 token-level（`stripComments`），但
 * **gate 本身還是 line-level**，而 import 是 statement-level。Prettier 折個行
 * 就整條穿過去，實測 `npm run test:turn-contract` 153 passed：
 *
 *     import {
 *       writeFile,
 *     } from 'node:fs/promises'          ← 真的加進 autostart 並真的呼叫
 *
 * 同樣的折行也穿過 `createRequire`、`require(\n 'node:fs'\n)`、
 * `await import(\n 'node:fs'\n)`、`import * as fs\n from 'node:fs'`。
 * 這是同一個 semantic class 第二次穿過修法——鐵律 16 說這時候要**換模型**，
 * 不是再列舉一種形狀（`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
 *
 * 換的模型：用 TypeScript 的 parser 把檔案解析成 AST，直接問「這個檔案取得了
 * 哪些模組、綁進哪些名字」。換行、縮排、行內註解、引號種類**在 AST 裡根本不存在**，
 * 所以整個「排版變化繞過 gate」的 class 是結構性關掉的，不是被列舉掉的。
 * ⚠️ 範圍只到這裡：**排版**這個 class 關掉了，不代表 gate 沒有漏報。四種已知
 * 漏報（`process.getBuiltinModule`／借 `node:child_process` 的殼／藏進 helper／
 * 算出來的 specifier）用可重跑的反例釘在檔尾「已知漏報」那一組（2026-08-28 R17）。
 * 同一支 parser 已經在 `tests/scripts/chips-lock-gates.test.mjs` 用了，不是新依賴。
 */
const scriptKindFor = (file) =>
  file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.ts')
      ? ts.ScriptKind.TS
      : file.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS

/**
 * 這個檔案取得了哪些模組。
 *
 * @param {string} src 原始碼
 * @param {string} [file] 檔名（只用來決定 ScriptKind）
 * @returns {{refs: {spec: string|null, kind: string, names: string[], pos: number}[], parseFailed: boolean}}
 *   `spec` 是模組字面值；**算出來的 specifier（變數、樣板）回 `null`**——
 *   「看不出來」不等於「沒有」，由各條 gate 自己決定要不要當成可疑。
 */
export const moduleRefs = (src, file = 'x.mjs') => {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, scriptKindFor(file))
  /** @type {{spec: string|null, kind: string, names: string[], pos: number}[]} */
  const refs = []
  const push = (spec, kind, names, node) =>
    refs.push({ spec, kind, names, pos: node.getStart ? node.getStart(sf) : node.pos })

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const spec = ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier.text : null
      const clause = node.importClause
      if (!clause) push(spec, 'bare', [], node)
      else {
        if (clause.name) push(spec, 'default', [clause.name.text], node)
        const nb = clause.namedBindings
        if (nb && ts.isNamespaceImport(nb)) push(spec, 'namespace', [nb.name.text], node)
        else if (nb && ts.isNamedImports(nb)) {
          push(
            spec,
            'named',
            nb.elements.map((e) => (e.propertyName ?? e.name).text),
            node
          )
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const spec = ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier.text : null
      push(spec, 'export-from', [], node)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const e = node.moduleReference.expression
      push(ts.isStringLiteralLike(e) ? e.text : null, 'require', [node.name.text], node)
    } else if (ts.isCallExpression(node)) {
      const arg = node.arguments[0]
      const spec = arg && ts.isStringLiteralLike(arg) ? arg.text : null
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) push(spec, 'dynamic', [], node)
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        push(spec, 'require', [], node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  // TS 的 parser 會盡量復原，所以語法壞掉時它**不會 throw、只會少看到東西**。
  // 那個方向是漏抓，正好是這道 gate 最不能有的失效方式，所以要問它有沒有抱怨。
  return { refs, parseFailed: (sf.parseDiagnostics?.length ?? 0) > 0 }
}

/**
 * `moduleRefs` 的 fail-closed 包裝：parser 一抱怨就丟錯。
 *
 * 為什麼是丟錯不是回一個較弱的答案：`ts.createSourceFile` 不會 throw，它會盡量
 * 復原，語法壞掉時**只是少看到節點**——那個方向是漏抓，正好是這些 gate 最不能
 * 有的失效方式。判準只有這一份，下面兩個呼叫端共用（R13：不得各抄一份判斷式）。
 */
export const refsOrThrow = (src, file = 'x.mjs') => {
  const { refs, parseFailed } = moduleRefs(src, file)
  if (parseFailed) {
    throw new Error(`${file} 解析不出來 —— gate 看不到它的 import，不得當成「沒有」`)
  }
  return refs
}

/** 這個檔案裡對某個具名函式的**呼叫**（不是註解、不是字串裡提到它）。 */
export const callsTo = (src, name, file = 'x.mjs') => {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, scriptKindFor(file))
  /** @type {{pos: number, end: number}[]} */
  const hits = []
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name
    ) {
      hits.push({ pos: node.getStart(sf), end: node.end })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return hits
}

/**
 * 模組 specifier 正規化：`fs` / `node:fs` 是同一個模組，`fs/promises` 同理。
 * 列舉寫法會漏掉沒被想到的那一種；正規化之後只剩一個判準
 * （`feedback_enumerate_vs_normalize_in_gates`）。
 */
const bareSpec = (spec) => (typeof spec === 'string' ? spec.replace(/^node:/u, '') : null)
const isFsModule = (spec) => ['fs', 'fs/promises'].includes(bareSpec(spec))

const run = (args, opts = {}) =>
  execFileSync('node', [CLI, ...args, '--session', 'test'], {
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root },
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  })

const runExpectFail = (args) => {
  try {
    run(args)
    throw new Error('預期要失敗，卻成功了')
  } catch (error) {
    return `${error.stdout ?? ''}${error.stderr ?? ''}`
  }
}

const contract = () => JSON.parse(readFileSync(path.join(root, 'test.json'), 'utf8'))

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'tc-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('parseArgs', () => {
  it('分開 positional 與 --flag，flag 後面接 --flag 視為布林', () => {
    expect(
      parseArgs(['W1', 'do a thing', '--state', 'ready', '--optional', '--owner', 'runner:x'])
    ).toEqual({
      positional: ['W1', 'do a thing'],
      flags: { state: 'ready', optional: true, owner: 'runner:x' },
    })
  })

  // ── 2026-08-28 R17：已知缺口，**釘住現況** ──────────────────────────
  //
  // 布林旗標的判準是「後面接的是不是另一個 `--flag`」，所以布林旗標放在
  // positional 前面就會把 positional 吃掉，而且不報錯。可重跑的反例：
  //
  //     turn-contract add --break-lock W1 'my title'
  //     → flags['break-lock'] = 'W1'、positional = ['my title']
  //     → 沒有鎖時 rc=0，寫出 {"id":"my title","title":"my title"}——W1 憑空消失
  //
  // 這一輪的處置是**把邀請人踩進來的那個旗標刪掉**（R16 的 `--break-lock` 掛在
  // 每個寫入指令上，逃生口改成只有 `unlock`），不是加一份「已知布林旗標」名單：
  // 名單漏一個就變成擋掉合法用法，而誤報會讓人把整支關掉
  // （`feedback_false_alarm_kills_gate`）。文法本身的歧義沒有修，釘在這裡。
  it('已知缺口：布林旗標放在 positional 前面會吃掉它，而且不報錯', () => {
    expect(parseArgs(['--break-lock', 'W1', 'my title'])).toEqual({
      positional: ['my title'],
      flags: { 'break-lock': 'W1' },
    })
  })
})

describe('producer CLI', () => {
  it('init 建出結構合法的 contract，預設 shadow', () => {
    run(['init', '--goal', '清 backlog'])
    expect(contract()).toMatchObject({
      mode: 'shadow',
      rootGoal: '清 backlog',
      items: [],
      terminal: null,
    })
  })

  it('沒有 contract 就操作 → 明講要先 init，不靜默建一份', () => {
    expect(runExpectFail(['add', 'W1', 'x'])).toContain('先跑 `init`')
  })

  it('terminal reason 是列舉：「CI 還在跑」被拒，並印出合法值', () => {
    run(['init', '--goal', 'g'])
    const out = runExpectFail(['terminal', 'CI 還在跑'])
    expect(out).toContain('不是合法的 terminal reason')
    expect(out).toContain('先報進度')
    expect(contract().terminal).toBeNull()
  })

  it('宣稱卡在使用者，卻沒說要他做什麼 / 回答什麼 → 拒寫', () => {
    run(['init', '--goal', 'g'])
    expect(runExpectFail(['terminal', 'awaiting_user_authorization'])).toContain('--action')
    expect(contract().terminal).toBeNull()
  })

  it('說清楚就寫得進去', () => {
    run(['init', '--goal', 'g'])
    run([
      'terminal',
      'awaiting_user_authorization',
      '--action',
      '回 Mac mini 貼 token',
      '--question',
      '放好了嗎',
    ])
    expect(contract().terminal).toEqual({
      reason: 'awaiting_user_authorization',
      exactAction: '回 Mac mini 貼 token',
      exactQuestion: '放好了嗎',
    })
  })

  it('沒有 receipt 也沒有 wake 的背景 lease → 拒寫（沒有回程票）', () => {
    run(['init', '--goal', 'g'])
    expect(runExpectFail(['lease', 'L1', 'ci'])).toContain('回程票')
    expect(contract().leases).toEqual([])
  })

  it('重複 id 不覆蓋既有 item', () => {
    run(['init', '--goal', 'g'])
    run(['add', 'W1', '第一次'])
    expect(runExpectFail(['add', 'W1', '第二次'])).toContain('已存在')
    expect(contract().items[0].title).toBe('第一次')
  })

  it('非法 item state 被拒', () => {
    run(['init', '--goal', 'g'])
    run(['add', 'W1', 'x'])
    expect(runExpectFail(['state', 'W1', '快好了'])).toContain('state 只能是')
  })

  it('check 是預覽不是授權：還有 ready item 時 exit 1 並點名', () => {
    run(['init', '--goal', 'g'])
    run(['add', 'W7', 'poll PR #1030'])
    run(['terminal', 'complete'])
    let out = ''
    try {
      run(['check'])
      throw new Error('預期 exit 1')
    } catch (error) {
      out = String(error.stdout ?? '')
      expect(error.status).toBe(1)
    }
    expect(out).toContain('W7')
    expect(out).toContain('READY_WORK_REMAINS')
  })

  it('全部 done 且無 lease → check 放行', () => {
    run(['init', '--goal', 'g'])
    run(['add', 'W1', 'x'])
    run(['state', 'W1', 'done'])
    run(['terminal', 'complete'])
    expect(run(['check'])).toContain('可以停')
  })

  it('clear 之後 Stop hook 會看到「沒有 contract」而放行', () => {
    run(['init', '--goal', 'g'])
    run(['clear'])
    const out = execFileSync('node', [path.resolve('scripts/claude-stop-guard.mjs')], {
      encoding: 'utf8',
      input: JSON.stringify({ session_id: 'test' }),
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root },
    })
    expect(out.trim()).toBe('')
  })
})

describe('formatVerdict', () => {
  it('不能停時逐條列出可做的事', () => {
    const text = formatVerdict({
      ok: false,
      codes: ['READY_WORK_REMAINS'],
      actionable: ['W1: 做這個'],
    })
    expect(text).toContain('READY_WORK_REMAINS')
    expect(text).toContain('W1: 做這個')
  })
})

describe('autostart（UserPromptSubmit hook）', () => {
  it('/loop 這類 continuation 指令會開帳，且一律 shadow', () => {
    const d = decideAutostart(
      { session_id: 's', prompt: '/loop' },
      { contractPath: '/x.json', fileExists: () => false }
    )
    expect(d.create).toBe(true)
    expect(d.contract.mode).toBe('shadow')
    expect(d.why).toBe('/loop')
  })

  it('普通問答不開帳 —— 這是避免誤報的第一道', () => {
    for (const prompt of ['幫我看一下這個 bug', '接下來要做什麼？', '', 'loop']) {
      const d = decideAutostart(
        { session_id: 's', prompt },
        { contractPath: '/x.json', fileExists: () => false }
      )
      expect(d).toMatchObject({ create: false, why: 'NOT_A_DETERMINISTIC_ENTRY' })
    }
  })

  it('已有 contract 就不覆蓋進行中的工作帳', () => {
    const d = decideAutostart(
      { session_id: 's', prompt: '/loop' },
      { contractPath: '/x.json', fileExists: () => true }
    )
    expect(d).toMatchObject({ create: false, why: 'ALREADY_ACTIVE' })
  })

  it('rootGoal 取 prompt 原文不改寫（改寫會把使用者的話變成我的話）', () => {
    expect(rootGoalFrom('  清完   backlog\n再回報 ')).toBe('清完 backlog 再回報')
    expect(rootGoalFrom('x'.repeat(500))).toHaveLength(400)
  })

  it('entryReason 認得指令後面帶參數的寫法', () => {
    expect(entryReason('/loop 每 20 分鐘')).toBe('/loop')
    expect(entryReason('/deploy now')).toBeNull()
  })

  // ── 2026-08-25 · Codex R4 P1-1c ────────────────────────────────────────
  // 修法前 ALREADY_ACTIVE 只看「檔案在不在」。contract 收掉之後檔案還留著，
  // 下一次 /loop 就不開新帳，Stop hook 讀到上一輪那份已結案的 contract、
  // 回 VERDICT_OK——新這一輪等於裸奔，而且會回報「通過」。
  const withDisk = (body) =>
    decideAutostart(
      { session_id: 's1', prompt: '/loop' },
      { contractPath: '/fake/c.json', fileExists: () => true, readFile: () => body }
    )
  const contractJson = (terminal) =>
    JSON.stringify({
      schema: 1,
      sessionId: 's1',
      turnId: 'old',
      rootGoal: '舊的',
      items: [],
      leases: [],
      deliverables: [],
      terminal,
    })

  // ── 2026-08-26 Codex R11：`terminal` 只是提案，不是裁決 ─────────────────
  // 我加 `isSettled` 是為了修「已結案的 contract 被當 active」，判準寫成
  // `terminal != null`。他實測舊 contract 同時有 `terminal:{reason:'complete'}`
  // 與一筆 `ready` 的 W1：
  //
  //     create=true · why=/loop · 新 contract 的 items 數: 0
  //
  // **那筆還沒做完的工作被直接覆蓋掉**——我修一個 bug，造出一個更糟的：
  // 未完成的被當已結案。判準改用 `evaluate()` 的裁決（它會看 items/leases/
  // deliverables 的實際狀態）。terminal 有提案但 verdict 不 ok ＝ 提案沒過。
  const settledCase = (items, terminal) =>
    decideAutostart(
      { session_id: 's1', prompt: '/loop' },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () =>
          JSON.stringify({
            schema: 1,
            sessionId: 's1',
            turnId: 'old',
            rootGoal: '舊目標',
            items,
            leases: [],
            deliverables: [],
            terminal,
            updatedAt: 'x',
          }),
      }
    )

  it('terminal 是 complete **但還有 ready item** → 不算結案，不得覆蓋', () => {
    const d = settledCase([{ id: 'W1', title: '還沒做完', state: 'ready' }], { reason: 'complete' })
    expect(d, '未完成的 contract 被當成已結案覆蓋掉了').toMatchObject({
      create: false,
      why: 'ALREADY_ACTIVE',
    })
  })

  it('terminal 是 complete 且 items 全部 done → 才算結案', () => {
    const d = settledCase([{ id: 'W1', title: 'x', state: 'done' }], { reason: 'complete' })
    expect(d.create).toBe(true)
  })

  it('有 running lease 時，terminal 提案一樣不算數', () => {
    const d = decideAutostart(
      { session_id: 's1', prompt: '/loop' },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () =>
          JSON.stringify({
            schema: 1,
            sessionId: 's1',
            turnId: 'old',
            rootGoal: 'g',
            items: [],
            leases: [{ id: 'L1', state: 'running' }],
            deliverables: [],
            terminal: { reason: 'complete' },
            updatedAt: 'x',
          }),
      }
    )
    expect(d).toMatchObject({ create: false, why: 'ALREADY_ACTIVE' })
  })

  it('已結案的 contract 不算 active —— 要開新帳，不是繼承上一輪的 VERDICT_OK', () => {
    const d = withDisk(contractJson({ reason: 'complete' }))
    expect(d.create).toBe(true)
    expect(d.why).toBe('/loop')
    expect(d.contract.rootGoal).not.toBe('舊的')
  })

  it('進行中的 contract 仍然不覆蓋', () => {
    expect(withDisk(contractJson(null))).toMatchObject({ create: false, why: 'ALREADY_ACTIVE' })
  })

  it('讀不出來時保守不覆蓋（蓋掉別人正在跑的工作帳比少開一份嚴重）', () => {
    expect(withDisk('{{{ 壞掉的 JSON')).toMatchObject({ create: false, why: 'ALREADY_ACTIVE' })
  })
})

// ── 2026-08-25 Codex R7 · P1：producer 與 Stop consumer 用不同 session key ──
//
// 上面每一條測試都硬塞 `--session test`，於是 session id 的**解析**從來沒被測過。
// producer 讀的是 `CLAUDE_SESSION_ID`（**這個環境變數不存在**），官方是
// `CLAUDE_CODE_SESSION_ID`，且明訂它與 hook payload 的 `session_id` 相同。
//
// 實測（修法前）：
//   CLAUDE_CODE_SESSION_ID=real-session-uuid  init  →  寫出 local.json
//   Stop guard 收到 session_id=real-session-uuid   →  NO_ACTIVE_CONTRACT · exit 0 · stdout 空
//
// producer 寫的檔 guard 永遠讀不到——整條鏈斷開，而這支 PR 的標題是「把 turn contract
// 接上電」。這幾條**不呼叫 decide()**，而是真的 spawn 兩個 process、用 stdin/stdout
// 當 witness：動態 claim（會不會跑、讀不讀得到）必須從被測程序**外**觀察
// （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
describe('producer → Stop guard 端到端（真 subprocess，不呼叫 decide）', () => {
  const GUARD = path.resolve('scripts/claude-stop-guard.mjs')
  const SESSION = 'real-session-uuid'

  /** 用**官方**環境變數跑 producer，不給 `--session`。 */
  const initWithEnvSession = (env) =>
    execFileSync('node', [CLI, 'init', '--goal', '端到端'], {
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

  /** 餵 hook payload 給 Stop guard，回傳它真的印出來的東西。 */
  const stopGuard = (payload, env = {}) => {
    const r = execFileSync('node', [GUARD], {
      encoding: 'utf8',
      input: JSON.stringify(payload),
      env: {
        ...process.env,
        CLAUDE_TURN_CONTRACT_ROOT: root,
        CLAUDE_STOP_GUARD_MODE: 'enforce',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return r.trim()
  }

  it('官方環境變數寫出的檔名，就是 Stop guard 會去找的那一個', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    expect(readdirSync(root)).toContain(`${SESSION}.json`)
    expect(readdirSync(root), 'fallback 到 local.json = 兩端對不上').not.toContain('local.json')
  })

  it('端到端：producer 開帳之後，Stop guard 真的 block（修法前 stdout 是空的）', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    const out = stopGuard({ session_id: SESSION, stop_hook_active: false })
    expect(out, 'stdout 空 = guard 走了 NO_ACTIVE_CONTRACT，等於沒接上').not.toBe('')
    expect(JSON.parse(out)).toMatchObject({ decision: 'block' })
    expect(JSON.parse(out).reason).toMatch(/TURN_CONTRACT_PENDING/u)
  })

  it('沒有任何 session 來源時才 fallback 到 local', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: '' })
    expect(readdirSync(root)).toContain('local.json')
  })

  // ── Codex R7：CLI 的 stalled 輸出分支沒有 witness ────────────────────
  // 實測：把 `if (decision.stalled)` 整段停掉，72/72 仍然全綠。
  // 既有測試全部只呼叫 `decide()`，它回傳的是**物件**；「會不會真的把
  // `{continue:false, stopReason}` 印到 stdout」從來沒有人看過。
  // 誠實故障如果沒印出來，對使用者就等於靜默放行。
  it('STOP_GUARD_STALLED 真的印出 stopReason（不是只在 decide 的回傳值裡）', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    // 第一次：block（並寫回 lastStateHash / interventionCount）
    const first = stopGuard({ session_id: SESSION, stop_hook_active: true })
    expect(JSON.parse(first)).toMatchObject({ decision: 'block' })
    // 第二次：狀態沒變 → 誠實故障，必須**印出來**
    const second = stopGuard({ session_id: SESSION, stop_hook_active: true })
    expect(second, 'stdout 空 = 放行了但什麼都沒說，使用者會以為完成').not.toBe('')
    expect(JSON.parse(second)).toMatchObject({ continue: false })
    expect(JSON.parse(second).stopReason).toMatch(/STOP_GUARD_STALLED/u)
  })

  it('contract 讀不出來時，第二次也要印出機械失敗而不是靜默放行', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    writeFileSync(path.join(root, `${SESSION}.json`), '{{{ 壞掉的 JSON')
    const first = stopGuard({ session_id: SESSION, stop_hook_active: false })
    expect(JSON.parse(first)).toMatchObject({ decision: 'block' })
    const second = stopGuard({ session_id: SESSION, stop_hook_active: true })
    expect(second, 'stdout 空 = 靜默放行').not.toBe('')
    expect(JSON.parse(second).stopReason).toMatch(/CONTRACT_UNREADABLE_GAVE_UP/u)
  })

  // ── 2026-08-25 Codex R8：shadow 契約與行為分家 ─────────────────────────
  // guard header、decision doc、HOOKS-INSTALL **三處**都寫「shadow 永遠放行，
  // 只把 verdict 寫進 log」。但 unreadable 分支在解析 mode **之前**就 return，
  // 於是預設環境餵一份壞掉的 contract 會得到：
  //     {"decision":"block","reason":"TURN_CONTRACT_PENDING [INVALID_RECEIPT] …"}
  // 三份文件講同一件事、都錯——**最容易被信任的那種假綠**。
  // 上一輪我加的是「文件字串 gate」，它驗不到行為。這幾條驗行為。
  it('shadow（預設）餵 corrupt contract → 放行，stdout 空', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    writeFileSync(path.join(root, `${SESSION}.json`), '{{{ 壞掉的 JSON')
    const out = execFileSync('node', [GUARD], {
      encoding: 'utf8',
      input: JSON.stringify({ session_id: SESSION }),
      // 不設 CLAUDE_STOP_GUARD_MODE = 預設 shadow
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, CLAUDE_STOP_GUARD_MODE: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    expect(out.trim(), 'shadow 竟然 block 了——三份文件都說它永遠放行').toBe('')
  })

  it('shadow 那筆 log 不算「已經擋過」—— enforce 第一次仍要擋', () => {
    initWithEnvSession({ CLAUDE_CODE_SESSION_ID: SESSION })
    writeFileSync(path.join(root, `${SESSION}.json`), '{{{ 壞掉的 JSON')
    // 先跑一次 shadow：放行，但仍會寫 log
    execFileSync('node', [GUARD], {
      encoding: 'utf8',
      input: JSON.stringify({ session_id: SESSION }),
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, CLAUDE_STOP_GUARD_MODE: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // enforce 第一次：使用者還沒被擋過任何一次，必須擋
    const first = stopGuard({ session_id: SESSION })
    expect(JSON.parse(first), 'shadow 的 log 讓 enforce 第一次就放行了').toMatchObject({
      decision: 'block',
    })
    // 第二次才逃生
    expect(JSON.parse(stopGuard({ session_id: SESSION })).stopReason).toMatch(
      /CONTRACT_UNREADABLE_GAVE_UP/u
    )
  })

  it('`--session` 仍然優先於環境變數（既有測試靠這個）', () => {
    execFileSync('node', [CLI, 'init', '--goal', 'x', '--session', 'explicit'], {
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, CLAUDE_CODE_SESSION_ID: SESSION },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    expect(readdirSync(root)).toContain('explicit.json')
  })
})

// ── 2026-08-25 Codex R7：corrupt contract 的**來源**沒被處理 ─────────────
// 我上一輪為「contract 讀不出來會把 session 卡死」加了逃生口——那是治症狀。
// 三處寫檔都是裸 `writeFileSync(file, json)`，而 `writeFileSync` 會**先 truncate
// 成 0 再寫**：中途被 kill／磁碟滿／hook timeout 砍掉，留下的就是半截 JSON。
describe('contract 寫入是原子的（corrupt 的來源）', () => {
  const STORE = path.resolve('scripts/lib/turn-contract-store.mjs')

  it('新內容完全寫進暫存檔之後，目標檔仍是舊的 —— 讀者不會看到半截', async () => {
    const { writeContractAtomic } = await import(STORE)
    const f = path.join(root, 'atomic.json')
    writeContractAtomic(f, '{"v":1}\n')

    // 在 rename 之前觀察：這是「原子」唯一可被反證的地方。
    // 直接 `writeFileSync` 會先把目標檔 truncate 成 0——那一刻讀者看到的是空檔。
    let seen
    writeContractAtomic(f, '{"v":2}\n', {
      beforeRename: (tmp) => {
        seen = {
          target: readFileSync(f, 'utf8'),
          tmpReady: readFileSync(tmp, 'utf8'),
        }
      },
    })
    expect(seen, 'beforeRename 沒被呼叫 = 沒有走 temp+rename 這條路').toBeTruthy()
    expect(seen.tmpReady, '暫存檔在 rename 前就該是完整的新內容').toBe('{"v":2}\n')
    expect(seen.target, '目標檔在 rename 前被動到了 = 不是原子的').toBe('{"v":1}\n')
    expect(readFileSync(f, 'utf8'), 'rename 之後才換成新內容').toBe('{"v":2}\n')
  })

  it('寫入失敗時不留半截暫存檔', async () => {
    const { writeContractAtomic } = await import(STORE)
    const f = path.join(root, 'fail.json')
    expect(() =>
      writeContractAtomic(f, 'x\n', {
        beforeRename: () => {
          throw new Error('boom')
        },
      })
    ).toThrow(/boom/u)
    expect(
      readdirSync(root).filter((n) => n.includes('.tmp.')),
      '暫存檔沒清掉'
    ).toEqual([])
    expect(existsSync(f), 'rename 沒發生，目標檔不該存在').toBe(false)
  })

  it('正常路徑不留暫存檔', async () => {
    const { writeContractAtomic } = await import(STORE)
    const f = path.join(root, 'clean.json')
    writeContractAtomic(f, 'x\n')
    writeContractAtomic(f, 'y\n')
    expect(readFileSync(f, 'utf8')).toBe('y\n')
    expect(readdirSync(root).filter((n) => n.includes('.tmp.'))).toEqual([])
  })

  // ── 2026-08-25 Codex R9：同一 class 第三次穿過 → 換結構性邊界 ─────────
  //
  // R8 我把「禁 `writeFileSync` 這個名字」擴成「禁 6 個 API 名字」。R9 他打出
  //     appendFileSync(file, json, { flag: 'w' })
  // **append API 加一個 flag 就是 truncating write**，37/37 全綠。
  //
  // 名字 → 6 個名字 → 還是名字。鐵律 16：同一 semantic class 連續穿過修法，
  // 要停下重審模型，不是再加一條窄 gate
  // （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
  //
  // 新模型反轉方向：不掃「用了什麼」，改限制「**能拿到什麼**」。
  // 三支 producer 的 `node:fs` import 只能是讀取類；寫入唯一出口是 store 模組
  // （`writeContractAtomic` / `appendLogLine`）。連 log 的 append 都搬進去了，
  // 因為 append 本身就能變成 truncate。
  //
  // 關鍵是**允許讀取名單**而不是禁止寫入名單：未知的新 fs API 預設被擋，
  // 不需要有人先想到它（`feedback_enumerate_vs_normalize_in_gates`）。
  const FS_READ_ONLY = new Set([
    'existsSync',
    'mkdirSync', // 建目錄不會寫入檔案內容
    'readFileSync',
    'readdirSync',
    'realpathSync',
    // 2026-08-26 Codex R10：`rmSync` 本來在這裡，理由是「動檔案系統但不寫檔案內容」。
    // 他指出那個理由**不足以排除它**——producer 可以在 atomic save 前 `rmSync(file)`，
    // 中間就有一刻檔案不存在，old-or-new 保證直接破掉；讀者那一刻看到的是
    // `NO_ACTIVE_CONTRACT`，比 corrupt 更糟（看起來像「沒有工作帳」而不是「壞了」）。
    // 刪除已收進 store 的 `removeContract()`。
    'statSync',
  ])
  /**
   * 從 module graph **自動發現** producer，不硬編。
   *
   * 2026-08-26 Codex R10：`PRODUCERS` 原本是寫死的三支，於是「新增第四支 producer
   * 直接 `writeFileSync`」完全不會被抓——邊界只守住了我當初想到的那幾個檔。
   *
   * 判準是「**碰 contract 路徑解析**」而不是「import 了 store」：後者只認得
   * 走正門的檔案，而繞過 store 直接寫的那種正是要抓的。任何 script 只要解析
   * 得出 contract 路徑，它就有能力寫那份 contract，就該受這道邊界管。
   */
  // 2026-08-26 Codex R11：原本排除 `/lib/`，於是「在 `/lib/` 放一支 re-export
  // wrapper、第四支 producer 透過它拿到 `contractPathFor`」不會被發現。
  // `/lib/` 不是安全區——它只是目錄名。唯一該排除的是 store 自己（寫入的正門）。
  const STORE_REL = 'scripts/lib/turn-contract-store.mjs'
  const PRODUCERS = execSync('git ls-files -z scripts/', { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter((f) => /\.(mjs|js)$/u.test(f) && f !== STORE_REL)
    .filter((f) => {
      try {
        return /contractPathFor|contractRoot|CLAUDE_TURN_CONTRACT_ROOT/u.test(
          readFileSync(f, 'utf8')
        )
      } catch {
        return false
      }
    })

  it('自動發現到的 producer 不是空的（發現條件壞掉 = 下面每一條都在測空氣）', () => {
    expect(PRODUCERS.length).toBeGreaterThanOrEqual(3)
    // 三支已知的必須在裡面——判準改壞時會少掉它們
    for (const known of [
      'scripts/turn-contract.mjs',
      'scripts/turn-contract-autostart.mjs',
      'scripts/claude-stop-guard.mjs',
    ]) {
      expect(PRODUCERS, `發現條件漏掉已知的 ${known}`).toContain(known)
    }
  })

  // 2026-08-26 Codex R10：上一版只認 **named import**（`import { x } from 'node:fs'`），
  // 於是這兩種完全看不到、45/45 全綠（我重現確認）：
  //     import * as fs from 'node:fs'   → fs.writeFileSync(...)
  //     import fs from 'node:fs'        → fs.promises.open(..., 'w')
  //
  // namespace 與 default import **把整個模組綁進來**，沒有 named binding 可以檢查——
  // 所以不是「補上那兩種形狀」，是**它們本身就不該出現**：拿到整個 fs 就等於
  // 拿到所有寫入能力，允許名單失去意義。
  //
  // 同理 `node:fs/promises`（`FileHandle.writeFile` 一樣寫得了檔）與 `node:module`
  // （`createRequire('fs')`）也一併禁掉。
  /** 讀一個 producer 的 module 取得點；parser 抱怨就直接紅（漏抓比誤報糟）。 */
  const refsFor = (f) => refsOrThrow(readFileSync(f, 'utf8'), f)

  it.each(PRODUCERS)('%s 的 node:fs import 只能是讀取類 named import', (f) => {
    const fsRefs = refsFor(f).filter((r) => isFsModule(r.spec))

    // 1) named 以外的形狀一律不准：namespace / default / bare / export-from /
    //    require / 動態 import 都是**把整個模組綁進來**，沒有 binding 可以檢查。
    //    列舉「哪幾種不准」會漏掉沒想到的那種，所以反過來寫成「只有 named 准」。
    const wholeModule = fsRefs.filter((r) => r.kind !== 'named')
    expect(
      wholeModule.map((r) => `${r.kind} ${r.spec}`),
      `${f} 用 named 以外的方式取得 fs：拿到整個模組就等於拿到所有寫入能力，允許名單失去意義。`
    ).toEqual([])

    // 2) `fs/promises` 也不准（FileHandle.writeFile 一樣寫得了檔）
    expect(
      fsRefs.filter((r) => bareSpec(r.spec) === 'fs/promises').map((r) => r.spec),
      `${f} import 了 fs/promises`
    ).toEqual([])

    // 3) named binding 每一個都要在讀取允許名單裡
    const bound = fsRefs.filter((r) => r.kind === 'named').flatMap((r) => r.names)
    const writeCapable = bound.filter((n) => !FS_READ_ONLY.has(n))
    expect(
      writeCapable,
      `${f} 從 node:fs 取得了寫入能力：${writeCapable.join(', ')}\n` +
        '寫入唯一出口是 scripts/lib/turn-contract-store.mjs 的 writeContractAtomic / appendLogLine。\n' +
        '（`appendFileSync(…, { flag: "w" })` 就是 truncating write——所以是允許名單不是禁止名單。）'
    ).toEqual([])
  })

  // 反空氣：上面那條是 `.toEqual([])`，一個 fs import 都掃不到時它也會綠。
  // 2026-08-28 R16：這條從「每個 producer 都必須有 node:fs import」放寬成
  // 「整組 producer 至少三支有」——前者會在第四支 producer 合法地不碰 fs 時
  // 變成誤報，而誤報會讓人把 gate 關掉（`feedback_false_alarm_kills_gate`）。
  it('至少三支 producer 真的從 node:fs 取得東西（不然上面每一條都在測空氣）', () => {
    const withFs = PRODUCERS.filter((f) => refsFor(f).some((r) => isFsModule(r.spec)))
    expect(withFs.length, `只有 ${withFs.length} 支 producer 碰 node:fs`).toBeGreaterThanOrEqual(3)
  })

  // Codex R11：我把刪除搬進 store 的 `removeContract()`，但**沒有禁止 producer 呼叫它**。
  // `save()` 在 atomic write 前 `removeContract(file)` → 中間一刻檔案不存在，
  // old-or-new 又破了。只有 `clear` 指令該刪除。
  //
  // 2026-08-28 R16：判準從「哪一行含 `removeContract(`」換成 AST 的 CallExpression。
  // 註解裡、字串裡、JSDoc 裡提到這個名字都不是呼叫，而換行寫成
  // `removeContract(\n  file,\n)` 的**確實是**呼叫——行不是這件事的單位。
  it.each(PRODUCERS.filter((f) => !f.endsWith('turn-contract.mjs')))(
    '%s 不得呼叫 removeContract（只有 clear 指令能刪）',
    (f) => {
      const src = readFileSync(f, 'utf8')
      const hits = callsTo(src, 'removeContract', f)
      expect(
        hits.map((h) => src.slice(h.pos, h.end).split('\n')[0]),
        `${f} 呼叫了 removeContract`
      ).toEqual([])
    }
  )

  it('turn-contract.mjs 只在 clear 指令裡呼叫 removeContract', () => {
    const f = 'scripts/turn-contract.mjs'
    const src = readFileSync(f, 'utf8')
    const hits = callsTo(src, 'removeContract', f)
    expect(hits.length, 'removeContract 呼叫點不只一個（或一個都沒有）').toBe(1)

    // 2026-08-28 R16：上一版用 `src.indexOf('  clear({')` + `slice` 取區塊。
    // `indexOf` 找不到會回 -1，而 `slice(-1, …)` 不會報錯——它會安靜地退化成
    // 別的東西。邊界改成從 AST 拿 `clear` 這個 method 的真實 range，
    // 而且**先斷言找得到**（`feedback_...` 的 slice(-1) 陷阱）。
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    /** @type {{pos: number, end: number}|null} */
    let clearRange = null
    const visit = (node) => {
      if (
        (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'clear'
      ) {
        clearRange = { pos: node.getStart(sf), end: node.end }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    expect(clearRange, `${f} 裡找不到 clear 指令——這條的邊界會變成空的`).not.toBeNull()
    const inClear = hits.filter((h) => h.pos >= clearRange.pos && h.end <= clearRange.end)
    expect(inClear.length, 'removeContract 被搬到 clear 以外的地方').toBe(1)
  })

  // 2026-08-28 R16：`terminal` 印出去的 verdict 必須只有**一個**來源。
  //
  // 複審的 mutant M12（terminal 改印記憶體舊快照）兩側都綠——因為這段程式裡
  // 根本沒有第二份快照可以印錯：`mutate()` 回傳的就是 mutate 收到的那個物件。
  // 那個性質是結構性的，不是被斷言釘住的，所以正確的守法不是編一條假的行為
  // 測試，而是**守住那個結構**：一旦有人在 terminal 裡加第二次讀檔
  // （`load(file)` / `readFileSync`），「印的跟寫的不是同一份」才變得可能。
  it('turn-contract.mjs 的 terminal 只有一個 contract 來源（不得出現第二次讀檔）', () => {
    const f = 'scripts/turn-contract.mjs'
    const src = readFileSync(f, 'utf8')
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)

    /** @type {any} */
    let terminalNode = null
    const find = (node) => {
      if (
        (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'terminal'
      ) {
        terminalNode = node
      }
      ts.forEachChild(node, find)
    }
    find(sf)
    expect(terminalNode, 'terminal 指令找不到了 —— 這條的邊界會變成空的').not.toBeNull()

    /** @type {string[]} */
    const reads = []
    /** @type {string[]} */
    const mutateBindings = []
    /** @type {any[]} */
    const evaluateArgs = []
    const scan = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text
        if (name === 'load' || name === 'readFileSync') reads.push(name)
        if (name === 'evaluate') evaluateArgs.push(node.arguments[0])
      }
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isCallExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        node.initializer.expression.text === 'mutate' &&
        ts.isIdentifier(node.name)
      ) {
        mutateBindings.push(node.name.text)
      }
      ts.forEachChild(node, scan)
    }
    scan(terminalNode)

    expect(reads, 'terminal 裡多了一次讀檔 → 印出去的 verdict 可能不是寫下去的那份').toEqual([])
    expect(mutateBindings.length, 'terminal 沒有把 mutate() 的回傳接起來').toBe(1)
    expect(evaluateArgs.length, 'terminal 沒有算 verdict —— 這條在測空氣').toBe(1)
    expect(
      ts.isIdentifier(evaluateArgs[0]) ? evaluateArgs[0].text : '(不是識別字)',
      'evaluate 拿到的不是 mutate() 回傳的那份'
    ).toBe(mutateBindings[0])
  })

  it.each(PRODUCERS)('%s 不得 import node:module（createRequire 可以拿到任何模組）', (f) => {
    const bad = refsFor(f).filter((r) => bareSpec(r.spec) === 'module')
    expect(
      bad.map((r) => `${r.kind} ${r.spec}`),
      `${f} import 了 node:module`
    ).toEqual([])
  })

  // 2026-08-28 R16：上一版只擋 `require('fs')` / `import('fs')` 這兩個**字面**，
  // 於是 `require(\n  'node:fs'\n)` 折個行就穿過去。而且算出來的 specifier
  // （`require(NAME)`）本來就看不出是什麼——列舉字面值的模型對它零鑑別力。
  //
  // 換成：producer 一律只准 static ESM import。動態取得模組**不管取的是什麼**
  // 都不准，「看不出來取什麼」自然也擋住了，不需要有人先想到那一種寫法。
  it.each(PRODUCERS)('%s 只能用 static import 取得模組（不得 require / 動態 import）', (f) => {
    const dynamic = refsFor(f).filter((r) => r.kind === 'require' || r.kind === 'dynamic')
    expect(
      dynamic.map((r) => `${r.kind}(${r.spec ?? '算出來的'})`),
      `${f} 用 require / 動態 import 繞過 static import`
    ).toEqual([])
  })

  // 允許名單的鑑別力，用 `node:fs` 的**實際 API 表**量，不是憑我想得到的幾個。
  // 我在派工 brief 裡請 Codex 「想一個我沒列進讀取名單、但其實會寫的 API」——
  // 與其等他想，先自己把整張表掃過。
  it('node:fs 所有會改動檔案系統的 API 都不在讀取允許名單裡', async () => {
    const fsMod = await import('node:fs')
    const mutating = Object.keys(fsMod)
      .filter((k) => typeof fsMod[k] === 'function')
      .filter((k) =>
        /^(write|append|copy|link|symlink|truncate|ftruncate|open|create|rename|unlink|rm|mk|chmod|chown|utimes|futimes)/iu.test(
          k
        )
      )
    expect(mutating.length, '抓不到任何 mutating API = 這條在測空氣').toBeGreaterThan(30)
    const leaked = mutating.filter((k) => FS_READ_ONLY.has(k))
    // 只剩 `mkdirSync`（建目錄，不寫檔案內容也不刪東西）。`rmSync` 已移除——
    // 見上面的說明：「不寫內容」不等於「不會破壞 old-or-new」。
    expect(leaked.sort(), '允許名單裡混進了會改動檔案的 API').toEqual(['mkdirSync'])
  })

  it('允許名單裡不得混進寫入 API —— 這條守 gate 自己', () => {
    for (const n of [
      'writeFileSync',
      'appendFileSync',
      'openSync',
      'createWriteStream',
      'writeSync',
    ]) {
      expect(FS_READ_ONLY.has(n), `${n} 不該在讀取允許名單裡`).toBe(false)
    }
  })

  // ── 2026-08-25 Codex R8：`beforeRename` 沒有證明 kill 的 failure domain ──
  // 他 CONCEDE 那個 hook 不算 API 汙染，但指出它「只模擬同 process throw」——
  // commit message 講的是「被 kill／磁碟滿／hook timeout 砍掉」，那是另一個
  // failure domain。動態 claim 要從被測程序**外**觀察
  // （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
  // ── 2026-08-25 Codex R9：`finally` 只是 fast path，不是 reaper ──────────
  // SIGKILL 那條 witness 證明了目標檔完整，但**暫存檔永遠留著**——被砍掉的
  // process 的 `finally` 根本跑不到。我當時在註解裡寫「可接受」，他指出那不符合
  // 「清理要在它要清理的那個失敗模式裡也跑得到」（incident-fix-needs-end-to-end-witness）。
  // 改成 next-run reaper：下一次寫入時清。
  // **「那一定跑得到」是錯的**（2026-08-28 複審）：只要還有下一次寫入才成立——
  // 從此再也沒有人寫這份 contract 的話，暫存檔就留在那裡。
  // production 那份說明（scripts/lib/turn-contract-store.mjs:116-118）已經縮過，
  // 這份 copy 當時漏了；同一句話兩份 copy 只縮一份，等於沒縮。
  describe('孤兒暫存檔的 next-run reaper', () => {
    it('清掉死掉的 writer 留下的暫存檔', async () => {
      const { writeContractAtomic } = await import(STORE)
      const f = path.join(root, 'reap.json')
      // 造一個「已死 PID」的孤兒：用一個確定不存在的 PID
      let deadPid = 999999
      while (true) {
        try {
          process.kill(deadPid, 0)
          deadPid -= 1 // 這個還活著，換一個
        } catch (e) {
          if (e.code === 'ESRCH') break
          deadPid -= 1
        }
      }
      const orphan = `${f}.tmp.${deadPid}`
      writeFileSync(orphan, '半截')
      writeContractAtomic(f, 'x\n')
      expect(existsSync(orphan), '死 writer 的孤兒沒被清掉').toBe(false)
    })

    it('**不**清還活著的 writer 的暫存檔（刪掉 live writer 就是自己造 corrupt）', async () => {
      const { writeContractAtomic } = await import(STORE)
      const f = path.join(root, 'live.json')
      // 用自己的 parent（一定活著且是我的）當 PID → process.kill(pid, 0) 不丟錯
      const inUse = `${f}.tmp.${process.ppid}`
      writeFileSync(inUse, '別人正在寫')
      writeContractAtomic(f, 'x\n')
      expect(existsSync(inUse), '把別的 process 正在寫的暫存檔刪了').toBe(true)
      expect(readFileSync(inUse, 'utf8')).toBe('別人正在寫')
    })

    it('PID 存在但不是我的（EPERM）→ 保守不刪', async () => {
      // 實測 `process.kill(1, 0)` 回 EPERM：PID 1 存在、但不屬於這個使用者。
      // 那是 PID 重用時會遇到的情況——多留一個孤兒遠比刪掉 live writer 好。
      const { writeContractAtomic } = await import(STORE)
      const f = path.join(root, 'eperm.json')
      const notMine = `${f}.tmp.1`
      writeFileSync(notMine, '不是我的')
      writeContractAtomic(f, 'x\n')
      expect(existsSync(notMine), 'EPERM 被當成「已死」刪掉了').toBe(true)
    })

    // 2026-08-26 Codex R10：PID parsing 原本用 `Number()`，太寬鬆。
    // 他實測 `c.json.tmp.+999999` 被當成合法 PID，在該 PID 不存在時**刪掉別人的檔案**。
    // 同類還有 `0x1F`→31、`1e3`→1000、前導空白。
    // 我們自己寫的檔名一定是純十進位無前綴，長得不一樣就不是我們的檔。
    it.each([['+999999'], ['0x1F'], ['1e3'], [' 999999'], ['007'], ['']])(
      '`.tmp.%s` 不是我們寫的檔名 → 不碰',
      async (suffix) => {
        const { writeContractAtomic } = await import(STORE)
        const f = path.join(root, `pid-${suffix || 'empty'}.json`.replace(/[^\w.-]/gu, '_'))
        const notOurs = `${f}.tmp.${suffix}`
        writeFileSync(notOurs, '別人的檔')
        writeContractAtomic(f, 'x\n')
        expect(existsSync(notOurs), `刪了不是我們的檔：${notOurs}`).toBe(true)
      }
    )

    // Codex R10：SIGKILL 那條只驗舊 target 完整，還明說 orphan 可以留著——
    // 它**沒有真的跑**「SIGKILL → 下一次 write → 前一個 child 的 orphan 被清掉」。
    // 補上端到端的那一段。
    it('端到端：SIGKILL 留下的 orphan，在下一次 write 時被清掉', async () => {
      const { writeContractAtomic } = await import(STORE)
      const dir = mkdtempSync(path.join(tmpdir(), 'reap-e2e-'))
      const f = path.join(dir, 'c.json')
      const sig = path.join(dir, 'ready')
      writeFileSync(f, '{"v":1}\n')

      const child = spawn(
        'node',
        [path.resolve('tests/fixtures/atomic-write-kill-probe.mjs'), f, sig, '{"v":2}\n'],
        { stdio: 'ignore' }
      )
      const exited = new Promise((r) => child.on('exit', r))
      try {
        const t0 = Date.now()
        while (!existsSync(sig) && Date.now() - t0 < 10000) {
          /* poll —— child 也在 spin，用 sleep 只是拖長測試 */
        }
        expect(existsSync(sig), 'child 沒走到 rename 前的觀察點').toBe(true)
      } finally {
        child.kill('SIGKILL')
      }
      // **必須 await 'exit'**：parent 沒 wait 的話 child 留在 zombie，
      // `process.kill(pid, 0)` 仍然成功、reaper 本來就不該清它。
      // 而 busy-wait 會擋住 event loop 讓 exit handler 永遠跑不到——
      // 第一版與第二版都卡在這裡（10s、15s timeout）。
      await exited
      expect(() => process.kill(child.pid, 0), `child (pid ${child.pid}) 還沒進入 ESRCH`).toThrow()

      const orphans = () => readdirSync(dir).filter((n) => n.startsWith('c.json.tmp.'))
      expect(orphans().length, 'SIGKILL 沒留下 orphan = 這條在測空氣').toBeGreaterThan(0)

      writeContractAtomic(f, '{"v":3}\n')
      expect(orphans(), 'orphan 沒被下一次 write 清掉').toEqual([])
      expect(readFileSync(f, 'utf8')).toBe('{"v":3}\n')
    }, 40000)

    it('看不懂的暫存檔名不碰（不是 `.tmp.<pid>` 就別自作主張）', async () => {
      const { writeContractAtomic } = await import(STORE)
      const f = path.join(root, 'weird.json')
      const weird = `${f}.tmp.not-a-pid`
      writeFileSync(weird, 'x')
      // 這條的保護實際來自下面的 `ESRCH` 判斷：`process.kill(NaN, 0)` 丟的是
      // `ERR_INVALID_ARG_TYPE`，不是 ESRCH，所以不會刪。
      // `Number.isInteger` 那行是第二道、不承重（mutation 驗過拿掉仍全綠），
      // 這裡不宣稱它有牙——只驗**結果**是不刪。
      writeContractAtomic(f, 'y\n')
      expect(existsSync(weird)).toBe(true)
    })
  })

  it('child 在 rename 前被 SIGKILL → 目標檔仍是完整的舊內容', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-kill-'))
    const f = path.join(dir, 'c.json')
    const sig = path.join(dir, 'ready')
    writeFileSync(f, '{"v":1}\n')

    const child = spawn(
      'node',
      [path.resolve('tests/fixtures/atomic-write-kill-probe.mjs'), f, sig, '{"v":2}\n'],
      { stdio: 'ignore' }
    )
    try {
      // busy-wait 等訊號檔：child 也在 spin，用 sleep 會拖長測試
      const t0 = Date.now()
      while (!existsSync(sig) && Date.now() - t0 < 10000) {
        /* poll */
      }
      expect(existsSync(sig), 'child 沒走到 rename 前的觀察點，這條沒測到東西').toBe(true)
    } finally {
      child.kill('SIGKILL')
    }

    expect(
      readFileSync(f, 'utf8'),
      '目標檔在 rename 前就被改了 = 不是原子的（non-atomic writer 會在這裡看到空檔或半截）'
    ).toBe('{"v":1}\n')
    // 暫存檔殘留是 SIGKILL 的必然（`finally` 跑不到）——那是可接受的：
    // 它不是任何讀者會去讀的路徑，而下一次寫入會用新的 pid 命名。
  }, 30000)
})

// ── 寫入能力的持有者是一份 manifest，不是一個目錄前綴 ────────────────────
//
// 2026-08-27 Codex R13：上面的 `PRODUCERS` 只掃 `git ls-files scripts/`，
// 所以 `tests/` 底下整棵是豁免的。這不是理論問題——
// `tests/fixtures/atomic-write-kill-probe.mjs` 已經在 import
// `writeContractAtomic` 而且真的寫檔。
//
// 於是「把能力包一層就出去」這條路重新打開：`scripts/` 底下的 producer
// 只要 import 一支住在 `tests/` 的 helper，helper 拿著 store 的寫入出口，
// 目錄前綴的邊界完全看不到。
//
// 改成 **manifest + 集合相等**：誰有資格 import store 是明文列舉的，
// 而候選集是整個 repo 的 tracked JS，不是某個目錄。新增一個持有者
// （不管它住哪）都會讓集合對不起來而變紅——**未知形狀預設是擋，不是放行**。
describe('store 的寫入能力持有者 · 明文 manifest', () => {
  // 每一筆都要寫「為什麼它有資格」。加一筆進來就是一次 code review。
  const AUTHORIZED_STORE_IMPORTERS = Object.freeze({
    'scripts/claude-stop-guard.mjs': 'Stop hook 的裁決者，要讀 contract 並記錄介入',
    'scripts/turn-contract-autostart.mjs': '唯一有資格開新 contract 的入口',
    'scripts/turn-contract.mjs': 'CLI，人手動操作 contract 的入口',
    'tests/fixtures/atomic-write-kill-probe.mjs':
      'SIGKILL 探針：必須在真程序裡呼叫 writeContractAtomic 才驗得到 rename 的原子性',
    'tests/fixtures/contract-lock-holder.mjs':
      '持鎖探針：鎖檔內容要從**別的 process** 觀察，不然斷言打到的是測試自己寫的值',
    'tests/scripts/turn-contract-lock-rescue.test.mjs':
      '鎖的逃生口測試：要直接打 withContractLock 才驗得到重入／建目錄／token 歸屬',
  })
  // 這支測試檔自己只用字串常數提到 store 的路徑（`STORE_REL`），沒有 import 它，
  // 所以不在集合裡——列進 manifest 反而會讓集合永遠對不起來。

  /** 整個 repo 的 tracked JS，不限目錄——候選集要大於邊界，邊界才有意義。 */
  // 2026-08-27 Codex R14：副檔名原本只有 `mjs|js|cjs`，所以 `.jsx` 的 static
  // importer 直接隱形（repo 有 324 個 `.jsx`）。TS/JSX worker 是正常演進，不是規避。
  const SCANNED_EXTENSIONS = /\.(mjs|js|cjs|jsx|ts|tsx)$/u

  const allTrackedJs = () =>
    execSync('git ls-files -z', { maxBuffer: 1 << 28 })
      .toString()
      .split('\0')
      .filter((f) => SCANNED_EXTENSIONS.test(f))

  /**
   * 這個檔案有沒有碰到 contract store。
   *
   * **這是偵測，不是能力封閉。**
   *
   * ⚠️ 2026-08-28 R17：上一版這裡把已知漏報 pointer 到
   * `docs/decisions/2026-08-27-detection-gate-threat-model.md` 的 D3／D4——
   * **那個檔在 main 與本 branch 都不存在**（它活在另一支 in-flight branch）。
   * 指向讀不到的東西的誠實邊界不是誠實邊界，所以反例改成寫在這裡、並由下面
   * 「已知漏報」那一組**釘住現況**：有人真的關掉其中一個，那條會紅，他就會被
   * 迫先來讀這一段。
   *
   * 涵蓋的形狀：static import／export-from／`await import(...)`／
   * `require(...)`，以及只寫檔名不寫路徑的變體。
   *
   * 涵蓋不到（可重跑的反例在下面那組測試裡）：算出來的 specifier、
   * `process.getBuiltinModule`、借 `node:child_process` 的殼、
   * 以及把 fs 藏進一支自己不提 contract 路徑的 helper。
   */
  /** specifier 指向 store 嗎（只看字面值；算出來的路徑見上面的 threat model）。 */
  const isStoreSpec = (spec) =>
    typeof spec === 'string' && /turn-contract-store(\.mjs)?$/u.test(spec)

  /**
   * 對**原始碼**判斷。測試打的是這一支，不是另抄一份判斷式（R13 的教訓）。
   *
   * `ts.createSourceFile` 不會 throw，它會**盡量復原**——語法壞掉時它只是少看到
   * 幾個節點，而那個失效方向是漏抓，正好是這道 gate 最不能有的。所以 parser
   * 一抱怨就**丟錯讓這條紅**，不是換一個較弱的判準偷偷過去
   * （`feedback_allowlist_vs_manifest_declaration`：驗不到就要往擋走）。
   */
  const importsStoreSource = (src, file = 'x.mjs') =>
    refsOrThrow(src, file).some((r) => isStoreSpec(r.spec))

  const importsStore = (file) => {
    let src = ''
    try {
      src = readFileSync(file, 'utf8')
    } catch {
      return false
    }
    // 便宜的前置篩：連 `turn-contract-store` 這串字都沒有，就不可能是**字面**
    // importer（算出來的 specifier 本來就在 threat model 外）。1000 多個 tracked
    // 檔案不必每個都跑 parser。
    if (!src.includes('turn-contract-store')) return false
    return importsStoreSource(src, file)
  }

  it('實際持有者集合 === manifest（多一個少一個都紅）', () => {
    const actual = allTrackedJs().filter(importsStore).sort()
    const declared = Object.keys(AUTHORIZED_STORE_IMPORTERS).sort()
    expect(actual).toEqual(declared)
  })

  it('候選集真的涵蓋 .jsx（Codex R14：原本只掃 mjs|js|cjs，324 個 .jsx 全隱形）', () => {
    const all = allTrackedJs()
    expect(
      all.filter((f) => f.endsWith('.jsx')).length,
      'repo 有 .jsx 檔，但候選集看不到它們'
    ).toBeGreaterThan(0)
  })

  it('候選集真的涵蓋 tests/（不是只掃 scripts/）', () => {
    const all = allTrackedJs()
    // 沒有這條，上面那個集合相等可能是在一個看不到 tests/ 的宇宙裡成立的
    expect(all.some((f) => f.startsWith('tests/'))).toBe(true)
    expect(all.some((f) => f.startsWith('scripts/'))).toBe(true)
    expect(all.length).toBeGreaterThan(100)
  })

  it('manifest 每一筆都有理由，而且指向真的存在的檔案', () => {
    for (const [file, why] of Object.entries(AUTHORIZED_STORE_IMPORTERS)) {
      expect(why.length, `${file} 的理由太短，寫不出理由就不該有資格`).toBeGreaterThan(8)
      expect(existsSync(file), `manifest 列了不存在的檔案：${file}`).toBe(true)
    }
  })

  // ── 2026-08-28 R16：偵測單位是**語句**，不是行 ────────────────────────
  //
  // R15 把註解過濾從 line-level 換成 token-level，但 gate 本身還是 line-level，
  // 而 import 是 statement-level。複審實測：把下面這段真的加進 autostart 並
  // 真的呼叫 `writeFile`，`npm run test:turn-contract` 仍然 153 passed。
  //
  //     import {
  //       writeFile,
  //     } from 'node:fs/promises'
  //
  // 同一個 class 第二次穿過修法 → 換模型（鐵律 16）。下面兩側都要有 witness：
  // 折行／註解夾雜的**真 import** 要抓到，只出現在註解裡的**假 import** 不准抓。
  describe('import 偵測是語句級的：換行、行內註解、引號種類都不影響', () => {
    // ⚠️ 路徑要**組出來**，不能在這個檔案裡寫成完整字面值：寫成字面值的話
    // 上面「實際持有者集合 === manifest」會把這個測試檔自己算成第五個 importer
    // （它偵測的就是這個形狀）。同一個理由，`STORE_REL` 也只是裸字串。
    const STORE_SPEC = ['./lib/turn-contract', 'store.mjs'].join('-')
    const IMPORT_LINE = `import { writeContractAtomic } from '${STORE_SPEC}'`

    it('同一行前面有 block 註解的 import 仍然算數（R15 的假放行）', () => {
      expect(
        importsStoreSource(`/* normal banner */ ${IMPORT_LINE}\n`),
        '行首的 /* 把整行吃掉了——這正是 R15 重現的假放行'
      ).toBe(true)
    })

    it('行尾接 block 註解、行尾接行註解，一樣算數', () => {
      expect(importsStoreSource(`${IMPORT_LINE} /* why */\n`)).toBe(true)
      expect(importsStoreSource(`${IMPORT_LINE} // why\n`)).toBe(true)
    })

    // R16 的假放行本體：Prettier 折行。每一種都是複審實測穿過去的形狀。
    it.each([
      ['named 折行', `import {\n  writeContractAtomic,\n} from '${STORE_SPEC}'\n`],
      ['default 折行', `import store\n  from '${STORE_SPEC}'\n`],
      ['namespace 折行', `import * as store\n  from '${STORE_SPEC}'\n`],
      ['export-from 折行', `export {\n  writeContractAtomic,\n} from '${STORE_SPEC}'\n`],
      ['require 折行', `const s = require(\n  '${STORE_SPEC}'\n)\n`],
      ['動態 import 折行', `const s = await import(\n  '${STORE_SPEC}'\n)\n`],
      ['雙引號', `import { writeContractAtomic } from "${STORE_SPEC}"\n`],
      [
        'import 內夾行內註解',
        `import {\n  /* 只寫 */ writeContractAtomic,\n} from '${STORE_SPEC}'\n`,
      ],
    ])('折行／變形也算數：%s', (_why, src) => {
      expect(importsStoreSource(src), '排版一變就對 gate 隱形').toBe(true)
    })

    it('真的只出現在註解裡 → 不算（誤殺側：gate 太嚴會被關掉）', () => {
      expect(importsStoreSource(`// ${IMPORT_LINE}\n`), '行註解裡的 import 被當真').toBe(false)
      expect(importsStoreSource(`/* ${IMPORT_LINE} */\n`), '區塊註解裡的 import 被當真').toBe(false)
      expect(
        importsStoreSource(`/**\n * 見 \`${IMPORT_LINE}\`\n */\nexport const x = 1\n`),
        'JSDoc 內文被當成真的 import'
      ).toBe(false)
      expect(
        importsStoreSource(`const doc = \`\n${IMPORT_LINE}\n\`\n`),
        '樣板字串裡的範例被當成真的 import'
      ).toBe(false)
    })

    // parser 不會 throw，它會盡量復原——語法壞掉時它只是**少看到東西**，
    // 而那個方向是漏抓。所以 parser 一抱怨就要紅，不能安靜地回 false。
    it('parser 看不懂的檔案要直接紅，不得靜默當成「沒有 import」', () => {
      const broken = `const = = =\nfunction (){\n`
      expect(moduleRefs(broken).parseFailed, '這段語法沒壞，下面那條就沒在測東西').toBe(true)
      expect(() => importsStoreSource(broken, 'broken.mjs')).toThrow(/解析不出來/u)
      // 同一份判準也擋在 producer 那一側（`refsFor` 走的就是這支）
      expect(() => refsOrThrow(broken, 'broken.mjs')).toThrow(/解析不出來/u)
    })

    it('語法沒壞的檔案不得誤丟（誤報側：parser 太敏感會讓人把 gate 關掉）', () => {
      expect(moduleRefs(`${IMPORT_LINE}\n`).parseFailed).toBe(false)
      expect(() => importsStoreSource(`${IMPORT_LINE}\n`)).not.toThrow()
      // JSX / TS 語法也不得被誤判成壞檔
      expect(moduleRefs('const a = <div x="1">{y}</div>\n', 'a.jsx').parseFailed).toBe(false)
      expect(
        moduleRefs('export const f = (x: number): string => `${x}`\n', 'a.ts').parseFailed
      ).toBe(false)
    })

    // ── `node:fs` 能力 gate 是同一支偵測，兩側都要有 witness ──────────────
    const fsBindings = (src) =>
      moduleRefs(src)
        .refs.filter((r) => isFsModule(r.spec) && r.kind === 'named')
        .flatMap((r) => r.names)

    it('漏抓側：折行／註解夾雜的 fs import 一樣看得到', () => {
      expect(
        moduleRefs("/* banner */ import { writeFileSync } from 'node:fs'\n").refs.some(
          (r) => isFsModule(r.spec) && r.names.includes('writeFileSync')
        ),
        'block 註解開頭的 fs import 對能力 gate 隱形'
      ).toBe(true)
      expect(
        moduleRefs("import {\n  writeFile,\n} from 'node:fs/promises'\n").refs.some((r) =>
          isFsModule(r.spec)
        ),
        'Prettier 折行的 fs/promises import 穿過去了（R16 的假放行）'
      ).toBe(true)
      expect(
        moduleRefs("import * as fs\n  from 'node:fs'\n").refs.some((r) => r.kind === 'namespace'),
        '折行的 namespace import 穿過去了'
      ).toBe(true)
      expect(
        moduleRefs("const fs = require(\n  'node:fs'\n)\n").refs.some((r) => r.kind === 'require'),
        '折行的 require 穿過去了'
      ).toBe(true)
      expect(
        moduleRefs("import {\n  createRequire,\n} from 'node:module'\n").refs.some(
          (r) => bareSpec(r.spec) === 'module'
        ),
        '折行的 node:module import 穿過去了'
      ).toBe(true)
    })

    // ── 誤報側：這一組是 R16 複審抓到的、**上一版修法自己造出來的**紅 ──────
    // 上一版前五處剝了註解、第六處（binding 名單）仍讀 raw src，於是
    //   - `import { …, /* 只讀 */ readFileSync } from 'node:fs'` → 誣告 readFileSync
    //   - `// 反例（禁止）：import { writeFileSync } from 'node:fs'` → 誣告 writeFileSync
    // 兩條都完全合法。誤報會讓人把 gate 關掉，關掉之後漏報是 100%。
    it('誤報側：行內註解不得跑進 binding 名單', () => {
      expect(
        fsBindings("import { existsSync, mkdirSync, /* 只讀 */ readFileSync } from 'node:fs'\n"),
        '註解被當成 binding 名稱誣告了一支唯讀 import'
      ).toEqual(['existsSync', 'mkdirSync', 'readFileSync'])
    })

    it('誤報側：註解裡引用禁止寫法不得被當成真的取得能力', () => {
      const src =
        "import { readFileSync } from 'node:fs'\n" +
        "// 反例（禁止）：import { writeFileSync } from 'node:fs'\n" +
        "/* 也禁止：import fs from 'node:fs' */\n"
      expect(fsBindings(src), '註解裡的反例被當成真的 import').toEqual(['readFileSync'])
      expect(
        moduleRefs(src).refs.filter((r) => r.kind !== 'named').length,
        '註解裡的 default import 被當真'
      ).toBe(0)
    })

    it('誤報側：字串／樣板裡的 import 範例不得被當成真的取得能力', () => {
      const src = "import { readFileSync } from 'node:fs'\nconst doc = `import fs from 'node:fs'`\n"
      expect(fsBindings(src)).toEqual(['readFileSync'])
      expect(moduleRefs(src).refs.filter((r) => r.kind === 'default').length).toBe(0)
    })

    // `callsTo` 是 removeContract 那兩條 gate 的判準，兩側也要有 witness：
    // 「註解／字串裡提到某個名字」不等於那裡有呼叫，而換行寫的呼叫仍然是呼叫。
    it('呼叫偵測：註解／字串裡提到名字不算，折行寫的呼叫算', () => {
      expect(callsTo('// removeContract(file)\n', 'removeContract').length, '註解被當成呼叫').toBe(
        0
      )
      expect(
        callsTo("const doc = 'removeContract(file)'\n", 'removeContract').length,
        '字串被當成呼叫'
      ).toBe(0)
      expect(callsTo('/* removeContract(file) */\n', 'removeContract').length).toBe(0)
      expect(
        callsTo("import { removeContract } from './s.mjs'\n", 'removeContract').length,
        'import binding 被當成呼叫'
      ).toBe(0)
      expect(
        callsTo('removeContract(\n  file,\n)\n', 'removeContract').length,
        '折行的呼叫沒抓到'
      ).toBe(1)
      expect(
        callsTo('if (x) { removeContract(file) }\n', 'removeContract').length,
        '巢狀的呼叫沒抓到'
      ).toBe(1)
    })

    it('`as` 改名要看**原始** binding，不是改完的名字', () => {
      expect(
        fsBindings("import { writeFileSync as ok } from 'node:fs'\n"),
        '改個名字就繞過允許名單'
      ).toEqual(['writeFileSync'])
    })
  })

  // ── 2026-08-28 R17：已知漏報，**釘住現況** ────────────────────────────
  //
  // 下面每一條斷言的都是「這個 gate 現在抓不到」，**不是想要的行為**。
  // 之所以寫成測試而不是只寫註解：形容詞會過期，斷言不會。有人把其中一個真的
  // 關掉，這裡就會紅，他會被迫先讀這段說明再決定要不要改斷言。
  //
  // 為什麼這一輪不去修：R14→R15→R16 每一輪都「把點名的洞關掉、同時在同一個
  // class 上開新洞」。鐵律 16 與 `docs/decisions/2026-07-31-incident-fix-needs-
  // end-to-end-witness.md` 說同一 semantic class 連續穿過修法就停下重審模型。
  // 這一輪的選擇是**縮小宣稱**：偵測只保證擋得住「用正常寫法新增第四個 producer」，
  // 其餘寫成可重跑的反例留在這裡。三者的第二道網是行為側——它們只要真的去動
  // contract 檔，`turn-contract-lost-update.test.mjs` 會抓到（實測 (a) 直接蓋
  // contract → 2 紅）。
  describe('已知漏報（釘住現況，不是想要的行為）', () => {
    it('已知漏報：`process.getBuiltinModule` 完全沒有 import 語句 —— 看不到', () => {
      const src = "process.getBuiltinModule('node:fs').writeFileSync(f + '.shadow', 'x')\n"
      expect(
        refsOrThrow(src).filter((r) => isFsModule(r.spec)),
        '如果這條紅了：偵測已經看得到 getBuiltinModule，把這條改成正向斷言'
      ).toEqual([])
    })

    it('已知漏報：借 `node:child_process` 的殼寫檔 —— 不是 fs import', () => {
      const src =
        "import { execFileSync } from 'node:child_process'\n" +
        "execFileSync('sh', ['-c', 'printf x > ' + f])\n"
      expect(refsOrThrow(src).filter((r) => isFsModule(r.spec))).toEqual([])
      expect(
        refsOrThrow(src).map((r) => r.spec),
        '前置條件：這個檔案確實 import 了東西（不然上一條在測空氣）'
      ).toEqual(['node:child_process'])
    })

    it('已知漏報：fs 藏進一支不提 contract 路徑的 helper —— helper 不在 PRODUCERS 裡', () => {
      // helper 自己 import fs 並 re-export 一支 writeText；producer 只 import helper。
      // `PRODUCERS` 的發現條件是「碰 contract 路徑解析」，helper 不碰，所以不受管。
      const src = "import { writeText } from './lib/tc-tmp-writer.mjs'\nwriteText(f, 'x')\n"
      expect(refsOrThrow(src).filter((r) => isFsModule(r.spec))).toEqual([])
      // helper 的內容：自己 import fs、re-export 一支 writeText，完全不提 contract 路徑。
      // `PRODUCERS` 的發現條件（見上面那個 describe）打在它身上是 false，所以它不受管。
      const helper =
        "import { writeFileSync } from 'node:fs'\n" +
        'export const writeText = (p, t) => writeFileSync(p, t)\n'
      expect(
        /contractPathFor|contractRoot|CLAUDE_TURN_CONTRACT_ROOT/u.test(helper),
        'helper 已經進得了 PRODUCERS 的發現條件 —— 這條漏報關掉了，改成正向斷言'
      ).toBe(false)
    })

    it('已知漏報：算出來的 specifier（字串串接）—— AST 只看得到字面值', () => {
      const src = "const p = 'turn-contract-' + 'store.mjs'\nconst m = await import(p)\nvoid m\n"
      expect(
        refsOrThrow(src).filter((r) => isStoreSpec(r.spec)),
        '如果這條紅了：偵測已經算得出 specifier，把這條改成正向斷言'
      ).toEqual([])
    })
  })
})
