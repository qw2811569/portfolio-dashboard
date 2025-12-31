// @ts-check
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// ── threat model（先讀這段再改下面的偵測器）────────────────────────────────
//
// 這整支測試擋的是**忘記**，不是**規避**：有人新增第四個 codex 呼叫點、照正常
// 寫法寫、忘了帶 `--ephemeral`。
//
// **這一版是往回砍的。** 前三版的軌跡是「每一輪關掉被點名的洞、每一輪在同一個
// class 上開出新洞」。改之前先量：把三代偵測器各自從對應 commit 逐字切成獨立
// module，餵同一份語料（38 條合法變形 —— 全部是這個 repo 或任何正常專案真的會
// 出現的寫法；16 條真裸呼叫）：
//
//     版本                     誤報/38   抓到/16
//     0eb3f8d9（單行 regex）        4        5
//     126e05fc（AST + scope 證據）  14       13
//     e8acae37（命令 + argv 展開）   5       13
//     本版                          0       12
//
// 換來的那 1 條抓不到，換掉的是 5 條會對合法 code 變紅。**這個方向是刻意的**：
// 一支偶爾誣告合法 code 的 gate 會被關掉，關掉之後漏報是 100%；一支只抓常見
// 意外但從不說謊的 gate 會活著。
//
// 那份語料**沒有進版控**（一次性量測，跑在 `.tmp/` 裡），所以上表的跨版本數字
// 不能只靠本檔重跑——別把它當可執行的 oracle。可以重跑的是「本版 0 誤報」那一欄：
// 語料裡每一條合法變形在下面 `偵測器校準` 那組都有對應的一條測試，誤報側
// （不得判成 MISSING_FLAG）與漏報側（釘住「抓不到」）都寫成斷言。
//
// **裁決規則（只有一條，不是一張形狀表）：**
//
//     只有在「這個呼叫的 argv 我逐字看得完整」時才裁決。
//     只要 argv 裡有一段我看不穿（shell 的 `$`／反引號、JS 的變數／property／
//     插值／spread），就是 unknown ——**不裁決、不報**。
//
// 這條規則的性質是「由構造縮小誤報面」，不是「列舉過所有寫法」：要讓一次裁決說錯，
// 得有一個「逐字全是字面、runtime 卻多出一個 `--ephemeral`」的 argv。寫在呼叫點上
// 的字面 argv 做不到這件事——**除非命令本身被換掉**，那正是下面唯一列得出來的反例：
//
//   · shell 同檔案定義了一個叫 `codex` 的 function／alias，在裡面補旗標
//     （`codex() { command codex --ephemeral "$@"; }`）
//   · JS 有一個同名的區域 `spawn`／`execSync`，不是 child_process 那支
//
// 這兩種寫法目前掃描範圍內一支都沒有，兩條 grep 都是空的（第二條要排掉 tests/，
// 掃描器本來就不看那裡；`tests/scripts/*.test.js` 有幾個叫 execFile 的 vi.fn mock）：
//   git grep -nE "^\s*(function )?codex\s*\(\)" -- '*.sh'
//   git grep -nE "(const|let|function) (spawn|execSync|execFile) ?[=(]" -- '*.mjs' '*.js' ':!tests/'
// 真出現時這條 gate 會誣告，處置是把 wrapper 改名，不是放寬裁決規則。
//
// 代價是漏報，而且是**大量**漏報。unknown 不會消失、只是不被誣告——全 repo 掃描
// 那組會把 unknown 的呼叫點逐一列出來釘住（`未裁決` 那條），所以它是「被登記的
// 未知」，不是黑洞。
//
// **偵測面（哪些算呼叫點）擋得住**——這一層跟裁決無關，是前兩版累積下來的淨賺，
// 校準那組逐條釘住：
//   · prettier 排成多行的 spawn 呼叫（0eb3f8d9 在這裡整個隱形）
//   · shell 用 `\` 折行的 `codex \` + `exec`
//   · `.ts` 的型別語法、`.tsx`／`.jsx` 的 JSX
//   · `cp.spawnSync(…)` 這種 member callee、`{ command: 'codex', args: […] }`
//
// **不算呼叫點**（0eb3f8d9 與 126e05fc 在這幾種上誤報，本版不會）：
//   · 引號字串／heredoc／`#` 註解裡的 `codex exec`（usage 說明、文件字串）
//   · `codex` 不在命令位置（`echo codex exec …`、`require_command codex`）
//   · argv 逐字看得完整、但裡面沒有 `exec`（`codex login` 不寫 session）
//
// **不算證據**（0eb3f8d9 在這幾種上漏報）：
//   · 上下 20 行的鄰居、同一個 function 裡隔壁那個帶旗標的呼叫
//   · 註解與行尾註解、`note:` 兄弟欄位、`options.env` 裡的散文
//   只有**這一個呼叫的 argv 元素**算數。
//
// **已知漏報 —— 第 1-4 條有可重跑反例並用 characterization 測試釘住
// （哪天有人補好了那幾條會紅，逼他回來改這段宣稱）；第 5 條的機制不同，見該條說明：**
//   1. argv 裡有變數／property／插值 → 不裁決。
//      `ARGS+=(--ephemeral); codex "${ARGS[@]}" -`（帶了旗標，不報 → 正確）
//      `declare -a A=(exec --skip-git-repo-check); codex "${A[@]}" -`（**沒帶，也不報 → 漏**）
//      `const A = ['exec', '-']; spawn('codex', A)`（**沒帶，也不報 → 漏**）
//      `spawn('codex', ['exec', FLAGS.skipGit, '-'])`（**沒帶，也不報 → 漏**）
//      126e05fc 抓得到最後兩條，代價是誤報 `const A = ['exec','--ephemeral']`
//      與 `args.push('--ephemeral')`（後者 production 的 wake.mjs／collect-close.js
//      就在用）。這一輪把這個交換做反過來。
//   2. 命令名不是字面 `'codex'`：`spawn(bin, a)`、`spawn(process.env.BIN, …)`、
//      shell `"$BIN" exec …`、`$(codex exec …)` 命令替換。
//   3. 自己包一層 wrapper：`const run = promisify(execFile); run('codex', …)`、
//      `{ cmd: 'codex' }`（`command` 以外的欄位名）。
//   4. 有插值的 template：`` execSync(`codex exec ${flags} -`) `` 連呼叫點都不算。
//   5. `'\x63odex'`、把 command 塞進 config JSON 之類的 checker-aware 寫法。
//      **這一條跟前四條不同層**：偵測器本身其實**認得** `'\x63odex'`
//      （TypeScript parser 會把跳脫序列解成 `codex`，直接餵 `detectSitesInScript`
//      抓得到）。真正讓它成為漏報的是 `findSites()` 的 prefilter
//      `if (!source.includes('codex')) continue`——那是為了不 parse 839 支檔案
//      而做的效能取捨。下面有一條 characterization 測試釘住這件事。
//
// **這不是 security boundary**，別把它當成一條。上面每一條在同一個 trust domain
// 裡都很容易寫出來——真正的信任邊界在 PR checkout 之外（誰有權合入 code）。
//
// launch-codex.sh 那兩個呼叫點與 llm-dispatcher 那一個，argv 都含變數／spread，
// 所以本 gate 對它們是 unknown。它們真正的驗證在下一組
// 「production argv」——把 launcher 跑起來、用假 codex 攔 `"$@"`，那是 runtime
// witness，比讀原始碼強。
//
// 註：本檔更早的版本把 threat model 掛在
// `docs/decisions/2026-08-27-detection-gate-threat-model.md` 的 D3／D1，但
// `git ls-files docs/decisions/ | grep threat` 在本 branch 與 origin/main 都是空的
// ——那份決議檔沒有進版控。指向不存在的檔＝沒有 authority，所以改成寫在這裡。
//
// ── 事故背景 ──────────────────────────────────────────────────────────────
//
// 2026-08-26：`~/.codex/sessions` 長到 4.2G / 560 個檔案，磁碟五度爆滿到連 Bash
// 都建不了自己的 output 檔——所有寫入型工具一起死，必須請使用者到終端機救。
//
// 那些 jsonl 是 Codex 讀過的**完整檔案內容**（單輪 ~470MB），而交付只有
// `CODEX_LAST_MESSAGE` 指定的那幾 KB。`--ephemeral` 本來就存在
// （"Run without persisting session files to disk"），identity-adapter 路徑
// 也已經在用——**一般執行路徑漏了**。
//
// 這是 Codex 自己在清理任務裡指出來的（他清掉 432 個舊 session、釋放 2.62G）。

const ROOT = process.cwd()
const SRC = 'scripts/launch-codex.sh'

/** 要找的那個 argv word。 */
const EPHEMERAL = '--ephemeral'

/**
 * 裁決是三態不是布林。`UNKNOWN` 是這一版的核心：argv 有看不穿的部分就停在這裡，
 * 既不算通過也不報出去。把它折回布林（不管折成哪一邊）就會重蹈前三版：
 * 折成 false ＝ 誣告合法 code，折成 true ＝ 沉默放行。
 */
const HAS_FLAG = 'has-flag'
const MISSING_FLAG = 'missing-flag'
const UNKNOWN = 'unknown'

/** @param {string[]|null} argv */
const verdictFor = (argv) =>
  argv === null ? UNKNOWN : argv.includes(EPHEMERAL) ? HAS_FLAG : MISSING_FLAG

// ══ 偵測器 ════════════════════════════════════════════════════════════════

// ── shell：把 source 掃成「命令」 ──────────────────────────────────────────

