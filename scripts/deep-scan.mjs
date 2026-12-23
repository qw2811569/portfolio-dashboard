#!/usr/bin/env node

import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isMainModule } from './lib/is-main-module.mjs'
import { notifyAlert } from './notify-alert.mjs'
import { runServerHealthReport } from './server-health-report.mjs'
import { parseRetentionDays } from '../api/_lib/retention-days.js'

const DEFAULT_API_ORIGIN = 'http://127.0.0.1:3000'
const DEFAULT_PUBLIC_ORIGIN = 'http://34.80.207.76'
const DEFAULT_OUTPUT_DIR = path.resolve(process.cwd(), '.tmp/deep-scan')
// API process restarts usually take 20-30s. One retry after 7s can land inside
// the same restart window and raise a P0 false alarm. Two retries at 15s cover
// the common 0s, 15s, and 30s probe window.
const DEFAULT_RETRY_DELAY_MS = 15_000
const DEFAULT_MAX_ATTEMPTS = 3

const CHECK_RULES = Object.freeze({
  // 明文列出，不倚賴「未分類 check 預設 P2」這個巧合。2026-08-23 新增這條 lane 時，
  // 它不擋 deploy 純粹是因為 unknown 預設落在 P2；沒有任何地方寫下「這條不該擋 deploy」。
  // 安全性不該是預設值的副作用。P1：告警鏈啞掉是真的嚴重，但擋住 deploy 會讓修它的 PR
  // 自己也進不來（repair-path self-lockout），所以刻意不設 P0。
  'github-token': {
    severity: 'P1',
    area: 'ops',
    rootCause: 'ops alert 鏈缺 GITHUB_TOKEN 或 token 已過期／被撤銷，告警送不出去。',
    recommendation:
      '把 fine-grained PAT 設到 VM 的 GITHUB_TOKEN（不是 GH_TOKEN）；notify-alert 只讀前者。',
  },
  'pm2-api-online': {
    severity: 'P0',
    area: 'api',
    rootCause: 'VM API process is not online.',
    recommendation: 'Inspect pm2 status and the jcv-api service logs on jcv-dev.',
  },
  'api-healthz': {
    severity: 'P0',
    area: 'api',
    rootCause: 'Loopback API health endpoint is unavailable or unhealthy.',
    recommendation: 'Inspect the jcv-api process before trusting cron or UI probes.',
  },
  'public-healthz': {
    severity: 'P1',
    area: 'api',
    rootCause: 'Public health routing does not return the expected API JSON.',
    recommendation: 'Inspect nginx /healthz routing and upstream API health.',
  },
  'nginx-root': {
    severity: 'P1',
    area: 'ui-smoke',
    rootCause: 'Public VM root route is not responding cleanly.',
    recommendation: 'Inspect nginx, static asset serving, and the current VM deploy.',
  },
  'systemd-jcv-timers': {
    severity: 'P0',
    area: 'cron',
    rootCause: 'Required JCV systemd timers are missing or unreadable.',
    recommendation: 'Run the systemd install script on the VM and verify timer status.',
  },
  'daily-snapshot-status': {
    severity: 'P1',
    area: 'data-quality',
    rootCause: 'Daily snapshot output is missing or stale.',
    recommendation: 'Inspect the daily snapshot timer, worker logs, and last-success marker.',
  },
  'morning-note-status': {
    severity: 'P1',
    area: 'data-quality',
    rootCause: 'Morning note output is unavailable or not backed by a usable snapshot.',
    recommendation: 'Inspect the morning-note timer and its snapshot dependency.',
  },
  'journal-24h': {
    severity: 'P1',
    area: 'cron',
    rootCause: 'Recent JCV service journal contains unresolved failures.',
    recommendation: 'Inspect the failing unit logs and rerun the affected timer manually.',
  },
})

function normalizeOrigin(value, fallback) {
  return String(value || fallback)
    .trim()
    .replace(/\/+$/u, '')
}

