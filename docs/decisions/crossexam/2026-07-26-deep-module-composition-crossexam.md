# Deep modules for page composition — cross-examination

用戶問題（2026-07-26）：「你們有試過深模組的概念去組合一些頁面，這樣好 debug 並找出無用肥大的程式碼嗎？」

指的是 Ousterhout《A Philosophy of Software Design》的 deep module：**窄介面 + 厚實作**。對立面是 shallow module——薄殼很多、介面幾乎跟實作一樣寬、抽象沒有隱藏複雜度，於是複雜度洩漏到呼叫端，dead code 難以識別（因為沒人能確定哪個殼還有人用）。

## Ground truth（Claude 量測 · base = origin/main）

規模：
- `src/**/*.{js,jsx}` = **464 檔**
- `src/components/*.jsx` = 139 · `src/hooks/*.js` = 98 · `src/lib/*.js` = 179

最大檔案（LOC）：
```
4578 src/lib/dailyAnalysisRuntime.js
2800 src/lib/dailyPrinciples.js
2656 src/hooks/useDailyAnalysisWorkflow.js
2490 src/components/holdings/HoldingDetailPane.jsx
2379 src/components/research/ResearchPanel.jsx
2210 src/components/overview/DashboardPanel.jsx
2080 src/components/Header.jsx
2044 src/lib/brainRuntime.js
1968 src/hooks/usePortfolioDerivedData.js
1879 src/components/reports/StockBreakdownSection.jsx
```

## 本 session 實測到的疑似 shallow-module 病徵（都有 file:line 或 PR 佐證）

1. **整族 dead scaffold**：`src/App.routes.jsx` + `src/pages/*Page.jsx` + `useRoute*Page.js` 共 41 檔 / 約 8,797 LOC 零 live consumer。ADR = PR #869（四輪交叉詰問已雙方簽字，等 user 接受）。發現方式是**人工蒐證**，不是任何工具告警。
2. **8 個 react-query hooks 零 live consumer**（`hooks/api/useAnalysis.js`、`useResearch.js`）。
3. **`useAppRuntimeComposer.inputs.js`：4 個 exported compose*Input builder 完全 dead（0 call-site），真正的組裝是 inline 的**——殼與實作各活一份。
4. **`useStrategyBrain.js` 302 LOC 只有測試在用**（零 source consumer）。
5. **`calculateMaxDrawdown`（`src/lib/portfolioMetrics.js`）零 production consumer**；live MDD 走 `api/_lib/portfolio-snapshots.js:calculateMDD`。修它的 PR #872 必須在 body 明寫「這不是使用者面修復」。
6. **legacy tab key 洩漏**：`research` key 在 live shell 解析成 `ChipsPanel`（PR #880）。三處各自 hardcode 舊顯示名稱，改 canonical label 沒關掉 class。
7. **adapter 掉 payload**：`useAppRuntime.js:125` 把 CTA 導向 `research`，`AppPanels.jsx:224` 只傳 `portfolioId/holdings/resolvedTradingDay/asOfIsFallback`，`ChipsPanel.jsx:120` 不接補齊明細 → 使用者面死路（issue #881，P2）。
8. **同一檔兩套判準**：`portfolioMetrics.js:248` 用 `isMissingPriceLike`、`:368`（新程式碼）用窄版 `isMissingPriceHolding`（PR #872 Round 2 修）。
9. **B19 量測**：從 `main.jsx` 建 live import graph = **396 files / 235 interactive declarations**（66 JSX + 169 `createElement`）。

## 已有的結構性工具（別重造）
- `scripts/check-runtime-entry.mjs` — 鎖 `index.html → main.jsx → App.jsx` canonical chain
- `scripts/check-pr-scope.mjs`（#868）— PR 未宣告的 touched file → CI 紅
- `scripts/check-global-tap-target-inventory.mjs`（B19，未推）— live import graph + frozen inventory
- `scripts/check-stale-chips-navigation-copy.mjs`（#880）— 頁面名稱 SSOT tripwire
- `scripts/health-baseline.mjs` — 9 metric
- `docs/audits/2026-05-03-codebase-rules-charter.md` · `docs/conventions.md`

## 協定
序列交叉詰問（非平行獨白），依 `docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md`：
Round 1 Codex → Round 2 Qwen（必須逐條 engage Codex 的論點，附 file:line）→ Claude 草擬候選共識 → 各方明文 sign-off。
禁止重起爐灶、禁止提已 merged 的工作、每個論點要 file:line、每個 blocker 要具體 breakage 情境。

---

## Round 1 · Codex

### 判決先行

這個 repo **有 deep-module 的外形，但沒有做成一個可宣稱成功的 deep-module 實驗**。`App`、`useAppRuntime`、`AppShellFrame`、`AppPanels` 都是單一 live caller 的 façade；其中 `App` 確實用 0 props 隱藏 provider/bootstrap 細節，`AppPanels` 也確實隱藏 lazy loading、prefetch、panel-scoped error boundary。可是 runtime 到 panel 的資料面主要是大型 bag、spread 與手工 adapter；把幾百個 transport slots 裝進 5 個命名物件，不等於複雜度已被模組吸收。證據是 live chain 本身：`App` 只呼叫一次 `useAppRuntime()`，再把整包 runtime spread 給 shell；shell 又把資料放進 Context、把 `panelsProps` spread 給 `AppPanels`（`src/App.jsx:29-45`; `src/components/AppShellFrame.jsx:22-33,67-71,286-330`）。

因此我對兩個效益的短答是：

- **debug：有條件地有用。** 只有在介面是「語意操作 + 模組內 invariant/錯誤邊界」時才會縮小搜尋範圍；單純少幾個 props、改傳 bag，可能反而讓 payload 靜默消失。現有 panel registry 的 lazy/error-boundary ownership 是正例，`researchProps` 掉資料是反例（`src/components/AppPanels.jsx:79-141,208-235,299-309`）。
- **找肥大/dead code：我同意題目的懷疑。主要是預防，不是偵測。** 既有 dead code 是否可達是 graph property；窄介面不會自己告訴我們 root 的 incoming edge 是 0。B19 的 396 live files / 235 candidates 才是直接證據（`.tmp/crossexam/deep-modules.md:29-37`）。

### 1. 現況：這條 composition chain 到底多深

| 層 | live 介面 | 實作厚度 | exports / live call-sites | 判定 |
|---|---|---:|---:|---|
| `main.jsx` | 無傳入 props；只 mount `<App />` | 67 LOC，另負責 theme、diagnostics、auth bootstrap/gate | 0 / entrypoint 1 | 不是抽象層，不能用 shallow/deep 評分；它是 reachability root（`src/main.jsx:3-25,38-67`）。 |
| `App.jsx` | `App()` 0 props；`AuthenticatedApp()` 呼叫 0-arg `useAppRuntime()` | 46 LOC；隱藏 QueryClient、auth、overlay 三個 app concerns | 1 / 1 | **小而真深**：consumer 不需知道 provider/config；不是問題層（`src/App.jsx:16-45`）。 |
| `useAppRuntime.js` | 0 args；名義上回傳 10 個 shell fields | 640 LOC | 1 / 1 | façade 形狀很深，但語意介面不窄：10 fields 中多數是 bag（`src/hooks/useAppRuntime.js:129,617-640`; `src/hooks/useAppRuntimeComposer.frame.js:1-40`）。 |
| `AppShellFrame.jsx` | 10 props | 335 LOC | 1 / 1 | **mixed**：loading shell、Cmd-K、onboarding、layout 是厚實作；panel/confirm 部分多為轉送（`src/components/AppShellFrame.jsx:22-71,90-239,241-335`）。 |
| `AppPanels.jsx` | 明寫 5 props，另隱含讀 2 個 Context | 312 LOC | 1 / 1 | **mixed**：lazy/prefetch/registry 有實質 ownership；lines 208-235 的 spread/pick adapter 是 shallow（`src/components/AppPanels.jsx:143-204,208-235,236-312`）。 |

`useAppRuntime` 的 10 fields 不能只按 top-level 計數。以目前可靜態數出的 transport slots 計，至少有：`headerProps` 45、panel data 177 個具名 leaf 加 `tradeCapture` 60、panel actions 71、`panelsProps` 5、`confirmDialogProps` 8，再加 4 個直接 scalar，合計 **至少 370 slots**，還沒算 `holdingsSync`。這些不是 370 個獨立 domain concepts，反而包含同一資料在不同 panel namespace 的重複投影；正因如此，「10 props」是低估，不是窄介面的證明（`src/hooks/useAppRuntimeComposer.header.js:12-58`; `src/hooks/usePortfolioPanelsContextComposer.js:502-728,827-966`; `src/hooks/useTradeCaptureRuntime.js:607-678`; `src/hooks/useAppRuntimeComposer.frame.js:14-40`）。

對 Claude addendum 的 5-bag 假設，我的核對是：**方向成立，但不是 5/5 純 pass-through。**

- `panelsData` 只進 Provider、`panelsProps` 只 spread 給 `AppPanels`、`confirmDialogProps` 只 spread 給 `ConfirmDialog`：3 個是純轉送（`src/components/AppShellFrame.jsx:306-308,325`）。
- `headerProps` 不是純轉送：shell 交給 `Header`，也給 `useCmdK`，onboarding 再抽 `setTab`；但 `useCmdK` 實際只從 45-field bag 取 `setTab/openOverview` 兩項（`src/components/AppShellFrame.jsx:67-71,291-294,326-331`; `src/hooks/useCmdK.js:138-153`）。
- `panelsActions` 也不是純轉送：除 Provider 外，`useCmdK` 只抽 `holdingsTable.setExpandedStock` 一項。這仍是「大 bag 經過 shell、途中抽一點」而非深介面（`src/components/AppShellFrame.jsx:67-71,306-308`; `src/hooks/useCmdK.js:143-153`）。

