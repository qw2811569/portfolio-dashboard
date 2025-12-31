#!/usr/bin/env node

import { execFile as nodeExecFile } from 'node:child_process'
import { createHash } from 'node:crypto'

import { isMarketHoliday } from '../src/lib/twse-holidays.js'
import { githubChildEnv, resolveGithubToken } from './lib/github-token.mjs'

const GH_CANDIDATES = Object.freeze(['gh', '/opt/homebrew/bin/gh', '/usr/bin/gh'])
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2'])

function execFileText(execFileImpl, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFileImpl(command, args, options, (error, stdout = '', stderr = '') => {
        if (error) {
          error.stdout = stdout
          error.stderr = stderr
          reject(error)
          return
        }
        resolve({ stdout, stderr })
      })
    } catch (error) {
      reject(error)
    }
  })
}

function cleanOneLine(value) {
  return String(value || '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function slugKeySegment(value, fallback = 'unknown') {
  const slug = cleanOneLine(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return slug || fallback
}

function normalizeFailureText(value) {
  return String(value || '')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/gu, '<timestamp>')
    .replace(/\d{4}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/gu, '<date>')
    .replace(/\b\d{13}\b/gu, '<epoch-ms>')
    .replace(/\b[0-9a-f]{7,40}\b/giu, '<hex>')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function buildFailureFingerprint({ message = '', stack = '' } = {}) {
  const normalized = normalizeFailureText(`${message}\n${String(stack || '').slice(0, 200)}`)
  if (!normalized) return ''
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
}

function getTaipeiDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

export function resolveAlertDedupeKeys(input = {}, { now = new Date() } = {}) {
  const fallbackDedupeKey = cleanOneLine(input.dedupeKey)
  const source = slugKeySegment(input.source, '')
  const topic = slugKeySegment(input.topic, '')
  const error = input.error && typeof input.error === 'object' ? input.error : null
  const failureMessage = cleanOneLine(input.failureMessage || input.message || error?.message || '')
  const failureStack = String(input.failureStack || error?.stack || '')
  const failureFingerprint = buildFailureFingerprint({
    message: failureMessage,
    stack: failureStack,
  })

  if (source && topic && failureFingerprint) {
    return {
      dedupeKey: `${source}-${topic}-${failureFingerprint}`,
      fallbackDedupeKey:
        fallbackDedupeKey || `${source}-${topic}-${getTaipeiDateKey(now).slice(0, 7)}`,
      failureFingerprint,
    }
  }

  return {
    dedupeKey: fallbackDedupeKey,
    fallbackDedupeKey: '',
    failureFingerprint: '',
  }
}

function uniqueLabels(labels) {
  const seen = new Set()
  const result = []
  for (const label of labels) {
    const value = cleanOneLine(label)
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

function inferTopic(labels, severity) {
  return labels.find(
    (label) => label !== 'ops-alert' && label !== severity && !/^P[0-2]$/u.test(label)
  )
}

function formatTitle({ title, severity, labels }) {
  const cleanTitle = cleanOneLine(title)
  if (cleanTitle.startsWith('[ops-alert]')) return cleanTitle

  const topic = inferTopic(labels, severity)
  const titleLower = cleanTitle.toLowerCase()
  const topicPrefix =
    topic && !titleLower.startsWith(`${topic.toLowerCase()} `) && titleLower !== topic.toLowerCase()
      ? `${topic}: `
      : ''

  return `[ops-alert] ${severity} ${topicPrefix}${cleanTitle}`.trim()
}

function badgeColor(severity) {
  if (severity === 'P0') return 'red'
  if (severity === 'P1') return 'orange'
  return 'yellow'
}

function dedupeMarker(dedupeKey) {
  return `ops-alert-dedupe:${dedupeKey}`
}

function renderBody(input, { now, comment = false }) {
  const marker = dedupeMarker(input.dedupeKey)
  const heading = comment ? '## Alert update' : '## Alert'
  const body = String(input.body || '').trim()
  const fallbackDedupeKey =
    input.fallbackDedupeKey && input.fallbackDedupeKey !== input.dedupeKey
      ? input.fallbackDedupeKey
      : ''
  const lines = [
    `![severity ${input.severity}](https://img.shields.io/badge/severity-${input.severity}-${badgeColor(
      input.severity
    )})`,
    '',
    `- Severity: \`${input.severity}\``,
    `- Timestamp: \`${now.toISOString()}\``,
    `- Dedupe key: \`${input.dedupeKey}\``,
    ...(fallbackDedupeKey ? [`- Fallback dedupe key: \`${fallbackDedupeKey}\``] : []),
    '',
    heading,
    '',
  ]

  if (body) lines.push(body, '')
  lines.push(`<!-- ${marker} -->`, '')
  return lines.join('\n')
}

function parseDateKey(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  const normalized = text.replace(/\//gu, '-')
  const direct = normalized.match(/^(\d{4}-\d{2}-\d{2})/u)
  if (direct) return direct[1]
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) return ''
  return getTaipeiDateKey(parsed)
}

function getReportDateKey(report) {
  if (!report || typeof report !== 'object') return ''
  return (
    parseDateKey(report.marketDate) ||
    parseDateKey(report.date) ||
    parseDateKey(report.generatedAt) ||
    parseDateKey(report.createdAt) ||
    parseDateKey(report.updatedAt) ||
    parseDateKey(report.id)
  )
}

export function isTaiwanTradingDay(dateKey) {
  const normalized = parseDateKey(dateKey)
  if (!normalized) return false
  const date = new Date(`${normalized}T00:00:00.000Z`)
  const day = date.getUTCDay()
  if (day === 0 || day === 6) return false
  return !isMarketHoliday(normalized)
}

function shiftDateKey(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function countTaiwanTradingDaysAfter(startDateKey, endDateKey) {
  const start = parseDateKey(startDateKey)
  const end = parseDateKey(endDateKey)
  if (!start || !end || start >= end) return 0

  let cursor = shiftDateKey(start, 1)
  let count = 0
  while (cursor <= end) {
    if (isTaiwanTradingDay(cursor)) count += 1
    cursor = shiftDateKey(cursor, 1)
  }
  return count
}

function normalizeHistoryInput(input) {
  if (Array.isArray(input)) return input
  if (input?.reports && Array.isArray(input.reports)) return input.reports
  return []
}

function pickNewestReportDate(reports = []) {
  return normalizeHistoryInput(reports).map(getReportDateKey).filter(Boolean).sort().at(-1) || ''
}

export function assessDailySnapshotVisibleFreshness({
  visibleReport = null,
  analysisHistory = [],
} = {}) {
  const visibleDate = getReportDateKey(visibleReport)
  const historyDate = pickNewestReportDate(analysisHistory)
  const tradingLag = countTaiwanTradingDaysAfter(visibleDate, historyDate)
  return {
    stale: Boolean(visibleDate && historyDate && tradingLag > 1),
    visibleDate,
    historyDate,
    tradingLag,
  }
}

export async function checkDailySnapshotFreshnessAlert(input = {}, deps = {}) {
  const assessment = assessDailySnapshotVisibleFreshness(input)
  if (!assessment.stale) return { ok: true, stale: false, assessment }

  const notifyAlertImpl = deps.notifyAlertImpl || notifyAlert
  const now = deps.now || new Date()
  const body = [
    '## Evidence',
    '',
    `- Visible report date: \`${assessment.visibleDate}\``,
    `- Analysis-history newest date: \`${assessment.historyDate}\``,
    `- Trading-day lag: \`${assessment.tradingLag}\``,
    '',
    '## Recommendation',
    '',
    '- Inspect daily-snapshot checkpoint restore and visible daily-report persistence.',
  ].join('\n')

  const result = await notifyAlertImpl(
    {
      title: 'daily-snapshot stale visible report',
      body,
      severity: 'P1',
      source: 'daily-snapshot',
      topic: 'stale-visible',
      failureMessage: `visible=${assessment.visibleDate} history=${assessment.historyDate} tradingLag=${assessment.tradingLag}`,
      dedupeKey: `daily-snapshot-stale-visible-${getTaipeiDateKey(now).slice(0, 7)}`,
      labels: ['daily-snapshot', 'daily-snapshot-stale-visible'],
    },
    deps
  )

  return { ...result, stale: true, assessment }
}

function parseGitHubRepository(value) {
  const text = String(value || '').trim()
  if (!text) return null

  const envMatch = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u)
  if (envMatch) return `${envMatch[1]}/${envMatch[2].replace(/\.git$/u, '')}`

  const httpsMatch = text.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/u)
  if (httpsMatch) return `${httpsMatch[1]}/${httpsMatch[2]}`

  const sshMatch = text.match(
    /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?$/u
  )
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`

  return null
}

async function resolveRepository({ env, cwd, execFileImpl, logger }) {
  const fromEnv = parseGitHubRepository(env.GITHUB_REPOSITORY)
  if (fromEnv) return fromEnv

  try {
    const result = await execFileText(
      execFileImpl,
      'git',
      ['config', '--get', 'remote.origin.url'],
      {
        cwd,
        encoding: 'utf8',
        timeout: 5_000,
      }
    )
    return parseGitHubRepository(result.stdout)
  } catch (error) {
    logger.warn?.(`[ops-alert] could not resolve git remote repository: ${error.message}`)
    return null
  }
}

async function findGhCommand({ execFileImpl, env, cwd, ghCandidates, logger }) {
  for (const candidate of ghCandidates) {
    try {
      await execFileText(execFileImpl, candidate, ['--version'], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 5_000,
      })
      return candidate
    } catch {
      // Try the next known gh location.
    }
  }

  logger.warn?.('[ops-alert] gh CLI not found; notify skipped')
  return null
}

function repoArgs(repository) {
  return repository ? ['--repo', repository] : []
}

function labelArgs(labels) {
  return labels.flatMap((label) => ['--label', label])
}

/**
 * Every OPEN issue whose body carries this exact marker, oldest first. Reads the REST issue list
 * page by page to the end: `gh issue list --search` is tokenised and capped, so a similar marker
 * can match the wrong issue and the right one can sit past the cap. Throws on any failed page.
 */
async function listOpenIssuesWithMarker({ gh, repository, marker, execFileImpl, env, cwd }) {
  const exactMarker = `<!-- ${marker} -->`
  const repoPath = repository ? `repos/${repository}` : 'repos/{owner}/{repo}'
  const matches = []
  const perPage = 20
  for (let page = 1; ; page += 1) {
    const { stdout } = await execFileText(
      execFileImpl,
      gh,
      ['api', `${repoPath}/issues?state=open&per_page=${perPage}&page=${page}`],
      { cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }
    )
    const issues = JSON.parse(stdout)
    if (!Array.isArray(issues)) throw new Error('invalid GitHub issues response')
    for (const issue of issues) {
      const number = Number(issue?.number)
      if (
        !issue?.pull_request &&
        Number.isSafeInteger(number) &&
        number > 0 &&
        typeof issue.body === 'string' &&
        issue.body.includes(exactMarker)
      ) {
        matches.push({ number, url: typeof issue.html_url === 'string' ? issue.html_url : null })
      }
    }
    if (issues.length < perPage) break
  }
  return matches.sort((left, right) => left.number - right.number)
}

async function findDedupeIssue({ gh, repository, marker, execFileImpl, env, cwd, logger }) {
  try {
    const matches = await listOpenIssuesWithMarker({
      gh,
      repository,
      marker,
      execFileImpl,
      env,
      cwd,
    })
    return matches[0] || null
  } catch (error) {
    logger.warn?.(`[ops-alert] gh issue list failed; notify skipped: ${error.message}`)
    return { skipped: true, reason: 'issue_list_failed' }
  }
}

/** Resolve every open issue carrying this alert's exact body marker. */
export async function resolveAlert({ dedupeKey, comment } = {}, deps = {}) {
  const key = resolveAlertDedupeKeys({ dedupeKey }).dedupeKey
  if (!key) return { ok: false, reason: 'missing_dedupe_key' }

  const envSource = deps.env || process.env
  const logger = deps.logger || console
  if (!resolveGithubToken(envSource).gate) {
    logger.warn?.('[ops-alert] GITHUB_TOKEN is not set; resolve failed')
    return { ok: false, reason: 'missing_github_token' }
  }

  const cwd = deps.cwd || process.cwd()
  const execFileImpl = deps.execFileImpl || deps.execFile || nodeExecFile
  const env = {
    ...envSource,
    PATH: envSource.PATH || process.env.PATH,
    HOME: envSource.HOME || process.env.HOME,
    ...githubChildEnv(envSource),
  }
  const gh =
    deps.gh ||
    deps.ghPath ||
    (await findGhCommand({
      execFileImpl,
      env,
      cwd,
      ghCandidates: deps.ghCandidates || GH_CANDIDATES,
      logger,
    }))
  if (!gh) return { ok: false, reason: 'missing_gh_cli' }

  const repository =
    deps.repository || (await resolveRepository({ env, cwd, execFileImpl, logger }))
  if (!repository) return { ok: false, reason: 'missing_repository' }

  let matches
  try {
    matches = await listOpenIssuesWithMarker({
      gh,
      repository,
      marker: dedupeMarker(key),
      execFileImpl,
      env,
      cwd,
    })
  } catch (error) {
    logger.warn?.(`[ops-alert] gh issue list failed; resolve failed: ${error.message}`)
    return { ok: false, reason: 'issue_list_failed' }
  }

  const resolved = []
  for (const number of [...new Set(matches.map((match) => match.number))]) {
    if (comment) {
      try {
        await execFileText(
          execFileImpl,
          gh,
          ['issue', 'comment', String(number), '--body', String(comment), ...repoArgs(repository)],
          { cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 }
        )
      } catch (error) {
        logger.warn?.(`[ops-alert] gh issue comment failed; resolve failed: ${error.message}`)
        return { ok: false, reason: 'issue_comment_failed' }
      }
    }
    try {
      await execFileText(
        execFileImpl,
        gh,
        ['issue', 'close', String(number), ...repoArgs(repository)],
        { cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 }
      )
      resolved.push(number)
    } catch (error) {
      logger.warn?.(`[ops-alert] gh issue close failed; resolve failed: ${error.message}`)
      return { ok: false, reason: 'issue_close_failed' }
    }
  }
  return { ok: true, resolved }
}

/**
 * Send an ops alert through GitHub Issues.
 *
 * Same open issue dedupe key -> comment the existing issue instead of creating
 * another one. Alert sources choose monthly/day/commit granularity in the key.
 */
export async function notifyAlert(input, deps = {}) {
  const severity = cleanOneLine(input?.severity)
  if (!VALID_SEVERITIES.has(severity)) {
    throw new Error(`invalid ops alert severity: ${severity || '<empty>'}`)
  }

  const title = cleanOneLine(input?.title)
  if (!title) throw new Error('ops alert title is required')

  const now = deps.now || new Date()
  const { dedupeKey, fallbackDedupeKey, failureFingerprint } = resolveAlertDedupeKeys(input, {
    now,
  })
  if (!dedupeKey) throw new Error('ops alert dedupeKey is required')

  const envSource = deps.env || process.env
  // 與健康報告的 github-token lane 共用同一份解析，避免兩邊對「哪個變數算數」的認知漂移
  // （2026-08-23 就漂過一次：lane 收 GITHUB_TOKEN || GH_TOKEN，這裡只讀 GITHUB_TOKEN）。
  const githubToken = resolveGithubToken(envSource).gate
  const logger = deps.logger || console
  if (!githubToken) {
    logger.warn?.('[ops-alert] GITHUB_TOKEN is not set; notify skipped')
    return { skipped: true, reason: 'missing_github_token' }
  }

  const cwd = deps.cwd || process.cwd()
  const execFileImpl = deps.execFile || nodeExecFile
  const env = {
    ...envSource,
    PATH: envSource.PATH || process.env.PATH,
    HOME: envSource.HOME || process.env.HOME,
    // token / host 由 scripts/lib/github-token.mjs 統一決定：兩個變數同值、host pin 成 github.com、
    // enterprise 變數清空。這樣「健康報告驗過的那把」與「gh 實際用的那把」不可能分裂。
    ...githubChildEnv(envSource),
  }

  const gh =
    deps.ghPath ||
    (await findGhCommand({
      execFileImpl,
      env,
      cwd,
      ghCandidates: deps.ghCandidates || GH_CANDIDATES,
      logger,
    }))
  if (!gh) return { skipped: true, reason: 'missing_gh_cli' }

  const repository =
    deps.repository || (await resolveRepository({ env, cwd, execFileImpl, logger }))
  if (!repository) {
    logger.warn?.('[ops-alert] repository could not be resolved; gh will infer it from cwd')
  }

  const labels = uniqueLabels(['ops-alert', severity, ...(input.labels || [])])
  const normalizedInput = {
    ...input,
    title,
    severity,
    dedupeKey,
    fallbackDedupeKey,
    failureFingerprint,
    labels,
  }
  const issueTitle = formatTitle(normalizedInput)
  const marker = dedupeMarker(dedupeKey)
  let existing = await findDedupeIssue({
    gh,
    repository,
    marker,
    execFileImpl,
    env,
    cwd,
    logger,
  })
  if (!existing && fallbackDedupeKey && fallbackDedupeKey !== dedupeKey) {
    existing = await findDedupeIssue({
      gh,
      repository,
      marker: dedupeMarker(fallbackDedupeKey),
      execFileImpl,
      env,
      cwd,
      logger,
    })
  }
  if (existing?.skipped) return existing

  if (existing) {
    const commentBody = renderBody(normalizedInput, { now, comment: true })
    try {
      await execFileText(
        execFileImpl,
        gh,
        [
          'issue',
          'comment',
          String(existing.number),
          '--body',
          commentBody,
          ...repoArgs(repository),
        ],
        { cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 }
      )
      return {
        ok: true,
        action: 'commented',
        issueNumber: Number(existing.number),
        url: existing.url || null,
      }
    } catch (error) {
      logger.warn?.(`[ops-alert] gh issue comment failed; notify skipped: ${error.message}`)
      return { skipped: true, reason: 'issue_comment_failed' }
    }
  }

  const issueBody = renderBody(normalizedInput, { now })
  const createArgs = [
    'issue',
    'create',
    '--title',
    issueTitle,
    '--body',
    issueBody,
    ...labelArgs(labels),
    ...repoArgs(repository),
  ]

  try {
    const result = await execFileText(execFileImpl, gh, createArgs, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    })
    return { ok: true, action: 'created', url: cleanOneLine(result.stdout) || null }
  } catch (error) {
    logger.warn?.(`[ops-alert] gh issue create failed; notify skipped: ${error.message}`)
    return { skipped: true, reason: 'issue_create_failed' }
  }
}