function isRetryableProbe(input) {
  const url = new URL(String(input))
  if (url.pathname === '/healthz') return true
  if (url.pathname.startsWith('/api/__diag/')) return true
  if (url.pathname === '/api/daily-snapshot-status') return true
  if (url.pathname === '/api/morning-note') return true
  return false
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function getTaipeiDateKey(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

function getTaipeiClock(value) {
  const date = value instanceof Date ? value : new Date(value)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const lookup = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  return {
    marketDate: `${lookup.year}-${lookup.month}-${lookup.day}`,
    minutes: Number(lookup.hour) * 60 + Number(lookup.minute),
  }
}

const PRE_MARKET_CUTOFF_MINUTES = 9 * 60

export function buildPrimaryTarget(env = process.env) {
  return {
    name: 'jcv-dev',
    apiOrigin: normalizeOrigin(env.JCV_API_ORIGIN, DEFAULT_API_ORIGIN),
    publicOrigin: normalizeOrigin(env.JCV_PUBLIC_ORIGIN, DEFAULT_PUBLIC_ORIGIN),
  }
}

function buildBigstockTarget(env = process.env) {
  const apiOrigin = env.BIGSTOCK_API_ORIGIN || env.JCV_BIGSTOCK_API_ORIGIN
  const publicOrigin = env.BIGSTOCK_PUBLIC_ORIGIN || env.JCV_BIGSTOCK_PUBLIC_ORIGIN
  if (!apiOrigin && !publicOrigin) return null

  return {
    name: 'bigstock',
    apiOrigin: normalizeOrigin(apiOrigin, DEFAULT_API_ORIGIN),
    publicOrigin: normalizeOrigin(publicOrigin, publicOrigin || DEFAULT_PUBLIC_ORIGIN),
  }
}

export function buildTargets(env = process.env) {
  const primary = buildPrimaryTarget(env)
  const includeBigstock =
    String(env.DEEP_SCAN_INCLUDE_BIGSTOCK || '').trim() === '1' ||
    String(env.DEEP_SCAN_TARGETS || '')
      .split(',')
      .map((item) => item.trim())
      .includes('bigstock')
  const bigstock = includeBigstock ? buildBigstockTarget(env) : null
  return bigstock ? [primary, bigstock] : [primary]
}

export function createRetryingFetch(fetchImpl, options = {}) {
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  const maxAttempts = options.maxAttempts || DEFAULT_MAX_ATTEMPTS
  const httpProbes = []

  async function retryingFetch(input, init) {
    if (!isRetryableProbe(input)) {
      return fetchImpl(input, init)
    }

    const url = String(input)
    const entry = { url, retryDelayMs, attempts: [] }
    httpProbes.push(entry)

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetchImpl(input, init)
        entry.attempts.push({
          attempt,
          status: response.status,
          ok: response.ok,
          retryable: response.status >= 500,
        })
        if (response.status < 500 || attempt === maxAttempts) return response
      } catch (error) {
        entry.attempts.push({
          attempt,
          ok: false,
          error: error?.message || String(error),
          retryable: true,
        })
        if (attempt === maxAttempts) throw error
      }

      entry.retried = true
      await sleep(retryDelayMs)
    }

    throw new Error(`unreachable retry state for ${url}`)
  }

  return { fetch: retryingFetch, httpProbes }
}

function ruleForCheck(check) {
  if (String(check.id || '').startsWith('cron-marker-')) {
    return {
      severity: 'P1',
      area: 'cron',
      rootCause: 'Cron last-success marker is missing, stale, or failed.',
      recommendation: 'Inspect the affected timer run and marker write path.',
    }
  }

  return (
    CHECK_RULES[check.id] || {
      severity: 'P2',
      area: 'data-quality',
      rootCause: 'Deep scan found an unclassified weak signal.',
      recommendation: 'Classify the signal and decide whether it needs a dedicated check.',
    }
  )
}

function problemId(now, index) {
  return `DEEP-${getTaipeiDateKey(now)}-${String(index + 1).padStart(3, '0')}`
}

function isPreMarketMorningNoteTemporal(check, nowMs) {
  if (check?.id !== 'morning-note-status') return false
  if (check?.status === 'ok') return false
  const json = check?.details?.json
  if (!json) return false
  const checkMarketDate = String(json.marketDate || '').trim()
  if (!checkMarketDate) return false
  const clock = getTaipeiClock(nowMs)
  if (checkMarketDate !== clock.marketDate) return false
  if (clock.minutes >= PRE_MARKET_CUTOFF_MINUTES) return false
  const fallbackMsg = String(json.note?.fallbackMessage || '').trim()
  if (!fallbackMsg.includes('今天還沒到開盤時間')) return false
  return true
}

