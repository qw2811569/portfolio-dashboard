# PR #409 mutual QA log

PR: https://github.com/qw2811569/portfolio-dashboard/pull/409
Scope: v2 HOLDINGS-PAGE-SPEC §7.99 Animation 8 (手機版觸控反饋) — add the two missing
press-feedback rules so mobile taps feel responsive instead of instant.

## Targets

| Rule                                                   | File:line           | Before                        | After                                                                                                                  |
| ------------------------------------------------------ | ------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `.mobile-bottomnav .mtab`                              | src/index.css:3748  | `will-change: transform` only | + `transition: color 200ms ease, transform 140ms ease`                                                                 |
| `.holding-row:active` (touch-only)                     | src/index.css ~3766 | did not exist                 | new `@media (hover: none) and (pointer: coarse)` block with `transform: scale(0.99); transition: transform 100ms ease` |
| `[data-testid='mobile-bottom-tab-bar'] .ui-btn:active` | src/index.css:3760  | `transform: scale(0.92)`      | unchanged                                                                                                              |

## Discussion + review log

### R0 Discussion · Qwen AGREE but counter-propose with risk theatre

Qwen R0 agreed the two gaps exist + agreed deprioritization-vs-§2/§1 was wrong (mobile touch feedback is perceived responsiveness, not cosmetic). But then counter-proposed:

- replace CSS `:active` with JS-driven `pressed` state + `onTouchStart/End` handlers
- use `cubic-bezier(0.36, 0.07, 0.19, 0.97)` instead of plain `ease`
- claimed transform stacking collision between row scale and chev rotation
- cited `src/components/HoldingRow.jsx` (does not exist; rows render via HoldingsTable.jsx)

### R1 Fact-check · Claude refuted 4, partial-accepted 1

1. Transform stacking — REFUTED. Row scale targets parent `.holding-row`; chev rotate targets child `.holdings-canonical-row-chevron`. Different elements, nested coordinate systems, browser compositor composes cleanly. Qwen's "Android jitter" claim had no chromium spec citation, no reproducer.
2. `src/components/HoldingRow.jsx` — REFUTED. `ls` returns no such file. Qwen's 4th invented path across this session (PR #408 had 3 invented file:line claims).
3. `cubic-bezier(0.36, 0.07, 0.19, 0.97)` "tap elasticity" — REJECTED. Spec text `transition: color 200ms, transform 140ms` and `transition: 100ms` does NOT specify easing → default `ease`. Custom bezier is opinion, not spec; CLAUDE.md "Don't add features beyond what task requires" applies.
4. JS `pressed` class — REJECTED. Spec literally says `:active { transform: scale(0.99); transition: 100ms; }` — CSS pseudo-class, not React state. Adding state + handlers + SSR-safe wiring is significantly larger surface for a theoretical race already refuted.
5. `@media (hover: none) and (pointer: coarse)` scoping — PARTIAL ACCEPTED. The spec section header is literally "手機版觸控反饋"; scoping `:active` to touch devices prevents desktop mouse-down flash. Reasonable adoption even though codebase has no prior `(hover: none) and (pointer: coarse)` query.

Qwen R1: 5/5 YES + AGREE.

### R2 Final review · Qwen LGTM 10/10/10

After implementation per R1 consensus, Qwen R2 verified:

1. `.mobile-bottomnav .mtab` transitions both color 200ms + transform 140ms — spec compliant
2. `.holding-row:active` inside touch-only media block with scale(0.99) / 100ms — spec compliant
3. `[data-testid='mobile-bottom-tab-bar'] .ui-btn:active` scale(0.92) preserved — no regression
4. iPad Pro + Apple Pencil correctly excluded from touch-only block (hover: hover / pointer: fine) — out-of-scope outlier matches spec intent ("手機版")
5. No transform conflict with chev rotation or expanded-state styles — verified element targets are distinct

| 維度                            | 分數  | 理由                                                                                                                   |
| ------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- |
| Spec compliance vs §7.99 Anim 8 | 10/10 | bottom tab + row tap + device scoping all match spec                                                                   |
| Regression risk                 | 10/10 | existing scale(0.92) rule preserved; no conflict with chev rotate (child element) or expand state (no shared property) |
| Lock test 完整性                | 10/10 | 3 tests, regex extracts, false-pass risk negligible                                                                    |

Full state: **LGTM 10/10/10 · MERGE OK**, 2-round convergence (R0 discussion → R1 impl + fact-check → R2 final).

## Lock test

`tests/lib/animationTouchFeedback.test.js` — 3 tests:

1. `.mobile-bottomnav .mtab` rule body contains `transition:` with `color 200ms` and `transform 140ms`
2. `@media (hover: none) and (pointer: coarse)` block contains `.holding-row:active` with `transform: scale(0.99)` and `transition: transform 100ms`
3. `[data-testid='mobile-bottom-tab-bar'] .ui-btn:active` still contains `transform: scale(0.92)` (preserve guard)

## Final state · 2026-06-09

**Score**: 10/10/10 LGTM · MERGE OK
**Rounds**: R0 discussion AGREE + counter-propose → R1 fact-check + impl → R2 final LGTM
**Invented Qwen claims refuted with file:line**: 4 (transform jitter, HoldingRow.jsx path, JS pressed need, cubic-bezier requirement)
