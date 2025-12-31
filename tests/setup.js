import '@testing-library/jest-dom'
import { configure } from '@testing-library/dom'
import { vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterAll as _tempDirAfterAll, beforeEach as _storageBeforeEach } from 'vitest'
import { afterAll as _networkGuardAfterAll, afterEach as _networkGuardAfterEach } from 'vitest'

// Nested fixtures opt in with their own receipt roots. Keep the outer nonce,
// Runner tracking and GitHub identity intact for real cleanup observation.
delete process.env.JCV_RUNNER_CLEANUP_RECEIPT_ROOT

// 2026-05-23: Self-hosted jcv-dev runner is ~4× slower than macOS dev
// to resolve React.lazy panel chunks. Default findBy* timeout (1000ms)
// caused intermittent CI failures on lazy-loaded surfaces (Dashboard,
// DailyPartialState). Bump globally to 5000ms — no impact on fast
// macOS runs (tests resolve in ms) but covers Linux runner cold-import.
configure({ asyncUtilTimeout: 5000 })

// --- 每支測試檔一個私有 tmpdir ---------------------------------------------
//
// 2026-07-31 事故：jcv-dev runner 的 `/tmp` 累積到 **135,469 個 entry、12G**，
// 磁碟 100% 滿到 `sort` 都寫不出暫存檔；runner 對 GitHub 顯示 offline、
// main 的 job 在 `Install dependencies` 中途被砍、三支 PR 排隊到跑不動。
//
// 來源是測試自己。branch point `42972d67` 實測：
//
//     git grep -l mkdtemp 42972d67 -- 'tests/**' | wc -l   → 101
//
// 其中 20 幾支從不刪。（原本這裡寫「93 支」，是憑印象的數字而且已經漂掉；
// 窮舉 sweep 抓到。附指令與 SHA 才有辦法複驗。）
// 實測跑一支 `tests/api/hybrid-store.test.js` 就留下 **21 個**目錄。
//
// 為什麼不是逐檔加 `afterEach`：
//   1. 要動 20 幾支檔案，而**下一支新測試仍然可以不清**；
//   2. `afterEach` 在測試被中途砍掉（CI cancel、worker OOM）時根本不會跑。
//
// 為什麼不是攔 `mkdtemp`：試過，沒用。測試寫的是
// `import { mkdtemp } from 'node:fs/promises'`——ESM 具名匯入綁的是 export
// 本身，改 namespace 物件的屬性影響不到它（實測仍漏 21 個）。
//
// 所以改成換掉根目錄：`os.tmpdir()` 讀 `TMPDIR`，setup 在每支測試檔載入時
// 指到一個私有目錄，收尾整個刪掉。不管測試用哪一支 API、清不清，都涵蓋。
// 覆寫前先記住真正的系統 tmp——後面回收孤兒要掃它，而覆寫後就再也問不到了。
//
// 也用 env 傳出去給 gate：`os.tmpdir()` 讀 `TMPDIR`，而 macOS 的
// `/var/folders/...` 正是 launchd 設在 `TMPDIR` 裡的；覆寫之後任何人
// （含 child process）都問不回原值。gate 需要它才能驗 containment，
// 而拿 `path.dirname(os.tmpdir())` 從被測值反推是 tautological。
const _systemTempRoot = os.tmpdir()
process.env.VITEST_SYSTEM_TMPDIR = _systemTempRoot

