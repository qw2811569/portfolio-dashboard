import { createPendingDecisionsController } from './dashboard-pending-v5.js'
import { createRecentErrorsController } from './dashboard-recent-errors-v1.js'
import { createTasksController } from './dashboard-tasks-v1.js'

const AGENT_BRIDGE_BASE_URL = (() => {
  if (window.AGENT_BRIDGE_BASE_URL) return String(window.AGENT_BRIDGE_BASE_URL).replace(/\/$/, '')
  return window.location.pathname.startsWith('/agent-bridge/') ? '/agent-bridge' : ''
})()

const DASHBOARD_TOKEN_KEY = 'dashboard_token'
const DASHBOARD_TOKEN_AT_KEY = 'dashboard_token_at'
const DASHBOARD_TOKEN_EXPIRES_KEY = 'dashboard_token_expires_at'
const BRIDGE_AUTH_TOKEN_KEY = 'bridge_auth_token'
const POLL_INTERVAL_MS = 10_000
const OPS_POLL_INTERVAL_MS = 60_000
const DEFAULT_LOCAL_ACTIVITY_TTL_MS = 4 * 60 * 60 * 1000
const DASHBOARD_COOKIE_NAME = 'dashboard_token'

const state = {
  snapshot: null,
  bridgeStatus: null,
  opsSnapshot: null,
  progressMilestone: null,
  pollTimer: null,
  opsPollTimer: null,
  busyAction: null,
  revealDone: false,
}

const els = {
  deck: document.querySelector('[data-deck]'),
  sections: Array.from(document.querySelectorAll('[data-section]')),
  themeColorMeta: document.getElementById('themeColorMeta'),
  syncLabel: document.querySelector('[data-sync-label]'),
  shipPct: document.querySelector('[data-ship-pct]'),
  shipCount: document.querySelector('[data-ship-count]'),
  shipEta: document.querySelector('[data-ship-eta]'),
  shipEtaHint: document.querySelector('[data-ship-eta-hint]'),
  nextMilestone: document.querySelector('[data-next-milestone]'),
  nextMilestoneEta: document.querySelector('[data-next-milestone-eta]'),
  heroFocus: document.querySelector('[data-hero-focus]'),
  heroToday: document.querySelector('[data-hero-today]'),
  heroPending: document.querySelector('[data-hero-pending]'),
  claudePanel: document.querySelector('[data-claude-panel]'),
  claudeStatus: document.querySelector('[data-claude-status]'),
  claudeMessage: document.querySelector('[data-claude-message]'),
  claudeUpdated: document.querySelector('[data-claude-updated]'),
  claudeTtl: document.querySelector('[data-claude-ttl]'),
  focusStatus: document.querySelector('[data-focus-status]'),
  focusStatusHint: document.querySelector('[data-focus-status-hint]'),
  focusHeadline: document.querySelector('[data-focus-headline]'),
  focusSubhead: document.querySelector('[data-focus-subhead]'),
  focusFill: document.querySelector('[data-focus-fill]'),
  focusProgress: document.querySelector('[data-focus-progress]'),
  focusParallel: document.querySelector('[data-focus-parallel]'),
  focusMeta: document.querySelector('[data-focus-meta]'),
  focusDetail: document.querySelector('[data-focus-detail]'),
  sessionHint: document.querySelector('[data-session-hint]'),
  actionRow: document.querySelector('[data-action-row]'),
  actionButtons: Array.from(document.querySelectorAll('[data-action]')),
  weekSummary: document.querySelector('[data-week-summary]'),
  latestMeta: document.querySelector('[data-latest-meta]'),
  weekList: document.querySelector('[data-week-list]'),
  latestHash: document.querySelector('[data-latest-hash]'),
  latestMessage: document.querySelector('[data-latest-message]'),
  opsCards: {
    vmHealth: document.querySelector('[data-ops-card="vmHealth"]'),
    deploy: document.querySelector('[data-ops-card="deploy"]'),
    analysis: document.querySelector('[data-ops-card="analysis"]'),
    pending: document.querySelector('[data-ops-card="pending"]'),
    heartbeat: document.querySelector('[data-ops-card="heartbeat"]'),
    sourceHealth: document.querySelector('[data-ops-card="sourceHealth"]'),
  },
}

const pendingDecisions = createPendingDecisionsController({ apiFetch })
const recentErrors = createRecentErrorsController()
const tasksActivity = createTasksController({ bridgeAuthTokenKey: BRIDGE_AUTH_TOKEN_KEY })

function bridgeUrl(path) {
  const safePath = path.startsWith('/') ? path : `/${path}`
  return `${AGENT_BRIDGE_BASE_URL}${safePath}`
}

function clearDashboardAuth() {
  // R4 cookie-clobber fix — don't write to `document.cookie` from JS.
  // The login endpoint sets `dashboard_token` as `HttpOnly; SameSite=Lax;
  // Path=/`. JS attempting `document.cookie='...; Max-Age=0'` on an
  // HttpOnly cookie can produce a shadowing non-HttpOnly cookie at the
  // same path in some browsers (Safari empirically). Result: server
  // sees the JS-written empty cookie first, ignores the real HttpOnly
  // one, returns 401 → infinite login loop. R4: skip the `document.cookie`
  // write. The server-side cookie expires via `Max-Age=2592000` (30 days)
  // naturally, and explicit logout can rely on a dedicated logout endpoint.
  localStorage.removeItem(DASHBOARD_TOKEN_KEY)
  localStorage.removeItem(DASHBOARD_TOKEN_AT_KEY)
  localStorage.removeItem(DASHBOARD_TOKEN_EXPIRES_KEY)
}

function clearBridgeAuth() {
  localStorage.removeItem(BRIDGE_AUTH_TOKEN_KEY)
}

function clearAllAuth() {
  clearDashboardAuth()
  clearBridgeAuth()
}

function getDashboardToken() {
  // R4 — only return token if localStorage has it AND it's not expired.
  // Pre-R4 called `clearDashboardAuth()` here which clobbered the cookie.
  // Now we leave the cookie alone (server-side HttpOnly cookie remains
  // valid for 30 days). `apiFetch` will fall back to the cookie path
  // automatically if Bearer is missing — `credentials: 'same-origin'`
  // sends the cookie regardless. If THAT also 401s, the explicit
  // `redirectToLogin` path will clean up localStorage.
  const token = localStorage.getItem(DASHBOARD_TOKEN_KEY) || ''
  const expiresAt = Number(localStorage.getItem(DASHBOARD_TOKEN_EXPIRES_KEY) || '0')
  if (!token || !expiresAt || Date.now() >= expiresAt) {
    localStorage.removeItem(DASHBOARD_TOKEN_KEY)
    localStorage.removeItem(DASHBOARD_TOKEN_AT_KEY)
    localStorage.removeItem(DASHBOARD_TOKEN_EXPIRES_KEY)
    return ''
  }
  return token
}

