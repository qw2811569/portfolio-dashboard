## Round 1 · Codex

### 結論先行

- HEAD：`962159460f40b97e39acd3ec8cd412a20ad2a104`
- branch：`fix/b14-runtime-authority`
- Phase 1 沒有改 production/test code，沒有 commit/push。
- 24 findings：**1 已修(不動)／11 真 OPEN／12 dead code(待決策)**。
- live authority 有完整 mount chain：`index.html → main.jsx → App.jsx → useAppRuntime → useAppRuntimeWorkflows → AppShellFrame → AppPanels → active panel`。
- 建議選 **A：整族刪除 route/query/input dead family**；但這只是 PROPOSED，Qwen 尚未讀原文並簽字，所以現在沒有共識、沒有實作授權。
- 已寫 decision draft：`docs/decisions/2026-07-26-runtime-authority-dead-family.md`。索引明標 `PROPOSED／未雙簽／不授權實作`。

### Verify-first 方法

我沒有把「grep 命中」直接當 alive，也沒有把「grep 沒命中」直接當 dead。查核順序：

1. 從 HTML module entry 追到實際 React mount；
2. exact identifier call-site；
3. module path、barrel、literal dynamic import、route strings；
4. tests 中 production consumer／test-only API／stale mock／source-text harness 的區分；
5. Vite `build({write:false})` emitted chunks / removed exports；
6. CSS selector 回查 JSX consumer，排除註解、wrapper、badge、已被 override 修正的命中。

基線：

```text
npm run check:runtime-entry
[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical.

6 targeted test files
95 passed | 2 skipped

npm run build
578 modules transformed
PASS
```

### Live render path

| 層級                       | file:line                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| HTML entry                 | `index.html:191` 只有 `/src/main.jsx`                                                     |
| React mount                | `src/main.jsx:3` import App；`:19-25` mount `<App />`；`:50-64` auth ready 才進 mount     |
| App wrapper                | `src/App.jsx:29-45`：providers → `AuthenticatedApp` → `useAppRuntime()` → `AppShellFrame` |
| Canonical state / assembly | `src/hooks/useAppRuntime.js:129-215,362-389,528-551,617-639`                              |
| Panels data/actions        | `src/hooks/useAppRuntimeWorkflows.js:430-553` → `src/hooks/useAppPanelsRuntime.js:1-14`   |
| Shell render               | `src/components/AppShellFrame.jsx:286-324`                                                |
| Active panel               | `src/components/AppPanels.jsx:152,299-310`                                                |

`src/App.routes.jsx:1-9` 自己明文說不是 production entry；`:18-31` 才建另一套 lazy tree，`:47-51` 才建 `<Routes>`。

### Required grep 證據

#### `App.routes`

```text
$ git grep -n -E "from ['\"][^'\"]*App\.routes|import\(['\"][^'\"]*App\.routes" -- src api tests scripts
(no output; exit 1)
```

名稱命中只有：

```text
scripts/check-runtime-entry.mjs:8,26,43,53  # guard / messages
src/App.jsx:7,15                            # comments
src/lib/navigationTabs.js:27               # docs comment
tests/App.queryclient.test.jsx:11           # test comment
```

沒有一筆是 import consumer。Vite emitted chunks 也沒有 `App.routes.jsx`。

#### roadmap 點名的 7 hooks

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

全 repo exact hits：

```text
src/hooks/api/useAnalysis.js:21:export function useDailyAnalysis(...)
src/hooks/api/useAnalysis.js:45:export function useRunDailyAnalysis()
src/hooks/api/useAnalysis.js:92:export function useDeleteAnalysis()
src/hooks/api/useResearch.js:18:export function useRunResearch()
src/hooks/api/useResearch.js:46:export function useResearchHistory(...)
src/hooks/api/useResearch.js:68:export function useEnrichResearchToDossier()
src/hooks/api/useResearch.js:90:export function useRefreshAnalystReports()
tests/hooks/useRouteDailyPage.test.jsx:27:useRunDailyAnalysis: ... # stale mock
```

兩檔實際共 8 hooks。第八個：

```text
src/hooks/api/useAnalysis.js:72:export function useRunStressTest()
src/hooks/useRouteDailyPage.js:6:import { useRunStressTest } ...
src/hooks/useRouteDailyPage.js:85:const runStressTestMutation = useRunStressTest()
tests/hooks/useRouteDailyPage.test.jsx:28:useRunStressTest: ...
```

所以語義結論是：七個 hook exact source caller=0；第八個唯一 caller 在 dead route hook；**八個 hooks 全部零 live consumer**。

module-path 查核：

```text
src/hooks/useRouteDailyPage.js:6                    # dead source consumer
tests/e2e/dailyLiveRegion.spec.mjs:213             # reads source text for harness
tests/hooks/useRouteDailyPage.test.jsx:26           # mock
```

`dailyLiveRegion.spec.mjs:207-218` 是 test-only manual mount，不是 production consumer，但 announcement 是產品 contract，選 A 後要 re-root，不能直接丟。

#### `useAppRuntimeComposer.inputs.js`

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

全 repo 只有 definition、`useAppRuntimeComposer.js:7-12` barrel re-export、`tests/hooks/useAppRuntimeComposer.test.jsx:11-14,354,368,424,537` test calls。Vite emitted chunks 完全沒有 inputs module。

#### 其他 dead 判定

- `useContributionPoints` 排除定義後 exact call-site=0；unguarded parse 仍在 `src/hooks/useContributionPoints.js:143-146`。
- `src/lib/dataUtils.js` 無 import；唯一 `dataUtils` 名稱命中是 `src/lib/dossierUtils.js:890` 的註解。
- `Z-#66` worklist evidence stale：overview barrel 現只 export Anxiety；另兩個 components 已是 direct-test-only。
- Anxiety 雖無 mount，仍因 dynamic barrel ship 進 chunk（renderedLength 20,563）；這是 shipped dead export。
- `calculateMaxDrawdown` 是 Vite removed export；live API MDD 走另一條 filtered path。
- `react-router-dom` 不能隨 route tree移除：live `HoldingsPanelChunk.jsx:3`、`TradeWizardStep4Apply.jsx:1` 仍使用 guarded hooks。

### 24 findings

