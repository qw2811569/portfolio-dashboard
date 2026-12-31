// @vitest-environment node
// @ts-check

import { spawn as _rawSpawn, spawnSync as _rawSpawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { copyDrillRuntime } from '../helpers/pd-release-fixture.mjs'

const REPO_ROOT = process.cwd()
// Minimal release for the Python probes that run the real preview CLI.
const COPY_PREVIEW_SERVER = `
(server.parent / "lib").mkdir(exist_ok=True)
shutil.copyfile(${JSON.stringify(path.join(REPO_ROOT, 'scripts/lib/is-main-module.mjs'))}, server.parent / "lib/is-main-module.mjs")
shutil.copyfile(${JSON.stringify(path.join(REPO_ROOT, 'scripts/local-preview-server.mjs'))}, server)
`
const PD_MIGRATE_PY = path.join(REPO_ROOT, 'deploy', 'cd', 'pd-migrate.py')
const TEST_FILE_PATH = path.join(REPO_ROOT, 'tests', 'deploy', 'pd-migrate.test.mjs')
const PYTHON_BIN =
  process.env.PD_MIG_TEST_PYTHON ||
  (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3')

const OLD_SHA = `d704b021${'0'.repeat(32)}`
const SHA_V1 = '1'.repeat(40)
const SHA_V2 = '2'.repeat(40)
const API_LABEL = 'local.jcv.pd-api.rehearsal'
const WEB_LABEL = 'com.portfolio.local-server.rehearsal'

const REAL_USER_HOME = (() => {
  try {
    return fs.realpathSync(os.homedir())
  } catch {
    return path.resolve(os.homedir())
  }
})()
const FORBIDDEN_PROD_RUNTIME = '/Volumes/JCV-Projects/runtime'
const ALLOWED_TOOLCHAIN_ROOT = '/Volumes/JCV-Projects/runtime/_toolchains'
const SAFE_BASE_ENV_KEYS = [
  'PATH',
  'LANG',
  'LC_ALL',
  'TZ',
  'USER',
  'LOGNAME',
  'TERM',
  'NO_COLOR',
  'CI',
]
const CORE_VAR_NAMES = [
  'PD_MIG_RT',
  'PD_MIG_CD_ROOT',
  'PD_MIG_LAUNCH_AGENTS_DIR',
  'PD_MIG_API_LABEL',
  'PD_MIG_WEB_LABEL',
  'PD_MIG_API_PORT',
  'PD_MIG_WEB_PORT',
  'PD_MIG_LAUNCHCTL_BIN',
]
const ISOLATED_PATH_VARS = [
  'PD_MIG_RT',
  'PD_MIG_CD_ROOT',
  'PD_MIG_LAUNCH_AGENTS_DIR',
  'PD_MIG_LAUNCHCTL_BIN',
  'PD_MIG_CD_PULLER_DIR',
  'PD_MIG_BACKUP_BASE',
  'PD_MIG_OVERLAY_FILE',
  'PD_MIG_DEPLOY_ENV_DIR',
  'PD_MIG_STORAGE_LOCAL_DATA_DIR',
  'PD_MIG_MIRROR_URL',
]

/** @param {string} targetPath */
function resolveRealWithNonexistentTail(targetPath) {
  const expanded = path.resolve(targetPath)
  const parts = []
  let cur = expanded
  while (true) {
    let exists = false
    try {
      exists = fs.existsSync(cur)
    } catch {
      return expanded
    }
    if (exists) break
    const parent = path.dirname(cur)
    if (parent === cur) break
    parts.unshift(path.basename(cur))
    cur = parent
  }
  try {
    const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur
    return path.resolve(realBase, ...parts)
  } catch {
    return expanded
  }
}

/** @param {string} candidateReal @param {string} baseReal */
function isInsideResolved(candidateReal, baseReal) {
  const rel = path.relative(baseReal, candidateReal)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Mandatory pre-launch isolation guard enforced for EVERY child process spawned by this file.
 * @param {Record<string, string | undefined> | undefined} env
 * @param {string} testRoot
 */
function assertSafeTestChildEnv(env, testRoot) {
  if (!testRoot || !fs.existsSync(testRoot)) {
    throw new Error(`Unsafe child launch: missing testRoot (${testRoot})`)
  }
  const rootReal = fs.realpathSync(testRoot)
  const prodRuntimeReal = resolveRealWithNonexistentTail(FORBIDDEN_PROD_RUNTIME)
  const toolchainRootReal = resolveRealWithNonexistentTail(ALLOWED_TOOLCHAIN_ROOT)

  const homeVal = env?.HOME
  const homeReal = homeVal ? resolveRealWithNonexistentTail(homeVal) : ''
  if (
    !homeVal ||
    !isInsideResolved(homeReal, rootReal) ||
    isInsideResolved(homeReal, REAL_USER_HOME)
  ) {
    throw new Error(
      `Unsafe child env HOME=${homeVal ?? '(unset)'}; must be inside testRoot (${rootReal}) and never real HOME (${REAL_USER_HOME})`
    )
  }

  for (const key of CORE_VAR_NAMES) {
    if (!env?.[key] || !String(env[key]).trim()) {
      throw new Error(`Unsafe child env missing core variable ${key}`)
    }
  }

  const pullerDir = env?.PD_MIG_CD_PULLER_DIR
  const pullerReal = pullerDir ? resolveRealWithNonexistentTail(pullerDir) : ''
  if (
    !pullerDir ||
    !isInsideResolved(pullerReal, rootReal) ||
    !fs.existsSync(path.join(pullerReal, 'cd_puller.py'))
  ) {
    throw new Error(
      `Unsafe child env PD_MIG_CD_PULLER_DIR=${pullerDir ?? '(unset)'}; must be stub inside ${rootReal}`
    )
  }

  const sysLaunchctlReal = resolveRealWithNonexistentTail('/bin/launchctl')
  for (const key of ISOLATED_PATH_VARS) {
    const val = String(env?.[key] ?? '').trim()
    if (!val) continue
    if (
      key === 'PD_MIG_MIRROR_URL' &&
      ((/^[a-z][a-z0-9+.-]*:\/\//iu.test(val) && !val.startsWith('file://')) || /^git@/iu.test(val))
    ) {
      throw new Error(
        `Unsafe child env ${key}=${val} uses remote URL; only local paths inside testRoot (${rootReal}) are allowed`
      )
    }
    if (key === 'PD_MIG_LAUNCHCTL_BIN' && val === 'launchctl') {
      throw new Error(`Unsafe child env ${key}=${val} resolves to system launchctl`)
    }
    const rawPath = val.startsWith('file://') ? val.slice('file://'.length) : val
    const resolved = resolveRealWithNonexistentTail(rawPath)
    if (!isInsideResolved(resolved, rootReal)) {
      throw new Error(
        `Unsafe child env ${key}=${val} (resolved ${resolved}) must be inside testRoot (${rootReal})`
      )
    }
    if (
      isInsideResolved(resolved, prodRuntimeReal) ||
      isInsideResolved(prodRuntimeReal, resolved) ||
      isInsideResolved(resolved, REAL_USER_HOME) ||
      isInsideResolved(REAL_USER_HOME, resolved)
    ) {
      throw new Error(
        `Unsafe child env ${key}=${val} (resolved ${resolved}) touches forbidden prod/user path`
      )
    }
    if (
      key === 'PD_MIG_LAUNCHCTL_BIN' &&
      (resolved === '/bin/launchctl' || resolved === sysLaunchctlReal)
    ) {
      throw new Error(`Unsafe child env ${key}=${val} resolves to system launchctl`)
    }
  }

  const tcVal = String(env?.PD_MIG_TOOLCHAIN_BIN ?? '').trim()
  if (tcVal) {
    const tcResolved = resolveRealWithNonexistentTail(tcVal)
    if (
      (!isInsideResolved(tcResolved, rootReal) &&
        !isInsideResolved(tcResolved, toolchainRootReal)) ||
      isInsideResolved(tcResolved, REAL_USER_HOME) ||
      (isInsideResolved(tcResolved, prodRuntimeReal) &&
        !isInsideResolved(tcResolved, toolchainRootReal))
    ) {
      throw new Error(
        `Unsafe child env PD_MIG_TOOLCHAIN_BIN=${tcVal} points outside isolated/toolchain dir`
      )
    }
  }

  const apiPortNum = Number(env.PD_MIG_API_PORT)
  if (apiPortNum === 3000 || apiPortNum === 3002) {
    throw new Error(`Unsafe child env PD_MIG_API_PORT=${env.PD_MIG_API_PORT} uses prod port`)
  }
  const webPortNum = Number(env.PD_MIG_WEB_PORT)
  if (webPortNum === 3000 || webPortNum === 3002) {
    throw new Error(`Unsafe child env PD_MIG_WEB_PORT=${env.PD_MIG_WEB_PORT} uses prod port`)
  }
  if (env.PD_MIG_API_LABEL === 'local.jcv.pd-api') {
    throw new Error(`Unsafe child env PD_MIG_API_LABEL=${env.PD_MIG_API_LABEL} uses prod label`)
  }
  if (env.PD_MIG_WEB_LABEL === 'com.portfolio.local-server') {
    throw new Error(`Unsafe child env PD_MIG_WEB_LABEL=${env.PD_MIG_WEB_LABEL} uses prod label`)
  }
}

const DEFAULT_CHILD_TIMEOUT_MS = 30_000

/**
 * Single child-process gateway for the entire test file.
 * @param {string} command
 * @param {string[]} args
 * @param {{ env: Record<string, string | undefined>, testRoot: string, mode?: 'sync' | 'async', timeout?: number, stdio?: any, encoding?: BufferEncoding, cwd?: string, _spawnSyncImpl?: typeof _rawSpawnSync, _spawnImpl?: typeof _rawSpawn }} opts
 */
function launchIsolatedChild(command, args, opts) {
  assertSafeTestChildEnv(opts?.env, opts?.testRoot)
  if (opts.mode === 'async') {
    const spawnImpl = opts._spawnImpl ?? _rawSpawn
    return spawnImpl(command, args, {
      env: /** @type {NodeJS.ProcessEnv} */ (opts.env),
      stdio: opts.stdio,
      cwd: opts.cwd,
    })
  }
  const timeoutMs = opts.timeout ?? DEFAULT_CHILD_TIMEOUT_MS
  const spawnSyncImpl = opts._spawnSyncImpl ?? _rawSpawnSync
  const result = spawnSyncImpl(command, args, {
    env: /** @type {NodeJS.ProcessEnv} */ (opts.env),
    encoding: opts.encoding ?? 'utf8',
    stdio: opts.stdio,
    cwd: opts.cwd,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  })
  if (result?.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === 'ETIMEDOUT') {
    throw new Error(
      `launchIsolatedChild timed out after ${timeoutMs}ms (killed with SIGKILL): ${command} ${args.join(' ')}`
    )
  }
  return result
}

/** @type {Array<() => Promise<void> | void>} */
const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn()
  }
})

/** @param {string} prefix */
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const real = fs.realpathSync(dir)
  cleanups.push(() => fs.rmSync(real, { recursive: true, force: true }))
  return real
}

/** @param {string} filePath @param {string} content @param {number} [mode] */
function writeFile(filePath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
  fs.chmodSync(filePath, mode)
}

/** @param {Set<number>} [exclude] @returns {Promise<number>} */
async function freeLoopbackPort(exclude = new Set([3000, 3002])) {
  for (;;) {
    const srv = net.createServer()
    await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const addr = srv.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    await new Promise((resolve) => srv.close(resolve))
    if (port > 0 && !exclude.has(port)) return port
  }
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} env
 * @param {string} testRoot
 * @param {string} [scriptPath]
 */
function runPyMigrate(args, env, testRoot, scriptPath = PD_MIGRATE_PY) {
  return launchIsolatedChild(PYTHON_BIN, ['-IB', scriptPath, ...args], {
    env,
    testRoot,
    encoding: 'utf8',
  })
}

/**
 * @param {Record<string, string>} baseEnv
 * @param {string} testRoot
 * @param {string} pythonExpr
 */
function runPyEval(baseEnv, testRoot, pythonExpr) {
  return launchIsolatedChild(PYTHON_BIN, ['-IB', '-c', pythonExpr], {
    env: baseEnv,
    testRoot,
    encoding: 'utf8',
  })
}

/**
 * PD-31：本版 3002 server 有 /api 轉接，`reload` 要求匿名 POST /api/session/bootstrap 回 401，所以排練 Web plist
 * 要開轉接：隔離根內的假帳密檔與假密鑰檔，上游指本次排練 API 埠（`restore`／`reload` 會驗這三項）。
 * @param {Record<string, string>} env
 */
function webProxyEnv(env) {
  const dir = path.join(env.PD_MIG_RT, 'web-proxy-fixture')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const htpasswd = path.join(dir, 'htpasswd')
  const secret = path.join(dir, 'proxy-secret.conf')
  fs.writeFileSync(htpasswd, 'demo:{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=\n', { mode: 0o600 })
  fs.writeFileSync(secret, 'pd31-fake-rehearsal-secret\n', { mode: 0o600 })
  fs.writeFileSync(path.join(dir, 'probe-auth'), 'demo:pd31-fake-pass\n', { mode: 0o600 })
  return {
    PD_PREVIEW_HTPASSWD_FILE: htpasswd,
    PD_PREVIEW_PROXY_SECRET_FILE: secret,
    PD_PREVIEW_API_UPSTREAM: `http://127.0.0.1:${env.PD_MIG_API_PORT}`,
  }
}

/** PD-31：reload 帶身分驗收用的假帳密檔（隔離根內、0600）。 @param {Record<string, string>} env */
function webProbeArgs(env) {
  webProxyEnv(env)
  return ['--web-probe-auth-file', path.join(env.PD_MIG_RT, 'web-proxy-fixture', 'probe-auth')]
}

/** PD-31：排練 API 對應的假設定，讓經 3002 的帶身分 bootstrap 能回 200。 */
const API_PROXY_FIXTURE_ENV = {
  JCV_PROXY_SECRET: 'pd31-fake-rehearsal-secret',
  JCV_ALLOWED_USERS: 'demo:pd31-rehearsal-owner',
  PORTFOLIO_AUTH_SECRET: 'pd31-fake-rehearsal-signing-key',
}

/** @param {Record<string, string>} env @param {string} testRoot @param {string} filePath @param {{ label: string, programArgs: string[], workingDir: string, envVars?: Record<string, string> | null, extraFields?: Record<string, unknown> }} opts */
function writePlist(
  env,
  testRoot,
  filePath,
  { label, programArgs, workingDir, envVars = null, extraFields = {} }
) {
  const py = `
import json, plistlib, sys
from pathlib import Path
p = Path(sys.argv[1])
doc = {
    "Label": sys.argv[2],
    "ProgramArguments": json.loads(sys.argv[3]),
    "WorkingDirectory": sys.argv[4],
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 30,
}
if sys.argv[5] != "null":
    doc["EnvironmentVariables"] = json.loads(sys.argv[5])
doc.update(json.loads(sys.argv[6]))
p.parent.mkdir(parents=True, exist_ok=True)
p.write_bytes(plistlib.dumps(doc))
`
  const res = launchIsolatedChild(
    PYTHON_BIN,
    [
      '-IB',
      '-c',
      py,
      filePath,
      label,
      JSON.stringify(programArgs),
      workingDir,
      JSON.stringify(envVars),
      JSON.stringify(extraFields),
    ],
    { env, testRoot, encoding: 'utf8' }
  )
  if (res.status !== 0) throw new Error(`writePlist failed: ${res.stderr}`)
}

/** @param {Record<string, string>} env @param {string} testRoot @param {string} filePath */
function readPlist(env, testRoot, filePath) {
  const py = `import json, plistlib, sys; print(json.dumps(plistlib.loads(open(sys.argv[1], "rb").read())))`
  const res = launchIsolatedChild(PYTHON_BIN, ['-IB', '-c', py, filePath], {
    env,
    testRoot,
    encoding: 'utf8',
  })
  if (res.status !== 0) throw new Error(`readPlist failed: ${res.stderr}`)
  return JSON.parse(res.stdout)
}

/** @param {string} fakeLctl @param {string} domain @param {string} plistPath @param {Record<string, string>} env @param {string} testRoot */
function bootstrapFakeLaunchctl(fakeLctl, domain, plistPath, env, testRoot) {
  const res = launchIsolatedChild(fakeLctl, ['bootstrap', domain, plistPath], {
    env,
    testRoot,
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    throw new Error(`fake-launchctl bootstrap failed (${res.status}): ${res.stderr}`)
  }
}

/** @param {string} baseDir @param {Record<string, string>} env */
function initLocalOrigin(baseDir, env) {
  const runGit = (gitArgs) => {
    const res = launchIsolatedChild('git', gitArgs, { env, testRoot: baseDir, encoding: 'utf8' })
    if (res.status !== 0) {
      throw new Error(`git ${gitArgs.join(' ')} failed (${res.status}): ${res.stderr}`)
    }
    return String(res.stdout ?? '').trim()
  }
  const origin = path.join(baseDir, 'origin.git')
  const work = path.join(baseDir, '_seed_work')
  runGit(['init', '--bare', '--initial-branch=main', origin])
  runGit(['init', '--initial-branch=main', work])
  runGit(['-C', work, 'config', 'user.email', 'test@example.com'])
  runGit(['-C', work, 'config', 'user.name', 'Test'])
  writeFile(path.join(work, 'README.md'), 'c1\n')
  runGit(['-C', work, 'add', 'README.md'])
  runGit(['-C', work, 'commit', '-m', 'c1'])
  const c1 = runGit(['-C', work, 'rev-parse', 'HEAD'])
  writeFile(path.join(work, 'README.md'), 'c2\n')
  runGit(['-C', work, 'add', 'README.md'])
  runGit(['-C', work, 'commit', '-m', 'c2'])
  const c2 = runGit(['-C', work, 'rev-parse', 'HEAD'])
  runGit(['-C', work, 'push', origin, 'main:main'])
  fs.rmSync(work, { recursive: true, force: true })
  return { origin, c1, c2 }
}

/**
 * Rebuild a clean isolated environment from an explicit whitelist (never spreading process.env).
 * Ensures HOME, TMPDIR, stub cd_puller.py, and all 8 core vars live inside `root`.
 * @param {string} root
 * @param {{ apiPort?: number, webPort?: number, fakeLaunchctl?: string, cdPullerDir?: string, toolchainBin?: string, mirrorUrl?: string, extra?: Record<string, string> }} [opts]
 * @returns {Record<string, string>}
 */
function buildIsolatedEnv(root, opts = {}) {
  const {
    apiPort = 18500,
    webPort = 18502,
    fakeLaunchctl = path.join(root, 'bin', 'fake-launchctl'),
    cdPullerDir = path.join(root, 'cd-puller'),
    toolchainBin = path.join(root, 'toolchain'),
    mirrorUrl = '',
    extra = {},
  } = opts
  if (!fs.existsSync(path.join(toolchainBin, 'node'))) {
    fs.mkdirSync(toolchainBin, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(toolchainBin, 'node'))
  }
  if (!fs.existsSync(path.join(cdPullerDir, 'cd_puller.py'))) {
    writeStubCdPuller(cdPullerDir)
  }
  if (!fs.existsSync(fakeLaunchctl)) {
    writeFile(fakeLaunchctl, '#!/bin/sh\nexit 0\n', 0o755)
  }
  const homeDir = path.join(root, 'home')
  const tmpDir = path.join(root, 'tmp')
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(tmpDir, { recursive: true })

  /** @type {Record<string, string>} */
  const env = {}
  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = process.env[key]
    if (val !== undefined) env[key] = val
  }
  env.HOME = homeDir
  env.TMPDIR = tmpDir
  env.TMP = tmpDir
  env.TEMP = tmpDir
  env.PD_MIG_RT = path.join(root, 'runtime', 'portfolio-dashboard')
  env.PD_MIG_CD_ROOT = path.join(root, 'runtime', '_cd')
  env.PD_MIG_LAUNCH_AGENTS_DIR = path.join(root, 'LaunchAgents')
  env.PD_MIG_API_LABEL = API_LABEL
  env.PD_MIG_WEB_LABEL = WEB_LABEL
  env.PD_MIG_API_PORT = String(apiPort)
  env.PD_MIG_WEB_PORT = String(webPort)
  env.PD_MIG_LAUNCHCTL_BIN = fakeLaunchctl
  env.PD_MIG_TOOLCHAIN_BIN = toolchainBin
  env.PD_MIG_CD_PULLER_DIR = cdPullerDir
  env.PD_MIG_WEB_HOST = '127.0.0.1'
  if (mirrorUrl) env.PD_MIG_MIRROR_URL = mirrorUrl
  for (const [k, v] of Object.entries(extra)) {
    env[k] = v
  }
  return env
}

const makeRehearsalEnv = buildIsolatedEnv

/**
 * Create a self-contained cd_puller.py stub implementing GlobalCdLock,
 * ensure_bare_mirror_and_fetch, verify_sha256sums, atomic_symlink, and `run --dry-run`.
 * Portable on both Linux CI and macOS without touching /Volumes/JCV-Projects/runtime.
 * @param {string} dir
 */
function writeStubCdPuller(dir) {
  const code = `#!/usr/bin/env python3
from __future__ import annotations
from datetime import datetime, timedelta, timezone
import fcntl, hashlib, json, os, re, subprocess, sys
from pathlib import Path

SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
TAIPEI_TZ = timezone(timedelta(hours=8))
WEEKDAY_MAP = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
DEFAULT_GLOBAL_BLACKOUT_WINDOWS = (
    {"kind": "weekly", "weekdays": ["mon", "tue", "wed", "thu", "fri"], "start": "15:00", "end": "23:00", "reason": "平日 15:00–23:00 防護窗"},
    {"kind": "weekly", "weekdays": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], "start": "00:00", "end": "00:15", "reason": "每日 00:00–00:15 跨日結算窗"},
    {"kind": "hourly", "start_minute": 2, "end_minute": 8, "reason": "每小時 :02–:08 整點排程防護窗"},
    {"kind": "hourly", "start_minute": 32, "end_minute": 38, "reason": "每小時 :32–:38 半點排程防護窗"},
    {"kind": "weekly", "weekdays": ["wed", "fri"], "start": "13:00", "end": "22:00", "reason": "週三／週五 Podcast 放料防護窗"},
)

def evaluate_blackout(now_utc: datetime, windows: list[dict], budget_sec: int) -> dict:
    now_tpe = now_utc.astimezone(TAIPEI_TZ)
    in_blackout = False
    active_reason = None
    min_until = None
    upcoming_reason = None
    for win in windows:
        kind = win["kind"]
        reason = win.get("reason") or f"{kind}_window"
        if kind == "weekly":
            wds = {WEEKDAY_MAP[str(x).lower()] if isinstance(x, str) else int(x) for x in (win.get("weekdays") or [])}
            sh, sm = (int(x) for x in win["start"].split(":"))
            eh, em = (int(x) for x in win["end"].split(":"))
            for off in (-1, 0, 1, 2):
                day = now_tpe.date() + timedelta(days=off)
                if day.weekday() not in wds:
                    continue
                s_dt = datetime(day.year, day.month, day.day, sh, sm, tzinfo=TAIPEI_TZ)
                e_dt = datetime(day.year, day.month, day.day, eh, em, tzinfo=TAIPEI_TZ)
                if e_dt <= s_dt:
                    e_dt += timedelta(days=1)
                if s_dt <= now_tpe < e_dt:
                    in_blackout = True
                    active_reason = reason
                    break
                if s_dt > now_tpe:
                    delta = (s_dt - now_tpe).total_seconds()
                    if min_until is None or delta < min_until:
                        min_until = delta
                        upcoming_reason = reason
        elif kind == "hourly":
            s_min, e_min = int(win["start_minute"]), int(win["end_minute"])
            h_base = now_tpe.replace(minute=0, second=0, microsecond=0)
            for off in (0, 1):
                b = h_base + timedelta(hours=off)
                s_dt = b + timedelta(minutes=s_min)
                e_dt = b + timedelta(minutes=e_min)
                if s_dt <= now_tpe < e_dt:
                    in_blackout = True
                    active_reason = reason
                    break
                if s_dt > now_tpe:
                    delta = (s_dt - now_tpe).total_seconds()
                    if min_until is None or delta < min_until:
                        min_until = delta
                        upcoming_reason = reason
        if in_blackout:
            break
    if in_blackout:
        return {"allowed": False, "in_blackout": True, "seconds_until_blackout": 0, "window_reason": active_reason}
    if min_until is not None and min_until <= float(budget_sec):
        return {"allowed": False, "in_blackout": False, "seconds_until_blackout": int(min_until), "window_reason": f"即將進入禁止窗（{upcoming_reason}）"}
    return {"allowed": True, "in_blackout": False, "seconds_until_blackout": int(min_until) if min_until is not None else None, "window_reason": None}

class CdError(RuntimeError):
    pass

class GlobalCdLock:
    def __init__(self, lock_path: Path) -> None:
        self.lock_path = lock_path
        self._fd = None

    def acquire(self) -> bool:
        if self.lock_path.is_symlink():
            raise CdError("symlink lock")
        self.lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(str(self.lock_path), os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(fd)
            return False
        self._fd = fd
        return True

    def release(self) -> None:
        if self._fd is not None:
            try:
                fcntl.flock(self._fd, fcntl.LOCK_UN)
            finally:
                os.close(self._fd)
                self._fd = None

def atomic_symlink(target_dir: Path, link_path: Path) -> None:
    link_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = link_path.with_name(f".{link_path.name}.{os.getpid()}.tmp")
    if tmp.exists() or tmp.is_symlink():
        tmp.unlink()
    os.symlink(str(target_dir), str(tmp))
    os.replace(str(tmp), str(link_path))

def ensure_bare_mirror_and_fetch(mirror_dir: Path, git_url: str, branch: str, expected_sha: str, timeout: int = 60, *, token: str = "") -> None:
    assert token == ""
    if not mirror_dir.exists():
        mirror_dir.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "--bare", str(mirror_dir)], check=True, capture_output=True)
    refspec = f"+refs/heads/{branch}:refs/remotes/cd/{branch}"
    subprocess.run(
        ["git", "-C", str(mirror_dir), "-c", "core.hooksPath=/dev/null", "fetch", "--no-tags", "--no-recurse-submodules", git_url, refspec],
        check=True,
        capture_output=True,
    )
    rev = subprocess.run(
        ["git", "-C", str(mirror_dir), "rev-parse", "--verify", f"{expected_sha}^{{commit}}"],
        capture_output=True,
        text=True,
    )
    if rev.returncode != 0 or rev.stdout.strip().lower() != expected_sha.lower():
        raise CdError(f"FETCH_SHA_MISMATCH: expected {expected_sha}")

def verify_sha256sums(release_dir: Path):
    sums_path = release_dir / "SHA256SUMS"
    if not sums_path.is_file():
        return False, "missing SHA256SUMS"
    for line in sums_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, rel = line.split("  ", 1)
        if not SHA256_RE.fullmatch(digest):
            return False, f"bad digest {rel}"
        p = release_dir / rel
        if not p.is_file() or p.is_symlink():
            return False, f"missing {rel}"
        actual = hashlib.sha256(p.read_bytes()).hexdigest()
        if actual != digest:
            return False, f"checksum mismatch: {rel}"
    return True, "ok"

def main() -> int:
    args = sys.argv[1:]
    if args and args[0] == "run":
        reg_idx = args.index("--registry")
        reg = json.loads(Path(args[reg_idx + 1]).read_text(encoding="utf-8"))
        cd_root = Path(reg["cd_root"])
        st = json.loads((cd_root / "state.json").read_text(encoding="utf-8"))
        sha = st.get("components", {}).get("pd-web", {}).get("current_sha")
        mode = os.environ.get("STUB_DRY_RUN_MODE", "no_change")
        if mode == "would_deploy":
            repos = [{"repo": "qw2811569/portfolio-dashboard", "sha": "f" * 40, "status": "WOULD_DEPLOY"}]
        elif mode == "missing_pd":
            repos = [{"repo": "qw2811569/other-repo", "sha": sha, "status": "NO_CHANGE"}]
        else:
            repos = [{"repo": "qw2811569/portfolio-dashboard", "sha": sha, "status": "NO_CHANGE"}]
        print(json.dumps({"schema": "jcv.cd-run/v1", "dry_run": "--dry-run" in args, "ok": True, "api_calls": 0, "repos": repos}))
        return 0
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
`
  writeFile(path.join(dir, 'cd_puller.py'), code, 0o755)
}

/**
 * Create a portable fake launchctl that manages real detached Node processes for
 * bootstrap / bootout / kickstart -k / print without calling macOS /bin/launchctl.
 * @param {string} binPath
 * @param {string} stateFile
 * @param {string} logDir
 */
function writeFakeLaunchctl(binPath, stateFile, logDir) {
  const code = `#!${PYTHON_BIN}
import json, os, plistlib, signal, subprocess, sys, time
from pathlib import Path

STATE_FILE = Path(${JSON.stringify(stateFile)})
LOG_DIR = Path(${JSON.stringify(logDir)})

def load_state():
    if STATE_FILE.exists():
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    return {"jobs": {}}

def save_state(st):
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(st, indent=2) + "\\n", encoding="utf-8")

def pid_alive(pid):
    if not pid:
        return False
    try:
        pid_i = int(pid)
        res = os.waitpid(pid_i, os.WNOHANG)
        if res[0] == pid_i:
            return False
    except ChildProcessError:
        pass
    except OSError:
        return False
    try:
        os.kill(int(pid), 0)
        return True
    except OSError:
        return False

def kill_pid(pid):
    if not pid:
        return
    try:
        os.kill(int(pid), signal.SIGTERM)
    except OSError:
        return
    for _ in range(50):
        if not pid_alive(pid):
            return
        time.sleep(0.1)
    try:
        os.kill(int(pid), signal.SIGKILL)
    except OSError:
        pass

def start_job(plist_path):
    doc = plistlib.loads(Path(plist_path).read_bytes())
    label = doc["Label"]
    argv = doc["ProgramArguments"]
    cwd = doc.get("WorkingDirectory") or "/"
    env = os.environ.copy()
    for k in ("APP_BUILD_SHA", "GIT_SHA", "APP_OVERLAY_DIGEST"):
        env.pop(k, None)
    for k, v in (doc.get("EnvironmentVariables") or {}).items():
        env[str(k)] = str(v)
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    out_f = (LOG_DIR / f"{label}.out.log").open("ab")
    err_f = (LOG_DIR / f"{label}.err.log").open("ab")
    proc = subprocess.Popen(
        argv,
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=out_f,
        stderr=err_f,
        start_new_session=True,
    )
    out_f.close()
    err_f.close()
    time.sleep(0.3)
    return label, proc.pid

args = sys.argv[1:]
if not args:
    sys.exit(2)
log_path = os.environ.get("FAKE_LCTL_LOG", "")
if log_path:
    Path(log_path).parent.mkdir(parents=True, exist_ok=True)
    with open(log_path, "a", encoding="utf-8") as lf:
        lf.write(" ".join(args) + "\\n")
cmd = args[0]
st = load_state()

if cmd == "bootstrap":
    domain, plist_path = args[1], args[2]
    fail_lbl = os.environ.get("FAKE_LCTL_FAIL_BOOTSTRAP_LABEL", "").strip()
    if fail_lbl:
        doc = plistlib.loads(Path(plist_path).read_bytes())
        if doc.get("Label") == fail_lbl:
            print(f"simulated bootstrap failure for {fail_lbl}", file=sys.stderr)
            sys.exit(42)
    label, pid = start_job(plist_path)
    target = f"{domain}/{label}"
    st["jobs"][target] = {"plist": plist_path, "pid": pid}
    save_state(st)
    print(f"bootstrapped {target} pid={pid}")
    sys.exit(0)

if cmd == "bootout":
    target = args[1]
    job = st["jobs"].pop(target, None)
    save_state(st)
    if job:
        kill_pid(job.get("pid"))
    sys.exit(0)

if cmd == "kickstart":
    if os.environ.get("FAKE_LCTL_FAIL_KICKSTART", "").strip() == "1":
        print("simulated kickstart failure", file=sys.stderr)
        sys.exit(43)
    target = args[-1]
    job = st["jobs"].get(target)
    if not job:
        print(f"unknown target {target}", file=sys.stderr)
        sys.exit(3)
    kill_pid(job.get("pid"))
    _, new_pid = start_job(job["plist"])
    job["pid"] = new_pid
    save_state(st)
    print(f"kickstarted {target} pid={new_pid}")
    sys.exit(0)

if cmd == "print":
    target = args[1]
    job = st["jobs"].get(target)
    if not job or not pid_alive(job.get("pid")):
        print(f"Could not find service {target}", file=sys.stderr)
        sys.exit(113)
    doc = plistlib.loads(Path(job["plist"]).read_bytes())
    prog = doc["ProgramArguments"][0]
    print(f"{target} = {{\\n  state = running\\n  pid = {job['pid']}\\n  last exit code = 0\\n  program = {prog}\\n}}")
    sys.exit(0)

sys.exit(2)
`
  writeFile(binPath, code, 0o755)
  cleanups.push(() => {
    if (!fs.existsSync(stateFile)) return
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      for (const job of Object.values(st.jobs || {})) {
        if (job && job.pid) {
          try {
            process.kill(Number(job.pid), 'SIGKILL')
          } catch {
            // already dead
          }
        }
      }
    } catch {
      // ignore cleanup error
    }
  })
}

