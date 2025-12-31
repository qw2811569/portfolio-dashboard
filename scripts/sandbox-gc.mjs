#!/usr/bin/env node
// @ts-check
//
// 回收已經結束的 review／派工工作樹。
//
// ## 為什麼要這支
//
// `dispatch-residue.mjs` 未合併且不存在；派工殘骸的稽核目前沒有覆蓋（#1263 CR36-1039-A）。
// 沒有任何東西負責**回收**——所以殘骸每次都靠人記得手動刪，而「這輪已清」每次
// 都是真的、累積量卻沒人管（`project_dispatch_tmp_sandbox_accumulation`：
// 2026-08-27 一次清出 7.57 GiB）。2026-08-30 又手動清了三輪，`df` 前後差合計
// 約 4.3 GiB、共 12 個目錄：3 個是 PR 已合併的工作樹，9 個是 Codex R3/R4/R5 的
// review 沙箱。同一件事做第三次還在手動，就該進 runner（鐵律 15）。
//
// （上面每個數字都是 `df` 或目錄計數當場讀出來的。往後改這段請一併更新來源，
//   或直接刪掉數字——手打的證據會漂，而漂掉的證據比沒有證據更糟：它讓下一個人
//   停止檢查。）
//
// ## 判準：只收「證得出來已經結束」的
//
// 只看**註冊在 git 的工作樹**。掃目錄猜名字是反過來的偵測模型——未知形狀會被
// 猜成可刪。工作樹是可列舉的集合，而且每一個都能問出分支、PR 狀態、乾不乾淨。
// 未註冊殘骸不在這支範圍內；其稽核目前沒有覆蓋，見 #1263 CR36-1039-A。
//
// 一個工作樹要全部命中才回收，任何一項答不出來就**留著**：
//
//   1. 不是主工作樹、沒有被 `git worktree lock` 鎖住，也不是（或不包含）現在的 cwd
//   2. `git status --porcelain` 是空的（tracked 與 untracked 都沒有改動）
//   3. **沒有值錢的 gitignored 檔案**。`--porcelain` 預設看不到被 ignore 的東西，
//      而回收動作是 `rm -rf`——所以 `.env.local`（本機 secret）與 `.tmp/<topic>/`
//      （CLAUDE.md 明定多 LLM round 的 brief / consensus 只住這裡，不進 git）在舊版
//      判準下完全隱形，會被連坐刪掉。改用 `--ignored=matching` 列出來，扣掉一份
//      **可拋棄**清單（node_modules 等，重建成本已知）之後還有剩，就留著。
//      方向是「未知形狀預設保留」：可拋棄清單漏列一項，結果是少刪一個工作樹；
//      反過來用「不可刪清單」的話，漏列一項就是刪掉別人的東西。
//   4. **HEAD 被某個 `refs/remotes/origin/*` 涵蓋**——沒有任何東西只活在這個工作樹裡。
//      這一條同時管有分支的與 detached 的：R3 那批 review 沙箱是 detached，但它們的
//      HEAD 全都被對應的 origin 分支涵蓋，刪掉不會弄丟東西。
//   5. 有分支的話，該分支的 PR 要是 MERGED 或 CLOSED——**查不到 PR 就留著**，
//      「沒有 PR」不是「已經結束」。detached 沒有分支可問，靠第 3 條擋。
//   6. 沒有任何 process 的 cwd 在裡面
//   7. mtime 比 --min-age-hours（預設 2）更舊
//   8. 刪它不會連帶弄壞別的已登記工作樹（巢狀、同一目錄、登記路徑或 git 管理目錄經過它；比目錄身分 `dev:ino`，見 `nestedWorktree`）
//   9. 別的已登記工作樹沒有**用途這支沒模擬**的 git 設定（UNKNOWN；見 `CONFIG_MANIFEST`）。這台電腦的
//      `credential.helper`、`core.hooksPath`、remote URL 都是 UNKNOWN，所以預設模式幾乎什麼都不刪——
//      這是用戶選的「預設不刪，加旗標才刪」（#29）。加 `--accept-unverified-config` 才放行這一項，只限
//      這一次執行，刪之前先列出完整接受清單；它只豁免 UNKNOWN，不豁免第 8 項、名字絆線、讀不到
//   10. 本次 gc 的 PATH 沒有任何一項經過它
//
// ## 為什麼預設 dry-run
//
// 刪目錄不可逆。預設只印判決，要 `--apply` 才動手。
//
// ## 量空間一定要用 df
//
// APFS 的 clone 讓多個檔案共用同一塊 block，`du` 把共用的部分**每份都算一次**：
// 實測 `du` 說 4.1 GiB 的東西，刪掉只讓 `df` 多出 0.69 GiB（差六倍）。所以
// 「回收了多少」一律報 df 前後差，du 只當作「這坨有多大」的粗估並明講兩者不同。
//
// ## 這支**擋不住**什麼
//
// - `lsof` 只看得到本使用者列得出來的 process。別人跑的、或被 sandbox 隔開的
//   process 抓不到 cwd，第 6 項就會漏判。第 7 項的 mtime 門檻是第二道訊號，掃的是
//   **整棵樹裡最新的 mtime**（`newestMtimeMs`），不是只看根目錄——只看根目錄的話，
//   在既有子目錄裡寫檔完全不會反映出來，持續工作六小時的沙箱照樣被判成「夠舊」。
//   走訪跳過 node_modules / .git / dist 這類重建成本已知的產物（它們的 mtime 不代表
//   有人在用這棵樹），且**不跟隨 symlink**，並有一個 entry 上限（見 `newestMtimeMs`
//   裡的 `budget`，不在這裡重複數字）；掃不完時
//   取到的是已掃部分的最大值，也就是**偏向「比較新」**，方向是安全的。
// - 「PR 已 MERGED」不等於「那個工作樹的內容已經進 main」：分支被 merge 之後
//   有人又在工作樹裡 commit，擋這個的是第 4 項（HEAD 涵蓋性），不是第 5 項。
//
// - **mtime 會被第三方撥新，它不是可靠的年齡代理。** 2026-09-01 在這台機器上實測
//   `~/.codex/sessions`：路徑寫著 `2026/08/10` 的檔案 mtime 是 `2026-08-30 19:35`，
//   `2026/08/12` 的是 `2026-09-01 00:23`；整份 5.0G 裡 `find -mtime +14` 是**零個**。
//   不確定是什麼動的（掃描？備份？某次讀取？），但事實是它被改了。
//
//   對這支的影響是**誤留不是誤刪**——第 7 項是「太新就留著」，被撥新只會讓它更保守。
//   但那仍是失效模式：一棵真的沒人用的樹可能因為被外部工具碰過而永遠回收不掉，而
//   輸出會印「N 小時前才動過」，看起來像正常判斷。真的撞到就用 `--min-age-hours 0`
//   搭配前六項（那六項都不依賴時間）。**不要**改成信任路徑或檔名裡的日期——工作樹
//   的路徑不帶日期，那個替代訊號在這裡不存在。
//
// 用法：
//   node scripts/sandbox-gc.mjs                       # 只印判決
//   node scripts/sandbox-gc.mjs --apply               # 真的回收
//   node scripts/sandbox-gc.mjs --apply --accept-unverified-config   # 這一次接受 UNKNOWN 設定（先印清單）
//   node scripts/sandbox-gc.mjs --min-age-hours 6
//
// exit：0 沒事做或全部回收成功 · 1 有回收失敗 · 2 用法錯 · 3 BLOCKED（證據不可信）

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import process from 'node:process'

const GH_CANDIDATES = process.env.SANDBOX_GC_GH
  ? [process.env.SANDBOX_GC_GH]
  : ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'gh']

class Blocked extends Error {}
class UsageError extends Error {}

/**
 * 會改寫 git 讀哪個 repo、哪個物件庫的環境變數（在 git hook 裡跑就會帶著 `GIT_DIR`、`GIT_INDEX_FILE`）。
 * gc 的 git 子程序會繼承它們，讀到的登記與物件就不是這個 repo 的——遇到就不跑（#29 R12）。
 */
const GIT_LOCATION_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]

/**
 * @param {string} bin
 * @param {string[]} argv
 * @param {{cwd?: string, allowFailure?: boolean}} [options]
 * @returns {{ok: boolean, stdout: string, stderr: string}}
 */
function run(bin, argv, options = {}) {
  try {
    const stdout = execFileSync(bin, argv, {
      cwd: options.cwd,
      // gc 的 git 一律不吃 replace refs：`refs/replace/*`（或 GIT_REPLACE_REF_BASE 指的地方）能把一個 commit 換成另一個，
      // 讓「HEAD 被 origin ref 涵蓋」的證據變假（#29 R14：真 git 下 merge-base --is-ancestor 從 exit 1 變 exit 0）
      env: bin === 'git' ? { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } : process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    })
    return { ok: true, stdout, stderr: '' }
  } catch (error) {
    const err = /** @type {{stdout?: string, stderr?: string, message?: string}} */ (error)
    if (!options.allowFailure) {
      throw new Blocked(
        `\`${bin} ${argv.join(' ')}\` 失敗：${(err.stderr || err.message || '').trim().split('\n')[0]}`
      )
    }
    return { ok: false, stdout: err.stdout || '', stderr: err.stderr || err.message || '' }
  }
}

/** @param {string[]} argv */
function parseArgv(argv) {
  const parsed = { apply: false, minAgeHours: 2, acceptUnverifiedConfig: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    const eq = token.indexOf('=')
    const key = eq === -1 ? token : token.slice(0, eq)
    const inline = eq === -1 ? null : token.slice(eq + 1)
    const takeValue = () => {
      if (inline !== null) return inline
      index += 1
      if (index >= argv.length) throw new UsageError(`${key} 少了值`)
      return argv[index]
    }
    if (key === '--apply') parsed.apply = true
    else if (key === '--accept-unverified-config') {
      if (inline !== null) throw new UsageError('--accept-unverified-config 不帶值')
      parsed.acceptUnverifiedConfig = true
    } else if (key === '--min-age-hours') {
      const raw = takeValue()
      const value = Number(raw)
      // Number('') === 0，空字串會靜默變成「零小時門檻」= 全部都夠舊。
      if (raw.trim() === '' || !Number.isFinite(value) || value < 0) {
        throw new UsageError(`--min-age-hours 要是 >= 0 的數字，收到 ${JSON.stringify(raw)}`)
      }
      parsed.minAgeHours = value
    } else throw new UsageError(`認不得的旗標：${token}`)
  }
  return parsed
}

