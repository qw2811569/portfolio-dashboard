# 2026-06-11 · BG drift-audit follow-up plan (5-page exhaustive sweep)

**Status**: ACCEPTED · 2026-06-11
**Source**: Workflow run `wf_9535e63d` (background, ~50 min, 85 agents) — exhaustive design-vs-shipped audit across all 5 pages with adversarial verify + per-page synthesis.

---

## Why we ran it

Per `2026-06-11-design-fidelity-gate.md` we shipped Phase 1-5:

- **Phase 5** governance gate (`CLAUDE.md` §情境觸發·改 UI component 前 + `docs/decisions/2026-06-11-design-fidelity-gate.md` + PR template)
- **Phase 1** Daily KPI fix (`#435`)
- **Phase 3** News tone chip fix (`#437`)
- **Phase 4'** Chips v2.1 redesign (`#438`, including the new Claude Design bundle)

But Phase 2 (Holdings) audit was uncertain in the quick sweep, and the user said 「一定其他頁也有類似的問題，全面改善」. The BG workflow ran ALL 5 pages in parallel with adversarial verify so the next sprint of fixes can be planned, not whack-a-mole.

---

## Results

| Page      | Audit drifts | Adversarial-survived | False positives | Estimated PRs                  |
| --------- | ------------ | -------------------- | --------------- | ------------------------------ |
| Holdings  | 9            | **1**                | 8               | 1 + LOCK                       |
| Chips     | 9            | **2**                | 0               | 2 (1 already fixed in PR #438) |
| Daily     | 9            | **4**                | 5               | 2                              |
| News      | 10           | **2**                | 8               | 1                              |
| Dashboard | 9            | **1**                | 8               | 1 + LOCK                       |
| **Total** | 46           | **10**               | 29              | 7 follow-up PRs                |

Adversarial filter removed many candidate findings under newer specs, route-shell policy decisions, or "the design tolerates this" tradeoffs. The 10 survivors are the real product gaps.

---

## Follow-up PR queue (priority order)

### PR-A · Holdings signal pill solid fill **(HIGH)**

- **Drift**: `src/components/holdings/HoldingsTable.jsx:912-928` renders the signal pill with a faded alpha wash + tone-colored text. Canonical `holdings.jsx:565-578` + HOLDINGS-PAGE-SPEC §4.1.3 want a SOLID `var(--cta)` / `var(--negative)` bg + `var(--bone-soft)` text.
- **Impact**: The pill no longer reads as an editorial stamp — it blends into the row.
- **Fix sketch**: Solid bg + bone-soft text + drop border + padding 2px 8px.
- **Size**: small.
- **Also write**: `HOLDINGS-PAGE-DESIGN-LOCK.md` (LOCK is missing; resolutions surfaced during the audit need capture).

### PR-B · Daily lead font + `<em>` emphasis + ink-soft color **(2 MEDIUM + 1 LOW)**

Three related Daily drifts in `StockBreakdownSection.jsx`:

- **MED**: lead `<p className="serif">` is overridden to `Noto Sans TC 900 bold sans-serif !important` by `src/index.css:185`; should be REAL `'Noto Serif TC', serif`. Spec §「契約 5」.
- **MED**: lead text rendered as plain string — no `<em>` emphasis on numbers/actions per canonical `panes.jsx:842/856/870`. Voice flattened.
- **LOW**: lead `<p>` missing `color: var(--ink-soft)`, `line-height: 1.75`, `max-width: 520px` — reads same as h4.
- **Fix sketch**: New `.stock-breakdown-ai-body` CSS rule (real serif + ink-soft + max-width); structured `leadSegments` array on the row schema for `<em>` (XSS-safe).
- **Size**: medium.

### PR-C · News ticker-chip wires per-code price-change pct **(HIGH + MED)**

- **HIGH drift**: News card ticker chips show only stock code, not the `+3.20%` / `-2.71%` percentage per design (slide-17 reference).
- **MED drift**: Tone derivation reads `event.impact`-severity; should read price direction (up→cta orange / down→negative grey).
- **Fix sketch**: Thread `priceChangePct` per related-code through `CanonicalNewsSurface.jsx`; chip color follows sign of pct, not impact severity.
- **Size**: small.

### PR-D · Daily filter empty-state copy + 「本筆刻」 typo **(1 MEDIUM)**

- **MED**: Empty filter state copy says 「本筆刻」 (typo) instead of canonical 「本時刻」.
- **Fix sketch**: typo fix + match canonical empty-filter copy verbatim.
- **Size**: small. Bundle with PR-B as Daily editorial polish if convenient.

### PR-E · Dashboard RecapItem negative top-border tone **(1 LOW)**

- **LOW drift**: `DashboardPanel.jsx` RecapItem's red-flag top border uses generic `var(--negative)` instead of `var(--cta-soft)` per ref impl.
- **Fix sketch**: swap the token.
- **Size**: small. Also write `DASHBOARD-PAGE-DESIGN-LOCK.md`.

### PR-F · Chips fallback hint **(MEDIUM)**

- **MED**: ChipsPanel doesn't propagate `isFallback` to ChipHoldingRow; should show「推估結果，僅供參考」per spec §4.5.
- **Fix sketch**: Pass `isFallback` from API payload to row, render caps tag next to verdict.
- **Size**: small.

### PR-G · Holdings DESIGN-LOCK + Dashboard DESIGN-LOCK **(governance)**

- `HOLDINGS-PAGE-DESIGN-LOCK.md` (missing — Phase 2 of fidelity-gate rollout deferred during chips redesign).
- `DASHBOARD-PAGE-DESIGN-LOCK.md` (missing — Phase rollup).
- Each LOCK 5+ visual contracts × selectors with `panes.jsx:LINE` / `holdings.jsx:LINE` authority.

---

## Sequencing rule

PR-A (Holdings signal pill HIGH) and PR-C (News ticker HIGH) ship first. PR-G LOCK writes happen alongside PR-A / PR-E so the LOCK lands with the fix that proves it.

Each PR follows the gate per `CLAUDE.md` §情境觸發·改 UI component 前（全文 `2026-06-11-design-fidelity-gate.md`）:

1. `cat <PAGE>-DESIGN-LOCK.md` (write it if missing)
2. Quote relevant contract section verbatim in PR body
3. `tests/design-fidelity/<page>.test.jsx` green BEFORE Qwen review
4. Qwen R1 hostile review with ≥5 production-breakage scenarios; iterate to 10/10/10/10/10

## False-positive lessons (for future audits)

The adversarial verifier filtered 29 candidate findings. The recurring false-positive patterns:

1. **Newer spec authority**: shipped code matched the latest DESIGN-LOCK, not an older spec section the audit cited.
2. **Route-shell policy carve-outs**: `feedback_route_shell_mutation_policy` and similar memory files capture "this UI element belongs in drawer, not row" decisions — auditors flagged the row layout as drift when the policy says it's intentional.
3. **Same token, different name**: `var(--cta)` vs `var(--positive)` vs hardcoded `#EC662D` all resolve identically; chasing the literal name is noise.
4. **Mobile vs desktop branches**: viewport-conditional differences from a code path the audit didn't read.

Future BG audits should pre-load `docs/decisions/`, `docs/audits/INDEX.md`, and `memory/MEMORY.md` so these false positives self-resolve.

---

## Refs

- Workflow run: `wf_9535e63d-6d5` (transcript dir under `subagents/workflows/`)
- Full report saved at `.tmp/bg-audit/full-report.txt` (1421 lines)
- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Page LOCK existing: `DAILY-PAGE-DESIGN-LOCK.md` (`#435`), `NEWS-PAGE-DESIGN-LOCK.md` (`#437`), `CHIPS-PAGE-DESIGN-LOCK.md v2.1` (`#438`)
