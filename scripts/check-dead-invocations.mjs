#!/usr/bin/env node
// @ts-check
//
// 會被人真的執行的東西（shell script、VSCode task）不得呼叫版控裡不存在的腳本。
//
// ## 為什麼需要
//
// docs-site 於 R32 R12 退役，`sync-state.sh` / `build-docs-state.mjs` /
// `launch-docs-site.sh` 都搬進 `docs/archive/2026-Q2/`。`ai-status.sh` 當時被改成
// 有 guard 的 no-op，但**同一批的另外兩個 caller 沒被改到**：
//
//     $ bash scripts/ai-state.sh sync
//     =====================================
//          同步程式碼狀態
//     =====================================
//     bash: scripts/sync-state.sh: No such file or directory
//     $ echo $?
//     127
//
// 先印「同步程式碼狀態」橫幅、再吐 not found。exit code 本身是誠實的（127），
// **橫幅才是騙人的那一半**——它讓讀輸出的人以為同步過了。
// `.vscode/tasks.json` 的「📄 Docs Site: Launch」也還在，按下去同樣撲空。
//
// ## 有 guard 的呼叫不算違規
//
// `if [[ -f "$X" ]]; then bash "$X"; fi` 是誠實的：它知道對方可能不在，也不會假裝跑過。
// 把這種也擋掉會製造誤報，而誤報會殺掉 gate。
//
// **但反向 guard 不算 guard**：`[[ -f "$p" ]] || bash "$p"` 只在**檔案不存在時**才執行，
// 那正是要擋的東西。第一版只看「附近有沒有 -f 測試」，把它當成安全，Codex 複審當場戳破。
//
// ## 註解不是呼叫
//
// `# old: bash scripts/retired.sh` 是紀錄，不是執行。第一版會誤報它。
//
// ## 前綴不能用列舉，要 normalize
//
// 第一版把「已知的 self-dir／root 前綴」列舉在正則裡：`$ROOT_DIR/`、
// `$(dirname "${BASH_SOURCE[0]}")/`、`./`。每出現一種新 idiom 就再漏一次。
// 實測 repo 現用的至少五種：
//
//     27×  $(cd "$(dirname "${BASH_SOURCE[0]}")/…
//     21×  $ROOT_DIR/
//      7×  $(dirname "$0")/
//      5×  $(cd "$(dirname "$0")/…
//           $SCRIPT_DIR/ · $RUNTIME_ROOT/
//
// 改成先 normalize：把行內任何 self-dir／變數前綴折成單一 sentinel，
// 再讓 INVOKE_RE 只認 sentinel + 路徑。等價於「未知前綴預設要檢查」而不是「預設放行」。
//
// （注意：這**不代表**現在有真違規在逃。複驗實測全 repo `$(dirname "$0")` 的 7 個目標
// tracked 全 YES，真違規逃脫數 = 0。這是補 latent 盲點，不是修 live bypass。）
//
// ## `source` 也是執行
//
// `source x.sh` / `. x.sh` 把檔案內容拉進當前 shell——檔案不在照樣是 `No such file`。
// repo 內有約 25 個 source callsite，第一版完全看不到。
//
// ## 變數不能當成逃生口
//
// 第一版只認字面路徑，於是 `sync_script="…/sync-state.sh"` 之後 `bash "$sync_script"`
// 就完全看不見——mutation 測試當場證明它沒牙。所以會先掃**賦值**，把指向腳本的變數
// 解析出來，`bash "$VAR"` 一律當成對該路徑的呼叫。
//
// ## 變數要逐行追蹤，不能整檔建一張表
//
// 第一版先掃全檔建 `vars`，再掃呼叫——於是同一個變數被重複賦值時，
// **最後一次賦值會覆蓋整檔**：
//
//     p="$ROOT_DIR/scripts/dead.sh"   ← 這行之後的呼叫是 dead
//     bash "$p"
//     p="$ROOT_DIR/scripts/live.sh"   ← 最後一次賦值
//     bash "$p"
//
// 整檔表只留 `live.sh`，於是**第 2 行那個真違規被洗白**。反過來兩個都 dead 時，
// 第 2 行會被錯報成 `dead2.sh`——行號對、檔名錯，比漏報更誤導。
//
// 改成逐行掃：讀到賦值就更新當下值，讀到呼叫就用**那一刻**的值。
//
// Run: node scripts/check-dead-invocations.mjs

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'

