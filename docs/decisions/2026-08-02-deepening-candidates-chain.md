# 架構 deepening 候選盤點與施工鏈

- **日期**：2026-08-02
- **狀態**：**Part 1 已進簽字輪但 Codex 不簽；Part 1b 缺陷修補候選待重新簽字；不授權任何刪除**
- **範圍**：`src/` + `api/`（持倉看板本體，不含 podcast / self-media）
- **方法**：原候選盤點後，Part 1／1b 改由各審查者從 branch diff、import graph 與 terminal dataflow 獨立推導 consumer／surface，再以實際 runtime receipt 驗證
- **生效門檻**：2026-08-05 簽字輪中 Codex 給 `8/8/7 [live-verified] · 不簽`；依 trio-consensus §3.4，三個可重現缺陷必須修好或證明不可重現。Part 1b 候選完成仍須重新簽字，**不得把本段當作擴大 scope 或刪除授權**。

---

## 1. 為什麼開這份

使用者要求對持倉看板做一次架構審查，並把結果走完
「定案 → 開單 → 施工（不 solo）→ code-review → commit」。

`/to-spec` 與 `/to-tickets` 在本 repo 被 CLAUDE.md §Agent skills 明文排除
（會與 `docs/audits/2026-07-project-backlog/` 及 `docs/decisions/` 形成雙來源），
因此改用原生管道：本決議 + GitHub Issues（`docs/agents/issue-tracker.md`）。

## 2. 貫穿的根因

**dependency 在 module 內被 create，不是在 interface 被 accept**，
所以 module graph 成了唯一可用的 seam。帳單：

```
$ grep -rn "vi.mock(" tests | wc -l          → 204
$ grep -rn "global.fetch =" tests | wc -l    → 357
```

加上 18 個 production 檔對外 export 的 test-only 入口（`__internal` / `__reset*ForTest` / `_set*ClockForTest`）。

## 3. 候選清單與排序

| #   | 候選                                                | 強度                                | 相依 / 閘                         |
| --- | --------------------------------------------------- | ----------------------------------- | --------------------------------- |
| 1   | 一個 `Store` port、三個 adapter                     | Strong · **首推**                   | 鐵律 8 三層 GO                    |
| 2   | backend router 存在五份 byte-identical              | Strong                              | 鐵律 8 三層 GO                    |
| 3   | 30 個 `*-store.js` 有 14 個只是 config literal      | Strong                              | 鐵律 8 三層 GO                    |
| 4   | api/ 沒有 handler seam，6 個 concern 手工重組 36 次 | Strong                              | —                                 |
| 5   | 單一 trading-day authority                          | Strong                              | 實作既有決議，非新題              |
| 6   | `toFiniteNumber` ×22、五種契約、兩支說謊的 gate     | Worth exploring（**已從首推降級**） | —                                 |
| 7   | 收掉 `useApp*` remapping 層                         | Strong                              | 刪除部分卡 §5                     |
| 8   | daily report 同一問題六個答案                       | Worth exploring                     | 牴觸 2026-06-03 決議              |
| 9   | 一支 gate runner；6 個 gate 該回 ESLint             | Worth exploring                     | 排 6 之後（同動 `eslint-rules/`） |
| 10  | 抬 58 個 domain resolver 出 render 層               | Worth exploring                     | design-lock 測試當安全網          |

視覺化報告（含每候選 before/after 圖與 deletion test 判決）：
Artifact `d79e62a4-7429-48ef-8fb9-6f8e6103b4e3`。

## 4. 候選 6 的降級（本輪最重要的更正）

初版把候選 6 排首推，理由是「已確認 live defect」。**該理由已撤銷**，兩層都錯：

1. **在死碼裡。** `holdingsActionRail.js` 的唯一 consumer 是 `HoldingsRightRail.jsx`，
   而它只被 `src/components/holdings/index.js` re-export。該 barrel **有一個 importer**
   （`HoldingsPanelChunk.jsx:25`），但那行只取 `HoldingsPanel, HoldingsTable`，**從未取用 RightRail**
   （exact identifier / namespace import / 動態 import 皆查過；2026-08-05 Qwen 覆核更正措辭）。
