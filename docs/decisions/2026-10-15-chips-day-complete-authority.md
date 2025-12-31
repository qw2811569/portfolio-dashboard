# 籌碼 core 完整交易日（DC）權威（#1385）

日期：2026-10-15(Thu)。狀態：**設計定案（Codex R3 → on-record arbiter 採 Codex 修文 → Claude R4 作者簽；本人 2026-10-15 裁決 Q1＝B、Q2＝B）；PR-L 本檔與 CHIPS LOCK 先行，PR-W → PR-1 → PR-C' 未實作、未驗收、未部署。** #1385 在 PR-L、PR-W、PR-1、PR-C' 全部合併前保持 open；部署另案授權（鐵律 8）。

本檔是 `chips-overview` holdings core 列「哪一天算完整交易日」的唯一判定權威，以及它對 [籌碼 core 快取 winner 政策](./2026-10-11-chips-core-cache-winner-policy.md) 的 scoped 修訂。畫面規則在 `docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md` 契約 1「兩個日期」、契約 5.1 `dayLagCount`、契約 5.2 row day marker、契約 8.1 第 3 條。沿用 [盤後新鮮度契約](./2026-06-14-post-close-data-freshness-contract.md) R1–R6；本檔只補 #1385 範圍內的釐清（§4），不改其他頁的契約。

下文 file:line 指設計基準 `d536c6b1d`（相關路徑與 origin/main `6a89a9d3e` 逐檔相同）。設計 SIGN 不是實作 LGTM、merge 或部署授權。

## 1. DC v1 判定

函式 `chipsRowDayCompleteness(row, K)`，版本常數 `CHIPS_DAY_COMPLETE_POLICY_VERSION = 1`，放在 browser-safe 的 `src/lib/chipsDayCompleteness.js`；server reader、endpoint 寫入閘、winner、client LKG 共用同一份。**每一條都是必要條件**，任何缺漏一律不是 DC。

1. K 是合法日期，且 `isTradingDay(K)`（`market.js:75–82`）。否則 invalid。
2. `chipsCoreDomainState(row,{date:K,code})==='valid'`（`chipsCoreWinner.js:97–125`）。缺 domain → unknown；其他不符 → invalid。reader 另外要求 `chipsCoreApplicable(row, canonicalDomain(K))`（`:132–141`）。不 relabel。
3. `classifyChipsCore(row)!=='F'`。否則 unusable。
4. `asOf.inst`、`asOf.margin` 都是合法日期。否則 unknown。
5. `chipsCoreWindowConsistent(row)` 成立，否則 invalid（`window-inconsistent`）：
   - inst 窗口非空，日期合法且不重複；
   - margin 窗口恰好 2 個合法日期，且 `[0] > [1]`；
   - `asOf.inst = max(inst 窗口)`、`asOf.margin = max(margin 窗口)`；
   - 所有窗口日期 ∈ `[domain.requestedStartDate, K]`。
   - 實作時把 `windowMatches` 的每列一致性段（`chipsCoreWinner.js:148–176`）抽成 exported helper，winner 與 DC 共用。
   - PR-W 釐清：共用 helper 只抽前三點的既有每列一致性檢查；第四點 `[domain.requestedStartDate, K]` bounds 由 DC predicate 另外檢查，winner 不新增 bounds guard，以保留 §5.1(c) 與 §9 的「winner 行為不變」。
6. asOf 晚於 K → invalid；早於 K → metric-behind。
7. 兩個 core source 都要滿足下列條件，否則 source-incomplete（來源不明時為 unknown）：
   - `status:'ok'`、`isPartial:false`、`errors:[]`、`freshness:'live'`；
   - `source` 對應 `coreBuild.market`（listed→twse、otc→tpex；market 不明 → unknown）；
   - 若有 `rangeCoverage`：`failed`、`notAttempted` 都是空的，且沒有 `notAttemptedByCap`；
   - 且 class 為 C。
8. `validateChipsObservations(row,'institutional',asOfWindow.inst)` 與 `(row,'margin',asOfWindow.margin)` 都不是 null（`chipsCoreObservation.js:82–136`）。否則 unknown（`lineage-unverified`）。

判定時不讀時鐘、marker、key 是否存在、`generatedAt`、`payload.date`。

**升版規則**：任何擴充（例如 absence）都須另寫 decision 並把版本號升到 2，reader、winner、LKG 同時換；不在 v1 內默默加分支。