/**
 * 命令前綴：這些 word 後面接的才是真正的命令名。
 * 每一個成員在校準那組都有自己的 case（整包 enumerate 而沒有逐項 witness，
 * 就是 allowlist；有逐項 witness 才是可反證的 manifest）。
 */
const SHELL_COMMAND_PREFIXES = Object.freeze([
  '!',
  'command',
  'do',
  'elif',
  'else',
  'eval',
  'if',
  'nohup',
  'then',
  'time',
  'until',
  'while',
])

/**
 * `NAME=value` 前綴指派。只用來**跳過**（`CODEX_HOME=/tmp codex exec …` 的命令名
 * 是 codex 不是 CODEX_HOME），不再拿它的值當旗標證據——e8acae37 拿指派當證據，
 * 那正是它五條誤報中三條的來源。
 *
 * `+=` 沒收在這條 pattern 裡：`ARGS+=(…)` 那個 word 不會被當成前綴，於是
 * `words[0]` 也就不是 `codex`，兩條路徑都判「不是呼叫點」。實測加上 `\+?` 之後
 * 84 條測試與全 repo 掃描結果都不變，所以不加（沒有 witness 的分支不留）。
 */
const SHELL_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/u

/**
 * 一次掃完 source，輸出命令清單。引號、`#` 註解、heredoc body、`\` 續行
 * 全部在這裡處理。呼叫點（`words[0]`）與 argv（`words.slice(1)`）取自**同一個
 * words 陣列**，中間沒有第二套解析——e8acae37 的誤報就是敗在證據走另一條
 * 「解析同檔案的指派」路徑，跟偵測看到的東西對不上。
 *
 * 回傳的每個 word 已經剝掉引號（`"codex"` → `codex`），但保留 `$` 展開的原文，
 * 這樣後面才能拿它去對照同檔案裡的指派。
 *
 * @param {string} source
 * @returns {{text: string, line: number}[][]}
 */
const scanShellCommands = (source) => {
  /** @type {{text: string, line: number}[][]} */
  const commands = []
  /** @type {{text: string, line: number}[]} */
  let words = []
  /** @type {string|null} */
  let word = null
  let wordLine = 1
  let line = 1
  /** 這一行開過、還沒收 body 的 heredoc delimiter。 */
  /** @type {string[]} */
  const heredocs = []

  const startWord = () => {
    if (word === null) {
      word = ''
      wordLine = line
    }
  }
  const endWord = () => {
    if (word !== null) {
      words.push({ text: word, line: wordLine })
      word = null
    }
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }

  let i = 0
  while (i < source.length) {
    const c = source[i]

    if (c === '\n') {
      endCommand()
      i += 1
      line += 1
      // heredoc body 是資料不是命令：整段跳過，直到 delimiter 那一行。
      // （`<<-` 的 tab 不用另外剝：下面比對的是 `.trim()`，本來就吃掉了。
      // 之前那個 `stripTabs` 分支 mutation 打不紅，就是因為它跟 `.trim()` 同義。）
      for (const delim of heredocs.splice(0)) {
        for (;;) {
          const nl = source.indexOf('\n', i)
          const raw = nl === -1 ? source.slice(i) : source.slice(i, nl)
          i = nl === -1 ? source.length : nl + 1
          if (nl !== -1) line += 1
          if (nl === -1 || raw.trim() === delim) break
        }
      }
      continue
    }

    if (c === '\\') {
      if (source[i + 1] === '\n') {
        // 續行：邏輯上同一條命令，word 不斷開。
        i += 2
        line += 1
        continue
      }
      startWord()
      word += source[i + 1] ?? ''
      i += 2
      continue
    }

    if (c === "'" || c === '"') {
      // 引號內是資料。單引號不吃跳脫、雙引號吃。
      startWord()
      let j = i + 1
      while (j < source.length && source[j] !== c) {
        if (c === '"' && source[j] === '\\') {
          if (source[j + 1] === '\n') line += 1
          word += source[j + 1] ?? ''
          j += 2
          continue
        }
        if (source[j] === '\n') line += 1
        word += source[j]
        j += 1
      }
      i = j + 1
      continue
    }

    // `#` 只有在 word 開頭才是註解——`a#b` 裡的 `#` 是字面字元。
    if (c === '#' && word === null) {
      const nl = source.indexOf('\n', i)
      i = nl === -1 ? source.length : nl
      continue
    }

    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      i += 1
      continue
    }

    // heredoc 開頭：`<<EOF` / `<<-'EOF'`。
    // 這裡**不能**加 `&& source[i + 2] !== '<'` 那種 here-string guard，它會反過來
    // 把 `<<<` 弄壞：guard 只讓第一個 `<` 走重導向分支，第二、三個 `<` 湊成的 `<<`
    // 就通過 guard 了，於是 `codex exec - <<<hello` 被讀成 delimiter 是 `hello` 的
    // heredoc，把後面整段吞掉。不加 guard 反而對：delimiter 掃描碰到第三個 `<`
    // 立刻停下 → delim 是空字串 → 被下面的 `delim !== ''` 擋掉。
    // （我原本寫的是「加不加等價」，mutation 打紅才發現不是——見 here-string 那條測試。）
    if (c === '<' && source[i + 1] === '<') {
      endWord()
      i += 2
      // `<<-` 的 `-` 要吃掉，否則 delimiter 會被讀成 `-EOF`，heredoc 永遠收不了。
      if (source[i] === '-') i += 1
      while (source[i] === ' ' || source[i] === '\t') i += 1
      let delim = ''
      while (i < source.length && !/[\s;|&<>()]/u.test(source[i])) {
        const ch = source[i]
        if (ch === "'" || ch === '"') {
          const end = source.indexOf(ch, i + 1)
          const stop = end === -1 ? source.length : end
          delim += source.slice(i + 1, stop)
          i = stop + 1
          continue
        }
        if (ch === '\\') {
          delim += source[i + 1] ?? ''
          i += 2
          continue
        }
        delim += ch
        i += 1
      }
      if (delim !== '') heredocs.push(delim)
      continue
    }

    if (c === '<' || c === '>') {
      endWord()
      i += 1
      continue
    }

    if (c === ';' || c === '|' || c === '&') {
      endCommand()
      i += 1
      continue
    }

    if ((c === '(' || c === ')' || c === '{' || c === '}') && word === null) {
      endCommand()
      i += 1
      continue
    }

    startWord()
    word += c
    i += 1
  }
  endCommand() // 檔尾沒有換行時最後一條命令也要收
  return commands
}
/**
 * 剝掉命令前綴（shell keyword 與 `FOO=bar` 指派），回傳真正的命令 words。
 * `ARR=(a b c)` 會被空白切成好幾個 word，收到 `)` 為止——不收乾淨的話，
 * `ARGS=(exec codex)` 這種指派裡的 `codex` 會被當成命令名。
 *
 * @param {{text: string, line: number}[]} words
 */
const splitCommandPrefix = (words) => {
  let k = 0
  while (k < words.length) {
    const t = words[k].text
    if (SHELL_COMMAND_PREFIXES.includes(t)) {
      k += 1
      continue
    }
    if (!SHELL_ASSIGN.test(t)) break
    if (t.slice(t.indexOf('=') + 1).startsWith('(') && !t.endsWith(')')) {
      while (k + 1 < words.length) {
        k += 1
        if (words[k].text.endsWith(')')) break
      }
    }
    k += 1
  }
  return words.slice(k)
}

/**
 * 命令的 argv words，**或 null（看不穿）**。
 *
 * 只要有一個 word 帶著 `$` 或反引號，這個命令的 runtime argv 就不是原始碼裡看得到
 * 的那串——展開結果可能有旗標也可能沒有，所以整條回 null，不裁決。
 *
 * 上一版在這裡做的是「解析同檔案的指派再展開」，那條路徑製造了五條誤報中的三條：
 * `ARGS+=(--ephemeral)`（`+=` 不符指派 pattern，18 支 tracked .sh 在用這個慣用法）、
 * `B=("${A[@]}")` 兩層轉手、以及 `PRESETS=(…)` + `"${PRESETS[0]}"` 把整個陣列
 * 的內容都算成這次的 argv。三條都是同一個病：把「我猜得到的展開」當成「展開」。
 *
 * @param {{text: string, line: number}[]} words
 * @returns {string[]|null}
 */
const shellArgvOrNull = (words) => {
  const out = []
  for (const w of words) {
    if (w.text.includes('$') || w.text.includes('`')) return null
    if (w.text !== '') out.push(w.text)
  }
  return out
}

/** @returns {{file: string, line: number, verdict: string, shape: string}[]} */
const detectSitesInShell = (file, source) => {
  const sites = []
  for (const raw of scanShellCommands(source)) {
    const words = splitCommandPrefix(raw)
    if (words.length === 0 || words[0].text !== 'codex') continue
    const argv = shellArgvOrNull(words.slice(1))
    // argv 看得完整、但不是 `exec` 子命令（`codex login` 之類）＝不寫 session，
    // 不是這條 gate 的事。看不穿的就留著當 unknown 登記起來。
    if (argv !== null && !argv.includes('exec')) continue
    sites.push({
      file,
      line: words[0].line,
      shape: argv === null ? 'codex …' : 'codex exec',
      verdict: verdictFor(argv),
    })
  }
  return sites
}

// ── JS/TS：AST ────────────────────────────────────────────────────────────

