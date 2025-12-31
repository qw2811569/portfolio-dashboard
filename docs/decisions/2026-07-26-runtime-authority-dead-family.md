# Runtime authority 與 dead-family 處置

- **日期**：2026-07-26
- **狀態**：**已取得 acceptance · 選項 A 已執行**（2026-08-23 更正）
  > 🜕 原狀態寫「MUTUALLY SIGNED · AWAITING USER ON-RECORD ACCEPTANCE」，`:9`「尚缺：user on-record acceptance」，
  > 而 `§11` 的評分段也仍寫「本 ADR 尚未取得 on-record acceptance」——**同一份檔曾有三套互斥狀態**。
  > 現行事實：acceptance 已於 **2026-08-02** 取得（[2026-08-02-deepening-candidates-chain](2026-08-02-deepening-candidates-chain.md) §5，
  > 逐字記載使用者「該刪就刪該核准就核准」並註明量體 41 檔／約 8,797 LOC／34 tests 已告知），
  > route family 已由 `ccdfad57` / `20e5cf55` 實際刪除。下面兩行原文保留供追溯，**不是現況**。
- **範圍**：Batch 14 Phase 1 證據與決策草案；本文件本身**不授權**刪除或修改 runtime code
- **候選決策**：選項 A（保留 `src/main.jsx → src/App.jsx` 為唯一 runtime authority，整族刪除未完成的 route/query/input scaffold）
- **生效門檻**：Codex 與 Qwen 讀彼此原文、逐條交鋒並雙向明文簽字，再由 Claude／user on-record 接受。任一方未簽，狀態仍是 PROPOSED。
- **審查進度**：Round 1 Codex 蒐證 → Round 2 Qwen 附條件簽字（三條 blocking + 抓到四個 Round 1 漏洞）→ Round 3 Codex 全數接受三條 blocking，對兩個 non-blocking 處置保留意見 → Decision Round Qwen 對 D1／D2 雙 concede。**雙向明文簽字已完成，零未收斂分歧。**
- ~~**尚缺**：user on-record acceptance。~~ 🜕 已於 2026-08-02 取得（見上方狀態列）。
- **2026-07-27 三項機械驗收已完成**（見 §12）——結果**修正了本 ADR 的執行計畫**，不只是確認。本決策授權刪除 41 個 source files／約 8,797 LOC 並影響 34 個 tests，屬不可逆變更，**未經使用者明文接受前不得進 Phase 2 實作**。

## 1. 背景與既有 authority

Batch 14 roadmap 要求先決定 runtime authority，不准修一個 dead prop 或 dead invalidation 假裝解掉使用者問題；live shell 與 dead branch 要分開處理（`docs/audits/2026-07-project-backlog/consensus-roadmap.md:163-170`）。

既有文件已把今天的穩定主線寫成 canonical AppShell：

- `docs/decisions/2026-04-18-appshell-state-ownership.md:9-16`：canonical 為 `App.jsx → useAppRuntime → AppShellFrame`，route-shell 是 migration-only。
- 同 ADR `:28-38`：domain state、mutation、sync owner 都在 canonical AppShell。
- 同 ADR `:78-99`：原規劃是 observe → delegate → cutover → prune。
- 同 ADR `:111-127`：切換需滿足五個 trigger；推翻 owner map 必須有新 ADR。
- ~~docs/decisions/2026-06-04-runDailyAnalysis-stub-rationale.md:20-25,37-47,101-108（已於 `7abd63d9` 刪除）~~：route-shell containment 與 stubs 是舊 migration contract，移除需另開決策。**本 ADR 就是那份另開的決策**；選項 A 的 acceptance 已於 2026-08-02 取得（[2026-08-02-deepening-candidates-chain](2026-08-02-deepening-candidates-chain.md) §5），route family 已於 `ccdfad57` / `20e5cf55` 實際刪除，該理由檔遂於 2026-08-23 一併刪除；其 invariant 承接於 `docs/specs/2026-04-18-portfolio-dashboard-sa.md` §9.3。
- `docs/specs/2026-04-18-portfolio-dashboard-sa.md:457-462,539-543`：domain state 留在 AppShell；穩定主線仍是 `main.jsx → App.jsx`。

這份新 ADR 若最終接受選項 A，只會 supersede 上述文件中「route-shell 將來會繼續遷移、因此保留 scaffold／stub／containment tests」的機制；以下 authority 不變：

1. canonical AppShell 是唯一 domain state 與 mutation owner；
2. `HoldingDossier`、freshness、partial/degraded honesty 等資料契約；
3. live `react-router-dom` guarded consumers 不因 route-shell 刪除而消失；
4. archive 文件保留歷史，不做全文改寫。

依鐵律 12，實作一致只能當 evidence，不能當 scope authorization（`docs/decisions/2026-07-26-mutual-review-must-be-mutual.md:10-24`）。所以以下 call-site=0、build graph absent、測試只打 dead harness，都不能單獨授權刪除；授權必須來自本 ADR 被明文接受。

## 2. 驗證基線與方法

本輪只讀 code 與執行非破壞性驗證：

```text
$ git rev-parse HEAD
962159460f40b97e39acd3ec8cd412a20ad2a104

$ git branch --show-current
fix/b14-runtime-authority
```

查核方法不是只看一次 grep：

1. 由 HTML entry 逐層追到實際 React mount、runtime composer、panel registry；
2. 用 `git grep -w` 查 exact identifier call-site；
3. 另查 module path、barrel re-export、literal dynamic import、字串 route；
4. 查 `tests/`，區分 production consumer、test-only contract、stale mock 與 source-text harness；
5. 用 Vite `build({ write:false })` 查 emitted chunk module／removed exports；
6. 對 CSS grep 命中回讀 selector 的實際 DOM consumer，排除 wrapper、badge、註解與已被 mobile override 補足的 false positive。

基線結果：

```text
$ npm run check:runtime-entry
[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical.

$ npx vitest run \
  tests/components/AppPanels.contexts.test.jsx \
  tests/components/Header.test.jsx \
  tests/components/accessibilitySmoke.test.jsx \
  tests/components/CmdKPalette.test.jsx \
  tests/hooks/useAppShellUiState.test.jsx \
  tests/hooks/useTrackedStocksSync.test.jsx
Test Files  6 passed (6)
Tests       95 passed | 2 skipped (97)

$ npm run build
✓ 578 modules transformed.
✓ built
```