**DC v1 能證明與不能證明的情況**

| 情況                                         | DC v1 的結果                        | 限制 |
| -------------------------------------------- | ----------------------------------- | ---- |
| 今天還沒發布（payload 帶前一日日期）         | metric-behind                       | —    |
| payload 沒帶自己的日期（adapter 用查詢日標） | unknown（lineage）                  | —    |
| 某日抓取明確失敗（內日或最新日）             | source-incomplete 或 F              | —    |
| 序列化欄位互相矛盾（asOf ≠ 窗口最大日）      | invalid                             | —    |
| payload 宣告筆數與實際不符或被截斷           | **不偵測**，可能判 DC               | L1-a |
| 內日乾淨的空結果，或交易日曆缺口             | **不偵測**，可能判 DC；只記診斷     | L1-b |
| 完整 payload 合法地不含該 code               | **v1 不支援**，該日為 metric-behind | L3   |

## 2. Authority 範圍

DC 是下列五處的唯一完整日判定，任何一處不得另寫近似規則：

- endpoint 寫入閘（只把 DC(D) 列寫進 D key）；
- core 日期宣稱：`provenance.resolvedTradingDay`、`meta.freshness.asOf`、`provenance.status`、`meta.cacheHit`；
- reader 選列；
- client LKG 的 admission 與投影；
- winner 的 DC 修復（§5）。

## 3. Reader 政策（Q1＝B）與常數

### 3.1 選列（每檔各自顯示最新）

- U＝在搜尋範圍內找到任何 DC 列的 code。U 內每個 code 服務它找到的**最新** DC 列；列不為了共用同一天而被拖住。
- 段落日 S（LOCK 的 Y/YY）＝這些列 owning day 的最大值。owning day < S 的列記在 `dayCompleteness.rowDays`，畫面依 LOCK 契約 5.2 標「停在 M/D」，footnote 依契約 5.1 `dayLagCount`。
- 同一 code 有多列可選時，取 owning day 最新的 DC 列；同一天時 exact > live-D > key。
- U 外的 code 為 unresolved（§4）。不會出現「有 DC 列卻顯示資料未齊」。

### 3.2 搜尋順序與上界

每個 key 每次請求最多讀一次，所有 code 共用：

1. exact D key。
2. D 即時 build：只針對「exact D key 沒有 DC(D)」且通過 §3.4 閘的 code。
3. 往回走 `D-1 … D-16` 曆日內存在的 key，由新到舊（沿用 `HOLDINGS_WALKBACK_MAX_BACK=16`，`api/chips-overview.js:75`）。
4. inventory：比 `D-16` 更舊的 key，由新到舊，最多 60 個（沿用 `INVENTORY_LKG_READ_LIMIT=60`，`:76`）。
5. E re-target（E＝`resolveLastTradingDayKey(D 前一日)`）：只針對讀完 E key 後仍沒有 owning day ≥ E 之 DC 列的 code；須在派工期限內；先查 memo。

停止條件：每個 code 已找到 owning day ≥ 下一個要讀之 key 的 DC 列。任一 key 讀取錯誤不中斷搜尋，記入 `readErrors`，回應走既有 degraded 規則（`:277–284`）。

### 3.3 寫入

- endpoint 只把 DC(D) 列寫進 D key，條件仍是 `requestedToday`（`:707`、`:853–860`）；exact D key 讀取錯誤時不寫。不開新 key、不加旗標。
- E re-target 結果不寫進任何 key（維持 `:847–848`「不從即時流量寫歷史日」），只放 process 內 memo。
- cron 仍可寫非 DC 列（作 attempt 證據），由 §5 與 reader 拒用處理。

### 3.4 公布檢查、退避、memo、請求期限（常數）

process 記憶體；正式 `jcv-api` 依原始碼契約是單一 process（`deploy/pm2-ecosystem.config.cjs:29–30`），live process 數未驗。

