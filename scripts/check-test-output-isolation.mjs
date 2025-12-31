#!/usr/bin/env node
// @ts-check
/**
 * A1/#1093: direct child 結束、標記殘留觀察後的 ignored 項目前後快照，不是全程無寫入證明。
 * .tmp/、node_modules/ 不在範圍；/proc 標記追蹤不等於全部後代死亡證明，
 * 以實體子目錄時間補 tracked 父目錄淨零偵測 (#1092)，不擴充 policy parser (#1094)。
 * Linux 取消對自己 spawn 的專用 process group 轉發；另 setsid 的後代不在訊號範圍。
 * Node 20 受影響版本在真 PTY 掛斷時會因 Node native bug 以 SIGABRT 結束（非 129）；group 收尾行為不變。
 * 無 receipt、runner/hook 依賴；kill true 不是死亡證據。
 */
import { execFileSync, spawn } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createSignalForwardingController } from './lib/signal-forwarding-controller.mjs'

const FORCED_TERMINATION_GRACE_MS = 5000
// 取消 budget 管 escalation 嘗試；另留 exit-event 觀察窗口，超時一律未驗。
const EXIT_OBSERVATION_MS = 1000
// 6aa70599 Linux 開發機完整 test:run（18045 tests / 1625.6s）：
// direct child 結束後無標記殘留，外部空掃於 69.4/237.69ms 完成。
// 5000ms > 20 倍該次雙空掃成本，也涵蓋 issue 的 500ms 延遲；
// 單次高負載量測不是 CI 保證，超時一律 UNVERIFIED（收據：#1093 PR body）。
// 重試期限；同步 /proc I/O 與 OS 排程時間無法由這個 clock 中斷。
const DESCENDANT_WAIT_MS = 5000
const DESCENDANT_POLL_MS = 25

// PTY hangup、關 pipe 或磁碟滿的 stream error 不能拆掉取消／escalation。
/** @param {NodeJS.ErrnoException} error */
function closedTerminalError(error) {
  if (error.code !== 'EIO' && error.code !== 'EPIPE' && error.code !== 'ENOSPC') throw error
}
process.stdout.on('error', closedTerminalError)
process.stderr.on('error', closedTerminalError)
/** @type {number | null} */
let childPgid = null
/** @type {string | null} */
let leaderStart = null
let groupSignalFailed = false

/** @type {import('node:child_process').ChildProcess | null} */
let watchdog = null
/** @type {Promise<void> | null} */
let watchdogClosed = null

// 只在明確結束路徑解除；crash／SIGKILL 的 EOF 不會誤帶正常完成訊息。
/** @param {number} code @returns {Promise<never>} */
async function finish(code) {
  if (watchdog) {
    watchdog.stdin?.end('done\n')
    await watchdogClosed
  }
  process.exit(code)
}
/** @type {NodeJS.Signals | null} */
let earlySignal = null
/** @type {number | null} */
let firstSignalAt = null
/** @type {ReturnType<typeof createSignalForwardingController> | null} */
let controller = null
const forwardSignal = (/** @type {NodeJS.Signals} */ signal) => {
  if (firstSignalAt === null) {
    firstSignalAt = performance.now()
    console.error(`[test-output-isolation] first signal ${signal}; cancellation budget 5000ms`)
  }
  if (earlySignal === null) earlySignal = signal
  controller?.forwardSignal(signal)
}
process.on('SIGTERM', () => forwardSignal('SIGTERM'))
process.on('SIGINT', () => forwardSignal('SIGINT'))
process.on('SIGHUP', () => forwardSignal('SIGHUP'))
process.on('SIGQUIT', () => forwardSignal('SIGQUIT'))

// 此入口在 git／policy／快照之前；看門程序沒有標記，也不持有 suite 的輸出 pipe。
if (process.argv[2] === '--watch-child-group') {
  await watchChildGroup()
  process.exit(0)
}

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
// 不共用 attestation 的歷史 policy 信任根。
const POLICY_PATH = path.join(ROOT, 'config/test-output-isolation-policy.tsv')
const OUT_OF_SCOPE = ['.tmp/', 'node_modules/']
const outOfScope = (/** @type {string} */ p) =>
  OUT_OF_SCOPE.some((prefix) => p === prefix.slice(0, -1) || p.startsWith(prefix))

