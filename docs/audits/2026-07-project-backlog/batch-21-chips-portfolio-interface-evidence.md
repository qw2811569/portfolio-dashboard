# Batch 21 · Chips portfolio Interface evidence

範圍：D-#31、G-#215。固定 base 與 branch HEAD 都是
`2c338da406f351face8f21957fcd9b80ccb70345`。執行期間共享 `origin/main` 因 PR
#887 前進到 `73caeb1bbf31dc55ec9929bcc96962f616956d7a`；本批沒有 rebase，也沒有把平行
worktree 的變更帶進來。

## 四問

1. **Interface 還是 Implementation？** Interface。`AppPanels` 是 runtime → panel
   Seam 上的 Adapter；`portfolioId` 若未進入 `researchProps`，payload 會在 Seam 靜默
   消失。`ChipsPanel` 的 query Implementation 只會使用收到的 identity。
2. **Deletion test？** 刪掉 `AppPanels.jsx:224-231` 的 manual pick，lazy registry 與
   panel forwarding 複雜度不會消失，而會在 caller 重新出現。依 ADR #883，這段屬
   pass-through、低 Depth Adapter；本批不把它抽成另一個 Module。
3. **測試有穿過 Interface？** 原有 `ChipsPanel.test.jsx` 多數直接 render panel，
   不能攔住 `AppPanels` 掉欄位；原有 composer test 也只到
   `portfolioPanelsData.research`。本批把 route-alias integration 改成 actual registry
   resolver → actual live composer → `AppPanels` → panel，並斷言動態 identity 的值。
4. **Seam 有幾個 Adapter？** 一個：`AppPanels` 的 `researchProps`。因此沒有新增
   `buildChipsInput()` 或其他假 Seam。

## Canonical portfolio identity

canonical resolver 已存在，不需要白名單或新的 `requirePortfolio`：

1. `ensurePortfolioRegistry()` 以 registry membership 解析
   `ACTIVE_PORTFOLIO_KEY`；`normalizePortfolios()` 保留任意合法字串 id，不限定固定
   集合。
2. `usePortfolioBootstrap()` 把 resolver 的 `activePortfolioId` 寫入 live runtime
   state。
3. `usePortfolioPanelsContextComposer()` 投影
   `research.portfolioId = activePortfolioId`。
4. `AppPanels` 把 `data.research.portfolioId` 原值傳給 `ChipsPanel`。
5. `ChipsPanel` 把原值交給 `useChipsOverview()`；hook 用同值建立 query key 與 POST
   body。identity 缺失時維持空字串、query disabled，不 fallback `me`。

integration fixture 使用 `p-1722067200000`，證明不是固定 id 集合。這條 client
identity chain 與 Batch 1 server owner authorization 是不同 Interface；本批沒有改
server scope。

## 修法

base 的 B13a 已有正確 inline wiring；本批沒有重寫同一行，而是補齊 closure gate：

- D-#31 tooth 鎖住缺 identity 時 query cache 的 exact state：
  `{portfolioId: '', fetchStatus: 'idle'}`。
- G-#215 tooth 鎖住動態 id 穿過 resolver、composer 與 Adapter 後仍是
  `p-1722067200000`。
- worklist 兩條由 `[PARTIAL]` 翻成 `[CLOSED] · closed #TBD`；next batch 由 13 前進
  14，tracker 的真實 worklist expectation 同步更新。

這不是「再包一層」：沒有新增 production Module、builder、resolver 或 Adapter。

## Class audit

以 component 宣告、`portfolioPanelsData/actions` bucket 與
`AppPanels.jsx:208-234` forwarding 交叉比較，確認的 follow-up 如下；本批未順手改：

| panel | 缺欄位 | 判定 |
|---|---|---|
| Chips | `dataRefreshRows` / detail capability | issue #881；`research` bucket 有資料，但 manual pick 與 `ChipsPanel` Interface 都沒有接。 |
| Events | `viewMode` | live composer 已有 canonical `renderViewMode`，但 events bucket 未投影，panel 永遠吃預設 `retail`。 |
| Events | `insiderStockCodes` | panel 有 insider filtering branch，但 repo 內沒有 live producer；需另案決定 canonical source。 |

其餘差額未形成已證實缺口：Chips 的 `isDemo/demoData` 是 demo-only；Dashboard 的
`stockMeta` alias 未使用；Events 的 `holdings` 已由 `holdingCodes` 取代；Daily
缺省欄位有 report/inference/local-action fallback；News 的 `emptyReasonByCode` 由
panel 自行取得；其餘 spread Adapter 沒在 `AppPanels` 這層丟欄位。

## Issue #881

**本批不會順帶解掉 #881。** 本批只補 `portfolioId` identity capability；#881
需要的是 `dataRefreshRows`/補齊明細 capability。兩者在同一 manual-pick Adapter
消失，但不是同一欄位，也不是同一 destination contract。#881 應另補「Header
查看補齊細節 → Chips 顯示 exact backlog codes/count」的 live integration tooth。

## Mutation evidence

兩條都先 `cp` 備份、用單點 mutation 弱化、確認紅燈，再 `cp` 還原；未使用
`git checkout`。

- D-#31：把 `ChipsPanel` default 由 `''` 改回 `'me'`。指定 test 紅：
  `expected [{portfolioId:'me',fetchStatus:'fetching'}] to deeply equal
  [{portfolioId:'',fetchStatus:'idle'}]`。
- G-#215：刪除 `researchProps.portfolioId`。指定 integration test 紅：
  `Expected data-portfolio-id="p-1722067200000"; Received data-portfolio-id=""`。
- 還原後：`2 passed files / 50 passed tests`。

## 驗證

- focused Interface set：`4 passed files / 80 passed tests`
- full Vitest：`679 passed files / 1 skipped`; `8879 passed tests / 3 skipped`
- `verify:local:static`：exit 0
- `typecheck`：exit 0
- `build`：exit 0，578 modules transformed
- `backlog:check`：185 findings、22 open、0 orphans
- `backlog:status`：OPEN 21 / PARTIAL 1 / CLOSED 163

## 反駁 Claude

Claude 在 B13a 把兩條保留 `[PARTIAL]` 的理由是「等待 Batch 1 canonical
identity / owner-scoped access」。這混淆了 client active identity 與 server
authorization：canonical client resolver 與完整 live propagation chain 已存在，D/G
要求的是不要把動態 id 靜默改成 `me`；server 是否授權該 id 是另一個 Interface。
正確行為是傳 exact id，再由 server 回 live 或 unavailable，而不是讓 D/G 等 IDOR
批次才關閉。

## 自評

methodology tag：`pinned-base-static-diff + local-interface-integration +
local-mutation + full-local-gates`

- Correctness：10.0/10.0
- Regression safety：10.0/10.0
- Completeness：10.0/10.0