/**
 * 讀出所有註冊工作樹。第一個是主工作樹。
 *
 * 用 `--porcelain -z`：不加 `-z` 時路徑裡的換行原樣印出，逐行切會把路徑截斷，那棵樹就從判定裡消失——
 * 它 `.husky/_` 裡的 hook 也就沒有人保護（Codex R24）。`-z` 讓每個屬性以 NUL 結尾、record 之間多一個空欄位。
 * 解析不完整（輸出沒以 NUL 結尾、某個 record 不是 `worktree` 開頭）就 BLOCKED：少一棵樹的模型不能拿來刪。
 */
function readWorktrees() {
  const { stdout } = run('git', ['worktree', 'list', '--porcelain', '-z'])
  if (stdout !== '' && !stdout.endsWith('\0')) {
    throw new Blocked('`git worktree list --porcelain -z` 的輸出沒有以 NUL 結尾——讀不完整就不能刪')
  }
  /** @type {{dir: string, branch: string | null, isMain: boolean, locked: boolean}[]} */
  const entries = []
  /** @type {{dir: string, branch: string | null, isMain: boolean, locked: boolean} | null} */
  let current = null
  for (const field of stdout.split('\0')) {
    if (field === '') {
      if (current) entries.push(current)
      current = null
    } else if (field.startsWith('worktree ')) {
      if (current) throw new Blocked('worktree record 之間少了分隔——讀不完整就不能刪')
      current = {
        dir: field.slice('worktree '.length),
        branch: null,
        isMain: entries.length === 0,
        locked: false,
      }
    } else if (!current) {
      throw new Blocked(
        `讀到不在任何 worktree record 裡的欄位（${JSON.stringify(field.slice(0, 80))}）——讀不完整就不能刪`
      )
    } else if (field.startsWith('branch ')) {
      current.branch = field.slice('branch refs/heads/'.length)
    } else if (field === 'locked' || field.startsWith('locked ')) {
      // `git worktree lock` 是唯一一個「不要回收我」的明文機制。舊版把這一欄
      // 丟掉，於是它在判準裡完全不存在。
      current.locked = true
    }
  }
  if (current) entries.push(current)
  return entries
}

/**
 * 這個被 gitignore 的路徑是不是「重建成本已知、丟了也沒差」。
 *
 * 方向刻意是**列出可拋棄的**、其餘一律當值錢：清單漏一項的後果是少刪一個工作樹
 * （下次再刪就好），反過來列「不可刪」的話漏一項就是刪掉別人的東西。
 * `.tmp/` 不在這裡——CLAUDE.md 明定多 LLM 討論的 brief 與 consensus 只住那裡、
 * 不進 git，那是唯一權威。
 *
 * @param {string} entry `git ls-files --others --ignored` 印出來的 leaf 路徑
 *   （例如 `node_modules/foo/index.js`、`dist/local.key`）。比對的是第一段目錄名，
 *   所以 `dist/local.key` 仍會被當成可拋棄——這是刻意的：`dist` 是建置產物，
 *   要保護的東西不該放那裡。真正的分界在 `.tmp/` 與 `.env*`，它們不在清單裡。
 */
function isDisposable(entry) {
  const normalized = entry.replace(/\/+$/, '')
  return DISPOSABLE_IGNORED.some((name) => normalized === name || normalized.startsWith(`${name}/`))
}

/** 重建成本已知的產物。新增之前先問：這東西丟了有人要重做嗎？ */
const DISPOSABLE_IGNORED = Object.freeze([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.vite',
  '.turbo',
  '.next',
  '.playwright-artifacts',
  'test-results',
  '.DS_Store',
])

/**
 * `.husky/_/` 是 husky 產生的 hook 目錄（裡面的 `.gitignore` 是 `*`，整個目錄都被 ignore）。
 * 它跟其他 ignored 檔一樣會擋住回收，但「裡面的東西重建得回來」證明不完：比主工作樹的副本
 * （Codex R4 打穿：兩邊可能一起被改過）、比 husky 9.1.7 的 bytes 與權限（R6 打穿：自訂 xattr）、
 * 再加 metadata 檢查（R8 打穿：群組）——檔案的 metadata 維度列不完，同一類問題連續穿過修法
 * （鐵律 16：停下重審模型）。
 *
 * 所以不證明，改成保存：`--apply` 刪工作樹之前，先把整個 `.husky/_` 目錄 rename 到工作樹旁邊的
 * `.sandbox-gc-archive/<名稱>-<時間>-<亂碼>/_`。同一個磁碟內的 rename 不換 inode，內容、權限、
 * owner／group、xattr、ACL、flags、時間全部原封不動。rename 失敗（例如封存目錄在另一個磁碟）就不刪
 * 那棵樹；刪樹失敗就把 `.husky/_` 搬回去。
 *
 * **後置條件**：gc 結束後，每一棵樹（含主樹、含要留的）`.husky/_` 裡判定時讀得到的檔，都還讀得到同樣
 * 的內容——留著的樹在原路徑，刪掉的樹在印出來的封存路徑。
 *
 * **怎麼保證：字面路徑。** 舊做法是建參照圖、列舉「別棵樹怎麼參照到候選樹」：hardlink（Codex R16）、
 * symlink 的終點（R18）、symlink 鏈上的中繼點（R20）——列一種，下一輪就穿過一種沒列到的（鐵律 16）。
 * 改成只接受「參照不可能存在」的形狀，其餘這一輪一棵都不刪：
 *   - 每一棵樹的 `.husky/_`，從 `/` 一路到 `_` 沒有任何一層是 symlink；`_` 裡只有目錄、與只有一個名字
 *     （nlink 1）的一般檔——這正是 husky 產生的樣子。有 symlink、hardlink（含 `_` 內彼此連結）、特殊檔、
 *     或讀不完，就印出是哪一棵、哪個檔，這一輪全部留著；
 *   - 候選樹自己的路徑也要是字面路徑（`git worktree remove`／`rm -rf` 刪的是那個目錄底下的名字）；
 *   - 封存根目錄要是字面路徑，而且不在這一輪任何要刪的樹裡。
 * 在這個前提下，每個要保存的檔只有一個名字、經過的每一層都是真目錄，刪候選樹 B 只會刪掉 B 底下的名字。
 * 所以只剩一件事要比：**有沒有哪棵樹的 `_` 在 B 裡面（巢狀），或 B 在它的 `_` 裡面**——有就留著 B。
 * 「在不在裡面」比的是每一層目錄的 `dev:ino`，不是路徑字串：大小寫不敏感的檔案系統上，兩個不同的字串
 * 可以是同一個目錄。
 *
 * Codex R10、R12 擋下的其他洞照舊：
 *   - 只要 `.husky/_` 目錄存在就搬，空的也搬（目錄本身的權限與 metadata 也是資訊）；
 *   - `worktree remove` 之後 `.husky/_` 又出現（有人在寫）就不 `rm`，原內容留在封存；
 *   - 搬回時補建上層目錄；搬不回去就印出封存的絕對路徑，讓人找得回來；
 *   - 搬回時原路徑只要有任何東西（含別人重建的空目錄）就不覆蓋，兩邊都留、印封存路徑（R12）。
 * **保證範圍是「判定後靜止的樹」**：gc 沒有讓所有 writer 都遵守的排他鎖，最後那次檢查到 `rm -rf`
 * 完成之間有人寫進樹裡，寫入的東西會被刪。「又出現就不刪」只是盡量偵測，不是保證（Codex R12）。
 * （2026-10-01：替 worktree 補 hook 之後，6 棵樹都只因為這 17 個產生檔被判成回收不了；
 * `npm run worktree:new` 開的樹也都會有這個目錄。）
 */
const HUSKY_HOOKS_DIR = path.join('.husky', '_')
/** @param {string} entry `git ls-files --others --ignored` 印出來的路徑 */
const isHuskyHooksEntry = (entry) => entry.startsWith('.husky/_/')
/** @param {string} worktreeDir */
const huskyArchiveRoot = (worktreeDir) =>
  path.join(path.dirname(worktreeDir), '.sandbox-gc-archive')
/**
 * 從 `/` 一路 lstat 到 p：任何一層是 symlink、不是目錄、或讀不到，回原因字串；否則回每一層的 `dev:ino`
 * （最後一個是 p 自己）。用 inode 比「在不在裡面」，不用路徑字串（見檔頭「字面路徑」）。
 * @param {string} p
 * @returns {string[] | string}
 */
function literalChain(p) {
  if (!path.isAbsolute(p) || path.normalize(p) !== p) return `${p} 不是絕對、正規化的路徑`
  let current = path.parse(p).root
  /** @type {string[]} */
  const chain = []
  try {
    const rootStat = lstatSync(current)
    chain.push(`${rootStat.dev}:${rootStat.ino}`)
    for (const part of p.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part)
      const stat = lstatSync(current)
      if (stat.isSymbolicLink()) return `${current} 是 symlink`
      if (!stat.isDirectory()) return `${current} 不是目錄`
      chain.push(`${stat.dev}:${stat.ino}`)
    }
  } catch {
    return `讀不到 ${current}`
  }
  return chain
}

/**
 * 一棵樹的 `.husky/_`：不存在、husky 產生的形狀（回 `_` 的字面路徑每一層的 `dev:ino`）、或不是那個形狀
 * （回原因）。husky 形狀＝從 `/` 到 `_` 沒有 symlink、`_` 裡只有目錄與 nlink 1 的一般檔。
 * @param {string} worktreeDir
 * @returns {{state: 'absent'} | {state: 'literal', chain: string[]} | {state: 'refuse', reason: string}}
 */
