#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  assertVmHostMatchesBaseUrl,
  extractApiLocationBlock,
  findIndexAsset,
  normalizeAssetPath,
  releaseIdentityMatches,
} from './verify-vm-fullstack-helpers.mjs'

const REPO_ROOT = path.resolve(process.cwd())
const HOME_DIR = process.env.HOME || ''
const SSH_KEY = process.env.GCE_SSH_KEY || path.join(HOME_DIR, '.ssh', 'google_compute_engine')
const VM_HOST = process.env.VM_HOST || 'chenkuichen@34.80.207.76'
const VM_BASE_URL = (process.env.VM_BASE_URL || 'http://34.80.207.76').replace(/\/+$/, '')
// 2026-08-25：這裡原本只有一個 `VM_API_REPO_DIR`，同時被拿去做兩件在 v2 之後**已經不同**的事：
//   - `git -C <dir> rev-parse HEAD`（要的是 **source clone**）
//   - `pm2.cwd === <dir>`、`health.cwd === <dir>`（要的是 **runtime release 目錄**）
// b3b Phase B（2026-07-21 live cutover）把 nginx root 換成 `/var/www/app/current/dist`、
// PM2 三個 app 的 cwd 換成 `/current`（見 docs/decisions/2026-07-20-b3b-deploy-state-machine.md），
// 從那之後 source 與 runtime 是兩個路徑，一個變數服務不了兩邊。
// 舊預設 `/home/chenkuichen/app/portfolio-dashboard[/dist]` 是 **pre-v2 topology**，
// 拿它去比對現行 VM 只會得到假紅或驗錯地方。
const VM_SOURCE_REPO_DIR =
  process.env.VM_SOURCE_REPO_DIR ||
  process.env.VM_API_REPO_DIR || // 舊名，保留相容
  '/home/chenkuichen/app/portfolio-dashboard'
const VM_RUNTIME_DIR = process.env.VM_RUNTIME_DIR || '/var/www/app/current'
const VM_ROOT_DIR = process.env.VM_ROOT_DIR || `${VM_RUNTIME_DIR}/dist`
const EXPECTED_GIT_SHA = process.env.EXPECTED_GIT_SHA || localGitSha()
const ALLOW_API_LIMIT_REQ = process.env.ALLOW_API_LIMIT_REQ === '1'
const ALLOW_VM_HOST_URL_MISMATCH = process.env.ALLOW_VM_HOST_URL_MISMATCH === '1'
const REQUIRE_LOCAL_DIST = process.env.REQUIRE_LOCAL_DIST !== '0'
const VM_PROFILE = resolveVmProfile(process.env.VM_PROFILE, VM_HOST)
// 2026-08-25：這兩組數字曾漂掉——`api/__diag/storage.js` 的 STORAGE_POLICY_PREFIXES
// 加到 24 個 store，而這裡還寫 1+21=22，於是健康的 VM 也會被判成 storage policy 不符。
// 寫死總數是必然會漂的形狀：加一個 store 就要記得回來改這裡，而沒有任何東西會提醒你。
//
// 現在只寫死**政策本身**（哪幾個走 GCS），總數改成從 diagnostic 實際回報的 policy 數推導，
// 由下方 `storage primary summary` 檢查斷言 `gcs + vercel === policies.length`。
// 這樣「新增 store」不會誤報，而「某個 store 偷偷換 primary」仍然抓得到。
const DEFAULT_GCS_PRIMARY_COUNT = VM_PROFILE === 'bigstock' ? 0 : 1
const EXPECT_GCS_PRIMARY_COUNT = readIntegerEnv(
  'EXPECT_GCS_PRIMARY_COUNT',
  DEFAULT_GCS_PRIMARY_COUNT
)
// `EXPECT_VERCEL_PRIMARY_COUNT` 仍可由 env 明確覆寫（保留舊用法），但預設不再寫死：
// null = 「用 diagnostic 實際回報的 policy 總數減掉 GCS 數推導」。
const EXPECT_VERCEL_PRIMARY_COUNT = readIntegerEnv('EXPECT_VERCEL_PRIMARY_COUNT', null)

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`
}

function resolveVmProfile(rawProfile, vmHost) {
  const profile = String(rawProfile || '').trim()
  if (profile) {
    if (profile !== 'jcv-dev' && profile !== 'bigstock') {
      throw new Error('VM_PROFILE must be either jcv-dev or bigstock')
    }
    return profile
  }
  return String(vmHost || '').includes('35.236.155.62') ? 'bigstock' : 'jcv-dev'
}

function readIntegerEnv(key, fallback) {
  const raw = String(process.env[key] || '').trim()
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${key} must be a non-negative integer`)
  }
  return parsed
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd || REPO_ROOT,
    encoding: options.encoding || 'utf8',
    maxBuffer: options.maxBuffer || 1024 * 1024 * 20,
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
  })
}

