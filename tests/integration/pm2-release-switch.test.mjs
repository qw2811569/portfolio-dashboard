// @ts-check

import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const pinnedVersion = readFileSync(path.join(testDir, 'PM2_PINNED_VERSION'), 'utf8').trim()
const integrationRequested = process.env.RUN_PM2_INTEGRATION === '1'
const pm2Bin = process.env.PM2_BIN || 'pm2'

function inspectPm2Version() {
  if (!integrationRequested) return { ok: false, version: null, reason: 'opt-in disabled' }
  const probeHome = mkdtempSync(path.join(os.tmpdir(), 'jcv-pm2-version-'))
  const env = { ...process.env, PM2_HOME: probeHome }
  try {
    const output = execFileSync(pm2Bin, ['--version'], { env, encoding: 'utf8' })
    const versions = output.match(/\b\d+\.\d+\.\d+\b/gu) || []
    const version = versions.at(-1) || null
    if (version !== pinnedVersion) {
      return {
        ok: false,
        version,
        reason: `PM2 version mismatch: VM pin=${pinnedVersion}, local=${version || 'unknown'}`,
      }
    }
    return { ok: true, version, reason: null }
  } catch (error) {
    return { ok: false, version: null, reason: `PM2 unavailable: ${error?.message || error}` }
  } finally {
    try {
      execFileSync(pm2Bin, ['kill'], { env, stdio: 'ignore' })
    } catch {
      // The version probe may not have started a daemon.
    }
    rmSync(probeHome, { recursive: true, force: true })
  }
}

const versionGate = inspectPm2Version()
if (integrationRequested && !versionGate.ok) {
  console.warn(`[pm2-integration] SKIP: ${versionGate.reason}`)
}

function execPm2(args, env, options = {}) {
  return execFileSync(pm2Bin, args, {
    env,
    encoding: 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
  })
}

async function reservePort() {
  const server = http.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  if (!port) throw new Error('failed to reserve integration port')
  return port
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers: { 'cache-control': 'no-cache' } }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        body += chunk
      })
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(body) })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.setTimeout(2_000, () => request.destroy(new Error('health timeout')))
    request.on('error', reject)
  })
}

