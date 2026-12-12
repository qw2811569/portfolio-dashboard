// @vitest-environment node
// @ts-check

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_KICKSTART_TIMEOUT_MS } from '../../deploy/cd/pd-cd.mjs'

const REPO_ROOT = process.cwd()
const SHA_V1 = '1'.repeat(40)
const SHA_V2 = '2'.repeat(40)
const API_LABEL = 'local.jcv.pd-api'
const WEB_LABEL = 'com.portfolio.local-server'
const LAUNCHD_DOMAIN = 'gui/501'

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn()
  }
})

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return fs.realpathSync(dir)
}

function writeFile(filePath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
  fs.chmodSync(filePath, mode)
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

async function freeLoopbackPort() {
  const srv = net.createServer()
  await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port: 0 }, resolve))
  const addr = srv.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  await new Promise((resolve) => srv.close(resolve))
  if (port === 3000 || port === 3002) return freeLoopbackPort()
  return port
}

async function terminateChild(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  proc.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL')
      }
      resolve(undefined)
    }, 3000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
  })
}

async function runNodeCli(scriptPath, args, env) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (c) => {
      stdout += c
    })
    child.stderr.setEncoding('utf8').on('data', (c) => {
      stderr += c
    })
    child.once('exit', (code, signal) => {
      resolve({ status: code, signal, stdout, stderr })
    })
  })
}

function buildDrillRelease(runtimeRoot, sha, { assetName, brokenWeb = false } = {}) {
  const releaseDir = path.join(runtimeRoot, 'releases', sha)
  fs.mkdirSync(path.join(releaseDir, 'scripts'), { recursive: true })
  fs.mkdirSync(path.join(releaseDir, 'agent-bridge-standalone', 'server'), { recursive: true })
  fs.mkdirSync(path.join(releaseDir, 'api'), { recursive: true })
  fs.mkdirSync(path.join(releaseDir, 'deploy', 'cd'), { recursive: true })

  for (const rel of [
    'scripts/vercel-api-server.mjs',
    'scripts/vercel-api-server-runtime.mjs',
    'scripts/vercel-api-server-topology.mjs',
    'agent-bridge-standalone/server/process-topology.mjs',
    'deploy/cd/pd-cd.mjs',
  ]) {
    fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(releaseDir, rel))
  }
  fs.chmodSync(path.join(releaseDir, 'deploy', 'cd', 'pd-cd.mjs'), 0o755)

  if (brokenWeb) {
    // V2 故意讓靜態預覽啟動即拒啟 exit 78，模擬「API 已切到新版但前端 3002 失敗」
    writeFile(
      path.join(releaseDir, 'scripts', 'local-preview-server.mjs'),
      'process.stderr.write("simulated web startup failure\\n"); process.exit(78);\n'
    )
  } else {
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'local-preview-server.mjs'),
      path.join(releaseDir, 'scripts', 'local-preview-server.mjs')
    )
  }

  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(releaseDir, 'node_modules'))
  writeFile(
    path.join(releaseDir, '.jcv-release-manifest.json'),
    `${JSON.stringify({ schemaVersion: 1, targetSha: sha, artifacts: [] })}\n`
  )
  writeFile(
    path.join(releaseDir, 'api', 'ping.js'),
    'export default function handler(_req, res) {\n  res.json({ ok: true, envToken: process.env.PD_DRILL_TOKEN || null })\n}\n'
  )
  writeFile(
    path.join(releaseDir, 'dist', 'index.html'),
    `<!doctype html><title>drill-${sha.slice(0, 7)}</title><script type="module" src="/${assetName}"></script>\n`
  )
  writeFile(path.join(releaseDir, 'dist', assetName), `console.log("release:${sha}");\n`)
  writeFile(
    path.join(releaseDir, 'dist', 'release-manifest.json'),
    `${JSON.stringify({ schemaVersion: 1, targetSha: sha })}\n`
  )
  return releaseDir
}