2. **失效情境本身寫錯。** `holdings.js` 的 `resolveHoldingPrice` priority 3 已用
   `value/qty` 推導且走嚴格 `toNullableNumber`；推不出來時 `normalizeHoldingMetrics:126`
   才把 `value` 設 null。故正規化後 `value === null` ⟺ 推不出價，該 fallback 設計上不可觸發。

> **2026-08-02 二次更正（獨立審查後）**：下表「零個錯誤數字上畫面」的總判定**錯了**，
> 已由未參與實作的第三方 Codex 審查者推翻。表中五條窄路徑的個別判定仍成立，
> 但那五條不等於全部 —— 更廣的 inventory 找到三件事，定性分別是：
>
> | 案例                                             | 定性                                 | 依據                                                                   |
> | ------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------- |
> | `formatPercentile(null)` → prompt 出現「0 分位」 | **live defect**                      | 由正常的「歷史樣本不足」路徑進入 daily/research prompt，審查者獨立證實 |
> | `revenueYear: '' / false / []` → year 0          | **malformed-boundary defect**        | 可能錯湊完整一季；非一般路徑                                           |
> | `pendingEventsCount: null` → 0                   | **defensive hardening（非 defect）** | canonical producer 下不可達；實作方原本列為 defect，審查者否證         |
>
> 因此候選 6 的定性是**「bug fix + 防復發」**，不是純防復發。
> 審查評分 correctness 8 / regression-safety 7 / coverage 5，未達鐵律 6 的 10/10，已派修復輪。
> 另：審查者實測 `src/lib/**` + `src/components/**` 有 **634 個 raw `Number(`、分布 137 檔**，
> 且 `newsTimelineHelpers` 是新 gate 已經漏掉的實際案例 —— 收斂方案改採
> **硬線（禁 nullable/unknown extraction boundary 直接 raw `Number()`）+ 具名 allowlist**
> （`booleanSortKey` 等），gate 須擋 alias／guard boolean／negation／reassignment 四種繞法。

原始的五條窄路徑判定（個別仍成立）：

| 站點                               | 下游擋在哪                                                         |
| ---------------------------------- | ------------------------------------------------------------------ |
| `holdingsFilters.js:1036`          | 唯一 consumer `firstPositiveNumber:1041` 要求 `> 0`                |
| `usePortfolioDerivedData.js:94`    | `hasQuote = price != null && price > 0`                            |
| `usePortfolioDerivedData.js:254`   | 乘積被 `usableToday` 閘住                                          |
| `useDailyAnalysisWorkflow.js:2196` | `market.js:332` 的 `.filter(quote?.price)` 保證 entry price truthy |
| `holdingMath.js:32`                | `normalizeHoldingMetrics` 先判 `isMissingPrice`                    |

> 🜕 **下一句的「交付不得冒充修 bug」只適用於上表那五條窄路徑，不適用於候選 6 整體。**
> §4「候選 6 的降級（本輪最重要的更正）」已把 `formatPercentile(null)` → prompt 出現「0 分位」
> 判為 **live defect**，並定性候選 6 整體為「bug fix + 防復發」。
> 證據鏈是 deterministic 且留在 git 裡：`src/lib/valuationEngine.js:236-250` 的
> 「歷史樣本不足」正常路徑回 `percentile: null` → `src/lib/dossierUtils.js:61-64` 的
> `Number(null) === 0` → 進 compact／full FinMind context → 進 daily 與 research final prompt
> （`useDailyAnalysisWorkflow.js:1186-1208`、`api/research.js:413-430`）。
> 修復 `49c24b89` 改用 `toNullableNumber()`，`tests/lib/dossierUtils.percentile.test.js` 同時驗
> direct／compact／final prompt 且斷言不含「0 分位」。

