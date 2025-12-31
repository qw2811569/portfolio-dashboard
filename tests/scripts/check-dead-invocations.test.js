// @ts-check
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  collectDeadInvocations,
  isInScanScope,
  SHELL_ROOTS,
  TASKS_FILE,
} from '../../scripts/check-dead-invocations.mjs'

// 2026-08-25。實例：docs-site 於 R32 R12 退役後，`ai-status.sh` 被改成有 guard 的 no-op，
// 但同批的 `ai-state.sh` 與 `.vscode/tasks.json` 沒改到：
//
//   $ bash scripts/ai-state.sh sync
//   =====================================
//        同步程式碼狀態
//   =====================================
//   bash: scripts/sync-state.sh: No such file or directory
//   $ echo $?
//   127
//
// exit code 是誠實的（127）；騙人的是那個橫幅。第一版的 commit message 把它寫成
// exit 0，原因是量測時把指令接了 `| tail | cut`，`$?` 拿到的是 cut 的——同一種
// pipeline exit code 誤讀。修法因此也改了：不能把 127 換成 exit 0 的 no-op。

const TRACKED = [
  'scripts/ai-state.sh',
  'scripts/ai-status.sh',
  'scripts/live.sh',
  '.vscode/tasks.json',
]
const run = (files) =>
  collectDeadInvocations({
    trackedFiles: [...new Set([...TRACKED, ...Object.keys(files)])],
    readText: (f) => files[f] ?? '',
  })

describe('check-dead-invocations', () => {
  it('無 guard 呼叫不存在的腳本 → 擋', () => {
    const v = run({
      'scripts/ai-state.sh': 'echo hi\nbash "$(dirname "${BASH_SOURCE[0]}")/sync-state.sh"\n',
    })
    expect(v).toEqual([{ file: 'scripts/ai-state.sh', line: 2, target: 'scripts/sync-state.sh' }])
  })

  it('把路徑塞進變數不能當逃生口（第一版就是這樣沒牙的）', () => {
    const v = run({
      'scripts/ai-state.sh': ['x="$(dirname "${BASH_SOURCE[0]}")/sync-state.sh"', 'bash "$x"'].join(
        '\n'
      ),
    })
    expect(v).toEqual([
      { file: 'scripts/ai-state.sh', line: 2, target: 'scripts/sync-state.sh', via: 'x' },
    ])
  })

  it('有存在性 guard 就放行 —— 它沒有假裝跑過（誤報會殺 gate）', () => {
    expect(
      run({
        'scripts/ai-status.sh': [
          'if [[ -f "$ROOT_DIR/scripts/sync-state.sh" ]]; then',
          '  bash "$ROOT_DIR/scripts/sync-state.sh"',
          'fi',
        ].join('\n'),
      })
    ).toEqual([])
  })

  it('guard 寫在變數上也算數', () => {
    expect(
      run({
        'scripts/ai-state.sh': [
          'local s="$ROOT_DIR/scripts/sync-state.sh"',
          'if [[ -f "$s" ]]; then',
          '  bash "$s"',
          'fi',
        ].join('\n'),
      })
    ).toEqual([])
  })

  it('呼叫存在的腳本不誤報', () => {
    expect(
      run({
        'scripts/ai-state.sh': 'bash "$ROOT_DIR/scripts/live.sh"\nbash scripts/ai-status.sh sync',
      })
    ).toEqual([])
  })

  it('VSCode task 指向已歸檔腳本 → 擋，並回報行號', () => {
    const tasks = JSON.stringify(
      {
        tasks: [
          { label: 'Docs Site', command: 'bash ${workspaceFolder}/scripts/launch-docs-site.sh' },
        ],
      },
      null,
      2
    )
    const v = run({ '.vscode/tasks.json': tasks })
    expect(v).toEqual([
      expect.objectContaining({
        file: '.vscode/tasks.json',
        target: 'scripts/launch-docs-site.sh',
      }),
    ])
  })

  it('只看 scripts/*.sh 與 .vscode/tasks.json，不掃文件（文件由 check-doc-link-targets 管）', () => {
    expect(run({ 'docs/NOW.md': 'bash scripts/sync-state.sh' })).toEqual([])
    expect(
      run({
        'docs/archive/2026-Q2/docs-site-scripts/sync-state.sh': 'node scripts/build-docs-state.mjs',
      })
    ).toEqual([])
  })
})