| 項目                    | 常數／規則                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公布檢查 key            | (market, dataset, D)，共 4 個；結果 published（payload 自帶日期＝D 且非空）／unpublished（格式正確的未發布回應）／unknown（傳輸、解析錯誤或 payload 無日期）                                         |
| 公布檢查記憶            | published 記到台北換日；unpublished 5 分鐘；unknown 依序退避 2、4、8、10 分鐘（上限 10）；同 key 同時只發一個請求                                                                                    |
| 14:00 前                | D 當天台北 14:00 前直接視為 unpublished，不打上游；時鐘只影響詢問頻率，不參與 DC 判定                                                                                                                |
| 上游上界（每 key 每時） | unpublished ≤12、連續 unknown ≤10、published 1；與請求數無關                                                                                                                                         |
| D build 閘              | 該 code market hint 的兩個 dataset 都 published → 可試；hint 未知 → 任一市場兩 dataset 都 published 即可試，由 builder 判市場                                                                        |
| market 有界重判         | hint 市場不 ready、另一市場 ready（ready＝該市場兩個 dataset 都 published）→ 允許每 (code,D) 最多每 5 分鐘一次 auto-market build；沿同一 in-flight／deadline，記錄實際 market，仍只由 builder 判市場 |
| 嘗試退避                | 每 (code,D) 同時只跑一個 build；結果非 DC → 記 builder 判的 market 與原因，5 分鐘內不再試，之後以新 market 重判                                                                                      |
| re-target memo          | key＝(E, code, canonical domain)，只存 DC(E) 列；記到台北換日；上限 256 筆 LRU；失敗退避 5 分鐘                                                                                                      |
| 請求期限                | `CORE_DEADLINE_MS=25_000`（自 handler 通過驗證起算）、`BUILD_DISPATCH_CUTOFF_MS=10_000`；D、E 共用；併發維持 6（`:393`），兩 phase 同時最多 12 個 build                                              |
| 期限到                  | 用手上的列組回應；未完成 build 不取消；D 的晚到 DC 列 fire-and-forget 寫入；E 的晚到結果丟棄                                                                                                         |
| 每 code 終態            | `exact`／`live-D`／`key:<K>`／`retarget-live`／`retarget-memo`／`unresolved(<原因>)`                                                                                                                 |

unresolved 原因 ∈ `deadline-not-dispatched`、`deadline-unfinished`、`build-not-day-complete`、`no-dc-in-bounds`、`inventory-error`、`gated-unpublished`、`backoff`。

不寫「上市轉換最多浪費一次嘗試」：存列 hint 錯誤且 hint 市場一直不 ready 時，只靠「嘗試結果」改 hint 會永遠不試（Codex R3 CE9），由上表 market 有界重判處理。

### 3.5 前景定期檢查（Q2＝B）與恢復承諾

- **輪詢**：回應帶 `awaiting` 時，`refetchInterval`＝`clamp(retryAfterSec,600,3600)` 秒，否則 false；`retryAfterSec` 在台北 14:00 前＝到 14:00 的秒數（夾在 600–3600），之後為 600。背景分頁（`refetchIntervalInBackground:false`）或離線時不問。
- **focus／重連**：有 `awaiting` 時 `refetchOnWindowFocus`、`refetchOnReconnect` 都是 `'always'`。
- **停止條件**：`awaiting` 消失（全部 code 都到 D）；或連續 **36** 次輪詢 `rowDays` 都沒變化（約 6 小時），之後只在切回分頁、網路恢復、重新進頁時再問；`rowDays` 一有變化計數重算。
- **更新目標**：定期檢查仍在進行、官方兩項資料已公布且能取得完整資料時，目標約 **16 分鐘內開始看到更新**（公布檢查 ≤5 分、輪詢 ≤10 分、請求 ≤25 秒）。這**不是**全部持股都在 16 分鐘內到齊的保證；多檔同時首次載入可能要數輪（Codex R3 CE14 排程模型：32 檔 D 皆冷、每 build 15 秒，首輪只完成 6 檔，第六輪在首輪後約 50 分鐘才全部到 D）。上游出錯時沒有時間保證。
- **停止的後果**：下午開著頁面，到晚上公布前就可能用完 36 次；此時即使官方後來公布，頁面仍可能停在舊日，要等切回分頁、網路恢復或重新進頁才會更新（Codex R3 CE10）。**沒有固定「晚上幾點」截止，但也不是無限重試。**
- **成本**：每個前景分頁 14:00 前每小時最多 1 次、之後每小時最多約 6 次，切回分頁或重連的檢查另計。伺服器「是否公布」檢查由單一 process 共用快取與退避；這個上限不等於所有個股資料抓取的總呼叫上限。

## 4. 對 R1／R4 的 scoped 釐清（#1385 範圍，不改其他頁契約）

