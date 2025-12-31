# 缺資料 sink 債報表（#1124 PR-1a）

**NOT GATING。** library、typed token API 與診斷 CLI 可供複核；pre-commit 與 `verify:local:static` 沒有接這個 CLI，RUNNER_MANIFEST 標 `kind:'debt'`。不改既有可見文案，不代表 #1124 closure、頁面已遷移或 strict 已可用。

設計權威：PR #1449 commit `5ad81994f` 的 [sink gate decision](https://github.com/qw2811569/portfolio-dashboard/blob/5ad81994f3ed5c4a21bf06864769e675b0941843/docs/decisions/2026-10-15-missing-data-sink-ratchet-boundaries.md)。本輪拆分依本人 FIX1／FIX3 裁示；F-4 身分／映射與 catalog 收窄只提設計，尚待 Claude 明文簽字，沒有實作。

## INVARIANT

流入宣告的 prop／return field／registry API，必須能還原為 canonical token 輸出或可逐筆比對的 raw。未知來源列 `UNRESOLVED`，不能用重產 receipt 消除。`src/lib/missingDataCopy.js` 的私有 WeakSet 檢驗 token/schedule；JSDoc、同形物件與複製不能取得品牌。

scheduled 綁受管 job/unit，action-triggered 綁 callback identity。輸出只陳述再次檢查，不保證資料到齊。source identity 檢查不證明正式 timer 啟用；daily adapter 走真實 stale-data resolver context，登入、合規與品質 gate 不當成缺資料。

## DISCOVERY

catalog 在 `scripts/lib/missing-data-sink-contracts.mjs`。TypeScript lexical/import symbol resolver 支援 literal、template、concat、conditional、inline join、不可變 scalar binding、受限 helper（只限制 statement 形狀，不證明 const initializer 無副作用）、跨檔 import 與 canonical token API；解析不到、偵測到可變／不支援 statement 的來源，以及超過 128 候選展開拒絕；不宣稱完整副作用證明。helper 參數的寫入先於 context 取值檢查；assignment（含複合賦值）、++/--、for-of／for-in 的既有 binding 寫入都收集。具名 import alias 寫入解到宣告 symbol；已解析的 catalog registry／producer 物件經 alias、傳參或 Object.assign 等逃逸也報 UNRESOLVED。namespace 只豁免直接 `R.名稱` 成員讀取；字串／動態 element access、整個 namespace 的 alias／傳參等用法把模組 catalog 物件記為逃逸，字串 key 同時嘗試解 symbol 收實際寫入。`export * as` 與 renamed re-export 沿 TypeScript module export symbol 追原 catalog。靜態可解析目標的 `import()` 一律保守記逃逸（含 await／then，以及可能唯讀的用法），不推導其完整值流；registry 的逃逸理由與確定 property writes 分列，不把可能唯讀的逃逸當成已確認寫入。這是保守靜態模型，不證明任意 JavaScript 副作用安全。

列管 component reference 只允許 declaration、import/export、直接 JSX tag、已知 React factory 第一參數，以及不可變的直接 identifier alias。其他物件、HOC、條件式、陣列、return 或未知呼叫逃逸一律 UNRESOLVED；namespace 解構／逃逸亦拒絕。因此不靠列舉幾種新 alias 洗綠。無法解析的 JSX component identity 同樣拒絕。

JSX、createElement（named/default/namespace React import）與 jsx/jsxs/jsxDEV factory 依同一邊界處理。legacy producer 所在**整個檔案**納入保守掃描，包含抽出的子元件；custom output 不直接放行。props 採明確非文字 denylist，名單外含 lead/kicker/hint 等都受管；spread、computed／非 literal props 不當成安全。此 denylist 只表達已知 prop 角色，任意 custom component 若把 className 等另作文字仍需要 consumer 契約，不能宣稱全 app 值流 closure。

React cloneElement（named/default/namespace import）只要帶非 literal null props **或參數超過兩個**，且無法靜態證明第一參數是小寫 intrinsic element，就報 UNRESOLVED，含原 expression；null props 且沒有 replacement children／省略 props 不由此規則加報，`undefined` props 則報。這個豁免不移除元素原有診斷；不還原 clone 後完整值流。直接宣告的列管 function／arrow 元件（不含 memo／forwardRef）的解構參數受管欄位預設值列為 default:<field>；whole-props 預設值無法證明時報 UNRESOLVED。value 不再排除，input button／submit／reset 的可見文字會列報，也可能增加其他 value 雜訊。

