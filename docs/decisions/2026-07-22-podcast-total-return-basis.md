# 2026-07-22 · Podcast 報酬對帳表換「含息總報酬」還原基準（B7b/c PR-3 · 三方廣度探索→謹慎收束定案）

- **狀態**：三方（Codex + Qwen + Claude 真 CLI · deep-consensus 廣度探索輪 + 收斂輪）**明文 sign-off 全到齊，皆「保留意見：無」，10/10**。共識 LOCKED，待實作 PR-3a。
- **Supersede**：~~docs/decisions/2026-07-21-podcast-return-adjusted-basis.md（目前可用 Git 歷史查無此路徑，找不到原檔）~~ ⚠️ **這個路徑在本 repo 的 git history 從來不存在**（2026-08-23 查核：`git log --all --diff-filter=A -- <path>` 回空；同日只有 `2026-07-21-go-environment-faithful-evidence.md`）。被取代的舊版原文**不可回溯**，可能只活在 `.tmp/` 或 self-media repo；本檔 §「為何推翻舊版 2026-07-21」是它在本 repo 唯一的存活紀錄。原引用保留供追溯（該版「A 單一路徑 + raw-vs-raw cross-check + A缺退raw」被本輪真實資料推翻——見下「為何推翻舊版」）。
- **來源**：VM 全面稽核 B7b/c PR-3。用戶指示「finmind 跟其他外部資源都可以抓，廣泛找解方再謹慎收束」。
- **憑證**：`scratchpad/b7bc/pr3-broad-{claude,codex,qwen}.md`（廣度）、`pr3-consensus-{codex,qwen}.md`（sign-off）、`pr3-candidate-consensus.md`（候選）。

## 問題（真實資料證實）

`scripts/lib/podcast-return-reconciliation.mjs:63-76` `computeReturnRow` 用 raw 價算報酬（`headlineClose = officialClose ?? finmindClose`；`return_pct = (headlineClose - start_open)/start_open`；start_open 亦 raw）。配息/拆分/減資被系統性誤算成投資損益。口徑早定含息還原（memory `project_podcast_return_table_methodology`），code 漂回 raw → 此 PR 讓 code 追上。

## 真實資料量測（鐵律8 · Claude+Codex 雙獨立 live FinMind probe，2024-07-01→2025-07-20）

| 股          | 事件           | raw-only    | A(adjusted) | 差         |
| ----------- | -------------- | ----------- | ----------- | ---------- |
| 2330        | —              | +19.32%     | +21.38%     | 2.1pp      |
| 2412 中華電 | 純息×2         | +2.38%      | +10.53%     | 8.1pp      |
| 0056 高股息 | 純息×4         | **−14.05%** | **−3.36%**  | **10.7pp** |
| 0050        | 6/18 **拆分**  | −72.42%     | +12.42%     | 假崩盤     |
| 6161        | 10/21 **減資** | −25.21%     | −39.07%     | 假漲       |

**獨立重建 oracle 驗證**（raw × factor 鏈重建 vs A，factor 來自 DividendResult/SplitPrice/CapitalReduction 的 before/after）：
| 股 | 類型 | A | 重建 | \|A−重建\| |
|---|---|---|---|---|
| 0056 | 除息 | −3.36% | −3.36% | 0.00pp |
| 0050 | 拆分 | +12.42% | +12.42% | 0.00pp |
| 6161 | 減資 | −39.07% | −38.65% | 0.43pp |
| 2892/5880/2801 | 股票股利 | — | — | ≤0.04pp |
| **2884 玉山金** | 權息 | **22.59%** | **30.33%** | **7.74pp ⚠** |

→ 重建法對全公司行動類型（現金息/股票股利/拆分/減資）廣泛還原 A；**2884 分歧 7.74pp** 是 FinMind adj 與獨立重建在真個股上的分歧鐵證（FinMind 對 2884 的 adj 沒把 07-25 除權當序列內 step）——**證成獨立 oracle 的核心價值（會 flag，不 silent 發布可能錯的數字）+ 門檻必 shadow-run 校準**。

## 可抓源全窮舉（Qwen 誠實結論）

台股**程式化含息還原**可行源：**FinMind `TaiwanStockPriceAdj` 一條（vendor adjusted）+ 自建 factor 鏈重建一條**。TWSE/TPEx/永豐 Shioaji/Yahoo/Goodinfo/XQ/TEJ(free)/Fugle **全無** adjusted 端點（只有 raw）。TEJ 付費有 `TWN/APRCD1` 還原庫但 repo 無 credential。→ 不是「找到 5 條路」，是「1 條 vendor + 1 條自建」。正因 FinMind 是 adjusted monopoly，獨立 cross-check 更必要。

