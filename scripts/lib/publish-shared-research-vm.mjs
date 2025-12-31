// Mac→VM 確定性 publisher 的 SSH 接線。只做兩件事：唯讀解析 /var/www/app/current
// 的實際 symlink 目標、把已在本機驗證過的 packet 走 ssh stdin 送進遠端同一支
// scripts/publish-shared-research.mjs（遠端以 --env-dir 觸發它自己的 loadDotEnvLocal
// + dynamic import researchStore，見該檔）。這裡不 export 任何寫 remote 的預設路徑——
// 呼叫端（publish-shared-research.mjs --vm）決定何時真的連線。
import { existsSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { loadDotEnvLocal } from '../vercel-api-server-runtime.mjs'

export const DEFAULT_VM_SSH_TARGET = 'chenkuichen@34.80.207.76'
export const DEFAULT_VM_RELEASE_SYMLINK = '/var/www/app/current'

export function loadVmRuntimeEnvironment({ releaseDir, env = process.env, cwd = process.cwd(),
  realpath = realpathSync, exists = existsSync, exec = execFileSync, loadEnv = loadDotEnvLocal } = {}) {
  assertSafeRemotePath(releaseDir)
  if (realpath(DEFAULT_VM_RELEASE_SYMLINK) !== releaseDir || realpath(cwd) !== releaseDir) {
    throw new Error('SHARED_RESEARCH_RELEASE_CHANGED')
  }
  const binaries = [path.join(os.homedir(), '.npm-global/bin/pm2'),
    path.join(os.homedir(), '.npm-global/lib/node_modules/pm2/bin/pm2'), '/usr/local/bin/pm2', '/usr/bin/pm2']
  const pm2 = binaries.find(exists)
  if (!pm2) throw new Error('SHARED_RESEARCH_PM2_MISSING')
  const apps = JSON.parse(exec(pm2, ['jlist'], { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }))
  const app = apps.find(item => item.name === 'jcv-api')?.pm2_env
  if (app?.status !== 'online' || realpath(app.pm_cwd) !== releaseDir) throw new Error('SHARED_RESEARCH_RUNTIME_MISMATCH')
  // PM2's ecosystem `env:{...}` block is flattened directly onto pm2_env by `pm2 jlist`
  // (see scripts/vm-deploy-release.mjs:187, scripts/server-health-report.mjs:502) — there
  // is no nested `pm2_env.env` sub-object. Custom keys (DEPLOY_ENV_DIR etc.) live on `app`
  // itself, so read them from there; the previous `app.env?.…` lookup and the "copy PM2
  // env strings into env" loop below it always no-op'd against real `pm2 jlist` output.
  const envDir = app.DEPLOY_ENV_DIR
  assertSafeRemotePath(envDir)
  if (!exists(path.join(envDir, '.env.local'))) throw new Error('SHARED_RESEARCH_RUNTIME_ENV_MISSING')
  loadEnv({ repoDir: envDir, env })
  if (env.STORAGE_PRIMARY_RESEARCH !== 'gcs') throw new Error('SHARED_RESEARCH_RUNTIME_RESEARCH_NOT_GCS')
  return { releaseDir, envDir }
}

export function defaultVmSshKeyPath({ homedir = os.homedir() } = {}) {
  return path.join(homedir, '.ssh', 'google_compute_engine')
}

// user@host only — no shell metacharacters. This value goes straight into a local
// execFile/spawn argv (no local shell involved), but it also becomes part of the
// remote exec request, so it still must not carry anything that could be read as
// a command separator by the remote side.
const SAFE_SSH_TARGET_RE = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+$/

// Absolute posix path, restricted charset — this is interpolated into a remote
// command string (ssh sends "command arg..." joined as one string to the remote
// shell), so reject anything outside a conservative allowlist rather than trying
// to escape every shell metacharacter.
const SAFE_REMOTE_PATH_RE = /^\/[A-Za-z0-9_./-]+$/

export function assertSafeSshTarget(target) {
  if (typeof target !== 'string' || !SAFE_SSH_TARGET_RE.test(target)) {
    throw new Error(`[publish-shared-research] refusing unsafe --ssh-target: ${JSON.stringify(target)}`)
  }
  return target
}

export function assertSafeRemotePath(remotePath) {
  if (
    typeof remotePath !== 'string' ||
    !remotePath.trim() ||
    !SAFE_REMOTE_PATH_RE.test(remotePath) ||
    remotePath.includes('..')
  ) {
    throw new Error(`[publish-shared-research] refusing unsafe remote path: ${JSON.stringify(remotePath)}`)
  }
  return remotePath
}

export function shellQuoteSingle(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function sshBaseArgs({ sshKey }) {
  return [
    '-i',
    sshKey,
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'LogLevel=ERROR',
  ]
}

function parseLastJsonLine(text) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i])
    } catch {
      // keep looking — earlier lines may be human-readable log noise
    }
  }
  return null
}