/**
 * 替身 launchd 監督器：接收假 launchctl 的 kickstart -k 請求，真的終止舊程序並從 current symlink
 * 重啟真正的 vercel-api-server.mjs 與 local-preview-server.mjs（或測試反證模式 noRestart）。
 */
async function createFakeLaunchdSupervisor({ currentLink, configDir, apiPort, webPort }) {
  // PD-31：比照 launchd 範本，3002 帶轉接設定（假帳密檔與假密鑰，只在暫存目錄），
  // 新版 healthcheck 會要求有轉接功能的 release 匿名 bootstrap 回 401。
  const htpasswdFile = path.join(configDir, 'pd31-fake-htpasswd')
  const proxySecretFile = path.join(configDir, 'pd31-fake-proxy-secret.conf')
  fs.writeFileSync(htpasswdFile, 'demo:{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=\n', { mode: 0o600 })
  fs.writeFileSync(proxySecretFile, 'pd31-fake-drill-secret\n', { mode: 0o600 })
  /** @type {import('node:child_process').ChildProcess | null} */
  let apiProc = null
  /** @type {import('node:child_process').ChildProcess | null} */
  let webProc = null
  const state = {
    noRestart: false,
    kickstarts: /** @type {string[]} */ ([]),
  }

  async function spawnApiFromCurrent() {
    const proc = spawn(
      process.execPath,
      [path.join(currentLink, 'scripts', 'vercel-api-server.mjs')],
      {
        cwd: currentLink,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOST: '127.0.0.1',
          PORT: String(apiPort),
          EXPECTED_REPO_DIR: currentLink,
          DEPLOY_ENV_DIR: configDir,
          VERCEL_API_ROOT: path.join(currentLink, 'api'),
        },
      }
    )
    apiProc = proc
    await new Promise((resolve, reject) => {
      let out = ''
      const timer = setTimeout(() => reject(new Error(`API startup timeout: ${out}`)), 10_000)
      const onData = (chunk) => {
        out += chunk
        if (out.includes('listening on')) {
          clearTimeout(timer)
          resolve(undefined)
        }
      }
      proc.stdout.setEncoding('utf8').on('data', onData)
      proc.stderr.setEncoding('utf8').on('data', onData)
      proc.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`API exited early (${code}): ${out}`))
      })
    })
    return proc
  }

  async function spawnWebFromCurrent() {
    const proc = spawn(
      process.execPath,
      [
        path.join(currentLink, 'scripts', 'local-preview-server.mjs'),
        'serve',
        '--root',
        path.join(currentLink, 'dist'),
        '--host',
        '127.0.0.1',
        '--port',
        String(webPort),
      ],
      {
        cwd: currentLink,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          PD_PREVIEW_HTPASSWD_FILE: htpasswdFile,
          PD_PREVIEW_PROXY_SECRET_FILE: proxySecretFile,
          PD_PREVIEW_API_UPSTREAM: `http://127.0.0.1:${apiPort}`,
        },
      }
    )
    webProc = proc
    // 等待「開始 listening」或「故意早退（例如 V2 brokenWeb exit 78）」
    await new Promise((resolve, reject) => {
      let errOut = ''
      const timer = setTimeout(() => reject(new Error(`Web startup timeout: ${errOut}`)), 10_000)
      proc.stderr.setEncoding('utf8').on('data', (chunk) => {
        errOut += chunk
        if (errOut.includes('"event":"listening"')) {
          clearTimeout(timer)
          resolve(undefined)
        }
      })
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve(undefined)
      })
    })
    return proc
  }

  const controlServer = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/kickstart') {
      res.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const target = String(payload.target || '')
    state.kickstarts.push(target)

    if (state.noRestart) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, restarted: false }))
      return
    }

    try {
      if (target === `${LAUNCHD_DOMAIN}/${API_LABEL}`) {
        await terminateChild(apiProc)
        await spawnApiFromCurrent()
      } else if (target === `${LAUNCHD_DOMAIN}/${WEB_LABEL}`) {
        await terminateChild(webProc)
        await spawnWebFromCurrent()
      } else {
        res.writeHead(400).end(JSON.stringify({ ok: false, error: `unknown target ${target}` }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, restarted: true }))
    } catch (error) {
      res.writeHead(500).end(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      )
    }
  })

  await new Promise((resolve) => controlServer.listen(0, '127.0.0.1', resolve))
  const addr = controlServer.address()
  if (!addr || typeof addr === 'string') throw new Error('unexpected control address')
  const controlUrl = `http://127.0.0.1:${addr.port}`

  cleanups.push(async () => {
    await terminateChild(apiProc)
    await terminateChild(webProc)
    await new Promise((resolve) => {
      controlServer.close(() => resolve(undefined))
      controlServer.closeAllConnections?.()
    })
  })

  return {
    controlUrl,
    state,
    bootInitial: async () => {
      await spawnApiFromCurrent()
      await spawnWebFromCurrent()
    },
  }
}

