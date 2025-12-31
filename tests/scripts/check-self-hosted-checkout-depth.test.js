// @ts-check
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SHALLOW_EXEMPT,
  braceExpand,
  checkoutDepthViolations,
  checkoutIds,
  exemptionPolicyViolations,
  isShallowGitCommand,
  run,
  shellCommands,
} from '../../scripts/check-self-hosted-checkout-depth.mjs'

const REPO = path.resolve(__dirname, '../..')
const WORKFLOWS = path.join(REPO, '.github/workflows')

const selfHostedShallow = `
jobs:
  build:
    runs-on: [self-hosted, jcv-code-dev-ci]
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - run: echo hi
`
const withDepth = (yaml, depth) =>
  yaml.replace(
    'uses: actions/checkout@v4\n',
    `uses: actions/checkout@v4\n        with:\n          fetch-depth: ${depth}\n`
  )
const withRunsOn = (yaml, runsOn) =>
  yaml.replace('runs-on: [self-hosted, jcv-code-dev-ci]', `runs-on: ${runsOn}`)

/** 造一個迷你 repo：.github/workflows 底下的檔案＋任意其他檔案（本地 action 用） */
const makeRepo = (files) => {
  const root = mkdtempSync(path.join(tmpdir(), 'ckdepth-repo-'))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  return path.join(root, '.github', 'workflows')
}
const composite = (steps) => `name: x\nruns:\n  using: composite\n  steps:\n${steps}`
const SHALLOW_STEP = '    - uses: actions/checkout@v4\n      with:\n        fetch-depth: 1\n'
const FULL_STEP = '    - uses: actions/checkout@v4\n      with:\n        fetch-depth: 0\n'
const callingWorkflow = withDepth(selfHostedShallow, 0).replace(
  '      - run: echo hi\n',
  '      - uses: ./.github/actions/x\n'
)

describe('checkoutDepthViolations：每一步 actions/checkout 都要 fetch-depth: 0', () => {
  it('沒寫 fetch-depth → 違規（預設 depth 1 = shallow）', () => {
    const v = checkoutDepthViolations(selfHostedShallow, 'wf.yml')
    expect(v).toHaveLength(1)
    expect(v[0]).toMatch(
      /^wf\.yml · job build · step\[0\] Checkout: .*fetch-depth: 0 \(got undefined\)$/u
    )
  })
  it('fetch-depth: 1 → 違規', () => {
    expect(checkoutDepthViolations(withDepth(selfHostedShallow, 1), 'wf.yml')).toEqual([
      expect.stringMatching(/\(got 1\)$/u),
    ])
  })
  it('fetch-depth: 0 → 通過', () => {
    expect(checkoutDepthViolations(withDepth(selfHostedShallow, 0), 'wf.yml')).toEqual([])
  })

  // 不從 runs-on 分類：Codex runner R3（`jcv-dev`）與 R5（`ubuntu-99.99`）都穿過了用 runs-on 判斷 hosted 的版本
  it.each([
    ['ubuntu-24.04'],
    ['jcv-code-dev-ci'],
    ['ubuntu-99.99'],
    ['[ubuntu-24.04, jcv-code-dev-ci]'],
    ["${{ inputs.runner == 'x' && fromJSON('[\"self-hosted\"]') || 'ubuntu-24.04' }}"],
    ['${{ matrix.runner }}'],
    ['\n      group: jcv\n      labels: [jcv-code-dev-ci]'],
  ])('runs-on: %s 的 shallow checkout 一樣違規', (runsOn) => {
    expect(checkoutDepthViolations(withRunsOn(selfHostedShallow, runsOn), 'wf.yml')).toHaveLength(1)
  })
})

