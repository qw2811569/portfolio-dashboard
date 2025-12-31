#!/usr/bin/env node
// @ts-check
// self-hosted runner 的 `_work` 在 job 之間持久（設計如此），所以同一個 checkout 目錄
// 會被所有 self-hosted job 輪流用。只要其中一支用 shallow checkout（沒寫 fetch-depth
// 或寫 1），它就把共用的 .git 變 shallow；下一支 fetch-depth: 0 的 job 再 --unshallow，
// 每來回一次就多一個 ~680MB 的 pack，而且從不回收。2026-09-10 那顆 .git 疊到 27 個
// pack／14 GiB，撞到 cleanup hook 的 15 GiB low-water 後把整個 runner fail-closed
// （issue #1137）；修法 PR #1138 沒合併，2026-10-01 又疊到 12 個 pack 再擋一次。
//
// 不變式：每一步 actions/checkout 都必須明寫 `fetch-depth: 0`，除非它在下面逐條宣告的例外裡。
// - 不從 runs-on 判斷 job 會不會落在共用的 self-hosted runner：自訂標籤可以長得像任何東西
//   （Codex runner R3 的 `runs-on: jcv-dev`、R5 的 `runs-on: ubuntu-99.99` 都穿過了用 runs-on 分類的版本）。
// - 本地 composite action（`uses: ./…`）裡的 checkout 也算，照呼叫它的 job（runner R7：composite 漏網）；
//   看不到裡面的本地 action（不是 composite、找不到 action.yml）一律算違規。
// - action 名稱不分大小寫（GitHub 把 `actions/CHECKout@v4` 當同一個 action 下載；runner R9 N4）。
// - `run:`（workflow 與本地 composite 裡的）直接寫的 git fetch／clone／pull 帶 `--depth` 這類參數也算違規
//   （runner R9 N1–N3）。照 bash 自己斷詞的規則讀（見 shellCommands），不是比字串：runner R11 比字串誤擋只是
//   印字的 `echo "git fetch --depth=1"`，R12 為此先拿掉引號內容，R13 又漏掉 `git fetch '--depth=1'`——同一類
//   兩次穿過修法，所以換模型（鐵律 16）。`shell:` 不是 bash、或 bash 帶了白名單外參數的步驟（sh 也算，
//   見 isReadableBashShell）讀不懂，一律算違規。
//   沒加引號的 glob（`*`、`?`、`[…]`、extglob 的 `@(…)` 這類）要看執行時目錄裡有哪些檔，所以「可能展開成」
//   git／子指令／shallow 參數就算（runner R27 P9，見 isShallowGitCommand）。擋的是寫法、偏保守：這不等於 bash 真正
//   交給 git 的參數——陣列、`for` 清單、沒加引號的 `echo git fetch --depth=1` 裡的字、引號包住的 `'*'` 也當成指令擋。
// - 看不到的範圍（明講）：外部 action（`owner/repo@ref`）與外部 reusable workflow 內部做的事；`run:` 呼叫的
//   腳本檔裡面的 git 指令；用變數、別名、函式、命令替換（`$(…)`、反引號）的輸出或 `${{ }}` 組出來的 git 指令
//   （glob 只能展開成跟樣式相符的檔名，所以判斷得了「可能是不是」；變數與命令輸出可以是任何字，判斷不了）；
//   指令名稱本身是 glob、又一起展開出子指令與參數（見 isShallowGitCommand）；整段當成字串交給別的程式執行的
//   指令（`bash -c "…"`、`eval "…"`、`ssh host "…"`、`bash <<< "…"`、`echo "…" | bash`）。這些要靠 runner 端
//   每個 job 結束時檢查共用 `.git` 是不是 shallow 的 runtime witness（#1137 的 B3，在 VM 的 hook 裡），
//   這支靜態 gate 不宣稱擋得住。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import YAML from 'yaml'

/** `actions/checkout@…`，不分大小寫 */
const CHECKOUT_USES_RE = /^actions\/checkout@/iu
/** git 底下會讓 repo 變 shallow 的子指令（`fetch-pack` 是 fetch 的底層；`submodule update --depth` 讓子模組變 shallow） */
const SHALLOW_GIT_SUBCOMMANDS = new Set(['fetch', 'clone', 'pull', 'fetch-pack', 'submodule'])
/** 會讓 repo 變 shallow 的長參數（`--unshallow` 不算）。git 接受唯一前綴的縮寫（`--dep=1` 就是 `--depth=1`），所以比前綴 */
const SHALLOW_OPTIONS = ['depth', 'shallow-since', 'shallow-exclude', 'deepen']
/** `shell:` 可以帶的 `-o` 選項：只改錯誤處理與印出，不改 bash 怎麼讀 `run:` */
const BASH_SAFE_SET_OPTIONS = new Set(['pipefail', 'errexit', 'nounset', 'xtrace', 'verbose'])

/**
 * `shell:` 寫 bash（可以帶路徑）這支 gate 才讀得懂。sh 不算：runner 上的 /bin/sh 可能是 dash 也可能是 bash，同一段字
 * 兩種讀法結果不同（runner R21 P4、R23 P5：照 POSIX 讀的分類兩輪都說錯），一律當讀不懂。bash 的參數只認白名單
 * （`{0}`、`--noprofile`、`--norc`、`-e`／`-u`／`-x`／`-v`、`-o pipefail` 這類）：`bash -c '<指令>' {0}` 跑的是 `-c`
 * 後面那串、根本不跑 `run:`，`-O …`、`--posix` 會改 bash 怎麼讀（runner R28 自查：舊版只看開頭是不是 bash，都放行）。
 * @param {unknown} shell
 */
function isReadableBashShell(shell) {
  if (typeof shell !== 'string') return false
  const [program, ...args] = shell.trim().split(/\s+/u)
  if (!/^(?:\S*\/)?bash$/u.test(program)) return false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '{0}' || arg === '--noprofile' || arg === '--norc') continue
    const cluster = /^-([euxv]*)(o?)$/u.exec(arg)
    if (!cluster || arg === '-') return false
    if (cluster[2]) {
      i += 1
      if (!BASH_SAFE_SET_OPTIONS.has(args[i])) return false
    }
  }
  return true
}