// Thin promise wrapper around spawn with a hard timeout + output cap, so a hung
// or chatty remote command can't block the caller forever or blow up memory.
// spawnImpl is injectable so tests never touch a real ssh binary.
export function runCommand({
  command,
  args,
  input,
  timeoutMs = 20000,
  maxBufferBytes = 10 * 1024 * 1024,
  spawnImpl = spawn,
}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let overBuffer = false

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }

    const timer = setTimeout(() => {
      child.kill?.('SIGKILL')
      finish(reject, new Error(`[publish-shared-research] command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`))
    }, timeoutMs)

    child.stdout?.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > maxBufferBytes) {
        overBuffer = true
        child.kill?.('SIGKILL')
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > maxBufferBytes) {
        overBuffer = true
        child.kill?.('SIGKILL')
      }
    })
    child.on('error', (error) => finish(reject, error))
    child.stdin?.on?.('error', (error) => finish(reject, error))
    child.on('close', (code) => {
      if (overBuffer) {
        finish(reject, new Error('[publish-shared-research] command output exceeded maxBuffer'))
        return
      }
      finish(resolve, { code, stdout, stderr })
    })

    if (input != null && child.stdin) {
      child.stdin.write(input)
    }
    child.stdin?.end()
  })
}

// Read-only: resolves the real target of /var/www/app/current over ssh so the
// caller never has to guess or hardcode a release path. Never writes anything.
export async function resolveRemoteReleaseDir({
  sshTarget,
  sshKey,
  existsSyncImpl = existsSync,
  spawnImpl = spawn,
  timeoutMs = 15000,
}) {
  assertSafeSshTarget(sshTarget)
  if (!existsSyncImpl(sshKey)) {
    throw new Error(`[publish-shared-research] ssh key not found: ${sshKey}`)
  }
  const args = [...sshBaseArgs({ sshKey }), sshTarget, `readlink -f ${DEFAULT_VM_RELEASE_SYMLINK}`]
  const { code, stdout, stderr } = await runCommand({ command: 'ssh', args, spawnImpl, timeoutMs })
  if (code !== 0) {
    throw new Error(
      `[publish-shared-research] failed to resolve remote release dir (exit ${code}): ${stderr.trim().slice(0, 500)}`
    )
  }
  return assertSafeRemotePath(stdout.trim())
}

// Ships the already-locally-validated packet to the remote host over ssh stdin and
// re-invokes this same CLI there (via --env-dir so it loads the real deploy env
// before touching researchStore). ssh exiting 0 is NOT treated as success on its
// own — the remote receipt has to say source_sha matches, publishStatus is
// PUBLISHED_REMOTE, and the latest pointer positively confirms it points here.
export async function publishPacketOverSsh({
  packetJson,
  sourceSha,
  sshTarget,
  sshKey,
  releaseDir,
  spawnImpl = spawn,
  timeoutMs = 30000,
  maxBufferBytes = 10 * 1024 * 1024,
}) {
  assertSafeSshTarget(sshTarget)
  assertSafeRemotePath(releaseDir)
  const quotedDir = shellQuoteSingle(releaseDir)
  const remoteCommand = `cd ${quotedDir} && node scripts/publish-shared-research.mjs --packet - --runtime-env ${quotedDir}`
  const args = [...sshBaseArgs({ sshKey }), sshTarget, remoteCommand]

  const { code, stdout, stderr } = await runCommand({
    command: 'ssh',
    args,
    input: packetJson,
    spawnImpl,
    timeoutMs,
    maxBufferBytes,
  })

  if (code !== 0) {
    return {
      ok: false,
      publishStatus: 'SSH_FAILED',
      reason: `ssh exited ${code}: ${stderr.trim().slice(0, 500)}`,
    }
  }

  const remote = parseLastJsonLine(stdout)
  if (!remote) {
    return {
      ok: false,
      publishStatus: 'SSH_FAILED',
      reason: 'remote produced no parseable receipt on stdout',
      stdoutTail: stdout.trim().slice(-500),
    }
  }
  if (remote.source_sha !== sourceSha) {
    return {
      ok: false,
      publishStatus: 'SHA_MISMATCH',
      reason: `remote source_sha ${remote.source_sha} != local ${sourceSha}`,
      remote,
    }
  }

  const latestPointsHere = remote.readback?.latestPointsHere === true
  const ok = remote.publishStatus === 'PUBLISHED_REMOTE' && latestPointsHere
  return {
    ok,
    publishStatus: remote.publishStatus,
    reason: ok
      ? undefined
      : `remote publishStatus=${remote.publishStatus} latestPointsHere=${remote.readback?.latestPointsHere}`,
    remote,
  }
}