/** @param {string} s */
function isValidCalendarDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00.000Z`)
  if (Number.isNaN(d.getTime())) return false
  return d.toISOString().slice(0, 10) === s
}

function loadPolicy() {
  let text
  try {
    text = readFileSync(POLICY_PATH, 'utf8')
  } catch {
    console.error(`ABORT: 找不到污染 policy：${POLICY_PATH}`)
    process.exit(2)
  }
  const rows = []
  let lineNo = 0
  for (const line of text.split('\n')) {
    lineNo++
    if (!line.trim() || line.startsWith('#')) continue
    const fields = line.split('\t')
    if (fields.length !== 5) {
      console.error(
        `ABORT: policy 第 ${lineNo} 行欄數是 ${fields.length}，不是 5（category/matcher/issue/expiry/max）：${line}`
      )
      process.exit(2)
    }
    const [cat, matcher, issue, expiry, max] = fields
    if (!cat) {
      console.error(`ABORT: policy 第 ${lineNo} 行缺 category：${line}`)
      process.exit(2)
    }
    if (!matcher) {
      console.error(`ABORT: policy 第 ${lineNo} 行缺 matcher：${line}`)
      process.exit(2)
    }
    if (cat !== 'added' && cat !== 'removed' && cat !== 'modified') {
      console.error(
        `ABORT: policy 第 ${lineNo} 行 category 不合法（只能是 added/removed/modified）：${line}`
      )
      process.exit(2)
    }
    if (!/^#\d+$/.test(issue ?? '')) {
      console.error(`ABORT: policy 第 ${lineNo} 行 issue 不合法（要是 #<數字>）：${line}`)
      process.exit(2)
    }
    if (!isValidCalendarDate(expiry ?? '')) {
      console.error(
        `ABORT: policy 第 ${lineNo} 行 expiry 不合法（要是真實存在的 YYYY-MM-DD 曆日）：${line}`
      )
      process.exit(2)
    }
    // R70：超大位數會溢位成 Infinity；僅檢查字串是整數並不足夠。
    if (!/^[1-9]\d*$/.test(max ?? '') || !Number.isSafeInteger(Number(max))) {
      console.error(
        `ABORT: policy 第 ${lineNo} 行 max 不合法（要是安全範圍內的正整數；` +
          `Infinity／小數／負數／缺欄／超大位數都不行）：${line}`
      )
      process.exit(2)
    }
    let dir = null
    let base = null
    let full = null
    if (matcher.startsWith('path:')) full = matcher.slice(5)
    else {
      const m = /^dir:([^|]+)\|base:(.+)$/.exec(matcher)
      if (!m) {
        console.error(`ABORT: policy 第 ${lineNo} 行 matcher 不合法：${line}`)
        process.exit(2)
      }
      dir = m[1]
      const pattern = m[2]
      if (!(pattern.startsWith('^') && pattern.endsWith('$'))) {
        console.error(
          `ABORT: policy 第 ${lineNo} 行 base regex 沒有用 ^...$ 錨死頭尾（不錨死會意外放行一整批檔案）：${line}`
        )
        process.exit(2)
      }
      const inner = pattern.slice(1, -1)
      // R71：整個 alternation 一起錨定，避免 ^a|b$ 放寬任一分支。
      base = new RegExp(`^(?:${inner})$`)
    }
    rows.push({ cat, dir, base, full, issue, expiry, max: Number(max) })
  }
  return rows
}
const policy = loadPolicy()
const policyKey = (/** @type {any} */ e) => `${e.cat}|${e.full ?? `${e.dir}|${e.base}`}`
{
  const seen = new Map()
  for (const e of policy) {
    const k = policyKey(e)
    if (seen.has(k)) {
      console.error(
        `ABORT: policy 有重複的 key「${k}」（第 ${seen.get(k)} 與後續列）——` +
          `重複列會讓 .find() 永遠只看到第一列，第二列即使已過期也不會被檢查`
      )
      process.exit(2)
    }
    seen.set(k, policy.indexOf(e) + 2) // +2：policy.tsv 第 1 行是表頭
  }
}
const policyMatch = (/** @type {string} */ cat, /** @type {string} */ p) =>
  policy.find((/** @type {any} */ e) => {
    if (e.cat !== cat) return false
    if (e.full) return e.full === p
    if (!e.dir || !e.base) return false
    return path.posix.dirname(p) === e.dir && e.base.test(path.posix.basename(p))
  })

/** @param {string[]} args */
function gitLines(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 })
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
}

// 每個既存實體子目錄都取樣：不依賴 tracked／ignored 子項是否曾經出現。
// 只列目錄，不讀 tracked 檔案內容；略過列舉當下的 symlink、不進 .git 或既有範圍外子樹（不是原子快照）。
// 不取 repo root 本身的時間，避免 .tmp/、node_modules/ 的增刪變成違規。
/** @param {string} [dir] @returns {string[]} */
function snapshotDirectories(dir = '') {
  const dirs = []
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = dir ? `${dir}/${entry.name}` : entry.name
    if (p === '.git' || outOfScope(p) || !entry.isDirectory()) continue
    dirs.push(p, ...snapshotDirectories(p))
  }
  return dirs
}

