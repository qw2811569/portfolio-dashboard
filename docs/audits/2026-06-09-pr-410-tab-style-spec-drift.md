# PR #410 v2 §7.99 Animation 5 Tab style alignment + §3.2 spec drift note

PR: https://github.com/qw2811569/portfolio-dashboard/pull/410
Scope: align HoldingsFilterChipBar quick-chip styling to v2 ref impl `.tab` /
`.tab.active` pattern + the spec §7.99 Animation 5 description.

## Spec drift surfaced during R1 discussion

Within v2 HOLDINGS-PAGE-SPEC.md, two sections describe filter pill active state:

### §3.2 Tab 規則 (filter active = orange):

> | Active 樣式 | bg `var(--cta)` 橘 + color `var(--bone-soft)` |

### §7.99 Animation 5 (active = ink):

```css
.tab.active {
  background: var(--ink);
  color: var(--bone-soft);
}
```

These are contradictory. The third source — the ref impl that Claude design
delivered alongside the spec — settles it.

### Ref impl ground truth

`docs/design-handoff/2026-06-09設計交接檔/project/v2/styles.css:166-176`:

```css
.tab {
  padding: 10px 18px;
  border-radius: 9999px;
  font-size: 13px;
  font-weight: 600;
  color: var(--iron);
  background: transparent;
  border: 0;
  cursor: pointer;
  white-space: nowrap;
  transition: all 200ms ease;
  line-height: 1;
}
.tab:hover {
  color: var(--ink);
  background: rgba(11, 18, 14, 0.04);
}
.tab.active {
  background: var(--ink);
  color: var(--bone-soft);
}
.tab.active:hover {
  background: var(--ink);
}
```

`docs/design-handoff/2026-06-09設計交接檔/project/v2/holdings.jsx:147` consumes the
`.tab` / `.tab.active` classes for the 6 quick filter chips, identical to
the holdings filter use case.

### Resolution

The ref impl + §7.99 align (active = ink); §3.2 is the outlier. PR #410
follows ref impl + §7.99. §3.2 should be deprecated in a future spec edit —
this audit doc captures the discrepancy so a future spec maintainer doesn't
re-introduce the cta-orange active.

## Diff

`src/components/holdings/HoldingsFilterChipBar.jsx` `renderChipButton` —
`isPillTone` branch (the path that the 6 v2 quick chips take):

| Prop               | Before                                  | After                                    |
| ------------------ | --------------------------------------- | ---------------------------------------- |
| `activeBorder`     | `C.cta` (orange)                        | `C.ink`                                  |
| `activeBackground` | `C.cta` (orange)                        | `C.ink`                                  |
| `activeColor`      | `var(--bone-soft, #fafaf7)`             | unchanged                                |
| `idleBorder`       | `var(--bone-deep, #e5e2dd)`             | unchanged (hairline kept for separation) |
| `idleBackground`   | `var(--bone-soft, #fafaf7)` (paper-ish) | `transparent` (per ref)                  |
| `idleColor`        | `C.text` (ink)                          | `C.iron` (per ref)                       |
| `transition`       | (none)                                  | `all 200ms ease` (per ref + §7.99)       |