/**
 * 操作元（= 真正會被跑、被載入的那個路徑）的形狀。
 *
 * 讀 `OPERAND_BODY` 的只有 `OPERAND_CAPTURE`；讀 `OPERAND_CAPTURE` 的有兩個：
 * `INVOKE_RE` 與 `ASSIGN_RE`。
 * **同一個檔案裡另外還有三份路徑／直譯器 pattern 沒有讀它**——`VSCODE_RE`
 * (`[\w./-]+`)、`VSCODE_REL_RE`（更窄的 `scripts/…`）走 JSON 不走
 * normalizePrefixes，`VAR_INVOKE_RE` 認的是 `$VAR` 不是路徑。所以這裡能講的
 * 只有「shell 的路徑操作元由這兩個 consumer 共用」，不是「整個檔案只定義一次」。
 *
 * 2026-08-28（R15 → 本輪）：曾經有第三個 consumer——「跳過旗標值」的 negative
 * lookahead。它連兩輪造出**報錯檔名**的誤報（先是裸檔名沒被 lookahead 認出來，
 * 修好之後換單引號外殼沒被認出來），這一輪把整條分離值支援拿掉了，lookahead
 * 一併消失。細節見 `INVOKE_RE` 上面那段。
 */
const OPERAND_BODY = String.raw`scripts\/[\w./-]+|[\w-]+\.(?:sh|mjs|py)`

/** 操作元（捕捉 m[1]）。sentinel 前綴由 normalizePrefixes 折出來。 */
const OPERAND_CAPTURE = String.raw`"?(?:\u0001\/)?(${OPERAND_BODY})"?`

/**
 * `bash …` / `node …` / `python3 …` / 行首的 `source` 與 `.`。
 *
 * 左界用 `(?<![\w.-])` 而不是 `\b`：`\b` 會在**檔名結尾的 `sh`** 上成立
 * （`ai-status.sh` 的 `.` 是個 word boundary），於是「某支 `.sh` + 下一個 token」
 * 只要那個 token 長得像腳本路徑又不在版控裡，就被當成「直譯器 + 操作元」。
 * 可重跑的反例：
 *
 *     bash -W ignore scripts/ai-status.sh arg.py
 *       7d863676 → ["scripts/arg.py"]   ← ai-status.sh 的 `sh` 當了直譯器，
 *                                          arg.py 只是 $1，不需要存在
 *       本輪     → []
 *
 * 這是 parent 就有的誤報，不是哪一輪帶進來的。8208 條「操作元是 tracked 腳本」
 * 的健康語料裡 parent 誤報 852 條；**只**把 parent 的這一個左界換成 lookbehind
 * （其餘一字不動）之後 0 條——單變數消去，所以那 852 條歸因得到這裡，
 * 不是「換完之後剛好也是 0」。
 * `/` 刻意留在界內，所以 `/bin/sh`、`/usr/bin/python3` 仍然是直譯器（有測試）。
 *
 * 代價寫在 `INVOKE_RE` 的「已知漏報」第 3 條：靠這個假錨點順便撿到的
 * 「一行第二個腳本路徑」不再撿得到。
 */
const INTERPRETER = String.raw`(?:(?<![\w.-])(?:bash|sh|node|python3)|(?:^|[;&|(]\s*)(?:source|\.))`