describe('寫法變體（runner R9）', () => {
  it.each([['Actions/Checkout@v4'], ['actions/CHECKout@v4'], ['ACTIONS/CHECKOUT@v4']])(
    'uses: %s（GitHub 不分大小寫，下載同一個 action）的 shallow checkout → 違規',
    (uses) => {
      const yaml = selfHostedShallow.replace('uses: actions/checkout@v4', `uses: ${uses}`)
      expect(checkoutDepthViolations(yaml, 'wf.yml')).toHaveLength(1)
    }
  )

  const withRun = (run) =>
    withDepth(selfHostedShallow, 0).replace('      - run: echo hi\n', `      - run: ${run}\n`)
  it.each([
    ['git fetch --depth=1 origin "$GITHUB_SHA"'],
    ['git -C "$GITHUB_WORKSPACE" fetch --depth=1 origin "$GITHUB_SHA"'],
    ['git clone --shallow-since=2026-01-01 https://example.com/x.git'],
    ['GIT fetch --DEPTH 1'],
  ])('run: %s → 會讓共用的 .git 變 shallow，違規', (run) => {
    expect(checkoutDepthViolations(withRun(run), 'wf.yml').join('\n')).toContain(
      'run 裡寫了會讓共用的 .git 變 shallow 的 git 指令'
    )
  })
  it('run: 指令後面接註解，指令本身仍帶 --depth → 違規（只拿掉註解，不拿掉指令）', () => {
    expect(
      checkoutDepthViolations(withRun('git fetch --depth=1 # 為什麼'), 'wf.yml').join('\n')
    ).toContain('變 shallow')
  })
  it('block scalar 裡整行註解提到 --depth → 不算（runner R11 M2）', () => {
    const yaml = withDepth(selfHostedShallow, 0).replace(
      '      - run: echo hi\n',
      '      - run: |\n          git fetch origin main # never use --depth=1 here\n          # git fetch --depth=1 是錯的\n'
    )
    expect(checkoutDepthViolations(yaml, 'wf.yml')).toEqual([])
  })
  it('run: 用反斜線續行拆成兩行的 git fetch --depth → 違規', () => {
    const yaml = withDepth(selfHostedShallow, 0).replace(
      '      - run: echo hi\n',
      '      - run: |\n          git \\\n            fetch --depth=1 origin main\n'
    )
    expect(checkoutDepthViolations(yaml, 'wf.yml').join('\n')).toContain('變 shallow')
  })
  it.each([
    ['git fetch --unshallow'],
    ['git fetch origin main'],
    ['echo --depth 1'],
    ['echo "git fetch --depth=1"'],
    ["echo 'git fetch --depth=1'"],
    ['git fetch origin main # never use --depth=1 here'],
  ])('對照組：run: %s 不會讓 .git 變 shallow → 通過', (run) => {
    expect(checkoutDepthViolations(withRun(run), 'wf.yml')).toEqual([])
  })
  it('本地 composite 裡 run: 的 git fetch --depth → 違規（runner R9 N3）', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite(
        '    - shell: bash\n      run: git -C "$GITHUB_WORKSPACE" fetch --depth=1 origin x\n'
      ),
    })
    expect(run(dir).violations.join('\n')).toContain('→ ./.github/actions/x · step[0]: run 裡寫了')
  })
  it('本地 composite 裡大小寫變體的 shallow checkout → 違規', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite(
        SHALLOW_STEP.replace('actions/checkout', 'Actions/CheckOut')
      ),
    })
    expect(run(dir).violations.join('\n')).toContain('→ ./.github/actions/x · step[0]')
  })
})

