// @vitest-environment node
// @ts-check

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const REPO_ROOT = process.cwd()
const PD_MIGRATE_PY = path.join(REPO_ROOT, 'deploy', 'cd', 'pd-migrate.py')
const PYTHON_BIN =
  process.env.PD_MIG_TEST_PYTHON ||
  (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3')

const OLD_SHA = `d704b021${'0'.repeat(32)}`
const SHA_V1 = '1'.repeat(40)
const SHA_V2 = '2'.repeat(40)
const API_LABEL = 'local.jcv.pd-api.rehearsal'
const WEB_LABEL = 'com.portfolio.local-server.rehearsal'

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
 * @param {string} [scriptPath]
 */
function runPyMigrate(args, env, scriptPath = PD_MIGRATE_PY) {
  return spawnSync(PYTHON_BIN, ['-IB', scriptPath, ...args], {
    env,
    encoding: 'utf8',
  })
}

/**
 * @param {Record<string, string>} baseEnv
 * @param {string} pythonExpr
 */
function runPyEval(baseEnv, pythonExpr) {
  return spawnSync(PYTHON_BIN, ['-IB', '-c', pythonExpr], {
    env: baseEnv,
    encoding: 'utf8',
  })
}

/** @param {string} filePath @param {{ label: string, programArgs: string[], workingDir: string, envVars?: Record<string, string> | null, extraFields?: Record<string, unknown> }} opts */
function writePlist(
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
  const res = spawnSync(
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
    { encoding: 'utf8' }
  )
  if (res.status !== 0) throw new Error(`writePlist failed: ${res.stderr}`)
}

/** @param {string} filePath */
function readPlist(filePath) {
  const py = `import json, plistlib, sys; print(json.dumps(plistlib.loads(open(sys.argv[1], "rb").read())))`
  const res = spawnSync(PYTHON_BIN, ['-IB', '-c', py, filePath], { encoding: 'utf8' })
  if (res.status !== 0) throw new Error(`readPlist failed: ${res.stderr}`)
  return JSON.parse(res.stdout)
}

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
 * Build a lightweight release that passes BOTH real `scripts/build-pd-release.mjs --verify`
 * and `cd_puller.verify_sha256sums`, and runs real `vercel-api-server.mjs` + `local-preview-server.mjs`.
 * @param {string} rt
 * @param {string} sha
 * @param {{ assetName: string, overlayDigest: string }} opts
 */
function buildVerifiableDrillRelease(rt, sha, { assetName, overlayDigest }) {
  const releaseDir = path.join(rt, 'releases', sha)
  for (const rel of [
    'scripts/vercel-api-server.mjs',
    'scripts/vercel-api-server-runtime.mjs',
    'scripts/vercel-api-server-topology.mjs',
    'scripts/local-preview-server.mjs',
    'agent-bridge-standalone/server/process-topology.mjs',
    'deploy/cd/pd-cd.mjs',
    'config/broker-redaction-env.json',
    'package.json',
    'package-lock.json',
  ]) {
    const dst = path.join(releaseDir, rel)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(path.join(REPO_ROOT, rel), dst)
  }
  fs.chmodSync(path.join(releaseDir, 'deploy', 'cd', 'pd-cd.mjs'), 0o755)
  writeMinimalExpressShim(releaseDir)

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

/** @param {string} baseDir */
function initLocalOrigin(baseDir) {
  const origin = path.join(baseDir, 'origin.git')
  const work = path.join(baseDir, '_seed_work')
  execFileSync('git', ['init', '--bare', '--initial-branch=main', origin])
  execFileSync('git', ['init', '--initial-branch=main', work])
  execFileSync('git', ['-C', work, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', work, 'config', 'user.name', 'Test'])
  writeFile(path.join(work, 'README.md'), 'c1\n')
  execFileSync('git', ['-C', work, 'add', 'README.md'])
  execFileSync('git', ['-C', work, 'commit', '-m', 'c1'])
  const c1 = execFileSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  writeFile(path.join(work, 'README.md'), 'c2\n')
  execFileSync('git', ['-C', work, 'add', 'README.md'])
  execFileSync('git', ['-C', work, 'commit', '-m', 'c2'])
  const c2 = execFileSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  execFileSync('git', ['-C', work, 'push', origin, 'main:main'])
  fs.rmSync(work, { recursive: true, force: true })
  return { origin, c1, c2 }
}

/**
 * @param {string} root
 * @param {{ apiPort: number, webPort: number, fakeLaunchctl: string, cdPullerDir: string, mirrorUrl?: string }} opts
 * @returns {Record<string, string>}
 */
function makeRehearsalEnv(root, { apiPort, webPort, fakeLaunchctl, cdPullerDir, mirrorUrl = '' }) {
  /** @type {Record<string, string>} */
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('PD_MIG_')) env[k] = v
  }
  env.PD_MIG_RT = path.join(root, 'runtime', 'portfolio-dashboard')
  env.PD_MIG_CD_ROOT = path.join(root, 'runtime', '_cd')
  env.PD_MIG_LAUNCH_AGENTS_DIR = path.join(root, 'LaunchAgents')
  env.PD_MIG_API_LABEL = API_LABEL
  env.PD_MIG_WEB_LABEL = WEB_LABEL
  env.PD_MIG_API_PORT = String(apiPort)
  env.PD_MIG_WEB_PORT = String(webPort)
  env.PD_MIG_LAUNCHCTL_BIN = fakeLaunchctl
  env.PD_MIG_TOOLCHAIN_BIN = path.dirname(process.execPath)
  env.PD_MIG_CD_PULLER_DIR = cdPullerDir
  env.PD_MIG_WEB_HOST = '127.0.0.1'
  if (mirrorUrl) env.PD_MIG_MIRROR_URL = mirrorUrl
  return env
}

describe('deploy/cd/pd-migrate.py', () => {
  it('enforces prod consent, partial-var abort, path/port/label guards, and real-launchctl 3-part rule', async () => {
    const root = makeTempDir('pd-mig-guards-')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    writeFile(fakeLctl, '#!/bin/sh\nexit 0\n', 0o755)
    const env = makeRehearsalEnv(root, {
      apiPort: 18500,
      webPort: 18502,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })

    // 1. Prod mode without --i-have-owner-consent must abort
    /** @type {Record<string, string>} */
    const prodEnv = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith('PD_MIG_')) prodEnv[k] = v
    }
    const rNoConsent = runPyMigrate(['dry-run'], prodEnv)
    expect(rNoConsent.status).not.toBe(0)
    expect(rNoConsent.stderr).toContain('--i-have-owner-consent')

    // 2. Partial variables: 1/8 core, 7/8 core, 0/8 core + 1 aux
    const r1 = runPyMigrate(['dry-run'], { ...prodEnv, PD_MIG_RT: env.PD_MIG_RT })
    expect(r1.status).not.toBe(0)
    expect(r1.stderr).toContain('排練變數只設了一部分')

    const missingOne = { ...env }
    delete missingOne.PD_MIG_LAUNCHCTL_BIN
    const r7 = runPyMigrate(['dry-run'], missingOne)
    expect(r7.status).not.toBe(0)
    expect(r7.stderr).toContain('排練變數只設了一部分')

    const rAux = runPyMigrate(['dry-run'], { ...prodEnv, PD_MIG_WEB_HOST: '127.0.0.1' })
    expect(rAux.status).not.toBe(0)
    expect(rAux.stderr).toContain('排練變數只設了一部分')

    const rUnknown = runPyMigrate(['dry-run'], { ...prodEnv, PD_MIG_UNKNOWN_TYPO: '/tmp/x' })
    expect(rUnknown.status).not.toBe(0)
    expect(rUnknown.stderr).toContain('未知的 PD_MIG_*')

    // 3. Rehearsal leak / bypass attempts
    const badCases = [
      [{ PD_MIG_RT: '/Volumes/JCV-Projects/runtime/./portfolio-dashboard' }, '不得指向正式路徑'],
      [{ PD_MIG_RT: '/Volumes/JCV-Projects/runtime' }, '不得指向正式路徑'],
      [{ PD_MIG_CD_ROOT: '/Volumes/JCV-Projects/runtime/_cd' }, '不得指向正式路徑'],
      [
        { PD_MIG_LAUNCH_AGENTS_DIR: path.join(os.homedir(), 'Library', 'LaunchAgents') },
        '不得指向正式路徑',
      ],
      [
        {
          PD_MIG_BACKUP_BASE: path.join(os.homedir(), 'Library', 'Logs', 'pd-cd-migration-backups'),
        },
        '不得指向正式路徑',
      ],
      [
        {
          PD_MIG_OVERLAY_FILE: path.join(
            os.homedir(),
            '.config',
            'jcv',
            'portfolio-dashboard',
            'private-overlay.json'
          ),
        },
        '不得指向正式路徑',
      ],
      [
        { PD_MIG_API_LABEL: 'com.portfolio.local-server', PD_MIG_WEB_LABEL: 'local.jcv.pd-api' },
        '指回正式值',
      ],
      [{ PD_MIG_API_PORT: '3000' }, '指回正式埠'],
      [{ PD_MIG_WEB_PORT: '3002' }, '指回正式埠'],
      [{ PD_MIG_WEB_PORT: '18500' }, '不得相同'],
      [
        {
          PD_MIG_STORAGE_LOCAL_DATA_DIR: '/Volumes/JCV-Projects/runtime/portfolio-dashboard/state',
        },
        '必須位於隔離根目錄',
      ],
      [{ PD_MIG_LAUNCHCTL_BIN: '/bin/launchctl' }, '禁止使用系統 /bin/launchctl'],
      [{ PD_MIG_LAUNCHCTL_BIN: '//bin/launchctl' }, '禁止使用系統 /bin/launchctl'],
    ]
    for (const [override, expectedMsg] of badCases) {
      const res = runPyMigrate(['dry-run'], { ...env, ...override })
      expect(res.status).not.toBe(0)
      expect(res.stderr).toContain(expectedMsg)
    }

    // 4. Requirement 4: real /bin/launchctl allowed ONLY when all 3 conditions hold (unit-tested via Python import; never executes /bin/launchctl)
    const pyCheckRealLctl = `
import os, sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'deploy', 'cd'))})
import importlib.util
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

base = {
    "HOME": ${JSON.stringify(os.homedir())},
    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
    "PD_MIG_RT": ${JSON.stringify(env.PD_MIG_RT)},
    "PD_MIG_CD_ROOT": ${JSON.stringify(env.PD_MIG_CD_ROOT)},
    "PD_MIG_LAUNCH_AGENTS_DIR": ${JSON.stringify(env.PD_MIG_LAUNCH_AGENTS_DIR)},
    "PD_MIG_API_LABEL": "local.jcv.pd-api.rehearsal",
    "PD_MIG_WEB_LABEL": "com.portfolio.local-server.rehearsal",
    "PD_MIG_API_PORT": "18500",
    "PD_MIG_WEB_PORT": "18502",
    "PD_MIG_LAUNCHCTL_BIN": "/bin/launchctl",
    "PD_MIG_REHEARSAL_REAL_LAUNCHCTL": "1",
}
# All 3 conditions hold -> passes
cfg = mod.validate_runtime_config(base)
assert cfg["mode"] == "rehearsal"

# Missing opt-in -> fails
b1 = dict(base); del b1["PD_MIG_REHEARSAL_REAL_LAUNCHCTL"]
try:
    mod.validate_runtime_config(b1)
    raise AssertionError("expected failure without PD_MIG_REHEARSAL_REAL_LAUNCHCTL=1")
except mod.MigrateError:
    pass

# Missing .rehearsal suffix -> fails
b2 = dict(base, PD_MIG_WEB_LABEL="com.portfolio.local-server.test")
try:
    mod.validate_runtime_config(b2)
    raise AssertionError("expected failure without .rehearsal suffix")
except mod.MigrateError:
    pass

# LaunchAgents inside ~/Library/LaunchAgents -> fails
b3 = dict(base, PD_MIG_LAUNCH_AGENTS_DIR=os.path.join(${JSON.stringify(os.homedir())}, "Library", "LaunchAgents", "sub"))
try:
    mod.validate_runtime_config(b3)
    raise AssertionError("expected failure inside ~/Library/LaunchAgents")
except mod.MigrateError:
    pass
print("REAL_LAUNCHCTL_GUARD_OK")
`
    const rReal = runPyEval(prodEnv, pyCheckRealLctl)
    expect(rReal.stderr).toBe('')
    expect(rReal.status).toBe(0)
    expect(rReal.stdout).toContain('REAL_LAUNCHCTL_GUARD_OK')
  })

  it('refuses to write when cd.lock is held and preserves unrelated repos in state.json', async () => {
    const root = makeTempDir('pd-mig-lock-')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    writeFile(fakeLctl, '#!/bin/sh\nexit 0\n', 0o755)
    const { origin, c1 } = initLocalOrigin(root)

    const env = makeRehearsalEnv(root, {
      apiPort: 18600,
      webPort: 18602,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
      mirrorUrl: origin,
    })

    const rt = env.PD_MIG_RT
    const cdRoot = env.PD_MIG_CD_ROOT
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
      path.join(backupDir, 'receipt-reload.json'),
      JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'reload', ok: true }) + '\n',
      0o600
    )
    writePlist(path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relV1,
    })
    writePlist(path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relV1,
    })

    // Hold cd.lock exclusively from a child Python process
    const lockPath = path.join(cdRoot, 'cd.lock')
    const locker = spawn(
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
      { stdio: ['ignore', 'pipe', 'pipe'] }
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

    // While lock is held: mirror, seed-state, registry --disable, and restore MUST fail and NOT touch files
    const rMirror = runPyMigrate(['mirror', '--sha', c1], env)
    expect(rMirror.status).not.toBe(0)
    expect(rMirror.stderr).toContain('cd.lock')

    const rSeedBusy = runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env)
    expect(rSeedBusy.status).not.toBe(0)
    expect(rSeedBusy.stderr).toContain('cd.lock')
    expect(JSON.parse(fs.readFileSync(statePath, 'utf8'))).toEqual(initialState)

    const rRegBusy = runPyMigrate(['registry', '--disable', '--backup-dir', backupDir], env)
    expect(rRegBusy.status).not.toBe(0)
    expect(rRegBusy.stderr).toContain('cd.lock')
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8'))).toEqual(initialReg)

    const rRestoreBusy = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, '--lock-wait-sec', '1'],
      env
    )
    expect(rRestoreBusy.status).not.toBe(0)
    expect(rRestoreBusy.stderr).toContain('cd.lock')
    expect(JSON.parse(fs.readFileSync(regPath, 'utf8'))).toEqual(initialReg)

    // Release lock and run seed-state -> must update PD while preserving other-repo and other-comp
    locker.kill('SIGKILL')
    await new Promise((resolve) => locker.once('exit', () => resolve(undefined)))

    const rSeedOk = runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env)
    expect(rSeedOk.status).toBe(0)
    const afterState = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    expect(afterState.repos['qw2811569/other-repo']).toEqual(
      initialState.repos['qw2811569/other-repo']
    )
    expect(afterState.components['other-comp']).toEqual(initialState.components['other-comp'])
    expect(afterState.repos['qw2811569/portfolio-dashboard'].last_completed_sha).toBe(SHA_V1)
    expect(afterState.components['pd-web'].current_sha).toBe(SHA_V1)
  })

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

    // Tampered SHA256SUMS -> link MUST refuse
    const sumsPath = path.join(relV1, 'SHA256SUMS')
    const origSums = fs.readFileSync(sumsPath, 'utf8')
    fs.writeFileSync(
      sumsPath,
      origSums
        .replace('dist/index.html', 'dist/index.html')
        .replace(/^[0-9a-f]{64}/m, '0'.repeat(64))
    )
    const rBadLink = runPyMigrate(['link', '--sha', SHA_V1], env)
    expect(rBadLink.status).not.toBe(0)
    fs.writeFileSync(sumsPath, origSums)

    // Preconditions: plists without current symlink fails
    const backupDir = path.join(rt, 'migration-backups', 'bkp1')
    writeFile(
      path.join(backupDir, 'receipt-backup.json'),
      JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'backup', ok: true }) + '\n',
      0o600
    )
    writePlist(path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relV1,
    })
    writePlist(path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relV1,
    })
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env).status).not.toBe(0)

    // Valid link -> current points to relV1
    const rGoodLink = runPyMigrate(['link', '--sha', SHA_V1], env)
    expect(rGoodLink.status).toBe(0)

    // M1: prod STORAGE_LOCAL_DATA_DIR in plist must fail closed BEFORE writing
    const apiPlistPath = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlistPath = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(apiPlistPath, {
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
    writePlist(webPlistPath, {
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
    })
    const rBadDataDir = runPyMigrate(['plists', '--backup-dir', backupDir], env)
    expect(rBadDataDir.status).not.toBe(0)
    expect(rBadDataDir.stderr).toContain('不在隔離根目錄')
    // Ensure plist was NOT modified on rejection
    expect(readPlist(apiPlistPath).EnvironmentVariables.APP_BUILD_SHA).toBe(OLD_SHA)

    // Fix STORAGE_LOCAL_DATA_DIR inside RT -> plists removes all 3 keys, rewrites PORT, preserves CUSTOM_KEEP_KEY
    writePlist(apiPlistPath, {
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
    const rPlistsOk = runPyMigrate(['plists', '--backup-dir', backupDir], env)
    expect(rPlistsOk.status).toBe(0)
    expect(fs.statSync(apiPlistPath).mode & 0o777).toBe(0o600)
    expect(fs.statSync(webPlistPath).mode & 0o777).toBe(0o640)
    const apiAfter = readPlist(apiPlistPath)
    expect(apiAfter.EnvironmentVariables.APP_BUILD_SHA).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.GIT_SHA).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.APP_OVERLAY_DIGEST).toBeUndefined()
    expect(apiAfter.EnvironmentVariables.PORT).toBe('18700')
    expect(apiAfter.EnvironmentVariables.EXPECTED_REPO_DIR).toBe(path.join(rt, 'current'))
    expect(apiAfter.EnvironmentVariables.LOAD_LOCAL_DOTENV).toBe('1')
    expect(apiAfter.EnvironmentVariables.CUSTOM_KEEP_KEY).toBe('keep_me')

    // registry --enable without receipt-verify.json must fail
    writeFile(
      path.join(env.PD_MIG_CD_ROOT, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n'
    )
    const rRegNoVerify = runPyMigrate(['registry', '--enable', '--backup-dir', backupDir], env)
    expect(rRegNoVerify.status).not.toBe(0)
    expect(rRegNoVerify.stderr).toContain('缺少前置步驟收據')
  })

  it('runs complete rehearsal lifecycle end-to-end including backup-exists abort and restore', async () => {
    const root = makeTempDir('pd-mig-e2e-')
    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort(new Set([3000, 3002, apiPort]))
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const { origin, c1, c2 } = initLocalOrigin(root)

    const env = makeRehearsalEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
      mirrorUrl: origin,
    })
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
    writePlist(apiPlist, {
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
        TZ: 'Asia/Taipei',
      },
    })
    writePlist(webPlist, {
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

    const domain = `gui/${process.getuid?.() ?? 501}`
    execFileSync(fakeLctl, ['bootstrap', domain, apiPlist])
    execFileSync(fakeLctl, ['bootstrap', domain, webPlist])
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${apiPort}/healthz`)
        if (r.status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    // 1. backup
    const rBackup = runPyMigrate(['backup'], env)
    expect(rBackup.stderr).toBe('')
    expect(rBackup.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rBackup.stdout)?.[1] ?? ''
    expect(backupDir).toBeTruthy()
    expect(fs.existsSync(path.join(rt, 'archive', OLD_SHA))).toBe(true)

    // Re-running backup when archive/<OLD_SHA> already exists and matches must reuse archive (not abort)
    const rBackupDup = runPyMigrate(['backup'], env)
    expect(rBackupDup.status).toBe(0)
    const reuseBackupDir = /BACKUP_DIR=(.+)/.exec(rBackupDup.stdout)?.[1] ?? ''
    expect(
      JSON.parse(fs.readFileSync(path.join(reuseBackupDir, 'receipt-backup.json'), 'utf8'))
        .archive_reused
    ).toBe(true)

    // 2. mirror (create, update, missing SHA fail)
    expect(runPyMigrate(['mirror', '--sha', c1, '--backup-dir', backupDir], env).status).toBe(0)
    expect(runPyMigrate(['mirror', '--sha', c2, '--backup-dir', backupDir], env).status).toBe(0)
    expect(
      runPyMigrate(['mirror', '--sha', 'f'.repeat(40), '--backup-dir', backupDir], env).status
    ).not.toBe(0)

    // 3. link V1 -> plists -> reload V1 -> seed-state V1
    expect(runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env).status).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env).status).toBe(0)
    expect(runPyMigrate(['reload', '--sha', SHA_V1, '--backup-dir', backupDir], env).status).toBe(0)
    expect(
      runPyMigrate(['seed-state', '--sha', SHA_V1, '--backup-dir', backupDir], env).status
    ).toBe(0)

    // 4. drill-switch V2 -> drill-reject V1 -> rollback-to V1 -> verify V1
    expect(
      runPyMigrate(['drill-switch', '--sha', SHA_V2, '--backup-dir', backupDir], env).status
    ).toBe(0)
    const rReject = runPyMigrate(
      ['drill-reject', '--sha', SHA_V1, '--timeout-ms', '800', '--backup-dir', backupDir],
      env
    )
    expect(rReject.status).toBe(0)
    expect(rReject.stdout).toContain('EXPECTED_HEALTHCHECK_REJECTED_OK')
    expect(
      runPyMigrate(['rollback-to', '--sha', SHA_V1, '--backup-dir', backupDir], env).status
    ).toBe(0)
    expect(
      runPyMigrate(['verify', '--sha', SHA_V1, '--wait-sec', '1', '--backup-dir', backupDir], env)
        .status
    ).toBe(0)

    // 5. archive-release V2 -> registry --enable -> dry-run
    expect(
      runPyMigrate(['archive-release', '--sha', SHA_V2, '--backup-dir', backupDir], env).status
    ).toBe(0)
    expect(runPyMigrate(['registry', '--enable', '--backup-dir', backupDir], env).status).toBe(0)
    const rDry = runPyMigrate(['dry-run', '--backup-dir', backupDir], env)
    expect(rDry.status).toBe(0)
    expect(rDry.stdout).toContain('NO_CHANGE')

    // 6. Delete releases/OLD_SHA (simulating pruning) and run restore
    fs.rmSync(relOld, { recursive: true, force: true })
    const rRestore = runPyMigrate(['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA], env)
    expect(rRestore.status).toBe(0)
    expect(fs.existsSync(relOld)).toBe(true)
    const regAfter = JSON.parse(fs.readFileSync(path.join(cdRoot, 'registry.json'), 'utf8'))
    expect(regAfter.repos[0].enabled).toBe(false)
    const hzRes = await fetch(`http://127.0.0.1:${apiPort}/healthz`)
    const hzJson = await hzRes.json()
    expect(hzJson.gitCommit).toBe(OLD_SHA)

    // 7. Verify all step receipts exist, have mode 0600, and contain no secrets or env values
    for (const step of [
      'backup',
      'mirror',
      'link',
      'plists',
      'reload',
      'seed-state',
      'drill-switch',
      'drill-reject',
      'rollback-to',
      'verify',
      'archive-release',
      'registry-enable',
      'dry-run',
      'restore',
    ]) {
      const rp = path.join(backupDir, `receipt-${step}.json`)
      expect(fs.existsSync(rp)).toBe(true)
      expect(fs.statSync(rp).mode & 0o777).toBe(0o600)
      const raw = fs.readFileSync(rp, 'utf8')
      expect(raw).not.toContain(secretSentinel)
      expect(JSON.parse(raw).ok).toBe(true)
    }
  })

  it('proves mutation red/green on partial-var guard, cd.lock acquisition, and prod consent gate', () => {
    const root = makeTempDir('pd-mig-mut-')
    const src = fs.readFileSync(PD_MIGRATE_PY, 'utf8')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    writeFile(fakeLctl, '#!/bin/sh\nexit 0\n', 0o755)
    const env = makeRehearsalEnv(root, {
      apiPort: 18800,
      webPort: 18802,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })

    // Mutation 1: disable partial-var check in assert_partial_vars_complete
    const mut1 = path.join(root, 'mut1.py')
    const patched1 = src.replace(
      '    if core_set == len(CORE_VARS):\n        return "rehearsal"',
      '    if core_set >= 1:\n        return "rehearsal"'
    )
    expect(patched1).not.toBe(src)
    writeFile(mut1, patched1, 0o755)

    /** @type {Record<string, string>} */
    const partialEnv = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith('PD_MIG_')) partialEnv[k] = v
    }
    partialEnv.PD_MIG_RT = env.PD_MIG_RT
    expect(runPyMigrate(['dry-run'], partialEnv).stderr).toContain('排練變數只設了一部分') // GREEN
    expect(runPyMigrate(['dry-run'], partialEnv, mut1).stderr).not.toContain('排練變數只設了一部分') // RED

    // Mutation 2: bypass flock in acquire_cd_lock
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

    // Hold lock from parent Python script and invoke both real and mutated scripts
    const probeLock = `
import fcntl, os, subprocess, sys, time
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
    const lockCheck = spawnSync(
      PYTHON_BIN,
      ['-IB', '-c', probeLock, path.join(cdRoot, 'cd.lock'), PD_MIGRATE_PY, mut2],
      {
        env,
        encoding: 'utf8',
      }
    )
    expect(lockCheck.status).toBe(0)
    expect(lockCheck.stdout).toContain('LOCK_MUTATION_RED_GREEN_OK')

    // Mutation 3: disable owner consent check in assert_owner_consent
    const mut3 = path.join(root, 'mut3.py')
    const patched3 = src.replace(
      '    if mode == "prod" and not has_owner_consent:',
      '    if False and mode == "prod" and not has_owner_consent:'
    )
    expect(patched3).not.toBe(src)
    writeFile(mut3, patched3, 0o755)

    /** @type {Record<string, string>} */
    const prodEnv = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith('PD_MIG_')) prodEnv[k] = v
    }
    expect(runPyMigrate(['dry-run'], prodEnv).stderr).toContain('--i-have-owner-consent') // GREEN
    expect(runPyMigrate(['dry-run'], prodEnv, mut3).stderr).not.toContain('--i-have-owner-consent') // RED
  })

  it('rejects plist Label mismatches & out-of-RT logs with zero launchctl calls (plus mutation red/green)', () => {
    const root = makeTempDir('pd-mig-item1-')
    const stubPuller = path.join(root, 'cd-puller')
    writeStubCdPuller(stubPuller)
    const fakeLctl = path.join(root, 'bin', 'fake-launchctl')
    const lctlLog = path.join(root, 'lctl.log')
    const lctlState = path.join(root, 'launchd-state.json')
    writeFakeLaunchctl(fakeLctl, lctlState, path.join(root, 'logs'))
    const env = {
      ...makeRehearsalEnv(root, {
        apiPort: 18910,
        webPort: 18912,
        fakeLaunchctl: fakeLctl,
        cdPullerDir: stubPuller,
      }),
      FAKE_LCTL_LOG: lctlLog,
    }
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
    expect(runPyMigrate(['link', '--sha', SHA_V1], env).status).toBe(0)

    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    const backupDir = path.join(rt, 'migration-backups', 'bkp-item1')
    writeFile(
      path.join(backupDir, 'receipt-backup.json'),
      JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'backup', ok: true }) + '\n',
      0o600
    )
    writeFile(
      path.join(backupDir, 'receipt-plists.json'),
      JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'plists', ok: true }) + '\n',
      0o600
    )
    writePlist(path.join(backupDir, `${API_LABEL}.plist.before`), {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    writeFile(
      path.join(env.PD_MIG_CD_ROOT, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.pd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n'
    )

    // Wrong Label in live webPlist: backup, plists, reload, restore MUST all abort with 0 launchctl calls
    writePlist(apiPlist, {
      label: API_LABEL,
      programArgs: ['node', path.join(relOld, 'scripts/vercel-api-server.mjs')],
      workingDir: relOld,
      envVars: {
        DEPLOY_ENV_DIR: path.join(rt, 'rehearsal-env'),
        STORAGE_LOCAL_DATA_DIR: path.join(rt, 'rehearsal-data'),
      },
    })
    writePlist(webPlist, {
      label: 'com.portfolio.local-server', // copied from prod without renaming!
      programArgs: ['node', path.join(relOld, 'scripts/local-preview-server.mjs')],
      workingDir: relOld,
    })

    for (const args of [
      ['backup', '--backup-dir', backupDir],
      ['plists', '--backup-dir', backupDir],
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir],
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA],
    ]) {
      if (fs.existsSync(lctlLog)) fs.unlinkSync(lctlLog)
      const res = runPyMigrate(args, env)
      expect(res.status).not.toBe(0)
      expect(res.stderr).toContain('Label 不符')
      expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('')
    }

    // Wrong Label inside backup .plist.before also blocks restore before any write/launchctl
    writePlist(webPlist, {
      label: WEB_LABEL,
      programArgs: ['node', path.join(relOld, 'scripts/local-preview-server.mjs')],
      workingDir: relOld,
    })
    writePlist(path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: 'com.portfolio.local-server',
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    const resBeforeMismatch = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA],
      env
    )
    expect(resBeforeMismatch.status).not.toBe(0)
    expect(resBeforeMismatch.stderr).toContain('Label 不符')
    expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('')

    // Rehearsal StandardOutPath outside PD_MIG_RT must fail before touching plists or launchctl
    writePlist(path.join(backupDir, `${WEB_LABEL}.plist.before`), {
      label: WEB_LABEL,
      programArgs: ['node', 'b.mjs'],
      workingDir: relOld,
    })
    writePlist(apiPlist, {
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
    const resBadLog = runPyMigrate(['plists', '--backup-dir', backupDir], env)
    expect(resBadLog.status).not.toBe(0)
    expect(resBadLog.stderr).toContain('不在隔離根目錄')

    // Mutation red/green for Item 1 label check
    writePlist(apiPlist, {
      label: API_LABEL,
      programArgs: ['node', 'a.mjs'],
      workingDir: relOld,
    })
    writePlist(webPlist, {
      label: 'com.portfolio.local-server',
      programArgs: ['node', 'b.mjs'],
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
    const rGreen = runPyMigrate(['reload', '--sha', SHA_V1, '--backup-dir', backupDir], mutEnv)
    expect(rGreen.status).not.toBe(0)
    expect(rGreen.stderr).toContain('Label 不符')
    expect(fs.existsSync(lctlLog) ? fs.readFileSync(lctlLog, 'utf8') : '').toBe('') // GREEN: 0 launchctl calls

    const rRed = runPyMigrate(
      ['reload', '--sha', SHA_V1, '--backup-dir', backupDir],
      mutEnv,
      mutLabel
    )
    expect(rRed.stderr).not.toContain('Label 不符')
    expect(fs.readFileSync(lctlLog, 'utf8')).toContain('bootout') // RED: bypassed label guard and invoked launchctl
  })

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

    const baseEnv = makeRehearsalEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })
    const env = { ...baseEnv, FAKE_LCTL_LOG: lctlLog }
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
    const apiPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${API_LABEL}.plist`)
    const webPlist = path.join(env.PD_MIG_LAUNCH_AGENTS_DIR, `${WEB_LABEL}.plist`)
    writePlist(apiPlist, {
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
    writePlist(webPlist, {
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
    const domain = `gui/${process.getuid?.() ?? 501}`
    execFileSync(fakeLctl, ['bootstrap', domain, apiPlist])
    execFileSync(fakeLctl, ['bootstrap', domain, webPlist])
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    // Item 5: initial backup + archive diff abort + link/plists + reject already-migrated backup
    const rB1 = runPyMigrate(['backup'], env)
    expect(rB1.status).toBe(0)
    const backupDir = /BACKUP_DIR=(.+)/.exec(rB1.stdout)?.[1] ?? ''
    expect(backupDir).toBeTruthy()
    const archMarker = path.join(rt, 'archive', OLD_SHA, 'dist', 'index.html')
    const origIndex = fs.readFileSync(archMarker, 'utf8')
    fs.writeFileSync(archMarker, `${origIndex}<!-- tampered -->`)
    const rB2Diff = runPyMigrate(['backup'], env)
    expect(rB2Diff.status).not.toBe(0)
    expect(rB2Diff.stderr).toContain('不一致')
    expect(fs.readdirSync(path.join(rt, 'archive')).filter((n) => n.includes('.tmp.'))).toEqual([])
    fs.writeFileSync(archMarker, origIndex)

    expect(runPyMigrate(['link', '--sha', SHA_V1, '--backup-dir', backupDir], env).status).toBe(0)
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env).status).toBe(0)

    const latestBefore = fs.readFileSync(path.join(rt, 'migration-backups', '.latest'), 'utf8')
    const rMigratedBackup = runPyMigrate(['backup'], env)
    expect(rMigratedBackup.status).not.toBe(0)
    expect(rMigratedBackup.stderr).toContain('已指向 current')
    expect(fs.readFileSync(path.join(rt, 'migration-backups', '.latest'), 'utf8')).toBe(
      latestBefore
    )

    // Item 3: reload attempts BOTH bootstraps even if API bootstrap fails
    fs.writeFileSync(lctlLog, '')
    const rReloadDual = runPyMigrate(['reload', '--sha', SHA_V1, '--backup-dir', backupDir], {
      ...env,
      FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL,
    })
    expect(rReloadDual.status).not.toBe(0)
    expect(rReloadDual.stderr).toContain(API_LABEL)
    const reloadCalls = fs.readFileSync(lctlLog, 'utf8')
    expect(reloadCalls).toContain(`bootstrap ${domain} ${apiPlist}`)
    expect(reloadCalls).toContain(`bootstrap ${domain} ${webPlist}`)

    // Item 4: restore aborts if releases/<OLD_SHA> exists and differs from archive/<OLD_SHA>
    writeFile(
      path.join(cdRoot, 'registry.json'),
      JSON.stringify({
        schema: 'jcv.cd-registry/v1',
        repos: [{ repo: 'qw2811569/portfolio-dashboard', enabled: false }],
      }) + '\n',
      0o644
    )
    const relOldMarker = path.join(relOld, 'dist', 'index.html')
    const relOldOrig = fs.readFileSync(relOldMarker, 'utf8')
    fs.writeFileSync(relOldMarker, `${relOldOrig}<!-- release drift -->`)
    fs.writeFileSync(lctlLog, '')
    const rRestoreDiff = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA],
      env
    )
    expect(rRestoreDiff.status).not.toBe(0)
    expect(rRestoreDiff.stderr).toContain('不一致')
    expect(fs.readFileSync(lctlLog, 'utf8')).toBe('')
    fs.writeFileSync(relOldMarker, relOldOrig)

    // Item 2a: lock held + registry PD enabled:false -> restore skips lock and succeeds
    const lockPath = path.join(cdRoot, 'cd.lock')
    const locker = spawn(
      PYTHON_BIN,
      [
        '-IB',
        '-c',
        'import fcntl, os, sys, time\nfd=os.open(sys.argv[1], os.O_CREAT|os.O_RDWR, 0o600)\nfcntl.flock(fd, fcntl.LOCK_EX)\nsys.stdout.write("L\\n"); sys.stdout.flush()\ntime.sleep(30)',
        lockPath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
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
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA],
      env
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
    const timedLocker = spawn(
      PYTHON_BIN,
      [
        '-IB',
        '-c',
        'import fcntl, os, sys, time\nfd=os.open(sys.argv[1], os.O_CREAT|os.O_RDWR, 0o600)\nfcntl.flock(fd, fcntl.LOCK_EX)\nsys.stdout.write("L\\n"); sys.stdout.flush()\ntime.sleep(0.8)\nfcntl.flock(fd, fcntl.LOCK_UN)',
        lockPath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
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
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA, '--lock-wait-sec', '5'],
      env
    )
    expect(rRestoreWaited.status).toBe(0)
    expect(
      JSON.parse(fs.readFileSync(path.join(cdRoot, 'registry.json'), 'utf8')).repos[0].enabled
    ).toBe(false)

    // Item 3: restore fails on first bootstrap -> attempts BOTH bootstraps, old plists already written, no §7, re-runnable
    expect(runPyMigrate(['plists', '--backup-dir', backupDir], env).status).toBe(0)
    fs.writeFileSync(lctlLog, '')
    const rRestoreHalf = runPyMigrate(
      ['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA],
      {
        ...env,
        FAKE_LCTL_FAIL_BOOTSTRAP_LABEL: API_LABEL,
      }
    )
    expect(rRestoreHalf.status).not.toBe(0)
    expect(rRestoreHalf.stderr).not.toContain('§7')
    const rHalfCalls = fs.readFileSync(lctlLog, 'utf8')
    expect(rHalfCalls).toContain(`bootstrap ${domain} ${apiPlist}`)
    expect(rHalfCalls).toContain(`bootstrap ${domain} ${webPlist}`)
    expect(readPlist(apiPlist).WorkingDirectory).toBe(relOld)
    expect(readPlist(apiPlist).EnvironmentVariables.APP_BUILD_SHA).toBe(OLD_SHA)
    expect(
      runPyMigrate(['restore', '--backup-dir', backupDir, '--old-sha', OLD_SHA], env).status
    ).toBe(0)
  })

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
    const rt = path.join(root, 'runtime', 'portfolio-dashboard')
    const cdRoot = path.join(root, 'runtime', '_cd')
    const laDir = path.join(root, 'LaunchAgents')
    const backupDir = path.join(rt, 'migration-backups', 'bkp1')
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
    const rehearsalEnv = makeRehearsalEnv(root, {
      apiPort,
      webPort,
      fakeLaunchctl: fakeLctl,
      cdPullerDir: stubPuller,
    })
    expect(
      runPyMigrate(['dry-run'], { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'no_change' }).status
    ).toBe(0)
    const rWould = runPyMigrate(['dry-run'], { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'would_deploy' })
    expect(rWould.status).not.toBe(0)
    expect(rWould.stderr).toContain('WOULD_DEPLOY')
    expect(rWould.stderr).toContain('f'.repeat(40))
    const rMissing = runPyMigrate(['dry-run'], { ...rehearsalEnv, STUB_DRY_RUN_MODE: 'missing_pd' })
    expect(rMissing.status).not.toBe(0)
    expect(rMissing.stderr).toContain('找不到 qw2811569/portfolio-dashboard')

    // Item 6: prod blackout checks on reload & drill-switch, unrestricted on rollback-to & restore
    // During §6 drill-switch in prod, registry.json has PD disabled; keep enabled: false here too.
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
        path.join(targetDir, 'receipt-plists.json'),
        JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'plists', ok: true }) + '\n',
        0o600
      )
      writeFile(
        path.join(targetDir, 'receipt-seed-state.json'),
        JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'seed-state', ok: true }) +
          '\n',
        0o600
      )
      writeFile(
        path.join(targetDir, 'receipt-drill-reject.json'),
        JSON.stringify({ schema: 'jcv.pd-migrate-receipt/v1', step: 'drill-reject', ok: true }) +
          '\n',
        0o600
      )
    }
    writePlist(apiPlist, {
      label: prodApiLabel,
      programArgs: [process.execPath, path.join(relV1, 'scripts', 'vercel-api-server.mjs')],
      workingDir: relV1,
      envVars: {
        DEPLOY_ENV_DIR: envDir,
        EXPECTED_REPO_DIR: relV1,
        HOST: '127.0.0.1',
        PORT: String(apiPort),
        STORAGE_LOCAL_DATA_DIR: dataDir,
      },
    })
    writePlist(webPlist, {
      label: prodWebLabel,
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
    execFileSync(fakeLctl, ['bootstrap', domain, apiPlist])
    execFileSync(fakeLctl, ['bootstrap', domain, webPlist])
    for (let i = 0; i < 40; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${apiPort}/healthz`)).status === 200) break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }

    const pyItem6 = `
import argparse, importlib.util, os
from datetime import datetime, timezone
from pathlib import Path
os.environ["FAKE_LCTL_LOG"] = ${JSON.stringify(lctlLog)}
spec = importlib.util.spec_from_file_location("pd_migrate", ${JSON.stringify(PD_MIGRATE_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

cfg = {
    "mode": "prod",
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

# Sat 14:15 TPE -> allowed
mod.utc_now = lambda: datetime(2026, 12, 12, 6, 15, 0, tzinfo=timezone.utc)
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
assert mod.cmd_restore(cfg, argparse.Namespace(backup_dir=${JSON.stringify(backupDir)}, old_sha=${JSON.stringify(SHA_V1)}, wait_timeout_sec=15, lock_wait_sec=5)) == 0
print("ITEM6_BLACKOUT_OK")
`
    const rItem6 = runPyEval(process.env, pyItem6)
    expect(rItem6.stderr).toBe('')
    expect(rItem6.status).toBe(0)
    expect(rItem6.stdout).toContain('ITEM6_BLACKOUT_OK')
  })
})
