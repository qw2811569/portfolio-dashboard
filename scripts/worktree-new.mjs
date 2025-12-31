#!/usr/bin/env node
// @ts-check
/**
 * worktree:new — 開一棵可以直接 commit 的 worktree（followups #22）。
 *
 * 為什麼：`core.hooksPath` 是相對路徑 `.husky/_`，而 `.husky/_/` 是 ignored 的產生檔。
 * 只跑 `git worktree add` 的話新樹沒有 `.husky/_/`，commit 時 git 找不到 hook 就**靜默跳過**——
 * prettier、eslint 與各支 staged gate 全部沒跑（CI 不查排版）。2026-10-01 一次查到 8 棵 worktree 全缺。
 * 補法一直是手動 `npx husky`＋把 `node_modules` 連回主樹；依鐵律 15 做成這支。
 *
 * 步驟（任一步失敗就停，不刪任何東西）：
 *   1. 檢查名稱、目的地不存在、base 解得到 commit、base 上有 tracked 的 `.husky/pre-commit`、
 *      共用的 `core.hooksPath` 正好是 `.husky/_`（husky 會改寫它）、磁碟剩餘空間 ≥ --min-free-gib（預設 2）；
 *   2. `git worktree add`：`--branch` 從 base 開新 branch（`--no-track`，免得 upstream 指到 main），
 *      或 `--checkout` 既有 branch。**不 fetch**：base 是本機 ref，merge queue 在跑時 fetch 會改到 origin/*；
 *   3. `node_modules` 連到主工作樹那份（symlink，不另外安裝）；
 *   4. 在新樹裡跑主樹的 husky 產生 `.husky/_/`，再驗 `pre-commit` 存在且可執行、`core.hooksPath` 是 `.husky/_`、
 *      wrapper 與 `h` 是 husky 9.1.7 的內容（`h` 比審過的 sha256，見 `HUSKY_SHIM_SHA256`）。
 *
 * Usage:
 *   npm run worktree:new -- --name <dir> --branch <new-branch> [--base origin/main] [--min-free-gib 2]
 *   npm run worktree:new -- --name <dir> --checkout <existing-branch> [--min-free-gib 2]
 *
 * worktree 開在 `<主工作樹>.worktrees/<dir>`（本 repo 慣例）；測試用 `--parent` 換位置。
 *
 * **`ready` 宣稱的是接線，不是執行環境**：新樹 HEAD 是預檢過的 commit、tracked `.husky/pre-commit` 等於那個
 * commit 的 blob、有效的 `core.hooksPath` 是 `.husky/_`、`.husky/_/pre-commit` 與 `h` 是 husky 9.1.7 的內容——每一項
 * 都在 runner 自己的寫入（建樹、跑 husky）之後才讀。照這個接線，git commit 會把 pre-commit 交給 husky 的 wrapper
 * 與 `h`。**它們之後在你的 shell 環境裡怎麼跑，runner 不驗**：PATH 上的 `sh`、`node_modules/.bin` 裡的工具、
 * `HUSKY`、init.sh。試過的三種做法都證明不了這一段：真的 commit 一次會執行使用者的 init.sh（Codex R18：探針
 * 真的 commit、或被內容相同的假 hook 騙）；自己跑 wrapper 與 `h` 則總有一個維度跟真 commit 不同（R22 第一個 sh、
 * R24 改 PATH 後的第二個 sh、R26 路徑是絕對還是相對、`HOME`），git 派送 hook 時還會帶 `GIT_INDEX_FILE` 等環境
 * 變數、在 PATH 前面加 exec-path。所以收窄宣稱，並在輸出寫明（Codex R22 給的選項）。
 * runner **不執行任何 hook**：連 `git worktree add` 那一次都關掉 hook 派送（Codex R20：base 追蹤的 post-checkout
 * 會在新樹執行）。安裝包本身被竄改（例如 `h` 換成 no-op）由 `HUSKY_SHIM_SHA256` 擋，不拿安裝包自己當標準答案。
 *
 * **使用者自己的放行機制不評估、只提醒**：shell 裡的 `HUSKY=0`，以及 `h` 每次都會先執行的
 * `${XDG_CONFIG_HOME:-$HOME/.config}/husky/init.sh`——它可以依 hook 名稱做任何事（直接放行、改 commit 訊息……）。
 * 舊版曾用「真的叫一次 git commit」的探針驗整條鏈，但探針一定會執行 init.sh：固定的 init.sh 就能讓探針真的
 * 產生 commit，或交出一份內容相同的假 hook 騙過探針（Codex R18，兩例都沒有任何並行改寫）。所以不執行，
 * 改成看到 init.sh 就提醒——跟 `HUSKY=0` 一樣。「看不看得到」用 `h` 的原句判斷（`HUSKY_INIT_PROBE`）：同一個
 * cwd（新樹，相對的 `XDG_CONFIG_HOME` 也以新樹為準，Codex R20）、同一個環境，但交給 `/bin/sh` 而不是 PATH 上的
 * sh——這一句只用到 POSIX 的 `${VAR:-default}` 與 `[ -f ]`，路徑解析由 kernel 做，換哪個 POSIX shell 結果都一樣；
 * 用 PATH 上的 sh 的話，那支 sh 怎麼處理 `-c` 會決定提醒印不印（Codex R28）。`h` 在 commit 時用哪個 sh、
 * 會不會真的執行 init.sh，屬於上面說的不驗的 shell 環境。
 *
 * **不擋執行期間的並行改寫**：runner 沒有鎖。執行期間別的程序改共用設定、新樹的 hook 或 ref，讀到的接線
 * 可能在 runner 回傳前就不成立（Codex R12、R14、R16）；能做到這件事的人，也能在 ready 之後任何時候讓
 * commit 跳過 hook。ready 之後的任何變動都要重驗——runner 不持續監控（Codex R10）。
 * 呼叫端環境帶 `GIT_DIR`／`GIT_WORK_TREE` 等會改變 git 定位的變數時拒絕：runner 自己的檢查與使用者
 * 之後在同一個 shell 的 `git commit` 都會指到別的 repo（Codex R10 實測：commit 落到主樹）。
 * 收回用 `npm run sandbox:gc`（PR 結束後）。
 *
 * Tests: tests/scripts/worktree-new.test.mjs
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { argv, cwd, exit } from 'node:process'
import { fileURLToPath } from 'node:url'

/** 會改變 git 找 repo／工作樹／index 位置的環境變數 */
const GIT_LOCATION_VARS = Object.freeze([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
])