describe('run: 照 bash 斷詞（runner R13：比字串一下誤擋、一下漏掉同一類寫法）', () => {
  /** 多行腳本放 block scalar，免得 YAML 自己吃掉引號或 `#` */
  const withScript = (script, shell = '') =>
    withDepth(selfHostedShallow, 0).replace(
      '      - run: echo hi\n',
      // replacement 用函式：腳本裡的 `$'`、`$&` 不會被 String#replace 當成插入樣式
      () =>
        `      - ${shell ? `shell: ${shell}\n        ` : ''}run: |\n${script
          .split('\n')
          .map((line) => (line ? `          ${line}` : ''))
          .join('\n')}\n`
    )
  const violations = (yaml) => checkoutDepthViolations(yaml, 'wf.yml').join('\n')

  it("Codex R13 Q1：git fetch '--depth=1'（引號包住的參數照樣傳給 git）→ 違規", () => {
    expect(violations(withScript("git fetch '--depth=1' origin main"))).toContain(
      'run 裡寫了會讓共用的 .git 變 shallow 的 git 指令'
    )
  })
  it("Codex R13 Q2：本地 composite 的 'git' fetch --depth=1 → 違規", () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite(
        `    - shell: bash\n      run: "'git' fetch --depth=1 origin main"\n`
      ),
    })
    expect(run(dir).violations.join('\n')).toContain('→ ./.github/actions/x · step[0]: run 裡寫了')
  })
  it.each([
    [String.raw`g"i"t fetch --depth=1`],
    [String.raw`\git fetch --depth=1`],
    ['/usr/bin/git fetch --depth=1'],
    ['sudo -E git fetch --depth=1'],
    ['cd sub && git fetch --depth=1'],
    ['if true; then git fetch --depth=1; fi'],
    ['f() { git fetch --depth=1; }'],
    ['(git fetch --depth=1)'],
    ['x=$(git fetch --depth=1 2>&1)'],
    ['echo "$(git fetch --depth=1)"'],
    ['echo `git fetch --depth=1`'],
    ['diff <(git fetch --depth=1) /dev/null'],
    ["git fetch $(printf '') --depth=1"],
    ['git fetch &>/dev/null --depth=1'],
    ['git fetch >&2 --depth=1'],
    ['git fetch --dep=1'],
    ['git fetch-pack --depth=1 origin'],
    ['git submodule update --init --depth 1'],
    ["git fetch $'--depth=1'"],
    [String.raw`git fetch $'\x2d\x2ddepth=1'`],
    ["bash <<'EOF'\ngit fetch --depth=1\nEOF"],
    ['cat <<EOF\n$(git fetch --depth=1)\nEOF'],
    ["cat <<'EOF'\nDon't panic\nEOF\ngit fetch --depth=1"],
    ['echo ${X:-$(git fetch --depth=1)}'],
    // runner R15 B1／B2：bash 先做 brace expansion，git 收到的是展開後的詞
    ['git fe{t..t}ch --depth=1 origin main'],
    ['git fetch --dep{t..t}h=1 origin main'],
    ['{g,}it fetch --depth=1'],
    ['git fetch {--depth=1,}'],
    // bash 4+ 的間隔：{t..z..100} 只有 t，所以擋（bash 3.2 照字面；它只會少展開，見 braceSequence）
    ['git fetch --dep{t..z..100}h=1'],
    // runner R23 P6：算術裡的 $(…)、反引號、${…} 照樣執行；兩個 ) 沒挨著就是 ( 包 (（真 bash 驗過）
    ['echo $(( $(git fetch --depth=1 origin main) + 1 ))'],
    ['echo $((git fetch --depth=1) )'],
    ['((git fetch --depth=1) )'],
    ['(( x = $(git fetch --depth=1) ))'],
    ['echo $(( `git fetch --depth=1` + 1 ))'],
    ['echo $(( ${X:-$(git fetch --depth=1)} + 1 ))'],
    // 算術裡像在雙引號裡：單引號只是字，裡面的 $(…) 照樣執行（真 bash 驗過）
    ["echo $(( '$(git fetch --depth=1)' ))"],
    ["unset X; echo $(( ${X:-'$(git fetch --depth=1)'} + 1 ))"],
    ['echo $(( "$(git fetch --depth=1)" + 1 ))'],
    // runner R25 P7：((…)) 裡 ${…} 的 <(…)／>(…)，本機 bash 3.2 會執行
    ['unset X; (( x = ${X:-<(git fetch --depth=1 origin main)} ))'],
    ['unset X; (( x = ${X:->(git fetch --depth=1 origin main)} ))'],
    ['(( x = "$(git fetch --depth=1)" + 1 ))'],
    // runner R25 P8（保守）：bash 3.2 的 ((…)) 單引號擋得住，但手冊（現行 bash）寫「像在雙引號裡」，單引號只是字、
    // 裡面的 $(…) 會執行；runner 是 bash 5、本機驗不到，兩種讀法都比，所以擋
    ["(( x = '$(git fetch --depth=1 origin main)' + 1 ))"],
    ["unset X; (( x = ${X:-'$(git fetch --depth=1 origin main)'} + 1 ))"],
    // runner R25 M3：${…} 裡的 $((…)) 一樣分算術與指令替換
    ['echo ${X:-$(( $(git fetch --depth=1) + 1 ))}'],
    // runner R27 P9：glob 依執行時目錄裡的檔展開（真 bash：放了叫 --depth=1、git、fetch 的檔，下面都變成 fetch --depth=1）
    [': > ./--depth=1; git fetch --dep?h=1 origin main; rm ./--depth=1'],
    ['g?t fetch --depth=1 origin main'],
    ['git fe?ch --depth=1 origin main'],
    ['git fetch --dep* origin main'],
    ['git fetch [-]-depth=1'],
    // R28 自查（真 bash 3.2 同一個目錄）：POSIX 字元類展開成 --depth=1；[!A-Z] 比對得到小寫的 i（樣式不能先轉小寫）
    ['git fetch --dep[[:alpha:]]h=1 origin main'],
    ['g[!A-Z]t fetch --depth=1 origin main'],
    // extglob：shopt 在前一行打開後，@(…) 這類展開成 --depth=1；沒開時指令開頭的 !(…) 是反向＋子 shell，裡面會執行
    ['shopt -s extglob\ngit fetch --dep@(t)h=1 origin main'],
    ['shopt -s extglob\ngit fetch @(--depth=1) origin main'],
    ['!(git fetch --depth=1 origin main)'],
    // runner R29 P10：extglob 組裡跳脫、引號包住的 ( 不算括號（真 bash 3.2：都展開成 --depth=1）
    ['shopt -s extglob\n: > ./--depth=1\ngit fetch @(\\(|--depth=1) origin main\nrm ./--depth=1'],
    ["shopt -s extglob\ngit fetch @('('|--depth=1) origin main"],
    ['shopt -s extglob\ngit fetch @("("|--depth=1) origin main'],
    ['shopt -s extglob\ngit fetch @(--dep\\(th=1|--depth=1) origin main'],
    // shopt -s nocaseglob 之後比對不分大小寫（真 bash：--DEP?H=1 展開成 --depth=1）
    ['shopt -s nocaseglob\ngit fetch --DEP?H=1 origin main'],
    // 一個 glob 詞展開成好幾個詞：glibc 的 en_US.UTF-8 排序忽略 -，* 可以排成 fetch --shallow-since=…（本機 bash 3.2 是 C 排序，重現不了）
    ['git *'],
    // 保守、刻意：引號包住的 '*' 拿掉引號後分不出來，當成可能展開（git log -- '*' 改寫成 git log -- .）
    ["git log -1 -- '*'"],
    // 保守、刻意：照字面把陣列、for 清單裡的字也當指令（真 bash 只是印字；跟沒加引號的 echo git fetch --depth=1 同一類）
    ['args=(git fetch --depth=1 origin main); printf "%s\\n" "${args[@]}"'],
    ['for arg in git fetch --depth=1 origin main; do printf "%s\\n" "$arg"; done'],
    // runner R17 P2：沒加引號的 ${…} 裡，<(…)／>(…) 照樣執行
    ['unset X; cat ${X:-<(git fetch --depth=1 origin main)} >/dev/null'],
    ['echo ${X:->(git fetch --depth=1)} >/dev/null'],
    // ${…} 裡雙引號包住的 $(…) 照樣執行；外層是雙引號時單引號只是字，$(…) 也執行（真 bash 驗過）
    ['unset X; echo ${X:-"$(git fetch --depth=1)"}'],
    ['unset X; echo "${X:-\'$(git fetch --depth=1)\'}"'],
    // 保守、刻意：here-doc 內文一律當指令讀（可能被餵給 shell，例如 `cat <<'EOF' | bash`）；純資料也擋（R15 P1）
    ["cat <<'EOF'\ngit fetch --depth=1 origin main\nEOF"],
  ])('run: %j → 違規', (script) => {
    expect(violations(withScript(script))).toContain(
      'run 裡寫了會讓共用的 .git 變 shallow 的 git 指令'
    )
  })
  it.each([
    ['echo "git fetch --depth=1"'],
    ["echo 'git fetch --depth=1'"],
    ['git fetch origin main; echo --depth=1'],
    ['git repack -a -d --depth=250 --window=250'],
    ["cat <<'EOF'\nDon't panic\nEOF\necho done"],
    ['git fetch --unshallow && git fetch --dry-run'],
    ['echo a#b # git fetch --depth=1'],
    ["git fetch '{--depth=1,}'"],
    // 只跳脫開頭的 {：bash 不展開（真 bash：git 收到 {--depth=1,}）
    [String.raw`git fetch \{--depth=1,}`],
    ['cp file{,.bak}'],
    ['echo {a..c}'],
    // refspec 的 glob 開頭不是 -，不可能展開成參數（真 bash：照原樣傳給 git）
    ['git fetch origin refs/heads/*:refs/remotes/origin/*'],
    ["git fetch origin 'refs/*'"],
    // case 的預設分支 *) 斷出來是單獨一個 * 的指令：git 不跟子指令共用一個詞（R28 自查：真 workflow pr-scope.yml 有這種寫法）
    ['case "$x" in a) echo A ;; *) echo other ;; esac'],
    ['shopt -s extglob\ncase "$x" in @(a|b)) echo AB ;; *) echo other ;; esac'],
    // ./* 展開出來每個都帶 ./，不可能是子指令；沒有結尾的 [ 照字面（真 bash：git 收到 [--depth=1）
    ['git add ./*'],
    ['git fetch [--depth=1 origin main'],
    // 雙引號裡的 ${…}，<(…) 照字面（真 bash 印出 <(git fetch --depth=1)）
    ['echo "${X:-<(git fetch --depth=1)}"'],
    // runner R19 P3：${…} 裡的引號包住也照字面（真 bash 只印字）；單引號裡的 $(…) 也不執行
    ["unset X; echo ${X:-'<(git fetch --depth=1 origin main)'}"],
    ['unset X; echo ${X:-"<(git fetch --depth=1 origin main)"}'],
    ["unset X; echo ${X:-'$(git fetch --depth=1)'}"],
    // runner R19：600 個詞在上限內，不是「看不出」
    // runner R23 P6：$((…))、((…)) 是算術，裡面的字不是指令（真 bash：算術錯誤，git 不會被呼叫）
    ['echo $((git fetch --depth=1 origin main))'],
    ['((git fetch --depth=1))'],
    // ((…)) 裡直接寫的 <(…)、$((…)) 裡 ${…} 的 <(…)、${…} 裡的純算術：bash 3.2 與手冊的讀法都不執行
    ['(( x = <(git fetch --depth=1) ))'],
    ['unset X; echo $(( ${X:-<(git fetch --depth=1)} ))'],
    ['echo ${X:-$((git fetch --depth=1))}'],
    ['printf "%s\\n" {0001..0600} >/dev/null'],
  ])('對照組：run: %j → 通過', (script) => {
    expect(checkoutDepthViolations(withScript(script), 'wf.yml')).toEqual([])
  })
  it.each([
    ['echo "沒有結尾', '雙引號沒有結尾'],
    ["echo 'x", '單引號沒有結尾'],
    ['echo $(ls', '$( 或 <( 沒有結尾'],
    ['echo `ls', '反引號沒有結尾'],
    ['git fetch {1..2000}', '{…} 展開超過 1000 個詞'],
  ])('斷不了詞的 run: %j → 違規（看不出會不會 shallow）', (script, why) => {
    expect(violations(withScript(script))).toContain(`run 斷不了詞（${why}）`)
  })
  it('shell: bash 的大括號展開照樣擋', () => {
    expect(violations(withScript('git fe{t..t}ch --depth=1', 'bash'))).toContain(
      'run 裡寫了會讓共用的 .git 變 shallow 的 git 指令'
    )
  })
  // runner R21 P4、R23 P5：sh 在 runner 上可能是 dash 也可能是 bash，同一段字兩種讀法結果不同——一律讀不懂
  it.each([
    ['pwsh'],
    ['python'],
    ['cmd'],
    ['${{ matrix.shell }}'],
    ['perl {0}'],
    ['sh'],
    ['/bin/sh -e {0}'],
    // runner R28 自查：-c 跑的是後面那串、不是 run:；-O、--posix 改 bash 怎麼讀；白名單外的參數都算讀不懂
    ['bash -c "git fetch --depth=1 origin main" {0}'],
    ['bash -O extglob {0}'],
    ['bash --posix {0}'],
    ['bash -o posix {0}'],
    ['bash -l {0}'],
    ['bash - {0}'],
    ['bash -o {0}'],
    ['bashx {0}'],
  ])('shell: %s → 讀不懂，違規', (shell) => {
    expect(violations(withScript('git fetch origin', shell))).toContain(
      '不是這支 gate 讀得懂的 bash——只照 bash 讀'
    )
  })
  it.each([
    ['bash'],
    ['bash -eo pipefail {0}'],
    ['/usr/bin/bash --noprofile --norc {0}'],
    ['bash --noprofile --norc -eo pipefail {0}'],
    ['bash -e -u -x {0}'],
    ['bash -o errexit -o nounset {0}'],
  ])('對照組：shell: %s → 照常讀', (shell) => {
    expect(checkoutDepthViolations(withScript('git fetch origin', shell), 'wf.yml')).toEqual([])
  })
  it.each([
    ['workflow', (yaml) => `defaults:\n  run:\n    shell: pwsh\n${yaml}`],
    [
      'job',
      (yaml) =>
        yaml.replace(
          '    runs-on: [self-hosted, jcv-code-dev-ci]\n',
          '    runs-on: [self-hosted, jcv-code-dev-ci]\n    defaults:\n      run:\n        shell: pwsh\n'
        ),
    ],
  ])('%s 層的 defaults.run.shell 不是 bash → 沒寫 shell 的 run 步驟違規', (_label, wrap) => {
    const yaml = wrap(withScript('git fetch origin'))
    expect(yaml).toContain('shell: pwsh')
    expect(violations(yaml)).toContain('不是這支 gate 讀得懂的 bash——只照 bash 讀')
  })
})

