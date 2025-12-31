# PD-8 LOCK #1851 raw-number ratchet revalidation · 獨立 Claude 跨模型複審

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic），由 Pi 以獨立 session 啟動。這個 session 沒有參與產品施工，也不是 Codex 操作方。七筆 unsigned subject 與 target manifest 的操作者是 Codex（OpenAI，`t158`）。兩家模型不同，符合鐵律 17 的非執行模型複審。
- 審查時間：2026-12-04(Fri) 00:27–00:58 CST。主機是 mac-mini；原生 checker 在 Lima VM `linux-test` 執行（Ubuntu 24.04 aarch64、Linux 6.8.0-151-generic、Node v24.22.3）。
- 審查對象：LOCK head `ab056671209f732188aea14b3343ed3aeee116fa`，tree `236a154b46f490591cb692c1dae129cc5454aa09`，唯一 parent 是 `8fd2ef5e1bfb6220bebbe6373db9fb7fd33f94a4`。PR base 是 `3a0b22b5a539ed95eab69f986c00080dffa0d82a`（tree `701cc80461ff0559a821750a0f2d2a44a9440418`）。#1850 UI `50d71acbe` 不在本次簽核範圍。
- Codex 草稿：`lock-clarified-target-unsigned-subjects.json`，sha256 `afc0a00dc85e5f53d0060db7831ef0fc686bf8eacc2a761bf01821ec9267f350`，與 Codex `SHA256SUMS` 相同。草稿狀態是 `DRAFT_NOT_APPROVED_NOT_APPLIED`，`cross_model_review` 七筆都是 `null`。
- 批准 artifact：七筆 event 依草稿逐字複製，只做兩項變更。第一，`reviewRefs` 尾端追加本檔。第二，填入 `cross_model_review`（`reviewerModel` `claude-opus-5-5`、`implementerModel` `Codex`、`verdict` `ACCEPT`、`evidenceRef` 本檔）。七筆 events 以 `JSON.stringify(v,null,2)+"\n"` 計算的 hash 是 `fb3cc315dc4b36fa5609362378a35a369fcd4847d830e75486312e5f686bb66e`。

## 結論

七筆 code-deleted subject 全部 **ACCEPT（刪除裁決）**。

- 原因：這七筆在 base 就是歷史 `STALE_EVIDENCE` warning，來源是 2026-11-08 `68e1af0e3` 之後的一般產品漂移、checker 本身的 PD-12 修改及 resolution-map 變動。#1851 只在其上多出 LOCK 文件 bytes：六筆 Dashboard 多了 `DASHBOARD-PAGE-DESIGN-LOCK.md`，`7d88b45e` 多了 `HOLDINGS-PAGE-DESIGN-LOCK.md`。
- 被刪的 raw call 與 origin owner 在 HEAD 的產品 source 都已不存在。原生 checker 判定 `unmapped`、strict K 守恆零 finding，oracle 與上次簽核相同。
- 把 B0 原碼放回 HEAD 後，checker 對這七個 censusId 逐筆報 `CLAIMED_UNIT_IS_LIVE`、`CODE_DELETED_NOT_ADMISSIBLE` 與 `C_RETIREMENT_TRANSFERRED`。可見這次刪除由 checker 實際觀察到，不是只看檔案還在不在。
- 接上七筆 ACCEPT 後，原生 `--update`、check、`--report` 都 exit 0。baseline 不變，stale 只剩不在本案範圍的 live pending `c43f0930…`。

## Methodology

方法標記：`native-replay`（Linux、CI=1、`--base 3a0b22b5a`）＋`independent-hash-recompute`＋`native-apply-simulation`＋`negative-control`＋`native-restore-B0-control`＋`consumer-mutation`＋`true-entry-browser-witness`。