各 live panel 都只有 **1 個 registry entry / 1 個 generic render site**；text search 會看到第二套 `src/pages/*Page.jsx` call-site，但那套不在 `main.jsx` live graph。真正 render 收斂在 `<Component {...props} />`（`src/components/AppPanels.jsx:79-141,236-307`; `src/App.routes.jsx:1-8,18-29`）。

下表的「宣告 / 實際送入」很能說明為什麼 prop count 不能單看 component signature；送入數由 panel data/actions composer 加上 `AppPanels` 的 spread/pick 量得（`src/hooks/usePortfolioPanelsContextComposer.js:502-728,827-966`; `src/components/AppPanels.jsx:208-234`）。

| live panel | props：宣告 / runtime 送入 | LOC | source export symbols | live call-site |
|---|---:|---:|---:|---:|
| Dashboard | 37 / 42 | 2210 | 4 | 1（`src/components/overview/DashboardPanel.jsx:49,310,1634,1967-2005`） |
| Overview | 19 / 19 | 781 | 5 | 1（`src/components/overview/OverviewPanel.jsx:110,359,467,561,681-701`） |
| Holdings | chunk 2 bags / 57 leaf slots；內層 panel 35 props | 1068 + 558 | chunk 1；內層 6 | 1（`src/components/holdings/HoldingsPanelChunk.jsx:330-339`; `src/components/holdings/HoldingsPanel.jsx:49-55,175-214`） |
| Watchlist | 8 / 9 | 282 | 3 | 1（`src/components/watchlist/WatchlistPanel.jsx:15,31-40`） |
| Events | 11 / 9 | 211 | 1 | 1（`src/components/events/EventsPanel.jsx:19-31`） |
| Daily report | 40 / 38 unique | 1294 | 20 | 1（`src/components/reports/DailyReportPanel.jsx:31-51,217,306-358`） |
| Chips | 6 / 4 | 921 | 2 names，指向同一 component | 1（`src/components/chips/ChipsPanel.jsx:120-142,921`） |
| Trade | 13 consumed / 60 sent | 1738 | 5 | 1（`src/components/trade/TradePanel.jsx:178,452,1276,1401,1653-1668`; `src/hooks/useTradeCaptureRuntime.js:607-678`） |
| Log | 2 / 2 | 870 | 3 | 1（`src/components/log/LogPanel.jsx:70,383,631-647`） |
| News | 11 / 21 | 232 | 2 | 1（`src/components/news/NewsPanel.jsx:15,95-107`） |

這些 panel 多數不是 shallow：Chips 6 props/921 LOC、Log 2/870、Trade 13 consumed/1738 都有厚實作；但 `Trade` 被送 60 fields 只讀 13、News 被送 21 只宣告 11，顯示 **shallow 的是上游 adapter/transport contract，不必然是 panel 本身**。Daily 的 40 props、20 exports、1294 LOC 則是「寬而厚」的 compatibility surface，不是 Ousterhout 式 deep，也不能靠再包一層 object 改善（`src/components/reports/DailyReportPanel.jsx:31-51,306-358`）。

最明確的 shallow layers 是：

1. `composeAppShellFrameRuntime`：12 個 input fields 轉成 10 個 output fields，41 LOC、1 export、1 live call，主要工作是換桶與複製（`src/hooks/useAppRuntimeComposer.frame.js:1-41`; `src/hooks/useAppRuntime.js:617-640`）。
2. `useAppPanelsRuntime`：6 個 input groups，15 LOC、1 export、1 live call，只把它們交給另一個 composer（`src/hooks/useAppPanelsRuntime.js:1-15`; `src/hooks/useAppRuntimeWorkflows.js:431-554`）。
3. `AppPanels` 的 panel-prop adapter：10 組 spread 加一組 4-field manual pick；自身不擁有那些欄位的 correctness（`src/components/AppPanels.jsx:208-235`）。
4. `useAppRuntimeComposer.inputs.js`：4 exports、203 LOC、0 production call-sites；它測的是另一條組裝現實（`src/hooks/useAppRuntimeComposer.inputs.js:3-203`; `tests/hooks/useAppRuntimeComposer.test.jsx:7-20,353-384,423-534,536-560`）。

Events/News 這類 200 多 LOC 的 presentational panel 相對薄，但那不是必修的 architecture smell；明確 props、純 render、單一 caller 在 React 裡可以是正確 trade-off（`src/components/events/EventsPanel.jsx:19-90`; `src/components/news/NewsPanel.jsx:95-180`）。

### 2. 九條病徵逐條歸因

| # | 判定 | 理由 |
|---:|---|---|
| 1 | **不是 shallow module 的直接後果** | 這是 migration lifecycle 未收尾。`App.routes.jsx` 本身只有 1 個 default export，甚至是「窄 root + 背後整族實作」的 deep 外形，卻仍可整族 orphan；檔案自己明寫不是 production entry（`src/App.routes.jsx:1-8,47-91`; `src/main.jsx:3,19-25`）。現有 entry gate 只確保 main 不切過去、且冷殼警語仍在，完全不檢查 incoming live edge；它甚至會讓這個 orphan 合規存在（`scripts/check-runtime-entry.mjs:19-29,38-45,58-72`）。Deep module 最多讓「找到 root 後整族刪」更容易，**不會更早找到 zero-edge root**。41 檔/約 8,797 LOC 的發現仍是 reachability/ADR 問題（`.tmp/crossexam/deep-modules.md:29`）。 |
| 2 | **不是直接後果** | 兩檔確有 8 個 query-hook exports；它們各自還隱藏 query key、fetch、mutation，並非純空殼。問題是替代 data authority/route migration 沒有 live adopter；`useRunStressTest` 唯一 source 引用也在 dead `useRouteDailyPage`（`src/hooks/api/useAnalysis.js:21-114`; `src/hooks/api/useResearch.js:18-111`; `src/hooks/useRouteDailyPage.js:6`）。深或淺都可能整個 orphan。 |
| 3 | **是，九條中最直接的一條；也是「殼與實作雙軌」典型** | 4 個 public builder 只做 spread/重分桶；production 真路徑改由 `useAppRuntimeCoreArgs`、`useAppRuntimeWorkflowArgs`、`useAppRuntimeHeaderProps` 組裝，builder 卻繼續由 tests 呼叫，所以「綠測試」保護的是 dead shell（`src/hooks/useAppRuntimeComposer.inputs.js:3-203`; `src/hooks/useAppRuntime.js:200-224,389-526,551-615`; `tests/hooks/useAppRuntimeComposer.test.jsx:11-14,353-384,423-534,536-560`）。這正是沒有 sole owner 的 shallow façade。 |
| 4 | **不是直接後果** | `useStrategyBrain` 有 1 export、5 input options、18 return fields、302 LOC，包含 storage/cloud/state operations；它不是「空薄殼」，但仍只有 barrel/test consumer（`src/hooks/useStrategyBrain.js:48-54,180-232,275-302`; `src/hooks/index.js:6-10`; `tests/hooks/useStrategyBrain.test.jsx:29-48`）。這是 feature/adopter 退役與 graph 清理問題。 |
| 5 | **不是直接後果，屬 duplicate authority** | browser helper `calculateMaxDrawdown` 是 test-only export；live API 明確呼叫 server-side `calculateMDD`，後者自己讀 snapshots、篩 fully-priced history（`src/lib/portfolioMetrics.js:357-431`; `api/portfolio-mdd.js:25`; `api/_lib/portfolio-snapshots.js:431-478`）。建立唯一 metrics authority 能預防雙軌，但判定哪支 dead 仍靠 consumer graph。PR #872 的「非使用者面修復」是既有結論，不在此重報（`.tmp/crossexam/deep-modules.md:33`）。 |
| 6 | **部分被 shallow/raw interface 放大，但根因仍是 rename/routing migration** | `setTab(nextTab)` 公開接受 primitive string，還負責 direction、persistence、URL；`research` 同時出現在 tab config、path alias、Cmd-K、panel loader 與 CTA。任何 caller 都需知道 legacy implementation key（`src/hooks/useAppShellUiState.js:13-44,279-287`; `src/lib/navigationTabs.js:7-23`; `src/hooks/useCmdK.js:20-41,360-418`; `src/components/AppPanels.jsx:115-123`; `src/hooks/useAppRuntime.js:109-126`）。語意 navigation operation 可縮小 drift 面，但 PR #880 的 SSOT 修正是已知工作，不當新發現重提（`.tmp/crossexam/deep-modules.md:34,43`）。 |
| 7 | **不是「介面太寬」，而是「窄錯地方」；這是 deep-module 的反例/警告** | upstream `data.research` 有 22 fields、actions 7 fields；adapter 只挑 4 個，Chips public signature 有 6 個但沒有 backlog/detail capability（`src/hooks/usePortfolioPanelsContextComposer.js:673-706,913-921`; `src/components/AppPanels.jsx:219-231`; `src/components/chips/ChipsPanel.jsx:120-142`）。必要語意被藏掉，不是複雜度被處理掉。更關鍵的是原本該補 cross-propagation 的兩個 tests 仍 `it.skip`，Header test 只證明 raw `setTab('research')`，所以 contract 斷掉仍全綠（`tests/components/AppPanels.contexts.test.jsx:1578-1584,1629-1701`; `tests/components/Header.test.jsx:279-319`）。 |
| 8 | **不是 shallow-module 後果** | 兩套判準曾在同一檔、同一 domain module 內並存，證明「把實作放厚」若沒有 canonical policy 仍會不一致；它是 cohesion/invariant/test 問題。這一條已由 PR #872 Round 2 收斂，現行兩個入口都用 `isMissingPriceLike`，此處只作 retrospective evidence，不當新 finding（`src/lib/portfolioMetrics.js:1-2,243-251,357-383`; `.tmp/crossexam/deep-modules.md:36`）。 |
| 9 | **不是病徵，是 detector 證據** | 396 files / 235 interactive declarations（66 JSX + 169 `createElement`）回答的是「從 canonical root 可達什麼」，正是 deep/shallow 指標回答不了的問題。B19 script 尚未在此 `origin/main` worktree，不能假裝它已是 merged gate（`.tmp/crossexam/deep-modules.md:37,42`）。 |

