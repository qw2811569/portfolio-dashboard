# PD-8 UI #1850 raw-number ratchet revalidation · 獨立 Claude 跨模型複審

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic），由 Pi 以新 session 啟動（session `01a23dab-44dd-7252-af48-adead16f9f32`）。這個 session 沒有參與 UI 施工，不是 #1851 LOCK 那一輪的審查 session，也不是 Codex 操作方。七筆 unsigned subject、baseline candidate 與 inputs 由 Codex（OpenAI，`t15p`）準備，UI 施工方依 Pi 流程同為 Codex。兩家模型不同，符合鐵律 17 的非執行模型複審。#1851 那一輪的簽字也用 `claude-opus-5-5`；本檔不沿用它，七筆都對本輪新 manifest 重新判斷。
- 審查時間：2026-12-04(Fri) 04:49 CST 起；本檔定稿前已完成下列全部量測。主機是 mac-mini；原生 checker、Vitest 與瀏覽器 witness 都在 Lima VM `linux-test` 執行（Ubuntu 24.04 aarch64、Linux 6.8.0-151-generic、Node v24.22.3）。
- 審查對象：UI head `8a7705bea687e5d7d03a2f68b75766e001b85771`，tree `f39a47056112379bb6961fef09a8c2a624524426`。PR base 是 `313c6f61bd6a7f54c948e223c059d6ed66510723`（tree `851dc8ebe32a94f60c9b258461d4e249f913a043`），為 head 的祖先，diff 15 檔。B0 是 `1b214cd52a1bb317367b9d99073960cf8a130420`（tree `fa2d393ce04bfb8c919ffe45ba048168f6a592ea`）。後端只用 `b6bf01a7569770c7160588aef703779bfc73158c` 的離線投影，repo fixture sha256 `12fb4951ff04a5727812b2de81b2e2ddc6c94f859da5f67f0fa839a73cfd4ce7`，與主控 `projection.json`（`e0c41b43…`）JSON 語意相同。
- Codex 草稿：`unsigned-events.json` sha256 `88f386486c03b58f13afa83001fd82cf30096af8f4e1f93b00b0eda2528a950c`；baseline candidate sha256 `443e9238c831905a67d89d67199346d3881960a79c6f84b880a9e2f8cc78ad95`。兩者都與操作方 `SHA256SUMS` 相同，草稿狀態 `DRAFT_NOT_APPROVED_NOT_APPLIED`，`cross_model_review` 七筆都是 `null`。Codex 操作收據的 **OPERATOR: HOLD** 維持原文；本檔是另一張收據。
- 批准 artifact：七筆 event 依草稿逐字、同序複製，只做兩項變更。第一，`reviewRefs` 尾端追加本檔。第二，填入 `cross_model_review`（`reviewerModel` `claude-opus-5-5`、`implementerModel` `Codex`、`verdict` `ACCEPT`、`evidenceRef` 本檔、`subjectManifestHash` 為各筆 manifest 的 hash）。七筆 events 以 `JSON.stringify(v,null,2)+"\n"` 計算的 hash 是 `8c691cc08f068545b3e5b6a47d8b0b2e5d9060c80b2d00d8e39ce3ef2fd1f776`。`7d88b45e` 草稿的鍵順序把 `eventId` 放在最後，我照原樣保留；checker 以排序後的鍵集合驗證，eventId 與 manifest hash 都不受影響。

## 結論

七筆 code-deleted subject 全部 **ACCEPT（刪除裁決）**，只綁本檔末表的 exact hash。

