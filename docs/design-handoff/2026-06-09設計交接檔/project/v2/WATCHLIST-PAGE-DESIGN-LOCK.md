# WATCHLIST · 共用摘要來源界線 · LOCK

**Authority**：契約 1：本人 2026-10-10(Sat) 券商日期裁決；HOLDINGS LOCK 契約 9。契約 2：issue #1189 的類型權威設計，Claude／Codex 雙方明文簽字（A/B 級，鐵律 14；簽字原文貼在本修訂 PR 的 body）。
**Last reconciled**：契約 3：2026-12-23(Wed)（新增）。契約 2：2026-10-15(Thu) by Claude against frozen main `2fbf913f`（新增；UI 由 #1189 的 UI PR 落地）。契約 1：2026-10-10(Sat) by Codex against frozen main `31c1fa3a`。
**Test**：契約 1：後續 `tests/components/operatingContextCard.targetPresence.test.jsx`；沒有本頁 target-distance 新測試。契約 2：後續 `tests/design-fidelity/watchlist.test.jsx`（UI PR 新增，檔頭 Authority 指本檔），真瀏覽器 witness 是 `tests/e2e/watchlistInstrumentType.spec.mjs`（同樣由 UI PR 新增）。
**生效範圍**：契約 1：後續讀側 PR；保留原頁互動與清單，不新增目標區塊。契約 2：#1189 的 UI PR；只在編輯框加一個欄位，清單、焦點卡與 OperatingContextCard 不變。

## 契約 1 · 距進場與券商目標分開

`WatchlistRow`、`WatchlistFocus`、`watchlistPanelHelpers` 的百分比是以本人 `entryPrice` 算「距進場」，不是券商目標，不套 broker 日期資格，不改此數值與排序；清單列的顯示方式見契約 3。shared OperatingContextCard 的 focus.upsideLabel 亦為距進場。

本頁唯一受 #1170 影響的 shared summary 是 OperatingContextCard 的注意數與目標刷新摘要：unknown／conflict target 不因 isNew 增加目標注意數；reference-only 不列「尚未取得目標價」計數、不承諾「資料到位後」。其他 alert／事件／虧損注意數照原規則。原數據不回寫。

**Selector／oracle**：`watchlist-panel` 的實際 OperatingContextCard 文字；只改 unknown target 或 isNew，距進場值與排序必須完全相同，目標注意／刷新數不得增加；同時有獨立 alert／事件時其注意數仍在。owner／示範乙與375px／desktop 各驗。禁止建立不存在的 watchlist-target-distance 元素。

## 契約 2 · 商品類型由使用者在編輯框宣告（#1189）

`WatchlistEditor`（`[data-testid="watchlist-editor-card"]`）在「名稱」欄之後、「手動參考價」欄之前，多一個由 `<label>` 包住的原生 `<select>`：標籤文字是「商品類型」，`data-testid="watchlist-type-select"`，樣式沿用同框 input 的 `inputStyle`。選項依序恰為六個：`未指定`（value 為空字串）、`股票`、`ETF`、`權證`、`指數`、`債券`（後五個的 value 與文字相同）。不加「上市／上櫃」這類市場別，也不加其他選項。

- 新增時預設 `未指定`。編輯既有一列時，先依 `docs/decisions/2026-10-01-weekly-export-cumulative-labels.md` §1c 第 10 點正規化該列的 `type`，再預選對應的合法標籤；`權証` 預選 `權證`。未宣告或非法值（含英文別名、非字串）一律顯示 `未指定`。
- 存檔時選 `未指定`，該列**不寫** `type` 欄位，不可以補成「股票」。開啟時顯示 `未指定` 的列（含存了非法值的舊列），不動類型選單直接存檔，同樣不寫 `type`，不可以把非法值原樣寫回。選其他值，該列的 `type` 存成選項原字。新增或改代碼撞到既有的一列時，擋下不存檔並顯示「清單裡已經有這一檔」（新增時打開既有那一筆），保留原本那一筆的理由與類型不覆蓋（2026-12-24 改；原文：「改代碼撞到既有的一列時，比照其他使用者欄位，以編輯中的值為準。」）。
- 類型只有這一個來源：不從名稱、代碼長相、其他組合的持股或 `STOCK_META` 推論，也不自動回填舊資料。編輯框、存檔與週報共用 §1c 第 10 點同一個正規化。