## 3. Live runtime 實證

| 層級                      | 現況證據                                                                                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser entry             | `index.html:191` 唯一 module script 是 `/src/main.jsx`。                                                                                                                                            |
| React entry               | `src/main.jsx:3` import `./App.jsx`；`:19-25` 的 `renderApp()` mount `<App />`；`:50-64` 只有 auth ready 才呼叫它。                                                                                 |
| Provider / runtime        | `src/App.jsx:29-45`：`QueryClientProvider → AuthSessionBoundary → AuthenticatedApp → useAppRuntime() → AppShellFrame`。                                                                             |
| State / workflow assembly | `src/hooks/useAppRuntime.js:129-215` 取得 canonical runtime state 與 UI state；`:362-389` 組 derived/workflow args；`:528-551` 取得 workflows 與 live header props；`:617-639` 回傳 frame runtime。 |
| Panel context             | `src/hooks/useAppRuntimeWorkflows.js:430-553` 把 canonical data/UI/actions 交給 `useAppPanelsRuntime`；`src/hooks/useAppPanelsRuntime.js:1-14` 再交給 live context composer。                       |
| Render shell              | `src/components/AppShellFrame.jsx:286-310` render Header、provider、`AppPanels`；`:312-324` render CmdK。                                                                                           |
| Active panel              | `src/components/AppPanels.jsx:152` 算 `activePanelKey`；`:299-310` 從 registry 取 Component 並 render。                                                                                             |

實際鏈：

```text
index.html
  → main.jsx
  → App.jsx
  → useAppRuntime
  → useAppRuntimeWorkflows
  → useAppPanelsRuntime / usePortfolioPanelsContextComposer
  → AppShellFrame
  → AppPanels
  → active lazy panel
```

`src/App.routes.jsx:1-9` 自己也明文說不是 production entry；`:18-31` 才建立另一套 lazy route tree，`:47-51` 才建立 `<Routes>`。production entry 沒有 import 它。

## 4. Call-site 證據

### 4.1 `App.routes.jsx`

直接查 static／literal dynamic import：

```text
$ git grep -n -E "from ['\"][^'\"]*App\.routes|import\(['\"][^'\"]*App\.routes" -- src api tests scripts
(no output; exit 1)
```

再查名稱字串：

```text
$ git grep -n -F -e 'App.routes' -- src api tests scripts index.html package.json
scripts/check-runtime-entry.mjs:8:const routeAppPath = resolve(repoRoot, 'src/App.routes.jsx')
scripts/check-runtime-entry.mjs:26:    '[check-runtime-entry] src/main.jsx points at App.routes.jsx. Route shell is still migration-only.'
scripts/check-runtime-entry.mjs:43:    '[check-runtime-entry] src/App.routes.jsx lost its migration-only warning about the stable runtime.'
scripts/check-runtime-entry.mjs:53:    '[check-runtime-entry] system analysis drifted away from the current truth about App.routes.jsx.'
src/App.jsx:7:// One QueryClient per app instance. Mirrors the config in App.routes.jsx (the
src/App.jsx:15:// App.routes.jsx historically, but main.jsx mounts App.jsx (without it).
src/lib/navigationTabs.js:27: * Grouped tabs for App.routes.jsx — 4 main tabs with sub-navigation.
tests/App.queryclient.test.jsx:11: * provider. The `App.routes.jsx` parallel router wrapped its tree, but
```

這些命中是 guard、註解與 test 說明，不是 import consumer。Vite emitted chunks 亦找不到 `src/App.routes.jsx`。這只能證明它不在當前 live runtime，不能單靠此結果取得刪除授權。

### 4.2 roadmap 點名的 7 個 query hooks

七個 exact symbol 對 `src/` 排除定義檔與 barrel 後：

```text
$ git grep -n -w \
  -e useDailyAnalysis \
  -e useRunDailyAnalysis \
  -e useDeleteAnalysis \
  -e useRunResearch \
  -e useResearchHistory \
  -e useEnrichResearchToDossier \
  -e useRefreshAnalystReports \
  -- src \
  ':(exclude)src/hooks/api/useAnalysis.js' \
  ':(exclude)src/hooks/api/useResearch.js' \
  ':(exclude)src/hooks/api/index.js'
(no output; exit 1)
```

全 repo 的命中只剩定義與一個 stale mock：

```text
src/hooks/api/useAnalysis.js:21:export function useDailyAnalysis(portfolioId, enabled = true) {
src/hooks/api/useAnalysis.js:45:export function useRunDailyAnalysis() {
src/hooks/api/useAnalysis.js:92:export function useDeleteAnalysis() {
src/hooks/api/useResearch.js:18:export function useRunResearch() {
src/hooks/api/useResearch.js:46:export function useResearchHistory(portfolioId, enabled = true) {
src/hooks/api/useResearch.js:68:export function useEnrichResearchToDossier() {
src/hooks/api/useResearch.js:90:export function useRefreshAnalystReports() {
tests/hooks/useRouteDailyPage.test.jsx:27:  useRunDailyAnalysis: () => ({ mutateAsync: mockMutateAsyncDaily }),
```

roadmap 的「7 hooks」是零 source caller 的七個 symbol；兩檔其實共 export 八個 hooks。第八個的完整命中為：

```text
$ git grep -n -w -e useRunStressTest -- src api tests scripts
src/hooks/api/useAnalysis.js:72:export function useRunStressTest() {
src/hooks/useRouteDailyPage.js:6:import { useRunStressTest } from './api/useAnalysis.js'
src/hooks/useRouteDailyPage.js:85:  const runStressTestMutation = useRunStressTest()
tests/hooks/useRouteDailyPage.test.jsx:28:  useRunStressTest: () => ({ mutateAsync: mockMutateAsyncStress }),
```

`useRunStressTest` 不是 exact call-site=0，但唯一 source consumer 是 dead route hook。正確結論是「八個 hooks 全部沒有 live consumer」，不是「檔案只有七個 hooks」。

另查 module path：