- 七筆在本 head 失效，原因是 UI 修改了它們綁定的產品檔，不是 raw call 復活。六筆 Dashboard 的漂移是 `FinmindFailureRows.jsx`、`HoldingsPanel.jsx`、`DashboardPanel.jsx`、`accuracyGateUi.js`、`finmindHistory.js` 加 resolution-map。`7d88b45e` 的漂移是 `FinmindFailureRows.jsx`、`useAutoEventCalendar.js`、`accuracyGateUi.js`、`finmindHistory.js` 加 resolution-map，另外最低集合必須新增 `src/lib/finmindMaintenanceNotice.js`。
- 七個 B0 運算元與兩個 owner（`buildWeeklyHitRateHelper`、`buildHeaderWorkflowCue`）在 head 的 `src` 都是 0 命中。原生 checker 判定 `unmapped`，strict K 守恆零 finding，oracle 與 #1851 那筆相同。
- 把 B0 原碼接回 head 後，原生 checker 逐筆報 `CLAIMED_UNIT_IS_LIVE`、`CODE_DELETED_NOT_ADMISSIBLE`、`C_RETIREMENT_TRANSFERRED` 與 `NEW_SITE`。刪除事實由 checker 實際觀察到。
- 接上七筆 ACCEPT 與 baseline candidate 後，原生 `--update`、check、`--report` 都 exit 0；`--update` 產出的 baseline 與 candidate 逐 byte 相同。

## Methodology

方法標記：`native-replay`（Linux、CI=1、`--base 313c6f61b`）＋`independent-hash-recompute`＋`native-apply-simulation`＋`negative-control`＋`native-restore-B0-control`＋`consumer-mutation`＋`true-entry-browser-witness`。

1. 隔離樹：VM 內以 `git clone --shared --no-checkout` 自建 detached clone，作者 checkout 與 worktree 都沒有寫入。依賴是 VM 既有 PD-8-ui 的 `node_modules` 硬連結副本（同 `package-lock.json` sha256 `9f55787e09a2eb2780cd0ffb435436c61e9f90c555dc9e3cf4e479da4a781bd0`），`npm ls --all --json` exit 0，sha256 `315069904f5bf6a49981911428c530901e27dda0fee5b0924f94e5de81ee0e14`。工具版本：espree 10.4.0、eslint-scope 8.4.0、eslint-visitor-keys 4.2.1。
2. 原生，未套用：check exit 1、`--report` exit 1。violations 是 `STALE_BASELINE` 1 筆、六筆 Dashboard `STALE_EVIDENCE` warning、`7d88b45e` 的 `SUBJECT_MANIFEST_INCOMPLETE`（缺 `src/lib/finmindMaintenanceNotice.js`）與 `STALE_EVIDENCE` 兩筆 BLOCKED，另有 3 筆既有 AsOf `UNOBSERVABLE_ON_NULL` `REVIEW_ACCEPTED`。627 debt、139 檔、C=351、`delta.newSites` 為空。
3. 獨立重算 `verify-subjects.mjs`：不 import checker 任何模組，manifest bytes 一律取自 head 的 git blob。0 個問題：
   - base 與 head 的帳本 bytes 相同，sha256 `943bd5b7f4e3f4cf8a1aecf77bc3f22edc58f500572215b1ed79331fe61bd6f4`，127 筆 events、6 筆 proposals。七筆的 `priorEvent` 都是該 censusId 目前 active 的 #1851 event，該 event 帶 ACCEPT 簽字。
   - 與前一筆相比，只有 `eventId`、`priorEvent`、`subjectManifest`、`cross_model_review` 四個欄位不同；`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override`、原 `reviewRefs` 都相同。
   - 前一筆 manifest 的檔案全數保留（移除 0 檔）。六筆 Dashboard 新增 12 檔（四份歷史 review、真入口 `main.jsx`／`App.jsx`／`AppPanels.jsx`／`AppShellFrame.jsx`／`overview/index.js`、`useAppPanelsRuntime.js`、`usePortfolioPanelsContextComposer.js`、`dashboardWeeklyHitRate.js`）；`7d88b45e` 新增 15 檔，包含 `src/lib/finmindMaintenanceNotice.js` 與 `src/hooks/useFinMindMaintenanceNotice.js`、Holdings／News 真 route 入口。全部 manifest 檔 hash 都等於 head bytes。
   - 我算出的「前一筆 manifest 對 head 漂移檔」集合，逐筆等於原生 STALE 的 dependencies（resolution-map 除外，那是 hash 而非檔案）。
   - `resolutionHash` 由 `c3831c18…` 變為 `c34b506c3834263c44e90b3e2df1d7d046627a1139e7f56f887943ee301e3bbf`；`oracleHash` 七筆都等於前一筆。eventId 依草稿公式 `SHA256(JSON.stringify(["pd8-ui-raw-revalidation/v1",H,B,censusId,priorEvent,subjectManifestHash],null,2)+LF)` 可重算，不與既有 127 筆撞號。