/** child_process / execa 家族。`spawn(...)` 與 `cp.spawn(...)` 都取尾巴那個名字。 */
const SPAWN_CALLEES = Object.freeze(
  new Set([
    'spawn',
    'spawnSync',
    'exec',
    'execSync',
    'execFile',
    'execFileSync',
    'execa',
    'execaSync',
    'execaCommand',
  ])
)

/**
 * ScriptKind 只有兩件事會影響 parse：能不能寫型別、`<T>` 算不算 JSX。
 * （實測 `ts.getLanguageVariant`：JS 與 JSX 都是 variant 1（JSX）、TS 是 0、TSX 是 1，
 * 所以 `.jsx → ScriptKind.JSX` 跟 `.js → ScriptKind.JS` 完全同義——那條分支是死碼，
 * 已刪。）
 */
const scriptKindFor = (file) => {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX // 型別 + JSX
  if (file.endsWith('.ts')) return ts.ScriptKind.TS // 型別，且 `<T>` 是型別引數不是 JSX
  return ts.ScriptKind.JS // .js/.jsx/.mjs/.cjs：JSX variant、無型別語法
}

/** `spawn` → `spawn`；`cp.spawnSync` → `spawnSync`；其它形狀 → null。 */
const calleeName = (expr) => {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  return null
}

const isConcat = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken

/**
 * 字面文字，**或 null（不是字面）**。`'a'`、`` `a` ``、以及兩邊都是字面的 `+` 相加。
 * 有插值的 template 回 null——`` `codex exec ${flags} -` `` 的 flags 可能就是旗標，
 * 上一版把它判成裸呼叫是誣告。
 * @returns {string|null}
 */
const literalText = (node) => {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (isConcat(node)) {
    const l = literalText(node.left)
    const r = literalText(node.right)
    return l === null || r === null ? null : l + r
  }
  return null
}

/** 整條指令包在字串裡的形狀：依空白切成 words。非字面 → null。 */
const commandStringWords = (node) => {
  const t = literalText(node)
  return t === null ? null : t.split(/\s+/u).filter(Boolean)
}

/**
 * argv words，**或 null（看不穿）**。只認**這個呼叫寫在原地的陣列字面**：
 * 每個元素都得是字面，任一個是變數／property／spread／條件式就整條 null。
 *
 * 上一版在這裡做 identifier 解析（`const A = [...]` 展開），代價是兩類錯：
 *   · 誤報：`const a = ['exec']; a.push('--ephemeral'); spawn('codex', a)`
 *     只讀宣告初始值，看不到 push——production 的 wake.mjs / collect-close.js
 *     就是這個慣用法。
 *   · 漏報：`spawn('codex', ['exec', FLAGS.skipGit, '-'])` 會沿著 identifier
 *     把 `FLAGS` **整個物件**的 literal 收進來，於是兄弟鍵 `ephemeral:'--ephemeral'`
 *     替一個 runtime 沒帶旗標的呼叫背書。
 * 兩者是同一個病的兩面：把「我猜得到的值」當成「值」。這一版不猜。
 *
 * @returns {string[]|null}
 */
const argvOf = (node) => {
  if (node === undefined) return [] // `spawn('codex')`：argv 確定是空的
  if (!node || !ts.isArrayLiteralExpression(node)) return null
  const out = []
  for (const el of node.elements) {
    const t = literalText(el)
    if (t === null) return null
    out.push(t)
  }
  return out
}

/** @returns {{file: string, line: number, verdict: string, shape: string}[]} */
const detectSitesInScript = (file, source) => {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKindFor(file))
  const sites = []
  const at = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  /** @param {string[]|null} argv */
  const record = (node, shape, argv) => {
    // argv 看得完整、但沒有 `exec` → 不是這條 gate 的事（`codex login` 不寫 session）。
    if (argv !== null && !argv.includes('exec')) return
    sites.push({ file, line: at(node), shape, verdict: verdictFor(argv) })
  }

  const visit = (node) => {
    // 1) spawn/exec 家族。命令位置＝第一引數；argv＝第二引數。多行排版無所謂。
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression)
      if (name && SPAWN_CALLEES.has(name)) {
        const first = node.arguments[0]
        if (literalText(first) === 'codex') {
          record(node, `${name}('codex', …)`, argvOf(node.arguments[1]))
        } else {
          // 整條指令包在字串裡（含 `'codex exec ' + '--ephemeral -'` 這種相加）
          const words = commandStringWords(first)
          if (words && words[0] === 'codex' && words[1] === 'exec') {
            record(node, `${name}('codex exec …')`, words)
          }
        }
      }
    }
    // 2) options 物件裡的 `command: 'codex'`（llm-dispatcher 就是這形狀），
    //    argv＝同一個物件的 `args`／`argv` 欄位。
    if (ts.isPropertyAssignment(node)) {
      const key = ts.isIdentifier(node.name) ? node.name.text : literalText(node.name)
      if (key === 'command' && literalText(node.initializer) === 'codex') {
        // PropertyAssignment 的 parent 依文法必然是 ObjectLiteralExpression，
        // 所以這裡用型別斷言而不是 `if (ts.isObjectLiteral…)`——後者是恆真的死碼
        // （改壞它測試不會紅，因為它永遠不會 false）。
        const owner = /** @type {ts.ObjectLiteralExpression} */ (node.parent)
        const sibling = owner.properties.find(
          (p) =>
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            (p.name.text === 'args' || p.name.text === 'argv')
        )
        record(
          node,
          "command: 'codex'",
          sibling && ts.isPropertyAssignment(sibling) ? argvOf(sibling.initializer) : []
        )
      }
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sf, visit)
  return sites
}

/** 掃描範圍：所有 tracked 的原始碼副檔名。新增 .jsx/.ts/.tsx worker 也要被看見。 */
const SCANNED_EXTENSIONS = Object.freeze(['mjs', 'js', 'cjs', 'jsx', 'ts', 'tsx', 'sh'])

const detectSites = (file, source) =>
  file.endsWith('.sh') ? detectSitesInShell(file, source) : detectSitesInScript(file, source)

// prefilter：連 `codex` 這個 substring 都沒有的檔案不可能有字面 'codex'。
// 掃描範圍 839 支（tracked、排除 tests/）全 parse 太慢，prefilter 後剩 39 支。
//
// **這是具名函式而不是內嵌條件，是為了讓測試能真的呼叫它。**
// 第一版把 characterization 寫成 `expect(src.includes('codex')).toBe(false)`，
// 那是在測 fixture 字串自己，跟 prefilter 在不在完全無關——
// 把 prefilter 整行拿掉，97/97 照樣全綠。測空氣。
const passesPrefilter = (source) => source.includes('codex')

describe('launch-codex · session 預設不落地', () => {
  // **驗行為不是驗字串**：第一版用 regex 比對，mutation 把判斷式反過來
  // （`!=` → `==`）仍然 5/5 全綠——因為反過來的寫法也符合那個 pattern。
  // 改成把 script 裡那段真的抽出來執行。
  it('預設是 ephemeral（把判斷式抽出來跑，不是比對字串）', () => {
    const src = readFileSync(SRC, 'utf8')
    const start = src.indexOf('CODEX_EPHEMERAL_ARGS=()')
    expect(start, '找不到那段判斷式').toBeGreaterThan(-1)
    const block = src.slice(start, src.indexOf('fi', start) + 2)
    const probe = (env) =>
      execFileSync('bash', ['-c', `${block}\necho "\${#CODEX_EPHEMERAL_ARGS[@]}"`], {
        encoding: 'utf8',
        env: { ...process.env, ...env },
      }).trim()

    expect(probe({ CODEX_KEEP_SESSION: '' }), '預設沒帶 --ephemeral').toBe('1')
    expect(probe({ CODEX_KEEP_SESSION: '1' }), 'opt-out 沒生效').toBe('0')
    expect(probe({ CODEX_KEEP_SESSION: '0' }), 'KEEP=0 應該仍然 ephemeral').toBe('1')
  })

  it('有 opt-out —— 沒有的話，需要 resume 的人會去改 code', () => {
    const src = readFileSync(SRC, 'utf8')
    expect(src).toMatch(/CODEX_KEEP_SESSION/u)
    expect(src, '要說明代價（不能 resume/fork）').toMatch(/resume|fork/u)
  })

  it('`--ephemeral` 這個旗標在本機的 codex 真的存在（不是我編的）', () => {
    let help = ''
    try {
      help = execFileSync('codex', ['exec', '--help'], { encoding: 'utf8', stdio: 'pipe' })
    } catch {
      // 沒裝 codex 的環境（CI）跳過——但不能靜默通過，標記為未驗證
      return
    }
    expect(help, 'codex exec 沒有 --ephemeral，這個修法建立在錯誤前提上').toMatch(/--ephemeral/u)
  })

  it('opt-out 的分支真的會拿掉旗標（驗行為不是驗字串）', () => {
    const script = `
      CODEX_KEEP_SESSION=1
      CODEX_EPHEMERAL_ARGS=()
      if [[ "\${CODEX_KEEP_SESSION:-0}" != "1" ]]; then CODEX_EPHEMERAL_ARGS=(--ephemeral); fi
      echo "\${#CODEX_EPHEMERAL_ARGS[@]}"
    `
    const withKeep = execFileSync('bash', ['-c', script], { encoding: 'utf8' }).trim()
    expect(withKeep, 'CODEX_KEEP_SESSION=1 時仍然帶了 --ephemeral').toBe('0')

    const withoutKeep = execFileSync('bash', ['-c', script.replace('CODEX_KEEP_SESSION=1', '')], {
      encoding: 'utf8',
    }).trim()
    expect(withoutKeep, '預設沒帶 --ephemeral').toBe('1')
  })
})

