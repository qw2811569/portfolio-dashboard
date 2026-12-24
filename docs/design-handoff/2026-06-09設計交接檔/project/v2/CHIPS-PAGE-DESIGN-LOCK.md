# CHIPS · 籌碼 視覺契約 · LOCK v2.1

**Authority**: NEW canonical bundle `MLQPq0Mb9HAaqEtvljhmGA` · `.tmp/chips-design-v2/untitled/project/v2/chips.jsx` (399 lines) 🜕 **此路徑未進版控且已不存在；tracked bundle 的 `docs/design-handoff/2026-06-09設計交接檔/project/v2/chips.jsx` 是 511 行，不是同一份**——封印當下的 canonical render 無法從 repo 復原，見本檔頂端註記 · supersedes the v1 layout shipped in PR #429/#430.
**Last reconciled**: 2026-06-11 by Claude against the redesign bundle (chats/chat6.md: 「圖表全面 editorial 化」)；2026-10-09(Fri) by Codex（#1292 PR-L：契約 5.1 的 TDCC-only／core 缺口計數與文案目標，待 PR-F2 落地）；2026-10-10(Sat) by Claude（#1318：desktop 評語欄 56px→92px、mobile 維持 64px 且「推估」折到字下、評語字不拆行，待 UI PR 落地）；2026-10-15(Thu) by Claude（#1338：契約 2 規則 6 的「交易日」句加日曆確定性條件——缺日不在 producer 日曆確定範圍內時，改走既有「本期資料完整度未確認」，不新增文案；待 UI PR 落地）
**#1296 reconciliation**: 2026-10-10(Sat) · Codex Round 2 responding to Claude Round 1 S1–S4; PR-L candidate only. Same-day attempt disclosure, section-owned dates and retained-inventory boundary are specified below; writer/reader/UI delivery remains PR-W/R/U.
**#1385 reconciliation**: 2026-10-15(Thu) · PR-L (docs-only, lock-first): 契約 1「兩個日期」core section day = newest day-complete owning day, 契約 5.1 `dayLagCount` footnote, new 契約 5.2 row day marker, 契約 8.1 rule 3 marker by trading-day lag vs expected close. Owner ruling Q1 = B / Q2 = B. Reader / winner / UI delivery remains PR-W / PR-1 / PR-C'.
**#1127 reconciliation**: 2026-10-16(Fri) · Codex, LOCK-first only, per [owner ruling A](https://github.com/qw2811569/portfolio-dashboard/issues/1127#issuecomment-6208893181). The [post-close freshness contract](../../../../decisions/2026-06-14-post-close-data-freshness-contract.md) R3 / R4 / R6 applies to CHIPS without exception: disclose the owning data date and actual fallback state; a missing current-period update uses available verified history, not a waiting/empty state. Only confirmed zero verified history in the retained authority for the relevant section uses tier 3 no-history copy; a failed request/read or missing current-period update alone never proves zero history. Stale/degraded badges and tier 3 copy MUST NOT promise a future successful update or connection. A next scheduled check may be shown only from source-provided schedule information with its timer receipt; a scheduled attempt is not evidence that missing data will arrive. UI copy, fidelity witnesses and exception removal belong to the subsequent code PR after this LOCK lands.
**#1516 reconciliation**: 2026-10-24(Sat) · Codex, LOCK-first only: 契約 2 規則 6 明列 `upstream_error` →「抓取失敗」；契約 6 的 §1 lead 改述「近 5 個交易日」，保留現行上市市場口徑。只修缺日原因分類與這一段窗口文案；其餘 hero／tier 2／tier 3 的「本週」仍是同類窗口語意殘餘，與其他已知 failure-code 缺口追蹤於 [#1525](https://github.com/qw2811569/portfolio-dashboard/issues/1525)，本包不修、不認可為正確文案。真正週更的 TDCC 契約維持原語意。UI、component／fidelity、mutation 與 375px／1280px 真瀏覽器驗收待本 LOCK 合併後的獨立 code PR；本包不宣稱 #1516 已修復。
**#1525 reconciliation**: 2026-11-10(Tue) · Codex, LOCK-only candidate：契約 2 規則 6 以 production throw-site → drop reason → consumer 證據規定已知失敗／合法 unavailable／未知碼三分類，保留 calendar certainty；§1 hero 的 kicker、highlight、live body、tier 2 body 與 tier 3 headline 統一「近 5 個交易日」窗口，TDCC 週更不變。此行承接上一行所列 #1525 殘餘；上一行的「本包不修」指歷史 #1516 包。只修契約與封印，不宣稱 UI 已落地。Claude 雙簽與獨立 LOCK PR 合併仍待完成，code PR 須待 LOCK 合併後另行施工，包含分類／跨週測試、獨立還原 RED 及 375px／1280px 真瀏覽器驗收。
**#884 reconciliation**: 2026-10-24(Sat) · Codex，LOCK-only candidate，依 [issue 本人裁決](https://github.com/qw2811569/portfolio-dashboard/issues/884)：導覽列與頁首的正式頁名統一「籌碼」，分析術語「基本面／技術面／籌碼面」保留。契約 0 與契約 6 的頁名修訂須先合併；契約 6 移除舊 `MM / DD 盤後更新` 日期樣板，依 R3 改由 `<AsOfLabel>` 與契約 0／1／8.1 決定 owning date 揭露。UI、gate 與驗收在後續 code PR 交付，本 PR 不代表 #884 已修完。
**A-minus reconciliation**: 2026-07-26 · `docs/decisions/2026-07-25-chips-mock-vs-unavailable.md` (ACCEPTED). The canonical mock remains design authority for explicit demo mode; the production honesty override below is authoritative for live/LKG/unavailable rendering.
**Test**: `tests/design-fidelity/chips.test.jsx`
**UI PR checklist (mandatory blast radius)**: update and run both `tests/design-fidelity/chips.test.jsx` (remove the B13b skip) and `tests/components/chips/ChipsPanel.test.jsx` (replace the old production-mock expectations) in the UI PR.
**Why v2.1**: User said 2026-06-11「我在 claude design 改版了籌碼那一頁」 + 4 screenshots — the prior v1 ChipsPanel must be rewritten.

---

## 必過的視覺契約

### 契約 0 · 正式頁名「籌碼」（#884；待後續 code PR 落地）