function getBridgeToken() {
  return String(localStorage.getItem(BRIDGE_AUTH_TOKEN_KEY) || '').trim()
}

function getAuthContext() {
  const dashboardToken = getDashboardToken()
  if (dashboardToken) return { kind: 'dashboard', token: dashboardToken }
  const bridgeToken = getBridgeToken()
  if (bridgeToken) return { kind: 'bridge', token: bridgeToken }
  return null
}

function redirectToLogin() {
  clearAllAuth()
  const loginUrl = bridgeUrl('/login.html')
  if (window.location.pathname !== loginUrl) window.location.replace(loginUrl)
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {})
  const auth = getAuthContext()
  if (auth?.token) headers.set('Authorization', `Bearer ${auth.token}`)
  const bridgeToken = getBridgeToken()
  if (bridgeToken && auth?.kind === 'dashboard') headers.set('X-Bridge-Token', bridgeToken)
  // R4 — explicitly request cookie attach so the server-side HttpOnly
  // dashboard_token works as a fallback when localStorage is empty
  // (private mode / cleared / Safari clobber edge case). `same-origin`
  // is the implicit default but stating it is defence-in-depth against
  // future code that might switch to `omit`.
  const response = await fetch(path.startsWith('http') ? path : bridgeUrl(path), {
    credentials: 'same-origin',
    ...options,
    headers,
  })
  if (response.status === 401) {
    redirectToLogin()
    throw new Error('Dashboard auth expired')
  }
  return response
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatRelativeTime(value) {
  const ts = typeof value === 'number' ? value : Date.parse(value || '')
  if (!Number.isFinite(ts)) return '剛剛'
  const diff = Date.now() - ts
  if (diff < 30_000) return '剛剛'
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分前`
  if (diff < 86_400_000) return `${Math.max(1, Math.round(diff / 3_600_000))} 小時前`
  return `${Math.max(1, Math.round(diff / 86_400_000))} 天前`
}

function formatTime(value) {
  const date = new Date(value || Date.now())
  if (Number.isNaN(date.getTime())) return '剛剛'
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function formatMonthDay(value) {
  const date = new Date(value || Date.now())
  if (Number.isNaN(date.getTime())) return '今天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function formatTtlLabel(value) {
  const ttlMs = Number(value)
  const safeTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_LOCAL_ACTIVITY_TTL_MS
  const hours = safeTtlMs / 3_600_000
  return Number.isInteger(hours) ? `${hours}h` : `${Math.round(hours * 10) / 10}h`
}

function formatNumber(value) {
  const num = Number(value)
  return Number.isFinite(num) ? String(num) : '0'
}

function truncateText(text, maxLength) {
  const value = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
  if (!value) return ''
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength - 1)}…`
}

function opsStatusIcon(status) {
  if (status === 'healthy' || status === 'active') return '✅'
  if (status === 'down') return '❌'
  if (
    status === 'not-configured' ||
    status === 'not-deployed' ||
    status === 'not-tracked' ||
    status === 'info'
  ) {
    return '⏸'
  }
  return '⚠️'
}

function normalizeOpsStatus(status) {
  const value = String(status || '').trim()
  return [
    'healthy',
    'down',
    'degraded',
    'not-configured',
    'not-deployed',
    'not-tracked',
    'info',
  ].includes(value)
    ? value
    : 'degraded'
}

function formatOpsUpdated(value) {
  if (!value) return 'updated --'
  return `updated ${formatRelativeTime(value)}`
}

function formatUptime(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value)) return 'no uptime'
  if (value < 90) return `${Math.max(0, Math.round(value))}s up`
  if (value < 3_600) return `${Math.round(value / 60)}m up`
  if (value < 86_400) return `${Math.round(value / 3_600)}h up`
  return `${Math.round(value / 86_400)}d up`
}

function formatShortSha(value) {
  const text = String(value || '').trim()
  return text ? text.slice(0, 7) : 'unknown'
}

function formatMaybeTime(value) {
  return value ? formatRelativeTime(value) : 'never'
}

function formatMaybeClock(value) {
  return value ? formatTime(value) : '--:--'
}