function toInfoFinding(check, { now, targetName }) {
  const json = check?.details?.json || {}
  return {
    id: check.id,
    label: check.label || check.id,
    type: 'pre-market-temporal',
    target: targetName,
    marketDate: String(json.marketDate || '').trim(),
    message: String(json.note?.fallbackMessage || '').trim(),
    generatedAt: now.toISOString(),
  }
}

function toProblem(check, { now, index, targetName }) {
  const rule = ruleForCheck(check)
  const severity = check.deepScanSeverity || check.details?.deepScanSeverity || rule.severity
  const area = check.deepScanArea || check.details?.deepScanArea || rule.area
  return {
    id: problemId(now, index),
    severity,
    blocksDeploy: severity === 'P0',
    area,
    summary: check.label || check.id,
    rootCause: check.rootCause || check.details?.rootCause || rule.rootCause,
    recommendation: check.recommendation || check.details?.recommendation || rule.recommendation,
    evidence: {
      command: 'server-health-report',
      target: targetName,
      checkId: check.id,
      status: check.status,
      output: check.details || {},
    },
  }
}

function countBySeverity(problems, severity) {
  return problems.filter((problem) => problem.severity === severity).length
}

function summarizeProblems(problems, infoFindings = []) {
  const p0Count = countBySeverity(problems, 'P0')
  const p1Count = countBySeverity(problems, 'P1')
  const p2Count = countBySeverity(problems, 'P2')
  return {
    p0Count,
    p1Count,
    p2Count,
    infoCount: infoFindings.length,
    blocksDeploy: p0Count > 0,
  }
}

function signatureForProblems(problems) {
  return problems.map((problem) => `${problem.severity}:${problem.area}:${problem.summary}`).sort()
}

function buildDivergence(primary, secondary) {
  if (!secondary) {
    return {
      compared: false,
      jcvDev: null,
      bigstock: null,
    }
  }

  const jcvDev = {
    summary: primary.summary,
    signatures: signatureForProblems(primary.problems),
  }
  const bigstock = {
    summary: secondary.summary,
    signatures: signatureForProblems(secondary.problems),
  }
  return {
    compared: true,
    differs: JSON.stringify(jcvDev.signatures) !== JSON.stringify(bigstock.signatures),
    jcvDev,
    bigstock,
  }
}

async function scanTarget(target, options) {
  const retry = createRetryingFetch(options.fetchImpl, {
    retryDelayMs: options.retryDelayMs,
    maxAttempts: options.maxAttempts,
  })
  const health = await options.serverHealthRunner({
    now: options.now,
    writeFiles: false,
    apiOrigin: target.apiOrigin,
    publicOrigin: target.publicOrigin,
    fetchImpl: retry.fetch,
    runCommand: options.runCommand,
    readMarker: options.readMarker,
    pm2Name: options.pm2Name,
  })
  const failedChecks = (health.report?.checks || []).filter((check) => check.status === 'fail')
  const problems = []
  const infoFindings = []
  for (const check of failedChecks) {
    if (isPreMarketMorningNoteTemporal(check, options.now)) {
      infoFindings.push(toInfoFinding(check, { now: options.now, targetName: target.name }))
      continue
    }
    problems.push(
      toProblem(check, { now: options.now, index: problems.length, targetName: target.name })
    )
  }

  return {
    target,
    serverHealth: health.report,
    problems,
    infoFindings,
    summary: summarizeProblems(problems, infoFindings),
    evidence: {
      httpProbes: retry.httpProbes,
    },
  }
}

