// @vitest-environment node
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  closeSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  renameSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  utimesSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const roots = []
const processes = []
// fixture 程序自帶壽命上限：teardown 沒機會跑（worker 被殺）也會自己結束；大於 #1093 witness 最長 test timeout 15000ms。
const FIXTURE_LIFETIME_MS = 20000
const lifetime = (ms = FIXTURE_LIFETIME_MS) => `setTimeout(()=>process.exit(0),${ms}).unref();`
const TEARDOWN_MS = 5000
// PID、signal receipt 與 release 控制資料共用發布邊界；existsSync 為真才代表內容完整。
// 特別是 exit code：尚未寫入的空檔會被 Number('') 轉成 0。
const witnessIO = { writeFileSync, renameSync }
function writeWitness(file, contents, io) {
  const next = `${file}.next`
  io.writeFileSync(next, contents)
  io.renameSync(next, file)
}
const publishWitness = (file, contents) =>
  `(${writeWitness.toString()})(${JSON.stringify(file)},${contents},fs);`
const pidHolder = (file, lifetimeMs) =>
  `${lifetime(lifetimeMs)}const fs=require('node:fs');${publishWitness(file, 'String(process.pid)')}setInterval(()=>{},1000)`
// Python fixtures 也由 trackPids 讀取，半截 PID 仍可能通過 pid > 0。
const publishPythonPid = (file, pid = 'os.getpid()') => `with open(${file} + '.next', 'w') as out:
    out.write(str(${pid}))
os.replace(${file} + '.next', ${file})`
const gatePath = path.resolve('scripts/check-test-output-isolation.mjs')
const mutations = {
  directoryCoverage: [
    'const dirs = snapshotDirectories()',
    `const dirs = gitLines(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
      .filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)).filter((p) => !outOfScope(p))`,
  ],
  directoryCtime: [
    "map.set(p + '/', `d ${st.mode} ${st.mtimeNs} ${st.ctimeNs}`)",
    "map.set(p + '/', `d ${st.mode} ${st.mtimeNs}`)",
  ],
  descendantWait: ['await waitForDescendants(runMarker, existing)', "{ verified: true, mode: 'linux' }"],
  markerInjection: ['TEST_OUTPUT_ISOLATION_RUN: runMarker', 'TEST_OUTPUT_ISOLATION_DISABLED: runMarker'],
  printOnlyUnknown: [
    'if (!childExitObserved) {\n    console.error(',
    'if (!childExitObserved && childNeverStarted) {\n    console.error(',
  ],
  alternation: ['base = new RegExp(`^(?:${inner})$`)', 'base = new RegExp(pattern)'],
  safeInt: [' || !Number.isSafeInteger(Number(max))', ''],
  anchor: ["if (!(pattern.startsWith('^') && pattern.endsWith('$'))) {", 'if (false) {'],
  issue: ["if (!/^#\\d+$/.test(issue ?? '')) {", 'if (false) {'],
  missingPolicy: [
    "text = readFileSync(POLICY_PATH, 'utf8')",
    "text = (() => { try { return readFileSync(POLICY_PATH, 'utf8') } catch { return '' } })()",
  ],
  childSignal: [
    'controller?.forwardedSignal ?? earlySignal ?? childSignal',
    'controller?.forwardedSignal ?? earlySignal',
  ],
  signalWindow: [
    'await drainPendingSignals()',
    'await new Promise((resolve) => setImmediate(resolve))',
  ],
  snapshotCatch: ['return await snapshotFailure(error, phase)', 'throw error'],
  failureExitZero: [
    'return await finish(signal ? 128 + os.constants.signals[signal] : 2)',
    'return await finish(signal ? 128 + os.constants.signals[signal] : 0)',
  ],
  beforeNoCatch: ["(await snapshotOrAbort('前')).entries", 'snapshot().entries'],
  forward: ['controller?.forwardSignal(signal)', 'void signal'],
  budget: ['const FORCED_TERMINATION_GRACE_MS = 5000', 'const FORCED_TERMINATION_GRACE_MS = 2000'],
  pollution: ["const after = (await snapshotOrAbort('後')).entries", 'const after = before'],
  failClosed: ['if (!childExitObserved)', 'if (false)'],
  // 精確還原本票的兩種錯誤；只改 disposable copy，不改 worktree。
  groupForward: ['process.kill(-/** @type {number} */ (childPgid), signal)', 'child.kill(signal)'],
  childExitClears: [
    'childExitObserved = true',
    'childExitObserved = true; controller.markTargetDead(); controller.clearEscalation()',
  ],
  oldDeadline: [
    'const deadline = firstSignalAt === null ? startedAt + DESCENDANT_WAIT_MS :\n      firstSignalAt + FORCED_TERMINATION_GRACE_MS + EXIT_OBSERVATION_MS',
    'const deadline = Math.min(startedAt + DESCENDANT_WAIT_MS, firstSignalAt === null ? Infinity : firstSignalAt + FORCED_TERMINATION_GRACE_MS + EXIT_OBSERVATION_MS)',
  ],
  nonLinuxCancelVerified: [
    "return { verified: firstSignalAt === null, mode: 'direct-child-only' }",
    "return { verified: true, mode: 'direct-child-only' }",
  ],
  noGroupSignalFailed: [
    "if (groupSignalFailed) failures.push({ code: 'GROUP_SIGNAL_FAILED', pid: null })",
    'void 0',
  ],
  noGroupObservation: ['const group = inspectChildGroup(runMarker, existing)', 'const group = []'],
  noWatchdog: ['startWatchdog(runMarker, existing)', 'void 0'],
  watchdogNoEscalation: ["const signal = termSent ? 'SIGKILL' : 'SIGTERM'", "const signal = 'SIGTERM'"],
  watchdogNoDisarm: ["watchdog.stdin?.end('done\\n')", 'watchdog.stdin?.end()'],
  watchdogNoIdentity: ['const members = inspectChildGroup(marker, existing)', "const members = ['unchecked']"],
  watchdogNoMemberRecheck: ['processStart(m.pid) !== m.start', 'false'],
  watchdogNoLeaderReuse: [
    'stat.fields[19] !== leaderStart',
    'false',
  ],
  watchdogInheritOutput: ["stdio: ['pipe', 'ignore', 'ignore'], env", "stdio: ['pipe', 'inherit', 'inherit'], env"],
  watchdogNoEof: ["for await (const chunk of process.stdin) input += chunk", "for await (const chunk of process.stdin) { input += chunk; break }"],
  noEnospc: [" && error.code !== 'ENOSPC'", ''],
}