/** husky 9 寫進每個 `.husky/_/<hook>` 的 wrapper（node_modules/husky/index.js） */
const HUSKY_WRAPPER = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"'

/**
 * husky 9.1.7 的 shim（套件裡的 `husky` 檔，installer 把它 copy 成 `.husky/_/h`）的 sha256。
 * 來源：npm 官方 `husky-9.1.7.tgz`，tarball 的 sha512 等於 package-lock.json 的 integrity
 * （`sha512-5gs5yt…CDvMA==`），解出 `package/husky` 算 sha256（2026-10-01）。
 * 不拿 `node_modules/husky/husky` 當標準答案：installer 就是從那份 copy，套件壞了兩邊照樣相同（Codex R20）。
 * husky 升版時這裡會先停下——讀過新的 shim、確認它仍以 `sh -e` 執行 tracked hook，再更新這個值。
 */
const HUSKY_SHIM_SHA256 = '70200b200ca709b0622784f93839a5b2872333a917a09afddefd7dc2d8cdc680'

/**
 * husky 的 `h` 判斷 init.sh 的原句（`i=` 與 `[ -f "$i" ]`）。在新樹裡、用同一個環境、交給 `/bin/sh` 跑這一句：
 * 參數展開（空字串退回 `$HOME/.config`）照 POSIX、路徑解析（相對路徑、`..`、symlink）由 kernel 做，跟 `h` 的判斷
 * 一致，而且不經過 PATH 上的 sh（Codex R20、R28）。
 */
const HUSKY_INIT_PROBE =
  'i="${XDG_CONFIG_HOME:-$HOME/.config}/husky/init.sh"; [ -f "$i" ] && printf "%s" "$i"'

const USAGE =
  'usage: npm run worktree:new -- --name <dir> (--branch <new-branch> [--base origin/main] | --checkout <branch>) [--min-free-gib 2]'