**但那是六個下游 guard 各自守住，不是結構擋的。** ~~候選 6 的目標因此改為
「防復發 + 讓兩支說謊的 gate 說實話」，**交付不得冒充修 bug**。~~
（🜕 這句限定回上表五條窄路徑；候選 6 **整體**依 §4 是 `bug fix + 防復發`。）

## 5. 刪除授權（2026-08-02 已取得，但仍受既有 ADR 約束）

> **2026-08-02 更新**：使用者明示「只要是程式碼的問題，你跟 codex 討論完的答案就是我的決定，
> 該刪就刪該核准就核准」。據此
> `docs/decisions/2026-07-26-runtime-authority-dead-family.md` 取得所缺的 on-record acceptance
> （量體已如實告知：41 檔／約 8,797 LOC／34 tests），Phase 2 解鎖但受該 ADR §12 precondition 約束
> （`routeRuntime.js` 不得無條件平面 `rm`）。
> 本節其餘死碼發現，經 Codex 逐項確認 reachability 後即可刪，不需再回報使用者。
> 唯一例外仍是 `src/stores/` —— 那不是死碼，見下。

`docs/decisions/2026-07-26-runtime-authority-dead-family.md:31` 已立規則：

> call-site=0、build graph absent、測試只打 dead harness，都不能單獨授權刪除；
> 授權必須來自本 ADR 被明文接受。

因此本盤點中所有「死碼」發現一律**只記錄、不刪**：

- `holdingsActionRail.js` + `HoldingsRightRail.jsx` + 2 支測試（694 行）— 不在該 ADR 的 41 檔內，屬另一族，需另立 ADR。
- `src/stores/`（536 行）— **不是死碼**。`docs/decisions/2026-05-03-state-ownership.md`（🟢 active）
  §2 matrix 指定 Zustand 為 cross-page state owner，第 103 行明列「useCmdK 讀 store」合規。
  空的命令面板是「決議只實作 read、未實作 write」，正確修法是接上 writer，刪除需推翻該 active ADR。
- `renderContext`（22 欄位、5 處建構、零讀者）· `freshnessResult.resolveLatestAvailableClient`（零 caller）
  · `finmind-health-store.readFinMindHealth`（零 production caller）— 同上，先記錄。

## 6. 施工鏈（不 solo）

每張單：Codex 主辦實作（講好的 seam 上 TDD）→ Qwen hostile QA → Claude 裁定 → 互評 10/10 → code-review → PR → CI 綠 → merge。

順序：**6 → 9 → 10 → 8 → 5 → 4**，其後 2/3 → 1（storage 族，需鐵律 8 evidence），7 的刪除部分待使用者 on-record。

6 排 9 之前的理由：兩者都動 `eslint-rules/`，同檔必須序列化（派工紀律第 1 條）。

## 7. 待辦（非本決議授權範圍）

- ~~**`2026-07-26-runtime-authority-dead-family` 的簽署狀態自相矛盾**~~ → **已對齊（2026-08-02）**：ADR header 寫
  「MUTUALLY SIGNED · 雙向明文簽字已完成」，`by-topic/ui-fidelity.md:12` 該列寫
  「PROPOSED／未雙簽／不授權實作」。兩邊必有一邊過期，須先對齊，否則下一個 session 會照索引誤判。
- ~~**`scripts/launch-qwen.sh --local <brief>` 掛住**~~ → **已解（2026-08-05）**：
  成因是 Qwen CLI 本身的 bug，`0.21.0` → `0.21.5` 修掉。`launch-qwen.sh` 沒有問題，不要改它。
  詳見 `docs/coordination/research-placement-migration.md` Round 9。
- `eslint.config.js:131` 的存量註解「inventory: 100 sites left」與實測不符（143 處 / 40 檔），
  併入候選 6 修正。

---

## 8. 候選 6 的階段收斂狀態（2026-08-05 · class 尚未 closure）

> 本輪完成既定收斂與局部 gate，但 nullable coercion semantic class 仍有未關閉邊界；
> 因此只能定性為**階段完成、class 尚未 closure**，不得宣稱候選 6 已關閉。