// 每個 witness 在 disposable repo 外面；mutant 只改被測 copy，永不改 worktree。
function fixture(policy = '# empty\n', mutation = process.env.A1_MUTATION) {
  const outer = mkdtempSync(path.join(os.tmpdir(), 'a1-witness-'))
  roots.push(outer)
  const root = path.join(outer, 'repo')
  mkdirSync(path.join(root, 'config'), { recursive: true })
  mkdirSync(path.join(root, 'scripts/lib'), { recursive: true })
  mkdirSync(path.join(root, 'data'))
  writeFileSync(
    path.join(root, '.gitignore'),
    'data/*.tmp\ndata/*.evil\ncache/\nlogs/\n.tmp/\nnode_modules/\n'
  )
  writeFileSync(path.join(root, 'data/tracked.txt'), 'tracked\n')
  writeFileSync(path.join(root, 'config/test-output-isolation-policy.tsv'), policy)
  let gate = readFileSync(gatePath, 'utf8')
  if (mutation) {
    const [from, to] = mutations[mutation]
    if (!gate.includes(from)) throw new Error(`mutation anchor missing: ${mutation}`)
    gate = gate.replaceAll(from, to)
  }
  writeFileSync(path.join(root, 'scripts/check-test-output-isolation.mjs'), gate)
  copyFileSync(
    'scripts/lib/signal-forwarding-controller.mjs',
    path.join(root, 'scripts/lib/signal-forwarding-controller.mjs')
  )
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  return { root, outer, gate: path.join(root, 'scripts/check-test-output-isolation.mjs') }
}
function run(f, code, args = []) {
  return spawnSync(process.execPath, [f.gate, '--', process.execPath, '-e', code, ...args], {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 12000,
  })
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Bridge Landlock 不開 /dev/ptmx、/dev/pts；只允許此明確執行環境跳過。
function requirePty(context) {
  const probe = spawnSync('python3', ['-c', 'import os, pty; a,b=pty.openpty(); os.close(a); os.close(b)'], { encoding: 'utf8' })
  if (probe.status === 0) return
  const reason = `PTY probe failed: ${probe.stderr || probe.error?.message || `exit ${probe.status}`}`
  if (process.env.BRIDGE_EXEC_ID !== undefined) context.skip(`BRIDGE_EXEC_ID sandbox denies PTY devices; ${reason}`)
  throw new Error(reason)
}
async function until(predicate, timeout = 10000) {
  const startedAt = performance.now()
  const deadline = startedAt + timeout
  while (!predicate()) {
    const now = performance.now()
    if (now > deadline)
      throw new Error(
        `external witness timed out after ${Math.round(now - startedAt)}ms (budget ${timeout}ms)`
      )
    await sleep(20)
  }
}
// PID + Linux starttime/state 從被測程序外讀；zombie 不當成活著。
function identity(pid) {
  try {
    process.kill(pid, 0)
    if (process.platform !== 'linux') return 'alive'
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return fields[0] === 'Z' ? null : fields[19]
  } catch {
    return null
  }
}
// 讀到 pid 檔就登記清理；until 逾時時，已起來的 holder 也殺得到（#1093 N4）。
function trackPids(files) {
  const pids = new Map()
  return () => {
    for (const file of files) {
      if (pids.has(file) || !existsSync(file)) continue
      const pid = Number(readFileSync(file, 'utf8'))
      if (pid > 0) {
        pids.set(file, pid)
        processes.push(pid)
      }
    }
    return pids.size === files.length ? files.map((file) => pids.get(file)) : null
  }
}
// 從被測程序外讀 thread group 狀態；zombie leader + 活 thread 是 State Z、Threads >= 2。
function groupState(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    return `${/^State:\s+(\S)/m.exec(status)?.[1]}/${/^Threads:\s+(\d+)/m.exec(status)?.[1]}`
  } catch {
    return null
  }
}
const isZombieLeader = (state) => /^Z\/(?:[2-9]|\d{2,})$/.test(state ?? '')
// 整組還有 thread 就算活：Z leader 帶活 thread 仍會寫檔、也仍吃 SIGKILL；identity() 會把它當死。
function live(pid) {
  if (process.platform !== 'linux') return identity(pid) !== null
  const state = groupState(pid)
  return state !== null && !/^[ZX]\/[01]$/.test(state)
}
// teardown 不靠 PID 檔登記：argv 帶本 fixture 路徑的程序都是它生的。Z leader 的 cmdline 是空的，改讀同組 thread。
function fixtureProcesses(outer) {
  if (process.platform !== 'linux') return []
  const mark = `${outer}/`
  const argvHas = (file) => {
    try {
      return readFileSync(file, 'utf8').includes(mark)
    } catch {
      return false
    }
  }
  return readdirSync('/proc')
    .filter((name) => {
      if (!/^\d+$/.test(name) || Number(name) === process.pid) return false
      try {
        const argv = readFileSync(`/proc/${name}/cmdline`, 'utf8')
        if (argv) return argv.includes(mark)
        return readdirSync(`/proc/${name}/task`).some((tid) => argvHas(`/proc/${name}/task/${tid}/cmdline`))
      } catch {
        return false
      }
    })
    .map(Number)
    .filter(live)
}
// python 主執行緒 pthread_exit → leader 變 zombie，另一條 thread 等 release 後才寫檔／結束。
// 自帶壽命上限：teardown 沒跑到時，zombie leader 的活 thread 也會自己結束。
const zombieLeaderPy = (pidFile, release, write, lifetimeMs = FIXTURE_LIFETIME_MS) => `import ctypes, os, threading, time
${publishPythonPid(JSON.stringify(pidFile))}
def late():
    try:
        end = time.time() + ${lifetimeMs / 1000}
        while not os.path.exists(${JSON.stringify(release)}) and time.time() < end:
            time.sleep(0.02)
        if ${write ? 'True' : 'False'}:
            os.makedirs('logs', exist_ok=True)
            open('logs/late.txt', 'w').write('late')
    finally:
        os._exit(0)
threading.Thread(target=late).start()
ctypes.CDLL(None).pthread_exit(None)
`
async function start(f, mode, preload) {
  const childFile = path.join(f.outer, 'child.cjs')
  const ready = path.join(f.outer, 'ready.json')
  const received = path.join(f.outer, 'signals.jsonl')
  writeFileSync(
    childFile,
    `const fs=require('node:fs');let receivedSignals='';
    for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>{
      receivedSignals+=JSON.stringify({signal,at:Date.now()})+'\\n';
      ${publishWitness(received, 'receivedSignals')}
      if(!['clean','clean-exit'].includes(${JSON.stringify(mode)})) fs.writeFileSync('data/signal.tmp','pollution');
      if(['exit','clean-exit'].includes(${JSON.stringify(mode)})) process.exit(0);
    });
    ${publishWitness(ready, 'JSON.stringify({pid:process.pid})')}
    setInterval(()=>{},1000);`
  )
  const args = preload ? ['--import', preload] : []
  const wrapper = spawn(process.execPath, [...args, f.gate, '--', process.execPath, childFile], {
    cwd: f.root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  processes.push(wrapper.pid)
  let stdout = '',
    stderr = ''
  wrapper.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  wrapper.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const done = new Promise((resolve) =>
    wrapper.once('exit', (code, signal) => resolve({ code, signal }))
  )
  await until(() => existsSync(ready))
  const pid = JSON.parse(readFileSync(ready)).pid
  processes.push(pid)
  return { wrapper, pid, ready, received, done, stdout: () => stdout, stderr: () => stderr }
}
async function snapshotSignalWitness(signal, group = false, phase = '後') {
  const f = fixture()
  for (let i = 0; i < 30000; i++) writeFileSync(path.join(f.root, `data/f${i}.tmp`), String(i))
  const marker = path.join(f.outer, 'exited')
  const wrapper = spawn(
    process.execPath,
    [
      f.gate,
      '--',
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1')`,
    ],
    {
      cwd: f.root,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  processes.push(wrapper.pid)
  let stdout = '',
    stderr = ''
  wrapper.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  wrapper.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const done = new Promise((resolve) =>
    wrapper.once('close', (code, signal) => resolve({ code, signal }))
  )
  if (phase === '後') {
    await until(() => existsSync(marker), 12000)
    await sleep(50)
  }
  if (group && process.platform === 'linux') {
    // Observe a real snapshot git child; do not fake execFileSync failures.
    await until(
      () => {
        if (phase === '前' && existsSync(marker)) return false
        const children = readFileSync(`/proc/${wrapper.pid}/task/${wrapper.pid}/children`, 'utf8')
          .trim()
          .split(/\s+/)
        return children.some((pid) => {
          try {
            return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('hash-object')
          } catch {
            return false
          }
        })
      },
      phase === '前' ? 12000 : 4000
    )
  }
  expect(identity(wrapper.pid)).not.toBeNull()
  if (phase === '前') expect(existsSync(marker)).toBe(false)
  process.kill(group ? -wrapper.pid : wrapper.pid, signal)
  const result = await done
  return { ...result, stdout, stderr, childStarted: existsSync(marker) }
}
// 先殺已登記的；握手前就失敗、沒登記的程序照 fixture 路徑找回，確認全死才刪目錄（#1093 FIX2）。
// signal／budgetMs 只給「殺不掉」witness 用；hook 不可直接傳 teardown（Vitest 會塞 context，含 signal 欄位）。
async function teardown({ signal = 'SIGKILL', budgetMs = TEARDOWN_MS } = {}) {
  const kill = (pid) => {
    try {
      process.kill(pid, signal)
    } catch {
      /* already exited */
    }
  }
  for (const pid of processes.splice(0)) if (live(pid)) kill(pid)
  const leaked = []
  for (const root of roots.splice(0)) {
    const deadline = performance.now() + budgetMs
    let owned = fixtureProcesses(root)
    while (owned.length && performance.now() < deadline) {
      owned.forEach(kill)
      await sleep(20)
      owned = fixtureProcesses(root)
    }
    // 殺不掉就保留目錄供診斷並讓 hook 失敗，不先刪 fixture 假裝收乾淨。
    if (owned.length) leaked.push(`${root}: ${owned.join(',')}`)
    else rmSync(root, { recursive: true, force: true })
  }
  if (leaked.length) throw new Error(`fixture processes outlived ${signal} for ${budgetMs}ms: ${leaked.join('; ')}`)
}
afterEach(() => teardown())

// production 現在使用 process.kill(-pgid)；兩種介面一起封鎖，保留原本 kill(false) 負控。
const killFalsePreload = `import {ChildProcess} from 'node:child_process';
  ChildProcess.prototype.kill=()=>false;process.kill=()=>false;`

describe('#1087 A1 external witnesses', () => {
  it('F1 signal during the after-snapshot preserves TERM identity', async () => {
    const result = await snapshotSignalWitness('SIGTERM')
    expect(result.code, result.stderr).toBe(143)
    expect(result.stderr).toContain('first signal SIGTERM')
  }, 30000)
  it('F2 group INT interrupts snapshot git and reports UNVERIFIED with 130', async () => {
    const result = await snapshotSignalWitness('SIGINT', true)
    expect(result.code, result.stderr).toBe(130)
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    expect(result.stderr).not.toContain('Error: spawnSync')
  }, 30000)
  it('F4 A snapshot failure without a signal exits 2 and cannot print OK', () => {
    const f = fixture()
    const result = run(f, "require('node:fs').rmSync('.git', { recursive: true })")
    expect(existsSync(path.join(f.root, '.git'))).toBe(false)
    expect(result.status, result.stderr).toBe(2)
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
  })
  it.skipIf(process.platform !== 'linux')(
    'F4 B group INT during the before-snapshot exits 130 without starting the child',
    async () => {
      const result = await snapshotSignalWitness('SIGINT', true, '前')
      expect(result.code, result.stderr).toBe(130)
      expect(result.stderr).toContain('UNVERIFIED')
      expect(result.childStarted).toBe(false)
      expect(result.stdout).not.toContain('OK：')
      expect(result.stderr).not.toContain('Error: spawnSync')
    },
    30000
  )
  it('transparent argv and child status; clean snapshot does not make a failed suite pass', () => {
    const f = fixture()
    const result = run(f, "if(process.argv[1]!=='hello world')process.exit(99);process.exit(7)", [
      'hello world',
    ])
    expect(result.status, result.stderr).toBe(7)
    expect(result.stdout).toContain('direct child 結束後')
  })
  it('mutation pollution: after-snapshot reports ignored output on failed child', () => {
    const f = fixture()
    const result = run(f, "require('node:fs').writeFileSync('data/new.tmp','new');process.exit(9)")
    expect(readFileSync(path.join(f.root, 'data/new.tmp'), 'utf8')).toBe('new')
    expect(result.status).toBe(9)
    expect(result.stdout).toContain('data/new.tmp')
    expect(result.stderr).toContain('FAIL：1 項違規')
  })
  it('pollution changes successful child status to failure', () => {
    const result = run(fixture(), "require('node:fs').writeFileSync('data/new.tmp','new')")
    expect(result.status).toBe(1)
  })
  it('same-byte rewrite uses mtime; dangling symlink uses link identity', () => {
    const f = fixture()
    writeFileSync(path.join(f.root, 'data/same.tmp'), 'same')
    const result = run(
      f,
      "const f=require('node:fs');f.writeFileSync('data/same.tmp','same');f.utimesSync('data/same.tmp',1,1)"
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('data/same.tmp')
    symlinkSync('absent', path.join(f.root, 'data/link.tmp'))
    const link = run(
      f,
      "const f=require('node:fs');f.unlinkSync('data/link.tmp');f.symlinkSync('other-absent','data/link.tmp')"
    )
    expect(link.status).toBe(1)
    expect(link.stdout).toContain('data/link.tmp')
  })
  it.each(['data', 'data/nested', 'data/empty', 'cache/nested', 'data/.tmp', 'data/node_modules'])(
    '#1092 first transient ignored child is detected without a prior ignored entry (%s)',
    (dir) => {
      const f = fixture()
      mkdirSync(path.join(f.root, dir), { recursive: true })
      if (dir === 'data/nested') {
        writeFileSync(path.join(f.root, dir, 'tracked.txt'), 'tracked\n')
        execFileSync('git', ['add', `${dir}/tracked.txt`], { cwd: f.root })
      }
      writeFileSync(path.join(f.root, '.gitignore'), '\ndata/**/*.tmp\n', { flag: 'a' })
      execFileSync('git', ['add', '.gitignore'], { cwd: f.root })
      const file = `${dir}/first.tmp`
      const before = lstatSync(path.join(f.root, dir), { bigint: true })
      const result = run(f, `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(file)},'x');fs.unlinkSync(${JSON.stringify(file)})`)
      const after = lstatSync(path.join(f.root, dir), { bigint: true })
      expect(existsSync(path.join(f.root, file))).toBe(false)
      expect(after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs).toBe(true)
      expect(result.status).toBe(1)
      expect(result.stdout).toContain(`${dir}/`)
      expect(result.stderr).toContain('FAIL')
    }
  )
  it('#1092 ctime detects a transient write even when the directory mtime is restored exactly', () => {
    const f = fixture()
    const receipt = path.join(f.outer, 'directory-times.json')
    utimesSync(path.join(f.root, 'data'), 1, 1)
    // Whole-second fixture mtime makes utimes round-trip exact, independent of double precision.
    const result = run(f, `const fs=require('node:fs');
      const b=fs.lstatSync('data',{bigint:true});
      fs.writeFileSync('data/x.tmp','x');fs.unlinkSync('data/x.tmp');fs.utimesSync('data',1,1);
      const a=fs.lstatSync('data',{bigint:true});
      fs.writeFileSync(${JSON.stringify(receipt)},JSON.stringify({beforeMtime:String(b.mtimeNs),afterMtime:String(a.mtimeNs),beforeCtime:String(b.ctimeNs),afterCtime:String(a.ctimeNs)}))`)
    const times = JSON.parse(readFileSync(receipt, 'utf8'))
    expect(times.afterMtime).toBe(times.beforeMtime)
    expect(times.afterCtime).not.toBe(times.beforeCtime)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('data/')
  })
  it('#1092 directory probes do not follow symlinks into an external target', () => {
    const f = fixture()
    const target = path.join(f.outer, 'outside')
    mkdirSync(target)
    symlinkSync(target, path.join(f.root, 'data/linked'), 'dir')
    // An attempted target traversal would fail EACCES, not silently count as a clean snapshot.
    chmodSync(target, 0o000)
    let result
    try {
      result = run(f, 'void 0')
    } finally {
      chmodSync(target, 0o700)
    }
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('symlink target')
  })
  it('whole ignored directory net-zero mtime remains in the existing snapshot scope', () => {
    const f = fixture()
    mkdirSync(path.join(f.root, 'cache'))
    writeFileSync(path.join(f.root, 'cache/keep'), 'keep')
    const result = run(
      f,
      "const f=require('node:fs');f.writeFileSync('cache/transient','x');f.unlinkSync('cache/transient');f.utimesSync('cache',1,1)"
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('cache/')
  })
  it.each(['.tmp', 'node_modules'])('#1092 root out-of-scope directory creation stays allowed (%s)', (dir) => {
    const f = fixture()
    const result = run(f, `const fs=require('node:fs');fs.mkdirSync(${JSON.stringify(dir)});fs.writeFileSync(${JSON.stringify(dir + '/ok')},'x')`)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK：')
  })
  it('out-of-scope writes and unchanged ignored items retain the narrow boundary', () => {
    const f = fixture()
    writeFileSync(path.join(f.root, 'data/old.tmp'), 'old')
    const result = run(
      f,
      "const f=require('node:fs');f.mkdirSync('.tmp',{recursive:true});f.writeFileSync('.tmp/ok','x')"
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('#1092')
    expect(result.stdout).toContain('#1093')
  })
  it.each([
    'modified\tpath:data/a.tmp\t#1087\t2099-12-31\tInfinity\n',
    'wat\tpath:x\t#1087\t2099-12-31\t1\n',
    'added\tpath:x\t#1087\t2026-02-30\t1\n',
    'added\tpath:x\t#1087\t2099-12-31\t1\textra\n',
  ])('policy malformed aborts before child (%s)', (policy) => {
    const f = fixture(policy)
    const result = run(f, "require('node:fs').writeFileSync('ran','yes')")
    expect(result.status).toBe(2)
    expect(existsSync(path.join(f.root, 'ran'))).toBe(false)
    expect(result.stderr).toContain('ABORT')
  })
  it('policy requires hits, expiry, cardinality and rejects duplicate keys', () => {
    const row = 'added\tdir:data|base:^allowed[0-9]\\.tmp$\t#1087\t2099-12-31\t1\n'
    expect(run(fixture(row), '').status).toBe(1)
    expect(
      run(fixture(row), "require('node:fs').writeFileSync('data/allowed1.tmp','x')").status
    ).toBe(0)
    const over = run(
      fixture(row),
      "const f=require('node:fs');for(const n of [1,2])f.writeFileSync('data/allowed'+n+'.tmp','x')"
    )
    expect(over.status).toBe(1)
    expect(over.stderr).toContain('cardinality')
    expect(
      run(
        fixture(row.replace('2099-12-31', '2000-01-01')),
        "require('node:fs').writeFileSync('data/allowed1.tmp','x')"
      ).status
    ).toBe(1)
    expect(run(fixture(row + row), '').status).toBe(2)
  })
  it('spawn error cannot print snapshot success', () => {
    const f = fixture()
    const result = spawnSync(
      process.execPath,
      [f.gate, '--', path.join(f.outer, 'missing-executable')],
      { cwd: f.root, encoding: 'utf8' }
    )
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('OK：')
    expect(result.stderr).toContain('未啟動')
  })
  it('mutation forward: TERM reaches real child, child exit(0) preserves cancellation and after pollution', async () => {
    const f = fixture()
    const w = await start(f, 'exit')
    const startIdentity = identity(w.pid)
    w.wrapper.kill('SIGTERM')
    await until(() => existsSync(w.received), 2500).catch(() => {})
    expect(existsSync(w.received)).toBe(true)
    expect(JSON.parse(readFileSync(w.received, 'utf8').trim()).signal).toBe('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(143)
    expect(startIdentity).not.toBeNull()
    expect(identity(w.pid)).toBeNull()
    expect(w.stdout()).toContain('data/signal.tmp')
    expect(w.stderr()).toContain('FAIL：')
  }, 15000)
  it('mutation budget: ignored signals retain first identity and one 5000ms deadline', async () => {
    const w = await start(fixture(), 'ignore')
    const startIdentity = identity(w.pid)
    const sentAt = performance.now()
    w.wrapper.kill('SIGTERM')
    await until(() => existsSync(w.received))
    await sleep(750)
    w.wrapper.kill('SIGINT')
    await sleep(2750)
    expect(identity(w.pid)).toBe(startIdentity)
    const result = await w.done
    const elapsed = performance.now() - sentAt
    expect(result.code).toBe(143)
    expect(identity(w.pid)).toBeNull()
    expect(elapsed).toBeGreaterThanOrEqual(4800)
    expect(elapsed).toBeLessThan(6800)
    expect(w.stderr()).toContain('SIGKILL 嘗試')
  }, 15000)
  it('C1 unknown liveness with a clean snapshot cannot print OK', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'kill-false.mjs')
    writeFileSync(preload, killFalsePreload)
    const w = await start(f, 'clean', preload)
    const startIdentity = identity(w.pid)
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(3)
    expect(startIdentity).not.toBeNull()
    expect(identity(w.pid)).toBe(startIdentity)
    expect(w.stdout()).not.toContain('OK：')
    expect(w.stderr()).not.toContain('FAIL：')
    expect(w.stderr()).toContain('UNVERIFIED')
  }, 15000)
  it('mutation failClosed: kill(false) leaves real child alive, reports provisional pollution and no OK', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'kill-false.mjs')
    writeFileSync(preload, killFalsePreload)
    const w = await start(f, 'ignore', preload)
    const startIdentity = identity(w.pid)
    writeFileSync(path.join(f.root, 'data/unknown.tmp'), 'external mutation while child alive')
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(3)
    expect(identity(w.pid)).toBe(startIdentity)
    expect(startIdentity).not.toBeNull()
    expect(w.stdout()).not.toContain('OK：')
    expect(w.stdout()).toContain('data/unknown.tmp')
    expect(w.stderr()).toContain('UNVERIFIED')
    expect(w.stderr()).toContain('暫態')
  }, 15000)
  it('C2 alternation inside an anchored base regex cannot widen the exemption', () => {
    const row = 'added\tdir:data|base:^allowed\\.tmp|never$\t#1087\t2099-12-31\t1\n'
    const r = run(fixture(row), "require('node:fs').writeFileSync('data/allowed.tmp.evil','x')")
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('data/allowed.tmp.evil')
  })
  it('C3 overflowing max is rejected before the child runs', () => {
    const f = fixture(`added\tpath:data/a.tmp\t#1087\t2099-12-31\t${'9'.repeat(400)}\n`)
    const r = run(f, "require('node:fs').writeFileSync('ran','yes')")
    expect(r.status).toBe(2)
    expect(existsSync(path.join(f.root, 'ran'))).toBe(false)
  })
  it('C4 unanchored base regex is rejected before the child runs', () => {
    const f = fixture('added\tdir:data|base:allowed\\.tmp\t#1087\t2099-12-31\t1\n')
    const r = run(f, "require('node:fs').writeFileSync('ran','yes')")
    expect(r.status).toBe(2)
    expect(existsSync(path.join(f.root, 'ran'))).toBe(false)
  })
  it.each(['', 'TBD'])('C5 issue field must be #<number> (%s)', (issue) => {
    const f = fixture(`added\tpath:data/a.tmp\t${issue}\t2099-12-31\t1\n`)
    const r = run(f, "require('node:fs').writeFileSync('ran','yes')")
    expect(r.status).toBe(2)
    expect(existsSync(path.join(f.root, 'ran'))).toBe(false)
  })
  it('C7 missing policy file aborts before the child runs', () => {
    const f = fixture()
    rmSync(path.join(f.root, 'config/test-output-isolation-policy.tsv'))
    const r = run(f, "require('node:fs').writeFileSync('ran','yes')")
    expect(r.status).toBe(2)
    expect(existsSync(path.join(f.root, 'ran'))).toBe(false)
  })
  it('C6 child killed by its own signal keeps 128+N status', () => {
    const r = run(fixture(), "process.kill(process.pid,'SIGKILL')")
    expect(r.status).toBe(137)
  })
})

describe.skipIf(process.platform !== 'linux')('#1093 detached descendant external witnesses', () => {
  async function descendant(f, { emptyEnv = false, hold = false, childExit = 0, preload = null, releaseParent = false } = {}) {
    const ready = path.join(f.outer, 'grandchild.json')
    const release = path.join(f.outer, 'release')
    const parentRelease = path.join(f.outer, 'parent-release')
    const code = `${lifetime()}const fs=require('node:fs');
      ${publishWitness(ready, 'JSON.stringify({pid:process.pid,marker:process.env.TEST_OUTPUT_ISOLATION_RUN??null})')}
      const write=()=>{fs.mkdirSync('logs',{recursive:true});${publishWitness('logs/late.txt', "'late'")}process.exit(0)};
      ${hold ? `setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))write()},25)` : 'setTimeout(write,500)'};`
    const parent = `${lifetime()}const fs=require('node:fs');const cp=require('node:child_process');
      cp.spawn(process.execPath,['-e',${JSON.stringify(code)}],{detached:true,stdio:'ignore'${emptyEnv ? ',env:{}' : ''}}).unref();
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(ready)})${releaseParent ? `&&fs.existsSync(${JSON.stringify(parentRelease)})` : ''}){clearInterval(timer);process.exit(${childExit})}},5);`
    const wrapper = spawn(process.execPath, [...(preload ? ['--import', preload] : []), f.gate, '--', process.execPath, '-e', parent], {
      cwd: f.root,
      env: { ...process.env, TEST_OUTPUT_ISOLATION_RUN: 'outer-run-must-be-overwritten' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    processes.push(wrapper.pid)
    let stdout = '', stderr = ''
    wrapper.stdout.on('data', (chunk) => { stdout += chunk })
    wrapper.stderr.on('data', (chunk) => { stderr += chunk })
    const done = new Promise((resolve) => wrapper.once('close', (code) => resolve({ code, stdout, stderr })))
    await until(() => existsSync(ready))
    const info = JSON.parse(readFileSync(ready, 'utf8'))
    processes.push(info.pid)
    return { wrapper, info, done, release, parentRelease }
  }
  it('waits past direct child exit for detached unref grandchild to really write logs/late.txt', async () => {
    const f = fixture()
    const w = await descendant(f)
    expect(identity(w.info.pid)).not.toBeNull()
    const result = await w.done
    expect(existsSync(path.join(f.root, 'logs/late.txt'))).toBe(true)
    expect(readFileSync(path.join(f.root, 'logs/late.txt'), 'utf8')).toBe('late')
    expect(identity(w.info.pid)).toBeNull()
    expect(result.code, result.stderr).toBe(1)
    expect(result.stdout).toContain('logs/late.txt')
    expect(result.stderr).toContain('FAIL：')
    expect(result.stdout).not.toContain('OK：')
  })
  it('injects a fresh marker instead of inheriting an outer run and ignores concurrent other runs', async () => {
    const a = await descendant(fixture(), { hold: true })
    const b = await descendant(fixture())
    expect(a.info.marker).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
    expect(b.info.marker).not.toBe(a.info.marker)
    const result = await b.done
    expect(result.code).toBe(1)
    expect(identity(a.info.pid)).not.toBeNull()
    writeFileSync(a.release, 'release')
    expect((await a.done).code).toBe(1)
  })
  it('a first empty enumeration is followed by another sweep before taking the after snapshot', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'first-empty.mjs')
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const original=fs.readdirSync;let calls=0;fs.readdirSync=(p,...args)=>{if(p==='/proc'&&++calls===2)return [];return original(p,...args)};syncBuiltinESMExports();`)
    const w = await descendant(f, { preload })
    const result = await w.done
    expect(existsSync(path.join(f.root, 'logs/late.txt'))).toBe(true)
    expect(readFileSync(path.join(f.root, 'logs/late.txt'), 'utf8')).toBe('late')
    expect(result.code, result.stderr).toBe(1)
  })
  it('empty-env grandchild remains alive after gate exit; output says this case is not covered', async () => {
    const f = fixture()
    const w = await descendant(f, { emptyEnv: true, hold: true })
    const result = await w.done
    expect(w.info.marker).toBeNull()
    expect(result.code, result.stderr).toBe(0)
    expect(identity(w.info.pid)).not.toBeNull()
    expect(existsSync(path.join(f.root, 'logs/late.txt'))).toBe(false)
    expect(result.stdout + result.stderr).toContain('不涵蓋清空／移除 env 標記')
    writeFileSync(w.release, 'release')
    await until(() => existsSync(path.join(f.root, 'logs/late.txt')))
    expect(existsSync(path.join(f.root, 'logs/late.txt'))).toBe(true)
    expect(readFileSync(path.join(f.root, 'logs/late.txt'), 'utf8')).toBe('late')
  })
  it.each([0, 7])('budget timeout is UNVERIFIED with residual PID, preserves child failure (%s)', async (childExit) => {
    const w = await descendant(fixture(), { hold: true, childExit, releaseParent: true })
    const waitedAt = performance.now()
    writeFileSync(w.parentRelease, 'exit')
    const result = await w.done
    expect(performance.now() - waitedAt).toBeGreaterThanOrEqual(4500)
    expect(result.code, result.stderr).toBe(childExit || 3)
    expect(identity(w.info.pid)).not.toBeNull()
    expect(result.stdout).not.toContain('OK：')
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stderr).toContain(`pid=${w.info.pid}`)
    expect(result.stderr).toContain(`pid=${w.info.pid} exe=${JSON.stringify(path.basename(realpathSync(process.execPath)))} comm=`)
    expect(result.stderr).not.toContain('outer-run-must-be-overwritten')
    expect(result.stderr).not.toContain('setInterval')
  }, 15000)
  it('TERM during descendant wait keeps 143 and still reports late pollution', async () => {
    const f = fixture()
    const w = await descendant(f, { hold: true })
    await sleep(100)
    w.wrapper.kill('SIGTERM')
    await sleep(50)
    writeFileSync(w.release, 'release')
    const result = await w.done
    expect(result.code, result.stderr).toBe(143)
    expect(result.stdout).toContain('logs/late.txt')
    expect(result.stderr).toContain('first signal SIGTERM')
  })
  function launch(f, code, preload = null) {
    const args = [...(preload ? ['--import', preload] : []), f.gate, '--', process.execPath, '-e', code]
    const wrapper = spawn(process.execPath, args, {
      cwd: f.root,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    processes.push(wrapper.pid)
    const out = { stdout: '', stderr: '', exited: false }
    wrapper.stdout.on('data', (chunk) => { out.stdout += chunk })
    wrapper.stderr.on('data', (chunk) => { out.stderr += chunk })
    const done = new Promise((resolve) =>
      wrapper.once('close', (code) => {
        out.exited = true
        resolve({ ...out, code })
      })
    )
    return { wrapper, out, done }
  }
  async function pidsOf(files, timeout) {
    const track = trackPids(files)
    let pids = null
    await until(() => (pids = track()), timeout)
    return pids
  }
  // handshake=false：登記路徑等的是不存在的檔（模擬握手缺失、走同一條逾時），PID 由觀察者自己讀、不登記。
  async function handshakeOf(file, handshake) {
    if (handshake) return (await pidsOf([file]))[0]
    await expect(pidsOf([`${file}.missing`], 300)).rejects.toThrow('external witness timed out')
    await until(() => existsSync(file) && Number(readFileSync(file, 'utf8')) > 0)
    return Number(readFileSync(file, 'utf8'))
  }
  async function zombieLeaderRun({ marked, write = marked, patch = null, handshake = true, lifetimeMs }) {
    const f = fixture()
    const pidFile = path.join(f.outer, 'zleader-pid')
    const release = path.join(f.outer, 'zleader-release')
    const parentRelease = path.join(f.outer, 'parent-release')
    const preload = patch && path.join(f.outer, 'proc-patch.mjs')
    if (patch) writeFileSync(preload, patch)
    const py = JSON.stringify(zombieLeaderPy(pidFile, release, write, lifetimeMs))
    const w = launch(f, `${lifetime(lifetimeMs)}const fs=require('node:fs');
      require('node:child_process').spawn('python3',['-c',${py}],{detached:true,stdio:'ignore'${marked ? '' : ',env:{PATH:process.env.PATH}'}}).unref();
      const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(parentRelease)})){clearInterval(t);process.exit(0)}},5);`, preload)
    const pid = await handshakeOf(pidFile, handshake)
    await until(() => isZombieLeader(groupState(pid)))
    return { f, w, pid, release, parentRelease }
  }
  // R2 與 FIX2 共用：忽略 TERM 的 child＋帶標記的 detached holder。
  async function holderRun({ handshake = true, lifetimeMs } = {}) {
    const f = fixture()
    const holderFile = path.join(f.outer, 'holder-pid')
    const holder = pidHolder(holderFile, lifetimeMs)
    const w = launch(f, `${lifetime(lifetimeMs)}process.on('SIGTERM',()=>{});require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(holder)}],{detached:true,stdio:'ignore'}).unref();setInterval(()=>{},1000)`)
    return { f, w, pid: await handshakeOf(holderFile, handshake) }
  }
  // 觀察者另一條路判死活：同 PID＋starttime 下還有非 Z/X 的 task；不共用 teardown 的 live()／groupState()。
  const statOf = (proc) => {
    const stat = readFileSync(`/proc/${proc}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  }
  const childrenOf = (pid) => readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number)
  const record = (pids) => pids.map((pid) => ({ pid, start: statOf(pid)[19] }))
  function survivors(records) {
    return records.filter(({ pid, start }) => {
      try {
        if (statOf(pid)[19] !== start) return false
        return readdirSync(`/proc/${pid}/task`).some((tid) => {
          try {
            return !/^[ZX]$/.test(statOf(`${pid}/task/${tid}`)[0])
          } catch {
            return false
          }
        })
      } catch {
        return false
      }
    })
  }
  const shapes = {
    holder: (options) => holderRun(options),
    'zombie leader': (options) => zombieLeaderRun({ marked: true, write: false, ...options }),
  }
  // Codex FIX1 F1：登記握手逾時後，wrapper 之外的 child／holder／parent-release 等待者與 Z leader 的活 thread 都沒登記。
  it.each(Object.keys(shapes))('FIX2 handshake timeout (%s): teardown kills every unregistered fixture process before removing the fixture', async (shape) => {
    const r = await shapes[shape]({ handshake: false })
    const children = childrenOf(r.w.wrapper.pid)
    expect(children).toHaveLength(2) // suite + 獨立看門程序；teardown 也必須收掉兩者。
    const records = record([r.w.wrapper.pid, ...children, r.pid])
    // 正對照：wrapper、suite、watchdog、holder 都真的活著（zombie leader 是 Z 帶活 thread），否則下面的「全死」沒有鑑別力。
    expect(survivors(records)).toEqual(records)
    await teardown()
    expect(survivors(records)).toEqual([])
    expect(fixtureProcesses(r.f.outer)).toEqual([])
    expect(existsSync(r.f.outer)).toBe(false)
  }, 15000)
  it.each(Object.keys(shapes))('FIX2 %s fixture ends by its own lifetime cap with no teardown and no PID registration', async (shape) => {
    const r = await shapes[shape]({ handshake: false, lifetimeMs: 3000 })
    const records = record([r.w.wrapper.pid, ...childrenOf(r.w.wrapper.pid), r.pid])
    expect(survivors(records)).toEqual(records)
    // 沒有任何訊號或 teardown：child 到期自己退出，wrapper 再等帶標記的後代到期。
    await r.w.done
    await until(() => survivors(records).length === 0, 3000).catch(() => {})
    expect(survivors(records)).toEqual([])
  }, 15000)
  it('FIX2 teardown that cannot confirm death fails loudly and keeps the fixture for diagnosis', async () => {
    const r = await holderRun({ handshake: false })
    const records = record([r.w.wrapper.pid, ...childrenOf(r.w.wrapper.pid), r.pid])
    try {
      // signal 0 只探測不殺：模擬 SIGKILL 收不掉（D state／別的 UID）。
      await expect(teardown({ signal: 0, budgetMs: 300 })).rejects.toThrow(`${r.f.outer}: `)
      expect(existsSync(r.f.outer)).toBe(true)
      expect(survivors(records)).toEqual(records)
    } finally {
      // 上面那次 teardown 已清空待清單；放回去，斷言失敗時 afterEach 也照路徑收得到。
      roots.push(r.f.outer)
    }
    await teardown()
    expect(survivors(records)).toEqual([])
    expect(existsSync(r.f.outer)).toBe(false)
  }, 15000)
  it('R1 zombie leader with a live marked thread is waited for, not treated as dead', async () => {
    const z = await zombieLeaderRun({ marked: true })
    try {
      writeFileSync(z.parentRelease, 'exit')
      await Promise.race([z.w.done, sleep(1000)])
      // 修前：leader 的 State Z 被當成死亡，wrapper 在 thread 寫檔前就印 OK 結束。
      expect(z.w.out.exited, z.w.out.stdout + z.w.out.stderr).toBe(false)
      expect(isZombieLeader(groupState(z.pid))).toBe(true)
      writeFileSync(z.release, 'release')
      const result = await z.w.done
      expect(result.code, result.stderr).toBe(1)
      expect(readFileSync(path.join(z.f.root, 'logs/late.txt'), 'utf8')).toBe('late')
      expect(result.stdout).toContain('logs/late.txt')
      expect(result.stdout).not.toContain('OK：')
    } finally {
      writeFileSync(z.release, 'release')
    }
  }, 15000)
  it('R1 zombie leader whose live thread lacks the marker is not a false red', async () => {
    const z = await zombieLeaderRun({ marked: false })
    try {
      writeFileSync(z.parentRelease, 'exit')
      const result = await z.w.done
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('OK：')
      expect(isZombieLeader(groupState(z.pid))).toBe(true)
    } finally {
      writeFileSync(z.release, 'release')
    }
  }, 15000)
  it('R1 zombie leader without a readable live thread fails closed as unknown identity', async () => {
    // 外部 preload 只把非 leader task 的 State 改寫成 Z，模擬「找不到活 thread」的競態窗口。
    const z = await zombieLeaderRun({ marked: true, write: false, patch: `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const original=fs.readFileSync;fs.readFileSync=(p,...args)=>{const out=original(p,...args);const m=typeof p==='string'&&/^\\/proc\\/(\\d+)\\/task\\/(\\d+)\\/status$/.exec(p);return m&&m[1]!==m[2]?String(out).replace(/^State:.*$/m,'State:\\tZ (zombie)'):out};syncBuiltinESMExports();` })
    try {
      writeFileSync(z.parentRelease, 'exit')
      const result = await z.w.done
      expect(result.code, result.stderr).toBe(3)
      expect(result.stderr).toContain(`ZOMBIE_LEADER，pid=${z.pid}`)
      expect(result.stderr).toContain(`pid=${z.pid} exe=`)
      expect(result.stdout).not.toContain('OK：')
      expect(isZombieLeader(groupState(z.pid))).toBe(true)
    } finally {
      writeFileSync(z.release, 'release')
    }
  }, 15000)
  it('R2 cancellation keeps one deadline: TERM-ignoring child plus marked holder ends near grace + observation', async () => {
    const { w, pid } = await holderRun()
    const sentAt = performance.now()
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    const elapsed = performance.now() - sentAt
    expect(result.code, result.stderr).toBe(143)
    // 5000ms grace 後 SIGKILL，再到 first signal + 6000ms 截止；訊號不設期限的 mutant 約 10000ms。
    expect(elapsed).toBeGreaterThanOrEqual(5500)
    expect(elapsed).toBeLessThan(7500)
    expect(identity(pid)).not.toBeNull()
    expect(result.stderr).toContain('first signal SIGTERM')
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stderr).toContain(`pid=${pid} exe=`)
    expect(result.stdout).not.toContain('OK：')
  }, 15000)
  it('R3 unrelated new nondumpable process is named by comm/ppid without exe or arguments', async () => {
    const f = fixture()
    const ready = path.join(f.outer, 'child-ready')
    const parentRelease = path.join(f.outer, 'parent-release')
    const pidFile = path.join(f.outer, 'nodump-pid')
    const release = path.join(f.outer, 'nodump-release')
    const w = launch(f, `${lifetime()}const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'1');
      const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(parentRelease)})){clearInterval(t);process.exit(0)}},5);`)
    await until(() => existsSync(ready))
    // 不是 wrapper 後代、沒有本輪標記；開跑前掃描之後才出現，environ／exe 讀不到。
    const py = spawn('python3', ['-c', `import ctypes, os, sys, time
libc = ctypes.CDLL(None)
assert libc.prctl(4, 0, 0, 0, 0) == 0
assert libc.prctl(15, b'iso) nodump', 0, 0, 0) == 0
${publishPythonPid('sys.argv[1]')}
end = time.time() + ${FIXTURE_LIFETIME_MS / 1000}
while not os.path.exists(sys.argv[2]) and time.time() < end:
    time.sleep(0.02)
`, pidFile, release, 'arg-secret-must-not-print'], { stdio: 'ignore' })
    processes.push(py.pid)
    try {
      await pidsOf([pidFile])
      writeFileSync(parentRelease, 'exit')
      const result = await w.done
      expect(result.code, result.stderr).toBe(3)
      expect(result.stderr).toContain(
        `pid=${py.pid} exe="(unreadable)" comm="iso) nodump" ppid=${process.pid} [arguments hidden]`
      )
      expect(result.stderr).not.toContain('arg-secret-must-not-print')
      expect(result.stdout).not.toContain('OK：')
    } finally {
      writeFileSync(release, 'release')
    }
  }, 15000)
})

