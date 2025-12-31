# PR #411 PDF theme-card sort fix — deprioritize holdings with missing today data

PR: https://github.com/qw2811569/portfolio-dashboard/pull/411
User symptom: "pdf發生什麼問題" — asked Claude to investigate front-end on jcv-dev.

## Investigation method

Playwright headless against `http://34.80.207.76/daily`:

1. Navigated to /daily, confirmed both export buttons present and enabled:
   - `[data-testid="daily-preview-report-button"]` 預覽報告
   - `[data-testid="daily-pdf-export-button"]` 輸出今日 PDF →
2. Clicked the PDF export button; popup opened
   `/daily-report-print.html?payloadKey=...` (200 OK, 48KB).
3. Captured full-page screenshot (8 pages) and extracted `themeSections`
   payload via `window.__DAILY_PRINT_PAYLOAD__` introspection.

## Root cause

`public/daily-print-render.js:376-382` `sortThemeHoldings`:

```js
function sortThemeHoldings(holdings) {
  return (Array.isArray(holdings) ? holdings : []).slice().sort(function (a, b) {
    var diff = themeHoldingMagnitude(b) - themeHoldingMagnitude(a)
    if (diff !== 0) return diff
    return String(a?.code || '').localeCompare(String(b?.code || ''), 'zh-Hant')
  })
}
```

`themeHoldingMagnitude` (line 366-374) uses `cumulativePnl` first, else
`todayPnl`. For §2.2 半導體下游 payload extracted from jcv-dev:

| code   | name           | cumulativePnl | todayPnl | changePct |
| ------ | -------------- | ------------- | -------- | --------- |
| 702157 | 華星光元大58購 | **26840**     | **null** | **null**  |
| 1717   | 長興           | -1507         | -262     | -7.88     |
| 2308   | 台達電         | 2255          | -90      | -1.96     |
| 2313   | 華通           | 3540          | -280     | -2.70     |
| 3013   | 晟銘電         | -331          | -43      | -1.23     |

702157 sorts first (magnitude 26840 highest), then `slice(0, 3)` takes 702157

- 華通 + 台達電. `appendThemeHoldingCard` (line 410-431) renders the headline
  contribution number from `row.todayPnl`. For 702157 that is `null` →
  `fmtRollCallMoney(null)` returns "—" → page §2.2 displays a giant "—" as the
  headline number. The same pattern hits §2.3 with 705200 加百裕國票58購01
  (`todayPnl: null`, `cumulativePnl: 0`).

## Fix

`public/daily-print-render.js` — two-tier sort: holdings with available today
data rank by cumulative magnitude (existing behavior preserved); holdings
missing today data still appear if the group has fewer than 3 with today data,
but ranked last so they never claim the headline slot.

```js
function hasTodayData(row) {
  return toRollCallNumber(row?.todayPnl) != null
}

function sortThemeHoldings(holdings) {
  return (Array.isArray(holdings) ? holdings : []).slice().sort(function (a, b) {
    var aHas = hasTodayData(a)
    var bHas = hasTodayData(b)
    if (aHas !== bHas) return aHas ? -1 : 1
    var diff = themeHoldingMagnitude(b) - themeHoldingMagnitude(a)
    if (diff !== 0) return diff
    return String(a?.code || '').localeCompare(String(b?.code || ''), 'zh-Hant')
  })
}
```

`groupContribution` (`src/lib/dailyPrintPayload.js:601`) is unaffected since
`themeRowTodayPnl` (line 475-478) already null-coerces to 0. The group kicker
line ("today -1,443") stays correct.

## Lock test

`tests/lib/dailyPrintRender.test.js` new case "deprioritizes holdings with
missing today data (regression PDF #411)" — payload mirrors the jcv-dev §2.2
shape (702157 null today + 2308 + 2313). Asserts:

- top card code is 2313 (largest cum-magnitude among today-available)
- second is 2308
- third is 702157 (ranked last despite +26,840 cum)
- headline `.contri` text is `-280`, not `—`

32/32 dailyPrintRender tests pass. typecheck clean.

## Mutual QA · Qwen R0

Qwen returned LGTM grounded in the real evidence I provided. As in PR #408 R2,
#409 R0, #410 R0+R2, Qwen also fabricated supporting evidence:

1. Quoted `themeHoldingMagnitude` as
   `return Math.abs(row?.cumulativePnl ?? row?.todayPnl ?? 0)` — wrong. Actual
   impl at line 366-374 uses `toRollCallNumber()` helper + explicit branching:
   ```js
   var cumulative = toRollCallNumber(row?.cumulativePnl)
   if (cumulative != null) return Math.abs(cumulative)
   var today = toRollCallNumber(row?.todayPnl)
   return today == null ? 0 : Math.abs(today)
   ```
2. Cited `appendThemeHoldingCard` at "line 521" — actual location is line
   410-431.
3. Cited `themeRowTodayPnl` at `public/daily-print-render.js:490` — that
   function lives in `src/lib/dailyPrintPayload.js:475-478` (different file).
4. Cited 705200 `cumulativePnl=18420` — extracted payload shows
   `cumulativePnl: 0`.

LGTM verdict stands on the real evidence Claude provided; the fabricated
supporting quotes do not change the correctness of the fix. Session total of
caught Qwen fabrications now 17 (3 in #408 R2, 1 in #409 R0, 6 in #410 R0,
4 in #410 R2, 4 in #411 R0). Mitigation pattern remains: grep-verify every
file:line claim from any reviewer before letting it drive a decision.

## Visual verification plan

After CI green + merge + webhook auto-deploy to jcv-dev (~3 min), re-run the
Playwright probe to confirm:

- §2.2 半導體下游 headline contri is now `-280` (2313 華通), not `—`
- §2.3 其他 headline contri is now `-165` (4583 台灣精銳), not `—`
- 702157 / 705200 still appear in their respective groups as the 3rd card