function huskyHooksLiteral(worktreeDir) {
  // 先驗註冊的原始路徑：`path.join` 會用字串消掉 `symlink/..`，實際走的卻是 symlink 指的地方（Codex R22）
  if (!path.isAbsolute(worktreeDir) || path.normalize(worktreeDir) !== worktreeDir) {
    return { state: 'refuse', reason: `${worktreeDir} 不是絕對、正規化的路徑` }
  }
  const root = path.join(worktreeDir, HUSKY_HOOKS_DIR)
  try {
    lstatSync(root)
  } catch (error) {
    const code = /** @type {{code?: string}} */ (error).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'absent' }
    return { state: 'refuse', reason: `讀不到 ${root}` }
  }
  const chain = literalChain(root)
  if (typeof chain === 'string') return { state: 'refuse', reason: chain }
  /** @type {string[]} */
  const pending = [root]
  try {
    while (pending.length) {
      const dir = /** @type {string} */ (pending.pop())
      for (const name of readdirSync(dir)) {
        const child = path.join(dir, name)
        const stat = lstatSync(child)
        if (stat.isDirectory()) {
          pending.push(child)
        } else if (!stat.isFile()) {
          return { state: 'refuse', reason: `${child} 不是一般檔（symlink 或特殊檔）` }
        } else if (stat.nlink !== 1) {
          return { state: 'refuse', reason: `${child} 有 ${stat.nlink} 個 hardlink` }
        }
      }
    }
  } catch {
    return { state: 'refuse', reason: `讀不完 ${root}` }
  }
  return { state: 'literal', chain }
}

/**
 * 建好並驗證封存根目錄：要是字面路徑，而且每一層都不是這一輪要刪的樹——否則 rename 成功、封存卻跟著樹
 * 一起被刪，或印出來的路徑在刪樹後解析不到（Codex R10、R20）。被檔案佔住時 mkdir 會失敗，同樣不刪。
 * @param {string} worktreeDir @param {Set<string>} doomedIds 要刪的樹的 `dev:ino`
 */
function prepareArchiveRoot(worktreeDir, doomedIds) {
  const root = huskyArchiveRoot(worktreeDir)
  mkdirSync(root, { recursive: true })
  const chain = literalChain(root)
  if (typeof chain === 'string') throw new Error(`${root} 不是字面路徑：${chain}`)
  if (chain.some((id) => doomedIds.has(id))) throw new Error(`${root} 在這一輪要刪的樹裡`)
  return root
}

/** 所有 origin 的遠端追蹤 ref。工作樹的 HEAD 被其中之一涵蓋，就代表沒有東西只活在它裡面。 */
function readRemoteRefs() {
  const { stdout } = run('git', ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin'])
  return stdout.split('\n').filter((line) => line.startsWith('refs/remotes/origin/'))
}

/** 所有本使用者看得到的 process cwd。抓不到就回 null——null 不等於空集合。 */
function readProcessCwds() {
  const result = run('lsof', ['-a', '-d', 'cwd', '-F', 'n'], { allowFailure: true })
  if (!result.ok && !result.stdout) return null
  const cwds = []
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('n/')) cwds.push(line.slice(1))
  }
  return cwds
}

/**
 * 工作樹裡**最新**的 mtime（毫秒）。
 *
 * 舊版只看 `statSync(dir).mtimeMs`，也就是根目錄那一個。POSIX 的目錄 mtime 只在
 * 該目錄的直接 entry 增刪時才更新——在既有子目錄裡寫檔（`src/**`、`.tmp/<topic>/`）
 * 完全不會動到根目錄。實測：對一棵樹寫 `src/deep/file.js`，根目錄 mtime 一秒都沒變。
 *
 * 所以一個連續工作六小時的 review 沙箱，只要建立後不久就不再在頂層增刪檔案，
 * 根目錄 mtime 會凍結在那個時間點，「夠舊」這道門檻直接放行。
 *
 * 這裡改成走訪整棵樹取最大值。走訪本身要有上限，否則一棵有 node_modules 的樹
 * 會讓每次 gc 付出可觀的 I/O；`SKIP_DIRS` 裡的都是重建成本已知的產物，它們的
 * mtime 不代表「有人在用這棵樹」。**不跟隨 symlink**——今天才在 repo 裡發現一條
 * 指回自己的 `node_modules/node_modules`，跟隨的話會無限遞迴。
 *
 * @param {string} dir
 * @returns {number} 最新的 mtimeMs；讀不到任何東西時回根目錄的
 */
function newestMtimeMs(dir) {
  const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.vite'])
  let newest = statSync(dir).mtimeMs
  let budget = 20000
  /** @type {string[]} */
  const stack = [dir]
  while (stack.length > 0 && budget > 0) {
    const current = /** @type {string} */ (stack.pop())
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      budget -= 1
      if (budget <= 0) break
      if (entry.isSymbolicLink()) continue
      const full = path.join(current, entry.name)
      let stats
      try {
        stats = statSync(full)
      } catch {
        continue
      }
      if (stats.mtimeMs > newest) newest = stats.mtimeMs
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) stack.push(full)
    }
  }
  return newest
}

/** `df -k /` 的可用 KiB。量「真的回收了多少」只能靠這個，不能靠 du。 */
function readFreeKib() {
  const { stdout } = run('df', ['-k', '/'])
  const lastLine = stdout.trim().split('\n').slice(-1)[0]
  const available = Number(lastLine.split(/\s+/)[3])
  if (!Number.isFinite(available)) throw new Blocked(`df 的輸出解不出可用空間：${lastLine}`)
  return available
}

/** @param {string} dir */
function apparentGib(dir) {
  const result = run('du', ['-sk', dir], { allowFailure: true })
  const kib = Number(result.stdout.trim().split(/\s+/)[0])
  return Number.isFinite(kib) ? kib / 1048576 : null
}

/**
 * @param {string} child
 * @param {string} parent
 */
function isInside(child, parent) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/**
 * `p` 自己與它每一層上層目錄的 `dev:ino`（第一個是 `p` 自己）：先 realpath 解開 symlink 與 `..`，再沿
 * 真實路徑往上逐層 stat。刪某個目錄會碰到 `p`，若且唯若那個目錄的 `dev:ino` 在這串裡。不比路徑字串：
 * macOS 預設不分大小寫，登記成 `CASE-B/t` 的樹其實就在 `case-b/t`，`realpathSync` 卻照登記的大小寫回傳（#29 R2）。
 * 用作業系統的 realpath（`.native`）：Node 的 JS 版先照字面消掉 `..`，`T/jump/../x`（jump 指進 B）會被讀成
 * `T/x`；作業系統照實體路徑走，才會走到 B（#29 R21）。
 * @param {string} p
 * @returns {string[] | NodeJS.ErrnoException} 讀不到時回錯誤，由呼叫端決定怎麼保守
 */
function ancestorIds(p) {
  try {
    let current = realpathSync.native(p)
    const ids = []
    for (;;) {
      const stat = statSync(current)
      ids.push(`${stat.dev}:${stat.ino}`)
      const parent = path.dirname(current)
      if (parent === current) return ids
      current = parent
    }
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error)
  }
}

/**
 * 字面路徑 `p` 會用到的每一個目錄項目：`p` 自己與它每一層字面前綴（不先正規化），各自 realpath 後的完整身分鏈，
 * 取聯集。刪掉某個目錄會讓 `p` 失效，若且唯若那個目錄的 `dev:ino` 在這個集合裡——前綴可能是 symlink 本身，
 * 也可能是 B 外的 symlink 指進 B 裡（#29 R4）。
 * @param {string} p
 * @returns {Set<string> | NodeJS.ErrnoException}
 */
function pathDependencyIds(p) {
  const all = new Set()
  for (let current = p; ; current = path.dirname(current)) {
    const ids = ancestorIds(current)
    if (ids instanceof Error) return ids
    for (const id of ids) all.add(id)
    if (path.dirname(current) === current) return all
  }
}

/**
 * 基準目錄＋原始字串直接接起來，**不正規化**：`path.resolve`／`path.join` 會照字面消掉 `..`，`jump/../x` 的 jump
 * 若是指進 B 的 symlink，消掉之後就看不到 B 了。接好的字串交給 `pathDependencyIds`，由作業系統照實體路徑解析，
 * 每一層字面前綴的身分都收（#29 R21–R30）。
 * @param {string} base
 * @param {string} raw
 */
function nativeJoin(base, raw) {
  return raw.startsWith('/') ? raw : `${base.replace(/\/+$/u, '')}/${raw}`
}

/** git 本身限制 alternates 最多巢狀 5 層；多留一點餘裕，超過就當讀不懂 */
const MAX_ALTERNATE_DEPTH = 10

/**
 * `root` 底下每一個 symlink 的路徑。指到目錄的 symlink 也走進去（目標底下的 symlink 一樣可能指到別處），
 * 用目錄身分避免繞圈。壞掉的 symlink（目標不在、或繞圈）不算：git 現在就讀不到它，刪什麼都不會讓它更壞。
 * 中途不見了（ENOENT／ENOTDIR）略過；其他讀不到回錯誤，由呼叫端寧可留著。
 * @param {string} root
 * @returns {string[] | NodeJS.ErrnoException}
 */
function symlinksUnder(root) {
  /** @param {unknown} error @param {string[]} codes */
  const codeIn = (error, codes) =>
    codes.includes(/** @type {NodeJS.ErrnoException} */ (error)?.code ?? '')
  /** @type {string[]} */
  const found = []
  const seen = new Set()
  const pending = [root]
  while (pending.length) {
    const dir = /** @type {string} */ (pending.pop())
    let entries
    try {
      const { dev, ino } = statSync(dir)
      if (seen.has(`${dev}:${ino}`)) continue
      seen.add(`${dev}:${ino}`)
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if (codeIn(error, ['ENOENT', 'ENOTDIR'])) continue
      return /** @type {NodeJS.ErrnoException} */ (error)
    }
    for (const entry of entries) {
      const full = nativeJoin(dir, entry.name)
      if (entry.isDirectory()) {
        pending.push(full)
      } else if (entry.isSymbolicLink()) {
        let target
        try {
          target = statSync(full)
        } catch (error) {
          if (codeIn(error, ['ENOENT', 'ENOTDIR', 'ELOOP'])) continue
          return /** @type {NodeJS.ErrnoException} */ (error)
        }
        found.push(full)
        if (target.isDirectory()) pending.push(full)
      }
    }
  }
  return found
}