/** @param {string} word */
const isShallowOption = (word) => {
  const option = /^--([a-z][a-z-]*)(?:=|$)/iu.exec(word)
  return option !== null && SHALLOW_OPTIONS.some((o) => o.startsWith(option[1].toLowerCase()))
}

/** shallow 參數的每個可能寫法開頭：`--d`、`--de`、…、`--depth`、`--shallow-since` 的每個前綴（git 接受唯一前綴縮寫） */
const SHALLOW_OPTION_PREFIXES = [
  ...new Set(SHALLOW_OPTIONS.flatMap((o) => Array.from(o, (_, i) => `--${o.slice(0, i + 1)}`))),
]

/** @typedef {{star: true} | {star: false, test: (ch: string) => boolean}} GlobToken glob 片段：任何字串，或比對一個字的條件 */

/** @type {GlobToken} */
const GLOB_STAR = Object.freeze({ star: true })
/** @type {GlobToken} */
const GLOB_ANY = Object.freeze({ star: false, test: () => true })

/**
 * `[` 在 start：bash 的 bracket expression（`[!…]`／`[^…]` 反向；緊接在開頭的 `]` 是字面；`a-z` 是範圍）。回傳比對
 * 一個字的片段與結尾 `]` 的位置；沒有結尾回 null（bash 把 `[` 當字面）。`[:alpha:]` 這類字元類、`[=e=]`、`[.x.]` 不逐一
 * 模擬：有它們的 bracket 一律當成任何字都可能比對到（保守；真 bash：`--dep[[:alpha:]]h=1` 展開成 `--depth=1`）。
 * @param {string} word
 * @param {number} start
 * @returns {{token: GlobToken, end: number} | null}
 */
function bracketExpression(word, start) {
  let j = start + 1
  const negate = word[j] === '!' || word[j] === '^'
  if (negate) j += 1
  /** @type {[string, string][]} */
  const ranges = []
  let anyClass = false
  for (let first = true; j < word.length; first = false) {
    const c = word[j]
    if (c === ']' && !first) {
      /** @param {string} ch */
      const test = (ch) => anyClass || ranges.some(([lo, hi]) => ch >= lo && ch <= hi) !== negate
      return { token: { star: false, test }, end: j }
    }
    const kind = word[j + 1]
    const term =
      c === '[' && (kind === ':' || kind === '=' || kind === '.')
        ? word.indexOf(`${kind}]`, j + 2)
        : -1
    if (term >= 0) {
      anyClass = true
      j = term + 2
    } else if (word[j + 1] === '-' && j + 2 < word.length && word[j + 2] !== ']') {
      ranges.push([c, word[j + 2]])
      j += 3
    } else {
      ranges.push([c, c])
      j += 1
    }
  }
  return null
}

/**
 * bash 的 pathname expansion（glob）：`*`、`?`、`[…]`（extglob 的 `@(…)` 這類在斷詞時已經整組換成 `*`，見 shellCommands）。
 * 把一個詞拆成 glob 片段，沒有 glob 回 null。展開成什麼要看執行時目錄裡有哪些檔——
 * 同一支 `run:` 可以先建一個叫 `--depth=1` 的檔再寫 `--dep?h=1`（runner R27 P9），所以只問「有沒有可能」。引號裡的
 * glob 字元 bash 不展開，但這裡已經拿掉引號、分不出來：一律當可能展開（保守：引號包住的 `--dep?h=1` git 本來就不認，
 * 擋了也只是擋一個本來就會失敗的指令）。大小寫不在這裡處理，見 globReaches。
 * @param {string} word
 * @returns {GlobToken[] | null}
 */