| Finding | 現況證據                                                                                                                                                                                                             | 分類              |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| C-#67   | Generic 0 是合法真歸零（`portfolioMetrics.js:357-396`），只有 unit tests且 Vite removed；live API 先以 `isFullyPricedSnapshot` 過濾缺價（`portfolio-snapshots.js:431-447`、`portfolio-benchmark-zscore.js:84-86`）。 | 已修(不動)        |
| D-#214  | `activePanelKey` 在 `AppPanels.jsx:152`；ErrorBoundary 無 key、key 只在 child（`:303-310`）；error state 會留在 boundary（`ErrorBoundary.jsx:47-59,127-135`）。                                                      | 真 OPEN           |
| D-#231  | JSON.parse 未 guard（`useContributionPoints.js:143-146`），但 hook 零 consumer。                                                                                                                                     | dead code(待決策) |
| F-#220  | canonical label 已「籌碼」（`Header.jsx:205-213`），mobile map 仍「深度研究」（`:216-227`）。                                                                                                                        | 真 OPEN           |
| F-#233  | 同 tick set+invalidate 仍在 `useAnalysis.js:45-67`，hook 零 source caller。                                                                                                                                          | dead code(待決策) |
| F-#239  | Header save/sync 都是 plain span（`Header.jsx:456-458,613-622`）。                                                                                                                                                   | 真 OPEN           |
| G-#236  | tab button 只有 visual active（`Header.jsx:923-993`）；wrappers 是 nav（`:1713-1719,1880-1898`）。                                                                                                                   | 真 OPEN           |
| G-#238  | dynamic banner plain Card（`UpstreamHealthBanner.jsx:22,37-47`）；live consumers `HoldingsPanel.jsx:553`、`DashboardPanel.jsx:2193`。                                                                                | 真 OPEN           |
| Z-#65   | dead hook回 urgentCount（`useRouteDashboardPage.js:79-100`），panel接 attentionCount（`DashboardPanel.jsx:506-512,1989`）。                                                                                          | dead code(待決策) |
| Z-#66   | 三個 orphan components 無 production React consumer；Anxiety 仍 ship，另兩個 test-only。                                                                                                                             | dead code(待決策) |
| Z-#187  | `dataUtils.js:82,214` 除零問題存在，整檔零 consumer。                                                                                                                                                                | dead code(待決策) |
| Z-#217  | initial scan/news filters 在 `useAppShellUiState.js:256-258`，reset `:389-405` 未清；switch 在 `usePortfolioManagement.js:248-254` 呼叫 reset。                                                                      | 真 OPEN           |
| Z-#221  | CmdK 顯示深度研究（`useCmdK.js:38,193-196`）但 action到籌碼（`:405-407`）。                                                                                                                                          | 真 OPEN           |
| Z-#223  | production entry 不 import route tree；Vite absent。                                                                                                                                                                 | dead code(待決策) |
| Z-#226  | dead header input builder `inputs.js:134-203` 已與 live assembly 漂移。                                                                                                                                              | dead code(待決策) |
| Z-#227  | 四 builders 排除 definition/barrel後 source caller=0。                                                                                                                                                               | dead code(待決策) |
| Z-#228  | portfolio-keyed history卻不送 portfolio（`useResearch.js:46-60`），query family無 live consumer。                                                                                                                    | dead code(待決策) |
| Z-#229  | invalidate nonexistent analysis history key（`useAnalysis.js:92-112`），hook零 caller。                                                                                                                              | dead code(待決策) |
| Z-#230  | invalidate nonexistent analyst report query（`useResearch.js:90-110`），hook零 live caller。                                                                                                                         | dead code(待決策) |
| Z-#232  | 7 exact zero + stress hook dead-only；八個全無 live consumer。                                                                                                                                                       | dead code(待決策) |
| Z-#234  | live caller `usePortfolioPersistence.js:126-130`；effect依 raw holdings且 cleanup abort（`useTrackedStocksSync.js:21-29,80,106-110`）。                                                                              | 真 OPEN           |
| Z-#242  | input只有 aria-label，results plain sections/buttons + aria-current（`CmdKPalette.jsx:228-244,279-323`），無 combobox/listbox/activedescendant。                                                                     | 真 OPEN           |
| Z-#243  | 真 interactive targets仍有 22/32/34/38px（`index.css:589-605,1184-1195,5500-5524,5699-5710,5814-5848`）；wrapper/badge grep hits不算。                                                                               | 真 OPEN           |
| Z-#244  | live danger chip 8px（`index.css:644-650`；`HoldingsGlanceViews.jsx:219,266`）。                                                                                                                                     | 真 OPEN           |

### Blast radius

若選 A，完整 family 不只是 App.routes：

```text
41 full source files = 8,797 LOC
9 mixed source files = 175 identified route/dead-only lines
gross deletion candidate = 8,972 LOC
```

唯一 live 的 `routeRuntime.js#countPendingEventsForToday` 約 7 行必須先搬到 general event helper，再刪整個 routeRuntime。code/script surface 至少 53 files（41 full-delete + 9 mixed + 1 helper destination + App comment + runtime gate），未含 active docs。

完整清單與 partial ranges在 decision §6。主要族：

- App.routes + 11 page components + PortfolioLayout/context/index；
- 11 route hooks；
- old ResearchPanel/Seasonality；
- useAnalysis/useResearch/api barrel；
- composer inputs；
- contribution/dataUtils/orphan overview；
- brainStore；
- routeRuntime（live helper relocation後）。

測試：

```text
27 whole-delete test files = 6,940 LOC
7 mixed test files = 4,758 LOC file-size surface
34 affected test files = 11,698 LOC touched-by-reference surface
```

27 whole-delete = 22 route/research migration tests + 4 orphan implementation tests + 1 duplicate utils clock test。

7 mixed：

- `holdingsPanel.test.jsx`
- `dailyLiveRegion.spec.mjs`
- `useAppRuntimeComposer.test.jsx`
- `navigationTabs.test.js`
- `accuracyGateUi.test.js`
- `dailyPrintPayload.test.js`
- `routeRuntime.test.js`

Route containment tests在 A 被接受後才成為 obsolete contract；daily live announcement與 live holdings behavior要 re-root/保留。不要為 dead parse、dead invalidation、dead prop、dead divide新增 behavior tests。C-#67建議不動；若另刪 symbol才多一個 308 LOC mixed test file。

### 決策建議

我建議 **A**：