4. 套用模擬：只在自建 clone。把七筆接到 events 尾端，以 repo prettier 格式化；前 127 筆、`live`、`helperEntries`、`proposals` 逐字相同，`git diff --numstat` 帳本 5,890 行新增、0 行刪除。放入本檔與 candidate 後跑原生 `--update`、check、`--report`，都帶 CI=1 與 base。

## 原生 checker：套用前 vs 套用後

|                             | head 帳本（未套用）     | 接上七筆 ACCEPT 與 candidate 後                          |
| --------------------------- | ----------------------- | -------------------------------------------------------- |
| STALE_BASELINE              | 1                       | 0                                                        |
| STALE_EVIDENCE              | 6 warning＋1 BLOCKED    | 0                                                        |
| SUBJECT_MANIFEST_INCOMPLETE | 1 BLOCKED（`7d88b45e`） | 0                                                        |
| UNOBSERVABLE_ON_NULL        | 3（REVIEW_ACCEPTED）    | 3（REVIEW_ACCEPTED，沿用既有 override，未新增）          |
| debt／C／newSites           | 627／351／0             | 627／351／0                                              |
| baseline                    | `03e15d61…`             | `443e9238…`（等於 candidate）                            |
| stale                       | 7 筆（含 `c43f0930`）   | 只剩 `c43f0930…`（base 既有 live pending，不在本案範圍） |
| exit                        | check 1／report 1       | update 0／check 0／report 0（`REVIEW_ACCEPTED`）         |

Baseline candidate 只改 `fileCoverage`：8 個既有受管檔換 hash，新增 `useFinMindMaintenanceNotice.js`、`finmindMaintenanceNotice.js` 兩個零債檔（coverage 447→449）。`entries`、`total`、`fileCount`、`families`、`perFile` 與 base 完全相同，沒有放寬 allowance，也沒有遺失 debt。

## 刪除裁決與真入口 witness（鐵律 17）

### 字面刪除

B0 的 `Number(details?.scoredEntries)`、`Number(details?.consideredEntries)`、`Number(details.assessmentHits)`、`Number(details.assessmentTotal)`、`Number(details.fallbackCount)`、`Number(details.scoredEntries)`、`Number(context.refreshBacklogCount)` 在 head 的 `src` 都是 0 命中。其餘命中只在 docs／audits；`buildHeaderWorkflowCue` 名稱另出現在 `tests/scripts/check-missing-data-sinks.test.mjs` 的字串 fixture，沒有產品引用。

### `7d88b45e` 的新依賴

真入口的正向 closure：`src/main.jsx` → `App.jsx` → `useAppRuntime.js` → `useAppRuntimeCoreLifecycle.js`（第 500 行呼叫 `useAutoEventCalendar`）→ `useAutoEventCalendar.js`（`fetchCalendarBatch` 把成功的 event-calendar body 交給 `recordEventCalendarMaintenance`）→ `src/lib/finmindMaintenanceNotice.js`。該檔 import 只有這個 hook 與 `useFinMindMaintenanceNotice.js`（News 用）。原生 checker 把它列為最低集合必要檔；草稿已綁定。前一筆的 BASE 已核可 consumer（四支 witness、NAV／HOLDINGS LOCK、原 295 檔）全部仍在 manifest。

### 現行 consumer 與替代路徑

