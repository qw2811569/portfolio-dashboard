# NAV / HEADER · 導覽與頁首 視覺契約 · LOCK

**Authority**: `src/lib/navigationTabs.js`（tab 集合）+ `src/components/Header.jsx`（導覽、頁首操作抽屜與桌面更多操作，契約 12）+ `src/components/common/CmdKPalette.jsx`／`src/hooks/useCmdK.js`（全局搜尋）+ `src/hooks/useIsMobile.js`（手機判定）+ `src/lib/appMessages.js`／`src/hooks/useMarketData.js`（頁首「同步狀態」的收盤價訊息與狀態行，契約 10）
**Last reconciled**: 2026-12-24(Thu) by Antigravity（契約 4 金額前補「帳面累積損益」標籤）；2026-12-23(Wed) by Claude（契約 4／4b：部分持股沒有當天報價時改為照印有報價的部分並標明涵蓋檔數，四頁共用 `src/lib/dayValuation.js`）；2026-10-25(Sun) by Codex（整合 #1543 同步狀態契約 10 與 #1544 D8 主槽契約 4／4b；兩者同時保留，非正式部署驗收）；2026-10-24(Sat) by Codex（D8 頁首主槽接線同源完整收盤損益、手機高度隨內容量測；僅契約 4／4b 的頁首範圍）；2026-10-24(Sat) by Codex（#881：新增契約 11 補齊細節導向持倉；本人已裁決，LOCK 先行，code 待本 LOCK 合併後另 PR）；2026-10-22(Thu) by Codex（#1416 UI：契約 10 的狀態行、確認框與通知接上同源價格證據；驗收入口 `check:header-price-sync`，不代表正式部署）；2026-10-24(Sat) by Codex（#1184：新增契約 12（R3 補複製備援焦點／沿用 OVERLAY fallback／模式結果範圍），依本人裁決鎖定桌面頁首「更多操作」與手機共用週報／備份動作；本輪只交 LOCK，待獨立 code PR 落地）；2026-10-17(Sat) by Codex（#1416 R5：以 merged main `215bf54076d5ba68ef38386eda9ac890d8f296be` 修正 R4 複審 F1–F4 與 N1–N3，釘確認框日期／scope、mutation 對應及 reject 注入點；待 Claude 複驗，仍為目標契約）；2026-10-14(Wed) by Claude（#1416：新增契約 10「同步狀態」說出收盤價是哪一天的、不把舊資料叫「今日」——**目標契約，待 UI PR 落地**）；2026-10-10(Sat) by Codex（#1057 PR-L：手機抽屜 close／底列 dismiss 與巢狀 CmdK focus 路由到 OVERLAY LOCK 候選，待另案 UI 落地）；2026-10-09 by Codex（#1049 Round 3 · 契約 4 R5：目前持倉按最近一次完整收盤價估值；移除歷史損益／零歷史判斷，補逐檔日期、收盤證據、完整價格保留與價格讀取生命週期的 producer 前置條件；契約 4／4b 仍為目標契約，待 producer 與 UI PR 落地）；2026-10-09(Fri) by Codex（#1055 PR-L：修正頁首操作抽屜的權威路由，新增契約 9 手機搜尋入口／CmdK close／focus——**目標契約，待本 LOCK 修訂合併後重做 UI**）；2026-10-05 by Claude（owner D8：契約 4／4b 改寫成頁首印這個組合的損益——**目標契約**，UI 由 PR #1049 rebase 後落地；依 Codex LOCK 複審 R2 補口徑、截至日、無數字狀態、overview 與手機規則）；2026-08-30 by Claude（D5 已還債：觀察股 / 事件追蹤 拿回分頁）
**#884 reconciliation**: 2026-10-24(Sat) · LOCK-only candidate，依本人裁決，導覽與頁首正式頁名統一「籌碼」；完整頁名／分析術語邊界與後續 code 驗收以 [CHIPS LOCK 契約 0](./CHIPS-PAGE-DESIGN-LOCK.md#契約-0--正式頁名籌碼884待後續-code-pr-落地) 為準。須先合併本 LOCK PR 才進 code PR；此修訂不代表 UI／gate 已完成。
**Test**: `tests/design-fidelity/nav.test.jsx`；契約 12 的真輸出驗收延用 `tests/e2e/weeklyExportLive.spec.mjs`

導覽是唯一「每個面板都會看到」的表面，所以它的契約不掛在任何單一頁的 LOCK 底下，獨立一份。

本檔區分**現況與待落地的目標契約**。原已知欠債：契約 4（D8 頁首已接同源損益／報酬率／收盤日；本 PR 僅完成頁首主槽）。另一筆（觀察股與事件追蹤沒有自己的分頁）已由 D5 的 PR 還掉，把對應的契約與測試**換掉**而不是旁邊加一條。欠債寫進 LOCK 不是為了合理化它，是為了讓還債的那個 PR 必須**刪掉**這裡的敘述——不刪就跟測試對不上。

契約 9 是 #1055 的另一筆待還欠債：本輪只修 LOCK，手機搜尋入口、真 close 與還焦尚未實作。既有 fidelity 綠燈不證明這筆債已還；退出條件與必須新增的失敗測試列在契約 9d。

契約 12 的 #1184 桌面週報／備份入口已接上共用動作與穩定匯入 input；三個 fidelity id 已登記，`weeklyExportLive.spec.mjs` desktop skip 已解除。實作後驗收以契約 12c 的測試與本機瀏覽器收據為準；fidelity 綠燈不單獨證明檔案輸出、正式部署或可合併。

再記欠債的時候，要同時寫出「哪一條測試會因為它沒還而紅」，否則這段敘述只是一份沒有 enforcement 的待辦清單。

---

## 必過的視覺契約

### 契約 1 · 單一 tab authority

**Source**: `src/lib/navigationTabs.js` `buildPortfolioTabs()`

導覽渲染的 key 與順序，**必須逐項等於** `buildPortfolioTabs()` 的輸出。今天是 9 個：

`dashboard` · `holdings` · `daily` · `research`（label 是「籌碼」）· `news` · `watchlist` · `events` · `trade` · `log`