describe('#1093 observation availability', () => {
  function preloadRun(f, patch, childCode = '') {
    const preload = path.join(f.outer, 'proc-patch.mjs')
    writeFileSync(preload, patch)
    return spawnSync(process.execPath, ['--import', preload, f.gate, '--', process.execPath, '-e', childCode], {
      cwd: f.root, encoding: 'utf8', timeout: 12000,
    })
  }
  it.skipIf(process.platform !== 'linux').each(['ENOENT', 'EACCES'])('Linux /proc list failure (%s) cannot silently succeed', (code) => {
    const r = preloadRun(fixture(), `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const original=fs.readdirSync;fs.readdirSync=(p,...args)=>{if(p==='/proc')throw Object.assign(new Error('fixture'),{code:${JSON.stringify(code)}});return original(p,...args)};syncBuiltinESMExports();`)
    expect(r.status, r.stderr).toBe(3)
    expect(r.stderr).toContain('UNVERIFIED')
    expect(r.stderr).toContain(code)
    expect(r.stdout).not.toContain('OK：')
  })
  it.skipIf(process.platform !== 'linux')('unreadable current-UID identity fails closed without dumping env or cmdline args', () => {
    const f = fixture()
    const pidFile = path.join(f.outer, 'unreadable-pid')
    const child = `${lifetime()}const fs=require('node:fs');
      require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(pidHolder(pidFile))}],{detached:true,stdio:'ignore'}).unref();
      const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(pidFile)})){clearInterval(t);process.exit(0)}},5)`
    const r = preloadRun(f, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const original=fs.readFileSync;fs.readFileSync=(p,...args)=>{if(typeof p==='string'&&/^\\/proc\\/\\d+\\/environ$/.test(p))throw Object.assign(new Error('secret-must-not-print'),{code:'EACCES'});return original(p,...args)};syncBuiltinESMExports();`, child)
    processes.push(Number(readFileSync(pidFile, 'utf8')))
    expect(r.status, r.stderr).toBe(3)
    expect(r.stderr).toContain('UNVERIFIED')
    expect(r.stderr).not.toContain('secret-must-not-print')
    expect(r.stdout).not.toContain('OK：')
  })
  it.skipIf(process.platform !== 'linux')('pre-run identity read error other than ENOENT aborts before the child starts', () => {
    const f = fixture()
    const started = path.join(f.outer, 'child-started')
    const r = preloadRun(f, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const original=fs.readFileSync;let thrown=false;fs.readFileSync=(p,...args)=>{if(!thrown&&p==='/proc/'+process.ppid+'/stat'){thrown=true;throw Object.assign(new Error('fixture'),{code:'EACCES'})}return original(p,...args)};syncBuiltinESMExports();`,
      `require('node:fs').writeFileSync(${JSON.stringify(started)},'1')`)
    expect(r.status, r.stderr).toBe(3)
    expect(r.stderr).toContain('開跑前身分掃描未完成（EACCES），child 未啟動')
    expect(existsSync(started)).toBe(false)
    expect(r.stdout).not.toContain('OK：')
  })
  it('non-Linux explicitly degrades to direct-child snapshots', () => {
    const r = preloadRun(fixture(), "Object.defineProperty(process,'platform',{value:'darwin'})")
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('DEGRADED')
    expect(r.stderr).toContain('無 /proc')
    expect(r.stdout).toContain('DEGRADED：只等 direct child')
  })
  it.skipIf(process.platform !== 'linux')('R4 non-Linux cancellation must stay UNVERIFIED and inherit the outer group', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'darwin.mjs')
    const options = path.join(f.outer, 'spawn-options.json')
    writeFileSync(preload, `import cp from 'node:child_process';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      Object.defineProperty(process,'platform',{value:'darwin'});const spawn=cp.spawn;
      cp.spawn=(cmd,args,opts)=>{fs.writeFileSync(${JSON.stringify(options)},JSON.stringify(opts));return spawn(cmd,args,opts)};syncBuiltinESMExports();`)
    const w = await start(f, 'clean-exit', preload)
    const stat = (pid) => {
      const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return text.slice(text.lastIndexOf(')') + 2).split(' ')
    }
    expect(JSON.parse(readFileSync(options, 'utf8')).detached).toBe(false)
    expect(stat(w.pid)[2]).toBe(stat(w.wrapper.pid)[2])
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code, w.stderr()).toBe(143)
    expect(w.stderr()).toContain('UNVERIFIED：非 Linux，無群組死亡證據')
    expect(w.stdout()).not.toContain('OK：')
    expect(live(w.pid)).toBe(false)
  }, 15000)
})