function formatDurationMs(value) {
  const ms = Number(value)
  if (!Number.isFinite(ms)) return 'no duration'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${Math.round(ms / 100) / 10}s`
}

function formatResponseMs(value) {
  const ms = Number(value)
  return Number.isFinite(ms) ? `${Math.round(ms)}ms` : '--ms'
}

function formatMemoryMB(value) {
  const mb = Number(value)
  return Number.isFinite(mb) ? `${Math.round(mb)}MB` : '--MB'
}

function formatRunStatus(value) {
  const status = String(value || 'unknown')
  if (status === 'not-configured') return 'not configured'
  if (status === 'not-tracked') return 'not tracked'
  if (status === 'fail') return 'fail'
  if (status === 'partial') return 'partial'
  if (status === 'success') return 'success'
  return 'unknown'
}

function formatElapsedEnglish(value) {
  const ts = typeof value === 'number' ? value : Date.parse(value || '')
  if (!Number.isFinite(ts)) return 'unknown ago'
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))} sec ago`
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} min ago`
  if (diff < 86_400_000) return `${Math.max(1, Math.round(diff / 3_600_000))} hr ago`
  return `${Math.max(1, Math.round(diff / 86_400_000))} day ago`
}

function findById(items, id) {
  return Array.isArray(items) ? items.find((item) => item?.id === id) || null : null
}

function formatCommitDetail(commit) {
  const parts = [
    truncateText(commit?.subject || 'no subject', 34),
    commit?.author || '',
    commit?.committedAt ? formatMaybeTime(commit.committedAt) : '',
  ].filter(Boolean)
  return parts.join(' · ') || 'unknown'
}

function formatDecisionSubject(value) {
  return truncateText(value || 'no subject', 44) || 'no subject'
}

function formatMainComparison(deploy) {
  if (!deploy?.mainHead || !deploy?.localHead) return 'main unknown'
  return deploy.mainEqualsJcvDev ? '== main' : '!= main'
}

function renderOpsLines(lines) {
  return lines
    .map((line) => {
      const left = typeof line === 'string' ? line : line?.left
      const right = typeof line === 'string' ? '' : line?.right
      return [
        '<div class="ops-line">',
        `<span>${escapeHtml(left || '')}</span>`,
        right ? `<strong>${escapeHtml(right)}</strong>` : '',
        '</div>',
      ].join('')
    })
    .join('')
}

function numberOrZero(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0
}

function setOpsCard(card, { title, status, lines, meta, bodyHtml = '' }) {
  if (!card) return
  const normalizedStatus = normalizeOpsStatus(status)
  card.classList.remove('is-loading')
  card.dataset.status = normalizedStatus
  card.innerHTML = [
    '<div class="ops-card-head">',
    `<p class="ops-card-title">${escapeHtml(title)}</p>`,
    `<span class="ops-icon">${opsStatusIcon(normalizedStatus)}</span>`,
    '</div>',
    `<div class="ops-card-main">${bodyHtml || renderOpsLines(lines || [])}</div>`,
    `<p class="ops-meta">${escapeHtml(meta || '')}</p>`,
  ].join('')
}

function renderOpsVmHealth(card, vmHealth) {
  const hosts = Array.isArray(vmHealth?.hosts) ? vmHealth.hosts : []
  const lines = hosts.length
    ? hosts.flatMap((host) => {
        const bridgePm2 = host?.pm2?.bridge || {}
        const pm2NotDeployed = host?.pm2?.status === 'not-deployed'
        const api = findById(host.services, 'jcv-api')
        const webhook = findById(host.services, 'jcv-deploy-webhook')
        const rows = [
          {
            left: `${host.icon || opsStatusIcon(host.status)} ${host.label || host.id} bridge`,
            right: `${host.httpStatus || '--'} · ${formatResponseMs(host.responseTimeMs)}`,
          },
          {
            left: `${api?.icon || opsStatusIcon(api?.status)} jcv-api /healthz`,
            right: `${api?.httpStatus || '--'} · ${formatResponseMs(api?.responseTimeMs)}`,
          },
        ]
        if (pm2NotDeployed) {
          rows.push({
            left: `${host.pm2?.icon || opsStatusIcon('not-deployed')} pm2-stats not yet deployed`,
            right: 'info',
          })
          return rows
        }
        rows.push(
          {
            left: 'pm2 agent-bridge',
            right: `${formatUptime(bridgePm2.uptimeSeconds)} · ${formatMemoryMB(bridgePm2.memoryMB)} · r${bridgePm2.restarts ?? '--'}`,
          },
          {
            left: `${webhook?.icon || opsStatusIcon(webhook?.status)} webhook /healthz`,
            right: `${webhook?.httpStatus || '--'} · ${formatResponseMs(webhook?.responseTimeMs)}`,
          },
          {
            left: 'last bridge restart',
            right: host.bridgeRestartAt ? formatMaybeTime(host.bridgeRestartAt) : 'unknown',
          }
        )
        return rows
      })
    : [{ left: '❌ health feed unavailable', right: 'fail' }]
  setOpsCard(card, {
    title: 'VM Health',
    status: vmHealth?.status || 'down',
    lines,
    meta: formatOpsUpdated(vmHealth?.updatedAt),
  })
}

function renderOpsDeploy(card, deploy) {
  const rawBehindBy = deploy?.behindBy
  const behindBy = Number(rawBehindBy)
  const hasBehindBy = rawBehindBy !== null && rawBehindBy !== undefined && Number.isFinite(behindBy)
  const mainCommit = deploy?.mainCommit || null
  const localCommit = deploy?.jcvDevCommit || deploy?.localCommit || null
  const lastDelivery = deploy?.lastWebhookDelivery || deploy?.latestWebhookDeploy || null
  const diffLines = deploy?.githubHint
    ? [{ left: deploy.githubHint, right: 'set env' }]
    : hasBehindBy && behindBy > 0
      ? [
          { left: `${behindBy} commits behind main`, right: deploy?.compareStatus || 'diff' },
          ...(Array.isArray(deploy?.behindCommits) ? deploy.behindCommits : []).map((commit) => ({
            left: `${formatShortSha(commit.sha)} ${truncateText(commit.subject || '', 46)}`,
            right: commit.committedAt ? formatMaybeTime(commit.committedAt) : '',
          })),
        ]
      : [
          {
            left: hasBehindBy ? 'jcv-dev matches main' : 'diff unknown',
            right: hasBehindBy ? 'in sync' : 'unknown',
          },
        ]
  const githubNoteLines = deploy?.githubNote
    ? [{ left: `GitHub ${deploy.githubNote}`, right: 'info' }]
    : []
  const webhookLabel = deploy?.webhookError
    ? 'webhook unavailable'
    : deploy?.webhookEmptyState === 'no-record-since-restart'
      ? 'webhook no record since restart'
      : `webhook ${formatMaybeTime(deploy?.lastWebhookDeployAt)}`
  setOpsCard(card, {
    title: 'Webhook / Deploy',
    status: deploy?.status || 'down',
    lines: [
      {
        left: `main ${formatShortSha(mainCommit?.sha || deploy?.mainHead)}`,
        right: mainCommit ? formatCommitDetail(mainCommit) : 'unknown',
      },
      {
        left: `jcv-dev ${formatShortSha(localCommit?.sha || deploy?.localHead)}`,
        right: `${formatMainComparison(deploy)} · ${formatCommitDetail(localCommit)}`,
      },
      ...diffLines,
      ...githubNoteLines,
      {
        left: webhookLabel,
        right: lastDelivery
          ? `${lastDelivery.outcome || deploy?.webhookStatus || 'unknown'} · ${formatDurationMs(lastDelivery.durationMs)}`
          : deploy?.webhookStatus || 'unknown',
      },
    ],
    meta: deploy?.mainHead
      ? `main ${formatShortSha(deploy.mainHead)} · ${formatOpsUpdated(deploy.updatedAt)}`
      : formatOpsUpdated(deploy?.updatedAt),
  })
}

function renderOpsAnalysis(card, analysis) {
  const runs = Array.isArray(analysis?.runs) ? analysis.runs : []
  const lines = runs.length
    ? runs.map((run) => ({
        left: `${run.icon || opsStatusIcon(run.status)} ${run.label || run.id} · next ${formatMaybeTime(run.nextDueAt)}`,
        right:
          run.status === 'not-configured'
            ? '⏸ not configured'
            : run.status === 'not-tracked'
              ? 'not tracked'
              : `${formatRunStatus(run.runStatus)} · ${formatMaybeTime(run.lastRunAt || run.lastSuccessAt)}`,
      }))
    : [{ left: '❌ analysis feed unavailable', right: 'fail' }]
  setOpsCard(card, {
    title: 'Latest Analysis Runs',
    status: analysis?.status || 'down',
    lines,
    meta: formatOpsUpdated(analysis?.updatedAt),
  })
}

function renderOpsPending(card, pending) {
  const rawCount = pending?.count
  const count = Number(rawCount)
  const hasCount = rawCount !== null && rawCount !== undefined && Number.isFinite(count)
  const pendingItems = Array.isArray(pending?.decisions) ? pending.decisions : []
  const recentAnswered = Array.isArray(pending?.recentAnswered) ? pending.recentAnswered : []
  const lines =
    hasCount && count > 0
      ? [
          {
            left: `${count} pending`,
            right: pending?.oldestCreatedAt
              ? `oldest ${formatMaybeTime(pending.oldestCreatedAt)}`
              : '',
          },
          ...pendingItems.slice(0, 3).map((decision) => ({
            left: `${formatMaybeTime(decision.createdAt)} · ${formatDecisionSubject(decision.subject)}`,
            right: decision.askedBy || '',
          })),
        ]
      : [
          { left: '0 pending · Recent 3 answered', right: 'clear' },
          ...(recentAnswered.length
            ? recentAnswered.map((decision) => ({
                left: `${formatMaybeTime(decision.answeredAt || decision.createdAt)} · ${formatDecisionSubject(decision.subject)}`,
                right: decision.answeredBy ? `by ${decision.answeredBy}` : 'by --',
              }))
            : [{ left: 'no answered history in store', right: 'TODO' }]),
        ]
  setOpsCard(card, {
    title: 'Pending Decisions',
    status: pending?.status || 'down',
    lines,
    meta: formatOpsUpdated(pending?.updatedAt),
  })
}

export function buildHeartbeatLines(agents) {
  if (!agents.length) return [{ left: '❌ heartbeat unavailable', right: 'fail' }]
  return agents.flatMap((agent) => {
    const heading = {
      left: `${agent.icon || opsStatusIcon(agent.status)} ${agent.label || agent.id}`,
      right:
        agent.status === 'not-configured'
          ? '未配置 · 看 HOOKS-INSTALL.md'
          : agent.status === 'stale'
            ? `stale since ${formatMaybeClock(agent.staleSinceAt)}`
            : agent.activityStatus || 'active',
    }
    if (agent.status === 'not-configured') return [heading]
    return [
      heading,
      {
        left:
          agent.status === 'active'
            ? truncateText(
                `${formatMaybeClock(agent.lastActivityAt)} · ${formatElapsedEnglish(agent.lastActivityAt)}${agent.message ? ` · ${agent.message}` : ''}`,
                80
              )
            : truncateText(agent.message || 'stale heartbeat', 80),
        right: agent.host || '',
      },
    ]
  })
}

function renderOpsHeartbeat(card, heartbeat) {
  const agents = Array.isArray(heartbeat?.agents) ? heartbeat.agents : []
  const lines = buildHeartbeatLines(agents)
  setOpsCard(card, {
    title: 'AI Heartbeat',
    status: heartbeat?.status || 'down',
    lines,
    meta: heartbeat?.ttlMs
      ? `stale after ${formatTtlLabel(heartbeat.ttlMs)} · ${formatOpsUpdated(heartbeat.updatedAt)}`
      : formatOpsUpdated(heartbeat?.updatedAt),
  })
}

function buildSourceHealthMuteTargets(summary) {
  const seen = new Set()
  const targets = []
  const pushTarget = ({ source, reason, dataset }) => {
    const normalizedReason = String(reason || '').trim()
    if (!normalizedReason) return
    const normalizedSource = String(source || '').trim()
    const normalizedDataset = String(dataset || '').trim()
    const key = `${normalizedSource}\u0000${normalizedReason}\u0000${normalizedDataset}`
    if (seen.has(key)) return
    seen.add(key)
    targets.push({
      source: normalizedSource,
      reason: normalizedReason,
      dataset: normalizedDataset,
    })
  }

  for (const event of Array.isArray(summary?.topEvents) ? summary.topEvents : []) {
    if (event?.muted) continue
    pushTarget(event)
  }

  if (!targets.length) {
    for (const source of Array.isArray(summary?.alarmSources) ? summary.alarmSources : []) {
      for (const reason of Array.isArray(source?.topReasons) ? source.topReasons : []) {
        pushTarget({
          source: source.source,
          reason: reason.reason,
          dataset: '',
        })
      }
    }
  }

  return targets.slice(0, 3)
}

function renderSourceHealthMuteRows(summary) {
  const targets = buildSourceHealthMuteTargets(summary)
  if (!targets.length) return ''

  return targets
    .map((target) => {
      const scope = [target.source || 'all', target.reason, target.dataset]
        .filter(Boolean)
        .join(' · ')
      return [
        '<div class="ops-mute-row">',
        `<span>${escapeHtml(truncateText(scope, 46))}</span>`,
        '<button type="button"',
        ' data-silent-mute',
        ` data-source="${escapeHtml(target.source)}"`,
        ` data-reason="${escapeHtml(target.reason)}"`,
        ` data-dataset="${escapeHtml(target.dataset)}"`,
        '>忽略24h</button>',
        '</div>',
      ].join('')
    })
    .join('')
}

function renderOpsSourceHealth(card, sourceHealth) {
  const summary = sourceHealth?.summary || {}
  const alarmEntries = numberOrZero(sourceHealth?.alarmEntries ?? summary.alarmEntries)
  const mutedEntries = numberOrZero(sourceHealth?.mutedEntries ?? summary.mutedEntries)
  const totalEntries = numberOrZero(sourceHealth?.totalEntries ?? summary.totalEntries)
  const mutes = Array.isArray(summary?.mutes) ? summary.mutes : []
  const alarmSources = Array.isArray(summary?.alarmSources) ? summary.alarmSources : []
  const sourceLine = alarmSources.length
    ? alarmSources
        .slice(0, 2)
        .map((source) => `${source.label || source.source} ${formatNumber(source.count)}`)
        .join(' · ')
    : 'no active source alarms'
  const muteRows = renderSourceHealthMuteRows(summary)

  setOpsCard(card, {
    title: 'Source Health',
    status: sourceHealth?.status || (alarmEntries > 0 ? 'degraded' : 'healthy'),
    bodyHtml:
      renderOpsLines([
        { left: `${alarmEntries} alarm entries`, right: `${totalEntries} raw` },
        { left: `${mutedEntries} muted`, right: `${mutes.length} active mutes` },
        { left: sourceLine, right: alarmEntries > 0 ? 'triage' : 'clear' },
      ]) + muteRows,
    meta: summary?.date
      ? `${summary.date} · ${formatOpsUpdated(sourceHealth?.updatedAt || summary.generatedAt)}`
      : formatOpsUpdated(sourceHealth?.updatedAt),
  })
}

function renderOpsSnapshot(snapshot) {
  renderOpsVmHealth(els.opsCards.vmHealth, snapshot?.vmHealth)
  renderOpsDeploy(els.opsCards.deploy, snapshot?.deploy)
  renderOpsAnalysis(els.opsCards.analysis, snapshot?.analysis)
  renderOpsPending(els.opsCards.pending, snapshot?.pending)
  renderOpsHeartbeat(els.opsCards.heartbeat, snapshot?.heartbeat)
  renderOpsSourceHealth(els.opsCards.sourceHealth, snapshot?.sourceHealth)
}

function renderOpsError(error) {
  const fallback = {
    status: 'down',
    updatedAt: Date.now(),
  }
  const message = error?.message || 'ops snapshot unavailable'
  for (const [key, card] of Object.entries(els.opsCards)) {
    setOpsCard(card, {
      title:
        key === 'vmHealth'
          ? 'VM Health'
          : key === 'deploy'
            ? 'Webhook / Deploy'
            : key === 'analysis'
              ? 'Latest Analysis Runs'
              : key === 'pending'
                ? 'Pending Decisions'
                : key === 'heartbeat'
                  ? 'AI Heartbeat'
                  : 'Source Health',
      status: 'down',
      lines: [{ left: `❌ ${message}`, right: 'fail' }],
      meta: formatOpsUpdated(fallback.updatedAt),
    })
  }
  state.opsSnapshot = {
    vmHealth: fallback,
    deploy: fallback,
    analysis: fallback,
    pending: fallback,
    heartbeat: fallback,
    sourceHealth: fallback,
  }
}

function countOpsAlerts(snapshot) {
  if (!snapshot) return 0
  return ['vmHealth', 'deploy', 'analysis', 'pending', 'heartbeat', 'sourceHealth']
    .map((key) => snapshot?.[key]?.status)
    .filter((status) => status === 'down').length
}

function updateDocumentTitle() {
  const base = state.snapshot
    ? `${formatWholePercent(state.snapshot)} · ${localizeFocusHeadline(state.snapshot?.focus?.headline || 'CODEX')}`
    : 'Codex Dashboard'
  const alerts = countOpsAlerts(state.opsSnapshot)
  document.title = alerts > 0 ? `(${alerts} alert) ${base}` : base
}

function formatWholePercent(snapshot) {
  const direct = Number(snapshot?.today?.pct)
  if (Number.isFinite(direct)) return `${Math.round(direct)}%`
  const shipPct = Number(snapshot?.shipBefore?.pct)
  if (Number.isFinite(shipPct)) return `${Math.round(shipPct * 100)}%`
  return '0%'
}

function formatPrecisePercent(snapshot) {
  const label = String(snapshot?.shipBefore?.pctLabel || '').trim()
  if (label) return label
  return formatWholePercent(snapshot)
}

function formatTargetLabel(value) {
  const label = String(value || '').trim()
  if (!label) return 'CODEX'
  if (/^bridge$/i.test(label)) return 'CODEX'
  return label.toUpperCase()
}

function localizeDurationToken(token) {
  const value = String(token || '').trim()
  if (!value) return ''
  const parts = []
  const hourMatch = value.match(/(\d+)\s*h/i)
  const minuteMatch = value.match(/(\d+)\s*m/i)
  const secondMatch = value.match(/(\d+)\s*s/i)
  if (hourMatch) parts.push(`${hourMatch[1]}小時`)
  if (minuteMatch) parts.push(`${minuteMatch[1]}分`)
  if (secondMatch) parts.push(`${secondMatch[1]}秒`)
  return parts.join('') || value
}

function localizeShipLabel(label) {
  const value = String(label || '').trim()
  if (!value || /^ship-before$/i.test(value)) return 'SHIP-BEFORE'
  return value
}

function localizeFocusHeadline(value) {
  const text = String(value || '').trim()
  if (!text || /^standby$/i.test(text) || /^quiet mode$/i.test(text)) return 'STANDBY'
  return text
}

function localizeStatusLabel(value) {
  const raw = String(value || '').trim()
  if (!raw || /^bridge idle$/i.test(raw)) return 'CODEX idle'
  return raw
}

function localizeLaneCount(value) {
  const match = String(value || '').match(/(\d+)/)
  return `${match?.[1] || '0'} lanes`
}

function localizeStatusMeta(value) {
  const text = String(value || '').trim()
  if (!text || /^waiting$/i.test(text)) return 'waiting'
  return text
}

function buildShipEtaHint(etaDays) {
  return Number.isFinite(etaDays) ? `剩 ${etaDays} 天` : '時程待定'
}

function buildFocusStatusHint(value) {
  const text = String(value || '').trim()
  if (!text || /^bridge idle$/i.test(text)) return '目前待命 · 等新任務'
  return ''
}

function findClaudeActivity(localActivity) {
  if (Array.isArray(localActivity)) {
    return localActivity.find((entry) => entry?.agent === 'Claude-Code') || null
  }
  if (localActivity && typeof localActivity === 'object') {
    return localActivity['Claude-Code'] || localActivity['Claude Code'] || null
  }
  return null
}

function normalizeClaudeStatus(value) {
  const status = String(value || '').trim()
  if (!status) return 'UNKNOWN'
  return status.replace(/[_-]+/g, ' ').toUpperCase()
}

function renderClaudeStatus(statusPayload) {
  if (!els.claudePanel) return
  const ttlMs = Number(statusPayload?.localActivityTtlMs) || DEFAULT_LOCAL_ACTIVITY_TTL_MS
  const ttlLabel = formatTtlLabel(ttlMs)
  const entry = findClaudeActivity(statusPayload?.localActivity)
  const timestamp = Number(entry?.timestamp)
  const ageMs = Number.isFinite(timestamp) ? Date.now() - timestamp : Number.POSITIVE_INFINITY
  const isLive = Boolean(entry) && Number.isFinite(timestamp) && ageMs < ttlMs

  els.claudePanel.dataset.state = isLive ? 'live' : 'stale'
  if (els.claudeStatus) {
    els.claudeStatus.textContent = isLive ? normalizeClaudeStatus(entry.status) : 'DISCONNECTED'
  }
  if (els.claudeMessage) {
    els.claudeMessage.textContent = isLive
      ? truncateText(entry.message || 'Claude Code heartbeat received', 160)
      : 'no heartbeat / disconnected'
  }
  if (els.claudeUpdated) {
    els.claudeUpdated.textContent = isLive
      ? `updated ${formatRelativeTime(timestamp)}${entry.host ? ` · ${entry.host}` : ''}`
      : entry?.timestamp
        ? `stale · last heartbeat ${formatRelativeTime(timestamp)}`
        : 'no heartbeat yet'
  }
  if (els.claudeTtl) {
    els.claudeTtl.textContent = isLive
      ? `live · TTL ${ttlLabel}`
      : `TTL stale warning · ${ttlLabel}`
  }
}

function formatMilestoneLabel(value) {
  const text = String(value || '').trim()
  return text || '運作正常'
}

function formatMilestoneEta(value) {
  const text = String(value || '').trim()
  if (!text) return '目前進度穩定'
  if (/^(預計|ETA)/i.test(text)) return text
  return `預計 ${text}`
}

async function readProgressMilestone() {
  const url = new URL('/portfolio-report/progress.json', window.location.origin)
  url.searchParams.set('ts', String(Date.now()))
  try {
    const response = await fetch(url.toString(), { cache: 'no-store' })
    if (!response.ok) return null
    const data = await response.json()
    const label = String(data?.currentLayer || '').trim()
    const eta = String(data?.nextLayerEta || '').trim()
    if (!label && !eta) return null
    return {
      label: formatMilestoneLabel(label),
      eta: formatMilestoneEta(eta),
    }
  } catch {
    return null
  }
}

function pickPreferredSessionId(snapshot) {
  const sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : []
  const composer = snapshot?.composer?.sessionId
  if (composer && sessions.some((session) => session.id === composer)) return composer
  const recommended = snapshot?.activeTask?.recommendedSessionId
  if (recommended && sessions.some((session) => session.id === recommended)) return recommended
  return sessions[0]?.id || ''
}

function buildHeroActionMessage(action, snapshot) {
  const title = snapshot?.activeTask?.title || '目前這條 task'
  if (action === 'approve') {
    return `請把「${title}」整理成送審版本。回報 changedFiles、驗證結果、已知風險與下一步。不要 commit。`
  }
  return `先別送審，繼續推進「${title}」的下一個最小安全步。完成後回報 verify、risks、nextStep。不要 commit。`
}

async function sendMessageToSession(sessionId, text) {
  const response = await apiFetch('/api/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, text }),
  })
  const data = await response.json()
  if (!response.ok || !data?.ok) throw new Error('送出失敗')
  return data
}

function setActionButtons(snapshot) {
  const sessionId = pickPreferredSessionId(snapshot)
  const hasSession = Boolean(sessionId)
  for (const button of els.actionButtons) {
    const action = button.dataset.action || 'continue'
    const allowsWakeFallback = action === 'continue'
    button.disabled = state.busyAction !== null || (!hasSession && !allowsWakeFallback)
  }
  if (els.sessionHint) {
    els.sessionHint.textContent = hasSession
      ? `現在可直接交代 · ${formatTargetLabel(snapshot?.composer?.targetLabel)}`
      : '叫 Codex 開新任務'
  }
}

async function handleAction(action) {
  // Codex R2 #3 — when no snapshot is loaded, the action buttons were
  // visible (HTML markup) but click silently no-op'd. R3: navigate to
  // wake/login as a safe fallback so the primary CTA is never a dead
  // click. Wake page either resumes a session OR routes to login.
  if (!state.snapshot) {
    window.location.assign(bridgeUrl('/dashboard/wake.html'))
    return
  }
  const sessionId = pickPreferredSessionId(state.snapshot)
  if (!sessionId) {
    if (action === 'continue') {
      window.location.assign(bridgeUrl('/dashboard/wake.html'))
    }
    return
  }
  state.busyAction = action
  setActionButtons(state.snapshot)
  try {
    await sendMessageToSession(sessionId, buildHeroActionMessage(action, state.snapshot))
    if (els.sessionHint) {
      els.sessionHint.textContent = action === 'approve' ? '已送出送審指示' : '已送出繼續推進指示'
    }
  } catch (error) {
    if (els.sessionHint) els.sessionHint.textContent = error?.message || '送出失敗'
  } finally {
    state.busyAction = null
    setActionButtons(state.snapshot)
  }
}

async function handleSilentDropMute(button) {
  const reason = String(button?.dataset?.reason || '').trim()
  if (!reason) return

  const originalText = button.textContent
  button.disabled = true
  button.textContent = '處理'

  try {
    const payload = {
      source: String(button.dataset.source || '').trim() || undefined,
      reason,
      dataset: String(button.dataset.dataset || '').trim() || undefined,
      durationMs: 24 * 60 * 60 * 1000,
    }
    const response = await apiFetch('/api/silent-drop-mute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || data?.ok === false) {
      throw new Error(data?.error || 'silent drop mute failed')
    }
    await refreshOpsSnapshot({ force: true })
  } catch (error) {
    console.error('silent drop mute error', error)
    button.disabled = false
    button.textContent = '失敗'
    window.setTimeout(() => {
      if (!button.isConnected) return
      button.textContent = originalText
    }, 1800)
  }
}

function setThemeFromSection(index) {
  const activeSection = els.sections[index]
  const theme = activeSection?.dataset.theme
  if (theme && els.themeColorMeta) els.themeColorMeta.setAttribute('content', theme)
}

function formatWeekdayName(dateString) {
  const date = new Date(`${dateString}T12:00:00`)
  if (Number.isNaN(date.getTime())) return '--'
  return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(date).toUpperCase()
}

function renderHero(snapshot) {
  if (els.syncLabel) {
    els.syncLabel.textContent = `${formatMonthDay(snapshot?.generatedAt)} · 即時狀態`
  }
  if (els.shipPct) els.shipPct.textContent = formatWholePercent(snapshot)
  if (els.shipCount) {
    els.shipCount.textContent = localizeShipLabel(snapshot?.shipBefore?.label)
  }
  if (els.shipEta) {
    const etaDays = Number(snapshot?.shipBefore?.etaDays)
    els.shipEta.textContent = Number.isFinite(etaDays) ? 'TIME LEFT' : 'ETA PENDING'
    if (els.shipEtaHint) els.shipEtaHint.textContent = buildShipEtaHint(etaDays)
  }
  if (els.nextMilestone) {
    els.nextMilestone.textContent = formatMilestoneLabel(state.progressMilestone?.label)
  }
  if (els.nextMilestoneEta) {
    els.nextMilestoneEta.textContent = formatMilestoneEta(state.progressMilestone?.eta)
  }
  if (els.heroFocus) els.heroFocus.textContent = localizeFocusHeadline(snapshot?.focus?.headline)
  if (els.heroToday) els.heroToday.textContent = `${formatNumber(snapshot?.today?.commits)} commits`
  if (els.heroPending)
    els.heroPending.textContent = `${formatNumber(snapshot?.today?.pendingPush)} pending`
}

function renderFocus(snapshot) {
  const focus = snapshot?.focus || {}
  const shipPct = Number(snapshot?.shipBefore?.pct) || 0
  if (els.focusStatus) {
    els.focusStatus.textContent = localizeStatusLabel(focus.statusLabel)
  }
  if (els.focusStatusHint) {
    els.focusStatusHint.textContent = buildFocusStatusHint(focus.statusLabel)
  }
  if (els.focusHeadline) {
    els.focusHeadline.textContent = localizeFocusHeadline(focus.headline)
  }
  if (els.focusSubhead) {
    els.focusSubhead.textContent =
      focus.subhead === 'Waiting for the next lane.' ? '等下一條路' : focus.subhead || '等下一條路'
  }
  if (els.focusFill) {
    els.focusFill.style.width = `${Math.max(0, Math.min(shipPct * 100, 100))}%`
  }
  if (els.focusProgress) {
    els.focusProgress.textContent = formatPrecisePercent(snapshot)
  }
  if (els.focusParallel) {
    els.focusParallel.textContent = localizeLaneCount(focus.parallelLabel)
  }
  if (els.focusMeta) {
    els.focusMeta.textContent = localizeStatusMeta(focus.statusMeta)
  }
  if (els.focusDetail) {
    els.focusDetail.textContent = truncateText(
      focus.detail === 'Bridge is ready for the next task.'
        ? 'Codex 準備好接下一件事'
        : focus.detail || snapshot?.activeTask?.summary || 'Codex 準備好接下一件事',
      100
    )
  }
  setActionButtons(snapshot)
}

function renderWeek(snapshot) {
  const entries = Array.isArray(snapshot?.commitBars) ? [...snapshot.commitBars].reverse() : []
  const latestCommit = snapshot?.posterRecentCommits?.[0] || snapshot?.recentCommits?.[0] || null
  const peak = Math.max(...entries.map((entry) => Number(entry.count) || 0), 1)
  if (els.weekSummary) {
    const peakCount = formatNumber(snapshot?.commitChart?.peak ?? peak)
    els.weekSummary.textContent = `${formatNumber(snapshot?.today?.commits)} today · peak ${peakCount}`
  }
  if (!entries.length) {
    if (els.weekList) els.weekList.innerHTML = ''
  } else if (els.weekList) {
    els.weekList.innerHTML = entries
      .map((entry, index) => {
        const width = entry.count > 0 ? Math.max((entry.count / peak) * 100, 6) : 0
        const opacity = Math.max(0.26, 1 - index * 0.11)
        const classNames = ['week-row']
        if (entry.isToday) classNames.push('is-today')
        if (Number(entry.count) === 0) classNames.push('is-quiet')
        return [
          `<div class="${classNames.join(' ')}" style="--row-opacity:${opacity};--fill:${width}%">`,
          '<div class="week-line">',
          `<span class="week-name">${escapeHtml(formatWeekdayName(entry.date))}</span>`,
          `<span class="week-count">${escapeHtml(String(entry.count).padStart(2, '0'))}</span>`,
          '</div>',
          '<div class="week-track"><span></span></div>',
          '</div>',
        ].join('')
      })
      .join('')
  }
  if (els.latestHash) {
    els.latestHash.textContent = (
      latestCommit?.shortHash ||
      String(latestCommit?.hash || '----').slice(0, 4) ||
      '----'
    ).toUpperCase()
  }
  if (els.latestMessage) {
    els.latestMessage.textContent = truncateText(latestCommit?.message || '最近沒有送出', 34)
  }
  if (els.latestMeta) {
    els.latestMeta.textContent = 'Latest commit'
  }
}

function renderAll() {
  renderHero(state.snapshot)
  renderClaudeStatus(state.bridgeStatus)
  renderFocus(state.snapshot)
  renderWeek(state.snapshot)
  updateDocumentTitle()
  // Reveal handled by `revealDashboardOnce()` — keep this idempotent
  // call so legacy paths that invoke `renderAll` directly still flip
  // the opacity gate.
  revealDashboardOnce()
}

function revealDashboardOnce() {
  // Agent Bridge UX R1 (Qwen RC-6 fix) — `body:not(.is-ready)` keeps
  // `.section-shell > *` at `opacity: 0`. Pre-fix: if `refreshSnapshot`
  // threw (e.g. 401 with no token), `renderAll` was never called and
  // `is-ready` never set → permanent blank dashboard. Now we reveal
  // unconditionally so error states are visible.
  if (!state.revealDone) {
    state.revealDone = true
    window.requestAnimationFrame(() => document.body.classList.add('is-ready'))
  }
}

// Resolve a server-emitted error message from a non-ok JSON body.
// Per Codex R1 finding #1: `response.ok === false` → wrapped value
// has `ok: false` + `data` (the parsed body). Try `data.error`,
// `data.message`, `data.reason`, fall back to the brief default.
function pickServerErrorMessage(value, fallback) {
  if (!value || !value.data || typeof value.data !== 'object') return fallback
  return value.data.error || value.data.message || value.data.reason || fallback
}

function readJsonResult(response) {
  return response.json().then((data) => ({ ok: response.ok, status: response.status, data }))
}

async function refreshSnapshot() {
  // Codex R1 #5 — wrap the entire body in try/catch so polling/visibility
  // refreshes don't throw silently from `renderAll` / setPayload /
  // revealDashboardOnce. Pre-R2 only `init().catch` had a handler;
  // post-fix synchronous exceptions after the await are also caught.
  try {
    // Qwen UX R1 (P1) — `Promise.allSettled` so one failing endpoint
    // doesn't kill the whole render. Pre-fix used `Promise.all` and a
    // single throw aborted everything including `renderAll`.
    const [snapshotResult, pendingResult, milestoneResult, tasksResult, dispatchesResult] =
      await Promise.allSettled([
        apiFetch('/api/dashboard-snapshot').then(readJsonResult),
        apiFetch('/api/pending-decisions').then(readJsonResult),
        readProgressMilestone(),
        apiFetch('/api/tasks?recent=20').then(readJsonResult),
        apiFetch('/api/workers/dispatch?limit=10').then(readJsonResult),
      ])

    const snapshotOk =
      snapshotResult.status === 'fulfilled' && snapshotResult.value?.ok && snapshotResult.value.data
    const pendingOk =
      pendingResult.status === 'fulfilled' && pendingResult.value?.ok && pendingResult.value.data
    const tasksOk =
      tasksResult.status === 'fulfilled' && tasksResult.value?.ok && tasksResult.value.data
    const dispatchesOk =
      dispatchesResult.status === 'fulfilled' &&
      dispatchesResult.value?.ok &&
      dispatchesResult.value.data
    // Codex R2 fix — detect mid-session auth failure from BOTH paths:
    //   (a) fulfilled-but-not-ok 401/403 (some upstreams don't redirect)
    //   (b) rejected with message 'Dashboard auth expired' — the common
    //       real case because `apiFetch` (line ~115) redirects + throws
    //       on 401 BEFORE the body reaches us. R2's fulfilled-only check
    //       missed this entirely.
    const isAuthFailureResult = (result) =>
      (result.status === 'fulfilled' &&
        !result.value?.ok &&
        [401, 403].includes(result.value?.status)) ||
      (result.status === 'rejected' &&
        /auth expired|auth_expired|401|403/i.test(result.reason?.message || ''))
    const sessionAuthFailed =
      isAuthFailureResult(snapshotResult) ||
      isAuthFailureResult(pendingResult) ||
      isAuthFailureResult(tasksResult) ||
      isAuthFailureResult(dispatchesResult)

    // Codex R2 fix — assign snapshot first, then null out if auth
    // failed. Pre-R3 we cleared then restored from `snapshotOk`,
    // defeating the intent when only one endpoint 401'd.
    if (snapshotOk) {
      state.snapshot = snapshotResult.value.data
      recentErrors.setPayload(snapshotResult.value.data?.recentClientErrors)
    }
    if (milestoneResult.status === 'fulfilled') state.progressMilestone = milestoneResult.value
    if (pendingOk) pendingDecisions.setPayload(pendingResult.value.data)
    if (tasksOk || dispatchesOk) {
      tasksActivity.setPayload({
        tasks: tasksOk ? tasksResult.value.data : undefined,
        dispatches: dispatchesOk ? dispatchesResult.value.data : undefined,
      })
    }
    if (sessionAuthFailed) state.snapshot = null

    // Codex R2 #4 — pending failure with status-aware messaging.
    // R2 sent `{ pending: [] }` for both rejection and fulfilled-not-ok
    // → user saw "0 待回" instead of "feed unavailable" (false confidence).
    // R3 differentiates with an `error` field so the placeholder can show
    // an outage banner. `dashboard-pending-v5.js` normalizes via the
    // `decisions` key, so we use that shape consistently.
    if (!pendingOk) {
      if (pendingResult.status === 'rejected') {
        pendingDecisions.setPayload({
          decisions: [],
          error: pendingResult.reason?.message || 'pending feed unavailable',
        })
      } else if (pendingResult.status === 'fulfilled') {
        pendingDecisions.setPayload({
          decisions: [],
          error: pickServerErrorMessage(pendingResult.value, 'pending feed unavailable'),
        })
      }
    }

    if (!snapshotOk) {
      if (snapshotResult.status === 'rejected') {
        recentErrors.setPayload({
          entries: [],
          error: snapshotResult.reason?.message || 'snapshot unavailable',
          fetchedAt: new Date().toISOString(),
        })
      } else if (snapshotResult.status === 'fulfilled') {
        recentErrors.setPayload({
          entries: [],
          error: pickServerErrorMessage(snapshotResult.value, 'snapshot unavailable'),
          fetchedAt: new Date().toISOString(),
        })
      }
    }

    if (!tasksOk || !dispatchesOk) {
      const activityErrors = []
      if (tasksResult.status === 'rejected') activityErrors.push(tasksResult.reason?.message)
      if (dispatchesResult.status === 'rejected')
        activityErrors.push(dispatchesResult.reason?.message)
      if (!tasksOk && tasksResult.status === 'fulfilled') {
        activityErrors.push(pickServerErrorMessage(tasksResult.value, 'tasks feed unavailable'))
      }
      if (!dispatchesOk && dispatchesResult.status === 'fulfilled') {
        activityErrors.push(
          pickServerErrorMessage(dispatchesResult.value, 'dispatch feed unavailable')
        )
      }
      tasksActivity.setPayload({
        error: activityErrors.filter(Boolean)[0] || 'activity feed unavailable',
      })
    }

    // Always attempt to render whatever we have. `renderAll` reads
    // `state.snapshot` defensively, so a null snapshot still produces a
    // usable empty-state surface (after the reveal below).
    if (state.snapshot) renderAll()

    // Surface error hint when nothing rendered (first load, no auth, etc.)
    // Codex R1 #1 — pick the server's actual error message when available
    // instead of the generic "snapshot unavailable".
    if (!state.snapshot && els.sessionHint) {
      const reasons = []
      if (snapshotResult.status === 'rejected') reasons.push(snapshotResult.reason?.message)
      if (pendingResult.status === 'rejected') reasons.push(pendingResult.reason?.message)
      if (!snapshotOk && snapshotResult.status === 'fulfilled') {
        reasons.push(pickServerErrorMessage(snapshotResult.value, 'snapshot unavailable'))
      }
      els.sessionHint.textContent = reasons.filter(Boolean)[0] || '讀取失敗 · 重新整理或登入後再試'
    }
  } catch (error) {
    // Codex R1 #5 — surface unexpected render-time exceptions instead of
    // silently leaving the dashboard in a half-rendered state. Polling
    // callers don't attach a catch, so this is the safety net.
    console.error('refreshSnapshot post-settle error', error)
    if (els.sessionHint) {
      els.sessionHint.textContent = error?.message || 'dashboard render failed'
    }
  } finally {
    // Reveal AT LEAST once per first call, regardless of outcome. Blank
    // screens are worse than visible error hints.
    revealDashboardOnce()
  }
}

async function refreshOpsSnapshot({ force = false } = {}) {
  try {
    const response = await apiFetch(force ? '/api/ops-snapshot?force=1' : '/api/ops-snapshot')
    const data = await response.json()
    if (!response.ok) throw new Error(data?.error || 'ops snapshot unavailable')
    state.opsSnapshot = data
    renderOpsSnapshot(data)
  } catch (error) {
    console.error('refreshOpsSnapshot error', error)
    renderOpsError(error)
  } finally {
    updateDocumentTitle()
    revealDashboardOnce()
  }
}

function bindSectionObserver() {
  if (!els.sections.length) return
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
      if (!visible) return
      const index = els.sections.indexOf(visible.target)
      if (index >= 0) setThemeFromSection(index)
    },
    {
      root: els.deck,
      threshold: [0.55, 0.72],
    }
  )
  for (const section of els.sections) observer.observe(section)
  setThemeFromSection(0)
}

function bindEvents() {
  for (const button of els.actionButtons) {
    button.addEventListener('click', () => handleAction(button.dataset.action || 'continue'))
  }
  document.addEventListener('click', (event) => {
    const button = event.target?.closest?.('[data-silent-mute]')
    if (!button) return
    event.preventDefault()
    handleSilentDropMute(button)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshSnapshot()
      refreshOpsSnapshot()
    }
  })
}

function startPolling() {
  if (state.pollTimer) window.clearInterval(state.pollTimer)
  state.pollTimer = window.setInterval(refreshSnapshot, POLL_INTERVAL_MS)
}

function startOpsPolling() {
  if (state.opsPollTimer) window.clearInterval(state.opsPollTimer)
  state.opsPollTimer = window.setInterval(refreshOpsSnapshot, OPS_POLL_INTERVAL_MS)
}

async function init() {
  bindEvents()
  bindSectionObserver()
  await Promise.allSettled([refreshOpsSnapshot(), refreshSnapshot()])
  startPolling()
  startOpsPolling()
}

if (!window.__AGENT_BRIDGE_DASHBOARD_TEST__) {
  init().catch((error) => {
    console.error(error)
    if (els.sessionHint) els.sessionHint.textContent = error?.message || '初始化失敗'
    // Qwen UX R1 — reveal even on init failure so the error hint is
    // actually visible (was hidden under `body:not(.is-ready)` opacity).
    revealDashboardOnce()
  })
}
