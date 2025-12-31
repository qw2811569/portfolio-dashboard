#!/usr/bin/env node
// @ts-check
/**
 * render-podcast-dashboard.mjs
 *
 * Per plan v0.2 §8:
 *   - View 1: 本週下單面板(本週 10 檔 + 訊號分 + 動作 + 對賬)
 *   - View 2: 系統監控(最近 5 runs + Gate 跳紅 + dedupe + 欄位反查)
 *
 * Reads:
 *   - .tmp/server-health/podcast-cron-latest.json (per schemas/podcast-cron-health.schema.json)
 *   - docs/podcast/<latest>/trade-decision.md (markdown table)
 *   - docs/podcast/<latest>/run.log.jsonl
 *
 * Writes:
 *   - .tmp/podcast-dashboard/index.html (nginx serves this)
 *
 * Auth: defers to nginx BRIDGE_AUTH_TOKEN check (renderer itself is unaware).
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check directive at top.
 * Per memory feedback_number_null_zero_trap: explicit guards.
 */
import { assertPodcastTestOutputs } from './lib/podcast-test-outputs.mjs'
import { readFile, readdir, stat, writeFile, mkdir, rename, unlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { isMainModule } from './lib/is-main-module.mjs'
import { resolveWorkspaceRoot } from './lib/workspace-root.mjs'

import { collectRecentRunEntries } from './lib/podcast-cron-history.mjs'
import { normalizeTradingDayKey } from '../src/lib/datetime.js'
import { tradingDaysSince } from '../src/lib/freshness.js'
import { TAIWAN_MARKET_HOLIDAYS, HOLIDAY_CALENDAR_COVERED_THROUGH } from '../src/lib/twse-holidays.js'
import { computeNextExpectedRun } from './lib/podcast-schedule.mjs'
import {
  LEGACY_VALUATION_LEGEND,
  discloseLegacyValuationBand,
} from './lib/podcast-valuation-disclosure.mjs'

// State root, not code root — see scripts/lib/workspace-root.mjs.
const ROOT = resolveWorkspaceRoot(import.meta.url, 1)
const HEALTH_PATH = path.join(ROOT, '.tmp/server-health/podcast-cron-latest.json')
const PODCAST_DIR = path.join(ROOT, 'docs/podcast')
const OUTPUT_PATH = path.join(ROOT, '.tmp/podcast-dashboard/index.html')
// R5 fix (codex round 1, E3): on jcv-dev / bigstock VMs the nginx root is
// provisioned at this path by deploy/systemd setup; we auto-publish there when
// the dir exists so raw `node scripts/podcast-cron.mjs` reruns also refresh
// the live URL. Local dev machines lack this dir → no surprise writes.
const DEFAULT_VM_PUBLISH_DIR = '/var/www/podcast-dashboard'

// Exported + env-injectable so the CI-suppression branch is directly testable
// (under vitest, process.env.VITEST is always set, which would mask the CI path).
// Kept in sync with podcast-cron.mjs's isTestEnv (incl. CI=true).
export function isTestEnv(env = process.env) {
  return Boolean(
    env.NODE_ENV === 'test' ||
      env.VITEST === 'true' ||
      env.VITEST_WORKER_ID ||
      env.CI === 'true' ||
      env.npm_lifecycle_event === 'test:run' ||
      env.npm_lifecycle_event === 'test'
  )
}

/* ───────── HTML escape ───────── */

export function escapeHtml(s) {
  if (s == null) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/* ───────── Inputs ───────── */

/**
 * Find latest podcast day dir (YYYY-MM-DD).
 */
export async function findLatestDay(podcastDir = PODCAST_DIR) {
  if (!existsSync(podcastDir)) return null
  const entries = await readdir(podcastDir, { withFileTypes: true })
  const days = entries
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
  return days[0] || null
}

/**
 * Most recent day dir STRICTLY BEFORE `day` that actually carries a
 * trade-decision.md — day dirs without a decision table (aborted runs,
 * research-only days) are skipped so the Δ digest compares decision vs
 * decision, never decision vs nothing.
 */
export async function findPreviousDecisionDay(podcastDir, day) {
  if (!day || !existsSync(podcastDir)) return null
  const entries = await readdir(podcastDir, { withFileTypes: true })
  const days = entries
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .filter((d) => d < day)
    .sort()
    .reverse()
  for (const d of days) {
    if (existsSync(path.join(podcastDir, d, 'trade-decision.md'))) return d
  }
  return null
}

/**
 * Group classifier for Δ comparisons — distinct from the DISPLAY classifier
 * on purpose. classifyActionGroup parks dimension-incomplete rows in watch
 * (right for rendering caution), but previous-day rows come from
 * trade-decision.md with no dimension scores, so an on-air 加碼 would read
 * back as 觀望 and the single most important migration sentence
 * (「上次進場，這次降到觀望」) would vanish. For history, the printed
 * decision-table action IS the truth.
 */
export function classifyDeltaGroup(row) {
  if (normalizeDimensionScores(row).complete) return classifyActionGroup(row)
  const action = String(row?.action || '').trim()
  if (action === '加碼' || action === '進場') return 'entry'
  if (action === '減碼' || action === '退出' || action === '出場') return 'exit'
  return 'watch'
}

/**
 * Per-stock Δ + group-migration digest between the current decision table and
 * the previous decision day's. Pure so the digest shape is unit-testable.
 *
 * Score Δ is only computed when BOTH sides have a finite signal_score —
 * a null on either side yields scoreDelta:null (never a fake 0), matching
 * the missing-as-zero discipline.
 */
export function computeDecisionDelta(currentRows, prevRows, prevDay) {
  const prev = new Map()
  for (const row of Array.isArray(prevRows) ? prevRows : []) {
    const code = row?.code == null ? '' : String(row.code)
    if (code && !prev.has(code)) prev.set(code, row)
  }
  const byCode = {}
  const migrations = []
  const added = []
  const currentCodes = new Set()
  for (const row of Array.isArray(currentRows) ? currentRows : []) {
    const code = row?.code == null ? '' : String(row.code)
    if (!code || currentCodes.has(code)) continue
    currentCodes.add(code)
    const name = row.name || ''
    const group = classifyDeltaGroup(row)
    const before = prev.get(code)
    if (!before) {
      byCode[code] = { isNew: true, name, scoreDelta: null, prevScore: null, group, prevGroup: null, migrated: false }
      added.push({ code, name })
      continue
    }
    const nowScore = scoreOrNull(row.signal_score)
    const prevScore = scoreOrNull(before.signal_score)
    const scoreDelta = nowScore != null && prevScore != null ? nowScore - prevScore : null
    const prevGroup = classifyDeltaGroup(before)
    const migrated = group !== prevGroup
    byCode[code] = { isNew: false, name, scoreDelta, prevScore, group, prevGroup, migrated }
    if (migrated) migrations.push({ code, name: name || before.name || '', from: prevGroup, to: group })
  }
  const removed = [...prev.entries()]
    .filter(([code]) => !currentCodes.has(code))
    .map(([code, row]) => ({ code, name: row?.name || '' }))
  return { prevDay: prevDay || null, byCode, migrations, added, removed }
}

/**
 * Humanize the engine's 理由 (rationale) for DISPLAY — the engine + md keep the raw
 * machine-readable reason (audit + tests); this only translates the dashboard cell into
 * plain Chinese (用戶 feedback: the English gate message "decision gate degraded:
 * snapshot_age 864min > 360min threshold" was meaningless + repeated on every row).
 * @param {string} raw
 * @returns {string}
 */
export function humanizeReason(raw) {
  if (!raw) return ''
  let s = String(raw)
  s = s.replace(/decision gate degraded: snapshot_freshness ([^|｜]+?)(?=$|[|｜])/g, (_m, detail) =>
    humanizeSnapshotGateReason(detail)
  )
  s = s.replace(
    /decision gate degraded: snapshot_as_of missing for fresh snapshot/g,
    '⚠️ 收盤資料日期缺失 → 暫觀望'
  )
  s = s.replace(
    /decision gate degraded: snapshot_age (\d+)min > \d+min threshold/g,
    (_m, min) => `⚠️ 資料過舊(最新約 ${Math.round(Number(min) / 60)} 小時前,逾 6 小時門檻)→ 暫觀望`
  )
  s = s.replace(/decision gate degraded: snapshot_age unknown[^｜|]*/g, '⚠️ 資料時間不明,視為過舊 → 暫觀望')
  s = s.replace(/decision gate degraded: val_confidence [\d.]+ < 80 threshold/g, '⚠️ 估值信心不足 → 暫觀望')
  s = s.replace(/decision gate degraded: fields_filled_rate [\d.]+ < 0\.95 threshold/g, '⚠️ 資料不齊 → 暫觀望')
  s = s.replace(/decision gate degraded: Quality Gate tripped for this stock/g, '⚠️ 資料品質異常 → 暫觀望')
  s = s.replace(/([^\s|｜]+) but signal (\d+) < 60 — re-evaluate/g, '$1:訊號 $2 未達 60 → 觀望再評估')
  s = s.replace(/Watch — signal_score=(\d+) not at upgrade threshold/g, 'Watch:訊號 $1 未達升級門檻 → 觀望')
  s = s.replace(/Radar — waiting for catalyst \(signal_score=(\d+)\)/g, 'Radar:訊號 $1、等催化事件 → 觀望')
  s = s.replace(/([^\s|｜]+) \+ signal (\d+) \+ (\d+)\/(\d+) triggers PASS/g, '$1:訊號 $2、$3/$4 觸發通過 → 加碼')
  s = s.replace(/NEED_FILL — insufficient data for action/g, '資料不足,無法判斷')
  return s
}

function humanizeSnapshotGateReason(detail) {
  const text = String(detail || '')
  const status = text.match(/^([a-z_]+)/)?.[1] || 'missing'
  const asOf = text.match(/(?:^|; )as_of (\d{4}-\d{2}-\d{2})/)?.[1] || ''
  const lagRaw = text.match(/(?:^|; )lag ([\d.]+) trading_days/)?.[1]
  const lag = lagRaw == null ? null : Number(lagRaw)
  const label =
    status === 'missing'
      ? '收盤資料缺失'
      : Number.isFinite(lag)
        ? `收盤資料落後 ${lag} 交易日`
        : '收盤資料落後'
  const asOfText = asOf ? `(截至 ${formatSnapshotAsOf(asOf)})` : ''
  return `⚠️ ${label}${asOfText} → 暫觀望`
}

/**
 * Parse trade-decision.md markdown table → rows.
 */
export function parseTradeDecisionMd(raw) {
  const rows = []
  const lines = raw.split('\n')
  let inTable = false
  let header = null
  for (const line of lines) {
    if (line.startsWith('| 代碼 ')) {
      inTable = true
      // Capture the header so columns are mapped by NAME, not position — adding a
      // column (e.g. 籌碼狀態) must not shift 理由 into the wrong cell (Codex PR-B #1).
      header = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim())
      continue
    }
    if (inTable && line.startsWith('|---')) continue
    if (inTable) {
      if (!line.startsWith('|')) {
        inTable = false
        header = null
        continue
      }
      const cells = line.split('|').slice(1, -1).map((c) => c.trim())
      if (cells.length < 7) continue
      const colIdx = (name, fallback) => {
        const i = header ? header.indexOf(name) : -1
        return i >= 0 ? i : fallback
      }
      const chipIdx = header ? header.indexOf('籌碼狀態') : -1
      const valIdx = header ? header.findIndex((h) => h.startsWith('估值帶')) : -1
      rows.push({
        code: cells[0],
        name: cells[1],
        label: cells[2],
        status: cells[3],
        // scoreOrNull, not Number(): a blank signal cell is Number('')===0,
        // which fabricates a 0/100 score (and a fake Δ) out of an absent one.
        signal_score: scoreOrNull(cells[4]),
        action: (cells[5] || '').replace(/\*\*/g, ''),
        ...(chipIdx >= 0 ? { chip_regime: cells[chipIdx] } : {}),
        ...(valIdx >= 0 ? { valuation_band: cells[valIdx] } : {}),
        // 理由 is the last column across the 7/8/9-col table variants.
        rationale: cells[colIdx('理由', cells.length - 1)],
      })
    }
  }
  return rows
}

/**
 * Parse run.log.jsonl (last N entries).
 */
export function parseRunLog(raw, limit = 5) {
  const lines = raw.split('\n').filter(Boolean)
  const entries = []
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line))
    } catch {
      // skip malformed
    }
  }
  return entries.slice(-limit).reverse()
}

/**
 * Parse tracking-performance-<day>.csv (the 報酬對帳表 produced by the cron's
 * return-reconciliation, PR #352) into rows keyed by stock code. Header-driven
 * so column order changes don't break it; tolerant of quoted cells WITH commas.
 * Line-based: this file is machine-generated by renderReturnTableCsv, whose cells
 * are codes/names/numbers/dates — never embedded newlines — so a multi-line
 * quoted cell cannot occur here. (If the producer ever emits one, switch to a
 * char-stream parser.)
 * @param {string} raw
 * @returns {Array<Record<string, string>>}
 */
export function parseTrackingPerformanceCsv(raw) {
  const lines = String(raw || '').split('\n').filter((l) => l.trim().length)
  if (lines.length < 2) return []
  const splitCsv = (line) => {
    const out = []
    let cur = ''
    let inQ = false
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1 }
        else if (ch === '"') inQ = false
        else cur += ch
      } else if (ch === '"') inQ = true
      else if (ch === ',') { out.push(cur); cur = '' }
      else cur += ch
    }
    out.push(cur)
    return out
  }
  const header = splitCsv(lines[0]).map((h) => h.trim())
  const rows = []
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsv(lines[i])
    if (cells.length < 2) continue
    /** @type {Record<string, string>} */
    const row = {}
    header.forEach((h, idx) => {
      row[h] = (cells[idx] ?? '').trim()
    })
    if (row.code) rows.push(row)
  }
  return rows
}

/* ───────── Renderers ───────── */

// Dual-duty colors (white-text chip background in View 2 AND colored text on
// cream in the section meta), so each value must clear 4.5:1 BOTH ways:
// L0 6.36/5.95 · L1/L2 5.23/4.53 · L3 6.04/5.22 (2026-07-04 contrast pass;
// the old L1/L2 #C8821E gave white text only 3.15:1).
const LEVEL_COLORS = {
  L0: '#2E6B44',
  L1: '#96610D',
  L2: '#96610D',
  L3: '#B03A24',
  L4: '#8F2B1D',
  BLOCK: '#23201B',
}