async function waitForHealth(url, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() <= deadline) {
    try {
      const response = await getJson(url)
      if (response.status === 200 && predicate(response.body)) return response.body
      lastError = new Error(`unexpected health payload: ${JSON.stringify(response)}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`health did not converge: ${lastError?.message || 'unknown error'}`)
}

function writeRelease(root, version, sha) {
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, '.jcv-release-manifest.json'), JSON.stringify({ targetSha: sha }))
  writeFileSync(
    path.join(root, 'entry.mjs'),
    `import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
const CODE_VERSION = ${JSON.stringify(version)}
const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.jcv-release-manifest.json'), 'utf8'))
const server = http.createServer((_req, res) => {
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({
    codeVersion: CODE_VERSION,
    envVersion: process.env.RELEASE_TAG,
    gitCommit: manifest.targetSha,
    cwd: process.cwd(),
    pid: process.pid,
  }))
})
server.listen(Number(process.env.PORT), '127.0.0.1')
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
`,
    'utf8'
  )
}

function writeEcosystem(file, { name, runtimeRoot, port, releaseTag }) {
  const config = {
    apps: [
      {
        name,
        script: path.join(runtimeRoot, 'entry.mjs'),
        cwd: runtimeRoot,
        interpreter: process.execPath,
        exec_mode: 'fork',
        autorestart: true,
        min_uptime: 100,
        max_restarts: 3,
        env: { PORT: String(port), RELEASE_TAG: releaseTag },
      },
    ],
  }
  writeFileSync(file, `module.exports = ${JSON.stringify(config, null, 2)}\n`, 'utf8')
}

function atomicLink(target, current) {
  const next = `${current}.next`
  rmSync(next, { force: true })
  symlinkSync(target, next, 'dir')
  renameSync(next, current)
}

function readProcess(pm2Env, name) {
  const processes = JSON.parse(execPm2(['jlist'], pm2Env))
  const processEntry = processes.find(
    (candidate) => candidate?.name === name || candidate?.pm2_env?.name === name
  )
  if (!processEntry) throw new Error(`PM2 process ${name} missing`)
  return processEntry
}

function readOsCwd(pid) {
  if (process.platform === 'linux') {
    return execFileSync('readlink', ['-f', `/proc/${pid}/cwd`], { encoding: 'utf8' }).trim()
  }
  const output = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
    encoding: 'utf8',
  })
  const cwdLine = output.split('\n').find((line) => line.startsWith('n'))
  if (!cwdLine) throw new Error(`lsof did not report cwd for pid ${pid}`)
  return cwdLine.slice(1)
}

describe.skipIf(!versionGate.ok)('PM2 release cwd switch (real daemon)', () => {
  it(
    `pins PM2 ${pinnedVersion}, reproduces stale release cwd, then switches and rolls back via /current`,
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'jcv-pm2-release-switch-'))
      const pm2Home = path.join(root, 'pm2-home')
      const pm2Env = { ...process.env, PM2_HOME: pm2Home }
      const releaseA = path.join(root, 'releases', 'a')
      const releaseB = path.join(root, 'releases', 'b')
      const current = path.join(root, 'current')
      const shaA = 'a'.repeat(40)
      const shaB = 'b'.repeat(40)
      const negativeName = `jcv-pm2-negative-${process.pid}`
      const fixedName = `jcv-pm2-fixed-${process.pid}`
      const negativePort = await reservePort()
      let fixedPort = await reservePort()
      while (fixedPort === negativePort) fixedPort = await reservePort()
      // PM2 recognizes ecosystem files by the *.config.cjs shape. A plain *.cjs path is treated as
      // the app script itself, which would make this harness green/false for the wrong process.
      const negativeAConfig = path.join(root, 'negative-a.config.cjs')
      const negativeBConfig = path.join(root, 'negative-b.config.cjs')
      const fixedAConfig = path.join(root, 'fixed-a.config.cjs')
      const fixedBConfig = path.join(root, 'fixed-b.config.cjs')

      writeRelease(releaseA, 'A', shaA)
      writeRelease(releaseB, 'B', shaB)
      writeEcosystem(negativeAConfig, {
        name: negativeName,
        runtimeRoot: releaseA,
        port: negativePort,
        releaseTag: 'A',
      })
      writeEcosystem(negativeBConfig, {
        name: negativeName,
        runtimeRoot: releaseB,
        port: negativePort,
        releaseTag: 'B',
      })
      writeEcosystem(fixedAConfig, {
        name: fixedName,
        runtimeRoot: current,
        port: fixedPort,
        releaseTag: 'A',
      })
      writeEcosystem(fixedBConfig, {
        name: fixedName,
        runtimeRoot: current,
        port: fixedPort,
        releaseTag: 'B',
      })

      try {
        console.info(`[pm2-integration] PM2 ${versionGate.version}; isolated PM2_HOME=${pm2Home}`)

        execPm2(['start', negativeAConfig, '--only', negativeName], pm2Env)
        await waitForHealth(`http://127.0.0.1:${negativePort}`, (body) => body.envVersion === 'A')
        execPm2(
          ['startOrReload', negativeBConfig, '--only', negativeName, '--update-env'],
          pm2Env
        )
        const negative = await waitForHealth(
          `http://127.0.0.1:${negativePort}`,
          (body) => body.envVersion === 'B'
        )
        const negativeProcess = readProcess(pm2Env, negativeName)
        expect(negativeProcess.pm2_env.pm_cwd).toBe(releaseA)
        expect(negativeProcess.pm2_env.pm_exec_path).toBe(path.join(releaseA, 'entry.mjs'))
        expect(negative).toMatchObject({
          codeVersion: 'A',
          envVersion: 'B',
          gitCommit: shaA,
          cwd: realpathSync(releaseA),
        })
        console.info(
          `[pm2-integration] NEGATIVE CONTROL RED: env=B but code=A pm_cwd=${negativeProcess.pm2_env.pm_cwd}`
        )

        atomicLink(releaseA, current)
        execPm2(['start', fixedAConfig, '--only', fixedName], pm2Env)
        await waitForHealth(`http://127.0.0.1:${fixedPort}`, (body) => body.codeVersion === 'A')
        atomicLink(releaseB, current)
        execPm2(['startOrReload', fixedBConfig, '--only', fixedName, '--update-env'], pm2Env)
        const fixed = await waitForHealth(
          `http://127.0.0.1:${fixedPort}`,
          (body) => body.codeVersion === 'B' && body.envVersion === 'B'
        )
        const fixedProcess = readProcess(pm2Env, fixedName)
        expect(fixedProcess.pm2_env.pm_cwd).toBe(current)
        expect(fixedProcess.pm2_env.pm_exec_path).toBe(path.join(current, 'entry.mjs'))
        expect(fixed).toMatchObject({
          codeVersion: 'B',
          envVersion: 'B',
          gitCommit: shaB,
          cwd: realpathSync(releaseB),
        })
        expect(realpathSync(readOsCwd(fixed.pid))).toBe(realpathSync(releaseB))
        console.info(
          `[pm2-integration] FIXED GREEN: code=B manifest=B os-cwd=${readOsCwd(fixed.pid)}`
        )

        const fixedPid = fixed.pid
        atomicLink(releaseA, current)
        execPm2(['startOrReload', fixedAConfig, '--only', fixedName, '--update-env'], pm2Env)
        const rolledBack = await waitForHealth(
          `http://127.0.0.1:${fixedPort}`,
          (body) => body.codeVersion === 'A' && body.envVersion === 'A'
        )
        const rollbackProcess = readProcess(pm2Env, fixedName)
        expect(rollbackProcess.pm2_env.pm_cwd).toBe(current)
        expect(rollbackProcess.pm2_env.pm_exec_path).toBe(path.join(current, 'entry.mjs'))
        expect(rolledBack).toMatchObject({
          codeVersion: 'A',
          envVersion: 'A',
          gitCommit: shaA,
          cwd: realpathSync(releaseA),
        })
        expect(rolledBack.pid).not.toBe(fixedPid)
        expect(realpathSync(readOsCwd(rolledBack.pid))).toBe(realpathSync(releaseA))
        console.info(
          `[pm2-integration] ROLLBACK GREEN: code=A manifest=A os-cwd=${readOsCwd(rolledBack.pid)}`
        )
      } finally {
        try {
          execPm2(['delete', 'all'], pm2Env, { stdio: 'ignore' })
        } catch {
          // The daemon may already be gone after an earlier setup failure.
        }
        try {
          execPm2(['kill'], pm2Env, { stdio: 'ignore' })
        } catch {
          // Best effort after isolated process deletion.
        }
        rmSync(root, { recursive: true, force: true })
      }
    },
    120_000
  )
})