it.skipIf(process.platform !== 'linux')('#1093 reports a confirmed marked survivor even if another new identity is unreadable', async () => {
  const f = fixture()
  const badPid = path.join(f.outer, 'bad-pid')
  const markedPid = path.join(f.outer, 'marked-pid')
  const preload = path.join(f.outer, 'partial-error.mjs')
  writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
    const original=fs.readFileSync;fs.readFileSync=(p,...args)=>{
      if(fs.existsSync(${JSON.stringify(badPid)})&&p==='/proc/'+original(${JSON.stringify(badPid)},'utf8')+'/environ')throw Object.assign(new Error('private-args-must-not-print'),{code:'EACCES'});
      return original(p,...args)};syncBuiltinESMExports();`)
  const parent = `${lifetime()}const fs=require('node:fs');const cp=require('node:child_process');
    cp.spawn(process.execPath,['-e',${JSON.stringify(pidHolder(badPid))}],{detached:true,stdio:'ignore',env:{}}).unref();
    cp.spawn(process.execPath,['-e',${JSON.stringify(pidHolder(markedPid))}],{detached:true,stdio:'ignore'}).unref();
    const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(badPid)})&&fs.existsSync(${JSON.stringify(markedPid)})){clearInterval(t);process.exit(0)}},5);`
  const wrapper = spawn(process.execPath, ['--import', preload, f.gate, '--', process.execPath, '-e', parent], {
    cwd: f.root, stdio: ['ignore', 'pipe', 'pipe'],
  })
  processes.push(wrapper.pid)
  let stdout = '', stderr = ''
  wrapper.stdout.on('data', (chunk) => { stdout += chunk })
  wrapper.stderr.on('data', (chunk) => { stderr += chunk })
  const done = new Promise((resolve) => wrapper.once('close', (code) => resolve(code)))
  const track = trackPids([badPid, markedPid])
  let pids = null
  await until(() => (pids = track()), 8000)
  const [bad, marked] = pids
  expect(await done, stderr).toBe(3)
  expect(identity(marked)).not.toBeNull()
  expect(stderr).toContain(`pid=${marked} exe=`)
  expect(stderr).toContain(`pid=${bad} exe=`)
  expect(stderr).toContain('UNVERIFIED')
  expect(stderr).not.toContain('private-args-must-not-print')
  expect(stdout).not.toContain('OK：')
}, 15000)

// 本票新增：PGID／訊號收件／生死均由 wrapper 外的 verifier 讀 OS 與獨立握手檔。
// 成功不能只靠 wrapper exit 143、SIGKILL log 或 marker 掃描。
describe.skipIf(process.platform !== 'linux')('#1093 dedicated group forwarding external witnesses', () => {
  function pgidOf(pid) {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = text.slice(text.lastIndexOf(')') + 2).split(' ')
    return { pgid: Number(fields[2]), sid: Number(fields[3]) }
  }
  const received = (file) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  async function groupRun(f, { ignore = false, escapedMarked = false, clearSameEnv = false, preload = null, detached = false, fullOutput = false, inheritSameOutput = false } = {}) {
    const files = Object.fromEntries(['same', 'escaped', 'unrelated', 'parent'].map((name) => [name, path.join(f.outer, `${name}.json`)]))
    const signals = Object.fromEntries(['same', 'escaped', 'unrelated'].map((name) => [name, path.join(f.outer, `${name}-signals.json`)]))
    const parentRelease = path.join(f.outer, 'exit-parent')
    const holder = (name, ignoreSignal) => `${lifetime()}const fs=require('node:fs');const got=[];
      for(const s of ['SIGTERM','SIGINT','SIGHUP','SIGQUIT'])process.on(s,()=>{got.push(s);${publishWitness(signals[name], 'JSON.stringify(got)')}${ignoreSignal ? '' : 'process.exit(0)'}});
      ${publishWitness(files[name], 'JSON.stringify({pid:process.pid})')}setInterval(()=>{},1000);`
    // 無關程序不是 wrapper 後代，繼承 verifier PGID；它必須連 TERM 都沒收到。
    const otherFile = path.join(f.outer, 'unrelated.cjs')
    writeFileSync(otherFile, holder('unrelated', true))
    const other = spawn(process.execPath, [otherFile], { env: {}, stdio: 'ignore' })
    processes.push(other.pid)
    await until(() => existsSync(files.unrelated))
    const sameFile = path.join(f.outer, 'same.cjs')
    const escapedFile = path.join(f.outer, 'escaped.cjs')
    const parentFile = path.join(f.outer, 'parent.cjs')
    writeFileSync(sameFile, holder('same', ignore))
    writeFileSync(escapedFile, holder('escaped', true))
    writeFileSync(parentFile, `${lifetime()}const fs=require('node:fs');const cp=require('node:child_process');
      for(const s of ['SIGTERM','SIGINT','SIGHUP','SIGQUIT'])process.on(s,()=>process.exit(0));
      cp.spawn(process.execPath,[${JSON.stringify(sameFile)}],{stdio:${JSON.stringify(inheritSameOutput ? 'inherit' : 'ignore')}${clearSameEnv ? ',env:{}' : ''}}).unref();
      cp.spawn(process.execPath,[${JSON.stringify(escapedFile)}],{detached:true,stdio:'ignore'${escapedMarked ? '' : ',env:{}'}}).unref();
      const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(files.same)})&&fs.existsSync(${JSON.stringify(files.escaped)})){
        ${publishWitness(files.parent, 'JSON.stringify({pid:process.pid})')}clearInterval(t);
        setInterval(()=>{if(fs.existsSync(${JSON.stringify(parentRelease)}))process.exit(Number(fs.readFileSync(${JSON.stringify(parentRelease)},'utf8')))},10);
      }},10);`)
    const full = fullOutput ? openSync('/dev/full', 'w') : null
    const wrapper = spawn(process.execPath, [...(preload ? ['--import', preload] : []), f.gate, '--', process.execPath, parentFile], {
      cwd: f.root, detached, stdio: ['ignore', full ?? 'pipe', 'pipe'],
    })
    if (full !== null) closeSync(full)
    processes.push(wrapper.pid)
    let stdout = '', stderr = ''
    wrapper.stdout?.on('data', (chunk) => { stdout += chunk })
    wrapper.stderr.on('data', (chunk) => { stderr += chunk })
    const done = new Promise((resolve) => wrapper.once('close', (code) => resolve({ code, stdout, stderr })))
    await until(() => existsSync(files.parent))
    const pids = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, JSON.parse(readFileSync(file, 'utf8')).pid]))
    processes.push(...Object.values(pids))
    const starts = Object.fromEntries(Object.entries(pids).map(([key, pid]) => [key, identity(pid)]))
    for (const start of Object.values(starts)) expect(start).not.toBeNull()
    const group = pgidOf(pids.parent)
    expect(group).toEqual({ pgid: pids.parent, sid: pids.parent })
    expect(pgidOf(pids.same)).toEqual(group)
    expect(group.pgid).not.toBe(pgidOf(wrapper.pid).pgid)
    expect(group.pgid).not.toBe(pgidOf(process.pid).pgid)
    expect(pgidOf(pids.escaped).pgid).not.toBe(group.pgid)
    expect(pgidOf(pids.unrelated).pgid).not.toBe(group.pgid)
    const releaseParent = (code = 0, io = witnessIO) => writeWitness(parentRelease, String(code), io)
    return { f, wrapper, done, pids, starts, signals, parentRelease, releaseParent, output: () => ({ stdout, stderr }) }
  }
  function assertNoCollateral(w) {
    for (const name of ['escaped', 'unrelated']) {
      expect(identity(w.pids[name]), `${name} must still be the original live process`).toBe(w.starts[name])
      expect(received(w.signals[name]), `${name} must not receive forwarded signals`).toEqual([])
    }
  }
  function assertGroupStopped(w, signal) {
    expect(received(w.signals.same), 'same-group grandchild must actually receive cancellation').toContain(signal)
    expect(live(w.pids.same), 'same-group grandchild must be dead before external cleanup').toBe(false)
    expect(live(w.pids.parent), 'direct child must be dead').toBe(false)
    assertNoCollateral(w)
  }
  it.each([['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129], ['SIGQUIT', 131]])('only wrapper receives external %s; same-group grandchild receives it and status stays %s', async (signal, code) => {
    const w = await groupRun(fixture())
    w.wrapper.kill(signal)
    const result = await w.done
    expect(result.code, result.stderr).toBe(code)
    assertGroupStopped(w, signal)
  }, 15000)
  it('leader exits on TERM but ignoring grandchild is really killed at original 5000ms deadline, not after a reset by INT', async () => {
    const w = await groupRun(fixture(), { ignore: true })
    const at = performance.now()
    w.wrapper.kill('SIGTERM')
    await until(() => !live(w.pids.parent))
    expect(identity(w.pids.same)).toBe(w.starts.same)
    // 第二訊號若重設五秒期限，會延到約 7500ms，必須超出下方上界。
    await sleep(2500)
    w.wrapper.kill('SIGINT')
    await until(() => received(w.signals.same).includes('SIGINT'))
    await sleep(750)
    expect(identity(w.pids.same), 'alive before grace, so the final death assertion has teeth').toBe(w.starts.same)
    const result = await w.done
    expect(result.code, result.stderr).toBe(143)
    expect(performance.now() - at).toBeGreaterThanOrEqual(4800)
    expect(performance.now() - at).toBeLessThan(6800)
    assertGroupStopped(w, 'SIGTERM')
  }, 15000)
  it('R4 late TERM after uncancelled leader exit gives the survivor the full 5000ms grace', async () => {
    const w = await groupRun(fixture(), { ignore: true })
    w.releaseParent()
    await until(() => !live(w.pids.parent))
    await sleep(2000)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    const at = performance.now()
    w.wrapper.kill('SIGTERM')
    await until(() => received(w.signals.same).includes('SIGTERM'))
    const result = await w.done
    // oldDeadline 會在 TERM 後約 3 秒結束，留下原孫程序；兩條 oracle 都要有牙齒。
    expect(live(w.pids.same), 'late TERM must kill the original grandchild before external cleanup').toBe(false)
    expect(performance.now() - at).toBeGreaterThanOrEqual(4800)
    expect(result.code, result.stderr).toBe(143)
    assertGroupStopped(w, 'SIGTERM')
  }, 15000)
  it('R4 EPERM from group forwarding remains UNVERIFIED after the group becomes empty', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'eperm.mjs')
    const failed = path.join(f.outer, 'kill-failed')
    writeFileSync(preload, `import fs from 'node:fs';const kill=process.kill;
      process.kill=(pid,signal)=>{if(pid<0&&signal==='SIGTERM'){
        fs.writeFileSync(${JSON.stringify(failed)},'EPERM');throw Object.assign(new Error('fixture'),{code:'EPERM'})}
        return kill(pid,signal)};`)
    const w = await groupRun(f, { preload })
    w.wrapper.kill('SIGTERM')
    await until(() => existsSync(failed))
    expect(identity(w.pids.same)).toBe(w.starts.same)
    // 只有 verifier 清空群組；送訊號失敗不能被後來的空掃洗成成功。
    process.kill(w.pids.same, 'SIGKILL')
    w.releaseParent()
    const result = await w.done
    expect(result.code, result.stderr).toBe(143)
    expect(live(w.pids.same)).toBe(false)
    expect(live(w.pids.parent)).toBe(false)
    expect(result.stderr).toContain('GROUP_SIGNAL_FAILED')
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    assertNoCollateral(w)
  }, 15000)
  it('R4 green suite with a same-group env-cleared survivor must exit 3', async () => {
    const w = await groupRun(fixture(), { ignore: true, clearSameEnv: true })
    w.releaseParent()
    const result = await w.done
    expect(result.code, result.stderr).toBe(3)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(result.stderr).toContain('GROUP_IDENTITY')
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    expect(result.stdout).toContain('同組清空 env')
    assertNoCollateral(w)
  }, 15000)
  // 看門 pid、starttime、session、env、fd 都從 wrapper 外核對，不能靠它自報。
  async function watchdogOf(w) {
    let pid
    await until(() => {
      const children = readFileSync(`/proc/${w.wrapper.pid}/task/${w.wrapper.pid}/children`, 'utf8').trim().split(/\s+/)
      pid = children.map(Number).find((p) => {
        try { return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('--watch-child-group') } catch { return false }
      })
      return pid
    })
    processes.push(pid)
    const start = identity(pid)
    expect(start).not.toBeNull()
    expect(pgidOf(pid)).toEqual({ pgid: pid, sid: pid })
    expect(readFileSync(`/proc/${pid}/environ`).includes('TEST_OUTPUT_ISOLATION_RUN=')).toBe(false)
    for (const fd of [1, 2]) expect(realpathSync(`/proc/${pid}/fd/${fd}`)).toBe('/dev/null')
    return { pid, start }
  }
  it.each([false, true])('R7 wrapper SIGKILL (whole group: %s) closes inherited pipes within 6s and kills ignoring tree', async (wholeGroup) => {
    const w = await groupRun(fixture(), { ignore: true, detached: true, inheritSameOutput: true })
    const dog = await watchdogOf(w)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    const exited = new Promise((resolve) => w.wrapper.once('exit', (code, signal) => resolve({ code, signal })))
    const at = performance.now()
    process.kill(wholeGroup ? -w.wrapper.pid : w.wrapper.pid, 'SIGKILL')
    const result = await exited
    expect(result.code).toBeNull()
    expect(result.signal).toBe('SIGKILL')
    await until(() => received(w.signals.same).includes('SIGTERM'))
    await sleep(3000)
    expect(identity(w.pids.same), 'TERM must not instantly KILL an ignoring grandchild').toBe(w.starts.same)
    await w.done // close confirms output pipes are closed; process death needs an external check.
    await until(() => !live(w.pids.same) && !live(w.pids.parent), 1000)
    expect(performance.now() - at).toBeGreaterThanOrEqual(4800)
    expect(performance.now() - at).toBeLessThan(6000)
    assertGroupStopped(w, 'SIGTERM')
    await until(() => !live(dog.pid))
    expect(identity(dog.pid)).not.toBe(dog.start)
    expect(w.output().stdout).toContain('pipe EOF')
    expect(w.output().stdout).toContain('Ctrl-Z')
  }, 15000)
  it('R7 EOF sends TERM promptly to a cooperative group and leaves no watchdog', async () => {
    const w = await groupRun(fixture(), { detached: true })
    const dog = await watchdogOf(w)
    const at = performance.now()
    process.kill(-w.wrapper.pid, 'SIGKILL')
    await w.done
    await until(() => !live(w.pids.same) && !live(w.pids.parent), 1000)
    expect(performance.now() - at).toBeLessThan(2000)
    assertGroupStopped(w, 'SIGTERM')
    await until(() => !live(dog.pid), 4000)
  }, 15000)
  it.each([0, 7])('R7 normal exit %s disarms before EOF, preserves survivors and reaps the watchdog', async (code) => {
    const w = await groupRun(fixture(), { ignore: true })
    const dog = await watchdogOf(w)
    w.releaseParent(code)
    const result = await w.done
    expect(result.code, result.stderr).toBe(code || 3)
    // 超過 EOF 到 TERM 的排程窗口；已結束也必須保持原 starttime 和零收訊號。
    await sleep(150)
    expect(live(dog.pid), 'normal wrapper exit must already have reaped watchdog').toBe(false)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(received(w.signals.same)).toEqual([])
    assertNoCollateral(w)
  }, 15000)
  it('R7 completed disarm message survives wrapper SIGKILL before watchdog reads EOF', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'disarm-race.mjs')
    const release = path.join(f.outer, 'dog-release')
    const ended = path.join(f.outer, 'disarm-sent')
    writeFileSync(preload, `import cp from 'node:child_process';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      if(process.argv.includes('--watch-child-group')){
        while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(r=>setTimeout(r,10));
      }else{const spawn=cp.spawn;cp.spawn=(cmd,args,opts)=>{
        const dog=args.includes('--watch-child-group');
        const c=spawn(cmd,dog?['--import',${JSON.stringify(preload)},...args]:args,opts);
        if(dog){const end=c.stdin.end.bind(c.stdin);c.stdin.end=(...a)=>{
          c.stdin.write(a[0],()=>{fs.writeFileSync(${JSON.stringify(ended)},'done');end()});return c.stdin}}return c};syncBuiltinESMExports()}`)
    const w = await groupRun(f, { ignore: true, preload })
    const dog = await watchdogOf(w)
    w.releaseParent()
    await until(() => existsSync(ended), 8000)
    expect(identity(dog.pid)).toBe(dog.start)
    w.wrapper.kill('SIGKILL')
    await w.done
    writeFileSync(release, 'read buffered done then EOF')
    await until(() => !live(dog.pid))
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(received(w.signals.same)).toEqual([])
    assertNoCollateral(w)
  }, 15000)
  it.each(['leader', 'member'])('R7 watchdog refuses a reused %s identity before signalling a live original group', async (target) => {
    const f = fixture()
    const preload = path.join(f.outer, 'watchdog-reuse.mjs')
    const changed = path.join(f.outer, 'changed-starttime')
    const parent = path.join(f.outer, 'parent.json')
    const same = path.join(f.outer, 'same.json')
    // 只在看門程序注入 /proc 回傳；真程序生死與收訊號由 verifier 獨立讀取。
    writeFileSync(preload, `import cp from 'node:child_process';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      if(process.argv.includes('--watch-child-group')){
        const read=fs.readFileSync;let reads=0;fs.readFileSync=(p,...args)=>{const out=read(p,...args);
          const file=${JSON.stringify(target === 'leader' ? parent : same)};
          if(fs.existsSync(file)&&p==='/proc/'+JSON.parse(read(file,'utf8')).pid+'/stat'){
            if(${JSON.stringify(target)}==='member'&&++reads%2===1)return out;
            const text=String(out), end=text.lastIndexOf(')'), fields=text.slice(end+2).trim().split(' ');
            fields[19]=String(BigInt(fields[19])+1n);fs.writeFileSync(${JSON.stringify(changed)},'reused');
            return text.slice(0,end+2)+fields.join(' ')}return out};
      }else{const spawn=cp.spawn;cp.spawn=(cmd,args,opts)=>spawn(cmd,args.includes('--watch-child-group')?['--import',${JSON.stringify(preload)},...args]:args,opts)}
      syncBuiltinESMExports();`)
    const w = await groupRun(f, { ignore: true, preload })
    const dog = await watchdogOf(w)
    if (target === 'member') {
      w.releaseParent()
      await until(() => !live(w.pids.parent))
    }
    w.wrapper.kill('SIGKILL')
    await until(() => !live(dog.pid), 7500)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    if (target === 'leader') expect(identity(w.pids.parent)).toBe(w.starts.parent)
    expect(existsSync(changed), 'the external starttime injection was exercised').toBe(true)
    expect(received(w.signals.same), 'unknown/reused identity must not receive even TERM').toEqual([])
    assertNoCollateral(w)
    // 核身拒絕時 suite 仍持有輸出；verifier 明確清理，不把 close 當 watchdog 成功證據。
    process.kill(-w.pids.parent, 'SIGKILL')
    await w.done
  }, 15000)
  it('R9 /dev/full ENOSPC does not exit early or dismantle cancellation', async () => {
    const w = await groupRun(fixture(), { ignore: true, fullOutput: true })
    await sleep(150)
    expect(identity(w.wrapper.pid), 'output failure must leave wrapper alive').not.toBeNull()
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code, result.stderr).toBe(143)
    expect(result.stderr).toContain('SIGKILL 嘗試')
    assertGroupStopped(w, 'SIGTERM')
  }, 15000)
  it.each([false, true])('release publication under a suspended writer (atomic: %s) preserves the actual suite status', async (atomic) => {
    const f = fixture()
    const preload = path.join(f.outer, 'observe-release.mjs')
    const release = path.join(f.outer, 'exit-parent')
    const observed = path.join(f.outer, 'release-observed')
    const receipt = path.join(f.outer, 'release-read.json')
    const parent = path.join(f.outer, 'parent.cjs')
    // 只觀察真 parent 的 exists/read；wrapper 仍使用原 gate 判定與原 5000ms。
    writeFileSync(preload, `import fs from 'node:fs';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
      const spawn=cp.spawn;cp.spawn=(cmd,args,opts)=>spawn(cmd,args.includes(${JSON.stringify(parent)})?['--import',${JSON.stringify(preload)},...args]:args,opts);
      const exists=fs.existsSync, read=fs.readFileSync;
      fs.existsSync=(p)=>{const yes=exists(p);if(p===${JSON.stringify(release)}&&!yes&&exists(p+'.next')&&!exists(${JSON.stringify(observed)})){${publishWitness(observed, "'hidden'")}}return yes};
      fs.readFileSync=(p,...args)=>{const value=read(p,...args);if(p===${JSON.stringify(release)}){
        ${publishWitness(receipt, 'JSON.stringify({raw:String(value),code:Number(String(value))})')}
        ${publishWitness(observed, "'read'")}}return value};syncBuiltinESMExports();`)
    const w = await groupRun(f, { ignore: true, preload })
    const io = {
      writeFileSync(file, contents) {
        const fd = openSync(file, 'w')
        try {
          // 暫停在 create/truncate 與 write 之間，等另一程序真正消費此排程窗口。
          const deadline = performance.now() + 3000
          while (!existsSync(observed)) {
            if (performance.now() > deadline) throw new Error('parent did not observe the publication window')
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2)
          }
          expect(readFileSync(observed, 'utf8')).toBe(atomic ? 'hidden' : 'read')
          if (atomic) expect(live(w.pids.parent)).toBe(true)
          writeFileSync(fd, contents)
        } finally { closeSync(fd) }
      },
      renameSync,
    }
    if (atomic) w.releaseParent(7, io)
    else io.writeFileSync(release, '7') // 還原舊 producer；同一個 gate 必須保留它實際收到的 0。
    const result = await w.done
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual(atomic ? { raw: '7', code: 7 } : { raw: '', code: 0 })
    expect(result.code, result.stderr).toBe(atomic ? 7 : 3)
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(received(w.signals.same)).toEqual([])
    assertNoCollateral(w)
  }, 15000)
  it.each([0, 7])('uncancelled suite exit %s is not silently replaced with group termination; survivor is UNVERIFIED', async (code) => {
    const w = await groupRun(fixture(), { ignore: true })
    w.releaseParent(code)
    const result = await w.done
    expect(result.code, result.stderr).toBe(code || 3)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(received(w.signals.same)).toEqual([])
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    assertNoCollateral(w)
  }, 15000)
  it('a marked escaped setsid descendant survives cancellation and forces UNVERIFIED, not containment success', async () => {
    const w = await groupRun(fixture(), { ignore: true, escapedMarked: true })
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(143)
    assertGroupStopped(w, 'SIGTERM')
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stderr).toContain(`pid=${w.pids.escaped}`)
    expect(result.stdout).not.toContain('OK：')
    expect(result.stdout).toContain('另 setsid')
  }, 15000)
  it('unreadable surviving group identity after leader exit refuses SIGKILL and stays UNVERIFIED', async () => {
    const f = fixture()
    const preload = path.join(f.outer, 'unknown-group.mjs')
    const same = path.join(f.outer, 'same.json')
    const exited = path.join(f.outer, 'exit-parent')
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const read=fs.readFileSync;fs.readFileSync=(p,...args)=>{if(fs.existsSync(${JSON.stringify(exited)})&&fs.existsSync(${JSON.stringify(same)})&&p==='/proc/'+JSON.parse(read(${JSON.stringify(same)},'utf8')).pid+'/environ')throw Object.assign(new Error('private'),{code:'EACCES'});return read(p,...args)};syncBuiltinESMExports();`)
    const w = await groupRun(f, { ignore: true, preload })
    w.releaseParent()
    await until(() => !live(w.pids.parent))
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(143)
    expect(identity(w.pids.same)).toBe(w.starts.same)
    expect(received(w.signals.same)).toEqual([])
    expect(result.stderr).toContain('UNVERIFIED')
    expect(result.stdout).not.toContain('OK：')
    expect(result.stderr).not.toContain('private')
    assertNoCollateral(w)
  }, 15000)
  // 同一組 OS 斷言必須能拒絕兩個 pre-fix mutant；不以 log 變化算 mutation killed。
  it.each(['groupForward', 'childExitClears'])('external death/receipt oracle rejects restored mutation %s', async (mutation) => {
    const w = await groupRun(fixture('# empty\n', mutation), { ignore: true })
    w.wrapper.kill('SIGTERM')
    const result = await w.done
    expect(result.code).toBe(143)
    expect(identity(w.pids.same), 'mutant must leave the exact original grandchild alive').toBe(w.starts.same)
    if (mutation === 'groupForward') expect(received(w.signals.same)).toEqual([])
    else expect(received(w.signals.same)).toContain('SIGTERM')
    expect(() => assertGroupStopped(w, 'SIGTERM')).toThrow()
    assertNoCollateral(w)
  }, 15000)
})