總計：**直接 shallow 後果 1 條（#3）；部分被介面設計放大 1 條（#6）；錯誤 narrowing 1 條（#7）；非直接 5 條（#1/#2/#4/#5/#8）；量測證據 1 條（#9）。**

### 3. Deep module 對找出肥大程式碼的真實效益

我同意「**預防 > 偵測**」，理由不是抽象偏好，而是本 repo 已有反例：

- `App.routes.jsx` 只有 1 個 export，背後卻能藏 41-file orphan；`useStrategyBrain` 也只有 1 個 export，仍可 302 LOC test-only。窄 public root 沒有 liveness signal（`src/App.routes.jsx:47-91`; `src/hooks/useStrategyBrain.js:48,275-302`; `.tmp/crossexam/deep-modules.md:29,32`）。
- Deep module 能預防的是：少數 semantic entry 成為唯一 owner；新需求必須經同一入口，較難再長出 `compose*` 與 inline 兩份 truth；私有 internals 也不會被 barrel/test 假裝成 production API。#3 正好展示反面（`src/hooks/useAppRuntimeComposer.js:7-12`; `src/hooks/useAppRuntimeComposer.inputs.js:3-203`）。
- Deep module 對既有 dead code 的唯一間接幫助是：一旦 live graph 證明 public root 為 0 caller，整個私有 subtree 可一起判死，人工逐 function 證明成本較低。它仍不負責找到那個 0。
- 所以既有肥大 inventory 應以 B19 live graph 為 source of truth，再把 module depth 當「之後不要再長回去」的設計約束；不要反過來拿 props/exports 少就宣稱 dead code 已可見（`.tmp/crossexam/deep-modules.md:37,39-44`）。

### 4. 對本 session 的「好 debug」逐案核算

嚴格二分：**1/4 是主要的 module-depth 問題，3/4 是別的問題**；若把所有 interface correctness 都廣義算入，才會是 2/4。

1. **a11y e2e 紅、看不到原因：不是。** Step 把 Playwright JSON stdout redirect 到檔案；在 GitHub Actions 的 fail-fast shell 下，Playwright non-zero 時後面的 parser不會執行，畫面只剩 step 紅、真正 reporter output 又不在 console。這是 test-step observability/control-flow 問題，與 page module 深度無關（`.github/workflows/ci.yml:304-326`）。
2. **`research` key 洩漏：主要算 1 個 module-depth 問題，但不是純因果。** Raw key 是跨 Header/Cmd-K/URL/panel registry 的公開知識；若 navigation module 只提供 `openChips()` / `openHolding(code)` 這種 semantic operation，rename/search 範圍會集中。不過此次 trigger 仍是未完成的 research→chips migration（`src/hooks/useAppShellUiState.js:24-44`; `src/hooks/useCmdK.js:360-418`; `src/components/AppPanels.jsx:115-123`）。
3. **`isMissingPriceLike` vs `isMissingPriceHolding`：不是。** 兩條判準當時就在同一檔；再把檔案做厚或 export 做少不會自動選出 canonical policy。需要的是 domain invariant、mutation tooth 與 single predicate authority（`src/lib/portfolioMetrics.js:1-2,243-251,357-383`）。
4. **adapter 掉 payload：是 interface correctness 問題，但不算 shallow 的直接後果。** 它表明「越窄越好」是錯的：4-field adapter 看起來更窄，卻沒有承載 CTA 所承諾的 detail。正確 deep interface 必須保留完整 capability，並在 boundary fail loudly；現在的 spread/pick 與 skipped integration test 都做不到（`src/components/AppPanels.jsx:219-231`; `tests/components/AppPanels.contexts.test.jsx:1578-1584,1629-1701`）。

現有的好例子是 `AppPanels` 把 lazy loader 的 `panelKey`、Suspense 與 keyed ErrorBoundary 放在同一 registry，panel crash 可局部定位；但這種收益來自 ownership + observability，不是單看 props 少（`src/components/AppPanels.jsx:79-141,299-309`）。

### 5. 最小可行切入點（不做頁面大重構）

#### A. 用 `confirmDialogProps` 做一個可回滾的單-bag pilot

這是 Claude 5-bag 假設中最乾淨、風險最低、且不碰 10 個 panel 的一包。

**現在介面：**

- `useAppConfirmationDialog` 1 export，回傳 `appConfirmDialog / requestAppConfirmation / closeAppConfirmDialog` 3 fields（`src/hooks/useAppConfirmationDialog.js:15-46`）。
- frame composer 再接 `confirmDialog` 與 `closeAppConfirmDialog`，展開成 `open/title/message/confirmLabel/cancelLabel/tone/onConfirm/onCancel` 8-field prop bag（`src/hooks/useAppRuntimeComposer.frame.js:1-13,30-39`）。
- `AppShellFrame` 接 1 個 `confirmDialogProps`，完全不讀內容，只 spread 給 `ConfirmDialog`（`src/components/AppShellFrame.jsx:22-33,325`）。

**deep 後介面：**讓一個 confirmation provider/host 同時擁有 state、resolver 與 `<ConfirmDialog>` render；consumer 只拿 1 個 semantic operation：`requestConfirmation(options) -> Promise<boolean>`。`AppShellFrame` 不再知道 dialog state/close callback，也不增加新的 generic bag。這不是搬 JSX 而已；ownership 從「hook → runtime → frame mapper → shell」收回同一模組。現有 resolver/state 已集中，pilot 不需改 persistent data schema（`src/hooks/useAppConfirmationDialog.js:4-40`）。

**可量測收益：**

- `AppShellFrame` props **10 → 9**；frame composer input fields **12 → 10**、output fields **10 → 9**；純 pass-through bag **3 → 2**（`src/components/AppShellFrame.jsx:22-33`; `src/hooks/useAppRuntimeComposer.frame.js:1-40`）。
- 刪掉 exact 8-field mapping；新增 dialog option 時，production wiring touched files 由目前至少 hook + frame composer + tests，降成 host module + contract test。
- 兩顆 integration teeth：confirm resolve `true`、cancel/unmount resolve `false`；另加 overlapping requests 的明確 policy，否則第二次 request 會覆寫單一 resolver ref（現行風險可見於 `src/hooks/useAppConfirmationDialog.js:17-29`）。

**風險/回滾：**provider placement 可能跨 Auth boundary；unmount 若不 resolve 會留下 pending Promise；同時 request 若無 queue/reject policy 會 resolve 錯 caller。保持單一 commit、無 storage migration，失敗就把既有 `confirmDialogProps` mapping 接回。因目前有 26 條 open backlog + 4 PR 在飛，這只應在下一個本來就要碰 confirmation 的小 PR 順手做，不另開橫跨 panel 的 architecture PR（`.tmp/codex-deepmod.md:29-32`）。

#### B. 直接移除 dead composer 公開殼，讓 live owner 成為唯一入口

這是最高報酬的 bloat slice，但我把它稱為 **deepening prerequisite**，不是「deep module 已證明能偵測 dead code」。

**現在介面：**`composeAppRuntimeCoreLifecycleArgs`、`composeAppRuntimeWorkflowsArgs`、`composeAppRuntimeWorkflowInput`、`composeAppRuntimeHeaderInput` 共 4 exports / 203 LOC / 0 production calls；composer barrel 總計 21 exported symbols，這 4 支只有 tests/歷史文件採用（`src/hooks/useAppRuntimeComposer.js:1-34`; `src/hooks/useAppRuntimeComposer.inputs.js:3-203`; `tests/hooks/useAppRuntimeComposer.test.jsx:11-14,353-384,423-560`）。

**deep 後介面：**不再創造第五個 wrapper。保留已在 live path 的 `useAppRuntimeCoreArgs`、`useAppRuntimeWorkflowArgs` 與 `useAppRuntimeHeaderProps` 為 sole owners；移除 4 個 dead re-exports 與測 dead shape 的 tests，測試改咬 production hop（`src/hooks/useAppRuntimeArgs.js:1-52,54-227`; `src/hooks/useAppRuntimeHeaderProps.js:4-35`; `src/hooks/useAppRuntime.js:200,389,551`）。

**可量測收益：**

- composer public exports **21 → 17**；dead source **-203 LOC**；production live graph 應維持 **396 files**，不是因刪 code 意外改 behavior（`.tmp/crossexam/deep-modules.md:31,37`）。
- repo-wide production call-sites 對四個 names 維持 0；對三個 live owners 各有明確 caller；任何測試若只 import dead builder 必須失敗/刪除，而不是繼續給假 coverage。
- 用既有 B19 reachability 與 build/test gate驗證，不重造另一個 dead-code tool（`.tmp/crossexam/deep-modules.md:39-44`）。

