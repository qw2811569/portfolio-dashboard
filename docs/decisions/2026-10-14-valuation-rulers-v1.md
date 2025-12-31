# 估值三把尺 STANDARD-v1 在持倉看板落地

日期：2026-10-14(Wed)；狀態：**設計已雙方簽字（Codex Round 4 §8 13 條＋Claude Round 5 YES）；本文是 PR-0 權威。施工依 §9 的 PR 順序，各 PR 另走審查。**

## 1. 權威與界線

- **本人裁示**（2026-10-14）：採用「估值三把尺標準 v1」，並套用到持倉看板。標準全文 `/home/chenkuichen/app/jcv-courses/docs/specs/valuation-rulers/STANDARD-v1.md`（以下稱 STD，P4 為 owner），本文寫作時讀到的 SHA256 是 `0fd8995f00937042dbe2b59390cbdcf6e27d3211a2b7fe1cd2eba902ded277c2`。
- **STD owner 補定義**（STD「附錄：口徑補充」第 1–6 條）：營收年增＝近 12 月合計 ÷ 前 12 月合計 − 1；PE>60 看證交所當日本益比，「-」視為不適用；PB 可用當日價 ÷ 當日 PBR 反推，但要標示，直接值優先；同業排除自己；「過去一年」＝截至評估日（含）最近 240 個有效倍數交易日，「-」與 0／0.00 不計，不取未來；分位用線性內插 type 7，`h=(n−1)p`。
- **工程決議**（本文其餘部分）：P1 的 Codex＋Claude 依 `CLAUDE.md` 鐵律 14 決議，不是本人裁示。設計輪原文在 `.tmp/valuation-v1/discussion.md`（Round 1–5；本機 `.tmp/`，不進 git）。
- STD 或附錄只要改版，就要重新對賬，不能拿舊 hash 續簽。

## 2. 單一結果（result schema）

新增純函式引擎（PR-A，`src/lib/valuationRulers.js`），只吃資料，不抓資料、不讀時鐘、不寫 storage。每一檔輸出一份 result：

- `schemaVersion`、`basis`（`standard-v1`）、`windowPolicy`（`last-240-valid`）。
- 日期：`requestedAsOf`、`resolvedAsOf`（外層已選定的完整盤後 snapshot 日期，引擎不自己選「今天」）、`latestValidMultipleDate`；每個輸入都有自己的 `source`、日期、財報期與 `announcedAt`。未知的就標未知，不能用抓取時間冒充公告時間。
- 五個分項，各自帶 `status`＋`reason`：`selection`（主尺）、`stations`（上車站／下車安全帶／高壓站）、`peer`、`forward`、`stress`。任何一項失敗，都不能把其他已經算得出的項目一起藏掉。
- 反推值帶 `derived:true` 與 `roundingDigits`；實際歷史起訖日與有效日數都要寫出來。
- `position`：現價相對三站的位置，由 result 統一投影，所有 consumer（日報 KPI、數線、讀屏摘要、print）共用，不各自比較。令 A／B／H 為三站全精度價（A≤B≤H），P 為與 `resolvedAsOf` 同一天的有限正現價：`P<A`→「低於上車站」；`A≤P<B`→「上車站～下車安全帶」；`B≤P≤H`→「下車安全帶～高壓站」；`P>H`→「高於高壓站」。A=B 或 B=H 時空區間自然不命中；三站相等且 P 相等時歸第三句。P 缺失、非有限、非正或日期不同時，`position.status` 為不可判、reason `current-price-unavailable`，不用舊日現價補，也**不否定**已算出的 stations。
- 舊欄位（現行 `buildValuationSlice` 的 PE／PB／殖利率帶）不是這份 result 的投影，也不能和它混讀；切換方式見 §8。

## 3. 選主尺

1. 先用官方 identity 判金融：TWSE `t187ap03_L` 的「產業別」、TPEx `mopsfin_t187ap03_O` 的 `SecuritiesIndustryCode`，值為 **17** 就是金融，主尺用 PB。17 也包含期貨、保險經紀，本文明確承認這個範圍。其他代碼（例如中租-KY 是 20）不會自動算金融；例外由 STD owner 明列 override，不看名稱或 KY 字尾猜。分類未知就不猜。
2. 非金融：近四季 EPS ≤ 0，或證交所當日本益比是「-」或大於 60，就不用 PE。這時營收年增 > 20% 用 PS，否則用 PB。**只有這個分支**需要營收年增；年增未知只擋這個分支（`selection` 標 incomplete），不擋金融或正常 PE 的選尺。
3. 其他用 PE。
4. 近四季虧損的證據和當日官方 PE 互相矛盾時，標「資料衝突」，先核對 EPS 期間與來源，不挑方便的那一支。
5. 選出 PS 但 PS 的輸入不全，就顯示資料不足，**不退回 PB**。選出主尺不代表站牌一定算得出，站牌狀態另外判斷。
6. 基金、權證、ETF 等不適用三把尺，走 applicability，不硬算。