1. 隔離樹：VM 內以 `git clone --shared --no-checkout` 自建兩個 detached clone（HEAD、BASE），作者 checkout 與 worktree 都沒有寫入。依賴是 VM 的 `npm ci --ignore-scripts`，`npm ls --all --json` exit 0，sha256 `315069904f5bf6a49981911428c530901e27dda0fee5b0924f94e5de81ee0e14`；`package-lock.json` sha256 `9f55787e09a2eb2780cd0ffb435436c61e9f90c555dc9e3cf4e479da4a781bd0`，等於原生 report 的 `lockHash`。工具版本：espree 10.4.0、eslint-scope 8.4.0、eslint-visitor-keys 4.2.1。
2. 原生 `--report`，套用前：
   - HEAD exit 0，status `REVIEW_ACCEPTED`。violations 是 7 筆 `STALE_EVIDENCE` warning 與 3 筆 AsOf `UNOBSERVABLE_ON_NULL` `REVIEW_ACCEPTED`。stdout sha256 `603ec6a028c0393186aa5c19fdc4a7673453890fd53ac935a514747996ef13ea`。
   - BASE exit 0，violation 組成相同。
   - 兩者逐筆比較：inventory 相同，KLedger 相同，`delta.newSites` 為空。HEAD 每筆只比 BASE 多一個 LOCK 文件依賴，此外沒有其他差異。
3. 獨立重算 `verify-subjects.mjs`：不 import checker 的任何模組，manifest bytes 一律取自 HEAD 的 git blob。0 個問題。核對項目如下：
   - target tree 等於 HEAD tree；七筆的 `priorEvent` 都是該 censusId 目前 active 的 event（#1631 簽過的那筆）。
   - 與前一筆相比，只有 `eventId`、`priorEvent`、`subjectManifest`、`cross_model_review` 四個欄位不同。
   - manifest 檔案集合與順序和前一筆相同，1,321 個檔案 hash 全部等於 HEAD bytes。
   - `resolutionHash` 等於原生的 `c3831c18d9523be4c4680b0961f4bb8dc18daa6edb4fb3e626d2d517f34ba41e`；`oracleHash` 等於前一筆，也等於原生 KLedger。
   - 我自己找出的漂移檔案集合，等於原生 STALE 的 dependencies。
   - Codex 的 eventId 公式可重算，而且不和既有 120 筆撞號。套用前帳本 sha256 是 `40413b0808c57f44a1b36c85d1b1a071f08606026c258ac208e4e0b2b0115b9b`，等於草稿的 `ledgerBeforeHash`。
4. 套用模擬：只在自建 clone 進行。先把七筆接到 events 尾端，再以 repo 內 prettier 格式化。`git diff --numstat` 是 5,535 行新增、0 行刪除；前 120 筆、`live`、`helperEntries`、`proposals` 都逐字相同。接著跑原生 `--update`、check、`--report`，都帶 CI=1 與 base。

## 原生 checker：套用前 vs 套用後

|                       | HEAD 帳本（未套用）    | 接上七筆 ACCEPT 後                                                |
| --------------------- | ---------------------- | ----------------------------------------------------------------- |
| STALE_EVIDENCE        | 7（warning）           | 0                                                                 |
| UNOBSERVABLE_ON_NULL  | 3（REVIEW_ACCEPTED）   | 3（REVIEW_ACCEPTED，沿用既有 override，未新增）                   |
| conservation findings | 0                      | 0                                                                 |
| baseline              | `03e15d61…`（同 base） | `03e15d61…`（update 未改 baseline）                               |
| stale                 | 8 筆（含 `c43f0930`）  | 只剩 `c43f0930…`                                                  |
| exitCode              | report 0               | update 0／check 0／report 0（`REVIEW_ACCEPTED`；627 debt；C=351） |

`c43f0930…` 是 `src/hooks/useTrackedStocksSync.js` 的 live pending 單位，BASE 本來就有，不在本案範圍。

## 刪除裁決與真入口 witness（鐵律 17）

### 字面刪除

B0 `1b214cd52` 的七個運算元與兩個 owner，在 HEAD 的 `src` 都是 0 命中：