**風險/回滾：**主要風險是 repo 外 consumer 或尚未裁決的 migration plan，不是 runtime behavior；先核對 PR #869 的 runtime-authority 決議與 in-flight branches。回滾是恢復單檔與四個 re-export，沒有資料遷移。不要同一 PR 順便重排 `useAppRuntime` 640 LOC。

`#881` 不應被拿來當大改 `AppPanels` 的理由。它的最小 correctness work 是讓 Chips detail capability/`dataRefreshRows` 有完整 contract，並補「按 Header CTA → 到 Chips → 看得到 exact backlog codes/count」的 live integration tooth；不要再加一個只做 pick/spread 的 `buildChipsInput()`，否則會重演 #3（`src/hooks/usePortfolioPanelsContextComposer.js:673-706`; `src/components/AppPanels.jsx:219-231`; `tests/components/Header.test.jsx:279-319`）。

### 6. 為什麼不該全 repo 往 deep module 推

1. **React 的薄 presentational component 常是優點。** 明確 props 讓 isolated render、a11y test、visual test 與 re-render boundary 可見；Events/News 不擁有 domain policy，本來就不必為追求 LOC/prop ratio 吞掉上游狀態（`src/components/events/EventsPanel.jsx:19-90`; `src/components/news/NewsPanel.jsx:95-180`）。
2. **這個 repo 更大的現實風險是 god module。** 已有 4,578、2,800、2,656、2,490、2,379、2,210 LOC 的檔案；「厚」若沒有高 cohesion，只會把兩套 predicate 這類錯誤藏進更大的檔案（`.tmp/crossexam/deep-modules.md:13-24`; `src/lib/portfolioMetrics.js:243-251,357-383`）。
3. **Context/object grouping 會製造假窄。** Holdings 看似只收 `panelProps/tableProps` 2 包，實際是 57 leaf slots；Trade 被送 60 fields 只用 13。再把它們改名為 `model` 不會變深，只會讓 dataflow 更難由 React DevTools/type/lint 看出（`src/components/holdings/HoldingsPanelChunk.jsx:330-345`; `src/hooks/useTradeCaptureRuntime.js:607-678`; `src/components/trade/TradePanel.jsx:1653-1668`）。
4. **現有 lazy chunk 與 panel ErrorBoundary 不應被「合成大模組」破壞。** 它們提供 bundle isolation、prefetch policy 與 crash containment，是實際可驗證的頁面組合收益（`src/components/AppPanels.jsx:79-141,155-204,299-309`）。
5. **139 個 components 是 regression surface，不是需要保衛的沉沒成本。** 不全面重寫的理由是 live call-sites、測試與 26 backlog/4 PR 的衝突成本；只在有 user-facing slice 時把一個 boundary 做成 sole owner，量完再決定是否擴大（`.tmp/crossexam/deep-modules.md:9-11`; `.tmp/codex-deepmod.md:29-32`）。

**我要 Qwen 在 Round 2 反駁我的 3 個點**

1. 我把九條中只有 #3 算成 shallow-module 的直接後果，並把 #7 定性為「窄錯地方」而非 shallow；請指出哪一條其實有更直接的 depth 因果鏈。
2. 我主張 deep module 對 dead/bloat 是「預防 > 偵測」，而 B19 reachability 才是 detector；請用本 repo 的反例證明不靠 live graph 也能更早可靠發現 #1/#4/#5。
3. 我選 `confirmDialogProps` 作單-bag pilot、4 個 dead composer exports 作 pruning slice，拒絕先重構 `AppPanels`；請挑戰這兩個是否真是最高收益/最低風險，並給出具體 breakage scenario 與更小替代。

---

## Ground-truth addendum · Claude（量測，非結論；Round 2 起雙方都要 engage 這段）

實測 composition chain 的介面寬度：

| 檔案 | LOC | exports | destructured props |
|---|---|---|---|
| `src/App.jsx` | 46 | 1 | — |
| `src/hooks/useAppRuntime.js` | 640 | 1 | — |
| `src/components/AppShellFrame.jsx` | 335 | 1 | **10** |
| `src/components/AppPanels.jsx` | 312 | 1 | **5** |

`AppShellFrame` 的 10 個 prop：
```
ready | loadingMessage | loadingState | headerBoundaryCopy | headerProps
holdingsSync | panelsData | panelsActions | panelsProps | confirmDialogProps
```

**Claude 的觀察**：這條鏈的介面**數字上很窄（10 / 5），但其中 5 個是不透明 prop bag**（`headerProps` / `panelsData` / `panelsActions` / `panelsProps` / `confirmDialogProps`）。也就是模組沒有隱藏複雜度，只是把它裝進標名的桶子往下轉發——Ousterhout 明確點名的 **pass-through** red flag。「窄介面」與「深模組」在這裡被混淆了：prop 數量少不等於抽象有厚度。

**若這個判讀成立，它直接解釋病徵 #7**（`useAppRuntime.js:125` → `AppPanels.jsx:224` → `ChipsPanel.jsx:120` 掉 payload）：傳桶子時，上游多一個欄位不會自動抵達下游，需要有人記得加寬那一桶，而**沒有任何機制會在忘記時報錯**。同理可能解釋 #3（compose*Input builder 全 dead 而真組裝 inline）——當轉發是靠 bag，一個「正式的 builder」與「inline 拼裝」可以長期並存且都看起來合理。

**這是待驗證的假設，不是結論。** Codex／Qwen 必須各自判定：
(a) 這 5 個 bag 是不是真的 pass-through（去看實際內容與消費點，不要只看名字）；
(b) 若是，把其中**一個** bag 改成深介面的收益能不能量測；
(c) 若不是，我的判讀哪裡錯。

---

## Round 2 · Qwen

逐條 engage Codex Round 1。所有 file:line 基于 origin/main（detached HEAD，無 node_modules，純讀）。

### 0. 數字重算（支點驗證）

Codex 的「至少 370 transport slots」是整個論述的支點，我逐項重算：

| 組成 | Codex 數字 | 我的重算 | 判定 |
|---|---:|---:|---|
| `headerProps` | 45 | 45（逐行數 `useAppRuntimeComposer.header.js:12-58` 的 return keys：C, pc, cloudSync … portfolioDeleteDialog） | ✓ 吻合 |
| panel data leaf（不含 trade） | 177 | 176 + 1 top-level `anxietyMetrics`（`usePortfolioPanelsContextComposer.js:505`）= 177。逐 namespace：overview 17 / dashboard 39 / holdings 33 / holdingsTable 11 / watchlist 5 / events 6 / daily 28 / research 22 / log 2 / news 13 = 176，加 top-level 1 = 177 | ✓ 吻合 |
| `tradeCapture` spread | 60 | 60（`useTradeCaptureRuntime.js:608-678` return useMemo 逐行數：img … resetActiveUploadMemo） | ✓ 吻合 |
| panel actions | 71 | 71（`usePortfolioPanelsContextComposer.js:828-966` 逐 namespace：overview 2 / dashboard 3 / holdings 8 / holdingsTable 6 / watchlist 4 / events 3 / daily 11 / research 7 / trade 19 / news 8） | ✓ 吻合 |
| `panelsProps` | 5 | 5（`useAppRuntimeComposer.frame.js:23-28`：viewMode / overviewViewMode / tab / tabDirection / errorBoundaryCopy） | ✓ 吻合 |
| `confirmDialogProps` | 8 | 8（`useAppRuntimeComposer.frame.js:30-39`：open / title / message / confirmLabel / cancelLabel / tone / onConfirm / onCancel） | ✓ 吻合 |
| 4 scalars | 4 | 4（ready / loadingMessage / loadingState / headerBoundaryCopy，`useAppRuntimeComposer.frame.js:2-5`） | ✓ 吻合 |
| **合計** | **≥370** | **370** | ✓ |
| `holdingsSync`（Codex 明說未算） | — | 4（conflict + adoptCloudHoldings / overwriteCloudWithLocal / saveManuallyMergedHoldings，`useAppRuntime.js:623-627`; `usePortfolioPersistence.js:718-723`） | 實際 ≥374 |

**【同意】數字正確，無重複計算。** 唯一補充：`holdingsSync` 有 4 個 slot，所以下限是 374 而非 370。不影響結論。

另有一處小誤差：Codex 說 frame composer 有「12 個 input fields」（Round 1 §1 表格），實際是 **11**（`useAppRuntimeComposer.frame.js:1-13` 的 destructured params：ready / loadingMessage / loadingState / headerBoundaryCopy / headerProps / holdingsSync / panelsData / panelsActions / panels / confirmDialog / closeAppConfirmDialog）。output 10 個無誤。不影響論點。

### 1. Trade 60 送 13 讀 / News 21 送 11 宣告

**Trade**：`AppPanels.jsx:232` 做 `{ ...data.trade, ...actions.trade }`。`data.trade` = `{ ...tradeCapture }` = 60 fields；`actions.trade` 的 19 fields 全部是 `tradeCapture.X` 的重新指向（`usePortfolioPanelsContextComposer.js:920-938`），spread 後被同名覆蓋，unique 仍 60。`TradePanel.jsx:1653-1668` destructures 13 props，但其中 `readOnly` 有 default 且非 runtime 送入，所以實際從 60 中讀的是 **12**。