function snapshot() {
  const allEntries = gitLines([
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
  ]).filter((p) => !outOfScope(p))
  const dirs = snapshotDirectories()

  const map = new Map()
  const files = []
  const symlinks = []
  for (const p of allEntries) {
    let st
    try {
      st = lstatSync(path.join(ROOT, p), { bigint: true })
    } catch {
      continue // 掃到一半消失：下一次快照看不到它，會被算成 removed
    }
    // R71：symlink 不交給 hash-object 跟隨；以 link 本身與 target 字串比對。
    if ((st.mode & 0o170000n) === 0o120000n) symlinks.push({ p, st })
    else files.push(p)
  }

  const blobs = new Map()
  if (files.length) {
    const out = execFileSync('git', ['hash-object', '--stdin-paths'], {
      cwd: ROOT,
      input: files.join('\n') + '\n',
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
    })
      .split('\n')
      .filter(Boolean)
    if (out.length !== files.length) {
      throw new Error(`hash-object 回了 ${out.length} 行，但有 ${files.length} 個路徑`)
    }
    files.forEach((p, i) => blobs.set(p, out[i]))
  }

  for (const p of files) {
    let st
    try {
      st = lstatSync(path.join(ROOT, p), { bigint: true })
    } catch {
      continue // 掃到一半消失：下一次快照看不到它，會被算成 removed
    }
    map.set(p, `f ${st.mode} ${st.size} ${st.mtimeNs} ${blobs.get(p)}`)
  }
  for (const { p, st } of symlinks) {
    let target = '(readlink failed)'
    try {
      target = readlinkSync(path.join(ROOT, p))
    } catch {}
    map.set(p, `l ${st.mode} ${st.mtimeNs} -> ${target}`)
  }
  for (const p of dirs) {
    let st
    try {
      st = lstatSync(path.join(ROOT, p), { bigint: true })
    } catch (error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'ENOENT') continue
      throw error
    }
    map.set(p + '/', `d ${st.mode} ${st.mtimeNs} ${st.ctimeNs}`)
  }
  return { entries: map }
}

// /proc 不是原子快照；標記觀察只涵蓋保留初始標記、real UID 未變的行程。
// 不共用 reaper：本 gate 不回收，也不需要解析或輸出其他環境變數。
// comm 可含空白與括號；以最後一個 ')' 切欄位。stat 對所有人可讀，不含 argv／env。
/** @param {string} pid */
function procStat(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const close = stat.lastIndexOf(')')
  const fields = stat.slice(close + 2).split(' ')
  if (close < 0 || fields.length < 20 || !/^\d+$/.test(fields[2]) || !/^\d+$/.test(fields[3]) || !/^\d+$/.test(fields[19])) {
    throw Object.assign(new Error('invalid stat'), { code: 'INVALID_STAT' })
  }
  return { comm: stat.slice(stat.indexOf('(') + 1, close), fields }
}
/** @param {string} pid */
function processStart(pid) { return procStat(pid).fields[19] }

// leader 是 Z 但同組仍有 thread 時，整組還能寫檔；只有 Threads 0/1 才是終態（#1093 R1）。
/** @param {string} status */
function terminal(status) { return /^State:\s+[ZX]/m.test(status) && /^Threads:\s+[01]$/m.test(status) }

// Z leader 的 /proc/<pid>/environ 是 EACCES；改讀同組仍活 thread 的初始 environ。
/** @param {string} pid @param {string} status */
function processEnviron(pid, status) {
  if (!/^State:\s+[ZX]/m.test(status)) return readFileSync(`/proc/${pid}/environ`)
  for (const tid of readdirSync(`/proc/${pid}/task`)) {
    try {
      if (/^State:\s+[ZX]/m.test(readFileSync(`/proc/${pid}/task/${tid}/status`, 'utf8'))) continue
      return readFileSync(`/proc/${pid}/task/${tid}/environ`)
    } catch (error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'ENOENT' && (/** @type {NodeJS.ErrnoException} */ (error)).code !== 'ESRCH') throw error
    }
  }
  throw Object.assign(new Error('no live thread'), { code: 'ZOMBIE_LEADER' })
}

// 開跑前已存在的 PID/starttime 不可能由尚未 spawn 的 child 產生。
// 排除它們，避免別輪同 UID 的 nondumpable 程序讓本輪無條件失敗；PID 重用不排除。
/** @returns {Map<string, string>} */
function existingProcesses() {
  const existing = new Map()
  if (process.platform !== 'linux') return existing
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try { existing.set(pid, processStart(pid)) } catch (error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'ENOENT' && (/** @type {NodeJS.ErrnoException} */ (error)).code !== 'ESRCH') throw error
    }
  }
  return existing
}

