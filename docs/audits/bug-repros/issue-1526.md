# Issue #1526 — owner holdings repair

## P0 / P1

Base: `89584eded`; real App `http://127.0.0.1:31526`, Chromium 375px and 1280px.
Both imports of one 2454 holding became 20 seed holdings in storage and the holdings panel.
Local receipts/screenshots: `/home/chenkuichen/app/test/.tmp/p1-1526/p0/`.

`git log -S shouldRestoreOwnerFallbackHoldings -- src/lib/portfolioUtils.js` identifies
`50636d03b160eb7bb709b6297e43f9097941bbfd` / PR #61, "Fix stale owner holdings repair".
Its historical fixture is 2330(qty=1,cost=900,price=950) + 2454(qty=1,cost=1000,price=1000).
The PR reports stale demo data; neither the records nor the registry contain provenance proving corruption.
The heuristic interprets any 1–3 owner holdings with no seed-code overlap as that historical incident.
`ensurePortfolioRegistry` calls it both from bootstrap and after confirmed backup import, before hydration.

## INVARIANT

Registry repair must never replace persisted owner holdings with a seed portfolio based on row count or
code overlap. Confirmed imports and existing local holdings retain their positions across reload.
Existing structural failure/seed-tag guards and safe numeric normalization remain active.

## DISCOVERY

Command (base revision above):
`rg -n 'shouldRestoreOwnerFallbackHoldings|repairPersistedHoldingsIfNeeded|ensurePortfolioRegistry|pf-me-holdings-v2' src/lib/portfolioUtils.js src/hooks/useLocalBackupWorkflow.js src/hooks/usePortfolioBootstrap.js src/hooks/useAppRuntimeHelperCatalog.js src/hooks/useAppRuntimeCoreLifecycle.js src/hooks/useAppRuntimeComposer.boot.js`

```text
src/hooks/useAppRuntimeComposer.boot.js:237:  ensurePortfolioRegistry,
src/hooks/useAppRuntimeComposer.boot.js:301:      ensurePortfolioRegistry,
src/hooks/useAppRuntimeCoreLifecycle.js:137:    ensurePortfolioRegistry,
src/hooks/useAppRuntimeCoreLifecycle.js:375:    ensurePortfolioRegistry,
src/lib/portfolioUtils.js:563:function shouldRestoreOwnerFallbackHoldings(portfolio, raw, fallbackRows) {
src/lib/portfolioUtils.js:715:export async function repairPersistedHoldingsIfNeeded() {
src/lib/portfolioUtils.js:737:    const sourceRows = shouldRestoreOwnerFallbackHoldings(portfolio, raw, fallbackRows)
src/lib/portfolioUtils.js:819:export async function ensurePortfolioRegistry() {
src/lib/portfolioUtils.js:846:  await repairPersistedHoldingsIfNeeded()
src/hooks/usePortfolioBootstrap.js:110:  ensurePortfolioRegistry,
src/hooks/usePortfolioBootstrap.js:185:      const registry = await runStep('ensure-registry', () => ensurePortfolioRegistry())
src/hooks/usePortfolioBootstrap.js:639:    ensurePortfolioRegistry,
src/hooks/useAppRuntimeHelperCatalog.js:55:  ensurePortfolioRegistry,
src/hooks/useAppRuntimeHelperCatalog.js:69:  ensurePortfolioRegistry,
src/hooks/useLocalBackupWorkflow.js:33:  ensurePortfolioRegistry,
src/hooks/useLocalBackupWorkflow.js:365:        const registry = await ensurePortfolioRegistry()
```

Graph is a 2026-10-05 index; coverage checked for the three core paths. Current source and git history,
not graph completeness, establish this chain. CSS parse gaps do not supply executable holdings writes.

Cloud/export consumer discovery on the candidate:
`rg -n 'save-holdings|saveVersionedHoldings|collectPortfolioBackupStorageForExport' src/hooks/usePortfolioPersistence.js src/lib/holdingsSync.js src/lib/portfolioUtils.js`