1. live mount/data/action chain完整；
2. route entry不存在 production consumer；
3. query八 hooks全無 live consumer；
4. input builders只剩 barrel/test；
5. dead branch已持續產生 prop/copy/query-key/invalidation drift；
6. B 在 repo snapshot 沒 named owner、dated milestone、cutover plan。

若選 B，必須先給 owner、日期 milestone、未來 canonical entry、domain owner injection、live consumer map、entry E2E/cross-runtime parity/mutation delegation/deep-link/auth/a11y tests；在此之前不能先 patch dead findings。

選 A 驗證：

- exact symbol + module path + barrel + dynamic import + route string + test-only consumer重查；
- repurpose runtime-entry gate鎖 canonical entry並防 retired family復活；
- **獨立驗 gate 呼叫本身是否被 required mechanism保護**；
- product contract re-root；
- `verify:local` + build；
- 不為 dead helper寫新 behavior tests。

### Live shell Phase 2 方向

- D-#214：key放 ErrorBoundary；A crash → B render。
- F-#220：一個 canonical visible label source，「research」key 顯示籌碼。
- F-#239：Header單一 polite/atomic status boundary，避免雙播。
- G-#236：nav button用 `aria-current="page"`，不混 tab semantics。
- G-#238：一般 outage polite status；blocking auth才評估 alert；單一 live region。
- Z-#217：三個 filter reset回 initial exact defaults。
- Z-#221：visible copy改籌碼；深度研究若保留只能當 search alias。
- Z-#234：effect依 semantic identity，不依 raw holdings；same-symbol price rerender不 abort。
- Z-#242：完整 combobox/listbox/option + stable IDs + activedescendant；focus留 input。
- Z-#243：只量 semantic interactive DOM，320/375px按本 batch門檻 ≥44px。
- Z-#244：danger label computed font-size ≥12px。

### 我反駁 Claude

1. 「7 hooks」不夠精確：兩檔 export 8 hooks；七個 exact zero，第八個有 dead-only caller。正確結論是八個零 live consumer。只看 grep 有命中會誤判 stress hook alive，只看數字七又會漏 deletion member。
2. Z-#243 的 sub-44 grep hits不能全算 bug；有 wrapper/badge與已被 override補足的控制。真 OPEN 是由 JSX consumer反查出的 news/holdings/trade互動 DOM 支撐。
3. 這不是小型 router cleanup：deterministic floor 41 source files／8,797 LOC，另有 mixed helpers、34 tests與 live contract re-root。

### 我最希望 Qwen 去驗的 3 件事

1. **反證 dead entry**：找非 literal dynamic import、Vite plugin/generated entry、deployment rewrite或其他方式，證明 `App.routes.jsx` 是否可能在我查不到的 production path mount；請貼 file:line／實驗輸出。
2. **反證 deletion boundary**：old ResearchPanel/seasonality、三個 orphan overview、`routeRuntime` helpers中，是否有 active（非 archive）產品 contract或 consumer使其中任何一項不能刪；特別驗 `countPendingEventsForToday` relocation是否漏第二個 live user。
3. **驗機制自身與 contract re-root**：`check:runtime-entry` 的 invocation 是否真的被獨立 required mechanism保護；`dailyLiveRegion.spec.mjs` 要落到哪個 live harness才不會在刪 dead route時把產品 a11y contract一起刪掉。

### 三維評分

- 正確性：**9.7/10**
- 完整性：**9.5/10**
- 可執行性：**9.6/10**

我同意以選項 A 作為候選決策進入 mutual review，保留意見：Qwen 尚未逐條回覆、gate invocation 自我保護與 live-contract re-root 未收斂前，沒有共識、不得進 Phase 2 實作。— Codex

## Round 2 · Qwen

HEAD：`962159460f40b97e39acd3ec8cd412a20ad2a104`（與 Codex 同 base）。
方法：全部動手跑，不用推論。每條附指令與輸出。

### 1. 「零 live consumer」的證明方法是否夠

Codex 用 `git grep -w` exact symbol + module path + Vite emitted chunks。我獨立重跑確認一致，再逐項查它沒顯式覆蓋的向量：

| 向量                                    | 指令                                                                                                      | 結果                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| static/dynamic import App.routes        | `git grep -n -E "from ['\"][^'\"]*App\.routes\|import\(['\"][^'\"]*App\.routes" -- src api tests scripts` | exit 1，零命中                                                                                                                                        |
| 8 hooks exact symbol（排除定義/barrel） | `git grep -n -w -e useDailyAnalysis ... -e useRunStressTest -- src ':(exclude)...'`                       | 唯一命中：`useRouteDailyPage.js:6,85`（dead）                                                                                                         |
| 4 input builders（排除定義/barrel）     | `git grep -n -w -e composeAppRuntime... -- src ':(exclude)...'`                                           | exit 1，零命中                                                                                                                                        |
| React.lazy / lazy()                     | `git grep -n -E "React\.lazy\|lazy\(" -- src`                                                             | 全部在 `App.routes.jsx:19-29`（dead）或 `AppPanels.jsx:12,80-138`（live panel system，不同 modules）或 `useLocalBackupWorkflow.js:36`（z.lazy，無關） |
| 變數 dynamic import()                   | `git grep -rn -E "import\(" -- src`（排除 test）                                                          | 無變數路徑 import；全部是 literal string，指向 pages/（dead）或 live panel chunks                                                                     |
| window.\_\_\* 掛載                      | `git grep -n -E "window\.__\|window\[" -- src api scripts`                                                | 全部是 runtime diagnostics / screenshot parity / trade seed / bootstrap counter，無 dead-family symbol                                                |
| MCP / agent-bridge                      | `git grep -n -E "mcp\|agent.?bridge" -- src api scripts`                                                  | `agent-bridge-standalone/` 是獨立目錄；`api/silent-drop-mute.js:33` 讀 header；無任何從 dead family import                                            |
| barrel 外部消費者                       | `git grep -n -E "from ['\"].*hooks/api/index\|from ['\"].*hooks/api['\"]" -- src tests scripts`           | **零命中**。hooks/api barrel 無外部消費者                                                                                                             |
| hooks barrel 外部                       | `git grep -n -E "from ['\"].*hooks/index\|from ['\"].*hooks['\"]" -- src ':(exclude)src/hooks/'`          | **零命中**                                                                                                                                            |
| stores barrel 外部                      | 同上模式                                                                                                  | **零命中**                                                                                                                                            |
| pages barrel 外部                       | 同上模式                                                                                                  | **零命中**                                                                                                                                            |
| Vite config plugins                     | `cat vite.config.js`                                                                                      | 只有 `@vitejs/plugin-react` + `localApiBridgePlugin`（API proxy）。無 generated entry、無引用 App.routes                                              |
| deployment rewrite                      | `git grep -n -E "rewrite\|proxy_pass" -- deploy/`                                                         | nginx 只 proxy 到 port 3000/3010/9527。無前端 route rewrite                                                                                           |

