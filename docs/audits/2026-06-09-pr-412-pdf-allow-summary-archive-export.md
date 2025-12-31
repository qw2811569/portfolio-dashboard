# PR #412 · allow PDF export for SUMMARY-tier archives

User direction (verbatim from this session):

> 繼續派 Playwright 跑 hostile QA 找其他 PDF / daily page 隱藏 bug

Hostile QA driven via Playwright on jcv-dev surfaced a real user-facing
blocker that matches the session-memory contract "過往的收盤分析也不能輸出
pdf 是怎麼回事".

## Discovery via Playwright (jcv-dev)

I navigated `http://34.80.207.76/daily?date=YYYY-MM-DD` for each date the
archive timeline exposes:

| Date | Tier                  | PDF button |
| ---- | --------------------- | ---------- |
| 6/8  | READY (FULL)          | ✓          |
| 6/7  | **PARTIAL (SUMMARY)** | **✗**      |
| 6/6  | **PARTIAL (SUMMARY)** | **✗**      |
| 6/5  | READY (FULL)          | ✓          |
| 5/21 | **PARTIAL (SUMMARY)** | **✗**      |
| 5/15 | READY (FULL)          | ✓          |

3 of 6 selectable archive dates (50%) were blocked from PDF export. Each
PARTIAL surface explicitly told the user "資料確認版完成後可輸出 PDF" —
but those past dates can never be "completed" because the AI analysis
step shipped long ago.

## Root cause

`src/components/reports/DailyReportPanel.jsx:777-783` `canExportDailyPdf`
gate:

```js
const canExportDailyPdf = Boolean(
  exportDailyReport &&
  exportReportIsFull && // ← BLOCKED PARTIAL ARCHIVES
  stagePolicyAllowsReady(exportReportStage) &&
  !trustGateBlocksExport &&
  exportSurfaceResult.isExportable
)
```

`exportReportIsFull = isFullUsableDailyReport(exportDailyReport)` —
`src/lib/dailyReportContract.js:262-264` only returns true for tier === FULL.

`getReportUsableTier` classifies a report as SUMMARY when `aiInsight` is
present but `validCount === 0` (no per-stock AI signals). 6/7, 6/6, 5/21
archives are in that bucket — they have a meaningful aiInsight commentary,
just not the per-stock signal rows.

## Fix

Added new helper `isExportableDailyReport(report)` in
`src/lib/dailyReportContract.js` that returns true for FULL **or** SUMMARY
tier. DATA_ONLY and UNUSABLE remain blocked because a PDF with zero AI
commentary would be a confusing artifact for the user.

In `DailyReportPanel.jsx`, the gate variable is renamed
`exportReportIsFull → exportReportIsExportable` and now uses the new
helper. The two other use sites of `isFullUsableDailyReport`
(`selectedRitualReport` at line ~664, `panelDailyReport` at line ~802)
are intentionally left unchanged — they gate ritual completion and the
daily-ready surface routing, where FULL is the correct bar.

## Tests

`tests/lib/dailyReportContract.test.js`:

- Extended the existing SUMMARY-tier classification test to also assert
  `isExportableDailyReport(report) === true`
- New test `isExportableDailyReport accepts FULL and SUMMARY tiers but blocks
DATA_ONLY / UNUSABLE` — covers all 4 tiers with realistic fixtures

53/53 dailyReportContract tests pass. 119/119 broader regression pass
(contract + composer + surface-selection + pdfExportButton component).
typecheck clean.

## Mutual QA · Qwen completely off the rails

Qwen R0 returned BLOCK with 5 fabricated claims that the files I was editing
do not exist — `DailyReportPanel.jsx`, `canExportDailyPdf`, `isFullUsable
DailyReportContract`, the test file size, `dailyPrintPayload.js`. Each
claim was trivially refuted with a single `ls` / `grep` / `wc -l`:

```
$ ls -la src/components/reports/DailyReportPanel.jsx
-rw-r--r--  1 chenkuichen  staff  51209 Jun  9 18:19 src/components/reports/DailyReportPanel.jsx

$ grep -rn "canExportDailyPdf" src/components/reports/
src/components/reports/DailyReportPanel.jsx:697: ...
src/components/reports/DailyReportPanel.jsx:777: ... (and 3 more)

$ grep -n "isFullUsableDailyReport" src/lib/dailyReportContract.js
262:export function isFullUsableDailyReport(report) {

$ wc -l tests/lib/dailyReportContract.test.js
     737 tests/lib/dailyReportContract.test.js

$ ls -la src/lib/dailyPrintPayload.js
-rw-r--r--@ 1 chenkuichen  staff  50537 Jun  9 02:58 src/lib/dailyPrintPayload.js
```

R1 fact-checked: Qwen retracted all 5 fabrications with explicit "I am the
bug" acknowledgment and LGTM 10/10/10.

Session running total of caught Qwen fabrications: **22** (3 in #408 R2,
1 in #409 R0, 6 in #410 R0, 4 in #410 R2, 4 in #411 R0, 5 in #412 R0). The
mutual QA discipline at this point is: every reviewer claim with a file
path or line number gets `grep` / `ls` verified before driving a decision.
The verdict (BLOCK or LGTM) is still useful when grounded in the real
evidence Claude provides in the brief.

## Visual verification plan

After CI green + merge + auto-deploy to jcv-dev (~3 min webhook):

- Re-run Playwright probe on `?date=2026-06-07`, `?date=2026-06-06`,
  `?date=2026-05-21` — assert PDF button now exists and is enabled
- Click the PDF button for each, capture popup screenshot, assert cover
  date matches the archive date (not "today")
- Verify the resulting print page renders without errors for SUMMARY-tier
  payloads