---

## 定案設計（三方 sign-off · LOCKED）

### 主口徑 = A（FinMind `TaiwanStockPriceAdj`）

- return 用 adjusted：`start_open` 與 `latest_close` **取自同一次 response、同一 vintage**（禁把 cache 的 adjusted start 配今天新錨的 end；禁把 T0 official raw close 拼到 adjusted start）。
- A 唯一單抓就 corporate-action-complete（拆分/減資/股票股利/除息全 fold），已實測。official raw close 退出 return 公式、降為另欄 `price_return`。

### 獨立 oracle = B1 factor 鏈重建（PR-3a）· B2 官方 ledger（PR-3b）

- **B1**（PR-3a）：FinMind raw + FinMind 事件（DividendResult + SplitPrice + ParValueChange + CapitalReduction）鏈乘 before/after factor 重建，比對 A。這是**算法 oracle**（抓 factor 寫反、同日事件 double-count、start 邊界錯、cash-addback 冒充 reinvestment）。
- **B1 非完全獨立**（Codex/Qwen 一致）：與 A 同 FinMind vendor/token/backend。**具體 breakage**：0050 拆分日若 FinMind adjusted pipeline 沒套 split **且** `TaiwanStockSplitPrice` 同時漏 row → A 與 B1 都算 −75% 假崩盤、delta≈0 假 pass。此類 vendor 共同缺漏只有 B2 抓得到。
- **B2**（PR-3b）：官方 TWSE `TWT48U_ALL` + TPEx `tpex_exright_*` raw + 官方公司行動 ledger。真正不同 transport/transform（`oracle_independence: 'transport-and-transform'`，非「宇宙全鏈獨立」，因官方公告仍共同上游）。
- **cash-addback ≠ reinvested**（Codex 駁 Qwen）：兩者期末差 = `D*(P_end/P_ex − 1)`，方向**非固定**（P_end>P_ex 低估、P_end<P_ex 高估），多事件路徑相依。故 2412/0056 的 0.36~0.40pp 樣本**不能**授權 1pp oracle 門檻，也不能掩蓋目標函數不同。

### fallback（絕不退 raw-as-total-return · Codex 硬 invariant + Qwen「口徑背叛」）

- A 缺 / start-end 不成窗 → freeze 最後 `algo-crosschecked` 日 + `pending`，**raw 只能另欄明標 `price_return`，絕不佔用 total-return 欄**（0050 假 −72% 會被主持人當含息唸出 = 節目誠信事故）。

### cron timing（Codex merge blocker · 真實）

- adjusted publish 17:30；cron 只有 Mon 16:40 / Tue–Fri 16:00（`scripts/podcast-cron.mjs:153-164`、`deploy/systemd/jcv-podcast-snapshot.timer`）；split/減資 18:00、DividendResult 21:15。**16:00 當下無當日 A，晚間 late-reconcile worker 不存在**。
- **PR-3a tactical ship（不新建 cron slot）**：headline = 最後已發布 adjusted 的**實際前一交易日** `effective_as_of`（非曆日 yesterday）。anchor-invariance → [start, effective] 窗報酬精確正確，只端點 stale 一交易日。這即刻修正 raw 系統性低估，比等 B2/late-reconcile 全做完才 ship 對聽眾更有價值。
- T-prev headline **不會**製造 T0 拆分/減資假崩盤（只漏 T0 一天、不誤算）。T0 provisional 遞延 PR-3c。

### 呈現 + 誠實（三方強制）

- **主畫面一欄「含息總報酬」= `total_return_pct`**（口徑已拍板，不做價差/含息雙主欄）。
- **as-of 必 render-visible**（Codex acceptance criterion）：數字旁直接顯示 `截至 YYYY-MM-DD(週幾)`（完整西元年+星期），不只藏 JSON provenance。現況 `podcast-return-reconciliation.mjs:153-166` 只有表格級 as-of，**要加 row-level effective date**。
- **confidence 與 freshness 分兩軸**（Codex）：PR-3a 只允許 `single-source-adjusted` / `algo-crosschecked`（＋`crosscheck_independence: 'same-vendor'`）＋ freshness `current|stale|pending`。**禁 `verified-dual`（留 PR-3b）、禁 `stale-verified`（混軸）**。
- CSV **additive**（保留舊 `return_pct` 欄不覆蓋，header-driven backward-compat）；新增 `total_return_pct`/`price_return_pct`/`return_basis`/`return_method`/`source_vintage`/`confidence`/`freshness`/`effective_as_of`/`requested_as_of`/`event_count`/`crosscheck_delta_pp`/`crosscheck_independence`。
- tooltip 只 adjusted→adjusted，不混 scale。

