#!/usr/bin/env node
// @ts-check
//
// Gate：所有進版控的 Node 模組（.mjs / .cjs）、.js 與 Python（.py）必須 parse 得過。
//
// 為什麼這道 gate 存在：
// `npm run lint` 是 `eslint src/ api/`，而全 repo 268 支 .mjs/.cjs 只有 1 支
// 落在那兩個目錄下。scripts/ 的 250+ 支 cron／deploy／check 腳本、docs/ 下的
// pipeline 腳本，語法全裸——沒有任何一關會讀它們。
//
// 2026-07-30 實證：團 2 PR D 的 pipeline/tiandi_bands.mjs:2 寫成
//   import { a } from (process.env.X ?? './fallback.mjs')
// static import 的來源只能是字串字面值，這是 SyntaxError。那支檔案從寫出來到
// review 抓到為止整支 parse 不了，而 20 支 check-*.mjs 全數綠燈——因為它們
// 都是語意檢查，全都預設「檔案至少 parse 得過」這個沒人驗的前提。
//
// #935：同一個洞也在 .js（eslint-rules/、scripts/、根目錄、public/、docs/ 不在 lint
// 範圍）與 .py（deploy/actions-runner、scripts/）上，所以擴到這兩類。三類各自守
// 「探索到 0 檔就拒絕給綠」：一類的 pathspec 打錯，不能被另一類的檔數蓋過。
//
// **這道 gate 擋不住什麼**（寫出來，免得它被當成比實際更大的保證）：
//   - import／require 的路徑解析與 named export 連結——`import x from './不存在'`
//     parse 得過。2026-07-30 的 tiandi_bands.mjs 就是這樣：修掉語法錯之後，
//     相對路徑仍少一層，照樣 parse OK 但跑不起來。
//   - Python 的 import 能不能解析：部分 .py 要 openpyxl／formulas，CI 裝不起，
//     所以只 compile 不 import。語法以**跑 gate 的那個 python3** 為準（輸出會印版本）。
//   - 執行期一切：exception、env、權限、相依、schema、型別、業務邏輯
//   - 動態產生或 eval 的 code
//   - `.jsx`／`.ts`／`.tsx`（JSX/TS 語法 node --check 不認，另案）
//   - JSON／JSONL／shell／YAML
//
// 為什麼 .mjs/.cjs/.js 用 `node --check` 而不是 acorn／espree：
// acorn 只是 eslint 的 transitive dep，直接 import 它等於押注別人的相依樹。
// `node --check` 用的是**跑這支 code 的那個 V8**，判準與 runtime 完全一致：
// .mjs=ESM（收 top-level await）、.cjs=CJS，.js 照最近的 package.json `type`
// 決定 goal——跟 Node 真正執行它時一樣，零設定。
// 代價是每檔一個 process；8-way pool。
//
// 例外：瀏覽器用 `<script src>`（沒有 type=module）載入的 classic script 不是 Node 跑的，
// 拿 ESM goal 檢查會兩頭錯（只有 strict mode 才擋的語法誤紅；`import` 在 classic
// script 不合法卻誤綠）。這些檔逐路徑列在 CLASSIC_SCRIPT_MANIFEST（附 loadedBy 證據），
// 改用 `vm.Script`（sloppy script goal）編譯。不憑目錄名猜；清單列了卻不是 tracked
// .js、或清單本身不見，都擋。
//
// 已知限制（#935 刻意不做）：本 gate 不檢查「被 HTML 以 classic 載入的 .js 都已登記」。
// 漏登的 classic script 會走 ESM goal：只用 classic 才合法的語法（`with`、八進位字面值）
// 會誤紅，classic 不合法的 `import` 會誤綠。HTML→script 盤點試過 regex 與 jsdom 兩版，
// 跨模型複審都找到「瀏覽器會載入、掃描器看不到」的形狀（例：Declarative Shadow DOM），
// 所以留給人工：新增被 HTML 以 classic 載入的 .js 時，要同時登記到
// config/parse-gate-classic-scripts.json。
//
// 為什麼 .py 用一個 `python3 -I -B` 子程序跑 `compile(..., 'exec')`：
//   - 不 import，所以不需要任何第三方套件
//   - `compile` 比 `ast.parse` 多抓 symtable 階段的 SyntaxError（例如 module 層的 `nonlocal`）
//   - **不用 py_compile**：它會寫 `__pycache__/*.pyc`，污染工作樹
//   - `-I`：不吃 PYTHON* env、不把 cwd 放進 sys.path；`-B`：不寫 bytecode
//   - 找不到 python3 → fail closed（不是跳過）
//   - 子程序回報的「檢查檔數」必須等於送進去的檔數，否則視為壞掉

