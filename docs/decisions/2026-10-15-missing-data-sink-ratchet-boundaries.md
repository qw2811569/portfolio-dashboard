# 缺資料文案 sink gate：分段 ratchet 的邊界

**日期**：2026-10-15(Thu)
**狀態**：已決議（設計輪 Codex R1＋Claude R2 雙簽，選 C 分段 ratchet）。本文件只定邊界，**不代表 #1124 已修**。
**追蹤**：#1124（缺資料不承諾文案的 semantic class）；相關 #1116（known-family guard）、#1127（CHIPS LOCK 釘住的債）。
**上位權威**：[2026-08-29-redesign-owner-decisions](./2026-08-29-redesign-owner-decisions.md) 卡片小字一節（第 71、74-75 行）——文案集中成 registry 屬工程範圍；缺資料分支的文案受盤後新鮮度 R4 約束，**不得暗示資料等一下會來**。
**相關契約**：[2026-06-14-post-close-data-freshness-contract](./2026-06-14-post-close-data-freshness-contract.md) R4；[2026-07-25-semantic-class-closure-gate](./2026-07-25-semantic-class-closure-gate.md)（鐵律 11）。

---

## 1. 背景：為什麼列舉關不住這個 class

現行 `scripts/check-no-promise-copy.mjs` 是 #1116 的 known-family regression guard：

- 檔頭（第 3-8 行）自己限定範圍：掃 src producer 與兩個 registry 的輸出，**不證明任意中文語意或一般值流（#1124）**。
- 判定（第 21-35 行 `PROMISE_FAMILY`）靠句型 regex。現行 guard 已涵蓋部分可靜態還原的 literal、template、拼接與 join（`scripts/check-no-promise-copy.mjs:66-88`）；仍依賴 known-family regex，未保證任意同義文案、跨 binding／跨檔的一般值流（例：`const first=…; const last=…; copy=first+last` 為 0 occurrence）。
- 例外 `config/no-promise-copy-exceptions.json` 綁 `file + sink + text + count`，沒有 producer 與 AST 錨點，也不跟可信 base 比對。

反例就在 producer 裡：`src/hooks/useAppRuntime.js` 的 `buildHeaderWorkflowCue` 回傳
`reason: '目標價與財報資料還在更新中，補齊後首頁結論會跟著刷新。'`（本 decision base 第 125 行）——這是 producer 內直接寫死、承諾「之後會刷新」的 raw 文案。
它能不能被抓到取決於 regex 有沒有剛好涵蓋這個句型，而不是取決於它流向哪個畫面欄位。

結論：**「含某幾個字才受管」是錯的邊界**。要換成結構邊界——值流到哪個 sink 就受哪個 sink 的契約管，跟它長什麼樣子無關。

## 2. 決議：C 分段 ratchet

#1124 分段做：

- **PR-1 只做結構**：AST 盤點 sink → manifest、typed token API、既有 raw literal 以 receipt 凍結（只減不增）。**不改任何可見文案。**
- **逐頁遷移**：每一頁先有 LOCK（no-promise 條款進該頁 DESIGN-LOCK），再遷該頁文案；LOCK 沒到之前該頁 raw literal 以 receipt 帶債。

不選「直接擴 regex」（A 類列舉，永遠追不完）；不選「一次全遷」（會在 LOCK 未修訂前改可見文案，撞 design-fidelity gate 與 CHIPS 等已鎖字句）。

### 2.1 四條約束（Codex R1 原文照錄，不得放寬）

> 1. sink 是可核對的元件 prop／return field／registry API 契約，AST 盤點是 discovery，不能由「含某幾個字」才決定某個值要不要受管。直接 literal、template、concat、helper 回傳與跨檔輸入都要追到這個邊界；無法解析的來源列為未處理而拒絕通過，不預設安全。JS 中僅加 JSDoc 型別，不足以阻止任意字串偽裝 token。
> 2. legacy receipt 綁 `file + producer + sink + AST occurrence/anchor + exact text + count`，與可信 base 比對。CI／precheck **不得讀當次新產 manifest 自己當期望值**；新增句子、替換句型、搬到另一個 sink、同量搬家，都不能靠重生 baseline 消失。移除要退 receipt；必要的純重構搬移要有明文映射與另一方 review，不能自動重新釘定。
> 3. 凍結的例外集初始化需一次獨立核對，之後只縮；工具可提議 diff，不可自動批准 diff。補 mutation：新句、同量換句、receipt 與 code 同增、sink 搬家、模板／拼接繞過，各須失敗。原四組反例在 legacy 模式可以「帶債通過」，但同一 validator 的無豁免 calibration 必紅，不能混稱已遷完。
> 4. `schedule` 不是自由文字。`scheduled` 要對得上受管 job/unit，`action-triggered` 要對得上 action identity；兩類分開，不能把 workflow action 誤填成 timer。畫面只陳述下次檢查／嘗試，不能保證資料會齊。resolver-fixture 要走真實 resolver context，而非再製 Cartesian product。