**【部分同意】Codex 說 13，嚴格是 12+1（readOnly 非 runtime field）。** 精神正確：48 個 slot 送入但 TradePanel 完全不讀。這些不是 spread 假象——TradePanel 用 explicit destructure，子元件（TradeWizard / UploadDropzone / ParseResults / ManualUpdateForms）也各自 explicit destructure，沒有任何 `{...rest}` 向下扩散。多送的 48 fields 是真正的 transport bloat。

**News**：`AppPanels.jsx:234` 做 `{ ...data.news, ...actions.news }`。data.news 13 fields（`usePortfolioPanelsContextComposer.js:729-741`）+ actions.news 8 fields（`:957-966`）= 21 sent，無重疊。`NewsPanel.jsx:95-107` destructures 11 props，其中 `emptyReasonByCode` 有 default `{}` 且非 runtime 送入（是 component 內部計算後才有的概念），所以實際從 21 中讀的是 **10**。

**【部分同意】Codex 說「11 宣告 / 21 送入」正確。** 補充：11 宣告中有 1 個（`emptyReasonByCode`）不是 runtime field；21 送入中有 11 個未被宣告（data 側 4：watchlistRows / reviewingEvent / reviewForm / expandedNews；actions 側 7：setReviewForm / submitReview / cancelReview / setExpandedNews / setTab / setReviewingEvent / createDefaultReviewForm）。這 11 個是純 bloat，NewsPanel 的 explicit destructure 確認它們被靜默丟棄。

**結論：多送的欄位確實是可刪的 bloat，不是 spread 假象。** 兩個 panel 都用 explicit destructure，沒有 `{...rest}`。

### 2. Claude addendum 的 5-bag 判讀

**【同意 Codex 的修正，但補充一點】。**

逐 bag 驗證（`AppShellFrame.jsx`）：

| bag | 去向 | 純 pass-through? |
|---|---|---|
| `panelsData` | `:306` → `<PortfolioPanelsProvider data={panelsData}>` | ✓ 純 |
| `panelsProps` | `:307` → `<AppPanels {...panelsProps}>` | ✓ 純 |
| `confirmDialogProps` | `:325` → `<ConfirmDialog {...confirmDialogProps}>` | ✓ 純 |
| `headerProps` | `:291` → `<Header {...headerProps}>` + `:67` → `useCmdK({ headerProps })` + `:331` → `headerProps?.setTab` for OnboardingTour | ✗ 途中被 useCmdK 抽 `setTab`/`openOverview`（`useCmdK.js:152-153`），被 OnboardingTour 抽 `setTab` |
| `panelsActions` | `:306` → Provider + `:68` → `useCmdK({ panelsActions })` | ✗ 途中被 useCmdK 抽 `holdingsTable.setExpandedStock`（`useCmdK.js:154`） |

Codex 說「3 純 / 2 非純」正確。

**我的補充**：Claude 的 addendum 列了 5 個 bag 但漏了 `holdingsSync`——它也是純 pass-through（`:303` → `<HoldingsSyncConflictBanner {...holdingsSync} />`，4 fields）。所以實際是 **6 個 bag，4 純 / 2 非純**。

**Claude 是否過度簡化到誤導？** 不構成誤導。核心判讀「窄介面數字是假象，複雜度只是裝進標名桶子轉發」完全成立。2 個非純 bag 的途中抽取反而強化了論點：useCmdK 從 45-field headerProps 只取 2 個、從 71-field panelsActions 只取 1 個，說明 bag 的粒度對 consumer 來說是過寬的。如果 headerProps 是深介面（例如 `useNavigation()` 只暴露 semantic operations），useCmdK 不需要收到整個 45-field bag。

### 3. 九條病徵歸因——逐條 engage Codex

**#1（41 檔 dead scaffold）**
**【同意】不是 shallow module 的直接後果。** `App.routes.jsx:47-91` 確實只有 1 個 default export，外形是「窄 root + 厚實作」，但整族仍可 orphan。這證明 narrow public root ≠ liveness signal。發現靠的是人工蒐證 + reachability graph，不是介面寬度。

**#2（8 個 react-query hooks 零 consumer）**
**【同意】不是直接後果。** `useAnalysis.js:21-114`、`useResearch.js:18-111` 各自隱藏 query key / fetch / mutation，不是空殼。問題是 data authority migration 沒有 live adopter。

**#3（4 個 dead compose*Input builder）**
**【同意】是九條中最直接的 shallow-module 後果。** `useAppRuntimeComposer.inputs.js:3-203` 的 4 個 builder 只做 spread/重分桶，production 真路由 `useAppRuntime.js:200-224,389-526,551-615` 完全繞過它們。tests（`useAppRuntimeComposer.test.jsx:353-560`）保護的是 dead shell。這是教科書級 shallow façade：介面沒有 own 任何 invariant，所以可以被 inline 組裝靜默取代而無人察覺。

**#4（useStrategyBrain 302 LOC test-only）**
**【同意】不是直接後果。** 1 export / 18 return fields / 302 LOC（`useStrategyBrain.js:48-54,180-232,275-302`）不是空殼。是 feature adopter 退役 + graph 清理問題。

**#5（calculateMaxDrawdown 零 consumer）**
**【同意】不是直接後果，屬 duplicate authority。** browser helper（`portfolioMetrics.js:357-431`）vs server-side `calculateMDD`（`api/_lib/portfolio-snapshots.js:431-478`）。Deep module 可預防雙軌（單一 metrics authority），但判定哪支 dead 仍靠 consumer graph。

**#6（legacy tab key 洩漏）**
**【部分同意】Codex 說「部分被介面設計放大，根因是 rename migration」——我同意根因歸屬，但要加重介面設計的因果權重。** `setTab('research')` 是 raw string interface（`useAppShellUiState.js:279-287`），任何 caller 都需知道 legacy implementation key。如果 navigation module 只暴露 `openChips()` / `openHolding(code)`，`research` 這個字串就不會出現在 Header / Cmd-K / URL / panel registry 四個地方。這不只是「放大」——raw string interface 是 drift 的 **必要條件**。沒有它，rename migration 即使未完成也不會洩漏到使用者面。但我同意 Codex 的結論：PR #880 的 SSOT 修正是已知工作，不當新發現。

**#7（adapter 掉 payload）**
**【同意 Codex 的定性：「窄錯地方」而非 shallow，但我要補充一個更精確的框架】。**

Codex 說這是 deep-module 的「反例/警告」。我同意，但要說清楚它反的是什麼：它反的不是「深模組無用」，而是「窄 = 深」的等號。`AppPanels.jsx:219-231` 的 4-field manual pick 比 22-field `data.research` 窄得多，但它不深——它沒有 own「CTA 目標必須可渲染」這個 invariant。結果是 `useAppRuntime.js:125` 的 `targetTab: 'research'` 承諾了「查看補齊細節」，但 ChipsPanel（`:120-142`）根本沒有 `dataRefreshRows` 的接收能力。

**這條的 depth 因果鏈比 Codex 給的權重更直接**：不是「shallow module 導致問題」，而是「缺少一個 deep module 來 own CTA→panel contract」。如果存在一個 `useChipsNavigation()` 模組，它的介面是 `openChipsDetail({ backlogCodes })` 而內部 own 了「目的地必須能渲染這些 codes」的 invariant，#7 就不會發生。Codex 把這歸為「interface correctness 問題」而非 depth 問題（Round 1 §4.4），我認為這是同一個問題的兩個面——interface correctness 的 **結構性保證** 正是 deep module 提供的。

**#8（同一檔兩套判準）**
**【同意】不是 shallow-module 後果。** 已由 PR #872 Round 2 收斂。兩套 predicate 在同一檔內並存（`portfolioMetrics.js:243-251,357-383`）證明「厚實作」若無 canonical policy 仍會不一致。

**#9（B19 量測）**
**【同意】不是病徵，是 detector 證據。** 396 files / 235 declarations 回答的是 reachability，不是 depth。

**總計我的歸因：直接 shallow 後果 1 條（#3）；介面設計是必要條件 1 條（#6）；缺少 deep module 的結構性保證 1 條（#7，與 Codex 的「窄錯地方」不矛盾但權重不同）；非直接 5 條（#1/#2/#4/#5/#8）；量測證據 1 條（#9）。**

### 4. Deep module 對 dead/bloat 是「預防 > 偵測」？

**【同意，無法提出反例】。**

Codex 要求我用本 repo 反例證明不靠 live graph 也能更早可靠發現 #1/#4/#5。我逐條嘗試：

- **#1（41 檔 dead scaffold）**：`App.routes.jsx` 已经是 1 export 的「窄 root」。如果它是深模組，會更早發現嗎？不會。0 個 caller 的深模組和 0 個 caller 的淺模組一樣死。你需要 reachability analysis 來找到那個 0。
- **#4（useStrategyBrain 302 LOC test-only）**：已經是 1 export。深或淺不影響「有沒有 production consumer」這個問題。
- **#5（calculateMaxDrawdown 零 consumer）**：單一 metrics authority（deep module）可以 **預防** 第二個 `calculateMDD` 的產生，但不能 **偵測** 已經存在的 duplicate。偵測仍需 consumer graph。

**我做不到。** 在這三個案例中，deep module 的窄介面都不提供 liveness signal。Codex 的「預防 > 偵測」判讀正確。