// 2026-08-25 · Codex 對抗式複審找到四個靜默繞過，第一版全部放行。
// 這四條就是他給的 mutation，逐條釘住。
describe('Codex 複審找到的繞過', () => {
  it('source / . 也是執行 —— repo 內約 25 個 source callsite，第一版完全看不到', () => {
    expect(run({ 'scripts/a.sh': 'source "$ROOT_DIR/scripts/retired.sh"' })).toEqual([
      { file: 'scripts/a.sh', line: 1, target: 'scripts/retired.sh' },
    ])
    expect(run({ 'scripts/a.sh': '. "$ROOT_DIR/scripts/retired.sh"' })).toHaveLength(1)
  })

  it('source 的巢狀路徑要完整抓 —— 只抓到 `scripts/lib` 會誤報整批 launcher', () => {
    expect(run({ 'scripts/a.sh': 'source "$ROOT_DIR/scripts/lib/resolve-bridge-url.sh"' })).toEqual(
      [{ file: 'scripts/a.sh', line: 1, target: 'scripts/lib/resolve-bridge-url.sh' }]
    )
  })

  it('反向 guard 不是 guard —— `[[ -f X ]] || cmd` 只在缺檔時執行，正是要擋的', () => {
    const v = run({
      'scripts/a.sh': 'p="$ROOT_DIR/scripts/retired.sh"\n[[ -f "$p" ]] || bash "$p"',
    })
    expect(v).toEqual([{ file: 'scripts/a.sh', line: 2, target: 'scripts/retired.sh', via: 'p' }])
  })

  it('`[[ ! -f X ]] && cmd` 同樣是反向', () => {
    expect(
      run({
        'scripts/a.sh':
          '[[ ! -f "$ROOT_DIR/scripts/retired.sh" ]] && bash "$ROOT_DIR/scripts/retired.sh"',
      })
    ).toHaveLength(1)
  })

  it('註解不是呼叫 —— 第一版會誤報，誤報會殺 gate', () => {
    expect(run({ 'scripts/a.sh': '# old: bash scripts/retired.sh' })).toEqual([])
    expect(run({ 'scripts/a.sh': 'echo "a # not a comment"\n# bash scripts/retired.sh' })).toEqual(
      []
    )
  })

  it('VSCode task 的 cwd 相對寫法也算 —— 只認 ${workspaceFolder}/ 會漏掉', () => {
    const tasks =
      '{"tasks":[{"command":"bash scripts/retired.sh","options":{"cwd":"${workspaceFolder}"}}]}'
    expect(run({ '.vscode/tasks.json': tasks })).toEqual([
      expect.objectContaining({ file: '.vscode/tasks.json', target: 'scripts/retired.sh' }),
    ])
  })

  it('正向 guard 仍然放行（回歸保護）', () => {
    expect(
      run({
        'scripts/a.sh':
          'if [[ -f "$ROOT_DIR/scripts/retired.sh" ]]; then\n  bash "$ROOT_DIR/scripts/retired.sh"\nfi',
      })
    ).toEqual([])
  })
})

// 2026-08-25 Round 2 複驗：前綴用「列舉已知寫法」，每出現一種新 idiom 就再漏一次。
// 實測 repo 現用至少五種，其中 `$(cd "$(dirname "$0")" && pwd)/` 用最多（27×）
// 而第一版完全看不到。改成 normalize 成 sentinel＝「未知前綴預設要檢查」。
//
// 注意：這是補 latent 盲點，**不是**修 live bypass——複驗實測全 repo
// `$(dirname "$0")` 的 7 個目標 tracked 全 YES，真違規逃脫數 = 0。
describe('前綴 normalize（Round 2 複驗擴出來的）', () => {
  const idioms = {
    'dirname 直接接': 'source "$(dirname "$0")/retired.sh"',
    'cd dirname pwd': 'source "$(cd "$(dirname "$0")" && pwd)/retired.sh"',
    'cd BASH_SOURCE pwd': 'bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/retired.sh"',
    'cd 帶相對再 pwd': 'bash "$(cd "$(dirname "$0")/.." && pwd)/retired.sh"',
    SCRIPT_DIR: 'source "$SCRIPT_DIR/retired.sh"',
    RUNTIME_ROOT: 'node "$RUNTIME_ROOT/retired.mjs"',
    '大括號 ROOT_DIR': 'bash "${ROOT_DIR}/retired.sh"',
    點斜線: 'bash ./retired.sh',
  }

  for (const [name, src] of Object.entries(idioms)) {
    it(`${name} 前綴指向未進版控的檔 → 擋`, () => {
      expect(run({ 'scripts/a.sh': src }).length).toBeGreaterThan(0)
    })
  }

  it('同樣的前綴指向 tracked 檔 → 放行（誤報會殺 gate）', () => {
    expect(run({ 'scripts/a.sh': 'source "$(cd "$(dirname "$0")" && pwd)/live.sh"' })).toEqual([])
  })

  it('normalize 之後註解與正向 guard 仍不誤報', () => {
    expect(run({ 'scripts/a.sh': '# source "$SCRIPT_DIR/retired.sh"' })).toEqual([])
    expect(
      run({
        'scripts/a.sh':
          'if [[ -f "$SCRIPT_DIR/retired.sh" ]]; then\n  source "$SCRIPT_DIR/retired.sh"\nfi',
      })
    ).toEqual([])
  })
})