- R1／R4 所說的「完整交易日」，在籌碼 holdings core 以本檔 DC 判定。
- 有 DC 列的 code 不隱藏；每檔採自己最近的 DC 日，比段落日舊的列逐列標示（LOCK 契約 5.2）。這是 R1「退回上一完整交易日」逐列套用，並依 R6 誠實標日。
- 搜尋範圍內沒有任何 DC 列、且即時補抓失敗的 code，屬於來源故障，不是「今天缺資料」：顯示既有的列級「資料未齊」（LOCK 契約 5.1）加 degraded；不顯示零歷史文案，也不顯示未經驗證的列（未驗證列正是本案錯日的來源）。
- 每檔 `history` 三態：`has-unverified-history`（讀過的 key 有該 code 的可用列但都不是 DC）／`zero-history`（inventory 列舉成功、所有 key 都讀過、沒有任何 key 含該 code）／其餘一律 `unknown`。零歷史文案只在 store 層為 `zero-history` 時才給。
- marker 一律以 request bound 的 canonical expected close（`resolveLastTradingDayKey(date)`）算交易日 lag：0 不標、1「停在前一交易日」、≥2「資料停在 N 個交易日前」；週六 bound 配週五資料不標，週六配週四要標。只在 chips 範圍新增組合 helper（`src/lib/chipsProvenance.js`），不改 `market.js` 既有 helper。

## 5. 對 winner 政策的 scoped 修訂

修訂對象：[2026-10-11-chips-core-cache-winner-policy](./2026-10-11-chips-core-cache-winner-policy.md)。只加 DC 修復規則與下列兩處口徑；該檔 §2 其他段落不在本檔修訂範圍（#1109 對同一 §2 另有提案，互不覆蓋）。

### 5.1 規則

**位置**：`selectChipsCoreWinner` 裡「C 對非 C」那一步（`chipsCoreWinner.js:201–204`）之後、Qfinite 差（`:205`）之前。

**進入條件**：同 key、同 code、兩邊 domain 都 valid 且 `sameChipsCoreDomain`、兩邊都是 C。兩個 writer（`api/chips-overview.js:630`、`api/_lib/chips-snapshot-store.js:331`）都經過這個 helper，不另寫一份。

- **(a)** 既有列 DC(K)、新列非 DC(K) → 保留既有列，記 `day-complete-keep`。
- **(b)** 既有列非 DC(K)、新列 DC(K) → 依序檢查；任一成立就保留既有列，記 `day-complete-repair-blocked:<原因>`；全部不成立才取代，記 `day-complete-repair`。
  1. 對每個 metric m∈{inst, margin}：若既有列 `asOf[m]===K`，取兩列 m 在 usedDate=K 的觀測：
     - 任一無法驗證 → `<m>-owning-day-unknown`；
     - provider 或 `clockAuthority` 不同 → `<m>-owning-day-incomparable`；
     - 新列 `observedAt` 較早 → `<m>-owning-day-older`；
     - 相同 `observedAt`、但 raw `value` 不同 → `<m>-owning-day-equal-conflict`，保留既有列。
  2. 既有列 `big` 是 finite 時：新列 big 不是 finite → `big-lost`；任一 `asOf.big` 不合法 → `big-date-unknown`；新列 `asOf.big` 較早 → `big-date-regression`。
- **(c)** 其餘情況（兩邊 DC 狀態相同、domain 不可比、任一不是 C）→ 原 S1／S2 規則不變。
- 一律整列選擇、不 field-splice；被保留列的 lineage 不改（沿用 winner 政策 `:28`）。

### 5.2 對原文的修訂與明文取捨