```text
$ git grep -n -F \
  -e 'hooks/api/useAnalysis' \
  -e 'hooks/api/useResearch' \
  -e './api/useAnalysis' \
  -e './api/useResearch' \
  -- src api tests scripts
src/hooks/useRouteDailyPage.js:6:import { useRunStressTest } from './api/useAnalysis.js'
tests/e2e/dailyLiveRegion.spec.mjs:213:    readViteSource(page, '/src/hooks/api/useAnalysis.js'),
tests/hooks/useRouteDailyPage.test.jsx:26:vi.mock('../../src/hooks/api/useAnalysis.js', () => ({
```

`dailyLiveRegion.spec.mjs:207-218` 是讀 Vite source 後手動 mount route-shell 的 test harness；它不是 production consumer。它驗的 screen-reader 行為是產品 contract，若選 A 必須把 contract 搬到 live harness，不能直接當 dead test 一起丟掉。

### 4.3 `useAppRuntimeComposer.inputs.js`

四個 builder 對 `src/` 排除定義與 re-export barrel 後：

```text
$ git grep -n -w \
  -e composeAppRuntimeCoreLifecycleArgs \
  -e composeAppRuntimeWorkflowsArgs \
  -e composeAppRuntimeWorkflowInput \
  -e composeAppRuntimeHeaderInput \
  -- src \
  ':(exclude)src/hooks/useAppRuntimeComposer.inputs.js' \
  ':(exclude)src/hooks/useAppRuntimeComposer.js'
(no output; exit 1)
```

全 repo 命中只有：

- 定義：`src/hooks/useAppRuntimeComposer.inputs.js:3,14,38,134`
- barrel re-export：`src/hooks/useAppRuntimeComposer.js:7-12`
- test-only calls：`tests/hooks/useAppRuntimeComposer.test.jsx:11-14,354,368,424,537`

> 🜕 **本段的推論方法已被同檔 §12(a) 推翻，照它動手可能弄壞 build。**
> 「不在 emitted chunks ⇒ 已 tree-shake ⇒ test-only」這條推論用的是 `chunk.modules` / `moduleIds`，
> 而 §12(a)（`:493-500`）證實該方法有 false negative：同一次 build 用 `this.getModuleIds()` 看見 404 個 src 模組，
> 14 個被完整 tree-shake 而不出現在任何 chunk——**舉的反例正好就是 `useAppRuntimeComposer.inputs.js` 本身**。
> 判 dead 一律以完整 module graph 為準，不以 chunk 出現與否為準。

~~Vite build graph 會沿 barrel 讀到相關 module，但 emitted chunks 中 `useAppRuntimeComposer.inputs.js` 完全不存在，表示四個 exports 已 tree-shake；這是 test-only API，不是 live contract。~~

### 4.4 其他 dead 判定的反例排除

- `useContributionPoints` 排除定義檔後，`src api tests` exact symbol 無命中；其 `JSON.parse` 在 `src/hooks/useContributionPoints.js:143-146`，但 hook 零 consumer。
- `dataUtils` 唯一名稱命中是 `src/lib/dossierUtils.js:890` 的註解；不是 import。`src/lib/dataUtils.js:82,214` 的除零問題存在但整檔零 consumer。
- `Z-#66` 的 worklist 描述已 stale：`src/components/overview/index.js:5-7` 現只 re-export `AnxietyMetricsPanel`；`HoldingsByStrategyBreakdown` 與 `HoldingsRing` 已不在 barrel。三者的 React consumers 都只有 tests。
- `AnxietyMetricsPanel` 因 dynamic overview barrel 仍被包進 emitted chunk（renderedLength 20,563），所以它是「無 mount 但仍 ship」；另兩個是 test-only source。
- `calculateMaxDrawdown` 的 emitted module 明列它在 `removedExports`；production MDD 是另一條 API path。
- `react-router-dom` 依賴不能跟 route-shell 一起移除：live `HoldingsPanelChunk.jsx:3` 與 `TradeWizardStep4Apply.jsx:1` 仍以 guarded router hooks 使用它。

Vite `write:false` 摘要：

```text
/src/components/overview/AnxietyMetricsPanel.jsx:
  chunk assets/index-*.js, renderedLength=20563, removedExports=[]
/src/hooks/useAppRuntimeComposer.inputs.js: ABSENT_FROM_EMITTED_CHUNKS
/src/lib/portfolioMetrics.js:
  removedExports=["calculateAnnualizedReturn","calculateMaxDrawdown","portfolioMetricsConstants"]
/src/App.routes.jsx: ABSENT_FROM_EMITTED_CHUNKS
/src/hooks/api/useAnalysis.js: ABSENT_FROM_EMITTED_CHUNKS
/src/hooks/api/useResearch.js: ABSENT_FROM_EMITTED_CHUNKS
/src/hooks/useContributionPoints.js: ABSENT_FROM_EMITTED_CHUNKS
/src/lib/dataUtils.js: ABSENT_FROM_EMITTED_CHUNKS
```

## 5. 24 findings verify-first 表