import { execFile, spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import vm from 'node:vm'

const execFileAsync = promisify(execFile)

// 併發上限：再高的話 process 建立成本會蓋過平行化的收益，且 CI runner 只有 4 核。
const CONCURRENCY = 8

/** classic script 宣告清單（相對 repo root）。 */
export const CLASSIC_SCRIPT_MANIFEST = 'config/parse-gate-classic-scripts.json'

/**
 * @typedef {{ file: string, message: string }} ParseFailure
 */

/**
 * 對每個檔案跑 `node --check`，回報 parse 不過的那些。
 *
 * 讀不到的檔案**算失敗**而不是靜默跳過：靜默跳過會讓「掃 0 個檔」
 * 跟「268 個檔全過」給出同樣的綠燈，那是 vacuous pass。
 *
 * @param {readonly string[]} files
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<ParseFailure[]>}
 */
export async function findUnparseable(files, { cwd } = {}) {
  /** @type {ParseFailure[]} */
  const failures = []
  const queue = [...files]

  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const file = queue.shift()
      if (file === undefined) return
      try {
        await execFileAsync(process.execPath, ['--check', file], { cwd })
      } catch (error) {
        // stderr 才有 V8 指出的位置與原因；error.message 只有 "Command failed"。
        const stderr = String(/** @type {{ stderr?: unknown }} */ (error).stderr ?? '')
        failures.push({ file, message: (stderr || String(error)).trim() })
      }
    }
  })

  await Promise.all(workers)
  // 併發完成順序不固定，排序讓輸出與 CI log 可比對。
  return failures.sort((a, b) => a.file.localeCompare(b.file))
}

/**
 * 以 classic script goal（sloppy、非 module）編譯，回報 parse 不過的那些。
 * 只編譯不執行：`new vm.Script` 不跑 code。讀不到一樣算失敗。
 *
 * @param {readonly string[]} files
 * @param {{ cwd?: string }} [options]
 * @returns {ParseFailure[]}
 */
export function findUnparseableClassicScripts(files, { cwd = process.cwd() } = {}) {
  /** @type {ParseFailure[]} */
  const failures = []
  for (const file of files) {
    try {
      const source = readFileSync(path.resolve(cwd, file), 'utf8')
      new vm.Script(source, { filename: file })
    } catch (error) {
      const err = /** @type {Error} */ (error)
      failures.push({ file, message: `${err.name}: ${err.message}` })
    }
  }
  return failures.sort((a, b) => a.file.localeCompare(b.file))
}

// 子程序讀 stdin（NUL 分隔的路徑），逐檔 compile，最後印一行 JSON。
// 不 import 被檢查的檔、不寫 bytecode（不用 py_compile）。
const PYTHON_CHECKER = `
import json, sys, warnings
warnings.simplefilter('ignore')
paths = [p for p in sys.stdin.buffer.read().decode('utf-8').split('\\0') if p]
failures = []
checked = 0
for p in paths:
    checked += 1
    try:
        with open(p, 'rb') as fh:
            source = fh.read()
        compile(source, p, 'exec', dont_inherit=True)
    except SyntaxError as e:
        failures.append({'file': p, 'message': '%s: %s (line %s, col %s)' % (type(e).__name__, e.msg, e.lineno, e.offset)})
    except Exception as e:
        failures.append({'file': p, 'message': '%s: %s' % (type(e).__name__, e)})
print(json.dumps({'version': sys.version.split()[0], 'checked': checked, 'failures': failures}))
`

/**
 * 用一個 `python3 -I -B` 子程序 compile 所有 .py。
 * python3 不存在、子程序壞掉、回報的檢查檔數對不上——全部當失敗（fail closed）。
 *
 * @param {readonly string[]} files
 * @param {{ cwd?: string, python?: string }} [options]
 * @returns {Promise<{ version: string | null, failures: ParseFailure[], fatal: string | null }>}
 */