- 六筆 Dashboard：命中率 tile 由 `src/lib/dashboardMetricMeaning.js` 的 `recentHitMeaning` 判讀，四個計數都要 `Number.isInteger(v) && v >= 0`，不是就回「評分與比率無法核對，先別用這格判斷表現。」並把值設為 null。`assessmentHits` 在 head 沒有 consumer。
- `7d88b45e`：`useAppRuntime` 改用 `buildCompletionWorkflowCue(completionData)`。讀取範圍未確認時，狀態句是「補齊狀態尚未確認。」，不會變成零缺件的成功句。

### Witness（Linux）

- 四支 ledger 綁定 Vitest（`dashboardMetricMeaning`、`holdingCompletion`、`useCompletionReadingsLifecycle`、`nav.test.jsx`）130/130 通過。PD-8 的三支（News 維護、dashboard、holdings design-fidelity）112/112 通過，涵蓋 07:00 新 response 撤列、`resumeAt` 整點撤下、2330 維護＋2454 真逾時混合、示範乙壓縮模式，以及 Google News 項目不帶維護字樣。
- `tests/e2e/headerPnlVisible.spec.mjs`（sha256 `81b6117e…`）：我在自己的 clone 重放 QA launcher（sha256 `e322b088…`）的 inside 段，`unshare --net` 下只有 lo，Vite 綁 `127.0.0.1:43495`，chromium headless shell 1217（sha256 `cb6d33de…`）。乾淨 head 18/18；E1（`workflowCue: null`）只跑 #881 375／1280 兩例，兩例都在 `header-notice-toggle` 點擊逾時；E2（B0 `buildHeaderWorkflowCue` 接回原 operating context）只跑 insider financial-only 一例，同處失敗；還原後 18/18。E1／E2 的 source diff 本文與獨立 QA 那輪相同。

### Consumer mutation（各自還原後回綠）

| mutant                                                  | 綁定 witness             | reviewer probe |
| ------------------------------------------------------- | ------------------------ | -------------- |
| `recentHitMeaning` 的 scored 改回 `Number(x) \|\| 0`    | 紅 2／88                 | 紅 5／21       |
| considered／total／fallback 各自改回 `Number(x) \|\| 0` | **不紅**（88/88）        | 各紅 5／21     |
| completion 把 unknown 當作已完成                        | 紅 2／42                 | —              |
| useAppRuntime 的 `workflowCue` 斷線                     | **不紅**（Vitest 42/42） | e2e E1 紅 2    |
| B0 `buildHeaderWorkflowCue` 接回真入口                  | —                        | e2e E2 紅 1    |

reviewer probe 是我自己寫的 scratch 測試（sha256 `5baf51c9…`），expected 依 head 語意手寫，沒有納入 repo，也不冒充 ledger witness。

### 已知缺口（不阻擋本次刪除裁決）

- 綁定 witness 只觀察得到 `scoredEntries` 槽的 NULL_ZERO，其他三槽只有本次 scratch probe。code-deleted 依 decision 不跑 mutant，裁決依據是刪除事實加跨模型複審。日後可在新測試檔補三槽的 null 對照；改既有 witness 檔會讓六筆再次失效。
- `workflowCue` 斷線只有 e2e 抓得到，Vitest 綁定 witness 抓不到。
- 觀察（UI 範圍，不屬 raw-number）：event-calendar 分批請求時，維護狀態取最後一個回應。窗內若有某批完全沒有觸及 FinMind，提示可能提早消失。本次沒有驗這個情境，交 UI 獨審判斷。

## 負件：簽字不是空轉

每項都在套用後只改一處，再跑原生 check：

