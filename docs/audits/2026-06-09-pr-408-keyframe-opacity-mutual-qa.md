# PR #408 mutual QA log

PR: https://github.com/qw2811569/portfolio-dashboard/pull/408
Scope: v2 HOLDINGS-PAGE-SPEC §7.99 動畫總原則 — drop `opacity` from 5 keyframes
that use it as the dominant animation property; replace with transform-only
entry so webview compositor stalls do not surface a blank frame.

## Targets

| Keyframe                    | File:line          | Before                         | After                                              |
| --------------------------- | ------------------ | ------------------------------ | -------------------------------------------------- |
| `pane-fade`                 | src/index.css:1527 | opacity 0→1 + translateY 8px   | translateY 8px → none                              |
| `pane-slide-l`              | src/index.css:1542 | opacity 0→1 + translateX 40px  | translateX 40px → 0                                |
| `pane-slide-r`              | src/index.css:1554 | opacity 0→1 + translateX -40px | translateX -40px → 0                               |
| `holdings-glance-view-fade` | src/index.css:576  | opacity 0→1 only               | translateY 4px → none                              |
| `news-stream-fade-up`       | src/index.css:1482 | opacity 0→1 + translateY 12px  | translateY 6px → 0 (magnitude reduced per Qwen R2) |

## Consumers

- `.pane-fade` → DashboardPanel.jsx:1183
- `.panel-mount` (uses pane-fade) → AppPanels.jsx:286 / PanelMount.jsx
- `.pane-slide-l/-r` → **no consumers** (dead CSS, kept for design system completeness)
- `.holdings-glance-surface` (uses holdings-glance-view-fade) → HoldingsGlanceViews.jsx:131,275
- `.news-stream-fade-up` → CanonicalNewsSurface.jsx:493-498 (with `--fade-delay: ${index * 80}ms` stagger)

## Discussion + review log

### R0 Discussion · Qwen DISAGREE → counter-propose

Qwen R0 proposed alternative: stylelint custom rule + bulk audit. Counter-claimed:

- `<h2>` wrapper was "div 包 h2 包 span" (REFUTED — HoldingsPanel.jsx:302 is direct `<h2>`)
- Animation 4 accordion 500ms at src/index.css:2841 (REFUTED — that line is `.holdings-perf-fill`; only 500ms in CSS is line 667 slider, not accordion)
- src/views/HoldingPage.jsx:89 SSR mismatch (REFUTED — `src/views/` directory does not exist)

Claude R1 surfaced the actual breadth audit (5 keyframes via grep) and rejected stylelint custom rule as over-engineering. Qwen R1: AGREE.

### R2 Adversarial review · Qwen BLOCK 8/6/7

Qwen R2 listed 6 mitigations:

1. news-stream stagger 12px → 4px (PARTIAL ACCEPTED → reduced to 6px compromise)
2. Add `tooltip-fade-in` keyframe (REFUTED — keyframe does not exist; grep returns 0)
3. PanelMount.jsx fallback chain mitigation (REFUTED — Qwen referenced wrong code; real code at PanelMount.jsx is `/\bpane-slide-[lr]\b/` regex test, not the `animate-pane-fade` string Qwen quoted)
4. prefers-reduced-motion present (CONFIRMED ✓)
5. Other opacity keyframes (SCOPE-DEFER — drawer/modal/sweep keyframes are out of §7.99 holdings page scope; tracked as follow-up audit)
6. AST-based test (REJECTED — over-engineering per CLAUDE.md "Don't design for hypothetical future requirements"; codebase uses Prettier so `opacity:` declarations are single-line plain syntax, regex covers 100%)

### R3 Final · Qwen LGTM 10/10/10

All 4 R3 fact-check items accepted with file:line evidence. Qwen retracted R2 invented claims.

## Lock test

`tests/lib/animationKeyframeOpacity.test.js` — 6 tests:

- 5 protected keyframes each verified to contain no `opacity:` property
- All 5 keyframes verified to retain a `transform:` property (so they remain animations, not no-ops)

Test pattern: regex extract keyframe body via `@keyframes <name> { ... }` then assert no `opacity:` substring + has `transform:`.

## Out-of-scope follow-up

Additional keyframes with opacity 0/1 detected in grep that belong to drawer/modal/sweep surfaces (not holdings page §7.99 scope):

- `panel-mount-fade` (different keyframe name, may be drawer-related)
- `drawer-slide-in`
- `editorial-side-drawer-in`
- `editorial-bottom-sheet-in`
- `drawer-backdrop-fade` (semantically REQUIRES opacity — modal backdrop dimming)
- `information-now-sweep`

Semantic opacity (intentional dimming/pulse) kept:

- `editorial-breath` (oscillates 0.85)
- `pulse` (oscillates 0.4)
- `information-today-highlight-pulse` (oscillates 0.22)

A separate audit per design system / drawer specs can sweep the rest if it surfaces real production drift.

## Final state · 2026-06-09

**Score**: 10/10/10 LGTM · MERGE OK (Qwen R3, 3-round convergence)
**Rounds**: R0 discussion DISAGREE → R1 fact-check AGREE → R2 BLOCK 8/6/7 → R3 LGTM 10/10/10