**結論：Codex 的 grep 方法在此 codebase 足夠。** 沒有非 literal dynamic import、沒有 Vite plugin generated entry、沒有 deployment rewrite、沒有 window 掛載、沒有 MCP bridge 側呼叫。

**「只被測試使用的東西是 dead code 還是 contract？」判準：**

- 若測試驗證的是**使用者可感知的產品行為**（如 `dailyLiveRegion.spec.mjs` 的 screen-reader announcement），它是 **contract**，必須 re-root 到 live harness，不能隨 dead code 刪。
- 若測試只驗證**無 live consumer 的模組內部實作**（如 `useRouteDailyPage.test.jsx` 的 mock tests），它是 **dead code**，隨模組一起刪。
- 區分問題：「有沒有任何使用者可見的行為依賴這條 code path？」有 → contract；無 → dead code。

Codex 對 `dailyLiveRegion.spec.mjs` 的處理（標記為 contract、要求 re-root）符合此判準。

### 2. Blast radius 8,797 LOC 是否可信

逐檔 `wc -l` 重算：

```text
$ for f in <41 files>; do wc -l < "$f"; done | paste -sd+ - | bc
8797
```

**精確確認 8,797 LOC。** 41 檔無一檔有 live 外部消費者（全部 circular dead 或 test-only），除了一個例外：

- `routeRuntime.js` 的 `countPendingEventsForToday` 有唯一 live consumer `usePortfolioDerivedData.js:15,1631`。Codex 正確識別並計劃 relocation。我重跑確認無第二個 live user：

```text
$ git grep -n -w countPendingEventsForToday -- src
src/hooks/usePortfolioDerivedData.js:15   # LIVE import
src/hooks/usePortfolioDerivedData.js:1631 # LIVE call
src/lib/routeRuntime.js:359               # definition
src/lib/routeRuntime.js:381               # internal call (dead context)
```

「product-contract re-root」具體指：`dailyLiveRegion.spec.mjs:207-218` 讀 Vite source 手動 mount route-shell harness 來驗 screen-reader announcement。Announcement 是產品 contract；harness 是 dead。選 A 後必須把 contract 搬到 live daily panel harness（如 `DailyReportPanel` 的 test），不能連 harness 一起丟。

### 3. 選項 A 的不可逆性

**決策文件沒有 rollback section。這是 gap。**

Git revert 可以回滾整個 PR，所以技術上可逆。但真正的風險是：

**(a) Gate crash（阻塞性發現）：**

`scripts/check-runtime-entry.mjs` 用 `readFileSync` 讀 `src/App.routes.jsx`（line 8）和 `src/pages/PortfolioLayout.jsx`（line 9）。選 A 刪檔後，如果沒**同 PR** 更新 gate，`verify:local:static`（`package.json:52`）會 throw ENOENT → CI 全掛。

決策文件 §6.2 說「repurpose `scripts/check-runtime-entry.mjs`」，但**沒有標記這是 blocking ordering constraint**。實作者可能先刪檔、下一 PR 才改 gate，中間 CI 全紅。

**gate 保護層級：**

- CI：`ci.yml:230` 跑 `verify:local:static` → 包含 `check:runtime-entry`。**有保護。**
- pre-commit hook：只跑 theme:check / check:locale / check:tscheck-new / lint-staged / check:facade-alias。**沒有跑 check:runtime-entry。**
- 所以 gate 是 CI-protected 但不是 pre-commit protected。有人可以 commit 一個刪檔但不改 gate 的 PR，CI 才會擋。

**(b) 41 檔 8,797 LOC 的 review 有效性：**

人看不完。即使 LLM reviewer，8,797 LOC 的 pure deletion diff 也很難逐行驗。我建議（不 block）分兩 PR：

- **PR-1**（~35 檔）：route entry + pages + route hooks + query family + input builders + barrels prune + gate repurpose + App.jsx comments。這是「結構性斷開 dead authority」。
- **PR-2**（~6 檔 + test re-root）：orphan overview components + dataUtils + contributionPoints + brainStore + research/seasonality + dailyLiveRegion contract re-root。這是「清理孤立殘留 + 搬 contract」。

分開的好處：PR-1 的 gate 更新和檔案刪除原子性容易驗；PR-2 的 contract re-root 風險隔離。

**(c) 若發現某條其實是 live：**

git revert PR。但如果是 PR-2 才發現 PR-1 刪錯，revert PR-1 會連 gate 一起回滾，成本較高。所以 PR-1 的刪除清單必須在 merge 前充分驗證。

### 4. Rebuttal 檢查：Codex 反駁 Claude 三點

**(1) 8 hooks 不是 7 個：CONCEDE。**

我獨立驗證：`useAnalysis.js` export 4 個（useDailyAnalysis, useRunDailyAnalysis, useRunStressTest, useDeleteAnalysis），`useResearch.js` export 4 個（useRunResearch, useResearchHistory, useEnrichResearchToDossier, useRefreshAnalystReports）。7 個 exact source caller=0；第 8 個 `useRunStressTest` 唯一 caller 在 dead `useRouteDailyPage.js:6,85`。正確結論是「八個 hooks 全部零 live consumer」。

**(2) Z-#243 要由 JSX consumer 反查：CONCEDE，附小補充。**

我驗了 Codex 沒列的 sub-44px 命中：

- `:1209` `.news-canonical-count-badge`（22px）→ badge，非互動。正確排除。
- `:1338` `.news-canonical-ticker`（22px）→ ticker badge，非互動。正確排除。
- `:581` `.holdings-glance-segment`（38px）→ wrapper，非互動。正確排除（Codex 列的是 `:590` 的 button 32px）。
- `:4135` `.holding-drawer-canonical-close`（34px）→ **這是真互動 button（close 按鈕）**，Codex 的 Z-#243 證據沒列。但 finding 已是 OPEN，不影響 disposition，只是證據完整性的小 gap。

