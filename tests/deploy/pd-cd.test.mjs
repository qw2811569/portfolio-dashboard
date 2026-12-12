// @vitest-environment node
// @ts-check

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_KICKSTART_TIMEOUT_MS,
  atomicSwitchSymlink,
  parseArgs,
  runActivate,
  runHealthcheck,
  releaseSupportsWebProxy,
  runPreflight,
  selectPrimaryAsset,
} from '../../deploy/cd/pd-cd.mjs'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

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

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function createReleaseFixture(
  runtimeRoot,
  sha,
  { withPdCd = true, withManifest = true, assetName = 'assets/index-abc123.js' } = {}
) {
  const releaseDir = path.join(runtimeRoot, 'releases', sha)
  fs.mkdirSync(releaseDir, { recursive: true })
  if (withManifest) {
    writeFile(
      path.join(releaseDir, '.jcv-release-manifest.json'),
      `${JSON.stringify({ schemaVersion: 1, targetSha: sha, artifacts: [] })}\n`
    )
  }
  const indexContent = `<!doctype html><script type="module" src="/${assetName}"></script>\n`
  const assetContent = `console.log("${sha}");\n`
  const publicManifestContent = `${JSON.stringify({ schemaVersion: 1, targetSha: sha })}\n`
  writeFile(path.join(releaseDir, 'dist', 'index.html'), indexContent)
  writeFile(path.join(releaseDir, 'dist', assetName), assetContent)
  writeFile(path.join(releaseDir, 'dist', 'release-manifest.json'), publicManifestContent)
  writeFile(path.join(releaseDir, 'scripts', 'vercel-api-server.mjs'), '// api\n')
  writeFile(path.join(releaseDir, 'scripts', 'local-preview-server.mjs'), '// web\n')
  if (withPdCd) {
    writeFile(path.join(releaseDir, 'deploy', 'cd', 'pd-cd.mjs'), '// pd-cd\n')
  }
  return {
    releaseDir,
    indexContent,
    assetName,
    assetContent,
    publicManifestContent,
  }
}

async function startLocalServer(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve(undefined))
        server.closeAllConnections?.()
      })
  )
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('unexpected server address')
  return `http://127.0.0.1:${addr.port}`
}