describe('shellCommands：照 bash 斷詞', () => {
  it.each([
    [
      '引號拿掉、內容留在同一個詞',
      String.raw`echo "a b" 'c d' e\ f`,
      [['echo', 'a b', 'c d', 'e f']],
    ],
    ['控制運算子切開指令', 'a; b && c || d | e & f', [['a'], ['b'], ['c'], ['d'], ['e'], ['f']]],
    ['詞首的 # 才是註解', 'echo a#b # c', [['echo', 'a#b']]],
    [
      '$(…) 另外斷，原文留在外面的詞裡',
      'echo "x$(git fetch)y"',
      [
        ['git', 'fetch'],
        ['echo', 'x$(git fetch)y'],
      ],
    ],
    [
      '重導向不切開指令',
      'git fetch &>/dev/null --depth=1',
      [['git', 'fetch', '/dev/null', '--depth=1']],
    ],
    ['反斜線換行是續行', 'git \\\n  fetch', [['git', 'fetch']]],
    ['沒加引號的 {…} 展開、加了引號的照字面', "echo {a,b} '{c,d}'", [['echo', 'a', 'b', '{c,d}']]],
    [
      'extglob 的 @(…) 整組換成 *，括號裡也另外斷一次',
      'git fetch --dep@(t)h=1',
      [['t'], ['git', 'fetch', '--dep*h=1']],
    ],
    [
      'extglob 組的結尾照 bash：跳脫、引號裡的括號不算（runner R29 P10）',
      String.raw`git fetch @(\(|'('|"("|--depth=1) origin`,
      [['('], ['('], ['('], ['--depth=1'], ['git', 'fetch', '*', 'origin']],
    ],
  ])('%s', (_label, script, expected) => {
    expect(shellCommands(script)).toEqual({ commands: expected, problems: [] })
  })
  it('${…} 裡引號包住的 } 不算結尾（真 bash：${X:-"}"} 印出 }）', () => {
    expect(shellCommands('echo ${X:-"}"}')).toEqual({
      commands: [['echo', '${X:-"}"}']],
      problems: [],
    })
  })
  it('((…)) 兩種讀法各掃一次，同一個斷不了詞的問題只報一次', () => {
    expect(shellCommands('(( x = "$(git fetch" ))').problems).toEqual([
      '雙引號沒有結尾',
      '$( 或 <( 沒有結尾',
    ])
  })
  it('here-doc 內文斷不完不算錯（bash 讀到那裡也把後面當字串）', () => {
    expect(shellCommands("cat <<'EOF'\nDon't\nEOF\necho ok")).toEqual({
      commands: [['cat'], ['echo', 'ok']],
      problems: [],
    })
  })
})