/**
 * 旗標。開頭收 `[-+]`：`bash +x scripts/GONE.sh` 是合法 shell（`+x` 是關選項），
 * 只認 `-` 會讓它隱形。
 *
 * 附加形的值 `--flag=value` 連引號一起吃。**附加形不需要猜 arity**——`=` 已經
 * 把值綁在旗標上了，不會像分離形那樣有「這個 token 是值還是操作元」的問題。
 * 兩條引號 alternative 只有在值含 shell metachar 時才做得到事（`--filter="a|b"`
 * 不加引號分支會在 `|` 斷掉、整行不匹配）；沒有它們會少抓，測試釘住兩列。
 */
const FLAG = String.raw`[-+]{1,2}[A-Za-z][\w-]*(?:=(?:"[^"\s]*"|'[^'\s]*'|[^\s;&|()]*))?|--`

/**
 * `bash scripts/x.sh` / `node "$ROOT_DIR/scripts/x.mjs"` / `python3 "$(dirname …)/x.py"`
 *
 * 判準只有一句：**直譯器之後，跳過長得像旗標的 token；第一個操作元形狀的
 * token 就是要報的那一個。**「像旗標」= 以 `-`／`+` 開頭（`--flag=value` 的
 * 值連引號一起算在旗標裡）。
 *
 * ── 為什麼不處理**分離形**的帶值旗標（`-W ignore`） ──
 * 試過兩輪，兩輪都造出**報錯檔名**的誤報：
 *
 *     62875cda 允許值是 `[A-Za-z_][\w.-]*`：
 *       bash -x GONE.sh arg.py              → ["scripts/arg.py"]     GONE.sh 被當值吃掉
 *     f565b19d 改成「值不得是操作元形狀」的 lookahead，但外殼只認 `"`：
 *       bash -e 'scripts/GONE.sh' arg.py    → ["scripts/arg.py"]     單引號操作元被當值吃掉
 *
 * 兩次都是同一個失敗模式：要跳過一個值，就得先判斷它「不是操作元」，而那個
 * 判斷每漏一種外殼／形狀，操作元就被吃掉一次，於是 gate 指著一個**不需要存在
 * 的檔**、同時把真正會炸的那支洗掉。第二次的實例是完全健康的一行——
 * `bash -e 'scripts/ai-status.sh' arg.py` 真 bash rc=0，gate 卻讓 CI 變紅。
 *
 * 分辨「這個 token 是值還是操作元」本質上需要每個直譯器的旗標 arity 表，regex
 * 猜不出來。猜錯的代價（報錯檔名 → 誤報 → gate 被關掉 → 漏報 100%）比不猜
 * （漏報一種寫法）貴，所以這裡選不猜。**下面每一條漏報都是這個選擇的帳單。**
 *
 * ── 已知漏報（可重跑；改對了下面對應的測試會變紅，先讀這段） ──
 *   1. 分離形帶值旗標，整條不支援：
 *        python3 -W ignore scripts/GONE.py      → []
 *        bash -O extglob scripts/GONE.sh        → []
 *        node -r ts-node/register scripts/GONE.mjs → []
 *      （附加形 `--flag=value` 有支援：`node --max-old-space-size=4096
 *        scripts/GONE.mjs` → ["scripts/GONE.mjs"]。附加形不必猜 arity，
 *        `=` 已經把值綁在旗標上了。）
 *   2. 單引號包住的操作元：
 *        bash 'scripts/GONE.sh'                 → []
 *      （`OPERAND_CAPTURE` 的外殼只認 `"?`。這一輪刻意沒加 `'`——加外殼是
 *        擴大匹配，屬於下一輪要單獨量的事，不夾在一個以「砍回去」為目的的
 *        改動裡。）
 *   3. 一行裡第二個腳本路徑：
 *        bash +x scripts/live.sh scripts/DEAD.sh → []
 *      7d863676 靠 `\bsh` 那個假錨點（`live.sh` 結尾的 `sh`）**意外**撿得到
 *      這一條；那個假錨點同時是它 852 條誤報的來源，收掉錨點就一起收掉了。
 *   4. 值本身長得像腳本時，只報得到值、報不到入口：
 *        node --require hook.mjs scripts/GONE.mjs → ["scripts/hook.mjs"]
 *      報出來的那個為真（node 真的會 require 它），但 GONE.mjs 漏了。
 *
 * ── 已知誤報（我量到的只有這一條；量法見 commit message） ──
 *   值是**輸出檔**、而且那個旗標排在操作元前面：
 *        python3 --output out.py scripts/GONE.py → ["scripts/out.py"]
 *   out.py 是產物、還不需要存在。7d863676 與本輪都是這個行為（62875cda 不是，
 *   它的分離值子句剛好吃掉了 out.py——那個「修好」正是第 2 段那兩個回歸的來源）。
 *   排在操作元後面不受影響：`python3 scripts/GONE.py --output build/out.py`
 *   → ["scripts/GONE.py"]。repo 現有 0 例。
 *
 * **沒有 `env …` 前綴段，是量過之後刪掉的。** R14 補過一段
 * `(?:\benv(?:\s+[A-Za-z_]\w*=\S*)*\s+)?`；R15 指出它是死碼，實測成立：
 * 這個 regex 沒有錨定，`env FOO=1 bash x.sh` 本來就會從 `bash` 開始匹配，
 * 而 env 段唯一的下一步就是直譯器 alternative，所以任何「用得到 env 段」的匹配
 * 都存在一個從直譯器起頭、捕捉群完全相同的子匹配。
 *
 * 量法不能用「gate 全綠」——gate 沒事時只印一行 OK，拿它當 byte-identical 的
 * 證據等於什麼都沒比。實際比的是**匹配本身**：把 env 段加回去，整個 repo 的
 * tracked shell 逐檔跑 INVOKE_RE，起訖位置與捕捉群逐筆相同（本輪重新量過，
 * 數字見 commit message）。留著只是裝飾，而裝飾會讓下一個讀的人以為 env
 * 這條路徑有被守。
 *
 * （同理，`bash -c` 例外也是 R14 量過之後刪掉的：拿掉它 48/48 仍全綠。
 * 真的匹配得到的 `bash -c "scripts/x.sh"` 確實會執行那個路徑，標出來是對的。）
 */