export async function findUnparseablePython(files, { cwd, python = 'python3' } = {}) {
  /** @type {{ code: number | null, stdout: string, stderr: string, spawnError: Error | null }} */
  const result = await new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    /** @type {Error | null} */
    let spawnError = null
    const child = spawn(python, ['-I', '-B', '-c', PYTHON_CHECKER], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))
    child.on('error', (error) => {
      spawnError = error
    })
    // 子程序起不來時寫 stdin 會 EPIPE；結果由 close／error 決定，這裡吞掉。
    child.stdin.on('error', () => {})
    child.on('close', (code) => resolve({ code, stdout, stderr, spawnError }))
    child.stdin.end(files.join('\0'))
  })

  if (result.spawnError) {
    const code = /** @type {{ code?: string }} */ (result.spawnError).code
    return {
      version: null,
      failures: [],
      fatal:
        code === 'ENOENT'
          ? `找不到 ${python}，無法驗 ${files.length} 個 .py`
          : `${python} 起不來（${result.spawnError.message}），無法驗 ${files.length} 個 .py`,
    }
  }

  /** @type {{ version?: unknown, checked?: unknown, failures?: unknown } | null} */
  let report = null
  try {
    report = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '')
  } catch {
    report = null
  }
  if (
    result.code !== 0 ||
    !report ||
    typeof report.version !== 'string' ||
    report.checked !== files.length ||
    !Array.isArray(report.failures)
  ) {
    return {
      version: null,
      failures: [],
      fatal:
        `${python} 子程序沒有正常回報（exit ${result.code}，送 ${files.length} 檔、` +
        `回報 ${report?.checked ?? '?'} 檔）\n${result.stderr.trim()}`.trim(),
    }
  }

  const failures = /** @type {ParseFailure[]} */ (report.failures)
  return {
    version: report.version,
    failures: [...failures].sort((a, b) => a.file.localeCompare(b.file)),
    fatal: null,
  }
}

/**
 * 版控中符合 pathspec 的檔案。
 * 用 git ls-files 而不是 glob：只有進版控的檔案才會影響別人，
 * 本機暫存檔／node_modules／gitignored 產物都不該讓 gate 變紅。
 * @param {readonly string[]} pathspecs
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<string[]>}
 */