| Finding | merged snapshot 現況與 file:line 證據                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Disposition           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| C-#67   | Generic `calculateMaxDrawdown` 仍接受真實 0，且正確算出 100% 歸零（`src/lib/portfolioMetrics.js:357-396`）；exact callers 只有 `tests/lib/portfolioMetrics.test.js:198-228`，Vite removed export。live API MDD 在 `api/_lib/portfolio-snapshots.js:431-447` 先以 `isFullyPricedSnapshot` 過濾缺價，z-score 同樣在 `api/portfolio-benchmark-zscore.js:84-86` 過濾。把 generic 0 改成 missing 反而會藏掉真歸零。                                                                                                                                                                                                                                                                                                                                      | **已修(不動)**        |
| D-#214  | `activePanelKey` 在 `src/components/AppPanels.jsx:152`；`:303-310` 的 `ErrorBoundary` 沒有 key，key 只在 child `PanelMount`。boundary error state 定義於 `src/components/ErrorBoundary.jsx:47-59`，`:127-135` 持續 render error UI。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **真 OPEN**           |
| D-#231  | 未 guard 的 parse 仍在 `src/hooks/useContributionPoints.js:143-146`；排除定義後 exact call-site=0，Vite emitted chunks absent。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | **dead code(待決策)** |
| F-#220  | Canonical tab label 已是「籌碼」（`src/components/Header.jsx:205-213`），但 mobile route map 的 `research` 仍是「深度研究」（`:216-227`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | **真 OPEN**           |
| F-#233  | `useRunDailyAnalysis` 仍在 success 同 tick `setQueryData` 再 invalidate 同 key（`src/hooks/api/useAnalysis.js:45-67`）；該 hook source caller=0。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | **dead code(待決策)** |
| F-#239  | `savedLabel` 是 plain span（`src/components/Header.jsx:456-458`），price sync meta 也是 plain span（`:613-622`），都沒有 live-region semantics。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | **真 OPEN**           |
| G-#236  | Header tab button 只靠 visual active state（`src/components/Header.jsx:923-993`），但 mobile/desktop wrappers 都是 `<nav aria-label="主要分頁">`（`:1713-1719,1880-1898`）；應採 navigation 的 `aria-current="page"`，不是硬改 tablist。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **真 OPEN**           |
| G-#238  | `UpstreamHealthBanner` 動態 mount（`src/components/common/UpstreamHealthBanner.jsx:22`），`:37-47` 的 Card 無 live-region role；live consumers 在 `HoldingsPanel.jsx:553` 與 `DashboardPanel.jsx:2193`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **真 OPEN**           |
| Z-#65   | `useRouteDashboardPage` 回 `urgentCount`（`src/hooks/useRouteDashboardPage.js:79-100`），`DashboardPanel` 接 `attentionCount`（`src/components/overview/DashboardPanel.jsx:506-512,1989-1990`）；但唯一 page chain 是 dead `DashboardPage.jsx:10-17 → App.routes.jsx`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | **dead code(待決策)** |
| Z-#66   | `AnxietyMetricsPanel`、`HoldingsByStrategyBreakdown`、`HoldingsRing` 都沒有 production React consumer；前者仍由 `src/components/overview/index.js:7` re-export 而被 bundle，後兩者只被 direct tests import。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **dead code(待決策)** |
| Z-#187  | `reconcileData` 仍在 `src/lib/dataUtils.js:80-83` 除以 primary，compress path 在 `:209-214` 除以 total；全檔無 import，唯一 `dataUtils` 命中是 `dossierUtils.js:890` 註解。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | **dead code(待決策)** |
| Z-#217  | initial `scanQuery/scanFilter/filterType` 在 `src/hooks/useAppShellUiState.js:256-258`；reset `:389-405` 沒清它們；portfolio switch 於 `src/hooks/usePortfolioManagement.js:248-254` 呼叫該 reset。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **真 OPEN**           |
| Z-#221  | CmdK tab 與 command 還顯示「深度研究／打開研究頁」（`src/hooks/useCmdK.js:38,193-196`），action 卻 `setTab('research')` 到 live 籌碼頁（`:405-407`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **真 OPEN**           |
| Z-#223  | `index.html:191 → main.jsx:3 → App.jsx`；`App.routes.jsx:1-9` 自稱非 entry，static/dynamic import caller=0，Vite emitted chunks absent。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **dead code(待決策)** |
| Z-#226  | `composeAppRuntimeHeaderInput` 仍存在（`src/hooks/useAppRuntimeComposer.inputs.js:134-203`）且已與 live header assembly 漂移；它只有 barrel/test consumers。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **dead code(待決策)** |
| Z-#227  | 四個 exported builders 位於 `src/hooks/useAppRuntimeComposer.inputs.js:3,14,38,134`；排除定義/barrel後 source caller=0，Vite tree-shake 全檔。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **dead code(待決策)** |
| Z-#228  | `useResearchHistory` key 含 portfolioId，但 request 只有 portfolio-agnostic `get-research-history`（`src/hooks/api/useResearch.js:46-60`）；query family 無 live consumer。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | **dead code(待決策)** |
| Z-#229  | `useDeleteAnalysis` invalidates 未註冊的 `['analysis','history',portfolioId]`（`src/hooks/api/useAnalysis.js:92-112`）；hook source caller=0。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **dead code(待決策)** |
| Z-#230  | `useRefreshAnalystReports` invalidates 無 query consumer 的 `['analyst-reports',portfolioId]`（`src/hooks/api/useResearch.js:90-110`）；live reports 不是此 query owner。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | **dead code(待決策)** |
| Z-#232  | 兩檔共八個 hooks：七個 exact source caller=0；第八個 `useRunStressTest` 唯一 source caller 是 dead `useRouteDailyPage.js:6,85`。test mock／source-text harness 不是 live consumer。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **dead code(待決策)** |
| Z-#234  | live caller 在 `src/hooks/usePortfolioPersistence.js:126-130`。hook 雖算 semantic signature（`src/hooks/useTrackedStocksSync.js:21-29`），effect 仍依賴 raw `holdings`（`:110`），cleanup 會 clear timer/abort（`:106-109`），而 signature 到成功後才 commit（`:80`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | **真 OPEN**           |
| Z-#242  | CmdK input 只有 aria-label（`src/components/common/CmdKPalette.jsx:228-244`）；results 是 section + plain buttons，selected button 用 `aria-current`（`:279-323`），仍沒有 combobox/listbox/active-descendant 關係。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **真 OPEN**           |
| Z-#243  | 實際 interactive controls 仍低於本 batch 的 44px acceptance：holdings segment button 32px（`src/index.css:589-605`）、news clear button 22px（`:1184-1195`，live DOM 在 `CanonicalNewsSurface.jsx:569`）、trade step/button 38px（`:5500-5524,5699-5710`）、trade inputs 34px（`:5814-5848`）。不是每個 sub-44 grep hit 都是 failure：`.holding-drawer-canonical-close` 確實是 interactive `<button>`（`src/components/holdings/HoldingDetailPane.jsx:2035-2044`），base rule 是 34px（`src/index.css:4133-4145`），但 `max-width: 640px` 在 `:4756,4902-4907` 覆蓋為 44px，且 `tests/components/HoldingDetailPane.test.jsx:816-830` 鎖住；所以它不是 320/375px acceptance 的失敗證據。PDF cover control 則是 wrapper、其 option button 已是 44px。 | **真 OPEN**           |
| Z-#244  | live danger label `.holdings-glance-danger-chip` 是 8px（`src/index.css:644-650`），consumer 在 `HoldingsGlanceViews.jsx:219,266`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **真 OPEN**           |

總計：

- **已修(不動)**：1
- **真 OPEN**：11
- **dead code(待決策)**：12

## 6. 選項 A：整族刪除