| 反證                                             | check exit | 原生結果                                                                                               |
| ------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------ |
| 同家族簽字（`reviewerModel` `gpt-5.5-codex`）    | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| 實作方也標 Anthropic（`claude-sonnet-5`）        | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| verdict 改 `REJECT`                              | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| 七筆不簽（`cross_model_review: null`）           | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| 新 events 沿用 #1851 的簽字與 reviewRefs         | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| 只換 baseline、不追加 events                     | 1          | 6 `STALE_EVIDENCE`＋`7d88b45e` 兩筆 BLOCKED                                                            |
| 第一筆 manifest `files[0].hash` 竄改             | 1          | `STALE_EVIDENCE` BLOCKED ×1＋`REVIEW_REQUIRED` ×1                                                      |
| `7d88b45e` 刪掉 helper 並以新 hash 重簽          | 1          | `SUBJECT_MANIFEST_INCOMPLETE` BLOCKED                                                                  |
| 刪除本檔（evidenceRef）                          | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| reviewRefs 移除本檔                              | 1          | `REVIEW_REQUIRED` BLOCKED ×7                                                                           |
| 修改既有第 6 筆 event                            | 2          | `APPEND_ONLY_VIOLATION: events`                                                                        |
| B0 兩個函式原樣接回                              | 1          | 7 `NEW_SITE`、7 `CLAIMED_UNIT_IS_LIVE`、7 `CODE_DELETED_NOT_ADMISSIBLE`、14 `C_RETIREMENT_TRANSFERRED` |
| `finmindMaintenanceNotice.js` 多 1 byte          | 1          | `STALE_BASELINE`＋`7d88b45e` `STALE_EVIDENCE`                                                          |
| 簽後 DASHBOARD LOCK 多 1 byte                    | 0          | 六筆 Dashboard 重回 `STALE_EVIDENCE` warning（closure 紅）                                             |
| 簽後 `dashboardMetricMeaning.test.jsx` 多 1 byte | 0          | 六筆 Dashboard 重回 `STALE_EVIDENCE` warning（closure 紅）                                             |
| 簽後 NEWS LOCK 多 1 byte                         | 0          | 無 finding                                                                                             |

最後一列說明 NEWS LOCK 不在七份 manifest 內。NEWS 6 是整棵樹的契約，由 #1851 收據與 UI 獨審負責；本檔的簽字只覆蓋 DASHBOARD（六筆）與 HOLDINGS／NAV（`7d88b45e`）LOCK 的 bytes。

## 為什麼不能重用 #1851 的七筆簽字

「三份 LOCK 曾簽、有效 diff 又是零增債」不足以重用：

1. 簽字綁的是 manifest hash，不是 LOCK 文字。本 head 改了五個被綁產品檔與 resolution-map，舊 hash 對 head bytes 不成立；原生 checker 對沿用舊簽字的 events 判 `REVIEW_REQUIRED` ×7。
2. `7d88b45e` 的最低集合多了 `finmindMaintenanceNotice.js`。舊 manifest 根本沒有這個檔，任何舊簽字都沒看過它。
3. 零增債只證明 inventory 沒長，不證明退場單位的 witness／consumer 仍成立。這輪我重跑了 consumer、真入口與 B0 接回，才下新判斷。

## 七筆 exact hash 裁決

