#!/usr/bin/env node
// @ts-check
/**
 * PD 拉取式 CD 部署控制腳本（CD-5b）。
 *
 * 僅使用 Node 內建模組（無 node_modules 相依），供 cd-puller 在 preflight（npm ci 前）、
 * activate、healthcheck 與 rollback 階段呼叫，也支援離線測試注入替身。
 *
 * 用法：
 *   node deploy/cd/pd-cd.mjs preflight --runtime-root <dir> --current-link <path> --prev-sha <40-hex>
 *   node deploy/cd/pd-cd.mjs activate --target <releaseDir> --link <currentLink>
 *   node deploy/cd/pd-cd.mjs healthcheck --release <releaseDir> --sha <40-hex> --link <currentLink>
 */

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const DEFAULT_API_LABEL = 'local.jcv.pd-api'
export const DEFAULT_WEB_LABEL = 'com.portfolio.local-server'
export const DEFAULT_API_URL = 'http://127.0.0.1:3000'
export const DEFAULT_WEB_URL = 'http://127.0.0.1:3002'
export const DEFAULT_LAUNCHCTL_BIN = '/bin/launchctl'
// launchctl kickstart -k 逾時（毫秒）：必須大於 plist 的 ThrottleInterval（30 秒），
// 否則前次啟動未滿 30 秒時（例如 drill-switch 後很快 rollback-to，或新版早退觸發自動還原），
// launchd 會節流等待至滿 30 秒才返回，逾時過短會誤判 activate 失敗。
export const DEFAULT_KICKSTART_TIMEOUT_MS = 60_000
export const DEFAULT_HEALTHCHECK_TIMEOUT_MS = 40_000
export const DEFAULT_HEALTHCHECK_INTERVAL_MS = 500
export const FULL_SHA_RE = /^[0-9a-f]{40}$/u

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function compareCodepoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function canonicalizePath(targetPath) {
  const resolved = path.resolve(String(targetPath || ''))
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function readLinkCanonical(linkPath) {
  try {
    return fs.lstatSync(linkPath).isSymbolicLink() ? fs.realpathSync(linkPath) : null
  } catch {
    return null
  }
}

function parsePositiveInt(raw, flagName, { allowZero = false } = {}) {
  const num = Number(raw)
  if (!Number.isInteger(num) || (allowZero ? num < 0 : num <= 0)) {
    throw new Error(`${flagName} 必須為${allowZero ? '非負' : '正'}整數，收到：${raw}`)
  }
  return num
}

/**
 * 解析 pd-cd.mjs CLI 參數。
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  if (!Array.isArray(argv) || argv.length === 0) {
    return { command: 'help', help: true }
  }
  const [first, ...rest] = argv
  if (first === '--help' || first === '-h') {
    return { command: 'help', help: true }
  }

  if (first === 'preflight') {
    /** @type {{ command: 'preflight', runtimeRoot: string | null, currentLink: string | null, prevSha: string | null, help: boolean }} */
    const opts = {
      command: 'preflight',
      runtimeRoot: null,
      currentLink: null,
      prevSha: null,
      help: false,
    }
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i]
      if (flag === '--help' || flag === '-h') {
        opts.help = true
        continue
      }
      const next = rest[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${flag} 缺少參數值`)
      }
      i += 1
      if (flag === '--runtime-root') opts.runtimeRoot = next
      else if (flag === '--current-link') opts.currentLink = next
      else if (flag === '--prev-sha') opts.prevSha = next
      else throw new Error(`preflight 未知參數：${flag}`)
    }
    return opts
  }

  if (first === 'activate') {
    /** @type {{
     *   command: 'activate',
     *   target: string | null,
     *   link: string | null,
     *   launchctlBin: string | null,
     *   launchdDomain: string | null,
     *   apiLabel: string | null,
     *   webLabel: string | null,
     *   kickstartTimeoutMs: number | null,
     *   help: boolean,
     * }} */
    const opts = {
      command: 'activate',
      target: null,
      link: null,
      launchctlBin: null,
      launchdDomain: null,
      apiLabel: null,
      webLabel: null,
      kickstartTimeoutMs: null,
      help: false,
    }
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i]
      if (flag === '--help' || flag === '-h') {
        opts.help = true
        continue
      }
      const next = rest[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${flag} 缺少參數值`)
      }
      i += 1
      if (flag === '--target') opts.target = next
      else if (flag === '--link') opts.link = next
      else if (flag === '--launchctl-bin') opts.launchctlBin = next
      else if (flag === '--launchd-domain') opts.launchdDomain = next
      else if (flag === '--api-label') opts.apiLabel = next
      else if (flag === '--web-label') opts.webLabel = next
      else if (flag === '--kickstart-timeout-ms') {
        opts.kickstartTimeoutMs = parsePositiveInt(next, '--kickstart-timeout-ms')
      } else throw new Error(`activate 未知參數：${flag}`)
    }
    return opts
  }

  if (first === 'healthcheck') {
    /** @type {{
     *   command: 'healthcheck',
     *   release: string | null,
     *   sha: string | null,
     *   link: string | null,
     *   apiUrl: string | null,
     *   webUrl: string | null,
     *   timeoutMs: number | null,
     *   intervalMs: number | null,
     *   asset: string | null,
     *   help: boolean,
     * }} */
    const opts = {
      command: 'healthcheck',
      release: null,
      sha: null,
      link: null,
      apiUrl: null,
      webUrl: null,
      timeoutMs: null,
      intervalMs: null,
      asset: null,
      help: false,
    }
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i]
      if (flag === '--help' || flag === '-h') {
        opts.help = true
        continue
      }
      const next = rest[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${flag} 缺少參數值`)
      }
      i += 1
      if (flag === '--release') opts.release = next
      else if (flag === '--sha') opts.sha = next
      else if (flag === '--link') opts.link = next
      else if (flag === '--api-url') opts.apiUrl = next
      else if (flag === '--web-url') opts.webUrl = next
      else if (flag === '--timeout-ms') opts.timeoutMs = parsePositiveInt(next, '--timeout-ms')
      else if (flag === '--interval-ms') {
        opts.intervalMs = parsePositiveInt(next, '--interval-ms', { allowZero: true })
      } else if (flag === '--asset') opts.asset = next
      else throw new Error(`healthcheck 未知參數：${flag}`)
    }
    return opts
  }

  throw new Error(`未知子命令：${first}`)
}

/**
 * 原子切換 current symlink（同一父目錄建立暫存 symlink 後 rename）。
 * 拒絕覆寫非 symlink 的既有目錄或檔案。
 * @param {string} targetPath
 * @param {string} linkPath
 * @returns {string}
 */
export function atomicSwitchSymlink(targetPath, linkPath) {
  if (!targetPath || !String(targetPath).trim()) {
    throw new Error('targetPath 必填')
  }
  if (!linkPath || !String(linkPath).trim()) {
    throw new Error('linkPath 必填')
  }
  const resolvedTarget = path.resolve(targetPath)
  let targetStat
  try {
    targetStat = fs.lstatSync(resolvedTarget)
  } catch {
    throw new Error(`目標 release 目錄不存在：${resolvedTarget}`)
  }
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    throw new Error(`目標 release 必須為真實目錄（不可為 symlink）：${resolvedTarget}`)
  }
  const realTarget = fs.realpathSync(resolvedTarget)

  const resolvedLink = path.resolve(linkPath)
  let existingLinkStat = null
  try {
    existingLinkStat = fs.lstatSync(resolvedLink)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code !== 'ENOENT') {
      throw error
    }
  }
  if (existingLinkStat !== null && !existingLinkStat.isSymbolicLink()) {
    throw new Error(`拒絕覆寫非 symlink 的既有路徑：${resolvedLink}`)
  }

  const parentDir = path.dirname(resolvedLink)
  fs.mkdirSync(parentDir, { recursive: true })
  const tmpLink = path.join(
    parentDir,
    `.${path.basename(resolvedLink)}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  )
  try {
    fs.symlinkSync(realTarget, tmpLink)
    fs.renameSync(tmpLink, resolvedLink)
  } catch (error) {
    try {
      fs.unlinkSync(tmpLink)
    } catch {
      // ignore cleanup error
    }
    throw error
  }

  const afterStat = fs.lstatSync(resolvedLink)
  if (!afterStat.isSymbolicLink() || fs.realpathSync(resolvedLink) !== realTarget) {
    throw new Error(`原子切換 symlink 後驗證失敗：${resolvedLink} -> ${realTarget}`)
  }
  return realTarget
}