describe('braceExpand：照 bash 展開沒加引號的 {…}', () => {
  const plain = (text) =>
    braceExpand(
      text,
      Array.from(text, () => false)
    )
  // 下面每一列都跟真 bash 比過（/bin/bash 3.2 的 printf '[%s]'）
  it.each([
    ['a{b,c}d', ['abd', 'acd']],
    ['{a,b}{c,d}', ['ac', 'ad', 'bc', 'bd']],
    ['{a,{b,c}}', ['a', 'b', 'c']],
    ['{1..3}', ['1', '2', '3']],
    ['{3..1}', ['3', '2', '1']],
    ['{-1..1}', ['-1', '0', '1']],
    ['fe{t..t}ch', ['fetch']],
    ['--dep{t..t}h=1', ['--depth=1']],
    ['{g,}it', ['git', 'it']],
    ['x{,}', ['x', 'x']],
    ['{a}', ['{a}']],
    ['{a,b', ['{a,b']],
    ['{1..a}', ['{1..a}']],
  ])('%s → %j', (text, expected) => {
    expect(plain(text)).toEqual(expected)
  })
  // 補零與間隔照 bash 4+（bash 原始碼的 mkseq）。本機只有 bash 3.2（不補零、帶間隔的照字面），沒有 bash 5 實機見證；
  // 3.2 只會少展開，不可能多出 shallow 參數，所以只照 4+
  it.each([
    ['{01..03}', ['01', '02', '03']],
    ['{a..e..2}', ['a', 'c', 'e']],
    ['{10..1..-3}', ['10', '7', '4', '1']],
    ['{1..10..-3}', ['1', '4', '7', '10']],
    ['{a..c..0}', ['a', 'b', 'c']],
  ])('%s → %j', (text, expected) => {
    expect(plain(text)).toEqual(expected)
  })
  it('引號裡的逗號不算：沒有可展開的式子就照字面', () => {
    expect(braceExpand('{a,b}', [false, false, true, false, false])).toEqual(['{a,b}'])
  })
  it('開頭的 { 來自跳脫或引號：不展開（真 bash：\\{a,b} 印出 {a,b}）', () => {
    expect(braceExpand('{a,b}', [true, false, false, false, false])).toEqual(['{a,b}'])
  })
  it('展開超過上限 → null（看不出 git 收到什麼）', () => {
    expect(plain('{1..2000}')).toBeNull()
    expect(plain('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}')).toBeNull()
  })
})