```text
src/lib/portfolioUtils.js:40:import { markHoldingsSyncDirty, saveVersionedHoldings } from './holdingsSync.js'
src/lib/portfolioUtils.js:193:      await saveVersionedHoldings({
src/lib/portfolioUtils.js:320:export async function collectPortfolioBackupStorageForExport() {
src/hooks/usePortfolioPersistence.js:26:  saveVersionedHoldings,
src/hooks/usePortfolioPersistence.js:245:      clearTimeout(cloudSaveTimersRef.current['save-holdings'])
src/hooks/usePortfolioPersistence.js:247:      cloudSaveTimersRef.current['save-holdings'] = setTimeout(async () => {
src/hooks/usePortfolioPersistence.js:256:        const result = await saveVersionedHoldings({
src/hooks/usePortfolioPersistence.js:279:  // Cloud-sync baseline per-portfolio. Suppresses redundant `save-holdings` POSTs
src/lib/holdingsSync.js:448:export async function saveVersionedHoldings({
src/lib/holdingsSync.js:518:        action: 'save-holdings',
src/lib/holdingsSync.js:591:  return saveVersionedHoldings({
```

## SURFACES

| Producer / route                                                 | Consumer / sink                                      | Type                             |
| ---------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------- |
| backup file → validation/review → commitBackupImportStorage      | ensurePortfolioRegistry → repair → pf-me-holdings-v2 | persisted data                   |
| existing localStorage → usePortfolioBootstrap                    | same registry repair → pf-me-holdings-v2             | persisted data                   |
| repaired storage → portfolioReadings → snapshot runtime          | App holdings panel and portfolio totals              | HTML                             |
| repaired storage → bootstrap/persistence → saveVersionedHoldings | `/api/brain save-holdings` request body              | outbound API (local replay only) |
| repaired storage → backup export                                 | downloaded backup holdings                           | JSON export                      |
| helper catalog → composer → runtime lifecycle                    | dependency injection for the two routes above        | non-render                       |

Fix the shared producer; no UI component changes or DESIGN-LOCK changes.

## BOUNDARY_MATRIX

- owner/non-owner; 0,1,2,3,4,20 rows; seed overlap/no overlap; repeat repair/reload.
- historical PR #61 exact two-row fixture: retain both positions, normalize stale arithmetic only.
- historical recovery remains explicit: import an authoritative backup after user confirmation; no inferred seed restore.
- null/malformed object/invalid row/seed-tagged rows: preserve failed bytes and existing typed failure.
- invalid numeric cost (null/boolean/array) and missing price: existing missing-cost/price integrity behavior.
- valid position identity and row count are preserved; tested qty/cost/extensions survive existing normalization.
- `price` can still be replaced by persisted quotes or seed price hints; price provenance is outside this position-replacement fix (local follow-up: `.tmp/p1-1526/followups/price-hints.md`).
- dates do not establish provenance: dated/undated records follow the same preservation rule.

## MUTATION_EVIDENCE

Exact base `89584eded:src/lib/portfolioUtils.js` was restored (SHA256
`69ce4271c296e5db2abc23cd23aad79306b97001a1b7907a415bc29242334698`).
The unchanged real App import witness failed at both 375px and 1280px: expected one 2454 position,
received 20 seed positions; UI lacked 2454 and contained 00637L. The static check gate also failed
7 of 43 tests, including the original historical fixture.
Restoring the fix (SHA256 `4cf7ac8f962cf8d7c321b0052cf7118d02c1289e7d0c0636214d29a2452e22a5`)
made both browser cases and all 43 check-gate tests pass.

Receipts: worktree `.tmp/p1-1526/mutation.json`, `mutation.py`, `mutation-{red,green}.log`,
`mutation-unit-{red,green}.log`; browser storage/text/screenshots under
`/home/chenkuichen/app/test/.tmp/p1-1526/mutation-{red,green}/`.
Independent Claude receipt verification is required before PR delivery.

## Historical boundary

PR #61's automatic demo-to-seed restoration cannot safely distinguish its exact fixture from a legitimate
user portfolio with identical records. Preserving that guessing behavior contradicts the invariant.
The historical fixture stays covered; explicit authoritative backup restore is the recovery path.
This follows the later `2026-05-31-holdings-overwrite-guard` decision: seed fallback must not persist as live holdings.
No UI, cloud sync policy, import confirmation, or production changes are in scope.

## P2 / P3 / P4 / P5

Pi readonly review thread `1fe3e770-793d-4945-80dd-64e0b36ad4c1`: "無 provenance，筆數少且不在 seed 不能證明是 demo".
Adopted: remove guessed seed replacement and retain normalization/structural guards. Claude cross-model
review is recorded separately in the local review receipts, with original text retained.