## 4. 窗口、分位與資料不足

- 窗口：截至 `resolvedAsOf`（含），往回取最近 **240 個有效公布倍數日**。官方「-」、0、0.00 不計；不取 `resolvedAsOf` 之後的資料。停牌或無效日只會讓窗口往前延伸，**不另加日曆年上限**。
- 分位：20／50／80，type 7 線性內插。沿用 `src/lib/valuationEngine.js` 既有的內插，抽成一個共用 helper，不複製第二份。
- 不繼承現行 PE > 500 截尾（`valuationEngine.js` 的 `PER_OUTLIER_CAP`）。只排除非有限值、非正值與「-」／0；來源異常另外隔離並計數。
- 資料不足的原因要分開報，不能混成一個：上市未滿一年（看官方上市日：TWSE「上市日期」、TPEx `DateOfListing`）、有效倍數不足 240、資料沒取得。這次取不足 240 就顯示資料不足，之後補齊可以恢復，不是永久判定。
- 往前延伸時，不能把「漏抓」當成「官方顯示 -」跳過去湊滿 240，否則會改變 STD 指定的那 240 天。PR-B 要證明查詢區間和原始回應完整；證明不了就算資料沒取得。
- 現在不加任何密度或連續缺口的數值門檻。要加的話，走 STD 修訂。PR-B 的 coverage 報告只做診斷。

## 5. 每股基本面

- **PE**：近四季實際 EPS，四季要連續，而且是 `resolvedAsOf` 當時已公告的。要標四季期別、來源與驗證狀態；沒驗證過的不能稱「近四季實際已核對」。
- **PB**：直接公布的最新一季每股淨值優先。沒有直接值時，才用同一天、同一價格基準的合格 PBR 反推，並標「反推值」、兩位小數 PBR 造成的誤差範圍。價格和 PBR 不是同一天就拒絕。不能把「權益 ÷ 最新股數」當成已驗證的來源，因為現行 `finmindFundamentalsMapper.js` 的權益欄混了好幾種口徑。
- **PS**：`PS_t = P_t ÷（t 當日已知的近 12 月營收 ÷ t 當日對應股數）`；站牌＝一年 PS 分位 × `resolvedAsOf` 已知的近 12 月每股營收。月營收依公告時間取（不用尚未公告的月份），要配對單位、幣別、股數與除權基準。營收要保留足夠的前置期：最早估值日也需要往前 12 個月，年增還要再往前 12 個月。不能只抓一年。
- **來源資格**：FinMind 的 PER／PBR 跟官方同口徑嗎？目前**未驗證**。PR-B 要做 cross-source qualification：在實際使用的 240 有效日窗口上逐日比對 FinMind 與官方，連缺值的對應方式一起封存成 receipt（股票清單、市場、欄位、日期範圍、來源與 adapter 版本、raw hash、qualifiedAt）。容差要先鎖定再比對，而且 PE 恰好 60 或剛超過 60 的選尺結果不能被容差吞掉。通過範圍以外的股票、市場或欄位，改用合格的官方來源；官方 adapter 還沒好就算資料不足。兩個 persona 的通過結果，不能自動套到新股票。

## 6. 參考點

- **同業**：人工名單（P4 擬、Codex 核，定稿後以 tracked config 進 P1，留版本、來源 repo、commit、hash 與增刪紀錄）。公司身分只看**正規化後的股票代號**：台股代號在上市／上櫃之間唯一，轉板（上櫃轉上市）也保留代號，所以市場只是屬性、不參與身分比對（2026-10-14 設計輪工程決議，起因是 PR-A 審查 R1–R4 連續四次在「市場＋代號」身分上漏網；以 #1407 官方名單快照查證沒有跨市場同代號反例）。同業資料結構與身分均可判讀、名單資格通過時，同一次評估裡同一正規化代號出現兩種市場，同業段回 `incomplete`／`market-conflict`，不猜哪個市場對、不影響站牌；名單資格、結構或身分無法判讀時，先回 `peer-data-unavailable`，不虛報有效家數。計算順序：依代號去重 → 排除自己 → 只留當日、同主尺、有限正值的同業 → 剩下至少 3 家才取**算術平均**。名單列了 3 家，不等於當天有 3 家有效。PS 同業用同業自己的同日價、已知營收與股數算。同業不足只讓同業參考顯示資料不足，不影響站牌，也不能拿別天或別把尺的數字補。
- **前瞻**：typed contract 要有 modelId／版本、預估四季、EPS 基準／asOf，前瞻本益比也要有自己的來源、期間與 asOf。P1 現在沒有自建預估模型，所以 `forward.status = not-modeled`，畫面不畫。不能用券商目標價倒推 EPS，也不能把單季 × 4 當成未來四季。
- **壓力測試**：只能用同一個合格的前瞻本益比 × 八折預估 EPS；沒有前瞻就沒有壓力測試。