/** @param {string} runMarker @param {Map<string, string>} existing */
function markedProcesses(runMarker, existing) {
  const remaining = []
  const failures = []
  const expected = Buffer.from(`\0TEST_OUTPUT_ISOLATION_RUN=${runMarker}\0`)
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    if (Number(pid) === process.pid) continue
    try {
      if (existing.get(pid) === processStart(pid)) continue
      const status = readFileSync(`/proc/${pid}/status`, 'utf8')
      const uid = /^Uid:\s+(\d+)/m.exec(status)
      if (!uid) throw Object.assign(new Error('missing UID'), { code: 'UNKNOWN_UID' })
      if (Number(uid[1]) !== (/** @type {() => number} */ (process.getuid))()) continue
      if (terminal(status)) continue // 整組只剩 zombie，不會再寫檔
      // exact NUL-delimited key/value；不保存或輸出其餘 env。
      if (Buffer.concat([Buffer.from([0]), processEnviron(pid, status)]).includes(expected)) {
        remaining.push(pid)
      }
    } catch (error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'ENOENT' || (/** @type {NodeJS.ErrnoException} */ (error)).code === 'ESRCH') continue
      // exit 可發生在 status 與 environ 之間；Linux zombie 的 environ 可能 EACCES。
      // 必須另讀終態證據，不能把 EACCES 本身當成死亡。
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'EACCES' || (/** @type {NodeJS.ErrnoException} */ (error)).code === 'EPERM' || (/** @type {NodeJS.ErrnoException} */ (error)).code === 'ZOMBIE_LEADER') {
        try {
          const latest = readFileSync(`/proc/${pid}/status`, 'utf8')
          if (terminal(latest)) continue
        } catch (ended) {
          if ((/** @type {NodeJS.ErrnoException} */ (ended)).code === 'ENOENT' || (/** @type {NodeJS.ErrnoException} */ (ended)).code === 'ESRCH') continue
        }
      }
      failures.push({ code: (/** @type {NodeJS.ErrnoException} */ (error)).code ?? 'UNKNOWN', pid })
    }
  }
  return { remaining, failures }
}

/**
 * 只辨識自己 spawn 的 session/group。leader 已不在時，每個活成員須有本輪標記。
 * 不依 marker 殺個別 PID，更不追殺另 setsid 的後代。身分核對與 kill 仍有 TOCTOU；
 * 這不是對惡意 descendant 的安全邊界。掃描失敗不當成空組。
 * @param {string} runMarker @param {Map<string, string>} existing
 */
function inspectChildGroup(runMarker, existing) {
  const pgid = childPgid
  if (pgid === null || pgid <= 1 || pgid === process.pid || Number(procStat(String(process.pid)).fields[2]) === pgid) {
    throw Object.assign(new Error('unsafe group'), { code: 'UNSAFE_GROUP' })
  }
  const members = []
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try {
      const stat = procStat(pid)
      if (Number(stat.fields[2]) !== pgid) continue
      if (Number(stat.fields[3]) !== pgid || existing.get(pid) === stat.fields[19]) {
        throw Object.assign(new Error('group identity mismatch'), { code: 'GROUP_IDENTITY' })
      }
      if (Number(pid) === pgid && leaderStart !== null && stat.fields[19] !== leaderStart) {
        throw Object.assign(new Error('reused leader'), { code: 'GROUP_REUSED' })
      }
      const status = readFileSync(`/proc/${pid}/status`, 'utf8')
      if (!terminal(status)) members.push({ pid, status, start: stat.fields[19] })
    } catch (error) {
      const code = (/** @type {NodeJS.ErrnoException} */ (error)).code
      if (code !== 'ENOENT' && code !== 'ESRCH') throw error
    }
  }
  const knownLeader = members.some((m) => Number(m.pid) === pgid && m.start === leaderStart)
  if (!knownLeader) {
    const expected = Buffer.from(`\0TEST_OUTPUT_ISOLATION_RUN=${runMarker}\0`)
    for (const m of members) {
      try {
        const uid = /^Uid:\s+(\d+)/m.exec(m.status)
        if (!uid || Number(uid[1]) !== (/** @type {() => number} */ (process.getuid))() ||
            !Buffer.concat([Buffer.from([0]), processEnviron(m.pid, m.status)]).includes(expected) ||
            processStart(m.pid) !== m.start) {
          throw Object.assign(new Error('unknown member'), { code: 'GROUP_IDENTITY' })
        }
      } catch (error) {
        const code = (/** @type {NodeJS.ErrnoException} */ (error)).code
        if (code !== 'ENOENT' && code !== 'ESRCH') throw error
      }
    }
  }
  return members.map((m) => m.pid)
}