describe('isShallowGitCommand', () => {
  it.each([
    [['git', 'fetch', '--depth=1'], true],
    [['git', 'fetch', '--deepen=2'], true],
    [['git', 'clone', '--shallow-exclude=v1', 'x'], true],
    [['git', 'fetch', '--unshallow'], false],
    [['git', 'repack', '--depth=250'], false],
    [['echo', 'git fetch --depth=1'], false],
    [['git', 'fetch', '--dep?h=1'], true],
    [['g?t', 'fetch', '--depth=1'], true],
    [['git', 'fe?ch', '--depth=1'], true],
    [['git', 'fetch', '--shallow-s[!x]nce=2020'], true],
    [['git', 'fetch', 'origin', 'refs/heads/*:refs/remotes/origin/*'], false],
    // R28 自查，每列都在真 bash 3.2 放了 git、fetch、--depth=1 的目錄裡展開過
    [['git', 'fetch', '--d*h=1'], true],
    [['git', 'fetch', '--dep[s-u]h=1'], true],
    [['git', 'fetch', '--dept[]h]=1'], true],
    [['git', 'fetch', '[--depth=1'], false],
    [['git', 'fetch', '--DEPTH=?'], true],
    // nocaseglob：--DEP?H=1、G?T 只有大小寫都試才比對得到（真 bash 開 nocaseglob 後展開成 --depth=1、git）
    [['git', 'fetch', '--DEP?H=1'], true],
    [['G?T', 'fetch', '--depth=1'], true],
    // [Z-a] 照字碼是 Z 到 a，含 a；先轉小寫會變成 [z-a]、什麼都比對不到（真 bash：展開成 --shallow-since=2020）
    [['git', 'fetch', '--sh[Z-a]llow-since=2020'], true],
    [['g[Z-j]t', 'fetch', '--depth=1'], true],
    [['git', 'fetch-p[Z-a]ck', '--depth=1'], true],
    [['g[!A-Z]t', 'fetch', '--depth=1'], true],
    [['git', 'fetch', '--dep[[:alpha:]]h=1'], true],
    [['git', '*'], true],
    [['*'], false],
    [['git', 'add', './*'], false],
  ])('%j → %s', (words, expected) => {
    expect(isShallowGitCommand(words)).toBe(expected)
  })
})