function writeFakeLaunchctlBin(dir) {
  const binPath = path.join(dir, 'fake-launchctl')
  writeFile(
    binPath,
    `#!/usr/bin/env node
import fs from 'node:fs';
const [cmd, flag, target] = process.argv.slice(2);
if (cmd !== 'kickstart' || flag !== '-k' || !target) {
  console.error('unexpected launchctl args:', process.argv.slice(2));
  process.exit(2);
}
if (process.env.PD_DRILL_LAUNCHCTL_LOG) {
  fs.appendFileSync(process.env.PD_DRILL_LAUNCHCTL_LOG, [cmd, flag, target].join(' ') + '\\n');
}
const delayMs = Number(process.env.PD_DRILL_KICKSTART_DELAY_MS || '0');
if (Number.isFinite(delayMs) && delayMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}
const controlUrl = process.env.PD_DRILL_CONTROL_URL;
const res = await fetch(controlUrl + '/kickstart', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ target }),
});
if (!res.ok) {
  console.error(await res.text());
  process.exit(1);
}
`,
    0o755
  )
  return binPath
}

/**
 * 從被測程序外部獨立驗證：current realpath、/healthz gitCommit/releasePath、與 3002 靜態資產雜湊。
 */
async function verifyRolledBackExternally({
  currentLink,
  expectedReleaseDir,
  expectedSha,
  apiUrl,
  webUrl,
  expectedAssetRel,
}) {
  const realCurrent = fs.realpathSync(currentLink)
  if (realCurrent !== expectedReleaseDir) {
    throw new Error(`current realpath mismatch: ${realCurrent} !== ${expectedReleaseDir}`)
  }

  const healthRes = await fetch(`${apiUrl}/healthz`, { cache: 'no-store' })
  if (healthRes.status !== 200) {
    throw new Error(`/healthz status=${healthRes.status}`)
  }
  const health = await healthRes.json()
  if (health.gitCommit !== expectedSha) {
    throw new Error(`/healthz gitCommit mismatch: ${health.gitCommit} !== ${expectedSha}`)
  }
  if (fs.realpathSync(health.releasePath) !== expectedReleaseDir) {
    throw new Error(
      `/healthz releasePath mismatch: ${health.releasePath} !== ${expectedReleaseDir}`
    )
  }

  const indexRes = await fetch(`${webUrl}/`, { cache: 'no-store' })
  if (indexRes.status !== 200) {
    throw new Error(`web / status=${indexRes.status}`)
  }
  const actualIndexSha = sha256Buffer(Buffer.from(await indexRes.arrayBuffer()))
  const expectedIndexSha = sha256Buffer(
    fs.readFileSync(path.join(expectedReleaseDir, 'dist', 'index.html'))
  )
  if (actualIndexSha !== expectedIndexSha) {
    throw new Error(`web / sha256 mismatch: ${actualIndexSha} !== ${expectedIndexSha}`)
  }

  const assetRes = await fetch(`${webUrl}/${expectedAssetRel}`, { cache: 'no-store' })
  if (assetRes.status !== 200) {
    throw new Error(`web /${expectedAssetRel} status=${assetRes.status}`)
  }
  const actualAssetSha = sha256Buffer(Buffer.from(await assetRes.arrayBuffer()))
  const expectedAssetSha = sha256Buffer(
    fs.readFileSync(path.join(expectedReleaseDir, 'dist', expectedAssetRel))
  )
  if (actualAssetSha !== expectedAssetSha) {
    throw new Error(`web /${expectedAssetRel} sha256 mismatch`)
  }

  return health
}

