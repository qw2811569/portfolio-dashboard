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

7. **復原最後一批成交（2026-12-26）**
   - 最新一批旁邊提供 `[data-testid="trade-log-undo-button"]`（「復原這一批」）。按下後先展開 `[data-testid="trade-log-undo-confirm"]` 列出復原前後變化（股數、成本、已實現損益），再按 `[data-testid="trade-log-undo-confirm-button"]`（「確認復原」）才執行。
   - 只准復原最新一批，且目前持股（比對代號、股數、成本）必須與稽核檔 `after.holdings` 一致、稽核檔存有套用前的持股、且無尚未處理的同步衝突；否則停用或顯示 `[data-testid="trade-log-undo-reason"]` 說明原因。
   - 復原不刪任何紀錄：原列保留並標 `[data-testid="trade-log-undone-badge"]`（「已復原」），不計入筆數、累積實現損益、重複檢查、年化報酬或週報；稽核檔追加 `action: 'trade.undo'`。
   - 寫入失敗或版本不符時保留 `[data-testid="trade-log-undo-error"]`，畫面不得宣稱已復原。
   - 只看合計組合（`!isViewModeEnabled('showHoldingsRows', viewMode)`）的復原確認畫面只顯示批數與已實現損益變化，不得印出個股代號、股名、股數或成本；進入頁時不主動抓逐筆稽核，按「復原這一批」時才向後台核對。

8. **誠實成交時間、真實同步時間、融券／融資標記、超過 80 批加總（2026-12-26）**
   - 沒寫成交時間的交易列顯示「沒寫成交時間」，不得拿記錄時刻或稽核時間冒充。舊資料若 `time` 等於 `loggedAt` 台北時分或缺少 `loggedAt`，顯示「沒寫成交時間」而不改動儲存資料。
   - 「後台同步」副標顯示實際完成讀取主機稽核的台北時間，不得拿最新成交日期冒充。
   - 交易列與詳情若帶有 `financing`（`融資`／`融券`），顯示 `[data-testid="trade-log-financing-badge"]`。
   - 擁有者（`me`）後台稽核超過 80 批時，清單仍寫「只列最近 80 批」，但「累積實現損益」改由完整交易日誌加總（略過已復原列）；若主機回報 `summary.auditOnlySellCount > 0`，加註「另有 N 筆只在後台紀錄，沒算進去」。非擁有者組合維持「資料不完整，暫不加總」。