### 2.2 約束的操作讀法（整理，不放寬上面原文）

| #   | 驗收時要問的事                                                                                                                                                                                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | manifest 的每一列是「sink（prop／return field／registry API）」而不是「命中的字串」；有沒有任何一個值流向 sink 卻因為解析不了而被當成安全？解析不了＝列為未處理＝gate 紅。token 是否為執行期可驗的型別（例如 registry 產出的物件／branded 值），而不是 JSDoc 註記。                                                                    |
| 2   | receipt 帶齊約束 2 列的身分資訊（file、producer、sink、AST occurrence／anchor、exact text、count）；期望值來自可信 base（例如 merge-base 上已追蹤的 receipt），不是本次 run 剛產的 manifest。「重生 baseline」沒有任何路徑能讓新句、換句、換 sink、同量搬家消失。                                                                      |
| 3   | 例外集初始化由另一方獨立核對一次；之後 diff 只能是刪除列，新增列一律紅（純重構搬移除外，且須明文映射＋另一方 review）。五類 mutation 各一支、各自紅。legacy 模式綠 ≠ 已遷完：同一 validator 在無豁免 calibration 模式下必紅，報告兩種模式分開寫。                                                                                      |
| 4   | `schedule` 是 enum＋身分欄位：`scheduled` 指向受管 job/unit（systemd 類可用 `deploy/install-cron-systemd.sh` 作候選對照來源；是否足以界定所有相關 schedule 由 PR-1 設計核定），`action-triggered` 指向 action identity；兩類不得互填。文案只說「下次檢查／嘗試」，不說資料會齊。測試 fixture 走真實 resolver context，不自己枚舉組合。 |

### 2.3 撞檔順序（照錄）

> PR-1 結構先獨立交付，可與 LOCK 工作平行，但不接線改 visible output；#1416 契約 10 合併後才遷頁首，#1409 的 DAILY/HOLDINGS LOCK 合併後才補各頁 no-promise 條款。PR-1 不碰 Header/useAppRuntime/Daily 可見文案；若真的要改，就不再叫純結構 PR，須移到 LOCK 後。

註：截至本 decision 的 base（`6a89a9d`），#1409 已合併進 main（commit `64096b6`）；DAILY／HOLDINGS 的 no-promise 條款可以開始排，但仍須以各自的 LOCK 修訂 PR 落地，不由 PR-1 夾帶。

## 3. 分工

- **Codex**：實作 PR-1（AST sink 盤點、manifest、typed token API、receipt 凍結與 base 比對、五類 mutation 測試、calibration 模式）。
- **Claude**：PR-1 的敵對 mutation 複核——依鐵律 11「實作者不得自證」，由 Claude 獨立重跑並自寫繞過（含約束 3 的五類），確認還原 pre-fix 會紅；例外集初始化的獨立核對也由非實作方做。
- **逐頁遷移**：LOCK 先行。每頁先修訂該頁 DESIGN-LOCK 加 no-promise 條款，合併後才動該頁可見文案；頁首依 #1416 契約 10、DAILY／HOLDINGS 依 #1409 修訂後的 LOCK。

## 4. 不宣稱什麼

- 本 decision **不代表 #1124 已修**，也不代表任何一頁已遷完。
- PR-1 未交付前，現行 `check:no-promise-copy` 已涵蓋部分可靜態還原的 literal、template、拼接與 join；仍依賴 known-family regex，未保證任意同義文案、跨 binding／跨檔的一般值流。綠燈不能讀成「沒有承諾文案」。
- PR-1 交付後，legacy 模式綠只代表「沒有新增債」；剩餘債依 receipt 的身分與 count 對帳，無豁免 calibration 只驗指定反例的拒絕能力——兩者分開，calibration 紅數不等於剩餘債量。
- `useAppRuntime.js` 那句頁首 reason 在 PR-1 後仍是帶債的 raw literal，直到頁首 LOCK 合併並遷完。
