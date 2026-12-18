#!/usr/bin/env node
// @ts-check
/**
 * podcast-cron.mjs
 *
 * Main entry for systemd jcv-podcast-snapshot.service.
 *
 * Per `docs/podcast/2026-05-29-mvp-cron-plan.md` v0.2:
 *   - Reads docs/podcast/tracking-universe.md (roster 大小由檔案決定，不寫死)
 *   - Fetches per-stock data via FinMind governor
 *   - Computes signal_score + Quality Gate
 *   - Writes 4 artifacts atomically: research-notes.md / trade-decision.md / draft.md / run.log.jsonl
 *   - Writes .tmp/server-health/podcast-cron-latest.json
 *   - Exit 0 on L0-L4, exit 1 on BLOCK
 *
 * Mode resolution (from $PODCAST_CRON_MODE env or fallback to weekday):
 *   - V1 (Mon 16:40): full week anchor
 *   - V2 (Wed 16:00): mid-week correction (16:00 等三大法人日報發布)
 *   - V3 (Fri 16:00): weekend consolidation
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check directive at top.
 * Per memory feedback_number_null_zero_trap: explicit null guards before Number().
 */
import { isMainModule } from './lib/is-main-module.mjs'
import { readFile, writeFile, mkdir, readdir, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { resolveWorkspaceRoot } from './lib/workspace-root.mjs'
import YAML from 'yaml'

import { buildTradeDecisionRow } from './lib/trade-decision-algo.mjs'
import { valuateStock } from './lib/podcast-valuation.mjs'
import {
  LEGACY_VALUATION_HEADER,
  LEGACY_VALUATION_LEGEND,
  discloseLegacyValuationBand,
} from './lib/podcast-valuation-disclosure.mjs'
import {
  runQualityGate,
  computeMutationBaseline,
  deriveSnapshotPctChange,
} from './lib/quality-gate.mjs'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import { computeRecentL3Failures, collectRecentRuns } from './lib/podcast-cron-history.mjs'
import {
  buildDecisionHistorySnapshot,
  writeDecisionHistorySnapshot,
} from './lib/podcast-decision-history.mjs'
import { notifyForRun } from './lib/podcast-cron-notify.mjs'
import { assertPodcastTestOutputs } from './lib/podcast-test-outputs.mjs'
import { renderDashboard } from './render-podcast-dashboard.mjs'
import { buildAdjustedRiskInput, scoreStock } from './lib/podcast-scoring.mjs'
import { buildContextSummaryByCode } from './lib/podcast-context-enricher.mjs'
import {
  buildReturnReconciliation,
  renderReturnTableMarkdown,
  renderReturnTableCsv,
} from './lib/podcast-return-reconciliation.mjs'
import { getTaipeiClock, normalizeTradingDayKey } from '../src/lib/datetime.js'
import { resolveDegradedFreshness, tradingDaysSince } from '../src/lib/freshness.js'

// State root, not code root — see scripts/lib/workspace-root.mjs.
const ROOT = resolveWorkspaceRoot(import.meta.url, 1)
const UNIVERSE_PATH = path.join(ROOT, 'docs/podcast/tracking-universe.md')
const SERVER_HEALTH_PATH = path.join(ROOT, '.tmp/server-health/podcast-cron-latest.json')

const ASIA_TAIPEI_OFFSET_MIN = 8 * 60

export const PODCAST_CRON_HELP = `Usage: node scripts/podcast-cron.mjs [--help]

Run the podcast cron once and write podcast artifacts, health JSON, and dashboard output.

Options:
  -h, --help    Show this help and exit without running the cron or writing files.
`

export function hasPodcastCronHelpFlag(argv = process.argv.slice(2)) {
  return argv.some((arg) => arg === '--help' || arg === '-h')
}

export function printPodcastCronHelp(stdout = process.stdout) {
  stdout.write(PODCAST_CRON_HELP)
}

// L2 momentum re-rating (D1 run-up refund + D2 label-aware weights + D3 吸籌 up-route).
// Default OFF so the live口徑 is unchanged until the action-level backtest passes; enable
// in prod with PODCAST_MOMENTUM_RERATING=1. Per docs/decisions/2026-06-29-podcast-signal-momentum-rerating.md.
const MOMENTUM_RERATING = process.env.PODCAST_MOMENTUM_RERATING === '1'

// 族群同向 → catalyst 降級的分組。權威來源與「為什麼成員數變動時 ratio 要跟著改」
// 寫在 leaf module 裡；放那邊是為了讓 check:roster-policy-parity 讀得到值，
// 又不必 import 這支會拉起整條 runtime graph 的 cron entrypoint。
export { PODCAST_GROUP_POLICIES } from './lib/roster-group-policies.mjs'
import { PODCAST_GROUP_POLICIES as ROSTER_PODCAST_GROUP_POLICIES } from './lib/roster-group-policies.mjs'

/* ───────── Pure helpers ───────── */

/**
 * Coerce to a finite number, or null. Unlike Number(x), null/undefined/'' → null
 * (NOT 0) — a fabricated 0 age would masquerade as fresh and pass the freshness gate.
 * Per memory feedback_number_null_zero_trap.
 * @param {unknown} v
 * @returns {number | null}
 */
function finiteOrNull(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj || {}, key)
}

function stringOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/**
 * Resolve current run_id (YYYYMMDD-HHMM in Asia/Taipei).
 * @param {Date} now
 */
export function resolveRunId(now) {
  const utc = now.getTime() + now.getTimezoneOffset() * 60_000
  const taipei = new Date(utc + ASIA_TAIPEI_OFFSET_MIN * 60_000)
  return `${taipei.getFullYear()}${pad2(taipei.getMonth() + 1)}${pad2(taipei.getDate())}-${pad2(taipei.getHours())}${pad2(taipei.getMinutes())}`
}

/**
 * Resolve V1/V2/V3 mode from current time or env override.
 * @param {Date} now
 * @param {string | undefined} envOverride
 * @returns {'V1' | 'V2' | 'V3'}
 */
export function resolveMode(now, envOverride) {
  if (envOverride === 'V1' || envOverride === 'V2' || envOverride === 'V3') return envOverride
  const utc = now.getTime() + now.getTimezoneOffset() * 60_000
  const taipei = new Date(utc + ASIA_TAIPEI_OFFSET_MIN * 60_000)
  const dow = taipei.getDay() // 0=Sun..6=Sat
  if (dow === 1) return 'V1'
  if (dow === 3) return 'V2'
  if (dow === 5) return 'V3'
  // Manual run on weekend / off-day: default V1 framework.
  return 'V1'
}

// computeNextExpectedRun moved to scripts/lib/podcast-schedule.mjs (2026-07-04
// UX R3): the dashboard renderer needs the same schedule to surface missed
// slots, and importing this entrypoint from the renderer would be a module
// cycle (this file imports renderDashboard). Re-exported so existing callers
// and tests keep their import path.
import { computeNextExpectedRun } from './lib/podcast-schedule.mjs'
export { computeNextExpectedRun }

/**
 * Compute next attempt_id from existing run.log.jsonl and immutable snapshots.
 * A process can fail after the snapshot rename but before appending its log; the
 * history directory is therefore part of collision avoidance, not just reader
 * input.
 * @param {string} runId
 * @param {string} logPath
 * @param {string} [decisionHistoryDir]
 */
export async function resolveAttemptId(runId, logPath, decisionHistoryDir) {
  let maxAttempt = 0
  const observeAttempt = (attemptId) => {
    if (typeof attemptId === 'string' && attemptId.startsWith(`${runId}-a`)) {
      const n = Number(attemptId.slice(`${runId}-a`.length))
      if (Number.isFinite(n) && n > maxAttempt) maxAttempt = n
    }
  }
  if (existsSync(logPath)) {
    const raw = await readFile(logPath, 'utf8')
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        observeAttempt(JSON.parse(line)?.attempt_id)
      } catch {
        // skip malformed line
      }
    }
  }
  if (decisionHistoryDir) {
    try {
      const files = await readdir(decisionHistoryDir, { withFileTypes: true })
      for (const file of files) {
        if (file.isFile() && file.name.endsWith('.json'))
          observeAttempt(file.name.slice(0, -'.json'.length))
      }
    } catch {
      // First run has no history directory; malformed/unreadable history must not block cron.
    }
  }
  return `${runId}-a${pad2(maxAttempt + 1)}`
}

/**
 * Atomic write: tmp → rename.
 * Per plan §4.2.
 * @param {string} destPath
 * @param {string} content
 */
