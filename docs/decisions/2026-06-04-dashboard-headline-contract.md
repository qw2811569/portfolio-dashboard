# Decision · Dashboard headline contract surface · W5 migration gate

**Date**: 2026-06-04
**Status**: ratified (Codex R2 verified · Lane Z complete)
**Affects**: W5 timing · headline migration · dashboard hero render
**Lane**: Phase 3 Z (per workflow doc §9 line 332)

---

## 1. Why this decision

W5 Phase needs to migrate the dashboard hero headline from hardcoded strings (per current `DashboardPanel.jsx:v3HeadlinePositive`/`v3HeadlineNegative`) to the dynamic engine spec'd at `docs/specs/2026-05-12-dashboard-headline-engine.md`.

Before W5 can start (per `docs/decisions/2026-06-04-workflow-discipline.md:347-365` W5 gate), the contract surface that the new headline engine consumes must be **frozen for 14 calendar days** AND export replay must pass 4/4 scenarios. This doc defines what counts as "contract" so the 14-day clock can start.

---

## 2. Contract surface · what is frozen

The contract surface is the API of `src/lib/dailyReportSurfaceSelection.js` when called with `intent: 'dashboard-headline'`:

### 2.1 Exported names (must not change without resetting clock)

- `DAILY_SURFACE_INTENT` (`src/lib/dailyReportSurfaceSelection.js:29-35`) — Object.freeze enum
  - 5 intents: `today`, `archive-preview`, `export-pdf`, `dashboard-headline`, `prompt-template`
  - Adding new intent = additive (NOT clock reset)
  - Removing / renaming any intent = breaking (clock reset)
- `selectDailyReportForSurface(intent, ctx)` (`src/lib/dailyReportSurfaceSelection.js:434`) — main entry
  - Renaming = breaking
  - Signature change (new required param) = breaking
- Internal helpers `selectDashboardHeadline`, `tierOf`, `buildRenderContext` — NOT part of contract (internal refactor OK)

### 2.2 Input shape (ctx) for `dashboard-headline` intent

Required:

```ts
{
  dailyReport: DailyReport | null,              // primary report candidate
  history: DailyReport[],                        // fallback history list
  excludeDiagnostic?: boolean                    // defaults to true
}
```

`ctx` fields consumed by `buildRenderContext` (also frozen because they flow into `renderContext`):

- `todayDateKey: string` — used as default for dateKey/holdingsDateKey/morningNoteDateKey
- `dateKey: string` — requested date
- `portfolioId: string`
- `portfolioName: string`
- `holdings: object | null`
- `holdingsDateKey: string`
- `holdingsSnapshotTier: 'current' | 'historical' | 'none'`
- `morningNote: object | null`
- `morningNoteDateKey: string`
- `morningNoteSnapshotTier: 'current' | 'historical' | 'none'`
- `totalVal: number | null`
- `viewMode: string` (defaults to `'default'`)
- `analysisHistory: Array | null`
- `marketBenchmarkStatus: string | null`
- `x1Benchmark: any | null`

Adding new optional ctx field = additive (NOT clock reset).
Removing / renaming any field = breaking (clock reset).
Changing required vs optional = breaking.

### 2.3 Return shape (top-level 8 keys)

```ts
{
  report: DailyReport | null,
  renderContext: RenderContext,                  // see §2.3.1
  sourceTier: SourceTier,                        // see §2.3.2
  diagnostics: Array<{ code: string, message: string }>,
  isPrintable: boolean,
  isExportable: false,                           // always false for headline intent
  exportBlockReason: null,                        // always null for headline intent
  disclaimers: string[]
}
```

Tests lock these 8 top-level keys at `tests/lib/dailyReportSurfaceSelection.test.js:77-93` — any rename/removal breaks the snapshot test (intentional canary).

#### 2.3.1 RenderContext frozen fields (per `buildRenderContext` at `src/lib/dailyReportSurfaceSelection.js:122-158`)

```ts
{
  report: DailyReport | null,
  reportDateKey: string,
  requestedDateKey: string,
  todayDateKey: string,
  sourceTier: SourceTier,
  portfolioId: string,
  portfolioName: string,
  holdings: object | null,
  holdingsDateKey: string,
  holdingsSnapshotTier: 'current' | 'historical' | 'none',
  morningNote: object | null,
  morningNoteDateKey: string,
  morningNoteSnapshotTier: 'current' | 'historical' | 'none',
  totalVal: number | null,
  viewMode: string,
  analysisHistory: Array | null,
  marketBenchmarkStatus: string | null,
  x1Benchmark: any | null,
  disclaimers: string[]
}
```

Tests partially lock these at `tests/lib/dailyReportSurfaceSelection.test.js:95-114`. R0 of W5 PR must extend that snapshot to all 19 fields above before headline migration.

#### 2.3.2 SourceTier enum

`'full' | 'summary' | 'data-only' | 'in-flight' | 'none'`