/** EOF 是唯一觸發；解除訊息必須完整，不能把任意 data 當正常完成。 */
async function watchChildGroup() {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const [config, normal] = input.split('\n')
  if (normal === 'done') return
  if (!config) return // wrapper 在提供 spawn 身分前已死，沒有可核對目標。
  const { pgid, start, marker, prior } = JSON.parse(config)
  childPgid = pgid
  leaderStart = start
  const existing = new Map(prior)
  const deadline = performance.now() + FORCED_TERMINATION_GRACE_MS
  let termSent = false
  while (true) {
    try {
      // 每次送訊號前重掃；leader starttime／session／成員標記的規則與 wrapper 相同。
      const members = inspectChildGroup(marker, existing)
      if (!members.length) return
      if (!termSent || performance.now() >= deadline) {
        const signal = termSent ? 'SIGKILL' : 'SIGTERM'
        process.kill(-pgid, signal)
        termSent = true
      }
    } catch (error) {
      const code = (/** @type {NodeJS.ErrnoException} */ (error)).code
      if (code === 'ESRCH') return
      // 不能猜身分；短暫 /proc 競態可重試，期限到仍未驗就退出非零。
      if (performance.now() >= deadline) process.exit(3)
    }
    if (performance.now() >= deadline + EXIT_OBSERVATION_MS) process.exit(3)
    await new Promise((resolve) => setTimeout(resolve, DESCENDANT_POLL_MS))
  }
}

/** @param {string} marker @param {Map<string, string>} prior */
function startWatchdog(marker, prior) {
  const env = { ...process.env }
  delete env.TEST_OUTPUT_ISOLATION_RUN
  watchdog = spawn(process.execPath, [process.argv[1], '--watch-child-group'], {
    detached: true, stdio: ['pipe', 'ignore', 'ignore'], env,
  })
  watchdogClosed = new Promise((resolve) => watchdog?.once('close', () => resolve()))
  watchdog.on('error', () => { groupSignalFailed = true; forwardSignal('SIGTERM') })
  watchdog.stdin?.on('error', () => { groupSignalFailed = true })
  watchdog.stdin?.write(JSON.stringify({ pgid: childPgid, start: leaderStart, marker, prior: [...prior] }) + '\n')
}

/** @param {string[]} pids */
function showRemaining(pids) {
  for (const pid of pids.slice(0, 20)) {
    // argv[0] 也可含秘密；只讀 exe 的 basename，cmdline 參數全遮罩。
    // nondumpable 程序連 exe 都不可讀；另印 stat 的 comm／ppid 讓人分辨來源（#1093 R3）。
    let executable = '(unreadable)'
    let comm = '(unreadable)'
    let ppid = '?'
    try { executable = path.basename(readlinkSync(`/proc/${pid}/exe`)) } catch {}
    try {
      const stat = procStat(pid)
      comm = stat.comm
      ppid = stat.fields[1]
    } catch {}
    console.error(
      `  pid=${pid} exe=${JSON.stringify(executable)} comm=${JSON.stringify(comm)} ppid=${ppid} [arguments hidden]`
    )
  }
  if (pids.length > 20) console.error(`  …另外 ${pids.length - 20} 個殘留`)
}