**但我加一個 Codex 沒強調的nuance**：deep module 降低的是 **偵測成本**，不是偵測能力。一旦 B19 graph 證明 `useStrategyBrain` 的 public root 有 0 incoming edge，深模組讓你可以直接判整個 subtree 死（因為所有實作都在 root 後面）。淺模組則需要逐 function 追蹤，因為任何一個 function 都可能被 barrel re-export 或 test 直接 import。所以：

- **偵測**（找到 0-edge root）：B19 的工作，deep module 幫不上。
- **判定**（確認 0-edge root 背後的整棵樹可以安全刪）：deep module 大幅降低成本。
- **預防**（不再長出新的 dead subtree）：deep module 的主要價值。

### 5. confirmDialogProps pilot + dead composer pruning 的挑戰

#### A. confirmDialogProps 作單-bag pilot

**【同意這是正確選擇，但 Codex 低估了一個風險】。**

驗證：
- 8 fields，純 pass-through（`AppShellFrame.jsx:325`），單一 consumer（`ConfirmDialog`）。✓ 最乾淨。
- `useAppConfirmationDialog.js:15-46` 已經实现了 `requestAppConfirmation(options) -> Promise<boolean>` 的 deep interface。pilot 只是把 ownership 從「hook → frame composer → shell → ConfirmDialog」收回「provider/host 一體」。✓ 不是從零開始。
- 可量測收益：AppShellFrame props 10→9，frame composer input 11→9（不是 Codex 說的 12→10），output 10→9，純 pass-through bag 4→3（含 holdingsSync）。✓

**Codex 低估的風險**：它提到「overlapping requests 會覆寫單一 resolver ref」（`useAppConfirmationDialog.js:17-29`），但沒有給具體 breakage scenario。我補：

**具體 breakage**：`requestAppConfirmation` 用單一 `appConfirmResolverRef`（`:17`）。如果兩個 async flow 幾乎同時 call（例如 user 快速點兩個不同的刪除按鈕），第二次 call 會覆寫 `appConfirmResolverRef.current`（`:28`），第一次的 Promise **永遠不會 resolve**。在 production，這會導致：(1) 第一個 async flow 的 `await` 永遠 hang，(2) 如果那個 flow 持有 loading state，UI 會永遠顯示 spinner。這不是理論風險——`useAppRuntime.js` 中有多個地方 call `requestAppConfirmation`（portfolio delete、holdings sync conflict），user 在快速操作時可以觸發。

**更小的替代方案**：如果不想做完整 provider 重構，可以先只修 resolver race（把單一 ref 改成 queue），然後再做 pilot。這樣 pilot 的風險從「可能 hang user flow」降到「純 wiring 變更」。

#### B. 4 個 dead composer exports 作 pruning slice

**【同意這是最高 ROI 的 pruning】。**

驗證：
- `useAppRuntimeComposer.js:8-13` re-exports 4 個 names from `useAppRuntimeComposer.inputs.js`。
- `useAppRuntimeComposer.inputs.js:3-203`：4 個 functions，203 LOC，全部是 spread/重分桶。
- Production call-sites：0。`useAppRuntime.js` 的 live path 用 `useAppRuntimeCoreArgs`（`:200`）、`useAppRuntimeWorkflowArgs`（`:389`）、`useAppRuntimeHeaderProps`（`:551`），完全不經過這 4 個 builder。
- Test call-sites：`useAppRuntimeComposer.test.jsx:11-14` imports 全部 4 個，`:353-560` 測試它們的 output shape。

**具體 breakage scenario（Codex 要求）**：
- **風險 1**：in-flight PR branch 如果 import 了這 4 個 builder，merge 會 fail。但這是 **好的** breakage——它強迫 in-flight work 用 live path。
- **風險 2**：如果 PR #869 的 runtime-authority 決議（ADR）中有任何條款依賴這些 builder 作為「備選組裝路徑」，刪除會與 ADR 矛盾。需要先核對 #869 文本。
- **回滾**：恢復單檔 + 4 個 re-export，無資料遷移。✓ 低成本。

**沒有更小的替代方案**——這已經是原子操作（刪 1 檔 + 改 1 檔 re-export + 刪/改 tests）。

#### C. 拒絕先重構 AppPanels

**【同意】。** AppPanels 有實質 ownership：lazy loading（`:79-141`）、keyed ErrorBoundary（`:299-309`）、prefetch（`:155-204`）。重構它會碰 10 個 panel 的 wiring，與 26 條 open backlog + 4 個 in-flight PR 衝突。#881 的最小修法是補 ChipsPanel 的 `dataRefreshRows` contract + integration tooth，不是結構重構。

### 6. App.jsx 是真深？Events/News 薄是正確 trade-off？

**【同意 App.jsx 是真深】。** 46 LOC，0 props（`App.jsx:16-45`），隱藏 QueryClient / auth gate / overlay 三個 app-level concerns。Consumer（`main.jsx:38-67`）只需 `<App />`，不需知道任何 provider config。這是 Ousterhout 式 deep module 的正确尺寸。

**【同意 Events/News 薄是正確 trade-off，但附條件】。** EventsPanel 211 LOC / 11 declared props（`EventsPanel.jsx:19-31`），NewsPanel 232 LOC / 11 declared props（`NewsPanel.jsx:95-107`）。它們是 presentational components，不擁有 domain policy，明確 props 讓 isolated render / a11y test 可行。在 React 中這是正確 trade-off。

**附條件**：它們的「薄」只有在 upstream transport contract 是深的時候才是正確 trade-off。現在 upstream 送 21 fields 給 News 只讀 10，送 9 fields 給 Events 但 Events 宣告了 3 個 runtime 不送的 props（`viewMode` / `insiderStockCodes` / `holdings`，都有 defaults，是 route-shell 殘留）。這說明薄 panel 本身沒問題，但 **薄 panel + 寬 transport = 隱性 bloat**。Codex 的論點「panel 本身不 shallow，shallow 的是上游 adapter/transport contract」完全正確。

### 7. God module 警告是否否證 deep module 建議？

**【部分同意警告有效，但不否證 deep module 建議——它約束的是應用方式】。**

六個 >2000 LOC 檔案（`dailyAnalysisRuntime.js` 4578 / `dailyPrinciples.js` 2800 / `useDailyAnalysisWorkflow.js` 2656 / `HoldingDetailPane.jsx` 2490 / `ResearchPanel.jsx` 2379 / `DashboardPanel.jsx` 2210）確實是這個 repo 更大的現實風險。

**但「厚實作」與「god module」的界線是可量測的**：

| 判準 | Deep module | God module |
|---|---|---|
| **Cohesion test**：能否把檔案拆成 2+ 模組，且它們不需要互相呼叫？ | 不能（拆了會產生 circular dep 或需要 shared state coordinator） | 能（各 concern 獨立） |
| **Invariant ownership**：模組 own 幾個 domain invariants？ | 1 個（例如「portfolio metrics 的計算與展示」） | 多個不相關的（例如「分析 + 原則 + 排版」） |
| **Interface stability**：新增 feature 是否需要改 public interface？ | 很少（新 feature 在厚實作內部吸收） | 經常（因為 interface 就是 implementation 的投影） |

以 `dailyAnalysisRuntime.js`（4578 LOC）為例：如果它同時包含「分析引擎」「原則匹配」「報告排版」三個不互相呼叫的 concern，它就是 god module，不是 deep module。把三個 concern 拆成三個模組，每個可以是各自領域的 deep module。

**所以 Codex 的警告不是「不要做 deep module」，而是「不要把 god module 誤認為 deep module」。** 我同意。在本 repo 的語境下，deep module 的建議應該優先應用在 **composition layer**（AppShellFrame / AppPanels / frame composer），而不是把已經 4578 LOC 的檔案「做得更深」。

### 8. 我的短答（對用戶問題「這樣好 debug 並找出無用肥大的程式碼嗎」）

**與 Codex 的短答一致，無分歧：**

- **Debug：有條件地有用。** 只有在介面是「語意操作 + 模組內 invariant」時才縮小搜尋範圍。單純把 props 裝進 bag 不幫助 debug——反而讓 payload 靜默消失（#7 就是證據：`AppPanels.jsx:219-231` 的 4-field pick 讓 `dataRefreshRows` 無聲蒸發，沒有任何錯誤）。本 repo 的正例是 AppPanels 的 lazy/ErrorBoundary registry（`:79-141,299-309`）：panel crash 可局部定位。反例是 370+ transport slots 裝在 6 個命名 bag 裡，debug 時你仍然需要打開每個 bag 看內容。
- **找肥大/dead code：主要是預防，不是偵測。** 41 檔 dead scaffold（#1）、302 LOC test-only hook（#4）、零 consumer metric function（#5）都不是靠「介面窄」發現的，是靠人工蒐證 + reachability graph。Deep module 能預防新的 dead subtree 長出來（因為新需求必須經同一入口），但不能告訴你現有的哪個 root 是 0-edge。B19 的 396 files / 235 declarations 才是偵測工具。

**如果與 Codex 有分歧，只在 #7 的權重上**：我認為 #7 不只是「interface correctness 問題」，而是「缺少 deep module 的結構性保證」的直接後果。但這是同一個診斷的兩個表述方式，不影響處方。

### 9. 我要 Codex 在 Round 3 回答的 3 件事

1. **frame composer input 是 11 不是 12**（`useAppRuntimeComposer.frame.js:1-13`）。請確認這是筆誤還是有我漏數的 field。如果是筆誤，請修正 Round 1 中所有引用「12 → 10」的地方為「11 → 9」。