> 寫這節的理由：Qwen 敵意 QA 指出「收斂成單一 `toNullableNumber`」這個講法**不精確**，
> 而不精確的驗收語會讓下一輪 audit 把已知殘留當成新的活風險重挖。以下是逐支對帳。

`origin/main` 的 `src/` 原本 **21 支**具名 `toFiniteNumber`（以 exact
`function toFiniteNumber(` 計）：

> 先前的 **22** 是 prefix match 造成的計數錯，已更正：
> `git grep "function toFiniteNumber"` 會連 `dailyPrintPayload.js:320` 的
> `toFiniteNumberOrNull` 一起撈進來。這裡保留沿革，不靜默改數字。

| 去向                                   |   數量 | 說明                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------- | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 收斂到 `numericUtils.toNullableNumber` | **20** | 需要「缺失當 0」的呼叫端在 call site 明寫 `?? 0`                                                                                                                                                                                                                                                                                                                                                                             |
| **死碼殘留**                           |  **1** | `src/lib/holdingsActionRail.js:4`。其 consumer `HoldingsRightRail.jsx` 只被 barrel `src/components/holdings/index.js` re-export，而該 barrel 的**唯一 importer**（`HoldingsPanelChunk.jsx:25`）只取 `HoldingsPanel, HoldingsTable`、**從未取用 RightRail**（exact identifier／namespace import／動態 import 皆查過。2026-08-05 更正：先前寫「barrel 零 importer」是錯的，死碼結論不變但證據句已修）。刪除需另立 ADR，見 §5。 |
| **`api/` 既有殘留（另計）**            |  **1** | `api/_lib/retry-with-backoff.js:7`。HEAD 仍在、該 source file 本 PR 未改，且不在原先宣告的 `src/` 21 支範圍內；但它仍是已知殘留，不能隱去。本輪擴大 ratchet scope 後已納入既有 baseline debt。                                                                                                                                                                                                                               |

另有 **2 支刻意保留的 domain parser**（不屬上述 21 支，不要當殘留）：
`parseHeadlineNumber`、`parseConfidencePct`。

**⚠️ ratchet／lint gate 刻意忽略死碼檔 `holdingsActionRail.js`** —— 所以 `src/` 那
1 支不會被 gate 抓到，也不該被抓到；`api/` 那 1 支則已由擴大後的 baseline 追蹤。
下一輪 audit 看到它們請先讀本節，不要重開。

### 具名 allowlist 的最終清單

| 類別           | helper                                           | 使用點                                                             |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| boolean 排序鍵 | `booleanSortKey`（`src/lib/numericUtils.js:70`） | `CanonicalNewsSurface.jsx:421` · `NewsTimelineViews.jsx:66,85,378` |
| 已驗證日期片段 | 具名 parser                                      | `cronLastSuccess.js:34`                                            |
| 刻意 parsing   | 具名 parser                                      | `StockBreakdownSection.jsx:905,923,936`                            |

`booleanSortKey` 與原本的 `Number(Boolean(v))` 是同一個全函數，
Qwen 用 784 組 corpus 實測 drift=0、排序順序逐字相同。

### missing-cost 邊界：Part 1b 候選狀態，待重新簽字

Part 1 已修正 `mergeDailyQuoteIntoHolding` 對 `pct`／`pnl` 的 nullable 邊界，但簽字輪另找到
兩項殘留，所以上一版「missing-cost 邊界已修正」不是完整 closure claim：

1. **persisted `cost:0`**：嚴格 trade-log replay 能辨識一個可回推子集。Part 1b 對該子集
   不再靜默視為 explicit zero，而是保留 replay candidate 與 evidence、把 `cost` 設回 `null`
   並標記 `integrityIssue:'missing-cost'`。由於 qty 吻合仍不能證明 log 沒漏掉淨數量為零的
   買賣組合，候選不把 replay 值直接升格為真實成本；無法通過嚴格條件者維持現行 explicit-zero
   處置。
