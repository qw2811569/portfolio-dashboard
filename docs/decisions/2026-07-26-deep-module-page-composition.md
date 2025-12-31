# Deep modules for page composition — 診斷、判準與最小切入

- **日期**：2026-07-26
- **狀態**：**MUTUALLY SIGNED**（Codex Round 3 簽字、Qwen Round 2 簽字、Claude 仲裁與 ground truth）
- **起因**：使用者問「有沒有試過用深模組的概念組合頁面，這樣好 debug 並找出無用肥大的程式碼」
- **範圍**：診斷 + 可複用判準 + 最小切入點。**本決議不授權任何重構**；`AppPanels` 大改明確排除。
- **交叉詰問全文**：[`crossexam/2026-07-26-deep-module-composition-crossexam.md`](./crossexam/2026-07-26-deep-module-composition-crossexam.md)

## 誠實回答使用者的兩個問題

**好 debug？有條件。** 只有當介面是「語意操作 + 模組內 invariant」時才縮小搜尋範圍。把 props 裝進 bag 往下傳**不幫助 debug，反而讓 payload 靜默消失**——issue #881 就是實例：`AppPanels.jsx:219-231` 的 4-field pick 讓 `dataRefreshRows` 無聲蒸發，零錯誤訊息。本 repo 的正例是 `AppPanels` 的 lazy/ErrorBoundary registry（`:79-141,299-309`），panel crash 可局部定位。

**找出無用肥大？主要是預防，不是偵測。** 這是三方一致的結論。既有 dead code 的可達性是 graph property，窄介面不會告訴你某個 root 的 incoming edge 是 0。本 session 找到的 41 檔 dead scaffold（ADR #869）、302 LOC test-only hook、零 consumer 的 `calculateMaxDrawdown`，**沒有一個是靠介面設計發現的**——是人工蒐證加 reachability graph。偵測工具是 `scripts/check-global-tap-target-inventory.mjs` 那類 live import graph（實測涵蓋 396 files / 235 declarations）。Deep module 能讓**新的** dead subtree 難以長出來，因為新需求必須經同一入口。

## 診斷：有 deep-module 的外形，不是成功的實驗

`App.jsx`（46 LOC、0 props、隱藏 QueryClient/auth/overlay 三個 concern）是真正的 deep module。問題不在它，也不在 panel。

問題在 **runtime → panel 的資料面**：名義上 `AppShellFrame` 只收 10 個 prop，實際 transport slots **至少 374**（Qwen 逐行重算確認 Codex 的 370 無誤，另補 `holdingsSync` 4）：

| 來源 | slots |
|---|---:|
| `headerProps` | 45 |
| panel data leaves | 177 |
| `tradeCapture` | 60 |
| panel actions | 71 |
| `confirmDialogProps` | 8 |
| `panelsProps` | 5 |
| scalars | 4 |
| `holdingsSync` | 4 |

六個 bag 中四個是純 pass-through；`headerProps` / `panelsActions` 途中被 `useCmdK` 各抽 2 個和 1 個欄位——**從 45 個裡取 2 個、從 71 個裡取 1 個**，正說明 bag 粒度對 consumer 過寬。

具體 bloat（兩者皆 explicit destructure，無 `{...rest}` 假象）：

- **`TradePanel` 被送 60 個 slot、實讀 12** → 48 個純 transport bloat
- **`NewsPanel` 被送 21、實讀 10** → 11 個被靜默丟棄

**所以 shallow 的是上游 adapter/transport contract，不是 panel。** `ChipsPanel` 6 props / 921 LOC、`LogPanel` 2 / 870 都是厚實作。`EventsPanel` / `NewsPanel` 薄是 React 的正確 trade-off——但只在上游 transport 是深的前提下成立；**薄 panel + 寬 transport = 隱性 bloat**。

## 判準：deep module 與 god module 的可量測界線

這是本次最可複用的產出（Qwen 提出、Codex 收緊）。**「厚」不等於「深」**，LOC 與實作厚度都不能當 depth 的證據。

1. **Cohesion**：能否把 internal call graph 分成 2+ cluster，且各 cluster 有**不同 reason-to-change、不同 consumer slice**，彼此不需 domain-level 呼叫？（共同依賴低階 utility 不算互呼。）能分 = god 側。
2. **Invariant ownership**：能否用**一句可由 contract test 驗證的 parent invariant**，解釋為什麼所有 cluster 必須一起改？允許一個 parent 下有多個 subordinate rule；但不准用「daily analysis correctness」這種包住整個產品面的名稱替任何集合開脫。
3. **Interface stability**：新增 feature 是否經常需要改 public interface？**必須看歷史 window，不能只看當下 signature**。

### 實套 `src/lib/dailyAnalysisRuntime.js`（4578 LOC）→ god module

- **39 exports**；`buildDailyAnalysisRequest` 暴露約 30 個 prompt-stage input（`:2613-2644`）、`buildDailyReport` 又 30+（`:3061-3101`）
- **git history：29 個 feat commit 觸碰此檔，至少 11 個直接增刪或改寫 export 宣告**（`7e4edcac`、`5f2c0756`、`7fa21bbe`、`610083db`、`269dafa6`、`550dbdd0` 等）——這是下限，多行 options bag 內加 field 不會被計入
- 同時 own 至少 6 個**不要求共同變更**的 invariant：CommonMark scanner 修正（`:795-1030`）不需動法人張數與季報 publish window（`:1423-2186`）；trace schema 加欄位（`:3203-3891`）不需動 embedded JSON balancing parser（`:4483-4578`）

**結論：多個可獨立演進的 runtime subdomain 被壓在同一個 ES module。** 內部有可能個別成立的 deep unit，但那不能讓整個 39-export、由外部 consumer 手工編排 30 個 operation 的檔案變深。

**這不否證 deep module，而是證明 depth 不能用 LOC 或厚實作冒充。**

## 最小切入（不是本決議的授權範圍，是候選）

1. `confirmDialogProps` 單一 bag pilot：frame composer inputs 11 → 9、outputs 10 → 9。**先固定 `useAppConfirmationDialog.js:17-29` 的 resolver overwrite policy 再改 wiring**（兩個 async flow 同時 call → 第一個 Promise 永遠 hang；目前 live 只有 backup-import 與 manual-price-sync 兩條 flow，並發屬低可達性理論風險而非已證實事故）。
2. 刪 `useAppRuntimeComposer.inputs.js` 的 4 個 dead export：composer public exports 21 → 17、-203 LOC、0 production call-site。用既有 B19 reachability 與 build/test gate 驗證，**不重造 dead-code 工具**。

明確排除：**不做 `AppPanels` 大重構**；**不為 #881 再加一個只做 pick/spread 的 `buildChipsInput()`**（會重演「正式 builder 與 inline 拼裝並存」那個病）。#881 的最小 correctness 工作是給 Chips detail capability 完整 contract + 補 live integration tooth。

## 反向警告（比建議本身更重要）

這個 repo 的現實風險**不是 shallow module，是 god module**——已有 4578 / 2800 / 2656 / 2490 / 2379 / 2210 LOC 六個檔。「厚」若沒有高 cohesion，只會把「同一檔兩套 predicate」（`portfolioMetrics.js:248` vs `:368`，PR #872 修）這類錯誤藏進更大的檔案。

**deep module 的建議只適用於 composition layer，不適用於「把 4578 LOC 的檔案做得更深」。**

## 保留意見（未收斂但不阻擋）

- Codex：resolver overlap 的 queue 不是唯一正解，policy 應先決定；production 並發應記為低可達性理論風險，不是已證實事故。