- **品質序**（原 `:26`）：同 domain 的 C/C 列中，若恰好一方是 DC(K)，先套 (a)/(b)，之後才輪到 Qfinite 與 S2。
- **(a) 會壓過 Qfinite**：非 DC 但有大戶的列不能把 DC 槽換掉（base 現在會以 `quality-improvement` 換掉）。損失是那筆非 DC 列的大戶值；之後若有「DC 且有大戶」的列進來，兩邊都是 DC，照原 Qfinite 由有大戶者勝出。
- **(b) 會跳過哪些 guard**：只跳過 window guard（`:77`）以及「非當日分量」的觀測與 clock 比較（`:78–80`）；大戶 guard 保留。只在既有列在 owning day 沒有可失去的值、也沒有可失去的大戶值時才跳過。這是新取捨，明文承認：若官方對過去日期的更正只被舊列看到，取代後會消失；S2 本來也不保證官方 revision（`:86`）。
- **撤回「DC 優先不違背 `:77`」**（R2 舊稿說法）。
- **當日 provider 保護先於 S2 來源序**：§5.1(b) 的「provider 不同」包含既有 FinMind → 新列適用官方來源；不因官方品牌較優而豁免。這是該條已定 guard 的明文取捨：同一對列在雙非 DC 時可由原 S2 來源序選新官方，恰一方 DC 時則可能保舊。只有 §5.1(c) 才退回原 S1／S2；不宣稱 DC 修復對來源品質排序具單調性。
- **當日 equal-conflict 保護保留**：與既有 S2 把同 stamp 異值當 `observation-equal-conflict`（`chipsCoreWinner.js:237–238`）是同一保護，DC 修復不能在當日這層撤掉它；不宣稱既有列整體較好。
- winner 政策 `:63`「finite partial 的 cache-hit／bounded walkback 口徑維持」，**對 `chips-overview` 的 holdings reader 不再適用**（reader 只服務 DC 列，§3）。

## 6. 限制（release 須照列，不是保留反對票）

- **L1-a**：截斷或筆數不符，不偵測。
- **L1-b**：內日的交易日曆缺口，不偵測（只記 `calendarWindowStatus` 診斷）。
- **L2**：S2 前 key 的列不服務，也沒有 writer 會修（正式路徑只有 endpoint 與 cron 兩個 writer，都只寫當天 key：`api/chips-overview.js:707`、`:853–860`；`api/cron/collect-chips.js:304`）。
- **L3**：absence 不在 v1；官方當天名單沒列某檔時，該檔當天永遠是 metric-behind，畫面顯示它最近的完整日並逐列標示。
- **L4**：DC 只管法人與融資；大戶仍照 LOCK 契約 6（`meta.bigAsOf`）。
- **L5**：跨 runtime 的當日槽修復會被擋（clock 是每 process 一個 UUID，`chipsCoreObservation.js:3–7`），當天改為即時 build（5 分鐘退避），隔天換新 key 自然結束；日期不會錯。
- **L6**：correctness cron 未改用 DC；cron marker 綠 ≠ endpoint 可服務（不沿用 `build-record.js:385–388` 註解的說法）。

## 7. 無法自然替換的槽

| 槽                                                            | 為什麼不會自然換                                                                                                  | 使用者看到                                                                                                 | 成本                                                                     |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 2026-10-11 S1 前 key 裡缺 domain 的列                         | winner 以 `domain-incomparable` 保舊（`:195–200`），且沒有 writer 寫舊日 key                                      | reader 不服務；有更新的 DC 列就用新的，沒有就逐列顯示更早的 DC 或 unresolved                               | 指定舊日的請求每次即時 build、不寫入（`:853`）                           |
| 2026-10-12 S2 前 key 裡沒有 observation 的列                  | lineage unknown，不是 DC；同上沒有 writer 會寫                                                                    | 同上                                                                                                       | 同上                                                                     |
| 當日槽：既有非 DC 列含當日分量，且是 process 重啟前寫入       | (b) 回 `owning-day-incomparable`                                                                                  | 日期不會錯：reader 拒用，直接服務即時 build 的 DC(D)                                                       | 當天該 code 每次請求即時 build（5 分鐘退避），隔天結束                   |
| 當日槽：既有非 DC 的 FinMind 列含 K 日可驗觀測，新列為官方 DC | §5.1(b) 回 `inst-owning-day-incomparable` 或 `margin-owning-day-incomparable`；適用官方不豁免 K 日 provider guard | PR-1 合併前，現行 reader 仍以 cache hit 服務該 FinMind 列；PR-1 reader 才拒用舊非 DC、服務即時 build 的 DC | 同日快取可能維持非 DC；即時 build 仍受 5 分鐘退避，隔日新 key 不沿用此槽 |
| 當日槽：官方名單沒列該 code（若官方會省略）                   | 永遠 metric-behind（absence 不在 v1）                                                                             | 該檔顯示較早的完整日並逐列標示                                                                             | 每次請求可能重試（有退避）                                               |

上述各類都不會讓畫面顯示錯的日期，只會「不被服務」或「多花上游請求」，不需本人裁決上線先後。