// --- 回收層 1：上一輪跑留下的孤兒 ------------------------------------------
//
// `afterAll` 只在 worker 正常收尾時跑。Codex review 實測：對 fork worker
// `SIGKILL`、對 Vitest parent `SIGTERM`，root 都會留下；一次 full-suite
// cancellation 留下 **58,654 entries / 401,711,104 bytes**。
//
// 也就是 setup 原本寫的「逐檔 afterEach 在 cancel/OOM 時不會跑」這個理由
// **同樣適用於 afterAll 自己**。只靠 worker 生命週期內的 hook，回收不到
// crash orphan——而 crash orphan 正是把 runner 磁碟塞爆的那一種。
//
// ## 刪除授權必須 fail-safe（Codex review R2）
//
// 第一版直接掃系統 tmp 找 `vitest-<pid>-*`，**光憑一個任何人都能造的名字
// 就取得 recursive delete 權**。三件事一起修：
//
//   1. root 收進**自己的 namespace**（0700），不在系統 tmp 直層亂放；
//   2. 每個 root 放一個 ownership marker，內容對不上就不碰；
//   3. `_isProcessAlive` 只有 **ESRCH** 才判死，`EPERM`／未知錯誤一律保守
//      當活的——原本反過來（只有 EPERM 算活），Codex 把「成功 probe 也回
//      false」之後 gate 仍 3/3 綠，證明「live owner 不可侵犯」沒被鎖住。
//
// 「pid 不在就一定是孤兒」也說得太滿（Codex）：殘留 descendant、PID
// namespace 都會讓名稱裡的 PID 不再是完整的 ownership witness。所以 PID
// 只是**必要條件**，marker 才是授權依據。
//
// ## 信任邊界（Codex review R3 要求明文寫死）
//
// 這裡守的是「**同一個 PID namespace 裡、可信的同 UID test runner**」。
//
// 擋得住：generic 名稱意外撞名、namespace 外的無關目錄、沒有／損壞／
// 錯 tag 的 marker、以及（mode 真的被驗成 0700 時）其他 UID 的一般誤碰。
//
// **擋不住**：惡意或已遭入侵的同 UID 程式。0700 不擋同 UID；固定 namespace
// 與明文 marker 都能被同 UID 建立、改寫、換成 symlink，甚至在檢查與
// `rmSync` 之間 race。所以 marker 不是 authentication，是**刪除前的
// repo-specific safety predicate**——別把它說成授權依據。
//
// 這個取捨在單一使用者的 test runner 上可接受：那個 attacker 本來就能直接
// 刪同 UID 的檔案，這道 gate 提供不了額外的安全邊界。
//
// PID namespace 那一面另外處理：跨 namespace 共用同一個 tmp mount 時，
// 本 namespace 的 `kill(pid, 0)` 會把別的 namespace 裡**活著**的 process
// 看成 ESRCH，於是把人家正在用的 root 刪掉。marker 因此帶 namespace
// identity，對不上或讀不到一律 skip（少刪，不誤刪）。
const TEMP_NAMESPACE = path.join(_systemTempRoot, 'portfolio-vitest')
const OWNER_MARKER = '.owner.json'
const OWNER_TAG = 'portfolio-dashboard/tests/setup.js'

/**
 * 這個 process 的 PID namespace 識別。**三態**，不是「字串或 null」。
 *
 *   `'none'`      這個平台沒有 PID namespace 這個概念（非 Linux）。
 *                 兩邊都 `'none'` 代表確定在同一個平坦的 PID 空間裡，可以互相回收。
 *   `<字串>`      Linux，讀到了。只跟同一個字串互相回收。
 *   `'unknown'`   Linux，但讀不到（`/proc` 沒掛載、被 mask、權限不足）。
 *                 **unknown 誰都不回收，也不該被誰回收。**
 *
 * 為什麼要拆 `'none'` 跟 `'unknown'`（Qwen review F1）：第一版兩者都回 `null`，
 * 於是「macOS，確定沒有隔離」跟「Linux container，讀不到所以不知道」變成同一個值。
 * 兩個 `/proc` 不可讀、跨 PID namespace、共用同一個 tmp mount 的 container，
 * 會 `null === null` 通過回收條件，而跨 namespace 的 `kill(pid, 0)` 又回 ESRCH——
 * **互刪對方還活著的 root**。檔頭寫的「讀不到一律 skip、少刪不誤刪」在那個情境是假的。
 *
 * 用 `process.platform` 而不是「讀失敗就當沒有」來分辨：只有 Linux 有 PID namespace，
 * 所以在 Linux 上讀不到就是真的不知道，在別的平台上讀不到是預期中的。
 */