// 2026-08-25 Round 3 的 B1-B3。第一版先掃全檔建變數表，再掃呼叫——
// 於是同名變數重複賦值時，最後一次賦值會覆蓋整檔。
describe('變數逐行追蹤與掃描範圍（Round 3）', () => {
  const scan = (file, src, extra = []) =>
    collectDeadInvocations({
      trackedFiles: [file, ...extra],
      readText: (f) => (f === file ? src : ''),
    })

  it('B1 · 後面重新賦值成 tracked 檔，不能洗白前面那個真違規', () => {
    const src = [
      'p="$ROOT_DIR/scripts/dead1.sh"',
      'bash "$p"',
      'p="$ROOT_DIR/scripts/live.sh"',
      'bash "$p"',
    ].join('\n')
    const v = scan('scripts/a.sh', src, ['scripts/live.sh'])
    expect(v).toHaveLength(1)
    expect(v[0]).toMatchObject({ line: 2, target: 'scripts/dead1.sh' })
  })

  it('B2 · 兩個都 dead：行號與檔名要各自對上（錯檔名比漏報更誤導）', () => {
    const src = [
      'p="$ROOT_DIR/scripts/dead1.sh"',
      'bash "$p"',
      'p="$ROOT_DIR/scripts/dead2.sh"',
      'bash "$p"',
    ].join('\n')
    const v = scan('scripts/a.sh', src)
    expect(v.map((x) => `${x.line}:${x.target}`)).toEqual([
      '2:scripts/dead1.sh',
      '4:scripts/dead2.sh',
    ])
  })

  it('B3 · ops/ 與 deploy/ 底下的 shell 也會被執行，一樣要掃', () => {
    expect(scan('ops/foo.sh', 'bash "$ROOT_DIR/scripts/retired.sh"')).toHaveLength(1)
    expect(scan('deploy/install.sh', 'bash "$ROOT_DIR/scripts/retired.sh"')).toHaveLength(1)
  })

  it('B3b · 範圍外的仍不掃（src/ 底下不是 operational shell）', () => {
    expect(scan('src/x.sh', 'bash "$ROOT_DIR/scripts/retired.sh"')).toEqual([])
  })

  it('逐行追蹤後，guard 與 tracked 目標仍不誤報', () => {
    expect(
      scan('scripts/a.sh', 'p="$ROOT_DIR/scripts/live.sh"\nbash "$p"', ['scripts/live.sh'])
    ).toEqual([])
    expect(
      scan('scripts/a.sh', 'p="$ROOT_DIR/scripts/x.sh"\nif [[ -f "$p" ]]; then\n  bash "$p"\nfi')
    ).toEqual([])
  })
})

// ── 2026-08-25 · 前綴 idiom 校準（Codex R4 P2）────────────────────────────
// 不是列舉「我想得到的寫法」——那樣寫不出來的形狀就 default 到 pass。
// 這是把十種真實 idiom 各插一個**指向不存在腳本**的呼叫，逐一確認 gate 抓得到。
// 首跑 9/10：只有小寫變數（`here=$(dirname "$0"); bash "$here/gone.sh"`）漏檢，
// 因為 normalizePrefixes 的變數 pattern 只認 `[A-Z_]`。repo 現有 0 個實例，
// 是 latent hole；下一支腳本用小寫命名就穿過去了。
describe('前綴 idiom 校準：每一種寫法都要抓得到死呼叫', () => {
  const F = 'scripts/ai-state.sh'
  const probe = (call) =>
    collectDeadInvocations({
      trackedFiles: [F],
      readText: (f) =>
        f === F ? `#!/usr/bin/env bash\nROOT_DIR=/x\nSCRIPT_DIR=/y\n${call}\n` : '',
    })

  const IDIOMS = [
    ['bare scripts/', 'bash scripts/NOPE-a.sh'],
    ['./', 'bash ./scripts/NOPE-b.sh'],
    ['$(dirname "$0")/', 'source "$(dirname "$0")/NOPE-c.sh"'],
    ['$(cd "$(dirname "$0")" && pwd)/', 'bash "$(cd "$(dirname "$0")" && pwd)/NOPE-d.sh"'],
    ['$ROOT_DIR/', 'bash "$ROOT_DIR/scripts/NOPE-e.sh"'],
    ['${ROOT_DIR}/', 'bash "${ROOT_DIR}/scripts/NOPE-f.sh"'],
    ['$SCRIPT_DIR/', 'bash "$SCRIPT_DIR/NOPE-g.sh"'],
    ['$(dirname "${BASH_SOURCE[0]}")/', 'source "$(dirname "${BASH_SOURCE[0]}")/NOPE-h.sh"'],
    ['小寫變數 $here/', 'here=$(dirname "$0")\nbash "$here/NOPE-i.sh"'],
    ['exec 前綴', 'exec bash scripts/NOPE-j.sh'],
  ]

  it.each(IDIOMS)('%s 的死呼叫抓得到', (_name, call) => {
    const hit = probe(call).some((v) => /NOPE/u.test(v.target))
    expect(hit, `這個寫法的死呼叫沒被抓到：\n  ${call}`).toBe(true)
  })

  it('存在的目標不報（校準的另一半：沒有把所有 $var/ 都當違規）', () => {
    const v = collectDeadInvocations({
      trackedFiles: [F, 'scripts/live.sh'],
      readText: (f) => (f === F ? 'here=$(dirname "$0")\nbash "$here/live.sh"\n' : ''),
    })
    expect(v).toEqual([])
  })
})

