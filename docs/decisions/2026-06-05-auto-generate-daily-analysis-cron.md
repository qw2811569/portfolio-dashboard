# Decision · Auto-generate daily T0 analysis at 14:30 TPE

**Date**: 2026-06-05
**Status**: implemented in PR 8 lane
**Scope**: server cron + VM systemd timer

## Why

Dogfood Bug #3 showed the archive had no new entry after 2026/05/21 unless the user manually pressed the daily analysis button. The existing `confirm-daily-report` cron only upgrades an existing T0 report to T1 when FinMind confirmation data is ready; it does not create the T0 report.

## Schedule

The generation cron runs Monday-Friday at 14:30 Asia/Taipei:

```ini
OnCalendar=Mon..Fri *-*-* 14:30:00 Asia/Taipei
```

This is one hour after the 13:30 TWSE close. It gives close data time to settle while still keeping the FinMind 6-hour cache fresh for the user's 21:00 review window.

## Trigger Path

Audit result: `useDailyAnalysisWorkflow` is a React hook and remains AppShell-owned, so the cron does not call or change route-shell code. (2026-08-23: the route-shell `runDailyAnalysis` stub this line originally cited — and its rationale decision `2026-06-04-runDailyAnalysis-stub-rationale.md` — are both gone; the whole route family was retired in PR #889 and the rationale file was deleted once its invariant landed in `docs/specs/2026-04-18-portfolio-dashboard-sa.md` §9.3. The audit conclusion above is unaffected.)

The cron assembles the report server-side from existing pure runtime modules, then calls existing `/api/analyze` through internal HTTP. This reuses the current provider config, prompt guard, and `DEFAULT_MODEL = 'claude-opus-4-8'` behavior without adding model fallback.

## Skip And Retry

- Skip non-trading weekdays/weekends through the existing FinMind dataset applicability path (`tradingDayOnly` for `price`), with injectable calendar support for tests and future TWSE holiday data.
- Skip TWSE 2026 market holidays through `TW_EXCHANGE_HOLIDAYS_2026` in `api/cron/generate-daily-analysis.js`, sourced from the TWSE 115 market open/close schedule. Maintenance plan: refresh this array annually when TWSE publishes the next ROC-year schedule; the 2026 Dragon Boat closure is `2026-06-19`.
- Do not use `overviewCompare.isMarketClosedDay` as the cron calendar gate: audit showed it returns true after 13:30 on normal weekdays, which would make a 14:30 cron skip every trading day.
- Skip when the private `generate-daily-analysis` last-success marker has a running attempt inside the last 10 minutes and no later completion marker. This is a soft single-VM guard for manual-plus-cron overlap; it intentionally avoids adding a full distributed lock.
- Skip when the latest localStorage snapshot is more than 24 hours old. The cron is safer to skip with `stale_snapshot` than to generate a report from stale holdings; ops can add an explicit override later if fallback generation becomes a requirement.
- Skip if today's history already has a non-failed report.
- Retry today's failed report only while `retryCount < MAX_AUTO_RETRY_COUNT`.
- Failed generated reports keep the existing diagnostic persistence shape and retry fields.

## Existing Infra Reused

- `saveAnalysisHistoryReport` for history persistence.
- `markCronSuccess` and `last-success-store` for cron telemetry.
- `last-success-store` for the R4 soft running-attempt marker before generation.
- `/api/status-datasets` top-level `cronJobs.dailyAnalysis` for operator-visible cron marker health.
- `buildDailyAnalysisRequest`, `buildDailyReport`, and daily parser helpers for report shape.
- `chunkStockSignalTargets` and `requestStockSignalsBatchWithSplitFallback` for stock-signal repair.
- `inferAnalysisStatus` quality gate, including `targetCount > 0 && validCount === 0 -> failed`.
- Internal `/api/analyze` for Opus 4.8 provider routing; no fallback model is introduced.

## Deploy

The VM installs:

- `deploy/systemd/jcv-generate-daily-analysis.service`
- `deploy/systemd/jcv-generate-daily-analysis.timer`

Manual smoke after deploy:

```bash
sudo systemctl start jcv-generate-daily-analysis.service
systemctl status jcv-generate-daily-analysis.service --no-pager
```

Then verify the analysis-history index contains today's report and `last-success-generate-daily-analysis.json` has a fresh attempt marker.
The same marker is also surfaced through `/api/status-datasets` as `cronJobs.dailyAnalysis`.
On a known TWSE holiday, verify the endpoint returns `market_holiday`; with a synthetic running marker newer than 10 minutes, verify it returns `concurrent_run_detected` without overwriting the active marker; with a snapshot older than 24 hours, verify it returns `stale_snapshot`.

## Remaining Risk

The first implementation keeps the existing owner-portfolio analysis-history boundary. Non-owner portfolio IDs are explicit skips until a portfolio-scoped analysis-history writer exists.