const DIMENSION_DEFS = [
  { key: 'value', aliases: ['valuation', '估值'], label: '估值', short: '估' },
  { key: 'growth', aliases: ['成長'], label: '成長', short: '成' },
  { key: 'flow', aliases: ['chip', '籌碼'], label: '籌碼', short: '籌' },
  { key: 'risk', aliases: ['風控'], label: '風控', short: '風' },
]

const ACTION_GROUPS = [
  { key: 'entry', tag: '進場 / 加碼', countSuffix: '多數因子成立' },
  { key: 'watch', tag: '觀望', countSuffix: '因子分歧 / 資料不足' },
  { key: 'exit', tag: '減碼 / 出場', countSuffix: '觸發出場條件' },
]

const GROUP_CLASS = { entry: 'in', watch: 'wa', exit: 'out' }

/** Missed-run grace, per 2026-06-05 decision §D2 (also hardcoded inside computeViewStatus). */
export const FRESHNESS_GRACE_MS = 45 * 60 * 1000

/**
 * Scheduled slots that should have produced a run but did not. The timeline
 * only drawing runs-that-happened made three green L0 rows read as "all
 * healthy" across a week where three scheduled slots silently never fired.
 *
 * Window = [oldest shown run, now]; a slot is covered by INTERVAL — some
 * entry's as_of falls in [slot, next slot). Never by Taipei day-key: a run
 * that happened BEFORE the day's 16:00 slot cannot have served it.
 * Slots are enumerated through computeNextExpectedRun so this can never
 * drift from the canonical systemd schedule. A slot only counts as missed
 * after its grace period has fully passed.
 *
 * @param {Array<{as_of?: string}>} entries
 * @param {Date} now
 * @returns {Array<{expected_at: string}>} missed slots, oldest first
 */