### 測試（frozen fixture · CI 不 live hit）

- 凍 response bytes + `_vintage`；**主斷言 = return ratio + 事件 coverage**（非絕對 adjusted level，會合法重錨）。
- **scale-invariance property**：同 vintage 全 OHLC ×k → return 不變（抓 start/end scale-mix）。
- **two-vintage fixture**：新事件在窗外 → 歷史 level 可變、同窗 return 不變；窗內回填 → return 可變但須產 revision/audit record。
- **corporate-action teeth 真案例**：0056(除息×4)、0050(拆分 188.65→47.16)、6161(現金減資 45.55→57.4)、配股股(2892/2801)、**2884(權息·expect `cross_check_warning`)**、2330 sanity。raw-only 會失真方向同時驗。
- live smoke 非 blocking CI（adjusted 會隨新 corporate action 重錨）。

---

## PR 切分（三方 sign-off · Codex 3 個強制接縫非 optional）

### PR-3a（本 PR · ship 正確性）

1. pure `scripts/lib/total-return-calc.mjs`：`computeAdjustedSeriesReturn` + `computeFactorChainReturn` + `normalizeCorporateActions`(typed schema + dedupe key) + `reconcileTotalReturns` + date/weekday/scale/coverage guards。**純計算不發 network**（acquisition 留 adapter 層）。
2. A primary fetcher（接 `adjustedPrice`，禁混 vintage）+ 現有 raw 降 `price_return` 另欄。
3. B1 算法 cross-check。**強制接縫①**：B1 對 split/par-value window 要宣稱 `algo-crosschecked`，須把 FinMind `TaiwanStockSplitPrice` + `TaiwanStockParValueChange`（後者 API 不收 data_id，全表 filter）adapter/registry **移入 PR-3a**；未覆蓋 window 必回 `algorithm_check_unavailable`，**不得假設 0 event**。
4. **強制接縫②**：as-of **render-visible**（row-level effective date），非只 typed provenance。
5. return-basis 契約 + typed provenance（見上「呈現」欄位）。
6. scale-invariance / two-vintage / corporate-action fixture。
7. **強制接縫③ · EP39 止血（非完整遷移）**：`docs/self-media/podcast/ep39/collect-weekly-scorecard-data.mjs` — basis `total_return_adjusted` 改 `cash_retained`（現況 mislabel，`:219-237` 期末才加 cash）；ROC `'114'` 硬編改事件/西元年動態導出（`:174-183`，ROC 115 會 throw）；`subscription_ratio: 0` 改 unknown/null（`:242-255`）。**EP39 未 import pure module 前只能稱 `total-return-calc.mjs` 為 shared-ready，不得宣稱兩 consumer 已共享。**
8. headline T-prev adjusted + visible as-of；fallback A 缺 freeze + pending，raw 只另欄。

- renderer 更新（markdown/CSV/dashboard）做**最後一步**（Qwen：先確保 calc+fetcher+B1+fixture 全綠再動 renderer，防 backward-compat 破 `parseTrackingPerformanceCsv()`）。若 diff >800 行，拆 3a-1（calc+A+provenance+fixture+ROC）/ 3a-2（B1+B0止血+renderer）。

### PR-3b（B2 官方 ledger 真獨立 oracle）

TWSE `TWT48U_ALL` + TPEx `tpex_exright_*` + 官方 dividend/rights/reduction/split/par coverage + 事件去重 + revision ledger。`verified-dual` 只在日期相同+coverage 完整+A-vs-B2 通過才產生。門檻先 shadow-run 一整個除權息季（Jun-Sep）分 action 類型定，**不得**拿 A-vs-B1 的 0.0038pp 代校準。（Qwen：3a ship 後立即開 adapter spike 降 delay 風險。）

### PR-3c（cron provisional + late-reconcile state machine）

16:00 provisional + 新 17:45/18:10/21:30 idempotent late-reconcile timer + restatement + confidence/freshness transitions（verified-dual/provisional/stale/blocked）。這些 slot 現在不存在。

