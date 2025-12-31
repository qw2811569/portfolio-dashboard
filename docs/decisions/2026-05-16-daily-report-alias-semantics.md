# 2026-05-16 Daily Report Alias Semantics

**狀態**：✅ 決議 · Wave 2b
**Owner**：Daily report panel / ritual surface
**範圍**：`DailyReportPanel.jsx`、`dailyReportComposer.js`、feedback/export action targets

## Decision

Daily report aliases stay because they describe different contracts, not just different variable names. The panel must keep these four meanings separate:

| Contract          | Alias                                         | 語意                                                       |
| ----------------- | --------------------------------------------- | ---------------------------------------------------------- |
| `raw current`     | `dailyReport` prop                            | upstream canonical · mutation target                       |
| `panel visible`   | `panelDailyReport`                            | resolver result · sanitized · current                      |
| `selected ritual` | `dailyRitual.report` / `selectedRitualReport` | archive-date selected · 可能歷史                           |
| `action target`   | `exportDailyReport` / `feedbackReport`        | 目前 = panel visible 或 selected ritual；未來 product 決定 |

## `raw current`

Use `dailyReport` only when the caller needs the upstream canonical object as received by the panel, or when a mutation flow still owns the raw current report. Today that includes auto-confirm and the final fallback when no runtime report exists.

Do not use `dailyReport` for user-visible report content after runtime resolution, archive selection, feedback metadata, or PDF payloads when a resolved panel report exists.

Mutation owner: upstream portfolio/runtime state owns this prop. `DailyReportPanel` must not mutate it in place; any write-back flow must call the owning workflow.

Sanitize status: unsanitized. It may contain stale local cache fields or holdings outside the active visibility scope.

## `panel visible`

Use `panelDailyReport` for the current report shown by the panel after `resolveRuntimeDailyReport`, legacy contract upgrade, and holdings visibility sanitize. It is the current-date display object and the default source for current panel cards, source completeness, accuracy gates, and current PDF export.

Do not use `panelDailyReport` when the user explicitly selected an archive date and the action or surface is supposed to follow that selected date.

Mutation owner: derived state inside `DailyReportPanel`; source mutations still belong upstream. It can be recomputed from `dailyReport`, `analysisHistory`, and `holdings`.

Sanitize status: sanitized for the active holdings scope with unknown rows preserved when holdings are empty.

## `selected ritual`

Use `dailyRitual.report` or the local alias `selectedRitualReport` for ritual surfaces that follow the archive date selector. This may be the current report or a historical archive item.

Do not use it for product paths intentionally scoped to today's current report, including the current Daily PDF export until product decides otherwise.

Mutation owner: `composeDailyReportRitual` selects this object from the sanitized archive candidates. The composer owns selection only; it does not own persistence.

Sanitize status: sanitized before composer pickup for every archive candidate. Historical rows and text must pass the same holdings visibility boundary as the current panel report.

## `action target`

Use explicit action aliases when a button writes external state. `exportDailyReport` means the report packaged for Daily PDF. `feedbackReport` means the report id/date/injected knowledge metadata written to `kb-feedback-log`.

Do not collapse action aliases back into `dailyReport`; action semantics are product contracts. Wave 2b keeps PDF on current panel-visible report, while feedback follows `selectedRitualReport` so archive feedback is logged against the selected archive id/date.

Mutation owner: each action owns its own write boundary. PDF writes the print payload. Feedback appends a localStorage record through `appendKnowledgeFeedback`.

Sanitize status: action targets should use sanitized objects when they affect user-facing payloads or feedback metadata. Feedback records include `analysisId`, `date`, `signal`, `timestamp`, and `injectedKnowledgeIds`, so historical feedback remains identifiable by archive report id/date plus recorded timestamp.

## Non-Decisions

- Keep `dataSectionReport = panelDailyReport || dailyRitual.report || null`; fallback order is a Wave 3 product decision.
- Keep `exportDailyReport = panelDailyReport ?? dailyReport`; archive-following export is a future product decision.
- Keep raw `dailyReport` prop semantics because auto-confirm and upstream mutation flows still depend on it.

## Wave 5a · dossier.sources vs dossier.completeness

兩個 map 故意 keys 不一致：

- `dossier.completeness` (6 keys) — user-facing data availability:
  finmind / targets / news / kb / valuation / institutional
- `dossier.sources` (8 keys) — debug-only source lineage:
  price / institutional / shareholding / valuation / margin / revenue / news / target

`completeness` 是 user shall surface；`sources` 是 dev debug lineage。未來 Wave 5b/c/d 新增 source 時，應先判斷是 user-facing availability 還是 debug lineage，再決定是否加入兩邊；不要求兩個 map key 數量相等。