function assertRegularFileInRelease(realDist, rawRelPath) {
  const noQuery = String(rawRelPath || '')
    .split(/[?#]/u)[0]
    .trim()
  if (!noQuery || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(noQuery)) {
    return null
  }
  const rel = noQuery.replace(/^\.\//u, '').replace(/^\/+/u, '')
  if (!rel || rel.includes('\0') || rel.includes('\\')) return null
  const segments = rel.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    return null
  }
  const full = path.resolve(realDist, rel)
  if (!isInside(realDist, full) || full === realDist) return null
  let lst
  try {
    lst = fs.lstatSync(full)
  } catch {
    return null
  }
  if (lst.isSymbolicLink() || !lst.isFile()) return null
  if (fs.realpathSync(full) !== full) return null
  return segments.join('/')
}

/**
 * 從 dist/index.html 或 dist/assets/ 挑選一個主要靜態資源做雜湊驗證。
 * @param {string} distDir
 * @param {string} indexHtmlText
 * @param {string | null} [explicitAsset]
 * @returns {string}
 */
export function selectPrimaryAsset(distDir, indexHtmlText, explicitAsset = null) {
  const realDist = fs.realpathSync(path.resolve(distDir))
  if (
    explicitAsset !== null &&
    explicitAsset !== undefined &&
    String(explicitAsset).trim() !== ''
  ) {
    const validated = assertRegularFileInRelease(realDist, explicitAsset)
    if (!validated) {
      throw new Error(`指定的 --asset 不存在或不合法：${explicitAsset}`)
    }
    return validated
  }

  /** @type {string[]} */
  const scriptSrcs = []
  /** @type {string[]} */
  const linkHrefs = []
  for (const match of String(indexHtmlText || '').matchAll(
    /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/giu
  )) {
    scriptSrcs.push(match[1])
  }
  for (const match of String(indexHtmlText || '').matchAll(
    /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/giu
  )) {
    linkHrefs.push(match[1])
  }

  const prioritized = [
    ...scriptSrcs.filter((s) => /(?:^|\/)assets\/.+\.(?:m?js)$/iu.test(s.split(/[?#]/u)[0])),
    ...linkHrefs.filter((s) => /(?:^|\/)assets\/.+\.(?:css|m?js)$/iu.test(s.split(/[?#]/u)[0])),
    ...scriptSrcs,
    ...linkHrefs.filter((s) => /\.(?:css|m?js)$/iu.test(s.split(/[?#]/u)[0])),
  ]

  for (const candidate of prioritized) {
    const validated = assertRegularFileInRelease(realDist, candidate)
    if (validated) return validated
  }

  const assetsDir = path.join(realDist, 'assets')
  let assetsStat = null
  try {
    assetsStat = fs.lstatSync(assetsDir)
  } catch {
    assetsStat = null
  }
  if (assetsStat && !assetsStat.isSymbolicLink() && assetsStat.isDirectory()) {
    /** @type {string[]} */
    const found = []
    const walkAssets = (dir) => {
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => compareCodepoints(a.name, b.name))
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        const full = path.join(dir, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          walkAssets(full)
          continue
        }
        if (entry.isFile() && /\.(?:m?js|css)$/iu.test(entry.name)) {
          found.push(path.relative(realDist, full).split(path.sep).join('/'))
        }
      }
    }
    walkAssets(assetsDir)
    if (found.length > 0) {
      return found.sort(compareCodepoints)[0]
    }
  }

  throw new Error(`dist 內找不到可用的主要靜態 asset：${realDist}`)
}

/**
 * Preflight：驗證正式機 current symlink 現況等於上次 CD 完成的 prevSha release，
 * 且該 release 內含可執行的 pd-cd.mjs（供失敗時 rollback 使用）。
 * @param {{
 *   runtimeRoot: string | null,
 *   currentLink: string | null,
 *   prevSha: string | null,
 * }} options
 */
export function runPreflight({ runtimeRoot, currentLink, prevSha }) {
  if (!runtimeRoot || !String(runtimeRoot).trim()) {
    throw new Error('preflight 需要 --runtime-root <dir>')
  }
  if (!currentLink || !String(currentLink).trim()) {
    throw new Error('preflight 需要 --current-link <path>')
  }
  const normalizedPrevSha = String(prevSha || '').trim()
  if (!FULL_SHA_RE.test(normalizedPrevSha)) {
    throw new Error(
      `preflight 失敗：無效的 --prev-sha "${normalizedPrevSha}"（須為 40 字元小寫 hex；首次啟用前請先在 state.json 同時寫入 repos[...].last_completed_sha 與 components["pd-web"].current_sha）`
    )
  }

  const resolvedRoot = path.resolve(runtimeRoot)
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`preflight 失敗：runtime_root 不存在或不是目錄：${resolvedRoot}`)
  }
  const realRuntimeRoot = fs.realpathSync(resolvedRoot)

  const resolvedCurrent = path.resolve(currentLink)
  let currentStat
  try {
    currentStat = fs.lstatSync(resolvedCurrent)
  } catch {
    throw new Error(`preflight 失敗：current symlink 不存在：${resolvedCurrent}`)
  }
  if (!currentStat.isSymbolicLink()) {
    throw new Error(`preflight 失敗：current 不是 symlink：${resolvedCurrent}`)
  }

  const expectedReleaseDir = path.join(realRuntimeRoot, 'releases', normalizedPrevSha)
  let expectedStat
  try {
    expectedStat = fs.lstatSync(expectedReleaseDir)
  } catch {
    throw new Error(`preflight 失敗：預期前一版 release 目錄不存在：${expectedReleaseDir}`)
  }
  if (expectedStat.isSymbolicLink() || !expectedStat.isDirectory()) {
    throw new Error(`preflight 失敗：預期前一版 release 必須為真實目錄：${expectedReleaseDir}`)
  }
  const realExpected = fs.realpathSync(expectedReleaseDir)
  const realCurrent = fs.realpathSync(resolvedCurrent)
  if (realCurrent !== realExpected) {
    throw new Error(
      `preflight 失敗：正式根現況 (${realCurrent}) 與上次完成 SHA 的 release (${realExpected}) 不符，拒絕覆蓋現場`
    )
  }

  const manifestPath = path.join(realCurrent, '.jcv-release-manifest.json')
  let manifestStat
  try {
    manifestStat = fs.lstatSync(manifestPath)
  } catch {
    throw new Error(`preflight 失敗：現行 release 缺少 .jcv-release-manifest.json：${realCurrent}`)
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new Error(`preflight 失敗：.jcv-release-manifest.json 不是一般檔案：${manifestPath}`)
  }
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(
      `preflight 失敗：無法解析 .jcv-release-manifest.json：${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (manifest?.targetSha !== normalizedPrevSha) {
    throw new Error(
      `preflight 失敗：manifest targetSha (${manifest?.targetSha || 'missing'}) 與 --prev-sha (${normalizedPrevSha}) 不符`
    )
  }

  const rollbackScript = path.join(realCurrent, 'deploy', 'cd', 'pd-cd.mjs')
  let scriptStat
  try {
    scriptStat = fs.lstatSync(rollbackScript)
  } catch {
    throw new Error(
      `preflight 失敗：現行 release 缺少 deploy/cd/pd-cd.mjs（無法安全 rollback）：${realCurrent}`
    )
  }
  if (scriptStat.isSymbolicLink() || !scriptStat.isFile()) {
    throw new Error(`preflight 失敗：deploy/cd/pd-cd.mjs 不是一般檔案：${rollbackScript}`)
  }

  return {
    ok: true,
    phase: 'preflight',
    runtimeRoot: realRuntimeRoot,
    currentLink: resolvedCurrent,
    prevSha: normalizedPrevSha,
    currentRelease: realCurrent,
  }
}

/**
 * Activate / Rollback：驗證目標 release 必要檔案、原子切換 current symlink，
 * 再依先後端（API → 靜態預覽 3002）順序執行 launchctl kickstart -k。
 * @param {{
 *   target: string | null,
 *   link: string | null,
 *   launchctlBin?: string | null,
 *   launchdDomain?: string | null,
 *   apiLabel?: string | null,
 *   webLabel?: string | null,
 *   kickstartTimeoutMs?: number | null,
 *   spawnSyncImpl?: typeof spawnSync,
 * }} options
 */
export function runActivate({
  target,
  link,
  launchctlBin = null,
  launchdDomain = null,
  apiLabel = null,
  webLabel = null,
  kickstartTimeoutMs = null,
  spawnSyncImpl = spawnSync,
}) {
  if (!target || !String(target).trim()) {
    throw new Error('activate 需要 --target <releaseDir>')
  }
  if (!link || !String(link).trim()) {
    throw new Error('activate 需要 --link <currentLink>')
  }

  const effectiveLaunchctl =
    launchctlBin || process.env.PD_CD_LAUNCHCTL_BIN || DEFAULT_LAUNCHCTL_BIN
  const defaultDomain = typeof process.getuid === 'function' ? `gui/${process.getuid()}` : ''
  const effectiveDomain = launchdDomain || process.env.PD_CD_LAUNCHD_DOMAIN || defaultDomain
  if (!effectiveDomain) {
    throw new Error('activate 無法取得 launchd domain（需 --launchd-domain 或 process.getuid）')
  }
  const effectiveApiLabel = apiLabel || process.env.PD_CD_API_LABEL || DEFAULT_API_LABEL
  const effectiveWebLabel = webLabel || process.env.PD_CD_WEB_LABEL || DEFAULT_WEB_LABEL
  const effectiveKickstartTimeoutMs =
    kickstartTimeoutMs !== null && kickstartTimeoutMs !== undefined
      ? parsePositiveInt(kickstartTimeoutMs, 'kickstartTimeoutMs')
      : process.env.PD_CD_KICKSTART_TIMEOUT_MS
        ? parsePositiveInt(process.env.PD_CD_KICKSTART_TIMEOUT_MS, 'PD_CD_KICKSTART_TIMEOUT_MS')
        : DEFAULT_KICKSTART_TIMEOUT_MS

  const resolvedTarget = path.resolve(target)
  let targetStat
  try {
    targetStat = fs.lstatSync(resolvedTarget)
  } catch {
    throw new Error(`activate 失敗：目標 release 不存在：${resolvedTarget}`)
  }
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    throw new Error(`activate 失敗：目標 release 必須為真實目錄：${resolvedTarget}`)
  }

  for (const reqRel of [
    '.jcv-release-manifest.json',
    'dist/index.html',
    'scripts/vercel-api-server.mjs',
    'scripts/local-preview-server.mjs',
  ]) {
    const reqFull = path.join(resolvedTarget, reqRel)
    let st
    try {
      st = fs.lstatSync(reqFull)
    } catch {
      throw new Error(`activate 失敗：目標 release 缺少必要檔案 ${reqRel}：${resolvedTarget}`)
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`activate 失敗：必要檔案不是一般檔案 ${reqRel}：${resolvedTarget}`)
    }
  }

  const realTarget = atomicSwitchSymlink(resolvedTarget, link)

  /** @type {string[]} */
  const restarted = []
  /** @type {string[]} */
  const failures = []
  for (const label of [effectiveApiLabel, effectiveWebLabel]) {
    const serviceTarget = `${effectiveDomain}/${label}`
    const res = spawnSyncImpl(effectiveLaunchctl, ['kickstart', '-k', serviceTarget], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: effectiveKickstartTimeoutMs,
    })
    if (res.error) {
      const isTimeout =
        typeof res.error === 'object' && 'code' in res.error && res.error.code === 'ETIMEDOUT'
      if (isTimeout) {
        const waitedSec = (effectiveKickstartTimeoutMs / 1000).toFixed(
          effectiveKickstartTimeoutMs % 1000 === 0 ? 0 : 1
        )
        failures.push(
          `launchctl kickstart -k ${serviceTarget} 等待逾時（已等 ${effectiveKickstartTimeoutMs}ms / ${waitedSec}s；launchd 可能因 ThrottleInterval 節流稍後自行拉起服務，請先查 /healthz 與 launchctl print 確認實際狀態再決定後續動作）：${res.error.message}`
        )
      } else {
        failures.push(`launchctl kickstart -k ${serviceTarget} 執行錯誤：${res.error.message}`)
      }
      continue
    }
    if (res.status !== 0) {
      const errTail = String(res.stderr || res.stdout || '')
        .trim()
        .slice(-400)
      failures.push(
        `launchctl kickstart -k ${serviceTarget} 結束碼=${res.status ?? 'null'}（signal=${res.signal ?? 'none'}）${errTail ? `：${errTail}` : ''}`
      )
      continue
    }
    restarted.push(serviceTarget)
  }

  if (failures.length > 0) {
    throw new Error(`activate 失敗（已嘗試重啟全部服務）：${failures.join('；')}`)
  }

  return {
    ok: true,
    phase: 'activate',
    target: realTarget,
    link: path.resolve(link),
    restarted,
  }
}

function sleepMs(ms) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchHttpBuffer(fetchImpl, url, timeoutMs, method = 'GET') {
  const res = await fetchImpl(url, {
    method,
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(Math.max(200, timeoutMs)),
  })
  const buf = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, body: buf }
}

// PD-31：release 的 3002 server 有 /api 轉接功能的標記（設定用的環境變數名）。PD-31 以前的版本沒有。
export const WEB_PROXY_FEATURE_MARKER = 'PD_PREVIEW_HTPASSWD_FILE'

/** 目標 release 的 3002 server 是否有 PD-31 /api 轉接功能（回退到舊版時為 false）。 */
export function releaseSupportsWebProxy(releaseDir) {
  try {
    return fs
      .readFileSync(path.join(releaseDir, 'scripts', 'local-preview-server.mjs'), 'utf8')
      .includes(WEB_PROXY_FEATURE_MARKER)
  } catch {
    return false
  }
}

/**
 * Healthcheck：輪詢等待重啟完成，驗證 current realpath、API /healthz（ok/gitCommit/releasePath/X-Build-SHA）
 * 與靜態預覽 3002（index.html、主要 asset、release-manifest.json 位元組雜湊）。
 * @param {{
 *   release: string | null,
 *   sha: string | null,
 *   link: string | null,
 *   apiUrl?: string | null,
 *   webUrl?: string | null,
 *   timeoutMs?: number | null,
 *   intervalMs?: number | null,
 *   asset?: string | null,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function runHealthcheck({
  release,
  sha,
  link,
  apiUrl = null,
  webUrl = null,
  timeoutMs = null,
  intervalMs = null,
  asset = null,
  fetchImpl = globalThis.fetch,
}) {
  if (!release || !String(release).trim()) {
    throw new Error('healthcheck 需要 --release <releaseDir>')
  }
  const normalizedSha = String(sha || '').trim()
  if (!FULL_SHA_RE.test(normalizedSha)) {
    throw new Error(`healthcheck 失敗：無效的 --sha "${normalizedSha}"（須為 40 字元小寫 hex）`)
  }
  if (!link || !String(link).trim()) {
    throw new Error('healthcheck 需要 --link <currentLink>')
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('healthcheck 缺少可用的 fetch 實作')
  }

  const effectiveApiUrl = String(apiUrl || process.env.PD_CD_API_URL || DEFAULT_API_URL).replace(
    /\/+$/u,
    ''
  )
  const effectiveWebUrl = String(webUrl || process.env.PD_CD_WEB_URL || DEFAULT_WEB_URL).replace(
    /\/+$/u,
    ''
  )
  const effectiveTimeoutMs =
    timeoutMs ??
    (process.env.PD_CD_HEALTHCHECK_TIMEOUT_MS
      ? parsePositiveInt(process.env.PD_CD_HEALTHCHECK_TIMEOUT_MS, 'PD_CD_HEALTHCHECK_TIMEOUT_MS')
      : DEFAULT_HEALTHCHECK_TIMEOUT_MS)
  const effectiveIntervalMs =
    intervalMs ??
    (process.env.PD_CD_HEALTHCHECK_INTERVAL_MS
      ? parsePositiveInt(
          process.env.PD_CD_HEALTHCHECK_INTERVAL_MS,
          'PD_CD_HEALTHCHECK_INTERVAL_MS',
          {
            allowZero: true,
          }
        )
      : DEFAULT_HEALTHCHECK_INTERVAL_MS)

  const resolvedRelease = path.resolve(release)
  let releaseStat
  try {
    releaseStat = fs.lstatSync(resolvedRelease)
  } catch {
    throw new Error(`healthcheck 失敗：release 目錄不存在：${resolvedRelease}`)
  }
  if (releaseStat.isSymbolicLink() || !releaseStat.isDirectory()) {
    throw new Error(`healthcheck 失敗：release 必須為真實目錄：${resolvedRelease}`)
  }
  const realRelease = fs.realpathSync(resolvedRelease)

  const resolvedLink = path.resolve(link)
  let linkStat
  try {
    linkStat = fs.lstatSync(resolvedLink)
  } catch {
    throw new Error(`healthcheck 失敗：current symlink 不存在：${resolvedLink}`)
  }
  if (!linkStat.isSymbolicLink()) {
    throw new Error(`healthcheck 失敗：current 不是 symlink：${resolvedLink}`)
  }

  const distDir = path.join(realRelease, 'dist')
  const indexPath = path.join(distDir, 'index.html')
  let indexStat
  try {
    indexStat = fs.lstatSync(indexPath)
  } catch {
    throw new Error(`healthcheck 失敗：缺少 dist/index.html：${indexPath}`)
  }
  if (indexStat.isSymbolicLink() || !indexStat.isFile()) {
    throw new Error(`healthcheck 失敗：dist/index.html 不是一般檔案：${indexPath}`)
  }
  const indexBytes = fs.readFileSync(indexPath)
  const expectedIndexSha256 = sha256Buffer(indexBytes)
  const primaryAsset = selectPrimaryAsset(distDir, indexBytes.toString('utf8'), asset)
  const expectedAssetSha256 = sha256Buffer(fs.readFileSync(path.join(distDir, primaryAsset)))

  // PD-31：依目標版本驗收 3002 轉接。有轉接功能的版本，匿名 POST /api/session/bootstrap 必須回 401
  // （3002 先驗帳密）；405＝Web plist 沒給轉接設定，換上去 tailnet 登不進來，不能算健康。不帶帳密、不寫資料。
  const expectWebProxy = releaseSupportsWebProxy(realRelease)

  const publicManifestPath = path.join(distDir, 'release-manifest.json')
  let pmStat
  try {
    pmStat = fs.lstatSync(publicManifestPath)
  } catch {
    throw new Error(`healthcheck 失敗：缺少 dist/release-manifest.json：${publicManifestPath}`)
  }
  if (pmStat.isSymbolicLink() || !pmStat.isFile()) {
    throw new Error(
      `healthcheck 失敗：dist/release-manifest.json 不是一般檔案：${publicManifestPath}`
    )
  }
  const pmBytes = fs.readFileSync(publicManifestPath)
  let pmJson
  try {
    pmJson = JSON.parse(pmBytes.toString('utf8'))
  } catch (error) {
    throw new Error(
      `healthcheck 失敗：無法解析 dist/release-manifest.json：${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (pmJson?.targetSha !== normalizedSha) {
    throw new Error(
      `healthcheck 失敗：dist/release-manifest.json targetSha (${pmJson?.targetSha || 'missing'}) 與 --sha (${normalizedSha}) 不符`
    )
  }
  const expectedPublicManifestSha256 = sha256Buffer(pmBytes)

  const deadline = Date.now() + effectiveTimeoutMs
  let attempts = 0
  /** @type {string[]} */
  let lastErrors = []

  while (attempts === 0 || Date.now() < deadline) {
    attempts += 1
    /** @type {string[]} */
    const errors = []

    const currentBefore = readLinkCanonical(resolvedLink)
    if (currentBefore !== realRelease) {
      errors.push(`current realpath (${currentBefore}) != expected (${realRelease})`)
    }

    const perReqTimeout = Math.max(500, Math.min(3000, deadline - Date.now()))

    try {
      const apiRes = await fetchHttpBuffer(fetchImpl, `${effectiveApiUrl}/healthz`, perReqTimeout)
      if (apiRes.status !== 200) {
        errors.push(`API /healthz status=${apiRes.status}`)
      } else {
        const headerSha = apiRes.headers.get('x-build-sha')
        if (headerSha !== normalizedSha) {
          errors.push(`API X-Build-SHA (${headerSha || 'missing'}) != ${normalizedSha}`)
        }
        let body = null
        try {
          body = JSON.parse(apiRes.body.toString('utf8'))
        } catch {
          errors.push('API /healthz 回傳非 JSON')
        }
        if (body !== null) {
          if (body.ok !== true) {
            errors.push(`API /healthz ok=${String(body.ok)}`)
          }
          if (body.gitCommit !== normalizedSha) {
            errors.push(
              `API /healthz gitCommit (${body.gitCommit || 'missing'}) != ${normalizedSha}`
            )
          }
          const actualReleasePath =
            typeof body.releasePath === 'string' && body.releasePath.trim()
              ? canonicalizePath(body.releasePath)
              : null
          if (actualReleasePath !== realRelease) {
            errors.push(
              `API /healthz releasePath (${actualReleasePath || 'missing'}) != ${realRelease}`
            )
          }
        }
      }
    } catch (error) {
      errors.push(
        `API /healthz 連線失敗：${error instanceof Error ? error.message : String(error)}`
      )
    }

    try {
      const indexRes = await fetchHttpBuffer(fetchImpl, `${effectiveWebUrl}/`, perReqTimeout)
      if (indexRes.status !== 200) {
        errors.push(`Web / status=${indexRes.status}`)
      } else {
        const actualSha = sha256Buffer(indexRes.body)
        if (actualSha !== expectedIndexSha256) {
          errors.push(`Web / index.html sha256 (${actualSha}) != ${expectedIndexSha256}`)
        }
      }
    } catch (error) {
      errors.push(`Web / 連線失敗：${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      const assetRes = await fetchHttpBuffer(
        fetchImpl,
        `${effectiveWebUrl}/${primaryAsset}`,
        perReqTimeout
      )
      if (assetRes.status !== 200) {
        errors.push(`Web /${primaryAsset} status=${assetRes.status}`)
      } else {
        const actualSha = sha256Buffer(assetRes.body)
        if (actualSha !== expectedAssetSha256) {
          errors.push(`Web /${primaryAsset} sha256 (${actualSha}) != ${expectedAssetSha256}`)
        }
      }
    } catch (error) {
      errors.push(
        `Web /${primaryAsset} 連線失敗：${error instanceof Error ? error.message : String(error)}`
      )
    }

    try {
      const pmRes = await fetchHttpBuffer(
        fetchImpl,
        `${effectiveWebUrl}/release-manifest.json`,
        perReqTimeout
      )
      if (pmRes.status !== 200) {
        errors.push(`Web /release-manifest.json status=${pmRes.status}`)
      } else {
        const actualSha = sha256Buffer(pmRes.body)
        if (actualSha !== expectedPublicManifestSha256) {
          errors.push(
            `Web /release-manifest.json sha256 (${actualSha}) != ${expectedPublicManifestSha256}`
          )
        }
        try {
          const pmBody = JSON.parse(pmRes.body.toString('utf8'))
          if (pmBody?.targetSha !== normalizedSha) {
            errors.push(
              `Web /release-manifest.json targetSha (${pmBody?.targetSha || 'missing'}) != ${normalizedSha}`
            )
          }
        } catch {
          errors.push('Web /release-manifest.json 回傳非 JSON')
        }
      }
    } catch (error) {
      errors.push(
        `Web /release-manifest.json 連線失敗：${error instanceof Error ? error.message : String(error)}`
      )
    }

    if (expectWebProxy) {
      try {
        const bsRes = await fetchHttpBuffer(
          fetchImpl,
          `${effectiveWebUrl}/api/session/bootstrap`,
          perReqTimeout,
          'POST'
        )
        if (bsRes.status !== 401) {
          errors.push(
            `Web 匿名 POST /api/session/bootstrap status=${bsRes.status}（應為 401${bsRes.status === 405 ? '；405＝3002 沒開 /api 轉接，Web plist 缺 PD_PREVIEW_* 設定' : ''}）`
          )
        }
      } catch (error) {
        errors.push(
          `Web /api/session/bootstrap 連線失敗：${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    const currentAfter = readLinkCanonical(resolvedLink)
    if (currentAfter !== realRelease) {
      errors.push(`current realpath after probes (${currentAfter}) != expected (${realRelease})`)
    }

    if (errors.length === 0) {
      return {
        ok: true,
        phase: 'healthcheck',
        sha: normalizedSha,
        release: realRelease,
        link: resolvedLink,
        attempts,
        primaryAsset,
        apiUrl: effectiveApiUrl,
        webUrl: effectiveWebUrl,
        webProxyChecked: expectWebProxy,
      }
    }

    lastErrors = errors
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await sleepMs(Math.min(effectiveIntervalMs, remaining))
  }

  throw new Error(
    `healthcheck 逾時失敗（共 ${attempts} 次嘗試，timeout=${effectiveTimeoutMs}ms）：${lastErrors.join('；')}`
  )
}

function printUsage() {
  console.log(`用法：
  node deploy/cd/pd-cd.mjs preflight --runtime-root <dir> --current-link <path> --prev-sha <40-hex>
  node deploy/cd/pd-cd.mjs activate --target <releaseDir> --link <currentLink> [--launchctl-bin <path>] [--launchd-domain <domain>] [--api-label <label>] [--web-label <label>] [--kickstart-timeout-ms <ms>]
  node deploy/cd/pd-cd.mjs healthcheck --release <releaseDir> --sha <40-hex> --link <currentLink> [--api-url <url>] [--web-url <url>] [--timeout-ms <ms>] [--interval-ms <ms>] [--asset <relPath>]`)
}

function isDirectRun() {
  if (!process.argv[1]) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(self) === fs.realpathSync(process.argv[1])
  } catch {
    return path.resolve(self) === path.resolve(process.argv[1])
  }
}

async function main(argv) {
  const opts = parseArgs(argv)
  if (opts.command === 'help' || opts.help) {
    printUsage()
    return 0
  }
  if (opts.command === 'preflight') {
    const result = runPreflight({
      runtimeRoot: opts.runtimeRoot,
      currentLink: opts.currentLink,
      prevSha: opts.prevSha,
    })
    console.log(JSON.stringify(result))
    return 0
  }
  if (opts.command === 'activate') {
    const result = runActivate({
      target: opts.target,
      link: opts.link,
      launchctlBin: opts.launchctlBin,
      launchdDomain: opts.launchdDomain,
      apiLabel: opts.apiLabel,
      webLabel: opts.webLabel,
      kickstartTimeoutMs: opts.kickstartTimeoutMs,
    })
    console.log(JSON.stringify(result))
    return 0
  }
  if (opts.command === 'healthcheck') {
    const result = await runHealthcheck({
      release: opts.release,
      sha: opts.sha,
      link: opts.link,
      apiUrl: opts.apiUrl,
      webUrl: opts.webUrl,
      timeoutMs: opts.timeoutMs,
      intervalMs: opts.intervalMs,
      asset: opts.asset,
    })
    console.log(JSON.stringify(result))
    return 0
  }
  throw new Error('不支援的子命令')
}

if (isDirectRun()) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      )
      process.exit(1)
    })
}