// 2026-08-27 Codex R14：直譯器與路徑之間不能有任何東西，所以這些**完全正常的
// shell 寫法**一律隱形。他的反例是第一條；其餘是同一形狀的延伸。
describe('check-dead-invocations · 直譯器前後的正常語法', () => {
  const dead = (line) => run({ 'scripts/ai-state.sh': line })

  it.each([
    ['env 前綴', 'env bash -e scripts/GONE.sh'],
    ['env 帶變數指派', 'env FOO=1 bash scripts/GONE.sh'],
    ['直譯器旗標', 'sh -eu scripts/GONE.sh'],
    ['雙破折號終止符', 'bash -- scripts/GONE.sh'],
    ['node 長旗標', 'node --experimental-vm-modules scripts/GONE.mjs'],
  ])('%s → 仍然抓得到', (_name, line) => {
    const v = dead(line)
    expect(v, `這個寫法穿過去了：${line}`).toHaveLength(1)
    expect(v[0].target).toMatch(/^scripts\/GONE\.(sh|mjs)$/u)
  })

  // 誤報側。第一版這裡還有一條「`bash -c \"…\"` 不算呼叫點」，連同 production 的
  // 過濾一起刪了：mutation 顯示把那條過濾拿掉，48/48 仍全綠——它是走不到的分支。
  // 真的匹配得到的 `bash -c \"scripts/x.sh\"` 確實會執行那個路徑，標出來是對的。
  it('env + 旗標 + 存在的腳本 → 不誤報', () => {
    expect(dead('env bash -e scripts/ai-status.sh')).toEqual([])
  })

  // 2026-08-28 Codex R15(b)：`env …` 前綴那一段是**死碼**，已從 INVOKE_RE 刪掉。
  // 上面兩條 `env` 測試不是它的 witness——regex 沒有錨定，`env FOO=1 bash x.sh`
  // 本來就從 `bash` 開始匹配。所以刪掉那段之後這裡仍然全綠，那正是「它沒有牙」
  // 的證明，不是回歸。這條把 env 的行為釘在「由未錨定匹配保證」上。
  it('env 前綴由「未錨定匹配」保證，不需要專屬 regex 段', () => {
    for (const line of [
      'env bash scripts/GONE.sh',
      'env FOO=1 bash scripts/GONE.sh',
      'env FOO=1 BAR=2 sh -eu scripts/GONE.sh',
    ]) {
      const v = dead(line)
      expect(v, `這個寫法穿過去了：${line}`).toHaveLength(1)
      expect(v[0].target).toBe('scripts/GONE.sh')
    }
  })
})