const INVOKE_RE = new RegExp(`${INTERPRETER}(?:\\s+(?:${FLAG}))*\\s+${OPERAND_CAPTURE}`, 'gmu')

/** VSCode task 的 `${workspaceFolder}/scripts/x.sh` */
const VSCODE_RE = /\$\{workspaceFolder\}\/([\w./-]+)/gu

/** VSCode task 也可能寫成 cwd 相對：`"command": "bash scripts/x.sh"`。 */
const VSCODE_REL_RE = /"command"\s*:\s*"(?:bash|sh|node|python3)\s+(?:\.\/)?(scripts\/[\w./-]+)/gu

/** `x="…/foo.sh"` / `local x=…` —— 把指向腳本的變數解析成路徑。 */
const ASSIGN_RE = new RegExp(
  String.raw`^\s*(?:local\s+|declare\s+)?([A-Za-z_][\w]*)=\s*` + OPERAND_CAPTURE + String.raw`\s*$`,
  'u'
)

/**
 * `bash "$VAR"` —— 透過變數的呼叫。
 *
 * 直譯器那一段**引用** `INTERPRETER` 而不是再抄一份：抄一份的話上面那個左界
 * 只會改到 `INVOKE_RE` 一半，`run_me.sh "$v"` 會繼續被當成「直譯器 + 變數」。
 * 引用前後兩者的 `.source` 逐字相同（除了刻意改掉的左界），本輪量過。
 */
const VAR_INVOKE_RE = new RegExp(`${INTERPRETER}\\s+"?\\$\\{?([A-Za-z_][\\w]*)\\}?"?`, 'gmu')

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })

/**
 * 呼叫前 4 行內有對同一個檔名做 `-f` / `-x` 測試 = 誠實的 guard。
 *
 * **反向 guard 不算**：`[[ -f "$p" ]] || bash "$p"` 的 `||` 讓呼叫只在**缺檔時**發生，
 * 那正是要擋的東西。同理 `[[ ! -f … ]] &&`。兩者都在同一行時直接判定為未 guard。
 */
function isGuarded(lines, lineIdx, basename) {
  const here = lines[lineIdx] ?? ''
  if (/\[\[?\s*!?\s*-[fxes]\s/u.test(here)) {
    const inverted = /\]\]?\s*\|\|/u.test(here) || /\[\[?\s*!\s*-[fxes]\s/u.test(here)
    if (inverted) return false
  }
  const from = Math.max(0, lineIdx - 4)
  return lines.slice(from, lineIdx + 1).some((l) => {
    if (!/\[\[?\s*-[fxes]\s/u.test(l) || !l.includes(basename)) return false
    // `[[ -f X ]] || cmd` 與 `[[ ! -f X ]] && cmd` 都是反向，不算 guard
    return !/\]\]?\s*\|\|/u.test(l)
  })
}

/**
 * 把 self-dir／root 前綴折成 sentinel，讓下游只要認一種形狀。
 * 列舉式白名單每漏一種 idiom 就多一個盲點，所以這裡走「折疊」而不是「列舉」。
 */
const PREFIX_SENTINEL = '\u0001/'
const DIR_TOKEN = '\u0002'
function normalizePrefixes(text) {
  return (
    text
      // 1) 先折最內層的 $(dirname …) —— 它可能被 $(cd … && pwd) 包住，
      //    所以要先變成不含括號的 token，外層才有辦法比對。
      .replace(/\$\(dirname[^()]*\)/gu, DIR_TOKEN)
      // 2) $(cd "<token>/.." && pwd)/  ——  repo 用最多的一種（27×）
      .replace(new RegExp(`\\$\\(\\s*cd\\s+[^()]*${DIR_TOKEN}[^()]*\\)\\/`, 'gu'), PREFIX_SENTINEL)
      // 3) 沒被 cd 包住的： $(dirname "$0")/
      .replace(new RegExp(`${DIR_TOKEN}"?\\/`, 'gu'), PREFIX_SENTINEL)
      // 4) $ROOT_DIR/ ${ROOT_DIR}/ $SCRIPT_DIR/ $here/ …任何指向目錄的變數
      //
      // 2026-08-25 校準：原本只認大寫 `[A-Z_][A-Z0-9_]*`。跑十種前綴 idiom 的
      // 校準（每種插一個指向不存在腳本的呼叫，看 gate 抓不抓）9/10 通過，
      // **只有小寫變數漏檢**：`here=$(dirname "$0"); bash "$here/gone.sh"`。
      // repo 現有 0 個實例，所以是 latent hole 不是 live bypass——但慣例是慣例，
      // 下一支腳本用小寫就穿過去了。
      .replace(/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\//gu, PREFIX_SENTINEL)
      // 5) ./
      .replace(/(^|[\s"'])\.\//gmu, `$1${PREFIX_SENTINEL}`)
  )
}

/** 去掉行內註解——`# old: bash scripts/retired.sh` 是紀錄，不是執行。 */
function stripComments(text) {
  return text
    .split('\n')
    .map((l) => {
      const i = l.search(/(?:^|\s)#/u)
      if (i < 0) return l
      const before = l.slice(0, i)
      // 引號內的 # 不是註解（粗略但夠用：偶數個引號才算在引號外）
      const q = (before.match(/["']/gu) || []).length
      return q % 2 === 0 ? before : l
    })
    .join('\n')
}

/**
 * 掃描範圍。**匯出**是為了讓「掃什麼就要被什麼觸發」那條 CI witness
 * 從這裡取得掃描集合，而不是在測試裡再抄一份——抄一份就會漂，
 * 而漂掉的那一半正是 gate 不存在的那一半。
 *
 * `ops/` 與 `deploy/` 底下的 shell 一樣會被人執行。
 */
export const SHELL_ROOTS = ['scripts/', 'ops/', 'deploy/']
export const TASKS_FILE = '.vscode/tasks.json'

/** @param {string} file */
export function isInScanScope(file) {
  return (
    (SHELL_ROOTS.some((r) => file.startsWith(r)) && file.endsWith('.sh')) || file === TASKS_FILE
  )
}

export function collectDeadInvocations({ trackedFiles, readText }) {
  const tracked = new Set(trackedFiles)
  const out = []

  for (const file of trackedFiles) {
    const isShell = SHELL_ROOTS.some((r) => file.startsWith(r)) && file.endsWith('.sh')
    const isTasks = file === TASKS_FILE
    if (!isShell && !isTasks) continue

    const raw = readText(file)
    const text = isTasks ? raw : normalizePrefixes(stripComments(raw))
    const lines = text.split('\n')
    if (!isTasks) {
      // 逐行掃：賦值更新當下值，呼叫用那一刻的值（見檔頭「變數要逐行追蹤」）。
      const vars = new Map()
      lines.forEach((line, idx) => {
        const a = ASSIGN_RE.exec(line)
        if (a) {
          vars.set(a[1], a[2].includes('/') ? a[2] : `scripts/${a[2]}`)
          return
        }
        VAR_INVOKE_RE.lastIndex = 0
        for (const m of line.matchAll(VAR_INVOKE_RE)) {
          const target = vars.get(m[1])
          if (!target || tracked.has(target)) continue
          const basename = target.slice(target.lastIndexOf('/') + 1)
          if (isGuarded(lines, idx, basename) || isGuarded(lines, idx, m[1])) continue
          out.push({ file, line: idx + 1, target, via: m[1] })
        }
      })
    }

    if (isTasks) {
      // VSCode task 也可能寫成 cwd 相對：`"command": "bash scripts/x.sh"`
      VSCODE_REL_RE.lastIndex = 0
      for (const m of text.matchAll(VSCODE_REL_RE)) {
        if (tracked.has(m[1])) continue
        out.push({ file, line: text.slice(0, m.index ?? 0).split('\n').length, target: m[1] })
      }
    }

    const re = isTasks ? VSCODE_RE : INVOKE_RE
    re.lastIndex = 0

    for (const m of text.matchAll(re)) {
      const raw = m[1]
      const target = raw.includes('/') ? raw : `scripts/${raw}`
      if (tracked.has(target) || tracked.has(raw)) continue
      const lineIdx = text.slice(0, m.index ?? 0).split('\n').length - 1
      const basename = target.slice(target.lastIndexOf('/') + 1)
      if (!isTasks && isGuarded(lines, lineIdx, basename)) continue
      out.push({ file, line: lineIdx + 1, target })
    }
  }
  return out
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-dead-invocations.mjs')
if (isMain) {
  const trackedFiles = git(['ls-files', '-z']).split('\0').filter(Boolean)
  const dead = collectDeadInvocations({ trackedFiles, readText: (f) => readFileSync(f, 'utf8') })

  if (dead.length === 0) {
    console.log(
      '[check-dead-invocations] OK — shell script 與 VSCode task 呼叫的腳本都在版控裡（或有存在性 guard）。'
    )
    process.exit(0)
  }

  console.error('[check-dead-invocations] FAIL — 有人會按下去、但對方不存在：\n')
  for (const d of dead) {
    console.error(`  ${d.file}:${d.line}  ->  ${d.target}${d.via ? `（經變數 $${d.via}）` : ''}`)
  }
  console.error(
    '\n改法二選一：把 caller 拿掉／改指真的那支，或包一層 `[[ -f … ]]` 並在 else 分支講實話。\n' +
      '無 guard 的呼叫會印出橫幅、吐 not found，然後 exit 0——呼叫端看到的是成功。'
  )
  process.exit(1)
}