此範圍刻意保守，會包含一般 UI，**不是已審過的缺資料 class 全集**。catalog 收窄須以實際 branch/context/consumer 定義並雙簽，不按字長或關鍵字刪列。未知量與原 246 基準可能增加，不是新批准的債。

## 已知漏抓與限制（FIX3 最後一輪；留待 PR-1b）

以下清單同步出現在手動報表 JSON `knownLimitations` 與純文字輸出，不是所有未支援 JavaScript 的完備清單。每項有合成來源 `it.fails`，代表尚未實作；不能把預期失敗綠燈當成已修。依本人鐵律 16 裁定，本輪只加上述兩條 fail-closed，之後發現的新形狀進 PR-1b，不再擋 PR-1a。

| ID                       | 已知漏抓／限制                                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| body-default             | 元件本體解構預設值，例如 `Header(props)` 再在本體 `const {workflowCue = ...} = props`。                              |
| memo-default             | `memo(({description = '…'}) => ...)` 的參數預設值。                                                                  |
| forward-ref-default      | 匿名 `forwardRef(({description = '…'}, ref) => ...)` 的參數預設值（具名 expression 可能由 reference 守門報未知）。   |
| internal-fallback        | 元件內部 `field ?? '…'` fallback。                                                                                   |
| delete                   | 未將 `delete AUTH_BANNER.body`／`delete REASON_LABELS[k]` 收為寫入，可能保留 runtime 已刪除的舊字；是過報方向。      |
| non-text-prop-role       | custom component 把 `className` 等非文字 denylist prop 當作畫面文字，需要額外 consumer 契約。                        |
| side-channel             | catalog 外 `notify('…')` 等非 JSX 側通道；不宣稱全 app closure。                                                     |
| initializer-effects      | helper 的 `const` initializer 任意副作用未完整建模；只限制 statement 形狀。                                          |
| unresolved-module-target | 無法解析的 `import(path)` 不推導目標 catalog；僅靜態可解析模組會記逃逸。                                             |
| clone-spread-args        | `cloneElement(...args)` 不展開 spread arguments，可能漏抓 props／replacement children。                              |
| identity-mapping         | F-4 未實作：無關 statement 插入、JSX 縮排／空白或搬移，可能誤報 RAW/STALE/GROWTH 或 CATALOG_SOURCE；不提供自動映射。 |

## Receipt 與入口

手動執行 `npm run report:missing-data-sinks -- --json` 產生債報表；有 issue exit 1，無 issue exit 0，兩者均為 **NOT GATING / diagnostic only**。CI 的 Vitest 執行 library 與 CLI 的私有 fixture 測試；oracle 只讀固定 commit 的四份 vendored blob，不掃活的 src，也不對活元件 callback 寫法、deploy TIMERS 作綠燈斷言。正常 static／hook／Vitest 均不執行真實債報表；只有手動 report: 入口核對真實 source／排程。CLI 的 source action 檢查是保守語法判讀，不是 callback runtime 行為證明。

repo **不附 receipt**。無 proposal 檔時，診斷期望只取不可變 base source，不取當次 discovery。`--propose-bootstrap` 只把 base 的候選 packet 印到 stdout；沒有 review/approved 狀態、不寫檔、不批准。若手動提供 canonical 路徑的 packet，僅用於診斷 subset/growth/stale，任何 `review` 欄位一律 `APPROVAL_UNSUPPORTED`；未知 top-level 欄位（如 approval）報 PACKET_SCHEMA。version/baseCommit/sinks 與 proposal 的 status/approvalSupported/unresolvedCount 是已知欄位，metadata 不授予批准。PR-1a 沒有批准功能，不能把 exit 0 當作初始化已通過。

CI 診斷需兩個一致的 40 字元 immutable pin（沿用 RAW_NUMBER_RATCHET_BASE_REF / FINITE_FLOW_RATCHET_BASE_REF），且 pin 須為 HEAD ancestor；手動 dispatch 要帶 `source_base`。ancestor 只排除無關歷史，不能證明是最新或正確 PR base，dispatch 呼叫者的 pin 仍須人工 review。本機取 HEAD 與 origin/main 的 merge-base，不接受任意 --base/--update/--manifest。

與可信 base 比對所有已存在的 policy bytes：CLI、`scripts/lib/missing-data-*.mjs`、`src/lib/missingDataCopy.js`。catalog、文字 prop 排除規則、token expected 和輸出合改仍會報 POLICY_REVIEW_REQUIRED。base receipt family 與 canonical path 不一致直接拒絕，改 RECEIPT_PATH 不能退回初始化。沒有自動核准 policy 改動的路徑；未來 PR-1b 須補經審映射／review。任何 source gate 自身整段被改掉仍倚賴 PR 人工 review，byte pin 不聲稱能防惡意替換執行器。