export async function atomicWrite(destPath, content) {
  await mkdir(path.dirname(destPath), { recursive: true })
  const tmp = `${destPath}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, destPath)
}

/**
 * Parse universe markdown (light version of sync-tracking-universe.mjs logic).
 * @param {string} raw
 */
export function parseUniverse(raw) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw)
  if (!m) throw new Error('[podcast-cron] universe missing frontmatter')
  const frontmatter = YAML.parse(m[1])
  const body = m[2]
  const lines = body.split('\n')
  let headerIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('| #') && lines[i].includes('代碼')) {
      headerIdx = i
      break
    }
  }
  if (headerIdx < 0) throw new Error('[podcast-cron] universe table not found')
  const stocks = []
  for (let i = headerIdx + 2; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.startsWith('|')) break
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim())
    if (cells.length < 9) continue
    const [, code, name, source, primaryLabel, valuation, statusRaw, , , joinedDate] = cells
    if (!/^[0-9]{4,5}$/.test(code)) continue
    const statusBase = statusRaw.replace(/\*\*/g, '').split('(')[0].trim()
    stocks.push({
      code,
      name,
      source,
      primary_label: primaryLabel,
      valuation_method: valuation,
      status: statusBase,
      joined_date: joinedDate,
    })
  }
  return { frontmatter, stocks }
}

/* ───────── Level resolver ───────── */

/**
 * @param {{
 *   sourcesUsed: string[],
 *   sourcesRateLimited: string[],
 *   sourcesFailed: string[],
 *   fillRate: number,
 *   qualityGatePassed: boolean,
 *   specPinned: boolean,
 *   universePinned: boolean,
 * }} input
 * @returns {'L0'|'L1'|'L2'|'L3'|'L4'|'BLOCK'}
 */
export function resolveLevel(input) {
  if (!input.specPinned || !input.universePinned) return 'BLOCK'
  if (input.sourcesUsed.length === 0 && input.sourcesFailed.length > 0) return 'L3'
  if (input.fillRate < 0.5) return 'L4'
  if (input.fillRate < 0.95) return 'L2'
  if (input.sourcesRateLimited.length > 0 || input.sourcesFailed.length > 0) return 'L1'
  if (!input.qualityGatePassed) return 'L2'
  return 'L0'
}

/**
 * R4 fix: map level → verdict per schemas/run-log.schema.json + plan §4.5.
 * Earlier code blanket-set verdict = 'READY_FOR_USER_POLISH' for any non-BLOCK
 * level, which made L2/L4 entries appear publishable on the dashboard. The
 * correct mapping:
 *
 *   L0 / L1  → READY_FOR_USER_POLISH  (clean enough to record)
 *   L2 / L3 / L4 → REVISION           (data gaps, do not adopt for trading)
 *   BLOCK    → BLOCK                  (artifacts withheld)
 *
 * @param {'L0'|'L1'|'L2'|'L3'|'L4'|'BLOCK'} level
 */
export function levelToLogVerdict(level) {
  if (level === 'BLOCK') return 'BLOCK'
  if (level === 'L0' || level === 'L1') return 'READY_FOR_USER_POLISH'
  return 'REVISION'
}

/**
 * R4 fix: health-JSON verdict — ADOPTED only on L0/L1 (when the run is
 * actually usable for the dashboard 主視圖). L2-L4 are surfaced but not
 * adopted into the live decision board.
 *
 * @param {'L0'|'L1'|'L2'|'L3'|'L4'|'BLOCK'} level
 */
export function levelToHealthVerdict(level) {
  if (level === 'BLOCK') return 'BLOCK'
  if (level === 'L0' || level === 'L1') return 'ADOPTED'
  return 'REVISION'
}

/* ───────── Renderers (template-based) ───────── */

/**
 * @param {object} ctx
 */
/**
 * decision row 定案後整棵凍結（含巢狀物件與陣列）。
 *
 * 逐欄鎖是列舉，會漏：先漏了 `trade_action.primary`（Codex R12），
 * 再漏了 `signal_score`（Codex R13）。整棵凍結才不用猜下一個會被挑中的欄位。
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
/**
 * `JSON.stringify` 對 NaN / Infinity / -0 / undefined 全部有損（變 null 或整個消失），
 * 於是 `null → NaN` 這種污染在 snapshot 比對裡看不見，但 Markdown 會印出 `NaN%`
 * （Codex R21 實測）。這支把它們編碼成可辨識的字串。
 *
 * @param {string} _key
 * @param {any} value
 */
export function losslessSnapshotReplacer(_key, value) {
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '__NaN__'
    if (!Number.isFinite(value)) return value > 0 ? '__Infinity__' : '__-Infinity__'
    if (Object.is(value, -0)) return '__-0__'
  }
  if (value === undefined) return '__undefined__'
  return value
}

/**
 * ⚠️ 契約範圍：**ordinary、acyclic 的純資料**（plain object / array / primitive）。
 * 不涵蓋 `Set`／`Map`（內容在 internal slot，freeze 無效）、accessor property、
 * symbol key、循環參照、以及 `Proxy`（trap 可以讓 `isFrozen` 說謊）。
 * 目前 decision row 與 qualityGate 都是 ordinary acyclic data，所以這個保證成立；
 * 之後若有人往裡面放 Set/Map/Proxy，這支就不再是那一層的保護（Codex R25）。
 */
function deepFreezeDecisionRow(value) {
  if (value === null || typeof value !== 'object') return value
  if (Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const key of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (desc && 'value' in desc) deepFreezeDecisionRow(desc.value)
  }
  return value
}

/**
 * 凍結**行為**的執行期自我驗證。
 *
 * 只檢查「有沒有呼叫 deepFreezeDecisionRow」是保護不了行為的：把它的 guard 反轉成
 * `if (!Object.isFrozen(value)) return value`，凍結就變成 no-op，而所有 source marker 還在
 *（Codex R14 實測 35/35、93/93 全綠）。所以在這裡真的去問結果凍了沒。
 *
 * @param {any} row
 */
function assertDecisionRowFrozen(row, path = 'row') {
  if (row === null || typeof row !== 'object') return
  if (!Object.isFrozen(row)) {
    throw new Error(`[podcast-cron] ${path} 未凍結——routing 結果可被後續階段改寫`)
  }
  // 逐一遞迴：只檢查最外層與兩三個指定欄位，會漏掉「deep-freeze 少走一個分支」
  //（Codex R15 實測：留著呼叫、少凍一個 nested branch，74 tests 全綠）。
  for (const key of Object.getOwnPropertyNames(row)) {
    const desc = Object.getOwnPropertyDescriptor(row, key)
    if (desc && 'value' in desc) assertDecisionRowFrozen(desc.value, `${path}.${key}`)
  }
}

export function renderResearchNotes(ctx) {
  const fm = {
    spec_version: ctx.specVersion,
    selection_framework_version: 'v1.3',
    production_guideline_version: '2026-05-29',
    content_hash: ctx.contentHash,
    universe_version: ctx.universeVersion,
    universe_schema_version: 1,
    podcast_date: ctx.podcastDate,
    status: ctx.status,
    run_level: ctx.level,
    trustworthy_for_recording: ctx.trustworthy,
  }
  // 報酬對帳表 (per 2026-06-05 user dogfood): the table the host previously
  // hand-fetched each episode. Rendered first because it is the episode's core.
  const returnSection =
    Array.isArray(ctx.returnTable) && ctx.returnTable.length
      ? renderReturnTableMarkdown(ctx.returnTable, ctx.podcastDate) + '\n'
      : ''
  return (
    `---\n${YAML.stringify(fm)}---\n\n# 韭菜之聲 · ${ctx.podcastDate} · research-notes(auto)\n\n` +
    `## 0. Run metadata\n\n- run_id: \`${ctx.runId}\`\n- attempt_id: \`${ctx.attemptId}\`\n- mode: ${ctx.mode}\n- level: ${ctx.level}\n- quality_gate: ${ctx.qualityGate.passed ? 'PASS' : 'FAIL'}\n\n` +
    returnSection +
    `## 1. Stock snapshots\n\n` +
    ctx.tradeDecisions
      .map(
        (td) =>
          `### ${td.code} ${td.name}\n\n- label: ${td.primary_label}\n- status: ${td.status}\n- signal_score: ${td.signal_score}\n- decision_confidence: ${td.decision_confidence}\n- trade_action: ${td.trade_action.primary}\n- rationale: ${td.trade_action.rationale}\n- triggers PASS: ${td.triggers_matched.filter((t) => t.status === 'PASS').length}/${td.triggers_matched.length}\n- 脈絡(佐證·不影響決策): ${ctx.contextSummaryByCode?.get?.(td.code) || '—'}\n`
      )
      .join('\n')
  )
}

const METRIC_ZH = { PE: '本益比', PB: '淨值比', PS: '營收比' }

function formatChipCell(td) {
  const regime = td.chip_regime?.regime
  if (!regime) return '—'
  // confidence lives on the sibling chip_regime_meta field, not chip_regime itself
  return td.chip_regime_meta?.confidence === 'flow_only_unconfirmed' ? `${regime}·未確認` : regime
}

function formatValuationCell(td) {
  const v = td.valuation
  if (!v || v.low == null) return '—'
  const verdict =
    { cheap: '🟢 便宜', fair: '🟡 合理', expensive: '🔴 偏貴', unknown: '⚪ 資料不足' }[
      v.position
    ] || '⚪'
  const ruler = METRIC_ZH[v.metric] || v.metric
  let rank = ''
  if (v.percentile != null) {
    if (v.position === 'expensive') rank = `·近3年最貴${100 - v.percentile}%`
    else if (v.position === 'cheap') rank = `·近3年最便宜${v.percentile}%`
    else rank = '·近3年中段'
  }
  // D5 (L2): when a stock reads expensive on its own 3Y band BUT smart money is still
  // accumulating (吸籌), the 3Y mean-reversion band is likely a structural re-rating, not
  // simple overvaluation — flag that the「合理價」reference is weakening, so「最貴 X%」
  // isn't mistaken for a plain sell signal (the 南電 confusion this whole fix addresses).
  const reRating =
    v.position === 'expensive' && td.chip_regime?.regime === '吸籌'
      ? '·⚠3年河道參考性下降(疑結構性re-rating)'
      : ''
  return `${verdict}｜合理價 ${Math.round(v.low)}–${Math.round(v.high)}｜${ruler}${rank}${reRating}`
}