function globTokens(word) {
  if (!/[*?[]/u.test(word)) return null
  /** @type {GlobToken[]} */
  const tokens = []
  for (let i = 0; i < word.length; i += 1) {
    const c = word[i]
    const bracket = c === '[' ? bracketExpression(word, i) : null
    if (c === '*') {
      tokens.push(GLOB_STAR)
    } else if (c === '?') {
      tokens.push(GLOB_ANY)
    } else if (bracket) {
      tokens.push(bracket.token)
      i = bracket.end
    } else {
      tokens.push({ star: false, test: (ch) => ch === c })
    }
  }
  return tokens
}

/**
 * glob 片段能不能比對到 literal（小寫）：`whole` 為 true 要剛好整串；false 只要能比對到「以 literal 開頭」的某個字串
 * （剩下的片段一定比對得到某個字）。每個字大小寫各試一次：不能先把樣式轉小寫，`[!A-Z]` 轉成 `[!a-z]` 意思就反了
 * （真 bash：`g[!A-Z]t` 展開成 `git`）；兩種都試也涵蓋 `shopt -s nocaseglob`。
 * @param {GlobToken[]} tokens
 * @param {string} literal
 * @param {boolean} whole
 */
function globReaches(tokens, literal, whole) {
  /** @type {Map<string, boolean>} */
  const memo = new Map()
  /** @param {number} ti @param {number} k @returns {boolean} */
  const go = (ti, k) => {
    const key = `${ti},${k}`
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    let result
    if (k === literal.length && !whole) result = true
    else if (ti === tokens.length) result = k === literal.length
    else {
      const t = tokens[ti]
      if (t.star) result = go(ti + 1, k) || (k < literal.length && go(ti, k + 1))
      else
        result =
          k < literal.length &&
          (t.test(literal[k]) || t.test(literal[k].toUpperCase())) &&
          go(ti + 1, k + 1)
    }
    memo.set(key, result)
    return result
  }
  return go(0, 0)
}

/** 這個詞是 literal（不分大小寫），或是可能展開成 literal 的 glob @param {string} word @param {string} literal */
const couldBe = (word, literal) => {
  if (word.toLowerCase() === literal) return true
  const tokens = globTokens(word)
  return tokens !== null && globReaches(tokens, literal, true)
}

/** 這個詞是 shallow 參數，或是可能展開成 shallow 參數的 glob（例如 `--dep?h=1`） @param {string} word */
const couldBeShallowOption = (word) => {
  if (isShallowOption(word)) return true
  const tokens = globTokens(word)
  return (
    tokens !== null &&
    SHALLOW_OPTION_PREFIXES.some(
      (prefix) => globReaches(tokens, prefix, true) || globReaches(tokens, `${prefix}=`, false)
    )
  )
}

/**
 * 一個 simple command（斷好詞、拿掉引號）是不是會讓 repo 變 shallow 的 git 指令：有一個詞是 git（可以帶路徑，
 * 例如 `/usr/bin/git`），後面有 fetch／clone／pull 這類子指令，再後面有 `--depth` 這類參數。不要求 git 在指令
 * 開頭，所以 `sudo git …`、`env X=1 git …`、`xargs git …` 都算；代價是沒加引號的 `echo git fetch --depth=1` 也算。
 * 每個位置都把 glob 算進去：可能展開成 git、子指令、shallow 參數的詞都當成是（runner R27 P9）。一個 glob 詞可能展開成
 * 好幾個詞，排序看 runner 的 locale（glibc 的 en_US.UTF-8 排序忽略 `-`，`fetch` 會排在 `--shallow-since=…` 前面），
 * 所以子指令與參數可以是同一個 glob 詞：`git *` 也算。git 本身不跟子指令共用一個詞：單獨一個 `*` 的指令很常見
 * （case 的 `*)` 斷出來就是），全擋會誤擋真 workflow；指令名稱是 glob、又展開出子指令與參數，交給 runner 端的檢查。
 * @param {string[]} words
 */
export function isShallowGitCommand(words) {
  const git = words.findIndex((w) => couldBe(path.posix.basename(w), 'git'))
  if (git < 0) return false
  const sub = words.findIndex(
    (w, i) => i > git && [...SHALLOW_GIT_SUBCOMMANDS].some((s) => couldBe(w, s))
  )
  // 參數最早可以在哪個詞：子指令是 glob 的話，同一個詞也可以
  const option = sub >= 0 && globTokens(words[sub]) !== null ? sub : sub + 1
  return sub >= 0 && words.some((w, i) => i >= option && couldBeShallowOption(w))
}

/** `$'…'` 的單字元跳脫（bash 的 ANSI-C quoting）；不認得的跳脫照 bash 保留反斜線 */
const ANSI_C_ESCAPES = new Map(
  /** @type {[string, number][]} */ ([
    ['a', 7],
    ['b', 8],
    ['e', 27],
    ['E', 27],
    ['f', 12],
    ['n', 10],
    ['r', 13],
    ['t', 9],
    ['v', 11],
    ['\\', 92],
    ["'", 39],
    ['"', 34],
    ['?', 63],
  ]).map(([key, code]) => [key, String.fromCharCode(code)])
)

/** @param {string} body `$'` 與結尾 `'` 之間的原文 */
function decodeAnsiC(body) {
  return body.replace(
    /\\(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|c(.)|(.))/gsu,
    (whole, oct, hex, u4, u8, ctrl, ch) => {
      if (oct) return String.fromCharCode(parseInt(oct, 8))
      if (hex) return String.fromCharCode(parseInt(hex, 16))
      if (u4 || u8) {
        const code = parseInt(u4 || u8, 16)
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole
      }
      if (ctrl) return String.fromCharCode(ctrl.charCodeAt(0) & 31)
      return ANSI_C_ESCAPES.get(ch) ?? whole
    }
  )
}

/** 一個詞經 brace expansion 最多展開成幾個詞；超過就當看不出 git 實際收到什麼 */
const MAX_BRACE_WORDS = 1000

/**
 * `{x..y[..n]}` 的內容：兩端都是整數或都是單一字母。照 bash 4+（bash 原始碼 braces.c 的 mkseq）：方向由兩端決定，
 * 間隔 n 取絕對值、0 當 1；任一端有前導零就補到兩端字數較長的寬度（含負號）。
 * 只照 4+、不照 3.2：3.2 只會**少**展開（不補零、帶間隔的照字面），照字面留下的 `{` 不可能出現在選項名裡讓它變成
 * `--depth`，補零也只改數字——所以 3.2 不可能讓 git 收到 4+ 沒有的 shallow 參數（runner R18 的兩版合併因此收回）。
 * 不是合法序列回 null；最多產生 MAX_BRACE_WORDS + 1 個，多出來那個讓呼叫端知道超過上限。
 * @param {string} body
 * @param {boolean[]} quoted
 * @returns {string[] | null}
 */
function braceSequence(body, quoted) {
  if (quoted.some(Boolean)) return null
  const match = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/u.exec(body)
  if (!match) return null
  const [, from, to, by] = match
  const numeric = /^-?\d+$/u.test(from)
  if (numeric !== /^-?\d+$/u.test(to)) return null
  const step = Math.abs(Number(by ?? 1)) || 1
  const a = numeric ? Number(from) : from.charCodeAt(0)
  const b = numeric ? Number(to) : to.charCodeAt(0)
  const width =
    numeric && (/^-?0\d/u.test(from) || /^-?0\d/u.test(to)) ? Math.max(from.length, to.length) : 0
  /** @type {string[]} */
  const items = []
  for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? step : -step) {
    if (items.length > MAX_BRACE_WORDS) break
    if (!numeric) items.push(String.fromCharCode(v))
    else if (width === 0) items.push(String(v))
    else
      items.push(`${v < 0 ? '-' : ''}${String(Math.abs(v)).padStart(width - (v < 0 ? 1 : 0), '0')}`)
  }
  return items
}