## BOUNDARY_MATRIX

| 情形                                                          | 診斷結果                                 |
| ------------------------------------------------------------- | ---------------------------------------- |
| raw 與 trusted base 候選逐筆相同                              | comparison 可無 issue；不等於批准        |
| 無豁免 calibration                                            | raw 必紅                                 |
| 新句／換句／換 sink／template/concat 變形／跨 binding 變更    | RAW_SINK                                 |
| code 與 receipt 同增                                          | RECEIPT_GROWTH                           |
| 刪 code 未退 receipt                                          | STALE_RECEIPT                            |
| code 與 receipt 同縮                                          | 可通過 subset comparison                 |
| 未知來源或 component reference 逃逸                           | UNRESOLVED，不可豁免                     |
| 未知 packet 欄位                                              | PACKET_SCHEMA                            |
| cloneElement 非 null props 或參數 > 2／不明元素               | UNRESOLVED（除可證明 intrinsic）         |
| cloneElement null props 且無 children／省略 props             | 本規則不加報，保留其他原有診斷           |
| catalog namespace 非直接成員讀取／可解析 import()             | 模組 catalog 物件 UNRESOLVED             |
| 列管欄位參數預設值                                            | raw／typed／UNRESOLVED 依值解析          |
| 元件本體預設／memo／forwardRef／內部 fallback／delete         | **已知漏抓，未建模，見上表**             |
| denylist prop 改作文字／catalog 外 notify／initializer 副作用 | **已知漏抓，未證明 closure**             |
| 偽造 approved                                                 | APPROVAL_UNSUPPORTED                     |
| policy 變更／receipt 路徑改名                                 | POLICY_REVIEW_REQUIRED／RECEIPT_LOCATION |
| 無關 statement 插入／JSX 縮排                                 | **F-4 未修，可能誤報 RAW/STALE/GROWTH**  |

## MUTATION_EVIDENCE

`tests/scripts/check-missing-data-sinks.test.mjs` 含 Claude R1 F1–F10（以及直接控制組）、P3/P4/P6/P8/P9、G2/G3/G4/G8/G10/G11 與新未列舉 escape。每個斷言具體 issue 或 raw text，不以整體已紅掩蓋零差分。CLI 用實體複製的 gate 在合成 Git base 執行，不靠 runtime module symlink 掩蓋 policy 改動。測試 packet 沒有批准地位。

`tests/lib/missingDataCopy.test.js` 驗 runtime 品牌、schedule、真實 daily resolver。四組原始文案使用手寫 oracle 驗固定 commit 的四份 source blob discovery／calibration（tests/fixtures/missing-data-sinks/provenance.json 記 commit/path/SHA256，不依賴 CI checkout 的舊 Git objects）；不以活的 source 自產 expected receipt；帶債綠只在獨立的合成比較 fixture 驗。R2 補 for-of／for-in、複合賦值、同檔與跨 import 寫入／Object.assign、cloneElement、參數預設值、input value、未知 packet 欄位及任何 review 值測試。CLI 組每例 30s 預算，因 R2 全套負載下實測最長 10.3s（原全域15s），每例需啟動 TypeScript current/base 分析；fixture 規模固定，不隨活 src 成長。FIX3 補 namespace／動態 import、cloneElement replacement children 正反格，以及 R3-M3／M6／M7 存活 mutation 的既有行為測試。已知漏抓各以 it.fails 記錄，與已修案例分列。F-4 沒有實作，不把本輪測試當作其驗收。

## PR-1b 退出條件

1. F-4 新身分、JSX 語意空白與映射/review 方案經 Claude 明文簽字後實作，無關插入與真正搬移分別驗證。
2. 原 246 UNRESOLVED 與 F-1/F-3 補漏新增未知處理，或 decision 經雙簽修訂；不得未知祖父化。R3 實測 FIX1→FIX2 真實 src 為 702→707，其中兩筆是 `src/hooks/useUpstreamHealth.js:46` 回傳 AUTH_BANNER／SERVICE_BANNER 的結構性逃逸，供 PR-1b 分類；不是兩個新句或初始化批准。
3. Claude Code 完成全表逐列分類與一次獨立初始化，review 綁確切 receipt/policy/mapping digest。
4. 才接回 strict，於 exact head 證明正常 CI；pre-commit 如恢復須讀 staged blobs 並限相關變更（F-9）。
