#!/usr/bin/env node

/**
 * B13b lock-first content gate.
 *
 * Regex anchors provide readable diagnostics for missing concepts. The
 * normalized whole-document SHA-256 is the semantic change tripwire: adding
 * "optional", "unless", "建議", or any other exception anywhere in the lock
 * changes the digest even when every old keyword remains. A legitimate lock
 * edit must update the expected digest in this file, making the review event
 * explicit instead of silently passing a bag of regexes.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import {
  CHIPS_UI_DETECTOR_KNOWN_GAPS,
  detectChipsUiChanges,
  resolveChipsGateBaseRef,
} from './lib/chips-ui-change-detector.mjs'

// 2026-08-25 digest 更新（依本 gate 的 KNOWN GAP L1：whole-document digest 更新即是那個
// explicit code-review event，所以理由必須寫在這裡）：
//   本次改動是**純註記**，沒有動任何視覺契約條款。內容是把 Authority 兩處指向的
//   `.tmp/chips-design-v2/...` 標成「未進版控且已不存在」。
//   關鍵事實：LOCK 宣稱 `chips.jsx (399 lines)`，而 tracked bundle 的同名檔是 **511 行**——
//   **不是同一份**。所以這裡刻意**不**把路徑改指 tracked 檔（那等於默默宣稱兩者等價），
//   而是保留原路徑並標明封印當下的 canonical render 無法從 repo 復原。
//   舊 digest：868da3cb0dbd09b3726bc180343bea62bb26ab547dbdc6d3ec3eb5a3e626829b
//   2026-08-30 重蓋：契約 6 改寫成「完整度是第二個軸」（PR #1045 · Codex R1/R2 兩輪）。
//   九個既有錨點逐條複驗仍在（analyzeChipsLock 回 missingClauses: []），重蓋的是整份封印。
//   前一個 digest：e5420e3e62c79214352df9a37e7170e5318354cad1a1d25827de457c9bc3a0c5
//   2026-08-30 R3 再蓋：reason 分區改成「沒有可用資料」並補齊 governor codes 與
//   DOMException code 23。missingClauses 仍為 []。前一個：e52fc92f63cbc3e71f696b6d43eccb343b120f8375fa16f579331cf4e69bc90e
//   2026-10-09(Fri) PR-L 重蓋（#1292）：契約 5.1 限定 TDCC-only partialCount，
//   core 缺口／來源完整度未知另附事實文案；目標契約待 PR-F2，不改 UI 或 core quality。
//   前一個 digest：f407b052df4a39e13f952a3d5722e7f47913d47b05a321613be0956faa364581
//   2026-10-09(Fri) PR-L R5 再蓋（#1292 · Claude R4 複審）：unknown 僅在列已有
//   partial／非 finite metric 訊號時才計數；legacy ok＋三 finite 不因缺 metadata 計數，
//   structured core 明確缺口仍計數。前一個 digest：7898a80c6548f4fb052418b235dc1db113becf355bfe53ffe918ba56110d7cf9
//   2026-10-10(Sat) #1318 重蓋：契約 5 desktop 評語欄 56px→92px、mobile 維持 64px 且「推估」折到字下
//   （mobile 加寬會擠出法人數字，實測）；評語字不拆行、繪出內容不出格（scrollWidth 不計右對齊的左側
//   溢出，不能當證據）；表頭／資料列欄界一致；放大最小字級列為已知殘餘；UI PR 須接 CI 瀏覽器幾何檢查。
//   目標契約待 UI PR，錨點不變。
//   前一個 digest：c191f13167c36b7881b2bfe0721f3201c6b4649361119511901c6a189c6a4325
//   注意：digest 算的是 normalizeProtectedLockDocument() 之後的內容，不是原始 bytes。
//   我第一次直接對檔案 bytes 取 sha256，算出來的值 gate 不認。
//   2026-10-10(Sat) #1296 PR-L 候選：Claude Round 1 S1/S2 文案與 own-date 定案；
//   同日失敗保留 rows/buildResult、attempt/coverage 分軸、tier3 unknown 不假零。
//   前一個 digest：c8c92afa84d778ec05e2b4239ea9843e0e3bb41446713bf3b0281a520406f58d
//   新 digest 必須以 normalizeProtectedLockDocument() 計算，PR-W/R/U 尚未驗收。
//   2026-10-15(Thu) #1338 LOCK 先行：契約 2 規則 6 的「交易日」句加日曆確定性條件。#1365 起
//   producer 把日曆表外的平日留在窗口並寫進 sectorFlow.provenance.calendarUnknownDates；缺日落在
//   其中、或欄位缺席／格式不對又有缺日時，day part 改走既有「本期資料完整度未確認」，不新增文案。
//   改四處：Last reconciled、規則 6 原「交易日」句限縮到表內排定休市並點名颱風殘餘＋新增
//   「Calendar certainty gates the day sentence」、producer witness 段補 UI witness 一句、
//   selector 表新增一列。九個錨點逐條仍在（missingClauses: []）；UI PR 尚未施工。
//   前一個 digest：df9234c566f58e1a9cd7b86d2fd3d535f25ab201b6c351c6c2154cabf32fa87e
//   2026-10-15(Thu) #1385 PR-L 重蓋：契約 1「兩個日期」Y/YY 改為服務列中最新的 DC owning day、
//   列不為共用同一天被拖住（本人 Q1＝B）；契約 5.1 加 `dayLagCount` footnote；新增契約 5.2
//   row day marker（chip-holding-day-lag「停在 M/D」）；契約 8.1 第 3 條 marker 改以 expected close
//   算交易日 lag、`meta.snapshotDate` 只供診斷。規則全文：docs/decisions/2026-10-15-chips-day-complete-authority.md。
//   同時新增四個 #1385 錨點（day-lag-*／core-day-*／marker-*），讓刪掉其中一條時 diagnostics
//   直接點名缺哪條，而不是只看到 digest 不符。UI／reader 施工待 PR-W／PR-1／PR-C'。
//   前一個 digest：4dbc3ef8ffafa829275e77789546e08e4e035a2e763f0601f6a5734ecc0362f5
//   2026-10-16(Fri) #1127 LOCK-first 重蓋（本人裁決 A）：tier 3 flow／hero 僅述現況，
//   契約 8.1 rule 4 改為現況＋截至日期；只有 source 排程資訊與 timer receipt 才列下次檢查，
//   不承諾自動補件或無證據的補正中；rule 5 範例補「截至」。R3／R4／R6 不開 CHIPS 例外。
//   UI／fidelity witness 與 5 筆 lock-pinned receipt 移除待後續 code PR；本支只標記待移除。
//   前一個 digest：f3ed6f6ac7a5da540ce74f91c2855be859382b3faf33c2c62765c98ad30da846
//   2026-10-24(Sat) #1516 LOCK-first：缺日 upstream_error 明列「抓取失敗」，
//   契約 6 §1 lead 改「近 5 個交易日」並保留上市口徑；TDCC 週更保留。
//   修正 T86 shape 已 throw 的舊敘述；其他 failure-code／hero 本週殘餘明列 #1525，非認可。
//   UI／component／fidelity／mutation／375px／1280px witness 待 LOCK 合併後獨立 code PR。
//   前一個 digest：b7bdecbdd024b436beb01d509844563617be1c76ba0209b85d1e17aaf38353d9
//   2026-10-24(Sat) #884 LOCK-only：頁名統一「籌碼」，保留分析術語；新增契約 0、
//   契約 6 移除舊 MM / DD 盤後更新樣板，依 R3 改由 AsOfLabel 與契約 0／1／8.1
//   決定 owning date 揭露。R1–R6 不變；anchors 13/13。UI 與概念 gate 待本 LOCK 合併。
//   前一個 digest：aa5b6021e9a5bb8a9c335eff2759e78c85ee6d8d10fe3717011fb4c852743b6e
//   2026-11-10(Tue) #1525 LOCK-only：規則 6 改為已知失敗／合法 unavailable／未知碼分類，
//   補 safe-code 揭露與後續 production 分類 witness；hero 五交易日文案與 375px 換行規則。
//   TDCC、tier／attempt／calendar certainty、R1–R6、#1127、#1385 不變；只重蓋封印，
//   13 個既有語意錨點不變，不把此 checker 當成尚待 code PR 的 throw-site 分類 gate。
//   前一個 digest：df0d529e7f3914252580b8d287d6a2347ceb018358b90cccf276b33fe65d171c
//   2026-11-10(Tue) #1525 R2（Claude review r1 C1）：未知碼畫面只顯示「原因不明」，
//   原始 reason 留在 provenance／contributingDates.dropped；移除 UI 代碼揭露及 safe-code regex。
//   其餘條款、13 個既有語意錨點及 gate 邏輯不變。
//   前一個 digest：f3847a991382bf802c53cf7c1e6103035122e7e031a87594aafc3e5c8643a79f
export const LOCK_PATH =
  'docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md'
export const EXPECTED_LOCK_DOCUMENT_SHA256 =
  'e49d1b6fc87cd8e95af29ad62505fc72fe30fa5064cfbd2a5615cca3c312e6b1'

export const REQUIRED_LOCK_CLAUSES = Object.freeze([
  Object.freeze({
    id: 'a-minus-authority',
    pattern: /\*\*A-minus reconciliation\*\*:[\s\S]*production honesty override/u,
  }),
  Object.freeze({
    id: 'tier-1-verified-live',
    pattern: /tier 1 · verified live/u,
  }),
  Object.freeze({
    id: 'tier-2-verified-lkg',
    pattern: /tier 2 · verified fallback\/LKG/u,
  }),
  Object.freeze({
    id: 'tier-3-zero-verified',
    pattern: /tier 3 · zero verified rows/u,
  }),
  Object.freeze({
    id: 'tier-4-explicit-demo',
    pattern: /tier 4 · explicit demo/u,
  }),
  Object.freeze({
    id: 'tier-3-no-flow-shell',
    pattern:
      /tier 3 · production unavailable（zero verified rows）[\s\S]*MUST remove `ChipFlowSpine`, the directional header, CTA dot/u,
  }),
  Object.freeze({
    id: 'tier-3-no-stat-shell',
    pattern: /the entire right stat\/caption slot/u,
  }),
  Object.freeze({
    id: 'tier-3-no-concrete-verdict',
    pattern:
      /`CHIP_FLOW`, concrete `±N億`, fixed sector ranking\/direction[\s\S]*`4\/4`[\s\S]*MUST NOT leave `—\/—`/u,
  }),
  Object.freeze({
    id: 'production-fixture-boundary',
    pattern:
      /when `isDemo !== true`, production MUST never inject `CHIP_FLOW` or `CHIP_WEEKLY_VERDICT`/u,
  }),
  Object.freeze({
    id: 'core-day-per-row-not-held-back',
    pattern:
      /Y\/YY is the core section day[\s\S]*Rows are not held back to share a day\.[\s\S]*it is never hidden, relabelled, or shown under Y\/YY without that marker/u,
  }),
  Object.freeze({
    id: 'day-lag-row-marker',
    pattern:
      /`\[data-testid="chip-holding-day-lag"\]` with visible text ?「停在 M\/D」[\s\S]*「這檔的法人與融資資料停在 YYYY\/M\/D（週X）；其他持股已更新到 YYYY\/M\/D（週X）。」[\s\S]*Rows on Y\/YY MUST NOT render it/u,
  }),
  Object.freeze({
    id: 'day-lag-footnote',
    pattern:
      /When `dayLagCount > 0`, append exactly「N 檔法人／融資停在較早交易日，已逐列標示。」/u,
  }),
  Object.freeze({
    id: 'marker-expected-close-lag',
    pattern:
      /compared with the canonical expected close of the response `date` \(`resolveLastTradingDayKey\(date\)`\)[\s\S]*`meta\.snapshotDate` is diagnostic and never decides the marker/u,
  }),
])

export const LOCK_GATE_KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'L1',
    summary:
      'A whole-document digest update can intentionally approve changed lock semantics; this gate forces an explicit code-review event but cannot judge that approval.',
  }),
])

function gitOutput(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function readBaseLock(baseRef, cwd) {
  try {
    return gitOutput(['show', `${baseRef}:${LOCK_PATH}`], cwd)
  } catch {
    return null
  }
}

function readWorkingLock(cwd) {
  try {
    return readFileSync(resolve(cwd, LOCK_PATH), 'utf8')
  } catch {
    return null
  }
}

function normalizeForAnchors(source) {
  return source?.replace(/\s+/gu, ' ').trim() ?? null
}

export function normalizeProtectedLockDocument(source) {
  if (source === null) return null
  return source
    .normalize('NFKC')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/gu, ' '))
    .filter(Boolean)
    .join('\n')
}

export function protectedLockDocumentDigest(source) {
  const normalized = normalizeProtectedLockDocument(source)
  return normalized === null ? null : createHash('sha256').update(normalized, 'utf8').digest('hex')
}

export function analyzeChipsLock(source) {
  const normalized = normalizeForAnchors(source)
  const missingClauses =
    normalized === null
      ? REQUIRED_LOCK_CLAUSES.map(({ id }) => id)
      : REQUIRED_LOCK_CLAUSES.filter(({ pattern }) => !pattern.test(normalized)).map(({ id }) => id)
  const receivedDigest = protectedLockDocumentDigest(source)
  return {
    digestMatches: receivedDigest === EXPECTED_LOCK_DOCUMENT_SHA256,
    missingClauses,
    receivedDigest,
  }
}

function lockChanged(allPaths) {
  return allPaths.includes(LOCK_PATH)
}

function printKnownGaps(prefix, log = console.log) {
  for (const gap of [...CHIPS_UI_DETECTOR_KNOWN_GAPS, ...LOCK_GATE_KNOWN_GAPS]) {
    log(`[${prefix}] KNOWN GAP ${gap.id}: ${gap.summary}`)
  }
}

function printSummary(result, sourceKind, log = console.log) {
  const received = result.receivedDigest ?? 'missing-lock-document'
  log(
    `[check-chips-lock-anchor] SUMMARY: ${sourceKind}; anchors ${REQUIRED_LOCK_CLAUSES.length - result.missingClauses.length}/${REQUIRED_LOCK_CLAUSES.length}; whole-document sha256 expected ${EXPECTED_LOCK_DOCUMENT_SHA256}, received ${received}.`
  )
}

export function runChipsLockAnchorGate(cwd = process.cwd()) {
  let changes
  try {
    changes = detectChipsUiChanges(cwd)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }

  if (!changes.changed && !lockChanged(changes.allPaths)) {
    console.log(
      '[check-chips-lock-anchor] OK: no chips UI surface or lock-file change; gate not applicable.'
    )
    console.log(
      '[check-chips-lock-anchor] SUMMARY: detector saw no direct chips path, chips CSS hunk, or statically reachable repo-source dependency change.'
    )
    printKnownGaps('check-chips-lock-anchor')
    return 0
  }

  const baseRef = resolveChipsGateBaseRef(cwd)
  const sourceKind = changes.changed ? `base ${baseRef}` : 'working tree'
  const source = changes.changed ? readBaseLock(baseRef, cwd) : readWorkingLock(cwd)
  const result = analyzeChipsLock(source)

  if (result.missingClauses.length > 0 || !result.digestMatches) {
    console.error(
      `[check-chips-lock-anchor] FAIL: ${sourceKind} does not contain the sealed B13b A-minus lock.`
    )
    if (changes.paths.length > 0) {
      console.error(`Triggered by chips UI surface: ${changes.paths.join(', ')}`)
    }
    if (result.missingClauses.length > 0) {
      console.error(`Missing clause anchors: ${result.missingClauses.join(', ')}`)
    }
    if (!result.digestMatches) {
      console.error(
        `Lock document digest mismatch: expected ${EXPECTED_LOCK_DOCUMENT_SHA256}, received ${
          result.receivedDigest ?? 'missing-lock-document'
        }`
      )
    }
    console.error(
      'Land the exact lock first. A legitimate clause change must update the reviewed digest in scripts/check-chips-lock-anchor.mjs.'
    )
    printSummary(result, sourceKind, console.error)
    printKnownGaps('check-chips-lock-anchor', console.error)
    return 1
  }

  console.log(
    `[check-chips-lock-anchor] OK: ${sourceKind} contains all ${REQUIRED_LOCK_CLAUSES.length} anchors and the sealed whole-document digest.`
  )
  printSummary(result, sourceKind)
  printKnownGaps('check-chips-lock-anchor')
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exit(runChipsLockAnchorGate())
}