/**
 * bash 的 brace expansion：沒加引號的 `{a,b}`（同一層至少一個逗號）與 `{x..y[..n]}` 展開成好幾個詞，由左到右、
 * 巢狀的也展開（runner R15：`git fe{t..t}ch --dep{t..t}h=1`，git 收到的是 fetch、--depth=1）。
 * `quoted[i]`＝第 i 個字來自引號、跳脫或 `$…` 的原文，那些 `{`、`,`、`}` 不算；不是合法展開式的大括號照字面留著。
 * 序列照 bash 4+（見 braceSequence）。
 * @param {string} text
 * @param {boolean[]} quoted
 * @returns {string[] | null} 展開超過 MAX_BRACE_WORDS 個詞回 null
 */
export function braceExpand(text, quoted) {
  /** @type {string[]} */
  const out = []
  /** @param {string} t @param {boolean[]} q @returns {boolean} 還在上限內 */
  const expand = (t, q) => {
    for (let open = 0; open < t.length; open += 1) {
      if (t[open] !== '{' || q[open]) continue
      let depth = 0
      let close = -1
      /** @type {number[]} */
      const commas = []
      for (let j = open + 1; j < t.length && close < 0; j += 1) {
        if (q[j]) continue
        if (t[j] === '{') depth += 1
        else if (t[j] === '}') {
          if (depth === 0) close = j
          else depth -= 1
        } else if (t[j] === ',' && depth === 0) commas.push(j)
      }
      if (close < 0) continue
      /** @type {[string, boolean[]][]} */
      const parts = []
      if (commas.length > 0) {
        let from = open + 1
        for (const end of [...commas, close]) {
          parts.push([t.slice(from, end), q.slice(from, end)])
          from = end + 1
        }
      } else {
        const items = braceSequence(t.slice(open + 1, close), q.slice(open + 1, close))
        if (items === null) continue
        if (items.length > MAX_BRACE_WORDS) return false
        for (const item of items) parts.push([item, Array.from(item, () => true)])
      }
      for (const [middle, middleQuoted] of parts) {
        const next = t.slice(0, open) + middle + t.slice(close + 1)
        if (!expand(next, [...q.slice(0, open), ...middleQuoted, ...q.slice(close + 1)]))
          return false
      }
      return true
    }
    out.push(t)
    return out.length <= MAX_BRACE_WORDS
  }
  return expand(text, quoted) ? out : null
}

/**
 * 把 bash 腳本照 bash 自己斷詞的規則切成一個個 simple command 的詞：引號拿掉但內容留在同一個詞裡
 * （`'git' fetch '--depth=1'` 就是 git、fetch、--depth=1；`echo "git fetch --depth=1"` 只是 echo 加一個詞）、
 * 反斜線跳脫、`\` 換行續行、詞首的 `#` 到行尾是註解、`; & | ( )` 與換行切開指令（`&>`、`>&` 是重導向，不切開）。
 * `$(…)`、反引號、`<(…)`／`>(…)` 裡面是另一段指令，另外斷一次、原文留在外面那個詞裡；`${…}` 只找它裡面的
 * `$(…)`／反引號／沒被引號包住的 `<(…)`。`$((…))` 與 `((…))` 是算術：照 bash，兩個 `)` 緊挨著才是（否則是 `(`
 * 包 `(`），裡面只有 `$(…)`、反引號、`${…}` 會執行（runner R23 P6：`$((git fetch --depth=1))` 在 bash 是算術錯誤，
 * git 不會被呼叫）；引號規則兩種算術不同，`((…))` 版本間也不同，見 arithmeticBody。沒加引號的 `{a,b}`、`{x..y}` 照 bash 展開成好幾個詞（見 braceExpand）。
 * here-doc 的內文一律當指令再斷一次：它可能被餵給 shell（`bash <<EOF`、`cat <<'EOF' | bash`），未加引號的分隔字
 * 還會展開裡面的 `$(…)`；代價是純資料的 here-doc 裡寫 `git fetch --depth=1` 也會擋（runner R15 P1，保守、刻意）。
 * 內文斷不完（例如有撇號的說明文字）不算錯，bash 讀到那裡也一樣把後面當成字串。
 * 仍是近似：case 樣式裡沒配對的 `)` 會讓 `$(…)` 提早結束（後面的字照樣斷，只是歸到外層的指令）。
 * 斷出來的詞不等於 bash 真正交給程式的參數：不做 glob 展開（交給 isShallowGitCommand 判斷「可能展開成什麼」；
 * extglob 的 `@(…)` 這類整組換成 `*`，括號裡也另外斷一次），也不分辨陣列賦值、`for` 清單這類只是資料的詞。
 * @param {string} script
 * @returns {{commands: string[][], problems: string[]}} problems：引號、`$(…)` 之類沒有結尾，斷不完
 */
export function shellCommands(script) {
  /** @type {{commands: string[][], problems: string[]}} */
  const out = { commands: [], problems: [] }
  lexCommands(script, 0, false, out, false)
  // `((…))` 兩種讀法會各自斷到同一段指令，同一個問題可能報兩次
  return { commands: out.commands, problems: [...new Set(out.problems)] }
}

/**
 * @param {string} src
 * @param {number} start
 * @param {boolean} nested 在 `$(…)`／`<(…)` 裡：同一層的 `)` 結束
 * @param {{commands: string[][], problems: string[]}} out
 * @param {boolean} tolerant here-doc 內文：斷不完不報
 * @returns {number} 讀到哪裡（`)` 的下一格，或字串尾）
 */