// Node native bug: ResetStdio() CHECK_IMPLIES crashes on terminal EIO.
// v20.20.2 src/node.cc:745-751 (not a wrapper cancellation failure):
// https://github.com/nodejs/node/blob/v20.20.2/src/node.cc#L745-L751
// Upstream fix: https://github.com/nodejs/node/commit/e532c861219f8e9d6e598ced700a3fc79fc711ad
// v24.1.0: https://nodejs.org/en/blog/release/v24.1.0 (bb28e2bfd7)
// v22.17.0 backport: https://nodejs.org/en/blog/release/v22.17.0 (a793706db0)
// No 20.x backport through its last listed release, 20.20.2:
// https://github.com/nodejs/node/blob/main/doc/changelogs/CHANGELOG_V20.md
// Official release lineage only; custom builds with the same numeric version may differ.
// Source endpoints checked: 20.0.0/20.20.2, 22.0.0/22.16.0/22.17.0, 24.0.0/24.0.1/24.0.2/24.1.0/24.13.1.
// v24.0.1 and v24.0.2 still carry `CHECK_IMPLIES(err != 0, err == -1 && errno == EPERM)` in
// ResetStdio (src/node.cc); v24.1.0 is the first 24.x without it. There is no v24.0.3 tag.
// Unknown lines, future 20.x patches, nonexistent 24.0.x patches and prereleases require 129
// (fail closed).
// On affected runtimes, accepting a crash signal (-6, or -11 on Node 20 arm64)
// cannot prove that the wrapper completed normally. Only fixed runtimes prove the 129 contract.
function ptyHangupExitCodes(version, arch) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (!match || match[0] !== version) return [129]
  const [major, minor, patch] = match.slice(1).map(Number)
  const { SIGABRT, SIGSEGV } = os.constants.signals
  if (major === 20 && (minor < 20 || (minor === 20 && patch <= 2))) {
    // Node 20 on Linux arm64 can surface the same ResetStdio crash as SIGSEGV.
    return arch === 'arm64' ? [-SIGABRT, -SIGSEGV] : [-SIGABRT]
  }
  const nativeAbort = (major === 22 && minor < 17) || (major === 24 && minor === 0 && patch <= 2)
  return nativeAbort ? [-SIGABRT] : [129]
}