- `buildWeeklyHitRateHelper` 內的 `Number(details?.scoredEntries) || 0`、`Number(details?.consideredEntries) || 0`、`Number(details.assessmentHits)`、`Number(details.assessmentTotal)`、`Number(details.fallbackCount) || 0`、`Number(details.scoredEntries) || fallbackCount`。
- `buildHeaderWorkflowCue` 內的 `Number(context.refreshBacklogCount) || 0`。

其餘命中都在 docs、census，或 `scripts/lib/missing-data-sink-contracts.mjs` 與它測試中的字串 fixture，沒有產品引用。

### B0 原碼放回（原生負件）

在 clone 把 B0 的兩個函式原樣接回原 owner 檔，原生 report 都 exit 1：

- Dashboard：6 筆 `NEW_SITE`。六個 censusId 各自有 `CLAIMED_UNIT_IS_LIVE`、`CODE_DELETED_NOT_ADMISSIBLE`、PR_BASE／B0_CUMULATIVE `C_RETIREMENT_TRANSFERRED`。
- useAppRuntime：1 筆 `NEW_SITE`，`7d88b45e` 有同一組 finding。

### 現行 consumer 與替代路徑

- 六筆 Dashboard 的現行 consumer：命中率由 `src/lib/dashboardMetricMeaning.js` 的 `recentHitMeaning` 判讀。它用 `count = Number.isInteger(v) && v >= 0` 判斷，不用 Number() 轉型。真入口是 `DashboardPanel` → `DashboardHeroMetrics`。`assessmentHits` 在 HEAD 沒有 consumer。
- `7d88b45e` 的替代路徑：`useAppRuntime` 改用 `buildCompletionWorkflowCue(completionData)`。缺歷史時歸入 unknown，狀態句是「補齊狀態尚未確認。」，不會成為零缺件的成功句。

### Ledger 綁定的 witness

- Linux 上跑四支 Vitest（`dashboardMetricMeaning`、`holdingCompletion`、`useCompletionReadingsLifecycle`、`nav.test.jsx`），130/130 通過。
- `tests/e2e/headerPnlVisible.spec.mjs` 在宿主跑：來源是 HEAD 的 `git archive` 乾淨副本，搭隔離 loopback Vite `127.0.0.1:43311`，用已安裝的 Playwright chromium-1217，暫存與輸出都放在外接 SSD。保留原 spec、assertions 與 `screenshotChokepoint`，沒有連 3002。結果 18/18 通過（含 #881 真 runtime 375／1280）。跑完後副本 3,507 個 blob 都與 tree 相同。

### Consumer mutation（各自還原後回綠）

| mutant                                           | 結果                                                 |
| ------------------------------------------------ | ---------------------------------------------------- |
| `recentHitMeaning` 恢復 B0 `Number(scored)\|\|0` | 綁定 witness 紅 2、reviewer probe 紅 5               |
| considered／total／fallback 各自恢復 B0 轉型     | 綁定 witness **不紅**；reviewer probe 依序紅 5、4、5 |
| completion 把 unknown 當零                       | `holdingCompletion` 紅 2＋probe 紅 1                 |
| completion cue 斷線                              | `nav`／`holdingCompletion` 紅 4＋probe 紅 2          |
| 宿主 E1：useAppRuntime workflowCue 斷線          | e2e 紅 5（#881 CTA 等）                              |
| 宿主 E2：B0 `buildHeaderWorkflowCue` 接回真入口  | e2e 紅 1（insider／financial-only）                  |

reviewer probe 是我自己寫的 scratch 測試，expected 依 LOCK 與 B0 語意手寫，沒有納入 repo，也不冒充 ledger witness。

### 已知缺口（不阻擋本次刪除裁決）

- 綁定 witness `dashboardMetricMeaning` 只觀察得到 `scoredEntries` 槽的 NULL_ZERO，其他三個槽要靠本次 reviewer probe。code-deleted 依 decision 不跑 mutant，裁決依據是刪除事實加跨模型複審。
- 建議日後在新測試檔補 considered／total／fallback 的 null 對照。改動既有 witness 檔會讓六筆 subject 再次失效，須重簽。

## 負件：簽字不是空轉