| censusId                                                         | 檔數    | priorEvent                                                       | eventId                                                          | subjectManifestHash                                              | oracleHash 前 16 碼 | 裁決               |
| ---------------------------------------------------------------- | ------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------- | ------------------ |
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | 171→183 | 07423de77b0e3a1c693e87fc90d13d6cd59134e6a047df8ac3bfe41fc661ad9c | 6969e19607a7dcea5d5cf7b6c9253ecffed82e0b7a88ed1857dd5fc9f3afdfb8 | b9a7544a47280c0a2e3542204a1d1be405c79cff8e5cf006ca62dacb988d5699 | 8b20a64d28f1eece    | ACCEPT（刪除裁決） |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | 171→183 | 559494e2ce61da752f23f9f1bc0b1084674de979d5eadfba2f5196d85d9579ef | 73e6604ad911b21ca877a11747fc420637ba869ca8e8ac61bbb663b04a43ffaa | 025e56f5f281e1ebfb6a68ffaa1970a486aa1ddc197e852ce79912bbe3fa9f06 | 01830e9129fe5983    | ACCEPT（刪除裁決） |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | 171→183 | 11ef3562e76e42e29f4848a625b76165e3c45d70d067d15661172a78e91f260e | 85e1a03f77ad9dd35c0f96f773fd549586f36173894e9250e91ff58c4b0d2c68 | c266fc8d6e8c1a64b7a7d27b90d62c5b25122ae91ac87e293b1f7c1704747b82 | 376855238c2dc1a7    | ACCEPT（刪除裁決） |
| 7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6 | 295→310 | 4852632fbf7840231f271ab3aa79c0097665e4e8c80cdb23683a0adcd611cf6e | e9e33813e75e6fdca2c97c537e72ad77a91c034cb1c87cc1effbe51dc705f0bd | db64b1e2c8c67c6cf86a129294410f24766dac2b27abd9f1303ae0d0f0818b54 | a8595373de1201ec    | ACCEPT（刪除裁決） |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | 171→183 | 1743547549846895e916ccea852276153978d1a63f43a18115d22d63008eca44 | 8e7a0f0dfd9f3d1dd76d905d794602913b022fff77a194870ec5eef7e69c8d35 | 57a0fa86167584cf5059ead442e3bcf3c179bc8067b608645a5abc2b375d968e | 5616c32859c68e9f    | ACCEPT（刪除裁決） |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | 171→183 | 473a5afc3ffb725f3c2cf5c1ff5c4b0c1c424fadfecaba1134d473459de78cf7 | 6b142a27226b3e1b221b48ebffe34ee0aa189cedf048b1d3194913eaf063f6f4 | 7f06e1784b65adc85a032785276b5928dffb2b2d25429c740f3ac714f41b09a1 | a4d7cc020980b437    | ACCEPT（刪除裁決） |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | 171→183 | 92c13cc07372aeb1d08df1ed3cbf47ca48a6dbc406b6552d4eee7aa1fbde4181 | 063dee343045aa2f559b98bad6399024f268eaca6c6596064815616b55910b03 | 38bf97b0bcde33000bbd0548851a83c24eedcf718385b57489608f01be464084 | 1a36af65814eaa69    | ACCEPT（刪除裁決） |

這份簽字只綁上面這些 exact hash。下列任一項有變動，對應那筆就要重新 prepare、重新簽字：manifest 內任一檔的 bytes（含 DASHBOARD／HOLDINGS／NAV LOCK、四份歷史 review、四支 witness、e2e spec）、resolution-map、oracle。新增或刪除 src 檔會改 resolution-map，七筆會一起失效。

## 主責套用後，我要讀回的值

- 套用只能動三個檔：`config/raw-number-ratchet-baseline.json`、`config/raw-number-ratchet-dispositions.json`、本檔。不得動任何 manifest 內檔案，也不得新增或刪除 src 檔。
- baseline sha256 `443e9238c831905a67d89d67199346d3881960a79c6f84b880a9e2f8cc78ad95`。
- 帳本：前 127 筆、`live`、`helperEntries`、`proposals` 與 `313c6f61b` 相同；後 7 筆與批准 artifact 逐字、同序（events hash `8c691cc0…`）；經 repo prettier 後整檔 sha256 `157f0a3faa8e6b3f9811264f048797895dd35b73f0c392427d78171164179052`。
- 最終 head 的原生 check（帶 base）須 exit 0，exact-head CI 須全綠。

## 界線

- 沒讀 `.env*`、token 或金鑰；沒動作者分支、PR、正式機或 3002；沒有 commit、push、merge、部署。原生 run 全在 VM 內自建 clone，負件各用一份新 clone，跑完即刪。
- 原生 checker 驗的是有限 AST 帳本與綁定證據，不證明任意 JavaScript 寫法的 null→0 都已消除（canonical decision FIX2 N1）。機器只驗結構與 hash，不能鑑別人身分。
- 本檔是 Claude 單方的簽字，不代簽 Codex；獨立重算、機器接受、人工核准三件事分開。本檔不構成 #1850 的 PR 審查或合併批准；最終 commit 仍須 exact-head Linux、完整 PR CI、必要 visual、獨立 PR review 與 HA 審 final diff。