describe('PTY hangup Node native exit oracle', () => {
  it('accepts SIGSEGV from Node 20.20.2 on arm64', () => {
    expect(ptyHangupExitCodes('20.20.2', 'arm64')).toEqual([-6, -11])
  })

  it.each([
    ['20.20.3', 129], ['22.16.0', -6], ['24.0.2', -6], ['24.0.3', 129], ['24.13.1', 129],
  ])('%s on arm64 requires exact Python waitstatus exit code %s', (version, code) => {
    expect(ptyHangupExitCodes(version, 'arm64')).toEqual([code])
  })

  it.each([
    ['20.0.0', -6], ['20.19.6', -6], ['20.20.0', -6], ['20.20.2', -6],
    ['22.0.0', -6], ['22.16.0', -6], ['22.17.0', 129], ['22.17.1', 129],
    ['24.0.0', -6], ['24.0.1', -6], ['24.0.2', -6], ['24.0.3', 129],
    ['24.1.0', 129], ['24.13.1', 129],
    ['20.20.3', 129], ['20.21.0', 129], ['18.20.8', 129], ['21.0.0', 129],
    ['23.0.0', 129], ['25.0.0', 129], ['26.0.0', 129],
    ['20.20.2-rc.1', 129], ['24.0.0-custom', 129], ['20.20.2+custom', 129],
    ['v20.20.2', 129], ['020.20.2', 129], ['20.20.2\n', 129], ['20.20.2.0', 129],
    ['', 129], ['20.20', 129],
  ])('%s on x64 requires exact Python waitstatus exit code %s', (version, code) => {
    expect(ptyHangupExitCodes(version, 'x64')).toEqual([code])
  })
})