Note: `'diagnostic'` exists in `SOURCE_TIER` Object.freeze at `src/lib/dailyReportSurfaceSelection.js:45-52` but `tierOf()` at lines 105-112 NEVER returns it. **Treated as reserved/unreachable** in the live contract · not part of headline intent observable behavior. If a future change makes `tierOf` return `'diagnostic'`, that IS a contract change (clock reset).

Adding new field to return = additive (NOT clock reset).
Removing / renaming any existing field = breaking (clock reset).
Changing field type = breaking.

### 2.4 Diagnostic codes (machine-readable contract)

For `dashboard-headline` intent specifically:

- `dashboard-headline-no-summary` — emitted at `src/lib/dailyReportSurfaceSelection.js:358-365` when no summary-tier+ report available

`selectLatestDailyReport()` at `src/lib/dailyReportContract.js:358-385` returns `null` rather than diagnostic codes · no other headline-branch diagnostics exist today.

The entry point also emits `unknown-intent` at `src/lib/dailyReportSurfaceSelection.js:435-439` — this is **API-level diagnostic, NOT headline-specific**. `unknown-intent` is outside the W5 headline contract freeze and can change without resetting the headline clock.

Adding new headline-specific diagnostic codes = additive.
Renaming / removing existing headline codes = breaking (consumers may pattern-match).

---

## 3. What does NOT count as contract change

Internal refactors that DO NOT reset the 14-day clock:

- `selectDashboardHeadline` private function body changes
- `tierOf` private helper internal logic
- `buildRenderContext` internal logic (as long as return fields don't change)
- Comment / JSDoc / type narrowing changes
- Test-only changes
- Doc-only changes
- Adding new optional ctx fields (additive)
- Adding new diagnostic codes (additive)
- Performance optimizations preserving observable behavior

---

## 4. W5 headline migration gate · concrete requirements

Per workflow doc §11 W5 startup gate · headline migration can begin when:

### 4.1 Primary gate (evidence-driven)

- ✅ Export replay 4/4 scenarios pass:
  - today
  - same-day archive
  - cross-date archive block
  - no-report
- ✅ Command: `npx vitest run tests/integration/dailyReportSurfaceSelector*`
- ✅ Output: `.tmp/w5-gate/export-replay.log`
- ✅ Headline fixture proving no UNUSABLE report leaks into hero (fixture path TBD in W5 R0 brief)

### 4.2 Secondary gate (calendar cooldown · 14 days)

- ✅ Contract surface §2.1-2.4 unchanged for 14 calendar days
- ⏱️ Clock starts on the LAST contract change date in git history of `src/lib/dailyReportSurfaceSelection.js` § 29-35, 434+, and `dashboard-headline` branch
- ⏱️ Today's clock-start date: see §5 below

Both gates must pass before W5 can ship dashboard hero migration PR.

---

## 5. Clock-start verification (hunk-sensitive · per Codex R1 challenge)

Manual `git log -p | head` is too coarse — recent commits to the selector file may have touched only non-headline branches (today/archive/export) and should NOT reset the headline clock.

Run these commands before each W5 PR R0 (hunk-sensitive · only resets when actual headline contract surface changes):

```bash
# Find commits that touched headline-specific identifiers
git log --date=iso-strict -G \
  "DASHBOARD_HEADLINE|dashboard-headline|renderContext|sourceTier|dashboard-headline-no-summary|selectDailyReportForSurface" \
  --format="%h %cI %s" -- src/lib/dailyReportSurfaceSelection.js

# Trace the dashboard-headline branch lines (selectDashboardHeadline + diagnostic)
git log --date=iso-strict -L 344,370:src/lib/dailyReportSurfaceSelection.js --format="%h %cI %s"

# Trace contract export lines
git log --date=iso-strict -L 29,35:src/lib/dailyReportSurfaceSelection.js --format="%h %cI %s"
git log --date=iso-strict -L 434,455:src/lib/dailyReportSurfaceSelection.js --format="%h %cI %s"

# Blame headline branch for last touch date
git blame -L 344,370 --date=iso-strict src/lib/dailyReportSurfaceSelection.js
```

**Clock-start date** = latest committer date from these queries that touched §2.1 exports / §2.2 ctx fields / §2.3 return shape / §2.3.1 renderContext / §2.4 headline diagnostics.

**Rebase/squash edge case**: Use the commit date on the **integration branch** that W5 will branch from (typically `main`), NOT author date from a rewritten topic branch. If a squash rewrites contract hunks, the squash commit date IS the clock start unless an explicit exception is recorded with old-hunk evidence in the W5 R0 brief.

If today - clock-start >= 14d: W5 gate (secondary) passed.
If no: PR R0 must wait until 14d elapses OR justify exception per §7 risk acceptance.

---

## 6. Migration intent (for W5 R0 brief reference)

Hero migration replaces the legacy hardcoded v3 action strings (already neutered in `DashboardPanel.jsx:523-590` because `該收手`/`該處理` fabricated action language) with the engine that:

1. Reads `selectDailyReportForSurface('dashboard-headline', ctx)` (returns 8-key shape per §2.3)
2. Reads engine output `DashboardHeadlineResult` from `src/lib/dashboardHeadlineEngine.js:608-621`: `{headline, highlight, subcopy, regimes, validationStatus, returns, evidenceRefs}`
3. Source field precedence for engine claim extraction mirrors current `resolveRecentClaim()` at `src/lib/dashboardHeadlineEngine.js:349-357`: `conclusionHeadline → headline → summary → aiInsight → insight → nested summary fields`. **Exact precedence locked at W5 R0**, not in this decision doc.
4. Fallback when `sourceTier === 'none'` OR `diagnostics` contains `dashboard-headline-no-summary` OR `headlineGate` blocks (per spec `docs/specs/2026-05-12-dashboard-headline-engine.md:280-287`):
   - Render **neutral conservative copy / insufficient-data state** — NOT the legacy v3 action strings (those are stale and fabricate behavior)
   - Soft tone per memory `project_soft_language_style` · no command verbs · no fabricated stock-specific actions
5. Engine lives at `src/lib/dashboardHeadlineEngine.js` (already exists) · headline spec at `docs/specs/2026-05-12-dashboard-headline-engine.md` · W5 wires consumer to engine output.

The exact field name for claim extraction (`aiHeadline` vs `headline` vs other) is **NOT locked in this decision doc** — W5 R0 brief specifies the precedence list as part of the migration plan.

---

## 7. Enforcement · machine check (per Codex R1 challenge)

§5's 14-day clock is honor-system without a CI guard. To prevent accidental contract drift in non-W5 PRs:

### 7.1 Contract snapshot test (REQUIRED before W5 starts)

Add (or extend existing) snapshot test at `tests/lib/dailyReportSurfaceSelection.test.js` covering `dashboard-headline` intent with cases:

- Full tier report
- Summary tier report
- Data-only (rejected · expect `null` + `dashboard-headline-no-summary` diagnostic)
- No report (expect `null` + diagnostic)
- Diagnostic-excluded
- `renderContext` 19-field keys (per §2.3.1)

Snapshot covers exact return shape including `renderContext` field set. Any rename/removal breaks the test → forces PR author to make explicit clock-reset decision.

### 7.2 CI/script export gate (RECOMMENDED before W5 starts)

Add script (`scripts/check-dashboard-headline-contract.mjs` · TBD by Codex) that records:

- Frozen exports from §2.1: `DAILY_SURFACE_INTENT` (enum values) + `selectDailyReportForSurface`
- `dashboard-headline` intent ctx fields (§2.2)
- Top-level return keys (§2.3 · 8 keys)
- `renderContext` keys (§2.3.1 · 19 fields)
- `sourceTier` enum values (§2.3.2 · 5 reachable + 1 reserved)
- Headline diagnostic codes (§2.4)

Fail CI on removal/rename/type drift · allow additive changes only when PR description includes `[contract-additive]` tag with explicit reviewer approval.

### 7.3 PR template addition (RECOMMENDED)

When a PR touches `src/lib/dailyReportSurfaceSelection.js`, the PR template should include:

```
Contract touched? [ ] yes [ ] no
If yes: [ ] additive only · clock continues  [ ] breaking change · clock resets to merge date
Justification:
```

Without this, §5 clock-tracking remains honor system.

## 8. Risk acceptance

| Risk                                                 | Mitigation                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Contract definition too tight (over-locks internals) | §3 lists what's NOT contract · internal refactor OK                                 |
| Contract too loose (consumer breaks silently)        | §2.1-2.4 enumerates exact surface · §7.1 snapshot test enforces                     |
| 14-day clock interpretation ambiguity                | §5 provides hunk-sensitive `git log -G/-L` + blame commands                         |
| Accidental contract drift in non-W5 PR               | §7.2 CI script + §7.3 PR template                                                   |
| Fixture path TBD                                     | W5 R0 brief must specify before PR opens (gate enforcement)                         |
| `aiHeadline` field name premature lock               | §6 leaves field precedence to W5 R0 (mirror `resolveRecentClaim`)                   |
| Stale v3 fallback resurfaced                         | §6 fallback = neutral conservative copy / insufficient-data · NOT v3 action strings |

---

## 9. References

- `docs/specs/2026-05-12-dashboard-headline-engine.md` — headline engine spec
- `docs/decisions/2026-06-03-daily-surface-selector.md` — selector contract source
- `docs/decisions/2026-06-04-workflow-discipline.md` §11 — W5 gate
- `src/lib/dailyReportSurfaceSelection.js:29-35,434+` — contract code
- `src/lib/dashboardHeadlineEngine.js` — migration target

---

## 10. Next steps

1. ✅ Codex R1 challenge round per workflow §6 (done · `.tmp/phase3-lane-z-headline-contract/codex-challenge-report.md`) · 6 gaps identified → R1 fix applied in this doc
2. ✅ Codex R2 verify (done · `.tmp/phase3-lane-z-headline-contract/codex-r2-verify-report.md`) · ratified + added to `docs/decisions/index.md`
3. Codex follow-up PR to implement §7.1 snapshot test extension + §7.2 CI script before W5 starts
4. W5 R0 brief references this doc for gate verification
5. Phase 3 Z complete · proceeds to W5 timing decision