保留 canonical `main.jsx → App.jsx` runtime；刪除未完成且沒有 live consumer 的 route/query/input family。不是逐條修 dead helper。

### 6.1 完整檔案刪除清單

1. **Route entry / pages / route hooks / old research surface**
   - `src/App.routes.jsx`
   - `src/pages/index.js`
   - `src/pages/{Chips,Daily,Dashboard,Events,Holdings,Log,News,Overview,Research,Trade,Watchlist}Page.jsx`
   - `src/pages/PortfolioLayout.jsx`
   - `src/pages/usePortfolioRouteContext.js`
   - `src/hooks/useRoute{Daily,Dashboard,Events,Holdings,Log,News,Overview,PortfolioRuntime,Research,Trade,Watchlist}*.js`
   - `src/components/research/{ResearchPanel,SeasonalityHeatmap,index}.*`
   - `src/lib/seasonalityMetrics.js`
   - `src/stores/brainStore.js`
2. **Dead query family**
   - `src/hooks/api/useAnalysis.js`
   - `src/hooks/api/useResearch.js`
   - `src/hooks/api/index.js`
3. **Dead input builders**
   - `src/hooks/useAppRuntimeComposer.inputs.js`
4. **Isolated dead findings**
   - `src/hooks/useContributionPoints.js`
   - `src/lib/dataUtils.js`
   - `src/components/overview/AnxietyMetricsPanel.jsx`
   - `src/components/overview/HoldingsByStrategyBreakdown.jsx`
   - `src/components/overview/HoldingsRing.jsx`
5. **Route-only runtime helper family**
   - `src/lib/routeRuntime.js`，但先把唯一 live consumer 的 `countPendingEventsForToday`（`:359-365`）搬到一般 event helper；不能連 live helper 一起刪。

### 6.2 Mixed live files 的必要 prune

下列檔案不能整檔刪，但要移除 route/dead-only member：

- `src/constants.js:277-281`：`buildPortfolioRoute` / `DEFAULT_PORTFOLIO_ROUTE`
- `src/lib/navigationTabs.js:26-73`：`buildGroupedPortfolioTabs`
- `src/lib/accuracyGateUi.js:431-485`：old ResearchPanel-only `resolveResearchAccuracyGate`
- `src/lib/dailyPrintPayload.js:268-290`：route-only `sumHoldingsMarketValue`
- `src/lib/utils.js:83-108`：duplicate、route-only `getTaipeiClock`；canonical clock 在 `src/lib/datetime.js`
- `src/hooks/index.js:45-54`：route hook exports
- `src/hooks/useAppRuntimeComposer.js:7-12`：dead input builder re-exports
- `src/components/overview/index.js:7`：Anxiety export
- `src/stores/index.js:9`：brain store export

**Explicit retained guard（不得由命名 pattern 擴張刪除）：**

- **保留 `src/hooks/useRouteMarketAsOf.js`**。它雖以 `useRoute*` 命名，live composer 仍在 `src/hooks/usePortfolioPanelsContextComposer.js:8` import、`:500` 呼叫；該 composer 由 `src/hooks/useAppPanelsRuntime.js:1,4-14` 與 `src/hooks/useAppRuntimeWorkflows.js:12,430` 接入 canonical runtime。
- `src/hooks/useRoute{Daily,Dashboard,...}*.js` 是 enumerated deletion set，不是 `src/hooks/useRoute*.js` shell glob；實作者不得把它擴成會匹配 `useRouteMarketAsOf.js` 的 pattern。

另需：

- 更新 `src/App.jsx:7-15` 的 historical route comments；
- **BLOCKING ORDERING CONSTRAINT**：刪除 `src/App.routes.jsx`／`src/pages/PortfolioLayout.jsx` 與 repurpose `scripts/check-runtime-entry.mjs` 必須在同一個 PR（下述 PR-1）原子完成。現行 gate 在 `scripts/check-runtime-entry.mjs:8-15` 直接 `readFileSync` 兩個待刪檔；只刪檔會 ENOENT。新 gate 仍須鎖 `index.html/main.jsx/App.jsx` canonical chain，並驗 retired route family 不得復活；不能只把 gate 刪掉，也不能允許一個中間 CI 全紅的 deletion-only PR。
- gate 目前由 `package.json:21,52` 接入 `verify:local:static`，CI 在 `.github/workflows/ci.yml:229-230` 執行；它是 CI-protected，不是 pre-commit protected。
- 保留 `react-router-dom` dependency，因 live guarded consumers 仍存在；
- active authority docs 更新為「route shell retired」，archive 不重寫。

### 6.3 Blast radius

可重現的 physical LOC 計數：

```text
41 full source files = 8,797 LOC
9 mixed source files = 175 identified route/dead-only lines
gross deletion candidate = 8,972 LOC
```

`countPendingEventsForToday` 約 7 行是 live contract，必須 relocation；所以 8,972 不是承諾的 net diff，Phase 2 formatting 後要重算。除文件外，code/script surface 至少會涉及：

- 41 個 full-delete source files；
- 9 個 mixed source files；
- 1 個 live helper destination；
- `src/App.jsx` 與 runtime-entry gate。

也就是至少 **53 個 source/script files**，尚未計 active docs。這不是「刪一棵 router tree」的小 PR。

#### 6.3.1 兩個可獨立審查、可獨立全綠的 PR

單一 41 source files／8,797 LOC 加 34 test files 的 review surface 不足以支持有效人工審查，因此採兩個依序 merge 的 atomic PR：

1. **PR-1 · authority retirement**
   - 刪 route entry、pages、route hooks、dead query/input family與直接耦合的 route-only helpers／exports；
   - 同 PR relocation `countPendingEventsForToday`、repurpose runtime-entry gate、更新 `App.jsx` comments／active authority docs；
   - 同 PR 把 `dailyLiveRegion.spec.mjs` 的產品 contract re-root 到 live daily harness，並處理所有因 PR-1 刪檔而失效的 route-only tests。現行 harness 在 `tests/e2e/dailyLiveRegion.spec.mjs:207-218` 直接讀 `DailyPage.jsx`、`useRouteDailyPage.js`、`useAnalysis.js`，所以不能把 re-root 延到 PR-2；
   - PR-1 本身必須 targeted tests、`verify:local`、build 全綠才可 merge。