async function trackedFiles(pathspecs, { cwd } = {}) {
  const { stdout } = await execFileAsync('git', ['ls-files', '-z', '--', ...pathspecs], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout.split('\0').filter(Boolean)
}

/**
 * 版控中的 .mjs / .cjs 清單。
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<string[]>}
 */
export function trackedNodeModules(options) {
  return trackedFiles(['*.mjs', '*.cjs'], options)
}

/**
 * 版控中的 .js 清單（goal 由 node --check 照 package.json type 決定，classic script 另計）。
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<string[]>}
 */
export function trackedJs(options) {
  return trackedFiles(['*.js'], options)
}

/**
 * 版控中的 .py 清單。
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<string[]>}
 */
export function trackedPython(options) {
  return trackedFiles(['*.py'], options)
}

/**
 * 讀 classic script 宣告清單並驗證：每筆都要是 tracked .js、有 loadedBy、不重複。
 * 清單不見或格式壞掉不是「沒有 classic script」——那會讓 classic script 默默改用
 * ESM goal 檢查，`import` 混進 classic script 也綠。所以一律回 errors。
 *
 * @param {readonly string[]} trackedJsFiles
 * @param {{ cwd?: string }} [options]
 * @returns {{ classic: string[], errors: string[] }}
 */
export function loadClassicScripts(trackedJsFiles, { cwd = process.cwd() } = {}) {
  /** @type {unknown} */
  let manifest
  try {
    manifest = JSON.parse(readFileSync(path.resolve(cwd, CLASSIC_SCRIPT_MANIFEST), 'utf8'))
  } catch (error) {
    return {
      classic: [],
      errors: [
        `${CLASSIC_SCRIPT_MANIFEST} 讀不到或不是合法 JSON：${/** @type {Error} */ (error).message}`,
      ],
    }
  }

  const entries = /** @type {{ classicScripts?: unknown }} */ (manifest)?.classicScripts
  if (!Array.isArray(entries)) {
    return { classic: [], errors: [`${CLASSIC_SCRIPT_MANIFEST} 缺 classicScripts 陣列`] }
  }

  const tracked = new Set(trackedJsFiles)
  /** @type {string[]} */
  const classic = []
  /** @type {string[]} */
  const errors = []
  for (const entry of entries) {
    const file = entry?.path
    if (typeof file !== 'string' || !file) {
      errors.push(`${CLASSIC_SCRIPT_MANIFEST}: 有一筆缺 path：${JSON.stringify(entry)}`)
      continue
    }
    if (typeof entry.loadedBy !== 'string' || !entry.loadedBy.trim()) {
      errors.push(`${CLASSIC_SCRIPT_MANIFEST}: ${file} 缺 loadedBy 證據（哪個 HTML 怎麼載入它）`)
    }
    if (!tracked.has(file)) {
      errors.push(`${CLASSIC_SCRIPT_MANIFEST}: ${file} 不是 tracked .js——清單列了卻找不到檔`)
      continue
    }
    if (classic.includes(file)) {
      errors.push(`${CLASSIC_SCRIPT_MANIFEST}: ${file} 重複列出`)
      continue
    }
    classic.push(file)
  }
  return { classic, errors }
}

/**
 * 跑整道 gate，回傳要印的訊息與是否通過。CLI 與測試共用。
 * @param {{ cwd?: string, python?: string }} [options]
 * @returns {Promise<{ ok: boolean, stdout: string[], stderr: string[] }>}
 */
export async function runParseGate({ cwd = process.cwd(), python } = {}) {
  /** @type {string[]} */
  const stdout = []
  /** @type {string[]} */
  const stderr = []

  const [nodeModules, jsFiles, pyFiles] = await Promise.all([
    trackedNodeModules({ cwd }),
    trackedJs({ cwd }),
    trackedPython({ cwd }),
  ])

  // 每一類各自守零探索：git ls-files 回空＝不在 repo 裡或 pathspec 打錯。
  // 零檔案掃出綠燈是假訊號，而且一類的 0 不能被另一類的檔數蓋過。
  const empty = [
    ['.mjs/.cjs', nodeModules],
    ['.js', jsFiles],
    ['.py', pyFiles],
  ].filter(([, files]) => files.length === 0)
  if (empty.length > 0) {
    for (const [label] of empty) {
      stderr.push(`check-parseable: git ls-files 找不到任何 ${label} —— 這不對，拒絕給綠燈`)
    }
    return { ok: false, stdout, stderr }
  }

  const { classic, errors: manifestErrors } = loadClassicScripts(jsFiles, { cwd })
  const classicSet = new Set(classic)
  const nodeChecked = [...nodeModules, ...jsFiles.filter((f) => !classicSet.has(f))]

  const [nodeFailures, python3] = await Promise.all([
    findUnparseable(nodeChecked, { cwd }),
    findUnparseablePython(pyFiles, { cwd, python }),
  ])
  const failures = [
    ...nodeFailures,
    ...findUnparseableClassicScripts(classic, { cwd }),
    ...python3.failures,
  ].sort((a, b) => a.file.localeCompare(b.file))

  const total = nodeModules.length + jsFiles.length + pyFiles.length
  let ok = true

  for (const message of manifestErrors) {
    stderr.push(`check-parseable: ${message}`)
    ok = false
  }
  if (python3.fatal) {
    stderr.push(`check-parseable: ${python3.fatal} —— 拒絕給綠燈`)
    ok = false
  }
  if (failures.length > 0) {
    stderr.push(`check-parseable: ${failures.length}/${total} 個檔案 parse 不過\n`)
    for (const { file, message } of failures) {
      stderr.push(`  ✗ ${file}`)
      for (const line of message.split('\n')) stderr.push(`      ${line}`)
      stderr.push('')
    }
    ok = false
  }

  if (ok) {
    stdout.push(
      `check-parseable: ${nodeModules.length} 個 .mjs/.cjs、${jsFiles.length} 個 .js` +
        `（其中 ${classic.length} 個 classic script）、${pyFiles.length} 個 .py` +
        `（Python ${python3.version}）全部 parse OK`
    )
  }
  return { ok, stdout, stderr }
}

async function main() {
  const { ok, stdout, stderr } = await runParseGate()
  for (const line of stdout) console.log(line)
  for (const line of stderr) console.error(line)
  if (!ok) process.exitCode = 1
}

// 被 import 當模組時不要自己跑起來。
/**
 * 這支是被直接執行、還是被 import 當模組？
 *
 * 不能寫 `import.meta.url === `file://${process.argv[1]}``（Qwen review R7 · P2），
 * 也不能只改成 `pathToFileURL(process.argv[1]).href`——兩層陷阱要一起處理：
 *   1. percent-encoding：import.meta.url 會編碼空白／CJK，字串拼接不會
 *   2. symlink：import.meta.url 已經是 realpath（macOS 的 /tmp 實為 /private/tmp），
 *      process.argv[1] 保持使用者打的樣子
 * 任一層對不上，main() 就不跑而 exit code 是 0 —— gate 自己產生假綠。
 * 實測 `/tmp/rg probe 空白/x.mjs`：
 *   import.meta.url = file:///private/tmp/rg%20probe%20%E7%A9%BA%E7%99%BD/x.mjs
 *   argv[1]         = /tmp/rg probe 空白/x.mjs
 * 兩層都踩到。比 realpath 才對。
 * @returns {boolean}
 */
function isDirectRun() {
  if (!process.argv[1]) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return realpathSync(self) === realpathSync(process.argv[1])
  } catch {
    // realpath 解不開（TOCTOU、權限、canonicalization error）時**不要回 false**
    // （Codex review R8）：回 false 的後果是 main() 不跑而 exit 0——靜默假綠。
    // 風險不對稱：誤判成 import＝gate 不跑、沒有訊號；誤判成 direct＝gate 多跑
    // 一次、看得見。所以退回比較未解析的絕對路徑；再不行就跑。
    try {
      return path.resolve(self) === path.resolve(process.argv[1])
    } catch {
      return true
    }
  }
}

if (isDirectRun()) {
  await main()
}