/**
 * Minimal Express-compatible HTTP shim inside the test release so
 * `scripts/build-pd-release.mjs --verify` sees a real `node_modules/express/package.json`
 * inside `realRoot` without copying 100MB of node_modules.
 * @param {string} releaseDir
 */
function writeMinimalExpressShim(releaseDir) {
  const expDir = path.join(releaseDir, 'node_modules', 'express')
  writeFile(
    path.join(expDir, 'package.json'),
    JSON.stringify(
      { name: 'express', version: '4.22.1', type: 'module', main: 'index.js' },
      null,
      2
    ) + '\n'
  )
  const shim = `import http from 'node:http'

function createApp() {
  const stack = []

  const app = {
    disable() {},
    set() {},
    use(a, b) {
      if (typeof a === 'function') {
        stack.push({ prefix: null, fn: a })
      } else if (typeof a === 'string' && typeof b === 'function') {
        stack.push({ prefix: a, fn: b })
      }
    },
    get(routePath, handler) {
      stack.push({ method: 'GET', path: routePath, fn: handler })
    },
    listen(port, host, cb) {
      const server = http.createServer((req, res) => {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1')
        const reqPath = parsed.pathname
        res.status = (code) => {
          res.statusCode = code
          return res
        }
        res.json = (obj) => {
          if (!res.headersSent) res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(obj))
        }
        let idx = 0
        const next = () => {
          while (idx < stack.length) {
            const layer = stack[idx++]
            if (layer.method) {
              if (req.method === layer.method && reqPath === layer.path) {
                return layer.fn(req, res, next)
              }
              continue
            }
            if (layer.prefix === null) {
              if (layer.fn.length <= 3) return layer.fn(req, res, next)
              continue
            }
            if (reqPath === layer.prefix || reqPath.startsWith(layer.prefix + '/')) {
              req.path = reqPath.slice(layer.prefix.length) || '/'
              return layer.fn(req, res, next)
            }
          }
          if (!res.writableEnded) {
            res.statusCode = 404
            res.end('Not found')
          }
        }
        next()
      })
      server.listen(port, host, cb)
      return server
    },
  }
  return app
}

createApp.json = () => (_req, _res, next) => next()
createApp.urlencoded = () => (_req, _res, next) => next()
createApp.text = () => (_req, _res, next) => next()

export default createApp
`
  writeFile(path.join(expDir, 'index.js'), shim)
}

/**
 * Build a drill release that passes BOTH real `scripts/build-pd-release.mjs --verify`
 * and `cd_puller.verify_sha256sums`, and runs real `vercel-api-server.mjs` + `local-preview-server.mjs`.
 * @param {string} rt
 * @param {string} sha
 * @param {{ assetName: string, overlayDigest: string, legacyAudit?: boolean }} opts
 */
function buildVerifiableDrillRelease(rt, sha, { assetName, overlayDigest, legacyAudit = false }) {
  const releaseDir = path.join(rt, 'releases', sha)
  copyDrillRuntime(releaseDir)
  if (legacyAudit) {
    // 在計算 SHA256SUMS 前，讓這個版本的交易紀錄只認舊路徑。
    const audit = path.join(releaseDir, 'api', '_lib', 'trade-audit.js')
    const code = fs.readFileSync(audit, 'utf8').replace(
      /function resolveTradeAuditLogDir\(\) \{[\s\S]*?\n\}/u,
      "function resolveTradeAuditLogDir() { return path.join(resolveWorkspaceRoot(), 'logs') }"
    )
    expect(code).not.toContain('TRADE_AUDIT_LOG_DIR')
    writeFile(audit, code)
  }
  fs.chmodSync(path.join(releaseDir, 'deploy', 'cd', 'pd-cd.mjs'), 0o755)
  writeMinimalExpressShim(releaseDir)

  // 演練沿用最小的 signAuthClaim 替身，透過真的 bootstrap 驗證代理與帳號
  writeFile(
    path.join(releaseDir, 'api', '_lib', 'portfolio-policy.js'),
    "import { createHmac } from 'node:crypto'\n" +
      'export function signAuthClaim(payload, { secret, ttlSeconds }) {\n' +
      "  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url')\n" +
      "  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`\n" +
      '}\n'
  )
  writeFile(
    path.join(releaseDir, 'api', 'ping.js'),
    'export default function handler(_req, res) {\n  res.json({ ok: true })\n}\n'
  )
  writeFile(
    path.join(releaseDir, 'dist', 'index.html'),
    `<!doctype html><title>drill-${sha.slice(0, 7)}</title><script type="module" src="/${assetName}"></script>\n`
  )
  writeFile(path.join(releaseDir, 'dist', assetName), `console.log("release:${sha}");\n`)

  const indexPath = path.join(releaseDir, 'dist', 'index.html')
  const indexBytes = fs.readFileSync(indexPath)
  const artifacts = [
    {
      path: 'dist/index.html',
      bytes: indexBytes.length,
      sha256: crypto.createHash('sha256').update(indexBytes).digest('hex'),
    },
  ]
  const artifactRootHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(artifacts))
    .digest('hex')
  const runId = `drill-${sha.slice(0, 8)}`
  const builtAt = '2026-12-11T00:00:00.000Z'

  writeFile(
    path.join(releaseDir, '.jcv-release-manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId,
      targetSha: sha,
      builtAt,
      overlayDigest,
      artifacts,
    }) + '\n',
    0o600
  )
  writeFile(
    path.join(releaseDir, 'dist', 'release-manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId,
      targetSha: sha,
      builtAt,
      overlayDigest,
      artifactRootHash,
    }) + '\n'
  )

  // Generate SHA256SUMS for every regular non-symlink file except SHA256SUMS itself
  /** @type {string[]} */
  const sumLines = []
  /** @param {string} dir */
  const walk = (dir) => {
    for (const entry of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const rel = path.relative(releaseDir, full).split(path.sep).join('/')
        if (rel === 'SHA256SUMS') continue
        const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
        sumLines.push(`${digest}  ${rel}`)
      }
    }
  }
  walk(releaseDir)
  writeFile(path.join(releaseDir, 'SHA256SUMS'), sumLines.join('\n') + '\n')
  return releaseDir
}

const auditName = 'trade-audit-2026-12.jsonl'
const metricName = 'storage-divergence-2026-12.jsonl'
const legacyPending = path.join('coordination', 'llm-bus', 'pending-decisions.jsonl')
const auditLine = (/** @type {string} */ action) =>
  JSON.stringify({ portfolioId: 'me', action, ts: '2026-12-17T01:00:00Z' }) + '\n'
const decisionLine = (/** @type {string} */ id) => JSON.stringify({ id, status: 'pending' }) + '\n'
const metricLine = (/** @type {string} */ store) => JSON.stringify({ store }) + '\n'

/** @param {string} release @param {string} id */
function seedLegacy(release, id) {
  const logs = path.join(release, 'logs')
  const pending = path.join(release, legacyPending)
  fs.mkdirSync(logs, { recursive: true })
  fs.mkdirSync(path.dirname(pending), { recursive: true })
  fs.appendFileSync(path.join(logs, auditName), auditLine(id))
  fs.appendFileSync(path.join(logs, metricName), metricLine(id))
  fs.appendFileSync(pending, decisionLine(id))
}

function rollbackFixture({ legacyAudit = false } = {}) {
  const root = makeTempDir('pd-mig-rollback-')
  const env = buildIsolatedEnv(root)
  const rt = env.PD_MIG_RT
  const release = buildVerifiableDrillRelease(rt, SHA_V1, {
    assetName: 'assets/main-v1.js',
    overlayDigest: 'b'.repeat(64),
    legacyAudit,
  })
  writeFile(
    path.join(env.PD_MIG_CD_ROOT, 'registry.json'),
    JSON.stringify({
      schema: 'jcv.cd-registry/v1',
      repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
    })
  )
  const current = path.join(rt, 'current')
  const previous = path.join(rt, 'releases', SHA_V2)
  fs.mkdirSync(previous)
  fs.symlinkSync(previous, current)
  const logs = path.join(release, 'logs')
  const link = () => runPyMigrate(['link', '--sha', SHA_V1], env, root)
  return { root, env, rt, release, logs, current, previous, link }
}