P3: six Chromium real App cases passed (375px and 1280px): one-position import + reload,
one-position cold boot, exact PR #61 fixture + confirmed 20-position QA backup import + reload.
Storage assertions check independent input identity/qty/cost; UI assertions check the visible list.
Both viewport screenshots were opened and visually inspected. Desktop file selection uses the existing
375px mobile actions, then confirmations and final display run at the target width.
External API calls use synthetic replay; no production data or live market validation is claimed.

P4 anti-pattern scan: (1) seed-to-real persistence removed at the shared producer;
(2) no financial labels changed; (3) no data timestamps changed; (4) real App replaces jsdom-only proof;
(5) historical two-row and single 2454 input, malformed storage, count boundaries, and mutation are covered.

P5 capture: row-count/code-set similarity cannot establish corruption provenance. Keep the exact historical
fixture and add a runnable behavior gate instead of expanding guesses. `npm run check:owner-holdings-repair`
is wired into `verify:local:static`; the manual, non-gate `npm run test:e2e:owner-holdings-repair` reruns the browser witness with a
local App (`PORTFOLIO_BASE_URL=http://127.0.0.1:<port>`). No memory-folder update was requested or performed.

Additional regression receipts: `.tmp/p1-1526/regression.log` (118 tests) and
`bootstrap-regression.log` (46 tests; distinct files). The 43 portfolioUtils tests are included in the 118,
not extra unique tests. Shared dependency freeze: `.tmp/p1-1526/verification-environment.json` and
`shared-deps-npm-ls.json`; existing shared dependency missing/extraneous diagnostics were recorded,
with no installation or dependency changes. Full CI status belongs to the exact PR head, not this document.

## P2 response and scope limit

Adopt Claude's finding that untagged replacement rows can reach `save-holdings`; the browser replay
now records real outbound request bodies with a stateful synthetic versioned server, while remaining on loopback.
Also update four historical test comments that claimed tiny portfolios still get replaced.

Codex rejects the claim that cloud version/fingerprint proves demo origin: it establishes a content/version
conflict, leaving the user's arbitration decision intact. Codex retains the named static check because the
semantic-class closure rule explicitly requires a wired `check:*` entry.

Claude separately observed a missing-key trade-backfill producer; it is not this registry replacement and is
left in `.tmp/p1-1526/followups/missing-key-backfill.md` for independent reproduction. This PR does not claim
all seed-persistence producers are fixed, or prove real cloud/server backup recovery.

Cloud-sink mutation uses the unchanged strengthened witness: exact pre-fix source sends a 20-row
`save-holdings` body beginning with 00637L instead of the confirmed one-row 2454 backup at both widths.
Both storage/UI and outbound payload assertions reject it. After restoring the same fixed source,
the corresponding green receipts are in `mutation-cloud.json`, `mutation-cloud.py`, and
`mutation-cloud-{red,green}.log` / `mutation-cloud-unit-{red,green}.log`.
Final six-case screenshots and request bodies: `/home/chenkuichen/app/test/.tmp/p1-1526/p3-final/`.

Generated `config/raw-number-ratchet-baseline.json` is refreshed through the existing
`update:raw-number-ratchet -- --base 89584eded` command because source fingerprints changed.
This does not authorize new debt, adjust allowances, or retire existing findings.

## Final review F1/F2 evidence delta

F1: preservation claims are limited to valid positions, with existing normalization retained; seed price
hints can still override imported prices. This is an existing separate producer, documented above and
in the local price-hints follow-up; no price provenance fix is claimed.

F2: the same pinned browser spec additionally ran all four cold-boot / historical cases against exact
base source in isolated worktree `/home/chenkuichen/app/test.worktrees/p1-1526-mutation`, loopback port31528,
with its own Vite cache. All four failed on real expected 1/2 versus received 20 storage rows. Restoring
fixed source made the same four cases pass. Primary worktree source was not mutated during static checks.
Receipts: local `.tmp/p1-1526/startup-mutation.json`, `mutation-startup.py`,
`startup-mutation-{red,green}.log`; browser JSON/screenshots under
`/home/chenkuichen/app/test/.tmp/p1-1526/startup-mutation-{red,green}/`.