2. **PR-2 · isolated orphan cleanup**
   - 刪 PR-1 斷開後剩餘的 old research／seasonality、brain store、orphan overview、`useContributionPoints`、`dataUtils` 與其 implementation-only tests／barrels；
   - 不承接 PR-1 才應完成的 product-contract re-root；
   - PR-2 也必須獨立全綠，且 review manifest 要逐一對應 source deletion、consumer proof、test disposition。

兩個 PR 的分界以「每個 PR 都不留下缺檔 import、紅 CI 或暫時移除產品 contract」為硬限制；不是把大 diff 任意對半切。

### 6.4 Test blast radius 與 contract 判定

若 C-#67 依建議不動：

- **27 個 whole-delete test files／6,940 LOC**
  - 22 個 route/research migration-only tests；
  - 4 個 orphan overview implementation tests；
  - 1 個 duplicate `src/lib/utils.js#getTaipeiClock` test。
- **7 個 mixed test files／4,758 LOC file-size surface**，只移除或 re-root dead 部分：
  - `tests/components/holdingsPanel.test.jsx`
  - `tests/e2e/dailyLiveRegion.spec.mjs`
  - `tests/hooks/useAppRuntimeComposer.test.jsx`
  - `tests/lib/navigationTabs.test.js`
  - `tests/lib/accuracyGateUi.test.js`
  - `tests/lib/dailyPrintPayload.test.js`
  - `tests/lib/routeRuntime.test.js`

合計 **34 test files** 受影響；它們目前的檔案大小合計 **11,698 LOC**。這是 touched-by-reference surface，不等於會刪 11,698 行。

判定：

- route containment、route-local persistence、route page parity tests 是舊 migration contract；本 ADR 接受 A 後才失效，可刪。
- `dailyLiveRegion.spec.mjs` 雖以 dead source harness mount，驗的是使用者可感知的 announcement contract；必須移到 live daily harness，不可丟 contract。
- `holdingsPanel.test.jsx` 同時含 live component 行為；只刪 route helper cases。
- composer test 只刪四個 dead builders 的 cases；live composer cases保留。
- orphan overview tests 只鎖未 mount implementation，且未找到 active product spec 要求該 surface，隨 implementation 刪。
- 不為 `JSON.parse`、dead invalidation、dead prop mismatch、dead divide-by-zero helper新增新行為測試。
- C-#67 的 generic math contract 建議整體不動；若另決定刪 symbol，才額外影響 `tests/lib/portfolioMetrics.test.js`（308 LOC mixed file），不可把真 0 改成 missing。

### 6.5 選 A 的驗證

1. 重跑本文件 §4 exact call-site commands；不只 grep symbol，還要查 module path、barrel、dynamic import、route strings、test-only consumers。
2. `git grep` 驗被 retired 的 entry/pages/hooks/builders 沒有残留 consumer或 re-export。
3. `npm run check:runtime-entry`：repurposed gate 驗 canonical chain 與 retired family absence。
4. reviewer probe：驗 `package.json:21,52` 的 gate invocation 與 `.github/workflows/ci.yml:229-230` 的 required CI path 都仍存在；若 CI workflow 或 script chain 任一側被移除即 fail review。不要把未執行此 gate 的 pre-commit 說成保護層。
5. 將 daily live-region 與 holdings product contracts re-root 後跑 targeted tests。
6. `npm run verify:local`、`npm run build` 全綠。
7. live shell/a11y PR 另做 keyboard、VoiceOver、320/375px 真畫面；dead-family PR 不夾帶 live shell behavior。
8. 不為 dead helper 寫新 behavior tests。

### 6.6 Rollback

Rollback 使用可稽核的 `git revert`，不以 force-push、reset 或只補一半檔案處理：

1. **PR-2 regression**：只 `git revert <PR-2 merge SHA>`，恢復 isolated sources、barrels 與 tests；PR-1 的 canonical authority 與 repurposed gate 不動。
2. **PR-1 regression，PR-2 尚未 merge**：`git revert <PR-1 merge SHA>`，把 route sources、route tests／harness、`App.jsx` comments、active docs 與舊 runtime-entry gate 作為同一 rollback unit 恢復。
3. **PR-1 regression，PR-2 已 merge**：依相反 merge 順序先 revert PR-2、再 revert PR-1；否則 restored route code 會重新 import PR-2 已刪的 sources，例如 `src/hooks/useRouteDailyPage.js:7`、`useRouteHoldingsPage.js:6` 依賴 `brainStore.js`，`src/pages/ResearchPage.jsx:3,16` 依賴 old `ResearchPanel` barrel。
4. **Gate 恢復步驟**：PR-1 revert 必須同時恢復 `src/App.routes.jsx`、`src/pages/PortfolioLayout.jsx` 與現行 `scripts/check-runtime-entry.mjs:8-15,38-69` 的 migration-shell reads／assertions。禁止只恢復 sources 而保留「retired family must be absent」gate，也禁止只恢復舊 gate 而不恢復它直接讀取的檔案；兩種 partial revert 都會讓 gate 語義或執行失敗。
5. 每個 revert PR 都要重跑 `npm run check:runtime-entry`、受影響的 live-contract targeted tests、`npm run verify:local` 與 `npm run build`；全綠前不得宣稱 rollback 完成。

## 7. 選項 B：繼續遷移

保留 route/query/input family，但必須在任何 dead bug patch 前同時補齊：

1. 一位明文 accountable owner；
2. 有日期的 milestone；
3. 指定未來 canonical entry 與 cutover 條件；
4. canonical domain owner 如何注入 route pages，禁止 route-local truth；
5. route/query/input 每族的 live consumer map；
6. entry-level E2E、cross-runtime state parity、mutation delegation、deep-link、auth/bootstrap、a11y tests；
7. 清楚寫出哪些既有 ADR 被延續、哪些被 supersede。

目前 repo snapshot 只有 `T54/T55` 名稱（`docs/decisions/2026-04-18-appshell-state-ownership.md:121-125`）與舊 backlog 描述，沒有找到 named owner、dated milestone 或目前 task record；`docs/NOW.md:61` 仍把 route-shell contract 列成 open question。故 B 的必要前提目前不成立。

若選 B，Z-#65、D-#231、F-#233、Z-#187、Z-#226-232 不得各自先 patch；它們只能成為有 owner/milestone 的 migration work，並由 entry-level tests 證明已變成 live。

