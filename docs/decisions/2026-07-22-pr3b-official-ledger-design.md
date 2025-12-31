# 2026-07-22 · PR-3b B2 官方 ledger oracle 設計定案（三方 · 真資料裁決）

- **狀態**：三方設計輪（Codex impl-reality max + Qwen hostile/breadth + Claude synthesizer/on-record 仲裁）。**Codex-Qwen 端點分歧經 Claude live probe 裁決**（rule 8）。待 build PR-3b-1。
- **前置**：PR-3a（含息還原 A + B1 FinMind 因子鏈交叉驗算）已 merged（main 4e3f24e5）。B1 = 同 vendor 算法檢查。PR-3b 建 B2 = **官方 TWSE/TPEx 真獨立 oracle**。
- **憑證**：`scratchpad/b7bc/pr3b-design-{claude,codex,qwen}.md`。

## 關鍵裁決：官方端點實貌（Claude live probe 2026-07-22）
Codex 與 Qwen 對「官方源能否覆蓋歷史/全類型」分歧。Claude 獨立 live probe **裁決 Codex 對、Qwen probe 錯端點**：
- Qwen probe `openapi.twse.com.tw/v1/exchangeReport/*_ALL` = **近期預告表**（2-20 天窗、無 before/reference）→ 誤判「只 2/5 類、無歷史」。
- 正解 = **TWSE/TPEx RWD result 端點**（網站查詢表用的）：
  - **除權息** `twse.com.tw/rwd/zh/exRight/TWT49U?startDate=&endDate=&response=json` → probe **1633 rows** 覆蓋 2024-07-01→2025-07-20 全窗·直接 `除權息前收盤價→除權息參考價`（台泥 34.20→33.20）。
  - **減資** `rwd/zh/reducation/TWTAUU`（官方 route 拼字 reducation）→ `停止買賣前收盤→恢復買賣參考價`（台端 10.65→19.69 彌補虧損）。
  - **面額變更** `rwd/zh/change/TWTB8U`、**ETF split** `rwd/zh/split/TWTCAU` → probe 到 **0050 分割 188.65→47.16**（PR-3a 那筆）。
  - TPEx 對應 result 頁（exDailyQ / reduction reference）。
- 歷史 floor：除權息 2003 / 減資 2011 / 面額 2019 / ETF split 2024。podcast 窗（2025-2026）全在 floor 後。**「無歷史 → 等 12 個月累積」premise 被推翻**。

## 定案設計

### 1. B2 factor 取得 = result-first（Codex）
- **直接吃官方 result table 的 before/reference**（`reference/before` = factor，方向同 PR-3a B1）。免自建公式。
- 官方除權息參考價完整公式 `reference=(before−cash+subscription_price×subscription_ratio)/(1+stock_ratio+subscription_ratio)` **只作 assertion 交叉驗**（原 brief 公式漏現增認購項·Codex 反例 1529/3028 差近 3 元）。
- **必用「除權息參考價」欄，非「開盤競價基準」**（3028 現增：參考價 71.72 vs 競價基準 73.10·拿錯 factor 現增權利價值消失）。
- 各 action family effective date：除權息=除權息日；減資/面額/split=**恢復買賣日**（非停牌前）。
- strict nullable positive parse：`--`/`-`/`尚未公告`/0/負/non-finite → fail closed。

### 2. Coverage certificate（Codex·非單一 boolean）
- B2 回 per-row certificate：`{market,code,requested_window,price_boundaries{...},action_sources{dividendRights,capitalReduction,parValueChange,etfSplit,etfReverseSplit each: endpoint/available_from/range_echo_ok/schema_ok/rows/status},conflicts,unsupported_actions,complete,reason_codes}`。
- `complete=true` 要求：code identity 官方 catalog 解出（轉板/換代號/合併→unsupported）；raw start/effective rows 存在且正 finite 且與 A 日期完全對齊；每 family response content-type/stat/range-echo/schema-fingerprint OK 且 floor 覆蓋整窗；合法 empty（非 404-in-200）才算 0 events；窗內每 row normalize 成功（窗內 pending→incomplete）；無衝突/unknown action/未穩定 revision。
- **獨立 `normalizeOfficialCorporateActions` + certificate**，不塞進 B1 的 `REQUIRED_EVENT_SOURCES`/vendor normalizer（`total-return-calc.mjs:35-45,258-281`）。窗早於 floor 且無 legacy → `coverage=incomplete`，不以 B1 補洞、不給 verified-dual。

