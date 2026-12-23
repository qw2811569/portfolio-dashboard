# EVENTS · 事件頁共用摘要目標來源契約 · LOCK

**Authority**：本人 2026-10-10(Sat) 裁決；HOLDINGS LOCK 契約 9。
**Last reconciled**：2026-10-10(Sat) by Codex against frozen main `31c1fa3a`。
**Test**：`tests/design-fidelity/events.test.jsx`（後續建立）。
**生效範圍**：後續讀側 PR；保留事件價格變化、復盤與清單順序。

## 契約 1 · OperatingContextCard 注意數與目標資料缺口

實際受影響者是 attentionCount 與 refreshBacklogCount，不新造 operating-target-verdict。未知／待釐清目標的 legacy isNew 不增加目標注意數（只讀投影不改raw旗標）；writer後續亦僅合格新報告才設該訊號。reference-only 的現存數字不當尚未取得、不列目標缺口數，不說「資料到位後」。none 才算尚無目標資料；抓取 error 與資料存在性分列。其他事件／alert／虧損等獨立注意原因照原規則。

focus.upsideLabel 是距進場，使用entryPrice，沿用原語意，不套報告日資格。

新聞不算事件。總事件是還沒結束的事件數。待驗證是正在追蹤的事件數，0 就不寫這一句。

**Selector／oracle**：從 `events-panel` 真入口驗共享卡片的「需注意 N 檔」及刷新摘要全文，後續可在既有數字加 `operating-attention-count`／`operating-target-backlog-count`。unknown-only且無其他注意原因時兩數不增加；含獨立事件仍正常計數。none／reference-only／eligible／fetch-error各一，owner／示範乙、375px／桌面驗。不只驗 helper，也不把未知說成尚無目標。

## 契約 2 · 事件來源抓不到提示行

當 `/api/event-calendar` 回傳每日快照缺漏／過期、`sourceStatus` 含 `failed` 或 `mops` 為 `not_checked`、或查詢視窗跨到尚未公布休市日的年份時，`EventsPanel` 在 `資料狀態` 列正下方顯示中性狀態提示（`data-testid="events-source-status-notice"`、`role="status"`），沿用既有中性次要文字與邊框樣式（`.events-source-status-notice`）。

文案格式固定為：

- 每日快照缺檔／壞檔／舊格式：無既有官方事件時顯示 `官方事件（除權息、CPI、央行、財政部）還沒收到，這裡只有固定行事曆。`；清單上仍有先前收到的官方事件時改顯示 `官方事件這次沒收到，清單上的是 {M/D} 收到的。`（日期取自這些官方事件 `sourceUpdatedAt` 的最大台北日期）。
- 每日快照過期（早於最近一個已過 16:30 的交易日）：`官方事件只更新到 {M/D}。`
- 來源失敗（含部分失敗，例如 `FinMind 除權息（3 檔有 1 檔沒抓到）`；排除 FinMind 週日排程維護時段）：`{M/D} 有來源沒抓到：{來源名稱列表}，其餘事件照常顯示。`（日期取自快照或回應的台北日期，不寫死「今日」）。失敗的來源裡只要有當場抓的（FinMind 新聞、事件行事曆），就不寫日期：`有來源沒抓到：{來源名稱列表}，其餘事件照常顯示。`官方事件還沒收到時，只寫「{M/D }有來源沒抓到：{來源名稱列表}。」，不加「其餘事件照常顯示」。
- `mops` 為 `not_checked`：`法說會、股東會沒有自動查，請看公開資訊觀測站。`（附 `公開資訊觀測站` 外部連結）
- 每日快照的股票名單未涵蓋部分持股（不含權證）時：`有 N 檔還沒查除權息（含 ETF）。`（N 為 0 時不顯示）
- 休市日曆未涵蓋年份：`{YYYY} 年的休市日還沒公布。`

僅列出使用者看得懂的來源名稱，不顯示原始錯誤訊息、HTTP 狀態碼或堆疊資訊。當無缺漏、無過期、無失敗來源、無 `mops` 未自動查且無未涵蓋休市年份時，不顯示此行。

清單是空的時候只說清單裡沒有，不說沒有重大事件。時間軸寫「清單裡沒有接下來 30 天的事件」「時間軸只顯示今天前後 30 天內的事件。」；空卡寫「清單裡沒有事件」「可能真的沒有，也可能還沒收到。來源有沒有抓齊，看上面的資料狀態。」。時間軸說的件數要跟下面清單是同一份。
選了分類但是清單裡沒有這一類時，顯示「這個分類沒有事件。」。
讀取中寫「事件載入中」和「正在讀取行事曆與公告資料。」，不出現空卡。