describe('deploy/cd/pd-migrate.py', () => {
  // 任一案例單跑都可能先建完整 release，沿用同檔演練的 60 秒上限。
  it('PD-39 link archives only runtime JSONL logs before verifying a used release', () => {
    const { rt, release, logs, current, link } = rollbackFixture()
    const name = 'storage-divergence-2026-12.jsonl'
    for (const run of [1, 2]) {
      writeFile(path.join(logs, name), JSON.stringify({ run }) + '\n')
      writeFile(path.join(logs, 'other.jsonl'), '{}\n')
      const inode = fs.statSync(logs).ino
      const result = link()
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readlinkSync(current)).toBe(release)
      expect(fs.existsSync(logs)).toBe(false)
      const archives = fs
        .readdirSync(rt)
        .filter((file) => file.startsWith(`archived-logs-${SHA_V1}-`))
      expect(archives).toHaveLength(run)
      const dirs = archives.map((file) => path.join(rt, file, 'logs'))
      const moved = dirs.find((dir) => fs.statSync(dir).ino === inode)
      expect(moved).toBeDefined()
      expect(result.stderr).toContain(moved)
      expect(dirs.map((dir) => fs.readFileSync(path.join(dir, name), 'utf8')).sort()).toEqual(
        ['{"run":1}\n', '{"run":2}\n'].slice(0, run)
      )
      for (const dir of dirs) {
        expect(fs.readFileSync(path.join(dir, 'other.jsonl'), 'utf8')).toBe('{}\n')
      }
    }
  }, 60_000)

  it('PD-39 link still rejects an unlisted file and keeps current unchanged', () => {
    const { release, current, previous, link } = rollbackFixture()
    writeFile(path.join(release, 'extra.txt'), 'unexpected')
    const result = link()
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('[build-pd-release] ERROR')
    expect(result.stderr).toContain('extra.txt')
    expect(fs.readlinkSync(current)).toBe(previous)
    expect(fs.readFileSync(path.join(release, 'extra.txt'), 'utf8')).toBe('unexpected')
  }, 60_000)

  it('PD-39 keeps the whole archive without importing it if verification fails', () => {
    const { rt, release, logs, current, previous, link } = rollbackFixture()
    writeFile(path.join(release, 'extra.txt'), 'unexpected')
    writeFile(path.join(logs, 'event.jsonl'), '{}\n')
    writeFile(path.join(logs, auditName), auditLine('unverified'))
    const result = link()
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('extra.txt')
    expect(fs.readlinkSync(current)).toBe(previous)
    expect(fs.existsSync(logs)).toBe(false)
    expect(fs.existsSync(path.join(rt, 'logs', auditName))).toBe(false)
    const archives = fs.readdirSync(rt).filter((name) => name.startsWith(`archived-logs-${SHA_V1}-`))
    expect(archives).toHaveLength(1)
    const archived = path.join(rt, archives[0], 'logs')
    expect(fs.readFileSync(path.join(archived, 'event.jsonl'), 'utf8')).toBe('{}\n')
    expect(fs.readFileSync(path.join(archived, auditName), 'utf8')).toBe(auditLine('unverified'))
    expect(fs.readFileSync(path.join(release, 'extra.txt'), 'utf8')).toBe('unexpected')
  }, 60_000)

  it('PD-39 plists and link preserve historical records across switch, rollback and replay', () => {
    const { root, env, rt, current, previous, release, link } = rollbackFixture()
    buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })
    const backup = path.join(rt, 'migration-backups', 'history')
    const api = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const web = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writeFile(
      path.join(backup, 'receipt-backup.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'backup',
        ok: true,
        mode: 'rehearsal',
        old_sha: SHA_V2,
      })
    )
    const paths = {
      TRADE_AUDIT_LOG_DIR: path.join(rt, 'audit'),
      STORAGE_DIVERGENCE_LOG_DIR: path.join(rt, 'metrics'),
      PENDING_DECISIONS_PATH: path.join(rt, 'decisions', 'items.jsonl'),
    }
    const setApi = (/** @type {string} */ auditDir) =>
      writePlist(env, root, api, {
        label: API_LABEL,
        programArgs: ['node', 'api.mjs'],
        workingDir: previous,
        envVars: {
          ...paths,
          TRADE_AUDIT_LOG_DIR: auditDir,
          DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
          STORAGE_LOCAL_DATA_DIR: path.join(rt, 'rehearsal-data'),
        },
      })
    setApi(paths.TRADE_AUDIT_LOG_DIR)
    writePlist(env, root, web, {
      label: WEB_LABEL,
      programArgs: ['node', 'web.mjs'],
      workingDir: previous,
      envVars: webProxyEnv(env),
    })
    for (const file of [api, web]) {
      fs.copyFileSync(file, path.join(backup, path.basename(file) + '.before'))
    }
    const plists = () => runPyMigrate(['plists', '--backup-dir', backup], env, root)
    for (const invalid of ['relative', path.join(previous, 'logs'), path.join(current, 'logs')]) {
      setApi(invalid)
      const before = fs.readFileSync(api)
      expect(plists().status).not.toBe(0)
      expect(fs.readFileSync(api)).toEqual(before)
      const rejected = path.join(backup, 'receipt-runtime-path-rejected.json')
      expect(JSON.parse(fs.readFileSync(rejected, 'utf8')).previous_path).toBe(invalid)
    }
    setApi(paths.TRADE_AUDIT_LOG_DIR)
    const audit = path.join(paths.TRADE_AUDIT_LOG_DIR, auditName)
    const metric = path.join(paths.STORAGE_DIVERGENCE_LOG_DIR, metricName)
    writeFile(audit, auditLine('existing').trimEnd())
    // 合法父目錄別名可以沿用，最終位置仍在隔離根內、releases 外。
    const realDir = path.join(rt, 'real-decisions')
    fs.mkdirSync(realDir)
    fs.symlinkSync(realDir, path.dirname(paths.PENDING_DECISIONS_PATH))
    writeFile(paths.PENDING_DECISIONS_PATH, decisionLine('existing'))
    writeFile(metric, metricLine('existing'))
    seedLegacy(previous, 'old')
    seedLegacy(release, 'target')
    // 固定版的拒收目錄不安全時，拒絕寫入、留下警告，仍套用新 plist。
    const rejectDir = path.join(rt, `rejected-logs-${SHA_V2}`)
    fs.appendFileSync(path.join(previous, legacyPending), '{"id":NaN}\n')
    fs.symlinkSync(previous, rejectDir)
    const partial = plists()
    expect(partial.status, partial.stderr).toBe(0)
    expect(partial.stderr).toContain('拒絕寫入符號連結目錄')
    const partialReceipt = JSON.parse(
      fs.readFileSync(path.join(backup, 'receipt-plists.json'), 'utf8')
    )
    expect(partialReceipt.runtime_warnings).toEqual([expect.stringContaining('拒絕寫入符號連結目錄')])
    expect(fs.existsSync(path.join(previous, 'pending-decisions.jsonl'))).toBe(false)
    expect(readPlist(env, root, api).WorkingDirectory).toBe(current)
    expect(fs.readlinkSync(current)).toBe(previous)
    fs.unlinkSync(rejectDir)
    const readBack = (/** @type {string[]} */ ids) => {
      const effective = readPlist(env, root, api).EnvironmentVariables
      expect(effective).toMatchObject(paths)
      const result = launchIsolatedChild(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
            import { readTradeAuditEntries } from './api/_lib/trade-audit.js'
            import { readPendingDecisionEvents } from './api/_lib/pending-decisions-store.js'
            import { collectDivergenceSummary } from './api/__diag/storage.js'
            process.chdir(process.env.EXPECTED_REPO_DIR)
            const audit = await readTradeAuditEntries({ portfolioId: 'me' })
            const events = await readPendingDecisionEvents()
            const metrics = collectDivergenceSummary({ now: new Date('2026-12-17T01:00:00Z') })
            console.log(JSON.stringify([
              audit.map(row => row.action).sort(),
              events.map(row => row.id).sort(),
              metrics.recent.map(row => row.store).sort(),
            ]))
          `,
        ],
        { env: { ...env, ...effective }, testRoot: root, cwd: REPO_ROOT, encoding: 'utf8' }
      )
      expect(result.status, result.stderr).toBe(0)
      const expected = [...ids].sort()
      expect(JSON.parse(result.stdout)).toEqual([expected, expected, expected])
    }
    for (let i = 0; i < 2; i++) {
      const result = plists()
      expect(result.status, result.stderr).toBe(0)
      const receipt = JSON.parse(fs.readFileSync(path.join(backup, 'receipt-plists.json'), 'utf8'))
      expect(receipt.runtime_warnings).toEqual([])
      expect(receipt.runtime_files).toContainEqual(
        expect.objectContaining({
          destination: fs.realpathSync(paths.PENDING_DECISIONS_PATH),
          rejected_lines: 1,
          rejected_appended: i === 0 ? 1 : 0,
        })
      )
      expect(fs.readFileSync(path.join(rejectDir, 'pending-decisions.jsonl'), 'utf8')).toBe(
        '{"id":NaN}\n'
      )
      readBack(['existing', 'old'])
    }
    expect(fs.readFileSync(audit, 'utf8')).toBe(auditLine('existing') + auditLine('old'))
    // link 也必須收走 plists 完成後舊版追加的尾端。
    seedLegacy(previous, 'late')
    for (let i = 0; i < 2; i++) {
      const result = link()
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readlinkSync(current)).toBe(release)
      readBack(['existing', 'old', 'late', 'target'])
    }
    seedLegacy(previous, 'rollback')
    for (let i = 0; i < 2; i++) {
      const result = runPyMigrate(['link', '--sha', SHA_V2], env, root)
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readlinkSync(current)).toBe(previous)
      expect(fs.existsSync(path.join(previous, 'coordination'))).toBe(false)
      expect(fs.readFileSync(path.join(rejectDir, 'pending-decisions.jsonl'), 'utf8')).toBe(
        '{"id":NaN}\n'
      )
      readBack(['existing', 'old', 'late', 'target', 'rollback'])
    }
  }, 60_000)

  it('PD-39 link warns about mixed current logs and imports a fixed version via an alias', () => {
    const { root, env, rt, release, previous, current, link } = rollbackFixture()
    const extra = path.join(previous, 'logs', 'extra.txt')
    writeFile(extra, 'leave in place')
    const alias = path.join(root, 'runtime-alias')
    fs.symlinkSync(rt, alias)
    const fixed = path.join(alias, 'releases', '3'.repeat(40))
    writeFile(path.join(fixed, 'logs', auditName), auditLine('fixed'))
    writePlist(env, root, path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`), {
      label: API_LABEL,
      programArgs: ['node', 'api.mjs'],
      workingDir: fixed,
    })

    const result = link()
    expect(result.status, result.stderr).toBe(0)
    expect(fs.readlinkSync(current)).toBe(release)
    expect(fs.readFileSync(extra, 'utf8')).toBe('leave in place')
    const receipt = JSON.parse(fs.readFileSync(path.join(rt, 'receipt-link-runtime.json'), 'utf8'))
    expect(receipt.runtime_warnings).toEqual([expect.stringContaining('current')])
    expect(receipt.runtime_warnings[0]).toContain(extra)
    expect(result.stderr).toContain(receipt.runtime_warnings[0])
    expect(fs.readFileSync(path.join(rt, 'logs', auditName), 'utf8')).toBe(auditLine('fixed'))
  }, 60_000)

  it('PD-39 link warns on pre-PD-39 trade audit and merges its logs on return', () => {
    const { root, env, rt, release, previous, current, logs } = rollbackFixture({ legacyAudit: true })
    buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })
    const backup = path.join(rt, 'migration-backups', 'legacy')
    fs.mkdirSync(backup, { recursive: true })
    const switchTo = (/** @type {string} */ sha) =>
      runPyMigrate(['link', '--sha', sha, '--backup-dir', backup], env, root)
    const receipt = () => JSON.parse(fs.readFileSync(path.join(backup, 'receipt-link.json'), 'utf8'))
    const dest = path.join(rt, 'logs', auditName)
    writeFile(dest, auditLine('existing'))
    const rollback = switchTo(SHA_V1)
    expect(rollback.status, rollback.stderr).toBe(0)
    expect(fs.readlinkSync(current)).toBe(release)
    const warning = '目標版早於 PD-39，交易紀錄會寫回 release 內；回到新版時由 link 併回'
    expect(rollback.stderr).toContain(warning)
    expect(receipt().runtime_warnings).toEqual([expect.stringContaining(warning)])
    expect(fs.existsSync(logs)).toBe(false)

    writeFile(path.join(logs, auditName), auditLine('during-rollback'))
    const restored = switchTo(SHA_V2)
    expect(restored.status, restored.stderr).toBe(0)
    expect(fs.readlinkSync(current)).toBe(previous)
    expect(restored.stderr).not.toContain(warning)
    expect(receipt().runtime_warnings).toEqual([])
    expect(fs.readFileSync(dest, 'utf8')).toBe(auditLine('existing') + auditLine('during-rollback'))
  }, 60_000)

  it('PD-39 recovers an interrupted merge from the archive without double appends', () => {
    const { rt, release, current, previous, link } = rollbackFixture()
    seedLegacy(release, 'first')
    seedLegacy(release, 'first')
    const original = auditLine('first') + auditLine('first')
    const outside = path.join(rt, 'sentinel')
    const dest = path.join(rt, 'logs', auditName)
    writeFile(outside, '{}\n')
    fs.mkdirSync(path.dirname(dest))
    fs.symlinkSync(outside, dest)
    expect(link().status).not.toBe(0)
    expect(fs.readlinkSync(current)).toBe(previous)
    expect(fs.readFileSync(outside, 'utf8')).toBe('{}\n')
    expect(fs.existsSync(path.join(release, 'logs'))).toBe(false)
    fs.unlinkSync(dest)
    for (let i = 0; i < 2; i++) {
      const result = link()
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readFileSync(dest, 'utf8')).toBe(original)
      expect(fs.readFileSync(path.join(rt, 'logs', metricName), 'utf8')).toBe(
        metricLine('first').repeat(2)
      )
      expect(fs.readFileSync(path.join(rt, 'pending-decisions.jsonl'), 'utf8')).toBe(
        decisionLine('first').repeat(2)
      )
    }
  }, 60_000)

  it('PD-39 refuses unrelated coordination files and linked inputs', () => {
    const { rt, release, current, previous, link } = rollbackFixture()
    const source = path.join(release, legacyPending)
    const extra = path.join(path.dirname(source), 'extra.txt')
    writeFile(source, decisionLine('old'))
    writeFile(extra, 'keep')
    expect(link().status).not.toBe(0)
    expect(fs.readFileSync(extra, 'utf8')).toBe('keep')
    fs.unlinkSync(extra)
    const elsewhere = path.join(rt, 'elsewhere')
    fs.renameSync(source, elsewhere)
    fs.symlinkSync(elsewhere, source)
    expect(link().status).not.toBe(0)
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe(decisionLine('old'))
    expect(fs.readlinkSync(current)).toBe(previous)
  }, 60_000)

  it('PD-39 link counts a torn destination tail without rewriting or rejecting it', () => {
    const { rt, release, logs, current, link } = rollbackFixture()
    const dest = path.join(rt, 'logs', auditName)
    const prefix = auditLine('existing') + '{"action":"partial'
    writeFile(dest, prefix)
    writeFile(path.join(logs, auditName), auditLine('existing') + auditLine('new'))
    const result = link()
    expect(result.status, result.stderr).toBe(0)
    expect(fs.readlinkSync(current)).toBe(release)
    expect(fs.readFileSync(dest, 'utf8')).toBe(prefix + '\n' + auditLine('new'))
    const receipt = JSON.parse(fs.readFileSync(path.join(rt, 'receipt-link-runtime.json'), 'utf8'))
    expect(receipt.runtime_files).toEqual([
      expect.objectContaining({
        destination: dest,
        destination_invalid_lines: 1,
        appended: 1,
        duplicates_skipped: 1,
        rejected_lines: 0,
        reject_file: null,
      }),
    ])
    expect(fs.existsSync(path.join(rt, `rejected-logs-${SHA_V1}`))).toBe(false)
  }, 60_000)

  it('PD-39 link preserves raw rejects privately and imports readable rows on both sides', () => {
    const { root, env, rt, release, logs, current } = rollbackFixture()
    const backup = path.join(rt, 'migration-backups', 'rejects')
    fs.mkdirSync(backup, { recursive: true })
    const bad = Buffer.concat([Buffer.from('not-json\r\n'), Buffer.from([0xff, 0x0a])])
    const tail = Buffer.from('{"truncated":')
    writeFile(path.join(logs, auditName), auditLine('first'))
    fs.appendFileSync(
      path.join(logs, auditName),
      Buffer.concat([bad, Buffer.from(auditLine('last')), tail])
    )
    const result = runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backup], env, root)
    expect(result.status, result.stderr).toBe(0)
    expect(fs.readlinkSync(current)).toBe(release)
    const receipt = JSON.parse(fs.readFileSync(path.join(backup, 'receipt-link.json'), 'utf8'))
    const reject = path.join(rt, `rejected-logs-${SHA_V1}`, auditName)
    expect(receipt.runtime_files).toEqual([
      expect.objectContaining({
        reject_file: reject,
        rejected_lines: 3,
        rejected_appended: 3,
        appended: 2,
        destination_invalid_lines: 0,
      }),
    ])
    expect(JSON.stringify(receipt) + result.stderr).not.toContain('not-json')
    expect(fs.statSync(reject).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(reject)).toEqual(Buffer.concat([bad, tail]))
    const dir = path.join(rt, 'logs')
    expect(fs.readFileSync(path.join(dir, auditName), 'utf8')).toBe(
      auditLine('first') + auditLine('last')
    )
    const reader = launchIsolatedChild(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import { readTradeAuditEntries } from './api/_lib/trade-audit.js'
          const entries = await readTradeAuditEntries({ portfolioId: 'me' })
          console.log(JSON.stringify(entries.map(row => row.action).sort()))
        `,
      ],
      { env: { ...env, TRADE_AUDIT_LOG_DIR: dir }, testRoot: root, cwd: REPO_ROOT, encoding: 'utf8' }
    )
    expect(reader.status, reader.stderr).toBe(0)
    expect(JSON.parse(reader.stdout)).toEqual(['first', 'last'])
  }, 60_000)

  it('PD-39 link appends new rejects once and preserves repeated bad lines on retries', () => {
    const { rt, release, current, previous, link } = rollbackFixture()
    const reject = path.join(rt, `rejected-logs-${SHA_V1}`, 'pending-decisions.jsonl')
    const broken = 'broken\n'.repeat(2)
    writeFile(path.join(release, legacyPending), broken + decisionLine('ok'))
    // 同樣的拒收目錄問題若出在目標版封存，必須拒絕切換。
    fs.symlinkSync(previous, path.dirname(reject))
    const blocked = link()
    expect(blocked.status).not.toBe(0)
    expect(blocked.stderr).toContain('拒絕寫入符號連結目錄')
    expect(fs.readlinkSync(current)).toBe(previous)
    expect(fs.existsSync(path.join(previous, 'pending-decisions.jsonl'))).toBe(false)
    fs.unlinkSync(path.dirname(reject))
    for (const added of [2, 0, 0]) {
      const result = link()
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readlinkSync(current)).toBe(release)
      const receipt = JSON.parse(fs.readFileSync(path.join(rt, 'receipt-link-runtime.json'), 'utf8'))
      expect(receipt.runtime_files[0]).toMatchObject({
        rejected_lines: 2,
        rejected_appended: added,
        reject_file: reject,
      })
      expect(fs.readFileSync(reject, 'utf8')).toBe(broken)
      expect(fs.readFileSync(path.join(rt, 'pending-decisions.jsonl'), 'utf8')).toBe(
        decisionLine('ok')
      )
    }
    const inode = fs.statSync(reject).ino
    writeFile(path.join(release, legacyPending), '[]\n')
    expect(link().status).toBe(0)
    expect(link().status).toBe(0)
    expect(fs.statSync(reject).ino).toBe(inode)
    expect(fs.readFileSync(reject, 'utf8')).toBe(broken + '[]\n')
  }, 60_000)

  it('PD-39 trade audit respects explicit root, absolute override and workspace fallback', () => {
    const root = makeTempDir('pd-mig-audit-path-')
    const env = buildIsolatedEnv(root)
    const fallback = path.join(root, 'workspace')
    const override = path.join(root, 'override')
    writeFile(path.join(fallback, 'logs', auditName), '{}\n')
    writeFile(path.join(override, auditName), '{}\n')
    const result = launchIsolatedChild(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import assert from 'node:assert/strict'
          import { getTradeAuditLogPath, listTradeAuditLogPaths } from './api/_lib/trade-audit.js'
          const now = new Date('2026-12-17T01:00:00Z')
          const fallback = process.env.WORKSPACE_ROOT + '/logs/${auditName}'
          const override = process.env.OVERRIDE + '/${auditName}'
          assert.equal(getTradeAuditLogPath(now), fallback)
          assert.deepEqual(await listTradeAuditLogPaths(), [fallback])
          process.env.TRADE_AUDIT_LOG_DIR = process.env.OVERRIDE
          assert.equal(getTradeAuditLogPath(now), override)
          assert.deepEqual(await listTradeAuditLogPaths(), [override])
          assert.deepEqual(await listTradeAuditLogPaths({ root: process.env.WORKSPACE_ROOT }), [fallback])
          process.env.TRADE_AUDIT_LOG_DIR = 'relative'
          assert.throws(() => getTradeAuditLogPath(now), /absolute/)
          await assert.rejects(listTradeAuditLogPaths(), /absolute/)
        `,
      ],
      {
        env: { ...env, WORKSPACE_ROOT: fallback, OVERRIDE: override },
        testRoot: root,
        cwd: REPO_ROOT,
        encoding: 'utf8',
      }
    )
    expect(result.status, result.stderr).toBe(0)
  })

  it.each(['symlink', 'file-link', 'hard-link', 'nested', 'mixed', 'file', 'hidden', 'empty'])(
    'PD-39 link refuses unsafe logs (%s) without moving them',
    (kind) => {
      const { rt, logs, current, previous, link } = rollbackFixture()
      const outside = path.join(rt, 'outside', 'test.jsonl')
      writeFile(outside, '{}\n')
      if (kind === 'symlink') fs.symlinkSync(path.dirname(outside), logs)
      else if (kind === 'file') writeFile(logs, '{}\n')
      else if (kind === 'empty') fs.mkdirSync(logs)
      else {
        writeFile(path.join(logs, 'ok.jsonl'), '{}\n')
        const entry = path.join(logs, 'bad.jsonl')
        if (kind === 'file-link') fs.symlinkSync(outside, entry)
        if (kind === 'hard-link') fs.linkSync(outside, entry)
        if (kind === 'nested') fs.mkdirSync(entry)
        if (kind === 'hidden') writeFile(path.join(logs, '.hidden.jsonl'), '{}\n')
        if (kind === 'mixed') writeFile(path.join(logs, 'extra.txt'), 'unexpected')
      }
      const inode = fs.lstatSync(logs).ino
      expect(link().status).not.toBe(0)
      expect(fs.lstatSync(logs).ino).toBe(inode)
      expect(fs.readlinkSync(current)).toBe(previous)
      expect(fs.readFileSync(outside, 'utf8')).toBe('{}\n')
    },
    60_000
  )

  it('enforces launchIsolatedChild safety gate (refusals, timeout/SIGKILL, zero raw spawn/exec in source, and helper mutation red/green)', () => {
    const root = makeTempDir('pd-mig-gate-helper-')
    const goodEnv = buildIsolatedEnv(root)
    let spyCalls = 0
    /** @type {any} */
    let lastSpyOpts = null
    const spySync = /** @type {typeof _rawSpawnSync} */ (
      (_cmd, _args, spawnOpts) => {
        spyCalls += 1
        lastSpyOpts = spawnOpts
        return /** @type {any} */ ({ status: 0, stdout: '', stderr: '' })
      }
    )

    // Good env -> passes helper and invokes injected spawnSync with bounded timeout and SIGKILL
    launchIsolatedChild(PYTHON_BIN, ['--version'], {
      env: goodEnv,
      testRoot: root,
      _spawnSyncImpl: spySync,
    })
    expect(spyCalls).toBe(1)
    expect(lastSpyOpts?.timeout).toBe(DEFAULT_CHILD_TIMEOUT_MS)
    expect(lastSpyOpts?.timeout).toBeLessThan(60_000)
    expect(lastSpyOpts?.killSignal).toBe('SIGKILL')

    // PR #10 R2 Fix 5: ETIMEDOUT must throw (never treated as an expected non-zero exit)
    const timeoutSpy = /** @type {typeof _rawSpawnSync} */ (
      () =>
        /** @type {any} */ ({
          status: null,
          signal: 'SIGKILL',
          stdout: '',
          stderr: '',
          error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
        })
    )
    expect(() =>
      launchIsolatedChild(PYTHON_BIN, ['--version'], {
        env: goodEnv,
        testRoot: root,
        timeout: 1234,
        _spawnSyncImpl: timeoutSpy,
      })
    ).toThrow(/timed out after 1234ms/)

    // Real isolated child hitting short timeout is killed with SIGKILL and throws
    expect(() =>
      launchIsolatedChild(PYTHON_BIN, ['-IB', '-c', 'import time; time.sleep(10)'], {
        env: goodEnv,
        testRoot: root,
        timeout: 250,
      })
    ).toThrow(/timed out after 250ms/)

    // Missing core var, real HOME, prod path, real cd_puller, system/outside paths, symlinks escaping testRoot, remote URL, prod port/label -> all refuse with 0 spawns
    const outsideRoot = makeTempDir('pd-mig-outside-')
    const outsideFakeLaunchctl = path.join(outsideRoot, 'real-launchctl')
    fs.writeFileSync(outsideFakeLaunchctl, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const outsideSymlinkLaunchctl = path.join(outsideRoot, 'link-launchctl')
    fs.symlinkSync(outsideFakeLaunchctl, outsideSymlinkLaunchctl)
    const insideEscapeLaunchctl = path.join(root, 'escape-launchctl')
    fs.symlinkSync(outsideFakeLaunchctl, insideEscapeLaunchctl)
    const insideEscapeRt = path.join(root, 'escape-rt')
    fs.symlinkSync(outsideRoot, insideEscapeRt)

    /** @type {Array<[string, Record<string, string>, RegExp]>} */
    const badEnvs = [
      [
        'missing PD_MIG_RT',
        (() => {
          const e = { ...goodEnv }
          delete e.PD_MIG_RT
          return e
        })(),
        /PD_MIG_RT/,
      ],
      ['real HOME', { ...goodEnv, HOME: os.homedir() }, /HOME=/],
      [
        'subdir under real HOME',
        { ...goodEnv, HOME: path.join(os.homedir(), 'tmp-leak') },
        /HOME=/,
      ],
      [
        'prod PD_MIG_RT',
        { ...goodEnv, PD_MIG_RT: '/Volumes/JCV-Projects/runtime/portfolio-dashboard' },
        /PD_MIG_RT/,
      ],
      [
        'prod PD_MIG_CD_ROOT',
        { ...goodEnv, PD_MIG_CD_ROOT: '/Volumes/JCV-Projects/runtime/_cd' },
        /PD_MIG_CD_ROOT/,
      ],
      [
        'prod PD_MIG_CD_PULLER_DIR',
        {
          ...goodEnv,
          PD_MIG_CD_PULLER_DIR: '/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current',
        },
        /PD_MIG_CD_PULLER_DIR/,
      ],
      [
        'real user overlay file',
        {
          ...goodEnv,
          PD_MIG_OVERLAY_FILE: path.join(
            os.homedir(),
            '.config',
            'jcv',
            'portfolio-dashboard',
            'private-overlay.json'
          ),
        },
        /PD_MIG_OVERLAY_FILE/,
      ],
      [
        'real LaunchAgents dir',
        {
          ...goodEnv,
          PD_MIG_LAUNCH_AGENTS_DIR: path.join(os.homedir(), 'Library', 'LaunchAgents'),
        },
        /PD_MIG_LAUNCH_AGENTS_DIR/,
      ],
      [
        'system /bin/launchctl',
        { ...goodEnv, PD_MIG_LAUNCHCTL_BIN: '/bin/launchctl' },
        /PD_MIG_LAUNCHCTL_BIN/,
      ],
      [
        'symlink outside testRoot pointing to fake launchctl',
        { ...goodEnv, PD_MIG_LAUNCHCTL_BIN: outsideSymlinkLaunchctl },
        /PD_MIG_LAUNCHCTL_BIN/,
      ],
      [
        'symlink inside testRoot escaping to outside launchctl',
        { ...goodEnv, PD_MIG_LAUNCHCTL_BIN: insideEscapeLaunchctl },
        /PD_MIG_LAUNCHCTL_BIN/,
      ],
      [
        'symlink inside testRoot escaping to outside RT',
        { ...goodEnv, PD_MIG_RT: insideEscapeRt },
        /PD_MIG_RT/,
      ],
      [
        'remote PD_MIG_MIRROR_URL',
        { ...goodEnv, PD_MIG_MIRROR_URL: 'https://github.com/qw2811569/portfolio-dashboard.git' },
        /PD_MIG_MIRROR_URL/,
      ],
      ['prod API port 3000', { ...goodEnv, PD_MIG_API_PORT: '3000' }, /PD_MIG_API_PORT/],
      ['prod API label', { ...goodEnv, PD_MIG_API_LABEL: 'local.jcv.pd-api' }, /PD_MIG_API_LABEL/],
    ]
    const callsBeforeBad = spyCalls
    for (const [caseName, badEnv, expectedVarRe] of badEnvs) {
      let caught = null
      try {
        launchIsolatedChild(PYTHON_BIN, ['--version'], {
          env: badEnv,
          testRoot: root,
          _spawnSyncImpl: spySync,
        })
      } catch (err) {
        caught = err
      }
      expect(caught, `badEnvs case "${caseName}" should throw`).toBeInstanceOf(Error)
      expect(caught.message, `badEnvs case "${caseName}"`).toMatch(/Unsafe child/)
      expect(
        caught.message,
        `badEnvs case "${caseName}" should mention offending variable`
      ).toMatch(expectedVarRe)
    }
    expect(spyCalls).toBe(callsBeforeBad)

    // Source scan: zero bypassing spawn/exec/fork or direct child_process usage outside launchIsolatedChild
    const src = fs.readFileSync(TEST_FILE_PATH, 'utf8')
    const cpImportMatches = src.match(/from\s+['"](?:node:)?child_process['"]/gu) ?? []
    expect(cpImportMatches).toHaveLength(1)
    const gatewayStart = src.indexOf('function launchIsolatedChild(')
    const gatewayEnd = src.indexOf('\n/** @param', gatewayStart)
    expect(gatewayStart).toBeGreaterThan(0)
    expect(gatewayEnd).toBeGreaterThan(gatewayStart)
    const outsideGateway = src.slice(0, gatewayStart) + src.slice(gatewayEnd)
    const forbiddenCallNames = [
      'exec' + 'FileSync',
      'exec' + 'File',
      'exec' + 'Sync',
      'spawn' + 'Sync',
      'spawn',
      '_raw' + 'SpawnSync',
      '_raw' + 'Spawn',
    ]
    const callRe = new RegExp(`\\b(?:${forbiddenCallNames.join('|')})\\s*\\(`, 'u')
    expect(callRe.exec(outsideGateway)).toBeNull()
    expect(src).not.toMatch(/\brequire\s*\(\s*['"](?:node:)?child_process['"]\s*\)/u)

    // Helper mutation red/green: disable HOME guard inside assertSafeTestChildEnv -> must turn RED
    const helperStart = src.indexOf('function assertSafeTestChildEnv(')
    const helperBody = src.slice(helperStart, gatewayStart)
    const targetCondRe =
      /!homeVal\s*\|\|\s*!isInsideResolved\(homeReal,\s*rootReal\)\s*\|\|\s*isInsideResolved\(homeReal,\s*REAL_USER_HOME\)/u
    expect(targetCondRe.test(helperBody)).toBe(true)
    const mutHelperBody = helperBody.replace(targetCondRe, 'false')
    const compileMut = new Function(
      'fs',
      'path',
      'os',
      'REAL_USER_HOME',
      'FORBIDDEN_PROD_RUNTIME',
      'ALLOWED_TOOLCHAIN_ROOT',
      'CORE_VAR_NAMES',
      'ISOLATED_PATH_VARS',
      'resolveRealWithNonexistentTail',
      'isInsideResolved',
      `${mutHelperBody}; return assertSafeTestChildEnv;`
    )
    const mutAssert = compileMut(
      fs,
      path,
      os,
      REAL_USER_HOME,
      FORBIDDEN_PROD_RUNTIME,
      ALLOWED_TOOLCHAIN_ROOT,
      CORE_VAR_NAMES,
      ISOLATED_PATH_VARS,
      resolveRealWithNonexistentTail,
      isInsideResolved
    )
    const realHomeLeakEnv = { ...goodEnv, HOME: os.homedir() }
    expect(() => assertSafeTestChildEnv(realHomeLeakEnv, root)).toThrow(/Unsafe child env HOME/) // GREEN
    expect(() => mutAssert(realHomeLeakEnv, root)).not.toThrow() // RED
  }, 60_000)

  it('enforces prod consent, partial-var abort, path/port/label guards, and real-launchctl 3-part rule via pure functions', () => {
    const root = makeTempDir('pd-mig-guards-')
    const env = buildIsolatedEnv(root, { apiPort: 18500, webPort: 18502 })

    const pyPureGuards = `
import importlib.util, os
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

fake_home = ${JSON.stringify(env.HOME)}
prod_env = {"HOME": fake_home, "PATH": "/usr/bin:/bin"}

# 1. Prod mode without --i-have-owner-consent must abort cleanly (pure function, zero CLI execution)
try:
    mod.validate_runtime_config(prod_env, has_owner_consent=False)
    raise AssertionError("expected consent failure")
except mod.MigrateError as exc:
    assert "--i-have-owner-consent" in str(exc), str(exc)

cfg_prod = mod.validate_runtime_config(prod_env, has_owner_consent=True)
assert cfg_prod["mode"] == "prod"

# 2. Partial variables & unknown PD_MIG_* vars
partial1 = dict(prod_env, PD_MIG_RT=${JSON.stringify(env.PD_MIG_RT)})
try:
    mod.validate_runtime_config(partial1)
    raise AssertionError("expected 1/8 failure")
except mod.MigrateError as exc:
    assert "排練變數只設了一部分" in str(exc), str(exc)

rehearsal_base = {
    "HOME": fake_home,
    "PATH": "/usr/bin:/bin",
    "PD_MIG_RT": ${JSON.stringify(env.PD_MIG_RT)},
    "PD_MIG_CD_ROOT": ${JSON.stringify(env.PD_MIG_CD_ROOT)},
    "PD_MIG_LAUNCH_AGENTS_DIR": ${JSON.stringify(env.PD_MIG_LAUNCH_AGENTS_DIR)},
    "PD_MIG_API_LABEL": "local.jcv.pd-api.rehearsal",
    "PD_MIG_WEB_LABEL": "com.portfolio.local-server.rehearsal",
    "PD_MIG_API_PORT": "18500",
    "PD_MIG_WEB_PORT": "18502",
    "PD_MIG_LAUNCHCTL_BIN": ${JSON.stringify(env.PD_MIG_LAUNCHCTL_BIN)},
}
missing_one = dict(rehearsal_base)
del missing_one["PD_MIG_LAUNCHCTL_BIN"]
try:
    mod.validate_runtime_config(missing_one)
    raise AssertionError("expected 7/8 failure")
except mod.MigrateError as exc:
    assert "排練變數只設了一部分" in str(exc), str(exc)

try:
    mod.validate_runtime_config(dict(prod_env, PD_MIG_WEB_HOST="127.0.0.1"))
    raise AssertionError("expected 0/8 + aux failure")
except mod.MigrateError as exc:
    assert "排練變數只設了一部分" in str(exc), str(exc)

try:
    mod.validate_runtime_config(dict(prod_env, PD_MIG_UNKNOWN_TYPO="/tmp/x"))
    raise AssertionError("expected unknown var failure")
except mod.MigrateError as exc:
    assert "未知的 PD_MIG_*" in str(exc), str(exc)

# 3. Rehearsal leak / bypass attempts
real_home = ${JSON.stringify(REAL_USER_HOME)}
bad_cases = [
    ({"PD_MIG_RT": "/Volumes/JCV-Projects/runtime/./portfolio-dashboard"}, "不得指向正式路徑"),
    ({"PD_MIG_RT": "/Volumes/JCV-Projects/runtime"}, "不得指向正式路徑"),
    ({"PD_MIG_CD_ROOT": "/Volumes/JCV-Projects/runtime/_cd"}, "不得指向正式路徑"),
    ({"PD_MIG_LAUNCH_AGENTS_DIR": os.path.join(real_home, "Library", "LaunchAgents")}, "不得指向正式路徑"),
    ({"PD_MIG_BACKUP_BASE": os.path.join(real_home, "Library", "Logs", "pd-cd-migration-backups")}, "不得指向正式路徑"),
    ({"PD_MIG_OVERLAY_FILE": os.path.join(real_home, ".config", "jcv", "portfolio-dashboard", "private-overlay.json")}, "不得指向正式路徑"),
    ({"PD_MIG_API_LABEL": "com.portfolio.local-server", "PD_MIG_WEB_LABEL": "local.jcv.pd-api"}, "指回正式值"),
    ({"PD_MIG_API_PORT": "3000"}, "指回正式埠"),
    ({"PD_MIG_WEB_PORT": "3002"}, "指回正式埠"),
    ({"PD_MIG_WEB_PORT": "18500"}, "不得相同"),
    ({"PD_MIG_STORAGE_LOCAL_DATA_DIR": "/Volumes/JCV-Projects/runtime/portfolio-dashboard/state"}, "必須位於隔離根目錄"),
    ({"PD_MIG_LAUNCHCTL_BIN": "/bin/launchctl"}, "禁止使用系統 /bin/launchctl"),
    ({"PD_MIG_LAUNCHCTL_BIN": "//bin/launchctl"}, "禁止使用系統 /bin/launchctl"),
]
for override, expected_msg in bad_cases:
    cand = dict(rehearsal_base)
    cand.update(override)
    cand["HOME"] = real_home
    try:
        mod.validate_runtime_config(cand)
        raise AssertionError(f"expected guard failure for {override}")
    except mod.MigrateError as exc:
        assert expected_msg in str(exc), f"{override}: {exc}"

# 4. Requirement 4: real /bin/launchctl allowed ONLY when all 3 conditions hold
lctl_base = dict(rehearsal_base, HOME=real_home, PD_MIG_LAUNCHCTL_BIN="/bin/launchctl", PD_MIG_REHEARSAL_REAL_LAUNCHCTL="1")
assert mod.validate_runtime_config(lctl_base)["mode"] == "rehearsal"

b1 = dict(lctl_base); del b1["PD_MIG_REHEARSAL_REAL_LAUNCHCTL"]
b2 = dict(lctl_base, PD_MIG_WEB_LABEL="com.portfolio.local-server.test")
b3 = dict(lctl_base, PD_MIG_LAUNCH_AGENTS_DIR=os.path.join(real_home, "Library", "LaunchAgents", "sub"))
for bad in (b1, b2, b3):
    try:
        mod.validate_runtime_config(bad)
        raise AssertionError("expected 3-part real launchctl guard failure")
    except mod.MigrateError:
        pass
print("PURE_GUARDS_OK")
`
    const res = runPyEval(env, root, pyPureGuards)
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('PURE_GUARDS_OK')
  }, 60_000)

  it('refuses to write when cd.lock is held and preserves unrelated repos in state.json', async () => {
    const root = makeTempDir('pd-mig-lock-')
    const env0 = buildIsolatedEnv(root, { apiPort: 18600, webPort: 18602 })
    const { origin, c1 } = initLocalOrigin(root, env0)
    const env = { ...env0, PD_MIG_MIRROR_URL: origin }

    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    fs.symlinkSync(relV1, path.join(rt, 'current'))

    // Pre-populate state.json and registry.json with unrelated repos/components
    const statePath = path.join(cdRoot, 'state.json')
    const initialState = {
      schema: 'jcv.cd-state/v1',
      repos: { 'qw2811569/other-repo': { last_completed_sha: '9'.repeat(40) } },
      components: { 'other-comp': { repo: 'qw2811569/other-repo', current_sha: '9'.repeat(40) } },
    }
    writeFile(statePath, JSON.stringify(initialState, null, 2) + '\n', 0o600)

    const regPath = path.join(cdRoot, 'registry.json')
    const initialReg = {
      schema: 'jcv.cd-registry/v1',
      cd_root: cdRoot,
      repos: [
        { repo: 'qw2811569/other-repo', enabled: true },
        {
          repo: 'qw2811569/portfolio-dashboard',
          release_branch: 'main',
          git_url: origin,
          enabled: true,
        },
      ],
    }
    writeFile(regPath, JSON.stringify(initialReg, null, 2) + '\n', 0o644)

    const backupDir = path.join(rt, 'migration-backups', 'bkp1')
    writeFile(
      path.join(backupDir, 'receipt-backup.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'backup',
        ok: true,
        mode: 'rehearsal',
        old_sha: OLD_SHA,
      }) + '\n',
      0o600
    )
    writeFile(
      path.join(backupDir, 'receipt-reload.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'reload',
        ok: true,
        mode: 'rehearsal',
      }) + '\n',
      0o600
    )
    writePlist(env, root, path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(env, root, path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs', '--host', '127.0.0.1'],
      workingDir: relOld,
    })

    // Hold cd.lock exclusively from a child Python process via launchIsolatedChild
    const lockPath = path.join(cdRoot, 'cd.lock')
    const locker = launchIsolatedChild(
      PYTHON_BIN,
      [
        '-IB',
        '-c',
        `import fcntl, os, sys, time
fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX)
sys.stdout.write("LOCKED\\n"); sys.stdout.flush()
time.sleep(30)`,
        lockPath,
      ],
      { env, testRoot: root, mode: 'async', stdio: ['ignore', 'pipe', 'pipe'] }
    )
    cleanups.push(() => {
      try {
        locker.kill('SIGKILL')
      } catch {
        // ignore
      }
    })
    await new Promise((resolve, reject) => {
      let buf = ''
      locker.stdout.setEncoding('utf8').on('data', (chunk) => {
        buf += chunk
        if (buf.includes('LOCKED')) resolve(undefined)
      })
      locker.once('exit', (code) => reject(new Error(`locker exited early (${code})`)))
    })

    // While lock is held: mirror, seed-state (when PD disabled in reg or lock held), registry --disable, and restore MUST fail
    const rMirror = runPyMigrate(['mirror', '--sha', c1], env, root)
    expect(rMirror.status).not.toBe(0)
    expect(rMirror.stderr).toContain('cd.lock')

    const rRegBusy = runPyMigrate(['registry', '--disable', '--backup-dir', backupDir], env, root)
    expect(rRegBusy.status).not.toBe(0)
    expect(rRegBusy.stderr).toContain('cd.lock')
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8'))).toEqual(initialReg)

    const rRestoreBusy = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--lock-wait-sec',
        '1',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rRestoreBusy.status).not.toBe(0)
    expect(rRestoreBusy.stderr).toContain('cd.lock')
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8'))).toEqual(initialReg)

    // Release lock and disable PD -> seed-state must update PD while preserving other-repo and other-comp
    locker.kill('SIGKILL')
    await new Promise((resolve) => locker.once('exit', () => resolve(undefined)))
    expect(
      runPyMigrate(['registry', '--disable', '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    const rSeedOk = runPyMigrate(
      ['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rSeedOk.status).toBe(0)
    const afterState = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    expect(afterState.repos['qw2811569/other-repo']).toEqual(
      initialState.repos['qw2811569/other-repo']
    )
    expect(afterState.components['other-comp']).toEqual(initialState.components['other-comp'])
    expect(afterState.repos['qw2811569/portfolio-dashboard'].last_completed_sha).toBe(SHA_V1)
    expect(afterState.components['pd-web'].current_sha).toBe(SHA_V1)
  }, 60_000)

  it('aborts backup if archive destination exists, enforces plist preconditions/3-key removal/M1 isolation', async () => {
    const root = makeTempDir('pd-mig-plists-')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    writeFile(fakeLctl, '#!/bin/sh\nexit 0\n', 0o755)
    const env = makeRehearsalEnv(root, {
      apiPort: 18700,
      webPort: 18702,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })
    const rt = env.PD_MIG_RT
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })

    // Registry disabled required for link under Item 6
    writeFile(
      path.join(env.PD_MIG_CD_ROOT, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n'
    )

    // Tampered SHA256SUMS -> link MUST refuse
    const sumsPath = path.join(relV1, 'SHA256SUMS')
    const origSums = fs.readFileSync(sumsPath, 'utf8')
    fs.writeFileSync(
      sumsPath,
      origSums
        .replace('dist/index.html', 'dist/index.html')
        .replace(/^[0-9a-f]{64}/m, '0'.repeat(64))
    )
    const rBadLink = runPyMigrate(['link', '--sha', SHA_V1], env, root)
    expect(rBadLink.status).not.toBe(0)
    fs.writeFileSync(sumsPath, origSums)

    // Preconditions: plists without current symlink fails
    const backupDir = path.join(rt, 'migration-backups', 'bkp1')
    writeFile(
      path.join(backupDir, 'receipt-backup.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'backup',
        ok: true,
        mode: 'rehearsal',
        old_sha: SHA_V1,
      }) + '\n',
      0o600
    )
    writePlist(env, root, path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relV1,
    })
    writePlist(env, root, path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relV1,
    })
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).not.toBe(0)

    // Valid link -> current points to relV1
    const rGoodLink = runPyMigrate(['link', '--sha', SHA_V1], env, root)
    expect(rGoodLink.status).toBe(0)

    // M1: prod STORAGE_LOCAL_DATA_DIR in plist must fail closed BEFORE writing
    const apiPlistPath = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlistPath = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    // PD-32: the path is configured before the owner sets the password.
    const loginFile = path.join(rt, 'rehearsal-env', 'login-podcast.json')
    writePlist(env, root, apiPlistPath, {
      label: API_LABEL,
      programArgs: ['node', '/old/scripts/vercel-api-server.mjs'],
      workingDir: '/old',
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        PORT: '3000',
        CUSTOM_KEEP_KEY: 'keep_me',
        DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
        STORAGE_LOCAL_DATA_DIR: '/Volumes/JCV-Projects/runtime/portfolio-dashboard/state',
      },
    })
    writePlist(env, root, webPlistPath, {
      label: WEB_LABEL,
      programArgs: [
        'node',
        '/old/scripts/local-preview-server.mjs',
        'serve',
        '--root',
        '/old/dist',
        '--port',
        '3002',
      ],
      workingDir: '/old',
      envVars: { PD_PREVIEW_LOGIN_FILE: loginFile },
    })
    const rBadDataDir = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(rBadDataDir.status).not.toBe(0)
    expect(rBadDataDir.stderr).toContain('不在隔離根目錄')
    // Ensure plist was NOT modified on rejection
    expect(readPlist(env, root, apiPlistPath).EnvironmentVariables.APP_BUILD_SHA).toBe(OLD_SHA)

    // Fix STORAGE_LOCAL_DATA_DIR inside RT -> plists removes all 3 keys, rewrites PORT, preserves CUSTOM_KEEP_KEY
    writePlist(env, root, apiPlistPath, {
      label: API_LABEL,
      programArgs: ['node', '/old/scripts/vercel-api-server.mjs'],
      workingDir: '/old',
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        PORT: '3000',
        CUSTOM_KEEP_KEY: 'keep_me',
        DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
        STORAGE_LOCAL_DATA_DIR: path.join(rt, 'rehearsal-data'),
      },
    })
    fs.chmodSync(apiPlistPath, 0o600)
    fs.chmodSync(webPlistPath, 0o640)
    // PD-31 第 5 輪：current 的 release 有 3002 轉接功能，舊 Web plist 沒有轉接設定 → plists 中止、不寫檔
    const webBeforeNoProxy = fs.readFileSync(webPlistPath)
    const rPlistsNoProxy = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(rPlistsNoProxy.status).not.toBe(0)
    expect(rPlistsNoProxy.stderr).toContain('Web plist 沒有轉接設定')
    expect(fs.readFileSync(webPlistPath).equals(webBeforeNoProxy)).toBe(true)
    // 只給一個檔 → 中止
    const proxyFiles = webProxyEnv(env)
    const rPlistsHalf = runPyMigrate(
      [
        'plists',
        '--backup-dir',
        backupDir,
        '--web-htpasswd-file',
        proxyFiles.PD_PREVIEW_HTPASSWD_FILE,
      ],
      env,
      root
    )
    expect(rPlistsHalf.status).not.toBe(0)
    expect(rPlistsHalf.stderr).toContain('須一起給')
    // 補上轉接設定的更新流程：寫進 Web plist 環境變數，ProgramArguments 照舊指向 current、只聽本機
    const rPlistsOk = runPyMigrate(
      [
        'plists',
        '--backup-dir',
        backupDir,
        '--web-htpasswd-file',
        proxyFiles.PD_PREVIEW_HTPASSWD_FILE,
        '--web-proxy-secret-file',
        proxyFiles.PD_PREVIEW_PROXY_SECRET_FILE,
      ],
      env,
      root
    )
    expect(rPlistsOk.status, rPlistsOk.stderr).toBe(0)
    const webAfter = readPlist(env, root, webPlistPath)
    expect(webAfter.EnvironmentVariables).toMatchObject(proxyFiles)
    expect(webAfter.EnvironmentVariables.PD_PREVIEW_LOGIN_FILE).toBe(loginFile)
    expect(fs.existsSync(loginFile)).toBe(false)
    expect(webAfter.ProgramArguments.slice(1)).toEqual([
      path.join(rt, 'current', 'scripts', 'local-preview-server.mjs'),
      'serve',
      '--root',
      path.join(rt, 'current', 'dist'),
      '--port',
      env.PD_MIG_WEB_PORT,
      '--host',
      '127.0.0.1',
    ])
    // 已指向 current 的 plist 可重跑同一流程（保留 current、設定不變）
    expect(
      runPyMigrate(
        [
          'plists',
          '--backup-dir',
          backupDir,
          '--web-htpasswd-file',
          proxyFiles.PD_PREVIEW_HTPASSWD_FILE,
          '--web-proxy-secret-file',
          proxyFiles.PD_PREVIEW_PROXY_SECRET_FILE,
        ],
        env,
        root
      ).status
    ).toBe(0)
    expect(readPlist(env, root, webPlistPath)).toEqual(webAfter)
    expect(fs.statSync(apiPlistPath).mode & 0o777).toBe(0o600)
    expect(fs.statSync(webPlistPath).mode & 0o777).toBe(0o640)
    const apiAfter = readPlist(env, root, apiPlistPath)
    expect(apiAfter.EnvironmentVariables.APP_BUILD_SHA).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.GIT_SHA).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.APP_OVERLAY_DIGEST).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.PORT).toBe('18700')
    expect(apiAfter.EnvironmentVariables.EXPECTED_REPO_DIR).toBe(path.join(rt, 'current'))
    expect(apiAfter.EnvironmentVariables.LOAD_LOCAL_DOTENV).toBe('1')
    expect(apiAfter.EnvironmentVariables.CUSTOM_KEEP_KEY).toBe('keep_me')
    const logDir = apiAfter.EnvironmentVariables.STORAGE_DIVERGENCE_LOG_DIR
    expect(logDir).toBe(path.join(rt, 'logs'))
    expect(path.isAbsolute(logDir)).toBe(true)
    expect(isInsideResolved(logDir, path.join(rt, 'releases'))).toBe(false)
    expect(apiAfter.EnvironmentVariables.WORKSPACE_ROOT).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.TRADE_AUDIT_LOG_DIR).toBe(logDir)
    const pending = path.join(rt, 'pending-decisions.jsonl')
    expect(apiAfter.EnvironmentVariables.PENDING_DECISIONS_PATH).toBe(pending)
    fs.symlinkSync(relV1, logDir)
    const unsafe = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(unsafe.status).not.toBe(0)
    expect(unsafe.stderr).toContain('拒絕不安全的日誌目錄')
    expect(readPlist(env, root, apiPlistPath)).toEqual(apiAfter)
    fs.unlinkSync(logDir)

    // 真正用生成的設定跑三個 store，另起程序讀回，再以原本的校驗碼驗證 release。
    // 演練版 portfolio-policy 只有簽章替身，交易紀錄需用實際的 portfolio id 解析器。
    const tradeModule = pathToFileURL(path.join(REPO_ROOT, 'api/_lib/trade-audit.js')).href
    const runStore = (/** @type {string} */ code) =>
      launchIsolatedChild(process.execPath, ['--input-type=module', '-e', code], {
        env: { ...env, ...apiAfter.EnvironmentVariables },
        testRoot: root,
        cwd: relV1,
        encoding: 'utf8',
      })
    const writer = runStore(`
      import { appendStorageDivergenceMetric } from './api/_lib/storage-divergence-log.js'
      import { appendTradeAuditEntry } from ${JSON.stringify(tradeModule)}
      import { appendPendingDecision, appendPendingDecisionAnswer } from './api/_lib/pending-decisions-store.js'
      const ts = '2026-12-17T01:00:00Z'
      await appendStorageDivergenceMetric({ test: true }, { now: new Date(ts) })
      await appendTradeAuditEntry({ ts, portfolioId: 'me', before: {}, after: {}, disclaimerAckedAt: ts })
      await appendPendingDecision({ id: 'test', question: '?', options: [{ label: 'a' }, { label: 'b' }] })
      await appendPendingDecisionAnswer('test', { answer: 'A' })
    `)
    expect(writer.status, writer.stderr).toBe(0)
    expect(fs.existsSync(path.join(logDir, 'storage-divergence-2026-12.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(logDir, 'trade-audit-2026-12.jsonl'))).toBe(true)
    expect(fs.existsSync(pending)).toBe(true)
    const reader = runStore(`
      import { readTradeAuditEntries } from ${JSON.stringify(tradeModule)}
      import { readPendingDecisionEvents } from './api/_lib/pending-decisions-store.js'
      const audit = await readTradeAuditEntries({ portfolioId: 'me' })
      const events = await readPendingDecisionEvents()
      console.log(JSON.stringify([audit.length, events.at(-1).answer]))
    `)
    expect(reader.status, reader.stderr).toBe(0)
    expect(JSON.parse(reader.stdout)).toEqual([1, 'A'])
    expect(fs.existsSync(path.join(relV1, 'logs'))).toBe(false)
    const relink = runPyMigrate(['link', '--sha', SHA_V1], env, root)
    expect(relink.status, relink.stderr).toBe(0)

    // registry --enable without receipt-verify.json must fail
    const rRegNoVerify = runPyMigrate(
      ['registry', '--enable', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rRegNoVerify.status).not.toBe(0)
    expect(rRegNoVerify.stderr).toContain('缺少前置步驟收據')
  }, 60_000)

  it('runs complete rehearsal lifecycle end-to-end including backup-exists reuse and restore', async () => {
    const root = makeTempDir('pd-mig-e2e-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env0 = buildIsolatedEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })
    const { origin, c1, c2 } = initLocalOrigin(root, env0)
    const env = { ...env0, PD_MIG_MIRROR_URL: origin }
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    const secretSentinel = 'rehearsal_secret_token_never_in_receipt'
    writeFile(path.join(envDir, '.env.local'), `PORTFOLIO_AUTH_SECRET=${secretSentinel}\n`, 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })

    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify(
        {
          schema: 'jcv.cd-registry/v1',
          cd_root: cdRoot,
          repos: [
            {
              repo: 'qw2811569/portfolio-dashboard',
              release_branch: 'main',
              git_url: origin,
              enabled: false,
            },
          ],
        },
        null,
        2
      ) + '\n',
      0o644
    )

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
        TZ: 'Asia/Taipei',
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })

    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${apiPort}/healthz`)
        if (r.status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    // 1. backup
    const rBackup = runPyMigrate(['backup'], env, root)
    expect(rBackup.stderr).toBe('')
    expect(rBackup.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rBackup.stdout)?.[1] ?? ''
    expect(backupDir).toBeTruthy()
    expect(fs.existsSync(path.join(rt, 'archive', OLD_SHA))).toBe(true)

    // Re-running backup when archive/<OLD_SHA> already exists and matches must reuse archive
    const rBackupDup = runPyMigrate(['backup'], env, root)
    expect(rBackupDup.status).toBe(0)
    const reuseBackupDir = /BACKUP_DIR=(.+)/.exec(rBackupDup.stdout)?.[1] ?? ''
    expect(
      JSON.parse(fs.readFileSync(path.join(reuseBackupDir, 'receipt-backup.json'), 'utf8'))
        .archive_reused
    ).toBe(true)

    // 2. mirror (create, update, missing SHA fail)
    expect(runPyMigrate(['mirror', '--sha', c1, '--backup-dir', backupDir], env, root).status).toBe(
      0
    )
    expect(runPyMigrate(['mirror', '--sha', c2, '--backup-dir', backupDir], env, root).status).toBe(
      0
    )
    expect(
      runPyMigrate(['mirror', '--sha', 'f'.repeat(40), '--backup-dir', backupDir], env, root).status
    ).not.toBe(0)

    // 3. link V1 -> plists -> reload V1 -> seed-state V1
    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)
    expect(
      runPyMigrate(
        ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    // 4. drill-switch V2 -> drill-reject V1 -> rollback-to V1 -> verify V1
    expect(
      runPyMigrate(['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    const rReject = runPyMigrate(
      ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rReject.status).toBe(0)
    expect(rReject.stdout).toContain('EXPECTED_HEALTHCHECK_REJECTED_OK')
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '1', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)

    // 5. archive-release V2 -> registry --enable -> dry-run
    expect(
      runPyMigrate(['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir], env, root)
        .status
    ).toBe(0)
    expect(
      runPyMigrate(['registry', '--enable', '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    const rDry = runPyMigrate(['dry-run', '--backup-dir', backupDir], env, root)
    expect(rDry.status).toBe(0)
    expect(rDry.stdout).toContain('NO_CHANGE')

    // 6. Delete releases/OLD_SHA (simulating pruning) and run restore
    fs.rmSync(relOld, { recursive: true, force: true })
    const rRestore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rRestore.status).toBe(0)
    expect(fs.existsSync(relOld)).toBe(true)
    const regAfter = JSON.parse(fs.readFileSync(path.join(cdRoot, 'registry.json'), 'utf8'))
    expect(regAfter.repos[0].enabled).toBe(false)
    const hzRes = await fetch(`http://127.0.0.1:${apiPort}/healthz`)
    const hzJson = await hzRes.json()
    expect(hzJson.gitCommit).toBe(OLD_SHA)

    // 7. Verify all receipts created cleanly, 0600, secret-free (and prior receipts were preserved as invalidated)
    for (const step of ['backup', 'restore']) {
      const rp = path.join(backupDir, `receipt-${step}.json`)
      expect(fs.existsSync(rp)).toBe(true)
      expect(fs.statSync(rp).mode & 0o777).toBe(0o600)
      const raw = fs.readFileSync(rp, 'utf8')
      expect(raw).not.toContain(secretSentinel)
      expect(JSON.parse(raw).ok).toBe(true)
    }
    const invFiles = fs.readdirSync(backupDir).filter((n) => n.includes('.invalidated-'))
    expect(invFiles.length).toBeGreaterThanOrEqual(10)
  }, 60_000)

  it('proves mutation red/green on partial-var guard, cd.lock acquisition, and prod consent gate', () => {
    const root = makeTempDir('pd-mig-mut-')
    const src = fs.readFileSync(PD_MIGRATE_PY, 'utf8')
    const env = buildIsolatedEnv(root, { apiPort: 18800, webPort: 18802 })

    // Mutations 1 & 3: pure-function module tests (never execute CLI subcommands in prod/partial mode)
    const patched1 = src.replace(
      '    if core_set == len(CORE_VARS):\n        return "rehearsal"',
      '    if core_set >= 1:\n        return "rehearsal"'
    )
    expect(patched1).not.toBe(src)

    const patched3 = src.replace(
      '    if mode == "prod" and not has_owner_consent:',
      '    if False and mode == "prod" and not has_owner_consent:'
    )
    expect(patched3).not.toBe(src)

    const mut1File = path.join(root, 'mut1.py')
    const mut3File = path.join(root, 'mut3.py')
    writeFile(mut1File, patched1, 0o644)
    writeFile(mut3File, patched3, 0o644)

    const pyPureMut1And3 = `
import importlib.util
def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

real_mod = load_mod("pd_real", ${JSON.stringify(PD_MIGRATE_PY)})
mut1_mod = load_mod("pd_mut1", ${JSON.stringify(mut1File)})
mut3_mod = load_mod("pd_mut3", ${JSON.stringify(mut3File)})

fake_home = ${JSON.stringify(env.HOME)}
try:
    real_mod.assert_partial_vars_complete(1, 0, ["PD_MIG_CD_ROOT"])
    raise AssertionError("expected real_mod partial-var fail")
except real_mod.MigrateError as exc:
    assert "排練變數只設了一部分" in str(exc)
assert mut1_mod.assert_partial_vars_complete(1, 0, ["PD_MIG_CD_ROOT"]) == "rehearsal"

prod_env = {"HOME": fake_home, "PATH": "/usr/bin:/bin"}
try:
    real_mod.validate_runtime_config(prod_env, has_owner_consent=False)
    raise AssertionError("expected real_mod consent fail")
except real_mod.MigrateError as exc:
    assert "--i-have-owner-consent" in str(exc)
assert mut3_mod.validate_runtime_config(prod_env, has_owner_consent=False)["mode"] == "prod"
print("MUT1_AND_MUT3_PURE_OK")
`
    const resPureMut = runPyEval(env, root, pyPureMut1And3)
    expect(resPureMut.stderr).toBe('')
    expect(resPureMut.status).toBe(0)
    expect(resPureMut.stdout).toContain('MUT1_AND_MUT3_PURE_OK')

    // Mutation 2: bypass flock in acquire_cd_lock (runs purely in rehearsal isolated env)
    const mut2 = path.join(root, 'mut2.py')
    const patched2 = src.replace(
      'fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)',
      'pass # MUTATION_NO_LOCK'
    )
    expect(patched2).not.toBe(src)
    writeFile(mut2, patched2, 0o755)

    const cdRoot = env.PD_MIG_CD_ROOT
    fs.mkdirSync(cdRoot, { recursive: true })
    const regPath = path.join(cdRoot, 'registry.json')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n'
    )

    const probeLock = `
import fcntl, os, subprocess, sys
lock_path = sys.argv[1]
real_py = sys.argv[2]
mut_py = sys.argv[3]
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX)
r_real = subprocess.run([sys.executable, "-IB", real_py, "registry", "--disable"], capture_output=True, text=True)
assert r_real.returncode != 0 and "cd.lock" in r_real.stderr, f"expected lock fail, got {r_real.returncode}: {r_real.stderr}"
r_mut = subprocess.run([sys.executable, "-IB", mut_py, "registry", "--disable"], capture_output=True, text=True)
assert r_mut.returncode == 0, f"expected mutated script to bypass lock and succeed, got {r_mut.returncode}: {r_mut.stderr}"
print("LOCK_MUTATION_RED_GREEN_OK")
`
    const lockCheck = runPyEval(
      env,
      root,
      `import sys; sys.argv = ['-c', ${JSON.stringify(path.join(cdRoot, 'cd.lock'))}, ${JSON.stringify(PD_MIGRATE_PY)}, ${JSON.stringify(mut2)}]\n${probeLock}`
    )
    expect(lockCheck.stderr).toBe('')
    expect(lockCheck.status).toBe(0)
    expect(lockCheck.stdout).toContain('LOCK_MUTATION_RED_GREEN_OK')
  }, 60_000)

  it('rejects plist Label mismatches & out-of-RT logs with zero launchctl calls (plus mutation red/green)', () => {
    const root = makeTempDir('pd-mig-item1-')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlLog = path.join(root, 'lctl.log')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = buildIsolatedEnv(root, {
      apiPort: 18910,
      webPort: 18912,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
      extra: { FAKE_LCTL_LOG: lctlLog },
    })
    const rt = env.PD_MIG_RT
    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)
    fs.mkdirSync(path.join(rt, 'rehearsal-env'), { recursive: true })
    fs.mkdirSync(path.join(rt, 'rehearsal-data'), { recursive: true })
    writeFile(
      path.join(env.PD_MIG_CD_ROOT, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n'
    )
    expect(runPyMigrate(['link', '--sha', SHA_V1], env, root).status).toBe(0)

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    const backupDir = path.join(rt, 'migration-backups', 'bkp-item1')
    writeFile(
      path.join(backupDir, 'receipt-backup.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'backup',
        ok: true,
        mode: 'rehearsal',
        old_sha: OLD_SHA,
      }) + '\n',
      0o600
    )
    writeFile(
      path.join(backupDir, 'receipt-plists.json'),
      JSON.stringify({
        schema: 'jcv.pd-migrate-receipt/v1',
        step: 'plists',
        ok: true,
        mode: 'rehearsal',
      }) + '\n',
      0o600
    )
    writePlist(env, root, path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(env, root, path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })

    // Wrong Label in live webPlist: backup, plists, reload MUST all abort with 0 launchctl calls
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: ['node', path.join(relOld, 'scripts/vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
        STORAGE_LOCAL_DATA_DIR: path.join(rt, 'rehearsal-data'),
      },
    })
    writePlist(env, root, webPlist, {
      label: 'com.portfolio.local-server', // copied from prod without renaming!
      programArgs: ['node', path.join(relOld, 'scripts/local-preview-server.mjs')],
      workingDir: relOld,
    })

    for (const args of [
      ['backup', '--backup-dir', backupDir],
      ['plists', '--backup-dir', backupDir],
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
    ]) {
      if (fs.existsSync(lctlLog)) fs.unlinkSync(lctlLog)
      const res = runPyMigrate(args, env, root)
      expect(res.status).not.toBe(0)
      expect(res.stderr).toContain('Label 不符')
      expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('')
    }

    // Wrong Label inside backup .plist.before blocks restore before any write/launchctl
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: ['node', path.join(relOld, 'scripts/local-preview-server.mjs')],
      workingDir: relOld,
    })
    writePlist(env, root, path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: 'com.portfolio.local-server',
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    const resBeforeMismatch = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(resBeforeMismatch.status).not.toBe(0)
    expect(resBeforeMismatch.stderr).toContain('Label 不符')
    expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('')

    // Rehearsal StandardOutPath outside PD_MIG_RT must fail before touching plists or launchctl
    writePlist(env, root, path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
      envVars: {
        DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
        STORAGE_LOCAL_DATA_DIR: path.join(rt, 'rehearsal-data'),
      },
      extraFields: {
        StandardOutPath: '/Volumes/JCV-Projects/runtime/portfolio-dashboard/logs/api.log',
      },
    })
    const resBadLog = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(resBadLog.status).not.toBe(0)
    expect(resBadLog.stderr).toContain('不在隔離根目錄')

    // Mutation red/green for Item 1 label check
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(env, root, webPlist, {
      label: 'com.portfolio.local-server',
      envVars: webProxyEnv(env),
      programArgs: ['node', 'b.mjs', '--host', '127.0.0.1'],
      workingDir: relOld,
    })
    const src = fs.readFileSync(PD_MIGRATE_PY, 'utf8')
    const mutLabel = path.join(root, 'mut-label.py')
    const patchedLabel = src.replace(
      '    if expected_label is not None and actual_label != expected_label:',
      '    if False and expected_label is not None and actual_label != expected_label:'
    )
    expect(patchedLabel).not.toBe(src)
    writeFile(mutLabel, patchedLabel, 0o755)

    const mutEnv = { ...env, FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL }
    if (fs.existsSync(lctlLog)) fs.unlinkSync(lctlLog)
    const rGreen = runPyMigrate(
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
      mutEnv,
      root
    )
    expect(rGreen.status).not.toBe(0)
    expect(rGreen.stderr).toContain('Label 不符')
    expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('') // GREEN: 0 launchctl calls

    const rRed = runPyMigrate(
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
      mutEnv,
      root,
      mutLabel
    )
    expect(rRed.stderr).not.toContain('Label 不符')
    expect(fs.readFileSync(lctlLog, 'utf8')).toContain('bootout') // RED: bypassed label guard and invoked launchctl
  }, 60_000)

  it('covers Items 2-5: lock skip/wait, dual bootstrap recovery & re-runnable restore, consistency checks, and migrated-plist rejection', async () => {
    const root = makeTempDir('pd-mig-items25-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlLog = path.join(root, 'lctl.log')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))

    const env = buildIsolatedEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
      extra: { FAKE_LCTL_LOG: lctlLog },
    })
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    writeFile(path.join(envDir, '.env.local'), 'PORT=1\n', 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })
    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    // Item 5: initial backup + archive diff abort + link/plists + reject already-migrated backup
    const rB1 = runPyMigrate(['backup'], env, root)
    expect(rB1.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rB1.stdout)?.[1] ?? ''
    expect(backupDir).toBeTruthy()
    const archMarker = path.join(rt, 'archive', OLD_SHA, 'dist', 'index.html')
    const origIndex = fs.readFileSync(archMarker, 'utf8')
    fs.writeFileSync(archMarker, `${origIndex}<!-- tampered -->`)
    const rB2Diff = runPyMigrate(['backup'], env, root)
    expect(rB2Diff.status).not.toBe(0)
    expect(rB2Diff.stderr).toContain('不一致')
    expect(fs.readdirSync(path.join(rt, 'archive')).filter((n) => n.includes('.tmp.'))).toEqual([])
    fs.writeFileSync(archMarker, origIndex)

    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)

    const latestBefore = fs.readFileSync(path.join(rt, 'migration-backups', '.latest'), 'utf8')
    const rMigratedBackup = runPyMigrate(['backup'], env, root)
    expect(rMigratedBackup.status).not.toBe(0)
    expect(rMigratedBackup.stderr).toContain('已指向 current')
    expect(fs.readFileSync(path.join(rt, 'migration-backups', '.latest'), 'utf8')).toBe(
      latestBefore
    )

    // Item 3: reload attempts BOTH bootstraps even if API bootstrap fails
    fs.writeFileSync(lctlLog, '')
    const rReloadDual = runPyMigrate(
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
      {
        ...env,
        FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL,
      },
      root
    )
    expect(rReloadDual.status).not.toBe(0)
    expect(rReloadDual.stderr).toContain(API_LABEL)
    const reloadCalls = fs.readFileSync(lctlLog, 'utf8')
    expect(reloadCalls).toContain(`bootstrap ${domain} ${apiPlist}`)
    expect(reloadCalls).toContain(`bootstrap ${domain} ${webPlist}`)

    // Item 4: restore aborts if releases/<OLD_SHA> exists and differs from archive/<OLD_SHA>
    const relOldMarker = path.join(relOld, 'dist', 'index.html')
    const relOldOrig = fs.readFileSync(relOldMarker, 'utf8')
    fs.writeFileSync(relOldMarker, `${relOldOrig}<!-- release drift -->`)
    fs.writeFileSync(lctlLog, '')
    const rRestoreDiff = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rRestoreDiff.status).not.toBe(0)
    expect(rRestoreDiff.stderr).toContain('不一致')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    fs.writeFileSync(relOldMarker, relOldOrig)

    // Item 2a: lock held + registry PD enabled:false -> restore skips lock and succeeds
    const lockPath = path.join(cdRoot, 'cd.lock')
    const locker = launchIsolatedChild(
      PYTHON_BIN,
      [
        '-IB',
        '-c',
        'import fcntl, os, sys, time\nfd=os.open(sys.argv[1], os.O_CREAT|os.O_RDWR, 0o600)\nfcntl.flock(fd, fcntl.LOCK_EX)\nsys.stdout.write("L\\n"); sys.stdout.flush()\ntime.sleep(30)',
        lockPath,
      ],
      { env, testRoot: root, mode: 'async', stdio: ['ignore', 'pipe', 'pipe'] }
    )
    cleanups.push(() => {
      try {
        locker.kill('SIGKILL')
      } catch {}
    })
    await new Promise((resolve) =>
      locker.stdout.on('data', (c) => {
        if (String(c).includes('L')) resolve(undefined)
      })
    )
    const rRestoreNoLock = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rRestoreNoLock.status).toBe(0)
    locker.kill('SIGKILL')
    await new Promise((resolve) => locker.once('exit', () => resolve(undefined)))

    // Item 2b: lock held for 0.8s + registry enabled:true -> restore --lock-wait-sec 5 waits, disables PD, succeeds
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    const timedLocker = launchIsolatedChild(
      PYTHON_BIN,
      [
        '-IB',
        '-c',
        'import fcntl, os, sys, time\nfd=os.open(sys.argv[1], os.O_CREAT|os.O_RDWR, 0o600)\nfcntl.flock(fd, fcntl.LOCK_EX)\nsys.stdout.write("L\\n"); sys.stdout.flush()\ntime.sleep(0.8)\nfcntl.flock(fd, fcntl.LOCK_UN)',
        lockPath,
      ],
      { env, testRoot: root, mode: 'async', stdio: ['ignore', 'pipe', 'pipe'] }
    )
    cleanups.push(() => {
      try {
        timedLocker.kill('SIGKILL')
      } catch {}
    })
    await new Promise((resolve) =>
      timedLocker.stdout.on('data', (c) => {
        if (String(c).includes('L')) resolve(undefined)
      })
    )
    const rRestoreWaited = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--lock-wait-sec',
        '5',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rRestoreWaited.status).toBe(0)
    expect(
      JSON.parse(fs.readFileSync(path.join(cdRoot, 'registry.json'), 'utf8')).repos[0].enabled
    ).toBe(false)

    // Item 3: restore fails on first bootstrap -> attempts BOTH bootstraps, old plists already written, no §7, re-runnable
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)
    fs.writeFileSync(lctlLog, '')
    const rRestoreHalf = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      {
        ...env,
        FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL,
      },
      root
    )
    expect(rRestoreHalf.status).not.toBe(0)
    expect(rRestoreHalf.stderr).not.toContain('§7')
    const rHalfCalls = fs.readFileSync(lctlLog, 'utf8')
    expect(rHalfCalls).toContain(`bootstrap ${domain} ${apiPlist}`)
    expect(rHalfCalls).toContain(`bootstrap ${domain} ${webPlist}`)
    expect(readPlist(env, root, apiPlist).WorkingDirectory).toBe(relOld)
    expect(readPlist(env, root, apiPlist).EnvironmentVariables.APP_BUILD_SHA).toBe(OLD_SHA)
    expect(
      runPyMigrate(
        ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
  }, 60_000)

  it('enforces prod blackout windows on reload/drill-switch (not rollback/restore) and strict dry-run', async () => {
    const root = makeTempDir('pd-mig-items67-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlLog = path.join(root, 'lctl.log')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const rehearsalEnv = buildIsolatedEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
      extra: { FAKE_LCTL_LOG: lctlLog },
    })
    const rt = rehearsalEnv.PD_MIG_RT
    const cdRoot = rehearsalEnv.PD_MIG_CD_ROOT
    const laDir = rehearsalEnv.PD_MIG_LAUNCH_AGENTS_DIR
    const backupDir = path.join(rt, 'prod-backups', 'bkp1')
    const envDir = path.join(rt, 'env')
    const dataDir = path.join(rt, 'data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    const relV2 = buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })
    fs.mkdirSync(path.join(relV1, 'deploy'), { recursive: true })
    fs.copyFileSync(
      path.join(REPO_ROOT, 'deploy', 'cd.json'),
      path.join(relV1, 'deploy', 'cd.json')
    )
    fs.mkdirSync(path.join(relV2, 'deploy'), { recursive: true })
    fs.copyFileSync(
      path.join(REPO_ROOT, 'deploy', 'cd.json'),
      path.join(relV2, 'deploy', 'cd.json')
    )

    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    writeFile(
      path.join(cdRoot, 'state.json'),
      JSON.stringify({
        schema: 'jcv.cd-state/v1',
        repos: { 'qw2811569/portfolio-dashboard': { last_completed_sha: SHA_V1 } },
        components: { 'pd-web': { repo: 'qw2811569/portfolio-dashboard', current_sha: SHA_V1 } },
      }) + '\n',
      0o600
    )

    // Item 7: strict dry-run validation
    expect(
      runPyMigrate(['dry-run'], { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'no_change' }, root).status
    ).toBe(0)
    const rWould = runPyMigrate(
      ['dry-run'],
      { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'would_deploy' },
      root
    )
    expect(rWould.status).not.toBe(0)
    expect(rWould.stderr).toContain('WOULD_DEPLOY')
    expect(rWould.stderr).toContain('f'.repeat(40))
    const rMissing = runPyMigrate(
      ['dry-run'],
      { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'missing_pd' },
      root
    )
    expect(rMissing.status).not.toBe(0)
    expect(rMissing.stderr).toContain('找不到 qw2811569/portfolio-dashboard')

    // Item 6: prod blackout checks on reload & drill-switch, unrestricted on rollback-to & restore
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    const prodApiLabel = 'local.jcv.pd-api'
    const prodWebLabel = 'com.portfolio.local-server'
    const apiPlist = path.join(laDir, `${prodApiLabel}.plist`)
    const webPlist = path.join(laDir, `${prodWebLabel}.plist`)
    for (const targetDir of [backupDir]) {
      writeFile(
        path.join(targetDir, 'receipt-backup.json'),
        JSON.stringify({
          schema: 'jcv.pd-migrate-receipt/v1',
          step: 'backup',
          ok: true,
          mode: 'prod',
          old_sha: SHA_V1,
        }) + '\n',
        0o600
      )
      writeFile(
        path.join(targetDir, 'receipt-plists.json'),
        JSON.stringify({
          schema: 'jcv.pd-migrate-receipt/v1',
          step: 'plists',
          ok: true,
          mode: 'prod',
        }) + '\n',
        0o600
      )
      writeFile(
        path.join(targetDir, 'receipt-seed-state.json'),
        JSON.stringify({
          schema: 'jcv.pd-migrate-receipt/v1',
          step: 'seed-state',
          ok: true,
          mode: 'prod',
        }) + '\n',
        0o600
      )
      writeFile(
        path.join(targetDir, 'receipt-drill-reject.json'),
        JSON.stringify({
          schema: 'jcv.pd-migrate-receipt/v1',
          step: 'drill-reject',
          ok: true,
          mode: 'prod',
        }) + '\n',
        0o600
      )
    }
    writePlist(rehearsalEnv, root, apiPlist, {
      label: prodApiLabel,
      programArgs: [process.execPath, path.join(relV1, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relV1,
      envVars: {
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relV1,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
      },
    })
    writePlist(rehearsalEnv, root, webPlist, {
      label: prodWebLabel,
      envVars: webProxyEnv({ PD_MIG_RT: rt, PD_MIG_API_PORT: String(apiPort) }),
      programArgs: [
        process.execPath,
        path.join(relV1, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relV1, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relV1,
    })
    fs.copyFileSync(apiPlist, path.join(backupDir, `${prodApiLabel}.plist.before`))
    fs.copyFileSync(webPlist, path.join(backupDir, `${prodWebLabel}.plist.before`))
    fs.symlinkSync(relV1, path.join(rt, 'current'))

    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, rehearsalEnv, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, rehearsalEnv, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const pyItem6 = `
import argparse, importlib.util
from datetime import datetime, timezone
from pathlib import Path
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

cfg = {
    "mode": "prod",
    "home_dir": ${JSON.stringify(root)},
    "backup_base": ${JSON.stringify(path.join(rt, 'prod-backups'))},
    "rt": ${JSON.stringify(rt)},
    "cd_root": ${JSON.stringify(cdRoot)},
    "launch_agents_dir": ${JSON.stringify(laDir)},
    "api_label": ${JSON.stringify(prodApiLabel)},
    "web_label": ${JSON.stringify(prodWebLabel)},
    "api_port": ${JSON.stringify(String(apiPort))},
    "web_port": ${JSON.stringify(String(webPort))},
    "launchctl_bin": ${JSON.stringify(fakeLctl)},
    "launchd_domain": ${JSON.stringify(domain)},
    "toolchain_bin": ${JSON.stringify(path.dirname(process.execPath))},
    "cd_puller_dir": ${JSON.stringify(stubPuller)},
}

# Mon 08:13:20 TPE (100s <= 480s budget before 08:15 trading blackout) -> reject
mod.utc_now = lambda: datetime(2026, 12, 7, 0, 13, 20, tzinfo=timezone.utc)
try:
    mod.check_blackout_window(cfg, Path(${JSON.stringify(relV1)}), ${JSON.stringify(SHA_V1)})
    raise AssertionError("expected upcoming blackout abort")
except mod.MigrateError as exc:
    assert "禁止窗" in str(exc), str(exc)

# Sat 14:10 TPE -> allowed: past the :02-:08 guard and more than budget_sec (1200s) before :32
mod.utc_now = lambda: datetime(2026, 12, 12, 6, 10, 0, tzinfo=timezone.utc)
assert mod.check_blackout_window(cfg, Path(${JSON.stringify(relV1)}), ${JSON.stringify(SHA_V1)})["allowed"] is True

# Mon 10:00 TPE -> cmd_reload and cmd_drill_switch MUST abort with 0 launchctl calls
mod.utc_now = lambda: datetime(2026, 12, 7, 2, 0, 0, tzinfo=timezone.utc)
Path(${JSON.stringify(lctlLog)}).write_text("", encoding="utf-8")
for fn, sha_val in ((mod.cmd_reload, ${JSON.stringify(SHA_V1)}), (mod.cmd_drill_switch, ${JSON.stringify(SHA_V2)})):
    try:
        fn(cfg, argparse.Namespace(sha=sha_val, backup_dir=${JSON.stringify(backupDir)}, wait_timeout_sec=10))
        raise AssertionError(f"expected blackout abort for {fn.__name__}")
    except mod.MigrateError as exc:
        assert "禁止窗" in str(exc), str(exc)
assert Path(${JSON.stringify(lctlLog)}).read_text(encoding="utf-8") == ""

# Same Mon 10:00 TPE -> cmd_rollback_to and cmd_restore MUST NOT be blocked by blackout
assert mod.cmd_rollback_to(cfg, argparse.Namespace(sha=${JSON.stringify(SHA_V1)}, backup_dir=${JSON.stringify(backupDir)})) == 0
assert mod.cmd_restore(cfg, argparse.Namespace(backup_dir=${JSON.stringify(backupDir)}, old_sha=${JSON.stringify(SHA_V1)}, bootout_timeout_sec=15, ready_timeout_sec=15, lock_wait_sec=5, quarantine_drifted_release=False, skip_registry_update=False, web_probe_auth_file=${JSON.stringify(path.join(rt, 'web-proxy-fixture', 'probe-auth'))})) == 0
print("ITEM6_BLACKOUT_OK")
`
    const rItem6 = runPyEval(rehearsalEnv, root, pyItem6)
    expect(rItem6.stderr).toBe('')
    expect(rItem6.status).toBe(0)
    expect(rItem6.stdout).toContain('ITEM6_BLACKOUT_OK')
  }, 60_000)

  it('enforces Major 1 live state checks on registry --enable and invalidates downstream receipts on restore/link/plists/reload', async () => {
    const root = makeTempDir('pd-mig-major1-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = buildIsolatedEnv(root, { apiPort, webPort, fakeLaunchctl: fakeLctl })
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    writeFile(path.join(envDir, '.env.local'), 'PORT=1\n', 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })

    const regPath = path.join(cdRoot, 'registry.json')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })

    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const rB = runPyMigrate(['backup'], env, root)
    expect(rB.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rB.stdout)?.[1] ?? ''
    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)
    expect(
      runPyMigrate(
        ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '1', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir], env, root)
        .status
    ).toBe(0)

    // 1. Live state mismatch (state.json wrong SHA) blocks registry --enable even with verify receipt
    const statePath = path.join(cdRoot, 'state.json')
    const origStateRaw = fs.readFileSync(statePath, 'utf8')
    const badState = JSON.parse(origStateRaw)
    badState.components['pd-web'].current_sha = OLD_SHA
    writeFile(statePath, JSON.stringify(badState, null, 2) + '\n', 0o600)
    const rBadStateEnable = runPyMigrate(
      ['registry', '--enable', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rBadStateEnable.status).not.toBe(0)
    expect(rBadStateEnable.stderr).toContain('state.json SHA')
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8')).repos[0].enabled).toBe(false)
    writeFile(statePath, origStateRaw, 0o600)

    // 2. Re-running reload invalidates downstream receipts (including verify) -> registry --enable MUST fail
    expect(
      runPyMigrate(
        ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-verify.json'))).toBe(false)
    expect(
      fs.readdirSync(backupDir).some((n) => n.startsWith('receipt-verify.json.invalidated-'))
    ).toBe(true)
    const rEnableAfterReload = runPyMigrate(
      ['registry', '--enable', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rEnableAfterReload.status).not.toBe(0)
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8')).repos[0].enabled).toBe(false)

    // Restore receipt chain (move V2 back from archive for drill) and run restore -> restore invalidates downstream receipts except backup -> --enable MUST fail
    fs.renameSync(path.join(rt, 'archive', SHA_V2), path.join(rt, 'releases', SHA_V2))
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '1', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir], env, root)
        .status
    ).toBe(0)

    expect(
      runPyMigrate(
        ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-backup.json'))).toBe(true)
    expect(fs.existsSync(path.join(backupDir, 'receipt-verify.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-archive-release.json'))).toBe(false)
    const rEnableAfterRestore = runPyMigrate(
      ['registry', '--enable', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rEnableAfterRestore.status).not.toBe(0)
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8')).repos[0].enabled).toBe(false)
  }, 90_000)

  it('covers Item 3: build and warm-cache with stub npm and minimal source repo (success, failures, staging cleanup, PATH, flags)', () => {
    const root = makeTempDir('pd-mig-build-')
    const toolchainDir = path.join(root, 'toolchain')
    fs.mkdirSync(toolchainDir, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(toolchainDir, 'node'))
    const npmLog = path.join(root, 'npm.log')
    const npmScript = `#!/bin/sh
echo "ARGV=$*|PATH=$PATH|CACHE=$npm_config_cache|PWD=$(pwd)" >> ${JSON.stringify(npmLog)}
if [ "$FAKE_NPM_FAIL" = "1" ]; then
  echo "simulated npm failure" >&2
  exit 17
fi
mkdir -p node_modules
exit 0
`
    writeFile(path.join(toolchainDir, 'npm'), npmScript, 0o755)

    const env0 = buildIsolatedEnv(root, { toolchainBin: toolchainDir })
    // Create minimal source repo with stub scripts/build-pd-release.mjs
    const origin = path.join(root, 'build-origin.git')
    const work = path.join(root, '_build_work')
    const runGit = (args) => {
      const res = launchIsolatedChild('git', args, { env: env0, testRoot: root, encoding: 'utf8' })
      if (res.status !== 0) throw new Error(`git failed: ${res.stderr}`)
      return String(res.stdout ?? '').trim()
    }
    runGit(['init', '--bare', '--initial-branch=main', origin])
    runGit(['init', '--initial-branch=main', work])
    runGit(['-C', work, 'config', 'user.email', 'test@example.com'])
    runGit(['-C', work, 'config', 'user.name', 'Test'])
    writeFile(path.join(work, 'package.json'), '{"name":"stub-pd","version":"1.0.0"}\n')
    const stubBuildJs = `import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
if (process.env.FAKE_BUILD_FAIL === '1') {
  console.error('simulated build failure')
  process.exit(23)
}
const getArg = (flag) => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : ''
}
if (args[0] === '--verify') {
  if (process.env.FAKE_VERIFY_FAIL === '1') {
    console.error('simulated verify failure')
    process.exit(24)
  }
  const target = args[1]
  if (!fs.existsSync(path.join(target, 'SHA256SUMS'))) process.exit(2)
  process.exit(0)
}
const outRoot = getArg('--out-root')
const sha = getArg('--sha')
const receiptPath = getArg('--overlay-receipt')
const relDir = path.join(outRoot, sha)
fs.mkdirSync(path.join(relDir, 'dist'), { recursive: true })
const body = 'hello:' + sha + '\\n'
fs.writeFileSync(path.join(relDir, 'dist', 'index.html'), body)
const digest =
  process.env.FAKE_BAD_SHA256SUMS === '1'
    ? '0'.repeat(64)
    : crypto.createHash('sha256').update(body).digest('hex')
fs.writeFileSync(path.join(relDir, 'SHA256SUMS'), digest + '  dist/index.html\\n')
if (receiptPath) {
  fs.mkdirSync(path.dirname(receiptPath), { recursive: true })
  fs.writeFileSync(receiptPath, JSON.stringify({ ok: true, sha }) + '\\n')
}
`
    writeFile(path.join(work, 'scripts', 'build-pd-release.mjs'), stubBuildJs)
    runGit(['-C', work, 'add', '.'])
    runGit(['-C', work, 'commit', '-m', 'b1'])
    const c1 = runGit(['-C', work, 'rev-parse', 'HEAD'])
    writeFile(path.join(work, 'README.md'), 'second\n')
    runGit(['-C', work, 'add', 'README.md'])
    runGit(['-C', work, 'commit', '-m', 'b2'])
    const c2 = runGit(['-C', work, 'rev-parse', 'HEAD'])
    runGit(['-C', work, 'push', origin, 'main:main'])
    fs.rmSync(work, { recursive: true, force: true })

    const env = { ...env0, PD_MIG_MIRROR_URL: origin }
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    expect(runPyMigrate(['mirror', '--sha', c2], env, root).status).toBe(0)

    // warm-cache success + PATH + npm_config_cache + staging cleanup
    const rWarmOk = runPyMigrate(['warm-cache', '--sha', c1], env, root)
    expect(rWarmOk.status).toBe(0)
    const warmLogs = fs.readFileSync(npmLog, 'utf8')
    expect(warmLogs).toContain('ci --ignore-scripts --no-audit --no-fund')
    expect(warmLogs).toContain('ci --omit=dev --ignore-scripts --no-audit --no-fund')
    expect(warmLogs).toContain(`PATH=${toolchainDir}:`)
    expect(warmLogs).toContain(`CACHE=${path.join(cdRoot, 'npm-cache')}`)
    expect(fs.readdirSync(path.join(cdRoot, 'staging'))).toEqual([])

    // warm-cache failure cleans staging dir
    const rWarmFail = runPyMigrate(
      ['warm-cache', '--sha', c1],
      { ...env, FAKE_NPM_FAIL: '1' },
      root
    )
    expect(rWarmFail.status).not.toBe(0)
    expect(fs.readdirSync(path.join(cdRoot, 'staging'))).toEqual([])

    // build success
    fs.writeFileSync(npmLog, '')
    const rBuildOk = runPyMigrate(['build', '--sha', c1, '--check-registry-disabled'], env, root)
    expect(rBuildOk.status).toBe(0)
    expect(fs.existsSync(path.join(rt, 'releases', c1, 'SHA256SUMS'))).toBe(true)
    expect(fs.existsSync(path.join(rt, 'receipts', `overlay-${c1}.json`))).toBe(true)
    expect(fs.readFileSync(npmLog, 'utf8')).toContain(`PATH=${toolchainDir}:`)
    expect(fs.readdirSync(path.join(cdRoot, 'staging'))).toEqual([])

    // build refuses existing release
    const rBuildDup = runPyMigrate(['build', '--sha', c1], env, root)
    expect(rBuildDup.status).not.toBe(0)
    expect(rBuildDup.stderr).toContain('目標 release 已存在')

    // build --check-registry-disabled refuses when enabled: true
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    const rBuildRegOn = runPyMigrate(['build', '--sha', c2, '--check-registry-disabled'], env, root)
    expect(rBuildRegOn.status).not.toBe(0)
    expect(rBuildRegOn.stderr).toContain('enabled 必須為 false')

    // build failure cleans staging dir
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    const rBuildFail = runPyMigrate(['build', '--sha', c2], { ...env, FAKE_BUILD_FAIL: '1' }, root)
    expect(rBuildFail.status).not.toBe(0)
    expect(fs.existsSync(path.join(rt, 'releases', c2))).toBe(false)
    expect(fs.readdirSync(path.join(cdRoot, 'staging'))).toEqual([])

    // CD-5d Item 5: --verify failure and verify_sha256sums failure quarantine failed release to archive/<sha>.failed-... so build can re-run
    const rVerifyFail = runPyMigrate(
      ['build', '--sha', c2],
      { ...env, FAKE_VERIFY_FAIL: '1' },
      root
    )
    expect(rVerifyFail.status).not.toBe(0)
    expect(rVerifyFail.stderr).toContain(`archive/${c2}.failed-`)
    expect(fs.existsSync(path.join(rt, 'releases', c2))).toBe(false)
    expect(
      fs.readdirSync(path.join(rt, 'archive')).filter((n) => n.startsWith(`${c2}.failed-`))
    ).toHaveLength(1)

    const rSumsFail = runPyMigrate(
      ['build', '--sha', c2],
      { ...env, FAKE_BAD_SHA256SUMS: '1' },
      root
    )
    expect(rSumsFail.status).not.toBe(0)
    expect(rSumsFail.stderr).toContain(`archive/${c2}.failed-`)
    expect(fs.existsSync(path.join(rt, 'releases', c2))).toBe(false)
    expect(
      fs.readdirSync(path.join(rt, 'archive')).filter((n) => n.startsWith(`${c2}.failed-`))
    ).toHaveLength(2)

    // Re-running build cleanly after fixing failure succeeds immediately
    const rRebuildOk = runPyMigrate(['build', '--sha', c2], env, root)
    expect(rRebuildOk.status).toBe(0)
    expect(fs.existsSync(path.join(rt, 'releases', c2, 'SHA256SUMS'))).toBe(true)
  }, 60_000)

  it('covers Items 4-8: backup 3-way validation, restore drift quarantine & corrupted live plist, link/reload/seed-state gate, blackout fail-closed, and registry mode preservation', async () => {
    const root = makeTempDir('pd-mig-items48-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = buildIsolatedEnv(root, { apiPort, webPort, fakeLaunchctl: fakeLctl })
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    writeFile(path.join(envDir, '.env.local'), 'PORT=1\n', 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    const badLocRel = path.join(rt, 'other-dir', OLD_SHA)
    fs.cpSync(relOld, badLocRel, { recursive: true })

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    const domain = `gui/${process.getuid?.() ?? 501}`

    const startMockServer = async (servePath, serveCommit) => {
      const srvScript = `
const http = require('node:http');
const srv = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, gitCommit: ${JSON.stringify(serveCommit)}, releasePath: ${JSON.stringify(servePath)} }));
    return;
  }
  res.writeHead(200);
  res.end('ok');
});
srv.listen(${apiPort}, '127.0.0.1', () => {
  process.stdout.write('READY\\n');
});
`
      const proc = launchIsolatedChild(process.execPath, ['-e', srvScript], {
        env,
        testRoot: root,
        mode: 'async',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      cleanups.push(() => {
        try {
          proc.kill('SIGKILL')
        } catch {}
      })
      await new Promise((resolve, reject) => {
        let buf = ''
        proc.stdout.setEncoding('utf8').on('data', (c) => {
          buf += c
          if (buf.includes('READY')) resolve(undefined)
        })
        proc.once('exit', (code) => reject(new Error(`mock server exited early (${code})`)))
      })
      return {
        close: async () => {
          try {
            proc.kill('SIGKILL')
          } catch {}
          await new Promise((r) => proc.once('exit', () => r(undefined)))
        },
      }
    }

    // Item 4a: /healthz.releasePath outside $RT/releases/ -> abort
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    let srv = await startMockServer(badLocRel, OLD_SHA)
    try {
      const rOut = runPyMigrate(['backup'], env, root)
      expect(rOut.status).not.toBe(0)
      expect(rOut.stderr).toContain('不位於')
    } finally {
      await srv.close()
    }

    // Item 4b: /healthz.gitCommit != directory name -> abort
    srv = await startMockServer(relOld, SHA_V1)
    try {
      const rCommit = runPyMigrate(['backup'], env, root)
      expect(rCommit.status).not.toBe(0)
      expect(rCommit.stderr).toContain('gitCommit')
    } finally {
      await srv.close()
    }

    // Item 4c: Web plist points to different release -> abort
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      programArgs: [
        process.execPath,
        path.join(relV1, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relV1, 'dist'),
        '--port',
        String(webPort),
      ],
      workingDir: relV1,
    })
    srv = await startMockServer(relOld, OLD_SHA)
    try {
      const rWebMismatch = runPyMigrate(['backup'], env, root)
      expect(rWebMismatch.status).not.toBe(0)
      expect(rWebMismatch.stderr).toContain('不一致')
    } finally {
      await srv.close()
    }

    // PR #10 R1 Fix 2: API plist points to different release -> abort with zero writes
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
      ],
      workingDir: relOld,
    })
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relV1, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relV1,
      envVars: {
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relV1,
        STORAGE_LOCAL_DATA_DIR: dataDir,
      },
    })
    srv = await startMockServer(relOld, OLD_SHA)
    try {
      const rApiMismatch = runPyMigrate(['backup'], env, root)
      expect(rApiMismatch.status).not.toBe(0)
      expect(rApiMismatch.stderr).toContain('不一致')
      expect(fs.existsSync(path.join(rt, 'archive', OLD_SHA))).toBe(false)
      expect(fs.existsSync(path.join(rt, 'migration-backups'))).toBe(false)
    } finally {
      await srv.close()
    }

    // Start real old servers for Items 5, 6, 8
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const rB = runPyMigrate(['backup'], env, root)
    expect(rB.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rB.stdout)?.[1] ?? ''

    // Item 8: _set_registry_enabled preserves original file permissions (0o600)
    const regPath = path.join(cdRoot, 'registry.json')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o600
    )
    expect(
      runPyMigrate(['registry', '--disable', '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(fs.statSync(regPath).mode & 0o777).toBe(0o600)

    // Item 6: link, reload, seed-state refuse when PD enabled: true
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o600
    )
    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).stderr
    ).toContain('enabled 必須為 false')
    fs.symlinkSync(relV1, path.join(rt, 'current'))
    writeFile(
      path.join(backupDir, 'receipt-plists.json'),
      '{"schema":"jcv.pd-migrate-receipt/v1","step":"plists","ok":true,"mode":"rehearsal"}\n',
      0o600
    )
    expect(
      runPyMigrate(['reload', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).stderr
    ).toContain('enabled 必須為 false')
    writeFile(
      path.join(backupDir, 'receipt-reload.json'),
      '{"schema":"jcv.pd-migrate-receipt/v1","step":"reload","ok":true,"mode":"rehearsal"}\n',
      0o600
    )
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).stderr
    ).toContain('enabled 必須為 false')

    // Item 5: corrupted live apiPlist (invalid XML) STILL lets restore recover cleanly; symlink live plist rejected
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o600
    )
    fs.writeFileSync(apiPlist, '<<<CORRUPT_NOT_A_PLIST>>>')
    const rCorruptRestore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rCorruptRestore.status).toBe(0)
    expect(readPlist(env, root, apiPlist).Label).toBe(API_LABEL)

    const evilTarget = path.join(root, 'evil-target.plist')
    fs.writeFileSync(evilTarget, 'unchanged')
    fs.unlinkSync(apiPlist)
    fs.symlinkSync(evilTarget, apiPlist)
    const rSymRestore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rSymRestore.status).not.toBe(0)
    expect(rSymRestore.stderr).toContain('符號連結')
    fs.unlinkSync(apiPlist)
    fs.copyFileSync(path.join(backupDir, `${API_LABEL}.plist.before`), apiPlist)

    // Item 5: drift quarantine
    const relOldHtml = path.join(relOld, 'dist', 'index.html')
    fs.writeFileSync(relOldHtml, 'drifted content\n')
    const rDriftNoFlag = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rDriftNoFlag.status).not.toBe(0)
    expect(rDriftNoFlag.stderr).toContain('--quarantine-drifted-release')

    const rDriftQuarantine = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--quarantine-drifted-release',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rDriftQuarantine.status).toBe(0)
    const driftedArchives = fs
      .readdirSync(path.join(rt, 'archive'))
      .filter((n) => n.startsWith(`${OLD_SHA}.drifted-`))
    expect(driftedArchives).toHaveLength(1)
    expect(
      fs.readFileSync(path.join(rt, 'archive', driftedArchives[0], 'dist', 'index.html'), 'utf8')
    ).toBe('drifted content\n')
    expect(fs.readFileSync(relOldHtml, 'utf8')).not.toBe('drifted content\n')

    // Item 7: missing / empty DEFAULT_GLOBAL_BLACKOUT_WINDOWS must raise MigrateError
    const badPuller = path.join(root, 'bad-puller')
    writeStubCdPuller(badPuller)
    const pullerSrc = fs.readFileSync(path.join(badPuller, 'cd_puller.py'), 'utf8')
    fs.writeFileSync(
      path.join(badPuller, 'cd_puller.py'),
      pullerSrc.replace(
        'DEFAULT_GLOBAL_BLACKOUT_WINDOWS = (',
        'DEFAULT_GLOBAL_BLACKOUT_WINDOWS = ()\n_UNUSED = ('
      )
    )
    fs.mkdirSync(path.join(relV1, 'deploy'), { recursive: true })
    fs.copyFileSync(
      path.join(REPO_ROOT, 'deploy', 'cd.json'),
      path.join(relV1, 'deploy', 'cd.json')
    )
    const rItem7 = runPyEval(
      env,
      root,
      `import importlib.util\nfrom datetime import datetime, timezone\nfrom pathlib import Path\nspec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})\nmod = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(mod)\ntry:\n    mod.check_blackout_window({"cd_puller_dir": ${JSON.stringify(badPuller)}, "cd_root": ${JSON.stringify(cdRoot)}}, Path(${JSON.stringify(relV1)}), ${JSON.stringify(SHA_V1)}, now_utc=datetime(2026,12,12,6,15,0,tzinfo=timezone.utc))\n    raise AssertionError("expected fail-closed on empty DEFAULT_GLOBAL_BLACKOUT_WINDOWS")\nexcept mod.MigrateError as exc:\n    assert "DEFAULT_GLOBAL_BLACKOUT_WINDOWS" in str(exc), str(exc)\nprint("ITEM7_BLACKOUT_FAILCLOSED_OK")`
    )
    expect(rItem7.stderr).toBe('')
    expect(rItem7.status).toBe(0)
    expect(rItem7.stdout).toContain('ITEM7_BLACKOUT_FAILCLOSED_OK')
  }, 60_000)

  it('covers CD-5d pure-function guards & mutations (Items 1, 2, 6, 7, 8)', () => {
    const root = makeTempDir('pd-mig-cd5d-pure-')
    const env = buildIsolatedEnv(root, { apiPort: 18510, webPort: 18512 })
    const src = fs.readFileSync(PD_MIGRATE_PY, 'utf8')

    // Mutation A (Item 7): weaken port comparison back to string match
    const patchedPort = src.replace(
      'if not (1 <= port_num <= 65535) or port_num in PROD_FORBIDDEN_PORTS:',
      'if not (1 <= port_num <= 65535) or raw_s in (DEFAULT_PROD_API_PORT, DEFAULT_PROD_WEB_PORT):'
    )
    expect(patchedPort).not.toBe(src)
    const mutPortFile = path.join(root, 'mut_port.py')
    writeFile(mutPortFile, patchedPort, 0o644)

    // Mutation B (Item 8): drop DEFAULT_PROD_CD_ROOT from prod_forbidden_roots
    const patchedRoot = src.replace(
      '        DEFAULT_PROD_RT,\n        DEFAULT_PROD_CD_ROOT,\n        DEFAULT_PROD_JCV_OPS_ROOT,',
      '        DEFAULT_PROD_RT,\n        DEFAULT_PROD_JCV_OPS_ROOT,'
    )
    expect(patchedRoot).not.toBe(src)
    const mutRootFile = path.join(root, 'mut_root.py')
    writeFile(mutRootFile, patchedRoot, 0o644)

    // Mutation C (Item 1): bypass old_sha vs receipt_old_sha check
    const patchedRestoreSha = src.replace(
      '    if old_sha != receipt_old_sha:',
      '    if False and old_sha != receipt_old_sha:'
    )
    expect(patchedRestoreSha).not.toBe(src)
    const mutRestoreShaFile = path.join(root, 'mut_restore_sha.py')
    writeFile(mutRestoreShaFile, patchedRestoreSha, 0o644)

    // Mutation D (PR #10 R2 Fix 1): drop pw_dir (acct) from _effective_home_dirs
    const patchedPwDir = src.replace(
      '    for raw in (home_dir, acct):',
      '    for raw in (home_dir,):'
    )
    expect(patchedPwDir).not.toBe(src)
    const mutPwDirFile = path.join(root, 'mut_pwdir.py')
    writeFile(mutPwDirFile, patchedPwDir, 0o644)

    const pyPureCd5d = `
import importlib.util, json, os
from pathlib import Path

def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

mod = load_mod("pd_real", ${JSON.stringify(PD_MIGRATE_PY)})
mut_port = load_mod("pd_mut_port", ${JSON.stringify(mutPortFile)})
mut_root = load_mod("pd_mut_root", ${JSON.stringify(mutRootFile)})
mut_sha = load_mod("pd_mut_sha", ${JSON.stringify(mutRestoreShaFile)})
mut_pwdir = load_mod("pd_mut_pwdir", ${JSON.stringify(mutPwDirFile)})

real_home = ${JSON.stringify(REAL_USER_HOME)}
rehearsal_base = {
    "HOME": real_home,
    "PATH": "/usr/bin:/bin",
    "PD_MIG_RT": ${JSON.stringify(env.PD_MIG_RT)},
    "PD_MIG_CD_ROOT": ${JSON.stringify(env.PD_MIG_CD_ROOT)},
    "PD_MIG_LAUNCH_AGENTS_DIR": ${JSON.stringify(env.PD_MIG_LAUNCH_AGENTS_DIR)},
    "PD_MIG_API_LABEL": "local.jcv.pd-api.rehearsal",
    "PD_MIG_WEB_LABEL": "com.portfolio.local-server.rehearsal",
    "PD_MIG_API_PORT": "18510",
    "PD_MIG_WEB_PORT": "18512",
    "PD_MIG_LAUNCHCTL_BIN": ${JSON.stringify(env.PD_MIG_LAUNCHCTL_BIN)},
}

# Item 7: leading-zero prod ports, non-ASCII digits, leading-zero collision, normalization written to cfg
for bad_ports in (
    {"PD_MIG_API_PORT": "03000"},
    {"PD_MIG_WEB_PORT": "003002"},
    {"PD_MIG_API_PORT": "018510", "PD_MIG_WEB_PORT": "18510"},
    {"PD_MIG_API_PORT": "\\u0663\\u0660\\u0660\\u0660"},
):
    cand = dict(rehearsal_base, **bad_ports)
    try:
        mod.validate_runtime_config(cand)
        raise AssertionError(f"expected port rejection for {bad_ports}")
    except mod.MigrateError:
        pass

norm_cfg = mod.validate_runtime_config(dict(rehearsal_base, PD_MIG_API_PORT="018510", PD_MIG_WEB_PORT="018512"))
assert norm_cfg["api_port"] == "18510" and norm_cfg["web_port"] == "18512", norm_cfg

# Item 7 mutation red/green
lead_zero_3000 = dict(rehearsal_base, PD_MIG_API_PORT="03000")
try:
    mod.validate_runtime_config(lead_zero_3000)
    raise AssertionError("expected real mod to reject 03000")
except mod.MigrateError:
    pass
assert mut_port.validate_runtime_config(lead_zero_3000)["api_port"] == "3000"

# Item 8: cross-root rejections across all 6 prod roots + read-only exceptions allowed
cross_root_bad = [
    {"PD_MIG_RT": "/Volumes/JCV-Projects/runtime/_cd"},
    {"PD_MIG_RT": "/Volumes/JCV-Projects/runtime/jcv-ops"},
    {"PD_MIG_BACKUP_BASE": "/Volumes/JCV-Projects/runtime/portfolio-dashboard/bkp"},
    {"PD_MIG_CD_ROOT": os.path.join(real_home, "Library", "LaunchAgents")},
    {"PD_MIG_LAUNCH_AGENTS_DIR": os.path.join(real_home, ".config", "jcv")},
    {"PD_MIG_OVERLAY_FILE": os.path.join(real_home, ".config", "jcv", "other", "secret.json")},
    {"PD_MIG_RT": os.path.join(real_home, "Library", "Logs", "pd-cd-migration-backups")},
]
for ov in cross_root_bad:
    cand = dict(rehearsal_base, **ov)
    try:
        mod.validate_runtime_config(cand)
        raise AssertionError(f"expected cross-root rejection for {ov}")
    except mod.MigrateError:
        pass

ro_ok = dict(
    rehearsal_base,
    PD_MIG_TOOLCHAIN_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin",
    PD_MIG_CD_PULLER_DIR="/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current",
)
assert mod.validate_runtime_config(ro_ok)["mode"] == "rehearsal"

# Item 8 mutation red/green
rt_is_cd = dict(rehearsal_base, PD_MIG_RT="/Volumes/JCV-Projects/runtime/_cd")
try:
    mod.validate_runtime_config(rt_is_cd)
    raise AssertionError("expected real mod to reject PD_MIG_RT=/Volumes/JCV-Projects/runtime/_cd")
except mod.MigrateError:
    pass
assert mut_root.validate_runtime_config(rt_is_cd)["rt"] == "/Volumes/JCV-Projects/runtime/_cd"

# Item 2: load_receipt mode checks & prod validate_backup_dir rejections
r_root = Path(${JSON.stringify(root)})
r_dir = r_root / "receipts_mode"
r_dir.mkdir(parents=True, exist_ok=True)
(r_dir / "receipt-backup.json").write_text(json.dumps({"ok": True, "step": "backup", "mode": "rehearsal", "old_sha": ${JSON.stringify(OLD_SHA)}}), encoding="utf-8")
(r_dir / "receipt-plists.json").write_text(json.dumps({"ok": True, "step": "plists"}), encoding="utf-8")
for bad_call in (
    lambda: mod.load_receipt(r_dir, "backup", "prod"),
    lambda: mod.load_receipt(r_dir, "plists", "prod"),
):
    try:
        bad_call()
        raise AssertionError("expected mode mismatch rejection")
    except mod.MigrateError as exc:
        assert "模式不符" in str(exc), str(exc)

prod_cfg = mod.validate_runtime_config({"HOME": ${JSON.stringify(env.HOME)}, "PATH": "/usr/bin:/bin"}, has_owner_consent=True)
for bad_bkp in (
    Path(${JSON.stringify(env.PD_MIG_RT)}) / "migration-backups" / "b1",
    Path(${JSON.stringify(root)}) / ".tmp" / "b1",
    Path(prod_cfg["backup_base"]) / "rehearsal" / "b1",
    Path(prod_cfg["backup_base"]) / ".tmp" / "b1",
):
    try:
        mod.validate_backup_dir(prod_cfg, bad_bkp, source="--backup-dir")
        raise AssertionError(f"expected prod backup_dir rejection for {bad_bkp}")
    except mod.MigrateError:
        pass
prod_bkp_with_reh = Path(prod_cfg["backup_base"]) / "mixed"
prod_bkp_with_reh.mkdir(parents=True, exist_ok=True)
(prod_bkp_with_reh / "receipt-backup.json").write_text(json.dumps({"ok": True, "step": "backup", "mode": "rehearsal"}), encoding="utf-8")
try:
    mod.validate_backup_dir(prod_cfg, prod_bkp_with_reh, source="--backup-dir")
    raise AssertionError("expected prod rejection of rehearsal receipt inside backup_dir")
except mod.MigrateError as exc:
    assert "非正式模式收據" in str(exc), str(exc)

# Item 1: validate_restore_old_sha + mutation red/green
rt_path = Path(${JSON.stringify(env.PD_MIG_RT)})
old_rel = rt_path / "releases" / ${JSON.stringify(OLD_SHA)}
other_rel = rt_path / "releases" / ${JSON.stringify(SHA_V1)}
good_api_doc = {"WorkingDirectory": str(old_rel), "EnvironmentVariables": {"EXPECTED_REPO_DIR": str(old_rel)}, "ProgramArguments": ["node", str(old_rel / "scripts/vercel-api-server.mjs")]}
good_web_doc = {"WorkingDirectory": str(old_rel), "ProgramArguments": ["node", str(old_rel / "scripts/local-preview-server.mjs"), "--root", str(old_rel / "dist")]}
bad_api_doc = {"WorkingDirectory": str(other_rel), "EnvironmentVariables": {"EXPECTED_REPO_DIR": str(other_rel)}, "ProgramArguments": ["node", str(other_rel / "scripts/vercel-api-server.mjs")]}
bad_web_doc = {"WorkingDirectory": str(other_rel), "ProgramArguments": ["node", str(other_rel / "scripts/local-preview-server.mjs"), "--root", str(other_rel / "dist")]}
cur_api_doc = {"WorkingDirectory": str(rt_path / "current"), "EnvironmentVariables": {"EXPECTED_REPO_DIR": str(rt_path / "current")}, "ProgramArguments": ["node", str(rt_path / "current/scripts/vercel-api-server.mjs")]}
bkp_receipt = {"ok": True, "step": "backup", "mode": "rehearsal", "old_sha": ${JSON.stringify(OLD_SHA)}}

for args in (
    (${JSON.stringify(SHA_V1)}, bkp_receipt, good_api_doc, good_web_doc),
    (${JSON.stringify(OLD_SHA)}, bkp_receipt, bad_api_doc, good_web_doc),
    (${JSON.stringify(OLD_SHA)}, bkp_receipt, good_api_doc, bad_web_doc),
    (${JSON.stringify(OLD_SHA)}, bkp_receipt, cur_api_doc, good_web_doc),
):
    try:
        mod.validate_restore_old_sha(*args, rt_path)
        raise AssertionError("expected validate_restore_old_sha failure")
    except mod.MigrateError:
        pass

try:
    mod.validate_restore_old_sha(${JSON.stringify(SHA_V1)}, bkp_receipt, bad_api_doc, bad_web_doc, rt_path)
    raise AssertionError("expected real mod to reject mismatched old_sha")
except mod.MigrateError as exc:
    assert "不符" in str(exc), str(exc)
assert mut_sha.validate_restore_old_sha(${JSON.stringify(SHA_V1)}, bkp_receipt, bad_api_doc, bad_web_doc, rt_path) == other_rel

# Item 6: parser defaults
parsed_res = mod.build_parser().parse_args(["restore", "--old-sha", ${JSON.stringify(OLD_SHA)}])
assert parsed_res.bootout_timeout_sec == 30
assert parsed_res.ready_timeout_sec == 90
assert parsed_res.skip_registry_update is False

# PR #10 R2 Fix 1: both HOME and injectable account pw_dir checked in pure guards + mutation red/green
fake_env_home = os.path.join(${JSON.stringify(root)}, "fake-env-home")
fake_acct_home = os.path.join(${JSON.stringify(root)}, "fake-acct-home")
os.makedirs(fake_env_home, exist_ok=True)
os.makedirs(fake_acct_home, exist_ok=True)
acct_rehearsal_base = dict(rehearsal_base, HOME=fake_env_home)

for acct_bad in (
    {"PD_MIG_LAUNCH_AGENTS_DIR": os.path.join(fake_acct_home, "Library", "LaunchAgents")},
    {"PD_MIG_BACKUP_BASE": os.path.join(fake_acct_home, "Library", "Logs", "pd-cd-migration-backups")},
    {"PD_MIG_OVERLAY_FILE": os.path.join(fake_acct_home, ".config", "jcv", "other", "secret.json")},
    {
        "PD_MIG_LAUNCHCTL_BIN": "/bin/launchctl",
        "PD_MIG_REHEARSAL_REAL_LAUNCHCTL": "1",
        "PD_MIG_LAUNCH_AGENTS_DIR": os.path.join(fake_acct_home, "Library", "LaunchAgents", "sub"),
    },
):
    cand = dict(acct_rehearsal_base, **acct_bad)
    try:
        mod.validate_runtime_config(cand, account_home_dir=fake_acct_home)
        raise AssertionError(f"expected pw_dir rejection for {acct_bad}")
    except mod.MigrateError:
        pass

acct_cfg = mod.validate_runtime_config(acct_rehearsal_base, account_home_dir=fake_acct_home)
try:
    mod.validate_backup_dir(acct_cfg, Path(fake_acct_home) / "Library" / "Logs" / "pd-cd-migration-backups" / "b1", source="--backup-dir")
    raise AssertionError("expected validate_backup_dir rejection for pw_dir backup root")
except mod.MigrateError:
    pass

# Mutation red/green: dropping pw_dir lets acct_home leak pass
acct_overlay_leak = dict(acct_rehearsal_base, PD_MIG_OVERLAY_FILE=os.path.join(fake_acct_home, ".config", "jcv", "secret.json"))
try:
    mod.validate_runtime_config(acct_overlay_leak, account_home_dir=fake_acct_home)
    raise AssertionError("expected real_mod to reject acct_home overlay")
except mod.MigrateError:
    pass
assert mut_pwdir.validate_runtime_config(acct_overlay_leak, account_home_dir=fake_acct_home)["mode"] == "rehearsal"

acct_la_leak = dict(
    acct_rehearsal_base,
    PD_MIG_LAUNCHCTL_BIN="/bin/launchctl",
    PD_MIG_REHEARSAL_REAL_LAUNCHCTL="1",
    PD_MIG_LAUNCH_AGENTS_DIR=os.path.join(fake_acct_home, "Library", "LaunchAgents", "sub"),
)
try:
    mod.validate_runtime_config(acct_la_leak, account_home_dir=fake_acct_home)
    raise AssertionError("expected real_mod to reject acct_home LaunchAgents")
except mod.MigrateError:
    pass
assert mut_pwdir.validate_runtime_config(acct_la_leak, account_home_dir=fake_acct_home)["mode"] == "rehearsal"

print("CD5D_PURE_GUARDS_OK")
`
    const res = runPyEval(env, root, pyPureCd5d)
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('CD5D_PURE_GUARDS_OK')
  }, 60_000)

  it('covers CD-5e guards & mutations: missing PD registry entry and case-insensitive path guard', () => {
    const root = makeTempDir('pd-mig-cd5e-pure-')
    const env = buildIsolatedEnv(root, { apiPort: 18514, webPort: 18516 })
    const src = fs.readFileSync(PD_MIGRATE_PY, 'utf8')

    // Mutation E (CD-5e Item 3): revert check_registry_pd_disabled back to silent pass when PD is missing
    const oldCheckRegTarget = `def check_registry_pd_disabled(cd_root: Path) -> None:
    reg_path = cd_root / "registry.json"
    reg = _load_registry_json(reg_path, for_restore=False)
    entries = [
        entry
        for entry in reg.get("repos", [])
        if isinstance(entry, dict) and entry.get("repo") == REPO_KEY
    ]
    if not entries:
        raise MigrateError(f"registry.json 找不到 {REPO_KEY}：{reg_path}")
    if any(bool(entry.get("enabled")) for entry in entries):
        raise MigrateError(f"演練期間 registry.json 中 {REPO_KEY} 的 enabled 必須為 false")`
    const patchedCheckReg = src.replace(
      oldCheckRegTarget,
      `def check_registry_pd_disabled(cd_root: Path) -> None:
    reg_path = cd_root / "registry.json"
    reg = _load_registry_json(reg_path, for_restore=False)
    for entry in reg.get("repos", []):
        if isinstance(entry, dict) and entry.get("repo") == REPO_KEY and entry.get("enabled"):
            raise MigrateError("演練期間 registry.json 中 qw2811569/portfolio-dashboard 的 enabled 必須為 false")`
    )
    expect(patchedCheckReg).not.toBe(src)
    const mutRegFile = path.join(root, 'mut_reg.py')
    writeFile(mutRegFile, patchedCheckReg, 0o644)

    // Mutation F (CD-5e Item 4): revert is_path_inside to plain relative_to (no samefile / casefold)
    const isPathStart = src.indexOf('def is_path_inside(candidate: str, parent: str) -> bool:')
    const isPathEnd = src.indexOf('\n\ndef assert_partial_vars_complete', isPathStart)
    expect(isPathStart).toBeGreaterThan(-1)
    expect(isPathEnd).toBeGreaterThan(isPathStart)
    const patchedCase =
      src.slice(0, isPathStart) +
      `def is_path_inside(candidate: str, parent: str) -> bool:
    cand = Path(realpath_str(candidate))
    base = Path(realpath_str(parent))
    try:
        cand.relative_to(base)
        return True
    except ValueError:
        return False` +
      src.slice(isPathEnd)
    expect(patchedCase).not.toBe(src)
    const mutCaseFile = path.join(root, 'mut_case.py')
    writeFile(mutCaseFile, patchedCase, 0o644)

    const pyPureCd5e = `
import importlib.util, json, os
from pathlib import Path

def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

mod = load_mod("pd_real", ${JSON.stringify(PD_MIGRATE_PY)})
mut_reg = load_mod("pd_mut_reg", ${JSON.stringify(mutRegFile)})
mut_case = load_mod("pd_mut_case", ${JSON.stringify(mutCaseFile)})

# Item 3: check_registry_pd_disabled rejects missing PD entry
cd_root_dir = Path(${JSON.stringify(root)}) / "cd_root_missing_pd"
cd_root_dir.mkdir(parents=True, exist_ok=True)
reg_file = cd_root_dir / "registry.json"

for repos in ([], [{"repo": "qw2811569/other-repo", "enabled": False}]):
    reg_file.write_text(json.dumps({"schema": "jcv.cd-registry/v1", "repos": repos}), encoding="utf-8")
    try:
        mod.check_registry_pd_disabled(cd_root_dir)
        raise AssertionError(f"expected MigrateError for missing PD in {repos}")
    except mod.MigrateError as exc:
        assert "找不到 qw2811569/portfolio-dashboard" in str(exc), str(exc)

# Mutation red/green for Item 3
assert mut_reg.check_registry_pd_disabled(cd_root_dir) is None

reg_file.write_text(json.dumps({"schema": "jcv.cd-registry/v1", "repos": [{"repo": "qw2811569/portfolio-dashboard", "enabled": False}]}), encoding="utf-8")
mod.check_registry_pd_disabled(cd_root_dir)

reg_file.write_text(json.dumps({"schema": "jcv.cd-registry/v1", "repos": [{"repo": "qw2811569/portfolio-dashboard", "enabled": True}]}), encoding="utf-8")
try:
    mod.check_registry_pd_disabled(cd_root_dir)
    raise AssertionError("expected MigrateError when PD enabled is True")
except mod.MigrateError as exc:
    assert "enabled 必須為 false" in str(exc), str(exc)

# Item 4: is_path_inside with injectable fake roots (works on both macOS APFS and case-sensitive Linux)
fake_env_home = os.path.join(${JSON.stringify(root)}, "case-env-home")
fake_acct_home = os.path.join(${JSON.stringify(root)}, "case-acct-home")
os.makedirs(fake_env_home, exist_ok=True)
fake_la_real = os.path.join(fake_acct_home, "Library", "LaunchAgents")
os.makedirs(fake_la_real, exist_ok=True)
# Note: Library/Logs/pd-cd-migration-backups and .config/jcv intentionally do NOT exist yet

la_case_exact = os.path.join(fake_acct_home, "library", "launchagents")
la_case_nested = os.path.join(fake_acct_home, "library", "launchagents", "NewSub", "nested")
la_case_enclosing = os.path.join(fake_acct_home, "library")
bkp_prod_root = os.path.join(fake_acct_home, "Library", "Logs", "pd-cd-migration-backups")
bkp_case_nested = os.path.join(fake_acct_home, "library", "logs", "PD-CD-MIGRATION-BACKUPS", "run1")

assert mod.is_path_inside(la_case_exact, fake_la_real) is True
assert mod.is_path_inside(la_case_nested, fake_la_real) is True
assert mod.is_path_inside(fake_la_real, la_case_enclosing) is True
assert mod.is_path_inside(bkp_case_nested, bkp_prod_root) is True

# Negative siblings must NOT match
assert mod.is_path_inside(os.path.join(fake_acct_home, "Library", "LaunchAgents-rehearsal"), fake_la_real) is False
assert mod.is_path_inside(os.path.join(fake_acct_home, "Library", "Other"), fake_la_real) is False
assert mod.is_path_inside(os.path.join(fake_acct_home, "library", "logs", "pd-cd-migration-backups-other", "run1"), bkp_prod_root) is False

rehearsal_base = {
    "HOME": fake_env_home,
    "PATH": "/usr/bin:/bin",
    "PD_MIG_RT": ${JSON.stringify(env.PD_MIG_RT)},
    "PD_MIG_CD_ROOT": ${JSON.stringify(env.PD_MIG_CD_ROOT)},
    "PD_MIG_LAUNCH_AGENTS_DIR": ${JSON.stringify(env.PD_MIG_LAUNCH_AGENTS_DIR)},
    "PD_MIG_API_LABEL": "local.jcv.pd-api.rehearsal",
    "PD_MIG_WEB_LABEL": "com.portfolio.local-server.rehearsal",
    "PD_MIG_API_PORT": "18514",
    "PD_MIG_WEB_PORT": "18516",
    "PD_MIG_LAUNCHCTL_BIN": ${JSON.stringify(env.PD_MIG_LAUNCHCTL_BIN)},
}

for bad_ov in (
    {"PD_MIG_LAUNCH_AGENTS_DIR": la_case_nested},
    {"PD_MIG_LAUNCH_AGENTS_DIR": la_case_enclosing},
    {"PD_MIG_BACKUP_BASE": bkp_case_nested},
    {"PD_MIG_OVERLAY_FILE": os.path.join(fake_acct_home, ".CONFIG", "JCV", "secret.json")},
):
    cand = dict(rehearsal_base, **bad_ov)
    try:
        mod.validate_runtime_config(cand, account_home_dir=fake_acct_home)
        raise AssertionError(f"expected casefold/samefile rejection for {bad_ov}")
    except mod.MigrateError:
        pass

sibling_ok = dict(rehearsal_base, PD_MIG_LAUNCH_AGENTS_DIR=os.path.join(fake_acct_home, "Library", "LaunchAgents-rehearsal"))
assert mod.validate_runtime_config(sibling_ok, account_home_dir=fake_acct_home)["mode"] == "rehearsal"

# Mutation red/green for Item 4
assert mut_case.is_path_inside(la_case_nested, fake_la_real) is False
assert mut_case.is_path_inside(bkp_case_nested, bkp_prod_root) is False
assert mut_case.validate_runtime_config(dict(rehearsal_base, PD_MIG_LAUNCH_AGENTS_DIR=la_case_nested), account_home_dir=fake_acct_home)["mode"] == "rehearsal"
assert mut_case.validate_runtime_config(dict(rehearsal_base, PD_MIG_BACKUP_BASE=bkp_case_nested), account_home_dir=fake_acct_home)["mode"] == "rehearsal"

print("CD5E_PURE_GUARDS_OK")
`
    const res = runPyEval(env, root, pyPureCd5e)
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('CD5E_PURE_GUARDS_OK')
  }, 60_000)

  it('covers CD-5d Items 1, 2, 6, 9, 11: restore SHA/plist prechecks, backup-dir/mode isolation, split timeouts, plists registry check, and corrupted registry --skip-registry-update', async () => {
    const root = makeTempDir('pd-mig-cd5d-126911-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlLog = path.join(root, 'lctl.log')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = buildIsolatedEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      extra: { FAKE_LCTL_LOG: lctlLog },
    })
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    writeFile(path.join(envDir, '.env.local'), 'PORT=1\n', 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    const regPath = path.join(cdRoot, 'registry.json')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })

    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const rBkp = runPyMigrate(['backup'], env, root)
    expect(rBkp.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rBkp.stdout)?.[1] ?? ''
    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    // Item 9: plists refuses when registry enabled: true without modifying live plists
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    const apiBeforeRaw = fs.readFileSync(apiPlist)
    const rPlistsRegOn = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(rPlistsRegOn.status).not.toBe(0)
    expect(rPlistsRegOn.stderr).toContain('enabled 必須為 false')
    expect(fs.readFileSync(apiPlist)).toEqual(apiBeforeRaw)

    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)

    // Item 1: restore aborts on wrong --old-sha or wrong .plist.before release with zero writes & zero launchctl calls
    const snapBefore = {
      api: fs.readFileSync(apiPlist),
      web: fs.readFileSync(webPlist),
      reg: fs.readFileSync(regPath),
      receipts: fs.readdirSync(backupDir).sort(),
    }
    fs.writeFileSync(lctlLog, '')
    const rWrongSha = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', SHA_V1, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rWrongSha.status).not.toBe(0)
    expect(rWrongSha.stderr).toContain('old_sha')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    expect(fs.readFileSync(apiPlist)).toEqual(snapBefore.api)
    expect(fs.readFileSync(webPlist)).toEqual(snapBefore.web)
    expect(fs.readdirSync(backupDir).sort()).toEqual(snapBefore.receipts)

    const webBeforePath = path.join(backupDir, `${WEB_LABEL}.plist.before`)
    const origWebBefore = fs.readFileSync(webBeforePath)
    writePlist(env, root, webBeforePath, {
      label: WEB_LABEL,
      programArgs: [
        process.execPath,
        path.join(relV1, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relV1, 'dist'),
        '--port',
        String(webPort),
      ],
      workingDir: relV1,
    })
    fs.writeFileSync(lctlLog, '')
    const rWrongWebBefore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rWrongWebBefore.status).not.toBe(0)
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    expect(fs.readFileSync(apiPlist)).toEqual(snapBefore.api)
    expect(fs.readFileSync(webPlist)).toEqual(snapBefore.web)
    fs.writeFileSync(webBeforePath, origWebBefore)

    // Item 2: rehearsal --backup-dir outside RT/backup_base, poisoned .latest, and prod receipt in rehearsal -> zero writes & zero launchctl calls
    const outsideBkp = path.join(root, 'outside-backup')
    fs.mkdirSync(outsideBkp, { recursive: true })
    fs.writeFileSync(lctlLog, '')
    const rOutsideBkp = runPyMigrate(
      ['restore', '--backup-dir', outsideBkp, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rOutsideBkp.status).not.toBe(0)
    expect(rOutsideBkp.stderr).toContain('必須位於 PD_MIG_RT')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')

    const latestFile = path.join(rt, 'migration-backups', '.latest')
    const origLatest = fs.readFileSync(latestFile, 'utf8')
    fs.writeFileSync(latestFile, outsideBkp + '\n')
    const rPoisonLatest = runPyMigrate(['link', '--sha', SHA_V1], env, root)
    expect(rPoisonLatest.status).not.toBe(0)
    expect(rPoisonLatest.stderr).toContain('.latest')
    expect(fs.readdirSync(outsideBkp)).toEqual([])
    fs.writeFileSync(latestFile, origLatest)

    const bkpReceiptPath = path.join(backupDir, 'receipt-backup.json')
    const origBkpReceipt = fs.readFileSync(bkpReceiptPath, 'utf8')
    const prodModeDoc = { ...JSON.parse(origBkpReceipt), mode: 'prod' }
    fs.writeFileSync(bkpReceiptPath, JSON.stringify(prodModeDoc) + '\n')
    fs.writeFileSync(lctlLog, '')
    const rWrongModeRestore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rWrongModeRestore.status).not.toBe(0)
    expect(rWrongModeRestore.stderr).toContain('模式不符')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    fs.writeFileSync(bkpReceiptPath, origBkpReceipt)

    // Item 11: corrupted registry.json -> MigrateError (no Traceback) + zero writes/launchctl; --skip-registry-update succeeds & records flag
    fs.writeFileSync(regPath, '{corrupted_json')
    fs.writeFileSync(lctlLog, '')
    const rCorruptReg = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rCorruptReg.status).not.toBe(0)
    expect(rCorruptReg.stderr).toContain('--skip-registry-update')
    expect(rCorruptReg.stderr).not.toContain('Traceback')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    expect(fs.readFileSync(apiPlist)).toEqual(snapBefore.api)

    const rSkipReg = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--skip-registry-update',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rSkipReg.status).toBe(0)
    expect(
      JSON.parse(fs.readFileSync(path.join(backupDir, 'receipt-restore.json'), 'utf8'))
        .skip_registry_update
    ).toBe(true)

    // PR #10 R1 Fix 3 + CD-5e Item 3: missing PD entry must abort link, plists, AND restore --skip-registry-update without mutating disk
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)

    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/other-repo', enabled: true }],
      }) + '\n',
      0o644
    )
    const currentTargetBeforeMissingPd = fs.readlinkSync(path.join(rt, 'current'))
    const apiSnapForReg = fs.readFileSync(apiPlist)
    const webSnapForReg = fs.readFileSync(webPlist)

    const rLinkMissingPd = runPyMigrate(
      ['link', '--sha', SHA_V1, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rLinkMissingPd.status).not.toBe(0)
    expect(rLinkMissingPd.stderr).toContain('找不到 qw2811569/portfolio-dashboard')
    expect(fs.readlinkSync(path.join(rt, 'current'))).toBe(currentTargetBeforeMissingPd)

    const rPlistsMissingPd = runPyMigrate(['plists', '--backup-dir', backupDir], env, root)
    expect(rPlistsMissingPd.status).not.toBe(0)
    expect(rPlistsMissingPd.stderr).toContain('找不到 qw2811569/portfolio-dashboard')
    expect(fs.readFileSync(apiPlist)).toEqual(apiSnapForReg)
    expect(fs.readFileSync(webPlist)).toEqual(webSnapForReg)

    fs.writeFileSync(lctlLog, '')
    const rSkipMissingPd = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--skip-registry-update',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rSkipMissingPd.status).not.toBe(0)
    expect(rSkipMissingPd.stderr).toContain('找不到 qw2811569/portfolio-dashboard')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    expect(fs.readFileSync(apiPlist)).toEqual(apiSnapForReg)

    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    const rSkipReadableEnabled = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--skip-registry-update',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rSkipReadableEnabled.status).toBe(0)
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8')).repos[0].enabled).toBe(false)
    expect(
      JSON.parse(fs.readFileSync(path.join(backupDir, 'receipt-restore.json'), 'utf8'))
        .skip_registry_update
    ).toBe(false)

    // PR #10 R2 Fix 2: missing registry.json (restore without flag aborts, restore --skip-registry-update skips & records true, symlink always refused, other subcommands abort)
    fs.unlinkSync(regPath)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).not.toBe(0)
    const rLinkMissingReg = runPyMigrate(
      ['link', '--sha', SHA_V1, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rLinkMissingReg.status).not.toBe(0)
    expect(rLinkMissingReg.stderr).toContain('找不到 registry.json')

    const apiSnapMissingReg = fs.readFileSync(apiPlist)
    fs.writeFileSync(lctlLog, '')
    const rRestoreMissingNoFlag = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rRestoreMissingNoFlag.status).not.toBe(0)
    expect(rRestoreMissingNoFlag.stderr).toContain('--skip-registry-update')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    expect(fs.readFileSync(apiPlist)).toEqual(apiSnapMissingReg)

    const rRestoreMissingWithFlag = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--skip-registry-update',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rRestoreMissingWithFlag.status).toBe(0)
    expect(
      JSON.parse(fs.readFileSync(path.join(backupDir, 'receipt-restore.json'), 'utf8'))
        .skip_registry_update
    ).toBe(true)

    const symlinkRegTarget = path.join(root, 'symlink-reg-target.json')
    writeFile(
      symlinkRegTarget,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    fs.symlinkSync(symlinkRegTarget, regPath)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).not.toBe(0)
    fs.writeFileSync(lctlLog, '')
    const rRestoreSymlinkReg = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--skip-registry-update',
        ...webProbeArgs(env),
      ],
      env,
      root
    )
    expect(rRestoreSymlinkReg.status).not.toBe(0)
    expect(rRestoreSymlinkReg.stderr).toContain('符號連結')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    fs.unlinkSync(regPath)

    // Normal restore records skip_registry_update: false
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)
    const rNormalRestore = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, ...webProbeArgs(env)],
      env,
      root
    )
    expect(rNormalRestore.status).toBe(0)
    expect(
      JSON.parse(fs.readFileSync(path.join(backupDir, 'receipt-restore.json'), 'utf8'))
        .skip_registry_update
    ).toBe(false)

    // Item 6: --ready-timeout-sec is independent of --bootout-timeout-sec
    const apiBeforePath = path.join(backupDir, `${API_LABEL}.plist.before`)
    writePlist(env, root, apiBeforePath, {
      label: API_LABEL,
      programArgs: [process.execPath, '-e', 'setTimeout(() => {}, 15000)'],
      workingDir: relOld,
      envVars: { EXPECTED_REPO_DIR: relOld },
    })
    writePlist(env, root, webBeforePath, {
      label: WEB_LABEL,
      // 退回的 3002 必須限定只聽本機（PD-31 第 5 輪）；`--` 之後的參數 node 不解析
      programArgs: [
        process.execPath,
        '-e',
        'setTimeout(() => {}, 15000)',
        '--',
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })
    const t0 = Date.now()
    const rReadySplit = runPyMigrate(
      [
        'restore',
        '--backup-dir',
        backupDir,
        '--old-sha',
        OLD_SHA,
        '--bootout-timeout-sec',
        '10',
        '--ready-timeout-sec',
        '1',
      ],
      env,
      root
    )
    const elapsedMs = Date.now() - t0
    expect(rReadySplit.status).not.toBe(0)
    expect(rReadySplit.stderr).toContain('1 秒內未就緒')
    expect(elapsedMs).toBeLessThan(8000)
  }, 90_000)

  it('covers CD-5d Items 3, 4, 10: drill-reject live/reason verification, archive-release preconditions/idempotent reuse, and unified self+downstream receipt invalidation', async () => {
    const root = makeTempDir('pd-mig-cd5d-3410-')
    // Item 10 static check: single RECEIPT_PIPELINE_ORDER definition in pd-migrate.py
    const pySource = fs.readFileSync(PD_MIGRATE_PY, 'utf8')
    expect(pySource.match(/RECEIPT_PIPELINE_ORDER\s*:/gu) ?? []).toHaveLength(1)
    expect(pySource).not.toContain('"seed-state",\n            "drill-switch",')

    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = buildIsolatedEnv(root, { apiPort, webPort, fakeLaunchctl: fakeLctl })
    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
    const envDir = path.join(rt, 'rehearsal-env')
    const dataDir = path.join(rt, 'rehearsal-data')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    writeFile(path.join(envDir, '.env.local'), 'PORT=1\n', 0o600)
    writeFile(path.join(rt, 'private-overlay.json'), '{"schemaVersion":1}\n', 0o600)

    const relOld = buildVerifiableDrillRelease(rt, OLD_SHA, {
      assetName: 'assets/main-old.js',
      overlayDigest: 'a'.repeat(64),
    })
    const relV1 = buildVerifiableDrillRelease(rt, SHA_V1, {
      assetName: 'assets/main-v1.js',
      overlayDigest: 'b'.repeat(64),
    })
    const relV2 = buildVerifiableDrillRelease(rt, SHA_V2, {
      assetName: 'assets/main-v2.js',
      overlayDigest: 'c'.repeat(64),
    })

    const regPath = path.join(cdRoot, 'registry.json')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(env, root, apiPlist, {
      label: API_LABEL,
      programArgs: [process.execPath, path.join(relOld, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        APP_BUILD_SHA: OLD_SHA,
        GIT_SHA: OLD_SHA,
        APP_OVERLAY_DIGEST: 'a'.repeat(64),
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relOld,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
        ...API_PROXY_FIXTURE_ENV,
      },
    })
    writePlist(env, root, webPlist, {
      label: WEB_LABEL,
      envVars: webProxyEnv(env),
      programArgs: [
        process.execPath,
        path.join(relOld, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(relOld, 'dist'),
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
      ],
      workingDir: relOld,
    })

    const domain = `gui/${process.getuid?.() ?? 501}`
    bootstrapFakeLaunchctl(fakeLctl, domain, apiPlist, env, root)
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const rB = runPyMigrate(['backup'], env, root)
    expect(rB.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rB.stdout)?.[1] ?? ''
    expect(
      runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env, root).status).toBe(0)
    expect(
      runPyMigrate(
        ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)
    expect(
      runPyMigrate(['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    // Item 3a: drill-reject fails if live servers are down
    expect(
      launchIsolatedChild(fakeLctl, ['bootout', `${domain}/${WEB_LABEL}`], { env, testRoot: root })
        .status
    ).toBe(0)
    const rRejServerDown = runPyMigrate(
      ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rRejServerDown.status).not.toBe(0)
    expect(rRejServerDown.stderr).toContain('現行版本')
    expect(fs.existsSync(path.join(backupDir, 'receipt-drill-reject.json'))).toBe(false)

    // Bring web back up, then delete V1 dist/index.html -> drill-reject must NOT treat missing file as mismatch rejection
    bootstrapFakeLaunchctl(fakeLctl, domain, webPlist, env, root)
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${webPort}/`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }
    const v1IndexPath = path.join(relV1, 'dist', 'index.html')
    const origV1Index = fs.readFileSync(v1IndexPath)
    fs.unlinkSync(v1IndexPath)
    const rRejMissingFile = runPyMigrate(
      ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
      env,
      root
    )
    expect(rRejMissingFile.status).not.toBe(0)
    expect(rRejMissingFile.stderr).toContain('缺少 dist/')
    expect(fs.existsSync(path.join(backupDir, 'receipt-drill-reject.json'))).toBe(false)
    fs.writeFileSync(v1IndexPath, origV1Index)

    // Item 3b: pure helper rejects connection failure / non-JSON output
    const rRejHelper = runPyEval(
      env,
      root,
      `import importlib.util\nfrom pathlib import Path\nspec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})\nmod = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(mod)\nfor bad_err in ("not json", '{"ok": false, "error": "healthcheck 逾時失敗：API /healthz 連線失敗"}'):\n    try:\n        mod._verify_healthcheck_mismatch_rejection(bad_err, "", ${JSON.stringify(SHA_V1)}, Path(${JSON.stringify(relV1)}))\n        raise AssertionError("expected rejection")\n    except mod.MigrateError:\n        pass\nprint("DRILL_REJECT_HELPER_OK")`
    )
    expect(rRejHelper.status).toBe(0)
    expect(rRejHelper.stdout).toContain('DRILL_REJECT_HELPER_OK')

    // Complete drill-reject & rollback-to
    expect(
      runPyMigrate(
        ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    // Item 4a: archive-release refuses without verify receipt
    const rArchNoVerify = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchNoVerify.status).not.toBe(0)
    expect(rArchNoVerify.stderr).toContain('verify')

    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '1', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).toBe(0)

    // Item 4b: archive-release refuses when registry enabled: true
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: true }],
      }) + '\n',
      0o644
    )
    const rArchRegOn = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchRegOn.status).not.toBe(0)
    expect(rArchRegOn.stderr).toContain('enabled 必須為 false')
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )

    // Item 4c: archive-release refuses SHA != drill-switch SHA
    const rArchWrongSha = runPyMigrate(
      ['archive-release', '--sha', OLD_SHA, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchWrongSha.status).not.toBe(0)
    expect(rArchWrongSha.stderr).toContain('drill-switch')

    const rebuildReleaseMeta = (
      dir,
      { targetSha, runId, builtAt, corruptSum = false, extraWrite = null }
    ) => {
      if (extraWrite) extraWrite(dir)
      const canonicalPath = path.join(dir, '.jcv-release-manifest.json')
      const publicPath = path.join(dir, 'dist', 'release-manifest.json')
      const canDoc = {
        ...JSON.parse(fs.readFileSync(canonicalPath, 'utf8')),
        targetSha,
        runId,
        builtAt,
      }
      const pubDoc = {
        ...JSON.parse(fs.readFileSync(publicPath, 'utf8')),
        targetSha,
        runId,
        builtAt,
      }
      writeFile(canonicalPath, JSON.stringify(canDoc) + '\n', 0o600)
      writeFile(publicPath, JSON.stringify(pubDoc) + '\n', 0o644)
      const lines = []
      const walk = (cur) => {
        for (const entry of fs
          .readdirSync(cur, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(cur, entry.name)
          if (entry.isSymbolicLink()) continue
          if (entry.isDirectory()) walk(full)
          else if (entry.isFile()) {
            const rel = path.relative(dir, full).split(path.sep).join('/')
            if (rel === 'SHA256SUMS') continue
            let digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
            if (corruptSum && rel === 'dist/index.html') digest = '0'.repeat(64)
            lines.push(`${digest}  ${rel}`)
          }
        }
      }
      walk(dir)
      writeFile(path.join(dir, 'SHA256SUMS'), lines.join('\n') + '\n', 0o644)
    }

    // Item 4d / R1 Fix 1 rejections: code diff, targetSha mismatch, bad SHA256SUMS -> must abort WITHOUT moving or invalidating receipts
    const archiveV2 = path.join(rt, 'archive', SHA_V2)
    const verifyReceiptPath = path.join(backupDir, 'receipt-verify.json')
    const verifyBeforeArch = fs.readFileSync(verifyReceiptPath, 'utf8')
    const invCountBeforeArch = fs
      .readdirSync(backupDir)
      .filter((n) => n.startsWith('receipt-verify.json.invalidated-')).length

    // (1) Code file diff (even with regenerated SHA256SUMS)
    fs.cpSync(relV2, archiveV2, { recursive: true })
    rebuildReleaseMeta(archiveV2, {
      targetSha: SHA_V2,
      runId: 'drill-code-diff',
      builtAt: '2026-12-11T01:00:00.000Z',
      extraWrite: (d) =>
        fs.writeFileSync(path.join(d, 'api', 'ping.js'), 'export default () => {}\n'),
    })
    const rArchCodeDiff = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchCodeDiff.status).not.toBe(0)
    expect(rArchCodeDiff.stderr).toContain('不一致')
    expect(fs.existsSync(relV2)).toBe(true)
    expect(fs.readFileSync(verifyReceiptPath, 'utf8')).toBe(verifyBeforeArch)
    expect(
      fs.readdirSync(backupDir).filter((n) => n.startsWith('receipt-verify.json.invalidated-'))
        .length
    ).toBe(invCountBeforeArch)

    // (2) targetSha mismatch in manifest (even with valid SHA256SUMS)
    fs.rmSync(archiveV2, { recursive: true, force: true })
    fs.cpSync(relV2, archiveV2, { recursive: true })
    rebuildReleaseMeta(archiveV2, {
      targetSha: SHA_V1,
      runId: 'drill-bad-target-sha',
      builtAt: '2026-12-11T01:10:00.000Z',
    })
    const rArchBadSha = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchBadSha.status).not.toBe(0)
    expect(rArchBadSha.stderr).toContain('targetSha')
    expect(fs.existsSync(relV2)).toBe(true)
    expect(fs.readFileSync(verifyReceiptPath, 'utf8')).toBe(verifyBeforeArch)

    // (3) SHA256SUMS verification failure
    fs.rmSync(archiveV2, { recursive: true, force: true })
    fs.cpSync(relV2, archiveV2, { recursive: true })
    rebuildReleaseMeta(archiveV2, {
      targetSha: SHA_V2,
      runId: 'drill-bad-sums',
      builtAt: '2026-12-11T01:20:00.000Z',
      corruptSum: true,
    })
    const rArchBadSums = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchBadSums.status).not.toBe(0)
    expect(rArchBadSums.stderr).toContain('SHA256SUMS')
    expect(fs.existsSync(relV2)).toBe(true)
    expect(fs.readFileSync(verifyReceiptPath, 'utf8')).toBe(verifyBeforeArch)

    // R1 Fix 1: rebuilt same SHA differing ONLY in builtAt/runId + manifest lines in SHA256SUMS -> succeeds with archive_identical: false
    fs.rmSync(archiveV2, { recursive: true, force: true })
    fs.cpSync(relV2, archiveV2, { recursive: true })
    rebuildReleaseMeta(archiveV2, {
      targetSha: SHA_V2,
      runId: 'drill-rebuilt-2',
      builtAt: '2026-12-11T02:00:00.000Z',
    })
    const archCanBefore = fs.readFileSync(
      path.join(archiveV2, '.jcv-release-manifest.json'),
      'utf8'
    )
    const rArchRebuilt = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchRebuilt.status).toBe(0)
    expect(fs.existsSync(relV2)).toBe(false)
    expect(fs.readFileSync(path.join(archiveV2, '.jcv-release-manifest.json'), 'utf8')).toBe(
      archCanBefore
    )
    expect(
      fs.readdirSync(path.join(rt, 'archive')).some((n) => n.startsWith(`${SHA_V2}.rearchived-`))
    ).toBe(true)
    const archRebuiltReceipt = JSON.parse(
      fs.readFileSync(path.join(backupDir, 'receipt-archive-release.json'), 'utf8')
    )
    expect(archRebuiltReceipt.archive_reused).toBe(true)
    expect(archRebuiltReceipt.archive_identical).toBe(false)

    // Item 4e: archive/<V2> exists with identical content -> reuses archive/<V2>, archive_identical: true, registry --enable passes
    fs.cpSync(archiveV2, relV2, { recursive: true })
    const rArchReuse = runPyMigrate(
      ['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir],
      env,
      root
    )
    expect(rArchReuse.status).toBe(0)
    expect(fs.existsSync(relV2)).toBe(false)
    expect(fs.existsSync(archiveV2)).toBe(true)
    const archIdenticalReceipt = JSON.parse(
      fs.readFileSync(path.join(backupDir, 'receipt-archive-release.json'), 'utf8')
    )
    expect(archIdenticalReceipt.archive_reused).toBe(true)
    expect(archIdenticalReceipt.archive_identical).toBe(true)
    expect(
      runPyMigrate(['registry', '--enable', '--backup-dir', backupDir], env, root).status
    ).toBe(0)

    // Reset registry to disabled for Item 10 invalidation tests across all 5 steps
    writeFile(
      regPath,
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        cd_root: cdRoot,
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    fs.cpSync(archiveV2, relV2, { recursive: true })

    // Item 10: failing re-runs of verify, rollback-to, drill-reject, drill-switch, reload MUST invalidate self + downstream so next step refuses
    const seedReceipt = (step, extra = {}) => {
      writeFile(
        path.join(backupDir, `receipt-${step}.json`),
        JSON.stringify({
          schema: 'jcv.pd-migrate-receipt/v1',
          step,
          ok: true,
          mode: 'rehearsal',
          ...extra,
        }) + '\n',
        0o600
      )
    }

    // 1) verify fails -> invalidates verify + archive-release -> archive-release refuses
    seedReceipt('verify', { sha: SHA_V1 })
    seedReceipt('archive-release', { archived_sha: SHA_V2 })
    expect(
      launchIsolatedChild(fakeLctl, ['bootout', `${domain}/${WEB_LABEL}`], { env, testRoot: root })
        .status
    ).toBe(0)
    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '0', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).not.toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-verify.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-archive-release.json'))).toBe(false)
    expect(
      runPyMigrate(['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir], env, root)
        .status
    ).not.toBe(0)

    // 2) rollback-to fails -> invalidates rollback-to + verify -> verify refuses
    seedReceipt('rollback-to', { sha: SHA_V1 })
    seedReceipt('verify', { sha: SHA_V1 })
    expect(
      runPyMigrate(
        ['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir],
        { ...env, FAKE_LCTL_FAIL_KICKSTART: '1' },
        root
      ).status
    ).not.toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-rollback-to.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-verify.json'))).toBe(false)
    expect(
      runPyMigrate(
        ['verify', '--sha', SHA_V1, '--wait-sec', '0', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).not.toBe(0)

    // 3) drill-reject fails (current points to V2, web is down) -> invalidates drill-reject + rollback-to -> rollback-to refuses
    fs.unlinkSync(path.join(rt, 'current'))
    fs.symlinkSync(relV2, path.join(rt, 'current'))
    seedReceipt('drill-reject', { rejected_sha: SHA_V1 })
    seedReceipt('rollback-to', { sha: SHA_V1 })
    expect(
      runPyMigrate(
        ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '500', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).not.toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-drill-reject.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-rollback-to.json'))).toBe(false)
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).not.toBe(0)

    // 4) drill-switch fails -> invalidates drill-switch + drill-reject -> drill-reject refuses
    seedReceipt('drill-switch', { sha: SHA_V2 })
    seedReceipt('drill-reject', { rejected_sha: SHA_V1 })
    expect(
      runPyMigrate(
        ['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir],
        { ...env, FAKE_LCTL_FAIL_KICKSTART: '1' },
        root
      ).status
    ).not.toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-drill-switch.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-drill-reject.json'))).toBe(false)
    expect(
      runPyMigrate(
        ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '500', '--backup-dir', backupDir],
        env,
        root
      ).status
    ).not.toBe(0)

    // 5) reload fails -> invalidates reload + seed-state -> seed-state refuses
    fs.unlinkSync(path.join(rt, 'current'))
    fs.symlinkSync(relV1, path.join(rt, 'current'))
    seedReceipt('reload', { sha: SHA_V1 })
    seedReceipt('seed-state', { sha: SHA_V1 })
    expect(
      runPyMigrate(
        ['reload', '--sha', SHA_V1, '--backup-dir', backupDir, ...webProbeArgs(env)],
        { ...env, FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL },
        root
      ).status
    ).not.toBe(0)
    expect(fs.existsSync(path.join(backupDir, 'receipt-reload.json'))).toBe(false)
    expect(fs.existsSync(path.join(backupDir, 'receipt-seed-state.json'))).toBe(false)
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env, root).status
    ).not.toBe(0)
  }, 90_000)

  it('PD-31 第 3 輪：排練 restore／reload 遇到指向正式憑證或正式 API 的 3002 plist，在寫檔與 bootout 前中止', () => {
    const root = makeTempDir('pd-mig-pd31-cmd-')
    const env = buildIsolatedEnv(root, { apiPort: 18620, webPort: 18622 })
    const r = runPyEval(
      env,
      root,
      `import argparse, importlib.util, json, os, plistlib
from pathlib import Path
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = mod.validate_runtime_config()
assert cfg["mode"] == "rehearsal", cfg["mode"]
rt = Path(cfg["rt"])
sha = ${JSON.stringify(SHA_V1)}
(rt / "releases" / sha / "scripts").mkdir(parents=True, exist_ok=True)
if not (rt / "current").is_symlink():
    os.symlink(str(rt / "releases" / sha), str(rt / "current"))
cd_root = Path(cfg["cd_root"]); cd_root.mkdir(parents=True, exist_ok=True)
(cd_root / "registry.json").write_text(json.dumps({"repos": [{"repo": mod.REPO_KEY, "enabled": False}]}))
bkp = rt / "migration-backups" / "pd31"; bkp.mkdir(parents=True, exist_ok=True)
for step in ("backup", "plists"):
    (bkp / f"receipt-{step}.json").write_text(json.dumps({"ok": True, "step": step, "mode": "rehearsal", "old_sha": ${JSON.stringify(OLD_SHA)}}))
la = Path(cfg["launch_agents_dir"]); la.mkdir(parents=True, exist_ok=True)
def doc(label, script, env_vars=None, host="127.0.0.1"):
    d = {"Label": label, "ProgramArguments": ["/usr/bin/true", str(rt / "releases" / ${JSON.stringify(OLD_SHA)} / "scripts" / script)], "WorkingDirectory": str(rt / "releases" / ${JSON.stringify(OLD_SHA)})}
    if script == "local-preview-server.mjs":
        d["ProgramArguments"] += ["serve"] + (["--host", host] if host else [])
    if env_vars is not None:
        d["EnvironmentVariables"] = env_vars
    return d
# 隔離根內的假憑證檔先備妥，讓「路徑在根內、只有上游指正式 3000」那一組真的只因上游被擋
(rt / "f").mkdir(parents=True, exist_ok=True)
for _name in ("h", "s"):
    (rt / "f" / _name).write_text("x\\n"); os.chmod(rt / "f" / _name, 0o600)
prod_like = {"PD_PREVIEW_HTPASSWD_FILE": "/Users/someone/.config/jcv/portfolio-dashboard/apache/htpasswd", "PD_PREVIEW_PROXY_SECRET_FILE": "/Users/someone/.config/jcv/portfolio-dashboard/apache/proxy-secret.conf", "PD_PREVIEW_API_UPSTREAM": "http://127.0.0.1:3000"}
inside = {"PD_PREVIEW_HTPASSWD_FILE": str(rt / "f" / "h"), "PD_PREVIEW_PROXY_SECRET_FILE": str(rt / "f" / "s"), "PD_PREVIEW_API_UPSTREAM": "http://127.0.0.1:3000"}
api_doc = doc(cfg["api_label"], "vercel-api-server.mjs", {"EXPECTED_REPO_DIR": str(rt / "releases" / ${JSON.stringify(OLD_SHA)})})
booted = []
mod._bootout_and_wait = lambda *a, **k: booted.append("bootout")
mod._bootstrap_both = lambda *a, **k: booted.append("bootstrap")

# restore：.plist.before 指向正式憑證 → 中止，生效路徑沒被寫
for web_env in (prod_like, inside):
    (bkp / f"{cfg['api_label']}.plist.before").write_bytes(plistlib.dumps(api_doc))
    (bkp / f"{cfg['web_label']}.plist.before").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", web_env)))
    ns = argparse.Namespace(backup_dir=str(bkp), old_sha=${JSON.stringify(OLD_SHA)}, lock_wait_sec=1, skip_registry_update=False, quarantine_drifted_release=False, bootout_timeout_sec=1, ready_timeout_sec=1)
    try:
        mod.cmd_restore(cfg, ns)
        raise AssertionError("expected restore rejection")
    except mod.MigrateError as exc:
        assert "排練模式中止（restore）" in str(exc), str(exc)
    assert not (la / f"{cfg['web_label']}.plist").exists()

# reload：生效 Web plist 指向正式憑證／正式上游 → 中止，未 bootout、未寫收據
(la / f"{cfg['api_label']}.plist").write_bytes(plistlib.dumps(api_doc))
for web_env in (prod_like, inside):
    (la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", web_env)))
    ns = argparse.Namespace(sha=sha, backup_dir=str(bkp), wait_timeout_sec=1)
    try:
        mod.cmd_reload(cfg, ns)
        raise AssertionError("expected reload rejection")
    except mod.MigrateError as exc:
        assert "排練模式中止（reload）" in str(exc), str(exc)
assert booted == [], booted
assert not (bkp / "receipt-reload.json").exists()

# reload：目標 release 有轉接功能時，停舊前先跑 check-auth＋備妥帶身分帳密檔；停舊後匿名 401＋帶身分探測都過才寫收據
import shutil
class P:
    stdout = '{"ok":true}'
mod.run_cmd = lambda *a, **k: P()
mod.check_blackout_window = lambda *a, **k: None
fdir = rt / "f"; fdir.mkdir(parents=True, exist_ok=True)
(fdir / "h").write_text("demo:{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=\\n"); os.chmod(fdir / "h", 0o600)
(fdir / "s").write_text("pd31-fake-rehearsal-secret\\n"); os.chmod(fdir / "s", 0o600)
(fdir / "probe").write_text("demo:pd31-fake-pass\\n"); os.chmod(fdir / "probe", 0o600)
good = {"PD_PREVIEW_HTPASSWD_FILE": str(fdir / "h"), "PD_PREVIEW_PROXY_SECRET_FILE": str(fdir / "s"), "PD_PREVIEW_API_UPSTREAM": f"http://127.0.0.1:{cfg['api_port']}"}
(la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", good)))
server = rt / "releases" / sha / "scripts" / "local-preview-server.mjs"
${COPY_PREVIEW_SERVER}
calls = []
def ns(probe=str(fdir / "probe")):
    return argparse.Namespace(sha=sha, backup_dir=str(bkp), wait_timeout_sec=1, web_probe_auth_file=probe)
def expect_abort(namespace, needle):
    booted.clear()
    try:
        mod.cmd_reload(cfg, namespace)
        raise AssertionError(f"expected reload abort: {needle}")
    except mod.MigrateError as exc:
        assert needle in str(exc), str(exc)
    assert booted == [], booted
    assert not (bkp / "receipt-reload.json").exists()

# (3) 停舊前：缺帶身分帳密檔、帳密檔權限太寬、check-auth 失敗（htpasswd 群組可寫、雜湊格式不支援）、plist 沒轉接設定 → 中止、未 bootout
expect_abort(ns(None), "--web-probe-auth-file")
os.chmod(fdir / "probe", 0o644); expect_abort(ns(), "0600"); os.chmod(fdir / "probe", 0o600)
os.chmod(fdir / "h", 0o666); expect_abort(ns(), "3002 check-auth 失敗"); os.chmod(fdir / "h", 0o600)
(fdir / "h").write_text("demo:$2y$05$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234\\n")
expect_abort(ns(), "3002 check-auth 失敗")
(fdir / "h").write_text("demo:{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=\\n")
(la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", {})))
expect_abort(ns(), "Web plist 沒有轉接設定")
# 第 5 輪：Web plist 沒限定只聽本機（沒 --host＝萬用位址，或 --host ::）→ 停舊前中止
for bad_host in (None, "::"):
    (la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", good, host=bad_host)))
    expect_abort(ns(), "沒有限定 3002 只聽本機")
(la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", good)))
# 第 5 輪：驗收帳密不符 htpasswd（密碼錯）→ 停舊前中止，錯誤訊息不含帳密
(fdir / "probe").write_text("demo:wrong-pass\\n"); os.chmod(fdir / "probe", 0o600)
try:
    mod.cmd_reload(cfg, ns())
    raise AssertionError("expected probe mismatch abort")
except mod.MigrateError as exc:
    assert "不符 htpasswd" in str(exc) and "wrong-pass" not in str(exc), str(exc)
assert booted == [], booted
(fdir / "probe").write_text("demo:pd31-fake-pass\\n"); os.chmod(fdir / "probe", 0o600)
# 第 6 輪：check-auth exit 0 且其他欄位合格，但缺 probe，仍須在 bootout 前中止。
from unittest.mock import patch
check_auth_stub = {"ok": True, "users": 1, "schemes": ["SHA"], "upstream": good["PD_PREVIEW_API_UPSTREAM"]}
server.write_text("// PD_PREVIEW_HTPASSWD_FILE\\nconsole.log(JSON.stringify(" + json.dumps(check_auth_stub) + "))\\n")
try:
    with patch.object(mod, "_bootout_and_wait", side_effect=AssertionError("check-auth without probe reached bootout")):
        expect_abort(ns(), "3002 check-auth 失敗（exit 0）")
finally:
    shutil.copyfile(${JSON.stringify(path.join(REPO_ROOT, 'scripts', 'local-preview-server.mjs'))}, server)
# 第 5 輪：上游不是本次 API 埠（正式模式也要擋；排練守門先關掉，只驗新檢查）
_orig_reh = mod.validate_rehearsal_web_proxy
mod.validate_rehearsal_web_proxy = lambda *a, **k: None
wrong_up = dict(good, PD_PREVIEW_API_UPSTREAM=f"http://127.0.0.1:{int(cfg['api_port']) + 1}")
(la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", wrong_up)))
expect_abort(ns(), "不是本次 API 埠")
mod.validate_rehearsal_web_proxy = _orig_reh
(la / f"{cfg['web_label']}.plist").write_bytes(plistlib.dumps(doc(cfg["web_label"], "local-preview-server.mjs", good)))
# 第 5 輪：已有成功收據時重跑 reload 在新檢查失敗 → 舊收據（含下游）作廢，seed-state 不能往下走
for step in ("reload", "seed-state"):
    (bkp / f"receipt-{step}.json").write_text(json.dumps({"schema": "jcv.pd-migrate-receipt/v1", "ok": True, "step": step, "mode": "rehearsal", "sha": sha}))
expect_abort(ns(None), "--web-probe-auth-file")
assert not (bkp / "receipt-seed-state.json").exists()
try:
    mod.cmd_seed_state(cfg, argparse.Namespace(sha=sha, backup_dir=str(bkp), lock_wait_sec=1))
    raise AssertionError("expected seed-state to refuse")
except mod.MigrateError as exc:
    assert "缺少前置步驟收據" in str(exc) and "reload" in str(exc), str(exc)

# (4) 停舊後：匿名 401 過了，但帶身分探測失敗（密鑰錯／上游版本錯）→ 不寫收據
mod.wait_web_bootstrap_unauthorized = lambda port, timeout: calls.append(("anon", port)) or 401
def probe_fail(port, s, creds, timeout):
    calls.append(("probe", port, s, creds[0]))
    raise mod.MigrateError("3002 帶身分驗收失敗：帶身分 POST /api/session/bootstrap 應回 200，實得 401")
mod.probe_web_proxy_identity = probe_fail
try:
    mod.cmd_reload(cfg, ns())
    raise AssertionError("expected reload to fail on identity probe")
except mod.MigrateError as exc:
    assert "帶身分驗收失敗" in str(exc), str(exc)
assert calls == [("anon", cfg["web_port"]), ("probe", cfg["web_port"], sha, "demo")], calls
assert not (bkp / "receipt-reload.json").exists()
calls.clear()
mod.probe_web_proxy_identity = lambda port, s, creds, timeout: calls.append(("probe", port)) or None
# 只在探測替身內使用 3002。用真實驗收結果核對 reload 收據，不能把位址或 Serve 輸出寫進去。
from unittest.mock import MagicMock
from subprocess import CompletedProcess
verify_actual = mod.verify_web_loopback_only
serve_port = "3002"
direct = True
missing_cli = False
def verify_fixture(config, step, *, allow_serve):
    interfaces = CompletedProcess([], 0, json.dumps(["192.0.2.10", "100.64.0.1"]))
    serve = CompletedProcess([], 0, json.dumps({
        "TCP": {serve_port: {"HTTP": True}},
        "Web": {"fixture.invalid:" + serve_port: {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3002"}}}},
        "AllowFunnel": {},
    } if serve_port else {}))
    if missing_cli:
        serve = FileNotFoundError()
    with patch.object(mod.subprocess, "run", side_effect=[interfaces, serve]), patch.object(
        mod.socket, "create_connection", side_effect=[ConnectionRefusedError(), MagicMock() if direct else ConnectionRefusedError()]
    ):
        return verify_actual(dict(config, web_port="3002"), step, allow_serve=allow_serve)
mod.verify_web_loopback_only = verify_fixture
mod.cmd_reload(cfg, ns())
assert calls == [("anon", cfg["web_port"]), ("probe", cfg["web_port"])], calls
receipt = (bkp / "receipt-reload.json").read_text()
assert json.loads(receipt)["web_proxy_checked"] is True
assert json.loads(receipt)["web_loopback_only_checked_addrs"] == 2
assert json.loads(receipt)["web_tailnet_serve_exempt_addrs"] == 1
assert json.loads(receipt)["web_tailnet_serve_checked"] is True
assert not any(x in receipt for x in ("pd31-fake-pass", "192.0.2.10", "100.64.0.1", "fixture.invalid"))
# 回退到沒有轉接功能的舊版：不需帳密檔、不跑 check-auth 與探測
server.write_text("// PD-20 static only")
calls.clear()
for serve_port, direct, reason in (("3002", True, "未驗證登入"), ("3002", False, "未驗證登入"), ("443", False, "Proxy")):
    try:
        mod.cmd_reload(cfg, ns(None))
        raise AssertionError("expected rejection of unauthenticated Serve on reload")
    except mod.MigrateError as exc:
        assert reason in str(exc), str(exc)
    assert not (bkp / "receipt-reload.json").exists()
serve_port = None
for missing_cli in (False, True):
    mod.cmd_reload(cfg, ns(None))
    assert calls == [], calls
    rec = json.loads((bkp / "receipt-reload.json").read_text())
    assert rec["web_proxy_checked"] is False and rec["web_tailnet_serve_exempt_addrs"] == 0
    assert rec["web_tailnet_serve_checked"] is (not missing_cli)
print("PD31_CMD_GUARDS_OK")`
    )
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PD31_CMD_GUARDS_OK')
  })

  it('PD-33: reload checks the podcast login file from the effective Web plist', () => {
    const root = makeTempDir('pd-mig-pd33-')
    const env = buildIsolatedEnv(root)
    const webEnv = webProxyEnv(env)
    const fixtureDir = path.dirname(webEnv.PD_PREVIEW_HTPASSWD_FILE)
    const loginFile = path.join(fixtureDir, 'podcast-login.json ')
    const podcastProbe = path.join(fixtureDir, 'podcast-probe')
    const password = 'pd33-fixture-password'
    const salt = Buffer.alloc(16, 1)
    const iterations = 210000
    writeFile(
      loginFile,
      JSON.stringify({
        user: 'podcast',
        alg: 'pbkdf2-sha256',
        iterations,
        salt: salt.toString('base64'),
        hash: crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('base64'),
      }),
      0o600
    )
    writeFile(podcastProbe, `podcast:${password}\n`, 0o600)

    const r = runPyEval(
      env,
      root,
      `import argparse, importlib.util, json, plistlib, shutil
from pathlib import Path
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = mod.validate_runtime_config()
assert cfg["mode"] == "rehearsal"
sha = ${JSON.stringify(SHA_V1)}
rt = Path(cfg["rt"])
release = rt / "releases" / sha
(release / "scripts").mkdir(parents=True)
(rt / "current").symlink_to(release)
server = release / "scripts" / "local-preview-server.mjs"
${COPY_PREVIEW_SERVER}
cd_root = Path(cfg["cd_root"])
cd_root.mkdir(exist_ok=True)
(cd_root / "registry.json").write_text(json.dumps({"repos": [{"repo": mod.REPO_KEY, "enabled": False}]}))
backup = rt / "migration-backups" / "pd33"
backup.mkdir(parents=True)
mod.write_receipt(backup, "plists", {"ok": True, "mode": "rehearsal"})
agents = Path(cfg["launch_agents_dir"])
agents.mkdir(exist_ok=True)
(agents / f"{cfg['api_label']}.plist").write_bytes(plistlib.dumps({"Label": cfg["api_label"]}))
web_plist = agents / f"{cfg['web_label']}.plist"
web_env = json.loads(${JSON.stringify(JSON.stringify(webEnv))})

# check-auth uses the real server CLI. Stub the service and network operations after it.
calls = []
mod._bootout_and_wait = lambda *args, **kwargs: calls.append("bootout")
mod._bootstrap_both = lambda *args: calls.append("bootstrap")
mod.run_cmd = lambda *args: SimpleNamespace(stdout='{"ok":true}')
mod.wait_web_bootstrap_unauthorized = lambda *args: 401
mod.probe_web_proxy_identity = lambda *args: None
mod.verify_web_loopback_only = lambda *args, **kwargs: (0, 0, False)

for login_file, probe in (
    (None, ${JSON.stringify(path.join(fixtureDir, 'probe-auth'))}),
    ("", ${JSON.stringify(path.join(fixtureDir, 'probe-auth'))}),
    (${JSON.stringify(loginFile)}, ${JSON.stringify(podcastProbe)}),
):
    plist_env = dict(web_env)
    if login_file is not None:
        plist_env["PD_PREVIEW_LOGIN_FILE"] = login_file
    web_plist.write_bytes(plistlib.dumps({
        "Label": cfg["web_label"],
        "ProgramArguments": [str(release / "scripts" / "local-preview-server.mjs"), "serve", "--host", "127.0.0.1"],
        "EnvironmentVariables": plist_env,
    }))
    args = argparse.Namespace(sha=sha, backup_dir=str(backup), wait_timeout_sec=1, web_probe_auth_file=probe)
    calls.clear()
    assert mod.cmd_reload(cfg, args) == 0  # The real gate requires probe: "match" before bootout.
    assert calls == ["bootout", "bootstrap"], calls
    assert mod.load_receipt(backup, "reload", "rehearsal")["web_proxy_checked"] is True
`
    )
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  })

  it('PD-31 第 5 輪：restore 依還原版本能力驗收 3002、退回一律只聽本機；非本機位址連得到就不寫收據', () => {
    const root = makeTempDir('pd-mig-pd31r5-')
    const env = buildIsolatedEnv(root, { apiPort: 18630, webPort: 18632 })
    const r = runPyEval(
      env,
      root,
      `import argparse, importlib.util, json, os, plistlib, shutil, subprocess
from pathlib import Path
from unittest.mock import MagicMock, call, patch
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = mod.validate_runtime_config()
assert cfg["mode"] == "rehearsal" and cfg["web_host"] == "127.0.0.1", cfg
rt = Path(cfg["rt"])
old = ${JSON.stringify(OLD_SHA)}
rel = rt / "releases" / old
(rel / "scripts").mkdir(parents=True, exist_ok=True); (rel / "dist").mkdir(parents=True, exist_ok=True)
server = rel / "scripts" / "local-preview-server.mjs"
${COPY_PREVIEW_SERVER}
cd_root = Path(cfg["cd_root"]); cd_root.mkdir(parents=True, exist_ok=True)
(cd_root / "registry.json").write_text(json.dumps({"repos": [{"repo": mod.REPO_KEY, "enabled": False}]}))
bkp = rt / "migration-backups" / "pd31r5"; bkp.mkdir(parents=True, exist_ok=True)
(bkp / "receipt-backup.json").write_text(json.dumps({"schema": "jcv.pd-migrate-receipt/v1", "ok": True, "step": "backup", "mode": "rehearsal", "old_sha": old}))
la = Path(cfg["launch_agents_dir"]); la.mkdir(parents=True, exist_ok=True)
fdir = rt / "f"; fdir.mkdir(parents=True, exist_ok=True)
for name, text in (("h", "demo:{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=\\n"), ("s", "pd31-fake-rehearsal-secret\\n"), ("probe", "demo:pd31-fake-pass\\n")):
    (fdir / name).write_text(text); os.chmod(fdir / name, 0o600)
good = {"PD_PREVIEW_HTPASSWD_FILE": str(fdir / "h"), "PD_PREVIEW_PROXY_SECRET_FILE": str(fdir / "s"), "PD_PREVIEW_API_UPSTREAM": f"http://127.0.0.1:{cfg['api_port']}"}
api_doc = {"Label": cfg["api_label"], "ProgramArguments": ["/usr/bin/true", str(rel / "scripts" / "vercel-api-server.mjs")], "WorkingDirectory": str(rel), "EnvironmentVariables": {"EXPECTED_REPO_DIR": str(rel)}}
def web_doc(env_vars, args_tail):
    d = {"Label": cfg["web_label"], "ProgramArguments": ["/usr/bin/true", str(server)] + args_tail, "WorkingDirectory": str(rel)}
    if env_vars is not None:
        d["EnvironmentVariables"] = env_vars
    return d
calls = []
mod._bootout_and_wait = lambda *a, **k: calls.append("bootout")
mod._bootstrap_both = lambda *a, **k: calls.append("bootstrap")
mod.is_port_listening = lambda port: True
mod.http_get_json = lambda url, timeout=5.0: (200, {"gitCommit": old})
mod.http_get_status = lambda url, timeout=5.0: 200
mod.wait_web_bootstrap_unauthorized = lambda port, timeout, step="reload": calls.append(("anon", step)) or 401
mod.probe_web_proxy_identity = lambda port, s, creds, timeout, step="reload": calls.append(("probe", s, step, creds[0]))
real_verify = mod.verify_web_loopback_only
restore_port = "3002"
def verify_restore(config, step, *, allow_serve):
    calls.append(("loopback-only", step))
    interfaces = subprocess.CompletedProcess([], 0, json.dumps(["192.0.2.10", "100.64.0.1", "2001:db8::10"]))
    serve = subprocess.CompletedProcess([], 0, json.dumps({
        "TCP": {restore_port: {"HTTPS": True}},
        "Web": {"fixture.invalid:" + restore_port: {"Handlers": {"/": {"Proxy": "http://localhost:3002"}}}},
    })) if restore_port else FileNotFoundError()
    tailnet = MagicMock() if allow_serve else ConnectionRefusedError()
    with patch.object(mod.subprocess, "run", side_effect=[interfaces, serve]), patch.object(
        mod.socket, "create_connection", side_effect=[ConnectionRefusedError(), tailnet, ConnectionRefusedError()]
    ):
        return real_verify(dict(config, web_port="3002"), step, allow_serve=allow_serve)
mod.verify_web_loopback_only = verify_restore
def ns(probe=str(fdir / "probe")):
    return argparse.Namespace(backup_dir=str(bkp), old_sha=old, lock_wait_sec=1, skip_registry_update=False, quarantine_drifted_release=False, bootout_timeout_sec=1, ready_timeout_sec=1, web_probe_auth_file=probe)
def put_before(wdoc):
    (bkp / f"{cfg['api_label']}.plist.before").write_bytes(plistlib.dumps(api_doc))
    (bkp / f"{cfg['web_label']}.plist.before").write_bytes(plistlib.dumps(wdoc))
    for p in la.glob("*.plist"):
        p.unlink()
    for p in bkp.glob("receipt-restore*"):
        p.unlink()
    calls.clear()
def expect_abort(needle, namespace=None):
    try:
        mod.cmd_restore(cfg, namespace or ns())
        raise AssertionError(f"expected restore abort: {needle}")
    except mod.MigrateError as exc:
        assert needle in str(exc), str(exc)
    assert "bootout" not in calls, calls
    assert not (la / f"{cfg['web_label']}.plist").exists()
    assert not (bkp / "receipt-restore.json").exists()

# (1) 還原版本有轉接功能、備份 plist 有轉接設定：缺驗收帳密檔／帳密不符 htpasswd → 停舊前中止、不寫 plist
put_before(web_doc(good, ["serve", "--root", str(rel / "dist"), "--host", "127.0.0.1"]))
expect_abort("restore 需要 --web-probe-auth-file", ns(None))
(fdir / "probe").write_text("demo:nope\\n"); os.chmod(fdir / "probe", 0o600)
expect_abort("不符 htpasswd")
(fdir / "probe").write_text("demo:pd31-fake-pass\\n"); os.chmod(fdir / "probe", 0o600)
# 通過：經 3002 匿名 401＋帶身分探測（版本＝old_sha），且驗「非本機連不上」後才寫收據；plist 原樣還原
assert mod.cmd_restore(cfg, ns()) == 0
assert calls[-3:] == [("anon", "restore"), ("probe", old, "restore", "demo"), ("loopback-only", "restore")], calls
rec = json.loads((bkp / "receipt-restore.json").read_text())
assert rec["web_proxy_checked"] is True and rec["web_host_forced_loopback"] is False, rec
assert rec["web_loopback_only_checked_addrs"] == 3 and rec["web_tailnet_serve_exempt_addrs"] == 1
assert rec["web_tailnet_serve_checked"] is True
assert "pd31-fake-pass" not in (bkp / "receipt-restore.json").read_text()
assert (la / f"{cfg['web_label']}.plist").read_bytes() == (bkp / f"{cfg['web_label']}.plist.before").read_bytes()

# (2) 帶身分探測失敗 → 不寫收據
put_before(web_doc(good, ["serve", "--root", str(rel / "dist"), "--host", "127.0.0.1"]))
def probe_fail(port, s, creds, timeout, step="reload"):
    raise mod.MigrateError(f"3002 帶身分驗收失敗：x；不寫 {step} 收據")
mod.probe_web_proxy_identity = probe_fail
try:
    mod.cmd_restore(cfg, ns()); raise AssertionError("expected identity failure")
except mod.MigrateError as exc:
    assert "不寫 restore 收據" in str(exc), str(exc)
assert not (bkp / "receipt-restore.json").exists()
mod.probe_web_proxy_identity = lambda port, s, creds, timeout, step="reload": calls.append(("probe", s, step, creds[0]))

# (3) 退回 PD-31 以前的版本（沒有帳密能力）＋備份 plist 是萬用位址 → 還原時改成 --host 127.0.0.1，其他不動；不需驗收帳密檔
server.write_text("// PD-20 static only (no proxy)\\n")
for restore_port, reason in (("3002", "未驗證登入"), ("443", "Proxy")):
    put_before(web_doc(None, ["serve", "--root", str(rel / "dist"), "--port", cfg["web_port"]]))
    try:
        mod.cmd_restore(cfg, ns(None))
        raise AssertionError("expected rejection of unauthenticated Serve on restore")
    except mod.MigrateError as exc:
        assert reason in str(exc), str(exc)
    assert not (bkp / "receipt-restore.json").exists()
restore_port = None
put_before(web_doc(None, ["serve", "--root", str(rel / "dist"), "--port", cfg["web_port"]]))
assert mod.cmd_restore(cfg, ns(None)) == 0
restored = plistlib.loads((la / f"{cfg['web_label']}.plist").read_bytes())
assert restored["ProgramArguments"] == ["/usr/bin/true", str(server), "serve", "--root", str(rel / "dist"), "--port", cfg["web_port"], "--host", "127.0.0.1"], restored
assert ("anon", "restore") not in calls and calls[-1] == ("loopback-only", "restore"), calls
rec = json.loads((bkp / "receipt-restore.json").read_text())
assert rec["web_host_forced_loopback"] is True and rec["web_proxy_checked"] is False, rec
assert rec["web_loopback_only_checked_addrs"] == 3 and rec["web_tailnet_serve_exempt_addrs"] == 0
assert rec["web_tailnet_serve_checked"] is False
# 備份 plist 寫的是 --host :: → 一樣改成 127.0.0.1（取代，不重複）
put_before(web_doc(None, ["serve", "--host", "::", "--root", str(rel / "dist")]))
assert mod.cmd_restore(cfg, ns(None)) == 0
args = plistlib.loads((la / f"{cfg['web_label']}.plist").read_bytes())["ProgramArguments"]
assert args.count("--host") == 1 and args[-2:] == ["--host", "127.0.0.1"], args
# 認不得的啟動形式（不是 local-preview-server.mjs serve）且沒限定本機 → 不猜、停舊前中止
put_before(web_doc(None, ["--root", str(rel / "dist")]))
expect_abort("無法安全補上 --host", ns(None))

# (4) 用保留測試位址與 TCP 替身驗證真實守門函式，不在共享宿主開 listener。
addrs = ["192.0.2.10", "2001:db8::10"]
port = int(cfg["web_port"])
probes = [call((addr, port), timeout=1.0) for addr in addrs]
enumerated = subprocess.CompletedProcess([], 0, stdout=json.dumps(addrs))
with patch.object(mod.subprocess, "run", return_value=enumerated):
    with patch.object(mod.socket, "create_connection", side_effect=[ConnectionRefusedError(), MagicMock()]) as connect:
        try:
            real_verify(cfg, "restore")
            raise AssertionError("expected reachable-off-loopback failure")
        except mod.MigrateError as exc:
            assert "在 1 個非本機位址上連得到" in str(exc), str(exc)
            assert not any(a in str(exc) for a in addrs), "位址不得印出"
        assert connect.call_args_list == probes
    with patch.object(mod.socket, "create_connection", side_effect=ConnectionRefusedError) as connect:
        assert real_verify(cfg, "restore") == (len(addrs), 0, False)
        assert connect.call_args_list == probes
print("PD31_R5_RESTORE_OK")`
    )
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PD31_R5_RESTORE_OK')
  })

  /** @param {string} checks */
  function checkTailnetServe(checks) {
    const root = makeTempDir('pd-mig-pd42-')
    const r = runPyEval(
      buildIsolatedEnv(root),
      root,
      `import importlib.util, json, subprocess
from unittest.mock import MagicMock, patch
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cfg = mod.validate_runtime_config()
lan, v4, v6 = "192.0.2.10", "100.64.0.1", "fd7a:115c:a1e0::1"
host = "fixture.invalid:3002"
proxy = {"Proxy": "http://127.0.0.1:3002"}
good = {"TCP": {"3002": {"HTTP": True}, "443": {"HTTPS": True}},
        "Web": {host: {"Handlers": {"/": proxy}}}, "AllowFunnel": {}}

def verify(status=good, *, addrs=(lan, v4), reachable=(v4,), port=3002, step="reload", exit_code=0, config=cfg):
    def connect(target, timeout):
        addr, actual_port = target
        assert actual_port == port and timeout == 1.0
        if addr not in reachable:
            raise ConnectionRefusedError()
        return MagicMock()
    def run(argv, **kwargs):
        if argv[1] == "-e":
            return subprocess.CompletedProcess(argv, 0, json.dumps(addrs))
        assert argv == [config["tailscale_bin"], "serve", "status", "--json"]
        assert kwargs["capture_output"] and 0 < kwargs["timeout"] <= 30
        assert kwargs["env"] == {"PATH": "/usr/bin:/bin"}
        if isinstance(status, Exception):
            raise status
        out = status if isinstance(status, str) else json.dumps(status)
        return subprocess.CompletedProcess(argv, exit_code, out, stderr=host)
    with patch.object(mod.subprocess, "run", side_effect=run) as runner, patch.object(
        mod.socket, "create_connection", side_effect=connect
    ) as probe:
        counts = mod.verify_web_loopback_only(dict(config, web_port=str(port)), step)
        assert probe.call_count == len(addrs)
        assert runner.call_count == (2 if port == 3002 else 1)
        return counts

def reject(reason, *args, **kwargs):
    try:
        verify(*args, **kwargs)
    except mod.MigrateError as exc:
        assert reason in str(exc), str(exc)
        assert not any(x in str(exc) for x in (host, lan, v4, v6, proxy["Proxy"]))
    else:
        raise AssertionError("expected rejection: " + reason)

${checks}
print("PD42_OK")`
    )
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PD42_OK')
  }

  it('PD-42：只有 tailnet 可達且 Serve 正確才豁免，雙棧共用一次查詢', () => {
    checkTailnetServe(`
assert verify() == (2, 1, True)
assert cfg["tailscale_bin"] == "/usr/local/bin/tailscale"
both = dict(good, Web={host: {"Handlers": {"/": proxy, "/api": {"Proxy": "http://localhost:3002"}}}},
            AllowFunnel={host: False, "fixture.invalid:443": True})
assert verify(both, addrs=(lan, v4, v6), reachable=(v4, v6), step="restore") == (3, 2, True)
assert verify(reachable=()) == (2, 0, True)
assert verify({"TCP": good["TCP"], "Web": good["Web"]}) == (2, 1, True)
assert verify(addrs=(v6,), reachable=(v6,)) == (1, 1, True)
`)
  })

  it('PD-42：三埠併用，443 與 8443 的 Funnel 轉到其他服務，不影響 3002', () => {
    checkTailnetServe(`
status = {
    "TCP": {"3002": {"HTTP": True}, "443": {"HTTPS": True}, "8443": {"HTTPS": True}},
    "Web": {
        host: {"Handlers": {"/": proxy}},
        "fixture.invalid:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:19001"}}},
        "fixture.invalid:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:19002"}}},
    },
    "AllowFunnel": {"fixture.invalid:443": True, "fixture.invalid:8443": True},
}
assert verify(status) == (2, 1, True)
assert verify(status, reachable=(), step="restore") == (2, 0, True)
`)
  })

  it('PD-42：443 開 Funnel 並轉到本機 3002 即中止，即使 3002 無法直連', () => {
    checkTailnetServe(`
web = {**good["Web"], "fixture.invalid:443": {"Handlers": {
    "/": {"Proxy": "http://localhost:19001"}, "/other": proxy}}}
status = dict(good, Web=web, AllowFunnel={"fixture.invalid:443": True})
reject("Funnel", status)
reject("Funnel", status, reachable=(), step="restore")
reject("Funnel", dict(good, AllowFunnel={"other.invalid:443": True},
                      Foreground={"session": {"Web": {"fixture.invalid:443": {"Handlers": {"/": proxy}}}}}))
`)
  })

  it.each([
    ['IPv4 未指定', 'http://0.0.0.0:3002'],
    ['IPv6 未指定', '[::]:3002'],
    ['IPv4 簡寫', '127.1:3002'],
    ['數字主機', '0:3002'],
    ['tailnet', 'http://100.64.0.1:3002'],
    ['DNS 名稱', 'https://name.example.invalid:3002/'],
    ['純數字埠', '3002'],
  ])('PD-42：443 不得轉到 3002，與 Funnel 開關無關（%s）', (_label, target) => {
    checkTailnetServe(`
target = ${JSON.stringify(target)}
for enabled in (False, True):
    key = "fixture.invalid:443"
    funnel = {key: enabled}
    web = {key: {"Handlers": {"/": {"Proxy": target}}}}
    tcp = {"443": {"TCPForward": target}}
    reject("Funnel" if enabled else "Proxy", {"Web": web, "AllowFunnel": funnel}, reachable=())
    reject("Funnel" if enabled else "TCPForward", {"TCP": tcp, "AllowFunnel": funnel}, reachable=())
`)
  })

  it('PD-42：Proxy 和 TCPForward 缺埠、埠格式錯誤或超出範圍都中止', () => {
    checkTailnetServe(`
for target in ("http://other.invalid/path", "localhost:", "localhost:abc", "[::1", "host:0",
               "host:3002:19001", "[::1]junk:19001", "http://19001", "host:65536", "host:+19001", "host:1_9001", "host: 19001", "host:１９００１",
               "host:1" + chr(9) + "9001", "0", "65536", "", None, 3002):
    web = {"fixture.invalid:443": {"Handlers": {"/": {"Proxy": target}}}}
    reject("Proxy", {"Web": web}, reachable=())
    reject("TCPForward", {"TCP": {"443": {"TCPForward": target}}}, reachable=())
`)
  })

  it('PD-42：明示 tailscale 路徑即使與預設相同，執行檔缺失也不得略過', () => {
    checkTailnetServe(`
for path in ("/fake/tailscale", mod.DEFAULT_TAILSCALE_BIN):
    env = {"HOME": cfg["home_dir"], "PD_MIG_TAILSCALE_BIN": path}
    custom = mod.validate_runtime_config(env, has_owner_consent=True, account_home_dir=cfg["home_dir"])
    reject("找不到", FileNotFoundError(host), reachable=(), config=custom)
`)
  })

  it('PD-42：其他埠的 Proxy 即使沒有 Funnel 也不得指向 3002，包含前景與路徑', () => {
    checkTailnetServe(`
for target in ("http://localhost:3002/", "http://[::1]:3002/path", "https://LOCALHOST:3002/sub?q=1",
               "http://127.0.0.1:3002/a", "localhost:3002"):
    extra = {"fixture.invalid:8443": {"Handlers": {"/nested": {"Proxy": target}}}}
    reject("Proxy", dict(good, Web={**good["Web"], **extra}))
    reject("Proxy", dict(good, Foreground={"session": {"Web": extra}}), reachable=())
    reject("Proxy", dict(good, Services={"svc:test": {"Web": extra}}), reachable=())
assert verify(dict(good, Web={**good["Web"], "fixture.invalid:443": {"Handlers": {
    "/": {"Proxy": "http://localhost:30020/"}, "/other": {"Proxy": "http://other.invalid:19002/"}}}})) == (2, 1, True)
`)
  })

  it('PD-42：任何埠的 TCPForward 都不得轉到 3002，包含前景工作階段', () => {
    checkTailnetServe(`
for target in ("127.0.0.1:3002", "localhost:3002", "[::1]:3002"):
    extra = {"443": {"TCPForward": target}}
    reject("TCPForward", dict(good, TCP={**good["TCP"], **extra}))
    reject("TCPForward", {"TCP": extra}, reachable=())
    reject("TCPForward", dict(good, Foreground={"session": {"TCP": extra}}), reachable=())
assert verify({"TCP": {"443": {"TCPForward": "127.0.0.1:19001"}}}, reachable=()) == (2, 0, True)
`)
  })

  it('PD-42：無法直連仍查 Serve，區分預設執行檔缺失與查無轉發規則', () => {
    checkTailnetServe(`
reject("逾時", subprocess.TimeoutExpired(host, 10), reachable=())
reject("JSON", host, reachable=())
reject("執行", PermissionError(host), reachable=())
reject("exit 1", exit_code=1, reachable=())
assert verify(FileNotFoundError(host), reachable=()) == (2, 0, False)
assert verify({}, addrs=(), reachable=()) == (0, 0, True)
assert verify({"TCP": {"443": {"TCPForward": "19001"}}}, reachable=()) == (2, 0, True)
assert verify({}, reachable=(), port=18502) == (2, 0, False)
`)
  })

  it('PD-42：正式模式可用絕對路徑指定 tailscale，仍須通過原有授權檢查', () => {
    checkTailnetServe(`
env = {"HOME": cfg["home_dir"], "PD_MIG_TAILSCALE_BIN": "/fake/tailscale"}
custom = mod.validate_runtime_config(env, has_owner_consent=True, account_home_dir=cfg["home_dir"])
assert custom["mode"] == "prod" and custom["tailscale_bin"] == "/fake/tailscale"
for override, consent, reason in (("/fake/tailscale", False, "owner-consent"), ("relative", True, "絕對路徑"), ("", True, "絕對路徑")):
    try:
        mod.validate_runtime_config(dict(env, PD_MIG_TAILSCALE_BIN=override), has_owner_consent=consent)
    except mod.MigrateError as exc:
        assert reason in str(exc), str(exc)
    else:
        raise AssertionError("expected config rejection")
`)
  })

  it('PD-42：區網、網段外、排練埠即使 Serve 正確也不豁免', () => {
    checkTailnetServe(`
for addr in (lan, "100.63.255.255", "100.128.0.0", "fd7a:115c:a1e1::1"):
    reject("非本機位址", addrs=(v4, addr), reachable=(v4, addr))
reject("非本機位址", port=18502)
`)
  })

  it('PD-42：逐一檢查 Serve 目標、TCP、Funnel 與結構，拒絕空集合及混入其他 handler', () => {
    checkTailnetServe(`
for bad in ({"Proxy": "http://127.0.0.1:3000"}, {"Proxy": "http://fixture.invalid:3002"},
            dict(proxy, Text="x"), dict(proxy, Path="/"), {}, None):
    web = {**good["Web"], "other.invalid:3002": {"Handlers": {"/": proxy, "/extra": bad}}}
    reject("Proxy", dict(good, Web=web))
for web in (None, {}, {"fixture.invalid:443": good["Web"][host]}, {host: {}}, {host: {"Handlers": {}}}):
    reject("Web", dict(good, Web=web))
for tcp in (None, {}, {"3002": {}}, {"3002": {"HTTP": 1}}, {"3002": {"TCPForward": "other"}}):
    reject("TCP", dict(good, TCP=tcp))
for funnel in ([], None, {"3002": True}, {host: "false"}, {host: False, "other.invalid:3002": True}):
    reject("Funnel", dict(good, AllowFunnel=funnel))
reject("Foreground", dict(good, Foreground={"session": {"AllowFunnel": {host: True}}}))
`)
  })

  it('PD-42：查不到 Serve、逾時、命令失敗或 JSON 不可信，一律中止且不洩漏輸出', () => {
    checkTailnetServe(`
reject("找不到", FileNotFoundError(host))
reject("逾時", subprocess.TimeoutExpired(host, 10))
reject("執行", PermissionError(host))
reject("exit 1", exit_code=1)
reject("JSON", host)
reject("JSON", '{"extra":NaN,' + json.dumps(good)[1:])
reject("JSON", '{"AllowFunnel":{"fixture.invalid:3002":true},' + json.dumps(good)[1:])
reject("結構", [])
`)
  })

  it('PD-31：plists 保留 3002 轉接環境變數、上游改指本次 API 埠；argv 設定、半套、相對路徑、排練越界都中止', () => {
    const root = makeTempDir('pd-mig-pd31-')
    const env = buildIsolatedEnv(root, { apiPort: 18610, webPort: 18612 })
    const r = runPyEval(
      env,
      root,
      `import importlib.util
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
import os, tempfile
R = tempfile.mkdtemp(prefix="pd31-reh-")
os.makedirs(os.path.join(R, "a"))
for _f in ("a/htpasswd", "a/s", "h", "s"):
    with open(os.path.join(R, _f), "w") as _fh:
        _fh.write("x\\n")
OUT = tempfile.mkdtemp(prefix="pd31-outside-")
with open(os.path.join(OUT, "htpasswd"), "w") as _fh:
    _fh.write("x\\n")
os.symlink(os.path.join(OUT, "htpasswd"), os.path.join(R, "a", "link-out"))
prod = {"mode": "prod", "rt": "/rt", "api_port": "3000"}
reh = {"mode": "rehearsal", "rt": R, "api_port": "18610"}
args = ["node", "/old/scripts/local-preview-server.mjs", "serve", "--root", "/old/dist", "--port", "3002"]
base_env = {"PATH": "/usr/bin:/bin"}
assert mod.normalize_web_proxy_env(base_env, args, prod) == base_env
assert mod.normalize_web_proxy_env(None, args, prod) == {}
full = dict(base_env, PD_PREVIEW_HTPASSWD_FILE="/cfg/htpasswd", PD_PREVIEW_PROXY_SECRET_FILE="/cfg/proxy-secret.conf", PD_PREVIEW_API_UPSTREAM="http://127.0.0.1:3000")
assert mod.normalize_web_proxy_env(full, args, dict(prod, api_port="3100"))["PD_PREVIEW_API_UPSTREAM"] == "http://127.0.0.1:3100"
reh_full = dict(full, PD_PREVIEW_HTPASSWD_FILE=R + "/a/htpasswd", PD_PREVIEW_PROXY_SECRET_FILE=R + "/a/s")
out = mod.normalize_web_proxy_env(reh_full, args, reh)
assert out["PD_PREVIEW_API_UPSTREAM"] == "http://127.0.0.1:18610" and out["PD_PREVIEW_HTPASSWD_FILE"] == R + "/a/htpasswd"
bad_cases = (
    (full, args + ["--htpasswd", "/cfg/htpasswd"], prod),
    (base_env, args + ["--api-upstream", "http://127.0.0.1:3000"], prod),
    (dict(base_env, PD_PREVIEW_HTPASSWD_FILE="/cfg/htpasswd"), args, prod),
    (dict(base_env, PD_PREVIEW_API_UPSTREAM="http://127.0.0.1:3000"), args, prod),
    (dict(full, PD_PREVIEW_HTPASSWD_FILE="cfg/htpasswd"), args, prod),
    (dict(full, PD_PREVIEW_PROXY_SECRET_FILE=" "), args, prod),
    (full, args, reh),
    # 第 4 輪 (2)：原值解析；尾端空白、符號連結指到根外、不存在都擋
    (dict(reh_full, PD_PREVIEW_HTPASSWD_FILE=R + "/a/htpasswd "), args, reh),
    (dict(reh_full, PD_PREVIEW_HTPASSWD_FILE=R + "/a/link-out"), args, reh),
    (dict(reh_full, PD_PREVIEW_HTPASSWD_FILE=R + "/a/missing"), args, reh),
)
for env_in, argv, cfg in bad_cases:
    try:
        mod.normalize_web_proxy_env(env_in, argv, cfg)
        raise AssertionError(f"expected rejection for {env_in} {argv} {cfg['mode']}")
    except mod.MigrateError:
        pass
# 第 3 輪 (1)：排練 restore／reload 前驗實際載入的 3002 plist
reh_doc = {"ProgramArguments": args, "EnvironmentVariables": reh_full}
reh_doc_ok = {"ProgramArguments": args, "EnvironmentVariables": out}
mod.validate_rehearsal_web_proxy(reh_doc_ok, reh, "restore")
mod.validate_rehearsal_web_proxy({"ProgramArguments": args, "EnvironmentVariables": base_env}, reh, "restore")
mod.validate_rehearsal_web_proxy({"ProgramArguments": args, "EnvironmentVariables": full}, prod, "restore")
reh_bad_docs = (
    {"ProgramArguments": args, "EnvironmentVariables": full},
    reh_doc,
    {"ProgramArguments": args, "EnvironmentVariables": dict(out, PD_PREVIEW_API_UPSTREAM="http://127.0.0.1:3000")},
    {"ProgramArguments": args, "EnvironmentVariables": {k: v for k, v in out.items() if k != "PD_PREVIEW_API_UPSTREAM"}},
    {"ProgramArguments": args, "EnvironmentVariables": dict(out, PD_PREVIEW_HTPASSWD_FILE="/cfg/htpasswd")},
    {"ProgramArguments": args, "EnvironmentVariables": dict(out, PD_PREVIEW_PROXY_SECRET_FILE="reh/a/s")},
    {"ProgramArguments": args + ["--htpasswd", "/cfg/htpasswd", "--proxy-secret-file", R + "/s", "--api-upstream", "http://127.0.0.1:18610"]},
    {"ProgramArguments": args + ["--htpasswd", R + "/h", "--proxy-secret-file", R + "/s"]},
    # 第 4 輪 (2)：argv 原值（不去空白）：尾端空白的路徑在根內不存在、node 會照原值開檔
    {"ProgramArguments": args + ["--htpasswd", R + "/h ", "--proxy-secret-file", R + "/s", "--api-upstream", "http://127.0.0.1:18610"]},
    {"ProgramArguments": args + ["--htpasswd", R + "/a/link-out", "--proxy-secret-file", R + "/s", "--api-upstream", "http://127.0.0.1:18610"]},
    {"ProgramArguments": args + ["--htpasswd", R + "/h", "--proxy-secret-file", R + "/../" + os.path.basename(OUT) + "/htpasswd", "--api-upstream", "http://127.0.0.1:18610"]},
    {"ProgramArguments": args + ["--htpasswd", R + "/h", "--proxy-secret-file", R + "/s", "--api-upstream", "http://127.0.0.1:18610 "]},
    {"ProgramArguments": args, "EnvironmentVariables": dict(out, PD_PREVIEW_API_UPSTREAM=" http://127.0.0.1:18610")},
    {"ProgramArguments": args, "EnvironmentVariables": dict(out, PD_PREVIEW_PROXY_SECRET_FILE=R + "/a/s\\n")},
)
# argv 原值、全部在根內且上游明寫排練埠 → 放行
mod.validate_rehearsal_web_proxy({"ProgramArguments": args + ["--htpasswd", R + "/h", "--proxy-secret-file", R + "/s", "--api-upstream", "http://127.0.0.1:18610/"]}, reh, "reload")
for doc in reh_bad_docs:
    try:
        mod.validate_rehearsal_web_proxy(doc, reh, "reload")
        raise AssertionError(f"expected rehearsal rejection for {doc}")
    except mod.MigrateError as exc:
        assert "排練模式中止（reload）" in str(exc), str(exc)

# 第 3 輪 (3)：功能偵測與 401 驗收
import tempfile, threading, http.server
from pathlib import Path
with tempfile.TemporaryDirectory() as td:
    new_rel = Path(td) / "new"; (new_rel / "scripts").mkdir(parents=True)
    (new_rel / "scripts" / "local-preview-server.mjs").write_text("const ENV = 'PD_PREVIEW_HTPASSWD_FILE'")
    old_rel = Path(td) / "old"; (old_rel / "scripts").mkdir(parents=True)
    (old_rel / "scripts" / "local-preview-server.mjs").write_text("// PD-20 static only")
    assert mod.release_supports_web_proxy(new_rel) is True
    assert mod.release_supports_web_proxy(old_rel) is False
    assert mod.release_supports_web_proxy(Path(td) / "missing") is False

codes = {"value": 405}
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        self.send_response(codes["value"]); self.send_header("Content-Length", "0"); self.end_headers()
    def log_message(self, *a):
        pass
srv = http.server.HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = str(srv.server_address[1])
try:
    mod.wait_web_bootstrap_unauthorized(port, 1.0)
    raise AssertionError("expected 405 rejection")
except mod.MigrateError as exc:
    assert "實得 405" in str(exc) and "沒開 /api 轉接" in str(exc), str(exc)
codes["value"] = 401
assert mod.wait_web_bootstrap_unauthorized(port, 1.0) == 401
srv.shutdown()

# 第 4 輪 (4)＋minor：探測不跟隨重新導向（別處的 401／200 不能算數）；帶身分探測核對上游版本與密鑰
import base64 as _b64
import json
SHA = "1" * 40
state = {"redirect": True, "commit": SHA, "boot": 200, "seen": []}
class Elsewhere(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body=b""):
        self.send_response(code); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        self._send(401)
    def do_GET(self):
        self._send(200, json.dumps({"gitCommit": SHA}).encode())
    def log_message(self, *a):
        pass
other = http.server.HTTPServer(("127.0.0.1", 0), Elsewhere)
threading.Thread(target=other.serve_forever, daemon=True).start()
class Web(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body=b"", extra=None):
        self.send_response(code)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def _auth_ok(self):
        return self.headers.get("Authorization") == "Basic " + _b64.b64encode(b"demo:pd31-fake-pass").decode()
    def do_POST(self):
        state["seen"].append(("POST", self.path, self._auth_ok()))
        if state["redirect"]:
            return self._send(307, extra={"Location": f"http://127.0.0.1:{other.server_address[1]}{self.path}"})
        if not self._auth_ok():
            return self._send(401)
        self._send(state["boot"], json.dumps({"ok": True}).encode() if state["boot"] == 200 else b'{"error":"Unauthorized"}')
    def do_GET(self):
        state["seen"].append(("GET", self.path, self._auth_ok()))
        if state["redirect"]:
            return self._send(302, extra={"Location": f"http://127.0.0.1:{other.server_address[1]}{self.path}"})
        if not self._auth_ok():
            return self._send(401)
        self._send(200, json.dumps({"gitCommit": state["commit"]}).encode())
    def log_message(self, *a):
        pass
web = http.server.HTTPServer(("127.0.0.1", 0), Web)
threading.Thread(target=web.serve_forever, daemon=True).start()
wport = str(web.server_address[1])
creds = ("demo", "pd31-fake-pass")
# 3002 回 307 轉去會回 401 的別處：匿名驗收不能算過
try:
    mod.wait_web_bootstrap_unauthorized(wport, 1.0)
    raise AssertionError("redirected 401 must not count")
except mod.MigrateError as exc:
    assert "實得 307" in str(exc), str(exc)
def probe_expect_fail(needle):
    try:
        mod.probe_web_proxy_identity(wport, SHA, creds, 1.0)
        raise AssertionError("expected identity probe failure: " + needle)
    except mod.MigrateError as exc:
        assert needle in str(exc), str(exc)
        assert "pd31-fake-pass" not in str(exc)
probe_expect_fail("實得 302")
state["redirect"] = False
state["commit"] = "2" * 40
probe_expect_fail("gitCommit")
state["commit"] = SHA
state["boot"] = 401
probe_expect_fail("實得 401")
state["boot"] = 200
state["seen"].clear()
mod.probe_web_proxy_identity(wport, SHA, creds, 1.0)
assert state["seen"] == [("GET", "/healthz", True), ("POST", "/api/session/bootstrap", True)], state["seen"]
web.shutdown(); other.shutdown()
print("PD31_CARRY_OK")`
    )
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PD31_CARRY_OK')
  })
})