export function renderMarkdownReport(report) {
  const status = report.summary.blocksDeploy
    ? 'BLOCKS DEPLOY'
    : report.problems.length
      ? 'WARN'
      : 'PASS'
  const lines = [
    '# JCV Deep Scan',
    '',
    `Status: ${status}`,
    `Generated: ${report.generatedAt}`,
    `Origin: public=${report.origin.public} api=${report.origin.api}`,
    `Blocks deploy: ${report.summary.blocksDeploy ? 'true' : 'false'}`,
    `Rule: ${report.blocksDeployRule}`,
    `Problems: P0=${report.summary.p0Count} P1=${report.summary.p1Count} P2=${report.summary.p2Count}`,
    `Info findings: ${report.summary.infoCount || 0}`,
    `Divergence: ${
      report.divergence.compared
        ? report.divergence.differs
          ? 'bigstock differs from jcv-dev'
          : 'none'
        : 'not compared'
    }`,
    '',
    '## Problems',
    '',
  ]

  if (report.problems.length === 0) {
    lines.push('- none')
  } else {
    for (const problem of report.problems) {
      lines.push(
        `- [${problem.severity}] ${problem.id} ${problem.area}: ${problem.summary}`,
        `  - blocksDeploy: ${problem.blocksDeploy ? 'true' : 'false'}`,
        `  - rootCause: ${problem.rootCause}`,
        `  - recommendation: ${problem.recommendation}`
      )
    }
  }

  const infoFindings = report.infoFindings || []
  lines.push('', '## Info findings (pre-market temporal)', '')
  if (infoFindings.length === 0) {
    lines.push('- none')
  } else {
    for (const finding of infoFindings) {
      lines.push(
        `- ${finding.id} ${finding.label}`,
        `  - marketDate: ${finding.marketDate}`,
        `  - message: ${finding.message}`,
        `  - generatedAt: ${finding.generatedAt}`
      )
    }
  }

  lines.push('', '## Evidence', '')
  const probes = report.evidence?.httpProbes || []
  if (probes.length === 0) {
    lines.push('- no health retry probes recorded')
  } else {
    for (const probe of probes) {
      const attempts = probe.attempts
        .map((attempt) =>
          attempt.error
            ? `#${attempt.attempt} error=${attempt.error}`
            : `#${attempt.attempt} status=${attempt.status}`
        )
        .join(', ')
      lines.push(`- ${probe.url}: ${attempts}${probe.retried ? ' (retried)' : ''}`)
    }
  }

  lines.push('')
  return lines.join('\n')
}