本頁其他部分不因類型而改變：`WatchlistRow`、`WatchlistFocus` 的價格標籤（收盤價／盤中價／手動參考價／報價未取得；2026-12-24 補「盤中價」，原文「收盤價／手動參考價／報價未取得」）、距進場值、排序與文案，搜尋框的篩選結果（`type` 不是可搜尋欄位），以及 OperatingContextCard（契約 1）都完全不變；本頁不新增顯示類型的 chip 或欄位。編輯框的 overlay 行為照 OVERLAY LOCK，焦點仍留在框內。類型目前唯一的讀者是週報匯出的觀察股段（不是本頁 UI），規則寫在 `docs/decisions/2026-10-01-weekly-export-cumulative-labels.md` §1c。

**Selector／oracle**：`tests/design-fidelity/watchlist.test.jsx`（Authority 指向本檔；UI PR 新增。以下是 UI PR 要交的測試規格，本 PR 不宣稱任何一項已通過）。(1) render 新增狀態的 `WatchlistEditor`：`watchlist-type-select` 存在；DOM 順序上排在「名稱」input（placeholder `台積電`）之後、「手動參考價」input 之前；所在 label 的文字含「商品類型」；`[...select.options].map((o) => [o.textContent, o.value])` 必須完全等於 `[['未指定',''],['股票','股票'],['ETF','ETF'],['權證','權證'],['指數','指數'],['債券','債券']]`；初始值是 `''`。(2) 開編輯時的預選：存了 `type: '指數'` 的列，值是 `指數`；存了 `type: ' 權証 '` 的列，值是 `權證`；沒有 `type`，以及 `type` 為 `'不明'`、`'index'`、`['指數']`、`true` 的列，值都是 `''`。`'不明'`、`'index'` 這兩項只看畫面沒有鑑別力（值不在選項裡時，畫面一律退回第一個選項 `未指定`），它們的鑑別力在 (3)(c) 的存檔。(3) 以 harness 把 `WatchlistPanel` 的 `onUpsertItem` 接到真的 `useWatchlistActions({ setWatchlist })`，斷言 `setWatchlist` 之後 state 裡實際存入的那一列，再經真的 `normalizeWatchlist` 與 `projectWatchlistQuote` 讀回、重新開編輯框；這三者不得 mock，也不能只驗 `onUpsertItem` 收到的 form。要驗：(a) 新增時選 `指數`，存入與讀回都是 `type === '指數'`；(b) 新增時維持 `未指定`，以及原值 `'指數'` 的列改選 `未指定`，存入與讀回都是 `'type' in row === false`；(c) 原值 `'不明'`、`'index'`、`['指數']`、`true` 的列開編輯、不動類型選單直接存檔，存入與讀回都沒有 `type`；(d) 原值 `'指數'`、`' 權証 '` 的列不動類型選單直接存檔，存入分別是 `'指數'`、`'權證'`；(e) 改代碼撞到既有的一列（目的列 `type: '權證'`），編輯中選 `指數` 時存入 `'指數'`，選 `未指定` 時存入的列沒有 `type`；(f) 每一項重新開編輯框時，預選與存入值一致。(4) 搜尋：名稱、note、summary 等既有可搜尋欄位都相同、只差有沒有 `type`（`'指數'`、`'權證'`）的兩列，`filterWatchlistRows` 以「指數」「權證」查詢的結果必須相同；另放一列既有欄位含該關鍵字的陽性對照，它必須被查到，避免兩邊恰好都是空集合而讓測試無效。(5) 同一列分別帶與不帶 `type: '指數'`、`type: '權證'`，`WatchlistRow` 與 `WatchlistFocus` render 出的完整 `textContent` 必須完全相同。(6) 真瀏覽器在 375px 與 desktop 各跑一次：開編輯框、選類型、存檔，重新整理後再開編輯框，仍預選同一類型。這一項由 UI PR 交 log。編輯框與存檔路徑不分組合，所以本契約不要求「我」與示範乙各驗一次。