describe('PD-26 離線自動還原演練（真實 API + Web 子程序）', () => {
  it('演練 V1 -> V2 activate -> V2 healthcheck 失敗 -> rollback V1 -> 外部驗證回到 V1', async () => {
    const runtimeRoot = makeTempDir('pd-drill-ok-')
    const configDir = path.join(runtimeRoot, 'config')
    writeFile(path.join(configDir, '.env.local'), 'PD_DRILL_TOKEN=drill-v1-v2\n')

    const v1 = buildDrillRelease(runtimeRoot, SHA_V1, { assetName: 'assets/app-v1.js' })
    const v2 = buildDrillRelease(runtimeRoot, SHA_V2, {
      assetName: 'assets/app-v2.js',
      brokenWeb: true,
    })

    const currentLink = path.join(runtimeRoot, 'current')
    fs.symlinkSync(v1, currentLink)

    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort()
    const supervisor = await createFakeLaunchdSupervisor({
      currentLink,
      configDir,
      apiPort,
      webPort,
    })
    await supervisor.bootInitial()

    const fakeLaunchctl = writeFakeLaunchctlBin(runtimeRoot)
    const cliEnv = {
      ...process.env,
      PD_CD_LAUNCHCTL_BIN: fakeLaunchctl,
      PD_CD_LAUNCHD_DOMAIN: LAUNCHD_DOMAIN,
      PD_CD_API_URL: `http://127.0.0.1:${apiPort}`,
      PD_CD_WEB_URL: `http://127.0.0.1:${webPort}`,
      PD_DRILL_CONTROL_URL: supervisor.controlUrl,
    }

    // 1. preflight 確認起始在 V1，外部 /healthz 亦在 V1
    const pre = await runNodeCli(
      path.join(v2, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'preflight',
        '--runtime-root',
        runtimeRoot,
        '--current-link',
        currentLink,
        '--prev-sha',
        SHA_V1,
      ],
      cliEnv
    )
    expect(pre.status).toBe(0)
    const initialHealth = await verifyRolledBackExternally({
      currentLink,
      expectedReleaseDir: v1,
      expectedSha: SHA_V1,
      apiUrl: cliEnv.PD_CD_API_URL,
      webUrl: cliEnv.PD_CD_WEB_URL,
      expectedAssetRel: 'assets/app-v1.js',
    })

    // 2. activate V2：current 切到 V2 並重啟服務；先從外部確認 API 真的已換成 V2
    const actV2 = await runNodeCli(
      path.join(v2, 'deploy', 'cd', 'pd-cd.mjs'),
      ['activate', '--target', v2, '--link', currentLink],
      cliEnv
    )
    expect(actV2.status).toBe(0)
    expect(fs.realpathSync(currentLink)).toBe(v2)

    const v2HealthResp = await fetch(`${cliEnv.PD_CD_API_URL}/healthz`, { cache: 'no-store' })
    const v2HealthJson = await v2HealthResp.json()
    expect(v2HealthJson.gitCommit).toBe(SHA_V2)
    expect(fs.realpathSync(v2HealthJson.releasePath)).toBe(v2)
    expect(v2HealthJson.pid).not.toBe(initialHealth.pid)

    // 3. healthcheck V2：因 V2 靜態服務啟動失敗，healthcheck 必須回非零
    const hcV2 = await runNodeCli(
      path.join(currentLink, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'healthcheck',
        '--release',
        v2,
        '--sha',
        SHA_V2,
        '--link',
        currentLink,
        '--timeout-ms',
        '1800',
        '--interval-ms',
        '150',
      ],
      cliEnv
    )
    expect(hcV2.status).not.toBe(0)

    // 4. rollback：以 prev_release_dir (V1) 執行 activate 切回 V1 並重啟兩服務
    const rbV1 = await runNodeCli(
      path.join(v1, 'deploy', 'cd', 'pd-cd.mjs'),
      ['activate', '--target', v1, '--link', currentLink],
      cliEnv
    )
    expect(rbV1.status).toBe(0)

    // 5. rollback 後對 V1 執行 healthcheck 必須通過
    const hcV1 = await runNodeCli(
      path.join(currentLink, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'healthcheck',
        '--release',
        v1,
        '--sha',
        SHA_V1,
        '--link',
        currentLink,
        '--timeout-ms',
        '10000',
        '--interval-ms',
        '150',
      ],
      cliEnv
    )
    expect(hcV1.status).toBe(0)

    // 6. 從被測程序外部打 /healthz、:3002 與 realpath(current) 確認 V1 重新服務且 PID 已更換
    const finalHealth = await verifyRolledBackExternally({
      currentLink,
      expectedReleaseDir: v1,
      expectedSha: SHA_V1,
      apiUrl: cliEnv.PD_CD_API_URL,
      webUrl: cliEnv.PD_CD_WEB_URL,
      expectedAssetRel: 'assets/app-v1.js',
    })
    expect(finalHealth.pid).not.toBe(v2HealthJson.pid)
    expect(supervisor.state.kickstarts).toEqual([
      `${LAUNCHD_DOMAIN}/${API_LABEL}`,
      `${LAUNCHD_DOMAIN}/${WEB_LABEL}`,
      `${LAUNCHD_DOMAIN}/${API_LABEL}`,
      `${LAUNCHD_DOMAIN}/${WEB_LABEL}`,
    ])
  }, 60_000)

  it('反證：rollback 沒重啟服務時，healthcheck 與外部驗證必須變紅', async () => {
    const runtimeRoot = makeTempDir('pd-drill-norestart-')
    const configDir = path.join(runtimeRoot, 'config')
    writeFile(path.join(configDir, '.env.local'), 'PD_DRILL_TOKEN=drill-counter\n')

    const v1 = buildDrillRelease(runtimeRoot, SHA_V1, { assetName: 'assets/app-v1.js' })
    const v2 = buildDrillRelease(runtimeRoot, SHA_V2, {
      assetName: 'assets/app-v2.js',
      brokenWeb: true,
    })

    const currentLink = path.join(runtimeRoot, 'current')
    fs.symlinkSync(v1, currentLink)

    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort()
    const supervisor = await createFakeLaunchdSupervisor({
      currentLink,
      configDir,
      apiPort,
      webPort,
    })
    await supervisor.bootInitial()

    const fakeLaunchctl = writeFakeLaunchctlBin(runtimeRoot)
    const cliEnv = {
      ...process.env,
      PD_CD_LAUNCHCTL_BIN: fakeLaunchctl,
      PD_CD_LAUNCHD_DOMAIN: LAUNCHD_DOMAIN,
      PD_CD_API_URL: `http://127.0.0.1:${apiPort}`,
      PD_CD_WEB_URL: `http://127.0.0.1:${webPort}`,
      PD_DRILL_CONTROL_URL: supervisor.controlUrl,
    }

    // 先切到 V2 並確認 API 真的已成為 V2
    const actV2 = await runNodeCli(
      path.join(v2, 'deploy', 'cd', 'pd-cd.mjs'),
      ['activate', '--target', v2, '--link', currentLink],
      cliEnv
    )
    expect(actV2.status).toBe(0)
    const v2Check = await (
      await fetch(`${cliEnv.PD_CD_API_URL}/healthz`, { cache: 'no-store' })
    ).json()
    expect(v2Check.gitCommit).toBe(SHA_V2)

    // 反證故障注入：rollback 切換 symlink 回 V1，但假 supervisor 不重啟服務
    supervisor.state.noRestart = true
    const rbNoRestart = await runNodeCli(
      path.join(v1, 'deploy', 'cd', 'pd-cd.mjs'),
      ['activate', '--target', v1, '--link', currentLink],
      cliEnv
    )
    expect(rbNoRestart.status).toBe(0)
    expect(fs.realpathSync(currentLink)).toBe(v1)

    // current 已指回 V1，但服務仍在跑 V2（且 Web 仍掛著）-> healthcheck 與外部驗證都必須失敗變紅
    const hcAfterNoRestart = await runNodeCli(
      path.join(currentLink, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'healthcheck',
        '--release',
        v1,
        '--sha',
        SHA_V1,
        '--link',
        currentLink,
        '--timeout-ms',
        '1200',
        '--interval-ms',
        '150',
      ],
      cliEnv
    )
    expect(hcAfterNoRestart.status).not.toBe(0)

    await expect(
      verifyRolledBackExternally({
        currentLink,
        expectedReleaseDir: v1,
        expectedSha: SHA_V1,
        apiUrl: cliEnv.PD_CD_API_URL,
        webUrl: cliEnv.PD_CD_WEB_URL,
        expectedAssetRel: 'assets/app-v1.js',
      })
    ).rejects.toThrow(/gitCommit mismatch/u)
  }, 60_000)

  it('ThrottleInterval 節流延遲超過 20 秒時 rollback 仍成功，且 mutation 改回 20 秒必紅', async () => {
    const SCALE_DIVISOR = 20
    const scaledDelayMs = Math.round(30_000 / SCALE_DIVISOR) // 1500ms, representing 30s (>20s)
    const scaledNewTimeoutMs = Math.round(DEFAULT_KICKSTART_TIMEOUT_MS / SCALE_DIVISOR) // 3000ms

    const runtimeRoot = makeTempDir('pd-drill-throttle-')
    const configDir = path.join(runtimeRoot, 'config')
    writeFile(path.join(configDir, '.env.local'), 'PD_DRILL_TOKEN=drill-throttle\n')

    const v1 = buildDrillRelease(runtimeRoot, SHA_V1, { assetName: 'assets/app-v1.js' })
    const v2 = buildDrillRelease(runtimeRoot, SHA_V2, {
      assetName: 'assets/app-v2.js',
      brokenWeb: true,
    })

    const currentLink = path.join(runtimeRoot, 'current')
    fs.symlinkSync(v1, currentLink)

    const apiPort = await freeLoopbackPort()
    const webPort = await freeLoopbackPort()
    const supervisor = await createFakeLaunchdSupervisor({
      currentLink,
      configDir,
      apiPort,
      webPort,
    })
    await supervisor.bootInitial()

    const fakeLaunchctl = writeFakeLaunchctlBin(runtimeRoot)
    const cliEnv = {
      ...process.env,
      PD_CD_LAUNCHCTL_BIN: fakeLaunchctl,
      PD_CD_LAUNCHD_DOMAIN: LAUNCHD_DOMAIN,
      PD_CD_API_URL: `http://127.0.0.1:${apiPort}`,
      PD_CD_WEB_URL: `http://127.0.0.1:${webPort}`,
      PD_DRILL_CONTROL_URL: supervisor.controlUrl,
    }

    const actV2 = await runNodeCli(
      path.join(v2, 'deploy', 'cd', 'pd-cd.mjs'),
      ['activate', '--target', v2, '--link', currentLink],
      cliEnv
    )
    expect(actV2.status).toBe(0)

    const hcV2 = await runNodeCli(
      path.join(currentLink, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'healthcheck',
        '--release',
        v2,
        '--sha',
        SHA_V2,
        '--link',
        currentLink,
        '--timeout-ms',
        '1500',
        '--interval-ms',
        '150',
      ],
      cliEnv
    )
    expect(hcV2.status).not.toBe(0)

    // Rollback V1 with scaled ThrottleInterval delay (>20s equivalent) and scaled new timeout (60s equivalent)
    const rbV1 = await runNodeCli(
      path.join(v1, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'activate',
        '--target',
        v1,
        '--link',
        currentLink,
        '--kickstart-timeout-ms',
        String(scaledNewTimeoutMs),
      ],
      {
        ...cliEnv,
        PD_DRILL_KICKSTART_DELAY_MS: String(scaledDelayMs),
      }
    )
    expect(rbV1.status).toBe(0)

    const hcV1 = await runNodeCli(
      path.join(currentLink, 'deploy', 'cd', 'pd-cd.mjs'),
      [
        'healthcheck',
        '--release',
        v1,
        '--sha',
        SHA_V1,
        '--link',
        currentLink,
        '--timeout-ms',
        '10000',
        '--interval-ms',
        '150',
      ],
      cliEnv
    )
    expect(hcV1.status).toBe(0)

    await verifyRolledBackExternally({
      currentLink,
      expectedReleaseDir: v1,
      expectedSha: SHA_V1,
      apiUrl: cliEnv.PD_CD_API_URL,
      webUrl: cliEnv.PD_CD_WEB_URL,
      expectedAssetRel: 'assets/app-v1.js',
    })

    // Mutation: revert DEFAULT_KICKSTART_TIMEOUT_MS back to 20_000 -> scaled timeout must fail
    const pdCdSrc = fs.readFileSync(path.join(REPO_ROOT, 'deploy', 'cd', 'pd-cd.mjs'), 'utf8')
    const mutatedSrc = pdCdSrc.replace(
      'export const DEFAULT_KICKSTART_TIMEOUT_MS = 60_000',
      'export const DEFAULT_KICKSTART_TIMEOUT_MS = 20_000'
    )
    expect(mutatedSrc).not.toBe(pdCdSrc)
    const mutatedPdCd = path.join(runtimeRoot, 'pd-cd-mutated.mjs')
    writeFile(mutatedPdCd, mutatedSrc, 0o755)
    const { DEFAULT_KICKSTART_TIMEOUT_MS: mutatedTimeoutMs } = await import(
      pathToFileURL(mutatedPdCd).href
    )
    const scaledMutatedTimeoutMs = Math.round(mutatedTimeoutMs / SCALE_DIVISOR) // 1000ms
    const mutLog = path.join(runtimeRoot, 'mut-launchctl.log')

    const mutRb = await runNodeCli(
      mutatedPdCd,
      [
        'activate',
        '--target',
        v1,
        '--link',
        currentLink,
        '--kickstart-timeout-ms',
        String(scaledMutatedTimeoutMs),
      ],
      {
        ...cliEnv,
        PD_DRILL_KICKSTART_DELAY_MS: String(scaledDelayMs),
        PD_DRILL_LAUNCHCTL_LOG: mutLog,
      }
    )
    expect(mutRb.status).not.toBe(0)
    expect(mutRb.stderr).toContain('等待逾時')
    expect(mutRb.stderr).toContain(`${scaledMutatedTimeoutMs}ms`)
    expect(mutRb.stderr).toContain('稍後')
    expect(mutRb.stderr).toContain('/healthz')
    expect(fs.readFileSync(mutLog, 'utf8').trim().split('\n')).toEqual([
      `kickstart -k ${LAUNCHD_DOMAIN}/${API_LABEL}`,
      `kickstart -k ${LAUNCHD_DOMAIN}/${WEB_LABEL}`,
    ])
  }, 60_000)
})
