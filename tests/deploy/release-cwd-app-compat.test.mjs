// @ts-check

import { spawn, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const VM_HEALTH_OFFLINE = path.join(repoRoot, 'tests/fixtures/bridge-vm-health-offline.cjs')
const runtimePaths = [
  'api',
  'agent-bridge-standalone',
  'config',
  'coordination',
  'schemas',
  'scripts',
  'src',
  'tests/deploy/fixtures',
  'package.json',
]

/** @type {import('node:child_process').ChildProcess[]} */
const children = []
/** @type {string[]} */
const tempRoots = []

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** @param {import('node:child_process').ChildProcess} child */
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolve) => child.once('close', resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

/**
 * 讀檔並 trim；檔案還不存在就回空字串。
 *
 * 給 `waitFor` 當 predicate 用：等一個「由 shell 重導向寫出來」的檔案時，
 * 存在性不是可用的 oracle（`>` 先建檔後寫），要等到真的有內容。
 */
function readTrimmed(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim()
  } catch {
    return ''
  }
}

async function waitFor(predicate, { timeoutMs = 10_000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

async function waitForJson(url, options = {}) {
  /** @type {any} */
  let lastError = null
  await waitFor(async () => {
    try {
      const response = await fetch(url, options)
      if (!response.ok) return false
      lastError = null
      return true
    } catch (error) {
      lastError = error
      return false
    }
  })
  if (lastError) throw lastError
  const response = await fetch(url, options)
  return response.json()
}

function createTempRelease(root, name) {
  const release = path.join(root, name)
  fs.mkdirSync(release, { recursive: true })
  for (const relativePath of runtimePaths) {
    const source = path.join(repoRoot, relativePath)
    const destination = path.join(release, relativePath)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.cpSync(source, destination, { recursive: true })
  }
  hardlinkTree(
    fs.realpathSync(path.join(repoRoot, 'node_modules')),
    path.join(release, 'node_modules')
  )
  return release
}

// PD-35：自架 runner 的 checkout 和暫存區可能不同碟。
function hardlinkTree(source, destination) {
  fs.mkdirSync(destination, { recursive: true })
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name)
    const destinationPath = path.join(destination, entry.name)
    if (entry.isDirectory()) {
      hardlinkTree(sourcePath, destinationPath)
    } else if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(sourcePath), destinationPath)
    } else {
      try {
        fs.linkSync(sourcePath, destinationPath)
      } catch (error) {
        if (error?.code !== 'EXDEV') throw error
        fs.symlinkSync(sourcePath, destinationPath)
      }
    }
  }
}

function hashReleaseTree(root) {
  const hash = crypto.createHash('sha256')

  function walk(current, relative = '') {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (!relative && entry.name === 'node_modules') continue
      const entryPath = path.join(current, entry.name)
      const entryRelative = path.join(relative, entry.name).replace(/\\/g, '/')
      hash.update(`${entry.isDirectory() ? 'd' : entry.isSymbolicLink() ? 'l' : 'f'}:${entryRelative}\0`)
      if (entry.isDirectory()) walk(entryPath, entryRelative)
      else if (entry.isSymbolicLink()) hash.update(fs.readlinkSync(entryPath))
      else hash.update(fs.readFileSync(entryPath))
    }
  }

  walk(root)
  return hash.digest('hex')
}

function createSourceWorkspace(root) {
  const workspace = path.join(root, 'source-workspace')
  fs.mkdirSync(path.join(workspace, 'coordination', 'llm-bus'), { recursive: true })
  fs.mkdirSync(path.join(workspace, '.tmp', 'deep-scan'), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'docs', 'portfolio-spec-report'), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'src', 'lib'), { recursive: true })
  fs.cpSync(
    path.join(repoRoot, 'src', 'lib', 'knowledge-base'),
    path.join(workspace, 'src', 'lib', 'knowledge-base'),
    { recursive: true }
  )
  fs.writeFileSync(path.join(workspace, 'README.md'), 'source workspace\n')
  fs.writeFileSync(
    path.join(workspace, 'coordination', 'llm-bus', 'agent-bridge-tasks.json'),
    '{"tasks":[]}\n'
  )
  fs.writeFileSync(
    path.join(workspace, '.tmp', 'deep-scan', 'latest.json'),
    JSON.stringify({ generatedAt: '2026-07-20T12:00:00.000Z', summary: { p0Count: 0, p1Count: 0, p2Count: 0 } })
  )
  fs.writeFileSync(
    path.join(workspace, 'docs', 'portfolio-spec-report', 'progress.json'),
    '{"done":1,"total":1}\n'
  )
  execFileSync('git', ['init'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'release-cwd@test.invalid'], { cwd: workspace })
  execFileSync('git', ['config', 'user.name', 'Release Cwd Test'], { cwd: workspace })
  execFileSync('git', ['add', '.'], { cwd: workspace })
  execFileSync('git', ['commit', '-m', 'source workspace fixture'], {
    cwd: workspace,
    stdio: 'ignore',
  })
  return workspace
}