// D4 (L2, report-only): surface stocks whose chip flow has turned to 吸籌 (smart money
// accumulating) while their manual status is still conservative (Watch/Radar). This is the
// stale-status / no-re-rating-loop governance gap (主因C) — a HUMAN-facing hint only; it
// NEVER changes status or action (status edits stay manual, per project discipline). Always
// on, independent of the momentum-rerating flag, so 南電-type divergence is always visible.
function renderStatusReviewSuggestions(tradeDecisions) {
  const diverged = (tradeDecisions || []).filter(
    (td) => td?.chip_regime?.regime === '吸籌' && (td.status === 'Watch' || td.status === 'Radar')
  )
  if (!diverged.length) return ''
  const list = diverged.map((td) => `${td.code} ${td.name}(${td.status})`).join('、')
  return `\n💡 **建議覆核 status(report-only)**:${list} 籌碼面已轉吸籌(聰明錢進場)但 status 仍保守,建議人工覆核是否升級 Watch/Radar→主攻。此為提示,不自動改 status。`
}

function formatPriceForLine(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  if (Math.abs(n) >= 100) return n.toFixed(0)
  if (Math.abs(n) >= 10) return n.toFixed(1)
  return n.toFixed(2)
}

function firstTriggerName(trigger) {
  const raw = String(trigger?.condition || '').trim()
  if (!raw) return ''
  return raw.split(':')[0].trim() || raw
}

/**
 * Build human trigger lines for the dashboard from data already used by the
 * decision engine. Price levels are labeled as 20D lows so they are auditable,
 * not invented stop-loss targets.
 * @param {object} td
 * @param {Record<string, any>} fields
 * @param {Record<string, any>} series
 */
export function buildDashboardTriggerLines(td, fields = {}, series = {}) {
  const history20d = Array.isArray(series.priceHistory20d)
    ? series.priceHistory20d.map(Number).filter((n) => Number.isFinite(n))
    : []
  const currentPrice = Number(fields.price)
  const priceWindow = Number.isFinite(currentPrice) ? [...history20d, currentPrice] : history20d
  const floor = priceWindow.length >= 3 ? Math.min(...priceWindow) : null
  const floorText = floor == null ? null : formatPriceForLine(floor)
  const triggers = Array.isArray(td.triggers_matched) ? td.triggers_matched : []
  const pass = triggers
    .filter((t) => t?.status === 'PASS')
    .map(firstTriggerName)
    .filter(Boolean)
  const fail = triggers
    .filter((t) => t?.status === 'FAIL')
    .map(firstTriggerName)
    .filter(Boolean)
  const exits = Array.isArray(td.exit_signals_remaining) ? td.exit_signals_remaining : []
  const triggeredExit = exits
    .filter((s) => s?.triggered)
    .map((s) => String(s.signal || '').trim())
    .filter(Boolean)
  const watchedExit = exits.map((s) => String(s?.signal || '').trim()).filter(Boolean)
  const passText = pass.length ? pass.slice(0, 2).join(' + ') : '訊號條件維持'
  const failText = fail.length ? fail.slice(0, 2).join(' / ') : '四維未轉弱'
  const exitText =
    (triggeredExit.length ? triggeredExit : watchedExit).slice(0, 2).join(' / ') || '退出訊號觸發'
  return {
    hold: floorText ? `續抱守 ${floorText}(20D低點)；${passText}` : `續抱守 ${passText}`,
    exit: floorText ? `出場破 ${floorText} 或 ${exitText}` : `出場 ${exitText}`,
    watch: fail.length ? `觀望原因:${failText}` : `觀望條件:${passText}`,
  }
}

/**
 * Project full trade decisions into the compact dashboard artifact embedded in
 * podcast-cron-latest.json. Markdown remains the legacy fallback; this carries
 * the true 4-dim scores and trigger lines for the redesigned renderer.
 * @param {Array<any>} tradeDecisions
 */
export function buildDashboardDecisionRows(tradeDecisions) {
  return (Array.isArray(tradeDecisions) ? tradeDecisions : []).map((td) => ({
    code: String(td.code || ''),
    name: String(td.name || ''),
    label: String(td.primary_label || ''),
    status: String(td.status || ''),
    signal_score: Number.isFinite(Number(td.signal_score)) ? Number(td.signal_score) : null,
    action: String(td.trade_action?.primary || ''),
    secondary_action: td.trade_action?.secondary ? String(td.trade_action.secondary) : null,
    rationale: String(td.trade_action?.rationale || ''),
    chip_regime: formatChipCell(td),
    valuation_band: formatValuationCell(td),
    dimensions: {
      value: Number.isFinite(Number(td.dimensions?.value)) ? Number(td.dimensions.value) : null,
      growth: Number.isFinite(Number(td.dimensions?.growth)) ? Number(td.dimensions.growth) : null,
      flow: Number.isFinite(Number(td.dimensions?.flow)) ? Number(td.dimensions.flow) : null,
      risk: Number.isFinite(Number(td.dimensions?.risk)) ? Number(td.dimensions.risk) : null,
    },
    dimension_rationales: td.dimension_rationales || {},
    triggers_matched: Array.isArray(td.triggers_matched) ? td.triggers_matched : [],
    exit_signals_remaining: Array.isArray(td.exit_signals_remaining)
      ? td.exit_signals_remaining
      : [],
    trigger_lines: td.dashboard_trigger_lines || null,
    decision_degraded: td.decision_degraded || false,
    action_capped_by_chip: td.action_capped_by_chip || false,
    snapshot_as_of: stringOrNull(td.data_quality?.snapshot_as_of),
    snapshot_age_minutes: finiteOrNull(td.data_quality?.snapshot_age_minutes),
    snapshot_freshness_status: stringOrNull(td.data_quality?.snapshot_freshness_status),
    snapshot_freshness_reason: stringOrNull(td.data_quality?.snapshot_freshness_reason),
    snapshot_lag_trading_days: finiteOrNull(td.data_quality?.snapshot_lag_trading_days),
  }))
}

