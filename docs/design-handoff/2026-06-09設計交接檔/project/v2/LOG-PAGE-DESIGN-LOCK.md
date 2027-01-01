# Log Page 視覺契約 · LOCK

**Authority**: `trade-log.jsx:628-929` + `styles.css:535-559,599-603`  
**Test**: `tests/design-fidelity/log.test.jsx`  
**Last reconciled**: 2026-07-26 against PR #876 Round 3 date-coverage contract

## 必過的視覺契約

1. **Editorial hero 結構不改版，完整度文案必誠實**
   - 後台紀錄完整且每筆日期明確時，標題固定為「所有成交，一覽到底。」
   - 後台紀錄只載入一部分時，標題改為「先看近期成交，更早紀錄尚未列入。」；不得保留「所有成交」的完整宣稱。
   - 後台紀錄完整但有日期不明時，標題改為「成交都在，部分日期待確認。」
   - 後台紀錄只載入一部分且同時有日期不明時，標題改為「先看近期成交，部分日期也待確認。」
   - lead 固定保留「交易日誌 + 後台 audit 合併」的資料來源 framing（2026-12-24 改；原文：「lead 固定保留『本機紀錄 + 後台 audit 合併』的資料來源 framing。」；因為 `me` 交易日誌已同步至主機，不再限於單一瀏覽器）。
   - 單筆詳情與未列提示同步改口：不得寫死「這台裝置沒有這筆紀錄」或「不在這台裝置的日誌裡」，改為「交易日誌沒有這筆紀錄，內容來自後台稽核。」與「後台另有 N 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。」。
   - 非擁有者組合（`portfolioId !== 'me'`）不稱「稽核紀錄沒有寫進伺服器」或「暫時讀不到」，改寫「這個組合的日誌只留在這台。」（2026-12-24 F3 補；與記成交完成頁一致）。
   - 標題（`.trade-log-hero`）正下方顯示清單同步狀態 `[data-testid="lists-sync-notice"]`（文案與觀察股頁契約 5 相同；全部存好時不顯示；不得出現「衝突」「版本」「同步失敗」）。
   - 同一批或跨裝置重複上傳造成五欄位（日期／代號／買賣／股數／價格）相同的多筆成交，標示 `[data-testid="trade-log-possible-duplicate"]`「可能重複」，不自動刪除。
   - Selector: `.trade-log-title`, `.trade-log-lead`, `[data-testid="lists-sync-notice"]`

2. **統計列維持四格**
   - 順序固定為「今年總筆數 / 本月 / 累積實現損益 / 後台同步」。
   - 數值必由真實資料或 request state 衍生；缺 authoritative count 顯 `—`，不得沿用 mock 數字或把成功 GET 宣稱為即時串流。
   - Selector: `.trade-log-stat-grid > .trade-log-stat`

3. **Desktop list + detail，mobile 真單欄**
   - Desktop 保留 `1.4fr / 1fr` 的 list-detail split。
   - `data-layout="mobile-single-column"` 時 `.trade-log-layout` 必須只有一欄，detail 接在 list 下方；375px 不得把 detail 壓成第二個窄欄。
   - Selector: `[data-testid="trade-log-panel"]`, `[data-testid="trade-log-layout"]`

4. **Audit event 不冒充成交**
   - 有 `appendedTradeLogEntries` 的 audit record 才投影成 BUY/SELL trade row。
   - 沒有 appended trade 的 record 顯示「稽核事件 / AUDIT」，不渲染股數、價格、金額格。
   - Trade 的 qty/price 缺值顯 `—`，不得顯示 `0 × $0`。
   - Selector: `[data-testid="trade-log-entry-button"]`, `[data-testid="trade-log-detail"]`

5. **既有 Editorial Quiet tokens 不漂移**
   - 主標維持 900 粗黑；數字維持 mono；唯一 accent 維持 `--cta`。
   - Audit event 使用既有 `--iron`，不得新增顏色或 card-grid 裝飾。

任一條失守，`tests/design-fidelity/log.test.jsx` 或 `tests/e2e/logPanel.spec.mjs`
必須紅燈，不能只靠人工看圖。