function startProcess(entry, { cwd, env }) {
  const child = spawn(process.execPath, [entry], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = { stdout: '', stderr: '' }
  child.stdout?.on('data', (chunk) => { logs.stdout += chunk.toString('utf8') })
  child.stderr?.on('data', (chunk) => { logs.stderr += chunk.toString('utf8') })
  children.push(child)
  return { child, logs }
}

function apiEnv({ release, envDir, dataRoot, workspace, sha }) {
  const env = { ...process.env }
  delete env.PORT
  delete env.VERCEL_API_PORT
  return {
    ...env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    LOAD_LOCAL_DOTENV: '1',
    DEPLOY_ENV_DIR: envDir,
    EXPECTED_REPO_DIR: release,
    VERCEL_API_ROOT: path.join(release, 'api'),
    APP_BUILD_SHA: sha,
    STORAGE_LOCAL_DATA_DIR: dataRoot,
    WORKSPACE_ROOT: workspace,
  }
}

function bridgeEnv({ release, envDir, dataRoot, workspace, port, fakeBin }) {
  const env = { ...process.env }
  delete env.BRIDGE_AUTH_TOKEN_PREVIEW
  delete env.BRIDGE_INTERNAL_TOKEN
  delete env.BRIDGE_DASHBOARD_PIN
  return {
    ...env,
    NODE_ENV: 'production',
    DEPLOY_ENV_DIR: envDir,
    AGENT_BRIDGE_DATA_ROOT: dataRoot,
    STORAGE_LOCAL_DATA_DIR: path.join(path.dirname(dataRoot), 'api-data'),
    WORKSPACE_ROOT: workspace,
    VM_PROJECT_PATH: workspace,
    BRIDGE_HOST: '127.0.0.1',
    BRIDGE_PORT: String(port),
    BRIDGE_AUTH_PROFILE: 'production',
    BRIDGE_AUTH_TOKEN: 'preexisting-bridge-token',
    BLOB_READ_WRITE_TOKEN: '',
    PUB_BLOB_READ_WRITE_TOKEN: '',
    PATH: `${fakeBin}${path.delimiter}${process.env.PATH || ''}`,
    EXPECTED_REPO_DIR: release,
    // ops snapshot：VM health 改回 503、不帶 GitHub token，snapshot 不出門（#1420）。
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(VM_HEALTH_OFFLINE)}`,
    GITHUB_TOKEN: '',
    GH_TOKEN: '',
  }
}

async function requestJson(url, { token, method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  return {
    status: response.status,
    payload: text ? JSON.parse(text) : null,
  }
}

afterEach(async () => {
  await Promise.all(children.splice(0).map(stopChild))
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

describe('release cwd app compatibility', () => {
  it('keeps env/data/workspace outside two full runtime releases', async () => {
    const tempRoot = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'release-cwd-app-compat-'))
    )
    tempRoots.push(tempRoot)
    const releaseA = createTempRelease(tempRoot, 'release-a')
    const releaseB = createTempRelease(tempRoot, 'release-b')
    expect(fs.lstatSync(path.join(releaseA, 'node_modules')).isDirectory()).toBe(true)
    expect(fs.lstatSync(path.join(releaseB, 'node_modules')).isDirectory()).toBe(true)
    const workspace = createSourceWorkspace(tempRoot)
    const apiDataRoot = path.join(tempRoot, 'runtime', 'api-data')
    const bridgeDataRoot = path.join(tempRoot, 'runtime', 'bridge-data')
    const envDir = path.join(tempRoot, 'runtime', 'env')
    const fakeBin = path.join(tempRoot, 'fake-bin')
    const sessionCwdPath = path.join(tempRoot, 'runtime', 'session-cwd.txt')
    fs.mkdirSync(envDir, { recursive: true })
    fs.mkdirSync(fakeBin, { recursive: true })
    fs.writeFileSync(
      path.join(fakeBin, 'codex'),
      '#!/bin/sh\ncat >/dev/null\nprintf "SUMMARY: release cwd probe\\n"\n'
    )
    fs.chmodSync(path.join(fakeBin, 'codex'), 0o755)

    const apiPort = await getFreePort()
    const bridgePort = await getFreePort()
    fs.writeFileSync(
      path.join(envDir, '.env.local'),
      [
        `PORT=${apiPort}`,
        'EXPECTED_REPO_DIR=/env-file-must-not-override-release',
        'WORKSPACE_ROOT=/env-file-must-not-override-workspace',
        'BRIDGE_PORT=65534',
        'BRIDGE_AUTH_TOKEN=file-token-must-not-override',
        'BRIDGE_AUTH_TOKEN_PREVIEW=file-preview-token',
      ].join('\n') + '\n'
    )

    const releaseABefore = hashReleaseTree(releaseA)
    const apiA = startProcess(path.join(releaseA, 'scripts', 'vercel-api-server.mjs'), {
      cwd: releaseA,
      env: apiEnv({
        release: releaseA,
        envDir,
        dataRoot: apiDataRoot,
        workspace,
        sha: 'release-a-sha',
      }),
    })
    const apiHealthA = await waitForJson(`http://127.0.0.1:${apiPort}/healthz`).catch((error) => {
      throw new Error(
        `${error.message}\nAPI stdout:\n${apiA.logs.stdout}\nAPI stderr:\n${apiA.logs.stderr}`
      )
    })
    expect(apiHealthA).toMatchObject({
      cwd: releaseA,
      apiRoot: path.join(releaseA, 'api'),
      expectedRepoDir: releaseA,
      gitCommit: 'release-a-sha',
    })
    expect(apiHealthA.routeCount).toBeGreaterThan(0)

    const probePathA = path.join(
      releaseA,
      'tests',
      'deploy',
      'fixtures',
      'release-storage-probe.mjs'
    )
    const probeOutput = execFileSync(process.execPath, [probePathA, 'write'], {
      cwd: releaseA,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        STORAGE_LOCAL_DATA_DIR: apiDataRoot,
        WORKSPACE_ROOT: workspace,
        CRON_LOCK_DIR: '',
        FINMIND_CACHE_DIR: '',
        CLOSE_PRICE_DATA_DIR: path.join(apiDataRoot, 'dedicated-close-price'),
      },
    }).trim().split('\n').at(-1)
    const probe = JSON.parse(String(probeOutput || '{}'))
    expect(probe).toMatchObject({
      dataRoot: apiDataRoot,
      lockWasExternal: true,
      finmindPriceCacheDir: path.join(apiDataRoot, 'finmind-cache'),
      finmindWarmCacheDir: path.join(apiDataRoot, 'finmind-cache'),
    })
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-analysis.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-brain.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-research.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-mute.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-silent-drop.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'benchmark-snapshots', 'snapshot__benchmark__2026-07-20.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'chips-snapshot', `${'2026-07-20'}.json`))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'dedicated-close-price', `${'2026-07-20'}.json`))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'finmind-health', 'finmind-tier-health.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'tdcc-large-holder', 'tdcc-large-holder-snapshot.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'telemetry-events.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-prefix', 'runtime.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'compat-singleton', 'runtime.json'))).toBe(true)
    expect(fs.existsSync(path.join(apiDataRoot, 'tracked-stocks__compat__latest.json'))).toBe(true)
    expect(fs.existsSync(path.join(
      apiDataRoot,
      'portfolio-snapshots',
      'portfolios__compat__snapshots__2026-07-20.json'
    ))).toBe(true)
    expect(fs.existsSync(path.join(workspace, 'coordination', 'llm-bus', 'alerts.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(
      workspace,
      'coordination',
      'llm-bus',
      'pending-decisions.jsonl'
    ))).toBe(true)
    expect(fs.existsSync(path.join(workspace, 'logs', 'trade-audit-2026-07.jsonl'))).toBe(true)
    expect(
      fs.readFileSync(
        path.join(workspace, 'src', 'lib', 'knowledge-base', 'strategy-cases.json'),
        'utf8'
      )
    ).toContain('Release cwd workspace probe')

    const bridgeA = startProcess(path.join(releaseA, 'agent-bridge-standalone', 'server.mjs'), {
      cwd: releaseA,
      env: bridgeEnv({
        release: releaseA,
        envDir,
        dataRoot: bridgeDataRoot,
        workspace,
        port: bridgePort,
        fakeBin,
      }),
    })
    await waitForJson(`http://127.0.0.1:${bridgePort}/api/health`)

    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/tasks`, {
      token: 'file-preview-token',
    })).status).toBe(200)
    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/tasks`, {
      token: 'preexisting-bridge-token',
    })).status).toBe(200)
    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/tasks`, {
      token: 'file-token-must-not-override',
    })).status).toBe(401)

    const version = await requestJson(`http://127.0.0.1:${bridgePort}/api/version`, {
      token: 'preexisting-bridge-token',
    })
    expect(version.payload.workspaceRoot).toBe(workspace)
    expect(version.payload.gitSha).not.toBe('unknown')

    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/tasks`, {
      token: 'preexisting-bridge-token',
      method: 'POST',
      body: { id: 'compat-task', title: 'compat task', owner: 'codex', status: 'pending' },
    })).status).toBe(200)
    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/local-status`, {
      token: 'preexisting-bridge-token',
      method: 'POST',
      body: { agent: 'codex', status: 'working', message: 'release cwd probe' },
    })).status).toBe(200)
    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/workers/dispatch`, {
      token: 'preexisting-bridge-token',
      method: 'POST',
      body: { agent: 'codex', brief: 'release cwd probe', taskId: 'compat-dispatch' },
    })).status).toBe(202)
    expect((await requestJson(`http://127.0.0.1:${bridgePort}/api/terminal/create`, {
      token: 'preexisting-bridge-token',
      method: 'POST',
      body: {
        name: 'release-cwd-session',
        // `pwd > file` 換成把重導向跟寫入拆開，中間插一段固定的延遲。
        // 機制完全相同（`sessions.mjs` 用 `shell: true`，所以這是 `sh -c`，
        // `exec > file` 一樣先 truncate 建檔），差別只在窗口從「看 CPU 臉色」
        // 變成「固定 0.5 秒」。
        //
        // 這一改讓下面的等待條件**自己有牙**：把 `readTrimmed(...).length > 0`
        // 退回 `fs.existsSync(...)`，這支整合測試會確定性讀到空字串而紅，
        // 不必靠 CI 負載去撞。前一版我寫「改回 existsSync 這裡不會紅」——
        // 那個極限聲明是誠實的但太悲觀，Codex 跟 Qwen 都指出受控時序做得到，
        // 他們是對的。成本 +0.5 秒。
        command: `exec > ${sessionCwdPath}; sleep 0.5; pwd`,
        args: [],
        confirm: 'I-ACK-TERMINAL',
      },
    })).status).toBe(200)

    await waitFor(() => fs.existsSync(path.join(bridgeDataRoot, 'dispatches', 'compat-dispatch.json')))
    // 等**內容**，不是等檔案存在。shell 的 `>` 先 truncate 建檔、之後才寫 ——
    // 「檔案存在」只是「pwd 寫進去了」的代理量，中間那個窗口讀到的是空字串。
    // 原本的 fixture 用 `pwd > file`，本機窗口比 30ms poll 短所以踩不到，
    // CI runner 同時排三個 job 搶 CPU 時就踩到：
    //     AssertionError: expected '' to be '/tmp/release-cwd-app-compat-XXXX/source-workspace'
    //
    // 上面的 fixture 現在把窗口固定在 0.5 秒，所以**這一行有牙**：
    // 退回 `fs.existsSync(sessionCwdPath)` 會確定性讀到空字串而紅。
    // 位置寫錯的話下一行照樣紅（仍然比對完整路徑），這個等待只移掉空檔案那個窗口。
    await waitFor(() => readTrimmed(sessionCwdPath).length > 0)
    expect(fs.readFileSync(sessionCwdPath, 'utf8').trim()).toBe(workspace)

    const ops = await requestJson(
      `http://127.0.0.1:${bridgePort}/api/ops-snapshot?force=1`,
      { token: 'preexisting-bridge-token' }
    )
    expect(ops.status).toBe(200)
    const deepScan = ops.payload.analysis.runs.find((run) => run.id === 'deep-scan')
    expect(deepScan.sourcePath).toBe(path.join(workspace, '.tmp', 'deep-scan', 'latest.json'))

    await stopChild(bridgeA.child)
    await stopChild(apiA.child)
    expect(fs.existsSync(path.join(bridgeDataRoot, 'tasks.json'))).toBe(true)
    expect(fs.existsSync(path.join(bridgeDataRoot, 'local-activity.json'))).toBe(true)
    expect(fs.existsSync(path.join(bridgeDataRoot, 'dispatches', 'compat-dispatch.json'))).toBe(true)
    for (const secret of [
      'file-preview-token',
      'preexisting-bridge-token',
      'file-token-must-not-override',
    ]) {
      expect(`${bridgeA.logs.stdout}\n${bridgeA.logs.stderr}`).not.toContain(secret)
    }
    expect(`${apiA.logs.stdout}\n${apiA.logs.stderr}`).not.toContain('file-token-must-not-override')
    expect(hashReleaseTree(releaseA)).toBe(releaseABefore)

    const releaseBBefore = hashReleaseTree(releaseB)
    const apiB = startProcess(path.join(releaseB, 'scripts', 'vercel-api-server.mjs'), {
      cwd: releaseB,
      env: apiEnv({
        release: releaseB,
        envDir,
        dataRoot: apiDataRoot,
        workspace,
        sha: 'release-b-sha',
      }),
    })
    const apiHealthB = await waitForJson(`http://127.0.0.1:${apiPort}/healthz`).catch((error) => {
      throw new Error(
        `${error.message}\nAPI stdout:\n${apiB.logs.stdout}\nAPI stderr:\n${apiB.logs.stderr}`
      )
    })
    expect(apiHealthB).toMatchObject({
      cwd: releaseB,
      apiRoot: path.join(releaseB, 'api'),
      gitCommit: 'release-b-sha',
    })
    const probePathB = path.join(
      releaseB,
      'tests',
      'deploy',
      'fixtures',
      'release-storage-probe.mjs'
    )
    const rollbackOutput = execFileSync(process.execPath, [probePathB, 'read'], {
      cwd: releaseB,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        STORAGE_LOCAL_DATA_DIR: apiDataRoot,
        WORKSPACE_ROOT: workspace,
        CRON_LOCK_DIR: '',
        FINMIND_CACHE_DIR: '',
      },
    }).trim().split('\n').at(-1)
    expect(JSON.parse(String(rollbackOutput || '{}'))).toMatchObject({
      brain: { source: 'release-a' },
      tracked: { portfolioId: 'compat' },
    })

    const bridgeB = startProcess(path.join(releaseB, 'agent-bridge-standalone', 'server.mjs'), {
      cwd: releaseB,
      env: bridgeEnv({
        release: releaseB,
        envDir,
        dataRoot: bridgeDataRoot,
        workspace,
        port: bridgePort,
        fakeBin,
      }),
    })
    await waitForJson(`http://127.0.0.1:${bridgePort}/api/health`)
    const restoredTasks = await requestJson(`http://127.0.0.1:${bridgePort}/api/tasks`, {
      token: 'preexisting-bridge-token',
    })
    expect(restoredTasks.payload).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'compat-task' })])
    )
    await stopChild(bridgeB.child)
    await stopChild(apiB.child)
    expect(hashReleaseTree(releaseB)).toBe(releaseBBefore)
  }, 60_000)

  // 上面那支 60 秒的整合測試在 CI 上紅過一次：
  //     AssertionError: expected '' to be '/tmp/release-cwd-app-compat-nk8ZWH/source-workspace'
  // 本機怎麼跑都是綠的（單跑 3/3、整個 deploy suite 27/27），很容易被當成 flake 打發掉。
  // 它不是 flake，是那支測試選錯 oracle：等的是「檔案存在」，要的是「pwd 寫進去了」。
  //
  // 這支就是那個機制的 witness，而且是確定性的（窗口由這裡的 sleep 控制，不靠負載）。
  // 把上面的 `waitFor(() => readTrimmed(...).length > 0)` 改回 `existsSync`，
  // 這支不會紅——它守的不是那一行，是「存在性不是重導向輸出的 oracle」這個判斷本身。
  // 誰要拿 existsSync 等 shell 重導向的產物，先看這支。
  it('shell 重導向會先建空檔：檔案存在的當下讀到的是空字串', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redirect-window-'))
    const target = path.join(dir, 'cwd.txt')
    // `exec > target` 立刻建檔（truncate），`pwd` 要等 sleep 之後才寫進去。
    const child = spawn('bash', ['-c', `exec > "${target}"; sleep 0.5; pwd -P`], {
      cwd: dir,
      stdio: 'ignore',
    })
    try {
      await waitFor(() => fs.existsSync(target))
      expect(
        fs.readFileSync(target, 'utf8'),
        '檔案存在的當下就已經有內容了？那這支測試沒有重現到那個窗口'
      ).toBe('')

      await waitFor(() => readTrimmed(target).length > 0)
      expect(readTrimmed(target)).toBe(fs.realpathSync(dir))
    } finally {
      child.kill()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)
})