// 2026-08-28 第三輪：把「帶值旗標」這條線砍回**不會說謊**的核心。
//
//   R14  只認不帶值旗標               → 帶值的全穿
//   R15  列舉值的形狀 `[A-Za-z_][\w.-]*` → bash -x GONE.sh arg.py 報成 arg.py
//   R16  改成 lookahead「不是操作元就跳過」→ 單引號操作元又被當值吃掉
//
// 兩輪修法、兩個**報錯檔名**的誤報，而且第二個是對**完全健康的一行**變紅
// （`bash -e 'scripts/ai-status.sh' arg.py`，真 bash rc=0）。分辨「這個 token
// 是值還是操作元」需要旗標 arity 表，regex 猜不出來；猜錯的代價（誤報 → gate
// 被關掉 → 漏報 100%）比不猜（漏一種寫法）貴。
//
// 所以這一輪把**分離形**帶值旗標的支援整條拿掉，只留不需要猜的那一半：
// 旗標長得像旗標（`-x` / `--` / `+x` / `--flag=value`）就跳過，第一個操作元
// 形狀的 token 就是答案。下面分成四段：抓得到的、不准報錯檔名的、
// **已知漏報**（釘住現況，改對了會紅）、誤報側。
describe('check-dead-invocations · 直譯器旗標：抓得到的那一半', () => {
  const dead = (line) => run({ 'scripts/ai-state.sh': line })

  it.each([
    // 附加形不必猜 arity——`=` 已經把值綁在旗標上了，所以留著。
    ['旗標=值（附加形）', 'node --max-old-space-size=4096 scripts/GONE.mjs', 'scripts/GONE.mjs'],
    ['=值加引號', 'node --require="./hook.mjs" scripts/GONE.mjs', 'scripts/GONE.mjs'],
    // 引號裡含 shell metachar 的附加值——`=` 那一段的兩條引號 alternative
    // 只有在這種形狀下才做得到事（不含 metachar 時第三條 `[^\s;&|()]*`
    // 就吃得下了）。沒有這兩條的話 `--test-name-pattern="unit` 會在 `|`
    // 斷掉、整行不匹配，於是 GONE.mjs 隱形。
    [
      '=值含 | 且加雙引號',
      'node --test-name-pattern="unit|e2e" scripts/GONE.mjs',
      'scripts/GONE.mjs',
    ],
    [
      '=值含 | 且加單引號',
      "node --test-name-pattern='unit|e2e' scripts/GONE.mjs",
      'scripts/GONE.mjs',
    ],
    // `bash +x` 是合法 shell（`+x` 是關選項），只認 `-` 會讓它隱形。
    ['+ 開頭的旗標', 'bash +x scripts/GONE.sh', 'scripts/GONE.sh'],
    ['連續兩個旗標', 'bash -e -u scripts/GONE.sh', 'scripts/GONE.sh'],
    ['&& 後面的直譯器', 'bash -c "echo hi" && bash scripts/GONE.sh', 'scripts/GONE.sh'],
    // 左界是 `(?<![\w.-])` 不是 `\b`，所以 `/` 開頭的絕對路徑仍然是直譯器。
    ['絕對路徑的 sh', '/bin/sh scripts/GONE.sh', 'scripts/GONE.sh'],
    ['絕對路徑的 python3', '/usr/bin/python3 scripts/GONE.py', 'scripts/GONE.py'],
  ])('%s → 抓得到，且抓到的是被執行的那一支', (_name, line, target) => {
    const v = dead(line)
    expect(v, `這個寫法穿過去了：${line}`).toHaveLength(1)
    // `toContain` 對字串是子字串比對，會讓 GONE.sh 被 xGONE.sh 蒙混；用 toBe。
    expect(v[0].target).toBe(target)
  })

  // ── R15 F1 回歸釘樁：操作元不得被當成旗標的值吃掉 ──────────────────────
  // 62875cda 讓分離值可以是任何 `[A-Za-z_][\w.-]*`，於是：
  //
  //     bash -x GONE.sh arg.py    7d863676 → ["scripts/GONE.sh"]  ← 對
  //                               62875cda → ["scripts/arg.py"]   ← 行號對、檔名錯
  //
  // 真 bash 跑 `bash -x GONE.sh arg.py` 執行的是 GONE.sh（arg.py 只是 $1），
  // GONE.sh 不存在時 rc=127。報 arg.py 等於報一個不需要存在的檔，同時把真正
  // 會炸的那支洗掉。這一輪不靠 lookahead 擋，靠「根本沒有分離值這條路」。
  it.each([
    ['裸檔名操作元 + 裸檔名參數', 'bash -x GONE.sh arg.py', 'scripts/GONE.sh'],
    ['裸檔名操作元 + 第二支腳本', 'bash -e GONE.sh other.sh', 'scripts/GONE.sh'],
    ['路徑操作元 + 第二支腳本', 'bash -e scripts/DEAD.sh scripts/live.sh', 'scripts/DEAD.sh'],
  ])('%s：操作元不得被當成旗標的值吃掉', (_name, line, target) => {
    expect(
      dead(line).map((x) => x.target),
      `這個寫法報錯檔名了：${line}`
    ).toEqual([target])
  })

  // ── R16 的 BLOCKER：單引號操作元 ────────────────────────────────────────
  // f565b19d 的 `FLAG_VALUE` 認得 `'…'` 當值，但操作元的外殼只認 `"?`，
  // 於是單引號包住的操作元「不是操作元形狀」→ 被當成旗標的值吃掉。
  // 下面第一條在 f565b19d 上回 ["scripts/arg.py"]——對一行真 bash rc=0 的
  // 健康程式碼把 CI 弄紅。
  it('單引號操作元 + 尾參：健康的一行不得被報（R16 BLOCKER 的釘樁）', () => {
    expect(dead("bash -e 'scripts/ai-status.sh' arg.py")).toEqual([])
    expect(dead("bash -x 'scripts/ai-status.sh' data.sh")).toEqual([])
  })

  // ── 已知漏報。**這些斷言釘的是現況，不是想要的行為。** ──────────────────
  // 哪天把分離形帶值旗標做對了（需要 arity 表，或改成真的 token 化），
  // 下面這些會變紅——那是設計上的：紅了就會有人來讀這段，而不是默默放行。
  it.each([
    ['bash -O 帶值', 'bash -O extglob scripts/GONE.sh'],
    ['bash -o 帶值', 'bash -o errexit scripts/GONE.sh'],
    ['python3 -W 帶值', 'python3 -W ignore scripts/GONE.py'],
    ['值加雙引號', 'python3 -W "ignore" scripts/GONE.py'],
    ['值加單引號', "python3 -W 'ignore' scripts/GONE.py"],
    ['值含 /', 'node -r ts-node/register scripts/GONE.mjs'],
    ['值含 ::', 'python3 -W ignore::DeprecationWarning scripts/GONE.py'],
    ['值是數字', 'node --stack-size 2000 scripts/GONE.mjs'],
    ['值開頭是 -', 'bash -O -Wl,-rpath scripts/GONE.sh'],
    ['值是三個破折號開頭', 'bash -O ---weird scripts/GONE.sh'],
  ])('已知漏報：分離形帶值旗標 %s → 回 []（現況，不是想要的行為）', (_name, line) => {
    expect(
      dead(line),
      `這條變綠了？那是好事，但請先讀 check-dead-invocations.mjs 檔頭的「已知漏報」`
    ).toEqual([])
  })

  it('已知漏報：單引號包住的操作元 → 回 []（現況，不是想要的行為）', () => {
    // OPERAND_CAPTURE 的外殼只認 `"?`。加 `'` 是**擴大匹配**，要單獨量一輪，
    // 不夾在這個以「砍回去」為目的的改動裡。
    expect(dead("bash 'scripts/GONE.sh'")).toEqual([])
  })

  it('已知漏報：一行裡第二個腳本路徑 → 回 []（現況，不是想要的行為）', () => {
    // 7d863676 靠 `\bsh`（`live.sh` 結尾那個 sh 也算 word boundary）**意外**
    // 撿得到這一條。那個假錨點同時是它 852 條誤報的來源，收掉錨點就一起收掉。
    expect(dead('bash +x scripts/live.sh scripts/DEAD.sh')).toEqual([])
  })

  it('已知漏報：值長得像腳本時只報得到值，報不到入口（現況，不是想要的行為）', () => {
    // 報出來的那個為真——node 真的會 require 它、不存在就當場炸；
    // 但真正的入口 GONE.mjs 漏了。要兩個都報就得知道 `--require` 吃不吃值。
    expect(dead('node --require hook.mjs scripts/GONE.mjs').map((x) => x.target)).toEqual([
      'scripts/hook.mjs',
    ])
    expect(dead('node --loader ./ldr.mjs scripts/GONE.mjs').map((x) => x.target)).toEqual([
      'scripts/ldr.mjs',
    ])
  })

  // ── 已知**誤報**（量到的只有這一條）。同樣釘住不是背書。 ────────────────
  // 值是輸出檔、旗標又排在操作元前面時，報的是一個還不需要存在的產物。
  // 出處逐版量過：7d863676 與現在都是 ["scripts/out.py"]；62875cda **不是**
  // （它的分離值子句剛好吃掉 out.py 而報對入口——那個「修好」正是 F1 回歸的來源）。
  it('已知誤報：輸出檔旗標排在操作元前面 → 報那個產物（現況，不是想要的行為）', () => {
    expect(dead('python3 --output out.py scripts/GONE.py').map((x) => x.target)).toEqual([
      'scripts/out.py',
    ])
    // 排在操作元後面就不受影響——掃到第一個操作元形狀的 token 就停了。
    expect(dead('python3 scripts/GONE.py --output build/out.py').map((x) => x.target)).toEqual([
      'scripts/GONE.py',
    ])
  })

  // ── 誤報側。誤報會殺 gate，所以上面每一列都配一條對應的健康寫法。
  it.each([
    ['帶值旗標 + tracked 目標', 'bash -O extglob scripts/ai-status.sh'],
    ['python3 帶值旗標 + tracked 目標', 'python3 -W ignore scripts/ai-status.sh'],
    ['bash -c 的命令字串不是路徑', 'bash -c "echo hello"'],
    ['bash -c 字串裡的路徑沒有直譯器前綴', 'bash -c "echo scripts/retired.sh"'],
    // `bash -c cmd name args` 的 name 是 $0，不會被執行、不需要存在。
    // f565b19d 會報它（分離值吃掉 "echo" 之後把 $0 當操作元）。
    ['bash -c 之後的 $0 不是被執行的腳本', 'bash -c "echo" scripts/GONE.sh'],
    ['npm 不是直譯器', 'npm run build -- --mode scripts/whatever.sh'],
    ['註解裡的帶值旗標', '# bash -O extglob scripts/GONE.sh'],
    ['連續兩個旗標 + tracked 目標', 'bash -e -u scripts/ai-status.sh'],
    ['+ 開頭旗標 + tracked 目標', 'bash +x scripts/ai-status.sh'],
    ['=值含 metachar + tracked 目標', 'node --test-name-pattern="unit|e2e" scripts/ai-status.sh'],
    // ↓ 檔名結尾的 `sh` 不是直譯器。`\b` 會在 `ai-status.sh` 的 `.` 上成立，
    //   於是尾參 arg.py 被當成操作元——7d863676 就是這樣報 ["scripts/arg.py"] 的。
    ['tracked 腳本 + 尾參（.sh 不是直譯器）', 'bash -x scripts/ai-status.sh arg.py'],
    ['分離值擋不下時也不得從 .sh 撿一個', 'bash -W ignore scripts/ai-status.sh arg.py'],
  ])('%s → 不誤報', (_name, line) => {
    expect(dead(line), `這個寫法被誤報了：${line}`).toEqual([])
  })

  it('變數呼叫也吃同一個左界：`run_me.sh "$v"` 是傳參不是執行', () => {
    // VAR_INVOKE_RE 曾經自己抄一份直譯器 alternation，於是左界只改到一半：
    // 7d863676 在這一行報 ["scripts/DEAD.sh"]（誤報——run_me.sh 只是把它當參數）。
    expect(run({ 'scripts/ai-state.sh': 'v="$ROOT_DIR/scripts/DEAD.sh"\nrun_me.sh "$v"' })).toEqual(
      []
    )
    // 另一半：真的用直譯器跑它，仍然要抓得到。
    expect(
      run({ 'scripts/ai-state.sh': 'v="$ROOT_DIR/scripts/DEAD.sh"\nbash "$v"' }).map(
        (x) => x.target
      )
    ).toEqual(['scripts/DEAD.sh'])
  })

  it('正向 guard 配帶值旗標仍然放行', () => {
    expect(
      dead(
        'if [[ -f "$ROOT_DIR/scripts/x.sh" ]]; then\n  bash -O extglob "$ROOT_DIR/scripts/x.sh"\nfi'
      )
    ).toEqual([])
  })
})