6. **只看合計組合隱藏逐筆明細**
   - `!isViewModeEnabled('showHoldingsRows', viewMode)`（`insider-compressed`）時，交易日誌保留 hero 與四格合計統計，不抓後台逐筆稽核、隱藏篩選與逐筆清單／詳情，改顯示 `trade-log-aggregate-only-notice`（「這個組合只看合計，不列逐筆個股交易明細。」）。

7. **誠實成交時間、真實同步時間、融券／融資標記、超過 80 批加總（2026-12-26）**
   - 沒寫成交時間的交易列顯示「沒寫成交時間」，不得拿記錄時刻或稽核時間冒充。舊資料若 `time` 等於 `loggedAt` 台北時分或缺少 `loggedAt`，顯示「沒寫成交時間」而不改動儲存資料。
   - 「後台同步」副標顯示實際完成讀取主機稽核的台北時間，不得拿最新成交日期冒充。
   - 交易列與詳情若帶有 `financing`（`融資`／`融券`），顯示 `[data-testid="trade-log-financing-badge"]`。
   - 只有擁有者（`me`）且本機有交易日誌（`hasLocalTradeLog` 為真，即至少有一列沒有 `patchId`）時，「累積實現損益」才從完整交易日誌計算，而且必須先確認這次開頁已完成主機同步（`portfolioListsSync` 的 `status === 'synced'`、`lastSyncedAt != null` 且 `pendingCount === 0`）；未對完或同步失敗時顯示 `—` 與「日誌還沒跟主機對完，先不加總」，不得退回拿後台 80 批湊。對完後即使後台稽核超過 80 批，清單仍寫「只列最近 80 批」，並由交易日誌加總，旁邊保留沒扣賣出手續費和交易稅及缺損益紀錄筆數說明。未列進日誌的後台成交沿用既有 `trade-log-unlisted-audit`（「後台另有 N 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。」），不再另做第二套 `auditOnlySell*` 核對。其他情況（非擁有者組合，或擁有者本機沒有交易日誌 `!hasLocalTradeLog`）清單、加總、等級與說明文字皆照主線（依後台投影的 `items` 計算；`auditDataDegraded` 時印 `—` 與「資料不完整，暫不加總」）。

