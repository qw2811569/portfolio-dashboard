# B-014 · TodayPriorityList — design exploration spec

> **Status**: Wave 4b design PR (full-sweep 2026-05-25). Defines the ranking contract + fixture flag. UI implementation lands separately in Wave 4c.

## 1. Why this exists

The Dashboard hero already answers "我的組合今天 P&L 多少". B-014 answers a different first-fold question: **"今天該關注什麼?"** — surfacing the 3 holdings that need a human decision today.

Current surfaces only address it obliquely:

- **DashboardRecapSection** lists winners/losers by P&L %, not "needs decision."
- **MorningNoteSection** runs once a day and may be empty.
- **News timeline** isn't ranked against the user's holdings.

Per fix-plan §5.3, B-014 has **L8 ROI = 9.5** because it directly answers the user's "今天該關注什麼" mandate — the highest-impact UX gap in the full-sweep audit.

## 2. Scope of this design PR (Wave 4b)

- ✅ Ranking contract (signal taxonomy + scoring rules + tie-break)
- ✅ Pure ranking function `rankTodayPriority()` in `src/lib/todayPriorityRanking.js`
- ✅ Fixture flag `?todayPriority=demo|empty|off` via existing `src/lib/fixtureFlags.js`
- ✅ Insider-compressed view contract (aggregate-only, no per-code leak)
- ✅ Unit tests locking every rule
- ❌ NO UI wiring — that's Wave 4c
- ❌ NO Daily mobile accordion — that's B-NEW-004 in Wave 4c (which depends on this design)

## 3. Signal taxonomy

4 kinds, in descending base score. The full score is `base * positionWeightMultiplier` so a small position in violent news cannot outrank a large position with a broken thesis.

| Kind            | Base score | Detection rule                                                                  |
| --------------- | ---------: | ------------------------------------------------------------------------------- |
| `broken-thesis` |        100 | `dossier.thesis.pillars[].status ∈ {broken, invalidated}`                       |
| `target-breach` |         80 | current price crossed `dossier.targetAggregate.upperBound` OR `lowerBound`      |
| `news-impact`   |         60 | a news event whose canonical priority tier (B-015) is `'holding'` for this code |
| `stale-data`    |         40 | `dossier.freshness.targets ∈ {missing, failed}` AND `positionWeight > 0`        |

### Position weight multiplier

`weight = (qty * price) / totalVal` (clamped to 0..1)
`multiplier = clamp(0.5 + weight * 2, 0.5, 2.0)`

- 0% position → 0.5x multiplier (still visible if thesis breaks)
- 30% position → 1.1x
- 75%+ position → 2.0x cap

Why a multiplier rather than a hard filter: per `feedback_one_round_lgtm_too_lenient`, dropping small-position signals entirely would create the "I sold half but the broken thesis disappeared from the dashboard" failure mode. The multiplier keeps them visible but lower-ranked.

## 4. Top-3 selection