function lexCommands(src, start, nested, out, tolerant) {
  /** @type {string[]} */
  let words = []
  /** @type {string | null} */
  let word = null
  /** `word` 每個字是不是來自引號、跳脫或 `$…` 的原文（那些字不做 brace expansion） @type {boolean[]} */
  let quotedMask = []
  /** @type {{stripTabs: boolean} | null} */
  let heredocNext = null
  /** @type {{delimiter: string, stripTabs: boolean}[]} */
  const heredocs = []
  let parens = 0
  /** @param {string} text @param {boolean} quoted */
  const add = (text, quoted) => {
    word = (word ?? '') + text
    for (let k = 0; k < text.length; k += 1) quotedMask.push(quoted)
  }
  const endWord = () => {
    if (word === null) return
    if (heredocNext) {
      heredocs.push({ delimiter: word, ...heredocNext })
    } else {
      const expanded = braceExpand(word, quotedMask)
      if (expanded === null) problem(`{…} 展開超過 ${MAX_BRACE_WORDS} 個詞`)
      else words.push(...expanded)
    }
    heredocNext = null
    word = null
    quotedMask = []
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) out.commands.push(words)
    words = []
  }
  /** @param {string} why */
  const problem = (why) => {
    if (!tolerant) out.problems.push(why)
  }
  /** `(` 在 open：裡面當另一段指令斷完，回傳 `)` 的下一格 @param {number} open */
  const commandsEnd = (open) => lexCommands(src, open + 1, true, out, tolerant)
  /**
   * `((` 的第一個 `(` 在 i：照 bash，配對到的兩個 `)` 緊挨著（`))`）才是算術，回傳結尾的下一格；否則回 -1
   * （真 bash：`$((git fetch --depth=1) )`、`((git fetch --depth=1) )` 都是 `(` 包 `(`，git 會執行）。引號裡的括號不算。
   * @param {number} i
   */
  const arithmeticEnd = (i) => {
    let depth = 0
    for (let j = i; j < src.length; j += 1) {
      const c = src[j]
      if (c === '\\') {
        j += 1
      } else if (c === "'") {
        const close = src.indexOf("'", j + 1)
        if (close < 0) return -1
        j = close
      } else if (c === '"') {
        let k = j + 1
        while (k < src.length && src[k] !== '"') k += src[k] === '\\' ? 2 : 1
        if (k >= src.length) return -1
        j = k
      } else if (c === '(') {
        depth += 1
      } else if (c === ')') {
        depth -= 1
        if (depth <= 1) return depth === 1 && src[j + 1] === ')' ? j + 2 : -1
      }
    }
    return -1
  }
  /**
   * 算術的內容 [from, to)。會執行的只有 `$(…)`（含巢狀算術）、反引號、`${…}`（以及它裡面沒被引號包住的 `<(…)`）；
   * 引號怎麼算看是哪一種算術（本機 /bin/bash 3.2 逐格驗過）：
   *   - `$((…))`：像在雙引號裡——單引號只是字，`$(( '$(cmd)' ))` 照樣執行；`${X:-<(cmd)}` 不執行
   *   - `((…))`：bash 3.2 照一般規則——單引號擋得住、`${X:-<(cmd)}` 會執行（runner R25 P7）；但手冊（現行 bash）寫的是
   *     「像在雙引號裡」，那樣單引號就只是字（R25 P8 的 `(( x = '$(cmd)' ))` 會執行）。runner 上是 bash 5、本機驗不到，
   *     所以 `((…))` 兩種讀法各掃一次，哪一種會執行都收（擋的是寫法，見 walkSteps 的訊息）
   * @param {number} from @param {number} to @param {boolean} command `((…))` 指令（不是 `$((…))` 展開）
   */
  const arithmeticBody = (from, to, command) => {
    // 讀法一：像在雙引號裡
    for (let j = from; j < to; ) {
      const c = src[j]
      if (c === '\\') {
        j += 2
      } else if (c === '$' && src[j + 1] === '(') {
        j = dollarParenEnd(j)
      } else if (c === '$' && src[j + 1] === '{') {
        j = bracedEnd(j, true)
      } else if (c === '`') {
        j = backquoteEnd(j)
      } else {
        j += 1
      }
    }
    if (!command) return
    // 讀法二（只給 `((…))`）：一般規則——單引號裡不展開；雙引號裡照雙引號；`${…}` 照沒引號（裡面的 `<(…)` 會跑）
    for (let j = from; j < to; ) {
      const c = src[j]
      if (c === '\\') {
        j += 2
      } else if (c === "'") {
        const close = src.indexOf("'", j + 1)
        j = close < 0 || close >= to ? to : close + 1
      } else if (c === '"') {
        let k = j + 1
        while (k < to && src[k] !== '"') {
          if (src[k] === '\\') k += 2
          else if (src[k] === '$' && src[k + 1] === '(') k = dollarParenEnd(k)
          else if (src[k] === '$' && src[k + 1] === '{') k = bracedEnd(k, true)
          else if (src[k] === '`') k = backquoteEnd(k)
          else k += 1
        }
        j = k + 1
      } else if (c === '$' && src[j + 1] === '(') {
        j = dollarParenEnd(j)
      } else if (c === '$' && src[j + 1] === '{') {
        j = bracedEnd(j, false)
      } else if (c === '`') {
        j = backquoteEnd(j)
      } else {
        j += 1
      }
    }
  }
  /** `$(` 在 i：算術 `$((…))` 或指令替換 `$(…)`，該斷的斷完，回傳結尾的下一格 @param {number} i */
  const dollarParenEnd = (i) => {
    if (src[i + 2] === '(') {
      const end = arithmeticEnd(i + 1)
      if (end > 0) {
        arithmeticBody(i + 3, end - 2, false)
        return end
      }
    }
    return commandsEnd(i + 1)
  }
  /** 開頭反引號在 i：裡面當另一段指令斷完（不動目前的詞），回傳結尾反引號的下一格 @param {number} i */
  const backquoteEnd = (i) => {
    let inner = ''
    let j = i + 1
    while (j < src.length && src[j] !== '`') {
      const next = src[j + 1]
      if (src[j] === '\\' && (next === '`' || next === '\\' || next === '$')) {
        inner += next
        j += 2
      } else {
        inner += src[j]
        j += 1
      }
    }
    if (j >= src.length) {
      problem('反引號沒有結尾')
      return src.length
    }
    lexCommands(inner, 0, false, out, tolerant)
    return j + 1
  }
  /**
   * `${…}`，`$` 在 i：找配對的 `}`，裡面的 `$(…)`、反引號、`<(…)`／`>(…)`（沒被引號包住時）另外斷，回傳結尾的下一格
   * @param {number} i @param {boolean} inDouble
   */
  const bracedEnd = (i, inDouble) => {
    let depth = 0
    let single = false
    let double = false
    let j = i + 1
    while (j < src.length) {
      const c = src[j]
      if (single) {
        // 單引號裡什麼都不展開，反斜線也只是字
        if (c === "'") single = false
        j += 1
      } else if (c === '\\') {
        j += 2
      } else if (c === "'" && !inDouble && !double) {
        single = true // 外層是雙引號時單引號只是字（真 bash：`"${X:-'$(cmd)'}"` 照樣執行 cmd）
        j += 1
      } else if (c === '"') {
        double = !double
        j += 1
      } else if (c === '$' && src[j + 1] === '(') {
        j = dollarParenEnd(j)
      } else if (!inDouble && !double && (c === '<' || c === '>') && src[j + 1] === '(') {
        // `${X:-<(git fetch --depth=1)}`：完全沒被引號包住時 bash 照樣執行 process substitution（runner R17 P2）；
        // 外層或 `${…}` 裡的引號包住就照字面（R19 P3：`${X:-'<(…)'}`、`${X:-"<(…)"}` 只印字）
        j = commandsEnd(j + 1)
      } else if (c === '`') {
        j = backquoteEnd(j)
      } else {
        // 引號裡的 `}` 不算結尾（真 bash：`${X:-"}"}` 印出 `}`）
        if (!double && c === '{') depth += 1
        else if (!double && c === '}') {
          depth -= 1
          if (depth === 0) return j + 1
        }
        j += 1
      }
    }
    problem('${ 沒有結尾')
    return src.length
  }
  /** `$'…'`，內容從 i 開始：解開跳脫接進目前的詞，回傳結尾 `'` 的下一格 @param {number} i */
  const ansiC = (i) => {
    let j = i
    while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1
    if (j >= src.length) {
      problem("$'…' 沒有結尾")
      return src.length
    }
    add(decodeAnsiC(src.slice(i, j)), true)
    return j + 1
  }
  /** 雙引號，內容從 i 開始：回傳結尾 `"` 的下一格 @param {number} i */
  const doubleQuoted = (i) => {
    add('', true)
    let j = i
    while (j < src.length) {
      const c = src[j]
      if (c === '"') return j + 1
      if (c === '\\') {
        const next = src[j + 1]
        if (next === '\n') {
          j += 2
        } else if (next === '$' || next === '`' || next === '"' || next === '\\') {
          add(next, true)
          j += 2
        } else {
          add('\\', true)
          j += 1
        }
      } else if (c === '$') {
        j = dollar(j, true)
      } else if (c === '`') {
        const end = backquoteEnd(j)
        add(src.slice(j, end), true)
        j = end
      } else {
        add(c, true)
        j += 1
      }
    }
    problem('雙引號沒有結尾')
    return src.length
  }
  /** `$` 在 i：`$(…)`／`$((…))`、`${…}`、`$'…'`、`$"…"`，其他照字面；原文接進目前的詞 @param {number} i @param {boolean} inDouble */
  const dollar = (i, inDouble) => {
    const next = src[i + 1]
    if (next === '(' || next === '{') {
      const end = next === '(' ? dollarParenEnd(i) : bracedEnd(i, inDouble)
      add(src.slice(i, end), true)
      return end
    }
    if (!inDouble && next === "'") return ansiC(i + 2)
    if (!inDouble && next === '"') return doubleQuoted(i + 2)
    add('$', inDouble)
    return i + 1
  }
  /** 換行之後：把排隊的 here-doc 內文一份份讀掉，各自當另一段指令斷一次，回傳讀完的位置 @param {number} i */
  const hereDocBodies = (i) => {
    let j = i
    for (const { delimiter, stripTabs } of heredocs.splice(0)) {
      const lines = []
      while (j < src.length) {
        const newline = src.indexOf('\n', j)
        const line = src.slice(j, newline < 0 ? src.length : newline)
        j = newline < 0 ? src.length : newline + 1
        if ((stripTabs ? line.replace(/^\t+/u, '') : line) === delimiter) break
        lines.push(line)
      }
      lexCommands(lines.join('\n'), 0, false, out, true)
    }
    return j
  }

  let i = start
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') {
      if (src[i + 1] !== '\n') add(src[i + 1] ?? '\\', true) // 反斜線換行是續行：兩個字都不留
      i += 2
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1)
      if (close < 0) {
        problem('單引號沒有結尾')
        return src.length
      }
      add(src.slice(i + 1, close), true)
      i = close + 1
    } else if (c === '"') {
      i = doubleQuoted(i + 1)
    } else if (c === '`') {
      const end = backquoteEnd(i)
      add(src.slice(i, end), true)
      i = end
    } else if (c === '$') {
      i = dollar(i, false)
    } else if (c === '#' && word === null) {
      const newline = src.indexOf('\n', i)
      i = newline < 0 ? src.length : newline
    } else if (c === ' ' || c === '\t') {
      endWord()
      i += 1
    } else if (c === '\n') {
      endCommand()
      i = hereDocBodies(i + 1)
    } else if ((c === '<' || c === '>') && src[i + 1] === '(') {
      endWord()
      const end = commandsEnd(i + 1)
      add(src.slice(i, end), true)
      i = end
    } else if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      endWord()
      const stripTabs = src[i + 2] === '-'
      heredocNext = { stripTabs }
      i += stripTabs ? 3 : 2
    } else if (c === '<' || c === '>' || (c === '&' && src[i + 1] === '>')) {
      // 重導向（`>`、`>>`、`<`、`<<<`、`>&`、`&>`、`>|`）：運算子本身不是詞，也不切開指令
      endWord()
      i += 1
      while (i < src.length && '<>&|'.includes(src[i])) i += 1
    } else if (c === ';' || c === '&' || c === '|') {
      endCommand()
      i += 1
    } else if (c === '(' && word !== null && '@+!*?'.includes(word[word.length - 1])) {
      // extglob 的 `@(…)`、`+(…)`、`!(…)`、`*(…)`、`?(…)`（`shopt -s extglob` 之後才讀得懂；沒開時 bash 讀成語法錯誤，
      // 只有指令開頭的 `!(…)` 是「反向＋子 shell」）：括號裡當指令另外斷一次（兩種讀法都顧到），結尾也由這次斷詞照 bash
      // 的規則找——跳脫、引號裡的括號不算（runner R29 P10：自己數括號把 `@(\(|--depth=1)` 數成沒結尾、放行）。
      // 整組連同前面那個字換成 `*`：可能比對任何字串（保守；`@(origin|upstream)` 也算）。
      // 不看那個字有沒有被引號包住：`"@"(x)`、`\@(x)` 在真 bash 不管開不開 extglob 都是語法錯誤，怎麼讀都一樣
      const end = commandsEnd(i)
      word = word.slice(0, -1)
      quotedMask.pop()
      add('*', false)
      i = end
    } else if (c === '(' && src[i + 1] === '(' && arithmeticEnd(i) > 0) {
      // `((…))` 是算術指令（R23 P6 同一類：`((git fetch --depth=1))` 在 bash 是算術錯誤）：裡面只找會執行的
      const end = arithmeticEnd(i)
      arithmeticBody(i + 2, end - 2, true)
      add(src.slice(i, end), true)
      i = end
    } else if (c === '(') {
      parens += 1
      endCommand()
      i += 1
    } else if (c === ')') {
      endCommand()
      i += 1
      if (nested && parens === 0) return i
      parens = Math.max(0, parens - 1)
    } else {
      add(c, false)
      i += 1
    }
  }
  endCommand()
  if (nested) problem('$( 或 <( 沒有結尾')
  if (heredocNext) problem('<< 後面沒有分隔字')
  return src.length
}