8. **復原這台這次剛記的那一批成交（記憶體單批記憶、按了才查稽核、不刪紀錄）（2026-12-31）**
   - 僅擁有者組合（`portfolioId === 'me'`）且看得到個股的模式（`isViewModeEnabled('showHoldingsRows', viewMode)`）具寫入控制項時顯示 `[data-testid="trade-log-undo-bar"]`；只看合計時整塊不出現。
   - 只有 `persistTradeApply` 在**這台、這次打開看板**成功寫入本機後，才在模組記憶體 `Map` 留下一筆（只存該批 `loggedAt` 與記之前日誌裡每一批的 `loggedAt`；不寫 localStorage、不上傳；每個組合只留最後一批；重新整理或復原成功後即清除）。
   - 判斷只有一份（`resolveSessionUndoBatch`）：該組合記憶存在且仍在日誌裡未復原，且日誌裡沒有任何「記的當下沒看過」的別批（含已復原列，只比 `loggedAt` 是否在清單內，不比時間大小）。符合條件才顯示 `[data-testid="trade-log-undo-button"]`（「復原這一批」）；不符合時按鈕不出現，若日誌有成交且目前沒有顯示剛復原完的 `[data-testid="trade-log-undo-notice"]`，則在同位置 `[data-testid="trade-log-undo-unavailable"]` 顯示「只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。」；日誌為空則什麼都不顯示（剛復原完的 `[data-testid="trade-log-undo-notice"]` 照舊顯示，且不同時印出不可復原提示）。
   - 開頁不查任何東西。按鈕 `[data-testid="trade-log-undo-button"]`（「復原這一批」）與確認／取消按鈕一律 `min-height: 44px`，沿用既有 `--surface`、`--ink`、`--iron`、`--cta` tokens。
   - 點擊「復原這一批」才向主機讀 `GET /api/trade-audit`；讀不到或不符條件（無當次記憶、日誌或有效 `trade.confirm` 稽核裡出現不在清單中的別批 `loggedAt`（`unseen_batch_in_audit`，不比時間大小）、持股尚未確認讀到含範例持股、同步衝突、稽核缺那批、批次紀錄不完整、碰到的代號在三份資料中任一份出現兩列含 0 股列、碰到的代號股數或成本不符、碰到的代號在舊紀錄快照裡的股數讀不到）時在 `[data-testid="trade-log-undo-reason"]` 顯示明確原因，不修改任何資料。若結果為 `unseen_batch_in_audit`（不會自行恢復），清除該批記憶體紀錄並隱藏 `[data-testid="trade-log-undo-button"]`，只留 `[data-testid="trade-log-undo-reason"]`；暫時讀取失敗（逾時、斷線、503）則保留按鈕可重試。
   - 符合條件時開啟 `[data-testid="trade-log-undo-confirm"]`，列出碰到的個股股數與成本變化，以及依當下日誌與同步狀態即時計算的累積已實現損益變化（未對完顯示 `—`；對完且沒有賣出時顯示 `$0`，與正式統計一致）。確認框在尚未按下確認前、按鈕上方顯示 `[data-testid="trade-log-undo-offline-note"]`（「如果你在另一台斷線時也記過成交，先讓那台連上網、同步完，再復原。」），明示已知限制：不保證擋得住另一台還沒傳出來的任何成交。兩台持股最後剛好一樣時，同步會當成沒事、不跳提示，日誌和持股會對不起來；這是主線同步原本就有的洞，由 PD-91 修。確認時會先跟主機同步一次日誌，並同時（`Promise.all`）重讀 `GET /api/trade-audit` 與主機持股版本（`load-holdings`，讀取皆含逾時）：尚未跟主機同步過（無 `baseVersion`）擋下並寫「持股還沒讀到，先不能復原」；主機版本與 `baseVersion` 不同擋下並寫「持股版本還沒對上，等存檔完成後再試」；任一讀不到、逾時或清單同步未成功（斷線、略過、捨棄、未註冊）擋下並維持原資料。讀回後改用同步完當下本機存的那份日誌重新執行 `resolveSessionUndoBatch` 並核對仍為預覽那一批。讀取期間「取消」仍可按以作廢本次請求；寫入開始後「取消」鎖住，確認框內容換成「已寫入，正在等稽核紀錄確認」不再重算；切換組合、切到只看合計或元件卸載亦立即作廢並清掉確認與忙碌狀態。讀回後以同步區塊重新驗證並寫入本機持股與日誌（重用 `persistTradeApplyStorage`、清掉該組合的記憶體記憶、立即雲端存檔與清單同步），最後補送 `trade.undo` 稽核。沒有「不確定有沒有復原」或查詢結果按鈕。
   - 原成交列保留並標示 `[data-testid="trade-log-undone-badge"]`（「已復原」，列套用 `.is-undone`）及詳情 `[data-testid="trade-log-detail-undone-badge"]`；頁首筆數沿用原本算法（保留一般稽核事件，只排除已復原列與 `trade.undo` 事件），已復原列與 `trade.undo` 稽核事件不計入「今年總筆數」、「本月」、買／賣筆數、可能重複標記、累積實現損益與「後台另有 N 筆」提示。
   - Selector: `[data-testid="trade-log-undo-bar"]`, `[data-testid="trade-log-undo-button"]`, `[data-testid="trade-log-undo-unavailable"]`, `[data-testid="trade-log-undo-confirm"]`, `[data-testid="trade-log-undo-offline-note"]`, `[data-testid="trade-log-undo-reason"]`, `[data-testid="trade-log-undone-badge"]`

9. **買進未填手續費揭露（PD-93 · 2027-01-01）**
   - 單筆詳情（`LogDetail`）於賣出說明同位置、同 `.trade-log-realized-note` 樣式，對買進且未填手續費（共用 `isBuyTradeMissingFee`：缺欄、`null`、空字串、「—」）的非稽核事件顯示 `[data-testid="trade-log-buy-missing-fee-note"]`（「沒填手續費，均價沒算進去」）。
   - 手續費填 `0` 或「1,353」、賣出、已復原列（`isUndone`）及補登修正列（具 `patchId`）不顯示此提醒。不改均價公式，不在持股資料或日誌多存任何欄位。