/**
 * 拿掉 shell 的引號與反斜線（`'my clean.sh'`、`"a b"`、`my\ clean.sh` → 字本身）。只給名字絆線用，不做變數展開。
 * @param {string} value
 */
function shellUnquote(value) {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i]
    if (c === '\\' && i + 1 < value.length) {
      out += value[i + 1]
      i += 1
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < value.length && value[j] !== c) {
        if (c === '"' && value[j] === '\\' && j + 1 < value.length) j += 1
        out += value[j]
        j += 1
      }
      i = j
    } else {
      out += c
    }
  }
  return out
}

/**
 * `git config --type=bool` 接受的寫法：true／false、yes／no、on／off、1／0（不分大小寫），以及空字串。
 * 空字串有兩種來源、意思相反：設定檔裡只寫 key（`[core] bare`）git 當成 true，`--list` 印成沒有值；
 * 寫了 `=` 卻沒值（`bare =`）git 當成 false。兩種都是純布林、不啟動別的 consumer，所以都算 KNOWN（#29 R32）。
 */
const BOOL_VALUE = /^(?:true|false|yes|no|on|off|1|0|)$/iu
/**
 * 字面 POSIX 路徑子集：英數、`. _ / -`、空白、中日韓文字；不以 `~` 開頭。`~/`、`~user/`、`%(prefix)`、`$`、反引號、
 * 反斜線這類 git 或 shell 會先改寫的寫法都不在子集裡（#29 R29）。
 */