1. For each holding, fire every applicable detector. Each fire becomes a `PriorityItem` candidate.
2. Sort candidates by `score` desc.
3. Tie-break: `weight` desc → `code` asc (alpha; stable for screenshot determinism).
4. Walk sorted candidates; accumulate up to 3 — but allow only ONE entry per holding code (a single drama-stock can't fill all 3 slots).
5. If fewer than 3 candidates qualify, return what's available. Empty array is fine.

## 5. Insider-compressed view

Per B-019 R5 leak audit + `memory/feedback_three_way_mutual_qa_required`, insider-compressed mode cannot expose per-holding code / name / signal text.

When `viewMode === 'insider-compressed'` or `viewMode === 'insider'`:

```ts
{
  items: [],
  insiderCompressed: true,
  aggregateCounts: { 'broken-thesis': 1, 'target-breach': 2 },
  generatedAt: '2026-05-25T...Z',
}
```

UI consumer renders a single aggregate line ("3 檔需要注意 · 進入持倉頁查看細節") with no codes / names / signals leaked.

## 6. Empty state

When `items: []` AND `insiderCompressed: false`, UI consumer uses `getSoftStateMessage({ surface: 'overview', state: 'empty' })` from the B-020 split-A copyTokens registry:

> 組合先看明天 · 今天還沒有可以展開的整體訊號，明早資料齊了再看。

## 7. Fixture flag

`?todayPriority=demo|empty|off` via `src/lib/fixtureFlags.js` (B-031 infra). Consumers call `applyTodayPriorityFixtureOverride(flag)` BEFORE `rankTodayPriority()`:

- `null` → no override; consume real ranking
- `'demo'` → deterministic 3-item snapshot (台積電 broken-thesis / 聯發科 target-breach / 大立光 news-impact)
- `'empty'` → empty snapshot (UI renders empty state)
- `'off'` → returns `null` (UI consumer suppresses the entire mount)

This pattern keeps fixture logic out of the live ranking path; consumers branch on `applyTodayPriorityFixtureOverride()` return value first.

## 8. Output shape

```ts
type PrioritySignalKind = 'broken-thesis' | 'target-breach' | 'news-impact' | 'stale-data'

type PriorityItem = {
  code: string
  name: string
  kind: PrioritySignalKind
  signal: string // short verb-noun, e.g. '突破目標上緣'
  evidence: string // one-line context, e.g. '現價 1320 高於上緣 1280'
  score: number // post-multiplier
  weight: number // 0..1 portfolio weight
}

type PrioritySnapshot = {
  items: ReadonlyArray<PriorityItem> // max 3 (may be 0)
  insiderCompressed: boolean
  aggregateCounts?: Partial<Record<PrioritySignalKind, number>>
  generatedAt: string
}
```

## 9. Wave 4c implementation plan (shipped in PR #240 + R2 hostile-UX fixes)

The implementation PR shipped with:

1. Mount `<TodayPriorityList>` **above** `TodayPnlHero` on the Dashboard — Wave 4c R2 hostile-UX caught that the original "between hero and morning note" position landed the surface at y=1411 on 1280×800 (below the fold). The PUNCH-LIST line 67 sketch originally specified "above hero"; this is the authoritative position.
2. Read fixture flag via `getFixtureFlag('todayPriority')` and `applyTodayPriorityFixtureOverride` first; `off` short-circuits the `useMemo` BEFORE invoking `rankTodayPriority` so hidden ranking work doesn't run on every Dashboard re-render.
3. Otherwise call `rankTodayPriority({ holdings, holdingDossiers, newsEvents, totalVal, viewMode })`.
4. Render insider-compressed branch when `snapshot.insiderCompressed` is true — copy breaks down by severity (`broken-thesis` / `target-breach` / `news-impact` / `stale-data`) instead of flat "X 檔需要注意", and carries `role="status"` + `aria-live="polite"` so post-load updates reach assistive tech.
5. Render `SoftStateMessage surface="overview" state="empty"` when `items: []`.
6. Render 3 priority rows otherwise — each row uses the shared `Chip` primitive (B-007) for kind labels, distinct tone-accent colours per kind (negative/warning/positive/muted, no fallback to `C.text` for `news-impact`/`stale-data`), `role="article"` + `aria-label` summarising rank/holding/kind/evidence, and a CSS grid (`minmax(0, 1fr) auto`) header so the action chip never orphans below the title on 320px viewports.
7. The route-level cross-route strip in `useAppShellUiState` preserves `todayPriority` when the destination tab is `dashboard` (via `TAB_PARAM_KEEP_LIST`), so `/portfolio/:id?todayPriority=demo` canonicalises to `/portfolio/:id/dashboard?todayPriority=demo` instead of dropping the flag.
8. The demo fixture uses anonymised `DEMO_*` codes + `範例 X` names so screenshots cannot be mistaken for a real user's portfolio.
9. B-NEW-004 mobile accordion still pending; ships in a follow-up PR.

### Wave 4c copy register (locked here)

- Section heading: `今天該關注什麼`
- Section caption: `部位越大、變化越急 · 排越前面` (retail-friendly; the math is no longer surfaced)
- Row title format: `${code} · ${name}` (codes anchor scanning; no parentheses cramping)
- Kind chip labels: `理由亮燈` / `價格越界` / `持股動態` / `資料待補`
- Per-signal phrases: `投資理由亮紅燈` / `價格跑出目標區` / `持股有新消息` / `目標價還沒補齊`

### Wave 4c open questions left to follow-up

- **Q1**: Should we also expose a user-controlled hide toggle (separate from `?todayPriority=off`)? Probably yes in Wave 5 polish.
- **Q2**: B-NEW-004 mobile accordion — same row-card density, or compact-row variant?
- **Q3**: Should `stale-data` move to a side panel instead of competing for top-3 slots? Punted to a later UX iteration.
- **Q4**: Per-item snooze gesture — explicit deferral to a charter discussion.

## 10. Testing contract locked here

`tests/lib/todayPriorityRanking.test.js` covers:

- Empty input → empty snapshot
- All-healthy → empty snapshot
- Each detector fires the expected `kind`
- News-impact reads `code/ticker/stockCode/stockCodes/stocks/relatedStocks` (mirrors B-015 R3 classifier)
- Position-weight multiplier ranks higher-weight holdings first when kind is equal
- Top-3 dedup: same-code drama doesn't fill all 3 slots
- Insider-compressed → empty `items` + `aggregateCounts` only
- Zero-weight holding doesn't fire `stale-data`
- Tie-break determinism (score → weight → code alpha)
- `applyTodayPriorityFixtureOverride`: `null` / `off` / `empty` / `demo` paths
- Demo snapshot is sorted by score desc (screenshot stability)

`tests/lib/fixtureFlags.test.js` extended:

- 4-key flag set (`accuracyGate`, `morningNote`, `viewMode`, `todayPriority`)
- `TODAY_PRIORITY_VALUES` legal value list
- `parseFixtureFlags` round-trips `?todayPriority=...` case-insensitively
- `getFixtureFlag('todayPriority', params)` returns the value

## 11. Open questions for Wave 4c

These are deliberately left open in this PR to be settled with hands-on UI iteration:

- **Q1**: Visual treatment per `kind` — color-coding per signal? Distinct iconography? Or a single muted treatment to avoid alarm fatigue?
- **Q2**: When `aggregateCounts` is empty in insider mode (no signals at all), should the surface still mount? Probably yes with a different copy line.
- **Q3**: Does the implementation expose a `?todayPriority=off` route flag for non-fixture (user-controlled) hide as well? If so, where does the toggle live in the UI?
- **Q4**: How does B-NEW-004 mobile accordion render the 3 items differently from desktop — same `<PriorityCard>` with collapsed evidence? Or a tighter compact row?

These are not blockers for Wave 4c; they're hypothesis the implementation will validate.