function renderDeepScanAlertBody(report, output) {
  const problems = report.problems
    .slice(0, 20)
    .flatMap((problem) => [
      `- [${problem.severity}] ${problem.id} ${problem.area}: ${problem.summary}`,
      `  - rootCause: ${problem.rootCause}`,
      `  - recommendation: ${problem.recommendation}`,
    ])
  if (report.problems.length > problems.length / 3) {
    problems.push(`- omitted ${report.problems.length - problems.length / 3} additional problems`)
  }

  return [
    '## Summary',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Target: ${report.target}`,
    `- Blocks deploy: ${report.summary.blocksDeploy ? 'true' : 'false'}`,
    `- Problems: P0=${report.summary.p0Count} P1=${report.summary.p1Count} P2=${report.summary.p2Count}`,
    '',
    '## Evidence',
    '',
    `- JSON report: ${output?.latestJsonPath || '(writeFiles=false)'}`,
    `- Markdown report: ${output?.latestMdPath || '(writeFiles=false)'}`,
    '',
    '## Problems',
    '',
    ...problems,
    '',
    '## Recommendation',
    '',
    '- Treat P0 deep-scan findings as deploy-blocking. Fix the listed root causes, rerun deep-scan, then retry deploy.',
  ].join('\n')
}

async function notifyDeepScanBlocksDeploy(report, output, now) {
  if (!report.summary.blocksDeploy || report.problems.length === 0) return

  try {
    await notifyAlert({
      title: `deep-scan ${report.summary.p0Count} P0 problems blocking deploy`,
      body: renderDeepScanAlertBody(report, output),
      severity: 'P0',
      source: 'deep-scan',
      topic: 'blocks-deploy',
      failureMessage: report.problems
        .map((problem) => `${problem.id || problem.checkId || 'problem'}:${problem.message || problem.label || problem.title || ''}`)
        .join('\n'),
      dedupeKey: `deep-scan-blocks-deploy-${getTaipeiDateKey(now).slice(0, 7)}`,
      labels: ['ops-alert', 'P0', 'deep-scan'],
    })
  } catch (error) {
    console.warn(`[deep-scan] notify failed: ${error.message}`)
  }
}

async function writeReports(report, outputDir) {
  const dateKey = getTaipeiDateKey(new Date(report.generatedAt))
  await mkdir(outputDir, { recursive: true })
  const latestJsonPath = path.join(outputDir, 'latest.json')
  const latestMdPath = path.join(outputDir, 'latest.md')
  const datedJsonPath = path.join(outputDir, `${dateKey}.json`)
  const datedMdPath = path.join(outputDir, `${dateKey}.md`)
  const json = `${JSON.stringify(report, null, 2)}\n`
  const markdown = renderMarkdownReport(report)

  await writeFile(latestJsonPath, json, 'utf8')
  await writeFile(latestMdPath, markdown, 'utf8')
  await writeFile(datedJsonPath, json, 'utf8')
  await writeFile(datedMdPath, markdown, 'utf8')

  const retentionDays = parseRetentionDays(process.env.DEEP_SCAN_RETENTION_DAYS, 90, {
    allowZero: false,
  })
  await pruneOldDatedReports(outputDir, retentionDays, report.generatedAt)

  return { latestJsonPath, latestMdPath, datedJsonPath, datedMdPath }
}

async function pruneOldDatedReports(outputDir, retentionDays, now, logger = console) {
  const cutoffMs = new Date(now).getTime() - retentionDays * 24 * 60 * 60 * 1000
  let entries
  try {
    entries = await readdir(outputDir)
  } catch (error) {
    if (error?.code === 'ENOENT') return { pruned: 0 }
    logger.warn?.(`[deep-scan] retention scan failed: ${error.message}`)
    return { pruned: 0 }
  }

  const datedPattern = /^(\d{4}-\d{2}-\d{2})\.(json|md)$/u
  let pruned = 0
  for (const name of entries) {
    const match = name.match(datedPattern)
    if (!match) continue
    const fileDate = new Date(`${match[1]}T00:00:00Z`).getTime()
    if (!Number.isFinite(fileDate) || fileDate >= cutoffMs) continue
    try {
      await unlink(path.join(outputDir, name))
      pruned += 1
    } catch (error) {
      logger.warn?.(`[deep-scan] could not unlink ${name}: ${error.message}`)
    }
  }

  return { pruned }
}

export async function runDeepScan(options = {}) {
  const now = options.now || new Date()
  const targets = options.targets || buildTargets(options.env || process.env)
  const primary = targets[0]
  const scanOptions = {
    now,
    fetchImpl: options.fetchImpl || fetch,
    serverHealthRunner: options.serverHealthRunner || runServerHealthReport,
    retryDelayMs:
      options.retryDelayMs ??
      Number(process.env.DEEP_SCAN_RETRY_DELAY_MS || DEFAULT_RETRY_DELAY_MS),
    maxAttempts:
      options.maxAttempts ?? Number(process.env.DEEP_SCAN_MAX_ATTEMPTS || DEFAULT_MAX_ATTEMPTS),
    runCommand: options.runCommand,
    readMarker: options.readMarker,
    pm2Name: options.pm2Name,
  }
  const scans = []

  for (const target of targets) {
    scans.push(await scanTarget(target, scanOptions))
  }

  const primaryScan = scans[0]
  const secondaryScan = scans.find((scan) => scan.target.name === 'bigstock')
  const summary = primaryScan.summary
  const report = {
    generatedAt: now.toISOString(),
    origin: {
      public: primary.publicOrigin,
      api: primary.apiOrigin,
    },
    target: primary.name,
    targets: scans.map((scan) => ({
      name: scan.target.name,
      origin: {
        public: scan.target.publicOrigin,
        api: scan.target.apiOrigin,
      },
      summary: scan.summary,
    })),
    divergence: buildDivergence(primaryScan, secondaryScan),
    blocksDeployRule: 'blocksDeploy is true when p0Count > 0.',
    problems: primaryScan.problems,
    infoFindings: primaryScan.infoFindings,
    summary,
    evidence: {
      httpProbes: scans.flatMap((scan) =>
        scan.evidence.httpProbes.map((probe) => ({
          target: scan.target.name,
          ...probe,
        }))
      ),
      serverHealth: scans.map((scan) => ({
        target: scan.target.name,
        summary: scan.serverHealth?.summary || null,
      })),
    },
  }
  const outputDir = path.resolve(
    options.outputDir || process.env.DEEP_SCAN_OUTPUT_DIR || DEFAULT_OUTPUT_DIR
  )
  const output = options.writeFiles === false ? null : await writeReports(report, outputDir)
  await notifyDeepScanBlocksDeploy(report, output, now)

  return {
    report,
    output,
    exitCode: 0,
  }
}

async function main() {
  const result = await runDeepScan()
  console.log(renderMarkdownReport(result.report).trim())
  if (result.output) {
    console.log(`JSON: ${result.output.latestJsonPath}`)
    console.log(`Markdown: ${result.output.latestMdPath}`)
  }
  process.exitCode = result.exitCode
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error('[deep-scan] failed:', error)
    process.exitCode = 1
  })
}