const LITERAL_PATH =
  /^(?!~)[A-Za-z0-9._/ \-\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u

/**
 * 審過的 git 設定（#29 契約 R27＋R29，Codex R30 簽）：每一筆是「key＋支援的值＋git 怎麼用＋handler」。
 * 不在這裡的 key，或值不符合「支援的值」的，一律 UNKNOWN——預設模式下別棵樹只要有一筆 UNKNOWN，候選就留著
 * （漏列一個 key 的結果是少回收，不是誤刪）。
 *   - 布林／整數／身分文字：純資料，沒有 handler（gitdir 身分保護與 symlink 掃描照跑）
 *   - `extensions.worktreeconfig`：true 會多讀 gitdir 下的 `config.worktree`。`git config --show-origin --list` 已把它
 *     列為來源，所以它的入口照「讀到的設定檔」保護，裡面每一筆照樣逐筆分類
 *   - `core.worktree`：工作樹位置，相對路徑以**管理目錄**為準；`include.path`：讀入的設定檔，相對路徑以
 *     **寫這一筆的設定檔所在目錄**為準。兩者都 native 解析、取入口聯集
 * 刻意不在這裡（UNKNOWN）：`branch.*.remote`、`remote.*.url`／`pushurl`（remote helper、URL 改寫、`%xx` 解碼）、
 * `core.hooksPath`（git 會在後面加 hook 名稱再跟著檔案 symlink 走）、`core.excludesFile`／`attributesFile`、所有指令型的值、
 * `url.*`、refspec、`user.signingKey`。要放行任一項，先補 handler 與真 git 見證另審。
 * @typedef {{value: RegExp, base?: 'gitdir' | 'origin'}} ConfigRule
 */
/** @type {Map<string, ConfigRule>} */
const CONFIG_MANIFEST = new Map(
  /** @type {[string, ConfigRule][]} */ ([
    ...[
      'core.bare',
      'core.filemode',
      'core.logallrefupdates',
      'core.ignorecase',
      'core.precomposeunicode',
      'core.symlinks',
      'extensions.worktreeconfig',
      'user.useconfigonly',
    ].map((key) => /** @type {[string, ConfigRule]} */ ([key, { value: BOOL_VALUE }])),
    ['core.repositoryformatversion', { value: /^[01]$/u }],
    ['user.name', { value: /^[^\0\n]*$/u }],
    ['user.email', { value: /^[^\0\n]*$/u }],
    ['core.worktree', { value: LITERAL_PATH, base: 'gitdir' }],
    ['include.path', { value: LITERAL_PATH, base: 'origin' }],
  ])
)

/** 已知值會被當成指令執行的 key（只用來標種類；不在這裡的照樣是 UNKNOWN，只是種類寫「未審的 key」） */
const COMMAND_KEY =
  /^(?:alias\..+|credential\.(?:.+\.)?helper|core\.(?:sshcommand|editor|pager|askpass|fsmonitor|gitproxy)|sequence\.editor|gpg\.(?:.+\.)?program|filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|merge\..+\.driver)$/u

/**
 * UNKNOWN 的種類（只給人看，不是判決依據；#29 R32）。key 已經轉成小寫。
 * @param {string} key
 * @param {boolean} inManifest
 */
function unknownKind(key, inManifest) {
  if (inManifest) return '值不在支援範圍'
  if (COMMAND_KEY.test(key)) return '指令'
  if (/^(?:url|remote)\./u.test(key) || /^branch\..*\.(?:remote|pushremote|merge)$/u.test(key))
    return 'URL／remote'
  if (key === 'core.hookspath') return 'hook'
  if (/^(?:includeif\.|core\.(?:excludesfile|attributesfile))/u.test(key)) return '路徑'
  return '未審的 key'
}

/**
 * key 的 subsection（`branch.<這段>.remote`）；沒有 subsection 回空字串。
 * @param {string} key
 */
function subsectionOf(key) {
  const first = key.indexOf('.')
  const last = key.lastIndexOf('.')
  return first < last ? key.slice(first + 1, last) : ''
}

/**
 * 給人看的 key：subsection 可能帶 URL 或 credential（例如 `url.<base>.insteadOf`、`credential.<url>.helper`），一律遮蔽，
 * 只留第一段與最後一段（#29 R27 D）。
 * @param {string} key
 */
function maskedKey(key) {
  const parts = key.split('.')
  return parts.length > 2 ? `${parts[0]}.<…>.${parts[parts.length - 1]}` : key
}

/**
 * @typedef {{tree: string, origin: string, key: string, kind: string, index: number}} UnknownItem
 *   index：這一筆在那棵樹 `git config --list` 輸出裡的位置——同一棵樹的 (tree, index) 就是同一筆。
 *   遮蔽後長得一樣的兩筆（例如兩個不同網址的 `credential.<…>.helper`）靠它分開算（#29 R32 F2）
 */

/**
 * 設定來源只印種類，不印 blob／ref 名稱這類可能帶內容的部分；設定檔印路徑（路徑不是值）。
 * @param {string} origin
 */
function originLabel(origin) {
  if (origin.startsWith('/')) return origin
  const colon = origin.indexOf(':')
  return colon < 0 ? origin : origin.slice(0, colon)
}

/**
 * 預設模式下因 UNKNOWN 留著的理由：筆數與種類；每一筆列在輸出下方的「沒模擬的 git 設定」（#29 R32 F2）。
 * @param {UnknownItem[]} items
 */
function unknownReason(items) {
  const kinds = [...new Set(items.map((item) => item.kind))].join('、')
  return (
    `其他已登記的工作樹有 ${items.length} 筆 git 設定的用途這支沒模擬（${kinds}；逐筆列在下方「沒模擬的 git 設定」）：` +
    '它們可能用到這棵，預設留著。看過之後要放行，加 --accept-unverified-config（只限這一次執行），刪之前會先列出完整清單'
  )
}

/**
 * 本次掃到的 UNKNOWN 逐筆列出（不印值）：先依 (樹, 位置) 去掉不同候選重複掃到的同一筆，再依遮蔽後的樣子分組，
 * 每組帶真實筆數——遮蔽不能讓兩筆變一筆（#29 R32 F2）。
 * @param {string} label 每行開頭的字（`接受`、`未模擬`）
 * @param {UnknownItem[][]} lists
 * @returns {{total: number, lines: string[]}}
 */
function unknownLines(label, lists) {
  /** @type {Map<string, UnknownItem>} */
  const byIdentity = new Map()
  for (const item of lists.flat()) byIdentity.set(`${item.tree}\0${item.index}`, item)
  /** @type {Map<string, number>} */
  const groups = new Map()
  for (const item of byIdentity.values()) {
    const line = `  ${label}  ${item.tree} · ${maskedKey(item.key)} · ${item.kind} · ${originLabel(item.origin)}`
    groups.set(line, (groups.get(line) ?? 0) + 1)
  }
  const lines = [...groups]
    .map(([line, count]) => (count > 1 ? `${line}（${count} 筆）` : line))
    .sort()
  return { total: byIdentity.size, lines }
}

/**
 * `git config --show-origin --null --list` 的輸出 → 這棵樹的 git 設定（#29 契約 R27＋R29）：
 *   - paths：讀到的每個設定檔（include、`config.worktree` 讀進來的也算），以及 manifest 裡路徑型 key 的值
 *     （基準目錄＋原始值直接接起來，不正規化，見 `nativeJoin`）——由呼叫端照目錄身分比
 *   - unknown：manifest 沒涵蓋、或值不在支援範圍的每一筆（origin、key、種類），不含值
 *   - texts：每一筆的 key 與值，給名字絆線用（只在記憶體裡比，不印出）
 * git 或 sh 在啟動外部程式**之前**的路徑選擇照 manifest 分類，未審的就是 UNKNOWN；外部程式啟動**之後**自己做的
 * 任意讀取，不在保證範圍內。
 * @param {string} text
 * @param {string} realTree
 * @param {string} gitdir
 * @returns {{paths: string[], unknown: {origin: string, key: string, kind: string, index: number}[], texts: {key: string, value: string}[]}}
 */
function configDependencies(text, realTree, gitdir) {
  const parts = text.split('\0')
  /** @type {string[]} */
  const paths = []
  /** @type {{origin: string, key: string, kind: string, index: number}[]} */
  const unknown = []
  /** @type {{key: string, value: string}[]} */
  const texts = []
  for (let k = 0; k + 1 < parts.length; k += 2) {
    const origin = parts[k]
    const entry = parts[k + 1]
    const newline = entry.indexOf('\n')
    // git 已把 section 與變數名轉小寫；subsection 保留大小寫（可能是目錄名），所以原文給絆線與清單，小寫只拿來查 manifest
    const key = newline < 0 ? entry : entry.slice(0, newline)
    const lower = key.toLowerCase()
    const value = newline < 0 ? '' : entry.slice(newline + 1)
    texts.push({ key, value })
    const originFile = origin.startsWith('file:')
      ? nativeJoin(realTree, origin.slice('file:'.length))
      : null
    if (originFile) paths.push(originFile)
    const rule = CONFIG_MANIFEST.get(lower)
    if (!rule || !rule.value.test(value)) {
      unknown.push({
        origin: originFile ?? origin,
        key,
        kind: unknownKind(lower, Boolean(rule)),
        index: k / 2,
      })
      continue
    }
    if (rule.base === 'gitdir') paths.push(nativeJoin(gitdir, value))
    else if (rule.base === 'origin') {
      // 讀不到寫這一筆的設定檔位置（例如命令列 -c）就不知道基準在哪：當成 UNKNOWN
      if (originFile) paths.push(nativeJoin(path.dirname(originFile), value))
      else unknown.push({ origin, key, kind: '路徑基準不明', index: k / 2 })
    }
  }
  return { paths, unknown, texts }
}

/**
 * 已登記工作樹的 git 要能用，還依賴這些位置（全部回傳，由呼叫端逐一比目錄身分）：
 *   - 讀過的描述檔本身：`.git`、`commondir`、每一層的 `objects/info/alternates`——它們可能是 symlink 指進別處
 *   - `.git` 檔裡 `gitdir:` 指的管理目錄、管理目錄的 `commondir`（共用的 `.git`）
 *   - 物件庫的 alternates，**沿鏈遞迴**：alternate 物件庫自己的 `info/alternates` 也要讀（#29 R8：A→M→B，
 *     B 不在時 A 讀物件 exit 128）；用目錄身分去重、避免循環
 *   - gitdir、共用的 `.git`、每個 alternate 物件庫底下的**每一個 symlink**（見 `symlinksUnder`；#29 R12：
 *     `.git/objects`、`.git/config` 指進 B）——不列舉 git 會讀哪些檔
 *   - git 設定（`git config --show-origin --list`，見 `configDependencies`；#29 契約 R27＋R29）：讀到的每個設定檔
 *     （include、`config.worktree` 讀進來的也算），以及 manifest 裡路徑型 key 的值；manifest 沒涵蓋的每一筆另外
 *     回傳成 UNKNOWN，由呼叫端依模式決定（預設留著，`--accept-unverified-config` 才接受）
 * 所有相對路徑都是「基準＋原始字串」直接接起來（`nativeJoin`），不先正規化。
 * 不涵蓋：外部程式啟動後自己做的任意讀取（例如 hook 腳本自己再去讀的檔），以及之後別人執行 git 時才帶的環境變數。
 * gc 自己執行時帶著改寫 repo 位置的 `GIT_*` 會直接拒跑（見 `GIT_LOCATION_VARS`）。
 * `.git` 不存在＝看不到 git 依賴（測試的假樹，或那棵本來就壞了）；`.git` 是目錄（主工作樹）＝它本身就是管理目錄，
 * 照樣讀 commondir 與 alternates 鏈（#29 R10：原本當成「依賴都在樹裡」，主工作樹 A 的 alternates 經 M 指到 B，
 * 刪掉 B 後 A 讀物件 exit 128）；
 * `.git` 不是 `gitdir:` 開頭＝git 本來就讀不了這棵（invalid gitfile format），刪什麼都不會讓它更壞，回空
 * （#29 R8：原本當成讀不到，一棵壞樹就讓所有候選都卡住）。其他讀不到（例如權限）回錯誤，由呼叫端寧可留著。
 * @param {string} realTree realpath 後的工作樹目錄
 * @returns {{paths: string[], unknown: {origin: string, key: string, kind: string, index: number}[], texts: {key: string, value: string}[]} | NodeJS.ErrnoException}
 *   paths：依賴的路徑（可能含未正規化的 `..`，由呼叫端照實體路徑比身分）
 */
function gitDependencyPaths(realTree) {
  /** @type {{origin: string, key: string, kind: string, index: number}[]} */
  let unknown = []
  /** @type {{key: string, value: string}[]} */
  let texts = []
  /** @param {string} file @returns {string | null | NodeJS.ErrnoException} */
  const readOptional = (file) => {
    try {
      return readFileSync(file, 'utf8')
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      return code === 'ENOENT' || code === 'ENOTDIR'
        ? null
        : /** @type {NodeJS.ErrnoException} */ (error)
    }
  }
  const dotGitPath = nativeJoin(realTree, '.git')
  const dotGit = readOptional(dotGitPath)
  if (dotGit === null) return { paths: [], unknown, texts }
  /** @type {string} */
  let gitdir
  if (dotGit instanceof Error) {
    // `.git` 是目錄（主工作樹）：它本身就是管理目錄，物件庫一樣可能經 alternates 借別棵的物件（#29 R10）
    if (dotGit.code !== 'EISDIR') return dotGit
    gitdir = dotGitPath
  } else {
    if (!dotGit.startsWith('gitdir: ')) return { paths: [], unknown, texts }
    gitdir = nativeJoin(realTree, dotGit.slice('gitdir: '.length).split('\n')[0].trim())
  }
  const out = gitdir === dotGitPath ? [dotGitPath] : [dotGitPath, gitdir]
  const commondirPath = nativeJoin(gitdir, 'commondir')
  const commondir = readOptional(commondirPath)
  if (commondir instanceof Error) return commondir
  if (commondir !== null) out.push(commondirPath)
  const common = commondir === null ? gitdir : nativeJoin(gitdir, commondir.trim())
  if (common !== gitdir) out.push(common)
  // gitdir 與共用的 .git 底下任何一個 symlink 都是依賴：git 讀 objects、config、refs、index……都會跟著走
  // （#29 R12：`.git/objects`、`.git/config` 是指進 B 的 symlink，刪 B 後讀物件、讀設定都失敗）。
  // 不列舉 git 會讀哪些檔，整棵走一遍（只收 symlink；實體目錄本身在 gitdir／common 的身分鏈裡已經比過）
  for (const root of new Set([gitdir, common])) {
    const links = symlinksUnder(root)
    if (links instanceof Error) return links
    out.push(...links)
  }
  // 管理目錄已經不在＝這棵的 git 本來就壞了（不讀設定）；讀不到設定就回錯誤，由呼叫端寧可留著
  if (!(ancestorIds(gitdir) instanceof Error)) {
    const config = run('git', ['-C', realTree, 'config', '--show-origin', '--null', '--list'], {
      allowFailure: true,
    })
    if (!config.ok) {
      return Object.assign(new Error(`讀不到 git 設定：${config.stderr.trim().split('\n')[0]}`), {
        code: 'EGITCONFIG',
      })
    }
    const fromConfig = configDependencies(config.stdout, realTree, gitdir)
    out.push(...fromConfig.paths)
    unknown = fromConfig.unknown
    texts = fromConfig.texts
  }
  /** @type {{dir: string, depth: number}[]} */
  const pending = [{ dir: nativeJoin(common, 'objects'), depth: 0 }]
  const seen = new Set()
  while (pending.length) {
    const { dir: objects, depth } = /** @type {{dir: string, depth: number}} */ (pending.pop())
    const ids = ancestorIds(objects)
    if (ids instanceof Error) {
      if (ids.code === 'ENOENT' || ids.code === 'ENOTDIR') continue // 這個物件庫不在：那條鏈本來就斷了
      return ids
    }
    if (seen.has(ids[0])) continue
    seen.add(ids[0])
    if (depth > 0) {
      out.push(objects)
      // alternate 物件庫底下的 symlink 也一樣（例如它的 pack 指進 B）；第一層物件庫在上面走 gitdir／common 時已經走過
      const links = symlinksUnder(objects)
      if (links instanceof Error) return links
      out.push(...links)
    }
    if (depth > MAX_ALTERNATE_DEPTH)
      return Object.assign(new Error('alternates 巢狀太深'), { code: 'EALTDEPTH' })
    const alternatesPath = nativeJoin(objects, 'info/alternates')
    const alternates = readOptional(alternatesPath)
    if (alternates instanceof Error) return alternates
    if (alternates === null) continue
    out.push(alternatesPath)
    for (const line of alternates.split('\n')) {
      const entry = line.trim()
      if (entry && !entry.startsWith('#'))
        pending.push({ dir: nativeJoin(objects, entry), depth: depth + 1 })
    }
  }
  return { paths: out, unknown, texts }
}

/**
 * 每棵樹的 git 依賴在一次 gc 執行裡只枚舉一次，所有候選共用同一份（#29 R34 F4）。逐筆身分 (樹, 位置) 只在
 * 同一份 `git config --list` 輸出裡成立；每個候選各讀一次的話，兩次之間設定被改過，就會把兩份不同快照的
 * 同一個位置當成同一筆，清單漏掉其中一份。只讀一次之後，判決用的與清單印的就是同一份。
 * @type {Map<string, ReturnType<typeof gitDependencyPaths>>}
 */
const gitDependencySnapshots = new Map()
/** @param {string} realTree */
function gitDependencySnapshot(realTree) {
  let deps = gitDependencySnapshots.get(realTree)
  if (deps === undefined) {
    deps = gitDependencyPaths(realTree)
    gitDependencySnapshots.set(realTree, deps)
  }
  return deps
}

/**
 * 刪 `dir` 會不會連帶弄壞另一棵已登記的工作樹（followups #29：原本只對有 `.husky/_` 的樹查重疊，
 * 沒有 hook 的巢狀樹會被外層一起刪掉）。`rm -rf dir` 刪掉 `dir` 實體底下的每一個目錄項目、不跟 symlink。
 * 那棵依賴的東西全部比目錄身分（見 `ancestorIds`），任何一個住在 `dir` 底下就留著：
 *   - 實體：realpath 後的身分鏈裡有 `dir`——資料被刪（第一個就相等＝同一個目錄）
 *   - 登記入口：登記路徑經過 `dir`（見 `pathDependencyIds`；#29 R4）
 *   - git：gitdir、commondir、alternates、讀到的設定檔、manifest 裡路徑型設定經過 `dir`（見 `gitDependencyPaths`）
 *   - 名字絆線：那棵任何一筆 git 設定的 key 或值（原文與拿掉 shell 引號的版本）出現 `dir` 的目錄名稱，
 *     而且前後都是路徑元件邊界（#29 R23–R30）。只會多一個保留理由，沒命中不代表沒有依賴
 * 以上任何一項命中就回傳，不管模式（`--accept-unverified-config` 也不豁免）。
 * 都沒命中、但有 UNKNOWN 設定時，回傳 `{kind: 'unknown'}` 與完整清單，由呼叫端依模式決定。
 * 別棵的目錄已經不在（ENOENT／ENOTDIR）就碰不到它；它的 git 依賴已經不在也一樣。`.git` 檔不是 `gitdir:` 開頭的
 * 那棵 git 本來就讀不了，不算依賴。其他讀不到的情況（權限、名字超過長度上限、symlink 繞圈）當成可能依賴——
 * 寧可留著：bare 的那棵帶著 `core.worktree` 指到超長或繞圈的路徑時，git 讀設定照樣成功（#29 R32 F3，推翻 R19 的
 * 「git 自己也打不開就不算」）。讀不到不是 UNKNOWN，旗標也不豁免。
 * @param {string} dir
 * @param {string} id `dir` 的 `dev:ino`
 * @param {{dir: string}[]} worktrees
 * @returns {{dir: string, kind: 'same' | 'inside' | 'entry' | 'gitdir' | 'unreadable' | 'name', key?: string}
 *   | {kind: 'unknown', items: UnknownItem[]} | null}
 */
function nestedWorktree(dir, id, worktrees) {
  /** @param {NodeJS.ErrnoException} error */
  const gone = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR'
  const escaped = path.basename(dir).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  // 路徑元件邊界：前後不是名字會用的字元（英數、. _ -）
  // 不分大小寫：macOS 預設的檔案系統裡 `B` 與 `b` 是同一個目錄
  const mentions = new RegExp(`(?:^|[^A-Za-z0-9._-])${escaped}(?:$|[^A-Za-z0-9._-])`, 'iu')
  /** @type {UnknownItem[]} */
  const unknownItems = []
  for (const other of worktrees) {
    if (other.dir === dir) continue
    const ids = ancestorIds(other.dir)
    if (ids instanceof Error) {
      // 跟 huskyHooksLiteral 同一套：ENOENT／ENOTDIR＝那棵不存在，刪 dir 碰不到它
      if (gone(ids)) continue
      return { dir: other.dir, kind: 'unreadable' }
    }
    if (ids[0] === id) return { dir: other.dir, kind: 'same' }
    if (ids.includes(id)) return { dir: other.dir, kind: 'inside' }
    // 那棵存在，所以解析時走過的每一層字面前綴都存在；這裡讀不到只會是競態或權限，寧可留著
    const entryIds = pathDependencyIds(other.dir)
    if (entryIds instanceof Error) return { dir: other.dir, kind: 'unreadable' }
    if (entryIds.has(id)) return { dir: other.dir, kind: 'entry' }
    let realTree
    try {
      realTree = realpathSync.native(other.dir)
    } catch {
      return { dir: other.dir, kind: 'unreadable' }
    }
    const deps = gitDependencySnapshot(realTree)
    if (deps instanceof Error) return { dir: other.dir, kind: 'unreadable' }
    for (const gitPath of deps.paths) {
      const gitIds = pathDependencyIds(gitPath)
      if (gitIds instanceof Error) {
        if (gone(gitIds)) continue
        return { dir: other.dir, kind: 'unreadable' }
      }
      if (gitIds.has(id)) return { dir: other.dir, kind: 'gitdir' }
    }
    // key 用 `.` 分段，而 `.` 也是名字會用的字：subsection 裡的名字前後黏著 `.`，整串 key 比不到，所以另外抽出
    // subsection（第一個與最後一個 `.` 之間；可能是分支名、路徑、URL）來比。原始 key 也照比——目錄名稱本身就可能是
    // 一整個 key（例如叫 `user.name` 的目錄，#29 R32 F1）
    const hit = deps.texts.find(({ key, value }) =>
      [key, subsectionOf(key), value, shellUnquote(value)].some((text) => mentions.test(text))
    )
    if (hit) return { dir: other.dir, kind: 'name', key: maskedKey(hit.key) }
    for (const item of deps.unknown) unknownItems.push({ tree: other.dir, ...item })
  }
  return unknownItems.length > 0 ? { kind: 'unknown', items: unknownItems } : null
}

// The registry retains pins even when no process references them. Read afresh
// before each mutation; a missing helper, Python or corrupt config blocks cleanup.
/** @param {string} dir */
function gateDependencyReason(dir) {
  const helper = fileURLToPath(new URL('./lib/finmind-gate-dependencies.py', import.meta.url))
  const args = ['-I', '-B', helper, '--candidate', dir]
  if (process.env.JCV_FINMIND_RESEARCH_STATE) {
    args.push('--state-dir', process.env.JCV_FINMIND_RESEARCH_STATE)
  }
  const check = run('python3', args, { allowFailure: true })
  if (check.ok) return null
  if (check.stdout.trim() === 'FINMIND_GATE_CONFIG_DEPENDENCY') {
    return 'FINMIND_GATE_CONFIG_DEPENDENCY'
  }
  throw new Blocked('FinMind gate 依賴無法核對，停止清理')
}

/**
 * 唯讀診斷共用既有清單；真正 prune 前的呼叫仍須傳入重新讀取的註冊。
 * @param {{dir: string, isMain: boolean}[]} worktrees
 * @param {{dir: string}[]} reclaimable
 * @param {boolean} prunes 這一輪接下來會不會跑 `git worktree prune`——文案不能在不 prune 時說會清掉
 */
function printStaleRegistrations(worktrees, reclaimable, prunes) {
  const staleBefore = worktrees
    .filter((entry) => !entry.isMain && !existsSync(entry.dir))
    .map((entry) => entry.dir)
    .filter((dir) => !reclaimable.some((entry) => entry.dir === dir))
  if (staleBefore.length > 0) {
    console.log(
      `\n[sandbox-gc] 另外有 ${staleBefore.length} 筆註冊指向已經不存在的目錄——` +
        (prunes
          ? '不是這一輪刪的，但接下來的 prune 會一併清掉。'
          : '不是這一輪刪的；這一輪不會 prune（dry-run 或沒有可回收的），之後 --apply 跑到 prune 時才會一併清掉。') +
        '先列出來，因為那是事後追查「誰刪的」唯一的線索：'
    )
    for (const dir of staleBefore) console.log(`  ${dir}`)
  }
}

function main() {
  const redirected = GIT_LOCATION_VARS.filter((name) => process.env[name] !== undefined)
  if (redirected.length > 0) {
    throw new Blocked(
      `環境變數 ${redirected.join('、')} 會讓 git 改讀別的 repo 或物件庫——在乾淨的 shell 重跑（不要在 git hook 裡跑）`
    )
  }
  const gh = GH_CANDIDATES.find((c) => run(c, ['--version'], { allowFailure: true }).ok)
  if (!gh) throw new Blocked(`找不到可執行的 gh（試過 ${GH_CANDIDATES.join('、')}）`)

  const options = parseArgv(process.argv.slice(2))
  const cwd = process.cwd()

  run('git', ['fetch', '--quiet', 'origin'])
  const worktrees = readWorktrees()
  const remoteRefs = readRemoteRefs()
  if (remoteRefs.length === 0) {
    throw new Blocked('一個 origin ref 都讀不到——涵蓋性驗不了就不能刪')
  }
  const processCwds = readProcessCwds()
  if (processCwds === null) {
    throw new Blocked('lsof 拿不到 process cwd——量不到「還有沒有人在用」就不能刪')
  }

  /** @type {{dir: string, branch: string, gib: number | null, huskyFiles: number, archiveHusky: boolean, id: string, accepted: UnknownItem[]}[]} */
  const reclaimable = []
  /** @type {{dir: string, reason: string}[]} */
  const kept = []

  // 「有沒有 process 站在這棵裡」比字串也比目錄身分，任一成立就算（#29 R2：登記路徑的大小寫、symlink
  // 可能跟 lsof 印的實際路徑不同，只比字串會把有人在用的樹判成沒人用）。cwd 已經被刪掉時，往上找到
  // 還在的那一層再比——process 可能站在樹裡某個剛被刪的子目錄。每個 cwd 的身分只算一次。
  /** @type {Map<string, string[] | NodeJS.ErrnoException>} */
  const cwdIds = new Map()
  /** @param {string} p */
  const idsOfCwd = (p) => {
    if (!cwdIds.has(p)) {
      let ids = ancestorIds(p)
      for (let current = p; ids instanceof Error && ids.code === 'ENOENT'; ) {
        const parent = path.dirname(current)
        if (parent === current) break
        current = parent
        ids = ancestorIds(current)
      }
      cwdIds.set(p, ids)
    }
    return cwdIds.get(p)
  }
  /** @param {string[]} cwds @param {string} dir @param {string} id `dir` 的 `dev:ino` */
  const holderIn = (cwds, dir, id) =>
    cwds.find((p) => {
      if (isInside(p, dir)) return true
      const ids = idsOfCwd(p)
      return Array.isArray(ids) && ids.includes(id)
    })

  for (const worktree of worktrees) {
    const label = worktree.dir
    /** @param {string} reason */
    const keep = (reason) => kept.push({ dir: label, reason })

    const gateReason = gateDependencyReason(worktree.dir)
    if (gateReason) {
      keep(gateReason)
      continue
    }

    if (worktree.isMain) {
      keep('主工作樹')
      continue
    }
    if (worktree.locked) {
      // 有人明文宣告過不要動它（正在跑長時間驗證、掛在外接碟、刻意保留的複驗基準）。
      keep('被 git worktree lock 鎖住')
      continue
    }
    // 只有 ENOENT 才是「不在了」；其他讀不到（例如上層沒權限）`existsSync` 也回 false，但樹可能還在
    let treeId
    try {
      const stat = statSync(worktree.dir)
      treeId = `${stat.dev}:${stat.ino}`
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      keep(
        code === 'ENOENT'
          ? '目錄已經不在了（跑 `git worktree prune`）'
          : `讀不到這棵樹的目錄身分（${code}）：沒辦法確認有沒有人在用`
      )
      continue
    }
    if (holderIn([cwd], worktree.dir, treeId)) {
      keep('現在就站在裡面')
      continue
    }
    const dirtyCheck = run('git', ['status', '--porcelain'], {
      cwd: worktree.dir,
      allowFailure: true,
    })
    if (!dirtyCheck.ok) {
      keep('讀不到 git status')
      continue
    }
    if (dirtyCheck.stdout.trim()) {
      keep(`有 ${dirtyCheck.stdout.trim().split('\n').length} 個未提交的改動`)
      continue
    }

    // gitignored 的東西 `--porcelain` 看不到，而回收是 `rm -rf`。先列出來再判。
    //
    // 用 `ls-files --others --ignored` 而不是 `status --ignored=matching`：後者**只報到
    // 目錄層**。實測在一棵樹裡放 `dist/local.key`，`--ignored=matching` 只印 `!! dist/`，
    // 而 `dist` 在可拋棄清單裡——那個 key 就這樣被 `rm -rf` 帶走而判準全程看不到。
    // `ls-files` 印的是 leaf（`dist/local.key`），可拋棄比對因此作用在真正的路徑上。
    const ignoredCheck = run('git', ['ls-files', '--others', '--ignored', '--exclude-standard'], {
      cwd: worktree.dir,
      allowFailure: true,
    })
    if (!ignoredCheck.ok) {
      keep('列不出被 ignore 的檔案——量不到就不刪')
      continue
    }
    const ignoredEntries = ignoredCheck.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((entry) => !isDisposable(entry))
    // `.husky/_/` 底下的不算值錢的 ignored 路徑：回收時整個目錄先搬去封存（見 isHuskyHooksEntry 上方）
    const huskyFiles = ignoredEntries.filter(isHuskyHooksEntry).length
    const precious = ignoredEntries.filter((entry) => !isHuskyHooksEntry(entry))
    if (precious.length > 0) {
      const shown = precious.slice(0, 3).join('、')
      keep(
        `有 ${precious.length} 個不在可拋棄清單裡的 ignored 路徑（${shown}${precious.length > 3 ? ' 等' : ''}）`
      )
      continue
    }

    // 這是核心的安全性質：HEAD 被某個 remote ref 涵蓋 = 沒有東西只活在這個工作樹裡。
    // 有分支的、detached 的都適用，比「是不是 origin/main 的祖先」準得多——
    // review 沙箱的 HEAD 往往是某個還沒併的 feature branch 上的 commit。
    const headResult = run('git', ['rev-parse', 'HEAD'], {
      cwd: worktree.dir,
      allowFailure: true,
    })
    if (!headResult.ok) {
      keep('讀不到 HEAD')
      continue
    }
    const headSha = headResult.stdout.trim()
    const coveredBy = remoteRefs.find(
      (ref) =>
        run('git', ['merge-base', '--is-ancestor', headSha, ref], {
          cwd: worktree.dir,
          allowFailure: true,
        }).ok
    )
    if (!coveredBy) {
      keep(`${headSha.slice(0, 8)} 沒有被任何 origin ref 涵蓋，刪掉會弄丟它`)
      continue
    }

    if (!worktree.branch) {
      // detached：沒有分支可以問 PR 狀態，靠上面那條涵蓋性擋。
      const holderDetached = holderIn(processCwds, worktree.dir, treeId)
      if (holderDetached) {
        keep(`還有 process 的 cwd 在 ${holderDetached}`)
        continue
      }
      const ageDetached = (Date.now() - newestMtimeMs(worktree.dir)) / 3600000
      if (ageDetached < options.minAgeHours) {
        keep(`${ageDetached.toFixed(1)} 小時前才動過（門檻 ${options.minAgeHours}）`)
        continue
      }
      reclaimable.push({
        dir: worktree.dir,
        branch: `detached ${headSha.slice(0, 8)}（${coveredBy.replace('refs/remotes/', '')} 涵蓋）`,
        gib: apparentGib(worktree.dir),
        huskyFiles,
        archiveHusky: false,
        id: '',
        accepted: [],
      })
      continue
    }

    const pr = run(
      gh,
      [
        'pr',
        'list',
        '--state',
        'all',
        '--head',
        worktree.branch,
        '--limit',
        '5',
        '--json',
        'number,state',
      ],
      { allowFailure: true }
    )
    if (!pr.ok) {
      keep(`查不到 ${worktree.branch} 的 PR 狀態`)
      continue
    }
    /** @type {{number: number, state: string}[]} */
    let pullRequests
    try {
      pullRequests = JSON.parse(pr.stdout)
    } catch {
      keep(`gh 對 ${worktree.branch} 回傳的不是合法 JSON`)
      continue
    }
    if (pullRequests.length === 0) {
      // 「沒有 PR」不是「已經結束」。未知一律留著。
      keep(`${worktree.branch} 沒有對應的 PR，狀態未知`)
      continue
    }
    const openOne = pullRequests.find((entry) => entry.state === 'OPEN')
    if (openOne) {
      keep(`#${openOne.number} 還開著`)
      continue
    }
    const finished = pullRequests[0]

    const holder = holderIn(processCwds, worktree.dir, treeId)
    if (holder) {
      keep(`還有 process 的 cwd 在 ${holder}`)
      continue
    }

    const ageHours = (Date.now() - newestMtimeMs(worktree.dir)) / 3600000
    if (ageHours < options.minAgeHours) {
      keep(`${ageHours.toFixed(1)} 小時前才動過（門檻 ${options.minAgeHours}）`)
      continue
    }

    void finished
    reclaimable.push({
      dir: worktree.dir,
      branch: worktree.branch,
      gib: apparentGib(worktree.dir),
      huskyFiles,
      archiveHusky: false,
      id: '',
      accepted: [],
    })
  }

  // `.husky/_` 的字面路徑模型（見檔頭）：任何一棵樹的 `_` 不是 husky 產生的形狀，這一輪一棵都不刪
  /** @type {{dir: string, chain: string[]}[]} */
  const huskyTrees = []
  /** @type {string | null} */
  let huskyRefusal = null
  for (const worktree of worktrees) {
    const state = huskyHooksLiteral(worktree.dir)
    if (state.state === 'refuse') {
      huskyRefusal = state.reason
      break
    }
    if (state.state === 'literal') huskyTrees.push({ dir: worktree.dir, chain: state.chain })
  }
  /**
   * 本次 gc 的 PATH：空項＝cwd、相對項以 cwd 為基準，每一項取入口身分聯集；含 id 就回那一項。
   * 只證明「這次執行的入口」；不命中不能證明別的 shell 不依賴這棵（#29 R26、R27 E）。
   */
  const pathEntries = (process.env.PATH ?? '')
    .split(':')
    .map((entry) => (entry === '' ? cwd : nativeJoin(cwd, entry)))
  /** @param {string} id */
  const pathEntryInto = (id) => {
    for (const entry of pathEntries) {
      const ids = pathDependencyIds(entry)
      if (ids instanceof Error) {
        // 跟 nestedWorktree 同一套：只有不存在才跳過；超長、繞圈、權限都當成讀不到，留著（#29 R32 F3）
        if (['ENOENT', 'ENOTDIR'].includes(ids.code ?? '')) continue
        return `${entry}（讀不到：${ids.code}）`
      }
      if (ids.has(id)) return entry
    }
    return null
  }
  /** @type {UnknownItem[][]} 預設模式因 UNKNOWN 留著的候選，各自掃到的項目 */
  const unknownKept = []
  for (let i = reclaimable.length - 1; i >= 0; i--) {
    const candidate = reclaimable[i]
    /** @type {string | null} */
    let reason = null
    const chain = huskyRefusal ? null : literalChain(candidate.dir)
    if (huskyRefusal) {
      reason =
        `這一輪不刪任何樹：${huskyRefusal}。gc 只處理 husky 產生的形狀（路徑上沒有 symlink、` +
        `${HUSKY_HOOKS_DIR} 裡只有單一連結的一般檔），其他形狀刪了可能讓某棵樹的 hook 讀不到`
    } else if (typeof chain === 'string' || chain === null) {
      reason = `這棵樹的路徑不是字面路徑（${chain}）：刪它實際刪到哪裡，沒辦法用路徑判斷`
    } else {
      const id = chain[chain.length - 1]
      const overlap = huskyTrees.find(
        (tree) =>
          tree.dir !== candidate.dir &&
          (tree.chain.includes(id) || chain.includes(tree.chain[tree.chain.length - 1]))
      )
      const nested = overlap ? null : nestedWorktree(candidate.dir, id, worktrees)
      const blocking = nested && nested.kind !== 'unknown' ? nested : null
      const pathHolder = overlap || blocking ? null : pathEntryInto(id)
      if (overlap) {
        reason = `${path.join(overlap.dir, HUSKY_HOOKS_DIR)} 與這棵樹重疊（巢狀）：刪這棵會刪到它`
      } else if (nested?.kind === 'same') {
        reason = `已登記的工作樹 ${nested.dir} 跟這棵是同一個目錄（路徑寫法不同）：刪這棵等於刪它`
      } else if (nested?.kind === 'inside') {
        reason = `已登記的工作樹 ${nested.dir} 在這棵裡面（巢狀）：刪這棵會連它一起刪掉`
      } else if (nested?.kind === 'entry') {
        reason = `已登記的工作樹 ${nested.dir} 的登記路徑經過這棵（實體在外面）：刪這棵會刪掉它的登記入口，讓它失效`
      } else if (nested?.kind === 'gitdir') {
        reason = `已登記的工作樹 ${nested.dir} 的 git 管理目錄（gitdir／commondir／alternates）在這棵裡面：刪這棵會讓它的 git 壞掉`
      } else if (blocking?.kind === 'name') {
        reason = `已登記的工作樹 ${blocking.dir} 的 git 設定（${blocking.key}）提到這棵的目錄名稱：可能用到這棵，留著（--accept-unverified-config 也不豁免）`
      } else if (blocking) {
        reason = `讀不到已登記的工作樹 ${blocking.dir} 的實際位置或 git 管理目錄：它可能依賴這棵，寧可留著`
      } else if (pathHolder) {
        reason = `本次 gc 的 PATH 入口依賴這棵（${pathHolder}）：留著`
      } else if (nested?.kind === 'unknown' && !options.acceptUnverifiedConfig) {
        reason = unknownReason(nested.items)
        unknownKept.push(nested.items)
      } else {
        candidate.id = id
        candidate.archiveHusky = huskyTrees.some((tree) => tree.dir === candidate.dir)
        candidate.accepted = nested?.kind === 'unknown' ? nested.items : []
      }
    }
    if (reason) {
      kept.push({ dir: candidate.dir, reason })
      reclaimable.splice(i, 1)
    }
  }
  const doomedIds = new Set(reclaimable.map((candidate) => candidate.id))
  const accepted = unknownLines(
    '接受',
    reclaimable.map((candidate) => candidate.accepted)
  )

  for (const entry of kept) {
    console.log(`  留著  ${entry.dir}\n        ${entry.reason}`)
  }
  for (const entry of reclaimable) {
    const size = entry.gib === null ? '大小不明' : `${entry.gib.toFixed(2)} GiB (du)`
    console.log(`  可回收 ${entry.dir}\n        ${entry.branch} · ${size}`)
    if (entry.archiveHusky) {
      console.log(
        `        ${HUSKY_HOOKS_DIR}（${entry.huskyFiles} 個 ignored 檔）刪樹前先搬到 ${huskyArchiveRoot(entry.dir)}/`
      )
    }
  }

  if (unknownKept.length > 0) {
    const kept = unknownLines('未模擬', unknownKept)
    console.log(
      `\n[sandbox-gc] 沒模擬的 git 設定（${kept.total} 筆，不印值；預設模式因為它們留著上面的候選）：`
    )
    for (const line of kept.lines) console.log(line)
  }

  // 兩個 early return 也要看得到；沿用本輪清單，不額外啟動 git 子程序。
  // --apply 且有可回收時不在這裡印：那條路在 prune 前會用重新讀取的清單印一次，印兩次只會讓人比對哪份才準。
  if (reclaimable.length === 0 || !options.apply) {
    printStaleRegistrations(worktrees, reclaimable, false)
  }

  if (reclaimable.length === 0) {
    console.log(`\n[sandbox-gc] ${worktrees.length} 個工作樹，沒有可回收的。`)
    return 0
  }

  if (accepted.total > 0) {
    // 接受清單要在第一個 remove 之前真的送出去（#29 R27 D）：同步寫 fd 1，寫不出就不刪。
    // 前面還有排隊沒送出的輸出時，同步寫會插隊到它們前面——順序保證不了，也不刪。
    const text =
      `\n[sandbox-gc] --accept-unverified-config：下面 ${accepted.total} 筆 git 設定的用途這支沒模擬，` +
      `這次照你的指示不擋${options.apply ? '' : '（dry-run）'}。這不代表它們沒用到要刪的樹：\n` +
      `${accepted.lines.join('\n')}\n`
    if (process.stdout.writableLength > 0) {
      throw new Blocked('前面的輸出還沒送完，沒辦法保證接受清單在刪除之前印出——不刪')
    }
    try {
      // writeSync 可能只寫了一部分就回傳（例如檔案大小上限）：寫到全部送出為止，下一次寫才會拿到錯誤
      const bytes = Buffer.from(text)
      for (let offset = 0; offset < bytes.length; ) {
        const written = writeSync(1, bytes, offset)
        if (written <= 0) throw new Error(`寫入回傳 ${written} bytes`)
        offset += written
      }
    } catch (error) {
      throw new Blocked(
        `接受清單寫不出去（${error instanceof Error ? error.message : error}）——沒印出來就不刪`
      )
    }
  }

  if (!options.apply) {
    console.log(
      `\n[sandbox-gc] ${reclaimable.length} 個可回收（dry-run，什麼都沒動）。加 --apply 才真的刪。`
    )
    console.log('[sandbox-gc] 上面的 du 數字是「這坨有多大」，不是「刪掉會多出多少」——APFS 的')
    console.log(
      '[sandbox-gc] clone 讓共用的 block 被重複計算，實測差過六倍。真正回收多少看 --apply 的 df 差。'
    )
    return 0
  }

  const freeBefore = readFreeKib()
  /** @type {string[]} */
  const failed = []
  for (const entry of reclaimable) {
    if (gateDependencyReason(entry.dir)) {
      failed.push(`${entry.dir}（FINMIND_GATE_CONFIG_DEPENDENCY；未刪）`)
      continue
    }
    const huskySource = path.join(entry.dir, HUSKY_HOOKS_DIR)
    /** @type {string | null} */
    let archived = null
    if (entry.archiveHusky) {
      try {
        const root = prepareArchiveRoot(entry.dir, doomedIds)
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const slot = mkdtempSync(path.join(root, `${path.basename(entry.dir)}-${stamp}-`))
        archived = path.join(slot, '_')
        renameSync(huskySource, archived)
      } catch (error) {
        failed.push(
          `${entry.dir}（${HUSKY_HOOKS_DIR} 封存失敗：${error instanceof Error ? error.message : error}；沒刪）`
        )
        continue
      }
      console.log(`  封存 ${huskySource} → ${archived}`)
    }
    /** 樹沒刪成：把 `.husky/_` 搬回去，免得留下一棵沒有 hook 的樹；搬不回去就說封存在哪 */
    const restoreHusky = () => {
      if (!archived) return
      try {
        if (!existsSync(entry.dir)) throw new Error(`${entry.dir} 已經不在`)
        // 原路徑有任何東西（含別人重建的空目錄）就不覆蓋：rename 會把空目錄直接蓋掉
        let occupied = true
        try {
          lstatSync(huskySource)
        } catch {
          occupied = false
        }
        if (occupied) throw new Error('原路徑已經有東西，不覆蓋')
        mkdirSync(path.dirname(huskySource), { recursive: true })
        renameSync(archived, huskySource)
        console.log(`  搬回 ${archived} → ${huskySource}`)
      } catch (error) {
        console.log(
          `  ✗ ${HUSKY_HOOKS_DIR} 沒搬回去（${error instanceof Error ? error.message : error}）；` +
            `原本的內容在 ${archived}`
        )
      }
    }
    if (gateDependencyReason(entry.dir)) {
      restoreHusky()
      failed.push(`${entry.dir}（FINMIND_GATE_CONFIG_DEPENDENCY；未刪）`)
      continue
    }
    const removed = run('git', ['worktree', 'remove', '--force', entry.dir], {
      allowFailure: true,
    })
    // `git worktree remove` 對被 lock 的樹會拒絕。舊版無條件補一發 `rm -rf`，
    // 等於繞過 git 唯一的「不要刪我」機制——lock 在 `--apply` 面前完全無效。
    // 上面的判準已經把 locked 擋掉，這裡是第二道：remove 若是因為 lock 失敗，
    // 就記成失敗，不硬刪。
    const refusedForLock = /is locked|locked working tree/iu.test(
      `${removed.stderr || ''}${removed.stdout || ''}`
    )
    if (refusedForLock) {
      restoreHusky()
      failed.push(`${entry.dir}（被 lock，未刪）`)
      continue
    }
    // 搬走之後 `.husky/_` 又出現＝有人在寫這棵樹。新內容沒有任何副本，不能 rm（Codex R10）。
    if (archived && existsSync(huskySource)) {
      console.log(`  ✗ ${huskySource} 在封存之後又出現了；不刪這棵樹`)
      restoreHusky()
      failed.push(`${entry.dir}（封存後 ${HUSKY_HOOKS_DIR} 又出現，未刪）`)
      continue
    }
    // 驗屍：worktree remove 可能因別的原因沒成功，殼層 rm 也可能靜默中止。
    if (existsSync(entry.dir)) {
      if (gateDependencyReason(entry.dir)) {
        restoreHusky()
        failed.push(`${entry.dir}（FINMIND_GATE_CONFIG_DEPENDENCY；未刪）`)
        continue
      }
      run('rm', ['-rf', entry.dir], { allowFailure: true })
    }
    if (existsSync(entry.dir)) {
      restoreHusky()
      failed.push(entry.dir)
    }
  }
  // `git worktree prune` 對「目錄不見了」一視同仁地清掉註冊，包括**別人的**。
  // 2026-09-01：另一個 session 正在用的工作樹被第三方刪掉，事後要追「誰刪的」時
  // 現場已經空了——因為我在那之後跑過一次 `--apply`，把那筆失效註冊也 prune 掉。
  // 清掉的正是追查唯一的線索。
  //
  // 改成：先列出這一輪**不是我刪的**失效註冊並印出來，再 prune。prune 本身仍然要
  // 跑（不然我自己刪掉的那幾筆會留成殘骸），但不再是靜默的。
  printStaleRegistrations(readWorktrees(), reclaimable, true)
  run('git', ['worktree', 'prune'], { allowFailure: true })
  const freeAfter = readFreeKib()

  const reclaimedGib = (freeAfter - freeBefore) / 1048576
  console.log(
    `\n[sandbox-gc] 回收 ${reclaimable.length - failed.length}/${reclaimable.length} 個，` +
      `df 可用空間 ${reclaimedGib >= 0 ? '+' : ''}${reclaimedGib.toFixed(2)} GiB。`
  )
  if (failed.length > 0) {
    for (const dir of failed) console.log(`  ✗ 沒刪掉 ${dir}`)
    return 1
  }
  return 0
}

try {
  process.exit(main())
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`[sandbox-gc] 用法錯：${error.message}`)
    process.exit(2)
  }
  if (error instanceof Blocked) {
    console.error(`[sandbox-gc] BLOCKED：${error.message}`)
    console.error('[sandbox-gc] BLOCKED 不等於「沒有可回收的」——證據拿不到，狀態未知。')
    process.exit(3)
  }
  throw error
}