/** 例外只能給 GitHub hosted 的這個 runs-on——self-hosted 不准 shallow，沒有例外可言 */
const EXEMPTABLE_RUNS_ON = 'ubuntu-24.04'

/**
 * 可以不寫 `fetch-depth: 0` 的 checkout，逐條宣告到**那一步**：(workflow, job, 第幾步) 寫死，而且那個 job 的
 * runs-on 必須**正好**是宣告的字串。宣告的步驟不存在、runs-on 不同、或它已經是 depth 0，都算宣告過期、gate 紅。
 * 清單本身由測試整份寫死（加一條就要改測試＝要人審）；runs-on 只准 `ubuntu-24.04`。
 * @type {readonly {workflow: string, job: string, step: number, runsOn: string, reason: string}[]}
 */
export const SHALLOW_EXEMPT = Object.freeze([
  Object.freeze({
    workflow: 'runner-cancel-canary.yml',
    job: 'runner-canary-preflight',
    step: 0,
    runsOn: EXEMPTABLE_RUNS_ON,
    reason:
      'GitHub hosted 一次性機器上只跑純輸入驗證；timeout-minutes: 2，完整歷史約 2 GiB，抓完整會超時',
  }),
])

/**
 * 例外清單本身的政策：只准 hosted 的 runs-on。
 * @param {readonly {workflow: string, job: string, step: number, runsOn: string}[]} list
 * @returns {string[]}
 */