## 8. 建議

**建議選 A。**

理由：

1. production runtime authority 已有 HTML entry、React mount、state owner、workflow composer、panel registry 的完整實證；
2. route-shell 沒有 production import；query family 八個 hooks 全無 live consumer；input builders 只有 barrel/test；
3. 舊 migration 已留下 prop、copy、query-key、invalidation、ownership drift，證明保留本身持續產生成本；
4. B 沒有 owner、milestone、cutover plan；保留只會讓 tests 驗一套使用者永遠不走的 runtime；
5. 整族刪除雖大，但可以一次取消雙軌 authority；逐點 patch 只會讓 dead branch 看起來更健康。

這項建議仍不是實作授權。要等 mutual review 收斂、雙向簽字與 on-record acceptance。

## 9. Live shell / state / a11y 的 Phase 2 方向

這 11 條不依賴 runtime authority 決策，可分成後續 live PR，但本 Phase 1 不改 code：

| Finding | Phase 2 修法方向                                                                                                                                                   | 驗證 tooth                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| D-#214  | 把 `key={activePanelKey}` 放在 `ErrorBoundary` 本身，不只 child。                                                                                                  | panel A throw → 切 B → B 正常 render；原 A boundary state 不外溢。                                         |
| F-#220  | mobile subtitle 與 desktop tabs 共用一個 canonical label source；legacy key `research` 的 visible label 是「籌碼」。                                               | mobile/desktop 同 key 同 visible label；必要的 legacy keyword 只能是 search alias。                        |
| F-#239  | Header save/sync 建立單一 status announcement boundary（polite/atomic）；避免 `role=status` 加 nested live region造成雙播。                                        | success、partial failure 各只 announce 一次。                                                              |
| G-#236  | 因 wrapper 是 nav，active native button 採 `aria-current="page"`；不混用 `role=tab`/`aria-selected`。                                                              | desktop/mobile active item 都可由 accessibility query 判定 current page。                                  |
| G-#238  | 動態 outage/re-auth banner 使用單一合適 live semantics；一般狀態用 polite status，真正 blocking auth 才評估 alert。                                                | mount/update 各 announce 一次；無 duplicate nested region。                                                |
| Z-#217  | reset `scanQuery=''`、`scanFilter=APP_LABELS.allFilter`、`filterType=APP_LABELS.allFilter`，和 initial state 完全同源。                                            | portfolio A 設 query/filter → switch B → 三者回 exact defaults。                                           |
| Z-#221  | CmdK visible copy 改「籌碼／打開籌碼頁」；若保留「深度研究」只放 keywords，不出現在結果 title/subtitle。                                                           | search alias 可找得到，但 rendered result 不再把籌碼叫深度研究。                                           |
| Z-#234  | 先在 render/effect 外取得 stable serialized sync identity（portfolio + collected symbols），effect 依賴 identity，不依賴 raw holdings object。                     | price-only same-symbol rerender 不 reset debounce、不 abort in-flight；symbol change 仍 abort/reschedule。 |
| Z-#242  | 依 ARIA combobox pattern 補 input `role=combobox`、`aria-expanded/controls/activedescendant`，results `listbox`、items `option` + stable IDs；DOM focus 留 input。 | Arrow/Enter/Escape、active descendant、無結果、pointer selection 全驗。                                    |
| Z-#243  | 只改實際 interactive target，按本 batch acceptance 在 320/375px 達 44px；不盲改每個 `min-height` grep hit。                                                        | semantic button/input bounding boxes ≥44；wrapper/badge false positives 不灌水。                           |
| Z-#244  | live danger label 至少 12px；同時檢查不因 line-height/transform 被視覺壓回。                                                                                       | 320/375px computed font-size ≥12、文字不截斷。                                                             |

## 10. 我反駁 Claude

1. roadmap/Claude 的「7 個 hooks 零 consumer」少了一層語義：兩個 API 檔實際 export **8** 個 hooks。七個 exact source caller=0，第八個 `useRunStressTest` 有 caller，但 caller 只在 dead route-shell。正確 deletion unit 是「八個 hooks 的整族零 live consumer」，不能拿「grep 有一筆」把 stress hook誤判成活，也不能說檔案裡只有七個。
2. 把 Z-#243 的所有 sub-44 `grep` 命中都當 interactive bug 也不成立；有些是 wrapper、count/badge，甚至 mobile option 已覆蓋到 44。必須從 JSX consumer 回查 computed target。真 OPEN 仍成立，是因 news clear、holdings segment、trade buttons/inputs 有實際低於 44 的互動 DOM。
3. blast radius 不是只有 `App.routes + pages`。完整 prune 的 deterministic floor 已是 41 full source files／8,797 LOC，還有 mixed helpers、34 個受影響 test files與 product-contract re-root；若把它包成小型 dead-code cleanup，會低估 review 與回歸風險。

## 11. 未解問題

1. old `ResearchPanel`／seasonality 與三個 orphan overview surfaces，是否有 active（非 archive）product requirement 要保留其功能而不是 implementation？
2. `dailyLiveRegion.spec.mjs` 的 contract 要落到哪個 live daily harness，才能不靠 dead source loader？
3. `countPendingEventsForToday` 應搬到 `eventUtils.js` 還是獨立 generic module？
4. A 接受後，哪些 active docs／decision indexes需標 superseded；哪些 archive 必須保持考古原貌？
5. C-#67 generic helper要完全不動，或在另一次純 dead-symbol cleanup 中與 tests 一起刪？兩者都不能改變「真 0 是合法 equity point」。
6. `src/hooks/useStrategyBrain.js`（302 LOC）排除定義後只有 `src/hooks/index.js:9` barrel re-export，且 hooks barrel 無 source consumer；直接 consumer 只有 `tests/hooks/useStrategyBrain.test.jsx:29`（337 LOC test file）。它符合 test-only dead-code candidate，但不屬本 ADR 的 route/query/input deletion unit；另開 follow-up，先查 active product requirement 與 `brainRuntime` shared contracts，再決定是否連 test／barrel 一起刪。

## 12. Round 3 決策成熟度評分