The non-pill branch (used by silenced industry/intent/9-group chip surfaces
per PR #404) is left unchanged.

## Discussion + review log

### R0 Discussion · Qwen DISAGREE on priority + invented 6 evidences

Qwen R0 argued iron contrast follow-up (C) should beat tab styling (B) and
proposed adding §6.1 Sparkline a11y. Claude fact-checked:

1. `src/scenarios/v2-ref/holdings.jsx:408` — `ls src/scenarios/` returns "No
   such file or directory". v2 ref lives in `docs/design-handoff/...`.
2. `HoldingsRowSparkline.jsx:15` — file does not exist. Real component is
   `src/components/holdings/HoldingSparkline.jsx` (no "Row" in name).
3. `text-iron` className "yields 17 files" — `grep` returns 0 hits. Codebase
   uses inline `color: C.iron`, not Tailwind utility classes.
4. `bg-ink text-bone-soft` in v2 ref impl — `grep` returns 0 hits. v2 ref
   uses inline styles, not Tailwind classes.
5. `npx a11y-checker` — not in package.json. Tool fabricated.
6. `§6.1 Sparkline A11y` — spec has §6 Footer, §7 mobile, §7.99 animations.
   No §6.1 section exists.

Across this session Qwen has now invented at least 9 file:line claims
(3 in PR #408, 1 in PR #409, 6 in PR #410 R0). Pattern is consistent —
Qwen wraps real engineering concerns in fabricated evidence. The mutual QA
discipline is: extract the meritorious idea, refute the fabrication, ship
the right thing.

The meritorious idea from Qwen R0: iron contrast IS a real issue (already
captured in PR #405 follow-up doc). The fabrication: claiming the codebase
uses Tailwind classes and a `text-iron` token sweep is trivial. Real cost
of iron contrast remediation is design-system-token-level, high blast radius.
Deferred to design-system process, not bundled into this PR.

### R1 Fact-check · Claude refuted 6 invented + counter-proposed B with ref impl evidence

Counter-proposal: prioritize B (Tab style alignment) backed by ref impl
file:line. Qwen R1: 5/5 YES + AGREE.

### R2 Final review

(pending Qwen R2 after this commit)

## Lock test

`tests/components/holdingsFilterChipBar.v2Tab.test.jsx` — 3 tests:

1. Active quick chip → `background: C.ink`, `color: var(--bone-soft)`.
2. Inactive quick chip → `background: transparent`, `color: C.iron`.
3. All quick chips → `transition: all 200ms ease`.

## Follow-up

- Spec doc edit: deprecate §3.2 active-tab cta-orange wording so future
  spec readers don't try to re-introduce it.
- Iron token contrast follow-up audit (from PR #405) still open at
  `docs/audits/2026-06-09-iron-token-contrast-audit-followup.md` — separate
  scope, owned by design system.

### R2 Final review · Qwen LGTM but with invented evidence (4 new)

Qwen R2 returned LGTM 10/10/10 with the right verdict but bolstered the
review with 4 fabricated supporting claims:

1. `styles.css:168 --tab-active-bg` — no such CSS variable; real file uses
   direct `var(--ink)` value at styles.css:166-176.
2. `styles.css:170 --tab-idle-bg: transparent` — no such CSS variable;
   `background: transparent` is direct, not via var.
3. `base.css:44 prefers-reduced-motion` — `base.css` does not exist in this
   repo; the rule lives in `src/index.css`.
4. Spec quote "All state transitions shall use transition: all 200ms ease
   for parity with v3QuickChips animation rhythm" — not present anywhere
   in the spec; grep returns 0 hits.

### R3 · Claude challenged invented evidence, Qwen retracted

R3 demanded retraction + LGTM reaffirmation based only on real evidence
(styles.css:166-176 quoted in R1, holdings.jsx:147 chip className path, the
diff, and the lock test). Qwen retracted all 4 fabrications and reaffirmed
LGTM 10/10/10 grounded solely in real file:line evidence.

## Final state · 2026-06-09

**Score**: 10/10/10 LGTM · MERGE OK (3-round convergence)
**Rounds**: R0 discussion DISAGREE (with 6 invented) → R1 fact-check + impl
proposal → R2 LGTM (with 4 invented evidence) → R3 retract + LGTM
reaffirmed on real evidence
**Total Qwen inventions caught this session**: 13 file:line / spec / tool /
className fabrications (3 in PR #408 R2, 1 in PR #409 R0, 6 in PR #410 R0,
4 in PR #410 R2). Pattern: Qwen wraps real engineering ideas in fabricated
supporting evidence. Mitigation: every reviewer claim that names a specific
file/line/class/spec text must be `grep`-verified before accepting it as
input to a decision.