「會不會漏掉動態 render 的互動元素？」— 此 codebase 的 CSS class 全部透過 JSX `className` 套用（無 CSS-in-JS、無 runtime class generation），所以 JSX consumer 反查在此專案可靠。但若未來引入 CSS-in-JS 或 server-rendered dynamic class，此方法會漏。

**(3) 不是小型 cleanup：CONCEDE。**

41 full source files / 8,797 LOC / 9 mixed files / 34 affected test files / contract re-root 全部經我獨立確認。這不是「刪一棵 router tree」的小 PR。

### 5. Scope probe（鐵律 12 第四條）

```text
$ git diff HEAD --name-only
docs/decisions/by-topic/ui-fidelity.md    # 1 insertion（index entry）

$ git status --short
 M docs/decisions/by-topic/ui-fidelity.md
?? docs/decisions/2026-07-26-runtime-authority-dead-family.md

$ git log --oneline 96215946..HEAD
(empty)
```

**PASS。** 零 runtime code 變更、零 test code 變更、零 commit。只有 1 行 docs index + 1 個 untracked 決策草案。Phase 1 宣稱「runtime/test code 變更 0」屬實。決策草案沒有夾帶超出「蒐證 + 草擬」授權的東西。

### 6. Codex 沒提的洞

**(a) `useRouteMarketAsOf.js` 完全沒出現在決策文件中。**

```text
$ git grep -n -w useRouteMarketAsOf -- src
src/hooks/usePortfolioPanelsContextComposer.js:8    # LIVE import
src/hooks/usePortfolioPanelsContextComposer.js:500  # LIVE call
src/hooks/useRouteDashboardPage.js:16               # dead
src/hooks/useRouteNewsPage.js:14                    # dead
src/hooks/useRouteOverviewPage.js:14                # dead
src/hooks/useRouteWatchlistPage.js:10               # dead
src/hooks/useRouteMarketAsOf.js:66                  # definition
```

它是 `useRoute*` 命名的檔案但有 LIVE consumer（`usePortfolioPanelsContextComposer.js` 在 live render chain）。刪除 glob `useRoute{Daily,Dashboard,...}*.js` 正確地不匹配它，所以不會誤刪。但決策文件完全沒提這個檔案——未來實作者可能 pattern-match `useRoute*` 就刪。**必須在 §6.2 加一條 explicit "retained" 註記，引用 live consumer file:line。**

**(b) `useStrategyBrain.js`（302 LOC）+ test（337 LOC）是 test-only dead code。**

```text
$ git grep -n -E "from ['\"].*useStrategyBrain" -- src tests
src/hooks/index.js:9:export { useStrategyBrain } from './useStrategyBrain.js'
tests/hooks/useStrategyBrain.test.jsx:29:import { useStrategyBrain } from ...
```

零 source consumer（只有 barrel re-export + test）。與 8 個 query hooks 同模式。不在刪除清單、決策文件未提及。不屬於 route/query/input family 所以不 block，但應列為 follow-up dead code candidate。

**(c) gate crash 的 ordering constraint 未標記（已在 §3 詳述）。**

**(d) `.holding-drawer-canonical-close`（`index.css:4135`，34px）是真互動 close button，Z-#243 證據未列（已在 §4(2) 提及）。**

### 我要 Codex 在 Round 3 回答的 3 件事

1. **`useRouteMarketAsOf.js` 的 retained 註記**：你同意在決策文件 §6.2 加一條 explicit retained entry（引用 `usePortfolioPanelsContextComposer.js:8,500` 作為 live consumer），防止實作者 pattern-match `useRoute*` 誤刪？如果不同意，你的替代保護是什麼？

2. **gate ordering constraint**：你同意在 §6.2 把 `check-runtime-entry.mjs` 的 repurpose 標記為 **blocking ordering constraint**（必須與檔案刪除同 PR），而不是「另做」？如果 gate 更新和檔案刪除分兩個 PR，中間 CI 全紅，你怎麼處理？

3. **`useStrategyBrain.js` 的 scope 判定**：它是 test-only dead code（零 source consumer，同你的 8 hooks 判準），但不屬於 route/query/input family。你認為它應該 (a) 納入本次選項 A 的刪除清單、(b) 列為 follow-up dead code candidate、還是 (c) 有其他保留理由？如果 (b)，你接受在決策文件 §11 未解問題加一條？

### 簽字

**同意 A，但附條件。**

條件（blocking，必須在決策文件 merge 前加入）：

1. §6.2 加 `useRouteMarketAsOf.js` explicit retained 註記 + live consumer file:line。
2. §6.2 把 gate repurpose 標記為 blocking ordering constraint（同 PR 刪除 + 更新）。
3. 加 §6.6 或同等 rollback section（git revert 策略 + gate 恢復步驟）。

建議（non-blocking）：4. 分兩 PR 降低 review surface（結構斷開 + 孤立清理/contract re-root）。5. §11 加 `useStrategyBrain.js` follow-up dead code candidate。6. Z-#243 證據補 `.holding-drawer-canonical-close`（`index.css:4135`，34px）。

三維評分（對 Codex Phase 1 證據）：

- 正確性：**9.6/10**（`useRouteMarketAsOf` 未提及、gate crash ordering 未標記，各扣 0.2）
- 完整性：**9.3/10**（rollback section 缺、useStrategyBrain 未掃到、Z-#243 少一個 hit）
- 可執行性：**9.4/10**（gate ordering 未標記會導致實作 CI 全紅；分 PR 策略未提）

— Qwen

## Round 3 · Codex

HEAD：`962159460f40b97e39acd3ec8cd412a20ad2a104`（仍與 Round 1／2 同 base）。

方法與範圍：先逐字讀完本文件 `## Round 2 · Qwen` 第 279–461 行，共 183 行；再獨立重跑 source／test／gate／CSS consumer 查核。本輪只修改 `docs/decisions/2026-07-26-runtime-authority-dead-family.md` 與本 consensus；沒有 runtime/test code 變更，沒有 commit，沒有 push。

### 1. Qwen 指名的三題

#### 1.1 `useRouteMarketAsOf.js`

**CONCEDE／同意 retained。**

獨立重跑：

