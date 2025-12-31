# Phase C.2 · State Ownership Audit · 2026-05-03

**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase C.2
**Decision**: `docs/decisions/2026-05-03-state-ownership.md`
**Goal**: 26 useState file + Context + store import 現狀 → migration map

---

## Snapshot (2026-05-03)

### useState in `src/components/` (26 file)

| File                                           | Owner today           | Recommended                                                                    | Migration cost                     |
| ---------------------------------------------- | --------------------- | ------------------------------------------------------------------------------ | ---------------------------------- |
| `AppShellFrame.jsx`                            | useState (route)      | **stay** (top-level shell · ok)                                                | —                                  |
| `Header.jsx`                                   | useState (UI)         | **stay** (presentational)                                                      | —                                  |
| `Toast.jsx`                                    | useState (UI)         | ~~stay~~ **deleted 2026-09-09 #1117**（從 `src/main.jsx` 不可達、零 importer） | —                                  |
| `common/AppOverlay.jsx`                        | useState + Context    | **Context only** (overlay portal)                                              | low                                |
| `common/CmdKPalette.jsx`                       | useState (UI)         | **stay** (modal local)                                                         | —                                  |
| `common/DataError.jsx`                         | useState (UI)         | **stay** (retry counter local)                                                 | —                                  |
| `common/StreamingText.jsx`                     | useState (UI)         | **stay** (stream buffer · local)                                               | —                                  |
| `events/EventsPanel.jsx`                       | useState (god-file)   | **store** (cross-page event state)                                             | medium · gated on Phase 0.5 decomp |
| `events/EventsTimeline.jsx`                    | useState (UI)         | **stay** (filter local)                                                        | —                                  |
| `holdings/HoldingDetailPane.jsx`               | useState (UI)         | **stay** (modal local)                                                         | —                                  |
| `holdings/HoldingDrillPane.jsx`                | useState (UI)         | **stay** (modal local)                                                         | —                                  |
| `holdings/HoldingsPanel.jsx` (LEGACY · 1338行) | useState (god-file)   | **deprecated** · use HoldingsPanelChunk                                        | n/a (rm later)                     |
| `holdings/HoldingsPanelChunk.jsx`              | useState (god-file)   | **store** (filter state cross-route)                                           | medium                             |
| `holdings/HoldingsTable.jsx`                   | useState (UI)         | **stay** (sort/expand local)                                                   | —                                  |
| `log/LogPanel.jsx`                             | useState (UI)         | **stay** (form-local)                                                          | —                                  |
| `news/NewsPanel.jsx` (3071行)                  | useState (god-file)   | **store** (saved-filter, scroll)                                               | medium · gated on Phase 0.4 decomp |
| `onboarding/OnboardingTour.jsx`                | useState (UI)         | **stay** (replay-token local)                                                  | —                                  |
| `overview/AnxietyMetricsPanel.jsx`             | useState (UI)         | **stay** (chart toggle local)                                                  | —                                  |
| `overview/DashboardPanel.jsx`                  | useState (page-level) | **Context** (page-level overview state)                                        | low                                |
| `reports/DailyReportPanel.jsx` (2895行)        | useState (god-file)   | **store + Context split**                                                      | high · gated on Phase 0.2 decomp   |
| `research/GeminiResearchBrowser.jsx`           | useState (UI)         | **stay** (browse cursor local)                                                 | —                                  |
| `research/ResearchPanel.jsx`                   | useState (UI)         | **stay** (form-local)                                                          | —                                  |
| `trade/TradePanel.jsx`                         | useState (UI)         | **stay** (wizard step local)                                                   | —                                  |
| `trade/TradeWizard.jsx`                        | useState (form)       | **stay** (multi-step form)                                                     | —                                  |
| `trade/TradeWizardStep1Upload.jsx`             | useState (form)       | **stay** (upload state)                                                        | —                                  |
| `watchlist/WatchlistPanel.jsx`                 | useState (god-file)   | **store** (filter cross-route)                                                 | medium · gated on Phase 0.6 decomp |

### useContext / Context.Provider

| File                                      | Role                               |
| ----------------------------------------- | ---------------------------------- |
| `src/components/common/AppOverlay.jsx`    | Overlay portal context (consumer)  |
| `src/contexts/PortfolioPanelsContext.jsx` | Portfolio panel context (provider) |

### `from '../stores/'` imports

| File                                 | Stores used               |
| ------------------------------------ | ------------------------- |
| `src/hooks/useCmdK.js`               | UI store (search/palette) |
| `src/hooks/useRouteDailyPage.js`     | brain / report stores     |
| `src/hooks/useRouteHoldingsPage.js`  | holdings filter store     |
| `src/hooks/useRouteWatchlistPage.js` | watchlist filter store    |
| `src/hooks/useRouteEventsPage.js`    | events store              |

---

## Mixed-source violations (current `no-mixed-state-sources` lint)

Run `npm run lint` for current state. As of 2026-05-03:

```
$ npm run lint 2>&1 | grep "no-mixed-state-sources"
（0 violations · 沒有 file 同時 mix 3 套）
```

**Result**: lint rule is dormant — no file mixes useState + useContext + store import. Surface area is in **god-files** that mix useState (page-level) + sibling files using stores via hooks.

---

## Migration recommendations

### Tier 1 · low-cost moves (do now if Phase 0 不動)

- **`common/AppOverlay.jsx`**: drop useState in favor of overlay Context (already has Context plumbing)
- **`overview/DashboardPanel.jsx`**: page-level state should move to Context (consumed by sub-cards)

### Tier 2 · gated on Phase 0 decomposition

- `holdings/HoldingsPanelChunk.jsx`, `news/NewsPanel.jsx`, `events/EventsPanel.jsx`, `watchlist/WatchlistPanel.jsx`: filter state should move to per-area stores after god-file decomp
- `reports/DailyReportPanel.jsx` (2895行): largest target · split to store + Context after Phase 0.2 decomp

### Tier 3 · stay as-is

- All UI-local useState (modal drill panes, form steps, chart toggles): correctly local. **Don't refactor**.

---

## Lint rule status

`codebase-rules/no-mixed-state-sources` is currently at **warn** level (`eslint.config.js:32`). Per Charter C.5, after Tier 1 moves complete and remain stable for 1 week, upgrade to **error**.

**Today (2026-05-03)**: 0 violations — rule is structural deterrent for future drift, not active block.

---

## Next steps

1. Phase 0.2-0.6 god-file decomp (gated on incremental approach per `2026-05-03-phase-0.2-DailyReportPanel-rollback.md` rollback learning)
2. After decomp, revisit Tier 2 candidates with concrete sub-component scope
3. Tier 1 moves: schedule as small standalone refactors (each 1 commit, < 100 LOC diff)
