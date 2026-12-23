# 2026-05-31 Holdings Overwrite Guard

## Decision

Trade/holdings live data uses the A + B combo from the R1 investigation:

- A, hard separation: real holdings are live cloud data; localStorage seed fallback is display/bootstrap data and must not persist as live holdings.
- B, dated backup: before every accepted `save-holdings` overwrite, the server writes an immutable dated backup under `holdings-backup/YYYY-MM/YYYY-MM-DD-HHMMSS-{portfolioId}.json`.
- Backup retention defaults to 3650 days and can be configured with `HOLDINGS_BACKUP_RETENTION_DAYS`. 2026-12-24 起不自動清掉舊備份。
- Trade Q7 is A now: Trade route-shell remains a documented read-only exception while storage guards land. Moving Trade onto canonical AppShell mutation flow is left for a later PR after this guard exists.

## Root Cause

Holdings had too many writable authorities: localStorage, AppShell auto-persist, route-shell setters, `/api/brain save-holdings`, hybrid local `data/holdings.json`, remote `holdings.json`, backup import/restore flows, and seed/repair helpers. A missing or debug-cleared localStorage key could hydrate seed or empty holdings, then auto-save it back to cloud with no live-data boundary.

The guard now blocks empty, seed-tagged, and destructive shrink writes unless an explicit server payload sets `confirmOverwrite: true`. Seed fallback arrays are tagged and skipped by client persistence, so a fallback render cannot become a cloud write.

## Historical Incidents

- `89401a52`: cloud sync readiness came too early and stale localStorage could overwrite cloud data.
- `1d431ddb`: test data could overwrite holdings; the fix changed holdings sync semantics and added clear behavior.
- `3c434489` -> `6d467f56` / `114f5311`: fallback changes made owner holdings, targets, and watchlist disappear, then seed fallback was restored to avoid blank UI.
- `067291ba`: a sold warrant had to be removed from `INIT_HOLDINGS` because fallback data could reappear in real holdings views.
- `7e71b30e` and `1f380853`: temporary debug code touched live holdings reads/writes in `api/brain.js`.
- `0bc88a0d`: a partial FinMind response was treated as a full replacement and silently dropped existing data.

## Guardrails

- `/api/brain save-holdings` rejects seed fallback writes, empty writes, all-empty rows, and >50% live-count shrink unless explicitly confirmed.
- `/api/brain` no longer masks failures as `holdings: []`; failures return an error status.
- Server backup uses the existing portfolio holdings storage adapter, not a direct Blob import.
- Snapshot extraction no longer silently turns missing holdings keys into `[]`; snapshot worker falls back to server synthesis and loud-fails if server holdings are unavailable.

## Deferred

- Route-shell Trade should delegate to the canonical AppShell mutation path in a follow-up PR.
- UI-level destructive confirmations for clear/import remain useful, but API and persistence guards are the live-data boundary.
