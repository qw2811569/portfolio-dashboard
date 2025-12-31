# Lesson · 2026-05-03 · Typecheck baseline (Phase B.3 fail-harvest)

## Trigger

Phase B.2 expand `tsconfig.checkjs.full.json:include` from 1 file to all `src/**/*.{js,jsx}`. Phase B.3 fail-harvest run.

## Finding

`npm run typecheck:full` reports **1404 type errors** with lenient (strict: false) settings. Charter Phase B Tier 1-3 strategy is correct in deferring strict mode and adding `@ts-check` incrementally.

## Cycle pattern

1st time we expanded typecheck scope. Baseline established for tracking @ts-check coverage progress.

## Distribution of errors (top categories)

(See `docs/learnings/2026-05-03-typecheck-baseline.md.tmp` for first 50 lines of error output.)

Most common patterns observed:

- Implicit any on JSDoc-less function parameters
- Untyped React component props
- Untyped event handlers
- Untyped useState initial values
- Missing return types on factory functions

## Prevention added

- New `tsconfig.checkjs.full.json` for fail-harvest baseline
- Existing `tsconfig.checkjs.json` (CI gate · 1 file scope) untouched
- New `npm run typecheck:full` script with `|| true` so it never blocks CI
- Phase B.4-B.7 will add `@ts-check` + JSDoc per Tier 1 → 2 → 3 priority
- Errors WILL drop as `@ts-check` coverage increases (each annotated file shifts from "implicit any" pile to "verified" pile)

## Estimated next-occurrence

Baseline 1404 errors. Targets:

- After Phase B.4 (src/pages/ · 10 files): expect ~1380-1390
- After Phase B.5 (src/components/common/ · ~10 files): expect ~1320-1360
- After Phase B.6 (panel wrappers · 5 files but huge): expect ~1100-1200
- After Phase B.7 (src/hooks/ · ~30 files): expect ~700-900
- Phase B end target: ≤ 500 errors (≥ 50% reduction · ≥ 50% file annotation coverage)

## How to re-run baseline

```bash
npm run typecheck:full | tee /tmp/typecheck-baseline.log
grep -cE "error TS[0-9]+" /tmp/typecheck-baseline.log
```

Track over time via `scripts/health-baseline.mjs` (TBD: add typecheck:full error count as 9th metric in script).

## Progress log

| Date       | Error count | Phase / change                                                                                                                                                                                                                                        |
| ---------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-05-03 | 1404        | B.3 baseline · `tsconfig.checkjs.full.json` first run                                                                                                                                                                                                 |
| 2026-05-03 | 1492        | After B.4 (pages @ts-check) + B.5 (common @ts-check) — net ↑88                                                                                                                                                                                        |
| 2026-05-03 | post-B.8a   | theme.js + brainStore.js JSDoc · 6 implicit-any cleared · 1 type guard added                                                                                                                                                                          |
| 2026-05-04 | 646         | After Phase 0.2-0.6 god-file decomp (sub-files @ts-check) + B.6 panel wrapper @ts-check + B.8 jsx config integrated + `src/vite-env.d.ts` for `*.css` / `vite/client` types · ↓758 from B.3 baseline (-54%)                                           |
| 2026-05-05 | 351         | After B.8 close-out (5 batches: e7ce121 / 60f4237 / ab488d0 / a51b790 / dd441ba). Strategy: `@param {Record<string, any>}` JSDoc on options-bag signatures across hooks + lib utilities. ↓1053 from B.3 baseline (**-75%**, beat <500 target by 30%). |

**Why error count went UP after B.4+B.5**: adding `@ts-check` to a file ENABLES checking, which surfaces previously-hidden errors in that file. Net change reflects (added strict checks) − (resolved with JSDoc). This is expected per Charter Phase B Tier 1-3 — fail-harvest reveals total surface, then iterative fixes shrink it.

**Why error count went DOWN after Phase 0 + B.6 + B.8**: god-file decomp split mega-files into smaller sub-files where JSDoc props can be added incrementally. jsx config integration in `tsconfig.checkjs.full.json` resolved cascade errors from missing module/jsx flags. `src/vite-env.d.ts` declares `*.css` side-effect imports + `import.meta.env`.

**Phase B.8 strategy**: target upstream "implicit any" propagators first (theme.js · stores · seedData) to unblock downstream `tsconfig.checkjs.json:include` expansion. After upstream is JSDoc'd, add pages/ + common/ to gate scope without cascade failures.