describe.skipIf(process.platform !== 'linux')('R1 real PTY hangup external witnesses', () => {
  it.for([false, true])('hangup kills the whole tree with exact Node exit code without preload after real terminal EIO (ignore HUP: %s)', async (ignoreHup, context) => {
    requirePty(context)
    const f = fixture()
    const file = (name) => path.join(f.outer, name)
    const grandPid = file('grand.pid')
    const parentPid = file('parent.pid')
    const wrapperPid = file('wrapper.pid')
    const hup = file('hup')
    const close = file('close-pty')
    const resultFile = file('pty-result.json')
    const grand = file('grand.cjs')
    const parent = file('parent.cjs')
    writeFileSync(grand, `${lifetime()}const fs=require('node:fs');
      process.on('SIGHUP',()=>{${publishWitness(hup, "'SIGHUP'")}${ignoreHup ? '' : 'process.exit(0)'}});
      ${publishWitness(grandPid, 'String(process.pid)')}setInterval(()=>{},1000);`)
    writeFileSync(parent, `${lifetime()}const fs=require('node:fs');
      process.on('SIGHUP',()=>process.exit(0));
      require('node:child_process').spawn(process.execPath,[${JSON.stringify(grand)}],{stdio:'ignore'}).unref();
      ${publishWitness(parentPid, 'String(process.pid)')}setInterval(()=>{},1000);`)
    const py = spawn('python3', ['-c', `import json, os, pty, select, signal, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:6])
${publishPythonPid('sys.argv[6]', 'pid')}
try:
    deadline = time.monotonic() + 18
    while not os.path.exists(sys.argv[7]) and time.monotonic() < deadline:
        if select.select([fd], [], [], .02)[0]: os.read(fd, 65536)
    os.close(fd)
    while time.monotonic() < deadline:
        got, status = os.waitpid(pid, os.WNOHANG)
        if got:
            open(sys.argv[8], 'w').write(json.dumps({'code': os.waitstatus_to_exitcode(status)}))
            break
        time.sleep(.02)
    else: raise RuntimeError('wrapper survived PTY hangup')
finally:
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
`, process.execPath, f.gate, '--', process.execPath, parent,
      wrapperPid, close, resultFile], { cwd: f.root, stdio: ['ignore', 'pipe', 'pipe'] })
    processes.push(py.pid)
    let stderr = ''
    py.stderr.on('data', (chunk) => { stderr += chunk })
    const done = new Promise((resolve) => py.once('close', (code) => resolve(code)))
    const track = trackPids([wrapperPid, parentPid, grandPid])
    const ptyUntil = async (predicate) => {
      try { await until(predicate, 8000) } catch (error) {
        throw new Error(`${error.message}\npython stderr: ${stderr}`)
      }
    }
    let pids
    await ptyUntil(() => (pids = track()))
    const starts = pids.map(identity)
    expect(starts.every(Boolean)).toBe(true)
    const at = performance.now()
    writeFileSync(close, 'close')
    await ptyUntil(() => existsSync(hup))
    expect(readFileSync(hup, 'utf8')).toBe('SIGHUP')
    if (ignoreHup) {
      await sleep(3000)
      expect(identity(pids[2])).toBe(starts[2])
    }
    const pythonCode = await done
    // Always observe all three identities before checking any exit status, including Node 20.
    expect(pids.map(live), `PTY tree pids ${pids.join(', ')} survived`).toEqual([false, false, false])
    if (ignoreHup) expect(performance.now() - at).toBeGreaterThanOrEqual(4800)
    expect(pythonCode, stderr).toBe(0)
    const { code } = JSON.parse(readFileSync(resultFile, 'utf8'))
    expect(ptyHangupExitCodes(process.versions.node, process.arch)).toContain(code)
  }, 20000)
})