export function exemptionPolicyViolations(list) {
  return list
    .filter((e) => e.runsOn !== EXEMPTABLE_RUNS_ON)
    .map(
      (e) =>
        `SHALLOW_EXEMPT 不合政策：${e.workflow} 的 job ${e.job} step[${e.step}] 的 runs-on 是 ${JSON.stringify(e.runsOn)}——例外只能給 ${EXEMPTABLE_RUNS_ON}`
    )
}

/**
 * @typedef {{jobId: string, runsOn: unknown, at: string, topLevelIndex: number | null, step: any}} Checkout
 */

/**
 * 走一串步驟，收集 actions/checkout；遇到本地 composite action 就展開它的步驟（照呼叫它的 job 算）。
 * @param {any[]} steps
 * @param {{jobId: string, runsOn: unknown, defaultShell: unknown, where: string, root: string | null, seen: Set<string>, topLevel: boolean, checkouts: Checkout[], problems: string[]}} ctx
 *   defaultShell：沒寫 `shell:` 的 run 步驟用哪個 shell（job／workflow 的 `defaults.run.shell`；composite 裡沒有）
 */
function walkSteps(steps, ctx) {
  steps.forEach((step, index) => {
    const uses = typeof step?.uses === 'string' ? step.uses : ''
    const at = `${ctx.where} · step[${index}]`
    if (typeof step?.run === 'string') {
      const shell = step.shell ?? ctx.defaultShell ?? 'bash'
      if (!isReadableBashShell(shell)) {
        ctx.problems.push(
          `${at}: shell ${JSON.stringify(shell)} 不是這支 gate 讀得懂的 bash——只照 bash 讀，參數只認 {0}、--noprofile、--norc、-e、-u、-x、-v、-o pipefail 這類（sh 在 runner 上可能是 dash 也可能是 bash，同一段字兩種讀法結果不同；bash -c 跑的是後面那串、不是 run:），看不出它會不會讓共用的 .git 變 shallow；改用 shell: bash`
        )
        return
      }
      const { commands, problems } = shellCommands(step.run)
      for (const why of problems)
        ctx.problems.push(`${at}: run 斷不了詞（${why}）——看不出它會不會讓共用的 .git 變 shallow`)
      if (commands.some(isShallowGitCommand)) {
        ctx.problems.push(
          `${at}: run 裡寫了會讓共用的 .git 變 shallow 的 git 指令（--depth 這類參數；擋的是寫法，不判斷執行時會不會走到）`
        )
        return
      }
    }
    if (CHECKOUT_USES_RE.test(uses)) {
      ctx.checkouts.push({
        jobId: ctx.jobId,
        runsOn: ctx.runsOn,
        at: `${at} ${step?.name ?? uses}`,
        topLevelIndex: ctx.topLevel ? index : null,
        step,
      })
      return
    }
    if (!uses.startsWith('./')) return
    if (ctx.root === null) {
      ctx.problems.push(
        `${at} ${uses}：本地 action 要有 repo root 才看得到裡面——不知道它會不會 checkout`
      )
      return
    }
    const dir = path.join(ctx.root, uses)
    const file = ['action.yml', 'action.yaml']
      .map((f) => path.join(dir, f))
      .find((f) => existsSync(f))
    if (!file) {
      ctx.problems.push(`${at} ${uses}：找不到 action.yml——不知道它會不會 checkout`)
      return
    }
    if (ctx.seen.has(file)) return // 循環引用：同一個 action 已經在這條呼叫鏈上展開過
    const action = YAML.parse(readFileSync(file, 'utf8'))
    if (action?.runs?.using !== 'composite') {
      ctx.problems.push(
        `${at} ${uses}：不是 composite action（runs.using=${JSON.stringify(action?.runs?.using)}）——看不到它會不會 checkout`
      )
      return
    }
    walkSteps(Array.isArray(action.runs.steps) ? action.runs.steps : [], {
      ...ctx,
      defaultShell: null, // composite 的 run 步驟必須自己寫 shell，不吃 workflow 的 defaults
      where: `${at} → ${uses}`,
      seen: new Set([...ctx.seen, file]),
      topLevel: false,
    })
  })
}