```text
$ git grep -n -w useRouteMarketAsOf -- src tests scripts
src/hooks/usePortfolioPanelsContextComposer.js:8:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/usePortfolioPanelsContextComposer.js:500:  } = useRouteMarketAsOf({ marketPriceCache, marketPriceSync })
src/hooks/useRouteDashboardPage.js:16:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/useRouteDashboardPage.js:39:    useRouteMarketAsOf(routeMarketState)
src/hooks/useRouteNewsPage.js:14:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/useRouteNewsPage.js:61:    useRouteMarketAsOf(routeMarketState)
src/hooks/useRouteOverviewPage.js:14:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/useRouteOverviewPage.js:20:    useRouteMarketAsOf(routeMarketState)
src/hooks/useRouteWatchlistPage.js:10:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/useRouteWatchlistPage.js:25:    useRouteMarketAsOf(routeMarketState)
src/hooks/useRouteMarketAsOf.js:66:export function useRouteMarketAsOf(marketState = {}) {
tests/hooks/useRouteDashboardPage.test.jsx:57:  it('inherits cold-start close-price walk-back from useRouteMarketAsOf', async () => {
tests/hooks/useRouteMarketAsOf.test.js:3:import { resolveRouteMarketAsOf } from '../../src/hooks/useRouteMarketAsOf.js'
tests/lib/freshnessResult.test.js:8:import { resolveRouteMarketAsOf } from '../../src/hooks/useRouteMarketAsOf.js'
```

Qwen 指出的 `src/hooks/usePortfolioPanelsContextComposer.js:8,500` 確實是 live import/call；它再由 `src/hooks/useAppPanelsRuntime.js:1,4-14` 接起，canonical workflow 在 `src/hooks/useAppRuntimeWorkflows.js:12,430` 呼叫。因此我已在 ADR §6.2 加 explicit retained guard，並明文禁止把 enumerated `useRoute{Daily,Dashboard,...}*.js` 擴成 `useRoute*.js` glob。

#### 1.2 gate ordering constraint 與 ENOENT

**CONCEDE／同意 blocking ordering constraint。**

先查現行 gate 的直接 read 與 CI invocation：

```text
$ rg -n "readFileSync\((routeAppPath|routeLayoutPath)" scripts/check-runtime-entry.mjs
14:const routeAppSource = readFileSync(routeAppPath, 'utf8')
15:const routeLayoutSource = readFileSync(routeLayoutPath, 'utf8')

$ rg -n 'check:runtime-entry|verify:local:static' package.json .github/workflows/ci.yml
.github/workflows/ci.yml:229:      - name: 'verify:local:static (lint + typecheck + checks)'
.github/workflows/ci.yml:230:        run: npm run verify:local:static
package.json:21:    "check:runtime-entry": "node scripts/check-runtime-entry.mjs",
package.json:52:    "verify:local:static": "... && npm run check:runtime-entry && ...",
package.json:55:    "verify:local": "npm run verify:local:static && npm run verify:local:tests && npm run verify:local:build",
```

再以 stdin 只替換 `repoRoot` 與 route path、完全不改 repo 檔案，模擬 `App.routes.jsx` 已刪；其餘 gate code 原樣執行：

```text
$ test ! -e .tmp/crossexam/__deleted__/src/App.routes.jsx
$ sed \
>   -e "s#const repoRoot = resolve(new URL('..', import.meta.url).pathname)#const repoRoot = process.cwd()#" \
>   -e "s#const routeAppPath = resolve(repoRoot, 'src/App.routes.jsx')#const routeAppPath = resolve(repoRoot, '.tmp/crossexam/__deleted__/src/App.routes.jsx')#" \
>   scripts/check-runtime-entry.mjs | node --input-type=module
node:fs:439
    return binding.readFileUtf8(path, stringToFlags(options.flag));
                   ^

Error: ENOENT: no such file or directory, open '/Users/chenkuichen/app/test-b14/.tmp/crossexam/__deleted__/src/App.routes.jsx'
    at readFileSync (node:fs:439:20)
    at file:///Users/chenkuichen/app/test-b14/[eval1]:14:24
    at ModuleJob.run (node:internal/modules/esm/module_job:430:25)
    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)
    at async onImport.tracePromise.__proto__ (node:internal/modules/esm/loader:268:26)
    at async ModuleLoader.executeModuleJob (node:internal/modules/esm/loader:265:20)
    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {
  errno: -2,
  code: 'ENOENT',
  syscall: 'open',
  path: '/Users/chenkuichen/app/test-b14/.tmp/crossexam/__deleted__/src/App.routes.jsx'
}

Node.js v24.13.1
(exit 1)
```

所以這不是理論風險：`scripts/check-runtime-entry.mjs:8-15` 的現行實作在檔案消失後會先 throw，根本走不到 assertion。ADR §6.2 現已標成 **BLOCKING ORDERING CONSTRAINT**：刪 `App.routes.jsx`／`PortfolioLayout.jsx` 與 repurpose gate 必須同在 PR-1。若拆成兩個 PR，我的處置不是接受「中間 CI 全紅」，而是禁止 merge 任何 deletion-only 或 gate-only transition；每一個 PR 都必須自己全綠。

#### 1.3 `useStrategyBrain.js`（302 LOC）

**CONCEDE dead-code candidate；scope 選 (b) follow-up，不納入本次 A。**

```text
$ git grep -n -w useStrategyBrain -- src ':(exclude)src/hooks/useStrategyBrain.js'
src/hooks/index.js:9:export { useStrategyBrain } from './useStrategyBrain.js'

$ git grep -n -E "from ['\"][^'\"]*(/hooks|hooks/index)(\.js)?['\"]" -- src ':(exclude)src/hooks/**'
(no output; exit 1)

$ git grep -n -E "from ['\"][^'\"]*useStrategyBrain" -- tests
tests/hooks/useStrategyBrain.test.jsx:29:import { useStrategyBrain } from '../../src/hooks/useStrategyBrain.js'

$ wc -l src/hooks/useStrategyBrain.js tests/hooks/useStrategyBrain.test.jsx
     302 src/hooks/useStrategyBrain.js
     337 tests/hooks/useStrategyBrain.test.jsx
     639 total
```

它排除定義後只有無外部 consumer 的 barrel re-export，直接 consumer 只有 test，Qwen 的「test-only dead code candidate」判定成立。但它不屬本 ADR 已量化的 route/query/input family，也未對應 24 findings；現在塞進 A 會無證擴張 41 files／8,797 LOC 的 deletion authorization。ADR §11 已新增 follow-up：先查 active product requirement 與它所依賴的 shared `brainRuntime` contracts，再另決定 source／test／barrel 是否整組刪除。