export function computeMissedRunSlots(entries, now) {
  const times = (Array.isArray(entries) ? entries : [])
    .map((e) => Date.parse(e?.as_of))
    .filter((t) => Number.isFinite(t))
  if (!times.length) return []
  const nowMs = now instanceof Date ? now.getTime() : NaN
  if (!Number.isFinite(nowMs)) return []
  const missed = []
  // Window anchor: enumeration starts strictly AFTER the oldest shown run —
  // slots before the window are unknowable from this page's data, not missed.
  let cursor = Math.min(...times)
  // 60-slot bound = 12 weeks of Mon-Fri slots, far beyond any real window
  // (the caller anchors it to the 5 most recent runs) - runaway protection
  // for corrupt as_of values only.
  for (let i = 0; i < 60; i += 1) {
    const nextIso = computeNextExpectedRun(new Date(cursor))
    if (!nextIso) break
    const slotMs = Date.parse(nextIso)
    if (!Number.isFinite(slotMs) || slotMs + FRESHNESS_GRACE_MS >= nowMs) break
    // Coverage by slot INTERVAL, not Taipei day-key: a run at 23:59Z lands on
    // the NEXT Taipei date at 07:59 — before that date's 16:00 slot — and a
    // day-key match would let it hide that day's genuinely missed slot
    // (Codex R1). A run only covers the slot it follows: slot ≤ run < next slot.
    const nextAfterSlotIso = computeNextExpectedRun(new Date(slotMs))
    const upperMs = nextAfterSlotIso ? Date.parse(nextAfterSlotIso) : Infinity
    const covered = times.some((t) => t >= slotMs && t < upperMs)
    if (!covered) missed.push({ expected_at: new Date(slotMs).toISOString() })
    cursor = slotMs
  }
  return missed
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatTaipeiShort(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN
  if (Number.isNaN(t)) return 'n/a'
  const d = new Date(t + 8 * 60 * 60 * 1000)
  return `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

function formatSnapshotAsOf(value) {
  const key = normalizeTradingDayKey(value)
  if (!key) return 'n/a'
  const [, month, day] = key.split('-')
  return `${month}/${day}`
}

function finiteOrNull(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizeFreshnessStatus(value) {
  const status = String(value || '').trim()
  return status === 'fresh' || status === 'stale' || status === 'missing' ? status : null
}

function resolveRowSnapshotLag(row, day) {
  const explicit = finiteOrNull(row?.snapshot_lag_trading_days)
  if (explicit != null) return explicit

  const asOf = normalizeTradingDayKey(row?.snapshot_as_of)
  const today = normalizeTradingDayKey(day)
  return asOf && today ? tradingDaysSince(asOf, today) : null
}

function sourceSummary(health) {
  const sources = Array.isArray(health?.sources_used) ? health.sources_used.filter(Boolean) : []
  if (sources.length) return sources.join('+')
  return health?.cron_host_id ? `cron:${health.cron_host_id}` : 'cron artifact'
}

function scoreOrNull(v) {
  // Explicit absent-guard BEFORE Number(): Number(null) === 0, which would
  // report a stock with NO score as a hard 0/100 — a fabricated zero that
  // also mis-sorts it below every scored stock instead of sinking as n/a.
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, Math.round(n)))
}

function scoreTone(n) {
  if (n == null) return 'na'
  // Boundaries mirror the engine's real decision lines (trade-decision-algo
  // decideTradeAction): ≥70 = upgrade territory, 60-69 = hold, <60 = 觀望
  // re-evaluate. The old 50 cutoff colored a 55 as neutral while the engine
  // was already calling it below-threshold — the page and the engine must
  // read the same number the same way.
  if (n >= 70) return 'hi'
  if (n >= 60) return 'mid'
  return 'lo'
}

function dimTone(n) {
  if (n == null) return 'na'
  if (n >= 65) return 'g'
  if (n >= 45) return 'y'
  return 'r'
}

function getPath(obj, pathParts) {
  let cur = obj
  for (const p of pathParts) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = cur[p]
  }
  return cur
}

function firstPresent(obj, paths) {
  for (const p of paths) {
    const parts = Array.isArray(p) ? p : String(p).split('.')
    const value = getPath(obj, parts)
    if (value != null) return value
  }
  return undefined
}

export function normalizeDimensionScores(row) {
  const raw = row?.dimensions || row?.dimension_scores || {}
  const rationales = row?.dimension_rationales || row?.rationales || {}
  const scores = {}
  const notes = {}
  let available = 0
  for (const def of DIMENSION_DEFS) {
    const value = scoreOrNull(firstPresent(raw, [def.key, ...def.aliases]))
    scores[def.key] = value
    if (value != null) available += 1
    notes[def.key] = firstPresent(rationales, [def.key, ...def.aliases]) || ''
  }
  return { scores, notes, complete: available === DIMENSION_DEFS.length, available }
}

function normalizeActionText(row, dimensions = normalizeDimensionScores(row)) {
  const action = String(row?.action || row?.trade_action?.primary || '').replace(/\*\*/g, '').trim()
  return dimensions.complete ? action || '觀望' : '觀望'
}

/**
 * Grouping contract for the PR:
 * - action primary wins: 加碼 -> entry; 減碼/退出 -> exit; 維持/觀望 -> watch.
 * - when action is absent, status is the fallback: 主攻 -> entry, Watch/Radar/NEED_FILL -> watch, C 級 -> exit.
 * - missing 4-dim artifact is displayed as watch, so the redesigned UI never turns
 *   a composite-only row into an actionable buy/sell card.
 */
export function classifyActionGroup(row) {
  const dimensions = normalizeDimensionScores(row)
  if (!dimensions.complete) return 'watch'
  const action = normalizeActionText(row, dimensions)
  if (action === '加碼' || action === '進場') return 'entry'
  if (action === '減碼' || action === '退出' || action === '出場') return 'exit'
  if (!action) {
    const status = String(row?.status || '')
    if (status === 'C 級') return 'exit'
    if (status === '主攻') return 'entry'
  }
  return 'watch'
}

function humanizeDimensionRationale(raw) {
  if (!raw) return 'cron 未提供'
  return String(raw)
    .replace(/Rev YoY/g, '營收 YoY')
    .replace(/consec\+ months/g, '個月連續正成長')
    .replace(/5D foreign net/g, '外資 5D')
    .replace(/recent days positive/g, '近 3 日買超')
    .replace(/self 3Y/g, '自身 3 年')
    .replace(/self 60D/g, '自身 60D')
}

export function parseDecisionRowsFromHealth(health) {
  const rows = Array.isArray(health?.decision_rows) ? health.decision_rows : []
  return rows
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      code: r.code,
      name: r.name,
      label: r.label || r.primary_label || '',
      status: r.status || '',
      signal_score: scoreOrNull(r.signal_score),
      action: r.action || r.trade_action?.primary || '',
      secondary_action: r.secondary_action || r.trade_action?.secondary || '',
      rationale: r.rationale || r.trade_action?.rationale || '',
      chip_regime: typeof r.chip_regime === 'string' ? r.chip_regime : r.chip_regime?.regime || '',
      valuation_band: r.valuation_band || '',
      dimensions: r.dimensions || r.dimension_scores || null,
      dimension_rationales: r.dimension_rationales || r.rationales || {},
      triggers_matched: Array.isArray(r.triggers_matched) ? r.triggers_matched : [],
      exit_signals_remaining: Array.isArray(r.exit_signals_remaining) ? r.exit_signals_remaining : [],
      trigger_lines: r.trigger_lines || null,
      decision_degraded: r.decision_degraded || false,
      action_capped_by_chip: r.action_capped_by_chip || false,
      snapshot_as_of: r.snapshot_as_of || null,
      snapshot_age_minutes: finiteOrNull(r.snapshot_age_minutes),
      snapshot_freshness_status: r.snapshot_freshness_status || null,
      snapshot_freshness_reason: r.snapshot_freshness_reason || null,
      snapshot_lag_trading_days: finiteOrNull(r.snapshot_lag_trading_days),
      dimension_source: 'health',
    }))
}

export function mergeDecisionRows(markdownRows, artifactRows) {
  const fromArtifact = Array.isArray(artifactRows) ? artifactRows : []
  const byCode = new Map(fromArtifact.map((r) => [String(r.code), r]))
  const used = new Set()
  const merged = (Array.isArray(markdownRows) ? markdownRows : []).map((row) => {
    const artifact = byCode.get(String(row.code))
    if (!artifact) return { ...row, dimension_source: 'markdown' }
    used.add(String(row.code))
    return {
      ...row,
      ...artifact,
      label: artifact.label || row.label,
      valuation_band: artifact.valuation_band || row.valuation_band,
      chip_regime: artifact.chip_regime || row.chip_regime,
      rationale: artifact.rationale || row.rationale,
    }
  })
  for (const row of fromArtifact) {
    if (!used.has(String(row.code))) merged.push(row)
  }
  return merged
}

/**
 * View-time freshness / liveness evaluation. PURE and fully self-contained:
 * this exact function is BOTH unit-tested here AND serialized via `.toString()`
 * into the dashboard's inline <script>, so the browser runs the identical logic
 * we test. It therefore must NOT reference any module-scope binding (no
 * closure) and must stay ES5-safe.
 *
 * Fixes the core "粉飾太平" bug: staleness is recomputed against the *viewer's*
 * clock instead of being baked once at render time.
 *
 * @param {Record<string, any> | null | undefined} health
 * @param {number} nowMs - epoch ms (Date.now() in browser; fixed in tests)
 * @returns {{ ok: boolean, isStale: boolean, isMissed: boolean, isCrashed: boolean, isClosedMarket: boolean, recordable: boolean, ageMs: number|null, reason: string, freshnessMode: string, snapshotFreshnessStatus: string|null, snapshotAsOf: string|null, snapshotLagTradingDays: number|null, snapshotLagIsFloor: boolean, calendarExpired: boolean, marketDate: string|null }}
 */
export function computeViewStatus(health, nowMs) {
  /** @type {{ ok: boolean, isStale: boolean, isMissed: boolean, isCrashed: boolean, isClosedMarket: boolean, recordable: boolean, ageMs: number | null, reason: string, freshnessMode: string, snapshotFreshnessStatus: string | null, snapshotAsOf: string | null, snapshotLagTradingDays: number | null, snapshotLagIsFloor: boolean, calendarExpired: boolean, marketDate: string | null }} */
  var out = {
    ok: true,
    isStale: false,
    isMissed: false,
    isCrashed: false,
    isClosedMarket: false,
    recordable: false,
    ageMs: null,
    reason: '',
    freshnessMode: 'legacy',
    snapshotFreshnessStatus: null,
    snapshotAsOf: null,
    snapshotLagTradingDays: null,
    snapshotLagIsFloor: false,
    calendarExpired: false,
    marketDate: null,
  }
  if (!health || typeof health !== 'object') {
    out.ok = false
    out.reason = 'no-health'
    return out
  }
  var now = typeof nowMs === 'number' && !isNaN(nowMs) ? nowMs : Date.now()
  var parse = function (s) {
    if (typeof s !== 'string') return null
    var t = Date.parse(s)
    return isNaN(t) ? null : t
  }
  var staleAfter = parse(health.stale_after)
  var asOf = parse(health.as_of)
  var generatedAt = parse(health.generated_at)
  var nextExpected = parse(health.next_expected_run)
  var maxAgeSec = typeof health.max_age_sec === 'number' ? health.max_age_sec : null
  var GRACE_MS = 45 * 60 * 1000 // keep in sync with FRESHNESS_GRACE_MS
  var normalizeStatus = function (value) {
    var status = String(value || '').trim()
    return status === 'fresh' || status === 'stale' || status === 'missing' ? status : null
  }
  var pad = function (n) {
    return String(n).length < 2 ? '0' + String(n) : String(n)
  }
  var taipeiDay = function (ms) {
    var d = new Date(ms + 8 * 60 * 60 * 1000)
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
  }
  var normalizeDay = function (value) {
    if (typeof value !== 'string') return null
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
    if (m) {
      // UTC roundtrip guard: regex-shaped garbage like '2026-99-99' must not
      // pass — Date.UTC would roll it over, and the string comparisons below
      // would read it as newer than any real trading day (a false green).
      var y = Number(m[1])
      var mo = Number(m[2])
      var da = Number(m[3])
      var chk = new Date(Date.UTC(y, mo - 1, da))
      if (chk.getUTCFullYear() === y && chk.getUTCMonth() === mo - 1 && chk.getUTCDate() === da) {
        return m[1] + '-' + m[2] + '-' + m[3]
      }
      return null
    }
    var t = Date.parse(value)
    if (isNaN(t)) return null
    return taipeiDay(t)
  }
  var hasHoliday = function (key) {
    var holidays = Array.isArray(health.market_holidays) ? health.market_holidays : []
    for (var i = 0; i < holidays.length; i += 1) {
      if (holidays[i] === key) return true
    }
    return false
  }
  var isTradingDayKey = function (key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''))
    if (!m) return false
    var day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()
    return day !== 0 && day !== 6 && !hasHoliday(key)
  }
  var snapshotStatus = normalizeStatus(health.snapshot_freshness_status)
  var snapshotAsOf = normalizeDay(health.snapshot_as_of)
  // Corrupt-input honesty (Codex R1 #2): snapshot_as_of PRESENT but
  // unparseable/impossible (e.g. '2026-99-99') must fail CLOSED, not slide
  // into the fresh branch reading 可錄音 · 截至 99/99 收盤. Absent (null) stays
  // legitimate — old artifacts may omit it.
  var snapshotAsOfCorrupt = health.snapshot_as_of != null && health.snapshot_as_of !== '' && snapshotAsOf == null
  var snapshotLag =
    typeof health.snapshot_lag_trading_days === 'number' && isFinite(health.snapshot_lag_trading_days)
      ? health.snapshot_lag_trading_days
      : null
  out.snapshotFreshnessStatus = snapshotStatus
  out.snapshotAsOf = snapshotAsOf
  out.snapshotLagTradingDays = snapshotLag
  out.marketDate = taipeiDay(now)
  out.isClosedMarket = !isTradingDayKey(out.marketDate)
  var hasRunSnapshotFreshness = snapshotStatus === 'fresh' || snapshotStatus === 'stale' || snapshotStatus === 'missing'

  // View-time lag recompute. The baked snapshot_freshness_status describes the
  // world at cron render time; if later scheduled runs never happen the page
  // keeps claiming 'fresh' days after the data stopped moving (07/04 incident:
  // a fresh 07/01 snapshot viewed on Saturday 07/04 while 07/02+07/03 were
  // trading days). Yardstick is the most recent trading day STRICTLY BEFORE
  // today (Taipei): a session that old is complete beyond doubt, and whether
  // TODAY's close has landed is the missed-run check's job (next_expected_run
  // + grace covers cron runtime), not this one's. Deliberately NOT a
  // close-time (13:30) cutoff: that would flag every trading day between
  // 13:30 and the ~16:00 cron slot as lagging — a daily false alarm.
  //
  // Trust horizon: trading-day classification is only as good as the baked
  // holiday calendar (market_holidays_covered_through). Past that date an
  // unlisted holiday would read as a "trading day" and manufacture phantom
  // lag (e.g. an unlisted New Year closure), so beyond coverage we keep the baked
  // verdict — the missed-run check still fires as the calendar-free backstop.
  var dayAddUtc = function (key, deltaDays) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''))
    if (!m) return null
    var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays))
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
  }
  var coveredThrough =
    typeof health.market_holidays_covered_through === 'string' ? health.market_holidays_covered_through : null
  var calendarTrusted = coveredThrough == null || out.marketDate <= coveredThrough
  out.calendarExpired = !calendarTrusted
  var viewLag = null
  var viewLagIsFloor = false
  if (snapshotAsOf != null && calendarTrusted) {
    var prevTradingDay = null
    var cursor = dayAddUtc(out.marketDate, -1)
    for (var back = 0; back < 45 && cursor != null; back += 1) {
      if (isTradingDayKey(cursor)) {
        prevTradingDay = cursor
        break
      }
      cursor = dayAddUtc(cursor, -1)
    }
    if (prevTradingDay != null) {
      if (snapshotAsOf >= prevTradingDay) {
        viewLag = 0
      } else {
        viewLag = 0
        // The count cap bounds the walk after a multi-month outage (~31
        // trading days in 45 calendar steps). Staleness itself is already
        // decided; when the cap is hit the number is a FLOOR and is rendered
        // with a ≥ prefix so it never reads as precise (Codex R1 pushback).
        var walk = prevTradingDay
        for (var count = 0; count < 45 && walk != null && walk > snapshotAsOf; count += 1) {
          if (isTradingDayKey(walk)) viewLag += 1
          walk = dayAddUtc(walk, -1)
        }
        viewLagIsFloor = walk != null && walk > snapshotAsOf
      }
    }
  }

  // No usable freshness anchor at all (e.g. health file missing →
  // buildHealthBlob(null) yields all-null timestamps). We cannot judge
  // staleness, so surface "status unavailable" instead of a misleading
  // "資料未過 gate". generated_at (always stamped at render) is still exposed
  // so the bar can show page age.
  if (!hasRunSnapshotFreshness && staleAfter == null && asOf == null) {
    out.ok = false
    out.reason = 'no-health-data'
    if (generatedAt != null) out.ageMs = now - generatedAt
    return out
  }

  out.isCrashed = health.crashed === true
  if (generatedAt != null) out.ageMs = now - generatedAt

  if (hasRunSnapshotFreshness) {
    out.freshnessMode = 'snapshot'
    if (snapshotAsOfCorrupt) {
      // Present-but-invalid snapshot_as_of = corrupt artifact. Fail closed as
      // missing rather than letting garbage ride the fresh branch.
      out.snapshotFreshnessStatus = 'missing'
      out.recordable = false
      out.reason = 'snapshot-asof-invalid'
    } else if (snapshotStatus === 'fresh' && viewLag != null && viewLag > 0) {
      // Baked 'fresh' but the viewer's calendar says whole trading days have
      // closed since the snapshot: report the truth, not the bake.
      out.snapshotFreshnessStatus = 'stale'
      out.snapshotLagTradingDays = viewLag
      out.snapshotLagIsFloor = viewLagIsFloor
      out.isStale = true
      out.recordable = false
      out.reason = 'view-lag'
    } else if (snapshotStatus === 'fresh') {
      // Fresh close data is necessary but NOT sufficient: the cron's
      // trustworthy_for_recording is the authoritative recordability verdict
      // (L2+/degraded runs write fresh snapshots with trustworthy=false, and
      // the spec says the dashboard keys off the flag, not status strings —
      // docs/podcast/2026-05-29-mvp-cron-plan.md §4.5).
      out.recordable = health.trustworthy_for_recording === true
      out.reason = out.recordable ? 'snapshot-fresh' : 'gate-untrusted'
      if (out.recordable && out.calendarExpired && nextExpected == null && !(asOf != null && maxAgeSec != null)) {
        // Calendar expired AND no liveness anchor: nothing can ever flag this
        // page again — an unverifiable green is a lie waiting to happen.
        out.recordable = false
        out.reason = 'freshness-unverifiable'
      }
    } else if (snapshotStatus === 'stale') {
      // Keep the baked verdict but never let the lag UNDERSTATE what the
      // viewer's calendar proves (a stale bake ages further as days pass).
      if (viewLag != null && (out.snapshotLagTradingDays == null || viewLag > out.snapshotLagTradingDays)) {
        out.snapshotLagTradingDays = viewLag
        out.snapshotLagIsFloor = viewLagIsFloor
      }
      out.isStale = true
      out.recordable = false
      out.reason = 'snapshot-stale'
    } else {
      // 'missing' keeps its verdict, but when the bake still carried a usable
      // snapshot_as_of, surface how far behind the viewer actually is (a
      // missing-since-1-day and a missing-since-10-days page should not read
      // identically).
      if (viewLag != null && (out.snapshotLagTradingDays == null || viewLag > out.snapshotLagTradingDays)) {
        out.snapshotLagTradingDays = viewLag
        out.snapshotLagIsFloor = viewLagIsFloor
      }
      out.recordable = false
      out.reason = 'snapshot-missing'
    }
  } else {
    out.recordable = health.trustworthy_for_recording === true
    // Legacy health fallback: older artifacts did not carry trading-day-aware
    // snapshot freshness, so keep the old wall-clock stale_after/as_of behavior.
    if (staleAfter != null) out.isStale = now > staleAfter
    else if (asOf != null && maxAgeSec != null) out.isStale = now > asOf + maxAgeSec * 1000
    if (out.isStale) out.reason = 'legacy-stale'
  }

  // Missed-run / liveness: prefer explicit next_expected_run; otherwise a
  // 1.5× max-age multiplier (Qwen's fallback) when no schedule info exists.
  if (nextExpected != null) {
    out.isMissed = now > nextExpected + GRACE_MS && (asOf == null || asOf < nextExpected)
  } else if (asOf != null && maxAgeSec != null) {
    out.isMissed = now - asOf > maxAgeSec * 1000 * 1.5
  }

  // A stale / missed / crashed snapshot can never be trusted for recording,
  // regardless of the value baked at render time.
  if (out.isStale || out.isMissed || out.isCrashed) out.recordable = false
  return out
}

/**
 * Build the compact health snapshot embedded into the page + fetched live.
 * @param {Record<string, any> | null | undefined} health
 * @param {string} generatedAt - ISO render time
 */
export function buildHealthBlob(health, generatedAt) {
  const h = health || {}
  return {
    run_id: h.run_id ?? null,
    attempt_id: h.attempt_id ?? null,
    level: h.level ?? null,
    verdict: h.verdict ?? null,
    as_of: h.as_of ?? null,
    stale_after: h.stale_after ?? null,
    next_expected_run: h.next_expected_run ?? null,
    max_age_sec: typeof h.max_age_sec === 'number' ? h.max_age_sec : null,
    snapshot_as_of: h.snapshot_as_of ?? null,
    snapshot_freshness_status: normalizeFreshnessStatus(h.snapshot_freshness_status),
    snapshot_lag_trading_days: finiteOrNull(h.snapshot_lag_trading_days),
    trustworthy_for_recording: h.trustworthy_for_recording === true,
    crashed: h.crashed === true,
    cron_host_id: h.cron_host_id ?? null,
    sources_used: Array.isArray(h.sources_used) ? h.sources_used : [],
    market_holidays: [...TAIWAN_MARKET_HOLIDAYS],
    market_holidays_covered_through: HOLIDAY_CALENDAR_COVERED_THROUGH,
    generated_at: generatedAt,
  }
}

/**
 * Primary pill text. PURE + ES5-safe + self-contained for the same reason as
 * computeViewStatus: this exact function is serialized via `.toString()` into
 * the inline <script>, so the browser and the baked HTML can never disagree
 * on wording (the two used to be hand-copied and drifted).
 *
 * Contract: the text may only start with 可錄音 when `recordable` is true —
 * the 07/04 incident showed a red (bad) pill still reading 可錄音 because the
 * fresh-snapshot branch was checked before the recordable gate.
 * @param {ReturnType<typeof computeViewStatus>} status
 */
export function freshnessPrimaryText(status) {
  if (!status || !status.ok) return '狀態檢查不可用'
  var asOfShort = 'n/a'
  if (typeof status.snapshotAsOf === 'string') {
    var m = /^\d{4}-(\d{2})-(\d{2})/.exec(status.snapshotAsOf)
    if (m) asOfShort = m[1] + '/' + m[2]
  }
  var lagPrefix = status.snapshotLagIsFloor ? '≥ ' : ''
  var lagText = status.snapshotLagTradingDays == null ? '? 交易日' : lagPrefix + status.snapshotLagTradingDays + ' 交易日'
  if (status.snapshotFreshnessStatus === 'stale') {
    return '資料落後 ' + lagText + ' · 動作視同觀望 · 請查 cron'
  }
  if (status.snapshotFreshnessStatus === 'missing') {
    if (status.snapshotLagTradingDays != null && status.snapshotLagTradingDays > 0) {
      return '收盤資料缺失 · 已落後 ' + lagText + ' · 請查 cron'
    }
    return '收盤資料缺失 · 請查 cron'
  }
  if (!status.recordable) {
    if (status.isCrashed) return '暫勿錄音 · cron 異常'
    if (status.isMissed) {
      return asOfShort === 'n/a' ? '暫勿錄音 · cron 未執行' : '暫勿錄音 · cron 未執行,資料停在 ' + asOfShort
    }
    if (status.isStale) return '資料 stale · 動作視同觀望'
    if (status.reason === 'gate-untrusted') return '暫勿錄音 · Quality Gate 未過'
    if (status.reason === 'freshness-unverifiable') return '無法驗證資料新鮮度 · 請查 cron'
    return '資料未過 gate'
  }
  if (status.snapshotFreshnessStatus === 'fresh') {
    return asOfShort === 'n/a' ? '可錄音 · 收盤資料 fresh' : '可錄音 · 截至 ' + asOfShort + ' 收盤'
  }
  return '可錄音 · 資料新鮮'
}

/**
 * Stale flag text. Same serialization contract as freshnessPrimaryText.
 * @param {ReturnType<typeof computeViewStatus>} status
 */
export function freshnessStaleFlagText(status) {
  if (!status) return ''
  if (status.snapshotFreshnessStatus === 'stale') {
    var flagPrefix = status.snapshotLagIsFloor ? '≥ ' : ''
    return '資料落後 ' + (status.snapshotLagTradingDays == null ? '? 交易日' : flagPrefix + status.snapshotLagTradingDays + ' 交易日')
  }
  return status.freshnessMode === 'legacy' ? '資料過期' : ''
}

/**
 * Render-time freshness bar with stable IDs the inline script drives at view
 * time. Baked values keep it meaningful before JS runs / when JS is disabled.
 * @param {{ health?: any, generatedAt: string }} context
 */
export function renderFreshnessBar(context) {
  const blob = buildHealthBlob(context.health, context.generatedAt)
  const baked = computeViewStatus(blob, Date.parse(context.generatedAt))
  const hide = (on) => (on ? '' : ' hidden')
  const primary = freshnessPrimaryText(baked)
  const pillClass = baked.ok && baked.recordable ? 'ok' : 'bad'
  // Baked in Taipei time (not raw ISO/UTC) so the pre-JS / noscript window is
  // both populated and readable — JS re-sets the same wording at view time.
  const missedText = baked.isMissed
    ? `⚠️ 預期 ${formatTaipeiShort(blob.next_expected_run)} 應有新 run，資料仍停在 ${formatTaipeiShort(blob.as_of)}，cron 可能未執行`
    : ''
  return `<div class="top" id="freshness-bar" data-state="${escapeHtml(pillClass)}">
  <div class="brand"><div class="k">PODCAST CRON · 訊號儀表板</div><h1>韭菜之聲<span class="dot" aria-hidden="true"></span></h1></div>
  <div class="fresh">
    <div class="lab">DATA FRESHNESS</div>
    <div id="fb-recordable" class="fb-pill ${pillClass}"><span class="fb-dot"></span>${escapeHtml(primary)}</div>
    <div class="fresh-flags">
      <span id="fb-closed" class="fb-flag calm"${hide(baked.snapshotFreshnessStatus === 'fresh' && baked.isClosedMarket)}>市場休市 · 沿用上一交易日</span>
      <span id="fb-stale" class="fb-flag bad"${hide(baked.isStale)}>${escapeHtml(freshnessStaleFlagText(baked))}</span>
      <span id="fb-calendar" class="fb-flag warn"${hide(baked.calendarExpired)}>假日日曆已過期 · 新鮮度自動檢查降級</span>
      <span id="fb-missed" class="fb-flag bad"${hide(baked.isMissed)}>${escapeHtml(missedText)}</span>
      <span id="fb-crashed" class="fb-flag crash"${hide(baked.isCrashed)}>CRON CRASHED</span>
      <span id="fb-reload" class="fb-flag reload" hidden>已產出新一輪 run · <a href="">重新整理</a>載入最新卡片</span>
    </div>
    <div class="sub"><span id="fb-as-of">cron 最後成功 ${escapeHtml(formatTaipeiShort(blob.as_of))}</span> · <span id="fb-next">下次 ${escapeHtml(formatTaipeiShort(blob.next_expected_run))}</span> · <span id="fb-source">來源 ${escapeHtml(sourceSummary(blob))} · 頁面快照</span></div>
    <div id="fb-age" class="fb-muted"></div>
  </div>
</div>`
}

/**
 * Serialize the embedded JSON blob safely (escape `<` so a stray `</script>`
 * inside e.g. last_error can't break out of the script context).
 * @param {object} blob
 */
export function renderHealthBlobScript(blob) {
  const json = JSON.stringify(blob).replace(/</g, '\\u003c')
  return `<script type="application/json" id="podcast-health">${json}</script>`
}

/**
 * The defensive inline behavior script. Embeds the EXACT computeViewStatus we
 * unit-test (via .toString()), then: applies view-time status to the baked
 * bar, best-effort fetches the live health.json (timeout, snapshot fallback),
 * and re-evaluates every 30s. Wrapped so a malformed blob or missing element
 * can never blank or mislead the page (error boundary → "狀態檢查不可用").
 */
export function renderBehaviorScript() {
  // Same `</`-escape rationale as renderHealthBlobScript: none of the function
  // sources contain `</` today, but a future string literal like '</b>' must
  // not be able to close the <script> context. `<\/` is identical to `</`
  // inside JS string literals, so the escape is behavior-preserving.
  const escScript = (src) => src.replace(/<\//g, '<\\/')
  const compute = escScript(computeViewStatus.toString())
  // The pill wording ships as the SAME serialized functions the Node renderer
  // bakes with — one source, no hand-copied drift (the old inline primaryText
  // said 可錄音 on a missed run because its copy lacked the recordable gate).
  const primary = escScript(freshnessPrimaryText.toString())
  const staleFlag = escScript(freshnessStaleFlagText.toString())
  return `<script>
(function () {
  try {
    var COMPUTE = ${compute};
    var PRIMARY_TEXT = ${primary};
    var STALE_FLAG_TEXT = ${staleFlag};
    var el = function (id) { return document.getElementById(id); };
    var blobEl = el('podcast-health');
    if (!blobEl) return;
    var current, source = 'baked';
    try { current = JSON.parse(blobEl.textContent || 'null'); } catch (e) { current = null; }
    // Baked run identity, captured BEFORE any live adoption mutates it:
    // the reload banner compares live run_id against what this page was baked
    // from — cards/素材包 are static, only fb-* nodes repaint on refresh.
    // Policy: legacy bakes without run_id keep the banner OFF even if live
    // health carries one — with no baked identity we cannot prove the cards
    // are stale, and a false 重新整理 prompt trains people to ignore it.
    var bakedRunId = current && current.run_id != null ? String(current.run_id) : null;
    function toggle(id, on) { var n = el(id); if (n) { n.hidden = !on; } }
    function setText(id, t) { var n = el(id); if (n) { n.textContent = t; } }
    function pad2(n) { return String(n).padStart(2, '0'); }
    function fmtTaipei(iso) {
      var t = typeof iso === 'string' ? Date.parse(iso) : NaN;
      if (isNaN(t)) return 'n/a';
      var d = new Date(t + 8 * 60 * 60 * 1000);
      return pad2(d.getUTCMonth() + 1) + '/' + pad2(d.getUTCDate()) + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
    }
    function sources(h) {
      var arr = h && Array.isArray(h.sources_used) ? h.sources_used.filter(Boolean) : [];
      if (arr.length) return arr.join('+');
      return h && h.cron_host_id ? ('cron:' + h.cron_host_id) : 'cron artifact';
    }
    function fmtAge(ms) {
      if (ms == null || ms < 0) return '';
      var h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
      return h > 0 ? (h + ' 小時 ' + m + ' 分前') : (m + ' 分前');
    }
    function render() {
      try {
        toggle('fb-reload', source === 'live' && bakedRunId != null && !!current && current.run_id != null && String(current.run_id) !== bakedRunId);
        var s = COMPUTE(current, Date.now());
        var bar = el('freshness-bar');
        if (!s.ok) {
          if (bar) bar.setAttribute('data-state', 'bad');
          var recNa = el('fb-recordable'); if (recNa) { recNa.hidden = false; recNa.textContent = '狀態檢查不可用'; recNa.className = 'fb-pill bad'; }
          setText('fb-source', '來源 n/a · 狀態檢查不可用');
          toggle('fb-closed', false); toggle('fb-stale', false); toggle('fb-calendar', false); toggle('fb-missed', false); toggle('fb-crashed', false);
          return;
        }
        if (bar) bar.setAttribute('data-state', s.recordable ? 'ok' : 'bad');
        toggle('fb-closed', s.snapshotFreshnessStatus === 'fresh' && s.isClosedMarket);
        toggle('fb-stale', s.isStale);
        toggle('fb-calendar', s.calendarExpired);
        setText('fb-stale', STALE_FLAG_TEXT(s));
        toggle('fb-crashed', s.isCrashed);
        toggle('fb-missed', s.isMissed);
        if (s.isMissed) {
          // Taipei-formatted, matching every other timestamp on the page (the
          // old raw ISO read 8h off: 08:00Z is 16:00 Taipei).
          setText('fb-missed', '⚠️ 預期 ' + fmtTaipei(current && current.next_expected_run) +
            ' 應有新 run，資料仍停在 ' + fmtTaipei(current && current.as_of) + '，cron 可能未執行');
        }
        var rec = el('fb-recordable');
        if (rec) {
          rec.hidden = false;
          rec.textContent = PRIMARY_TEXT(s);
          rec.className = 'fb-pill ' + (s.recordable ? 'ok' : 'bad');
          // No opacity dimming: the not-recordable pill is the single most
          // important signal on the page — it must be the MOST readable, not
          // washed to 0.55 (measured 2.18:1 against the bar background).
          rec.style.opacity = '';
        }
        setText('fb-as-of', 'cron 最後成功 ' + fmtTaipei(current && current.as_of));
        setText('fb-next', '下次 ' + fmtTaipei(current && current.next_expected_run));
        setText('fb-age', (current && current.generated_at) ? ('頁面產生於 ' + fmtAge(s.ageMs)) : '');
        setText('fb-source', '來源 ' + sources(current) + ' · ' + (source === 'live' ? '即時 health.json' : '頁面快照'));
      } catch (e) { setText('fb-source', '狀態檢查不可用'); }
    }
    function refresh() {
      try {
        var ctrl = new AbortController();
        var to = setTimeout(function () { ctrl.abort(); }, 3000);
        // Absolute path: the dashboard is always served from /podcast-cron/, but
        // a user who typed /podcast-cron (no trailing slash) would resolve a
        // relative 'health.json' to the wrong URL. Absolute removes all ambiguity.
        fetch('/podcast-cron/health.json', { signal: ctrl.signal, cache: 'no-store' })
          .then(function (r) { clearTimeout(to); return r.ok ? r.json() : null; })
          .then(function (j) {
            if (j && typeof j === 'object') {
              var na = Date.parse(j.as_of), ca = current ? Date.parse(current.as_of) : NaN;
              // Adopt the live snapshot ONLY when it is at least as new as the
              // baked one (by as_of). This stops a STALE crashed health.json from
              // falsely flipping a fresh successful page to CRON CRASHED, and
              // makes late/aborted responses harmless (they can only move
              // as_of forward, never backward).
              if (isNaN(ca) || (!isNaN(na) && na >= ca)) {
                if (j.generated_at == null && current) { j.generated_at = current.generated_at; }
                if (j.market_holidays == null && current) { j.market_holidays = current.market_holidays; }
                if (j.market_holidays_covered_through == null && current) { j.market_holidays_covered_through = current.market_holidays_covered_through; }
                current = j; source = 'live';
              }
            }
            render();
          })
          .catch(function () { clearTimeout(to); render(); });
      } catch (e) { render(); }
    }
    render();
    refresh();
    setInterval(function () { render(); refresh(); }, 30000);
  } catch (e) { /* page still shows baked HTML + <noscript> */ }
})();
</script>`
}

/**
 * A run.log `quality_gate.gates_failed` entry is a `{gate, detail}` object
 * (scripts/lib/quality-gate.mjs) — older logs may have plain strings. Return the
 * gate's display name either way (never "[object Object]").
 * @param {any} g
 */
export function gateName(g) {
  if (g == null) return ''
  if (typeof g === 'string') return g
  return typeof g.gate === 'string' ? g.gate : String(g.gate ?? '')
}

/** Optional human detail for a gate entry (for a title tooltip). @param {any} g */
function gateDetail(g) {
  return g && typeof g === 'object' && typeof g.detail === 'string' ? g.detail : ''
}

function triggerLinesForRow(row, dimensions) {
  if (!dimensions.complete) {
    return {
      hold: '暫觀望:health artifact 未提供四維分數',
      exit: '等待下一次 cron 寫入四維後再判斷',
    }
  }
  const lines = row?.trigger_lines && typeof row.trigger_lines === 'object' ? row.trigger_lines : {}
  if (lines.hold || lines.exit) {
    return {
      hold: lines.hold || lines.watch || '續抱:觸發條件維持',
      exit: lines.exit || '出場:退出訊號觸發',
    }
  }
  const triggers = Array.isArray(row?.triggers_matched) ? row.triggers_matched : []
  const pass = triggers.filter((t) => t?.status === 'PASS').map((t) => String(t.condition || '').split(':')[0]).filter(Boolean)
  const fail = triggers.filter((t) => t?.status === 'FAIL').map((t) => String(t.condition || '').split(':')[0]).filter(Boolean)
  return {
    hold: pass.length ? `續抱:${pass.slice(0, 2).join(' + ')} 維持 PASS` : '續抱:訊號條件維持',
    exit: fail.length ? `出場:${fail.slice(0, 2).join(' / ')} 持續 FAIL` : '出場:退出訊號觸發',
  }
}

function renderDimensionBars(row) {
  const dim = normalizeDimensionScores(row)
  return `<div class="dims">${DIMENSION_DEFS.map((def) => {
    const value = dim.scores[def.key]
    const tone = dimTone(value)
    const width = value == null ? 0 : value
    const note = humanizeDimensionRationale(dim.notes[def.key])
    return `<div class="dim ${tone}">
      <span class="dl"><span class="dot ${tone}"></span>${escapeHtml(def.label)}<b>${value == null ? 'n/a' : value}</b></span>
      <div class="bar"><i style="--w:${width}%"></i></div>
      <span class="dv">${escapeHtml(note)}</span>
    </div>`
  }).join('')}</div>`
}

function returnBadge(returnRow) {
  if (!returnRow) return '<span class="micro-pill muted">報酬 無對帳</span>'

  // PR-3a: prefer the 含息總報酬 (total-return) headline. `total_return_pct` is
  // present on CSVs produced after PR-3a; older CSVs fall back to the legacy raw
  // return_pct so historical dashboards still render.
  const hasTotal = returnRow.total_return_pct != null && returnRow.total_return_pct !== ''
  const isPending = returnRow.return_basis === 'pending'

  if (hasTotal) {
    const n = Number(returnRow.total_return_pct)
    if (Number.isFinite(n)) {
      // 漲橘跌灰 (dedicated ret-* classes).
      const cls = n > 0 ? 'ret-up' : n < 0 ? 'ret-down' : 'muted'
      const asOf = returnRow.effective_as_of_label || returnRow.effective_as_of || '—'
      // Tooltip stays on ONE scale (含息總報酬 + 價差), never mixing an adjusted
      // return with a raw price path (Qwen H2 / Codex scale-mix guard).
      const priceRet =
        returnRow.price_return_pct != null && returnRow.price_return_pct !== ''
          ? `價差 ${returnRow.price_return_pct}%`
          : ''
      const stale = returnRow.freshness === 'stale' ? '（截至前一交易日）' : ''
      // Render every warning enum member (Codex N3): divergence / algorithm-check-
      // unavailable / endpoint-misalignment each get a visible marker.
      let warn = ''
      if (returnRow.return_warning === 'adj-vs-reconstruct-divergence' && returnRow.crosscheck_delta_pp)
        warn = ` ⚠交叉驗算背離 Δ${returnRow.crosscheck_delta_pp}pp`
      else if (returnRow.return_warning === 'algorithm_check_unavailable') warn = ' ⚠交叉驗算未涵蓋'
      else if (returnRow.return_warning === 'crosscheck-endpoint-misalignment')
        warn = ' ⚠交叉驗算端點未對齊'
      const tip = `含息總報酬 · 截至 ${asOf}${stale}${priceRet ? ` · ${priceRet}` : ''}${warn}`
      // The as-of date is placed in the ALWAYS-VISIBLE summary (not only the collapsed
      // tip) so a host scanning the board can never read a stale number as current
      // (Codex N6 · signed visible-as-of acceptance criterion). A warning shows ⚠.
      const asOfChip = `<span class="ret-asof">截至 ${escapeHtml(String(asOf))}</span>`
      const warnMark = warn ? '<span class="ret-warn" aria-hidden="true">⚠</span>' : ''
      return `<details class="ret-tip"><summary class="micro-pill ${cls}" title="${escapeHtml(tip)}">含息 ${n > 0 ? '+' : ''}${n.toFixed(2)}% ${asOfChip}${warnMark}</summary><span class="tip-body">${escapeHtml(tip)}</span></details>`
    }
  }

  if (isPending) {
    // Headline withheld: show 含息待補 + the raw price return explicitly labeled —
    // never let raw masquerade as the total return.
    const priceRet =
      returnRow.price_return_pct != null && returnRow.price_return_pct !== ''
        ? `價差 ${returnRow.price_return_pct}%`
        : '價差 n/a'
    return `<details class="ret-tip"><summary class="micro-pill muted" title="含息待補">含息待補</summary><span class="tip-body">${escapeHtml(`含息報酬待補（調整序列尚未更新）· ${priceRet}`)}</span></details>`
  }

  // Legacy fallback (pre-PR-3a CSV without total_return_pct). This value is a RAW
  // price-only return — label it 價差（舊檔）so a viewer never mistakes it for the
  // 含息 headline shown on post-PR-3a rows (Codex review pt.3).
  if (returnRow.return_pct == null || returnRow.return_pct === '') return '<span class="micro-pill muted">報酬 n/a</span>'
  const n = Number(returnRow.return_pct)
  if (!Number.isFinite(n)) return '<span class="micro-pill muted">報酬 n/a</span>'
  const cls = n > 0 ? 'ret-up' : n < 0 ? 'ret-down' : 'muted'
  const path = `${returnRow.start_open || '?'} → ${returnRow.latest_close_official || '?'}`
  return `<details class="ret-tip"><summary class="micro-pill ${cls}" title="${escapeHtml(path)}">價差（舊檔）${n > 0 ? '+' : ''}${n.toFixed(2)}%</summary><span class="tip-body">${escapeHtml(path)}（舊口徑:加入日次日開盤 → 最新官方收盤,未含息）</span></details>`
}

function snapshotFreshnessBadge(row, day) {
  const status = normalizeFreshnessStatus(row?.snapshot_freshness_status)
  if (!status) return ''

  const asOf = normalizeTradingDayKey(row?.snapshot_as_of)
  const lag = resolveRowSnapshotLag(row, day)
  const titleParts = []
  if (asOf) titleParts.push(`snapshot_as_of=${asOf}`)
  if (row?.snapshot_age_minutes != null) titleParts.push(`raw_age=${row.snapshot_age_minutes}min`)
  if (row?.snapshot_freshness_reason) titleParts.push(`reason=${row.snapshot_freshness_reason}`)
  const title = titleParts.length ? ` title="${escapeHtml(titleParts.join(' · '))}"` : ''

  if (status === 'fresh') {
    const suffix = lag != null && lag > 0 ? '假日合法' : '當日收盤'
    const label = asOf ? `截至 ${formatSnapshotAsOf(asOf)} 收盤·${suffix}` : `收盤資料 fresh·${suffix}`
    return `<span class="micro-pill up"${title}>${escapeHtml(label)}</span>`
  }

  if (status === 'stale') {
    const lagText = lag == null ? '收盤資料落後' : `落後 ${lag} 交易日`
    return `<span class="micro-pill down"${title}>${escapeHtml(`${lagText}·降級`)}</span>`
  }

  const label = asOf ? `截至 ${formatSnapshotAsOf(asOf)}·資料缺失` : '收盤資料缺失'
  return `<span class="micro-pill down"${title}>${escapeHtml(`${label}·降級`)}</span>`
}

const GROUP_LABEL = { entry: '進場', watch: '觀望', exit: '出場' }

/**
 * One-line 組別遷移 digest under the source line. Rendered only when a
 * previous decision day exists; 「組別無遷移」 is an honest zero (both tables
 * present, nothing moved), distinct from no-previous-day (line absent).
 */
function renderDeltaDigestLine(delta) {
  if (!delta || !delta.prevDay) return ''
  const parts = []
  if (delta.migrations.length) {
    parts.push(delta.migrations.map((m) => `${m.code} ${m.name} ${GROUP_LABEL[m.from] || m.from}→${GROUP_LABEL[m.to] || m.to}`.trim()).join('、'))
  }
  if (delta.added.length) parts.push(`新增 ${delta.added.map((a) => a.code).join('、')}`)
  if (delta.removed.length) parts.push(`移出 ${delta.removed.map((r) => r.code).join('、')}`)
  const body = parts.length ? parts.join(' · ') : '組別無遷移'
  return `<div class="delta-line">vs 上次 (${escapeHtml(formatSnapshotAsOf(delta.prevDay))})：${escapeHtml(body)}</div>`
}

/**
 * Δ vs 上次 pill. Only renders when a previous decision day exists; a stock
 * absent from the previous table is 「本期新增」, not Δ0 — the two mean
 * different things on air.
 */
function deltaBadge(row, delta) {
  if (!delta || !delta.prevDay) return ''
  const code = row?.code == null ? '' : String(row.code)
  const d = code ? delta.byCode[code] : null
  if (!d) return ''
  if (d.isNew) return '<span class="micro-pill delta-new">本期新增</span>'
  const parts = []
  if (d.scoreDelta != null && d.scoreDelta !== 0) parts.push(`Δ${d.scoreDelta > 0 ? '+' : ''}${d.scoreDelta}`)
  if (d.migrated) parts.push(`${GROUP_LABEL[d.prevGroup] || d.prevGroup}→${GROUP_LABEL[d.group] || d.group}`)
  const title = ` title="vs ${escapeHtml(delta.prevDay)}${d.prevScore != null ? ` 訊號 ${d.prevScore}` : ''}"`
  if (!parts.length) {
    return d.scoreDelta === 0 ? `<span class="micro-pill muted"${title}>Δ 0</span>` : ''
  }
  const cls = d.scoreDelta != null && d.scoreDelta > 0 ? 'delta-up' : d.scoreDelta != null && d.scoreDelta < 0 ? 'delta-down' : 'muted'
  return `<span class="micro-pill ${cls}"${title}>${escapeHtml(parts.join(' · '))}</span>`
}

/**
 * Valuation band chip: cron bakes a 🟢🟡🔴⚪ emoji prefix into the cell
 * (podcast-cron.mjs formatValuationCell) — right for the markdown 素材包,
 * wrong as a UI icon. Map the emoji to the existing .dot tone system; the
 * band text (emoji included) and legacy disclosure stay in the title.
 */
function valuationChip(band) {
  if (!band) return ''
  const s = String(band)
  const TONES = { '🟢': 'g', '🟡': 'y', '🔴': 'r', '⚪': 'na' }
  const first = [...s][0]
  const tone = TONES[first] || null
  const text = tone ? s.slice(first.length).trim() : s
  return `<span class="micro-pill wide" title="${escapeHtml(discloseLegacyValuationBand(s))}">${tone ? `<span class="dot ${tone}"></span>` : ''}${escapeHtml(discloseLegacyValuationBand(text))}</span>`
}

function renderStockCard(row, idx, returnRow, day, delta) {
  const dim = normalizeDimensionScores(row)
  const group = classifyActionGroup(row)
  const action = normalizeActionText(row, dim)
  const score = scoreOrNull(row.signal_score)
  const lines = triggerLinesForRow(row, dim)
  const degraded = !dim.complete
    ? '四維缺值,暫列觀望'
    : row.decision_degraded
      ? 'decision gate 降級'
      : row.action_capped_by_chip
        ? '籌碼 cap 動作'
        : '四維已接通'
  const anchorId = row.code ? ` id="stock-${escapeHtml(String(row.code))}"` : ''
  return `<article${anchorId} class="card ${group === 'entry' ? 'lead' : ''}" data-action-group="${group}" style="--i:${idx}">
    <div class="card-main">
      <div class="nmrow"><span class="nm">${escapeHtml(row.name || 'n/a')}</span><span class="cd">${escapeHtml(row.code || '')}</span><span class="lb">${escapeHtml(row.label || '')}</span></div>
      <div class="card-chips"><span class="action ${GROUP_CLASS[group]}">${escapeHtml(action)}</span><span class="micro-pill">${escapeHtml(row.status || 'n/a')}</span>${deltaBadge(row, delta)}${returnBadge(returnRow)}${snapshotFreshnessBadge(row, day)}${valuationChip(row.valuation_band)}</div>
      ${renderDimensionBars(row)}
    </div>
    <div class="score"><div class="v ${scoreTone(score)}">${score == null ? '--' : score}</div><div class="s">訊號分 / 100 · 門檻 60</div></div>
    <div class="trig"><span class="hold">${escapeHtml(lines.hold)}</span><span class="exit">${escapeHtml(lines.exit)}</span><span class="x">${escapeHtml(degraded)}</span></div>
    <div class="why">${escapeHtml(humanizeReason(row.rationale || ''))}</div>
  </article>`
}

function materialRankRows(decisionRows, direction) {
  const rows = (Array.isArray(decisionRows) ? decisionRows : []).map((row, idx) => ({
    row,
    idx,
    score: scoreOrNull(row?.signal_score),
  }))
  rows.sort((a, b) => {
    const aFinite = a.score != null
    const bFinite = b.score != null
    if (aFinite && bFinite && a.score !== b.score) {
      return direction === 'high' ? b.score - a.score : a.score - b.score
    }
    if (aFinite !== bFinite) return aFinite ? -1 : 1
    return a.idx - b.idx
  })
  return rows.slice(0, 3).map((x) => x.row)
}

function resolveMaterialSnapshotAsOf(health, decisionRows, day) {
  const healthDay = normalizeTradingDayKey(health?.snapshot_as_of)
  if (healthDay) return healthDay

  const counts = new Map()
  for (const row of Array.isArray(decisionRows) ? decisionRows : []) {
    const key = normalizeTradingDayKey(row?.snapshot_as_of)
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  let best = null
  let bestCount = -1
  for (const [key, count] of counts.entries()) {
    if (count > bestCount || (count === bestCount && (best == null || key > best))) {
      best = key
      bestCount = count
    }
  }
  return best || normalizeTradingDayKey(day)
}

function materialAction(row) {
  return normalizeActionText(row, normalizeDimensionScores(row)) || '觀望'
}

function renderMaterialMarkdownTable(rows) {
  if (!rows.length) return '_無_'
  return [
    '| 代碼 | 名稱 | 訊號分 | 動作 |',
    '|---|---|---:|---|',
    ...rows.map((row) => {
      const score = scoreOrNull(row?.signal_score)
      return `| ${row?.code || ''} | ${row?.name || ''} | ${score == null ? 'n/a' : score} | ${materialAction(row)} |`
    }),
  ].join('\n')
}

/**
 * Top |Δ| movers vs the previous decision day (both-sides-scored only).
 * Feeds both the markdown 素材包 and the HTML digest — 「訊號有沒有變化」
 * is exactly what the show talks about, so it belongs in the pack itself.
 */
function materialDeltaMovers(delta, limit = 3) {
  if (!delta || !delta.prevDay) return []
  return Object.entries(delta.byCode)
    .filter(([, d]) => !d.isNew && d.scoreDelta != null && d.scoreDelta !== 0)
    .sort((a, b) => Math.abs(b[1].scoreDelta) - Math.abs(a[1].scoreDelta) || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([code, d]) => ({ code, name: d.name || '', scoreDelta: d.scoreDelta, prevScore: d.prevScore }))
}

function buildMaterialDeltaLines(delta) {
  if (!delta || !delta.prevDay) return []
  const lines = ['', `### vs 上次 (${formatSnapshotAsOf(delta.prevDay)})`]
  const bullets = []
  for (const m of delta.migrations) {
    bullets.push(`- ${m.code} ${m.name}：${GROUP_LABEL[m.from] || m.from} → ${GROUP_LABEL[m.to] || m.to}`.trim())
  }
  for (const mover of materialDeltaMovers(delta)) {
    bullets.push(`- ${mover.code} ${mover.name}：訊號 ${mover.prevScore} → ${mover.prevScore + mover.scoreDelta}（${mover.scoreDelta > 0 ? '+' : ''}${mover.scoreDelta}）`.trim())
  }
  if (delta.added.length) bullets.push(`- 本期新增：${delta.added.map((a) => `${a.code} ${a.name}`.trim()).join('、')}`)
  if (delta.removed.length) bullets.push(`- 本期移出：${delta.removed.map((r) => `${r.code} ${r.name}`.trim()).join('、')}`)
  lines.push(bullets.length ? bullets.join('\n') : '_組別無遷移、訊號無變化_')
  return lines
}

function buildMaterialMarkdown(context) {
  const decisionRows = Array.isArray(context.decisionRows) ? context.decisionRows : []
  const topStrong = materialRankRows(decisionRows, 'high')
  const topWeak = materialRankRows(decisionRows, 'low')
  const actionableCount = decisionRows.filter((row) => materialAction(row) !== '觀望').length
  const overall = actionableCount
    ? `${actionableCount} 檔有訊號 / ${decisionRows.length - actionableCount} 檔觀望`
    : '全數觀望'
  const asOf = formatSnapshotAsOf(resolveMaterialSnapshotAsOf(context.health, decisionRows, context.day))
  return [
    `截至 ${asOf} 收盤`,
    '',
    `整體：${overall}`,
    '',
    '### Top 3 強',
    renderMaterialMarkdownTable(topStrong),
    '',
    '### Top 3 弱',
    renderMaterialMarkdownTable(topWeak),
    ...buildMaterialDeltaLines(context.delta),
  ].join('\n')
}

function renderMaterialHtmlTable(rows) {
  if (!rows.length) return '<p class="mat-empty">無</p>'
  return `<table class="mat-table"><thead><tr><th>代碼</th><th>名稱</th><th class="num">訊號分</th><th>動作</th></tr></thead><tbody>${rows
    .map((row) => {
      const score = scoreOrNull(row?.signal_score)
      return `<tr><td>${escapeHtml(row?.code || '')}</td><td>${escapeHtml(row?.name || '')}</td><td class="num">${score == null ? 'n/a' : score}</td><td>${escapeHtml(materialAction(row))}</td></tr>`
    })
    .join('')}</tbody></table>`
}

function renderMaterialPack(context) {
  const markdown = buildMaterialMarkdown(context)
  const decisionRows = Array.isArray(context.decisionRows) ? context.decisionRows : []
  const topStrong = materialRankRows(decisionRows, 'high')
  const topWeak = materialRankRows(decisionRows, 'low')
  const actionableCount = decisionRows.filter((row) => materialAction(row) !== '觀望').length
  const overall = actionableCount
    ? `${actionableCount} 檔有訊號 / ${decisionRows.length - actionableCount} 檔觀望`
    : '全數觀望'
  const asOf = formatSnapshotAsOf(resolveMaterialSnapshotAsOf(context.health, decisionRows, context.day))
  // The 30-second answer is rendered as scannable HTML; the raw markdown
  // (kept byte-identical for copy/paste into show notes) folds into
  // <details> so nobody scrolls a textarea inside an 11,000px page anymore.
  return `<div class="material-pack">
    <div class="material-head">
      <div><span class="eyebrow">MATERIAL</span><b>今日素材包</b></div>
      <span class="mat-asof">截至 ${escapeHtml(asOf)} 收盤 · 整體：${escapeHtml(overall)}</span>
    </div>
    <div class="material-digest">
      <div class="mat-col"><b>Top 3 強</b>${renderMaterialHtmlTable(topStrong)}</div>
      <div class="mat-col"><b>Top 3 弱</b>${renderMaterialHtmlTable(topWeak)}</div>
    </div>
    <details class="material-raw">
      <summary>原始 Markdown（節目筆記複製用）</summary>
      <div class="material-raw-head"><button type="button" class="copy-btn" onclick="var t=document.getElementById('material-md');var b=this;var fb=function(){t.focus();t.select();if(t.setSelectionRange){t.setSelectionRange(0,t.value.length);}var ok=false;try{ok=document.execCommand('copy');}catch(e){}b.textContent=ok?'已複製':'已選取,請手動複製';};if(navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){navigator.clipboard.writeText(t.value).then(function(){b.textContent='已複製'},fb);}else{fb();}">複製</button></div>
      <textarea id="material-md" readonly rows="13">${escapeHtml(markdown)}</textarea>
      <noscript><div class="copy-fallback">JavaScript 未啟用；可直接選取上方 Markdown 複製。</div></noscript>
    </details>
  </div>`
}

export function renderView1(context) {
  const { health, decisionRows, day } = context
  const { returnRows = [], runLog = [] } = context
  const level = health?.level || 'unknown'
  const levelColor = LEVEL_COLORS[level] || '#665E52'
  const returnByCode = new Map()
  for (const rr of returnRows) {
    if (rr && rr.code && !returnByCode.has(String(rr.code))) returnByCode.set(String(rr.code), rr)
  }
  const decisionCodes = new Set(decisionRows.map((r) => String(r.code)))
  const delta = context.delta || null
  const grouped = new Map(ACTION_GROUPS.map((g) => [g.key, []]))
  decisionRows.forEach((row, idx) => {
    grouped.get(classifyActionGroup(row))?.push({ row, idx })
  })
  // Within-group order = signal strength, not universe parse order — so the
  // page ranking and the 素材包 Top3 ranking never contradict each other.
  // Null scores sink to the bottom; ties keep the original order (stable).
  for (const items of grouped.values()) {
    items.sort((a, b) => {
      const as = scoreOrNull(a.row.signal_score)
      const bs = scoreOrNull(b.row.signal_score)
      if (as != null && bs != null && as !== bs) return bs - as
      if ((as != null) !== (bs != null)) return as != null ? -1 : 1
      return a.idx - b.idx
    })
  }
  const groupHtml = ACTION_GROUPS.map((g) => {
    const items = grouped.get(g.key) || []
    const cards = items.length
      ? items.map(({ row }, pos) => renderStockCard(row, pos, returnByCode.get(String(row.code)), day, delta)).join('\n')
      : '<div class="empty-group">本組目前沒有檔位</div>'
    return `<div class="grp" data-group="${g.key}">
      <div class="gl2"><span class="tag ${GROUP_CLASS[g.key]}">${escapeHtml(g.tag)}</span><span class="c">${items.length ? `${items.length} 檔 · ${escapeHtml(g.countSuffix)}` : '0 檔'}</span></div>
      ${cards}
    </div>`
  }).join('\n')

  // Sticky per-stock nav: the page is ~11,000px at 375px width with zero
  // anchors — jumping to a stock required scroll-hunting. Chip order mirrors
  // the rendered card order (group order + within-group signal sort).
  const navChips = ACTION_GROUPS.flatMap((g) =>
    (grouped.get(g.key) || [])
      .filter(({ row }) => row.code)
      .map(({ row }) => `<a class="nav-chip ${GROUP_CLASS[g.key]}" href="#stock-${escapeHtml(String(row.code))}">${escapeHtml(String(row.code))} ${escapeHtml(row.name || '')}</a>`)
  )
  const stockNav = navChips.length
    ? `<nav class="stock-nav" aria-label="個股快速跳轉"><a class="nav-chip top" href="#">↑ 頂部</a>${navChips.join('')}</nav>`
    : ''

  const orphans = returnRows.filter((rr) => rr && rr.code && !decisionCodes.has(String(rr.code)))
  const orphanLabel = decisionRows.length ? '對帳有、但不在本週決策表' : '本週無決策表,以下為對帳資料'
  const orphanReturnText = (o) => {
    // Prefer 含息總報酬; show 含息待補 when pending; never print raw as if it were
    // the total return. Legacy CSVs (no total_return_pct) fall back to return_pct but
    // MUST label it 價差（舊檔）— an unlabeled −72% beside a new row's 含息 +12% reads
    // as "含息 −72%" and would be read on-air as a total return (Qwen F1 / Codex pt.3).
    // The as-of date is shown inline so an orphan 含息 number is never read as current
    // (Codex N6).
    // Sign prefix so a positive orphan number is never misread as negative when it sits
    // next to a signed normal-row badge (Qwen Q3). `+` only for a real positive number.
    const signed = (v) => {
      const n = Number(v)
      return Number.isFinite(n) && n > 0 ? `+${v}` : `${v}`
    }
    if (o.total_return_pct != null && o.total_return_pct !== '') {
      const asOf = o.effective_as_of_label || o.effective_as_of
      // Orphan rows must render the cross-check warning too — otherwise a 2884-style
      // divergence (含息 22.59% but Δ7.74pp vs the independent reconstruction) is shown
      // as a clean number with no ⚠ (Codex U2).
      let w = ''
      if (o.return_warning === 'adj-vs-reconstruct-divergence' && o.crosscheck_delta_pp)
        w = ` ⚠交叉驗算背離Δ${o.crosscheck_delta_pp}pp`
      else if (o.return_warning === 'algorithm_check_unavailable') w = ' ⚠交叉驗算未涵蓋'
      else if (o.return_warning === 'crosscheck-endpoint-misalignment') w = ' ⚠端點未對齊'
      return `含息 ${signed(o.total_return_pct)}%${asOf ? `(截至 ${asOf})` : ''}${w}`
    }
    if (o.return_basis === 'pending') return '含息待補'
    return `價差（舊檔）${o.return_pct != null && o.return_pct !== '' ? signed(o.return_pct) : '?'}%`
  }
  const orphanBlock = orphans.length
    ? `<p class="pipeline-note">${orphanLabel}(${orphans.length}):${orphans
        .map((o) => `${escapeHtml(o.code)} ${escapeHtml(o.name || '')} ${escapeHtml(orphanReturnText(o))}`)
        .join(' · ')}</p>`
    : ''
  const latestGate = runLog[0]?.quality_gate
  const gatesFailed = Array.isArray(latestGate?.gates_failed) ? latestGate.gates_failed : []
  const gateLine = latestGate
    ? gatesFailed.length
      ? `Quality Gate:<span style="color:var(--bad)"> ${gatesFailed.length} 條失效</span>(${gatesFailed
          .map((g) => {
            const d = gateDetail(g)
            return `<span${d ? ` title="${escapeHtml(d)}"` : ''}>${escapeHtml(gateName(g))}</span>`
          })
          .join(', ')})`
      : 'Quality Gate:<span style="color:var(--ok)"> 全通過</span>'
    : 'Quality Gate:n/a'
  const uni = health?.universe_version_pinned
  const universeLine = uni ? `股池:版本 ${escapeHtml(String(uni))}(進出差異未產生)` : '股池:n/a'

  const sourceNotice = decisionRows.some((r) => normalizeDimensionScores(r).complete)
    ? '四維分數來自 health decision_rows 真值'
    : 'health artifact 尚無四維分數;本頁暫以觀望呈現'

  return `<section class="sec view1">
  <div class="h"><span class="n">Part 01</span><h2 class="t">本週訊號 · 該怎麼動</h2><span class="meta">${decisionRows.length} 檔 · 截至 ${escapeHtml(day || 'n/a')} · level <span style="color:${levelColor}">${escapeHtml(level)}</span></span></div>
  <div class="gl"></div>
  <div class="source-line">訊號分 = 估值 · 成長 · 籌碼 · 風控 四維加權 │ ${escapeHtml(sourceNotice)} │ run <code>${escapeHtml(health?.run_id || 'n/a')}</code></div>
  ${renderDeltaDigestLine(delta)}
  ${stockNav}
  ${renderMaterialPack({ health, decisionRows, day, delta })}
  ${decisionRows.length ? '' : '<div class="empty-group">No trade decisions yet</div>'}
  ${groupHtml}
  ${decisionRows.some((row) => row.valuation_band) ? `<p class="run-facts valuation-legend">${escapeHtml(LEGACY_VALUATION_LEGEND)}</p>` : ''}
  ${orphanBlock}
  <p class="run-facts">${gateLine} · ${universeLine} · 錄音可用性以上方狀態列為準</p>
</section>`
}

export function renderView2(context) {
  const { runLog, health } = context
  const timelineRuns = (runLog && runLog.length ? runLog : Array.isArray(health?.last_5_runs) ? health.last_5_runs : []).slice(0, 5)
  // 排程該跑而沒跑的 slot: without these rows, a week where three scheduled
  // runs silently never fired reads as three healthy green L0 lines.
  const missedSlots = computeMissedRunSlots(
    timelineRuns,
    context.now || (context.generatedAt ? new Date(context.generatedAt) : new Date())
  )
  const missedRowsHtml = missedSlots.map((m) => ({
    t: Date.parse(m.expected_at) || 0,
    html: `<div class="run missed-slot">
    <span class="t">${escapeHtml(formatTaipeiShort(m.expected_at))}</span>
    <span class="lv miss">缺</span>
    <span class="g"><span class="gk f">預期 run 未發生</span></span>
    <span class="src">排程 slot 無 run log · cron 未執行或未寫回</span>
  </div>`,
  }))
  const runRowsHtml = timelineRuns
        .map((e) => {
          const failed = Array.isArray(e?.quality_gate?.gates_failed) ? e.quality_gate.gates_failed : []
          const qKnown = e?.quality_gate && typeof e.quality_gate === 'object'
          const qPassed = qKnown ? e.quality_gate.passed === true : e.level === 'L0' || e.level === 'L1'
          const fill = typeof e?.fields_filled_rate === 'number' ? e.fields_filled_rate : null
          const sourceFail = (Array.isArray(e?.sources_failed) && e.sources_failed.length) || (Array.isArray(e?.sources_rate_limited) && e.sources_rate_limited.length)
          return `<div class="run">
    <span class="t">${escapeHtml(formatTaipeiShort(e.as_of) || e.attempt_id || '')}</span>
    <span class="lv" style="background:${LEVEL_COLORS[e.level] || '#665E52'}">${escapeHtml(e.level || 'n/a')}</span>
    <span class="g">
      <span class="gk ${qPassed ? 'p' : 'f'}">gate ${qPassed ? '✓' : `✗ ${failed.length}`}</span>
      <span class="gk ${fill == null || fill >= 0.95 ? 'p' : 'f'}">欄位 ${fill == null ? 'n/a' : Math.round(fill * 100) + '%'}</span>
      <span class="gk ${sourceFail ? 'f' : 'p'}">來源 ${sourceFail ? '✗' : '✓'}</span>
    </span>
    <span class="src">${escapeHtml(e.version || '')} · ${escapeHtml(String(e.duration_s ?? 'n/a'))}s · <code>${escapeHtml(e.attempt_id || '')}</code></span>
  </div>`
        })
  const rows = runRowsHtml.length || missedRowsHtml.length
    ? [
        ...timelineRuns.map((e, i) => ({ t: Date.parse(e?.as_of ?? '') || 0, html: runRowsHtml[i] })),
        ...missedRowsHtml,
      ]
        .sort((a, b) => b.t - a.t)
        .map((x) => x.html)
        .join('\n')
    : '<div class="empty-group">No runs yet</div>'

  const openIssues = (health?.open_issues || [])
    .map(
      (i) => `<li><code>${escapeHtml(i.dedupe_key)}</code> · ${escapeHtml(i.level)} · ${i.occurrences || 1}×</li>`
    )
    .join('\n')

  // Quality Gate 跳紅清單: aggregate which gates failed across recent runs (from
  // run.log quality_gate.gates_failed — health JSON has no gate detail). Per
  // 2026-06-05 views-wiring design.
  const gateCounts = new Map()
  for (const e of runLog) {
    const gf = Array.isArray(e?.quality_gate?.gates_failed) ? e.quality_gate.gates_failed : []
    for (const g of gf) {
      const name = gateName(g) // gates_failed entries are {gate,detail} objects, not strings
      if (!name) continue
      gateCounts.set(name, (gateCounts.get(name) || 0) + 1)
    }
  }
  const gateSummary = gateCounts.size
    ? `<div class="mini-block"><b>Quality Gate 跳紅(最近 ${runLog.length} runs)</b><ul>${[...gateCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([g, c]) => `<li><code>${escapeHtml(g)}</code> · ${c}×</li>`)
        .join('\n')}</ul></div>`
    : '<div class="mini-block">Quality Gate:最近無跳紅</div>'

  // Run-level source / fill-rate anomalies (NOT per-symbol — the data is
  // run-level, labeled honestly per design tiebreaker). Interactive per-field
  // lookup is deferred (static page can't query without a backend).
  const anomalies = runLog
    .filter((e) => {
      const failed = Array.isArray(e?.sources_failed) ? e.sources_failed : []
      const limited = Array.isArray(e?.sources_rate_limited) ? e.sources_rate_limited : []
      const fill = typeof e?.fields_filled_rate === 'number' ? e.fields_filled_rate : null
      return failed.length || limited.length || (fill != null && fill < 0.95)
    })
    .map((e) => {
      const failed = (e.sources_failed || []).map((s) => escapeHtml(String(s)))
      const limited = (e.sources_rate_limited || []).map((s) => escapeHtml(String(s)))
      const fill = typeof e.fields_filled_rate === 'number' ? `${Math.round(e.fields_filled_rate * 100)}%` : 'n/a'
      const parts = []
      if (failed.length) parts.push(`failed: ${failed.join(', ')}`)
      if (limited.length) parts.push(`rate-limited: ${limited.join(', ')}`)
      parts.push(`fill ${fill}`)
      return `<li><code>${escapeHtml(e.attempt_id || '')}</code> · ${parts.join(' · ')}</li>`
    })
    .join('\n')
  const anomalyBlock = anomalies
    ? `<div class="mini-block"><b>來源 / 欄位填充異常(run-level · 最近 ${runLog.length} runs)</b><ul>${anomalies}</ul></div>`
    : '<div class="mini-block">來源 / 填充:最近無異常</div>'

  return `<section class="sec view2">
  <div class="h"><span class="n">Part 02</span><h2 class="t">系統健康 · cron 管線</h2><span class="meta">最近 5 runs${missedSlots.length ? ` · <b>${missedSlots.length} 個排程 slot 未跑</b>` : ''}</span></div>
  <div class="gl"></div>
  <div class="runs">${rows}</div>
  <details class="pipeline-box"><summary><b>管線提醒</b> · 靜態 dev 備忘（點開）</summary><div class="pipeline-body">cadence 仍由 health.next_expected_run / systemd timer 決定;改每交易日屬 Phase C。SSH alias 若指向舊 IP,查 VM 時以部署 runbook 的實際 VM IP 為準。</div></details>
  ${gateSummary}
  ${anomalyBlock}
  ${openIssues ? `<div class="mini-block"><b>Open issues</b><ul>${openIssues}</ul></div>` : '<div class="mini-block">No open issues</div>'}
</section>`
}

// Single source of truth for the webfont request: three <link>s (preload /
// media-swap stylesheet / noscript fallback) MUST reference the identical
// URL or the preload fetches a different subset than the applied sheet.
export const DASHBOARD_FONT_HREF =
  'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;700&family=Jost:wght@400;500;700&family=Noto+Sans+TC:wght@400;500;700;900&display=swap'

export function renderHtml(context) {
  const generatedAt = context.now ? context.now.toISOString() : new Date().toISOString()
  // Thread a single generatedAt through the freshness bar + blob so the baked
  // bar, the embedded snapshot, and the <noscript> note all agree.
  const ctx = { ...context, generatedAt }
  const blob = buildHealthBlob(context.health, generatedAt)
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>韭菜之聲 · podcast cron dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preload" as="style" href="${DASHBOARD_FONT_HREF}">
<link rel="stylesheet" href="${DASHBOARD_FONT_HREF}" media="print" onload="this.media='all'">
<noscript><link rel="stylesheet" href="${DASHBOARD_FONT_HREF}"></noscript>
<style>
  /* Text tokens re-tuned 2026-07-04 (R1 contrast pass, WCAG AA on cream/paper):
     --micro 4.85:1+ (was 2.37) · --gloss 5.52:1+ (was 3.99) · --ok 5.95:1 on
     paper + 6.36:1 as white-text bg (was 3.4/3.97) · --bad 5.22:1+ (was 4.45).
     --o stays the brand orange: large display text + graphics only (3.09:1),
     never 13-16px body copy. --neg stays as a graphic/track tone, no text. */
  :root { --cream:#F4EEE1; --paper:#FBF7EE; --ink:#23201B; --o:#F0501C; --neg:#A2937F; --micro:#746557; --line:#E4DACA; --ok:#2E6B44; --warn:#C8821E; --warn-text:#96610D; --bad:#B03A24; --gloss:#665E52; }
  * { box-sizing:border-box; }
  [hidden] { display:none !important; }
  body { margin:0; background:var(--cream); color:var(--ink); font-family:"Noto Sans TC","PingFang TC",-apple-system,BlinkMacSystemFont,sans-serif; border-top:6px solid var(--ink); }
  /* Paper grain: uniform 3% fractal noise overlay — sits above everything
     (z-index over the sticky nav) so the texture never "cuts off" at panels. */
  body::after { content:''; position:fixed; inset:0; z-index:40; pointer-events:none; opacity:.03; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='120' height='120' filter='url(%23n)'/%3E%3C/svg%3E"); }
  code { font-family:"IBM Plex Mono","SF Mono",Consolas,monospace; font-size:.92em; }
  .wrap { max-width:1040px; margin:0 auto; padding:54px 56px 70px; }
  .top { display:flex; justify-content:space-between; align-items:flex-end; gap:28px; border-bottom:1px solid var(--ink); padding-bottom:26px; position:relative; }
  .top::after { content:''; position:absolute; right:0; bottom:-9px; width:148px; height:8px; background:var(--ink); }
  .top::before { content:""; position:absolute; left:0; bottom:-1px; width:130px; height:3px; background:var(--o); }
  .brand .k { font-family:"Jost","Noto Sans TC",sans-serif; font-size:13px; font-weight:500; letter-spacing:.34em; text-transform:uppercase; color:var(--micro); }
  .brand h1 { font-family:"Jost","Noto Sans TC",sans-serif; font-weight:900; font-size:58px; line-height:1.02; margin:6px 0 0; letter-spacing:.02em; }
  .brand h1 .dot { display:inline-block; width:.42em; height:.42em; margin-left:.14em; border-radius:50%; background:var(--o); }
  .fresh { text-align:right; min-width:340px; }
  .fresh .lab { font-family:"IBM Plex Mono"; font-size:15px; letter-spacing:2px; color:var(--micro); }
  /* Corner policy (v2 Brutalist): surfaces/buttons/inputs = 0 · status chips = 2px
     · true circles (dots) = 50%. No other radii. */
  .fb-pill { display:inline-flex; align-items:center; gap:9px; margin-top:7px; border:1.5px solid currentColor; font-size:21px; font-weight:900; padding:8px 18px; border-radius:2px; }
  .fb-pill.ok { background:#e3efe7; color:var(--ok); }
  .fb-pill.bad { background:#fae7df; color:var(--bad); animation:pulse 2.4s ease-in-out infinite; }
  .fb-dot { width:9px; height:9px; border-radius:50%; background:currentColor; flex:0 0 auto; }
  .fresh-flags { display:flex; justify-content:flex-end; gap:7px; flex-wrap:wrap; margin-top:8px; }
  .fb-flag { font-size:13px; font-weight:900; padding:3px 9px; border-radius:2px; border:1px solid currentColor; }
  .fb-flag.bad,.fb-flag.crash { color:var(--bad); background:#fae7df; }
  .fb-flag.calm { color:var(--gloss); background:#efe6d7; }
  .fb-flag.warn { color:var(--warn-text); background:#F8EDD9; }
  .fb-flag.reload { color:var(--ok); background:#e3efe7; } .fb-flag.reload a { color:var(--ok); font-weight:900; }
  .fresh .sub { margin-top:9px; font-size:16px; color:var(--gloss); font-weight:500; }
  .fb-muted { margin-top:4px; color:var(--micro); font-size:13px; }
  .noscript-warn { margin-top:16px; color:var(--bad); border:1px solid var(--bad); background:#fae7df; padding:10px 12px; border-radius:0; font-size:13px; }
  .sec { margin-top:48px; }
  .sec .h { display:flex; align-items:baseline; gap:16px; }
  .sec .h .n { font-family:"Jost",sans-serif; font-size:13px; font-weight:700; letter-spacing:.42em; text-transform:uppercase; color:#B8380F; align-self:center; white-space:nowrap; }
  .sec .h .t { font-family:"Jost","Noto Sans TC",sans-serif; font-size:34px; font-weight:900; letter-spacing:.06em; margin:0; }
  .sec .h .meta { margin-left:auto; font-family:"IBM Plex Mono"; font-size:16px; color:var(--micro); letter-spacing:1px; }
  .sec .gl { position:relative; height:1px; background:var(--ink); margin-top:16px; } .sec .gl::before { content:''; position:absolute; left:0; top:-4px; width:96px; height:8px; background:var(--o); }
  .source-line { margin-top:13px; font-size:15px; color:var(--gloss); font-family:"IBM Plex Mono","Noto Sans TC"; letter-spacing:.3px; }
  .delta-line { margin-top:6px; font-size:15px; color:var(--gloss); font-family:"IBM Plex Mono","Noto Sans TC"; letter-spacing:.3px; }
  .stock-nav { position:sticky; top:0; z-index:30; display:flex; gap:8px; overflow-x:auto; padding:10px 4px; margin-top:14px; background:var(--cream); border-bottom:1px solid var(--line); -webkit-overflow-scrolling:touch; }
  .nav-chip { flex:0 0 auto; font-size:13px; font-weight:700; font-family:"Jost","Noto Sans TC",sans-serif; letter-spacing:.06em; color:var(--ink); background:var(--paper); border:1px solid var(--line); border-radius:0; padding:4px 10px; text-decoration:none; }
  .nav-chip.in { border-color:#C93E12; } .nav-chip.out { border-color:var(--ink); } .nav-chip.top { color:var(--gloss); }
  .card { scroll-margin-top:64px; }
  .material-pack { margin-top:18px; padding:16px; background:var(--paper); border:1px solid var(--line); border-radius:0; }
  .material-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:10px; }
  .material-head .eyebrow { display:block; font-family:"IBM Plex Mono"; font-size:12px; letter-spacing:1.6px; color:var(--micro); font-weight:700; }
  .material-head b { display:block; font-size:21px; }
  .copy-btn { appearance:none; border:1px solid var(--ink); background:var(--ink); color:#fff; border-radius:0; min-height:44px; min-width:44px; padding:0 16px; font-weight:900; cursor:pointer; }
  .copy-btn:hover { background:#3A352D; } .copy-btn:active { transform:translateY(1px); }
  .copy-btn:focus-visible { outline:3px solid var(--o); outline-offset:2px; }
  #material-md { width:100%; min-height:238px; resize:vertical; border:1px solid var(--line); border-radius:0; background:#fffaf1; color:var(--ink); padding:12px; font-family:"SF Mono",Consolas,monospace; font-size:16px; line-height:1.55; }
  .copy-fallback { margin-top:8px; color:var(--gloss); font-size:13px; }
  .mat-asof { font-size:13px; color:var(--gloss); text-align:right; }
  .material-digest { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
  .mat-col b { display:block; font-size:15px; margin-bottom:6px; }
  .mat-table { width:100%; border-collapse:collapse; font-size:13px; }
  .mat-table th,.mat-table td { text-align:left; padding:4px 8px 4px 0; border-bottom:1px solid var(--line); }
  .mat-table th { font-size:12px; color:var(--micro); font-weight:700; }
  .mat-table .num { text-align:right; font-variant-numeric:tabular-nums; }
  .mat-empty { color:var(--gloss); font-size:13px; }
  .material-raw { margin-top:12px; }
  .material-raw summary { cursor:pointer; font-size:13px; color:var(--gloss); font-weight:700; }
  .material-raw-head { display:flex; justify-content:flex-end; margin:8px 0; }
  .grp { margin-top:30px; }
  .gl2 { display:flex; align-items:center; gap:12px; font-size:21px; font-weight:900; letter-spacing:.08em; }
  .gl2 .tag { font-size:16px; font-weight:900; color:#fff; padding:4px 14px; border-radius:2px; }
  /* in: deepened brand orange so 13px white text clears AA (5.02:1 vs 3.58 on
     --o). wa: soft chip with ink text (13.1:1) — the neutral action reads as
     paper, entry/exit stay solid; white-on-#A2937F was 2.99:1 across all 10
     cards. */
  .tag.in,.action.in { background:#C93E12; } .tag.wa,.action.wa { background:#EFE6D7; color:var(--ink); } .tag.out,.action.out { background:var(--ink); }
  .gl2 .c { color:var(--micro); font-family:"IBM Plex Mono"; font-weight:500; font-size:16px; }
  .card { background:var(--paper); border:1px solid var(--line); border-radius:0; padding:22px 26px; margin-top:14px; display:grid; grid-template-columns:1fr 132px; gap:14px 24px; animation:fadeUp .6s cubic-bezier(.2,.8,.2,1) both; animation-delay:calc(var(--i,0) * 70ms); }
  .card.lead { border-left:4px solid var(--o); }
  .nmrow { display:flex; align-items:baseline; gap:13px; flex-wrap:wrap; }
  .nmrow .nm { font-size:34px; font-weight:900; }
  .nmrow .cd { font-family:"IBM Plex Mono"; font-size:18px; color:var(--micro); font-weight:500; }
  .nmrow .lb { font-size:16px; color:var(--gloss); font-weight:500; }
  .card-chips { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
  .action,.micro-pill { display:inline-flex; align-items:center; min-height:24px; border-radius:2px; padding:3px 9px; font-size:13px; font-weight:900; color:#fff; }
  .micro-pill { color:var(--gloss); background:#EFE6D7; border:1px solid var(--line); }
  .micro-pill.up { color:var(--ok); background:#e3efe7; } .micro-pill.down { color:var(--bad); background:#fae7df; } .micro-pill.muted { color:var(--gloss); } .micro-pill.wide { max-width:100%; color:var(--gloss); }
  /* 報酬 direction pills: 漲橘跌灰 (Taiwan market + brand constant) — status
     pills above keep green-good/red-bad semantics; price direction must not
     reuse them (green up read as western convention, inverted for TW). */
  .micro-pill.ret-up,.micro-pill.delta-up { color:#B8380F; background:#FAE3D8; } .micro-pill.ret-down,.micro-pill.delta-down { color:var(--gloss); background:#EFE6D7; }
  .micro-pill.delta-new { color:var(--ink); background:#EFE6D7; }
  .micro-pill .dot { width:8px; height:8px; border-radius:50%; display:inline-block; margin-right:6px; }
  .ret-tip { display:inline-block; position:relative; }
  .ret-tip summary { list-style:none; cursor:pointer; }
  .ret-tip summary::-webkit-details-marker { display:none; }
  .tip-body { display:none; }
  .ret-tip[open] .tip-body { display:block; position:absolute; top:calc(100% + 6px); left:auto; right:0; z-index:50; max-width:min(320px, calc(100vw - 36px)); background:var(--paper); border:1px solid var(--line); border-radius:0; padding:6px 10px; font-size:13px; color:var(--ink); white-space:normal; overflow-wrap:anywhere; box-shadow:0 4px 14px rgba(35,32,27,.12); }
  .score { text-align:right; border-left:1px solid var(--line); padding-left:20px; }
  .score .v { font-family:"Jost",sans-serif; font-size:40px; font-weight:700; letter-spacing:-.02em; line-height:1; }
  /* lo: deep tan 4.24:1 on paper (large-text AA) — was --neg at 2.80:1, i.e.
     the scores most needing attention were the least readable. na ('--') gets
     the standard muted text tone, distinct from a real low score. */
  .score .v.hi { color:var(--o); } .score .v.mid { color:var(--ink); } .score .v.lo { color:#8A7259; } .score .v.na { color:var(--micro); }
  .score .s { font-size:12px; color:var(--micro); font-family:"Jost","Noto Sans TC",sans-serif; letter-spacing:.18em; text-transform:uppercase; }
  .dims { display:grid; grid-template-columns:repeat(4,minmax(104px,1fr)); gap:16px 20px; margin-top:18px; }
  .dim { min-width:0; }
  .dim .dl { font-size:15px; color:var(--gloss); font-weight:700; display:flex; align-items:center; gap:6px; }
  .dim .dl b { margin-left:auto; font-family:"IBM Plex Mono"; color:var(--ink); }
  .dim .dot { width:8px; height:8px; border-radius:50%; flex:0 0 auto; }
  .dot.g,.dim.g .bar i { background:var(--ok); } .dot.y,.dim.y .bar i { background:var(--warn); } .dot.r,.dim.r .bar i { background:var(--bad); } .dot.na,.dim.na .bar i { background:var(--micro); }
  .dim .bar { position:relative; height:6px; background:#e7ddcc; border-radius:0; overflow:hidden; margin-top:5px; }
  .dim .bar::after { content:''; position:absolute; left:60%; top:0; bottom:0; width:2px; background:var(--ink); opacity:.35; }
  .dim .bar i { display:block; height:100%; border-radius:0; width:var(--w); animation:barGrow 1.1s cubic-bezier(.2,.8,.2,1) both; }
  .dim .dv { display:block; margin-top:5px; font-size:12px; line-height:1.35; color:var(--micro); }
  .trig { grid-column:1/3; border-top:1px dashed var(--line); padding-top:13px; display:flex; gap:18px 30px; flex-wrap:wrap; font-size:16px; }
  .trig .hold { color:var(--ok); font-weight:900; } .trig .exit { color:var(--bad); font-weight:900; } .trig .x { color:var(--gloss); font-weight:500; }
  .why { grid-column:1/3; color:var(--gloss); font-size:15px; line-height:1.55; border-left:3px solid var(--o); padding-left:14px; }
  .empty-group,.pipeline-note,.run-facts,.mini-block,.pipeline-box { background:var(--paper); border:1px solid var(--line); border-radius:0; padding:14px 16px; color:var(--gloss); margin-top:14px; }
  .run-facts { font-size:13px; line-height:1.6; }
  .runs { margin-top:24px; display:flex; flex-direction:column; gap:0; }
  .run { display:grid; grid-template-columns:130px 70px 1fr auto; gap:18px; align-items:center; padding:15px 4px; border-bottom:1px solid var(--line); font-size:18px; }
  .run .t { font-family:"IBM Plex Mono"; color:var(--gloss); }
  .run .lv { font-weight:900; font-size:15px; color:#fff; border-radius:2px; padding:3px 0; text-align:center; }
  .run .lv.miss { background:#96610D; }
  .run.missed-slot .src { color:var(--gloss); }
  .run .g { display:flex; gap:7px; flex-wrap:wrap; }
  .gk { font-size:13px; padding:3px 10px; border-radius:2px; font-weight:700; }
  .gk.p { background:#e3efe7; color:var(--ok); } .gk.f { background:#f7e2dc; color:var(--bad); }
  .run .src { font-family:"IBM Plex Mono"; font-size:13px; color:var(--micro); text-align:right; }
  .score .v,.micro-pill,.run .t,.run .src,.mat-table .num { font-variant-numeric:tabular-nums; }
  .pipeline-box { border-left:4px solid var(--warn); font-size:16px; }
  .pipeline-box summary { cursor:pointer; }
  .pipeline-box .pipeline-body { margin-top:8px; }
  .pipeline-box b { color:var(--warn-text); }
  .mini-block ul { margin:8px 0 0 20px; padding:0; }
  .foot { margin-top:46px; padding-top:22px; border-top:1px solid var(--line); font-family:"IBM Plex Mono"; font-size:15px; color:var(--micro); letter-spacing:1px; text-align:center; }
  @keyframes fadeUp { from { opacity:0; transform:translateY(14px); } to { opacity:1; transform:none; } }
  @keyframes barGrow { from { width:0; } to { width:var(--w); } }
  @keyframes pulse { 0%,100% { box-shadow:0 0 0 0 rgba(192,67,43,0); } 50% { box-shadow:0 0 0 6px rgba(192,67,43,.10); } }
  @media (prefers-reduced-motion: reduce) {
    .card,.dim .bar i,.fb-pill.bad { animation:none; }
  }
  @media print {
    body { background:#fff; border-top:none; }
    body::after { display:none; }
    .stock-nav,.copy-btn,.material-raw { display:none; }
    .card,.material-pack,.mini-block,.run { break-inside:avoid; }
    .card { animation:none; }
  }
  @media (max-width: 760px) {
    .wrap { padding:32px 18px 44px; }
    .top { align-items:flex-start; flex-direction:column; }
    .brand h1 { font-size:40px; }
    .fresh { min-width:0; width:100%; text-align:left; }
    .fresh-flags { justify-content:flex-start; }
    .sec .h { flex-wrap:wrap; gap:8px 12px; }
    .sec .h .t { font-size:24px; }
    .sec .h .meta { margin-left:0; width:100%; }
    .card { grid-template-columns:1fr; padding:18px; }
    .score { text-align:left; display:flex; align-items:center; gap:14px; flex-wrap:wrap; border-left:none; padding-left:0; }
    .score .s { width:100%; }
    .dims { grid-template-columns:1fr 1fr; }
    .trig,.why { grid-column:1; }
    .run { grid-template-columns:1fr; gap:8px; }
    .run .lv { width:70px; }
    .run .src { text-align:left; }
    .material-head { align-items:flex-start; }
    .material-digest { grid-template-columns:1fr; }
    .copy-btn { flex:0 0 auto; }
  }
</style>
</head>
<body>
<div class="wrap">
  ${renderFreshnessBar(ctx)}
  <noscript><div class="noscript-warn">⚠️ JavaScript 未啟用，無法即時驗證新鮮度。本頁產生於 ${escapeHtml(generatedAt)}；snapshot 狀態 = ${escapeHtml(String(blob.snapshot_freshness_status || 'legacy'))}；snapshot_as_of = ${escapeHtml(String(blob.snapshot_as_of || 'n/a'))}。</div></noscript>
  ${renderView1(context)}
  ${renderView2(context)}
  <footer class="foot">韭菜之聲 · podcast cron dashboard · Generated ${escapeHtml(generatedAt)} · 非投資建議</footer>
</div>
  ${renderHealthBlobScript(blob)}
  ${renderBehaviorScript()}
</body>
</html>`
}

/* ───────── Main ───────── */

export async function renderDashboard(opts = {}) {
  assertPodcastTestOutputs({ outputPath: opts.outputPath }, ROOT)
  const healthPath = opts.healthPath || HEALTH_PATH
  const podcastDir = opts.podcastDir || PODCAST_DIR
  const outputPath = opts.outputPath || OUTPUT_PATH

  let health = null
  if (existsSync(healthPath)) {
    try {
      health = JSON.parse(await readFile(healthPath, 'utf8'))
    } catch {
      health = null
    }
  }

  const day = opts.day || (await findLatestDay(podcastDir))

  let decisionRows = []
  let returnRows = []
  if (day) {
    const tdPath = path.join(podcastDir, day, 'trade-decision.md')
    if (existsSync(tdPath)) {
      try {
        decisionRows = parseTradeDecisionMd(await readFile(tdPath, 'utf8'))
      } catch {
        // ignore
      }
    }
    // 對賬(報酬): the tracking-performance CSV produced by the cron (PR #352).
    // Missing/unreadable CSV degrades gracefully — View 1 shows 無對帳.
    const csvPath = path.join(podcastDir, day, `tracking-performance-${day}.csv`)
    if (existsSync(csvPath)) {
      try {
        returnRows = parseTrackingPerformanceCsv(await readFile(csvPath, 'utf8'))
      } catch {
        returnRows = []
      }
    }
  }
  decisionRows = mergeDecisionRows(decisionRows, parseDecisionRowsFromHealth(health))

  // Δ vs 上次: the previous decision day sits in the adjacent day dir; the
  // page must answer 「訊號有沒有變化」 without the listener diffing two runs
  // by hand. Missing/unparseable previous table degrades to no-delta (first
  // snapshot ever is legitimate), never to a fabricated zero-change digest.
  let delta = null
  if (day && decisionRows.length) {
    try {
      const prevDay = await findPreviousDecisionDay(podcastDir, day)
      if (prevDay) {
        const prevRows = parseTradeDecisionMd(await readFile(path.join(podcastDir, prevDay, 'trade-decision.md'), 'utf8'))
        if (prevRows.length) delta = computeDecisionDelta(decisionRows, prevRows, prevDay)
      }
    } catch {
      delta = null
    }
  }

  // View 2 history: scan day dirs for true cross-day history (per 2026-06-05
  // decision §D3) instead of only the latest day's run.log.jsonl, which could
  // never show whether a prior Mon/Wed/Fri run failed or was skipped. Falls
  // back to the latest day's log if the cross-day scan yields nothing.
  let runLog = []
  try {
    runLog = await collectRecentRunEntries(podcastDir, { limit: 5 })
  } catch {
    runLog = []
  }
  if (runLog.length === 0 && day) {
    const logPath = path.join(podcastDir, day, 'run.log.jsonl')
    if (existsSync(logPath)) {
      try {
        runLog = parseRunLog(await readFile(logPath, 'utf8'))
      } catch {
        // ignore
      }
    }
  }

  const html = renderHtml({ health, day, decisionRows, returnRows, runLog, delta, now: opts.now })
  await mkdir(path.dirname(outputPath), { recursive: true })
  const outputTmpPath = `${outputPath}.tmp.${process.pid}`
  try {
    await writeFile(outputTmpPath, html, 'utf8')
    await rename(outputTmpPath, outputPath)
  } catch (err) {
    await unlink(outputTmpPath).catch(() => {})
    throw err
  }

  // R4 fix + R5 refinements (codex round 1, B3 + E3):
  //   - Resolve publishPath from opts → env → VM-default auto-detect.
  //   - Auto-detect only kicks in when `/var/www/podcast-dashboard/` already
  //     exists on disk, so local dev machines never accidentally write to a
  //     system path; on jcv-dev / bigstock VMs the dir is provisioned by the
  //     systemd unit's runbook setup so manual `node scripts/podcast-cron.mjs`
  //     reruns also refresh nginx without operators having to remember an env.
  //   - On publish failure, return structured `publishError` so cron / ops
  //     dashboard can distinguish "no publish requested" (publishedTo=null,
  //     publishError=null) from "publish attempted and failed" (publishedTo
  //     null, publishError set). Cron run itself stays successful — data
  //     trustworthiness is not affected by the static-file copy step.
  // R7 fix (CI isolation): vmDefaultDir resolves per-call from opts → env →
  // hardcoded `/var/www/podcast-dashboard`, so tests can pin it to a
  // nonexistent path (env or opt) on CI runners that have a real
  // `/var/www/podcast-dashboard/` left from prior jobs.
  // R8 fix (production safety): test processes never auto-detect vmDefaultDir,
  // so a synthetic fixture cannot publish into a real nginx root by accident.
  const vmDefaultDir =
    opts.vmDefaultDir ?? process.env.PODCAST_DASHBOARD_VM_DEFAULT_DIR ?? DEFAULT_VM_PUBLISH_DIR
  const publishPath =
    opts.publishPath ||
    process.env.PODCAST_DASHBOARD_PUBLISH_PATH ||
    (!isTestEnv() && existsSync(vmDefaultDir) ? path.join(vmDefaultDir, 'index.html') : null)
  let publishedTo = null
  let publishError = null
  let publishMode = null
  if (publishPath && publishPath !== outputPath) {
    publishMode = opts.publishPath
      ? 'explicit'
      : process.env.PODCAST_DASHBOARD_PUBLISH_PATH
        ? 'env'
        : 'vm-default'
    // R6 fix (codex round 2, G3): atomic write — write to a sibling tmp file
    // then rename onto publishPath, so nginx never serves a half-written HTML
    // if reads race a write. Tmp file lives in the same dir to keep the
    // rename atomic on POSIX (cross-device rename would fall back to copy).
    const tmpPath = `${publishPath}.tmp.${process.pid}`
    try {
      await mkdir(path.dirname(publishPath), { recursive: true })
      await writeFile(tmpPath, html, 'utf8')
      await rename(tmpPath, publishPath)
      publishedTo = publishPath
    } catch (err) {
      publishError = err?.message ? String(err.message) : String(err)
      process.stderr.write(
        `[render-podcast-dashboard] publish to ${publishPath} (${publishMode}) failed: ${publishError}\n`
      )
      // best-effort cleanup if tmp got created before the failing step
      await unlink(tmpPath).catch(() => {})
    }
  }

  // G8 fix (codex 2026-05-31): publish the latest health JSON alongside
  // index.html so the nginx `location = /podcast-cron/health.json` route
  // actually serves something (was always 404 before — health JSON lived
  // only in `.tmp/server-health/podcast-cron-latest.json` which is not
  // exposed by nginx). Same atomic tmp+rename pattern as index.html.
  // Only publishes when publishPath is active AND a health snapshot was
  // loaded successfully (else we'd publish stale or empty JSON).
  let healthPublishedTo = null
  let healthPublishError = null
  if (publishedTo && health) {
    const healthPublishPath = path.join(path.dirname(publishPath), 'health.json')
    const healthTmpPath = `${healthPublishPath}.tmp.${process.pid}`
    try {
      await writeFile(healthTmpPath, JSON.stringify(health, null, 2), 'utf8')
      await rename(healthTmpPath, healthPublishPath)
      healthPublishedTo = healthPublishPath
    } catch (err) {
      healthPublishError = err?.message ? String(err.message) : String(err)
      process.stderr.write(
        `[render-podcast-dashboard] health publish to ${healthPublishPath} failed: ${healthPublishError}\n`
      )
      await unlink(healthTmpPath).catch(() => {})
    }
  }

  return {
    day,
    decisionCount: decisionRows.length,
    runLogCount: runLog.length,
    htmlBytes: html.length,
    outputPath,
    publishedTo,
    publishError,
    publishMode,
    healthPublishedTo,
    healthPublishError,
  }
}

if (isMainModule(import.meta.url)) {
  renderDashboard()
    .then((r) => {
      process.stdout.write(JSON.stringify(r, null, 2) + '\n')
    })
    .catch((error) => {
      process.stderr.write(`[render-podcast-dashboard] ${error?.stack || error}\n`)
      process.exit(1)
    })
}
