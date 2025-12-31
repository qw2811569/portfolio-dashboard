# UI Spec — Holding Drawer Industry News Card

> User-requested 2026-05-18. Visual ref: screenshot images in this directory.
> Slot in implementation queue: **after Wave 6.3b** (same drawer surface · alongside Price-Position-Bar task).
> **Hard rule: NOT hardcoded** — wire to existing event/news data sources.

## Visual concept

Compact 3-row news card below the「Flow · 法人動向」section in the holding drawer.

```
產業新聞 · 2 則相關

●  今天  15:00      台達電 Q1 法說會（盤後）
                    公開資訊觀測站

◎  +3d   09:00      台達電除息日（每股 7.5 元）
                    公開資訊觀測站
```

## Impact lane (left dot)

| Glyph | Meaning     | Color                               |
| ----- | ----------- | ----------------------------------- |
| ●     | high impact | orange (`C.up`) filled              |
| ◎     | med impact  | mid-ink (`alpha(C.ink, '60')`) ring |
| ○     | low impact  | mute (`alpha(C.ink, '30')`) ring    |

The relative date label inherits the lane color so it's color-encoded too.

## Layout

- **Left column** (~80px): impact dot + relative day (今天 / 昨日 / 明天 / +Nd / -Nd) + HH:MM
- **Right column** (flex): event title (high impact = `font-weight: 600`) + source line in muted-small text
- Vertical rhythm: 12px between rows
- Default visible: **3 items**
- If `total > 3`: footer button「顯示全部 N 則 →」expands to full list
- Empty state: 「近 8 天無與 {stockName} 直接相關的事件紀錄。」 muted text, no border

## Day label rules

| Δdays      | Label                        | Color hint                                  |
| ---------- | ---------------------------- | ------------------------------------------- |
| 0          | 今天                         | inherits impact color                       |
| -1         | 昨日                         | muted                                       |
| 1          | 明天                         | inherits impact color (future event, watch) |
| -N (1<N≤8) | -Nd                          | muted                                       |
| +N (1<N≤8) | +Nd                          | inherits impact color                       |
| beyond ±8  | filtered out (not displayed) |

## Data wiring — DO NOT HARDCODE

Existing data structures in the repo already carry this content. The card must consume them, not invent new arrays.

### Source data fields (already present in report shape)

- `report.eventCorrelations[]` — declared events correlated to specific stocks
- `report.eventAssessments[]` — AI-assessed events
- `report.pendingEvents[]` (via `dailyAnalysisRuntime.js:319`)
- `report.needsReview[]` — events flagged for review

### Per-event field shape (verified at `src/lib/dailyAnalysisRuntime.js:319-345`)

```js
{
  date: 'YYYY/MM/DD',          // event date
  time?: 'HH:MM',              // optional event time
  title: string,
  source: string,              // e.g. '公開資訊觀測站', 'Cnyes'
  stocks: Array<string|object>, // related stock codes/names
  impactLevel?: 'high' | 'med' | 'low',  // may need to be derived if missing
  // ...other fields
}
```

### Selection logic

```js
function buildIndustryNewsItems({ stockCode, stockName, report, todayTpe }) {
  const all = [
    ...(report?.eventCorrelations || []),
    ...(report?.eventAssessments || []),
    ...(report?.pendingEvents || []),
    ...(report?.needsReview || []),
  ]
  // dedupe by (title + date) and filter to this stock
  const related = all.filter((event) => eventMentionsStock(event, stockCode, stockName))
  // restrict to ±8 days window
  return related
    .map(normalizeEventForCard)
    .filter((event) => Math.abs(event.dayDelta) <= 8)
    .sort(byDayDelta)
}
```

If `impactLevel` is missing on raw event: derive from source/title heuristics (法說會/除息/除權 → high; AI-flagged → med; uncategorized → low). The derivation should live in a single helper, NOT inline in JSX.

### Stock matching predicate

`eventMentionsStock(event, stockCode, stockName)` must check:

- `event.stocks[]` contains `stockCode` literal match
- OR `event.title` contains `stockName` substring (e.g.「台達電除息日」matches 台達電)
- Defensive against `event.stocks` being array of strings vs objects (see `dailyAnalysisRuntime.js:323`)

## Files likely to change

- `src/components/holdings/IndustryNewsCard.jsx` — NEW component
- `src/lib/holdingIndustryNews.js` — NEW selector + normalizer (pure, testable)
- `src/components/holdings/HoldingDetailPane.jsx` — insert below Flow section
- `tests/lib/holdingIndustryNews.test.js` — NEW unit tests for selector
- `tests/components/IndustryNewsCard.test.jsx` — NEW JSDOM render tests

## Empty-state copy

`近 8 天無與 {stockName} 直接相關的事件紀錄。`

(uses stock display name, not code; matches existing「無與…相關的…」copy pattern.)

## Visual style alignment

- Reuse `theme.js` palette (`C.up`, `C.ink`, `alpha`) — DO NOT introduce new colors.
- Spacing matches existing drawer card metrics (DRAWER-SPEC.md if it exists).
- Mobile: rows compress to 60/flex left/right split.

## Cross-link

- Slots **after Wave 6.3b** (drawer surface coordination).
- Pairs with **Price-Position-Bar** task — both touch HoldingDetailPane. Single PR or coordinated sequence to avoid merge churn.
- Source data wiring: read existing `eventCorrelations`/`eventAssessments`/`pendingEvents`/`needsReview` arrays. Do not hardcode sample data.

## Screenshots

User pasted reference screenshots showing 台達電 view. Both reviewing LLMs must see the image before contributing. When dispatching the impl brief, re-extract from latest chat jsonl via `scripts/extract-chat-images.py --last N` so the freshest image is on disk.