// scanner 明掃 `.vscode/tasks.json` 與 scripts/ ops/ deploy/ 底下的 shell，
// 所以 CI 的 path filter 也必須被這些路徑觸發。掃什麼就要被什麼觸發，否則
// 「只改那類檔案的 PR」會 SKIP 掉 verify:local:static，那支 gate 在它那一段
// 守備範圍上等於不存在（claude.md / .gitignore / .claude/skills / .agents 之後
// 的同一個形狀）。
//
// 2026-08-28 Codex R15(c)：上一版的 witness 是**量身訂做**的——
//
//     const block = ci.slice(ci.indexOf('dashboard:'), ci.indexOf('agentBridge:'))
//
// `agentBridge:` 這個字串**整份 ci.yml 裡根本不存在**（filter 名是 `agent-bridge`），
// 所以 `indexOf` 回 -1，`slice(i, -1)` 等於「從第一個 `dashboard:` 到檔尾」。
// 而第一個 `dashboard:` 命中的還是 `outputs:` 區塊那行。實質上它只斷言
// 「ci.yml 全檔任何地方有一行 `- '.vscode/**'`」——把它從 dashboard 搬到
// app-changed，測試照樣全綠，而 dashboard=false 正是 gate 被跳過的那個條件。
// 字串 slice 換成真的解析 YAML：讀 `jobs.detect-paths` 那個 step 的 `filters`
// 區塊純量，再解一次 YAML 拿 `dashboard` 清單。
describe('check-dead-invocations · 掃描範圍與 CI 觸發集合同源', () => {
  /** 讀 detect-paths 的 dashboard filter 清單（真的走 YAML，不是字串 slice）。 */
  const dashboardFilter = () => {
    const ci = parseYaml(readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8'))
    const job = ci?.jobs?.['detect-paths']
    expect(job, 'ci.yml 沒有 detect-paths job——filter 的權威來源沒了').toBeTruthy()
    const step = (job.steps ?? []).find((st) => st?.with?.filters)
    expect(step, 'detect-paths 裡找不到帶 `filters` 的 step').toBeTruthy()
    // `filters: |` 是 block scalar，內容本身還是一份 YAML，要再解一次。
    const filters = parseYaml(step.with.filters)
    expect(Array.isArray(filters?.dashboard), 'dashboard filter 不是清單').toBe(true)
    return filters.dashboard.map(String)
  }

  /**
   * 這個 filter pattern 蓋不蓋得到這條路徑。
   *
   * 用 pattern → RegExp 而不是「清單裡有沒有這個字串」：後者等於列舉，
   * 把 `scripts/**` 改寫成同義的別種寫法就會假紅。認不出來的奇異 pattern
   * （例如 `tests/!(agent-bridge)/**` 這種 extglob）一律當成不覆蓋——
   * 保守方向是「不覆蓋」，不是「預設放行」。
   */
  const covers = (pattern, path) => {
    const rx = pattern
      .split(/(\*\*\/|\*\*|\*|\?)/u)
      .map((part) => {
        if (part === '**/') return '(?:.*/)?'
        if (part === '**') return '.*'
        if (part === '*') return '[^/]*'
        if (part === '?') return '[^/]'
        return part.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
      })
      .join('')
    return new RegExp(`^${rx}$`, 'u').test(path)
  }

  // ── 2026-08-28 R15 複審 F6：`covers()` 自己是一支 glob→RegExp 轉換器，
  // 但它一直沒有 witness——`'?'` 那一支把它換成 throw，67/67 仍然全綠。
  //
  // 處置是**補牙不是刪**：`?` 不在下面 else 分支的 escape 表 `[.+^${}()|[\]\\]`
  // 裡，刪掉那一支的話 `?` 會原封不動掉進 RegExp，變成「前一個字元可有可無」——
  // 一個會靜默說謊的 covers()（`scripts/probe?.sh` 會蓋到 `scripts/probe.sh`
  // 卻蓋不到 `scripts/probe1.sh`，剛好兩邊都反過來）。所以它不是裝飾，是
  // 「沒有實例、但拿掉會錯」的分支，缺的是能單獨讓它變紅的測試。
  it.each([
    ['scripts/**', 'scripts/nested/probe.sh', true],
    ['scripts/*', 'scripts/nested/probe.sh', false], // 單星不跨 /
    ['scripts/**/*', 'scripts/nested/probe.sh', true],
    ['scripts/probe?.sh', 'scripts/probe1.sh', true], // ? = 剛好一個非 / 字元
    ['scripts/probe?.sh', 'scripts/probe.sh', false], // 不是「可有可無」
    ['scripts/probe?.sh', 'scripts/probe12.sh', false],
    ['scripts/probe?.sh', 'scripts/probe/.sh', false], // ? 不跨 /
    ['scripts/a.sh', 'scripts/aXsh', false], // 字面 `.` 要被 escape
    ['tests/!(agent-bridge)/**', 'tests/x/y.sh', false], // 認不出的 extglob → 當成不覆蓋
  ])('covers(%s, %s) === %s', (pattern, path, want) => {
    expect(covers(pattern, path)).toBe(want)
  })

  // 被掃的每一個 root 各給一條代表路徑，代表路徑本身要先通過 scanner 自己的
  // scope predicate ——避免測試裡自己抄一份掃描範圍（抄的那份會漂）。
  const PROBES = [...SHELL_ROOTS.map((r) => `${r}nested/probe.sh`), TASKS_FILE]

  it('代表路徑真的落在 scanner 的掃描範圍內（不然下面那條在測空氣）', () => {
    for (const p of PROBES) expect(isInScanScope(p), `${p} 不在掃描範圍`).toBe(true)
    expect(isInScanScope('src/not-scanned.sh'), '範圍外的不該算').toBe(false)
  })

  it.each(PROBES)('%s 會觸發 dashboard filter（掃什麼就要被什麼觸發）', (path) => {
    const patterns = dashboardFilter()
    const hit = patterns.filter((p) => covers(p, path))
    expect(
      hit,
      `scanner 掃 ${path}，但 detect-paths 的 dashboard filter 沒有任何 pattern 蓋到它——` +
        `只改這類檔案的 PR 會 dashboard=false，verify:local:static 整段 SKIP，` +
        `check:dead-invocations 在它自己剛被改的那個範圍上等於不存在。\n` +
        `現有 pattern：${JSON.stringify(patterns)}`
    ).not.toEqual([])
  })

  it('dashboard 以外的 filter 不算數（搬過去等於把 gate 關掉）', () => {
    // 上一版就是死在這裡：把 `.vscode/**` 搬到 app-changed 仍然全綠。
    // verify-local-static 的條件是 `dashboard == true`，別的 filter 救不了它。
    const patterns = dashboardFilter()
    expect(patterns.some((p) => covers(p, TASKS_FILE))).toBe(true)
  })
})