function localGitSha() {
  return run('git', ['rev-parse', 'HEAD']).trim()
}

function ssh(command) {
  const args = [
    '-i',
    SSH_KEY,
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'StrictHostKeyChecking=no',
    VM_HOST,
    command,
  ]
  return run('ssh', args, { maxBuffer: 1024 * 1024 * 50 })
}

async function fetchText(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', headers: options.headers || undefined })
  const text = await response.text()
  return { response, text }
}

async function fetchJson(url, options = {}) {
  const { response, text } = await fetchText(url, options)
  if (!response.ok)
    throw new Error(`${url} returned HTTP ${response.status}: ${text.slice(0, 160)}`)
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`${url} did not return JSON: ${text.slice(0, 160)}`)
  }
  return { response, json }
}

function parseRawHttpResponse(raw, label) {
  const normalized = String(raw || '').replace(/\r\n/g, '\n')
  const splitAt = normalized.indexOf('\n\n')
  if (splitAt < 0) throw new Error(`${label} did not include HTTP headers`)
  const headerText = normalized.slice(0, splitAt)
  const bodyText = normalized.slice(splitAt + 2)
  const headerLines = headerText.split('\n').filter(Boolean)
  const statusLine = headerLines.shift() || ''
  const status = Number(statusLine.match(/\s(\d{3})\s/u)?.[1] || 0)
  const headers = new Map()
  for (const line of headerLines) {
    const index = line.indexOf(':')
    if (index < 0) continue
    headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim())
  }
  let json = null
  try {
    json = JSON.parse(bodyText)
  } catch {
    throw new Error(`${label} did not return JSON: ${bodyText.slice(0, 160)}`)
  }
  return {
    status,
    headers: {
      get(key) {
        return headers.get(String(key || '').toLowerCase()) || null
      },
    },
    json,
  }
}

function readRemoteApiHealthz() {
  return parseRawHttpResponse(
    ssh('curl -fsS -D - http://127.0.0.1:3000/healthz'),
    'remote API loopback healthz'
  )
}

function parsePm2ProcessList(raw) {
  const list = JSON.parse(raw || '[]')
  const app = Array.isArray(list) ? list.find((item) => item?.name === 'jcv-api') : null
  if (!app) return null
  return {
    name: app.name,
    status: app.pm2_env?.status || null,
    cwd: app.pm2_env?.pm_cwd || null,
    script: app.pm2_env?.pm_exec_path || null,
  }
}

function readRemotePm2Jlist() {
  return ssh(
    [
      'PM2=$(command -v pm2 || true)',
      '[ -n "$PM2" ] || PM2="$HOME/.npm-global/bin/pm2"',
      '[ -x "$PM2" ] || PM2="$HOME/.npm-global/lib/node_modules/pm2/bin/pm2"',
      '[ -x "$PM2" ] || { echo "pm2 not found" >&2; exit 127; }',
      '"$PM2" jlist',
    ].join('; ')
  )
}