**Authority**: [#884 本人裁決](https://github.com/qw2811569/portfolio-dashboard/issues/884)（2026-10-24(Sat)）原文：

> 導覽列與頁首正式頁名統一用「籌碼」（不用「籌碼面」）；基本面／技術面／籌碼面的分析術語保留。

1. **同一頁只有一個正式頁名**：導覽、全局搜尋目的地、面板／頁首的頁名、該頁 ErrorBoundary 標題與面板 Suspense loading 的無障礙名稱（`aria-label`），均使用 `src/lib/navigationTabs.js` 的 `CHIPS_NAV_LABEL`（「籌碼」）。`research` panel/tab key 與既有 `/chips` 路由不因改名而更動。NAV 入口依 [NAV / HEADER LOCK 契約 1](./NAV-HEADER-DESIGN-LOCK.md#契約-1--單一-tab-authority)；頁名規則只在本契約維護。
2. **§1 kicker 的頁名前綴**：`[data-testid="chips-panel"]` 內 `#chips-section-1-heading` 所屬 `.daily-ritual-section-title` 的 `.daily-ritual-section-kicker`，頁名必須取自 `CHIPS_NAV_LABEL`，不手打字面值。按**實際可呈現日期與徽章**驗三種狀態：(a) 有可呈現 owning date →「籌碼 · 截至 M/D…」，日期仍由共用 `<AsOfLabel>` 依契約 1／8.1 產出；(b) 沒有可呈現日期，但依既有規則應顯示 degraded／stale badge → 頁名文字為「籌碼」、不帶 `·`，同一 kicker 保留依契約 8.1 應顯示的 badge 與 rule 4 的日期揭露（badge 日期不可得時為「資料日期未確認」）；(c) 沒有可呈現日期且無 badge → 頁名文字為「籌碼」、不帶 `·`。stale 且無可呈現日期（含路由日期為 null）歸 (b)：契約 8.1 rule 2 已要求 stale badge，rule 4 已規定日期不可得時揭露「資料日期未確認」；無可呈現日期時現行 ChipsPanel 分支僅納入 degraded，stale badge 可能隨日期一起消失，後續 code PR 須對齊 8.1 並以 fixture 驗證，這是既有規則的落實，不是新觸發條件。日期字串存在但無法解析也歸入 (b)／(c)，不得讓 `<AsOfLabel>` 的 null 回傳連頁名一起消失。這是頁名呈現契約，不新增徽章觸發條件或改動契約 8.1 的優先序。本次只修頁名；R1–R6、契約 1／8.1 的日期來源、fallback／degraded 誠實揭露仍有效，沒有日期不能補今天或冒充滿足 R3。
3. **頁名與分析術語分開判定**：「基本面／技術面／籌碼面」等分析分類，以及 `analysisFramework.js`、知識庫內真正在講分析面向的「籌碼面」，保留原詞；不得全域取代。`錢往哪裡跑。` 等 editorial title、`持倉籌碼` 等區段名也不改成頁名。
4. **後續 code PR 的驗收邊界**：現有 `check:chips-navigation-copy` 的 canonical 頁名消費者檢查只監看已列出的四個 consumer；它另有舊導覽文案掃描，但不證明頁名概念全覆蓋。後續 PR 須宣告 user-facing source 掃描範圍、可偵測的字串形式與限制，對合法 domain 用途建立精確位置＋理由 allowlist。至少須擋下：(i) 掃描範圍內 allowlist 以外的「籌碼面」；(ii) `src/lib/navigationTabs.js` 以外的 user-facing JS／JSX 硬寫精確頁名，形式至少涵蓋 `'籌碼'`、`'籌碼 ·'` 及等價的雙引號、template literal、JSX text，即使從未 import `navigationTabs.js` 也要擋下。`持倉籌碼`、`籌碼焦點` 等複合區段名不屬精確頁名；JSON tags 等資料用途須明列排除範圍或精確 allowlist，不可用資料例外豁免同檔頁名。其他拼接／動態形式的限制也須明列，不得宣稱未驗證的全形式覆蓋。不得只在 `CANONICAL_CONSUMERS` 再加目前已知檔案便宣稱完成。
5. **後續 code PR 的驗證**：頁名相關 fidelity／component 測試要逐一涵蓋規則 2 的 (a)(b)(c)，包含 degraded 無日期、日期字串無法解析的情況，並保留徽章與 R1–R6 揭露斷言；另驗 ErrorBoundary、Suspense loading 的 `aria-label`、導覽／搜尋目的地均使用正式頁名。Mutation 必須證明：新增未 import canonical 的 user-facing surface，硬寫舊頁名或現行精確頁名都會變紅；將 AppPanels／ChipsPanel 的頁名改回字面值也會變紅；合法分析術語仍通過。既有 `tests/design-fidelity/chips-disclosure.test.jsx`、`tests/integration/chipsRouteAlias.integration.test.jsx` 的舊頁名斷言也要對齊，loading 結束後同時正向斷言新頁名、負向斷言不含舊頁名。另在真瀏覽器 375px（僅 `http://127.0.0.1:<port>`）核對頁名一致與原日期／fallback 揭露。LOCK PR 不交付這些 runtime 或 gate 證據，也不關閉 #884。

### 契約 1 · §1 資金光譜 (FlowSpine, NOT 2-column lists)

**Source**: canonical chips.jsx:116-156 (`FlowSpineRow` + `FlowSpineChart`); chats/chat6.md「兩排細條改成一條資金光譜（diverging bar）」

**Mode scope**: the diagram and directional visual rules below apply only when
verified rows exist (tier 1 / tier 2) or in explicit demo mode (tier 4). They
MUST NOT be used as the production unavailable presentation (tier 3).

**Spec**:

```
┌──────────────────────────────────────────────────────────────┐
│ ← 資金流出           單位 · 億元              資金流入 →      │ (caps row)
│                          │                                    │
│         流出 sectors          ▌                                │
│ −47億 ░░░░░░│       散熱  ●  │████████████████████ +86億        │
│           ▌  重電  ●         │██████████ +54億                  │
│           ▌  記憶體 ●        │████████ +41億                    │
│           ▌  CCL/PCB ●       │██████ +28億                      │
│ −9億 ░░░│  食品                                                │
│         │                                                      │
└──────────────────────────────────────────────────────────────┘
```

**Hard rules**:

1. **單軸 NOT 雙欄** — `data-testid="chips-flow-spine"` must contain ONE chart `data-testid="chips-flow-chart"` with N rows. **PROHIBITED**: two `chips-flow-col` divs.
2. **Sorted desc by `amt`** — biggest inflow at top, biggest outflow at bottom (per `chips.jsx:142 sort((a, b) => b.amt - a.amt)`).
3. **Diverging bar layout per row** — each `chips-flow-row` is a flex of `chips-flow-half-left` + `chips-flow-half-right`. Inflows: `label | bar+num` (bar grows right). Outflows: `num+bar | label` (bar grows left).
4. **Hatched stripe pattern on outflow bars** — `background-image: repeating-linear-gradient(135deg, rgba(60,60,60,0.6) 0px, rgba(60,60,60,0.6) 1.5px, transparent 1.5px, transparent 5px)`. Per `chips.jsx:112` `OUT_STRIPE`. Solid orange `var(--cta)` for inflow bars.
5. **持倉 dot** — `held: true` rows show a 6px round orange dot BEFORE the sector label (inflow side) or AFTER bar (outflow side, on label half). Selector: `[data-flow-held="true"]`.
6. **Bar width** — `Math.max(7, |amt|/max * 80)%` so even small bars are still visible.
7. **Header row — but only when verified rows exist** — `ChipFlowSpine`
   actually renders at least one row that passed the provenance gate before
   showing `← 資金流出` (caps `var(--iron)`) / `單位 · 億元` (caps
   `var(--ink)`) / `資金流入 →` (caps `var(--cta)`). Production unavailable
   MUST NOT render `ChipFlowSpine` or this header row; the text, position and
   cta/iron colors are directional claims.
8. **Production provenance gate** — when `isDemo !== true`, `ChipFlowSpine`
   may receive only `sectorFlow.rows` with verified provenance/as-of. If
   neither verified live nor verified fallback/LKG rows exist, MUST render
   `[data-testid="chips-flow-unavailable"]`, MUST NOT pass `CHIP_FLOW` into a
   production `ChipFlowSpine`, and the DOM MUST NOT contain a concrete fixture
   sector, `[data-flow-amt]`, or `±N億`.
9. **Demo exception** — the complete `CHIP_FLOW` fixture is allowed only when
   `isDemo === true` / explicit design-review mode, with
   `[data-testid="chips-flow-source-mock"]` containing「示意資料」.

**#1296 · attempt / data / overlay disclosure（Claude Round 1 定案）**:

- `sectorFlow.provenance.buildResult` describes the build of the displayed rows;
  `sectorFlowSource` is persisted on each owning snapshot day. The API/UI
  `latestAttempt` reads the **request snapshot day** sibling, even when selected
  rows belong to an older day; never borrow the selected data day's attempt
  to certify the request day's latest update.
  A failed / empty / skipped attempt never replaces verified rows or their build
  lineage. Reusing same-day rows after a failed / empty / skipped / unconfirmed
  latest update is tier 2 degraded, even when the owning day equals the request
  day; age alone cannot certify a successful latest update.
- `[data-testid="chips-flow-attempt-note"]`, `role="status"`, renders **before**
  the spine and coexists with `chips-flow-source-lkg` and
  `chips-flow-coverage-note`; none may overwrite another. Fixed safe copy:
  - failed：「本次更新失敗，顯示最近一次成功的資料。」
  - empty：「本次沒有可顯示的結果，顯示最近一次成功的資料。」
  - skipped：「本次未完成更新，顯示最近一次成功的資料。」
  - attempt 狀態未確認（invalid／讀取障礙）：「本次更新狀態未確認，顯示最近一次成功的資料。」
  - 窗口完整度 unknown 的新 build 不出 attempt note，只走既有 coverage note「本期資料完整度未確認」。
- The note applies when verified rows are being served with the indicated
  attempt outcome. Without verified rows, use the tier 3 branch below, never a
  sentence claiming that the page is displaying a successful result.
- **不加 `chips-flow-attempt-time`、不顯示 build time。** Attempt/build timestamps
  stay in API metadata for debugging; they never replace the owning data date.
- 兩個日期：sector own day ≠ core day 時，spine 附近「資金光譜 · 截至 X/XX」、
  §3「持倉籌碼 · 截至 Y/YY」，共用 `<AsOfLabel>`；same-day degrade 不出「停在前一交易日」。
  X/XX belongs to the displayed sector rows. Y/YY is the core section day
  (`provenance.resolvedTradingDay`): the newest owning day among the served
  core holdings rows, each of which is day-complete on its own owning day
  under `docs/decisions/2026-10-15-chips-day-complete-authority.md`, whether
  read from that day's snapshot, an older snapshot, a live build, or a
  previous-trading-day live re-target (`meta.snapshotDate` may be null). Y/YY
  is never the request bound `date`, a snapshot key by itself, a write time or
  a file's existence. Rows are not held back to share a day. A served row
  whose owning day is older than Y/YY renders the row day marker (契約 5.2);
  it is never hidden, relabelled, or shown under Y/YY without that marker. A
  requested code with no day-complete row inside the bounded search renders
  the existing row-level incomplete state (契約 5.1) and never zero-history
  copy. Neither date replaces the conditional TDCC week `meta.bigAsOf` in
  契約 6. Every fallback marker compares the displayed own day with the
  canonical expected close of the request bound
  (`resolveLastTradingDayKey(date)`) by trading-day lag: lag 0 → no marker;
  lag 1 →「停在前一交易日」; lag ≥ 2 →「資料停在 N 個交易日前」. This holds for
  trading and non-trading request bounds alike.
- tier3 兩種要分開文案：確認零 verified 歷史沿用既有 LOCK copy；
  讀取 unknown 改「資金光譜暫時無法讀取。」不暗示從未接通。
  The unknown branch keeps the black anchor and the same forbidden directional
  shell/stat selectors; its lead/headline/body MUST NOT reuse claims that data
  has never been connected or that verified history is confirmed absent.
- overlay exact shape `{status, unresolvedCodes, mappingSource, errors}`：
  overlay 錯不讓 market tier1 變 tier2。Unknown / incomplete mapping cannot
  certify a held-sector hero; remove unavailable held dots/stat without hiding
  verified market rows or turning unresolved codes into a confirmed zero.
- 375px：note 是單段文字自然換行；PR-U 的真瀏覽器驗收要量它不壓到 spine、
  無橫捲（沿 #1318 的「繪出範圍」量法，不用 scrollWidth）。

**Selector + 期望值**:

| A-minus tier                                                           | Required selectors / values                                                                                                                                                       | Forbidden selectors / values                                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tier 1 · verified live                                                 | `[data-testid="chips-flow-spine"]` contains the actual current `sectorFlow.rows`; header row and exact source-derived `N億` values render.                                        | `chips-flow-source-mock` and any design-fixture substitution.                                                                                                                                                                          |
| tier 2 · verified fallback/LKG（含 degraded source）                   | `[data-testid="chips-flow-spine"]` contains the actual verified rows (including same-day reused rows); visible disclosure contains `截至 X/XX` plus fallback/degraded provenance. | `CHIP_FLOW`, optimistic current-period claims, or a mock marker; same-day tier 2 also forbids「前期」「歷史」in hero／source label; a candidate whose own day is after the request day (or not a valid trading-day key) is not tier 2. |
| tier 3 · zero verified rows（confirmed history in retained authority） | `[data-testid="chips-flow-unavailable"]` with「市場級資金流暫無可驗證資料。」                                                                                                     | `chips-flow-spine`, `chips-flow-row`, the directional header, `[data-flow-amt]`, concrete `N億`, fixed sector ranking/direction, and「示意資料」.                                                                                      |
| tier 3 · history unknown                                               | `[data-testid="chips-flow-unavailable"]` with「資金光譜暫時無法讀取。」; retain the black neutral anchor.                                                                         | Same forbidden directional/fixture selectors as tier 3; claims that history is zero or has never been connected.                                                                                                                       |
| tier 4 · explicit demo                                                 | `chips-flow-spine` + the full locked fixture, and `chips-flow-source-mock` contains「示意資料」.                                                                                  | Demo without disclosure.                                                                                                                                                                                                               |

### 契約 2 · §1 Ink hero with provenance-gated held-sector stat

**Source**: chips.jsx:335-357

**Mode scope**: the canonical two-column hero and large stat apply to verified
live `heldHero.total > 0` or explicit demo only. Tier 2 neutral and tier 3
unavailable heroes keep the black editorial box but use a full-width
single-column layout with no directional shell or stat slot.

**Spec (verified live stat / explicit demo)**: black `var(--ink)` rounded box
(radius 14, padding 32/36/36), 2-column grid `minmax(0,1fr) auto`:

- Left column:
  - Top row: 6px round cta dot + caps「近 5 個交易日判讀」(opacity 0.55 bone-soft)
  - Serif headline `clamp(32px, 3.4vw, 48px)` line-height 1.18 letter-spacing -0.025em:
    `<span color=cta>{highlight}</span>，<br/>{remainder}。`
  - Body 14px opacity 0.65: 動態敘述用戶持倉族群的流向。同一窗口的 live body
    使用「你的 {total} 個持倉族群近 5 個交易日都在上市資金流入側。」或
    「你的 {total} 個持倉族群中，有 {inflow} 個近 5 個交易日在上市資金流入側。」
    作為首句，後接既有橘點說明；數值與分支條件不變。
- Right column (text-align right):
  - HUGE num `clamp(56px, 6vw, 96px)` line-height 1 letter-spacing -0.04em:
    `<span color=cta>{inflow}</span><span opacity=0.35>/{total}</span>`
  - Caps below: `持倉族群在流入側`

**Window copy / narrow viewport（#1525；待 code PR）**: §1 的 lead、hero、
coverage 與表格中的期間均指 producer 的同一 trailing 5 候選交易日窗口，
可跨週，不是曆週；已服務 rows 的窗口以其 own day 為準，不因請求日改寫。
缺日與 calendar uncertainty 仍由規則 6 揭露，固定窗口名稱不認證五天都有資料，
也不把日曆 unknown 變成已確認交易日。現行 tier 1 零值中性分支的 headline
「本週產業資金流為零，持倉族群方向不延伸。」改為
「近 5 個交易日產業資金流為零，持倉族群方向不延伸。」；只改窗口字樣，
不更動該分支的零值判定、body、tier 或 shell/stat 條件。
Tier 3 的 headline 仍只在既有 confirmed-zero
history 分支使用，history unknown 沿用 #1296 文案。
375px 若 kicker「近 5 個交易日判讀」與來源註記放不下，可自然換行並讓來源註記
另起一行；不得裁切、省略成「本週」、縮小既有字級或擠出 hero。375px／1280px
真瀏覽器須在字型載入後量測文字繪出範圍與相鄰元素不重疊；jsdom 字串測試不證明
版面可容納。此窗口用語不套到契約 6 的 TDCC 週更「本週／本期」。

**Live headline + stat conditional template**: headline and stat MUST derive
from verified live `heldHero = { inflow, total }`; they cannot be fixed.

| verified live `heldHero` condition      | highlight             | remainder            | stat expectation                                                                |
| --------------------------------------- | --------------------- | -------------------- | ------------------------------------------------------------------------------- |
| `total === 0`（無持倉族群對應產業）     | 近 5 個交易日主力資金 | 攤在下方光譜上       | no stat/caption slot; body says「無可計算的持倉族群」and MUST NOT render `0/0`. |
| `inflow === total`（全在流入側）        | 主流還沒換邊          | 錢還在你的場子裡     | `{inflow}/{total}` +「持倉族群在流入側」.                                       |
| `inflow * 2 > total`（過半流入）        | 多數持倉仍在流入側    | 但資金開始分流       | `{inflow}/{total}` +「持倉族群在流入側」.                                       |
| `inflow * 2 <= total`（半數或以下流入） | 持倉資金出現分歧      | 部分族群的錢正在離開 | `{inflow}/{total}` +「持倉族群在流入側」.                                       |

**Hard rules · A-minus state matrix**:

1. **tier 1 · verified live rows** — render the actual current rows and a
   live-derived hero. Only verified live `heldHero.total > 0` renders the right
   stat/caption slot. `heldHero == null` keeps the real spine but switches the
   hero to neutral unavailable copy, with no stat/caption and no mock fallback.
   A totals-only portfolio also keeps the real spine and gets the neutral hero, but the copy says
   the portfolio is totals-only; it MUST NOT say the holdings data is missing.
2. **tier 2 · verified fallback/LKG rows（including degraded source）** —
   render the actual verified rows (historical or same-day reused) with visible `截至 X/XX` and
   fallback/degraded provenance. The hero MUST use non-optimistic neutral copy;
   it MUST NOT render the stat/caption slot or「持倉族群在流入側」. If market rows
   came from another portfolio, recompute held dots / `heldHero` from the
   current holdings; if that is impossible, remove the portfolio overlay.
   **Tier 2 hero／source copy is chosen by the displayed sector rows' own day vs
   the request snapshot day**（#1296 PR-U；PR-L made same-day reuse a visible tier 2）：
   - **Older day**（sector own day before the request day）— headline
     「目前顯示前期資金流，持倉族群方向暫不延伸。」, body
     「這是可驗證的歷史產業資金流，非即時；不將前期資料解讀為本期近 5 個交易日的持倉方向。」,
     source label「可驗證歷史資料 · 前期資料」（degraded source:「可驗證歷史資料 · 降級來源」）.
   - **Same day**（sector own day equals the request day — date equality is the only
     condition, whatever the latest attempt outcome. Examples: today's verified rows
     reused after a failed / empty / skipped / unconfirmed latest attempt; or a
     successful attempt still served as tier 2 because storage is degraded, the
     response is not live, or the core day differs）— headline
     「目前顯示可驗證資金流，持倉族群方向暫不延伸。」, body
     「保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。」, source label
     「可驗證資料」. Same-day hero and source labels MUST NOT contain「前期」or「歷史」.
     The attempt note above appears only for its own non-success outcomes; it is not
     extended to successful attempts.
   - **Source-label suffix is bound to the displayed sector section's own
     provenance**, never to the effective tier or the whole response: own status
     `degraded` →「 · 降級來源」(older day:「可驗證歷史資料 · 降級來源」; same day:
     「可驗證資料 · 降級來源」). Same-day own status `fallback`: when the core day
     is valid and differs, the visible fallback disclosure is the two `<AsOfLabel>` dates
     (「資金光譜 · 截至 X/XX」vs §3「持倉籌碼 · 截至 Y/YY」, already locked above); when
     both days are equal, or the core day is missing / cannot be displayed (so the
     second `<AsOfLabel>` does not render), the source label is「可驗證資料 · 備援來源」.
   - **Sector own day after the request day, or either date missing / not a valid
     trading-day key**: the candidate is not certified for this request. It MUST NOT
     render as tier 2; use the next valid candidate, otherwise the tier 3
     history-unknown branch (「資金光譜暫時無法讀取。」).
3. **tier 3 · production unavailable（zero verified rows）** — the following
   no-history copy is only for confirmed zero verified history in the retained
   authority. History unknown uses the #1296 copy above with the same black
   anchor and forbidden shell/stat selectors. Preserve §1
   order and `[data-testid="chips-ink-hero"]` as a black editorial anchor.
   The flow region MUST render `[data-testid="chips-flow-unavailable"]`
   with「市場級資金流暫無可驗證資料。」.
   The hero headline is「近 5 個交易日資金流暫無可驗證資料。」,
   its body is「目前沒有可驗證的產業資金流；不以示意數字代替。」, and
   the content is full-width single-column. MUST remove `ChipFlowSpine`, the
   directional header, CTA dot,「近 5 個交易日判讀」, orange directional highlight,
   the entire right stat/caption slot, `CHIP_FLOW`, concrete `±N億`, fixed
   sector ranking/direction, fixed「主流還沒換邊 / 錢還在你的場子裡」,
   `4/4`, and「持倉族群在流入側」. MUST NOT leave `—/—`.
4. **tier 4 · explicit demo** — only `isDemo === true` may render the complete
   locked mock headline/stat/flow. Both mock regions require visible「示意資料」
   disclosure; the hero may retain locked `4/4`.
5. **Production fixture boundary** — when `isDemo !== true`, production MUST
   never inject `CHIP_FLOW` or `CHIP_WEEKLY_VERDICT`. Loading, rejected fetch,
   invalid rows, history read error and no-history MUST NOT inject a design
   fixture. If verified rows remain available, render tier 2 with the appropriate
   attempt/source disclosure; otherwise use the correct tier 3 zero/unknown
   branch. A rejected latest attempt alone never invalidates reusable rows.
6. **Window completeness is a SECOND axis（2026-08-30）** — tier reflects the
   rows' data date AND latest-update/source state (including same-day degraded
   reuse); it says nothing about whether the window that produced them was whole. The builder publishes both facts (`sectorFlow.provenance.coverage.mode`
   and `.contributingDates`; the resolver merges its `tier` onto the same object).
   - **Both** tier 1 and tier 2 read completeness. A walked-back window can ALSO
     be missing a day, and「前期資料」does not say that. The two claims render as
     two elements (`chips-flow-source-lkg` + `chips-flow-coverage-note`) so
     neither can overwrite the other.
   - An incomplete window is **never** demoted to tier 2 — demotion swaps an
     honest「少一天」for a false「前期資料」.
   - `coverage.mode` ABSENT is **unknown, not full**. The builder has emitted it
     since its first commit, so absence is a contract violation; the note says
     「本期資料完整度未確認」rather than vouching for the data by staying silent.
   - **Wording is bound to what the producer does.**「交易日」:
     `computeTrailingTradingDates` walks back through `isTradingDay`
     (`src/lib/market.js`) — the single calendar authority the post-close
     freshness contract R5 requires — so a closed market never enters the expected
     window and a missing day was really a day the market was open. #1338 narrows
     this to scheduled closures inside the annual schedule's coverage. The schedule
     does not list unscheduled closures such as typhoon days
     (`MARKET_CALENDAR_COVERAGE.unscheduledClosuresComplete === false`), so a
     missing scheduled-open day may still have been one. That is a known residual:
     the per-date reason「沒有可用資料」stays neutral, but N in「近 N 個交易日」then
     counts the closure as a trading day, and only calendar data can close it.
     Dates outside coverage follow the next rule.
   - **Calendar certainty gates the day sentence（#1338）.** Since #1365 the
     producer keeps weekdays outside the schedule's coverage
     (`classifyMarketDate(date).status === 'unknown'`, `src/lib/twse-holidays.js`) as
     window candidates and publishes them as
     `sectorFlow.provenance.calendarUnknownDates`; a missing one may have been a
     closed day. The day sentence「近 N 個交易日只有 M 天有資料（…）」renders only
     when `calendarUnknownDates` is an array of date keys and no missing date (in
     `contributingDates.expected` but not in `.actual`) is listed in it. Otherwise
     — a missing date is listed, or the field is absent or malformed while a day is
     missing (builds before #1365 used weekday-only windows) — the day part reads
     「本期資料完整度未確認」instead, with no 交易日 count and no per-date reason.
     Calendar-unknown dates that contributed data need no disclosure. The stock
     part, tier, hero and attempt note are unchanged, and「本期資料完整度未確認」
     appears at most once in the note. This adds no copy; it reuses the locked
     unknown copy.
   - **Reason classification follows evidence, not spelling（#1525）.**
     `classifyDateDropReason` prioritizes normalized `error.code`, then status,
     timeout text and fetch fallback. The runtime vocabulary is OPEN, but every
     known code on the production close/T86 → dropped-date → UI path MUST have
     an explicit classification justified by its throw site. Do not infer failure
     merely from a `_error` suffix or treat every unknown code as failure.
     These labels apply only when the missing day is eligible for per-date reasons
     under the calendar-certainty rule above; no classification overrides it.
   - **Known failed operation →「抓取失敗」.** This covers transport / timeout,
     rate limiting / governor denial, rejected upstream HTTP / payload status,
     and malformed payload / schema, even when retry is inappropriate. It states
     that no usable result was obtained, not who is to blame or whether retry will
     succeed. The current production set is `close_fetch_failed`, `t86_fetch_failed`,
     `timeout`, `rate_limited`, `rate_limited_cached`, `governor_blocked`,
     `upstream_error`, `upstream_payload_error`, `upstream_payload_malformed`,
     `upstream_schema_error`, `shape_mismatch`, and `'23'` (the numeric
     `DOMException.code` from FinMind's `AbortSignal.timeout()`, normalized to a
     string before timeout text is considered). A new known code must follow its
     evidenced outcome, not remain unknown just because it is absent here.
   - **Legitimate unavailable →「沒有可用資料」, NOT「沒有資料」.**
     `missing_close` / `missing_t86` / `no_joined_rows` assert no usable joined
     result for that day, not an empty upstream. Filters can reject all returned
     rows; both non-empty maps may have no eligible intersection. Since #1110,
     T86 malformed shape throws `shape_mismatch`, not `[]` / `missing_t86`.
     The exact validated T86 closed-day sentinel still returns `[]` and can become
     `missing_t86`; it does not change the existing calendar-certainty boundary.
   - **Unclassified value →「原因不明」.** Render only「原因不明」as neutral text
     in the existing coverage note; do not display machine codes, raw error
     messages, payloads, URLs or stacks. Preserve the original reason in provenance
     (`contributingDates.dropped`) for diagnosis. Unknown is neither failure nor
     confirmed absence and never changes tier, attempt, calendar certainty or
     verified-row reuse.
   - **Production classification witness（#1525；code PR delivery）.** The code
     PR MUST trace the default close/T86 dependencies through `contributingDates.dropped`
     to the consumer and verify every reachable repo-declared literal code / emitted
     fallback against the declared classification, including numeric code 23.
     Wire this bounded coverage check into the existing local/static gate path:
     a new reachable repo throw-site code without classification MUST turn RED;
     prove it by adding an unclassified throw-site code, not merely by deleting
     an existing table entry. The unavailable and unknown runtime branches must
     stay independently tested. Record inspected paths, revision, dynamic-code /
     third-party limits and explicit exclusions with reasons; scanning a hand-kept
     list alone is not a completeness witness. Unknown runtime codes must still
     render neutrally, not fail the page or be silently relabelled as failure.
     This implements the existing classification/semantic-class evidence requirement;
     it does not claim exhaustive enumeration of external runtime errors or alter
     tier / attempt / calendar admission or review requirements.
   - **Both shortfalls are reported together.** `resolveCoverageMode` returns
     `partial_missing_stocks` whenever the stock ratio crosses — INCLUDING when
     days were also dropped — so the day sentence must never key off
     `mode === 'partial'`, which would swallow the days in the worst case.
   - The stock ratio is a UNION over the window (`missingStockCodes` is a Set
     outside the per-date loop), so it is「至少一天資料不齊」, never「當日」.
   - **Placement is part of the contract**: the note renders BEFORE the spine at
     body size. An 11px caps marker after the ranking is decoration, not
     disclosure.

   producer 端的 witness 在 `tests/api/cron/collect-chips-trading-window.test.js`：
   真休市日（2026-09-25 中秋）被排除且往前補足五天。**禁止**用手寫的 UI payload
   假裝成 holiday case——production 走不到那個形狀（休市日 close 為空會先產生
   `missing_close`，不會是 `no_joined_rows`）。
   UI 端的對應 witness 由同一個真 producer 寫出 snapshot，再經 `api/chips-overview.js`
   序列化、真 `useChipsOverview`、`ChipsPanel` 讀出 note（#1338 UI PR 新增）；休市與
   calendar-unknown 兩種 case 同樣禁止手寫 UI payload。

**Selector + 期望值**:

| State                                                             | Required                                                                                                                                                                                                                                       | Must not exist                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tier 1                                                            | `chips-ink-hero-headline`; for `heldHero.total > 0`, `chips-ink-hero-stat` contains the exact `{inflow}/{total}`.                                                                                                                              | Any `*-source-mock` marker or fixture-derived stat/headline.                                                                                                                                                                             |
| tier 1 / tier 2 · window completeness                             | `[data-testid="chips-flow-coverage-note"]` rendered **before** the spine, at body size (13px, not the 11px `.caps` kicker), `role="status"`. Incomplete →「近 N 個交易日只有 M 天有資料（8/27 抓取失敗）」; unknown →「本期資料完整度未確認」. | Silence on an unknown declaration;「當日」wording、把未知 reason 猜成失敗或無資料; putting the note only inside the hero, after the chart.                                                                                               |
| tier 1 / tier 2 · missing day without calendar certainty（#1338） | `chips-flow-coverage-note` day part「本期資料完整度未確認」, followed by「；本期有 N 檔股票至少一天資料不齊」when that part applies; tier, hero and attempt note unchanged.                                                                    | 「近 N 個交易日只有 M 天有資料」or any per-date reason when a missing date is in `calendarUnknownDates` or that field is absent/malformed;「本期資料完整度未確認」twice; demotion or an attempt note caused by calendar certainty alone. |
| tier 2                                                            | `chips-flow-spine` with true LKG rows, visible `截至 X/XX`, and a neutral `chips-ink-hero-headline`.                                                                                                                                           | `chips-ink-hero-stat`, stat caption, optimistic current-period copy, mock markers.                                                                                                                                                       |
| tier 2 · failed / empty / skipped / unconfirmed attempt           | `chips-flow-attempt-note` before the spine, exact #1296 safe copy, `role="status"`; LKG and coverage notes coexist.                                                                                                                            | `chips-flow-attempt-time`, build-time display, raw errors/URLs, same-day「停在前一交易日」.                                                                                                                                              |
| tier 1 · new verified build with unknown window                   | `chips-flow-coverage-note`「本期資料完整度未確認」; age tier unchanged.                                                                                                                                                                        | An attempt-failure note based solely on unknown coverage; demotion based solely on incomplete/unknown window.                                                                                                                            |
| tier 3                                                            | `chips-flow-unavailable` and `chips-ink-hero`; confirmed-zero uses the existing neutral copy, history-unknown uses #1296 safe copy and no never-connected claim.                                                                               | `chips-flow-spine`, directional header, `[data-flow-amt]`, `.chips-ink-hero-dot`,「近 5 個交易日判讀」, orange headline highlight, `chips-ink-hero-stat`, stat caption, concrete `N億`, `4/4`, `—/—`, or「示意資料」.                    |
| tier 4                                                            | `chips-flow-source-mock` and `chips-ink-hero-source-mock` contain「示意資料」; `chips-ink-hero-stat` contains `4/4`.                                                                                                                           | Undisclosed mock content.                                                                                                                                                                                                                |

### 契約 3 · §2 ChipRadarCard with MiniCols histogram + watermark

**Source**: chips.jsx:160-211

**Spec**: `article.tile` containing 5 stacks (in order):

1. **Ghost watermark** — `serif` "0N" top-right, 76px, line-height 1, letter-spacing -0.04em, color `var(--ink)` opacity 0.05, `pointer-events: none`. Selector `[data-testid="chip-radar-watermark"]`.
2. **Code pill + industry caps** — num 11px padding 4/10 radius 999 bg `rgba(236,102,45,0.10)` color `var(--cta)`: `{code} {name}`. Followed by industry caps.
3. **Serif headline** — 19px line-height 1.4 letter-spacing -0.01em.
4. **MiniCols histogram** — N columns flex equal width, height 52, gap 4. Per column:
   - Last column solid `var(--cta)` (the "current" emphasis)
   - Other positive columns: `rgba(236,102,45,0.55)` 55% cta
   - Negative columns: hatched stripe (`OUT_STRIPE`) with `inset 0 0 0 1px rgba(60,60,60,0.3)`
   - Zero line: 1px charcoal 30% at zero-Y position
   - Caps under chart: `trendLabel` (e.g. `投信日買超（張）· 近 8 日`)
   - Selector: `[data-testid="chip-radar-minicols"]`
5. **4 stat rows** — each `display: flex` `justify-content: space-between` `padding: 7px 0` `border-top: 1px solid rgba(11,18,14,0.07)`:
   - Caps left letter-spacing 0.14em (the k)
   - Num right 14px white-space nowrap (the v)
   - Selector: `[data-testid="chip-radar-stat-row"]` (exactly 4 per card)
6. **Relation footer** — `<p>` margin-top 14 padding-top 14 border-top, fontSize 12.5 line-height 1.65 color `var(--iron)`. Selector `[data-testid="chip-radar-relation"]`.

**Honesty tightening (dogfood P1 · 2026-06-17)**: production §2 has no live
radar producer yet. Until a replay-gated live detector is wired, `ChipsPanel`
MUST render the §2 title/lead plus `chips-radar-unavailable` no-named-stock
state with「偵測演算法回測中 / 即將推出」and MUST NOT render named mock
`CHIP_RADAR` cards such as 3324 / 1519 / 2368. The full `ChipRadarCard` mock
set remains locked for demo/design review only behind explicit `isDemo` /
design mode and carries `chips-radar-source-mock`「示意資料」. This is a
sellable-grade honesty tightening; it preserves the visual mock without
shipping fake named stock signals.

### 契約 4 · §3 ChipFocusCard with DivergeChart 雙線圖

**Source**: chips.jsx:215-271

**Spec**: `article.chip-focus` with `borderTop 1px rgba(11,18,14,0.08)` separator. Grid `minmax(0,1fr) minmax(0,1.5fr)` gap 28.

**Left column**:

1. Code+name pill + tag caps:
   - tone="warn": pill bg `rgba(60,60,60,0.08)` color `var(--negative)`
   - tone="good": pill bg `rgba(236,102,45,0.10)` color `var(--cta)`
2. Serif headline `clamp(19px, 1.8vw, 23px)` line-height 1.4
3. **DivergeChart** SVG 280x84 viewBox:
   - bottom baseline 1px `rgba(11,18,14,0.12)`
   - Price path: stroke `var(--ink)` width 1.8 (SOLID black)
   - Chips path: stroke `var(--cta)` width 1.8 **strokeDasharray="5 4"** (DASHED orange)
   - End dots r=3 at last point of each path
   - Legend below: solid ink line + caps「股價」; dashed cta line + caps `chartLabel` (e.g. 大戶持股 / 投信動向)
   - Selector: `[data-testid="chip-focus-diverge-chart"]` with `<path data-line="price">` + `<path data-line="chips" stroke-dasharray="5 4">`

**Right column**: body text 14px line-height 1.75 color `var(--ink-soft)` max-width 560.

### 契約 5 · §3 ChipHoldingRow with MetricCell mini-axis + verdict dot

**Source**: chips.jsx:275-313

**Spec**: 6-col grid `64px 1fr 110px 92px 92px 92px` gap 14, padding 12/4, borderBottom 1px 6%.

Columns:

1. **代號** — num 13px
2. **個股** — 13.5px font-weight 700 ellipsis
   3-5. **3× MetricCell**:
   - Flex column align-items flex-end gap 6
   - num 13px formatted as `±N unit` (e.g. `+5,200 張`, `+1.2pp`, `−3.2%`)
   - color: `var(--cta)` if `v*healthSign > 0`, `var(--negative)` if `v*healthSign < 0`, `var(--iron)` if v=0
   - **inline mini-axis**: 64px wide, 3px tall, bg `rgba(11,18,14,0.06)`
     - center divider 1px `rgba(11,18,14,0.22)` at 50%
     - fill div: width = `|v|/max × 50%`, color matches num, opacity 0.9 (0.3 when v=0)
     - positive: `left: 50%` (grows right); negative: `right: 50%` (grows left)
   - 融資 column uses `healthSign=-1` so 融資 reducing = orange (healthy)
   - Selector: `[data-metric-cell]` × 3 per row, each with `[data-metric-axis]` child
3. **評語** — flex inline `align-items: center` `justify-content: flex-end` `gap: 6`:
   - 6px round dot in verdict color BEFORE the word
   - Word in `font-weight: 800` `font-size: 12`
   - **No split verdict (#1318)**: the verdict word line (dot + word) and the
     `推估` marker are each `white-space: nowrap`; a verdict word MUST render
     on one line at 375px and 1280px, and the painted content (dot, word,
     marker) MUST stay inside the cell box and clear of the previous cell.
     `scrollWidth <= clientWidth` is NOT sufficient evidence: the cell is
     right-aligned, so overflow spills to the left, which `scrollWidth` does
     not count, while the cell box itself keeps the track width.
   - **Desktop**: the `92px` verdict track holds dot + word + marker on one
     line — dot 6 + gap 6 + 「資料未齊」 4×12 + gap 6 + marker margin 2 +
     「推估」 2×10 = 88px by box arithmetic; the measured widest row in
     Chromium after `document.fonts.ready` is ≈89.45px (≈2.55px slack).
   - **Mobile (375px)**: the verdict track stays `64px` (契約 5.1). The word
     line fits (widest 「資料未齊」 = dot 6 + gap 6 + 48 = 60px) and the cell
     uses `flex-wrap: wrap`, so the `推估` marker moves under the word when the
     line is full. Widening the mobile track instead takes width from the
     `1fr` 法人 column: at a 92px track that column is 68.5px and
     「+1,200 張」 spills ≈1.78px to the left (measured), so the mobile track
     MUST NOT be widened to fit the marker inline.
   - **Metric cells stay inside their cells**: at both widths every metric
     cell's painted number and its 64px mini-axis stay inside the cell box.
   - **Header and rows share column boundaries (#1318)**: the holdings header
     and every rendered row MUST resolve the same left/right edge for each
     column at 375px and 1280px, so a track edited in one place but not the
     other is a contract violation even when each row passes on its own.
   - **Known residual (#1318)**: the fixed track is sized for the 12px／10px
     design sizes. Enlarged minimum font settings (Chromium
     `minimumFontSize=16`) keep the verdict on one line but spill ≈25px into
     the previous column; this contract does not claim support for that
     configuration.
   - Color map: 集中 cta · 沉澱 cta-soft · 背離 negative · 鬆動 negative · 觀察 iron
   - Selector: `[data-testid="chip-holding-verdict"]` with `[data-verdict-dot]` child

### 契約 5.1 · §3 fallback verdict hint「推估結果，僅供參考」 (MED)

**Source**: `CHIPS-PAGE-SPEC.md §4.5 lines 198-210` + §6 rule 6「資料缺項標『資料補齊中』— 不留空白格、不假裝資料齊」

**Hard rule**: a holding row whose verdict was computed from incomplete
data (`isFallback === true` — e.g. TDCC 大戶 unavailable for register-tier
accounts → 4-state fallback matrix, or mock/no-coverage data) MUST surface
a per-row 「推估結果，僅供參考」 hint so the user never reads an estimate
as a measured conclusion.

- The API emits `isFallback` per verdict; `ChipsPanel.partitionHoldingsForChips`
  propagates it to each row; `ChipHoldingRow` renders it.
- Live `status: 'partial'` rows + mock rows + no-coverage rows all carry
  `isFallback: true`.
- If all requested stock rows are `status:'fetch_failed'`, the page still
  renders row-level incomplete states: `holdings.length` must match the
  requested stock rows, verdict/footnote show「資料未齊」, and the UI MUST NOT
  replace the table with a page-level empty/error state.
- Rendered as a `推估` superscript marker with the full string in
  `title` + `aria-label` for accessibility (the dense table stays
  scannable; the tooltip carries the full sentence).

**Selector**: `[data-testid="chip-holding-fallback-hint"]` with
`title="推估結果，僅供參考"`. Rows where `isFallback` is false MUST NOT
render this element.

**Mobile hard rule (375px)**: the mobile holdings grid MUST resolve to
`56px minmax(0, 1fr) minmax(0, 1fr) 64px`; the final `64px` track is the
verdict column. An `isFallback === true` row MUST render the same per-row
`推估` marker at 375px (the predicate is `isFallback`, never
`isFallback && !isMobile`). `[data-testid="chips-holdings-header"][data-mobile="true"]`
and every rendered mobile `[data-testid^="chip-holding-row-"]` MUST use that
four-track value; each fallback row MUST contain
`[data-testid="chip-holding-fallback-hint"]` with
`title="推估結果，僅供參考"` and `aria-label="推估結果，僅供參考"`.

The panel footnote is retained and coexists with the row-level marker; it
does not replace or suppress it. `[data-testid="chips-holdings-footnote"]`
MUST remain rendered while the marker identifies exactly which row is
estimated. The following footnote amendment is a **target contract** (#1292
PR-L); UI counting and copy are **pending PR-F2**, which starts from new main
only after PR-L merges. Re-sealing this document does not mean the UI has
implemented these rules.

**Count scope and priority**: count only stock rows rendered in this holdings
table, once per existing row identity (`row.code`); skipped warrants/ETFs are
not counted. First exclude `fetch_failed` / `no_coverage` rows, which remain
in the existing `failedCount`. For the remaining rows, classify
`coreGapCount` first, then `partialCount`; the two sets are disjoint. Multiple
core gaps in one stock count once, never once per dataset.

- **`partialCount` = TDCC-only missing rows**, not all `status: 'partial'`
  rows. A counted row MUST be `status: 'partial'`, have finite institutional
  (`inst`) and margin (`margin`) metrics (true zero is available), and lack a
  finite big-holder (`big`) metric. Both `sources.institutional` and
  `sources.margin` MUST be structured objects explicitly confirming core
  completeness: `status: 'ok'` or `'fallback'`, `isPartial: false`, with no
  contradictory completeness classification. Finite metrics alone do not
  prove a complete source window. When `partialCount > 0`, append exactly
  「N 檔大戶資料補齊中（TDCC 週更）。」, where N is this TDCC-only count.
- **`coreGapCount` = core gaps or unconfirmed source completeness**. Count a
  row when either core metric (`inst` / `margin`) is non-finite, or either
  structured core source is explicitly `partial` / `empty` / `failed` or
  `isPartial: true`. These explicit gaps count even if the row is
  `status: 'ok'` and all three metrics are finite.
  Unknown, missing, invalid or contradictory completeness classification
  counts **only when the row already has a gap signal**: `status: 'partial'`
  or any of `inst` / `margin` / `big` is non-finite. The required completeness
  metadata are the structured core source `status` and `isPartial` above;
  absent/unrecognized fields and legacy source strings (including `'ok'`)
  are unknown, not proof of completeness. A `status: 'ok'` row with all three
  metrics finite MUST NOT enter either count solely because its sources are
  legacy or its completeness metadata are absent, unrecognized or invalid.
  This exemption does not certify source completeness or suppress the
  explicit structured-source gaps above. An unexplained partial row that
  fails the TDCC-only conditions (including finite big + confirmed complete
  core), or missing big on a row not marked partial, also has unconfirmed
  classification and belongs here. When `coreGapCount > 0`, append exactly
  「N 檔法人／融資資料未齊或來源完整度未確認。」, where N is this count.
- **`dayLagCount`（#1385）** = rows rendering `chip-holding-day-lag`
  (契約 5.2), within the same count scope above. When `dayLagCount > 0`,
  append exactly「N 檔法人／融資停在較早交易日，已逐列標示。」. It is
  independent of `partialCount` / `coreGapCount`, MUST NOT use「補齊中」/
  「更新中」, and does not promise an update.
- **Legacy / mixed gaps**: absent `sources` / core metadata never qualifies
  as TDCC-only, even when both core metrics are finite and big is missing.
  Such a row counts once in `coreGapCount`, not in `partialCount`. A known
  core gap plus missing big likewise counts only in `coreGapCount`; it MUST
  NOT be described as solely awaiting TDCC. Keep available metrics; this
  disclosure does not clear them or force a refetch.
- **Complete fallback**: `freshness: 'fallback'`, a replacement source or a
  fallback reason alone does not establish a core gap. A complete fallback
  with all three metrics finite and confirmed complete core contributes to
  neither count; one with only missing big qualifies as TDCC-only if the row
  is partial. Do not add an independent errors-based completeness policy.

Each sentence appears only when its own count is positive; when different
rows make both counts positive, both sentences appear. The general core
sentence states facts only: MUST NOT use 「補齊中」 / 「更新中」 or promise that
missing core data will be supplied. Retaining the existing TDCC sentence is
limited to the explicitly confirmed TDCC-only set, not permission to reuse
its wording for core gaps or unknown completeness. These disclosures do not
replace the post-close R1/R4 history fallback, turn the existing table into a
page-level empty state, change core-quality policy or change the per-row
marker / 375px grid / title / aria-label rules above.

**Why amended (PR [#862](https://github.com/qw2811569/portfolio-dashboard/pull/862),
pre-rebase head `25624a8f`)**: the superseded suppression rule came from a
measured premise that a `48px` verdict track would overflow. #862 widens both
the mobile header and row verdict tracks to `64px`, keeps the marker, and its
real tier-1 375px screenshot (`tier1-mobile-375.png`) shows the marker in-row.
All four tier 375px dogfood captures measured
`document.documentElement.scrollWidth === 375`, so the old overflow premise
and the `!isMobile` exception no longer apply.

**Why amended again (#1318, 2026-10-10)**: the `56px` desktop track and
#862's `64px` mobile track cannot hold a fallback row on one line. The #1292
PR-F2 natural-entry captures (`f2-chips-375.png`, `f2-chips-1280.png`) show
「● 集中 推估」 rows splitting 「集中」 into 「集」/「中」 on two lines at both
widths, while non-fallback rows stay on one line. The desktop track widens to
`92px` (room is free there); the mobile track keeps `64px` and the marker
wraps under the word, because widening it squeezed the 法人 number out of its
cell (measured above). The marker rule, the four-track mobile value and the
375px no-horizontal-scroll requirement
(`document.documentElement.scrollWidth === 375`) are unchanged. The UI PR
MUST prove, in a real browser at 375px and 1280px after `document.fonts.ready`,
that every verdict word is single-line with painted content inside its cell,
that metric cells keep their content and 64px axis inside their cells, and
that header and row column edges match — and MUST wire that browser check
into CI, because the jsdom grid strings cannot see geometry.

**BG audit wf_9535e63d MED finding**: prior code only surfaced the global
header badges (即時資料 / 更新中… / 連線異常) + the 大戶 cell em-dash; the
per-row 「推估結果，僅供參考」 hint required by §4.5 was missing.

### 契約 5.2 · §3 row day marker（#1385）

**Source**: #1385 design R4 §7.1 (Codex R3 / on-record arbiter / Claude R4
author sign-off; owner ruling 2026-10-15 Q1 = B「每檔各自顯示最新」) and
`docs/decisions/2026-10-15-chips-day-complete-authority.md`. Target contract;
UI and reader delivery are pending the #1385 code PRs (PR-W / PR-1 / PR-C').

**Hard rule**: when a served core row's owning day
(`meta.sections.holdings.dayCompleteness.rowDays[code]`) is older than Y/YY,
that row MUST render `[data-testid="chip-holding-day-lag"]` with visible text
「停在 M/D」(the row's owning day) and identical `title` / `aria-label`
「這檔的法人與融資資料停在 YYYY/M/D（週X）；其他持股已更新到 YYYY/M/D（週X）。」.
Rows on Y/YY MUST NOT render it. It renders as a second line inside the
stock-name cell, `white-space: nowrap`, 10px, neutral iron color (紅線 3: no
red). At 375px and 1280px its painted extent MUST stay inside that cell and
MUST NOT move the shared column boundaries (#1318 painted-extent method;
tracks are not widened). It coexists with `chip-holding-fallback-hint` and
never changes the verdict. A client last-good row is marked by this marker,
not by `isFallback`.

### 契約 6 · 順序固定 · §1 → §2 → §3 (Editorial narrative arc)

**Source**: chips.jsx:330-377, chats/chat5.md:「錢往哪跑（市場）→ 誰在悄悄買（雷達）→ 你的股票誰在動（持倉）」「從宏觀到個人，正好倒過來收在產品最關心的持倉上」

**Hard rule**: section order is part of the narrative. Heading text:

- §1: kicker 頁名為「籌碼」（有日期前綴 `籌碼 ·`，日期與徽章三態依契約 0，日期來源與揭露依契約 1／8.1） · title `錢往哪裡跑。` · lead 「三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。橘點代表你有持倉。」
- §2: kicker `悄悄佈局雷達 · 量價未動 · 籌碼先行` · title `誰在悄悄買。` · lead 「量還沒爆、價還沒動，但籌碼已經在集中的標的。每檔都標注它跟你持倉的關係——這是觀察名單，不是買進建議。」
- §3: kicker `持倉籌碼 · 大戶資料集保每週五更新（本期 MM / DD）` · title `你的股票，誰在買賣。` · lead 「先看三檔「價」和「籌碼」說不同故事的——黑線是股價、橘虛線是籌碼，兩條線分岔就是故事——再掃一遍全部持倉的籌碼體檢。」
  - **§3 大戶日期是 conditional（Phase 3 PR-A · 2026-06-12 freshness honesty）**：`（本期 MM / DD）` 的 `MM / DD` 是**大戶（TDCC 集保）週日期**（`meta.bigAsOf`），**不是** §1 的每日 snapshot 日期。大戶週更，所以兩段日期不同源、不可共用。
    - 只有當**所有持倉的大戶資料同屬一週**（`meta.bigAsOf` 非 null）才顯示「（本期 MM / DD）」。
    - 大戶全缺 / 跨多週 / 舊 snapshot 無 asOf → `meta.bigAsOf` 為 null → **去掉「（本期 …）」括號**，只留 prefix `持倉籌碼 · 大戶資料集保每週五更新`。**禁止退回今天日期假裝大戶是本週的**（這是原本的 bug）。
    - LOCK 守的是 prefix `持倉籌碼 · 大戶資料集保每週五更新` 必在；括號是新鮮度註記，conditional 是更誠實，非違約。test: `tests/design-fidelity/chips.test.jsx`（prefix）+ `tests/components/chips/ChipsPanel.test.jsx`（§3 大戶週 vs §1 每日日期分離 / null 去括號）。

### 契約 7 · footnote

**Source**: chips.jsx:389-391

> 每格下方的小軸線以 0 為中心，右為增、左為減；橘色代表籌碼往健康方向走（融資以「減少」為健康）。權證與 ETF 不適用個股籌碼，已略過 N 檔。手機版省略大戶與融資欄，轉橫向或桌機看完整體檢。

Mobile note span uses class `chip-mobile-note` for the responsive hide.

### 契約 8 · §3 focus cards 資料誠實契約（W1 · 2026-06-13）

**Source**: 三方簽核計畫 R31/R44/R46（`.tmp/chips-next-plan/discussion.md`）· PR #461

視覺結構仍由契約 4 鎖（2-col + DivergeChart 雙線不變）。本契約鎖**資料來源誠實**：

1. **三態**（`ChipsPanel`）：
   - live cards（`data-focus-source="live"`）：cron 算出的 per-portfolio 背離卡。
   - `cards:[]` → empty state `chips-focus-empty`「本期持倉中沒有價與籌碼明顯背離的標的」——只有掃描 universe 完整覆蓋 request 時才可顯示（stale/缺漏掃描不准謊稱無背離）。
   - `focusSeries:null` → mock fallback **必標** `chips-focus-source-mock`「示意資料」。
2. **narrative ledger**：每張 live 卡的 headline/body 數字必對得回 `metricRefs[].rawPath`（template-only，禁預測/建議詞彙：主力/發動/接刀/恐慌/翻多/獲利/該買賣）。
3. **chartLabel 必標頻率**（日/週）且一卡一源（大戶週 pp 與法人日張不可混線）。
4. **per-card disclaimer**：`chip-focus-disclaimer`「觀察名單 · 不構成投資建議」隨卡走（卡可能被截圖/單獨閱讀）。
5. **partial-scan 標示**：`coverage.mode==='sampled'` 時 `chips-focus-sampled`「本期僅掃描 X/Y 檔持倉」。
6. §1 follows 契約 1/2 A-minus: production renders verified live/LKG rows or
   `chips-flow-unavailable`; `chips-flow-source-mock`「示意資料」與完整 fixture
   僅限 explicit demo/design mode。§2 radar 改採 2026-06-17 dogfood P1 收緊：
   production 未接 live 前顯示 no-named
   `chips-radar-unavailable`「偵測演算法回測中 / 即將推出」，不得顯示具名 mock
   radar cards；`chips-radar-source-mock`「示意資料」僅限 demo/design mode。

**Tests**: `tests/components/chips/ChipsPanel.test.jsx`（三態+markers）· `tests/api/_lib/chips/focus-builder.test.js`（ledger+黑名單）· `tests/api/chips-overview.test.js`（scope-serve）。

### 契約 8.1 · degraded provenance badge（Phase 2b · 2026-06-15）

**Source**: `.tmp/storage-c-impl/phase2b-design.md`「修正版 2b LOCK spec」。

**Hard rules**:

1. Use existing `StaleBadge status="degraded"`; do not create a new badge
   component. Selector: `data-testid="chips-storage-degraded-badge"`.
   The full explanation must be present on both `title` and `aria-label`.
2. UI priority is fixed: served `storage.degraded === true` >
   `freshness.status === 'stale'` > `isFallback`. Live-only responses must not
   carry a degraded storage flag from an unserved rejected cache candidate.
3. When degraded badge is visible, stale badge and the §1 `AsOfLabel`
   fallback marker MUST be hidden. For non-degraded §1 the marker follows the
   date §1 actually displays — the sector own day with verified sector rows
   (tier 1/2), otherwise the core section day — compared with the canonical
   expected close of the response `date` (`resolveLastTradingDayKey(date)`)
   by trading-day lag (0 → none; 1 →「停在前一交易日」; ≥ 2 →「資料停在 N
   個交易日前」). `meta.snapshotDate` is diagnostic and never decides the
   marker. A route-level fallback date alone must not imply walkback.
4. Except for the evidenced schedule information below, stale/degraded badge
   copy, `title` and `aria-label` MUST state only the current source/data
   condition. When verified retained data is served, disclose
   that it is the last successful data/cache, not realtime, and label its owning
   date「截至 M/D」using the shared as-of formatter; never substitute the request
   date or a build/attempt timestamp. If the date is unavailable, disclose
   「資料日期未確認」as an honesty warning, never as satisfaction of R3 or an
   exception to its owning-date requirement; missing dates do not prove zero
   history. R3 still requires separate as-of labels for daily/weekly metrics.
   Only when the source provides schedule information with a timer receipt, append
   「下一次排程檢查：<job 時間>」; preserve its timezone and identify it as a
   scheduled attempt, never a guaranteed completion. Without that information,
   show only the current condition/date and omit the schedule sentence. MUST NOT
   promise that missing data will be supplied later or automatically, or imply
   that repair is running without evidence. The visible badge must reset caps
   letter-spacing and wrap within a 375px viewport.
5. Badge label/title MUST distinguish the daily snapshot date from `bigAsOf`
   when `bigAsOf` exists, e.g.「雲端暫時不可用，顯示最近一次成功快取，非即時；截至 6/12（大戶資料截至 6/5）」.
6. Degraded badge does not overwrite `meta.bigAsOf`, does not remove
   row-level `chip-holding-fallback-hint`, and must not collapse focus
   null/empty/demo states.

---

## 紅線（do NOT do）

1. **No 2-col 流入/流出 lists** — that was v1, EXPLICITLY replaced by the single-axis spine.
2. **No solid color on outflow bars** — outflows MUST use the hatched `OUT_STRIPE`. Solid grey is wrong.
3. **No red anywhere** — Daily/News 紅線 applies here too. `var(--negative)` = 灰, never literal red.
4. **No bullet list for radar `signals`** — v2 uses MiniCols + 4 stat rows + relation. Don't shoehorn the old `signals[]` array.
5. **Section order is part of the editorial DNA** — never reorder §1/§2/§3.

---

## Refs

- Canonical: `.tmp/chips-design-v2/untitled/project/v2/chips.jsx` (saved local copy) 🜕 同上：該 local copy 已不存在，tracked 的是 511 行的另一版
- Bundle README: must read v2/index.html in full per design handoff convention
- A-minus decision: `docs/decisions/2026-07-25-chips-mock-vs-unavailable.md`
- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Prior LOCK: this REPLACES the v1 inline contracts; v1 implementation lives at `chips.v1.jsx` for reference only.