`research` 的導覽與搜尋目的地頁名遵守 [CHIPS LOCK 契約 0](./CHIPS-PAGE-DESIGN-LOCK.md#契約-0--正式頁名籌碼884待後續-code-pr-落地)，與頁首、錯誤邊界共用 `CHIPS_NAV_LABEL`；本契約仍保留 `research` key。

**每一個可導覽的面板都必須有自己的 tab。** 有面板沒 tab ＝ 導覽只能借別人的高亮，
那就是契約 2 那個謊。`nav-every-panel-owns-a-tab` 斷言這份清單是空的。

**紅線**：

- 測試裡的 `TABS` 一律傳 `buildPortfolioTabs()` 的真輸出，**禁止**手寫一份 tab 陣列。手寫的清單只會證明「Header 照著我給的畫」，證明不了 builder 沒漂。
- `research` 這個 key 是相容性遺留（label 已換成「籌碼」）。改 key 之前先讀 `Header.jsx` 裡 `mobilePrimaryTabKeys` 的註解——PR #431/#432/#433 就是把 key 換成 `chips` 之後，手機導覽整條靜靜消失，使用者在 iPhone 上抓到的。
- 導覽只有 `buildPortfolioTabs()` 一份權威。`buildGroupedPortfolioTabs()`（四大類 + 子選單）與 owner D5 相反，且有 0 個 production 消費者，已在本 PR 刪除——任何「四個主 tab + 子導覽」的敘述都不是現況。
- 全局搜尋（`src/hooks/useCmdK.js`）的目的地清單**從 `buildPortfolioTabs()` 導出**，不得手抄。手抄的失效模式是靜默的：新增一個分頁而搜尋到不了它，兩邊各自看起來都正常。

### 契約 2 · 高亮指向使用者真的在的那一頁（債已還）

**Source**: `src/components/Header.jsx` `navActiveTab`

`navActiveTab` 就是 `tab` 本身，沒有轉譯。

2026-08-30 之前不是這樣：`watchlist` 與 `events` 有面板但沒有 tab，導覽把高亮
**借給**「情報」——使用者人在觀察股，導覽說他在情報。owner decision D5
（`docs/decisions/2026-08-29-redesign-owner-decisions.md`）把分頁還給它們，同一個
diff 裡刪掉 alias、刪掉那條「斷言借用高亮」的測試。

**紅線**：任何新面板都必須同時進 `buildPortfolioTabs()`。想再寫一次
`tab === 'x' ? 'y' : tab` 這種轉譯之前，先讀這一段——它已經被還過一次。

### 契約 3 · 手機底列是 5 + 溢位

**Source**: `Header.jsx` `mobilePrimaryTabKeys` / `mobileOverflowTabKeys`

手機底部導覽是**固定 6 欄** grid（`repeat(6, minmax(0, 1fr))`）：5 個主 tab + 1 個 `⋯`。其餘 tab 住在 `⋯` 打開的抽屜裡。

- 主列：`dashboard` `holdings` `daily` `research` `news`
- 溢位：`watchlist` `events` `trade` `log`

**紅線**：新增 tab 一律進**溢位**。塞進主列會讓第 6 欄被 `⋯` 佔走、第 6 個 tab 溢出 grid；而且 375px 寬除以 6 欄已經是每欄 ~58px，再切只會更小。這裡不是「看起來擠」的問題，是 grid 欄數是寫死的常數。

D5 加的兩個 tab 就是照這條走的：桌機看得到九個，手機主列不動，兩個新的進 `⋯` 抽屜。

**#1057 目標契約（待 UI PR）**：手機分頁抽屜 close／底列關閉層依 [OVERLAY LOCK 契約 3](./OVERLAY-DESIGN-LOCK.md#契約-3--關閉控制必須在可操作範圍內)：close 在分頁清單最後；抽屜開著時底列點擊只關目前抽屜、不導航、不開第二個 Header 抽屜，雙 Header 抽屜同開流程退場。NAV 契約 8 的選取後 current／底列 toggle 還焦不變。

### 契約 4 · 品牌列印的是活的數字（D8 頁首主槽已落地）

**Source**: `Header.jsx` `renderHeadlineMetric`；owner 2026-08-29 的裁定（D8）：

> 巨大頁名只是為了美觀而已，資訊的豐富度跟美觀一樣重要，如果這個沒有存在價值，
> 不如填充對使用者有用的資訊。

**實作**：Header 的 D8 主標題槽消費 `usePortfolioDerivedData` → `composeAppHeaderProps.portfolioHeadlineEnvelope` 的完整展示資料，不讀 legacy `displayedTotalPnl`／`displayedRetPct`。同一 renderer 服務兩斷點；目前上游 QS 認證政策停用時，沒有合格收盤證據就依下表顯示狀態，不從觀測價推定收盤。自然 App 的合成收盤證據測試不代表正式來源已獲認證。

**與契約 10 的整合界線**：D8 主槽描述目前持倉的完整收盤估值；同步狀態描述該次請求的代碼集合與結果，兩者各依同源 envelope 重驗 coverage，不用主槽可合計推定同步成功，也不用同步失敗抹去仍適用的完整估值。同步確認框、狀態行與通知繼續依契約 10 揭露資料日與結果。

**當天報價的共用算法（2026-12-23）**：頁首、首頁、持倉頁與後台總覽的總市值、總損益與單日損益只有一個算法，`src/lib/dayValuation.js`。它逐檔看報價自己的日期（`asOf`）：和這包報價的交易日相同才算「有當天報價」；只有存檔價、較舊的報價、或只有昨收參考價的持股都不算。沒有當天報價的持股**不進任何合計**，但一定要被數出來。

- 有任何一檔有當天報價，而且那一天已收盤（同步時間在該日 13:30 以後）時，頁首照印有報價部分的金額、報酬率與截至日。有持股被排除時，桌機與手機都多一行 `[data-testid="header-portfolio-pnl-coverage"]`，逐字「17/20 檔有報價，3 檔沒算在裡面」；沒有排除時不印這一行。
- 盤中或還沒收盤的報價不進頁首；此時退回上一份完整收盤價格，再沒有才依下面的狀態表。
- `portfolio-context-label`、`portfolio-select` 與組合管理清單的數字也來自同一個算法；有排除時同樣附上未計入的檔數。
- 多組合合計把各組合的有報價部分相加，日期相同才合計，涵蓋檔數一起相加；某一組完全沒有報價時，它的持股全數算進未計入檔數。
- 本段取代本契約與契約 4b 內「部分持股沒有報價就不合計」的舊規則；舊規則讓一檔權證沒成交就整頁空白，同時別的頁面卻把舊存檔價當成今天的價格。

**持倉衝突口徑**：QD `selected.status='confirmed'` 的本機持倉，在雲端／本機首次同步尚待本人裁決時仍是可核對的目前本機持倉；主槽可用其成本／股數與完整認證收盤價估值，頁面既有衝突 banner 必須保留，不將它宣稱為已採用／已同步雲端的組合。主畫面 witness 使用本機／雲端相同資料，衝突行為另列案例驗，不以衝突情境代替一般載入驗收。

**口徑與分格**（Codex LOCK 複審 R2 M1）：單組合模式顯示 activePortfolioId 所屬的**目前持倉按最近一次完整收盤價估值的未實現損益金額與報酬率**（`displayedTotalPnl`／`displayedRetPct`），不是單日今日損益。總格 `[data-testid="header-portfolio-pnl"]`；金額格前附同屏標籤「帳面累積損益」（`[data-testid="header-portfolio-pnl-label"]`），與今日損益明確區隔；金額格 `header-portfolio-pnl-money`、報酬率格 `header-portfolio-pnl-percent`、截至日 `header-portfolio-pnl-asof`。產品名「持倉看板」降成旁邊的小 caps 標籤（`[data-testid="header-product-name"]`）；「V2」是純裝飾，刪掉。組合名稱、金額、報酬率與截至日必須屬同一展示範圍；切組合讀取中不得把舊組合數字放在新組合名下。

**兩欄的涵蓋集合不同**（Codex R1 D8-F2 原句）：金額是目前持倉的累積未實現損益；百分比是有成本持倉的累積報酬率（costedPnl / costBasis），不作 total-return／HPI／單日績效主張。兩欄涵蓋集合不同時，桌機同屏揭露「報酬率不含 N 檔零成本持股」，N 由同源 coverage 提供；成本未確認的排除數亦以「報酬率不含 N 檔成本未確認持股」揭露；不得因百分比基礎不足就丟棄已知完整金額。`hasIncompleteReturnBasis` 與 `zeroCostCount` 須隨展示資料傳遞；混合有成本／零成本、金額正而百分比負的案例納入逐格 oracle，分別驗數值、各自色彩及排除揭露。（canonical producer `src/lib/holdingDisplayMetrics.js` 已明定這個差異：一筆成本 100／現價 90、一筆成本 0／現價 20，得到金額 +10、報酬率 −10%、`hasIncompleteReturnBasis = true`。）

**格式與取色**：金額用 `formatSignedMoney`、報酬率用 `formatSignedPct`；報酬率輸入是百分點（5 代表 +5.00%）。每個數值**依自己顯示捨入後的符號**取色：正與零用 `C.up`（品牌主橘），負用 `C.down`（`--negative` 深灰），不可用的欄位用 `C.textSec`；不得把 `null` 當正值、不得用一欄的符號替另一欄上色。禁止紅色、`var(--danger)` 與紅綠對比（`UI-UX-SPEC.md` 全域 palette、首頁契約 2）；頁首負值不是首頁 recap 的 `C.ctaSoft`。已知且完整的零可以印 `+$0`／`+0.00%`；未知、非有限或不完整的數字不得以預設零代替。

**估值基礎（R5）**：採用目前已完成 hydration 的持倉成本、股數與資料版本，按最近一次能覆蓋目前持倉的完整收盤價格集合重算；不讀過去組合的損益值，也不從 aggregate snapshot 反推歷史成本。加碼、賣出後使用新持倉與已驗證的收盤價格，口徑是「目前持倉按 M/D 收盤價估值」，不是「M/D 當時持倉的損益」；已實現損益不在此數字內。空價格快取不代表零歷史，頁首沒有「零歷史損益」分支。

**截至日（R5）**（M2）：任何頁首數值都附同屏可見的 `header-portfolio-pnl-asof`，透過共用 `<AsOfLabel>` 印「截至 M/D 收盤」；`resolvedTradingDay`、`isFallback`（與可得的 `fallbackLag`）取自與數字**同一份**完整收盤價格 envelope，不取 client today／載入時鐘。手機可另起一行，不得只放 tooltip 或螢幕閱讀器、也不得用首頁別處的日期代替。每一檔**被算進合計**的持倉都須有合法價格與同一個逐檔 `asOf`；沒有的不算進合計並計入未涵蓋檔數；僅有全域 `marketDate`、同步 `status: 'success'`、不在 `failedCodes` 或 `missingPriceCount = 0` 都不能證明同日完整收盤。盤中、冷啟動與強制同步也須驗收盤證據，不把即時 `z`／最高 `h`／開盤 `o`／昨收參考 `y` 自動視為該列日期的收盤價。

本輪不要求走訪歷史組合損益序列；全站盤後契約 R1／R2 仍有效。若新同步為 partial／failed，且 producer 保留的上一份完整收盤價格仍能覆蓋**目前**持倉，使用目前持倉重算；價格日期落後共用 resolver 的最新應有完整收盤日時才標 fallback，若已是該收盤日則仍可為 fresh，本次更新失敗另行揭露，不能由嘗試狀態推斷估值新鮮度。若新持股沒有當天報價，它不進合計並計入未涵蓋檔數。partial 合併快取本身不得冒充完整資料，所以有排除時必須同屏印涵蓋檔數；一檔當天報價都沒有時不印合計數字、不標單一截至日。`fresh` 代表同日完整且命中共用 resolver 的最新應有完整收盤日，`fallback` 代表已驗證完整但日期落後；日期不足以核對新鮮度時不宣稱 fresh。收盤日與 fallback 判斷由共用 resolver 決定，落後兩個以上交易日依共用 `fallbackLag` 文案。與首頁 hero 同組合同一完整收盤來源時兩處收盤日與 fallback 判斷一致，但損益期間各按自己的口徑；來源日期不同時不得複製 hero 的日期。「完整」還須由上游逐欄 coverage 判定（`hasIncompletePnl`／`missingPriceCount`／`missingCostCount`），不能只看 `Number.isFinite`。

**producer 前置條件（R5）**：由 main 的 QP 價格證據與 QD 持倉讀取 producer 提供；本 UI 沿用，以下為必須維持的來源不變式：

- `src/lib/marketSyncRuntime.js` 的 `extractQuotesFromTwsePayload` 必須為每一筆價格保留經 `normalizeTradingDayKey` 正規化的 `quote.asOf`，以及可核對的 `quote.source`／`quote.priceKind`（只有已驗證收盤才為 `close`）；TWSE 的 `item.d` 只證明列的日期，不能單獨證明所選價格是收盤。`src/lib/marketQuoteFallback.js` 的 `fetchMarketQuotesWithDegradedFallback` 與 `src/lib/officialCloseOverlay.js` 的 `buildOfficialCloseQuotes` 亦須在建立／覆蓋／救回報價時提供該價格自己的日期與收盤證據，不能保留被替換價格的舊日期。
- `src/lib/market.js` 的 `normalizeMarketPriceCache` 必須保留以上逐檔欄位；舊快取缺日期或收盤證據時視為未驗證，不以全域日期補上。`buildPostCloseSyncMeta` 必須核對本次請求集合、實際報價集合及逐檔日期／收盤證據；缺報價、異日或非收盤不能因 `failedCodes` 為空而升級成完整成功。
- `src/hooks/useMarketData.js` 的 `persistMarketPriceState` 必須保留獨立於 partial 合併結果的可持久化完整價格 envelope（例如 `lastComplete`，含來源日、逐檔價格證據與資料版本／同步識別），partial／failed 不覆寫它；cache 與 sync 分開持久化後須核對識別，不能把兩次同步拼成完整證據。最新嘗試的失敗狀態與已保留完整價格的可用性分開傳遞。
- `useMarketData.priceRead` 以實際報價讀取開始／結束提供 render-reactive 的 requestId／generation／requestedCodes／status，與 `priceEvidence` 一起傳給持倉 readings。silent 冷啟動、手動與強制同步皆使用此路徑；gate 略過或 serverToday ping 不假裝成價格讀取。讀取成功、partial、failed 或 reject 都會退出 loading。同步結果與估值可用性分開，完整價格仍適用時優先保留數字。
- `src/hooks/usePortfolioDerivedData.js`／`src/hooks/useAppRuntimeComposer.header.js` 提供同源展示 envelope：綁定展示範圍、portfolioId／成分 id、目前 holdings 版本、price envelope 版本、money、percent、截至日、fallback、讀取結果及兩欄各自 coverage。發布前按**目前展示持倉**再核對逐檔覆蓋；同步開始時的 `trackedCodes` 不是同步結束後的目前持倉保證。價格集合不必來自同一個 holdings 版本，只要目前全持股覆蓋、同日收盤證據與新鮮度皆通過便可重用；計算結果與 coverage 則必須屬於目前展示 scope／holdings 版本。持倉內的 stored price 或 `value / qty` 不能補成已驗證收盤證據。

**展示資料的來源（R5）**（D8-F1）：Header 只消費上述 producer／composer 的展示 envelope；overview 同時提供各成分的同源日期與完整性，Header 不從全域 `marketDate`、`lastUpdate` 或 hero 日期自行補證。UI PR 須從自然載入／切換入口驗延遲、失敗、沿用完整價格重算、同步途中換持倉與 overview 異日／不完整；props fixture 只證明 renderer，不能替代接線完成驗收。（已接線：`portfolioHeadlineEnvelope`；舊 `shadow` 保留相容用途，不供 Header 讀值。）

**沒有數字時（R5）**（M3）：狀態不得只由數值 `null` 推斷，依下列順序判定同一份展示範圍；適用的完整價格須重新核對目前持倉與逐欄 coverage：

| 已確定的事實                                                                                                          | 頁首顯示                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 持倉讀取已完成、確認目前沒有持倉                                                                                      | 目前沒有持倉                                                                                                                                        |
| 持倉讀取已完成、目前持倉至少一檔有當天報價且該日已收盤（或可由上一份完整收盤價格估值）                                | 有報價部分的數值；有排除時附涵蓋檔數＋該價格集合截至日；依價格日期標 fresh／fallback；本次同步 partial／failed 另揭露更新失敗，**不**用下面任何一句 |
| hydration／切組合持倉讀取進行中（既有價格不能代替目前持倉確認），或持倉已確認但價格讀取進行中、且沒有適用完整價格集合 | 正在讀取組合資料（讀取結束或失敗後不得停留）                                                                                                        |
| 持倉讀取或價格同步已失敗、且沒有適用完整價格資料                                                                      | 無法讀取組合損益                                                                                                                                    |
| 讀取已完成且有持倉，但沒有任何一檔有當天報價（或該日還沒收盤），且沒有適用完整價格集合                                | 持股收盤價尚未完整確認，暫不合計（不印合計數字、不標單一截至日）                                                                                    |
| 兩欄都不可用、又不是以上任一種（例如成本資料不足）                                                                    | 目前無法核對組合損益                                                                                                                                |

每一欄獨立判定：金額有效而報酬率不可計算（例如全部是零成本持股、成本基礎為零）時保留金額，桌機百分比格顯示「—」並有可讀說明「報酬率無法計算」；金額不可用而百分比有效時，桌機金額格顯示「—」及「損益金額無法計算」，可保留百分比。部分持股沒有當天報價時，金額與報酬率都只算有報價的那幾檔，並同屏印涵蓋檔數；不得只印數字不說少了幾檔。以上無數字狀態不虛構零或今日日期；未完成 hydration 的空陣列不代表沒有持倉。

**overview（多組合合計）（R5）**（M5）：overview 的 `displayedTotalPnl`／`displayedRetPct` 是多組合合計，頁首標示「多組合合計」，不得用單一組合名。每一成分均使用**目前**持倉與上述共用算法；各成分收盤日**相同**時，印有報價部分的合計數字、共同截至日與合計涵蓋檔數；全部零成本等百分比基礎不足，不得丟棄完整金額。沿用已保留完整價格的成分也須核對目前持倉，不取過去組合損益值。收盤日不一致時不印合計數字，顯示「各組合資料日期不一，無法合計」；所有成分都沒有當天報價時顯示「有組合資料不完整，無法合計」，不得任選一天（包括 hero 的日期）標成共同截至日。

**紅線**：

- 這個槽不得再變回常數；不得以取不到的數字冒充 `+$0`；不得用有效的一欄遮掩另一欄不完整。

### 契約 4b · 手機頁首只印金額，路由名可以截斷（D8 頁首主槽已落地）

**Source**: `Header.jsx` `renderHeadlineMetric({ compact, moneyOnly })`

同一支 renderer 服務兩個斷點。桌機印「金額 · 報酬率 · 截至日」；**手機只印金額與截至日**（`moneyOnly`），因為窄螢幕放不下兩個數字而不擠掉導覽。手機判定沿用 `useIsMobile` 的 `MOBILE_MEDIA_QUERY`：`(max-width: 768px), (pointer: coarse) and (max-height: 500px)`。

**紅線**（M4）：

- 兩個斷點共用**一支** renderer，均消費契約 4 R5 的同源 envelope，各欄位的可用性各自判定；部分持股沒有當天報價時，兩者都印同一個涵蓋檔數；一檔當天報價都沒有時，兩者都顯示「持股收盤價尚未完整確認，暫不合計」，不附單一截至日。分岔過一次的後果是：桌機讀到了數字、手機還在印常數，而那是 owner 每天真正在看的那一台。
- 手機金額格只准輸出**金額數值**或契約 4 明定的非數值狀態；沒有可用金額時**不得**以報酬率代替——僅報酬率可用時手機顯示「損益金額無法計算」，不印百分比。
- 手機優先讓路由名（`[data-testid="header-mobile-route-label"]`）省略號截斷；金額與截至日可改為獨立行。完整金額仍長於可用寬度時，允許金額字串換行（必要時在數字串內換行），保留全部正負號、貨幣符號與數字——不使用省略號、裁切、`font-size: 0`、隱藏或百分比替換；版位自然增高，不得與組合切換器、其他 controls、sticky UI 重疊，不得令頁面橫向溢出。若日後改採 compact 單位，要先另定數值 domain、換算／捨入、單位與取得完整金額的方法再重審。
- 「看得見」由 layout engine 說了算：rect、computed style、文字 range、hit-test、遮蔽與重疊、溢出一律在真瀏覽器裡、以完整數字與日期的實際字形範圍驗（`tests/e2e/headerPnlVisible.spec.mjs`）；JSDOM 的 source assertion 只是快速補充（`fontSize: 0` 曾讓 68/68 全綠而使用者什麼都看不到）。
- 這兩條只到 D8 的**頁首那一片**。D8 的其餘面板不在這裡，不得宣稱 D8 整條已完成。

**退出條件**（M6；沿用 2026-08-30 版並補 oracle）：落地的 UI PR 必須用 `nav-brand-row-carries-live-numbers` **取代** `nav-brand-row-carries-no-information`（不是在旁邊加一條）；「兩組不同數值 render 結果不同」只是其中一個斷言。測試還須依本契約**逐格**比對 money／percent／as-of 與狀態、組合切換（含讀取延遲時不錯配）、色彩 token，以預先寫死的 expected 字串驗（不從被測 renderer／formatter 的輸出再產生 expected）；真瀏覽器在支援的手機（375、390、768、coarse pointer 844×390）與桌機（769 fine pointer、1280）條件驗全文實際可見、無遮蔽重疊、無橫溢。最小案例矩陣：分格與格式（正／負）、真零與捨入（`-0.004` 不染負色）、各欄獨立（金額有／百分比無、反之）、混合有成本／零成本（金額正、百分比負，揭露「報酬率不含 N 檔零成本持股」）、自然入口（非 props fixture）的讀取延遲／失敗／沿用完整價格重算／同步途中新增持股、非數值與部分值（`null`／`undefined`／`NaN`／`Infinity`／缺成本缺價）、persona 與切換（「我」與示範乙各自數值與日期）、freshness（本次失敗但上一份完整價格仍適用（最新日保持 fresh、舊日標 fallback，均揭露失敗）、partial 後全敗、逐檔異日或日期缺失、冷啟動／強制同步不得接受盤中價、非首頁各分頁、落後 ≥ 2 交易日）、空價格快取且有持倉／無持倉／讀取中／失敗、冷啟動價格讀取中（持倉已確認且沒有適用完整價格集合：先顯示「正在讀取組合資料」；結束後完整且 coverage 合格則顯示數字與同源截至日，partial／非收盤且仍無適用完整集合則顯示「持股收盤價尚未完整確認，暫不合計」，失敗／reject 且仍無適用完整集合則顯示「無法讀取組合損益」；以上無數字分支均不標單一截至日；gate 略過／只有 serverToday ping 不得停留讀取中；已有適用完整集合時，同步中與結束後仍優先保留完整欄位數字，partial／failed 另揭露更新失敗）、目前成本／股數變更後按完整收盤價重算（不混入已實現損益）、overview 同日與異日／成分不完整／完整金額但百分比無基礎。契約 4／4b 修好與 UI／e2e 落地是不同的完成條件。

### 契約 5 · 徽章掛在擁有它的那一頁（債已還）

`holdingAlertCount` 掛「持倉」，`pendingEventsTodayCount` 掛「事件追蹤」，
**「情報」不吃任何徽章**——它兩半都不擁有。

2026-08-30 之前是把兩者相加成 `urgentCount` 整包掛在「情報」上。D5 把事件分成
獨立分頁之後，這個錯置就不再只是「怪」，而是**明確的錯路標**：數字叫使用者去
一個東西不在那裡的頁面。兩個 count 在 `usePortfolioDerivedData` 本來就是分開的
變數，只有輸出時才相加，所以拆開不需要新的計算。

`urgentCount`（總和）保留，給真的要「今天總共幾件事」的表面用；**它不得再被當成
單一分頁的徽章**。

**紅線**：新增分頁時，徽章要問「這個數字的東西在哪一頁」，不是「哪個分頁有空位」。

### 契約 6 · 手機溢位是推導的，不是第三份清單

`mobileOverflowTabKeys` = builder 的輸出減去主列五個，不手寫。

手寫版存在時，把 `events` 從清單裡刪掉會讓那個分頁在手機上**完全不可達**，而
46 個測試全綠。契約 3 的 drawer 測試現在會打開抽屜、逐項比對 exact order。

### 契約 7 · 全局搜尋的目的地由 canonical tab 推導

CmdK 的 event 結果導向 `events`，不是 `news`；`open-events` / `open-watchlist`
是獨立指令。把 event 導回情報等於從第二個入口重建契約 2 那個謊——而且那個
mutation 曾經穿過 523 個測試。

### 契約 8 · 藏在 ⋯ 後面的目的地仍要說得出來

手機底列只放五個，其餘進 `⋯`。當**目前所在的頁面**是被藏起來的那幾個之一：

- 抽屜關著 → `⋯` 是底列**唯一**帶 `aria-current="page"` 的控制項，且 accessible
  name 帶目的地（`更多，目前：事件`）
- 抽屜開著 → current 交還給那個 exact item，`⋯` 放掉
- 選完之後 → focus 回到仍在 DOM 裡的 `⋯`

**為什麼是契約**：D5 把兩個目的地移進溢位，直接造出「底列沒有任何 current、
focus 掉到 `BODY`」的狀態——使用者到了新頁面，鍵盤位置消失，而底列宣稱他不在
任何地方。那不是裝飾性的 a11y 加分，是這個改動自己造的錯態。

### 契約 9 · 頁首操作抽屜與 CmdK 在手機上可開、可關、可還焦（目標契約，待 UI PR 落地）

**Source**: `Header.jsx`（頁首操作抽屜）／`CmdKPalette.jsx`／`useCmdK.js`；#1055 討論 Round 1／Round 2 的先 LOCK 後 code 與 UI 決定。本 LOCK 自己負責這兩個表面的搜尋入口、開關生命週期及 focus，不再路由到 `DRAWER-SPEC.md`（那份只規範個股持倉詳情）。

**現況（2026-10-09(Fri)，main `3b00f4de`）**：頁首操作抽屜沒有搜尋項；手機沒有搜尋 FAB，CmdK 沒有真 close，卻提示「可用 Esc 關閉」。Palette／useCmdK 仍用 width-only 判斷，還焦 ref 指向手機不渲染的 FAB。以下是待 #1055 重做的目標，不是本 PR-L 已交付的 UI。

#### 9a · 手機判定與入口

- Header、Palette、useCmdK 與還焦目標判定共用 canonical `useIsMobile()`（`src/hooks/useIsMobile.js`），不得複製 width-only query。canonical `MOBILE_MEDIA_QUERY` 是 `(max-width: 768px), (pointer: coarse) and (max-height: 500px)`；375×812 與 coarse-pointer 844×390 都是手機，769px fine-pointer 是桌機。旋轉／resize 即時更新同一判定；搜尋開著時保留 open 與已輸入 query，不以關閉重開避過轉場。
- **入口在頁首 `⋯` 操作抽屜的第一個可操作項**，排在刷新、提醒、週報、備份與組合 controls 之前；抽屜標題「更多操作」可在它上面。搜尋按鈕 `[data-testid="header-mobile-search"]` 顯示「搜尋」，`type="button"`、`aria-label="開啟全局搜尋"`、`aria-haspopup="dialog"`，實際可點區至少 44×44 CSS px。搜尋是操作，不新增 tab、不移進底列溢位分頁。
- 頁首觸發鈕是 `[data-testid="header-mobile-overflow-toggle"]`，可見 `⋯`、`aria-label="開啟更多操作"`，`aria-expanded` 反映操作抽屜開關、`aria-controls="header-mobile-actions-drawer"` 指向該抽屜。它與底列 `[data-testid="mobile-tabs-more-toggle"]`／`mobile-tabs-drawer` 是不同表面；契約 3／6／8 的分頁順序與 current 不變。
- 點「搜尋」關閉操作抽屜、開啟 CmdK `role="dialog"`（accessible name「全局搜尋」），focus 交給 `role="combobox"`、accessible name「搜尋內容」的 input。操作抽屜的延遲還焦須在這次交接取消，不得在搜尋已開啟後把 input focus 拉回頁首。穩定後操作抽屜已卸載，只有搜尋面板在前景；保留原本 query 重置與目的地執行行為。
- 手機維持無 `.cmd-k-fab`；桌機原 FAB 的位置、尺寸、accessible name 與開啟行為不變，`⌘K`／`Ctrl+K` 開關與鍵盤搜尋操作不變。搜尋目的地仍依契約 1／7 從 `buildPortfolioTabs()` 推導，event 導向 `events`。

**#1057 目標契約（待 UI PR）**：更多操作抽屜的 close／底列關閉層依 [OVERLAY LOCK 契約 3](./OVERLAY-DESIGN-LOCK.md#契約-3--關閉控制必須在可操作範圍內)。搜尋與 close 同列，搜尋在左、close 在右，DOM／Tab／視覺順序都是搜尋 → 關閉；搜尋仍是第一個可操作項，不在搜尋上面的標題列放 close。抽屜初始焦點是 `header-mobile-search`。

#### 9b · 手機真 close 與關閉路徑

- `[data-testid="cmd-k-close"]` 是手機面板右上方的**真 button**，可見關閉圖示 `×`、`type="button"`、`aria-label="關閉全局搜尋"`；至少 44×44 CSS px 的實際可點區，不能只把圖示畫成 44px。位於面板頂部獨立區域，不壓住輸入欄；頂部與 close 不隨結果區捲走，含橫向手機、安全區與軟鍵盤縮小可見 viewport 時都可達。Tab／Shift+Tab 可在 input、close 與其他可聚焦 controls 間移動，close 用 Enter／Space 可觸發。
- 手機引導文案為「點一下結果即可跳轉」，不顯示「可用 Esc 關閉」或其他 Esc 關閉提示。硬體鍵盤的 Escape 支援保留；桌機原鍵盤提示不變。
- 點 close、Escape、點面板外 backdrop 都關閉同一 CmdK 狀態且只關閉一次；點面板內部不視為 backdrop。各取消路徑套用同一 9c 還焦規則，不自動重開操作抽屜。結果選取／快捷鍵切換沿用原搜尋行為，面板關閉後仍須還焦到有效目標；結果導航本來要求的路由與捲動不改。

#### 9c · 關閉後回到當下有效的觸發點

- 未跨模式的桌機流程沿用現行 `fabRef` 還焦（含從 FAB 或 `⌘K` 開啟）。手機關閉後 focus 回**當下仍在 DOM、可見且 enabled** 的頁首 `[data-testid="header-mobile-overflow-toggle"]`，不是已卸載的搜尋項、手機不存在的 FAB 或底列分頁 `⋯`。
- 搜尋開啟期間跨手機／桌機模式時，以**關閉當下 canonical 模式**優先：手機 → 頁首操作 toggle；桌機 → 已重新渲染的 `.cmd-k-fab`。不能把開啟時 capture 的 node 當成仍有效的 target。
- 在 React 關閉 render、浮層解除與焦點生命週期完成時重新取得最新 ref，檢查 connected／visible／enabled；commit 本身不保證可還焦。允許暫時卸載造成的 BODY 焦點，但穩定後 `document.activeElement` 必須等於目標，不能以 BODY 算成功。沿用有界重試（最多 20 個 animation frames）；到上限目標仍無效或 focus 仍在 BODY，該流程驗收失敗，不改用底列 toggle 或任意 control 冒充成功。
- 重試只在焦點仍遺失時繼續；使用者已移到其他有效控制項，或搜尋快速重新開啟時，取消舊還焦工作，不得搶焦。取消搜尋還焦不造成頁面跳捲動（`preventScroll` 或等效）；不重排原有搜尋結果導航捲動。

**#1057 巢狀例外（待 UI PR）**：搜尋關閉的 render／effects 穩定後重新取得當下 owner，持倉／情報 parent owner 仍存在時，不論取消／執行結果，不論手機／桌機／跨模式，回 parent scope 開搜尋前的有效 control，失效則回 parent dialog container（`tabIndex=-1`）；parent 仍開、背景仍隔離，不還給 scope 外的 FAB／頁首 toggle。parent 因原導航生命週期卸載後才走本節通常還焦規則。本 fix 不因搜尋執行結果額外關 parent 或改寫結果導向／捲動；同頁結果維持 parent，背景結果效果等原 parent 關閉才可見。詳見 [OVERLAY LOCK 自然入口矩陣](./OVERLAY-DESIGN-LOCK.md#ui-pr-驗收矩陣與退出條件本-pr-l-不執行修補)。無 parent modal 時本節 FAB／手機 toggle／跨模式規則不變。

#### 9d · 驗收 oracle 與退出條件

以下是 **#1055 UI PR 必交的證據**；本 PR-L 不新增 UI／測試，既有 `tests/design-fidelity/nav.test.jsx` 綠燈僅作回歸。

| 條件                                              | 自然入口與預期結果                                                                                                                                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 375×812、手機；844×390、coarse pointer 橫向手機   | 從實際頁首 `header-mobile-overflow-toggle` 開操作抽屜；第一個可操作項是 `header-mobile-search`「搜尋」，可見且可點、無 FAB。點它後抽屜卸載、CmdK input 穩定取得 focus；輸入 query 後右上 close 仍可見可點、沒有 Esc 提示。    |
| 上述兩種手機，各自重開驗 close／Escape／backdrop  | 真 pointer 點 close、鍵盤 Escape、點 backdrop 各關閉 CmdK；面板內點擊不關閉。關閉生命週期穩定後 focus 是最新頁首操作 toggle、抽屜未重開、取消路徑 scroll position 不變。鍵盤 Tab／Shift+Tab 可達 close，Enter／Space 可關閉。 |
| 桌機對照：769px fine pointer、1280px fine pointer | FAB 與 `⌘K` 都能開啟、input 取得 focus；既有提示與搜尋／結果導航不變，關閉仍回 FAB。沒有手機操作抽屜搜尋項。                                                                                                                  |
| 搜尋開著跨模式                                    | 手機開啟 → 769px fine-pointer 關閉回 FAB；桌機開啟 → 375×812 關閉回頁首 toggle；coarse 844px 寬在高度 500／501px 兩側驗模式切換。切換時 open／query 保留，關閉目標依 9c，不能還到 detached／hidden node。                     |

**可見／hit-test oracle**：上述兩種手機的真瀏覽器 layout 驗搜尋按鈕、input、close 與還焦 toggle 的 bounding rect／computed style；完整「搜尋」文字與 close 圖示的實際字形可見，非零尺寸、不裁切、不橫溢、不互相重疊或被其他層遮蔽。兩個按鈕 rect 至少 44×44 CSS px 且在可見 viewport 內；以按鈕可點區中央的 `elementFromPoint` 命中它或其 descendant，再用真 pointer click 證明行為。結果清單捲動、軟鍵盤出現後 close 仍在可見區可 hit-test；Playwright 模擬尺寸不冒充實體軟鍵盤驗收。JSDOM、source assertion 或 screenshot 單獨不證明 hit-test／focus。

**退出條件**：UI 支在本 LOCK 修訂合併後依新 main rebase 重做，新增 nav／CmdK fidelity 的入口順序、標籤／aria、close、交接／還焦與 canonical breakpoint 斷言，並接入真瀏覽器自然入口流程（遵守當時 CI step budget）。四類 mutation 分別移除手機搜尋入口、移除 close、將手機還焦錯接 `fabRef`、把 Palette 或 useCmdK 任一處恢復 width-only；各須讓對應行為測試紅，width-only 必由 coarse 844×390 的完整流程抓到。交接與還焦須觀察穩定後及後續 frame，避免一瞬間對焦成功卻被抽屜回調覆寫。完成上述證據後才能更新本節現況與欠債文字；不能沿用舊 #1055 綠燈宣稱債已還。#1057 background inert／共用焦點 scope 路由到 OVERLAY-DESIGN-LOCK.md；本契約只定手機 close／底列 dismiss／巢狀搜尋還焦的接點。#1049 損益及其他 UI 不擴入本契約。

### 契約 10 · 「同步狀態」說得出收盤價是哪一天的，不把舊資料叫「今日」

**Source**: #1416；盤後新鮮度決策 R3／R5／R6（`docs/decisions/2026-06-14-post-close-data-freshness-contract.md`，R6 原文：「不可把舊資料假裝成今天的新鮮資料」）；本 LOCK 契約 4 R5 的完整價格 envelope 與 targetSession。

**表面**（main `6aa70599` 的位置；行號會漂，以符號為準）：

- 頁首操作抽屜「同步狀態」區塊（`Header.jsx:1751`，只在 `isMobile && !isCanonicalCaptureMode && isMobileActionsOpen` 時渲染，`:1647`）：`savedLabel`（`:447`）、`[data-testid="header-price-sync-meta"]`（`:615`）、`[data-testid="header-last-update-meta"]`（`:626`）。**桌機目前沒有可見的同步狀態區**，本契約不宣稱它存在。
- 兩個 live region `header-saved-status`、`header-price-sync-status`（`:647` 起）；桌機（`:1941`）與手機（`:2085`）都掛，屬本契約範圍。
- 文字來源：`src/lib/appMessages.js` 的 `APP_TOAST_MESSAGES.priceSync*`（`:140–153`）與確認框 `APP_DIALOG_MESSAGES.priceSyncAlreadySynced`（`:78`），由 `src/hooks/useMarketData.js` 經 `flashSaved`／`notifySaved` 與 `requestConfirmation` 送出（含 `:544` 取消後的 `priceSyncUseCache`）。
- 狀態行：`priceSyncStatusLabel`／`priceSyncStatusTone`／`activePriceSyncAt` 由 `useMarketData.js:587` 起產生，經 `useAppRuntimeCoreLifecycle.js` → `useAppRuntime.js` → `useAppRuntimeHeaderProps.js` → `useAppRuntimeComposer.header.js` → `AppShellFrame.jsx` 交給 Header；`usePortfolioDerivedData.js:1403` 另有一份帶日期的同名值，沒有接到 Header。
- 不屬本 class：週報複製／下載、備份、財報等共用 `saved` 槽的通知只描述操作，不宣稱價格新鮮度；Header 不得因為 `saved` 是共用槽就替它們補收盤日。

語法型 discovery（base `6aa70599`，範圍 `src`；不宣稱全站其他語意已排除）：

```sh
git grep -n '今日收盤價\|今日已嘗試' 6aa70599 -- src
git grep -n -E 'priceSync[A-Z]|priceSyncStatusLabel|savedLabel|priceSyncMeta|priceSyncAnnouncement' 6aa70599 -- src
git grep -n -E 'flashSaved|notifySaved|weeklyReportCopied|weeklyReportDownloaded' 6aa70599 -- src/hooks src/lib/appMessages.js
```

第一條的輸出（其餘兩條的完整輸出由 UI PR 附在鐵律 11 的 DISCOVERY 欄）：

```
src/lib/appMessages.js:83:        `今日收盤價已同步（${timeLabel} 抓取）。\n\n` +
src/lib/appMessages.js:142:  priceSyncAlreadyAttempted: '⚠️ 今日已嘗試同步收盤價，沿用既有快取',
src/lib/appMessages.js:143:  priceSyncAlreadyDone: '✅ 今日收盤價已同步，避免重複抓取',
src/lib/appMessages.js:146:  priceSyncFailedKeepCache: '⚠️ 今日收盤價同步失敗，沿用既有快取',
src/lib/appMessages.js:152:    return `✅ 今日收盤價已同步（${totalCount} 檔）`
```

**實作**：`useMarketData` 在價格讀取 settled 時保留同一 requestId／generation 的狀態、requestedCodes、rows、coverage 與 settledAt；通知由 shared task 的本次結果建立，逐 manual subscriber 發送。`buildPriceSyncPresentation` 依選中 scope 重驗完整包，狀態行與確認框共用資料日。Header 的 loading 來自價格讀取生命週期；讀取中保留上一次 settled 可見文字，reload 不保留「部分價格較新」。原 `usePortfolioDerivedData` 的同名 producer 已移除。`activePriceSyncAt` 保留既有 hook API 相容，Header 不再消費或另加時間。

**分工（R3）**：通知（`saved`）只說「這一次操作發生了什麼」，**不帶日期**、不說「今日收盤價」、不說「最新」；狀態行是**唯一**說「目前用的是哪一天的收盤價」的地方。手機「同步狀態」區塊裡兩者上下相鄰；桌機只有兩個 live region，兩個都會公告。

**規則**：

1. **資料日只來自完整價格 envelope**：狀態行的收盤價日期 `{d}`，取自與所描述集合同源、逐檔同日且為收盤價（`priceKind === 'close'`）的完整價格 envelope，共用契約 4 R5 的權威（`src/lib/priceEnvelope.js` 的 `priceCoverage`／`reconcilePriceEnvelope`／`selectCompletePrices`），不另造第二份價格權威。所描述的集合是**規則 2 選中的那一次結果所要求的全部代碼**：狀態、代碼集合、settled 時間與結果綁同一個 requestId／generation——用本次 live `priceRead` 時就用它的 `requestedCodes`，沒有 live 結果才用持久化 `latestAttempt.requestedCodes`；再以 `selectCompletePrices(record, 該集合)` 按這個集合重驗選包，reload 後依新的持久化 context 重選；估值描述目前持倉，兩者的 coverage 不得混用。`{d}` 說的是「要求的每一檔都有的那份完整收盤價」，不代表列表每一檔都是這一天；逐檔日期由持倉 LOCK 負責。partial／failed 不以合併快取的全域 `marketDate` 當統一日期。`normalizeTradingDayKey`（`src/lib/datetime.js`）與共用日期格式（`<AsOfLabel>` 的 `formatAsOfMonthDay`；`src/lib` 需要時把純函式搬到 `src/lib`、`AsOfLabel` 改 import，不得複製第二份）只做正規化與顯示，不增加來源證據。不得用 `new Date()`、`todayStorageDate()`、`syncedAt`、`lastUpdate` 或 sync 的全域 `marketDate` 充當資料日。
2. **狀態行**：`header-price-sync-meta` 與 settled 時的 `header-price-sync-status` 印同一字串 `{狀態} {M/D HH:MM} · {日期段}{後綴}{較新}`：
   - `{狀態}`：`已同步`／`部分成功`／`同步失敗`／`未同步`。來源優先序與契約 4 R5 相同（`portfolioHeadlineEnvelope.js` 的 `priceOutcome`）：本次執行中已 settled 的非 idle `priceRead` 優先（包含「讀到了但寫入失敗」），否則用持久化的 `latestAttempt`，都沒有則 `未同步`；不得因為舊的持久化成功把這次失敗顯示成 `已同步`。讀取進行中不改寫可見狀態行（見規則 5）。
   - `{M/D HH:MM}`：上一項結果的 settled 時間，用 `formatTaipeiMonthDayClock`（`src/lib/datetime.js`，臺北時區，一律帶日期）；沒有時間就省略，前後不留多餘空白；不得用 UTC ISO 字串切片。
   - `{日期段}`：有規則 1 的完整包時為 `收盤價截至 {d}`；沒有完整包、但有未驗證的既有價格時為 `收盤價日期尚未確認`；完全沒有任何價格資料（R4 的真正零歷史）時為 `尚無收盤價資料`。「有沒有完整包」與「有沒有可沿用的價格」是兩個獨立判斷。
   - `{後綴}`：targetSession 與契約 4 R5 共用同一個日曆＋盤後時段權威（現有 `headlineTargetSession`，`src/lib/portfolioHeadlineEnvelope.js`，盤後門檻是 `src/constants.js` 的 `POST_CLOSE_SYNC_MINUTES`；需要抽成共用時只搬一份）。`{d}` 早於 targetSession 時接 `formatFallbackSuffix(computeTradingDayLag({d}, targetSession))`（與 `<AsOfLabel>` 同一字串來源；lag 1 為 ` · 停在前一交易日`，lag≥2 為 ` · 資料停在 N 個交易日前`），不得傳原始的非交易日 `serverToday`；不早於則無後綴。日期或 targetSession 不足時不加後綴也不宣稱 fresh。
   - `{較新}`：規則 2 選中的那一次結果裡，有任何價格列的日期晚於 `{d}`（partial 取得的較新子集合、混日成功、盤中參考價）時接 ` · 部分價格較新`，否則省略。它只描述**這一次**取得的價格；之後失敗或 reload 時不再出現，不掃其他 scope 或歷史，缺／非法日期的列不參與比較。
   - `priceSyncStatusLabel` 只能有一個 producer：`useMarketData` 與 `usePortfolioDerivedData` 的同名值保留一份，另一份刪除或改 import 同一純函式。`header-last-update-meta`（「更新 HH:MM」）不變，不得充當資料日。
3. **通知 canonical 文案**：依序判斷，先符合者為準——(1) task reject（不論讀取前或讀取後）；(2) 這次有真的發出價格讀取 → 依該次 settled 結果（寫入失敗算 failed）；(3) 沒有讀取 → 依共用 gate 決定層的 reason，加上同源的前次狀態對應到下表。頁首「同步收盤價」按鈕保留 #1415 的 `shouldForceRepair || shouldForceManualRefresh`：本表有 A、B 持倉時，13:35 門檻前／休市、同日已同步確認後、舊 stamp 的 repair 都是 **forced**；取消走取消列。forced 可以穿透 session gate；手動不受 silent budget veto，但仍預留 attempt。已有 task 時先 join：真讀取共用結果；no-attempt 才執行自己的 forced intent；reject 不再遞迴。表中 (3) 的手動通知用 `syncPostClosePrices({ silent: false, force: false })` subscriber 驗，不能冒充頁首點擊；silent no-op 沒有通知。`src` 內不再出現「今日收盤價」。

| 路徑       | 條件                                                                        | 文案                                                                                                        |
| ---------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| reject     | task reject（讀取前或讀取後）                                               | `❌ 收盤價同步失敗，請稍後再試`（原 `priceSyncFailedRetry`，不變；讀取前 reject 不捏造新的讀取結果）        |
| 有讀取     | 本次 attempt `success` 且本次 attempt 自己 `valuationComplete`              | `✅ 收盤價已同步（{n} 檔）`（`{n}`＝去重後要求代碼數）                                                      |
| 有讀取     | `success` 但本次 attempt 非 `valuationComplete`（混日、盤中參考價、缺日期） | `⚠️ 已取得 {n} 檔價格，但還不是同一天的完整收盤價`                                                          |
| 有讀取     | `partial`                                                                   | `⚠️ 收盤價部分同步（{ok}/{total} 檔）`（`{ok}`＝本次有效價格列數，`{total}`＝要求代碼數，不用合併快取筆數） |
| 有讀取     | `failed`                                                                    | `⚠️ 收盤價同步失敗`                                                                                         |
| 沒讀取     | gate reason＝盤前                                                           | `⚠️ 收盤價僅在台北時間 13:35 後同步`（不變）                                                                |
| 沒讀取     | gate reason＝共用日曆非交易日                                               | `⚠️ 非交易日，本次未重新抓取`                                                                               |
| 沒讀取     | gate reason `already-synced`，且同源前次狀態為 failed                       | `⚠️ 今日已嘗試同步收盤價，本次未重新抓取`                                                                   |
| 沒讀取     | gate reason `already-synced`，且同源前次狀態為 success 或 partial           | `ℹ️ 今天已執行過同步，本次未重新抓取`                                                                       |
| 沒讀取     | 沒有追蹤代碼                                                                | `⚠️ 目前沒有可同步的股票代碼`（不變）                                                                       |
| 沒讀取     | 上表以外的 gate reason（例如 evidence／backoff 類）                         | `ℹ️ 本次未重新抓取`                                                                                         |
| 確認框取消 | 規則 4 定義的同 scope 有完整收盤包                                          | `✅ 使用既有收盤價快取`（不變）                                                                             |
| 確認框取消 | 沒有完整收盤包                                                              | `✅ 使用既有價格快取（收盤價日期尚未確認）`                                                                 |

4. **確認框**：「同 scope」固定為確認框開啟前，規則 1 依規則 2 選中結果的 `requestedCodes`，與當時狀態行同源；不是確認後將重抓的代碼集合，取消通知也沿用這個 scope。有完整收盤包時，標題 `收盤價已同步`（不變）、內文第一段 `收盤價已同步（截至 {d}）。`；即使最近一次 attempt failed，這個標題與第一段仍描述選中的既有完整包，最近一次失敗由狀態行表達（第 10b 列）。沒有完整包時改用中性的標題 `價格快取已存在`、內文第一段 `價格快取已存在（收盤價日期尚未確認）。`，不得說「收盤價已同步」；第二段「確認後會強制重新抓取最新收盤價；取消則繼續使用既有快取。」不變。`{d}` 與狀態行同源；不再印抓取時間，避免把另一次嘗試的時間放進這包的括號。
5. **可見文字與 live region**：settled 時 `savedLabel` 與 `header-saved-status`、`header-price-sync-meta` 與 `header-price-sync-status` 各自是同一個字串。價格讀取進行中（以實際價格讀取生命週期 `priceRead` 判定，自動與手動都算，不能只看 `refreshing`），`header-price-sync-status` 可公告「同步中…」（唯一例外）；可見狀態行此時仍顯示上一次 settled 的結果與日期。`saved` 是另一個通知 channel，不代替價格 metadata，也不替週報、備份等非價格通知補日期。
6. **與 #1415 對齊**：UI PR 以 #1415 合併後的新 main 為 base。通知文案與日期證據在共享 task result 產生，並綁定同一次價格選擇，不在 await 之後從 stale React state 再讀。保留 #1415 的行為：每個手動 subscriber 的 deliver 通知、silent 不通知、手動加入進行中的 silent task 也拿得到回饋、reject 回饋、no-attempt 的 forced intent；對外的同步 API 仍回 cache。只在同源的 message builder／status producer 加日期與 coverage，不恢復舊的「task 內依 silent 直接 notify」，不改 #1415 的 attempt budget。

**驗收 oracle**（18 主列；UI PR 必交，下列為目標 expected，文件 gate 不證明 UI 已落地）：

行為 base 固定為 merged main `215bf54076d5ba68ef38386eda9ac890d8f296be`（#1447／#1415／#1414）。forced、budget、join 依 `src/hooks/useMarketData.js:393–587,681–739`，不是舊 worktree。live `priceRead` 已帶 `settledAt`／結果 rows，shared task result 依本次 outcome／gate reason／scope／coverage 建立文案；下表 expected 由 `tests/design-fidelity/nav-sync-status.test.jsx` 驗證，完整 runtime 接線由 `nav-sync-runtime.test.jsx` 驗證。

渲染前提：每列先驗 Header 經自然入口 mounted；手機列真的點開頁首 `⋯`，讓 `isMobile && !isCanonicalCaptureMode && isMobileActionsOpen` 成立。可見同步區用 `getByTestId` ＋ `toBeVisible`，斷言非空且**整串等於** expected；live region 驗 DOM 存在、`role="status"`、`aria-live="polite"` 與整串 text。桌機分別驗兩個 live region，桌機沒有可見同步區。另以真 producer → CoreLifecycle → Runtime → composer → Header 的自然入口證明接線。非 forced API 子案例必標 producer 測試，不冒充 Header 點擊。手動每個 subscriber 各一次通知，silent 零次；每列另斷言邏輯價格讀取的次數、requestedCodes／requestId／generation，HTTP 可含分批／fallback／official overlay，serverToday ping 不算價格讀取。

共同 fixture：要求代碼 A＝2330、B＝2317，有 A、B 持倉與合法 legacy 價格（8a 除外）；完整包指 certified 合成收盤列（`tests/fixtures/price-envelope.js`），不是把 legacy 價升成 close。expected 寫死常數，不由 actual formatter／resolver 反推。完整日期都為 2026 年／Asia/Taipei；下表每列時鐘同時是觸發與 settled 時間（刻意阻塞的 join 子案例另述），不跨門檻；`POST_CLOSE_SYNC_MINUTES`＝815（13:35）。10:00 的「門檻前」是本程式 `before-close`，不是尚未開盤。除另述，每列重設 storage、無既有 task、預算空且 `priceRetryPolicy.enabled=false`；隔離其他自動來源，先完成表中指定的載入，settled／reload 觀察到下一個 task 前。舊包以外無更新完整 latestAttempt／lastVerifiedCandidate，serverToday 不晚於該列時鐘的日期。共用日曆 2026-10-09(Fri)、2026-10-10(Sat) 休市；targetSession 於 2026-10-12(Mon) 13:35 前為 2026-10-08(Thu)，當日門檻後為 2026-10-12(Mon)，2026-10-13(Tue) 門檻後為當日。後綴由此 targetSession 判斷，不由讀取成功判斷。

| #   | fixture／入口與讀取（臺北時鐘）                                                                                                                                                                                                                                                                                    | 通知（silent 不通知）                                                                       | 狀態行（可見＝settled live）                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2026-10-11(Sun) 10:00；快取缺 A、B；頁首 forced 讀取 1 次，A、B 回 2026-10-08(Thu) 收盤列                                                                                                                                                                                                                          | `✅ 收盤價已同步（2 檔）`                                                                   | `已同步 10/11 10:00 · 收盤價截至 10/8`                                                                                                                  |
| 2   | 2026-10-12(Mon) 10:00 門檻前；持久化 success settled 2026-10-11(Sun) 10:00、完整包 2026-10-08(Thu)；載入只 ping，不讀價；再點頁首 forced 讀取 1 次，仍回 A、B 的 2026-10-08(Thu) 收盤列                                                                                                                            | `✅ 收盤價已同步（2 檔）`                                                                   | 載入／讀取中可見：`已同步 10/11 10:00 · 收盤價截至 10/8`；settled：`已同步 10/12 10:00 · 收盤價截至 10/8`；兩者均無後綴                                 |
| 3   | 2026-10-12(Mon) 14:00；頁首 forced 讀取 1 次，A、B 回 2026-10-08(Thu) 收盤列                                                                                                                                                                                                                                       | `✅ 收盤價已同步（2 檔）`                                                                   | `已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日`                                                                                                 |
| 4a  | 2026-10-09(Fri) 14:00 平日休市；完整包與 legacy stamp 2026-10-07(Wed)、success settled 2026-10-07(Wed) 14:00，涵蓋 A、B；頁首 forced 讀取 1 次，回 A、B 的 2026-10-08(Thu) 收盤列                                                                                                                                  | `✅ 收盤價已同步（2 檔）`                                                                   | `已同步 10/9 14:00 · 收盤價截至 10/8`（targetSession 同日，無後綴）                                                                                     |
| 4b  | 同 4a 的舊包／stamp／時鐘；只載入 `silent:true, force:false`，無 evidenceRetry、預算可用、無 join、A、B legacy 價皆在；`market.js` 共用日曆 gate 回 market-closed，僅可 ping、零價格讀取                                                                                                                           | 無通知                                                                                      | `已同步 10/7 14:00 · 收盤價截至 10/7 · 停在前一交易日`                                                                                                  |
| 5   | 2026-10-13(Tue) 14:00；完整包 2026-10-08(Thu)；頁首 forced 讀取 1 次，無有效列，settled failed                                                                                                                                                                                                                     | `⚠️ 收盤價同步失敗`                                                                         | `同步失敗 10/13 14:00 · 收盤價截至 10/8 · 資料停在 2 個交易日前`                                                                                        |
| 6   | 2026-10-12(Mon) 14:00；完整包 2026-10-08(Thu) 涵蓋 A、B；頁首 forced 讀取 1 次，A 回 2026-10-12(Mon) 收盤列、B 失敗；legacy 全域 marketDate 合併後為 2026-10-12(Mon)                                                                                                                                               | `⚠️ 收盤價部分同步（1/2 檔）`                                                               | `部分成功 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新`                                                                                |
| 7a  | 同 6 的時鐘與完整包；頁首 forced 讀取 1 次，A 回 2026-10-12(Mon)、B 回 2026-10-08(Thu) 收盤列，兩列都有效但混日                                                                                                                                                                                                    | `⚠️ 已取得 2 檔價格，但還不是同一天的完整收盤價`                                            | `已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新`                                                                                  |
| 7b  | 同 7a，但 A、B 都回 2026-10-12(Mon) 盤中參考列（非收盤）；forced 讀取 1 次                                                                                                                                                                                                                                         | `⚠️ 已取得 2 檔價格，但還不是同一天的完整收盤價`                                            | `已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新`                                                                                  |
| 8a  | 2026-10-12(Mon) 14:00；無任何價格資料；頁首 forced 讀取 1 次，settled failed                                                                                                                                                                                                                                       | `⚠️ 收盤價同步失敗`                                                                         | `同步失敗 10/12 14:00 · 尚無收盤價資料`                                                                                                                 |
| 8b  | 同 8a，但有 A、B legacy 價、無完整包；頁首 forced 讀取 1 次，settled failed                                                                                                                                                                                                                                        | `⚠️ 收盤價同步失敗`                                                                         | `同步失敗 10/12 14:00 · 收盤價日期尚未確認`                                                                                                             |
| 9   | 2026-10-12(Mon) 14:30；完整包及 legacy stamp 2026-10-12(Mon)，success settled 當日 14:00；頁首 → 確認框 → 取消，無讀取                                                                                                                                                                                             | 第一段 `收盤價已同步（截至 10/12）。`；取消後 `✅ 使用既有收盤價快取`                       | `已同步 10/12 14:00 · 收盤價截至 10/12`（無後綴）                                                                                                       |
| 10a | 同 9；頁首 → 確認框 → 確認，forced 讀取 1 次，A、B 回 2026-10-12(Mon) 收盤列                                                                                                                                                                                                                                       | `✅ 收盤價已同步（2 檔）`                                                                   | `已同步 10/12 14:30 · 收盤價截至 10/12`（無後綴）                                                                                                       |
| 10b | 2026-10-12(Mon) 14:30；完整包 2026-10-08(Thu)；legacy stamp 2026-10-12(Mon)、failed settled 當日 14:29，legacy A、B 價皆存在；窗口起 14:20、lastAttemptAt 14:29、attempts＝4；頁首確認後 forced 仍預留 attempt 並讀取 1 次，settled failed                                                                         | 確認框標題 `收盤價已同步`、第一段 `收盤價已同步（截至 10/8）。`；讀取後 `⚠️ 收盤價同步失敗` | `同步失敗 10/12 14:30 · 收盤價截至 10/8 · 停在前一交易日`                                                                                               |
| 11a | 2026-10-12(Mon) 14:00；舊完整包 2026-10-08(Thu)、success settled 2026-10-11(Sun) 10:00；silent 真讀取進行中，頁首 forced 加入；共享的 1 次讀取回 A、B 的 2026-10-12(Mon) 收盤列                                                                                                                                    | 每個手動 subscriber：`✅ 收盤價已同步（2 檔）`；silent 無通知                               | loading live＝`同步中…`，可見＝`已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日`；settled＝`已同步 10/12 14:00 · 收盤價截至 10/12`                |
| 11b | 2026-10-12(Mon) 10:00 門檻前；舊完整包／legacy stamp 2026-10-08(Thu)、success settled 2026-10-11(Sun) 10:00，A、B legacy 價皆在；silent 非 forced 的 before-close no-attempt 只 ping，頁首 forced 加入；ping settle 後必再讀取 1 次，回 A、B 的 2026-10-08(Thu) 收盤列                                             | `✅ 收盤價已同步（2 檔）`；ping 本身不通知                                                  | ping 中可見與 live＝`已同步 10/11 10:00 · 收盤價截至 10/8`；真讀取 live＝`同步中…`、可見仍同前；settled＝`已同步 10/12 10:00 · 收盤價截至 10/8`，無後綴 |
| 12  | 2026-10-12(Mon) 14:30；舊持久化 success settled 當日 14:00、完整包及 legacy stamp 2026-10-12(Mon)；頁首確認後 forced 讀取 1 次，寫入 envelope 失敗；主案例舊／新 scope 均 A、B；另必跑下文 A→A/B 異 scope 子案例                                                                                                   | `⚠️ 收盤價同步失敗`                                                                         | 主案例當次＝`同步失敗 10/12 14:30 · 收盤價截至 10/12`；reload＝`已同步 10/12 14:00 · 收盤價截至 10/12`；均無後綴                                        |
| 13  | 2026-10-12(Mon) 14:00 載入；lastComplete 2026-10-08(Thu) 涵蓋 A、B，latestAttempt failed settled 當日 13:50、無列，無 lastVerifiedCandidate；legacy marketDate＝2026-10-12(Mon)、failed；窗口起 13:50、lastAttemptAt 13:59、attempts＝4；silent 非 forced，只 ping、無價格讀取；自動 retry 觀察到 backoff 尚未到期 | 無通知                                                                                      | `同步失敗 10/12 13:50 · 收盤價截至 10/8 · 停在前一交易日`                                                                                               |

**主列的必要子案例（仍屬上述 18 列，不可用主案例成功取代）**：

- **第 2 列 gate**：同舊包與時鐘，直接呼叫非 forced `syncPostClosePrices({silent:false, force:false})`，不點頁首；有 A、B legacy 價且無 cold-start gap，僅可 ping、零價格讀取。reason＝`before-close`，通知 `⚠️ 收盤價僅在台北時間 13:35 後同步`；狀態整串 `已同步 10/11 10:00 · 收盤價截至 10/8`，無後綴。
- **第 4b 列非 forced 通知／週末對照**：同 4b 平日休市 fixture，直接呼叫非 forced `syncPostClosePrices({silent:false,force:false})`，不點頁首；零讀價、reason＝`market-closed`，通知 `⚠️ 非交易日，本次未重新抓取`，狀態 `已同步 10/7 14:00 · 收盤價截至 10/7 · 停在前一交易日`。另改時鐘為 2026-10-10(Sat) 14:00，silent 非 forced 仍只 ping、零讀價、無通知、同整串。入口必讀完整 import：`useMarketData.js:25–37` → `market.js:9–13` 的日曆 wrapper → `datetime.js:403–424`；不能只看 datetime 的週末判定而推論平日休市會讀取。
- **第 10a 列 gate／join**：同日 legacy success／partial 的兩份獨立 fixture，settled 2026-10-12(Mon) 14:00，均保留 A、B 完整包 2026-10-12(Mon)；partial 本次 rows 僅 A、同日，無較新提示。retry policy disabled。非 forced manual subscriber（含在 serverToday ping 尚未 settle 前加入 silent task、`force:false`）零讀價，gate reason 都是 `already-synced`，通知均 `ℹ️ 今天已執行過同步，本次未重新抓取`；狀態分別為 `已同步 10/12 14:00 · 收盤價截至 10/12`／`部分成功 10/12 14:00 · 收盤價截至 10/12`，無後綴。
- **第 10b 列 reason 分流**：同主列舊包／failed stamp，非 forced manual subscriber 才是 `already-synced`＋同源 failed，零讀價，通知 `⚠️ 今日已嘗試同步收盤價，本次未重新抓取`；狀態 `同步失敗 10/12 14:29 · 收盤價截至 10/8 · 停在前一交易日`。另重設 legacy stamp 為 2026-10-08(Thu)（排除 already-synced），保留 14:20／14:29／4 次窗口；silent 非 forced 被 budget `backoff` 擋下，無通知、無讀價；在該 task promise settle 前加入 `silent:false,force:false` 的 subscriber，通知 `ℹ️ 本次未重新抓取`，狀態仍是上述 failed 整串。這是預算 no-op，不能冒充 already-synced；加入者若 `force:true` 必重跑讀取。窗口預算不是全天用完，14:00 的窗口到 14:30 已到期，不能再以它拒絕本次操作。
- **第 11a 列 partial／failed／reject**：沿用主列的舊包與 2026-10-12(Mon) 14:00 時鐘、共享 1 次讀取。partial（A 當日 close、B 失敗）通知 `⚠️ 收盤價部分同步（1/2 檔）`，整串 `部分成功 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新`；failed（無有效列、正常 resolve）通知 `⚠️ 收盤價同步失敗`，整串 `同步失敗 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日`；讀取開始後，在 `fetchPostCloseQuotes` 內 await 的 `fetchMarketQuotesWithDegradedFallback` 價格讀取 promise 邊界注入 reject（首次 settle 前，非 settle 後的拒絕），通知 `❌ 收盤價同步失敗，請稍後再試`，整串同 failed、讀取 lifecycle 已退出。各手動 subscriber 各一次、silent 零次，不重抓；reject 與正常 failed 不混用。讀取開始前 reject（載入完成後，對 legacy `MARKET_PRICE_SYNC_KEY` 的 `localStorage.getItem` 邊界注入 throw，仍使用真 `readStorageValue`；其 getItem 呼叫在 JSON parse 的 try 外；不是 JSON 解析失敗，也不宣稱這是自然發生的狀態），可由 manual forced 或非 forced API 觸發，零價格讀取、零新 reservation，通知仍 `❌ 收盤價同步失敗，請稍後再試`；前後 snapshot 的 requestId／generation／scope／settledAt 都不改，整串仍 `已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日`，不得出現「同步中…」或改成新的 failed 時間。silent 讀前 reject 無通知；自動 retry 回 `task-rejected-before-fetch`，不得零延遲循環。讀前 task 同步 throw 時不硬造可加入的 join 時窗。
- **第 13 列 torn fixture**：預算 `lastAttemptAt` 為 2026-10-12(Mon) 13:59，durable `latestAttempt.settledAt` 為同日 13:50，是刻意合成的兩份記錄不同步狀態；不得為了對齊時間而改掉窗口／backoff 前提。
- **第 11b 列可達前提**：必須先 block 真 `refreshCachedServerTodaySignal` 的 ping，manual 在未 settle 時加入；無 cold-start gap 且 retry policy disabled。merged 的 silent＋enabled＋`evidence-*` 會在 `useMarketData.js:445–451` 直接返回，不能拿它製造 ping。驗 ping 不啟動 priceRead／不預留價格 attempt，後續 forced 真讀取才產生新 identity／loading 與一筆 reservation。
- **第 12 列 H3 異 scope**：舊 durable latestAttempt／lastComplete／lastVerifiedCandidate 最多只含 A，success settled 2026-10-12(Mon) 14:00、來源同日；legacy A、B 價都存在，legacy stamp 固定 2026-10-12(Mon)。確認框開啟前無 live 結果，規則 2 選中 durable latestAttempt，其 `requestedCodes` 僅 A，按規則 4 的同 scope 選到 A-only 完整包；必出現確認框，標題 `收盤價已同步`、第一段 `收盤價已同步（截至 10/12）。`。確認後新 forced 要求 A、B，讀取回空列並在 14:30 寫 envelope 失敗，live failed scope A、B；無其他完整 A、B 候選。通知 `⚠️ 收盤價同步失敗`；當次整串 `同步失敗 10/12 14:30 · 收盤價日期尚未確認`，無日期與後綴；以 live A、B 選包必為 null，不能拿舊 A-only 包背書。reload 在任何新讀取前依 durable A scope，整串 `已同步 10/12 14:00 · 收盤價截至 10/12`，不是宣稱 A、B 已完整；無 reload 通知。另固定 reload 後仍以 A、B 選包必為 null。主案例與異 scope 案都要驗 live outcome／requestedCodes／settledAt／rows 同 requestId／generation，不從舊 durable 補欄位。
- **第 9 列無完整包確認／取消**：legacy A、B 價存在且 stamp 2026-10-12(Mon)，latestAttempt success settled 當日 14:00、rows 缺日期／close 證據，沒有其他完整候選；頁首會先確認。標題 `價格快取已存在`，第一段 `價格快取已存在（收盤價日期尚未確認）。`，取消通知 `✅ 使用既有價格快取（收盤價日期尚未確認）`；無讀取，狀態 `已同步 10/12 14:00 · 收盤價日期尚未確認`，無後綴。

**mutation**（每條都要記錄 patch、指令、實際失敗的 test／assertion、還原後綠；依鐵律 11 由另一方複驗，並接一支可重跑的 `check:*` gate；接線類 claim 另附鐵律 16 自然入口 witness）：

- 全部成功的通知改回「今日收盤價已同步」→ 第 1 列通知紅。
- 資料日改用裝置今天（`todayStorageDate()`）→ 第 1、2 列紅（裝置日 10/11、10/12 ≠ 10/8）。
- 資料日改用舊式全域 `marketDate` → 第 6、13 列紅（10/12 ≠ 10/8）。第 1 列的全域日期本來就等於 10/8，不要求它抓這種污染。
- 確認框 `{d}` 改用 legacy 全域 `marketDate` 或 `syncedAt` 的日期 → 第 10b 確認框第一段紅（錯印 10/12，expected 為 `收盤價已同步（截至 10/8）。`）。
- 狀態行去掉日期段 → 第 1–8b 列狀態行紅（patch 必須打在自然入口實際消費的欄位，不得改 dead producer）。
- 把 `market.js` gate 的共用日曆判定改成只看週末 → 第 4b 平日休市（啟動價格讀取）紅；第 4a forced 本來就讀取，不要求它抓到通知差異。只把 targetSession 日曆改成只看週末、保留真 `computeTradingDayLag` → 第 4a 狀態後綴紅（2026-10-09(Fri) 錯當 target，多出 ` · 停在前一交易日`）；第 4b 不要求紅：lag 雖由 1 變 0，`formatFallbackSuffix(0)` 仍是相同的單日後綴。這是 target resolver 的單一變異，不把 lag 日曆一起改掉。
- 刪掉可見 meta、`savedLabel` 或任一 live region → 存在／可見性斷言紅；`saved` 在有非空通知的手動列驗，不用 silent 的空 region 自證。
- 同步時間只印 `HH:MM` → 第 2 的載入／settled、4a、13 列紅。
- 拿掉 ` · 部分價格較新` → 第 6、7a、7b 列紅。
- 盤前把今天當 targetSession → 第 2 列紅（多出後綴）；lag≥2 印成「停在前一交易日」→ 第 5 列紅。
- 零歷史印成「日期尚未確認」或「沿用」→ 第 8a 列紅；狀態改用持久化 attempt 蓋過本次失敗的 `priceRead` → 第 12 主列紅；選包 scope 偷換成 durable A → 第 12 異 scope 子案例紅。
- 把頁首 forced 退成非 forced → 第 2／10a／10b 的讀取、通知與 settled 時間紅。
- 讓 manual 受 silent 預算 veto → 只要求第 10b 紅（backoff 300000 ms，原手動仍預留第 5 次 attempt 並讀取）；第 2／10a 預算空，不要求它們抓這條。
- 刪掉 no-attempt join 的 forced 遞迴 → 第 11b 紅；把 notify 放回 shared task 或吞 reject → 第 11a 每個 subscriber 的通知次數／字串紅。
- 把讀前 reject 改寫成新的 failed outcome／loading／settledAt → 第 11a 讀前 snapshot 與整串紅；把 budget backoff 當成 already-synced failed → 第 10b reason 分流的中性通知紅。

**回歸入口**：`npm run check:header-price-sync`（接 `verify:local:static`）在 UTC 時區跑完整 UI／自然入口測試，並釘 `git grep -n "今日收盤價" -- src` 為 0 筆。依鐵律 11，UI PR 開工前填五欄，本節表面清單與上表是 SURFACES 與 BOUNDARY_MATRIX 的起點，不能只抄；#1415 若新增上表以外的 gate reason，走「上表以外」那一列，要給專屬文案須先改本 LOCK。

### 契約 11 · 「查看補齊細節」到持倉頁看逐檔缺件（#881 · 目標契約）

**Source**：[本人 2026-10-24(Sat) 裁決](https://github.com/qw2811569/portfolio-dashboard/issues/881#issuecomment-6382604489)：

> 「查看補齊細節」改成打開持倉頁並列出缺哪些資料；先改 LOCK 再改 code。

**現況與分包**：merged main `89584ededadc300446eaaec849abc59ed0084430` 的 `useAppRuntime.js`／`buildHeaderWorkflowCue` 仍導向 `research`，預覽只取前 6 筆；`usePortfolioPanelsContextComposer.js` 的 `actionableRefreshRows` 只按目標價 missing／failed 篩選，沒有完整財報缺件判定。本 LOCK 是第一包，只訂契約，尚未實作。第二包 code 須在本 LOCK 合併後另開 PR，補同源缺件判定、composer → Header → 持倉真入口的接線與驗收；不能只改 route 或按鈕字樣。

1. 頁首 `[data-testid="header-notice-drawer"]` 的按鈕逐字為 **「查看補齊細節」**，後續提供 `[data-testid="header-completion-details-action"]`。點擊後關閉提醒，保留目前組合，切到 `holdings`（導覽高亮同頁），並使持倉契約 13 的「資料補齊細節」區段可見且取得焦點；已在持倉頁也要能再次定位。不得導向 `research`／籌碼，不要求使用者再找分頁或猜哪一檔。
2. Header 提醒的檔數、預覽與持倉完整清單共用**同一份目前組合缺件判定**，詳持倉契約 13；新增 scope 綁定的展示資料，不改既有 `refreshBacklogCount`／`refreshBacklogItems`／`missingTargetCount` 的目標價語意。`OperatingContextCard`（事件／觀察股）、composer 的 `nextActionLabel`／`nextActionReason` 與 overview「需要補充」仍按原目標價集合計算；舊篩選可能包含已清倉或日期未確認項，不宣稱是新清單子集；`OperatingContextCard` 在事件／觀察股實際使用的 default 分支徽章，改為逐字 `還有 N 檔尚未取得目標價`，不改舊計數／next-action／overview 文案。含「右上角鈴鐺可以查看明細」的 home 分支不是這兩頁的 consumer，本輪不修改該分支、不因本案掛載它。檔數是缺件股票去重數，不是缺件欄位數。允許個股顯示時頁首固定預覽前 min(6, N) 檔，依持倉契約 13 的 code 順序；另必顯示 `另有 N 檔，查看補齊細節可見全部`（N＝總檔數減預覽檔數，僅 N>0 顯示）；目的地不得沿用截斷預覽當完整清單。遮罩分支只印彙總，不套前6檔或剩餘提示。
3. 新 label 逐字為 `N 檔資料待補齊`（N 是去重檔數，含 N=1），reason 逐字為 `目前持倉有目標價或財報資料缺件，請至持倉頁查看。`；預覽每檔印契約 13 的類別／狀態逐字，不能沿用預設「尚未取得目標價」替財報代言。原因文字必描述已判定的缺件，不沿用「目標價與財報資料還在更新中，補齊後首頁結論會跟著刷新。」這種未驗證進行中／自動完成承諾。關提醒或點 CTA 不得把資料標為已補齊。點擊前若資料已補齊，仍到持倉區段顯示契約 13 的零缺件句；沒有已確認缺件時不產生新的缺件提醒；若仍有未知，持倉依契約 13 分開列出，不顯示零缺件成功句。
4. overview 沿用現行不顯示單組合提醒的規則；不得將其他組合的缺件帶到目前組合。切換組合、持倉增刪或晚到回應後，提醒與目的地都依目前 scope 重算，不保留上一組合 payload。兩個既有 persona「我」／「示範乙」均適用；`showHoldingsRows` 關閉時 Header 依契約 13.1 只顯示彙總，DOM 文字與任何 attribute 不得含個股代碼／名稱。
5. 現有 `onRefresh` 只刷新目標價，不是財報補件。只有存在已確認目標價缺件且既有 refresh handler 可執行時，顯示逐字 **「重新整理目標價」**；只缺財報、純未知或沒有可執行 handler 時不顯示，不造新財報重試流程。按下不等於補件完成，結果仍由 producer 重算。

**後續 code 驗收**：`tests/design-fidelity/nav.test.jsx` 驗逐字、去重檔數、超過 6 檔的剩餘提示與零缺件無提醒、只缺財報無重新整理按鈕、目標價重整不宣稱補財報；從真 runtime／composer／Header 點擊驗 `holdings`、目前組合與目的區段焦點，不能只以 `onTabChange` mock 證明接線。完整資料矩陣、375px 與 mutation 由持倉契約 13 統一列出。本 LOCK PR 只跑既有檢查，不聲稱新 selector／互動已存在。`DailyWaitingState`「歷史命中率」是 issue 原文另列的較低嚴重度問題，留後續獨立窄處置，不借本案導向持倉。

### 契約 12 · 桌面頁首「更多操作」可達週報與備份（#1184 code 已實作）

**Source**: `Header.jsx` 的 `weeklyReportControls`／`exportBackupButton`／`importBackupLabel`／`backupImportInput`；本人 [#1184 裁決](https://github.com/qw2811569/portfolio-dashboard/issues/1184#issuecomment-6382604686)，2026-10-24(Sat)：

> 桌面版也提供週報與備份匯出／匯入，放在頁首「更多操作」選單，與手機共用同一組動作；先改 LOCK 再改 code。

**實作現況（2026-10-28(Wed)）**：LOCK #1540→#1581 合併後，獨立 code PR 從最新 main 實作桌面非模態 region、共用五動作、共用層唯一 input、模式切換及局部焦點生命週期。既有週報認證、備份序列化、兩次匯入確認及手機搜尋／分頁的 owner 流程沿用。`tests/design-fidelity/nav.test.jsx`、`tests/e2e/headerMoreActions.spec.mjs` 與解除 desktop skip 的 `weeklyExportLive.spec.mjs` 分別驗接線、互動及真輸出；exact-head required checks 與 Claude 複核仍各自為合併條件，不代表正式部署。

連續確認框的實作由共用 overlay manager 取消舊 restoration frame；新 owner 仍優先使用自己的 trigger、activation 與有效 activeElement，只有均無時承接原排隊中的 launcher。Header 不註冊第二個 modal owner，只在沒有 owner、沒有 pending restoration 的終局補還焦。

#### 12a · 入口、分組與鍵盤操作

- 沿用 `useIsMobile()` 與契約 9a 的 canonical 判定。桌面頁首提供可見文字「更多操作」的 `button`，`type="button"`、`data-testid="header-desktop-more-toggle"`、accessible name「更多操作」，`aria-expanded` 反映開關、`aria-controls="header-desktop-actions-panel"` 指向展開區。769px fine pointer 與 1280px fine pointer 的一般 app 模式都可直接看到入口，overview 沒有分頁 nav 時入口仍在，不依賴手機抽屜、hover 或快捷鍵。入口不得放進 `aria-hidden` 容器。
- 桌面採錨定頁首觸發鈕下方的非模態下拉浮層，開合不撐高頁首、不推移內容；展開區 `#header-desktop-actions-panel`（同名 `data-testid`，`role="region"`、accessible name「更多操作」），不鎖背景、不假掛 `aria-modal`，也不套缺少對應鍵盤行為的 `role="menu"`。展開區內以可見標籤「週報」與「備份」分組；週報依序為「複製」「下載 Markdown」「下載 PDF」，備份依序為「備份」「匯入」，以分組辨識用途，不只給無名稱 icon。
- Enter／Space 可開合入口；開啟後焦點留在觸發鈕，Tab 依上述順序進入五個動作，Shift+Tab 可返回，無 focus trap。焦點移出「觸發鈕＋展開區」就關閉，不移動新焦點；Escape 只在焦點位於觸發鈕或展開區時關閉並還焦有效觸發鈕，Tab 到頁面其他控制項後按 Escape 不搶焦。再按觸發鈕可關閉；一般外點會關閉，保留使用者點擊的焦點。視窗失焦（切到其他 app）本身不算離開此區。動作程序性暫時移走的焦點也不算使用者離開：週報複製的同步 selection fallback 在 body 建立暫時 textarea、select／copy／移除期間不關桌面區；結束後還焦仍有效的 `weekly-export-copy`，不可穩定停在 BODY。這只是補非模態區的局部還焦，不讓它成為 modal owner。
- 上層 modal（匯入既有兩次確認框或 CmdK）與原生檔案選擇器作用期間，桌面區暫停處理自己的 Escape、外點及焦點離開關閉，不把上層互動當成外點，不和 topmost owner 搶焦；一次 Escape 只交給最上層，依 OVERLAY LOCK 的生命週期規則。匯入確認框返回時優先回仍有效的匯入 control；失效時沿用 OVERLAY 的 owner 還焦／最後一層取消規則（parent owner 仍在則回其 scope；最後一層且 launcher 不存在則回唯一 `.app-shell.route-content`），不另指定頁首 toggle。第二個確認框開著時由它擁有焦點；上層關閉／原生選檔完成時，先完成還焦或下一個 modal 的交接，再恢復一般關閉判定，不在中間的暫時焦點狀態關面板。CmdK 的關閉／還焦嚴格沿用契約 9c（桌面通常回 FAB，有 parent modal 時走其例外），不套匯入的還焦規則；上層結束且焦點穩定後，重新核對焦點是否在觸發鈕＋展開區；不在就關閉桌面區（`aria-expanded=false`），不移動焦點。CmdK 回 FAB 後桌面區必須關閉，不依賴過去暫停期間漏掉的 focusout 事件。若操作已使 Header 卸載，依該流程既有合法還焦目標，不對失效節點反覆還焦。
- 匯入提供可由鍵盤啟動的具名控制項，與唯一 `input[type="file"][accept="application/json,.json"]` 關聯；input 穩定掛在 Header 共用層，不隨手機／桌面模式、面板／抽屜開關卸載或更換 DOM 節點。不能只用不可聚焦 label 作為鍵盤入口。取消不觸發匯入、不改資料、不跳通知，保留目前模式的開關狀態，回當下仍有效的匯入控制項，失效則回當下頁首操作 toggle；選檔後恰一次交原匯入流程，失敗不得顯示成功。觸發動作本身不自動關面板，結果提示不因面板卸載遺失；其後使用者主動離開或切換模式依相應關閉規則處理。
- 關閉時區內動作退出 Tab order；模式切換只渲染當下模式的一組動作，共用層始終是同一個匯入 input，無重複 id。桌面展開時切到手機，關閉桌面區且不自動打開手機抽屜；若焦點原在被卸載的桌面區或觸發鈕，移到當下有效的頁首手機操作 toggle。反方向亦然：手機抽屜開著切到桌面時關閉並重設手機狀態，桌面區不自動展開，若原焦點在已卸載的手機抽屜 owner，還焦沿用 OVERLAY owner 還焦／最後一層取消規則（最後一層且 launcher 不存在時為 `.app-shell.route-content`），不改成桌面 toggle；之後切回手機不重開抽屜。若上層 modal／原生選擇器仍作用中，先讓它保有焦點，結束後才按其各自的有效 trigger／owner 規則還焦，不搶走其焦點。手機抽屜及 CmdK 自己的生命週期、還焦與巢狀 modal 例外仍依契約 9／OVERLAY LOCK。
- 入口與五個動作的可點區至少 44×44 CSS px。既有品牌、內部人徽章／chips、主要分頁依各自模式維持可見可用；契約 4／4b 落地後亦不得擋住損益與截至日。基準桌面頁首沒有組合切換器，本節不新增；桌面切換組合走 overview 的組合列表自然入口。在 769px 與 1280px 不遮蔽、重疊或造成頁面橫溢，較窄桌面允許換行，不為塞入口截掉必要資訊。本節不增加 tab，也不搬動手機 5+溢位分頁。

- 桌面可見地呈現同一份 `saved` 成功／失敗／拒絕文字：面板開著時顯示在面板；使用者關閉面板後，尚未按原規則清除的既有結果與後來才到的非同步結果，都在桌面頁首可見位置顯示，不只剩 sr-only、不重設訊息清除時機。若已切到手機，沿用手機既有通道：抽屜開著時在 `savedLabel` 可見，關著時只由 live region 宣讀；本節不新增手機頁首訊息槽、不自動開抽屜。比照 `savedLabel`，可見副本 `aria-hidden`，唯一 live region 負責宣讀，移轉可見副本不重新播報。
- canonical capture mode 沿用既有精簡展示慣例：不渲染桌面入口與展開區，比照手機 toggle；此模式的既有桌面 baseline 不是本功能的 UI 證據。12c 的桌面／手機自然入口驗收全部在一般 app 模式執行，不靠隱藏新入口規避回歸。

#### 12b · 與手機共用的五個動作與資料範圍

| 用途          | 兩端共用 selector                                                 | 共用的既有 callback            |
| ------------- | ----------------------------------------------------------------- | ------------------------------ |
| 週報複製      | `[data-testid="weekly-export-copy"]`                              | `copyWeeklyReport`             |
| 週報 Markdown | `[data-testid="weekly-export-md"]`                                | `downloadWeeklyReportMarkdown` |
| 週報 PDF      | `[data-testid="weekly-export-pdf"]`                               | `downloadWeeklyReportPdf`      |
| 備份匯出      | `[data-testid="backup-export"]`（code PR 補上）                   | `exportLocalBackup`            |
| 備份匯入      | `[data-testid="backup-import"]`（code PR 補上，可鍵盤操作的入口） | input 的 `importLocalBackup`   |

- 桌面與手機使用同一份 action renderer／定義及相同 callback；桌面容器加上述「週報／備份」分組，手機可維持原排列，兩端點擊區均至少 44×44。共用動作不能把手機搜尋／close 順序改掉，也不複製週報產製、備份序列化或匯入流程。保留原有 callback 可用性、busy／disabled、確認與錯誤處理；不能為桌面塞空 handler 或造成功提示。正常 app wiring 必須具備五個動作，缺 callback 的 fixture 不可當驗收證據。
- 兩端同一 active portfolio、同一狀態應交給相同 producer；切換「我」／示範乙後使用當下組合，不捕捉舊組合 closure。overview 與備份的資料範圍／可用性沿用既有流程，本節不把原本全組合備份改成單組合、不增加 overview 的修改權限。
- 週報仍經既有收盤快照認證與封存流程；此入口不取裝置今日覆寫資料日，不另取即時價。時間性資料依盤後新鮮度 R1–R6 與既有週報契約：完整舊快照誠實標來源日、真正零歷史才空狀態；來源不足時由原 guard 拒絕，不為讓按鈕成功而繞過它。週報／備份的操作通知不由 Header 擅補收盤日（契約 10）。
- 手機仍從頁首 `header-mobile-overflow-toggle` 的「更多操作」抽屜取得同一組五個動作；搜尋第一項、close、44px 點擊區、底列分頁與 CmdK 還焦遵循既有契約 3／6／8／9，不在底列再塞週報／備份入口。

#### 12c · code PR 的驗收 oracle 與退出條件

- `tests/design-fidelity/nav.test.jsx` 的 `nav-desktop-more-actions-reachable`：在 1280px fine pointer 打開桌面入口，逐項核對兩個分組、五個具名 controls 與順序；桌面入口缺失／任一動作只留在手機時必紅。再驗 769px fine pointer，未開啟時動作不可聚焦。
- 同檔的 `nav-more-actions-share-handlers`：以有五個 callback 的 fixture，在桌面與手機先以 A 組合五個 spy render，再 rerender 成 B 組合五個新 spy；逐一操作後只有 B 對應 callback 恰一次，A 不得被呼叫。Header 不傳 scope，此層只驗最新 props handler，真資料範圍由下列自然入口檔案 oracle 驗證；缺任一桌面 handler、互換 Markdown／PDF handler、舊組合 closure 或匯入未接 input 時必紅。此層只證明接線，不證明實際檔案內容正確。
- 同檔的 `nav-desktop-more-actions-keyboard`：驗 Enter／Space、Tab／Shift+Tab 次序、Escape／toggle／外點關閉與焦點、鍵盤匯入／取消、模式切換和 id 唯一性；不能以有 `aria-expanded` 就當鍵盤可用。補驗 Tab 出面板後 Escape 不搶焦、匯入每個確認框的取消／確認不誤關桌面區、一次 Escape 只關最上層、CmdK 依契約 9c 回 FAB 且桌面區已關閉；雙向模式切換不自動重開，選檔期間在 coarse 1024×768 與 768×1024 轉向仍由同一 input 交一次 change，取消不通知／不修改資料。另驗每個匯入確認框開著時在上述兩種 coarse 尺寸轉向，關閉且 render 穩定後，launcher 失效的最後一層回唯一 `.app-shell.route-content`、parent 還在時回 parent scope，均非 BODY；不改成任意 Header toggle。先斷言跨越 canonical 模式，再比對同一 input DOM identity、單次交付；重選同檔仍交原 handler（保留它讀 file 後清空 input value 的行為）。回歸整份 nav fidelity，保留手機搜尋與分頁、CmdK 測試。
- 真瀏覽器只連 `http://127.0.0.1:<port>`。桌面 1280px 與 769px fine pointer、手機 375px、coarse-pointer 844×390 逐一從可見入口走五個動作；不強制 click 隱藏元素、不直接呼叫 handler 代替使用者路徑。截圖及 bounding boxes 證明文字、點擊區和既有頁首資訊無遮擋／橫溢。
- 延用 `tests/e2e/weeklyExportLive.spec.mjs` 的自然入口與認證 fixture，移除 desktop 分支標記 #1184 的 `test.skip`，desktop 改由 `header-desktop-more-toggle` 開啟，不再硬點手機 toggle：實讀 clipboard、下載的 `.md` 與 PDF，核對預先定義的組合／來源日期／內容 oracle；手機同資料跑相同 oracle。另驗 JSON 備份實際下載、匯入成功／非法 JSON／取消選檔（隔離本機 fixture，不用私人資料），核對結果與錯誤提示；桌面逐項斷言複製成功、來源 guard 拒絕、非法 JSON 失敗的可見文字，含已出現但未清除的結果關閉後仍在桌面可見、及關閉後才到的非同步結果；切到手機則只驗既有 savedLabel／live-region 通道，不要求新增手機常駐槽。「我」與示範乙由 overview 組合列表切換、overview 的既有可用性、完整舊快照／來源不足拒絕也要覆蓋；不得以 stub 檔案、只有下載事件或 handler spy 宣稱端到端通過。
- 另由桌面自然入口驗週報複製備援：仍只連 `http://127.0.0.1:<port>`，以受控能力 fixture 令 `navigator.clipboard` 不存在／`writeText` 同步丟錯，走真 textarea selection-copy 路徑；獨立讀回實際剪貼簿內容，不能以 handler／execCommand spy 當內容證據。驗成功／失敗的可見提示、暫時 textarea 清除、桌面區保持開啟與焦點回複製鈕。一般 localhost grantPermissions 路徑不能替代此分支；此 fixture 也不宣稱正式 HTTP 入口已實測。
- **退出條件**：獨立 code PR 在本 LOCK 合併後才開工，補齊上述測試與本機瀏覽器收據，三個新 fidelity id 必須登記進 `scripts/check-fidelity-skips.mjs` 必要清單，原 desktop #1184 skip 不得保留；說清楚每種證據範圍，然後把本節「現況／待落地」改成實作後事實；required checks 未達 exact head `completed/success` 仍不宣稱可合併。code PR 只交合併佇列，由主責合併；本機證據不等同正式部署。

## 這份 LOCK 不管的事

- 頁首組合切換器與雲端/本機指示的內部業務／顯示規則不在本次契約 9 修訂範圍（「同步狀態」區塊裡的收盤價訊息與狀態行由契約 10 負責，雲端／本機指示仍不在範圍）；手機操作抽屜的搜尋入口／生命週期／focus 由本 LOCK 契約 9 負責；桌面「更多操作」與兩端共用的週報／備份入口由契約 12 負責。`DRAWER-SPEC.md` 只管個股持倉詳情，不管頁首操作抽屜或 CmdK。
- 各面板內部的視覺——各頁自己的 `*-PAGE-DESIGN-LOCK.md`。