### PR-3d（遷移 EP39 + Python scanner）

遷移 JS EP39 collector import pure module；`scan_biaotai.py` 是 Python 不能 import .mjs → 只共享 normalized-event JSON schema + golden parity fixture，或改走 Node entrypoint（Python 遷移可再拆 PR-3e）。遷移後刪/封存 cash-retained 舊算法；產品若仍要 cash-retained 須另明名欄位、不再叫 total return。

## 為何推翻舊版 2026-07-21

真實資料證舊版三處不穩：(i) raw-vs-raw cross-check 只驗末端 raw close、**對公司行動轉換全盲**（Qwen 正交性 + Codex 防線/錯誤不同層）；(ii) 「A 缺退 raw」對 0050 拆分股顯示 −72% 假崩盤 = 口徑背叛；(iii) frozen 絕對 adjusted level 會被合法 anchor drift 破壞（該測 return ratio + scale-invariance + provenance，非放寬絕對容差）。舊版也漏 cron-timing merge blocker 的 late-reconcile 不存在事實、漏 B1/B2 獨立度分層、漏 EP39 mislabel/ROC-114 既有 bug。

## 實作後 review 修正（2026-07-22 · 三方對抗 review round 2）

PR-3a 首版 commit bdb68a84 經 Codex + Qwen read-only 對抗 review，抓到 6 個真 blocker + 1 誤導 + 2 P3，**全數修正**（commit round 2）：

- **B1 par-value 雙重計算**：`TaiwanStockSplitPrice` 回 `type=面額變更` rows 與 whole-table `TaiwanStockParValueChange` 同事件；dedup 由 `date\|kind` 改 **economic identity（date+before+after）**，跨 dataset 同事件只計一次（6763 0.1 不再變 0.01）。回歸測試已加。
- **B2 A/B1 端點錯位**：16:00 cron raw(15:30) 可到 T0、adjusted(17:30) 只到 T-1；B1 現 **clamp 到 A 的 effective_date**，reconcile **端點不一致拒發 algo-crosschecked**（標 `crosscheck-endpoint-misalignment`）。回歸測試已加。
- **B3 event-fetch throw fails-open**：throw → 顯式合成 all-failed sourceStatus + null bundle → coverage incomplete（不再假設 0 事件假 algo-crosschecked）。回歸測試已加。
- **B4 markdown scale-mix**：起算欄改顯 **A 的還原 start（adjusted_start_open）**，不再把 raw 186.55 印在 adjusted +12.42% 旁。回歸測試已加。
- **B6 registry 外溢**：`/api/finmind` 的 `available` 改 **filter 有 transform 的 key**，不再 advertise split/parValueChange（呼叫仍 400 但不列為可用）。
- **Qwen F1 + legacy label**：dashboard orphan footer + legacy badge 的 raw 值標 **價差（舊檔）**，不與新列 含息 混淆。
- **source_vintage（B5 部分）**：IMPLEMENTED（adjusted response anchor date，供 re-anchor 稽核）。

### Scope 精修（review 後定案 · 供 round-2 re-sign）

- **freeze-last-good + two-vintage/revision（B5 剩餘）→ 移 PR-3c**：這兩者需**跨 run 持久化**（讀上一輪 CSV/snapshot 凍最後 algo-crosschecked 值 + revision ledger），本質屬 PR-3c 的 confidence/freshness state machine + restatement。PR-3a 的 A-缺 = 誠實 blank `pending`（不 fabricate 凍結值）。Codex 亦提「amend the signed scope explicitly」為可接受路徑。
- **EP39 強制接縫③ → self-media 獨立 repo（有自己的 .git）**：`docs/self-media/podcast/ep39/collect-weekly-scorecard-data.mjs` 不在本 dashboard repo。已於 self-media working tree 修 **ROC 年動態導出（解 2026 time-bomb·2025 資料零回歸）+ subscription_ratio null**；**label rename（total_return_adjusted→cash_retained）延後 PR-3d**——因該字串是 `check-ep-return-basis.mjs` fidelity gate 與 ep-planning-checklist 共用的**契約 token**，改需 producer+gate+checklist 協同（非乾淨 drive-by），且屬 self-media repo 自身 review 紀律。

## 實作 review 7 輪收斂（2026-07-22 · Codex + Codex-max）

PR-3a 經 7 輪對抗 review 收斂到 **Codex-max（gpt-5.6-sol · reasoning=max）round-7 LGTM 10/10/10**：