## 契約 3 · 距進場只印一次，空清單就說空的（2026-12-23）

**距進場**：`WatchlistRow` 每列只有一個百分比，`[data-testid="watchlist-entry-distance-<code>"]`，標籤「距進場價」，帶正負號：正數是現價高於進場價，負數是低於。原本橫條下方重複的「距進場 {百分比}」退役。

**橫條**：`[data-testid="watchlist-entry-bar-<code>"]`，正中央的刻度是進場價，高於往右長、低於往左長，兩端是 ±30%，超過就停在端點（真正的數字看百分比）。橫條下方逐字「中線是進場價，兩端是 ±30%」。缺現價或進場價時沒有橫條，百分比印「—」。舊橫條用「現價 ÷ 進場價」封頂 100%，高於進場價多少看起來都一樣。

**空清單**：新裝置從空清單開始，不放範例股票；空狀態逐字「還沒有觀察股」。讀取瀏覽器或主機的清單時，`createdAt`、`updatedAt`、`type` 都沒有、而且內容跟舊範例 3 檔逐字一樣的列視作沒有，不寫刪除記號；改過任何一個字則保留（2026-12-24 改；原文：「已經存在裝置上的清單原樣讀出，不刪也不改。」）。主投組仍在讀主機且這台是空的，或連不到主機且這台是空的時，不印「還沒有觀察股」，改印契約 5 的同步狀態句。

**焦點卡的說明**：只印事件件數（「1 件事件追蹤中，1 件事件還沒到」）、使用者自己的觀察重點，或「還沒寫觀察重點」。不寫加碼、續抱、停損這類叫人買賣的句子。

**未查事件的觀察股**：觀察股沒有自動查事件（`eventsChecked !== true`）且無相關事件時，`WatchlistFocus` 缺進場價時的右側標籤與 `WatchlistRow` 展開區塊都顯示「還沒有查事件」，不顯示「事件 0 筆」或「尚無相關事件預測紀錄」。已有相關事件時仍顯示「事件 N 筆」與策略追蹤列表。

**Test**：`tests/components/watchlistHonestDistance.test.jsx`、`tests/hooks/usePortfolioDerivedData.test.jsx`。

## 契約 4 · 價格輸入接受千分位與全形數字，看不懂就擋下（2026-12-24）

`WatchlistEditor` 的「手動參考價」與「進場價」欄位接受一般數字、千分位逗號（例 `1,080`、`1,080.5`）與全形數字（例 `１０８０`、`１，０８０．５`）；空白與 `0` 仍合法（代表未填或零）。其他看不懂的輸入（例 `—`、`12%`、`1,2`）或負數，按送出時**擋下不存檔、不關閉編輯框**，於按鈕列上方顯示 `[role="alert"][data-testid="watchlist-editor-error"]` 說明哪一欄格式錯誤。

**Test**：`tests/hooks/useWatchlistActions.formattedNumbers.test.jsx`。

## 契約 5 · 清單同步狀態提示（2026-12-24）

觀察股頁標題（`watchlist-hero`）正下方顯示 `[data-testid="lists-sync-notice"]`：

- 非主投組（`portfolioId !== 'me'`）：「這個投組的清單只存在這台裝置」。
- 主投組正在讀且這台是空的：「正在讀主機上的清單…」。
- 主投組連不到且這台是空的：「現在連不到主機，清單沒有不見，連上後會自己出現。」。
- 主投組有還沒存上去的筆數（三份清單合計 N，含未送出的刪除記號，扣除未改過的舊範例 3 檔）：「有 N 筆還沒存到主機，連上後會自動存。」。
- 全部存好：不渲染任何文字。畫面上不得出現「衝突」「版本」「同步失敗」。

## 契約 6 · 只看合計組合隱藏個股觀察名單（2026-12-24）

- `!isViewModeEnabled('showHoldingsRows', viewMode)`（`insider-compressed`）時，觀察股頁隱藏焦點卡、搜尋列與逐檔列表，改顯示 `watchlist-aggregate-only-notice`（「這個組合只看合計，不列個股觀察名單。」）。