describe('本地 composite action（runner R7：composite 漏網）', () => {
  it('composite 裡的 shallow checkout → 違規，訊息指出呼叫鏈', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite(SHALLOW_STEP),
    })
    const r = run(dir)
    expect(r.ok).toBe(false)
    expect(r.violations.join('\n')).toContain('step[1] → ./.github/actions/x · step[0]')
  })
  it('composite 裡再呼叫另一個 composite 的 shallow checkout → 違規', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite('    - uses: ./.github/actions/y\n'),
      '.github/actions/y/action.yaml': composite(SHALLOW_STEP),
    })
    expect(run(dir).violations.join('\n')).toContain('→ ./.github/actions/y · step[0]')
  })
  it('composite 裡的 checkout 是 depth 0 → 通過', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite(FULL_STEP),
    })
    expect(run(dir).violations.filter((v) => !v.includes('SHALLOW_EXEMPT'))).toEqual([])
  })
  it('composite 互相引用（循環）不會卡住', () => {
    const dir = makeRepo({
      '.github/workflows/w.yml': callingWorkflow,
      '.github/actions/x/action.yml': composite('    - uses: ./.github/actions/x\n'),
    })
    expect(run(dir).violations.filter((v) => !v.includes('SHALLOW_EXEMPT'))).toEqual([])
  })
  it.each([
    [
      '不是 composite（node20）',
      { '.github/actions/x/action.yml': 'runs:\n  using: node20\n  main: index.js\n' },
      '不是 composite action',
    ],
    ['找不到 action.yml', {}, '找不到 action.yml'],
  ])('本地 action %s → 看不到裡面，算違規', (_, extra, message) => {
    const dir = makeRepo({ '.github/workflows/w.yml': callingWorkflow, ...extra })
    expect(run(dir).violations.join('\n')).toContain(message)
  })
  it('沒有 repo root 時遇到本地 action → 算違規（不當作沒事）', () => {
    expect(checkoutDepthViolations(callingWorkflow, 'wf.yml').join('\n')).toContain(
      '本地 action 要有 repo root'
    )
  })
})