### 3. B2 raw OHLC boundary（Codex）
- 既有 `podcast-official-close.mjs`/`STOCK_DAY_ALL` 只抓最新單日 → 不夠。B2 需**官方月 OHLC**（join month + effective month，~2-3 req/code，非全窗）。
- A 與 B2 各自獨立選 start(first row >joinDate)/effective(last row <=as-of)，最後要求 date 完全相同（不把 A 日期硬塞 B2，才抓得到 A 自己漏交易日）。

### 4. verified-dual 延到 shadow-run 後（Codex+Qwen 一致 · 誠實鐵律）
- **PR-3b 不 emit verified-dual**。門檻 `CROSSCHECK_WARN_PP=1.0` 是 PLACEHOLDER（`total-return-calc.mjs:19-27`），只作 shadow alert、**不能當認證門檻**。
- PR-3b emit `b2-delta-logged`（info label·記 A-vs-B2 delta），confidence 上限維持 `algo-crosschecked`。
- **有歷史 RWD → shadow-run 可即刻 backtest 過去一年**（不必等 forward 累積·Codex 推翻 Qwen 的 2027 時間表），但 per-action-type 小樣本（split 1-2/年·reduction ~10/年）仍需足量→ threshold 由 PR-3b-3 backtest 分析後定。

### 5. B2 = 第二意見非裁決（Qwen §5 · 聽眾誠實）
- 官方源自己也錯（TWT49U 是機械 ex 參考價非真收盤·TPEx 盤中 stale·rounding 差 FinMind）→ **B2 不作「A 對還 B1 對」裁決**。
- Q2 host guidance：A≈B2≈B1→`multi-source-concord`；A≈B1，B2 缺→`algo-crosschecked+b2-missing`；A/B2 分歧→「兩法不同、取保守值、查中」`divergence-flagged`；三方全分歧→「本週不公佈單一數字」`no-consensus`。**絕不說「官方對 FinMind 錯」**。完整 guidance UX 留後續，PR-3b 先最小標示。

### 6. 三源 dedup（Qwen §3）
- `official-event-normalizer`：官方 event → `{code,exDate:ISO,type,before,reference,sourceRef}`；權息混合拆 step 順序**跟 B1 對齊**（先 audit B1 順序）；ROC 用 `twseOfficialUtils.rocToIso`（驗 7 位·RWD 是「113年07月01日」中文格式要另 parse）。
- dedup key = economic identity `code|exDate|type|round(before)|round(reference)`（沿用 PR-3a round-2 模式·防同股同日多事件）；A/B1/B2 unmatched event 標記不 silent fallback（餵 shadow 統計）。

## PR 拆分（三方一致 · verified-dual 不進 PR-3b）
- **PR-3b-1**：RWD result adapter（除權息/減資/面額/ETF-split × TWSE/TPEx）+ `normalizeOfficialCorporateActions` + coverage certificate + ROC/中文日期 parse。含真端點 frozen fixture teeth（台泥除息/台端減資/0050 split）。**不動 reconcile·不 emit label**。
- **PR-3b-2**：B2 raw 月 OHLC boundary + B2 factor chain（復用 total-return-calc）+ A-vs-B2 delta shadow telemetry（emit `b2-delta-logged` info label·不 verified-dual）。
- **PR-3b-3**：shadow 分析腳本（backtest 過去除權息季讀 delta → per-action-type 分布報告）+ 定 verified-dual 門檻 + 啟用 `verified-dual` label + Q2 host guidance。

## Sign-off
- **Codex**（`pr3b-design-codex.md`）：RWD result 端點 live 證·result-first·完整公式 assertion·coverage certificate·月 OHLC·partition adapter→compute+shadow→threshold。
- **Qwen**（`pr3b-design-qwen.md`）：verified-dual 不進 PR-3b（假承諾）·B2 第二意見非裁決·三源 dedup 難點·官方源脆弱。§1/§2「只 2/5 類無歷史」經 probe 推翻（probe 錯端點），§3/§4/§5 retained。
- **Claude**：live probe 裁決端點分歧（Codex 對）+ 綜合 + on-record 仲裁。

