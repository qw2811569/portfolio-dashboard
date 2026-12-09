# Historical stock-market schedule (#1327)

The runtime authority remains `src/lib/twse-holidays.js`, consumed by `src/lib/market.js`.
The generated region stays inline so `CALENDAR_FINGERPRINT_FILES` and copied worker releases still cover all runtime calendar data.

Coverage is **annual stock-market schedule**, 2021-01-01(Fri) through 2027-12-31(Fri).
It does **not** claim completeness for typhoon closures, emergency suspensions or actual published data.
Unlisted weekdays are `scheduled-open`, never proof of actual trading. Outside coverage (including weekends) is `unknown` in `classifyMarketDate`.
Within coverage, unlisted weekends are structurally `closed` with empty refs; explicitly sourced weekend rows retain official refs.
The existing boolean API retains its weekday fallback outside coverage for compatibility. Evidence decisions must check `hasCalendarCoverage` and the classification separately.

`closed` and `settlement-only` are different classifications. Both prevent stock trading;
settlement-only can still have shareholding data. Actual dataset rows always outrank calendar absence.
The pending #1294 contract keeps all weekday shareholding absence unknown and today/future absence unknown. This PR does not copy or change that pending cache fix.

## Official sources and replay

- TWSE GET: `https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=YYYY0101`.
- TPEx static GET: `https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_<ROC-year>.htm`.
- Each successful source/year was requested once. `.body` preserves received bytes; `.meta.json` preserves status, URL, response headers, acquisition time and body SHA256. The HTTP headers/timestamp describe the acquisition; they are not market data.
- 2021–2026 were acquired on 2026-10-10(Sat) (#1327), 2027 on 2026-11-24(Tue) (PD-54). Both 2027 sources echo 2027 (TWSE `queryYear`/`date`/title, TPEx title) and list the same 29 stock-market dates with the same classification (TPEx bond-only rows excluded).
- TPEx live query uses POST, so it is not used. Failed GET probes and the retired-host TLS failure are recorded in the task discussion; no retry, POST, credentials or disabled TLS validation.

Replay is entirely offline: `npm run calendar:generate`. No runtime/CI network request.
The parser validates requested year, title, fields, real dates and TPEx weekdays; expands `rowspan`; selects **stock** settlement days rather than the earlier international-bond last day; validates and excludes adjacent-year Jan1/Dec31 rows; rejects unfamiliar names, missing stock rows, duplicate dates and market disagreements.
The make-up for a Saturday Jan1 is listed on the previous Dec31. For 2021, TWSE named it plainly and TPEx `中華民國開國紀念日(111年)`; for 2027, both name it `117年中華民國開國紀念日`; the prefixed form is accepted only with next year's number and only on Dec31.
The generated region must match byte for byte on replay. HTML is **not** promised stable: a changed layout fails closed and requires a reviewed parser/fixture update.
Raw bodies use `.body` so prettier and commit hooks cannot rewrite source bytes.

## Update before expiry

Acquire both official next-year sources once into new body/receipt pairs using the same receipt schema, verify their echoed years (a missing year can silently return the current year), review classifications, then regenerate and run `npm run check:historical-market-calendar`.
Never extend coverage by editing just the end date. Both markets and every intervening year are required.

The existing health reporter continues its 60-day warning. The static gate blocks inclusively within **30 days** of the latest sourced year end (from 2027-12-01(Wed) for this archive), using Asia/Taipei wall-clock date, without an environment/CLI override. This intentionally blocks unrelated PRs until next-year evidence is supplied, as authorized in #1327.

## Consumer boundary

2026 annual membership, resolver, fallback and lag results are tested against the frozen pre-fix oracle (`2026-compatibility.json`), including Set order and coercion. Runtime membership appends only dates with accepted notices from both markets (currently `2026-10-23(Fri)`); a single market's notice changes classification and that market's predicate, not the market-less booleans. See the [emergency closure decision](../../docs/decisions/2026-11-24-emergency-market-closure-overlay.md). The original notice bodies and receipt metadata are in `emergency/`, separate from annual generation. The fixture baseRevision/sourceSha256 fields are informational and were verified by review against the base git object. Generated exports are mutable; classification refs are returned as copies. Official weekend rows stay out of the legacy Set to preserve #1294 shareholding semantics. Historical schedule corrections intentionally change 2021–2025 calculations.
A disagreement between official 2026 weekday schedule and the frozen baseline blocks generation; resolve authorization before changing existing page behavior.

Known follow-ups: unlisted emergency/typhoon dates remain unproven for cache absence; benchmark verifiers check only the upper coverage bound; #1294 integration should add coverage gating for outside-year weekends if its contract is widened to all outside coverage unknown. Shareholding dedupe/cache/limiter remains a separate issue scope.