/**
 * @param {string} yamlText
 * @param {string} file `.github/workflows/<name>`
 * @param {string | null} root repo root（解析本地 action 用）；null＝看不到本地 action，遇到就算違規
 * @returns {{checkouts: Checkout[], problems: string[]}}
 */
function collect(yamlText, file, root) {
  const doc = YAML.parse(yamlText)
  const jobs =
    doc && typeof doc === 'object' && doc.jobs && typeof doc.jobs === 'object' ? doc.jobs : {}
  /** @type {Checkout[]} */
  const checkouts = []
  /** @type {string[]} */
  const problems = []
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!job || typeof job !== 'object') continue
    walkSteps(Array.isArray(job.steps) ? job.steps : [], {
      jobId,
      runsOn: job['runs-on'],
      defaultShell: job.defaults?.run?.shell ?? doc?.defaults?.run?.shell ?? null,
      where: `${file} · job ${jobId}`,
      root,
      seen: new Set(),
      topLevel: true,
      checkouts,
      problems,
    })
  }
  return { checkouts, problems }
}

/**
 * @param {string} yamlText
 * @param {string | null} [root]
 * @returns {string[]} `<job>#<step index>`（巢在 composite 裡的寫 `<job>#composite`；給測試確認 gate 真的看到東西）
 */
export function checkoutIds(yamlText, root = null) {
  return collect(yamlText, 'wf.yml', root).checkouts.map(
    ({ jobId, topLevelIndex }) => `${jobId}#${topLevelIndex ?? 'composite'}`
  )
}

/**
 * @param {string} yamlText
 * @param {string} file
 * @param {string | null} root
 * @returns {{violations: string[], exemptionsUsed: string[]}}
 */
function scan(yamlText, file, root) {
  const workflow = path.basename(file)
  const { checkouts, problems } = collect(yamlText, file, root)
  const violations = [...problems]
  const exemptionsUsed = []
  for (const { jobId, runsOn, at, topLevelIndex, step } of checkouts) {
    const depth = step?.with?.['fetch-depth']
    if (depth === 0) continue
    const exempt = SHALLOW_EXEMPT.find(
      (e) =>
        e.workflow === workflow &&
        e.job === jobId &&
        e.step === topLevelIndex &&
        runsOn === e.runsOn
    )
    if (exempt) {
      exemptionsUsed.push(`${exempt.workflow}:${exempt.job}:${exempt.step}`)
      continue
    }
    violations.push(`${at}: checkout must set fetch-depth: 0 (got ${JSON.stringify(depth)})`)
  }
  return { violations, exemptionsUsed }
}

/**
 * @param {string} yamlText
 * @param {string} file
 * @param {string | null} [root]
 * @returns {string[]} violations, one line each（file · job · step）
 */
export function checkoutDepthViolations(yamlText, file, root = null) {
  return scan(yamlText, file, root).violations
}

/**
 * @param {string} workflowsDir `<repo>/.github/workflows`
 */
export function run(workflowsDir) {
  const root = path.resolve(workflowsDir, '..', '..')
  const files = readdirSync(workflowsDir)
    .filter((f) => /\.ya?ml$/u.test(f))
    .sort()
  if (files.length === 0)
    return { ok: false, violations: [`${workflowsDir}: no workflow files found`] }
  const results = files.map((f) =>
    scan(readFileSync(path.join(workflowsDir, f), 'utf8'), `.github/workflows/${f}`, root)
  )
  const used = new Set(results.flatMap((r) => r.exemptionsUsed))
  const stale = SHALLOW_EXEMPT.filter((e) => !used.has(`${e.workflow}:${e.job}:${e.step}`)).map(
    (e) =>
      `SHALLOW_EXEMPT 過期：${e.workflow} 的 job ${e.job} step[${e.step}] 已經不存在、runs-on 不是 ${JSON.stringify(e.runsOn)}、或已經是 fetch-depth: 0——刪掉這條宣告`
  )
  const violations = [
    ...results.flatMap((r) => r.violations),
    ...stale,
    ...exemptionPolicyViolations(SHALLOW_EXEMPT),
  ]
  return { ok: violations.length === 0, violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const dir = process.argv[2] || path.join(process.cwd(), '.github/workflows')
  const r = run(dir)
  for (const v of r.violations) console.error(`FAIL: ${v}`)
  console.log(
    r.ok
      ? 'check-self-hosted-checkout-depth: PASS'
      : `check-self-hosted-checkout-depth: FAIL (${r.violations.length})`
  )
  process.exit(r.ok ? 0 : 1)
}