describe('SHALLOW_EXEMPT：逐條宣告到「那一步」', () => {
  it('清單整份寫死——要加例外就得改這裡（＝要人審）', () => {
    expect(SHALLOW_EXEMPT).toEqual([
      {
        workflow: 'runner-cancel-canary.yml',
        job: 'runner-canary-preflight',
        step: 0,
        runsOn: 'ubuntu-24.04',
        reason: expect.any(String),
      },
    ])
  })
  it('例外的 runs-on 只准 ubuntu-24.04（self-hosted 不准 shallow）', () => {
    expect(
      exemptionPolicyViolations([{ workflow: 'w.yml', job: 'j', step: 0, runsOn: 'jcv-code-dev-ci' }])
    ).toEqual([expect.stringContaining('例外只能給 ubuntu-24.04')])
    expect(exemptionPolicyViolations(SHALLOW_EXEMPT)).toEqual([])
  })

  const [exempt] = SHALLOW_EXEMPT
  const exemptYaml = (runsOn, depth, extraStep = '') => {
    const base = selfHostedShallow
      .replace('  build:', `  ${exempt.job}:`)
      .replace('runs-on: [self-hosted, jcv-code-dev-ci]', `runs-on: ${runsOn}`)
      .replace('      - run: echo hi\n', `${extraStep}      - run: echo hi\n`)
    return depth === undefined ? base : withDepth(base, depth)
  }
  const runOne = (yaml) => run(makeRepo({ [`.github/workflows/${exempt.workflow}`]: yaml }))

  it('宣告的 (workflow, job, step)、runs-on 正好是宣告的字串 → 可以 shallow', () => {
    expect(runOne(exemptYaml(exempt.runsOn, 1))).toEqual({ ok: true, violations: [] })
  })
  it('同一個例外 job 多一支 shallow checkout → 那一支違規（例外不涵蓋整個 job；runner R7 E3）', () => {
    const r = runOne(
      exemptYaml(
        exempt.runsOn,
        1,
        '      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 1\n'
      )
    )
    expect(r.violations).toEqual([expect.stringContaining('step[1]')])
  })
  it('同一個 job 改跑別的 runner → 例外不適用，違規（加上宣告過期）', () => {
    const r = runOne(exemptYaml('[self-hosted, jcv-code-dev-ci]', 1))
    expect(r.ok).toBe(false)
    expect(r.violations.join('\n')).toContain('checkout must set fetch-depth: 0')
    expect(r.violations.join('\n')).toContain('SHALLOW_EXEMPT 過期')
  })
  it('別的檔案裡同名 job 不吃這個例外', () => {
    const r = run(makeRepo({ '.github/workflows/other.yml': exemptYaml(exempt.runsOn, 1) }))
    expect(r.violations.join('\n')).toContain('.github/workflows/other.yml · job')
  })
  it('宣告的步驟已經是 fetch-depth: 0 → 宣告過期，紅', () => {
    const r = runOne(exemptYaml(exempt.runsOn, 0))
    expect(r.ok).toBe(false)
    expect(r.violations).toEqual([expect.stringContaining('SHALLOW_EXEMPT 過期')])
  })
})

describe('run', () => {
  it('空目錄不是通過（沒東西可驗 = fail closed）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ckdepth-'))
    expect(run(dir).ok).toBe(false)
  })
  it('一個目錄裡混合檔案：只回報違規者，訊息帶檔名', () => {
    const dir = makeRepo({
      '.github/workflows/a.yml': withDepth(selfHostedShallow, 0),
      '.github/workflows/b.yml': selfHostedShallow,
    })
    const r = run(dir)
    expect(r.ok).toBe(false)
    expect(r.violations).toEqual([
      expect.stringMatching(/^\.github\/workflows\/b\.yml · /u),
      expect.stringContaining('SHALLOW_EXEMPT 過期'),
    ])
  })
})

describe('repo 的 .github/workflows（真檔，不是 fixture）', () => {
  it('每一步 actions/checkout 都寫了 fetch-depth: 0（宣告的例外除外），而且例外都還有效', () => {
    const r = run(WORKFLOWS)
    expect(r.violations, r.violations.join('\n')).toEqual([])
    expect(r.ok).toBe(true)
  })
  it('gate 解析出的 checkout 不是 0，而且包含已知的兩支（gate 真的看到了東西）', () => {
    // 數的是 gate 自己解析出的 checkout，不是「檔案裡有沒有某個字樣」
    const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/u.test(f))
    const ids = files.flatMap((f) =>
      checkoutIds(readFileSync(path.join(WORKFLOWS, f), 'utf8'), REPO).map((id) => `${f}:${id}`)
    )
    expect(ids.length).toBeGreaterThan(0)
    // PD-23 在 visual checkout 前加了 path detection guard，checkout 從 step 0 移到 1。
    // 仍釘住 gate 解析出的實際 checkout；另一支是唯一宣告的 canary 例外。
    expect(ids).toContain('visual-canonical-gate.yml:canonical-visual#1')
    expect(ids).toContain('runner-cancel-canary.yml:runner-canary-preflight#0')
  })
})