2. **prompt missing-cost**：`api/research.js` 的第二輪 prompt 曾輸出 `成本 null`。Part 1b
   改走統一 summary formatter，並由 raw-field／helper import graph 追到 daily、research、weekly、
   report／PDF 等 terminal sink；missing-price 與 missing-cost 會分軸揭露，不再互相遮蔽。

Part 1b receipt 另把 `requestfailed` 全數收集並分類；以上仍只是候選分支的實作與驗證狀態。
receipt 能驗證下節定義的 bounded inventory，不再作為 consumer／surface closure 證明。

---

## 9. Part 1f：receipt provenance、bounded surface inventory、replay evidence 同步邊界

### 9.1 Receipt provenance 是兩層證據，不是 6196 exact-HEAD receipt

唯一 live receipt 的 `receipt.json.head` 是
`743e95193ddeb94ced2ffc5e731a66002d07ea92`；不存在 `6196cc82` exact-HEAD receipt。
交付宣稱固定寫成：**743e live receipt ＋ 已稽核的 743e..6196 非 runtime delta**。

`743e9519..6196cc82` 只有以下六檔：

| 檔案                                                      | 非 runtime 判定                                         |
| --------------------------------------------------------- | ------------------------------------------------------- |
| `config/finite-flow-ratchet-baseline.json`                | static ratchet inventory；不被 App／API import          |
| `docs/decisions/2026-08-02-deepening-candidates-chain.md` | decision 文件                                           |
| `docs/decisions/by-topic/governance.md`                   | decision index 文件                                     |
| `eslint.config.js`                                        | ESLint／static verify 設定；不進 Vite 或 API runtime    |
| `scripts/check-finite-flow-ratchet.mjs`                   | static checker；不是 App、API 或 receipt capture runner |
| `tests/scripts/check-finite-flow-ratchet-cli.test.mjs`    | checker test                                            |

該區間沒有 `src/`、`api/` 或 `scripts/capture-coercion-receipt.mjs` 變更，因此不重產
107 MiB receipt。詳細 diff 複驗命令與分類留在外部 `evidence-manifest.md`。

### 9.2 T2 選 (b)：23 個 browser surface 是人工 bounded inventory

`COERCION_RECEIPT_BROWSER_SURFACES` 的 23 項是人工維護的 bounded inventory，
不是 surface closure。`assessSurfaceDerivation` 只會：

1. 檢查 changed production file 是否存在於人工 mapping 或 unreachable 清單；
2. 交叉比對人工 mapping 的 surface 集合與人工 declared surface 集合。

它不會從 runtime graph 自動列舉 routes／mounted states；若一個新 surface 同時從 mapping 與
declared list 漏掉，`undeclared_derived_surfaces` 與 `declared_but_unmapped_surfaces` 仍可同為 0。
已知例子是 `DailyReportStateRouter.jsx` 的 `partial-gate` 與 `legacy` 分支。

不補兩張增量截圖：那只能增加兩個已知樣本，不能修掉上述雙清單同漏的盲點，反而容易讓
47/47 被誤讀成 closure。兩個分支改由 `DailyReportStateRouter.test.jsx` 明確驗證 `variant=auto`
的 resolution 與互斥 render；capture script 及其 test 也把 scope／limitation 機讀化。

### 9.3 T3 不在 holdings sync boundary 投影 replay evidence

`replayedCostCandidate`／`costRecoveryEvidence` 不只留在 localStorage：
`saveVersionedHoldings` 會把完整 holdings row 送到 app-managed cloud holdings store，之後也可能
隨 previous row 進 pre-write backup。這是使用者持倉的 persistence／restore lane，不是已驗證成本，
也不是 model input。

決定不在 sync boundary 刪欄位，理由是 cloud round-trip／restore 應保留 `cost:null` 的 recovery
來由；只保留 null 卻丟 evidence 會降低可稽核性。風險邊界維持在 model projection：
`projectHoldingPositionForModel` 會刪除兩欄，現有 dossier／research-extract tests 也證明它們不進
prompt。另由 `holdingsSync.test.js` 鎖住 full-row cloud persistence，避免文件再次與行為脫節。