## PR-3b-1 build-time real-data 修正（2026-07-22 · Claude live probe + build）
build 時再 probe 真端點，三處與設計假設不符，誠實收斂（rule 8）：
1. **ETF-unit-split 官方無乾淨 JSON result 端點**：0050 的 2025-06 分割在 TWT49U/TWTAUU/TWTB8U 全表皆缺（`change/TWTCAU` 各 route 回 HTML；OpenAPI catalog 無對應）。→ etfSplit family 標 `unsupported`，ETF 代號（`^00`）coverage 一律 incomplete，退回 A+B1（B1 FinMind 仍覆蓋 0050）。**非 bug，是設計的誠實 gap**。
2. **TPEx 上櫃歷史 result 端點缺**：新 `rwd/zh/...` route 404，只有近期 OpenAPI 表（prepost/daily·無 before/reference 歷史）。→ PR-3b-1 先只上 TWSE 上市 3 family（除權息/減資/面額），上櫃 per-family status 由 caller 標 `unsupported`（PR-3b-2/3 若找到再補）。
3. **官方價格千分位逗號**（live 抓到的真 bug）：TWT49U 高價股價格 render `"1,045.00"`（台積電季配息 4 筆有 2 筆帶逗號）。用 B1 的 comma-blind `num()` 會誤判 malformed → 2330 假 incomplete、永遠到不了 verified-dual。改用 `parseNullableNumber`（吃逗號/`--`/`N/A`）。regression test 用真 2330 四筆。
- **fixture teeth 調整**：設計寫「台泥除息/台端減資/0050 split」；真資料下改用 **台泥1101 除息 + 台積電2330 千分位季配息 + 矽統2363 減資（58.60→84.76）+ 長華8070 面額（190→19）**（台端不在窗、0050 split B2 不可得）。
- **交付**：`scripts/lib/official-corporate-actions.mjs`（pure normalizer + per-code coverage certificate + `parseRwdDate` 中文/ROC + economic-identity dedup 對齊 B1）· `scripts/lib/podcast-official-events.mjs`（RWD fetch adapter + schema fingerprint + whole-market 一次抓）· `tests/fixtures/total-return/rwd-official-real-2024.json`（真 frozen row）· `tests/lib/official-corporate-actions.test.mjs`（teeth）。**不動 reconcile·不 emit label**（符合 partition）。

## PR-3b-1 round-1 對抗式 review 修正（Codex-max 12 findings + live 第 13）
真三方 hostile review（Codex-max reasoning=max + Qwen hostile-QA + Claude synthesizer）在 build 後抓到 **12 個 trust-boundary fail-open 洞**（Codex-max R1 = 4.5/5.0/4.0 NOT LGTM），全修 + live 又抓一個：
- **finding 1 range echo**：adapter 原只驗 floor，改成要求端點自帶 `strDate/endDate`（TWT49U/TWTAUU）、`params.startDate/endDate`（TWTB8U）echo == 請求 compact 日期，否則 `range-mismatch`（Qwen 原提議用 event min/max 被 Codex 反駁：事件稀疏不必觸邊界·端點 echo 更強）。
- **findings 2-6**：非 array data / duplicate header / 無效倒置窗 / 無 code-identity·market / 非 price 文法（`5e-324`→Infinity factor）全 fail-closed。
- **finding 7 malformed 歸屬**：live 抓到真 `2887Z1`（台新金乙特·合法別檔證券·4digit+字母+數字後綴）原本被判 unattributable 拖垮所有 code。修根因＝**解耦**：query 目標 code 用 strict `isValidSecurityCode`（拒 `233O` 假身分），但 ROW 歸屬只有「真空白 code cell」才 unattributable，任何非空 != target = 別檔證券 skip。**accepted risk（Qwen pushback）**：若 target 真實事件的 code cell 被 TWSE 打錯成另一個合法 4-digit（fat-finger），會被 skip 成 0 事件而非降級——TWSE positional 表以 code 為 primary key，此情境極罕見；反面（任何不匹配 code 都降級）會讓每檔在每張含別檔的表上假 incomplete，代價更大。故接受此靜默漏失風險。
- **findings 8-10**：family-scoped dedup + same-day conflict→incomplete·parseRwdDate 非重疊 grammar(拒 ROC year 0·修 1911 discontinuity)·preserve malformed/range-mismatch status。
- **finding 11 fixture**：原 2330 是拼裝 row 卻標「frozen live」＝假 provenance，改抓 **verbatim live rows** + echo metadata。
- **finding 12 tests**：擴到 43 teeth 覆蓋每個 counterexample + adapter→normalizer→toFactorEvents→computeFactorChainReturn 整合（斷言 factor product + 次日納入 + start-date 排除）。
- **Qwen O1 駁回**：`DEFAULT_RETRY_PROFILES.singleShot` 其實 maxAttempts:3（已重試）· **O2 floor 硬編** defer 記 tech debt（podcast 窗全在 floor 後）。
- round-2 review：Qwen 10/10/10 逐條 file:line 驗 CLOSED + 獵洞零新漏洞；Codex-max R2 進行中。