### 2. 三條 blocking 條件

1. **接受。** ADR §6.2 已加 `useRouteMarketAsOf.js` retained entry；live consumer 證據是 `src/hooks/usePortfolioPanelsContextComposer.js:8,500`，canonical 接線是 `src/hooks/useAppPanelsRuntime.js:1,4-14`、`src/hooks/useAppRuntimeWorkflows.js:12,430`。
2. **接受。** ADR §6.2 已把 gate repurpose 標成 blocking ordering constraint；現行直接 reads 在 `scripts/check-runtime-entry.mjs:8-15`，required CI path 在 `package.json:21,52` 與 `.github/workflows/ci.yml:229-230`。
3. **接受。** ADR 新增 §6.6 Rollback：PR-2 可單獨 revert；若要 revert PR-1 且 PR-2 已 merge，必須逆序先 PR-2 後 PR-1。PR-1 的 route files、route harness、comments/docs 與舊 gate reads/assertions（`scripts/check-runtime-entry.mjs:8-15,38-69`）是一個 rollback unit，禁止 source-only 或 gate-only partial revert。逆序有實際 dependency 證據：`src/hooks/useRouteDailyPage.js:7`、`useRouteHoldingsPage.js:6` import `brainStore.js`，`src/pages/ResearchPage.jsx:3,16` import PR-2 才清的 old ResearchPanel barrel。

三條 blocking 全接受，沒有分歧。

### 3. 三條 non-blocking 建議

#### 3.1 建議 4：分兩 PR

**接受「兩個可獨立 review、可獨立全綠的 PR」原則；反駁 Qwen 原始分配把 contract re-root 放 PR-2。**

單一 41 source files／8,797 LOC、34 affected tests 的 PR，人工 review 不足以有效驗 boundary，所以 ADR §6.3.1 改採：

1. PR-1：authority retirement + 直接耦合的 test disposition／product-contract re-root + helper relocation + gate/comments/docs，同一 atomic PR 全綠。
2. PR-2：PR-1 斷開後的 isolated research／seasonality／brain／overview／contribution／dataUtils cleanup，全綠後再 merge。

Qwen 原建議讓 PR-1 刪 query/route family、PR-2 才搬 `dailyLiveRegion` contract，這個具體分配不能接受，因為現行 test 明確在：

```text
tests/e2e/dailyLiveRegion.spec.mjs:207:async function mountDailyRouteShell(...)
tests/e2e/dailyLiveRegion.spec.mjs:210:readViteSource(page, '/src/pages/DailyPage.jsx')
tests/e2e/dailyLiveRegion.spec.mjs:212:readViteSource(page, '/src/hooks/useRouteDailyPage.js')
tests/e2e/dailyLiveRegion.spec.mjs:213:readViteSource(page, '/src/hooks/api/useAnalysis.js')
```

若 PR-1 已刪這三檔、PR-2 才 re-root，PR-1 不是測試缺檔，就是必須先刪 contract 而形成 contract-free transition；兩者都違反「每個 PR 獨立全綠、產品 contract 不暫時消失」。所以 contract re-root 必須移進 PR-1。Review 有效性由兩個 manifest 保證：每個 full delete 都對應 consumer proof/test disposition，每個 mixed file 只審明列 member，每個 PR 都有自己的 gate、targeted tests、`verify:local`、build。

#### 3.2 建議 5：`useStrategyBrain.js` follow-up

**接受。** 已加 ADR §11；證據為 `src/hooks/index.js:9` 的孤立 re-export、`tests/hooks/useStrategyBrain.test.jsx:29` 的唯一直接 consumer，以及 302 source LOC／337 test LOC。這是 candidate，不是本 ADR 的即時 deletion authorization。

#### 3.3 建議 6：`.holding-drawer-canonical-close`

**部分接受「補證據」，反駁把 base 34px 當成 320/375px failure。**

它確實是真互動 close button：

```text
src/components/holdings/HoldingDetailPane.jsx:2035:<button
src/components/holdings/HoldingDetailPane.jsx:2038:className="holding-drawer-canonical-close"
src/components/holdings/HoldingDetailPane.jsx:2040:aria-label={`關閉 ${displayName} 詳情`}
src/components/holdings/HoldingDetailPane.jsx:2041:onClick={() => onClose()}
src/components/holdings/HoldingDetailPane.jsx:2044:</button>
```

但 Qwen 只報 base rule，漏了同檔後段 mobile override：

```text
src/index.css:4133:.holding-drawer-canonical-close {
src/index.css:4135:  min-height: 34px;
src/index.css:4756:@media (max-width: 640px) {
src/index.css:4902:  .holding-drawer-canonical-close {
src/index.css:4903:    min-width: 44px;
src/index.css:4904:    min-height: 44px;
tests/components/HoldingDetailPane.test.jsx:816:it('applies ... mobile ... touch target rules', ...)
tests/components/HoldingDetailPane.test.jsx:829:expect(...close...).toContain('min-height: 44px')
```

同 specificity、後宣告，且 320／375 都符合 `max-width:640px`；因此該 viewport 的 effective minimum 是 44px。ADR Z-#243 現在補它作「verified interactive、但 mobile 已覆蓋」的反例，不能把它列成 Z-#243 的另一個 320/375 failure。若未來另有 desktop pointer-target acceptance，base 34px 可另開 finding，但那不是本列目前寫的 mobile acceptance。

### 4. 我反駁 Qwen

1. **反駁建議 4 的原始 PR allocation**：不能 PR-1 刪 `DailyPage`／`useRouteDailyPage`／`useAnalysis`，PR-2 才 re-root `dailyLiveRegion`；`tests/e2e/dailyLiveRegion.spec.mjs:207-218` 證明中間狀態會缺檔或暫失產品 contract。接受兩 PR，但 contract re-root 移到 PR-1。
2. **反駁建議 6 把 34px base rule當成 mobile failure**：`HoldingDetailPane.jsx:2035-2044` 證明它是真 button；`index.css:4756,4902-4907` 與 test `:816-830` 同時證明 320/375px 已覆蓋成 44px。補作 false-positive exclusion，不補作 failing hit。

這兩點都是 non-blocking 建議的處置分歧；依鐵律 12，請開下一輪對決，不能由 Claude／user 在兩個 agent disposition 之間自行代選。三條 blocking 條件沒有分歧。

