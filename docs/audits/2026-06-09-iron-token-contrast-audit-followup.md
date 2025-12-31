# Follow-up audit: `--iron` token contrast across v2 surface backgrounds

**Status**: 🟡 open · scope captured during PR #405 mutual QA Round 2-4
**Created**: 2026-06-09
**Owner**: design system (Claude design API + tokens generator)
**Origin**: PR #405 mutual QA R2 §3, R4 1-point regression-safety deduction

## Why this audit

v2 HOLDINGS-PAGE-SPEC §4.1.2 + §4.1.3 mandate `color: var(--iron)` for code cell and position-meta. PR #405 honors this spec faithfully, replacing the pre-PR `C.textMute` (= charcoal #2A312E at 0xbf alpha, effective #5e6360).

The replacement passes WCAG AA on the dominant collapsed-row background (`--bone-soft` #FAFAF7) but fails AA on darker surfaces:

| Foreground       | Background (token / hex) | Contrast   | AA normal text (4.5:1) |
| ---------------- | ------------------------ | ---------- | ---------------------- |
| `--iron` #6b7672 | `--bone-soft` #FAFAF7    | **4.50:1** | ✓ pass (edge)          |
| `--iron` #6b7672 | `--surface` #F2EDE5      | 4.04:1     | ✗ fail                 |
| `--iron` #6b7672 | `--paper` #E5E2DD        | 3.64:1     | ✗ fail                 |

Pre-PR `C.textMute` (effective #5e6360) passed all three (5.86 / 5.25 / 4.74).

The expanded holdings row uses `background: alpha(C.surface, 'a6')` (HoldingsTable.jsx:780), meaning expanded rows render iron on a surface-blended background — exactly the FAIL surface above. Practical contrast in expanded state likely lands between 4.04 and 4.50 depending on parent compositing.

## Why this is not a PR #405 block

1. Spec §4.1.2 explicitly mandates `var(--iron)`. PR scope = align to spec, not redesign tokens.
2. v2 reference impl `docs/design-handoff/2026-06-09設計交接檔/project/v2/holdings.jsx:555,581` also uses iron + .num — design team consciously chose this combination.
3. Pre-PR state violated spec (className `tn` lacking mono font + color non-iron), trading contrast headroom for spec drift. This PR pays the contrast cost for spec compliance.
4. Fix belongs in the token system, not in any one surface call site.

## Proposed remediation paths (pick one)

### Path A — darken `--iron` token

- Move `--iron` from `#6b7672` to `#5d6864` (or similar) to land ≥ 4.5:1 across all three surface tokens.
- Single-line change in `src/theme.generated.js:9` + downstream `src/index.css:69` regeneration.
- Risk: ripples across every component using iron — needs visual regression snapshot suite.

### Path B — introduce `--ink-soft` for body text on darker surfaces

- Keep `--iron` for the strong-bone-soft surfaces (panels, hero, collapsed rows).
- Add `--ink-soft` (#525a55-ish) for content on `--surface` / `--paper`.
- Spec §4.1.2 / §4.1.3 then split: code cell uses iron in collapsed rows, ink-soft in expanded rows.
- Risk: spec text needs updating; design system grows one token.

### Path C — lighten expanded row background

- Replace `alpha(C.surface, 'a6')` with `alpha(C.boneSoft, '40')` for the expanded-row treatment, so iron contrast holds.
- Risk: visual hierarchy of expanded row diminishes — needs design review.

## Verification plan (whichever path chosen)

1. Update token (or override per-surface)
2. Run `node scripts/contrast-token-audit.mjs` (TBD — write if missing) over the full surface × text-color matrix
3. Visual diff against `docs/design-handoff/2026-06-09設計交接檔/` reference renders
4. Update WCAG audit row in docs/audits/contrast-audit-history.md（目前可用 Git 歷史查無此路徑，找不到原檔） (TBD)
5. Snapshot suite for holdings row + drawer

## Related

- PR #405: https://github.com/qw2811569/portfolio-dashboard/pull/405
- Mutual QA log: `docs/audits/2026-06-09-pr-405-row-anatomy-mutual-qa.md`
- v2 spec source: `docs/design-handoff/2026-06-09設計交接檔/project/v2/HOLDINGS-PAGE-SPEC.md` §4.1.2 + §4.1.3
- Tokens: `src/theme.generated.js:6-14` + `src/index.css:64-95`