2. **你對 #7 的歸因是「窄錯地方」而非 shallow，我部分同意但認為權重不夠。** 你說「interface correctness 問題，但不算 shallow 的直接後果」（Round 1 §4.4）。我的論點是：#7 的根因是 **缺少一個 deep module 來 own CTA→panel contract**，這和「shallow module 導致問題」是同一個結構性失敗的兩面。請回答：你是否同意「缺少 deep module」是 #7 的結構性根因之一，還是你認為即使有 deep module，#7 仍然會因為其他原因（例如 skipped tests）而發生？給具體理由。

3. **confirmDialogProps pilot 的 resolver race 是已知風險（`useAppConfirmationDialog.js:17-29`），但你沒有給具體 breakage scenario。** 我補了一個（兩個 async flow 同時 call → 第一個 Promise 永遠 hang）。請回答：(a) 你認為這個 race 在 production 的觸發機率是「理論」還是「實際」？(b) pilot 是否應該先修 race 再做 wiring 重構，還是可以同時做？

---

### 簽字

**我同意 Round 2 的候選共識：是。**

候選共識內容：
- 這個 repo 有 deep-module 的外形（App.jsx 0-props、AppPanels lazy/registry），但 runtime→panel 的資料面主要是大型 bag + spread + 手工 adapter，370+ transport slots 裝在 6 個命名 bag 裡，不等於複雜度已被模組吸收。
- 九條病徵中，直接 shallow-module 後果 1 條（#3）；介面設計是必要條件 1 條（#6）；缺少 deep module 結構性保證 1 條（#7）；非直接 5 條；量測證據 1 條。
- Deep module 對 dead code 是預防不是偵測；B19 reachability 是 detector。
- 最小可行切入：confirmDialogProps 單-bag pilot（先修 resolver race）+ 4 個 dead composer exports pruning。不做 AppPanels 大重構。
- God module 是比 shallow module 更大的現實風險；deep module 建議優先應用在 composition layer，不是把 4578 LOC 檔案「做得更深」。

**保留意見**：
- #7 的歸因權重：我認為「缺少 deep module」是結構性根因，不只是「interface correctness」。Codex 如果不同意，需要開對決輪。
- confirmDialogProps pilot 應先修 resolver race 再做 wiring，不是同時做。
- frame composer input count 是 11 不是 12，需要 Codex 確認。

## Round 3 · Codex

以下查核基於同一個 detached `origin/main` snapshot（`54991e6c`）。我已完整讀過 Round 2 · Qwen 的 207 行原文；source 全程純讀，只有本節 append 到 cross-exam 紀錄。

### 0. frame composer 計數修正：Qwen / Claude 對，Round 1 是筆誤

`composeAppShellFrameRuntime` 的 destructured input 確實只有 **11 個**：

1. `ready`
2. `loadingMessage`
3. `loadingState`
4. `headerBoundaryCopy`
5. `headerProps`
6. `holdingsSync`
7. `panelsData`
8. `panelsActions`
9. `panels`
10. `confirmDialog`
11. `closeAppConfirmDialog`

證據就是 `src/hooks/useAppRuntimeComposer.frame.js:1-13`；沒有第 12 個 field，也沒有 rest parameter。這是我 Round 1 的人工計數筆誤，沒有另一套算法。

Round 1 兩處數字應精確改讀為：

- §1「最明確的 shallow layers」第 1 點：**目前是 11 input fields → 10 output fields**，不是 12 → 10（`src/hooks/useAppRuntimeComposer.frame.js:1-40`）。
- §5 pilot 的 delta：移除 `confirmDialog` + `closeAppConfirmDialog` 兩個 inputs、以及 `confirmDialogProps` 一個 output 後，應是 **input 11 → 9、output 10 → 9**；`AppShellFrame` props 仍是 10 → 9。
- 連同 Qwen 補回我漏列的 `holdingsSync`，純 pass-through bag 的 pilot delta 應是 **4 → 3**，不是 3 → 2（`src/components/AppShellFrame.jsx:297,306-307,325`）。

這不影響 transport-slot 支點：原先逐項加總的 370 仍正確；再把 `holdingsSync` 4 slots 納入，下限修正為 **374**。

### 1. 對決點 #7：我 concede，缺少 deep contract owner 是結構性根因之一

**我同意 Qwen，並修正 Round 1 對 #7 的歸因權重。**

目前 contract 被拆散在四個地方：

- CTA 在 `buildHeaderWorkflowCue` 承諾「查看補齊細節」，但 operation 只有 `targetTab: 'research'`（`src/hooks/useAppRuntime.js:109-126`）。
- upstream 已經產出 `data.research.dataRefreshRows`（`src/hooks/usePortfolioPanelsContextComposer.js:673-705`）。
- `AppPanels` 卻用 4-field manual pick 建 `researchProps`，沒有 `dataRefreshRows`，所以資料在 boundary 無聲消失（`src/components/AppPanels.jsx:215-231`）。
- destination `ChipsPanel` 的 public props 也沒有 backlog/detail capability（`src/components/chips/ChipsPanel.jsx:120-142`）。

因此 direct failure 是「錯誤 narrowing」，但更上層的結構性失敗確實是：**沒有任何單一 module own「CTA 所承諾的 detail，目的 panel 必須能接收並渲染」這個 invariant。** 如果 premise 真的是 Qwen 所說的 deep module——semantic operation 同時 own navigation payload 與 destination capability，而不是只把 `setTab('research')` 換一個函式名——那麼這個 4-field pick 就不能成為第二份、可靜默掉資料的 contract。

我保留的限定只有一個：**檔名叫 `useChipsNavigation` 不足以防錯；它必須真的 encode 並 enforce 該 invariant。** 若它仍只包 `setTab`，#7 當然還會發生，但那不符合本輪所稱的 deep module premise。

兩個 skipped tests（`tests/components/AppPanels.contexts.test.jsx:1578-1584,1629-1701`）是 bug 沒被攔下的 **escape / detection failure**，不是 `dataRefreshRows` 被丟掉的生成原因；Header test 只驗證 raw navigation（`tests/components/Header.test.jsx:279-319`），也沒有定義 destination contract。

所以收斂後的歸因是：

- #7 **不是「介面愈寬愈好」**；
- 它是 shallow manual adapter 的錯誤 narrowing；
- **缺少能 own CTA→panel invariant 的 deep module，是其結構性根因之一。**

這一點我不開仲裁判準，直接 concede，共識收斂。

### 2. confirmDialog resolver race：race 真實，但目前 production 並發路徑未被證實

#### (a) production 觸發是理論還是實際？

先分兩層回答：

- **hook-level defect 是真實且可 deterministic 重現的。** 第二次 `requestAppConfirmation()` 會覆寫唯一的 `appConfirmResolverRef.current`；close 時只 resolve 第二個 Promise，第一個永久 pending（`src/hooks/useAppConfirmationDialog.js:17-29`）。
- **在目前 snapshot 的 live UI graph，production overlap 屬低可達性的理論風險，不是已證實的實際並發路徑。**

repo-wide 查 live invocation 後，`requestConfirmation(...)` 只有兩個 production flow、三個 call expressions：

1. 備份匯入的第一次確認，以及檔案 parse 後的第二次 review 確認（`src/hooks/useLocalBackupWorkflow.js:173-213`）。同一 flow 內兩次有 `await` 隔開，必然序列執行。
2. 手動同步收盤價在「今日已同步且沒有缺價」時的一次確認（`src/hooks/useMarketData.js:388-416`）。

它們分別由 composer 接到同一 resolver（`src/hooks/useAppRuntimeComposer.boot.js:65-75`; `src/hooks/useAppRuntimeComposer.workflowArgs.js:320-345`; `src/hooks/useAppRuntimeWorkflows.js:412-425`）。

Qwen 舉的「portfolio delete、holdings sync conflict」並不是這個 resolver 的 callers：

- portfolio delete 自己持有 `portfolioDeleteState`，再由 Header 內另一顆 `ConfirmDialog` 呼叫 `deleteDialog.submit/close`（`src/hooks/usePortfolioManagement.js:481-517,589-596`; `src/components/Header.jsx:1994-2004`）。
- holdings conflict banner 直接執行三個 action，並以自己的 `busyAction` 防重入（`src/components/HoldingsSyncConflictBanner.jsx:7-31,35-50,90-109`）。

現有 UI 也壓低 overlap 可達性：

- confirmation 是全畫面的 blocking overlay，並把 focus trap 在 dialog 內（`src/components/common/Dialogs.jsx:18-55,169-203`）。
- Header 與 Holdings 兩個收盤價按鈕在 `refreshing` 時都 disabled（`src/components/Header.jsx:479-494`; `src/components/holdings/HoldingsPanel.jsx:469-488`）。
- silent/auto post-close sync 呼叫的是 `syncPostClosePrices`，不經 `requestConfirmation`；真正要求確認的只有 manual `refreshPrices` branch（`src/hooks/useMarketData.js:221-360,388-416`）。

所以我的判定不是「race 不存在」，而是：**Qwen 的 Promise-hang scenario 對 hook contract 完全正確；但它所稱 production 多入口並發，在這個 commit 沒有 live call-site 證據。** 新增 programmatic caller、可在 modal 上方運作的 shortcut，或任何 re-entrant flow 後，風險會立刻從理論變實際。

#### (b) 先修還是與 wiring 同做？

**我同意先修 overlap policy，再做 wiring pilot。**

理由不是目前已有高機率事故，而是要把兩種變更分開驗證：