function resolveRepresentativeSnapshotAsOf(tradeDecisions) {
  const counts = new Map()
  for (const td of Array.isArray(tradeDecisions) ? tradeDecisions : []) {
    const key = normalizeTradingDayKey(td?.data_quality?.snapshot_as_of)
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
  return best
}

function resolveRunSnapshotFreshness(tradeDecisions, now) {
  const snapshotAsOf = resolveRepresentativeSnapshotAsOf(tradeDecisions)
  const freshness = resolveDegradedFreshness({
    payload: snapshotAsOf ? { date: snapshotAsOf } : null,
    storeType: 'daily',
    now,
  })
  const asOf = freshness.asOf || snapshotAsOf || null
  const clock = getTaipeiClock(now)
  return {
    snapshot_as_of: asOf,
    snapshot_freshness_status: freshness.status || 'missing',
    snapshot_lag_trading_days: asOf ? tradingDaysSince(asOf, clock.marketDate) : null,
  }
}

/**
 * @param {object} ctx
 */
export function renderTradeDecision(ctx) {
  const valLegend =
    '\n\n> 📖 **估值帶讀法**:🟢便宜 / 🟡合理 / 🔴偏貴 ·「合理價」= 估值回到該股自身近 3 年正常區間的目標價(低–高)· 尺 = 本益比/營收比/淨值比,依股性與資料可用度自動挑 ·「近 3 年最貴 X%」= 現在估值在它自己過去 3 年的位置(越貴越接近高點)。' +
    `\n> ${LEGACY_VALUATION_LEGEND}`
  return (
    `# Trade Decision · ${ctx.podcastDate} (${ctx.mode})\n\nGenerated by podcast-cron run \`${ctx.runId}\` / attempt \`${ctx.attemptId}\` / level **${ctx.level}**.\n\n` +
    `## 本週決策表\n\n| 代碼 | 名稱 | label | status | signal | 動作 | 籌碼狀態 | ${LEGACY_VALUATION_HEADER} | 理由 |\n|---|---|---|---|---|---|---|---|---|\n` +
    ctx.tradeDecisions
      .map(
        (td) =>
          `| ${td.code} | ${td.name} | ${td.primary_label} | ${td.status} | ${td.signal_score} | **${td.trade_action.primary}** | ${formatChipCell(td)} | ${discloseLegacyValuationBand(formatValuationCell(td))} | ${td.trade_action.rationale} |`
      )
      .join('\n') +
    valLegend +
    `\n\n## 自動推論的限制\n\n${ctx.tradeDecisions.some((td) => td.decision_degraded) ? '⚠️ 部分檔位 decision gate 降級(資料品質),詳見 each `decision_degraded`.' : '全部 decision gate 通過。'}${ctx.tradeDecisions.some((td) => td.action_capped_by_chip) ? '\n⚠️ 部分檔位動作被籌碼面 cap(出貨 / 外資雙窗賣超),見「籌碼狀態」欄與 `action_capped_by_chip`。' : ''}${renderStatusReviewSuggestions(ctx.tradeDecisions)}\n`
  )
}

/**
 * @param {object} ctx
 */
export function renderDraft(ctx) {
  const fm = {
    status: ctx.status,
    run_level: ctx.level,
    podcast_date: ctx.podcastDate,
    mode: ctx.mode,
    trustworthy_for_recording: ctx.trustworthy,
    data_source: `docs/podcast/${ctx.podcastDate}/research-notes.md`,
  }
  return (
    `---\n${YAML.stringify(fm)}---\n\n# 韭菜之聲 · ${ctx.podcastDate} · 口播稿(auto MVP)\n\n` +
    `> Auto-generated cron 草稿。請對齊 trade-decision.md 內容細修。\n\n` +
    `## 第二段:十檔追蹤對賬\n\n${ctx.tradeDecisions
      .map(
        (td) =>
          `**${td.code} ${td.name}** (${td.primary_label}) ── 訊號分 ${td.signal_score} / ${td.trade_action.primary}。${td.trade_action.rationale}`
      )
      .join('\n\n')}\n`
  )
}

/* ───────── Main orchestration ───────── */

/**
 * @param {{
 *   now: Date,
 *   envMode?: string,
 *   universePath?: string,
 *   outputRoot?: string,
 *   fetchSnapshot?: (code: string) => Promise<{ fields: Record<string, number|null>, sources: string[], rateLimited: string[], failed: string[] }>,
 *   fetchPriceRows?: (code: string, startDate: string, endDate: string) => Promise<Array<{date?:string, open?:any, close?:any}>>,
 *   fetchOfficialClose?: (code: string, podcastDate: string) => Promise<{ close: number, source: string } | null>,
 *   fetchB2Inputs?: (stock: { code?: string }, ctx: { startDate: string, podcastDate: string, joinDate: string, asOfDate: string }) => Promise<{ officialFactorEvents?: any, b2OhlcRows?: any[]|null, b2OhlcComplete?: boolean } | null>,
 *   healthPath?: string,
 *   notify?: boolean,
 *   notifyDryRun?: boolean,
 *   renderDashboard?: boolean,
 *   dashboardPublishPath?: string,
 *   dashboardOutputPath?: string,   // 也可用 PODCAST_DASHBOARD_OUTPUT_PATH（與 publishPath 同型）
 * }} opts
 */
export async function runPodcastCron(opts) {
  assertPodcastTestOutputs(
    {
      outputRoot: opts.outputRoot,
      healthPath: opts.healthPath,
      ...(opts.renderDashboard === false
        ? {}
        : {
            dashboardOutputPath:
              opts.dashboardOutputPath || process.env.PODCAST_DASHBOARD_OUTPUT_PATH,
          }),
    },
    ROOT
  )
  const now = opts.now
  const mode = resolveMode(now, opts.envMode)
  const runId = resolveRunId(now)
  const outputRoot = opts.outputRoot || path.join(ROOT, 'docs/podcast')
  // Injectable so a test run does not overwrite the live health artifact that the
  // dashboard and server-health read — two test files doing that at once race each
  // other, and the loser's assertions describe someone else's run.
  const healthPath = opts.healthPath || SERVER_HEALTH_PATH
  const podcastDate = `${runId.slice(0, 4)}-${runId.slice(4, 6)}-${runId.slice(6, 8)}`
  const dayDir = path.join(outputRoot, podcastDate)
  const logPath = path.join(dayDir, 'run.log.jsonl')
  const attemptId = await resolveAttemptId(runId, logPath, path.join(dayDir, 'decision-history'))

  const startedAt = Date.now()

  // Step 1: read universe + pin universe_version
  const universeRaw = await readFile(opts.universePath || UNIVERSE_PATH, 'utf8')
  const { frontmatter: universeFm, stocks } = parseUniverse(universeRaw)
  const universeVersion = universeFm.universe_version
  if (!/^\d{4}-\d{2}-\d{2}\.\d{3}$/.test(universeVersion || '')) {
    throw new Error('[podcast-cron] universe_version invalid format')
  }

  // Step 2: spec pin (read tracking spec for version stamp)
  const specVersion = 'v1.260529.1740'
  const specPinned = true
  const universePinned = true

  // Step 3: fetch per-stock snapshots
  const fetchOne =
    opts.fetchSnapshot ||
    (async () => ({ fields: {}, sources: [], rateLimited: [], failed: ['FinMind'] }))
  const snapshots = []
  const sourcesUsed = new Set()
  const sourcesRateLimited = new Set()
  const sourcesFailed = new Set()

  for (const stock of stocks) {
    try {
      const s = await fetchOne(stock.code)
      snapshots.push({
        code: stock.code,
        fields: s.fields,
        series: s.series || {},
        snapshot_age_minutes: finiteOrNull(s.snapshot_age_minutes),
        ...(hasOwn(s, 'snapshot_as_of') ? { snapshot_as_of: stringOrNull(s.snapshot_as_of) } : {}),
        ...(hasOwn(s, 'snapshot_freshness_status')
          ? { snapshot_freshness_status: stringOrNull(s.snapshot_freshness_status) }
          : {}),
        ...(hasOwn(s, 'snapshot_freshness_reason')
          ? { snapshot_freshness_reason: stringOrNull(s.snapshot_freshness_reason) }
          : {}),
        ...(hasOwn(s, 'snapshot_lag_trading_days')
          ? { snapshot_lag_trading_days: finiteOrNull(s.snapshot_lag_trading_days) }
          : {}),
      })
      s.sources?.forEach((x) => sourcesUsed.add(x))
      s.rateLimited?.forEach((x) => sourcesRateLimited.add(x))
      s.failed?.forEach((x) => sourcesFailed.add(x))
    } catch (error) {
      snapshots.push({ code: stock.code, fields: {}, series: {}, snapshot_age_minutes: null })
      sourcesFailed.add('exception:' + (error?.message || 'unknown').slice(0, 50))
    }
  }

  // Step 4: Quality Gate
  //
  // Wire pooled pct-change baseline so `daily_mutation_2sigma` is no longer dead in
  // production. We reuse the trailing series already in `snap.series` — no extra FinMind
  // calls (per memory feedback_must_audit_existing_infra_not_invent_2026-06-05).
  //
  // Each snapshot gains `pct_change_<field>` entries computed from its own series
  // (priceHistory60d / foreignHistory60d / perHistory60d). Those normalized values feed
  // checkDailyMutations against a baseline built by pooling pct changes across all
  // stocks' historical series.
  //
  // Qwen R0 mitigation 5 — dryRun staged rollout. Default ON for the first week so we
  // observe z-score distribution without degrading any stock. Override via env
  // PODCAST_MUTATION_GATE_DRY_RUN=0 to flip live.
  // Per-field stdCapPct (Qwen R1 A2 — chip flow can legitimately swing
  // ±50% day-over-day; capping at 5% would make every normal foreign-net
  // move look like a 2σ anomaly).
  const fieldSpecs = [
    { field: 'price', seriesKey: 'priceHistory60d', stdCapPct: 5 },
    { field: 'foreign_net_shares', seriesKey: 'foreignHistory60d', stdCapPct: 50 },
    { field: 'per', seriesKey: 'perHistory60d', stdCapPct: 5 },
  ]
  // Defensive shallow-clone each snapshot's `fields` before adding
  // pct_change_<field> keys (Qwen R1 B1 — don't mutate the caller-built
  // snapshots array in place; later cron stages also read snap.fields,
  // and a derived-vs-raw mix is easier to reason about if the input
  // arrays are not silently extended).
  for (const snap of snapshots) {
    const derived = { ...snap.fields }
    for (const spec of fieldSpecs) {
      const pct = deriveSnapshotPctChange(snap.series?.[spec.seriesKey])
      if (pct != null) derived[`pct_change_${spec.field}`] = pct
    }
    snap.fields = derived
  }
  const mutationBaseline = computeMutationBaseline(snapshots, fieldSpecs)
  const mutationDryRun = (process.env.PODCAST_MUTATION_GATE_DRY_RUN ?? '1') !== '0'

  const qualityGate = runQualityGate({
    snapshots,
    requiredFields: ['price', 'foreign_net_shares', 'per'],
    baseline: mutationBaseline,
    mutationDryRun,
    groupPolicies: ROSTER_PODCAST_GROUP_POLICIES,
  })

  // Step 5: build per-stock trade decisions
  const tradeDecisions = []
  /** @type {Map<string, any>} code → price，給 Step 5b 的脈絡佐證用 */
  const priceByCode = new Map()
  for (let i = 0; i < stocks.length; i += 1) {
    const stock = stocks[i]
    const snap = snapshots[i]
    const fields = snap.fields
    const has = (k) => fields[k] != null && Number.isFinite(Number(fields[k]))
    const dq = {
      // null (NOT 0) when unknown — 0 would pass the freshness gate as if fresh.
      // finiteOrNull guards null/undefined BEFORE Number() (Number(null)===0 trap);
      // gate + confidence both treat null age as stale.
      snapshot_age_minutes: finiteOrNull(snap.snapshot_age_minutes),
      ...(hasOwn(snap, 'snapshot_as_of')
        ? { snapshot_as_of: stringOrNull(snap.snapshot_as_of) }
        : {}),
      ...(hasOwn(snap, 'snapshot_freshness_status')
        ? { snapshot_freshness_status: stringOrNull(snap.snapshot_freshness_status) }
        : {}),
      ...(hasOwn(snap, 'snapshot_freshness_reason')
        ? { snapshot_freshness_reason: stringOrNull(snap.snapshot_freshness_reason) }
        : {}),
      ...(hasOwn(snap, 'snapshot_lag_trading_days')
        ? { snapshot_lag_trading_days: finiteOrNull(snap.snapshot_lag_trading_days) }
        : {}),
      val_confidence: has('per') && has('foreign_net_shares') ? 88 : 50,
      fields_filled_rate: ['price', 'foreign_net_shares', 'per'].filter(has).length / 3,
    }
    // R3 real scoring (replaces R1/R2 has-field heuristic).
    const seriesSafe = snap.series || {}
    const {
      dimensions,
      rationales: dimRationales,
      riskMeta,
    } = scoreStock({
      value: {
        latest: fields.per,
        // pass both; scoreValue length-checks + applies the regime-shift guard.
        history3y: seriesSafe.perHistory3y || [],
        history60d: seriesSafe.perHistory60d || [],
      },
      growth: {
        latestYoY: fields.rev_yoy_pct,
        history12mYoY: seriesSafe.revYoYHistory12m || [],
      },
      flow: {
        recent5d: seriesSafe.foreignRecent5d || [],
        history60d: seriesSafe.foreignHistory60d || [],
        // 籌碼維度 = 外資 + 投信 + 大戶(TDCC level-15)合成。資料層已抓,接進 scoreFlow。
        trustRecent5d: seriesSafe.investmentRecent5d || [],
        trustHistory60d: seriesSafe.investmentHistory60d || [],
        largeHolderDeltaPct: toNullableNumber(seriesSafe.largeHolderPctPointChange),
      },
      risk: buildAdjustedRiskInput(snap),
    })
    // 三條維度 trigger 組完就**凍結**。
    //
    // 為什麼是結構隔離而不是再多寫幾個 fixture：這個 semantic class（把非條件的佐證
    // 塞進 routing）被連續三輪的 mutant 穿過去——`includes('偏多')`、`includes('產業:')`、
    // `includes('近 7 日新聞 3 則')`。每次修法都是「再列舉一個字串」，而下一個 mutant
    // 只要挑一個沒列到的 renderer 產物就又活了（鐵律 16：同一 class 連續穿過修法＝
    // 停下重審模型，不是再加一條窄 gate）。
    //
    // 凍結之後，`push` / `unshift` / `splice` / `triggers[i] =` / `triggers[i].status =`
    // 在 ESM 的 strict mode 下全部直接拋 TypeError——**不管用什麼字串當條件**。
    const triggers = Object.freeze(
      [
        {
          condition: `估值: ${dimRationales.value}`,
          status: dimensions.value >= 60 ? 'PASS' : 'FAIL',
        },
        {
          condition: `成長: ${dimRationales.growth}`,
          status: dimensions.growth >= 60 ? 'PASS' : 'FAIL',
        },
        {
          condition: `籌碼: ${dimRationales.flow}`,
          status: dimensions.flow >= 60 ? 'PASS' : 'FAIL',
        },
      ].map((t) => Object.freeze(t))
    )
    // R3.3 context enricher 不在這裡跑——見迴圈之後的「Step 5b」。
    // 這裡只把價格記下來給那一段用。
    priceByCode.set(stock.code, fields.price)
    const exitSignals = [
      { signal: '外資連 5D 賣', triggered: false },
      { signal: 'PER 過高', triggered: false },
    ]
    // Chip-regime inputs (1-c-ii / chip-relax-v1): sum the per-day flow series into 5D/20D
    // net lots, but ONLY when the window holds enough genuine observations.
    // - toNullableNumber (the audited strict parser) rejects null/''/bool/array — so a
    //   present-but-junk array can NOT coerce into fake 0/1 flow (Codex+Qwen review blocker).
    // - minObs window guard: a 1-19D partial history is NOT passed off as a full 5D/20D
    //   measure; below the floor → null (unknown) → classifier returns 投機, never a
    //   directional flow-only 出貨/吸籌 on an IPO / short-history stock.
    // A genuine, fully-observed flat 0 still stays 0 (≠ missing).
    const windowedSum = (arr, take, minObs) => {
      if (!Array.isArray(arr)) return null
      const vals = arr
        .slice(-take)
        .map(toNullableNumber)
        .filter((n) => n !== null)
      return vals.length >= minObs ? vals.reduce((s, n) => s + n, 0) : null
    }
    const chipMeta = seriesSafe.holdingDistributionMeta || null
    const row = buildTradeDecisionRow({
      code: stock.code,
      name: stock.name,
      primary_label: stock.primary_label,
      status: stock.status,
      dimensions,
      // L2: forward the run-up/PBR meta + flag so buildTradeDecisionRow can chip-aware
      // refund the run-up penalty (D1) and gate the 追高 extreme cap (D3).
      risk_meta: riskMeta,
      momentumRerating: MOMENTUM_RERATING,
      triggers_matched: triggers,
      exit_signals_remaining: exitSignals,
      data_quality: dq,
      source_citations: [{ source: 'FinMind cron', level: 'A' }],
      // Per-stock gate (1-d): only this stock degrades if IT tripped a gate, instead of
      // the old run-level `.some()` that degraded all 10 when any one stock failed.
      qualityGateTrip: qualityGate.failedCodes.includes(stock.code),
      chip: {
        // Full windows only (Codex R2): a directional "20D" label must rest on a genuine
        // 20-trading-day history. Anything short (IPO / data gap → <20 or <5 usable obs)
        // → null → 投機, never a misrepresentative flow-only 出貨/吸籌. The user's liquid
        // universe always has full history, so this costs no real signal — it only blocks
        // false ones.
        foreign5dLots: windowedSum(seriesSafe.foreignRecent5d, 5, 5),
        foreign20dLots: windowedSum(seriesSafe.foreignHistory60d, 20, 20),
        investment5dLots: windowedSum(seriesSafe.investmentRecent5d, 5, 5),
        largeHolderPctPointChange: toNullableNumber(seriesSafe.largeHolderPctPointChange),
      },
      ...(chipMeta ? { chip_meta: chipMeta } : {}),
    })
    // 股性對位估值帶: P/E / P/S / P/B. Fetcher only passes P/S proxy series when
    // enough consecutive TTM windows exist; otherwise hasRevenue=false and valuation
    // naturally falls back to P/E or P/B.

    row.valuation = valuateStock({
      code: stock.code,
      price: Number(fields.price),
      perCurrent: fields.per,
      perHistory: seriesSafe.perHistory3y || [],
      pbrCurrent: fields.pbr,
      pbrHistory: seriesSafe.pbrHistory3y || [],
      epsHistory: seriesSafe.epsHistory || [],
      months: seriesSafe.psMonths,
      revenueByMonth: seriesSafe.revenueByMonth,
      priceByMonth: seriesSafe.priceByMonth,
    })
    // routing 結果定案後鎖住 property 本身：凍結陣列擋得住 push/index 指派，
    // 但擋不住 `row.triggers_matched = [...]` 這種**重新綁定**（Codex R11 實測）。
    Object.defineProperty(row, 'triggers_matched', {
      value: row.triggers_matched,
      writable: false,
      configurable: false,
      enumerable: true,
    })
    // 連 trade_action 也凍結：只鎖 triggers_matched 擋不住
    // `row.trade_action.primary = '加碼'`（Codex R12 實測的 survivor）。
    if (row.trade_action && typeof row.trade_action === 'object') Object.freeze(row.trade_action)
    row.dimensions = dimensions
    row.dimension_rationales = dimRationales
    row.dashboard_trigger_lines = buildDashboardTriggerLines(row, fields, seriesSafe)
    // decision row 定案即整棵凍結。之後任何階段都改不動它——脈絡佐證走 sidecar，不碰 row。
    deepFreezeDecisionRow(row)
    assertDecisionRowFrozen(row)
    tradeDecisions.push(row)
  }

  // Step 5b: 脈絡佐證（news + target-price + KB tags）。
  //
  // **刻意放在所有 routing 都定案之後、而且是另一個迴圈**。
  // 這個 semantic class（把非條件的佐證塞進 routing）連續三輪被 mutant 穿過去
  // ——`includes('偏多')`、`includes('產業:')`、`includes('近 7 日新聞 3 則')`。
  // 每次修法都是「再列舉一個字串」，下一個 mutant 只要挑一個沒列到的 renderer 產物就又活了。
  // 鐵律 16：同一 class 連續穿過修法＝停下重審模型，不是再加一條窄 gate。
  //
  // 所以改成結構隔離：在這一段裡 `triggers` 根本不在作用域，
  // 「把 contextSummary 塞進 triggers」寫不出來；而在 triggers 還在作用域的那一段，
  // `contextSummary` 也還不存在。加上 triggers 已被 `Object.freeze`，
  // 兩層都要繞過才可能重犯。
  // container 本身也要凍結：row 凍了，但 `tradeDecisions[i] = {...row, signal_score: 100}`
  // 這種**整筆替換**照樣繞過去（Codex R14 實測 44 → 100）。
  Object.freeze(tradeDecisions)
  // 再問一次結果：`Object.freeze([...tradeDecisions])` 之類的寫法會留著 marker 卻凍到副本
  //（Codex R15）。只驗呼叫字面永遠擋不住 no-op，所以這裡驗行為。
  if (!Object.isFrozen(tradeDecisions)) {
    throw new Error('[podcast-cron] tradeDecisions container 未凍結——decision row 可被整筆替換')
  }

  // **沒有 5b-ii**：脈絡不寫回 decision row，renderer 直接讀 sidecar
  // （`renderResearchNotes` 的 `ctx.contextSummaryByCode`）。
  //
  // 為什麼連「只寫一個欄位」的迴圈都不留：那個迴圈同時持有 `summary` 與 mutable `row`，
  // 於是 `row.signal_score = 100` 這種 mutant 照樣寫得出來（Codex R13 實測 44 → 100，
  // 且違反 `docs/decisions/2026-06-29-podcast-signal-momentum-rerating.md` 的 persisted signal 契約）。
  // 逐欄補凍結是列舉；把 row 從這條路徑上整個拿掉才是結構隔離。

  // Step 6: resolve level
  const fillRate = qualityGate.fillRate
  // level 算完之後把 qualityGate 凍結：脈絡階段（在下面）就算去改 `fillRate`
  // 也會直接拋，不會靜靜地污染回傳值／CLI 輸出（Codex R18）。
  const level = resolveLevel({
    sourcesUsed: [...sourcesUsed],
    sourcesRateLimited: [...sourcesRateLimited],
    sourcesFailed: [...sourcesFailed],
    fillRate,
    qualityGatePassed: qualityGate.passed,
    specPinned,
    universePinned,
  })
  // **deep**-freeze：shallow freeze 擋不住 `qualityGate.gatesFailed.push(...)`
  // 之類的巢狀改寫（Codex R19）。`sources_used` / `returnTable` 同理。
  deepFreezeDecisionRow(qualityGate)
  // ⚠️ 這行**擋不住 `sourcesUsed.add(...)`**：`Object.freeze` 只鎖 own properties，
  // Set 的內容住在 internal slot，freeze 對它完全無效（Codex R20 實測，R25 再確認）。
  // 留著只是防「整個 Set 被換掉」。真正擋 `.add()` 的是產出物的絕對值斷言
  // （`health.sources_used` / `run.log.jsonl` 的三個 source 欄位），見 R73。
  Object.freeze(sourcesUsed)

  // R5 fix (codex round 1, A1): use the same level→verdict helper for
  // artifact-level `status` so frontmatter (research-notes.md / draft.md /
  // trade-decision.md) and run.log.jsonl `verdict` always agree. Earlier
  // code hand-rolled `L0 → READY, else REVISION`, leaving L1 (trustworthy)
  // artifacts stuck at REVISION while the log said READY.
  const status = levelToLogVerdict(level)
  const trustworthy = level === 'L0' || level === 'L1'
  // 定案即凍結。`snapshotRunState()` 是**投影**，投影擋不住對來源物件的寫入：
  // `...{ runSnapshotFreshness: null }` 這種 spread 會讓投影兩側都是 null、字串相同，
  // 但 health 照樣印出被清掉的值（Codex R24 · R71）。凍住來源，那個寫入直接 throw。
  const runSnapshotFreshness = deepFreezeDecisionRow(
    resolveRunSnapshotFreshness(tradeDecisions, now)
  )

  // Step 6.5: build the 報酬對帳表 (return-since-join), per 2026-06-05 user
  // dogfood — the host previously hand-fetched these prices every episode.
  // Best-effort: a price-fetch failure must NOT block the run (the table just
  // degrades / is omitted); data trustworthiness is governed by the run level.
  let returnTable = []
  if (opts.fetchPriceRows) {
    try {
      returnTable = await buildReturnReconciliation(stocks, podcastDate, {
        fetchPriceRows: opts.fetchPriceRows,
        fetchOfficialClose: opts.fetchOfficialClose,
        fetchAdjustedPriceRows: opts.fetchAdjustedPriceRows,
        fetchCorporateActionEvents: opts.fetchCorporateActionEvents,
        fetchParValueTable: opts.fetchParValueTable,
        // PR-3b-3: B2 official-shadow inputs (certified factor events + OHLC boundary).
        fetchB2Inputs: opts.fetchB2Inputs,
      })
      // Surface official-source coverage so a silent fallback to FinMind (e.g.
      // official 盤後 not yet published at run time) is visible to ops — the
      // per-stock `latest_source` column already shows which rows fell back.
      if (opts.fetchOfficialClose && returnTable.length) {
        const official = returnTable.filter((r) => r.latest_source && r.latest_source !== 'FinMind')
        const fellBack = returnTable.filter((r) => r.latest_source === 'FinMind').map((r) => r.code)
        if (fellBack.length) {
          process.stderr.write(
            `[podcast-cron] official close coverage: ${official.length}/${returnTable.length}; FinMind fallback for: ${fellBack.join(', ')}\n`
          )
        }
      }
    } catch (error) {
      returnTable = []
      process.stderr.write(
        `[podcast-cron] return reconciliation failed: ${error instanceof Error ? error.message : String(error)}\n`
      )
    }
  }

  // Step 7: render artifacts
  // 脈絡佐證：**刻意排在 level / status / qualityGate 全部定案之後**。
  //
  // 上一版排在 Step 6 之前，於是「讀 sidecar 去改 `qualityGate.fillRate`」這種 mutant
  // 還能反過來把 run level 降級（Codex R15/R16/R17 連續三輪從這個角度打進來）。
  // 挪到這裡之後，就算有人真的去改那些值，level 也已經算完用完——**時序上不可能影響**。
  //
  // 呼叫的是 module-level 的 `buildContextSummaryByCode`，它**只收 `priceEntries` 與 `nowMs`
  // 兩個純資料參數**：拿不到 `tradeDecisions`、`qualityGate`、source Sets 或 callback，
  // 所以「依脈絡改決策」在那支函式裡連寫都寫不出來（Codex R16 指定的 capability boundary）。
  // Snapshot-and-verify：脈絡階段**前後**，所有已經定案的東西必須逐位元相同。
  //
  // 逐個欄位補凍結是列舉，而且對 `Set` 這種東西根本無效
  // （`Object.freeze(set)` 擋不住 `set.add(...)`——Codex R20 實測）。
  // 這裡改成「拍照 → 跑脈絡 → 再拍一次比對」：任何 sink 被污染都會被抓到，
  // 不用先猜是哪個欄位、也不管它是 Object、Array 還是 Set。
  // 這份清單是**執行期**契約，不是註解：`snapshotRunState()` 每次都拿實際 key 集合來比。
  // 只靠 source regex 的話，`...{ x: null }` 這種 spread 根本不在 regex 的形狀裡（Codex R24 · R71）。
  const SETTLED_STATE_KEYS = Object.freeze([
    'level',
    'qualityGate',
    'returnTable',
    'runSnapshotFreshness',
    'sourcesFailed',
    'sourcesRateLimited',
    'sourcesUsed',
    'status',
    'tradeDecisions',
    'trustworthy',
  ])
  const snapshotRunState = () => {
    const settled = {
      tradeDecisions,
      qualityGate,
      // **不排序**：`.sort()` 會把 Set 的 delete→add 重排吃掉（Codex R21）。
      sourcesUsed: [...sourcesUsed],
      // 這三個也是 run 狀態的 sink：漏掉的話「脈絡階段 sourcesFailed.add(...)」
      // 會讓 snapshot 相同、run log 卻寫出「L0/READY + sources_failed」的矛盾（Codex R22）。
      sourcesFailed: [...sourcesFailed],
      sourcesRateLimited: [...sourcesRateLimited],
      // 它會寫進 health 與 history，所以也是 run 狀態的 sink（Codex R23）。
      runSnapshotFreshness,
      returnTable,
      level,
      status,
      trustworthy,
    }
    const actualKeys = Object.keys(settled).sort()
    if (actualKeys.join(',') !== [...SETTLED_STATE_KEYS].sort().join(',')) {
      throw new Error(
        `[podcast-cron] settled-state 的欄位集合被改了：${JSON.stringify(actualKeys)}`
      )
    }
    return JSON.stringify(settled, losslessSnapshotReplacer)
  }
  // returnTable 在 guard 之後沒有任何保護，改一個欄位就進 CSV／research notes／回傳值
  // （Codex R26 · R79）。跟 decision row 一樣，定案即整棵凍結。
  deepFreezeDecisionRow(returnTable)

  const preContextSnapshot = snapshotRunState()
  const contextResult = await buildContextSummaryByCode(priceByCode.entries(), now.getTime())
  // 身分對帳：helper 用過的 (code, price) 序列必須與輸入**逐項相同**，
  // 而且 `byCode` 必須**剛好**是 consumed 裡那些非空摘要——不能多、不能少、不能換人。
  // 只比數量擋不住「綁錯 code」「換 price」（Codex R19）；
  // 只比 (code, price) 擋不住「先簽收再 continue」的偽簽收（Codex R20）。
  const expectedEntries = JSON.stringify([...priceByCode.entries()].map(([c, p]) => [c, p ?? null]))
  const actualEntries = JSON.stringify(contextResult.consumed.map(([c, p]) => [c, p]))
  // `now` 與 target 查的 code 也要逐項對：
  // 只對 (code, price) 的話，「某一檔的 now 加 1」或「target 查別檔」都對得上（Codex R22）。
  const nowMismatch = contextResult.consumed.find(([, , , usedNow]) => usedNow !== now.getTime())
  if (nowMismatch) {
    throw new Error(
      `[podcast-cron] 脈絡對帳失敗：${nowMismatch[0]} 用的 now=${nowMismatch[3]} 不是 run 的 ${now.getTime()}`
    )
  }
  const targetMismatch = contextResult.consumed.find(
    ([code, , , , targetCode]) => targetCode !== code
  )
  if (targetMismatch) {
    throw new Error(
      `[podcast-cron] 脈絡對帳失敗：${targetMismatch[0]} 的 target 查的是 ${targetMismatch[4]}`
    )
  }
  if (expectedEntries !== actualEntries) {
    throw new Error(
      `[podcast-cron] 脈絡對帳失敗：helper 用過的 (code, price) 與輸入不一致\n  expected=${expectedEntries}\n  actual=${actualEntries}`
    )
  }
  const expectedByCode = JSON.stringify(
    contextResult.consumed
      .filter(([, , summary]) => summary)
      .map(([code, , summary]) => [code, summary])
  )
  const actualByCode = JSON.stringify([...contextResult.byCode.entries()])
  if (expectedByCode !== actualByCode) {
    throw new Error(
      `[podcast-cron] 脈絡對帳失敗：byCode 與 consumed 記錄的結果不一致\n  expected=${expectedByCode}\n  actual=${actualByCode}`
    )
  }
  const contextSummaryByCode = contextResult.byCode

  const postContextSnapshot = snapshotRunState()
  if (preContextSnapshot !== postContextSnapshot) {
    throw new Error('[podcast-cron] 脈絡階段污染了已定案的 run 狀態（snapshot 前後不一致）')
  }

  const contentHash = createHash('sha256').update(JSON.stringify(tradeDecisions)).digest('hex')
  const ctx = {
    runId,
    attemptId,
    mode,
    level,
    status,
    trustworthy,
    podcastDate,
    universeVersion,
    specVersion,
    contentHash,
    qualityGate,
    tradeDecisions,
    // 脈絡佐證走 sidecar，不進 decision row（row 已整棵凍結）。
    contextSummaryByCode,
    returnTable,
  }

  // Phase A: append-only decision evidence for future debounce. This is a
  // required core artifact (also for non-adopted runs), written before mutable
  // markdown/health mirrors. The filename is the attempt_id, so a same-day
  // retry cannot overwrite or double-count an earlier decision.
  const decisionHistorySnapshot = buildDecisionHistorySnapshot({
    podcastDate,
    runId,
    attemptId,
    asOf: now.toISOString(),
    level,
    verdict: levelToHealthVerdict(level),
    snapshotAsOf: runSnapshotFreshness.snapshot_as_of,
    tradeDecisions,
  })
  const decisionHistoryPath = await writeDecisionHistorySnapshot({
    outputRoot,
    podcastDate,
    snapshot: decisionHistorySnapshot,
  })

  if (level !== 'BLOCK') {
    await atomicWrite(path.join(dayDir, 'research-notes.md'), renderResearchNotes(ctx))
    await atomicWrite(path.join(dayDir, 'trade-decision.md'), renderTradeDecision(ctx))
    await atomicWrite(path.join(dayDir, 'draft.md'), renderDraft(ctx))
    if (returnTable.length) {
      await atomicWrite(
        path.join(dayDir, `tracking-performance-${podcastDate}.csv`),
        renderReturnTableCsv(returnTable)
      )
    }
  }

  // Step 8: append run.log.jsonl
  const durationS = (Date.now() - startedAt) / 1000
  const logEntry = {
    run_id: runId,
    attempt_id: attemptId,
    as_of: now.toISOString(),
    version: mode,
    level,
    sources_used: [...sourcesUsed],
    sources_rate_limited: [...sourcesRateLimited],
    sources_failed: [...sourcesFailed],
    fields_filled_rate: fillRate,
    quality_gate: {
      passed: qualityGate.passed,
      gates_run: qualityGate.gatesRun,
      gates_failed: qualityGate.gatesFailed,
      // 1-d audit trail (Codex review §5a): persist the per-stock QUALITY-GATE trip set so a
      // post-mortem can see WHICH codes tripped completeness/ranges/non-catalyst-mutation
      // without parsing truncated detail strings. NOTE (Qwen D1): this is quality-gate-only —
      // a stock can also degrade to 觀望 via the SEPARATE decision gate (stale age / low
      // confidence / per-row fill), which is surfaced per-row in trade-decision.md, NOT here.
      // So failed_codes ⊆ degraded stocks. Schema description documents the same.
      failed_codes: qualityGate.failedCodes,
    },
    duration_s: durationS,
    verdict: levelToLogVerdict(level),
    cron_host_id: os.hostname() || 'unknown',
    spec_version_pinned: specVersion,
    universe_version_pinned: universeVersion,
  }
  await mkdir(dayDir, { recursive: true })
  await writeFile(logPath, JSON.stringify(logEntry) + '\n', { flag: 'a' })

  // Step 9: write server health
  const maxAgeSec = 86400
  const staleAfter = new Date(now.getTime() + maxAgeSec * 1000).toISOString()
  // Per 2026-06-05 decision §D2/§D3: surface liveness + cross-run history so the
  // dashboard can detect "cron didn't run" and show real Mon/Wed/Fri history.
  // Both are best-effort — a failure here must not block writing core health.
  const nextExpectedRun = computeNextExpectedRun(now)
  let last5Runs = []
  try {
    // Runs AFTER Step 8 appended this run's entry, so the current run is included.
    last5Runs = await collectRecentRuns(outputRoot, { limit: 5 })
  } catch {
    last5Runs = []
  }
  await atomicWrite(
    healthPath,
    JSON.stringify(
      {
        run_id: runId,
        attempt_id: attemptId,
        level,
        verdict: levelToHealthVerdict(level),
        as_of: now.toISOString(),
        max_age_sec: maxAgeSec,
        stale_after: staleAfter,
        next_expected_run: nextExpectedRun,
        snapshot_as_of: runSnapshotFreshness.snapshot_as_of,
        snapshot_freshness_status: runSnapshotFreshness.snapshot_freshness_status,
        snapshot_lag_trading_days: runSnapshotFreshness.snapshot_lag_trading_days,
        trustworthy_for_recording: trustworthy,
        cron_host_id: os.hostname() || 'unknown',
        sources_used: [...sourcesUsed],
        universe_version_pinned: universeVersion,
        spec_version_pinned: specVersion,
        last_5_runs: last5Runs,
        decision_rows: buildDashboardDecisionRows(tradeDecisions),
      },
      null,
      2
    )
  )

  // Step 10: post-run wiring (per R3-1 fix)
  // 10a. Compute recent L3 failures (for escalation logic)
  let recentL3Failures = 0
  try {
    recentL3Failures = await computeRecentL3Failures(outputRoot)
  } catch {
    // non-blocking
  }

  // 10b. Notify (dry-run by default; production runs set PODCAST_NOTIFY=1)
  let notifyResult = null
  if (opts.notify ?? process.env.PODCAST_NOTIFY === '1') {
    try {
      notifyResult = await notifyForRun({
        logEntry,
        now,
        recentL3Failures,
        isRecordingDayPrev: isPreRecordingDay(now),
        dryRun: !!opts.notifyDryRun,
      })
    } catch (error) {
      notifyResult = { error: String(error?.message || error) }
    }
  }

  // 10c. Render dashboard (always, cheap)
  let dashboardResult = null
  if (opts.renderDashboard !== false) {
    try {
      dashboardResult = await renderDashboard({
        podcastDir: outputRoot,
        healthPath,
        // 可注入，理由與 `healthPath` 完全一樣：renderer 的預設 outputPath 是
        // `<repo>/.tmp/podcast-dashboard/index.html` 這個**真的 runtime artifact**，
        // 測試若不覆寫就會蓋掉它。沒有這個 seam，dashboard 這一段就無法在不污染的前提下驗
        // ——而「renderer 有沒有真的跑到」正是 `if (false && ...)` 這類 mutant 的落點（Codex R26 · R81）。
        outputPath: opts.dashboardOutputPath || process.env.PODCAST_DASHBOARD_OUTPUT_PATH,
        // R4 fix: publish to nginx /var/www/... so manual node-runs also refresh
        // the live URL (systemd ExecStartPost only triggers on `systemctl start`,
        // not on raw `node scripts/podcast-cron.mjs`).
        publishPath: opts.dashboardPublishPath || process.env.PODCAST_DASHBOARD_PUBLISH_PATH,
      })
    } catch (error) {
      dashboardResult = { error: String(error?.message || error) }
    }
  }

  return {
    runId,
    attemptId,
    level,
    durationS,
    qualityGate,
    status,
    recentL3Failures,
    notify: notifyResult,
    dashboard: dashboardResult,
    returnTable,
    decisionHistoryPath,
  }
}

/**
 * Determine if `now` is the day before a recording day (Tue/Thu).
 * @param {Date} now
 */
export function isPreRecordingDay(now) {
  const utc = now.getTime() + now.getTimezoneOffset() * 60_000
  const taipei = new Date(utc + ASIA_TAIPEI_OFFSET_MIN * 60_000)
  const dow = taipei.getDay()
  return dow === 2 || dow === 4 // Tue (before Wed) or Thu (before Fri)
}

/** VM nginx root for the published dashboard (mirrors render-podcast-dashboard.mjs). */
const DEFAULT_VM_PUBLISH_DIR = '/var/www/podcast-dashboard'

/**
 * True under vitest / npm test / CI so crash publish never auto-detects a real
 * /var/www/podcast-dashboard left on a runner. CI is included defensively: the
 * cron CLI is never run in CI, but if it were (or a self-hosted runner has the
 * dir provisioned), we must not write to a system path as a side effect.
 */
function isTestEnv() {
  return Boolean(
    process.env.NODE_ENV === 'test' ||
    process.env.VITEST === 'true' ||
    process.env.VITEST_WORKER_ID ||
    process.env.CI === 'true' ||
    process.env.npm_lifecycle_event === 'test:run' ||
    process.env.npm_lifecycle_event === 'test'
  )
}

/**
 * Resolve the dashboard index.html publish path for the crash marker, mirroring
 * renderDashboard's resolution so a crash on a manual VM run (env unset) still
 * publishes the marker via vm-default auto-detect. Pure (no env/global reads) so
 * it is directly unit-testable.
 *
 * Priority: explicit (incl. explicit `null` = "do not publish") → env → vm-default
 * (only when the dir exists and we are not in a test process).
 *
 * @param {{ explicit?: string | null, env?: string, vmDefaultDir?: string, isTest?: boolean }} opts
 * @returns {string | null}
 */
export function resolveCrashPublishPath(opts = {}) {
  if (opts.explicit !== undefined) return opts.explicit
  if (opts.env) return opts.env
  const dir = opts.vmDefaultDir || DEFAULT_VM_PUBLISH_DIR
  if (!opts.isTest && existsSync(dir)) return path.join(dir, 'index.html')
  return null
}

/**
 * Best-effort crash-health marker writer (per 2026-06-05 decision §D4).
 *
 * Called from the top-level CLI `.catch` when the cron throws before it can
 * write its own health snapshot. Without this, a crash leaves the last
 * successful (green) health.json + static dashboard frozen in place, so the
 * live page keeps claiming "可錄音" while the pipeline is actually dead.
 *
 * Contract:
 *   - NEVER throws (every step is wrapped); a failure here must not mask the
 *     original crash that triggered it.
 *   - Writes a minimal, instantly-stale (max_age_sec 0) BLOCK/crashed marker so
 *     the dashboard's view-time logic flags it red immediately.
 *   - Does NOT render the full HTML dashboard — the process is in an unknown
 *     state and re-rendering risks a second throw (per consensus tiebreaker).
 *
 * @param {Date} now
 * @param {unknown} error
 * @param {{ healthPath?: string, publishPath?: string | null, vmDefaultDir?: string, podcastDir?: string }} [opts]
 * @returns {Promise<{ healthWritten: boolean, publishWritten: boolean }>}
 */
export async function writeCrashHealth(now, error, opts = {}) {
  assertPodcastTestOutputs({ healthPath: opts.healthPath }, ROOT)
  const result = { healthWritten: false, publishWritten: false }
  // Best-effort: include the last known good runs so View 2 doesn't appear to
  // "lose" a run during a crash (the crashed run itself has no log entry).
  let last5 = []
  try {
    last5 = await collectRecentRuns(opts.podcastDir || path.join(ROOT, 'docs/podcast'), {
      limit: 5,
    })
  } catch (e) {
    // Best-effort, but DON'T swallow silently: an empty last_5_runs that is
    // actually a read failure (broken log dir) would otherwise look like
    // "no prior runs ever". Surface it so operators can tell the difference.
    last5 = []
    process.stderr.write(
      `[podcast-cron] writeCrashHealth: collectRecentRuns failed: ${e instanceof Error ? e.message : String(e)}\n`
    )
  }
  let json = null
  try {
    const runId = resolveRunId(now)
    const message = error instanceof Error ? error.message : String(error)
    const marker = {
      run_id: runId,
      attempt_id: `${runId}-a00`,
      level: 'BLOCK',
      verdict: 'BLOCK',
      as_of: now.toISOString(),
      max_age_sec: 0,
      stale_after: now.toISOString(),
      next_expected_run: computeNextExpectedRun(now),
      trustworthy_for_recording: false,
      cron_host_id: os.hostname() || 'unknown',
      crashed: true,
      last_error: String(message).slice(0, 500),
      last_5_runs: last5,
    }
    json = JSON.stringify(marker, null, 2)
  } catch {
    return result
  }
  if (!json) return result

  try {
    await atomicWrite(opts.healthPath || SERVER_HEALTH_PATH, json)
    result.healthWritten = true
  } catch {
    // best-effort — do not mask the original crash
  }

  // Also publish to the live nginx health.json so the dashboard's best-effort
  // fetch surfaces the crash without waiting for the next scheduled run. Mirror
  // renderDashboard's publish-path resolution (env, else vm-default auto-detect)
  // so a crash on a manual VM run still reaches nginx.
  const publishPath = resolveCrashPublishPath({
    explicit: opts.publishPath,
    env: process.env.PODCAST_DASHBOARD_PUBLISH_PATH,
    vmDefaultDir: opts.vmDefaultDir,
    isTest: isTestEnv(),
  })
  if (publishPath) {
    try {
      await atomicWrite(path.join(path.dirname(publishPath), 'health.json'), json)
      result.publishWritten = true
    } catch {
      // best-effort
    }
  }
  return result
}

/* ───────── CLI entry ───────── */

/**
 * Run the cron as a CLI and resolve to a process exit code (0 ok, 1 fail).
 * EVERYTHING that can throw at RUN time (dotenv parse, the dynamic FinMind
 * import, the run itself) lives inside the try, so any failure routes to the
 * crash-marker handler instead of leaving the dashboard frozen-green.
 *
 * NOTE: this does NOT guard a module-LOAD failure of this file's own static
 * imports (a bad deploy). That is the job of `podcast-cron-bootstrap.mjs`, which
 * dynamic-imports this module and writes a marker if the import itself throws.
 *
 * @returns {Promise<number>} exit code
 */
export async function runCliMain() {
  try {
    // R2 fix S-B: auto-load .env.local for CLI runs (systemd cron context gets
    // env via EnvironmentFile; this branch helps manual smoke tests).
    if (process.env.PODCAST_SKIP_DOTENV !== '1') {
      const envPath = path.join(ROOT, '.env.local')
      if (existsSync(envPath)) {
        const raw = await readFile(envPath, 'utf8')
        for (const line of raw.split('\n')) {
          const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line)
          if (!m) continue
          if (process.env[m[1]] != null) continue
          let value = m[2].trim()
          if (
            (value.startsWith("'") && value.endsWith("'")) ||
            (value.startsWith('"') && value.endsWith('"'))
          ) {
            value = value.slice(1, -1)
          }
          process.env[m[1]] = value
        }
      }
    }
    // Real FinMind fetcher wire (per R2 S2 fix).
    // Loaded lazily so unit tests don't trigger src/ import chain.
    const {
      fetchStockSnapshot,
      fetchPriceSeries,
      fetchAdjustedPriceSeries,
      fetchCorporateActionEvents,
      fetchParValueChangeTable,
      fetchStockInfoRows,
      fetchFirstTradingDate,
    } = await import('./lib/podcast-finmind-fetcher.mjs')
    // Official close source (TWSE 盤後 / TPEx OpenAPI) for the 報酬對帳表 headline
    // close + FinMind cross-check, per the host's 計算口徑. Lazily built with the
    // run's podcastDate on first lookup; best-effort (falls back to FinMind close
    // if an official source is unavailable). Loaded lazily to keep unit tests off
    // the api/_lib import chain.
    const { buildOfficialCloseFetcher } = await import('./lib/podcast-official-close.mjs')
    // PR-3b-3: B2 official-shadow inputs. Composes the official corporate-action RWD
    // tables (fetched once/run inside the fetcher), the per-stock OHLC boundary, and the
    // FinMind registry + listing-date into the per-stock `fetchB2Inputs(stock, ctx)` hook
    // the reconciliation already consumes. Lazily imported to keep unit tests off the
    // api/_lib import chain.
    const { fetchOfficialCorporateActionTables } = await import('./lib/podcast-official-events.mjs')
    const { fetchOfficialOhlcBoundary } = await import('./lib/podcast-official-ohlc.mjs')
    const { createB2InputsFetcher } = await import('./lib/podcast-b2-inputs.mjs')
    const fetchB2Inputs = createB2InputsFetcher({
      fetchOfficialTables: (w) => fetchOfficialCorporateActionTables(w),
      fetchStockInfo: (code) => fetchStockInfoRows(code),
      fetchFirstTradingDate: (code) => fetchFirstTradingDate(code),
      fetchOhlcBoundary: (code, w) => fetchOfficialOhlcBoundary(code, w),
    })
    /** @type {((code: string) => Promise<{close:number,source:string}|null>) | null} */
    let officialFetcher = null
    const r = await runPodcastCron({
      now: new Date(),
      envMode: process.env.PODCAST_CRON_MODE,
      fetchSnapshot: (code) => fetchStockSnapshot(code),
      fetchPriceRows: (code, startDate, endDate) => fetchPriceSeries(code, startDate, endDate),
      // PR-3a: adjusted series (method A, total-return headline) + corporate-action
      // events (method B1 cross-check) + whole-market par-value table (once/run).
      fetchAdjustedPriceRows: (code, startDate, endDate) =>
        fetchAdjustedPriceSeries(code, startDate, endDate),
      fetchCorporateActionEvents: (code, startDate, endDate, actOpts) =>
        fetchCorporateActionEvents(code, startDate, endDate, actOpts),
      fetchParValueTable: (startDate, endDate) => fetchParValueChangeTable(startDate, endDate),
      fetchOfficialClose: (code, podcastDate) => {
        if (!officialFetcher) officialFetcher = buildOfficialCloseFetcher(podcastDate)
        return officialFetcher(code)
      },
      // PR-3b-3: B2 official-shadow inputs (best-effort; a throw/absence yields no
      // shadow, never a fabricated B2 number — reconciliation guards it).
      fetchB2Inputs,
      notify: process.env.PODCAST_NOTIFY === '1',
      notifyDryRun: process.env.PODCAST_NOTIFY_DRY === '1',
    })
    process.stdout.write(JSON.stringify(r, null, 2) + '\n')
    // Per 2026-06-05 decision §D4: a swallowed publish/render failure must not
    // exit 0 — otherwise systemd reports success while the live dashboard is
    // frozen on the previous (green) snapshot.
    const dash = /** @type {any} */ (r?.dashboard) || {}
    const publishFailed = Boolean(dash.publishError || dash.healthPublishError || dash.error)
    return r.level === 'BLOCK' || publishFailed ? 1 : 0
  } catch (error) {
    process.stderr.write(`[podcast-cron] ${error instanceof Error ? error.stack : String(error)}\n`)
    // Best-effort crash marker so the live dashboard turns red instead of
    // staying frozen-green. Wrapped so it can never mask the original crash.
    try {
      await writeCrashHealth(new Date(), error)
    } catch {
      /* swallow */
    }
    return 1
  }
}

if (isMainModule(import.meta.url)) {
  // Direct invocation (back-compat). The preferred systemd entry is
  // podcast-cron-bootstrap.mjs, which ALSO guards module-load failures.
  if (hasPodcastCronHelpFlag()) {
    printPodcastCronHelp()
  } else {
    runCliMain().then((code) => process.exit(code))
  }
}