## 7. 附註與畫面

- 殖利率和券商目標**只當附註**，放在參考列，保留各自的日期與來源資格（券商目標照 HOLDINGS LOCK 契約 9）。
- v1 數線只畫主尺三站、同業參考（有的話）、前瞻參考（有的話）與現價；**不畫券商 marker、不畫殖利率帶、不畫跨尺中位**（現行「三法中位」移除）。
- 只要有一把主尺的站牌就畫數線；拿掉現行「至少 2 個帶才顯示」的條件。
- 畫面契約見 HOLDINGS LOCK 契約 11、DRAWER-SPEC Section 6、DAILY LOCK KPI 契約（本 PR 一起修訂）。
- 首頁頭條「估值上緣」（`src/lib/dashboardHeadline.js`）判斷的是**券商目標參考**，不是高壓站。本批不改它的演算法，但**必須**在畫面上誠實補充「這是券商目標參考，不是高壓站」。改畫面文字前先補 DASHBOARD LOCK（可以另交一支只改 LOCK 的前置 PR），並在 PR-C 驗收這個 consumer。

## 8. 切換（只有一個權威）

- PR-A 只交純引擎與 fixture，**不接** `buildValuationSlice`、不新增公開欄位、不啟用第二個 writer，所以現有畫面不變。
- PR-B 接輸入與 qualification，也不提前公開第二個權威。
- PR-C 一次把所有正式 consumer 切到同一份 v1 result：持倉抽屜數線與附註、日報 KPI／print／ARIA、研究／日報／事件復盤的 prompt 與 evidence，以及版本化的 cache 讀寫。可以拆成 C1＋C2，但前提是小批次合併工具與它的決策（PR #1398，2026-10-13 開；寫本文時還沒合併，所以不是 main 上的權威）已經進 main，而且照它的規定用完整 integration head 一次合併；工具還沒進 main，就用單支完整的 PR-C。
- source 合併不代表 runtime 已同時切換。PR-C 另外驗 runtime：新舊 cache、切換時還在跑的請求、舊報告重播、回滾，都不能把舊口徑當成 v1。
- 舊 cache、舊報告、舊 prompt 成品標 legacy basis，不幫它補今天的 v1 asOf，也不重寫已發布的內容。
- E2（`src/lib/dataAdapters/finmindTargetsMapper.js` 把 25／50／75 寫進 targets）只停止新增；已存的 per-band 資料不刪，但要從估值、券商顯示與統計中隔離。要刪 mapper 檔案，另案並經跨模型複審（鐵律 17）。

## 9. PR 順序

**PR-0（本文＋LOCK 修訂）→ PR-A 純引擎 → PR-B 輸入與 qualification → 完整 PR-C → PR-D podcast 顯示**；PR-T 在 PR-0 之後可以提前做。v1 要等 PR-C 與 PR-D 的畫面都驗過才算完成；PR-A 的數學 fixture 綠燈不算完成。