describe('deploy/cd/pd-cd.mjs', () => {
  it('parseArgs parses all subcommands and rejects invalid flags or missing values', () => {
    expect(parseArgs(['--help'])).toEqual({ command: 'help', help: true })
    expect(
      parseArgs([
        'preflight',
        '--runtime-root',
        '/rt',
        '--current-link',
        '/rt/current',
        '--prev-sha',
        SHA_A,
      ])
    ).toMatchObject({
      command: 'preflight',
      runtimeRoot: '/rt',
      currentLink: '/rt/current',
      prevSha: SHA_A,
    })

    expect(
      parseArgs([
        'activate',
        '--target',
        `/rt/releases/${SHA_B}`,
        '--link',
        '/rt/current',
        '--launchctl-bin',
        '/bin/echo',
        '--launchd-domain',
        'gui/501',
        '--kickstart-timeout-ms',
        '5000',
      ])
    ).toMatchObject({
      command: 'activate',
      target: `/rt/releases/${SHA_B}`,
      link: '/rt/current',
      launchctlBin: '/bin/echo',
      launchdDomain: 'gui/501',
      kickstartTimeoutMs: 5000,
    })

    expect(
      parseArgs([
        'healthcheck',
        '--release',
        `/rt/releases/${SHA_B}`,
        '--sha',
        SHA_B,
        '--link',
        '/rt/current',
        '--timeout-ms',
        '5000',
        '--interval-ms',
        '100',
      ])
    ).toMatchObject({
      command: 'healthcheck',
      release: `/rt/releases/${SHA_B}`,
      sha: SHA_B,
      link: '/rt/current',
      timeoutMs: 5000,
      intervalMs: 100,
    })

    expect(() => parseArgs(['unknown'])).toThrow(/未知子命令/)
    expect(() => parseArgs(['preflight', '--prev-sha'])).toThrow(/缺少參數值/)
    expect(() => parseArgs(['healthcheck', '--timeout-ms', '0'])).toThrow(/正整數/)
    expect(() => parseArgs(['activate', '--kickstart-timeout-ms', '0'])).toThrow(/正整數/)
  })

  it('atomicSwitchSymlink switches atomically and refuses to clobber a real directory', () => {
    const root = makeTempDir('pd-cd-link-')
    const dirA = path.join(root, 'a')
    const dirB = path.join(root, 'b')
    fs.mkdirSync(dirA)
    fs.mkdirSync(dirB)

    const link = path.join(root, 'current')
    expect(atomicSwitchSymlink(dirA, link)).toBe(dirA)
    expect(fs.realpathSync(link)).toBe(dirA)
    expect(atomicSwitchSymlink(dirB, link)).toBe(dirB)
    expect(fs.realpathSync(link)).toBe(dirB)

    const realDir = path.join(root, 'not-a-symlink')
    fs.mkdirSync(realDir)
    expect(() => atomicSwitchSymlink(dirA, realDir)).toThrow(/拒絕覆寫非 symlink/)
  })

  it('selectPrimaryAsset prefers assets script/link in index.html and rejects invalid explicit asset', () => {
    const dist = makeTempDir('pd-cd-asset-')
    writeFile(path.join(dist, 'assets', 'vendor-111.js'), 'v\n')
    writeFile(path.join(dist, 'assets', 'index-222.js'), 'i\n')
    writeFile(path.join(dist, 'assets', 'style-333.css'), 'c\n')

    const html =
      '<link rel="stylesheet" href="/assets/style-333.css"><script type="module" src="/assets/index-222.js?v=1"></script>'
    expect(selectPrimaryAsset(dist, html)).toBe('assets/index-222.js')
    expect(selectPrimaryAsset(dist, html, '/assets/style-333.css')).toBe('assets/style-333.css')
    expect(selectPrimaryAsset(dist, '<html>no tags</html>')).toBe('assets/index-222.js')
    expect(() => selectPrimaryAsset(dist, html, '../secret.js')).toThrow(/不合法/)
  })

  it('runPreflight verifies current symlink, prevSha release, manifest, and pd-cd.mjs', () => {
    const rt = makeTempDir('pd-cd-pre-')
    const relA = createReleaseFixture(rt, SHA_A)
    const relB = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(relA.releaseDir, link)

    expect(runPreflight({ runtimeRoot: rt, currentLink: link, prevSha: SHA_A })).toMatchObject({
      ok: true,
      phase: 'preflight',
      prevSha: SHA_A,
      currentRelease: relA.releaseDir,
    })

    expect(() => runPreflight({ runtimeRoot: rt, currentLink: link, prevSha: '' })).toThrow(
      /state\.json/
    )
    expect(() => runPreflight({ runtimeRoot: rt, currentLink: link, prevSha: SHA_B })).toThrow(
      /不符/
    )

    fs.rmSync(path.join(relA.releaseDir, 'deploy', 'cd', 'pd-cd.mjs'))
    expect(() => runPreflight({ runtimeRoot: rt, currentLink: link, prevSha: SHA_A })).toThrow(
      /pd-cd\.mjs/
    )

    fs.unlinkSync(link)
    fs.symlinkSync(relB.releaseDir, link)
    writeFile(
      path.join(relB.releaseDir, '.jcv-release-manifest.json'),
      `${JSON.stringify({ schemaVersion: 1, targetSha: SHA_A })}\n`
    )
    expect(() => runPreflight({ runtimeRoot: rt, currentLink: link, prevSha: SHA_B })).toThrow(
      /targetSha/
    )
  })

  it('runActivate switches current and kickstarts API then Web via injected spawnSyncImpl', () => {
    const rt = makeTempDir('pd-cd-act-')
    const relA = createReleaseFixture(rt, SHA_A)
    const relB = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(relA.releaseDir, link)

    /** @type {Array<{ bin: string, args: string[], timeout?: number }>} */
    const calls = []
    const res = runActivate({
      target: relB.releaseDir,
      link,
      launchctlBin: '/fake/launchctl',
      launchdDomain: 'gui/501',
      spawnSyncImpl: /** @type {any} */ (
        (bin, args, opts) => {
          calls.push({ bin, args, timeout: opts?.timeout })
          return { status: 0, stdout: '', stderr: '' }
        }
      ),
    })

    expect(res).toMatchObject({
      ok: true,
      phase: 'activate',
      target: relB.releaseDir,
      restarted: ['gui/501/local.jcv.pd-api', 'gui/501/com.portfolio.local-server'],
    })
    expect(fs.realpathSync(link)).toBe(relB.releaseDir)
    expect(calls).toEqual([
      {
        bin: '/fake/launchctl',
        args: ['kickstart', '-k', 'gui/501/local.jcv.pd-api'],
        timeout: DEFAULT_KICKSTART_TIMEOUT_MS,
      },
      {
        bin: '/fake/launchctl',
        args: ['kickstart', '-k', 'gui/501/com.portfolio.local-server'],
        timeout: DEFAULT_KICKSTART_TIMEOUT_MS,
      },
    ])

    // API kickstart fails: must STILL kickstart web, then throw with failure details
    /** @type {string[]} */
    const failCalls = []
    expect(() =>
      runActivate({
        target: relA.releaseDir,
        link,
        launchctlBin: '/fake/launchctl',
        launchdDomain: 'gui/501',
        spawnSyncImpl: /** @type {any} */ (
          (_bin, args) => {
            failCalls.push(args[2])
            if (args[2] === 'gui/501/local.jcv.pd-api') {
              return { status: 3, stdout: '', stderr: 'service not loaded' }
            }
            return { status: 0, stdout: '', stderr: '' }
          }
        ),
      })
    ).toThrow(/已嘗試重啟全部服務.*local\.jcv\.pd-api.*結束碼=3.*service not loaded/)
    expect(failCalls).toEqual(['gui/501/local.jcv.pd-api', 'gui/501/com.portfolio.local-server'])

    // Both API and web fail: aggregated error includes both services
    expect(() =>
      runActivate({
        target: relA.releaseDir,
        link,
        launchctlBin: '/fake/launchctl',
        launchdDomain: 'gui/501',
        spawnSyncImpl: /** @type {any} */ (
          (_bin, args) => {
            if (args[2] === 'gui/501/local.jcv.pd-api') {
              return { error: new Error('spawn ENOENT'), status: null, stdout: '', stderr: '' }
            }
            return { status: 5, stdout: '', stderr: 'web restart failed' }
          }
        ),
      })
    ).toThrow(/local\.jcv\.pd-api.*spawn ENOENT.*com\.portfolio\.local-server.*結束碼=5/u)

    // CLI integration check: API kickstart failure returns non-zero while stub records web kickstart
    const stubBin = path.join(rt, 'stub-launchctl')
    const stubLog = path.join(rt, 'stub-launchctl.log')
    writeFile(
      stubBin,
      `#!/usr/bin/env node
import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(stubLog)}, process.argv.slice(2).join(' ') + '\\n')
if (process.argv.includes('gui/501/local.jcv.pd-api')) {
  process.stderr.write('api kickstart failed\\n')
  process.exit(3)
}
process.exit(0)
`
    )
    fs.chmodSync(stubBin, 0o755)
    const cliRes = spawnSync(
      process.execPath,
      [
        path.resolve('deploy/cd/pd-cd.mjs'),
        'activate',
        '--target',
        relB.releaseDir,
        '--link',
        link,
        '--launchctl-bin',
        stubBin,
        '--launchd-domain',
        'gui/501',
      ],
      { encoding: 'utf8' }
    )
    expect(cliRes.status).not.toBe(0)
    expect(cliRes.stderr).toContain('api kickstart failed')
    expect(fs.readFileSync(stubLog, 'utf8').trim().split('\n')).toEqual([
      'kickstart -k gui/501/local.jcv.pd-api',
      'kickstart -k gui/501/com.portfolio.local-server',
    ])
  })

  it('DEFAULT_KICKSTART_TIMEOUT_MS exceeds ThrottleInterval in launchd templates and pd-migrate.py', () => {
    const launchdDir = path.resolve('config/launchd')
    const templates = fs
      .readdirSync(launchdDir)
      .filter((name) => name.endsWith('.plist.template'))
      .sort()
    expect(templates.length).toBeGreaterThanOrEqual(2)

    /** @type {Array<{ source: string, throttleSec: number }>} */
    const extracted = []
    for (const file of templates) {
      const content = fs.readFileSync(path.join(launchdDir, file), 'utf8')
      const match = content.match(/<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/u)
      expect(match, `${file} must declare ThrottleInterval`).not.toBeNull()
      extracted.push({ source: `config/launchd/${file}`, throttleSec: Number(match?.[1]) })
    }

    const migrateSrc = fs.readFileSync(path.resolve('deploy/cd/pd-migrate.py'), 'utf8')
    const migrateMatches = [...migrateSrc.matchAll(/["']ThrottleInterval["']\]\s*=\s*(\d+)/gu)]
    expect(migrateMatches.length).toBeGreaterThanOrEqual(1)
    for (const match of migrateMatches) {
      extracted.push({ source: 'deploy/cd/pd-migrate.py', throttleSec: Number(match[1]) })
    }

    expect(DEFAULT_KICKSTART_TIMEOUT_MS).toBe(60_000)
    for (const entry of extracted) {
      expect(entry.throttleSec).toBeGreaterThan(0)
      expect(
        DEFAULT_KICKSTART_TIMEOUT_MS,
        `DEFAULT_KICKSTART_TIMEOUT_MS must exceed ${entry.source} ThrottleInterval (${entry.throttleSec}s)`
      ).toBeGreaterThan(entry.throttleSec * 1000)
    }
  })

  it('runActivate reports waited timeout, self-recovery hint, and /healthz check on ETIMEDOUT while still attempting Web', () => {
    const rt = makeTempDir('pd-cd-timeout-')
    const relA = createReleaseFixture(rt, SHA_A)
    const relB = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(relA.releaseDir, link)

    /** @type {string[]} */
    const attempted = []
    expect(() =>
      runActivate({
        target: relB.releaseDir,
        link,
        launchctlBin: '/fake/launchctl',
        launchdDomain: 'gui/501',
        spawnSyncImpl: /** @type {any} */ (
          (_bin, args) => {
            attempted.push(args[2])
            if (args[2] === 'gui/501/local.jcv.pd-api') {
              const err = Object.assign(new Error('spawnSync /fake/launchctl ETIMEDOUT'), {
                code: 'ETIMEDOUT',
              })
              return { error: err, status: null, signal: 'SIGTERM', stdout: '', stderr: '' }
            }
            return { status: 0, stdout: '', stderr: '' }
          }
        ),
      })
    ).toThrow(/等待逾時.*60000ms \/ 60s.*稍後自行.*\/healthz/u)
    expect(attempted).toEqual(['gui/501/local.jcv.pd-api', 'gui/501/com.portfolio.local-server'])

    const slowStub = path.join(rt, 'slow-launchctl')
    const slowLog = path.join(rt, 'slow-launchctl.log')
    const quotedSlowLog = `'${slowLog.replace(/'/g, "'\\''")}'`
    writeFile(
      slowStub,
      `#!/bin/sh
printf '%s\\n' "$*" >> ${quotedSlowLog}
sleep 2
`
    )
    fs.chmodSync(slowStub, 0o755)
    const cliRes = spawnSync(
      process.execPath,
      [
        path.resolve('deploy/cd/pd-cd.mjs'),
        'activate',
        '--target',
        relA.releaseDir,
        '--link',
        link,
        '--launchctl-bin',
        slowStub,
        '--launchd-domain',
        'gui/501',
        '--kickstart-timeout-ms',
        '400',
      ],
      { encoding: 'utf8' }
    )
    expect(cliRes.status).not.toBe(0)
    expect(cliRes.stderr).toContain('400ms')
    expect(cliRes.stderr).toContain('稍後')
    expect(cliRes.stderr).toContain('/healthz')
    expect(fs.readFileSync(slowLog, 'utf8').trim().split('\n')).toEqual([
      'kickstart -k gui/501/local.jcv.pd-api',
      'kickstart -k gui/501/com.portfolio.local-server',
    ])
  })

  it('PD-31 第 5 輪：有 3002 轉接功能的 release，匿名 bootstrap 必須回 401（405＝轉接沒開，不算健康）', async () => {
    const rt = makeTempDir('pd-cd-hc-proxy-')
    const rel = createReleaseFixture(rt, SHA_B)
    // 有轉接功能的版本：server 原始碼帶設定用的環境變數名
    writeFile(
      path.join(rel.releaseDir, 'scripts', 'local-preview-server.mjs'),
      '// web with PD_PREVIEW_HTPASSWD_FILE support\n'
    )
    expect(releaseSupportsWebProxy(rel.releaseDir)).toBe(true)
    const link = path.join(rt, 'current')
    fs.symlinkSync(rel.releaseDir, link)
    const apiUrl = await startLocalServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Build-SHA': SHA_B })
      res.end(JSON.stringify({ ok: true, gitCommit: SHA_B, releasePath: rel.releaseDir }))
    })
    let bootstrapStatus = 405
    const seen = []
    const webUrl = await startLocalServer((req, res) => {
      seen.push(`${req.method} ${req.url} auth=${req.headers.authorization ? 'yes' : 'no'}`)
      if (req.url === '/') return res.writeHead(200).end(rel.indexContent)
      if (req.url === `/${rel.assetName}`) return res.writeHead(200).end(rel.assetContent)
      if (req.url === '/release-manifest.json')
        return res.writeHead(200).end(rel.publicManifestContent)
      if (req.url === '/api/session/bootstrap' && req.method === 'POST')
        return res.writeHead(bootstrapStatus).end()
      res.writeHead(404).end()
    })
    const run = () =>
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 600,
        intervalMs: 50,
      })
    await expect(run()).rejects.toThrow(/bootstrap status=405（應為 401；405＝3002 沒開 \/api 轉接/)
    bootstrapStatus = 200 // 匿名就放行＝沒驗帳密，也不算健康
    await expect(run()).rejects.toThrow(/bootstrap status=200/)
    bootstrapStatus = 401
    const ok = await run()
    expect(ok.ok).toBe(true)
    expect(ok.webProxyChecked).toBe(true)
    // 探測不帶帳密
    expect(seen.filter((l) => l.includes('/api/session/bootstrap'))).toEqual(
      expect.arrayContaining(['POST /api/session/bootstrap auth=no'])
    )
    expect(seen.some((l) => l.endsWith('auth=yes'))).toBe(false)
  })

  it('PD-31 第 5 輪：沒有轉接功能的 release（含回退到 PD-31 以前）不打 bootstrap', async () => {
    const rt = makeTempDir('pd-cd-hc-noproxy-')
    const rel = createReleaseFixture(rt, SHA_B)
    expect(releaseSupportsWebProxy(rel.releaseDir)).toBe(false)
    const link = path.join(rt, 'current')
    fs.symlinkSync(rel.releaseDir, link)
    const apiUrl = await startLocalServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Build-SHA': SHA_B })
      res.end(JSON.stringify({ ok: true, gitCommit: SHA_B, releasePath: rel.releaseDir }))
    })
    const seen = []
    const webUrl = await startLocalServer((req, res) => {
      seen.push(req.url)
      if (req.url === '/') return res.writeHead(200).end(rel.indexContent)
      if (req.url === `/${rel.assetName}`) return res.writeHead(200).end(rel.assetContent)
      if (req.url === '/release-manifest.json')
        return res.writeHead(200).end(rel.publicManifestContent)
      res.writeHead(405).end()
    })
    const ok = await runHealthcheck({
      release: rel.releaseDir,
      sha: SHA_B,
      link,
      apiUrl,
      webUrl,
      timeoutMs: 600,
      intervalMs: 50,
    })
    expect(ok.webProxyChecked).toBe(false)
    expect(seen).not.toContain('/api/session/bootstrap')
  })

  it('runHealthcheck retries transient errors and catches every mismatch', async () => {
    const rt = makeTempDir('pd-cd-hc-')
    const rel = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(rel.releaseDir, link)

    let apiHealthCalls = 0
    let apiMode = 'ok'
    let webMode = 'ok'

    const apiUrl = await startLocalServer((req, res) => {
      if (req.url !== '/healthz') {
        res.writeHead(404).end()
        return
      }
      apiHealthCalls += 1
      if (apiMode === 'flaky-once' && apiHealthCalls === 1) {
        res.writeHead(503).end('booting')
        return
      }
      const commit = apiMode === 'wrong-sha' ? SHA_A : SHA_B
      const relPath = apiMode === 'wrong-path' ? path.join(rt, 'releases', SHA_A) : rel.releaseDir
      const headerSha = apiMode === 'wrong-header' ? SHA_A : SHA_B
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-Build-SHA': headerSha,
      })
      res.end(
        JSON.stringify({
          ok: apiMode !== 'ok-false',
          gitCommit: commit,
          releasePath: relPath,
        })
      )
    })

    const webUrl = await startLocalServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(webMode === 'bad-index' ? '<html>stale</html>' : rel.indexContent)
        return
      }
      if (req.url === `/${rel.assetName}`) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' })
        res.end(webMode === 'bad-asset' ? 'console.log("stale");' : rel.assetContent)
        return
      }
      if (req.url === '/release-manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          webMode === 'bad-manifest'
            ? JSON.stringify({ targetSha: SHA_A })
            : rel.publicManifestContent
        )
        return
      }
      res.writeHead(404).end()
    })

    // Retries transient 503 and succeeds on attempt 2
    apiMode = 'flaky-once'
    const okRes = await runHealthcheck({
      release: rel.releaseDir,
      sha: SHA_B,
      link,
      apiUrl,
      webUrl,
      timeoutMs: 3000,
      intervalMs: 50,
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.attempts).toBe(2)

    apiMode = 'wrong-sha'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/gitCommit/)

    apiMode = 'wrong-path'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/releasePath/)

    apiMode = 'wrong-header'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/X-Build-SHA/)

    apiMode = 'ok'
    webMode = 'bad-index'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/index\.html sha256/)

    webMode = 'bad-asset'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/assets\/index-abc123\.js sha256/)

    webMode = 'bad-manifest'
    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 300,
        intervalMs: 50,
      })
    ).rejects.toThrow(/release-manifest\.json/)
  })

  it('healthcheck fails if current symlink points elsewhere', async () => {
    const rt = makeTempDir('pd-cd-link-mismatch-')
    const relA = createReleaseFixture(rt, SHA_A)
    const relB = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(relA.releaseDir, link)

    const apiUrl = await startLocalServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Build-SHA': SHA_B })
      res.end(JSON.stringify({ ok: true, gitCommit: SHA_B, releasePath: relB.releaseDir }))
    })
    const webUrl = await startLocalServer((req, res) => {
      const body =
        req.url === '/'
          ? relB.indexContent
          : req.url === `/${relB.assetName}`
            ? relB.assetContent
            : relB.publicManifestContent
      res.writeHead(200).end(body)
    })

    await expect(
      runHealthcheck({
        release: relB.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 250,
        intervalMs: 50,
      })
    ).rejects.toThrow(/current realpath/)
    expect(sha256(Buffer.from(relB.indexContent))).toHaveLength(64)
  })

  it('healthcheck fails immediately when dist/release-manifest.json is missing', async () => {
    const rt = makeTempDir('pd-cd-missing-pm-')
    const rel = createReleaseFixture(rt, SHA_B)
    const link = path.join(rt, 'current')
    fs.symlinkSync(rel.releaseDir, link)
    fs.unlinkSync(path.join(rel.releaseDir, 'dist', 'release-manifest.json'))

    const apiUrl = await startLocalServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Build-SHA': SHA_B })
      res.end(JSON.stringify({ ok: true, gitCommit: SHA_B, releasePath: rel.releaseDir }))
    })
    const webUrl = await startLocalServer((req, res) => {
      const body = req.url === '/' ? rel.indexContent : rel.assetContent
      res.writeHead(200).end(body)
    })

    await expect(
      runHealthcheck({
        release: rel.releaseDir,
        sha: SHA_B,
        link,
        apiUrl,
        webUrl,
        timeoutMs: 250,
        intervalMs: 50,
      })
    ).rejects.toThrow(/缺少 dist\/release-manifest\.json/u)
  })
})