- **正確性：9.8/10** — live chain、identifier/module/test/build 四層互證；Round 2 額外確認無 generated／deployment consumer，Round 3 補 live retained exception與 mobile override反例。
- **完整性：9.8/10** — 24/24 finding、full/mixed/test blast、retained guard、rollback 與 follow-up candidate 都已列；live daily harness 落點仍待實作前指定。
- **可執行性：9.7/10** — gate/delete atomic ordering、兩 PR 邊界、CI tooth與逆序 rollback 都已明文；仍須下一輪收斂兩項 non-blocking 處置分歧，且本 ADR 尚未取得 on-record acceptance（🜕 此句寫於 2026-07-27；acceptance 已於 2026-08-02 取得，見檔頭狀態列）。

## 12. 刪除前三項機械驗收（2026-07-27 · 三方簽字）

交叉詰問全文：[`crossexam/2026-07-27-deletion-calibration.md`](./crossexam/2026-07-27-deletion-calibration.md)

使用者要求：「四輪查過」是四次人工推理，不是機械證據。動手前補三件事，**沒有指令輸出的「查過了」不算數**。

### (a) build 產物差集 — 推翻了原本的驗證方法

第一次用 `chunk.modules` / `moduleIds` 取模組清單，得到 390 個 src 模組、與 42 檔交集 2 個。**這個方法有 false negative。**

同一次 build，`this.getModuleIds()` 看見 **404** 個 src 模組；14 個被完整 tree-shake 而不出現在 chunk。與完整 graph 的交集是 **3**，多出的是 `src/hooks/useAppRuntimeComposer.inputs.js`。

最小 fixture 證實機制：`tree-shaken.js` 出現在 `entry.js.importedIds`，但 `isIncluded:false` 且不在任何 chunk。

> **「不在 bundle」只代表沒有 rendered code，不代表沒被 import。**

實害：`.inputs.js` 的 export 全是死碼，但 `useAppRuntimeComposer.js` 的 re-export 語句仍需解析——單獨刪它而不先移除該行，build 立刻 unresolved import。

**採用方法**：`this.getModuleIds()`（rollup plugin `buildEnd`）取完整 import graph，再配 importer 鏈分析。dynamic async chunk 與 CSS 都已納入；未使用的 SVG side-effect import 仍會從 chunk 消失卻產出 asset，單看 chunk 會漏 source asset。

### (b) mutation — checker 有牙，但抓不到這一類

**正向**：只刪 `src/App.routes.jsx`、不改 checker → `check:runtime-entry` 與 `verify:local:static` 皆 exit 1，ENOENT 完整點名該檔。
**反向**：checker 改為 absence sentinel 後，41 個可整檔刪的 source + companion cleanup → 四套 gate 全綠。

**但 checker 抓不到「任意被 tree-shaken 的 module 被刪」**（`scripts/check-runtime-entry.mjs:7-17,19-72` 只讀 entry/shell/docs 契約）。那一類由 Rollup resolution / `npm run build` 抓。**最終 gate 必須兩者都在。**

全綠只證明可編譯與測試通過，**不證明文字 reference 已歸零**。

### (c) 誤刪防護

`useRoute*` 家族機械比對確認**只有** `useRouteMarketAsOf.js` 活著，沒有第三個。

第二個「名字像但活著」：

| 待刪                                  | 活的                                                    | 距離            |
| ------------------------------------- | ------------------------------------------------------- | --------------- |
| `src/lib/dataUtils.js`（零 importer） | `src/lib/dateUtils.js`（5 個 live consumer、在 bundle） | Levenshtein = 1 |

`dataUtils.js` 仍是 deletion target；警示是**不要 typo 成 `dateUtils.js`**。

**destructive command 的政策**：

- shell glob **不得**成為 destructive operand
- 用 `git rm -- <逐一列出的 repo-relative literal>`：只處理 tracked path，`--` 截斷 option parsing，比絕對路徑 `rm` 更 fail-closed
- glob 只可用於 read-only discovery，且 expansion 排序後必須與 reviewed manifest **全集合 byte-for-byte 相等**；不得做交集後直接刪
- 不把 basename、fuzzy match 或相似度結果餵給 deletion

危險 glob：`**/index.js` 誤殺 15 個活 barrel（8 個在 bundle）· `src/hooks/useAppRuntimeComposer.*` 誤殺 7 個活兄弟（6 個在 bundle）。

### 修正後的執行順序（三個 Phase，兩處 atomic）

**Phase 1 — 讓 surviving graph 不再解析待刪檔**

1. `countPendingEventsForToday` → `src/lib/eventUtils.js`，live import 改線、9 個 regression case 搬移
2. prune surviving re-export：`src/components/overview/index.js:7` · `src/hooks/useAppRuntimeComposer.js:7-12` · `src/hooks/index.js:45-54` · `src/stores/index.js:9`
3. 三個 barrel 自己就在 deletion set，整檔刪
4. 此時 target 可暫留為 orphan，`npm run build` 仍綠。**反方向（先刪檔、re-export 尚在）立刻 unresolved import**

**Phase 2 — Vitest 覆蓋不到的 surviving contract**
`tests/e2e/dailyLiveRegion.spec.mjs:207-235` 直接讀 `DailyPage.jsx` / `useRouteDailyPage.js` / `useAnalysis.js`。它保護的是 live `DailyReportPanel` 的 aria-live invariant，**不能當 dead-only test 刪掉**——必須先把 harness 改掛 canonical live surface。
同 PR 處理 `eslint.config.js:134,221-225,235-239` 與對應的 lint 契約測試。

**Phase 3 — 兩處必須 atomic**

- checker 改動 + `App.routes.jsx` / `PortfolioLayout.jsx` 刪除 **同一 commit**（新 checker 遇舊檔仍在會紅；舊 checker 遇檔案已刪 ENOENT）
- `config/freshness-banned-copy-allowlist.json:221-228` 的 ChipsPage entry + `src/pages/ChipsPage.jsx` 刪除 **同一 atomic change**

### 最終數量

- **41** — 不做 helper migration，`routeRuntime.js` 保留
- **42** — migration 納入本 PR，`routeRuntime.js` **最後一個刪**

簽字採第二種，但 `routeRuntime.js` 帶硬 precondition：`countPendingEventsForToday` 與 9 個 regression case 先搬、live importer 改線、Playwright Daily harness 改掛 canonical surface、surviving barrels/checker/allowlist 同步處理後，才是第 42 個可刪檔。**不能寫成無條件平面 `rm`。**