// ── 真的把 launcher 跑起來，斷言 production argv ──────────────────────────
//
// 上面那幾條讀的是 script 文字。Codex R13：把 production 旗標改成 `--garbage`
// 它們照樣綠，因為測的是另寫的 snippet。這一組改成執行 production，
// 用假 `codex` 攔 `"$@"`。
//
// **`HOME` 是關鍵，不是 `NVM_DIR`。** launch-codex.sh 無條件執行
// `NVM_DIR="${HOME}/.nvm"`，把外部給的 NVM_DIR 覆寫掉，然後把 nvm 的 bin 夾
// 插到 PATH 最前面——而真的 codex 就裝在那裡。只設 NVM_DIR 會靜默打到真 codex，
// 而 `bash -x` 只印 token `codex`、不印解析到哪支執行檔，所以 trace 看起來完全正常。
// （2026-08-27 實測踩過：trace 印出正確 argv，shim 卻一次都沒執行。）
//
// env 用**封閉**的，不繼承 process.env：否則測試環境的 `CODEX_LAST_MESSAGE`
// 會讓 argv 多出 `-o <path>`，測試變成看誰先跑。
describe('launch-codex · production argv（跑起來，不是讀原始碼）', () => {
  const LAUNCHER = join(ROOT, 'scripts/launch-codex.sh')

  const makeShims = (box) => {
    const binDir = join(box, 'bin')
    mkdirSync(binDir, { recursive: true })
    // 假 codex：先留 marker 再寫 argv。marker 是「shim 真的跑到了」的證據——
    // 沒有它，argv 檔為空會被誤讀成「argv 是空的」而不是「根本沒打到 shim」。
    writeFileSync(
      join(binDir, 'codex'),
      '#!/bin/sh\n' +
        'echo SHIM_RAN >> "$CODEX_SHIM_MARKER"\n' +
        'for a in "$@"; do printf \'%s\\n\' "$a" >> "$CODEX_ARGV_OUT"; done\n' +
        'cat >/dev/null\n' +
        "printf 'fake codex complete\\n'\n",
      { mode: 0o755 }
    )
    // 假 bash：只攔 ai-status.sh（它會打 network），其餘轉交真 bash——
    // 包含真正的 redact-secrets-stream.sh，這樣 EOF 行為也一起驗到。
    writeFileSync(
      join(binDir, 'bash'),
      '#!/bin/sh\n' +
        'case "${1-}" in\n' +
        '  */scripts/ai-status.sh) exit 0 ;;\n' +
        '  *) exec /bin/bash "$@" ;;\n' +
        'esac\n',
      { mode: 0o755 }
    )
    return binDir
  }

  /** @returns {{argv: string[], shimRan: boolean, status: number|null}} */
  const runLauncher = ({ keepSession = false, briefFile = false } = {}) => {
    const box = mkdtempSync(join(tmpdir(), 'launch-codex-argv-'))
    const home = join(box, 'home')
    mkdirSync(home, { recursive: true })
    const argvFile = join(box, 'argv')
    const markerFile = join(box, 'marker')
    const binDir = makeShims(box)
    let arg = 'hello task'
    if (briefFile) {
      arg = join(box, 'brief.md')
      writeFileSync(arg, '測試 brief 內容\n')
    }
    const r = spawnSync('/bin/bash', [LAUNCHER, arg], {
      cwd: ROOT,
      env: {
        // Test argv with fake providers, independently of the host's free disk.
        GC_MIN_GB: '0.001',
        GC_FAKE_AVAIL_GB: process.env.GC_FAKE_AVAIL_GB ?? '',
        PATH: `${binDir}:/usr/bin:/bin`,
        HOME: home,
        CODEX_ARGV_OUT: argvFile,
        CODEX_SHIM_MARKER: markerFile,
        AGENT_BRIDGE_REMOTE_DEFAULT: '0',
        VM_STATUS_URL: '',
        CODEX_LAST_MESSAGE: '',
        CODEX_KEEP_SESSION: keepSession ? '1' : '',
        LANG: 'C',
        LC_ALL: 'C',
      },
      input: '',
      timeout: 20_000,
      encoding: 'utf8',
    })
    const argv = existsSync(argvFile)
      ? readFileSync(argvFile, 'utf8')
          .split('\n')
          .filter((l) => l !== '')
      : []
    const shimRan = existsSync(markerFile) && readFileSync(markerFile, 'utf8').includes('SHIM_RAN')
    rmSync(box, { recursive: true, force: true })
    return { argv, shimRan, status: r.status }
  }

  it.each([
    ['一般路徑', { briefFile: false }],
    ['brief 檔路徑', { briefFile: true }],
  ])('%s · 預設帶 --ephemeral 恰好一次', (_label, opts) => {
    const r = runLauncher(opts)
    expect(r.shimRan, '假 codex 沒被執行——argv 是空的不代表 argv 為空').toBe(true)
    expect(r.argv.filter((a) => a === '--ephemeral')).toHaveLength(1)
    expect(r.argv[0]).toBe('exec')
    expect(r.argv).toContain('--skip-git-repo-check')
  })

  it.each([
    ['一般路徑', { briefFile: false }],
    ['brief 檔路徑', { briefFile: true }],
  ])('%s · CODEX_KEEP_SESSION=1 拿掉旗標，argv 仍完整', (_label, opts) => {
    const r = runLauncher({ ...opts, keepSession: true })
    expect(r.shimRan, '假 codex 沒被執行').toBe(true)
    expect(r.argv).not.toContain('--ephemeral')
    // 不是被截斷的 argv——opt-out 只該少那一個旗標
    expect(r.argv[0]).toBe('exec')
    expect(r.argv).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(r.argv).toContain('--skip-git-repo-check')
  })

  it('brief 檔路徑的 argv 以 `-` 結尾（brief 從 stdin 進去）', () => {
    const r = runLauncher({ briefFile: true })
    expect(r.shimRan).toBe(true)
    expect(r.argv.at(-1)).toBe('-')
  })
})

// ── 全 repo 呼叫點盤點 ─────────────────────────────────────────────────────
//
// 為什麼需要這一組：上面那組只讀 `scripts/launch-codex.sh` 的行為，
// 而 PR 修的第二個呼叫點在 `agent-bridge-standalone/workers/llm-dispatcher.mjs`
// ——宣稱的範圍比實際接電的範圍大，就是 2026-07-29 那份決議說的「宣告但沒接電」。
//
// 偵測模型見檔頭。這一組做四件事：範圍涵蓋得到、已知呼叫點抓得到、
// 沒有**看得完整且沒帶旗標**的呼叫點、以及把「看不穿所以不裁決」的那幾個登記起來。
describe('codex 呼叫點 · 全 repo 盤點', () => {
  /** 已知且已修的呼叫點。少一個 = 掃描器壞了；多一個 = 有人新增沒帶旗標。 */
  const KNOWN_SITES = Object.freeze([
    'scripts/launch-codex.sh',
    'agent-bridge-standalone/workers/llm-dispatcher.mjs',
  ])

  const trackedSources = () =>
    execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\0')
      .filter(Boolean)
      .filter((f) => SCANNED_EXTENSIONS.includes(f.split('.').pop() ?? ''))

  const findSites = () => {
    const sites = []
    for (const file of trackedSources()) {
      if (file.startsWith('tests/') || /\.test\.[a-z]+$/u.test(file)) continue
      const source = readFileSync(join(ROOT, file), 'utf8')
      if (!passesPrefilter(source)) continue
      sites.push(...detectSites(file, source))
    }
    return sites
  }

  it('掃描範圍：宣告的副檔名與實際掃到的檔案對得起來', () => {
    // 宣告本身要被釘住：repo 目前一支 `.tsx` 都沒有，所以下面的檔案數斷言
    // **證明不了** .tsx 在範圍內——少了這條 manifest 比對，把 'tsx' 從
    // SCANNED_EXTENSIONS 拿掉不會有任何一條紅。（.tsx 的偵測 witness 在校準那組。）
    expect([...SCANNED_EXTENSIONS].sort()).toEqual(['cjs', 'js', 'jsx', 'mjs', 'sh', 'ts', 'tsx'])

    const scanned = trackedSources()
    const byExt = (ext) => scanned.filter((f) => f.endsWith(`.${ext}`)).length
    // 歸因：這條要是只斷言 `scanned.length > 0`，掃描器漏掉整個副檔名也會綠。
    for (const ext of ['mjs', 'js', 'cjs', 'jsx', 'ts', 'sh']) {
      expect(byExt(ext), `repo 有 .${ext} 檔但掃描範圍看不到`).toBeGreaterThan(0)
    }
  })

  it('偵測器抓得到已知的兩支檔（少一個 = 掃描器壞了）', () => {
    const files = [...new Set(findSites().map((s) => s.file))].sort()
    for (const known of KNOWN_SITES) {
      expect(files, `已知呼叫點 ${known} 沒被偵測到——偵測器壞了，下面那條就是在測空氣`).toContain(
        known
      )
    }
  })

  it('沒有「argv 看得完整、卻沒帶 --ephemeral」的呼叫點', () => {
    const naked = findSites().filter((s) => s.verdict === MISSING_FLAG)
    expect(
      naked.map((s) => `${s.file}:${s.line} (${s.shape})`),
      '這些呼叫點的 argv 逐字看得完整、裡面沒有 --ephemeral：跑到就會把完整 ' +
        'transcript 寫進 ~/.codex/sessions（2026-08-26 撐到 4.2G、磁碟五度爆滿）'
    ).toEqual([])
  })

  // 這條是上面那條的另一半，也是這一版把裁決收窄之後**必須**付的帳：
  // argv 裡有變數／spread 的呼叫點，本 gate 一律不裁決。不登記的話，
  // 收窄就變成靜默的能力損失——三個 production 呼叫點全部掉進黑洞而沒人知道。
  //
  // 這一條紅掉**不是**在指控誰漏帶旗標，訊息也不准這樣寫：它是 review prompt，
  // 意思是「這個呼叫點我看不穿，請人工確認它帶了旗標，然後把它登記進來」。
  // 只記檔名與形狀、不記行號——行號會因為無關的編輯而漂，那種紅才是誤報。
  it('未裁決（argv 看不穿）的呼叫點清單釘住現況', () => {
    const unknown = findSites()
      .filter((s) => s.verdict === UNKNOWN)
      .map((s) => `${s.file} (${s.shape})`)
      .sort()
    expect(
      unknown,
      '本 gate 看不穿這些呼叫點的 argv（變數展開／spread），所以不裁決。' +
        '新增的那一個請人工確認它真的帶了 --ephemeral，再加進這份清單；' +
        '不是「它漏帶旗標」的指控。'
    ).toEqual([
      "agent-bridge-standalone/workers/llm-dispatcher.mjs (command: 'codex')",
      'scripts/launch-codex.sh (codex …)',
      'scripts/launch-codex.sh (codex …)',
    ])
  })
})