/** @param {string[]} args */
export function parseArgs(args) {
  /** @type {Record<string, string>} */
  const opts = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    if (
      !['--name', '--branch', '--checkout', '--base', '--min-free-gib', '--parent'].includes(flag)
    ) {
      throw new Error(`unknown argument ${flag}\n${USAGE}`)
    }
    if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value\n${USAGE}`)
    opts[flag.slice(2)] = value
  }
  const name = opts.name ?? ''
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`--name must be a plain directory name (letters, digits, . _ -)\n${USAGE}`)
  }
  if (Boolean(opts.branch) === Boolean(opts.checkout)) {
    throw new Error(`give exactly one of --branch or --checkout\n${USAGE}`)
  }
  if (opts.checkout && opts.base) throw new Error(`--base only applies to --branch\n${USAGE}`)
  const minFreeGib = Number(opts['min-free-gib'] ?? 2)
  if (!Number.isFinite(minFreeGib) || minFreeGib < 0) throw new Error('--min-free-gib must be >= 0')
  return {
    name,
    branch: opts.branch ?? null,
    checkout: opts.checkout ?? null,
    base: opts.branch ? (opts.base ?? 'origin/main') : null,
    minFreeGib,
    parent: opts.parent ?? null,
  }
}

/** @param {string} bin @param {string[]} args @param {{cwd?: string, env?: NodeJS.ProcessEnv}} [options] */
function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: 'utf8', ...options })
  return {
    ok: result.status === 0,
    out: (result.stdout || '').trim(),
    err: (result.stderr || result.error?.message || '').trim(),
  }
}

/** df 的可用空間（GiB）；讀不到回 null——呼叫端把 null 當成「不夠」 @param {string} dir */
function freeGib(dir) {
  const df = run('df', ['-k', dir])
  if (!df.ok) return null
  const fields = df.out.split('\n').at(-1)?.trim().split(/\s+/) ?? []
  const availableKib = Number(fields[3])
  return Number.isFinite(availableKib) ? availableKib / 1024 / 1024 : null
}

/**
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {{cwd?: string}} [deps]
 * @returns {{ok: true, path: string, lines: string[]} | {ok: false, reason: string, lines: string[]}}
 */
export function createWorktree(opts, deps = {}) {
  const here = deps.cwd ?? cwd()
  /** @type {string[]} */
  const lines = []
  const ambient = GIT_LOCATION_VARS.filter((name) => process.env[name])
  if (ambient.length) {
    return {
      ok: false,
      reason:
        `${ambient.join(', ')} is set in this environment; git would act on that repo instead of the ` +
        `new worktree (and so would your later commits there). Unset ${ambient.join(' ')} and rerun`,
      lines,
    }
  }
  const commonDir = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: here,
  })
  if (!commonDir.ok)
    return { ok: false, reason: `not inside a git repository: ${commonDir.err}`, lines }
  const mainRoot = dirname(commonDir.out)
  const parent = resolve(opts.parent ?? `${mainRoot}.worktrees`)
  const target = join(parent, opts.name)
  if (existsSync(target)) return { ok: false, reason: `${target} already exists`, lines }

  const startPoint = opts.base ?? /** @type {string} */ (opts.checkout)
  const commit = run('git', ['rev-parse', '--verify', '--quiet', `${startPoint}^{commit}`], {
    cwd: here,
  })
  if (!commit.ok) return { ok: false, reason: `cannot resolve ${startPoint} to a commit`, lines }

  // 兩個預檢都在 `git worktree add` 之前，失敗就什麼都不建（Codex R2）：
  // (1) husky 的 shim 找不到對應的 tracked hook 就 exit 0——base 沒有 `.husky/pre-commit` 的話，
  //     wrapper 裝得再好，commit 時也不會跑任何專案 hook。
  //     而且必須是一般檔：目錄或 symlink 時 `cat-file -e` 照樣成功，但 shim 遇到非一般檔也直接放行
  //     （Codex R4）。讀 tree entry 的 mode，只收 100644／100755。
  // 預檢與建樹都綁在解出來的 SHA 上：branch 名稱在兩者之間可能被別的程序移走（Codex R6）
  const sha = commit.out
  const trackedHook = run('git', ['ls-tree', sha, '--', '.husky/pre-commit'], { cwd: here })
  if (
    !trackedHook.ok ||
    !/^100(644|755) blob [0-9a-f]+\t\.husky\/pre-commit$/.test(trackedHook.out)
  ) {
    return {
      ok: false,
      reason:
        `${startPoint} has no tracked regular file .husky/pre-commit` +
        `${trackedHook.out ? ` (found: ${trackedHook.out.split(/\s+/)[0]})` : ''}; ` +
        'commits in that worktree would run no project hook',
      lines,
    }
  }
  // (2) husky 會把 `core.hooksPath` 寫成 `.husky/_`，而這個設定是所有工作樹共用的。現在若是別的值
  //     （例如主樹自訂的絕對路徑），跑下去會讓主樹的 hook 靜默失效。
  //     husky 寫的是共用的 local scope（`.git/config`）。開了 extensions.worktreeConfig 時，這棵樹看到的
  //     有效值可能來自自己的 worktree scope，共用 local 卻是別的路徑（Codex R4）——所以兩個都要是
  //     `.husky/_`：local 已經是 `.husky/_`，husky 那次寫入就是 no-op，任何樹的有效值都不會變。
  const hooksPathNow = run('git', ['config', '--get', 'core.hooksPath'], { cwd: here })
  const hooksPathLocal = run('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: here })
  if (hooksPathNow.out !== '.husky/_' || hooksPathLocal.out !== '.husky/_') {
    return {
      ok: false,
      reason:
        `core.hooksPath is '${hooksPathNow.out || '(unset)'}' (shared local scope: ` +
        `'${hooksPathLocal.out || '(unset)'}'), not '.husky/_'; husky would overwrite ` +
        'this shared setting for every worktree. Fix it (npm install in the main worktree sets it) first',
      lines,
    }
  }

  const free = freeGib(existsSync(parent) ? parent : dirname(parent))
  if (free === null || free < opts.minFreeGib) {
    return {
      ok: false,
      reason: `free disk ${free === null ? 'unknown' : `${free.toFixed(1)} GiB`} < --min-free-gib ${opts.minFreeGib}; not creating a worktree`,
      lines,
    }
  }
  lines.push(`free disk before: ${free.toFixed(1)} GiB`)

  // `--branch` 直接從預檢過的 SHA 開；`--checkout` 只能用名稱（用 SHA 會變 detached），建完再核對 HEAD。
  // 這一次呼叫關掉 hook：checkout 會派送 post-checkout（建 branch 還有 reference-transaction），base 若追蹤了
  // 可執行的 `.husky/_/post-checkout`，它會在新樹裡執行、甚至建 commit（Codex R20）。runner 不執行任何 hook。
  const addArgs = opts.branch
    ? [
        '-c',
        'core.hooksPath=/dev/null',
        'worktree',
        'add',
        '--no-track',
        '-b',
        opts.branch,
        target,
        sha,
      ]
    : ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', target, startPoint]
  const added = run('git', addArgs, { cwd: here })
  if (!added.ok) return { ok: false, reason: `git worktree add failed: ${added.err}`, lines }
  lines.push(
    `worktree: ${target} (${opts.branch ? `new branch ${opts.branch} from ${startPoint}` : `branch ${startPoint}`} @ ${commit.out.slice(0, 8)}; local ref, not fetched)`
  )
  const stop = (/** @type {string} */ reason) => ({
    ok: /** @type {const} */ (false),
    reason:
      `${reason}. The worktree exists at ${target}; fix it there, or remove it with ` +
      `\`git worktree remove ${target}\`` +
      (opts.branch
        ? ` and, if branch ${opts.branch} has nothing you want, \`git branch -D ${opts.branch}\``
        : ''),
    lines,
  })

  const headNow = run('git', ['rev-parse', 'HEAD'], { cwd: target })
  if (headNow.out !== sha) {
    return stop(
      `the new worktree's HEAD is ${headNow.out.slice(0, 8) || '(unreadable)'}, but the checks ran on ` +
        `${sha.slice(0, 8)} (${startPoint} moved in between)`
    )
  }
  try {
    if (!lstatSync(join(target, '.husky', 'pre-commit')).isFile()) throw new Error('not a file')
  } catch {
    return stop(`${join(target, '.husky', 'pre-commit')} is not a regular file in the new worktree`)
  }
  // 內容也要是預檢過的那一份：被清空或改掉的 hook 仍是一般檔，commit 時卻什麼都不跑（Codex R8）
  const committedHook = spawnSync('git', ['cat-file', 'blob', `${sha}:.husky/pre-commit`], {
    cwd: here,
  })
  if (
    committedHook.status !== 0 ||
    !readFileSync(join(target, '.husky', 'pre-commit')).equals(committedHook.stdout)
  ) {
    return stop(
      `${join(target, '.husky', 'pre-commit')} differs from the committed hook at ${sha.slice(0, 8)}`
    )
  }

  const mainModules = join(mainRoot, 'node_modules')
  if (!existsSync(mainModules))
    return stop(`${mainModules} does not exist; run npm install in the main worktree first`)
  const linkPath = join(target, 'node_modules')
  if (!existsSync(linkPath)) symlinkSync(mainModules, linkPath)
  lines.push(`node_modules -> ${mainModules}`)

  const huskyBin = join(mainModules, 'husky', 'bin.js')
  if (!existsSync(huskyBin)) return stop(`${huskyBin} not found`)
  const env = { ...process.env }
  delete env.HUSKY // HUSKY=0 讓 husky 什麼都不寫
  // husky 會跑 `git config core.hooksPath .husky/_`——那是所有樹共用的設定。預檢之後若有別的程序
  // 改了它，這一寫會把對方的值蓋掉（Codex R8）。所以讓 husky 的 git 指向一個暫時的空 repo：
  // 設定寫進那裡，hook 檔照樣寫進新樹（husky 以 cwd 為準）。共用設定由我們只讀不寫。
  const isolatedGitDir = mkdtempSync(join(tmpdir(), 'worktree-new-husky-'))
  const init = run('git', ['init', '--bare', '--quiet', isolatedGitDir])
  if (!init.ok) {
    rmSync(isolatedGitDir, { recursive: true, force: true })
    return stop(`could not prepare an isolated git dir for husky: ${init.err}`)
  }
  env.GIT_DIR = isolatedGitDir
  const husky = run(process.execPath, [huskyBin], { cwd: target, env })
  rmSync(isolatedGitDir, { recursive: true, force: true })
  if (!husky.ok || husky.out) return stop(`husky install failed: ${husky.out || husky.err}`)
  const hook = join(target, '.husky', '_', 'pre-commit')
  try {
    if (!lstatSync(hook).isFile()) throw new Error('not a file')
    accessSync(hook, constants.X_OK)
  } catch {
    return stop(`${hook} is missing or not executable after husky ran`)
  }
  const hooksPath = run('git', ['config', 'core.hooksPath'], { cwd: target })
  if (hooksPath.out !== '.husky/_') {
    return stop(`core.hooksPath is '${hooksPath.out}', expected '.husky/_'`)
  }
  // wrapper 與 h 的內容要是 husky 9.1.7 的樣子：可執行的 no-op 也是「可執行的一般檔」，commit 時卻不會跑
  // tracked hook（Codex R12）。h 比的是審過的 sha256，不是安裝包裡那一份（Codex R20）
  let wrapperOk = false
  try {
    wrapperOk =
      readFileSync(hook, 'utf8') === HUSKY_WRAPPER &&
      createHash('sha256')
        .update(readFileSync(join(target, '.husky', '_', 'h')))
        .digest('hex') === HUSKY_SHIM_SHA256
  } catch {
    wrapperOk = false
  }
  if (!wrapperOk) {
    return stop(
      `${join(target, '.husky', '_')} does not contain husky 9.1.7's wrapper and shim ` +
        '(pre-commit must call .husky/_/h, and h must be the reviewed husky 9.1.7 shim; ' +
        'if husky was upgraded, review the new shim and update HUSKY_SHIM_SHA256)'
    )
  }
  lines.push(
    "hooks: .husky/_ (husky's pre-commit wrapper and h; core.hooksPath=.husky/_) -> committed .husky/pre-commit"
  )
  lines.push(
    'note: worktree:new checks the wiring only; the shell environment that runs the hooks at commit time ' +
      '(sh on PATH, node_modules/.bin, HUSKY, husky init.sh) is not verified'
  )
  if (process.env.HUSKY === '0')
    lines.push('warning: HUSKY=0 is set in this shell; hooks will be skipped at commit time')
  // husky 的 h 在新樹（hook 的 cwd）用這一句找 init.sh；用 /bin/sh 在新樹跑同一句，提醒不受 PATH 上的 sh 影響
  const huskyInit = run('/bin/sh', ['-c', HUSKY_INIT_PROBE], { cwd: target })
  if (huskyInit.ok && huskyInit.out) {
    lines.push(
      `warning: ${huskyInit.out} exists; husky runs it before every hook and it can skip them ` +
        '(worktree:new does not evaluate it)'
    )
  }
  return { ok: true, path: target, lines }
}

if (argv[1] && realpathSync(argv[1]) === fileURLToPath(import.meta.url)) {
  let opts
  try {
    opts = parseArgs(argv.slice(2))
  } catch (error) {
    console.error(`[worktree-new] ${error instanceof Error ? error.message : error}`)
    exit(2)
  }
  const result = createWorktree(opts)
  for (const line of result.lines) console.log(`[worktree-new] ${line}`)
  if (!result.ok) {
    console.error(`[worktree-new] STOP: ${result.reason}`)
    exit(1)
  }
  console.log(`[worktree-new] ready: ${result.path}`)
}