function readRemoteStorageDiagToken() {
  const localToken = String(
    process.env.STORAGE_DIAG_TOKEN || process.env.VM_STORAGE_DIAG_TOKEN || ''
  ).trim()
  if (localToken) return localToken

  const script = `
const fs = require('node:fs')
const path = require('node:path')
const envFile = path.join(process.argv[1], '.env.local')
const keys = new Set(['STORAGE_DIAG_TOKEN', 'DIAG_TOKEN'])
let token = ''
if (fs.existsSync(envFile)) {
  for (const rawLine of fs.readFileSync(envFile, 'utf8').split('\\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)
    if (!match || !keys.has(match[1])) continue
    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) value = value.slice(1, -1)
    token = value
    break
  }
}
process.stdout.write(token)
`
  const token = ssh(`node -e ${shQuote(script)} ${shQuote(VM_SOURCE_REPO_DIR)}`).trim()
  if (!token) {
    throw new Error(
      'STORAGE_DIAG_TOKEN missing locally and in remote .env.local; cannot verify /api/__diag/storage'
    )
  }
  return token
}

function readLocalIndexAsset() {
  const htmlPath = path.join(REPO_ROOT, 'dist', 'index.html')
  if (!existsSync(htmlPath)) return null
  const assetPath = findIndexAsset(readFileSync(htmlPath, 'utf8'))
  if (!assetPath) return null
  const filePath = path.join(REPO_ROOT, 'dist', assetPath.replace(/^\//u, ''))
  if (!existsSync(filePath)) return null
  return {
    path: assetPath,
    sha256: sha256(readFileSync(filePath)),
  }
}

function readRemoteRootIndexAsset() {
  const script = `
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const root = process.argv[1]
const htmlPath = path.join(root, 'index.html')
const html = fs.readFileSync(htmlPath, 'utf8')
const match = html.match(/(?:src|href)=["']([^"']*\\/assets\\/index-[^"']+\\.js)["']/)
if (!match) throw new Error('remote root index.html missing index asset')
const assetPath = match[1].replace(/^\\/+/, '')
const filePath = path.join(root, assetPath)
const buffer = fs.readFileSync(filePath)
console.log(JSON.stringify({
  path: '/' + assetPath,
  sha256: crypto.createHash('sha256').update(buffer).digest('hex')
}))
`
  return JSON.parse(ssh(`node -e ${shQuote(script)} ${shQuote(VM_ROOT_DIR)}`))
}

async function readServedIndexAsset() {
  const { text } = await fetchText(`${VM_BASE_URL}/`)
  const assetPath = findIndexAsset(text)
  if (!assetPath) throw new Error('served root HTML did not reference an index asset')
  const { response, text: assetText } = await fetchText(`${VM_BASE_URL}${assetPath}`)
  if (!response.ok) throw new Error(`served index asset returned HTTP ${response.status}`)
  return {
    path: assetPath,
    sha256: sha256(Buffer.from(assetText)),
  }
}

function readRemoteNginxApiPosture() {
  const config = ssh('sudo -n nginx -T 2>/dev/null || nginx -T 2>/dev/null || true')
  const block = extractApiLocationBlock(config)
  return {
    found: Boolean(block),
    hasLimitReq: /\blimit_req\b/u.test(block),
  }
}

function addCheck(checks, ok, label, details = {}) {
  checks.push({ ok: Boolean(ok), label, details })
}

function printCheck(check) {
  const icon = check.ok ? 'PASS' : 'FAIL'
  const detail = Object.keys(check.details || {}).length ? ` ${JSON.stringify(check.details)}` : ''
  console.log(`[verify-vm-fullstack] ${icon} ${check.label}${detail}`)
}

async function main() {
  assertVmHostMatchesBaseUrl({
    vmHost: VM_HOST,
    vmBaseUrl: VM_BASE_URL,
    allowMismatch: ALLOW_VM_HOST_URL_MISMATCH,
  })
  const checks = []
  const remoteGitSha = ssh(`git -C ${shQuote(VM_SOURCE_REPO_DIR)} rev-parse HEAD`).trim()
  const runtimeArtifact = JSON.parse(ssh(`node -e ${shQuote("const fs=require('node:fs'); const p=fs.realpathSync(process.argv[1]); const m=JSON.parse(fs.readFileSync(p+'/.jcv-release-manifest.json','utf8')); console.log(JSON.stringify({realPath:p,targetSha:m.targetSha}))")} ${shQuote(VM_RUNTIME_DIR)}`))
  const remoteStatusLines = ssh(
    `git -C ${shQuote(VM_SOURCE_REPO_DIR)} status --short --untracked-files=normal`
  )
    .trim()
    .split('\n')
    .filter(Boolean)
  if (remoteStatusLines.length) {
    console.warn(
      `[verify-vm-fullstack] WARN remote API worktree dirty (${remoteStatusLines.length} entries)`
    )
    for (const line of remoteStatusLines.slice(0, 10)) {
      console.warn(`[verify-vm-fullstack] WARN remote dirty: ${line}`)
    }
  }
  const pm2 = parsePm2ProcessList(readRemotePm2Jlist())
  const { status: healthStatus, headers: healthHeaders, json: health } = readRemoteApiHealthz()
  const storageDiagToken = readRemoteStorageDiagToken()
  const { json: storageDiag } = await fetchJson(`${VM_BASE_URL}/api/__diag/storage`, {
    headers: { 'x-storage-diag-token': storageDiagToken },
  })
  const servedAsset = await readServedIndexAsset()
  const remoteRootAsset = readRemoteRootIndexAsset()
  const localAsset = readLocalIndexAsset()
  const nginx = readRemoteNginxApiPosture()

  addCheck(checks, runtimeArtifact.targetSha === EXPECTED_GIT_SHA, 'active release manifest SHA matches expected', {
    expected: EXPECTED_GIT_SHA,
    remote: runtimeArtifact.targetSha,
    sourceCloneSha: remoteGitSha,
  })
  addCheck(checks, pm2?.status === 'online', 'pm2 jcv-api is online', pm2 || {})
  addCheck(checks, pm2?.cwd === VM_RUNTIME_DIR, 'pm2 jcv-api cwd is the v2 runtime release dir', {
    expected: VM_RUNTIME_DIR,
    actual: pm2?.cwd || null,
  })
  addCheck(
    checks,
    pm2?.script === `${VM_RUNTIME_DIR}/scripts/vercel-api-server.mjs`,
    'pm2 jcv-api script is canonical',
    {
      expected: `${VM_RUNTIME_DIR}/scripts/vercel-api-server.mjs`,
      actual: pm2?.script || null,
    }
  )
  addCheck(
    checks,
    health.ok === true && Number(health.routeCount) > 0,
    'healthz is current API server',
    {
      status: healthStatus,
      routeCount: health.routeCount,
    }
  )
  addCheck(checks, releaseIdentityMatches({ expectedSha: EXPECTED_GIT_SHA,
    targetSha: runtimeArtifact.targetSha, healthSha: health.gitCommit,
    headerSha: healthHeaders.get('x-build-sha'), realPath: runtimeArtifact.realPath,
    cwd: health.cwd, releasePath: health.releasePath }), 'healthz identity matches the active physical release', {
    expected: runtimeArtifact.realPath,
    actual: health.cwd || null,
  })
  addCheck(
    checks,
    health.gitCommit && health.gitCommit !== 'unknown' && health.gitCommit === runtimeArtifact.targetSha,
    'healthz git commit is known and matches active release',
    {
      health: health.gitCommit || null,
      remote: runtimeArtifact.targetSha,
    }
  )
  addCheck(
    checks,
    healthHeaders.get('x-build-sha') &&
      healthHeaders.get('x-build-sha') !== 'unknown' &&
      healthHeaders.get('x-build-sha') === runtimeArtifact.targetSha,
    'API X-Build-SHA matches active release',
    {
      header: healthHeaders.get('x-build-sha'),
      remote: runtimeArtifact.targetSha,
    }
  )
  addCheck(
    checks,
    storageDiag.ok === true && Array.isArray(storageDiag.policies),
    'storage diagnostic endpoint is live',
    {
      primarySummary: storageDiag.primarySummary || null,
    }
  )
  // 總數從 diagnostic 實際回報的 policy 數推導，不寫死——否則每新增一個 store 就會誤報。
  const policyCount = Array.isArray(storageDiag.policies) ? storageDiag.policies.length : null
  const expectVercel =
    EXPECT_VERCEL_PRIMARY_COUNT === null && policyCount !== null
      ? policyCount - EXPECT_GCS_PRIMARY_COUNT
      : EXPECT_VERCEL_PRIMARY_COUNT
  const gcsActual = Number(storageDiag.primarySummary?.gcs)
  const vercelActual = Number(storageDiag.primarySummary?.vercel)
  addCheck(
    checks,
    policyCount !== null &&
      gcsActual === EXPECT_GCS_PRIMARY_COUNT &&
      vercelActual === expectVercel &&
      gcsActual + vercelActual === policyCount,
    'storage primary summary matches expected VM policy',
    {
      expected: { gcs: EXPECT_GCS_PRIMARY_COUNT, vercel: expectVercel, totalFromPolicies: policyCount },
      actual: storageDiag.primarySummary || null,
      note:
        'vercel 數由 diagnostic 的 policies 長度推導（policies − gcs）；' +
        '要寫死請設 EXPECT_VERCEL_PRIMARY_COUNT。gcs+vercel 必須等於 policies 長度，' +
        '所以「新增 store」不會誤報，「某個 store 偷偷換 primary」仍會紅。',
    }
  )
  addCheck(checks, nginx.found, 'nginx /api/ block found')
  addCheck(
    checks,
    ALLOW_API_LIMIT_REQ || !nginx.hasLimitReq,
    'nginx /api/ has no per-client limit_req',
    {
      allowApiLimitReq: ALLOW_API_LIMIT_REQ,
      hasLimitReq: nginx.hasLimitReq,
    }
  )
  addCheck(
    checks,
    Boolean(servedAsset.sha256),
    'served frontend index asset is reachable',
    servedAsset
  )
  addCheck(
    checks,
    remoteRootAsset.sha256 === servedAsset.sha256,
    'remote static root index asset matches served asset',
    {
      remoteRoot: remoteRootAsset,
      served: servedAsset,
    }
  )
  addCheck(
    checks,
    Boolean(localAsset) || !REQUIRE_LOCAL_DIST,
    'local dist index asset is available for served-asset comparison',
    {
      requireLocalDist: REQUIRE_LOCAL_DIST,
      localAsset: localAsset || null,
    }
  )
  addCheck(
    checks,
    !localAsset || localAsset.sha256 === servedAsset.sha256,
    'served frontend index asset matches local dist',
    {
      local: localAsset || null,
      served: servedAsset,
    }
  )

  console.log(`[verify-vm-fullstack] target=${VM_HOST} base=${VM_BASE_URL} profile=${VM_PROFILE}`)
  console.log(
    `[verify-vm-fullstack] source=${VM_SOURCE_REPO_DIR} runtime=${VM_RUNTIME_DIR} root=${VM_ROOT_DIR}`
  )
  for (const check of checks) printCheck(check)

  const failed = checks.filter((check) => !check.ok)
  if (failed.length > 0) {
    console.error(`[verify-vm-fullstack] FAIL ${failed.length}/${checks.length} checks failed`)
    process.exit(1)
  }

  console.log(`[verify-vm-fullstack] PASS ${EXPECTED_GIT_SHA}`)
}

main().catch((error) => {
  console.error(`[verify-vm-fullstack] FAIL ${error.message}`)
  process.exit(1)
})