每項都在套用七筆後只改一處，再跑原生 check：

| 反證                                          | check exit | 原生結果                                                   |
| --------------------------------------------- | ---------- | ---------------------------------------------------------- |
| 同家族簽字（`reviewerModel` `gpt-5.5-codex`） | 1          | `REVIEW_REQUIRED` BLOCKED ×7                               |
| 第一筆 manifest `files[0].hash` 竄改          | 1          | `STALE_EVIDENCE` BLOCKED ×1＋`REVIEW_REQUIRED` ×1          |
| 刪除 evidenceRef 檔                           | 1          | `REVIEW_REQUIRED` BLOCKED ×7                               |
| verdict 改 `REJECT`                           | 1          | `REVIEW_REQUIRED` BLOCKED ×7                               |
| 修改既有第 6 筆 event                         | 2          | `APPEND_ONLY_VIOLATION: events`                            |
| 簽後 DASHBOARD LOCK 多 1 byte                 | 0          | 六筆 Dashboard 重回 `STALE_EVIDENCE` warning（closure 紅） |

最後一列顯示：簽字綁住 LOCK 文件 bytes，文件一改，這六筆簽字就失效。

## 七筆 exact hash 裁決

| censusId                                                         | 檔數 | priorEvent                                                       | eventId                                                          | subjectManifestHash                                              | oracleHash 前 16 碼 | 裁決               |
| ---------------------------------------------------------------- | ---- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------- | ------------------ |
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | 171  | 0363f48c46da545182e023a66954846e25d946dc1d1ca16276a1f9bee18f189c | 07423de77b0e3a1c693e87fc90d13d6cd59134e6a047df8ac3bfe41fc661ad9c | 2d8be6f09182a1854dc95494154ff855cf78648f7474440ae6b8f0474f7e5720 | 8b20a64d28f1eece    | ACCEPT（刪除裁決） |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | 171  | dca50bd3024d43d110d870b3ca075677420c05cbf94cb69db78224d6d8f92c63 | 559494e2ce61da752f23f9f1bc0b1084674de979d5eadfba2f5196d85d9579ef | a8eb9207a687fd5034b12213af0f0b5b9896082a34ab37f975f85a7f6b39196a | 01830e9129fe5983    | ACCEPT（刪除裁決） |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | 171  | 0b9dfc402e342bb8335a53f10585c3b36b4ea85f0d978bc6ec203cefd72dc3d7 | 11ef3562e76e42e29f4848a625b76165e3c45d70d067d15661172a78e91f260e | 11a58d0b99ee6d174ae6044265a23c568540a63d0a14b4cb737a95b1dd4c518b | 376855238c2dc1a7    | ACCEPT（刪除裁決） |
| 7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6 | 295  | 816f9221a466259dcba80ff52280ad92653753b07bfeee05e525bfcdfd05a6e4 | 4852632fbf7840231f271ab3aa79c0097665e4e8c80cdb23683a0adcd611cf6e | ca9378c35ad90a8fa5b70f6c26450a2516a1ba0ec1e0621aeb1f229dc67a0309 | a8595373de1201ec    | ACCEPT（刪除裁決） |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | 171  | a119846b6b86b4b0d5100d3e1da34e1a127b6caaa3c0286e50cb1b2359723056 | 1743547549846895e916ccea852276153978d1a63f43a18115d22d63008eca44 | 1ba9372f4097189c702b8d7475b32730ade72e444dd26db494461c41add4b055 | 5616c32859c68e9f    | ACCEPT（刪除裁決） |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | 171  | 90f89493a85c8578f4cfb6d02e8dd9a585cf377c54301b6c589a39512053a7f1 | 473a5afc3ffb725f3c2cf5c1ff5c4b0c1c424fadfecaba1134d473459de78cf7 | cd37377feec5fdc71477af311bea3ee93a535702497d74708b5e4a959ac9c35f | a4d7cc020980b437    | ACCEPT（刪除裁決） |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | 171  | 713b84bd6c9c783d4402a674ec151fc61c2fc073a5c5237e28000263e81c7062 | 92c13cc07372aeb1d08df1ed3cbf47ca48a6dbc406b6552d4eee7aa1fbde4181 | 9350aa30bd105b0fbe59989f786c62f1df439a3b44204a1c28894187e7d65a6d | 1a36af65814eaa69    | ACCEPT（刪除裁決） |