- v1 → 對抗 review 抓 6 blocker（par-value 雙計/端點錯位/fails-open/scale-mix/registry 外溢/legacy label）→ 修
- re-review 抓 6 更深 invariant（N1-N6：partial-coverage/incomplete-warn/warning-render/adjusted-date/acquisitionOnly/visible-as-of）→ 修
- xhigh re-review 剩 N5 factory → 修
- **升 Codex reasoning=max + 挑戰前輪**（用戶指示）→ Codex-max 推翻 N5 over-flag + 抓 xhigh 漏的 **U1/U2/N7**（malformed-row fail-open / orphan 藏 warning / 非正價格假認證）→ 修
- max re-verify 抓 U1/N7 更深 invariant（missing-date/non-array-payload / full-chain-finite）→ 修
- max re-verify 抓 primitive 層（num() typed coercion / round2·sig overflow / calendar date / delta-before-confidence / legacy CSV Infinity）→ 修
- **round-7：max LGTM 10/10/10 · P1 production-reachable = 0**

### P3 hardening follow-ups（Codex-max round-7 · **synthetic-input only · 真 FinMind normal domain 不可達 · 不阻 merge**）

真實 FinMind 正常回應（價 0.01–5000、number/numeric-string 欄位、合法交易日、`data:[]` envelope）下無任一可觸發；列為未來 hardening：

1. governor absent `data` property + loose `status/msg`（現 `status!==200 && msg!==success`）→ 改 own-property required + strict conjunction；合法 empty 只收 `[]`。
2. `normalizeCorporateActions` `push()` 在 normalize 當下先算 `factor=reference/before` 並驗 finite/>0（現靠 B1 事後拒絕）。
3. raw/adjusted fetch mapper（`podcast-finmind-fetcher.mjs`）改用 strict `num()` + `isValidCalendarDate`（現 price-row 仍寬鬆 `Number()` + lexical date）。
4. `reconcileTotalReturns` return object 對 injected `factorChain.price_return_pct` 再加 finite guard（exported-contract 防誤用）。
5. legacy `incomplete` flag 納入 `return_pct == null`（現只看 endpoint null）。
6. 補 direct reconcile non-finite-delta unit test（防未來重排 delta/confidence 順序）。

### Qwen 獨立 hostile-QA follow-ups（listener/product 面 · Codex impl-reality 未覆蓋 · Qwen LGTM 8/10/9 無 P1）

Qwen 復活後補做第三方 hostile-QA（`pr3a-qwen-final.md`），從聽眾/host UX 角度抓到 Codex 漏的 5 項；Q1/Q3 已於本 PR 修碼，Q2/Q4/Q5 列 follow-up：

- **Q1（已修）**：dashboard「含息待補（還原價未發布）」聽眾誤解成「公司未公告」→ 改「調整序列尚未更新」。
- **Q3（已修）**：orphan badge 正數缺 `+` 前綴（會被誤讀成負）→ 加 signed 前綴對齊 normal row。
- **Q2（follow-up · PR-3b/UX）**：2884 型 A/B1 背離股，host 無 on-air guidance（聽眾該信 22.59% 或 30.33%）——需 host-facing ⚠ divergence 說明；根解是 PR-3b B2 官方 ledger 裁決。
- **Q4（follow-up · UX）**：markdown 表頭 150 字技術術語不可朗讀 → 拆 listener-friendly 摘要 + 技術附錄。
- **Q5（follow-up · UX）**：`returnNote` 註記欄 stale+divergence+legacy `官方⇄FinMind Δ` 三層過載；legacy raw delta 在 total-return 時代語義弱化，考慮移除/弱化。

## Sign-off（明文 · 皆「保留意見：無」· 10/10）

- **Codex**：`pr3-consensus-codex.md` — 「我同意 PR-3a 範圍含 D1/D2/D3 決定，保留意見：無。adapter/coverage、可見 as-of、confidence 命名與 B0 止血均是決定的一部分，不是 optional follow-up。」
- **Qwen**：`pr3-consensus-qwen.md` — 逐行核驗 Codex/Claude file:line 全確認無幻覺；「我同意 PR-3a 範圍含 D1/D2/D3 決定。保留意見：無。維持 10/10。」
- **Claude**：鐵律8 真實量測（含 2884 分歧鐵證）+ 綜合 + on-record 仲裁 D1/D2/D3。