| PR   | 範圍                                                                                                                               | 接受條件（摘要；全文見設計輪 Round 4）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A | 純引擎、共用 percentile helper、typed input／result、選尺、窗口、分項 status、finite guard                                         | §10 錨點按方法驗收；選尺邊界（金融虧損仍 PB、PS 缺輸入不降 PB、未知年增只擋該分支）；同業失敗不影響站牌；舊 consumer 輸出不變；新模組沒有網路、時鐘、storage 副作用                                                                                                                                                                                                                                                                                                                                                                                      |
| PR-B | 官方分類、直接／反推每股淨值、FinMind qualification、PS 的每日價＋營收＋股數時間線、同業 registry 與同日同尺 adapter、前瞻輸入契約 | TWSE／TPEx 原始欄位 fixture（含 17、KY 的 20、未知 identity）；跨日 PB 被拒；PS 單位、公告時間、股數變動的 witness；有效同業 3 家的邊界；沒有前瞻模型時是 not-modeled；走既有快取與 governor，不在頁面為每檔同業重抓                                                                                                                                                                                                                                                                                                                                     |
| PR-C | §8 的一次切換                                                                                                                      | 同一 fixture 在所有入口的 asOf、主尺、基準一致；舊 cache 和舊報告不能冒充 v1；單尺就畫線；沒有跨尺中位、殖利率帶、券商 marker 或新產生的假 targets；兩個 persona 在 375／1280 的真抽屜與日報；design-fidelity；Claude 獨立 mutation 與跨模型複審；首頁頭條補「券商目標參考，不是高壓站」說明（DASHBOARD LOCK 先行）；分項顯示的混合狀態（前瞻有模型但未合格、前瞻合格但壓力測試不足、同業有效家數未知、stations 不足但同業／前瞻有效）；`position` 邊界（每站剛低／相等／剛高、A=B、B=H、A=B=H、缺現價或非有限值）在日報 KPI、數線、讀屏、print 完全一致 |
| PR-D | P1 podcast 估值帶換成 v1 顯示                                                                                                      | fetcher 保留日期、來源與 PS 分母；離線跑 bootstrap→cron→renderer 的真 HTML，看得到 v1 三站與資料不足；parser 不吞新欄；同一封存輸入下 `scoreValue`／signal／trade_action 前後完全一致（評分仍用原本的 3 年／60 日供給，不因顯示改用 240 而縮減）                                                                                                                                                                                                                                                                                                         |
| PR-T | podcast-dashboard 過渡揭露（文案見 §11）                                                                                           | 真 renderer HTML 的 cell 與 legend 都看得到標示；`scripts/render-podcast-dashboard.mjs` 的表頭解析不能因此丟欄；不改行情、帶與評分；已發布的舊內容不重寫                                                                                                                                                                                                                                                                                                                                                                                                 |

## 10. 驗證錨點

STD §6 緯創 3231（評估日 2026-09-16）：窗口 2025-09-19～2026-09-16，共 240 天；PE 第 20／50／80 位置 **14.842／16.77／18.91** 倍；同業 7 家平均 **14.8586** 倍。這組數字是 STD owner 更正窗口後的版本，原件封存在 `/home/chenkuichen/app/jcv-courses/docs/specs/valuation-rulers/evidence/2026-10-14-wistron/`（`SHA256SUMS`、`compute.py`）。Claude 2026-10-14 用 `compute.py` 和 `statistics.quantiles(method='inclusive')` 各算一次，結果相同。

- expected 從 STD 原文取，不從引擎輸出取。比對順序：raw hash → 正規化後不重複的有效日期 → 240 窗口 → 全精度分位 → 基本面 → 最後才四捨五入。
- 調查時差異可以叫「對賬」；但 PR-A 驗收時，差異還沒歸因就是**沒有通過方法驗收**。如果證明 expected 本身錯了，要由 STD owner 留更正紀錄、封存新版，並經另一方複審後才更新。
- 這組錨點只涵蓋 PE；PB、PS、缺值、0、重複日期的邊界要各自另有 fixture。

## 11. P1 podcast 估值帶

- `scripts/podcast-cron.mjs` 呼叫 `scripts/lib/podcast-valuation.mjs`，產出「估值帶｜合理價｜近3年」欄。`deploy/systemd/jcv-podcast-snapshot.service` 會把含這一欄的頁面發布到 podcast-dashboard（這是 source 配置；正式機上實際有沒有在跑，本文沒有驗證）。這一欄用的是舊口徑：3 年、25／75、PS 不含股數。
- **PR-T 文案**：表頭從「估值帶」改為「估值帶（舊口徑，非 STANDARD-v1）」（仍以「估值帶」開頭，讓 parser 繼續認得）。legend 加一句「估值帶是舊口徑（近 3 年、25／75 分位），不是 STANDARD-v1 站牌，不能當站牌引用或口播。」
- PR-D 只換顯示；P1 的 `scoreValue`／signal／trade_action 演算法不在本批。評分要不要也套 v1，需要另外簽影響矩陣。
- P3 不使用這支程式，會在 P3 自己的 repo 依 STD 另寫。PR-D 上線後要通知 P3，讓他們更新編輯規則裡指向這一欄的那句話。

## 12. 不在本批

首頁頭條的演算法、`compute-valuations` cron 與 `/api/valuation` 的退役（主抽屜還靠它取得現價）、刪除舊的 `HoldingDrillPane`、改版 P1 評分模型、P3／P4 已發布的作品，以及任何正式排程操作。本文不授權刪除任何檔案。