/** @param {string} runMarker @param {Map<string, string>} existing */
async function waitForDescendants(runMarker, existing) {
  if (process.platform !== 'linux') {
    console.error('[test-output-isolation] DEGRADED：非 Linux，無 /proc 標記追蹤；只做 direct-child 快照')
    controller?.markTargetDead()
    if (firstSignalAt !== null) console.error('[test-output-isolation] UNVERIFIED：非 Linux，無群組死亡證據')
    return { verified: firstSignalAt === null, mode: 'direct-child-only' }
  }
  const startedAt = performance.now()
  let emptyScans = 0
  let emptyGroupScans = 0
  let scans = 0
  let observed = 0
  while (true) {
    // direct child 提早退出不縮短取消的 5000ms escalation + 1000ms 死亡觀察。
    const deadline = firstSignalAt === null ? startedAt + DESCENDANT_WAIT_MS :
      firstSignalAt + FORCED_TERMINATION_GRACE_MS + EXIT_OBSERVATION_MS
    /** @type {string[]} */
    let remaining
    /** @type {{code: string, pid: string | null}[]} */
    let failures
    try {
      ({ remaining, failures } = markedProcesses(runMarker, existing))
    } catch (error) {
      remaining = []
      failures = [{ code: (/** @type {NodeJS.ErrnoException} */ (error)).code ?? 'UNKNOWN', pid: null }]
    }
    try {
      const group = inspectChildGroup(runMarker, existing)
      remaining = [...new Set([...remaining, ...group])]
      emptyGroupScans = group.length ? 0 : emptyGroupScans + 1
      if (emptyGroupScans === 2) controller?.markTargetDead()
    } catch (error) {
      emptyGroupScans = 0
      failures.push({ code: (/** @type {NodeJS.ErrnoException} */ (error)).code ?? 'UNKNOWN_GROUP', pid: null })
    }
    if (groupSignalFailed) failures.push({ code: 'GROUP_SIGNAL_FAILED', pid: null })
    scans++
    observed = Math.max(observed, remaining.length)
    if (failures.length) {
      // 不把讀取失敗當空掃，也不丟掉同輪已確認的標記殘留。
      emptyScans = 0
      if (performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, DESCENDANT_POLL_MS))
        continue
      }
      console.error('[test-output-isolation] UNVERIFIED：/proc 身分掃描未完成；後快照只是暫態觀察')
      if (remaining.length) {
        console.error('  已確認帶本輪標記或專用群組的殘留：')
        showRemaining(remaining)
      }
      console.error(`  ${failures.length} 項未知身分／訊號失敗（不代表已確認的標記殘留）：`)
      for (const failure of failures.slice(0, 20)) {
        console.error(`  ${failure.code}${failure.pid ? `，pid=${failure.pid}` : ''}`)
      }
      showRemaining(/** @type {string[]} */ (failures.map((failure) => failure.pid).filter(Boolean)))
      return { verified: false, mode: 'linux' }
    }
    emptyScans = remaining.length ? 0 : emptyScans + 1
    if (emptyScans === 2) {
      console.log(`[test-output-isolation] descendant observation：${Math.round(performance.now() - startedAt)}ms；${scans} scans；peak marked/group=${observed}；未觀察到本輪標記／群組活成員（非原子證明）`)
      return { verified: true, mode: 'linux' }
    }
    if (performance.now() >= deadline) {
      console.error(`[test-output-isolation] UNVERIFIED：等待標記／群組殘留超過重試／取消期限（正常 descendant 最多 ${DESCENDANT_WAIT_MS}ms）；後快照只是暫態觀察`)
      showRemaining(remaining)
      return { verified: false, mode: 'linux' }
    }
    // 無殘留時不加固定 sleep；第二掃只降低列舉中 fork/exit 競態。
    if (remaining.length) await new Promise((resolve) => setTimeout(resolve, DESCENDANT_POLL_MS))
    else await new Promise((resolve) => setImmediate(resolve))
  }
}

async function drainPendingSignals() {
  // 同步快照會擋住 signal handler；單一 check 階段不足以讀取 pending signal。
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setImmediate(resolve))
}

/** @param {unknown} error @param {string} phase @returns {Promise<never>} */
async function snapshotFailure(error, phase) {
  console.error(
    `[test-output-isolation] UNVERIFIED：${phase}快照未完成（${(/** @type {NodeJS.ErrnoException} */ (error)).code ?? (/** @type {Error} */ (error)).message}），不宣稱隔離成功`
  )
  await drainPendingSignals()
  const signal = controller?.forwardedSignal ?? earlySignal ?? (/** @type {{signal?: NodeJS.Signals}} */ (error)).signal
  return await finish(signal ? 128 + os.constants.signals[signal] : 2)
}

/** @param {string} phase */
async function snapshotOrAbort(phase) {
  try {
    return snapshot()
  } catch (error) {
    return await snapshotFailure(error, phase)
  }
}