function _pidNamespaceId() {
  if (process.platform !== 'linux') return 'none'
  try {
    return nodeFs.readlinkSync('/proc/self/ns/pid')
  } catch {
    return 'unknown'
  }
}

const OWNER_NS = _pidNamespaceId()

/**
 * sweep 之前先把 namespace 本身驗過並收緊到 0700，否則 fail closed。
 *
 * 順序很重要：原本 sweep 在 namespace 建立**之前**跑，所以既有的
 * namespace 永遠不會被 recursive `mkdirSync` 收緊——預建成 0755 就一直是
 * 0755，而把 mode 從 0700 改成 0755 的 mutation 六條 gate 全綠（Codex review R3）。
 *
 * @returns {void} 驗不過就 throw；「還不存在」則建出來。
 */
function _ensureOwnedNamespace(namespace = TEMP_NAMESPACE) {
  let stats
  try {
    // `lstat` 不是 `stat`：symlink 要當成 symlink 看，不能跟著跳過去，
    // 否則有人把 namespace 換成指向別處的 symlink，後面整段就在刪別人的東西。
    stats = nodeFs.lstatSync(namespace)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    nodeFs.mkdirSync(namespace, { recursive: true, mode: 0o700 })
    stats = nodeFs.lstatSync(namespace)
  }

  if (stats.isSymbolicLink()) {
    throw new Error(`${namespace} 是 symlink —— 拒絕在它底下掃描或刪除任何東西`)
  }
  if (!stats.isDirectory()) {
    throw new Error(`${namespace} 不是目錄（mode ${(stats.mode & 0o170000).toString(8)}）`)
  }
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${namespace} 屬於 uid ${stats.uid}，不是本 process 的 ${process.getuid()}`)
  }

  const permissions = stats.mode & 0o777
  if (permissions !== 0o700) {
    nodeFs.chmodSync(namespace, 0o700)
    // 改完再讀一次：FAT／exFAT／某些 FUSE mount 的 chmod 是 no-op。
    //
    // **這一段沒有 gate 釘住**（Qwen review F3）——要釘住得有一個 chmod 會
    // 靜默失效的檔案系統可以測，本 repo 的 CI 上沒有。所以它是 best-effort
    // defense，不是被驗證過的 invariant；別在 commit message 裡把它寫成保證。
    const after = nodeFs.lstatSync(namespace).mode & 0o777
    if (after !== 0o700) {
      throw new Error(`${namespace} 收不到 0700（現在是 ${after.toString(8)}）`)
    }
  }
}

function _isProcessAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // 只有「這個 pid 確定不存在」才判死。EPERM（存在但不屬於我們）與
    // 任何未知錯誤都保守當活的——判錯方向要往「少刪」倒。
    return error?.code !== 'ESRCH'
  }
}

/** 讀 ownership marker；不是我們建的、或不是同一個 PID namespace，就回 null（＝不得刪） */
function _readOwnerMarker(root) {
  try {
    const marker = JSON.parse(nodeFs.readFileSync(path.join(root, OWNER_MARKER), 'utf8'))
    if (marker?.tag !== OWNER_TAG || !Number.isInteger(marker.pid)) return null
    // 自己都不知道在哪個 namespace，就沒有資格判定別人的 root 是不是孤兒。
    if (OWNER_NS === 'unknown') return null

    const markerNs = Object.prototype.hasOwnProperty.call(marker, 'ns') ? marker.ns : undefined
    if (markerNs === 'unknown') return null // 對方也不知道自己在哪 → 不碰

    // `ns` 缺席 = 這道守衛上線前寫的 marker（舊格式）。在 `'none'` 平台上
    // 那些 root 可以證明是安全的（整台機器只有一個 PID 空間），所以回收它們；
    // Linux 上不行——那個 root 可能來自別的 namespace（Qwen review F5：
    // 一律不回收在 `'none'` 平台上是過度保守，等於把已知洩漏留著）。
    if (markerNs === undefined) return OWNER_NS === 'none' ? marker : null

    if (markerNs !== OWNER_NS) return null
    return marker
  } catch {
    return null
  }
}

function reclaimOrphanTempRoots(namespace = TEMP_NAMESPACE) {
  const reclaimed = []
  const failures = []
  let entries
  try {
    entries = nodeFs.readdirSync(namespace)
  } catch (error) {
    // namespace 還不存在是正常的（第一次跑）。其他錯誤要講出來——
    // 掃不動卻靜默變綠，正是這一輪要修掉的失效模式。
    if (error?.code !== 'ENOENT') throw error
    return reclaimed
  }
  for (const entry of entries) {
    const root = path.join(namespace, entry)
    const marker = _readOwnerMarker(root)
    if (!marker) continue // 沒有 marker／不是我們的 → 一律不碰
    if (marker.pid === process.pid || _isProcessAlive(marker.pid)) continue
    try {
      nodeFs.rmSync(root, { recursive: true, force: true })
      reclaimed.push(entry)
    } catch (error) {
      // 已驗明是**我們自己的** root 卻刪不掉 → 必須可觀測，不能靜默略過
      failures.push(`${entry}: ${error?.code ?? error}`)
    }
  }
  if (failures.length > 0) {
    throw new Error(`回收自己的 orphan temp root 失敗：${failures.join('; ')}`)
  }
  return reclaimed
}

// namespace 要在 sweep **之前**驗過並收緊——既有目錄不會被後面的
// `mkdirSync(..., { mode })` 收緊，那個 mode 只在「這次真的建出來」時才套用。
_ensureOwnedNamespace()
reclaimOrphanTempRoots()

// --- 回收層 2：本檔自己的 root ---------------------------------------------
const _fileTempRoot = nodeFs.mkdtempSync(path.join(TEMP_NAMESPACE, `vitest-${process.pid}-`))
try {
  nodeFs.writeFileSync(
    path.join(_fileTempRoot, OWNER_MARKER),
    JSON.stringify({ tag: OWNER_TAG, pid: process.pid, ns: OWNER_NS })
  )
} catch (error) {
  // marker 寫不出去就等於留下一個**沒有 marker 的 root**——誰也不敢回收它，
  // 它會永遠留在 namespace 裡，正好是這一輪要修的洩漏形狀。先刪掉再往上拋。
  nodeFs.rmSync(_fileTempRoot, { recursive: true, force: true })
  throw error
}
process.env.TMPDIR = _fileTempRoot
process.env.TMP = _fileTempRoot
process.env.TEMP = _fileTempRoot

function removeFileTempRoot(root = _fileTempRoot) {
  try {
    nodeFs.rmSync(root, { recursive: true, force: true })
  } catch (error) {
    // `force: true` 已經吞掉 ENOENT，所以走到這裡的是真的失敗
    // （EACCES / EBUSY / ENOTEMPTY）。原本一律 swallow，等於讓真正的
    // cleanup 失敗再次靜默變綠（Codex review）。
    throw error
  }
}

_tempDirAfterAll(() => {
  removeFileTempRoot()
})

// 只匯出**沒有副作用**的那一支給 gate 用。`removeFileTempRoot` 不再 export
// ——它綁在 module-scoped 的 live root 上，gate 呼叫它會在測試中途刪掉自己的
// 根再重建，而且那個 export 讓 setup 這支 entrypoint 變成 utility module
// （Codex review 指出的 dual-role 脆點）。
// 現在 gate 走 subprocess 行為驗收，不需要碰 setup 的內部。
export { reclaimOrphanTempRoots }

// Per-worker isolation for cron-lock data dir · prevents parallel test files
// from clobbering each other's lock files in the default `data/cron-locks`.
// Per-worker isolation for the agent-bridge task queue · 沒有它的話，跑到 bridge
// server config 的測試會在 repo 內建出 `agent-bridge-standalone/data/tasks.json`
// （gitignored，`git status` 看不到）。CI 的 test-output-isolation gate 抓到的，
// 本機沒有——因為本機那個檔早就存在，而 CI 的 checkout 是乾淨的。
// `AGENT_BRIDGE_DATA_ROOT` 是既有的 seam（`agent-bridge-standalone/server/config.mjs:111`）。
//
// 下面這幾個輸出根目錄**一律**指到這個 worker 自己的暫存根（`os.tmpdir()` 此時已是
// `_fileTempRoot`），**不沿用**呼叫端環境裡已經有的值：那是別人的目錄——例如 runner
// 繼承到的 production `AGENT_BRIDGE_DATA_ROOT`（`deploy/pm2-ecosystem.config.cjs:12`）。
// 舊版寫成「沒設才設」，Codex #1264 R1 實測：外部先設 `STORAGE_DIVERGENCE_LOG_DIR`，
// 既有 44 支測試全綠，外部那份 log 卻從 23 bytes 長到 458 bytes。
// 個別測試要驗 override 時，自己在測試裡設、自己還原（見 `finmind.test.js`）。
process.env.AGENT_BRIDGE_DATA_ROOT = path.join(
  os.tmpdir(),
  `agent-bridge-data-vitest-${process.pid}-${randomUUID().slice(0, 8)}`
)

// Python 的 bytecode cache：測試 spawn `scripts/shioaji/*.py` 時，CPython 會在
// `scripts/shioaji/__pycache__/` 留下 `.pyc`。那是 repo 內的 gitignored 產出物。
// `PYTHONDONTWRITEBYTECODE` 由 CPython 自己讀，child process 會繼承。
process.env.PYTHONDONTWRITEBYTECODE = '1'

// Default store reads and error paths also construct local path resolvers, which
// tighten directory permissions and change ctime even without writing a file (#1092).
// Keep the real storage/permission implementation inside this file's owned temp root.
// Tests of legacy cwd/data explicitly unset this override after moving to their temp cwd.
const _storageLocalDataDir = path.join(os.tmpdir(), 'storage-local-data')
process.env.STORAGE_LOCAL_DATA_DIR = _storageLocalDataDir
// Existing temp-store teardowns delete their override. Restore the default for
// the next case while preserving explicit overrides, including legacy '' fallback.
_storageBeforeEach(() => {
  process.env.STORAGE_LOCAL_DATA_DIR ??= _storageLocalDataDir
})

// Per-worker isolation for the FinMind cache · 沒有它的話，任何走到 cache 層的測試
// 都會在 repo 內的 `data/finmind-cache/` 寫檔（gitignored，`git status` 看不到）。
// 逐檔修不行：實測在乾淨 worktree 上跑完全套會新增 161 個 `data/finmind-cache/day/**`
// （institutional 20、margin 140、valuation 1），而只修其中一個 call site 只擋得住一支。
// Cache tests keep their dedicated override; storage fixtures use their own temp cwd/data.
process.env.FINMIND_CACHE_DIR = path.join(
  os.tmpdir(),
  `finmind-cache-vitest-${process.pid}-${randomUUID().slice(0, 8)}`
)

// Per-worker isolation for the storage-divergence metric log · 沒有它的話，
// 任何跑真 store 的測試都會 append 到 repo 內的 `logs/storage-divergence-YYYY-MM.jsonl`
// （gitignored，所以 `git status` 看不到、CI 也不會叫 —— issue #1069）。
// 全 repo 只有 1 支測試 mock 掉那個 writer，而 import store 的有 18 支。
process.env.STORAGE_DIVERGENCE_LOG_DIR = path.join(
  os.tmpdir(),
  `divergence-log-vitest-${process.pid}-${randomUUID().slice(0, 8)}`
)

// holdings-evidence 的 seal／supersession 走真 hybrid store，GCS mock 不代表 local
// 那一半不寫：沒有這個，`holdings-evidence-store.test.js` 會在 repo 的
// `data/holdings-evidence/portfolios/p1/` 留下 4 個檔（Codex #1264 R1 全套重跑量到）。
// 窄 seam `HOLDINGS_EVIDENCE_DATA_DIR`（`api/_lib/holdings-evidence-store.js:249`）；
// `data/holdings-evidence/` 底下沒有受版控的 fixture，所以整個指走不會讓測試讀不到東西。
process.env.HOLDINGS_EVIDENCE_DATA_DIR = path.join(
  os.tmpdir(),
  `holdings-evidence-vitest-${process.pid}-${randomUUID().slice(0, 8)}`
)

// 同上，一律指到 worker 自己的暫存根、不沿用呼叫端的值（#1271）。這一個比別的更要緊：
// `tests/api/_lib/cron-lock.test.js` 在 beforeEach／afterEach 對整個 LOCK_DIR 遞迴刪除，
// 沿用呼叫端的 CRON_LOCK_DIR 就會把那個外部目錄整個刪掉，測試還是綠的（Codex #1264 R3 重現）。
process.env.CRON_LOCK_DIR = path.join(
  os.tmpdir(),
  `cron-lock-vitest-${process.pid}-${randomUUID().slice(0, 8)}`
)

// --- 測試預設不准連外網（#1420）--------------------------------------------
//
// 擋、記、讓那支測試紅；原因與邊界寫在 `tests/support/network-guard.cjs` 檔頭。
// 這裡做三件接線：
//   1. require 它，這個 worker 就裝上；
//   2. 掛進 `NODE_OPTIONS`，測試 spawn 的 node child（帶 `...process.env` 的）也裝上，
//      child 的違規寫進這個 worker 私有 root 底下的 log；
//   3. afterEach／afterAll 把違規（含 child log）讀回來，有就丟錯。
//
// hook 一定要註冊在上面的 `_tempDirAfterAll` **之後**：after 系 hook 反序執行，排後面才會
// 先跑，在私有 root 被刪掉之前讀到 child log。排前面的話 log 已經不在，讀不到會被當成
// 「沒有違規」。
// 不用 `new URL('./…', import.meta.url)`：jsdom 環境的全域 URL 會把它解析成 http://localhost:3000/…。
const _networkGuardPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'support',
  'network-guard.cjs'
)
const _networkGuard = createRequire(import.meta.url)(_networkGuardPath)
if (_networkGuard.enabled) {
  process.env.VITEST_NETWORK_GUARD_LOG = path.join(
    os.tmpdir(),
    `network-guard-${process.pid}-${randomUUID().slice(0, 8)}.jsonl`
  )
  const preload = `--require ${JSON.stringify(_networkGuardPath)}`
  const nodeOptions = process.env.NODE_OPTIONS || ''
  if (!nodeOptions.includes(preload)) {
    process.env.NODE_OPTIONS = `${nodeOptions} ${preload}`.trim()
  }
  _networkGuardAfterEach(() => _networkGuard.assertNoViolations('這支測試'))
  // import 時、beforeAll／afterAll 或測試結束後才發生的連線，算到整支檔頭上。
  _networkGuardAfterAll(() => _networkGuard.assertNoViolations('這支測試檔（不在任何一支測試裡）'))
}

// Mock window.scrollTo + localStorage — only when a `window` global exists
// (jsdom env). Node-environment tests (e.g. api/* with
// `@vitest-environment node`) deliberately have no window, so guard.
if (typeof window !== 'undefined') {
  window.scrollTo = () => {}
}

const localStorageMock = {
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
  length: 0,
  key: vi.fn(),
}
global.localStorage = localStorageMock

// Wave 2+4 (Codex Round 12 LGTM v4): reset module-level singleflight /
// short-TTL caches + client-side FinMind slot + active-inflight dedupe
// state between every test. Without this, tests that use
// `vi.useFakeTimers()` + `vi.setSystemTime()` would never let our 60s
// cache TTL expire — so cache populated by an earlier test silently
// returns to a later test that mocks a 404, masking the 404 fetch and
// breaking call-count assertions. Same for slot state: a test that
// leaves `inFlight` > 0 (e.g. unresolved promise) would bleed into
// the next test's slot accounting. Retry spacing is also reset here:
// fake-timer tests set a fixed Date, so a previous TWSE/TPEx attempt can
// otherwise make the next test wait forever on a fake spacing sleep.
// Production code is unaffected (real-time clock advances, TTL expires
// normally).
import { beforeEach as _flowbarsBeforeEach } from 'vitest'
_flowbarsBeforeEach(async () => {
  try {
    const marketData = await import('../api/_lib/twse-market-data.js')
    if (typeof marketData._resetT86CacheForTest === 'function') {
      marketData._resetT86CacheForTest()
    }
    if (typeof marketData._setT86ClockForTest === 'function') {
      marketData._setT86ClockForTest(null)
    }
  } catch {
    /* module not loaded yet — first import will get a clean state */
  }
  try {
    const adapter = await import('../src/lib/dataAdapters/twseInstitutionalAdapter.js')
    if (typeof adapter._resetTpexInstiCacheForTest === 'function') {
      adapter._resetTpexInstiCacheForTest()
    }
    if (typeof adapter._setTpexInstiClockForTest === 'function') {
      adapter._setTpexInstiClockForTest(null)
    }
  } catch {
    /* ignore */
  }
  try {
    const limiter = await import('../api/_lib/twse-official-daily-limiter.js')
    if (typeof limiter._resetOfficialDailyLimiterForTest === 'function') {
      limiter._resetOfficialDailyLimiterForTest()
    }
  } catch {
    /* ignore */
  }
  try {
    const retry = await import('../api/_lib/retry-with-backoff.js')
    if (typeof retry._resetRetrySpacingForTest === 'function') {
      retry._resetRetrySpacingForTest()
    }
  } catch {
    /* ignore */
  }
  try {
    const client = await import('../src/lib/dataAdapters/finmindClient.js')
    if (typeof client._resetFinMindSlotForTest === 'function') {
      client._resetFinMindSlotForTest()
    }
    if (typeof client._resetActiveInFlightFinMindForTest === 'function') {
      client._resetActiveInFlightFinMindForTest()
    }
  } catch {
    /* ignore */
  }
})

// --- PD-8 FinMind 週日維護窗：預設時鐘釘在窗外 ------------------------------
//
// Asia/Taipei 每週日 [00:00, 07:00) FinMind 不服務；governor／client／cron 每次外呼前都檢查。
// 沒考慮這個窗的既有測試若剛好在週日早上跑，就會讀到真實時鐘而改走「維護中」路徑。
// 這裡把「沒有傳 clock 時」的預設時鐘釘在 2026-12-02(Wed) 12:00 Asia/Taipei；
// 要測窗的測試自己傳 clock，或呼叫 __setFinMindMaintenanceClockForTests 換掉。
// 每個測試前重設，避免某支測試換掉後漏到下一支。
{
  const { __setFinMindMaintenanceClockForTests } =
    await import('../api/_lib/finmind-maintenance.js')
  const PINNED_OUTSIDE_WINDOW_MS = Date.parse('2026-12-02T04:00:00.000Z')
  const pin = () => __setFinMindMaintenanceClockForTests(() => PINNED_OUTSIDE_WINDOW_MS)
  pin()
  _storageBeforeEach(pin)
}