Frozen and unchanged across both executions:

- browser spec SHA256 `239e13584c220f9f5f2f2519173aaeca39a41e5cb8f4857a9a3d1f270866e29a`
- unit test SHA256 `23f1682e47d78c28dfa38b8d8346d8bbe820c8dffeea8f8fa5826a959b0e5f06`
- fixed source SHA256 `4cf7ac8f962cf8d7c321b0052cf7118d02c1289e7d0c0636214d29a2452e22a5`
- exact pre-fix source SHA256 `69ce4271c296e5db2abc23cd23aad79306b97001a1b7907a415bc29242334698`

Replay limits: the synthetic cloud records outbound bodies but does not implement the production
empty/shrink rejection guards. Reload asserts storage/UI persistence; it does not require a fresh
outbound write when metadata is already clean. Neither server recovery nor future network effects are certified.

## PR #1536 CI follow-up — 2026-10-25(Sun)

The latest failed CI run is `40085271686`, job `120850634473`, exact head
`7198436dc80f27209cf6864c17e419309aa7b62e`.
The original log says `2026-10-24(Sat) 11:15:45 UTC`:
`##[error]Process completed with exit code 1.` The final guard then reports
`hpi-e2e 該跑（if 成立），outcome 卻是 failure`.
`.github/workflows/ci.yml:670` runs the HPI browser suite, redirecting stdout to
`.tmp/hpi-consumers-e2e.json`. The run has zero uploaded artifacts, so its precise
assertion is unavailable; the following assertion is a **local reproduction**, not
an invented quote from CI.

On the unchanged HPI spec, `tests/e2e/hpiConsumersEndToEnd.spec.mjs:280` (old spec)
expects `/跑得更快|直接超車/` but receives
`重點還沒有把握，先別把這段當成結論。` All four Dashboard cases fail (8 pass,
4 fail, zero skips); Overview and Daily pass. The spec's `installApp` seeds a single
2330 position without fundamentals. `resolveDashboardAccuracyGate`
(`src/lib/accuracyGateUi.js:523`) blocks when every holding lacks fresh fundamentals;
`DashboardPanel.jsx:785` selects that conservative headline.

The old repair replaced the one-position fixture with 20 seed positions. Preserving
2330 exposes the fixture's missing prerequisite. This is an interaction of this PR
with an existing test assumption, not a reason to restore the destructive heuristic.
The only intervening main commits are `230e41f85` (#1519 append-policy) and
`3645a6792` (#1521 checkjs); the controls below, rather than their titles, separate
this failure from their effects.

Same shared dependencies, Chromium, fixed clock, storage and unchanged admitted
Dashboard test; only the repair producer is swapped within each runtime tree:

| Runtime tree                                   | Old repair | #1526 repair                             |
| ---------------------------------------------- | ---------- | ---------------------------------------- |
| Original PR tree `7198436` (base `89584eded`)  | 1 PASS     | 1 FAIL, same headline assertion          |
| Current main tree `3645a6792` + PR net changes | 1 PASS     | 1 FAIL (part of the 8 PASS / 4 FAIL run) |

The original PR changes no other production module; its repair source bytes equal
the reconstructed candidate (`SHA256 4cf7ac8f962cf8d7c321b0052cf7118d02c1289e7d0c0636214d29a2452e22a5`).
Fresh fundamentals for the actual 2330 fixture make the admitted Dashboard test pass
without changing its original assertions. Each of the twelve HPI scenarios now also
observes persisted holdings after rendering and requires exactly `['2330']`.
The additional fundamentals are synthetic test prerequisites, not market data or
an override of the production gate. No UI, DESIGN-LOCK or production gate changes.

Evidence: `/home/chenkuichen/app/test/.tmp/prefix-1536/raw/` (original CI log and
zero-artifact inventory), and the `prefix-1536` / `prefix-1536-control` worktrees'
`.tmp/prefix-1536/hpi-*.json` (local controls). `browser-final.json`, static and
prepush logs, exact head review and check inventories are delivered with the handoff;
this appendix alone does not claim remote CI completion.

The replacement branch starts at main; `package.json` is rebuilt from main bytes,
then adds only the original two commands and the owner-repair static gate. Validate
all object scopes for duplicate JSON keys, not just the top-level object.
