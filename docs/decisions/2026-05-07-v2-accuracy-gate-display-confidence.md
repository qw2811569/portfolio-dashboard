# Decision · AccuracyGate display-confidence vs raw model confidence

**Date**: 2026-05-07
**Status**: superseded 2026-12-23. The chip and its module are removed: 78 / 86 / 92 were
constants that no measurement produced, so the page showed a confidence it did not have. The quote
coverage line (`17/20 檔有報價`) now states the data quality. See DASHBOARD LOCK 契約 11.
**Affected**: PR #16 · `src/lib/accuracyGateDisplayConfidence.js` ·
`src/components/overview/DashboardPanel.jsx`

---

## Background

The dashboard headline confidence chip
(`docs/specs/2026-04-28-dashboard-redesign-spec.md` :260-261, AA + DD
pattern) shows a percentage like "信心 92%" next to AI insights. Codex
Round 2 + Round 3 of PR #16 mutual QA flagged that an earlier inline
mapping (78 / 86 / 92) was magic-numbered and not connected to a
documented data contract.

Iter 2 abstracted the mapping into a lib const + helper. Codex Round 3
followed up: even with the abstraction, the symbol name
`accuracyGateConfidence` reads like "raw model confidence", which is
**not** what it represents.

## Decision

Rename the module + symbols to `accuracyGateDisplay*` and document
clearly:

- File: `src/lib/accuracyGateDisplayConfidence.js`
- Const: `ACCURACY_GATE_DISPLAY_CONFIDENCE` (Object.freeze map)
- Function: `deriveAccuracyGateDisplayConfidence(signals)`

The "Display" disambiguator makes it obvious this is a **UI tier**
emitted **after** the AccuracyGate has already passed
(showHeadlineGate=false). It is NOT the model's raw confidence; it is a
deterministic mapping from data-quality flags into a user-facing label.

## Contract

```
input  signals: { todayPnlUsable: boolean, todayPnlStale: boolean }
output number  ∈ { 78, 86, 92 } (Object.freeze map · range 70-92)
```

| signals                    | tier          | rationale                                         |
| -------------------------- | ------------- | ------------------------------------------------- |
| usable + fresh             | CLEAN = 92    | best-case data shape                              |
| usable + stale             | STALE = 86    | show but warn (fresh-enough to chart, but caveat) |
| not usable (fallback path) | FALLBACK = 78 | cumulative shown in lieu of today                 |

Floor 78 is intentional: anything weaker fails the gate
(`src/lib/accuracyGate.js:8-14` `< 0.7` threshold), `showHeadlineGate=true`,
and the chip never appears — `AccuracyGateBlock` renders the failure
narrative instead.

Cap 92 is intentional: never claim 100% certainty on a derived AI
output. The 8% headroom communicates "trust this but don't worship it".

## What this is NOT

- **NOT** the LLM's logprob / token confidence
- **NOT** the model's calibrated probability that the headline is true
- **NOT** a backtest hit-rate

If a future feature needs raw model confidence (e.g., to surface in a
power-user diagnostic), that's a separate field on the gate output
contract, not this module.

## Codex Round 3 follow-up note

Codex Round 3 (2026-05-07 03:18) requested clearer naming + decision
record. Both shipped in the iter 3 commits referencing this doc.

## History hint (Codex Round 4 #1+#6)

The module was renamed from `accuracyGateConfidence.{js,test.js}` to
`accuracyGateDisplayConfidence.{js,test.js}` in commit `580142a`. Because
the rename was bundled with a JSDoc rewrite, default `git log --follow`
similarity may not detect the rename. To trace history pre-rename:

```bash
git log --find-renames=10% -- src/lib/accuracyGateDisplayConfidence.js
# or look up the prior path directly:
git log -- src/lib/accuracyGateConfidence.js
```

Original module landed in commit `379a6a8`.