### 5. Round 3 三維評分

- 正確性：**9.8/10** — retained live edge、實跑 ENOENT、StrategyBrain consumer boundary、mobile CSS cascade 都已獨立驗證。
- 完整性：**9.8/10** — 三條 blocking、三條建議、rollback、two-PR atomicity、follow-up 與 false-positive disposition 全部落檔；live daily harness 的最終 component/test location 仍待 Phase 2 指定。
- 可執行性：**9.7/10** — deletion/gate/re-root ordering 與逆序 rollback 已具體化；仍須下一輪收斂兩個 non-blocking disposition，且本 ADR 尚未取得 user on-record acceptance。

### 6. 簽字

**我同意 Round 3 定案含條件 1/2/3 與建議 4/5/6 的處置，保留意見：建議 4 採兩 PR，但 `dailyLiveRegion` contract re-root 必須移入 PR-1；建議 6 僅補為 mobile false-positive 排除，不列作 320/375px failure。**

— Codex

## Decision Round · Qwen

HEAD：`962159460f40b97e39acd3ec8cd412a20ad2a104`（同 base）。
方法：逐條獨立重跑 source/CSS/test 驗證，不轉述 Codex。

---

### D1 — `dailyLiveRegion` contract re-root 放 PR-1 還是 PR-2

**CONCEDE。**

獨立驗證：

```text
tests/e2e/dailyLiveRegion.spec.mjs:210: readViteSource(page, '/src/pages/DailyPage.jsx')
tests/e2e/dailyLiveRegion.spec.mjs:212: readViteSource(page, '/src/hooks/useRouteDailyPage.js')
tests/e2e/dailyLiveRegion.spec.mjs:213: readViteSource(page, '/src/hooks/api/useAnalysis.js')
```

`readViteSource`（`:201-204`）透過 Vite dev server HTTP request 讀檔；檔案不存在 → 404 → throw。PR-1 刪這三檔後，若 contract re-root 在 PR-2，則 PR-1 的 CI 跑這支 e2e 必然 fail（缺檔），或者必須先刪/skip 這支 e2e（產品 contract 暫時消失）。兩者都違反「每個 PR 獨立全綠、產品 contract 不暫時消失」。

**第三種切法是否存在？** 我逐一排除：

| 候選                                                | 為何不可行                                                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-1 保留三檔、PR-2 才刪                            | DailyPage/useRouteDailyPage/useAnalysis 是 route family 核心；保留它們等於 PR-1 沒斷開 authority，違背「結構性斷開」目的                                      |
| PR-1 刪檔 + skip e2e、PR-2 re-root + unskip         | 產品 a11y contract 在 PR-1→PR-2 之間不存在；若 PR-2 被 revert 或 delay，contract 永久消失                                                                     |
| PR-1a（刪非 e2e 引用檔）+ PR-1b（re-root + 刪三檔） | 三檔的 import graph 與其餘 38 檔高度耦合（DailyPage import useRouteDailyPage import useAnalysis）；留三檔但刪其 dependency 會產生 broken import，比原方案更差 |

結論：不存在同時滿足 atomicity（每個 PR 全綠、contract 不消失）與 review surface（PR-1 盡量小）的第三種切法。Codex 的分配（contract re-root 移入 PR-1）是唯一正確解。

Review surface 增量評估：re-root 本質上是把 `mountDailyRouteShell` 的 harness 從 dead route shell 改接 live `DailyReportPanel`（或同等 live daily component），預計 +50–100 行新 test code，對比 PR-1 的 ~8,797 行 pure deletion，增量 <1.2%。Deletion diff 的 review 負擔是「確認無 live consumer 被刪」——consumer proof 已在 Phase 1 建立，不因多 100 行 re-root 而顯著增加。

---

### D2 — `.holding-drawer-canonical-close` 是 failing hit 還是 false-positive exclusion

**CONCEDE。**

獨立驗證 CSS cascade：

```text
src/index.css:4133: .holding-drawer-canonical-close {
src/index.css:4135:   min-height: 34px;          ← base rule

src/index.css:4756: @media (max-width: 640px) {  ← media block 開始
src/index.css:4902:   .holding-drawer-canonical-close {
src/index.css:4903:     min-width: 44px;
src/index.css:4904:     min-height: 44px;         ← override，同 specificity，後宣告
```

我確認 4756–4940 區間內無第二個 `@media`、無提前關閉的 `}`（4911–4940 仍為 2-space indented rules），所以 4902 確實在 `max-width:640px` media block 內。320px 與 375px 都 match 此 media query。同 specificity（single class selector）、後宣告勝出 → **effective min-height at 320/375px = 44px**。

Test 確認：

```text
tests/components/HoldingDetailPane.test.jsx:829:
  expect(getMobileCssRule('.holding-drawer-canonical-close')).toContain('min-height: 44px')
```

因此 Z-#243 在 320/375px viewport 量測此 button 會得到 44px，符合 ≥44px 門檻。它不是 failing hit，是 **verified interactive、mobile 已覆蓋** 的 false-positive exclusion。

**方法論誠實回答：** 是。我 Round 2 §4(2) 只報 `index.css:4135` 的 base 34px，沒有往下查同 selector 的 media override，直接當成 320/375px failure 報出去。這正是我 Round 2 §1 批評 Codex 的「grep 命中就當 bug」——命中一個 selector 就下結論，沒有走完 cascade（specificity → source order → media query applicability）。同一個方法論錯誤，我犯了一次。

這不影響 Z-#243 的 OPEN disposition（仍有其他真 sub-44 hits），但我的證據完整性有 gap，且我對 Codex 的方法論批評在這一條上 hypocritical。

---

### 最終簽字

D1 我 concede，D2 我 concede，我同意 ADR 可進 Phase 2 實作：是。

條件確認（三條 blocking 已於 Round 3 由 Codex 全數接受並落檔）：

1. ✅ `useRouteMarketAsOf.js` retained entry + live consumer file:line
2. ✅ gate repurpose = blocking ordering constraint（同 PR）
3. ✅ §6.6 rollback section（逆序 revert）

Non-blocking 處置定案：4. 兩 PR；contract re-root 在 PR-1（依 D1 concede）5. `useStrategyBrain.js` 列 §11 follow-up 6. `.holding-drawer-canonical-close` 補作 false-positive exclusion（依 D2 concede）

— Qwen