## 8. Release 前置（部署另案，鐵律 8）

由有授權的一方唯讀盤點正式機最近 16 曆日 key 的 DC 通過率，以及 legacy／無 lineage 列的數量，作為部署 GO 的 environment-faithful 證據。本設計未盤點正式機存量，不填數字。

## 9. 切分與驗收

1. **PR-L**（本檔＋CHIPS LOCK 四處＋decisions index；docs-only，須在任何 code 之前合併）：契約 5.2 的 375／1280 painted-extent 實量收據須在合併前附上。
2. **PR-W**：DC predicate 模組；抽出 `chipsCoreWindowConsistent` 並附「winner 行為不變」witness；winner DC 修復；兩個 writer 的 witness（含 equal-conflict）。
3. **PR-1**：reader、寫入閘、回應欄位（`sections.holdings.dayCompleteness`）、公布檢查、退避、re-target memo、請求期限。
4. **PR-C'**：LKG v3（`CHIPS_LKG_SCHEMA_VERSION` 2→3，不遷移）、投影（LKG 補列**保留原 verdict `isFallback`**：false 不因 LKG 變 true，缺 TDCC 原本 true 也不清成 false）、標示 gate、列標示元件、footnote、§3.5 的 Q2 機制；真 hook＋375／1280 browser 驗收。

follow-up（不在 #1385 closure）：correctness cron 改用 DC；producer 記錄逐日結果與筆數（L1）；absence（DC v2）；§1 與 core 解耦（要先改 LOCK）。

## 10. 考慮過的選項

- **Q1-A「能等齊時一起換」**：今天或上一交易日若是所有有資料持股的共同完整日，就整段顯示那一天。未採：先齊的股票要等最慢那檔，某檔整晚拿不到今天資料時其他股票也整晚停在上一交易日；而且湊不成共同日時同樣需要逐列日期，例外路徑並不比 B 簡單。
- **Q2-A「不定期自動檢查」**：開著的頁面不自己換，只靠重新整理或超過一小時後重進。未採：本人選擇接受 §3.5 的停止條件與等待結果，換取前景頁面在公布後自動開始更新。
- **R2「整段同一天，其他列顯示資料未齊」**：撤回；會把有完整歷史的股票藏掉（Codex R2 CE5），違反 R4。
- **absence 讓列成為 DC**：本版排除（§1 升版規則、L3）。

## 11. 簽字紀錄

- 設計輪原文在本機討論檔（`.tmp/p1-1385/`，不進版控）：Claude R1–R4、Codex R1–R3、on-record arbiter（2026-10-15）。
- Codex R3：NO；其反例（CE8 equal-conflict、CE9 market 重判、CE10／CE14 Q2 承諾、CE11 LKG `isFallback`、§7.2-4 措辭、witness 補件、本人兩題全文）由 arbiter 一律採 Codex 修文處置，已寫入本檔 §3.4、§3.5、§4、§5、§9。
- Claude R4：作者簽字（含「R4 未決」五點處置）。
- 本人：2026-10-15 裁決 Q1＝B「每檔各自顯示最新」、Q2＝B「前景時定期檢查」。
- 本檔是 PR-L 交付物；作為文件的跨模型複審（Codex）由主責在 PR 階段進行。

### PR-W 實作釐清簽字（2026-10-24(Sat)）

- Codex 原文（`.tmp/issue-1385/codex-r1-response.md`）：「駁回 CX1 的 expected 與 mutation-G 的修法，不修改 production source。」採 §5.1(b) 的既定 provider guard；採納 bounds 技術釐清、FinMind 槽與 PR-1 前 reader 過渡行為揭露，未新增 guard 例外。
- Claude R1 定稿 §2.1（`.tmp/issue-1385/claude-r1-review.md`）對 helper／bounds 釐清原文：「這句我簽。」§2.2：「所以 pin 版程式忠實照權威，CX1 的 expected 不是正確的 oracle。」§2.3：「所以我接受它作為 v1 的已揭露取捨，不再要求 PR-W 改 code。」其較偏好未來放行 FinMind → 官方的設計異議保留另案，並非本 PR 的例外。
- 以上只記釐清與取捨的雙方原文。R1 pin 版仍為 `REJECT`／`10/8/8`，不倒填為完整實作驗收；最終同版測試、mutation 與完整 static／prepush 收據由 PR-W 複審附上。