這份簽字只綁上面這些 exact hash。下列任一項有變動，對應那筆就要重新 prepare、重新簽字：manifest 內任一檔的 bytes（含三份 LOCK 文件；例如把「候選修訂，待獨立簽」改成已簽字樣）、resolution-map、oracle。新增或刪除 src 檔會改 resolution-map，七筆會一起失效。

## 三份 LOCK 文字

- HOLDINGS 12.3：**APPROVE**。
  - 維護依 activePortfolioId × code × dataset 判定；逐檔模式用帶 `data-code` 的中性列；壓縮模式省略股名、股號與逐檔數值。這與契約 13 的示範乙遮罩一致，維護不觸發 `AccuracyGateBlock`。
  - 壓縮模式下同一 dataset 若有不同歷史狀態或來源日，仍受 12.1「逐範圍、不以第一筆代言」約束。UI PR 不得把不同狀態併成一句。
- DASHBOARD 10：**APPROVE**。
  - 首頁沿用 12.3 的逐檔限制。維護原因不觸發 FinMind 失敗 gate；獨立成立的完整度／新鮮度 gate 照原文案（`stale-data` 是「資料不足以支持完整分析」），不在維護列禁用字之列，兩者不矛盾。
  - 真入口 witness 仍須依本段既有要求，走 client → hook → composer → useUpstreamHealth。
- NEWS 6：**APPROVE**。
  - FinMind 內容來自 `/api/event-calendar` 的 `queryFinMindDataset('news', …)`（`TaiwanStockNews`）。`/api/news-feed` 讀 `api/cron/collect-news.js` 的 Google News RSS 產物。
  - 到達 `resumeAt` 即撤下，所以 `07:00:00.000` 仍顯示屬於 UI 缺陷，不是 LOCK 缺陷。本次批准不代表該 UI 已修。
- 既有條文觀察（非本 PR 引入、不阻擋）：12.2／DASHBOARD Selector 對「失敗列」仍寫 code／dataset 必須明確，同時要求示範乙 persona。日後 UI 實作若遇遮罩衝突，應另立 LOCK 修訂，不得在 code PR 自行解讀。

## 主責套用後，我要讀回的值

- `config/raw-number-ratchet-dispositions.json`：前 120 筆與 `ab056671` 相同；後 7 筆與批准 artifact 逐字、同序（events hash `fb3cc315…`）；經 repo prettier 後整檔 sha256 `943bd5b7f4e3f4cf8a1aecf77bc3f22edc58f500572215b1ed79331fe61bd6f4`。
- `config/raw-number-ratchet-baseline.json` 不變，sha256 `03e15d61cb4051248ee47653b88169154ffc23e53ccb6c4927f9ee9990963a75`。原生 `update` 也沒有改它。
- 套用 commit 只能有這兩個檔（帳本與本檔）；不得動任何 manifest 內檔案，也不得新增或刪除 src 檔。最終 head 的原生 check（帶 base）須 exit 0，exact-head CI 須全綠。

## 界線

- 沒讀 `.env*`、token 或金鑰；沒動作者分支、PR、正式機或 3002；沒有 commit、push、merge、部署。原生 run 全在 VM 內自建 clone，跑完都以 `git checkout`／`git clean` 還原。
- 原生 checker 驗的是有限 AST 帳本與綁定證據，不證明任意 JavaScript 寫法的 null→0 都已消除（canonical decision FIX2 N1）。機器只驗結構與 hash，不能鑑別人身分。
- 本檔是 Claude 單方的簽字，不代簽 Codex；分清三件事：獨立重算、機器接受、人工核准。不構成合併批准；合併仍依鐵律 4 與 exact-head CI。