const sep = process.argv.indexOf('--')
// check:* 可直接執行全套；test:run 用 direct argv 避免 npm 中介 child。
const cmd = sep === -1 ? ['vitest', 'run'] : process.argv.slice(sep + 1)
if (!cmd.length) {
  console.error('ABORT: 用法 node scripts/check-test-output-isolation.mjs -- <command...>')
  process.exit(2)
}
const runMarker = randomUUID()
console.log('[test-output-isolation] #1093 邊界：標記掃描不涵蓋清空／移除 env 標記、變更 real UID、/proc 初始環境不可見、列舉途中 fork/exit 的漏掃；專用群組另行核對，同組清空 env 的存活者在 leader 退出後無法核對身分，必為 UNVERIFIED；不是全後代 containment；不涵蓋既有服務／worker 的 IPC 代辦；訊號只送 Linux 專用 process group，不涵蓋另 setsid 的 escaped descendant；wrapper 異常退出／SIGKILL 由獨立看門程序在 pipe EOF 後核身分，TERM→5000ms→KILL；身分不可讀或重用時不猜目標；正常結束先解除看門程序，不清理未取消 suite 的存活者；wrapper 正常結束後，外層整組 kill 碰不到存活者；Ctrl-Z 只暫停 wrapper，獨立 session 的 suite 繼續執行；看門程序同被殺或 EOF 前尚未交付身分的啟動窗口不保證清理')
const before = (await snapshotOrAbort('前')).entries
console.log(
  `[test-output-isolation] 跑之前：${before.size} 個項目（ignored 檔案與實體子目錄；.tmp/ 與 node_modules/ 不在範圍）`
)
let existing
try { existing = existingProcesses() } catch (error) {
  console.error(`[test-output-isolation] UNVERIFIED：/proc 開跑前身分掃描未完成（${(/** @type {NodeJS.ErrnoException} */ (error)).code ?? 'UNKNOWN'}），child 未啟動`)
  await drainPendingSignals()
  process.exit(earlySignal ? 128 + os.constants.signals[earlySignal] : 3)
}
/** @type {number | null} */
let childCode = null
/** @type {NodeJS.Signals | null} */
let childSignal = null
let childExitObserved = false
let childNeverStarted = false
/** @type {ReturnType<typeof setTimeout> | null} */
let observationTimer = null
/** @type {import('node:child_process').ChildProcess} */
let child
await /** @type {Promise<void>} */ (new Promise((resolve) => {
  const settleUnknown = () => {
    console.error('[test-output-isolation] UNVERIFIED：direct child 沒有 exit 證據；後快照只是暫態觀察')
    resolve()
  }
  try {
    // Linux detached:true 執行 setsid；非 Linux 沿用 direct-child 行為。
    child = spawn(cmd[0], cmd.slice(1), { cwd: ROOT, detached: process.platform === 'linux', stdio: 'inherit', env: { ...process.env, TEST_OUTPUT_ISOLATION_RUN: runMarker } })
    childPgid = child.pid ?? null
    if (process.platform === 'linux' && childPgid !== null) {
      try { leaderStart = processStart(String(childPgid)) } catch (error) {
        const code = (/** @type {NodeJS.ErrnoException} */ (error)).code
        // 瞬間退出時，稍後以仍活的群組成員標記核對；其他錯誤保留未驗。
        if (code !== 'ENOENT' && code !== 'ESRCH') groupSignalFailed = true
      }
      startWatchdog(runMarker, existing)
    }
  } catch (error) {
    childNeverStarted = true
    console.error(`[test-output-isolation] spawn 失敗：${(/** @type {Error} */ (error)).message}`)
    resolve()
    return
  }
  controller = createSignalForwardingController({
    kill: (signal) => {
      try {
        if (process.platform !== 'linux') return child.kill(signal)
        const members = inspectChildGroup(runMarker, existing)
        if (!members.length) return true // 已觀察無活成員，不向可重用號碼送訊號。
        return process.kill(-/** @type {number} */ (childPgid), signal)
      } catch (error) {
        const code = (/** @type {NodeJS.ErrnoException} */ (error)).code
        if (code === 'ESRCH') return false // 交給觀察，不能以 kill 回傳值判死。
        groupSignalFailed = true
        console.error(`[test-output-isolation] UNVERIFIED：group kill ${signal} 失敗（${code ?? 'UNKNOWN'}），不猜目標`)
        return false
      }
    },
    // handler 註冊至 spawn 都是同步工作（成功快照的 await 只經 microtask）；
    // signal handler 最早在 child/controller 建立後才執行，無 pre-spawn budget 要扣。
    graceMs: FORCED_TERMINATION_GRACE_MS,
    onEscalate: (ok) => {
      console.error(`[test-output-isolation] SIGKILL 嘗試：${ok ? '已送出或群組已空，仍須死亡證據' : '失敗，存活狀態未知'}`)
      if (!childExitObserved) observationTimer = setTimeout(settleUnknown, EXIT_OBSERVATION_MS)
    },
  })
  child.once('exit', (code, signal) => {
    childCode = code
    childSignal = signal
    childExitObserved = true
    // direct child exit 不等於群組死亡；保留 controller 與原 escalation deadline。
    clearTimeout(/** @type {ReturnType<typeof setTimeout> | undefined} */ (observationTimer))
    resolve()
  })
  child.once('error', (error) => {
    console.error(`[test-output-isolation] child error：${(/** @type {Error} */ (error)).message}`)
    if (child.pid === undefined) {
      childNeverStarted = true
      ;(/** @type {ReturnType<typeof createSignalForwardingController>} */ (controller)).markTargetDead()
      resolve()
    } else if (observationTimer === null && (/** @type {ReturnType<typeof createSignalForwardingController>} */ (controller)).forwardedSignal === null) {
      // PID 已存在的 error 不代表 child 已死；不得走成功路徑。
      observationTimer = setTimeout(settleUnknown, EXIT_OBSERVATION_MS)
    }
  })
}))
const descendants = childExitObserved ? await waitForDescendants(runMarker, existing) : { verified: false, mode: 'unknown' }
const computeSuiteStatus = () => {
  const signal = controller?.forwardedSignal ?? earlySignal ?? childSignal
  return signal ? 128 + os.constants.signals[signal] : (childCode ?? 1)
}
{
  const after = (await snapshotOrAbort('後')).entries
  const added = [...after.keys()].filter((p) => !before.has(p))
  const removed = [...before.keys()].filter((p) => !after.has(p))
  const changed = [...after.keys()].filter((p) => before.has(p) && before.get(p) !== after.get(p))
  const fileEvents = [...added, ...removed, ...changed].filter((p) => !p.endsWith('/'))
  const explainedDirs = new Set()
  for (const f of fileEvents) {
    let d = path.posix.dirname(f)
    while (d && d !== '.' && d !== '/') {
      explainedDirs.add(d + '/')
      d = path.posix.dirname(d)
    }
  }
  const keep = (/** @type {string[]} */ list) =>
    list.filter((p) => !p.endsWith('/') || !explainedDirs.has(p))
  const addedK = keep(added)
  const removedK = keep(removed)
  const changedK = keep(changed)

  const violations = []
  const hits = Object.create(null)
  const today = new Date().toISOString().slice(0, 10)
  /** @type {Array<[string, string[]]>} */
  const buckets = [
    ['added', addedK],
    ['removed', removedK],
    ['modified', changedK],
  ]
  for (const [cat, list] of buckets) {
    for (const raw of list) {
      const p = raw.endsWith('/') ? raw.slice(0, -1) : raw
      const e = policyMatch(cat, p)
      if (!e) {
        violations.push(`${cat} 了 policy 沒有列的檔案／目錄項目：${raw}`)
        continue
      }
      const k = policyKey(e)
      hits[k] = (hits[k] ?? 0) + 1
      if (e.expiry && e.expiry < today) {
        violations.push(`policy 條目已過期（${e.expiry}，追蹤單 ${e.issue}）：${raw}`)
      }
    }
  }
  for (const e of policy) {
    const k = policyKey(e)
    const n = hits[k] ?? 0
    if (n > e.max)
      violations.push(`policy 條目 ${k} 允許 ${e.max} 筆，實際 ${n} 筆 —— cardinality 也是不變式`)
    if (n === 0)
      violations.push(`policy 條目 ${k} 這一輪零命中 —— 過期的條目會讓人以為還有東西沒修`)
  }

  const show = (/** @type {string} */ label, /** @type {string[]} */ list) => {
    if (!list.length) return
    console.log(`[test-output-isolation] ${label} ${list.length}：`)
    for (const p of list.slice(0, 20)) console.log(`  ${p}`)
    if (list.length > 20) console.log(`  …另外 ${list.length - 20} 個`)
  }
  show('新增', addedK)
  show('刪除', removedK)
  show('改寫（含 same-byte rewrite 與目錄 mtime／ctime）', changedK)

  if (!childExitObserved) {
    console.error(
      `[test-output-isolation] UNVERIFIED：${childNeverStarted ? 'child 未啟動' : 'child 存活狀態未知'}，不宣稱隔離成功`
    )
  } else if (!descendants.verified) {
    console.error('[test-output-isolation] UNVERIFIED：標記／群組殘留未驗證乾淨，不宣稱隔離成功')
  } else if (!violations.length) {
    console.log(
      `[test-output-isolation] OK：policy 範圍內、direct child 結束後${descendants.mode === 'linux' ? '及標記殘留觀察後' : '（DEGRADED：只等 direct child）'}的一次快照沒有偵測到未宣告變動\n` +
        '  非宣稱：`.tmp/` 與 `node_modules/` 不在範圍（#1089）；#1093 標記追蹤邊界見開頭；\n' +
        '  #1092 比對既存實體子目錄的 mtimeNs／ctimeNs；不含 repo root、symlink target；時間別名或還原、既有檔原地淨零改寫仍可能漏偵測；\n' +
        '  policy 檔起始是空的，targeted 執行與 zero-hit 規則未來若同時使用可能誤報（#1094）；\n' +
        '  本 gate 是前後快照，不是 syscall 追蹤，證明「這次快照沒變」，不證明「過程中沒碰過」。'
    )
  }
  if (violations.length) {
    console.error(`[test-output-isolation] FAIL：${violations.length} 項違規`)
    for (const v of violations.slice(0, 30)) console.error(`  - ${v}`)
    if (violations.length > 30) console.error(`  …另外 ${violations.length - 30} 項`)
    console.error(
      '  ignored 檔案與目錄時間的變動不一定出現在 `git status`。\n' +
        '  修法是讓被測程序**碰不到 repo**（用既有的窄義 env seam 指到 tmpdir），不是跑完再清，\n' +
        '  也不是把它加進 policy —— policy 是給「已知、有單、有期限、有上限」的例外用的。'
    )
  }
  await drainPendingSignals()
  const suiteStatus = computeSuiteStatus()
  if (!childExitObserved) await finish(childNeverStarted ? suiteStatus : 3)
  if (!descendants.verified) await finish(suiteStatus || 3)
  if ((/** @type {ReturnType<typeof createSignalForwardingController> | null} */ (controller))?.forwardedSignal) {
    await finish(suiteStatus)
  } else {
    await finish(suiteStatus !== 0 ? suiteStatus : violations.length === 0 ? 0 : 1)
  }
}