## PR-3b-1 SHIPPED · 12-round Codex-max adversarial review · TRUE TRIO 10/10/10 CONVERGED（2026-07-22）
PR-3b-1（B2 官方 event pure normalizer + certificate + RWD adapter·不動 reconcile·不 emit label）經 **12 輪 Codex-max（gpt-5.6-sol reasoning=max）hostile review + Qwen hostile-QA + Claude synthesizer**，findings 軌跡 **12→7→5→5→1→6→2→4→3→2→5→0(in-scope)**，最終 Codex R12 + Qwen R12 皆 **10/10/10 CONVERGED LGTM**。

**關閉的 finding 類別**（每類都 live-verified against real TWSE data + 有 committed teeth）：
1. **trust-boundary false-complete**（R1-R5）：range echo per-family binding·zero-event/event-not-self-prove identity 綁 code+market+全窗+security_type+real-calendar+no_transition·type-code divergence·malformed 歸屬(target/other/unattributable)·envelope guard·window 三重驗+date-first+inclusive filter·price strict grammar·dedup family-scoped+same-day conflict·status preserve·record family-stamp+content discriminator(減資原因)。
2. **evidence-graph immutability**（R6-R8）：deep-frozen manifest(SSRF path-repoint + requiredFields schema-bypass)·normalizer result + toFactorEvents(certified/best_effort de-alias) + adapter direct envelope + fan-out bundle wrapper 全 deep-freeze·table defensive deep-clone(source 不凍)·coverage-bound factor input。
3. **transport-drift（String()-flatten class·系統性）**（R9-R11）：composite（single-element array）cell/header/served/window/echo/stat/security_type/code/identity.code/market/endpoint 全 scalar-guard（`isScalarCell`/typeof/exact-membership·`.includes()` 用 === 不 coerce）·family property-key coercion 用 hasOwnProperty guard·exact-value dedup（近似 revision → conflict 非 silent collapse）。
4. **checkJS gate reliability**（R6-R11）：修 33 strict diagnostics·gate 改用 **TS compiler API**（`scripts/check-b2-checkjs.mjs`·不 shell out·PATH/launcher spoof 結構免疫）·要求 config roots exact = 兩 B2 module + assert strict/allowJs/checkJs/!noCheck + canonical-path diagnostic filter·wire 進 `verify:local:static`。

**交付檔**（11-file diff）：`scripts/lib/official-corporate-actions.mjs`（pure normalizer + certificate）·`scripts/lib/podcast-official-events.mjs`（RWD adapter·除權息 TWT49U/減資 TWTAUU/面額 TWTB8U·range-echo binding·deep-freeze bundle）·`src/lib/dataAdapters/twseOfficialUtils.js`（+`source` JSDoc）·`tsconfig.checkjs.b2.json` + `scripts/check-b2-checkjs.mjs`（blocking gate）·`package.json`（wire gate）·71 teeth（`tests/lib/official-corporate-actions.test.mjs` + `tests/scripts/check-b2-checkjs.test.mjs`）·verbatim frozen fixture。

## PR-3b-2 handoff（Codex R12 明列·非 PR-3b-1 blocker·屬 consumer contract）
1. **freeze certificate at consumer**：reconcile 信 `certificate.complete` 前應 snapshot（PR-3b-1 已 deep-freeze return graph·但 consumer 端仍宜自保）。
2. **snapshot each identity/record scalar field ONCE before validating**：防 forged getter（stateful accessor 對 `typeof` 回 string、對 read 回 composite）——JSON/real catalog 不可能帶 accessor·但 consumer contract 應防。
3. **security_type ↔ isEtfCode(code) catalog cross-check**：catalog 供 identity 時交叉驗，emit `type-divergence`（normalizer 已在同一輸入上擋·PR-3b-2 加上游 defense-in-depth）。
4. **exact-decimal dedup if precision contract widens**：現 dedup 比 IEEE-754 Number（real RWD 是 2-decimal exchange-scale·安全）；若未來輸入 contract 擴到 arbitrary decimal precision·改用 canonical raw decimal token。
5. **thread coverage explicitly into computeFactorChainReturn**：用 `toFactorEvents(result).coverage`·別靠 PR-3a chain 的 `coverage='complete'` default。
