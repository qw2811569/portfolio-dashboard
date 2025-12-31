# 2026-05-10 · 05-05 Surface Spec Alignment TODO

Status: `no-go-r5-remediated-pending-review`

Latest gate:

- Claude QA `2026-05-10`: `NO-GO`.
- This checklist has been patched to address the NO-GO items before any PR/deploy.
- Do not open PR, merge, or deploy until a new mutual review scores every rubric dimension `10/10`.

Primary sources:

- `docs/design-handoff/2026-05-05設計交接檔/DAILY-PAGE-SPEC.md`
- `docs/design-handoff/2026-05-05設計交接檔/DRAWER-SPEC.md`
- `docs/design-handoff/2026-05-05設計交接檔/HOLDINGS-PAGE-SPEC.md`
- `docs/design-handoff/2026-05-05設計交接檔/NEWS-PAGE-SPEC.md`

Supporting sources:

- `docs/design-handoff/2026-05-05設計交接檔/project/v2/panes.jsx`
- `docs/design-handoff/2026-05-05設計交接檔/project/v2/drawer.jsx`
- `docs/design-handoff/2026-05-05設計交接檔/project/v2/holdings.jsx`
- `docs/design-handoff/2026-05-05設計交接檔/project/v2/timeline.jsx`
- `docs/design-handoff/2026-05-05設計交接檔/project/v2/data.js`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/01-holdings.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/02-holdings-drawer.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/03-daily-waiting.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/04-daily-partial.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/05-daily-ready.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/06-news-stream.jpg`
- `docs/design-handoff/2026-05-05設計交接檔/screenshots/desktop/07-news-timeline.jpg`
- matching `screenshots/mobile/*.jpg`

Interpretation rules:

- Use the four 05-05 spec files as the source of truth when they conflict with older audit notes.
- Use screenshots and `project/v2` to confirm visual rhythm, copy, and fixture data.
- Ignore repeated bottom footer segments in tall stitched screenshots.
- Do not implement design-canvas chrome, phone frames, zoom controls, or screenshot stitching artifacts.
- Keep the daily three-pill toggle visible because the user explicitly overrode the older "remove in production" note.
- Treat old `docs/audits/2026-05-09-screenshot-parity-fix-checklist.md` notes as historical once any of these four newer spec files disagree.
- `src/index.css` changes must be atomic per section. After each section, run a focused grep for all class names that section introduced so later sections do not delete or override earlier work.
- 05-05 canonical holdings keeps the advanced filter infrastructure in code only if existing non-canonical callsites still depend on it, but the canonical surface must hide saved filters, search, advanced body, desktop collapse, and mobile advanced toggle via render gating and tests.
- Avoid adding new inline `fontWeight` in Daily / Drawer / Holdings / News canonical paths. Existing legacy inline typography can be paid down separately, but this implementation must not add more.

## Conflict-Free Implementation Order

| Order | Section                                                 | Status | Write scope                                                                                                               | Does not touch                                      |
| ----- | ------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| H0    | Holdings list IA, filters, sorting, default accordion   | [ ]    | `src/components/holdings/**`, `src/index.css`, focused tests                                                              | daily/news/drawer internals except trigger callback |
| H1    | Holdings row/detail animation and mobile density        | [ ]    | `src/components/holdings/**`, `src/index.css`, focused tests                                                              | daily/news/drawer internals                         |
| DR1   | Holding drawer shell, actions, and mobile polish        | [ ]    | `HoldingDetailPane.jsx`, drawer-only `src/index.css` selectors (`.holding-drawer-*`, `.editorial-drawer*`), focused tests | daily/news/list row layout, `HoldingsTable.jsx`     |
| DR2   | Holding drawer data fallback tightness                  | [ ]    | `HoldingDetailPane.jsx`, focused tests                                                                                    | daily/news/list row layout                          |
| D0    | Daily waiting lockdown                                  | [ ]    | `DailyWaitingState.jsx`, `src/index.css`, focused tests                                                                   | drawer files                                        |
| D1    | Daily state controls and PDF actions                    | [ ]    | `DailyRitualStateToggle.jsx`, `DailyReadyState.jsx`, `DailyReportPanel.jsx`, focused tests                                | drawer files                                        |
| D2    | Daily partial teaser/cards and responsive rhythm        | [ ]    | `DailyPartialState.jsx`, `src/index.css`, focused tests                                                                   | drawer files                                        |
| D3    | Daily ready performance bars and stock breakdown polish | [ ]    | `DailyReadyState.jsx`, `StockBreakdownSection.jsx`, `src/index.css`, focused tests                                        | drawer files                                        |
| N1    | News stream view                                        | [ ]    | `src/components/news/**`, `src/index.css`, focused tests                                                                  | holdings/daily/drawer                               |
| N2    | News timeline, lane filters, event drawer               | [ ]    | `src/components/news/**`, `src/lib/newsTimelineHelpers.js`, `src/index.css`, focused tests                                | holdings/daily/drawer                               |
| Q1    | Local tests and screenshot capture                      | [ ]    | test artifacts only                                                                                                       | product code unless QA finds a bug                  |
| Q2    | Claude CLI review + Codex self-review to 10/10          | [ ]    | `.tmp/0505-daily-drawer-spec-alignment/*` review notes                                                                    | product code unless review finds a bug              |
| S1    | PR, CI, merge, deploy, live verify                      | [ ]    | git/PR/deploy only                                                                                                        | direct main push                                    |

## H0 · Holdings List IA, Filters, Sorting, Default Accordion

- [ ] SectionTitle stays three-part: kicker `持倉 · 20 檔 · 點哪行就展哪行`, title `一行就是一檔。`, lead about one default expanded row.
- [ ] Filter bar shows exactly six tabs in order: `全部 20`, `個股 16`, `權證 3`, `ETF 1`, `賺 11`, `賠 8`.
- [ ] Counts come from actual data, not hardcoded labels.
- [ ] Tab label and count must read with visible spacing (`全部 20`), not visually collapsed into `全部20`.
- [ ] Active tab uses cta orange per HOLDINGS-PAGE-SPEC; do not silently keep old black active pill if spec/screenshot review says orange is required.
- [ ] Sort select exposes only `P&L 絕對值`, `報酬率`, `市值` with P&L absolute descending as default; remove extra `高到低/低到高/代碼` options from the canonical surface.
- [ ] Default expanded holding is `702157 華星光元大58購`.
- [ ] If the active filter removes `702157`, the default expanded row falls back to the first visible holding; after a user manually collapses/opens a row, that user intent wins.
- [ ] Accordion keeps exactly one row open at a time; clicking an open row closes it.
- [ ] Footer shows `顯示 N / 20 檔` and `全部摺疊`.
- [ ] No advanced filter drawer, saved filters, pagination, grid cards, bulk selection, watchlist/favorite, inline editing, or drag sorting on the canonical 05-05 surface.
- [ ] Implementation decision: keep advanced filter code paths only behind non-rendered props/callsites if needed for other surfaces; canonical `HoldingsPanelChunk` must not render `holdings-filter-expand`, `holdings-filter-search`, `holdings-filter-save`, mobile advanced toggle, desktop collapse, or advanced body.

Exit QA:

- [ ] Component test proves default open code is `702157` and opening another row closes the previous row.
- [ ] Component test proves six tab counts and sort option order from canonical holdings fixture.
- [ ] Screenshot capture for `/holdings-list` still passes desktop/mobile.

## H1 · Holdings Row/Detail Animation And Mobile Density

- [ ] The holdings pane keeps the v2 pane fade-in, transform-only (`translateY(8px) -> none`); do not animate pane opacity.
- [ ] Row remains a list row, not a card grid.
- [ ] Desktop row grid keeps only these interactive/anatomy columns: left signal bar, code, name/meta/tag, sparkline, P&L, chevron.
- [ ] Remove the extra row-level `詳情` / `↗` / action button from the canonical row; the drawer opens from the expanded `展開完整詳情 →` CTA only.
- [ ] Clicking the whole row toggles the accordion; nested CTA clicks must stop propagation.
- [ ] P&L `$` symbol is visually secondary via `.sym`, with number as the visual anchor.
- [ ] Chevron rotates 90deg on expanded, not 180deg.
- [ ] Row hover uses the three-part treatment from HOLDINGS-PAGE-SPEC: subtle cta background, left `::before` 0 to 3px, expanded `::before` black.
- [ ] Accordion uses CSS grid trick `grid-template-rows: 0fr -> 1fr`, not `max-height`.
- [ ] Do not animate pane opacity; pane fade-in should only use transform.
- [ ] RowDetail contains only three decision blocks: cost-vs-price rail, market weight, AI observation plus one CTA `展開完整詳情 →`.
- [ ] Detail CTA must not bubble and accidentally toggle the row.
- [ ] Mobile row grid becomes `8px 1fr auto 24px`; desktop sparkline hides or compacts; detail CTA becomes full width with >=44px touch height.
- [ ] Left row tone bar must follow HOLDINGS-PAGE-SPEC §4.1.1: `up` (`pnl > 0`) → `var(--cta)`, `down` (`pnl < 0 && signal !== cut`) → `var(--negative)`, `warning` (`pnl < 0 && signal === cut`) → `var(--cta-soft)`, `flat` (`pnl === 0`) → `var(--bone-deep)`.
- [ ] Signal pill tone must follow HOLDINGS-PAGE-SPEC §4.1.3: `cut` uses negative/cut treatment; all other visible signal pills use cta/orange treatment.

Exit QA:

- [ ] CSS/source test locks `grid-template-rows` accordion and rejects `max-height` for the accordion path.
- [ ] Component test proves row click toggles open/closed and only one row is open.
- [ ] Component test proves detail CTA calls drawer open without closing/toggling the row.
- [ ] Mobile screenshot review confirms no row text overlap at 390px.

## D0 · Daily Waiting Lockdown

- [ ] WAITING keeps exactly two steps: `等收盤資料` and `AI 拆解`.
- [ ] Regression guard: never reintroduce pressure test / stress test as a third ritual step.
- [ ] Black hero keeps the spec grammar: `昨天的判斷，4 / 5 中。今天明早再驗。`
- [ ] Countdown panel keeps `DOWN TO NEXT RITUAL`, time, next date label, `持倉浮動`, and `5 日命中率`.
- [ ] Accountability table keeps the 5-stock grid: code/name, yesterday judgment, intraday evidence, pct, hit/miss marker.
- [ ] Miss marker stays reflective cta-soft/quiet treatment, not bright red.
- [ ] Three waiting teaser cards remain cards, not a row list.
- [ ] Bottom action row remains `看完整昨日分析`, `歷史命中率`, `補登今日成交 →` through the default callbacks.
- [ ] Mobile collapses hero/countdown and teaser cards without adding a third step or extra chart.

Exit QA:

- [ ] Component test proves waiting renders exactly 2 step cards and 3 teaser cards with supplied fixture data.
- [ ] Component test proves the hit/miss markers and `4 / 5` summary survive fallback data.

## D1 · Daily State Controls And PDF Actions

- [ ] State toggle labels should include the reference subtitles: `WAITING · 等收盤`, `PARTIAL · 補資料中`, `READY · 已分析`. This intentionally overrides DAILY-PAGE-SPEC §1 "正式版需移除" per user instruction to keep the three-pill toggle visible until time-driven state lands.
- [ ] Labels must wrap cleanly at mobile width without increasing the whole page rhythm.
- [ ] READY action row must keep `預覽報告` and `輸出今日 PDF →`.
- [ ] Per DAILY-PAGE-SPEC §6.4, both READY buttons should open the PDF page. In production code this can still pass through `onPreviewReport` / `onExportPdf`, but the default fallback and tests must prove both reach `/daily-report-print.html`.
- [ ] Do not reintroduce pressure test, simulated order, or any third ritual step.
- [ ] Do not add new inline `fontWeight` to canonical Daily paths; typography weight must come from classes/CSS so `.serif` hierarchy is not overridden.

Exit QA:

- [ ] Component test proves subtitle labels render.
- [ ] Component test proves both READY actions open the print page when no override handler is supplied.

## D2 · Daily Partial Teaser Cards And Rhythm

- [ ] `今日 AI 預備分析 · 5 件事` should render as five teaser cards, matching WAITING card grammar: tag left, weight pill right, serif body, quiet footer.
- [ ] PARTIAL hero copy is locked to the spec grammar: `本週 AI 命中 4 / 5。今天 有 5 件事 等你看。` (with existing app spacing allowed only if tests assert the phrase pieces).
- [ ] Preserve `data-testid="daily-partial-preview-list"` and list semantics so harness/tests stay stable, but visual class should become card/grid based.
- [ ] Keep PARTIAL user-started: do not auto-run analysis just because t0 data exists.
- [ ] Keep the black hero CTA row: `開始 AI 分析 →` and `看部位再決定`.
- [ ] Keep the conclusion beat `資料齊了，剩下的 是你的 8 分鐘。` and separate italic pullquote.
- [ ] Mobile should collapse teaser cards to one column and avoid the overlong stretched list feel.

Exit QA:

- [ ] Component test proves five teaser cards/listitems render.
- [ ] CSS/source test or DOM class assertion proves the partial preview is card/grid, not only divider rows.

## D3 · Daily Ready Bars And Stock Breakdown

- [ ] `HoldingsPerfBars` bar width must be `(|pct| / maxAbs) * 100%`, not capped at half width in JS.
- [ ] READY conclusion hero copy is locked to the spec fallback: `今天，半導體權值幫你扛住了一檔該賣的。`
- [ ] Performance row grid should match spec: `64px / 1fr / 64px`.
- [ ] Positive bars should grow from the left edge; negative bars should grow from the right edge. Remove the current center-axis visual if it makes bars read as a diverging chart.
- [ ] Stock breakdown stays defaulted to `今日異常`.
- [ ] Filter chips remain `[全部] [今日異常] [順風] [逆風]` with count badges.
- [ ] Filter counts should align to the canonical five-stock ready fixture: `全部 5`, `今日異常 2`, `順風 3`, `逆風 2`.
- [ ] Tone mapping must stay editorial: `順風` cta, `穩` bone/iron quiet, `熱/逆風` cta-soft, `危險` negative deep gray.
- [ ] The collapsed non-matching block should read like the screenshot/spec: `另外 N 檔` plus one quiet sentence and expand affordance.

Exit QA:

- [ ] Component test proves maxAbs-driven 100% bar width for the largest absolute mover.
- [ ] Component test proves the canonical five-stock fixture yields `5 / 2 / 3 / 2`.

## DR1 · Holding Drawer Shell, Actions, And Mobile Polish

- [ ] Desktop drawer remains right-side, full height, width `min(720px, 100vw)`, backdrop `rgba(11,18,14,0.4)`.
- [ ] Mobile drawer remains right-side full-screen `100vw`, not bottom sheet.
- [ ] Mobile animation should use 280ms while desktop remains 300ms.
- [ ] Mobile pillars grid stacks to one column per DRAWER-SPEC §5.2.
- [ ] Opening the drawer adds `body.drawer-open` and locks background scroll; every close path removes the class and restores previous body overflow.
- [ ] Close paths must cover top close button, backdrop click, Escape, and mobile downward drag.
- [ ] Mobile close button stays `✕`, 16px, touch target at least 44px.
- [ ] Drag handle remains 36 x 4px and downward drag closes.
- [ ] Bottom actions stay exactly three and in order: `產業新聞`, `技術線圖`, `編輯論述`.
- [ ] `產業新聞` should navigate to `/news` with enough URL state to represent the selected holding industry. `技術線圖` and `編輯論述` remain placeholders.
- [ ] No watchlist, instant order, share, favorite, delete, live quote, K-line section, or discussion feed.

Exit QA:

- [ ] Component test proves mobile panel animation uses the mobile duration branch.
- [ ] Component/source test proves mobile pillars are one column.
- [ ] Component test proves `body.drawer-open` lifecycle and scroll lock cleanup.
- [ ] Component test proves close button, backdrop, Escape, and mobile drag route to `onClose`.
- [ ] Component test proves `產業新聞` invokes a deterministic navigation target.
- [ ] Existing section-order and allowed-action tests still pass.

## DR2 · Holding Drawer Data Fallback Tightness

- [ ] Identity uses code/name/displayName and `industry · type`; warrant/ETF/stock labels must match DRAWER-SPEC.
- [ ] P&L uses signed money with `−` minus and two-decimal pct.
- [ ] Position grid always includes shares/market/cost/price and portfolio weight.
- [ ] Thesis fallback remains the spec sentence if no thesis exists.
- [ ] Pillars keep `事件 / 風險 / 基本面`; `risk` uses `--negative` deep gray, not bright red.
- [ ] Valuation for warrants should avoid fake target/coverage and show unavailable values.
- [ ] Freshness always shows 收盤價 / 法人 / 基本面 / 目標價.
- [ ] Recent shows ritual mentions, not news articles.
- [ ] Flow shows 5 bars and summary; if `institutionalFlow.total5d` exists, summary should prefer it over recomputing fallback series.

Exit QA:

- [ ] Component test covers warrant valuation unavailable fields.
- [ ] Component test covers `institutionalFlow.total5d` summary when supplied.

## N1 · News Stream View

- [ ] `/news` defaults to stream, not timeline.
- [ ] Section title keeps kicker `情報脈絡 · 04 / 28` and title `只挑跟你持倉有關的。`.
- [ ] Segmented control is inline pill with only `文字流` and `時間軸`; no underline indicator, icons, or sliding highlight.
- [ ] Stream renders the three v2 articles, not the retired beige information dashboard.
- [ ] Each article anatomy is fixed: ticker chips, time/source caps row, serif headline, body with max-width 720px.
- [ ] Stream body max width is 720px, not a wider leftover value.
- [ ] Up ticker chips use cta orange soft background; warn/down ticker chips use deep gray, not red.
- [ ] Stream articles use staggered `fade-up` entry with `data-delay={i}`, but no hover lift.
- [ ] Body copy stays factual and portfolio-linked; no alarmist words like `警告`, `立即`, or salesy `AI 神準`.

Exit QA:

- [ ] Component test proves default `newsView` is stream and lane pills are absent.
- [ ] Component/CSS test proves down ticker chip does not use red.
- [ ] Screenshot capture for `/news-stream` desktop/mobile passes.

## N2 · News Timeline, Lane Filters, Event Drawer

- [ ] Timeline is reachable via `newsView=timeline` and via the segmented control.
- [ ] Lane pills render only in timeline and include all 8 lanes plus `全部`, even when a lane has no current events.
- [ ] Lane colors match NEWS-PAGE-SPEC exactly, including red only for `signal`.
- [ ] Do not expose a ninth `other` lane in the canonical UI; unknown events should normalize into an existing v2 lane.
- [ ] Data-layer hard stop: remove `other` from `INFORMATION_TIMELINE_LANES` / EVENT_LANES-equivalent exports, and fallback unknown/legacy `other` events to `news`. UI-only hiding is insufficient.
- [ ] Desktop timeline keeps `gridTemplateColumns: 120px repeat(9, 140px)` and date range `-1` through `+7`.
- [ ] Today column is visually anchored with cta date treatment.
- [ ] NOW line contains label plus spec class aliases `.now-pulse` and `.now-sweep`; existing prefixed classes may remain only if the aliases are present too.
- [ ] NOW sweep animation duration is the spec 7s `cubic-bezier(.4,0,.6,1) infinite`, not a short generic shimmer.
- [ ] `prefers-reduced-motion: reduce` still keeps pulse alive at about 1s infinite and drops sweep to a single-shot animation.
- [ ] Past events render with opacity around `0.55`, not hidden.
- [ ] EventCard uses an `event-card` class and hover is limited to translateY(-1), background/border/shadow; no ripple or black-card flip.
- [ ] Mobile timeline switches to vertical day groups with sticky day headers; no horizontal grid squeezed into 390px.
- [ ] Lane filtering removes empty day groups without placeholder rows.
- [ ] Clicking an event opens EventDrawer with lane/time/ticker, headline/source, relevance paragraph, action suggestion, and optional related events.
- [ ] EventDrawer uses event-shaped data, not stock-shaped drawer payload.
- [ ] EventDrawer mobile layout follows the same side-drawer system as DRAWER-SPEC: right-side full-screen `100vw`, not an 86dvh bottom sheet. Concrete conflict anchor: replace `InformationEventDrawer.jsx` mobile `maxHeight: 86dvh` / `editorial-bottom-sheet-in` with the side drawer system used by `HoldingDetailPane`.

Exit QA:

- [ ] Component test proves timeline renders NOW pulse and sweep.
- [ ] Component/source test proves lane pills include all 8 spec lanes plus `全部`.
- [ ] Component/source test proves `INFORMATION_TIMELINE_LANES` has exactly 8 entries and no `other`.
- [ ] CSS/source or browser computed-style test proves NOW sweep is ~7s and pulse is ~1.8s, with reduced-motion overrides.
- [ ] Component test proves lane filter hides unrelated event groups.
- [ ] Component test proves clicking an event opens an event drawer with event title/source.
- [ ] Component test proves mobile EventDrawer is a right-side full-screen drawer, not a bottom sheet.
- [ ] Component test proves EventDrawer locks body scroll via `body.drawer-open` and restores it on cleanup.
- [ ] Screenshot capture for `/news-timeline` desktop/mobile passes.

## Q1 · Verification Checklist

- [ ] `npx vitest run tests/components/HoldingsTable.test.jsx tests/components/holdingsPanelChunk.test.jsx tests/components/DailyWaitingState.test.jsx tests/components/DailyPartialState.test.jsx tests/components/DailyReadyState.test.jsx tests/components/HoldingDetailPane.test.jsx tests/components/holdingDetailPane.layout.test.jsx tests/components/newsAnalysisPanel.test.jsx`
- [ ] Include / add focused tests for `HoldingsFilterChipBar` or its canonical caller, `DailyReportPanel`, `NewsPanel`, and event timeline behavior where a component-only test would miss routing/segmented-control integration.
- [ ] Add any new focused tests beside the edited components.
- [ ] `npm run lint -- --quiet` or targeted ESLint on edited files.
- [ ] `npm run typecheck`.
- [ ] `npm run typecheck:js-critical`.
- [ ] `npm run build`.
- [ ] Screenshot capture for `/holdings-list`, `/holdings-drawer`, `/daily-waiting`, `/daily-partial`, `/daily-ready`, `/news-stream`, `/news-timeline` desktop and mobile 390px.
- [ ] WebKit/iPhone Safari drawer verification: Playwright webkit with iPhone 14 Pro device profile or real device check must confirm no `100vh` cutoff and drawer bottom actions are reachable.
- [ ] Browser visual review against screenshots, ignoring stitched repeated footers.

## Q2 · Mutual Review Gate

- [ ] Codex self-review score must be `10/10` on spec coverage, conflict risk, testability, and deploy readiness.
- [ ] Claude CLI review must be read-only and score the checklist/diff. Any score below `10/10` produces another fix round.
- [ ] Rubric anchor · spec coverage 10/10: every explicit 05-05 spec must have either implementation, test, or documented non-scope reason.
- [ ] Rubric anchor · conflict risk 10/10: every shared write scope (`src/index.css`, `src/components/holdings/**`) must name exact selectors/files and have a post-section grep.
- [ ] Rubric anchor · testability 10/10: each mobile-only rule has either browser screenshot evidence or source-level lockdown plus a named browser follow-up.
- [ ] Rubric anchor · deploy readiness 10/10: PR/CI/merge/VM/deploy/rollback steps are explicit enough that the agent can execute them without user clicks.
- [ ] PR comment must include mutual QA summary and screenshot evidence.

## S1 · Agent-Driven PR / Deploy / Rollback

- [ ] Create PR with `/opt/homebrew/bin/gh pr create`; do not ask user to open it.
- [ ] Watch checks with `/opt/homebrew/bin/gh pr checks --watch`.
- [ ] Before merge, prepare bigstock sync brief if the branch needs manual VM mirror.
- [ ] Merge with `/opt/homebrew/bin/gh pr merge --merge --delete-branch`; never push directly to protected `main`.
- [ ] Wait for jcv-dev webhook auto-deploy to finish, then verify deployed SHA / health route.
- [ ] Run `VM_PROFILE=jcv-dev npm run verify:vm:fullstack`.
- [ ] Run the bigstock verification required by `CLAUDE.md` push rule: `VM_PROFILE=bigstock EXPECT_GCS_PRIMARY_COUNT=0 EXPECT_VERCEL_PRIMARY_COUNT=22 npm run verify:vm:fullstack` after manual sync, when applicable.
- [ ] Re-capture live screenshots after deploy for changed surfaces.
- [ ] Rollback plan: if VM verification or live screenshot parity fails, revert via PR or redeploy previous known-good SHA; do not hot-patch main directly.

## Initial Codex Self-Critique

Score: `9/10`

Why not 10 yet:

- The checklist is source-complete, but Claude CLI still needs to challenge it for missed details.
- The largest ambiguity is DAILY-PAGE-SPEC saying both READY buttons open the print page while current product props distinguish preview/export. The implementation must preserve app flexibility but make the default behavior match the spec.
- The old audit file has stale drawer notes, so this new checklist must explicitly override them before implementation.

## Codex Self-Critique R2

Score: `10/10` pending Claude CLI review.

Fix applied:

- Added D0 as a dedicated WAITING lockdown section. R1 wrongly relied on "daily page" coverage through shared controls plus partial/ready work, which could let the waiting accountability/teaser/action row drift untested.
- Corrected D3 bar behavior after reviewing the current capture against DAILY-PAGE-SPEC §6.1: bars are edge-origin (`positive left`, `negative right`), not center-axis divergence.

Remaining external gate:

- Claude CLI review is still required before coding.

## Codex Self-Critique R3 · Scope Expansion

Score: `9/10` pending Claude CLI review.

Why not 10 yet:

- User added `HOLDINGS-PAGE-SPEC.md` and `NEWS-PAGE-SPEC.md`; checklist now covers all four pages, but Claude must challenge whether H0/H1/N1/N2 are sufficiently specific before coding.
- Holdings and drawer both touch `src/components/holdings/**` and `src/index.css`, so implementation must remain sequential. Do not parallelize workers across those write scopes.
- News spec includes EventDrawer; older screenshot checklist deferred event drawer. The new NEWS-PAGE-SPEC wins, but Claude should verify whether existing event drawer coverage is enough or requires a separate implementation substep.

Fixes applied:

- Added holdings list IA/filter/default accordion and row animation/mobile-density sections.
- Renamed drawer sections to `DR1/DR2` so holdings-list work does not conflict with drawer work.
- Added news stream and timeline/event-drawer sections.
- Expanded verification to include holdings-list and news stream/timeline screenshot captures.

## Codex Self-Critique R4 · Current Implementation Diff Pass

Score: `10/10` pending Claude CLI review.

Fixes applied after comparing the checklist to current source:

- Added the row-level action-button conflict: HOLDINGS-PAGE-SPEC opens the drawer from the expanded `展開完整詳情 →` CTA, while current code has an extra row `詳情/↗` button that must be removed or hidden from the canonical surface.
- Added the canonical filter surface constraint: no advanced filter drawer or saved-filter controls in the 05-05 holdings page.
- Added News timeline hardening: all 8 lane pills must render, `other` must not appear as a ninth canonical lane, NOW needs the spec class aliases plus 7s sweep timing, and EventDrawer mobile must be side-drawer rather than bottom sheet.
- Added stream/body details that current code can drift on: 720px reading width and staggered `fade-up` with `data-delay`.

Remaining external gate:

- Claude CLI must still independently score this checklist. Any score below `10/10` means another checklist round before implementation.

## Claude CLI Review R2 · 2026-05-10

Verdict: `NO-GO`

Scores:

- Spec coverage: `9/10`
- Conflict risk: `8/10`
- Testability: `9/10`
- Deploy readiness: `9/10`

Blocking fixes required:

- Split `.fade-up` so the global holdings/daily utility remains transform-only; news stream must use a dedicated opacity fade.
- Run iPhone WebKit drawer verification for holdings drawer and news EventDrawer.

Should-fix items:

- Guard holdings row keyboard bubbling from nested buttons.
- Guard the dead `onCollapseAll` footer fallback.
- Add a warn ticker color assertion.
- Run lint before claiming Q1 complete.

## Codex Remediation R5 · Post-R2

Score: `10/10` pending Claude CLI confirmation.

Fixes applied:

- Restored `.fade-up` to transform-only and moved news stream opacity animation to `.news-stream-fade-up`.
- Added regression tests for the global fade-up contract and warn ticker color.
- Added a row keydown target guard and a lockdown test for nested action keyboard input.
- Guarded the legacy footer fallback so it cannot render a no-op `全部摺疊` button.
- Ran lint, typecheck, critical JS typecheck, build, focused vitest, 10-file vitest suite, Chromium smoke, and clean iPhone WebKit drawer verification.

## Claude CLI Review R3 · 2026-05-10

Verdict: `GO`

Scores:

- Spec coverage: `10/10`
- Conflict risk: `10/10`
- Testability: `10/10`
- Deploy readiness: `10/10`

Evidence accepted:

- `src/index.css` keeps `.fade-up` transform-only and adds dedicated `news-stream-fade-up`.
- `tests/components/newsAnalysisPanel.test.jsx` locks the fade-up and warn ticker contracts.
- `tests/components/HoldingsTable.test.jsx` locks nested action keyboard behavior.
- Clean WebKit iPhone metrics confirm holdings drawer and news EventDrawer are full-height, scrollable, body-locked, and not bottom sheets.
- Local verification passed: `npm run lint -- --quiet`, `npm run typecheck`, `npm run typecheck:js-critical`, `npm run build`, 10-file vitest suite, and Chromium smoke.

## Post-R3 Backstop · Stale R2 Findings Rechecked

Verdict before fixes: `NO-GO`

Findings that still existed after R3 and were fixed:

- Removed 20 stale `holding-open-detail-*` assumptions by migrating the targeted Playwright flows to `holding-expanded-detail-*` for drawer open and `holding-row-*` for row visibility.
- Updated `tests/components/holdingsPanel.test.jsx` so the canonical filter bar expects no legacy expand/search/saved-filter controls.
- Deleted dead holdings CSS selectors: `.holdings-canonical-trend`, `.holdings-canonical-trend-arrow`, and `.holdings-canonical-row-detail-button:hover`.
- Added `aria-label="排序"` to the canonical holdings sort select.
- Guarded drawer industry-news routing so no-industry holdings omit `industry=` instead of falling back to ticker/kicker text.
- Added lockdown tests for default-row manual collapse intent and chevron 90-degree rotation.

Verification after fixes:

- `npx vitest run tests/components/holdingsPanel.test.jsx tests/components/HoldingsTable.test.jsx tests/components/holdingsPanelChunk.test.jsx tests/components/HoldingDetailPane.test.jsx tests/components/holdingDetailPane.layout.test.jsx tests/components/DailyWaitingState.test.jsx tests/components/DailyPartialState.test.jsx tests/components/DailyReadyState.test.jsx tests/components/DailyRitualCommon.test.jsx tests/components/dailyRitual.test.jsx tests/components/newsAnalysisPanel.test.jsx` → 11 files, 153 tests passed.
- `PORTFOLIO_BASE_URL=http://127.0.0.1:3002/ npx playwright test tests/e2e/holdingDetailPane.spec.mjs tests/e2e/holdingsIntentFilter.spec.mjs --project=chromium --reporter=line` → 12 passed.
- `npm run lint -- --quiet`, `npm run typecheck`, `npm run typecheck:js-critical`, `npm run build`, and targeted ESLint for the two edited e2e specs all passed.
- `rg` confirmed no remaining `holding-open-detail-*`, `.holdings-canonical-trend`, or `.holdings-canonical-row-detail-button` references in `tests` or `src`.