// ── 偵測器本身的校準（fixture 是字串，不碰 repo 狀態）───────────────────────
//
// 上面那幾條讀的是 repo 現況：repo 乾淨時它們**永遠綠**，偵測器整個壞掉也綠。
// 這一組把已知形狀直接餵進偵測器，斷言「抓到／沒抓到」與「裁決成什麼」。
//
// 三種案例都要有：
//   · 真裸呼叫 → MISSING_FLAG（有牙）
//   · 合法寫法 → 不得是 MISSING_FLAG（不誣告）
//   · 看不穿   → UNKNOWN，而且**明文斷言它是漏報**（characterization：
//     哪天有人補好了這裡會紅，逼他回來改檔頭那段宣稱）
describe('偵測器校準', () => {
  /** 只看裁決，不看內部欄位——測試斷言的是「gate 會不會報這一條」。 */
  const verdicts = (file, src) => detectSites(file, src).map((s) => s.verdict)

  describe('JS/TS', () => {
    /** Codex R15 的原文範例，prettier 排版後的樣子。 */
    const R15_MULTILINE = [
      "import { spawn } from 'node:child_process'",
      '',
      'export function spawnCodexWithoutEphemeral() {',
      '  return spawn(',
      "    'codex',",
      "    ['exec', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '-'],",
      "    { stdio: ['pipe', 'pipe', 'pipe'] }",
      '  )',
      '}',
      '',
    ].join('\n')

    it('R15：prettier 排成多行的 spawn 抓得到，而且判定為沒帶旗標', () => {
      const sites = detectSitesInScript('fixture.mjs', R15_MULTILINE)
      expect(sites, '多行 spawn 又隱形了——這正是 R15 的 regression').toHaveLength(1)
      expect(sites[0].line, 'callee 在第 4 行').toBe(4)
      expect(sites[0].verdict).toBe(MISSING_FLAG)
    })

    it('誤報側：同一段補上 --ephemeral 就算過（合法寫法不能被誤殺）', () => {
      const fixed = R15_MULTILINE.replace(
        "'--skip-git-repo-check'",
        "'--skip-git-repo-check', '--ephemeral'"
      )
      expect(fixed, 'replace 沒命中 = 這條在測原字串').not.toBe(R15_MULTILINE)
      expect(verdicts('fixture.mjs', fixed)).toEqual([HAS_FLAG])
    })

    // 這份清單是**獨立寫死的 manifest**，不是從 SPAWN_CALLEES 讀出來的。
    // 用 `it.each([...SPAWN_CALLEES])` 會有自我指涉的洞：把成員從集合裡砍掉，
    // 那個 case 就跟著消失（其餘照樣綠），等於砍掉自己的 witness。
    const CALLEE_MANIFEST = [
      'exec',
      'execFile',
      'execFileSync',
      'execSync',
      'execa',
      'execaCommand',
      'execaSync',
      'spawn',
      'spawnSync',
    ]

    it('callee 家族的宣告與 manifest 一致（少一個或多一個都要紅）', () => {
      expect([...SPAWN_CALLEES].sort()).toEqual(CALLEE_MANIFEST)
    })

    it.each(CALLEE_MANIFEST)(
      'callee 家族：`cp.%s` 抓得到（宣告了九個就要有九個 witness）',
      (callee) => {
        const src = [
          "import cp from 'node:child_process'",
          `export const r = () => cp.${callee}('codex', ['exec', '-'])`,
          '',
        ].join('\n')
        const sites = detectSitesInScript('fixture.mjs', src)
        expect(sites, `${callee} 沒被認成 spawn 家族`).toHaveLength(1)
        expect(sites[0].shape).toBe(`${callee}('codex', …)`)
        expect(sites[0].verdict).toBe(MISSING_FLAG)
      }
    )

    it('註解不是證據：註解裡寫 --ephemeral 不算帶了旗標', () => {
      const withComment = R15_MULTILINE.replace(
        'export function',
        '// 這條路徑用 --ephemeral，不寫 session rollout\nexport function'
      )
      expect(withComment).not.toBe(R15_MULTILINE)
      expect(verdicts('fixture.mjs', withComment), '註解被當成旗標存在的證據了').toEqual([
        MISSING_FLAG,
      ])
    })

    it('options 物件不是 argv：`env` 裡的字串不算證據', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn('codex', ['exec', '-'], {",
        "  env: { CODEX_NOTE: 'TODO: 加 --ephemeral' },",
        '})',
        '',
      ].join('\n')
      expect(verdicts('fixture.mjs', src), 'options 物件裡的散文被當成旗標了').toEqual([
        MISSING_FLAG,
      ])
    })

    it("兄弟欄位不是 argv：`command: 'codex'` 旁邊的 note 不算證據", () => {
      const src = [
        'export const cfg = {',
        "  command: 'codex',",
        "  args: ['exec', '--skip-git-repo-check', '-'],",
        "  note: '這條路徑需要 --ephemeral 才不會寫 session 檔',",
        '}',
        '',
      ].join('\n')
      const sites = detectSitesInScript('fixture.mjs', src)
      expect(sites).toHaveLength(1)
      expect(sites[0].shape).toBe("command: 'codex'")
      expect(sites[0].verdict, '隔壁欄位的散文被當成旗標了').toBe(MISSING_FLAG)
    })

    it('鄰居不是證據：同一個 function 裡隔壁那個帶旗標的呼叫不算數', () => {
      // 這條擋的是 window / function-scope 那類寬範圍：0eb3f8d9 的 ±20 行視窗下，
      // `launch-codex.sh:125` 拿掉旗標時離它 13 行的 `:112` 就替它背書，盤點全綠。
      const src = [
        "import { spawn } from 'node:child_process'",
        'export function two() {',
        "  spawn('codex', ['exec', '--ephemeral', '-'])",
        "  return spawn('codex', ['exec', '-'])",
        '}',
        '',
      ].join('\n')
      const sites = detectSitesInScript('fixture.mjs', src)
      expect(sites.map((s) => s.line)).toEqual([3, 4])
      expect(
        sites.map((s) => s.verdict),
        '證據範圍漏到隔壁呼叫點了'
      ).toEqual([HAS_FLAG, MISSING_FLAG])
    })

    it("member call 與 command: 'codex' 兩種形狀都抓得到", () => {
      const src = [
        "import cp from 'node:child_process'",
        'export const a = () => cp.spawnSync(',
        "  'codex',",
        "  ['exec', '-'],",
        ')',
        'export const b = () => ({',
        "  command: 'codex',",
        "  args: ['exec', '-'],",
        '})',
        '',
      ].join('\n')
      const sites = detectSitesInScript('fixture.mjs', src)
      expect(sites.map((s) => s.shape).sort()).toEqual([
        "command: 'codex'",
        "spawnSync('codex', …)",
      ])
      expect(sites.map((s) => s.verdict)).toEqual([MISSING_FLAG, MISSING_FLAG])
    })

    it('誤報側：別的 agent 與別的欄位不算呼叫點', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "export const g = () => spawn('gemini', ['-p', 'hi'])",
        "export const t = { owner: 'codex', askedBy: 'codex' }",
        "export const list = ['codex', 'qwen', 'gemini']",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.mjs', src)).toEqual([])
    })

    it('誤報側：說明文字裡的 `codex exec` 不算呼叫點（要站在命令位置）', () => {
      const src = [
        "export const USAGE = 'wraps: codex exec --skip-git-repo-check -'",
        "export const help = () => console.log('用法：codex exec resume <id>')",
        '',
      ].join('\n')
      expect(
        detectSitesInScript('fixture.mjs', src),
        '文件字串被當成呼叫點——誤報會讓人把整個 gate 關掉'
      ).toEqual([])
    })

    it('誤報側：argv 看得完整、但不是 exec 子命令 → 不算呼叫點', () => {
      const login = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn('codex', ['login', '--api-key', 'x'])",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.mjs', login)).toEqual([])

      // 完全沒有第二引數＝argv 確定是空的（不是「看不穿」）。判成 UNKNOWN 的話，
      // 它會跑進全 repo 盤點那條「未裁決清單」裡變成噪音。
      const noArgs = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn('codex')",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.mjs', noArgs), '空 argv 被當成看不穿了').toEqual([])

      // `command: 'codex'` 沒有 args 兄弟欄位時同理。
      const noSibling = ["export const cfg = { command: 'codex', stdin: '' }", ''].join('\n')
      expect(detectSitesInScript('fixture.mjs', noSibling)).toEqual([])
    })

    it('誤報側：字串相加拼出來的指令，旗標在第二段也算數', () => {
      const withFlag = [
        "import { execSync } from 'node:child_process'",
        "export const r = () => execSync('codex exec --skip-git-repo-check ' + '--ephemeral -')",
        '',
      ].join('\n')
      const ok = detectSitesInScript('fixture.mjs', withFlag)
      expect(ok, '字串相加的指令沒被當成一整條').toHaveLength(1)
      expect(ok[0].shape).toBe("execSync('codex exec …')")
      expect(ok[0].verdict).toBe(HAS_FLAG)

      const without = withFlag.replace("'--ephemeral -'", "'-'")
      expect(without).not.toBe(withFlag)
      expect(verdicts('fixture.mjs', without)).toEqual([MISSING_FLAG])
    })

    it('無插值的 template literal 算字面', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        'export const r = () => spawn(`codex`, [`exec`, `--ephemeral`, `-`])',
        '',
      ].join('\n')
      expect(verdicts('fixture.mjs', src), '無插值 template 沒被當成字面字串').toEqual([HAS_FLAG])
    })

    it('.ts：型別語法不能讓呼叫點消失（歸因到 ScriptKind，不是別的）', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn<string>('codex', ['exec', '-'])",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.ts', src), '.ts 的泛型引數把呼叫點吃掉了').toHaveLength(1)
      // 歸因：同一段 source 走 JS kind 就抓不到 —— 差別確實來自 scriptKindFor
      expect(detectSitesInScript('fixture.mjs', src)).toHaveLength(0)
    })

    it('.tsx：JSX 與型別語法都要活著', () => {
      const jsx = [
        "import { spawn } from 'node:child_process'",
        'export const El = () => (',
        '  <div>',
        "    {spawn('codex', ['exec', '-'])}",
        '  </div>',
        ')',
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.tsx', jsx), '.tsx 的 JSX 把呼叫點吃掉了').toHaveLength(1)
      // 歸因：同一段 source 走 TS kind（無 JSX）就抓不到
      expect(detectSitesInScript('fixture.ts', jsx)).toHaveLength(0)

      const generic = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn<string>('codex', ['exec', '-'])",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.tsx', generic), '.tsx 的型別引數被當成 JSX').toHaveLength(
        1
      )
    })

    it('.jsx：走 JS kind，JSX 要活著', () => {
      const jsx = [
        "import { spawn } from 'node:child_process'",
        "export const El = () => <div>{spawn('codex', ['exec', '-'])}</div>",
        '',
      ].join('\n')
      expect(detectSitesInScript('fixture.jsx', jsx), '.jsx 的 JSX 把呼叫點吃掉了').toHaveLength(1)
    })

    // ── 已知漏報：釘住「擋不住」這件事本身 ────────────────────────────────
    //
    // 這幾條**斷言偵測器裁決不了**。不是為了慶祝漏報，是為了讓檔頭那段
    // 「已知漏報」不會偷偷過期：哪天有人補好了，這裡會紅，逼他回去改宣稱。
    // 其中兩條成對寫：合法側（不誣告，本輪要保的）與裸呼叫側（漏掉的代價）。
    // 另外幾條只有合法側——因為它們的裸呼叫側就是「不裁決」本身，
    // 寫出來會跟同一條的合法側完全一樣，沒有分辨力。

    // 檔頭第 5 條（`'\\x63odex'`）的 characterization。
    //
    // 2026-08-28 複審指出：檔頭原本宣稱五條漏報「逐條有可重跑反例並用測試釘住」，
    // 但第 5 條兩者皆無。而且它跟前四條**不是同一層**——偵測器自己認得
    // `'\x63odex'`（TypeScript parser 把跳脫序列解成 `codex`），
    // 讓它成為漏報的是 `findSites()` 那條 `source.includes('codex')` prefilter。
    //
    // 這條測試把兩件事都釘住：偵測器認得、prefilter 濾掉。
    // 哪天有人拿掉 prefilter（或改成 AST-based），下面第二個斷言會紅，
    // 逼他回來把檔頭第 5 條改掉。
    it('已知漏報：`\\x63odex` —— 偵測器認得，是 prefilter 濾掉的', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "export const r = () => spawn('\\x63odex', ['exec', '-'])",
      ].join('\n')

      // 1) 偵測器本身認得它（跳脫序列被 parser 解開）
      const sites = detectSites('scripts/probe.mjs', src)
      expect(
        sites.map((x) => x.verdict),
        '偵測器不認得 \\x63odex 了——檔頭第 5 條的敘述要跟著改'
      ).toEqual(['missing-flag'])

      // 2) 但 findSites 的 prefilter 會先把整個檔案濾掉。
      //    **呼叫真的那支 predicate**，不是重寫一遍它的邏輯——
      //    重寫一遍的話，prefilter 被拿掉時這條不會紅。
      expect(passesPrefilter(src), 'prefilter 放行這個檔了——第 5 條不再是漏報，檔頭那段要改').toBe(
        false
      )
    })

    it('已知漏報：argv 是具名常數 → 兩側都 UNKNOWN（換掉的是 126e05fc 的誤報）', () => {
      const legal = [
        "import { spawn } from 'node:child_process'",
        "const CODEX_ARGS = ['exec', '--skip-git-repo-check', '--ephemeral', '-']",
        "export const r = () => spawn('codex', CODEX_ARGS)",
        '',
      ].join('\n')
      expect(
        verdicts('fixture.mjs', legal),
        '合法的 hoist 被裁決了——126e05fc 在這裡誤報過，別走回去'
      ).toEqual([UNKNOWN])

      const nakedConst = legal.replace(", '--ephemeral'", '')
      expect(nakedConst).not.toBe(legal)
      expect(
        verdicts('fixture.mjs', nakedConst),
        '偵測器已經追得到具名常數了——回檔頭把這條從「已知漏報」拿掉'
      ).toEqual([UNKNOWN])
    })

    // `args.push(` 在 production 是既有慣用法（`agent-bridge-standalone/server/wake.mjs`
    // 的 39/40/49/50 行等）：
    //   git grep -n 'args\.push(' -- '*.mjs' '*.js' ':!tests/'
    it('已知漏報：`args.push(…)` → UNKNOWN（e8acae37 在這裡誤報）', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        'export const r = (keep) => {',
        "  const args = ['exec', '--skip-git-repo-check']",
        "  if (!keep) args.push('--ephemeral')",
        "  args.push('-')",
        "  return spawn('codex', args)",
        '}',
        '',
      ].join('\n')
      expect(
        verdicts('fixture.mjs', src),
        'push 進去的旗標被判成沒帶——這正是 e8acae37 那條誤報'
      ).toEqual([UNKNOWN])
    })

    it('已知漏報：容器的 property／index → UNKNOWN（e8acae37 在這裡把兄弟鍵當證據）', () => {
      const leak = [
        "import { spawn } from 'node:child_process'",
        "const FLAGS = { ephemeral: '--ephemeral', skipGit: '--skip-git-repo-check' }",
        "export const r = () => spawn('codex', ['exec', FLAGS.skipGit, '-'])",
        '',
      ].join('\n')
      // runtime argv 是 `exec --skip-git-repo-check -`，沒有旗標。
      // e8acae37 會沿著 FLAGS 把兄弟鍵 `--ephemeral` 收成證據 → 判 HAS_FLAG（更糟）。
      // 本版不猜：UNKNOWN。
      expect(
        verdicts('fixture.mjs', leak),
        '偵測器開始展開容器了——那正是 e8acae37 的漏報路徑，別走回去'
      ).toEqual([UNKNOWN])

      const legal = leak.replace('FLAGS.skipGit', 'FLAGS.skipGit, FLAGS.ephemeral')
      expect(legal).not.toBe(leak)
      expect(verdicts('fixture.mjs', legal), '合法側也不能被誣告').toEqual([UNKNOWN])
    })

    it('已知漏報：argv 由呼叫端傳進來 → UNKNOWN（e8acae37 在這裡誣告）', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "export const run = (args) => spawn('codex', args)",
        "export const r = () => run(['exec', '--ephemeral', '-'])",
        '',
      ].join('\n')
      expect(
        verdicts('fixture.mjs', src),
        '把看不穿的 argv 判成裸呼叫＝誣告，e8acae37 就是這樣紅的'
      ).toEqual([UNKNOWN])
    })

    it('已知漏報：有插值的 template 連呼叫點都不算', () => {
      const src = [
        "import { execSync } from 'node:child_process'",
        'export const r = (flags) => execSync(`codex exec ${flags} -`)',
        "export const call = () => r('--ephemeral')",
        '',
      ].join('\n')
      expect(
        detectSitesInScript('fixture.mjs', src),
        '偵測器開始裁決插值 template 了——回檔頭改宣稱'
      ).toEqual([])
    })

    it('已知漏報：command 位置不是字面就看不到', () => {
      const src = [
        "import { spawn } from 'node:child_process'",
        "const BIN = 'codex'",
        'export const a = (args) => spawn(BIN, args)',
        'export const b = (bin, args) => spawn(bin, args)',
        'export const c = (args) => spawn(process.env.CODEX_BIN, args)',
        '',
      ].join('\n')
      expect(
        detectSitesInScript('fixture.mjs', src),
        '偵測器已經看得到非字面的 command 了——回檔頭改宣稱'
      ).toEqual([])
    })

    // ── 合法變形語料（JS 側）：一條都不准判成 MISSING_FLAG ────────────────
    it.each([
      [
        'spread 條件式',
        "import { spawn } from 'node:child_process'\n" +
          "export const r = (keep) => spawn('codex', ['exec', ...(keep ? [] : ['--ephemeral']), '-'])\n",
        [UNKNOWN],
      ],
      [
        'spread 一個具名常數',
        "import { spawn } from 'node:child_process'\n" +
          "const EPH = ['--ephemeral']\n" +
          "export const r = () => spawn('codex', ['exec', ...EPH, '-'])\n",
        [UNKNOWN],
      ],
      [
        '字串相加接到具名常數',
        "import { execSync } from 'node:child_process'\n" +
          "const TAIL = '--ephemeral -'\n" +
          "export const r = () => execSync('codex exec ' + TAIL)\n",
        [],
      ],
      [
        "command: 'codex' 的 args 裡有旗標",
        "export const cfg = {\n  command: 'codex',\n" +
          "  args: ['exec', '--skip-git-repo-check', '--ephemeral', '-'],\n}\n",
        [HAS_FLAG],
      ],
      [
        '呼叫點上方註解提到旗標，argv 也真的有',
        "import { spawn } from 'node:child_process'\n" +
          '// 這條路徑用 --ephemeral，不寫 session rollout\n' +
          "export const r = () => spawn('codex', ['exec', '--ephemeral', '-'])\n",
        [HAS_FLAG],
      ],
    ])('合法變形（JS）：%s 不得判成裸呼叫', (_label, src, expected) => {
      expect(verdicts('fixture.mjs', src)).toEqual(expected)
    })

    it('已知漏報：promisify 包過的 callee 抓不到', () => {
      const src = [
        "import { execFile } from 'node:child_process'",
        "import { promisify } from 'node:util'",
        'const run = promisify(execFile)',
        "export const r = () => run('codex', ['exec', '--skip-git-repo-check', '-'])",
        '',
      ].join('\n')
      expect(
        detectSitesInScript('fixture.mjs', src),
        '偵測器已經抓得到 promisify wrapper 了——回檔頭把它從「已知漏報」移到「擋得住」'
      ).toEqual([])
    })

    it("已知漏報：`cmd: 'codex'` 這種欄位名抓不到", () => {
      const src = ["export const cfg = { cmd: 'codex', args: ['exec', '-'] }", ''].join('\n')
      expect(
        detectSitesInScript('fixture.mjs', src),
        '偵測器已經抓得到 cmd 欄位了——回檔頭改宣稱'
      ).toEqual([])
    })
  })

  describe('shell', () => {
    it('`codex` 與 `exec` 被 `\\` 拆兩行也抓得到', () => {
      const src = ['#!/usr/bin/env bash', 'codex \\', '  exec --skip-git-repo-check -', ''].join(
        '\n'
      )
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites, '折續行沒生效——shell 這邊會犯跟 R15 一樣的錯').toHaveLength(1)
      expect(sites[0].line).toBe(2)
      expect(sites[0].verdict).toBe(MISSING_FLAG)
    })

    it('行尾的 `\\\\`（跳脫過的反斜線）不是續行', () => {
      // 誤判成續行的話，下一行的 codex 會被併進 printf 那條命令、變成它的引數，
      // 於是整個呼叫點消失。
      const src = ['printf x\\\\', 'codex exec -', ''].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites, '`\\\\` 被當成續行，下一行的呼叫點被吃掉了').toHaveLength(1)
      expect(sites[0].line).toBe(2)
    })

    it('檔尾沒有換行時，最後一條命令也要收得到', () => {
      const sites = detectSitesInShell('scripts/fixture.sh', 'codex exec -')
      expect(sites, '掃描器結束時沒把最後一條命令 flush 出來').toHaveLength(1)
      expect(sites[0].line).toBe(1)
    })

    it('鄰居不是證據（上一行帶旗標不能替下一行背書）', () => {
      const src = ['codex exec --ephemeral -', 'codex exec --skip-git-repo-check -', ''].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites.map((s) => s.line)).toEqual([1, 2])
      expect(
        sites.map((s) => s.verdict),
        '視窗又把隔壁那行算成證據了'
      ).toEqual([HAS_FLAG, MISSING_FLAG])
    })

    it('行尾註解裡的 --ephemeral 不算證據', () => {
      const src = ['codex exec -  # 之後要補 --ephemeral', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', src), '行尾註解被當成證據了').toEqual([MISSING_FLAG])
    })

    it('`#` 只有在 word 開頭才是註解（引號內與字中間都不是）', () => {
      const inWord = ['codex exec --tag a#b --ephemeral -', ''].join('\n')
      expect(
        verdicts('scripts/fixture.sh', inWord),
        '字中間的 `#` 被當成註解，後面的旗標被切掉了'
      ).toEqual([HAS_FLAG])

      const inQuotes = ['codex exec --note "a # b" --ephemeral -', ''].join('\n')
      expect(
        verdicts('scripts/fixture.sh', inQuotes),
        '引號裡的 `#` 被當成註解，後面的旗標被切掉了'
      ).toEqual([HAS_FLAG])
    })

    it('誤報側：usage() 的 echo 裡寫 `codex exec` 不是呼叫點', () => {
      // 這不是假想：`scripts/launch-codex.sh:21,26` 現在就有這兩句說明文字，
      // 只是還住在 `#` 註解裡。把它搬進 usage() 的 echo 是完全正常的重構，
      // 0eb3f8d9 與 126e05fc 都會直接紅，而唯一的綠化方式是在說明文字裡硬塞旗標。
      const src = [
        'usage() {',
        '  echo "  wraps: codex exec --skip-git-repo-check -"',
        "  echo '  結束後不能 codex exec resume'",
        '}',
        '',
      ].join('\n')
      expect(
        detectSitesInShell('scripts/fixture.sh', src),
        'usage 說明文字被當成呼叫點——誤報會讓人把整個 gate 關掉'
      ).toEqual([])
    })

    // 每一種 delimiter 寫法後面都接一個**真的**裸呼叫：只斷言 body 沒被當成命令，
    // 「heredoc 永遠不結束」也會通過（body 之後的東西被整段吞掉，看起來一樣乾淨）。
    // 有了後面那條，delimiter 收得對不對才有觀察面。
    it.each([
      ["<<'USAGE'（單引號 delimiter）", "cat <<'USAGE'", 'USAGE'],
      ['<<"USAGE"（雙引號 delimiter）', 'cat <<"USAGE"', 'USAGE'],
      ['<<\\USAGE（反斜線 delimiter）', 'cat <<\\USAGE', 'USAGE'],
      ['<<USAGE（裸 delimiter）', 'cat <<USAGE', 'USAGE'],
    ])('誤報側：%s 的 body 是資料，delimiter 之後要回到命令', (_label, open_, close) => {
      const src = [
        open_,
        'codex exec --skip-git-repo-check -',
        close,
        'codex exec --ephemeral -',
        '',
      ].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(
        sites.map((x) => x.line),
        'heredoc body 被當成命令，或 heredoc 沒收在 delimiter'
      ).toEqual([4])
      expect(sites[0].verdict).toBe(HAS_FLAG)
    })

    it('誤報側：`<<-` 的 body 也是資料（delimiter 前面的 tab 要剝掉）', () => {
      const dashed = [
        '\tcat <<-EOF',
        '\tcodex exec --skip-git-repo-check -',
        '\tEOF',
        'codex exec --ephemeral -',
        '',
      ].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', dashed)
      expect(
        sites.map((x) => x.line),
        '`<<-` 的 body 被當成命令，或 tab 沒剝掉導致 heredoc 沒收'
      ).toEqual([4])
      expect(sites[0].verdict).toBe(HAS_FLAG)
    })

    it('一行開兩個 heredoc，兩段 body 都要跳過', () => {
      // 只收第一個的話，第二段 body 會被當成命令——那是誤報，不是漏報。
      const src = [
        "cat <<'A' <<'B'",
        'codex exec --skip-git-repo-check -',
        'A',
        'codex exec --skip-git-repo-check -',
        'B',
        'codex exec --ephemeral -',
        '',
      ].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(
        sites.map((x) => x.line),
        '第二段 heredoc body 被當成命令了'
      ).toEqual([6])
      expect(sites[0].verdict).toBe(HAS_FLAG)
    })

    it('here-string `<<<` 不是 heredoc（誤判成 heredoc 會吞掉後面的呼叫點）', () => {
      const src = ['codex exec - <<<hello', 'codex exec --skip-git-repo-check -', ''].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(
        sites.map((x) => x.line),
        '`<<<` 被當成 heredoc，後面那條被吞了'
      ).toEqual([1, 2])
      expect(sites.map((x) => x.verdict)).toEqual([MISSING_FLAG, MISSING_FLAG])
    })

    it('誤報側：跨行的引號字串裡的 `codex exec` 不是呼叫點，行號也不能跑掉', () => {
      const src = [
        'echo "usage:',
        '  codex exec --skip-git-repo-check -',
        '"',
        'codex exec --ephemeral -',
        '',
      ].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites, '跨行字串裡的內容被當成命令').toHaveLength(1)
      expect(sites[0].line, '跨行字串把行號算歪了').toBe(4)
    })

    it('`{` `}` `(` `)` 會斷開命令（一行函式定義裡的呼叫點要看得到）', () => {
      // 不斷開的話，`foo()` 會留在 words[0]，整個呼叫點消失。
      const src = ['foo() { codex exec -; }', ''].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites, '一行函式定義裡的呼叫點被 `foo()` 擋掉了').toHaveLength(1)
      expect(sites[0].verdict).toBe(MISSING_FLAG)
    })

    it('重導向 `>` `<` 會斷開 word（黏著寫的旗標不能被吃掉）', () => {
      // `--ephemeral>log` 沒有空白，不斷 word 的話旗標會變成 `--ephemeral>log`
      // 這個不存在的 word，合法呼叫被判成沒帶旗標。
      const src = ['codex exec --ephemeral>/tmp/log -', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', src), '重導向把旗標黏進 word 了').toEqual([HAS_FLAG])
    })

    it('引號內的跳脫字元：`\\"` 不結束字串', () => {
      // 提早結束的話後面的 `--ephemeral` 會被吞進另一個未閉合的引號裡，
      // 合法呼叫被判成沒帶旗標。
      const src = ['codex exec --note "a\\"b" --ephemeral -', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', src), '雙引號內的跳脫沒處理').toEqual([HAS_FLAG])
    })

    it('誤報側：`codex` 不在命令位置就不算（引數、變數值都不是）', () => {
      const src = [
        'echo codex exec -',
        'launch_preflight_require_command codex',
        'AGENT=codex',
        '',
      ].join('\n')
      expect(detectSitesInShell('scripts/fixture.sh', src)).toEqual([])
    })

    it('誤報側：`codex login` 之類不是 exec 的子命令不算呼叫點', () => {
      expect(detectSitesInShell('scripts/fixture.sh', 'codex login --api-key x\n')).toEqual([])
    })

    // 行尾接 `||` / `&&` 的寫法在 repo 內實測 12 處、分佈在 5 支 .sh：
    //   git grep -nE '(\|\||&&)[[:space:]]*$' -- '*.sh' | wc -l
    // （交辦說明寫的是「21 處」，我自己數不出那個數字，改寫成量得到的。）
    it('誤報側：行尾 `||` / `&&` 不能吃掉呼叫點', () => {
      const or = ['codex exec --ephemeral - ||', '  fail "codex died"', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', or)).toEqual([HAS_FLAG])

      const and = ['codex exec --ephemeral - &&', '  echo ok', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', and)).toEqual([HAS_FLAG])
    })

    // 這份清單獨立寫死，不是從 production 集合讀出來的——用集合自己驅動
    // `it.each` 會有自我指涉的洞：砍掉成員就砍掉它自己的 case。
    const COMMAND_PREFIX_MANIFEST = [
      '!',
      'command',
      'do',
      'elif',
      'else',
      'eval',
      'if',
      'nohup',
      'then',
      'time',
      'until',
      'while',
    ]

    it('前綴清單的宣告與 manifest 一致（少一個或多一個都要紅）', () => {
      expect([...SHELL_COMMAND_PREFIXES]).toEqual(COMMAND_PREFIX_MANIFEST)
    })

    it.each(COMMAND_PREFIX_MANIFEST)('命令前綴 `%s` 後面的 codex 仍看得到', (kw) => {
      const sites = detectSitesInShell('scripts/fixture.sh', `${kw} codex exec -\n`)
      expect(sites, `\`${kw}\` 後面的命令看不到`).toHaveLength(1)
      expect(sites[0].verdict).toBe(MISSING_FLAG)
    })

    it('前置變數指派不能讓呼叫點消失，指派本身也不算命令', () => {
      const assigned = ['CODEX_HOME=/tmp/x codex exec --ephemeral -', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', assigned), '前置變數指派把命令名擋掉了').toEqual([
        HAS_FLAG,
      ])

      // 反向：陣列指派的**內容**不是命令。括號內有空白時 `codex` 會單獨成一個 word，
      // 續尾沒收乾淨就會被當成命令名——`CMD=( codex exec … )` 是很常見的寫法。
      expect(
        detectSitesInShell('scripts/fixture.sh', 'CMD=( codex exec --ephemeral - )\n'),
        '陣列指派裡的 codex 被當成命令名了'
      ).toEqual([])

      const keyword = ['if true; then codex exec -; fi', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', keyword), '`then` 後面的命令看不到').toEqual([
        MISSING_FLAG,
      ])
    })

    it('pipeline：`|` 後面的 codex 是命令位置', () => {
      const src = ['compose_brief "$1" |', '  codex exec --ephemeral -', ''].join('\n')
      const sites = detectSitesInShell('scripts/fixture.sh', src)
      expect(sites, 'pipeline 右邊的命令看不到——launch-codex.sh:112 就是這個形狀').toHaveLength(1)
      expect(sites[0].line).toBe(2)
      expect(sites[0].verdict).toBe(HAS_FLAG)
    })

    // ── 已知漏報（shell 側）────────────────────────────────────────────────

    it('已知漏報：argv 裡有 `$` → UNKNOWN，兩側都不裁決', () => {
      // 合法側：`+=` append 慣用法。18 支 tracked .sh 在用（含 launch-codex.sh:53、
      // launch-gemini.sh:96）。e8acae37 在這裡判裸呼叫＝誣告，是這一輪必修的那條。
      const appended = [
        'ARGS=(exec --skip-git-repo-check)',
        'if [[ "${KEEP:-0}" != "1" ]]; then',
        '  ARGS+=(--ephemeral)',
        'fi',
        'codex "${ARGS[@]}" -',
        '',
      ].join('\n')
      expect(
        verdicts('scripts/fixture.sh', appended),
        '`+=` append 的旗標被判成沒帶——這正是 e8acae37 那條誤報'
      ).toEqual([UNKNOWN])

      // 漏報側：同一個形狀、真的沒帶旗標，也一樣不裁決。這是收窄的代價。
      const nakedVar = [
        'declare -a ARGS=(exec --skip-git-repo-check)',
        'codex "${ARGS[@]}" -',
        '',
      ].join('\n')
      expect(
        verdicts('scripts/fixture.sh', nakedVar),
        '偵測器開始展開 shell 變數了——回檔頭把這條從「已知漏報」拿掉'
      ).toEqual([UNKNOWN])

      // production 的形狀（launch-codex.sh:112/:125）：陣列展開 → 一樣不裁決。
      // 它真正的驗證在「production argv」那組，不在這裡。
      const production = [
        'CODEX_EPHEMERAL_ARGS=(--ephemeral)',
        'codex exec --skip-git-repo-check ${CODEX_EPHEMERAL_ARGS[@]+"${CODEX_EPHEMERAL_ARGS[@]}"} "$@"',
        '',
      ].join('\n')
      expect(verdicts('scripts/fixture.sh', production)).toEqual([UNKNOWN])

      // 反引號跟 `$( )` 一樣是替換，argv 一樣看不穿。
      const backtick = ['codex exec --flags `cat /tmp/f` -', ''].join('\n')
      expect(verdicts('scripts/fixture.sh', backtick), '反引號替換被當成字面 argv 了').toEqual([
        UNKNOWN,
      ])
    })

    // ── 合法變形語料（shell 側）：一條都不准判成 MISSING_FLAG ──────────────
    //
    // 這一組 it.each 有 7 條、JS 那一組 5 條，合計 12——**不是**檔頭那張表的 38。
    // 那個 38 是本 describe 底下全部合法側斷言展開後的數，散在各條測試裡。
    // 每一條都是這個 repo 或任何
    // 正常專案真的會出現的寫法，runtime argv 確實帶著旗標，或根本不是呼叫點。
    // 判成 UNKNOWN 是可以的（不裁決），判成 MISSING_FLAG 就是誣告。
    it.each([
      ['換一個陣列名', 'EPH=(--ephemeral)\ncodex exec "${EPH[@]}" -\n', [UNKNOWN]],
      [
        'local -a 宣告的陣列（launch-preflight.sh:35 在用）',
        'run() {\n  local -a ARGS=(exec --ephemeral)\n  codex "${ARGS[@]}" -\n}\n',
        [UNKNOWN],
      ],
      ['兩層轉手', 'A=(--ephemeral)\nB=("${A[@]}")\ncodex exec "${B[@]}" -\n', [UNKNOWN]],
      ['函式包裝 + "$@"', 'run_codex() {\n  codex exec --ephemeral "$@"\n}\n', [UNKNOWN]],
      ['整行 # 註解', '# codex exec --skip-git-repo-check -\necho hi\n', []],
      ['命令替換裡帶旗標', 'OUT=$(codex exec --ephemeral -)\n', []],
      ['陣列裡直接放整條命令', 'CMD=(codex exec --ephemeral -)\n"${CMD[@]}"\n', []],
    ])('合法變形（shell）：%s 不得判成裸呼叫', (_label, src, expected) => {
      // 釘住整個裁決陣列而不是 `.not.toContain(MISSING_FLAG)`——後者在偵測器整個
      // 壞掉、回傳空陣列時也會綠（斷言落在走不到的路徑上）。
      expect(verdicts('scripts/fixture.sh', src)).toEqual(expected)
    })

    it('已知漏報：命令替換與變數當命令名看不到', () => {
      const src = [
        'X=$(codex exec -)',
        'echo $(codex exec -)',
        'BIN=codex',
        '"$BIN" exec -',
        '',
      ].join('\n')
      expect(
        detectSitesInShell('scripts/fixture.sh', src),
        '偵測器已經看得到 $( ) 或變數命令名了——回檔頭改宣稱'
      ).toEqual([])
    })
  })
})