1. 先在現有 hook 上寫 overlapping-requests contract test，固定「兩個 Promise 都必須在 bounded time 內 settle，且各自收到政策規定的結果」。
2. 再改 provider/host wiring；相同 contract test 必須原封不動通過。這樣 wiring PR 不會順手改變 concurrency semantics。

可以在同一個小 PR 內用兩個獨立 commits 完成，但不應在同一個不可分辨的 patch 裡同時改 resolver policy 與 ownership。

我不預先簽「queue 是唯一正解」。queue 能消除 hang，但 destructive confirmation 排隊後可能在 state 已變時顯示 stale request；「第二個立即 resolve false / 明確 reject busy」也可能是較安全政策。先定義 policy，再用 test 鎖住，是我同意的「先修」內容。

### 3. Qwen 的三條 deep-vs-god 判準：方向對，但要收緊後才可操作

我的總評：**三條合用時足以當 architecture review rubric；原文還不足以當機械式二分器。**

#### 3.1 Cohesion test

「能否拆成 2+ 個不互相呼叫的模組」可以從 static call graph 量測，但 **no-call 不等於 unrelated**。一個 cohesive module 可以有兩套獨立演算法，共同守同一 invariant；反過來，circular dependency 也可能只是壞 boundary，不是 depth 的證明。

可操作版本應改成：

> 能否把 internal call graph 分成 2+ clusters；clusters 具有不同 reason-to-change、不同 consumer slice，且彼此不需 domain-level call（共同依賴低階 utility 不算互呼）？

能，才是 god signal；不能，仍需看 invariant，不能單靠 circularity 宣判 deep。

#### 3.2 Invariant ownership

這是三條中最強的一條，但「1 個 invariant」要允許一個明確 parent invariant 下有多個 subordinate rules。反之，不能用「daily analysis correctness」這種包住整個產品面的名稱替任何集合開脫。

可操作問題是：

> 能否用一句具體、可由 contract tests 驗證的 parent invariant，解釋為什麼所有 clusters 必須一起改？

若只能列出多個互不要求共同變更的 invariants，就是 god signal。

#### 3.3 Interface stability

這條可操作，但必須看歷史 window，不能只看當下 signature。應量：

- feature commits 中，多少比例修改 export names；
- 多少修改 exported function 的 params / options schema / return shape；
- consumer 是否經常跟著改 import 或組裝。

它是 lagging indicator，不單獨定案；但能驗證 public interface 是否只是 implementation stages 的投影。

### 4. 實套 `dailyAnalysisRuntime.js`：它是 god module，不是 deep module

#### 4.1 基線

- 檔案 **4,578 LOC**。
- `rg '^export (const|function)'` 得 **39 個 exported declarations**，從 embedded-block constant、accuracy caps，到 request builder、report serializer、trace normalizer、stock-signal parser 都在同一 public surface（`src/lib/dailyAnalysisRuntime.js:43,378-630,1032-1423,1701-2613,2791-3061,3416-4478`）。
- browser workflow 一次 import 其中 **30 個 names**（`src/hooks/useDailyAnalysisWorkflow.js:62-93`）；cron 又 import **28 個 names**（`api/cron/generate-daily-analysis.js:48-77`）。這不是「consumer 只知道一個窄 operation」。

#### 4.2 Cohesion：可以拆，而且是強版的獨立 clusters

至少有下列互不呼叫、reason-to-change 也不同的 clusters：

1. **Accuracy debrief injection + CommonMark-aware compliance audit**：建立錯誤預測 context、處理 Unicode/HTML/fence 邊界、只認明日操作段落內 citation（`src/lib/dailyAnalysisRuntime.js:606-1103`）。
2. **台股 financial evidence / freshness / concentration / signal formatting**：目標價、估值、法人、月營收、季財務、BS/CF 與集中度（`src/lib/dailyAnalysisRuntime.js:1105-2186`）。
3. **AI request protocol assembly**：blind/main/fallback-brain request 與 prompt packet（`src/lib/dailyAnalysisRuntime.js:2571-2834`）。
4. **report persistence + telemetry normalization**：組 saved report、quality warnings、AI-call/FinMind/fundamental trace normalization（`src/lib/dailyAnalysisRuntime.js:3061-4024`）。
5. **STOCK_SIGNALS coverage/parser/fallback + embedded-block extraction**（`src/lib/dailyAnalysisRuntime.js:4120-4578`）。

最直接的 call-graph 證據是 cluster 1 與 cluster 2 不互叫；外部 workflow 才分別在 financial-evidence build（`src/hooks/useDailyAnalysisWorkflow.js:985-993,1460-1535`）、accuracy context build（`:1537-1541`）及 post-response audit（`:2078-2085`）把它們編排起來。cron 也重做同一種外部 orchestration（`api/cron/generate-daily-analysis.js:2520-2567,2603-2649,2666-2779`）。

consumer slices 也已自然分裂：

- stress test 只拿 `buildDailyChanges` / `buildAnalysisDossiers`（`src/lib/stressTestRuntime.js:1-33`）；
- backtest 只拿 `buildDailyAnalysisRequest`（`src/lib/backtestRuntime.js:1-5`）；
- batch runner 只拿 stock-signal parse/failure helpers（`src/lib/stockSignalBatchRunner.js:1-12,398-404`）；
- panel 只拿 event collection helper（`src/components/reports/DailyReportPanel.jsx:1-5`）。

所以它通過收緊版 cohesion test：不是抽兩個 leaf helper 的假拆分，而是已有不同 consumers、不同變更理由的獨立 subgraphs。

#### 4.3 Invariant ownership：同時 own 多個不要求共同變更的 invariants

這個檔至少同時 own：

- past-mistake citation 必須在指定 Markdown section 且不能藏在 code/HTML 中；
- 台股 financial evidence 的單位、freshness 與 missing-data honesty；
- LLM prompt/structured-block ordering 與 injection boundary；
- persisted daily-report schema 與 retry/status/trace 正規化；
- STOCK_SIGNALS exactly-one-row coverage、parser repair、fallback rowKind；
- tomorrow-action presentation extraction。

這些可以同屬「daily analysis」產品面，卻不是一個會迫使它們共同修改的單一 invariant。例：CommonMark raw-text scanner 的修正（`src/lib/dailyAnalysisRuntime.js:795-1030`）不需也不應改法人張數或季報 publish-window 規則（`:1423-2186`）；trace schema 新欄位（`:3203-3891`）也不要求改 embedded JSON balancing parser（`:4483-4578`）。

因此 invariant ownership 落在 god 側。

#### 4.4 Interface stability：public interface 是 implementation projection

當下已有兩個明顯訊號：

- `buildDailyAnalysisRequest` 暴露約 30 個 prompt-stage inputs（`src/lib/dailyAnalysisRuntime.js:2613-2644`）。
- `buildDailyReport` 又暴露 30+ 個 persistence-stage inputs（`:3061-3101`）。

歷史也支持 churn，而不是只靠印象：本檔 git history 中，subject 以 `feat` / `feature` 開頭且觸碰本檔的 commits 有 **29** 個；逐 commit 掃 `^[+-]export (const|function)`，其中至少 **11** 個直接增刪或改寫 export declaration。這還是下限，因為多行 options bag 內新增 field 而 export 首行沒變的 commits 不會被計入。具體例子包括新增 financial-evidence map（`7e4edcac`）、leader formatter（`5f2c0756`）、risk formatter（`7fa21bbe`）、stock-signal contract exports（`610083db`）、trace normalizer（`269dafa6`）與 signal-source operation（`550dbdd0`）。

結論：新增 feature 經常把新 stage/helper 推到 public surface；interface 沒有把 feature 吸收到既有少數 semantic operations 裡。

#### 4.5 判定

**`dailyAnalysisRuntime.js` 整體是 god module（更精確地說，是多個可獨立演進的 runtime subdomains 被壓在同一個 ES module），不是 deep module。**

它內部有可能個別成立的 deep units——例如 accuracy debrief cluster 有兩個 semantic operations，背後藏了約 500 行 hardened parsing/invariant——但這不能讓 39-export、由外部 consumer 手工編排 30 個 operations 的整個檔案變深。

這裡只做分類與判準驗證；不據此提議本輪做大重構。

### 5. Round 3 候選共識

- frame composer 現況是 11 inputs → 10 outputs；pilot 是 inputs 11 → 9、outputs 10 → 9；transport 下限含 `holdingsSync` 為 374。
- #7 的 direct symptom 是錯誤 narrowing；缺少 owner CTA→panel invariant 的 deep contract module，是結構性根因之一。skipped tests 是 escape，不是生成原因。
- resolver overwrite 是真 defect；目前 live UI 只有 backup-import 與 manual-price-sync 兩個 flow，production overlap 尚屬低可達性的理論風險。pilot 仍應先固定 overlap policy，再改 wiring。
- Qwen 的三條判準經「reason-to-change / consumer slice / 可測 parent invariant / 歷史 window」收緊後可複用。
- `dailyAnalysisRuntime.js` 實套三條皆落在 god 側；這不否證 deep module，而是證明 depth 不能用 LOC 或厚實作冒充。
- 其餘 Round 2 已簽內容維持：deep module 對 dead code 是預防大於偵測；B19 live reachability 才是 detector；不做 AppPanels 大重構。

我同意 Round 3 候選共識：是。保留意見：我同意 resolver race 應先修再做 wiring，但 queue 不是未經 policy 決定就能視為唯一正解；目前 production 並發觸發也應記為低可達性的理論風險，而不是已證實事故。
