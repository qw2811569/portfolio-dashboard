# 盤後自動取價預算與手動結果 ownership

日期：2026-10-14(Wed)；2026-10-15(Thu) 補「上游不列的追蹤碼」一段（FIX3），同日收窄該段跨 session 承諾的舊快取例外（FIX4）。狀態：採納於 #1415／#1414 的 P1 本機候選；未 commit、部署或驗證正式服務。

`useEventLifecycleSync` 只讀 cache，訂閱組合、事件語意及行情日期／價格版本，不以 getter identity 或失敗 metadata 授權新取價。getter 保持穩定並讀最新 state；hydration 完成以 render 當下的 isHydrating 語意值重新觸發快取消費，避免價格先到卻永久停在 pending；lifecycle 的 cache-only reader 依每個事件股票集合選出同日報價，priceHistory 使用實際 as-of，不從 partial 合併快取的全域日期補證。現行 QS 認證政策停用，事件仍可使用帶來源、日期與 priceKind 的觀測報價；eventQuotes 與估值認證分開保存，保留最近兩個來源日，不將 MIS intraday／未認證 close 升級為認證收盤。認證與觀測皆可用時選較新來源日，同日優先認證。盤中取得的當日觀測不能在盤後自動升級；review 不讀取超過選定來源日的 history，且不刪除原 history。接受新報價仍更新事件狀態、priceHistory 與 auto-review。

所有自動入口（ritual、self-heal、getter，包括 silent force）共用 `marketSyncBudget.js` 的持久化預算：開始取價前 reserve；每個自第一筆開始的 15 分鐘視窗最多 4 筆 actual attempts，失敗／舊日期採 30／60／120 秒退避，額度耗盡等待視窗到期。這是有限視窗；失敗、partial 與 deferred 不寫每日完成鎖。正式認證停用時，今日成功且所有追蹤碼都有有效價即當日完成，ritual 不再排重試、self-heal 保留完成標記；完成後重新 mount 仍由 durable 狀態判定。明確啟用 evidence retry 才繼續補未完整認證，不把觀測升級為 QS complete。已有逐碼 observation 時，完成判斷要求所有追蹤碼同為今日，不只看全域 marketDate；沒有逐碼 history 的舊版成功快取沿原相容判斷。新增追蹤碼或後續手動失敗會重新驗 coverage／status，不能沿用舊完成標記；更換 caller、組合或 reload 不重新給額度。in-flight 去重限同一 hook；未提供跨分頁原子鎖。

結構上取不到價的追蹤碼不讓同步一直開著。MIS 只回它認得的 `tse_`／`otc_` 代碼；興櫃（如 seed 的 9990 示範乙）、過期權證、事件裡的非台股代碼，一次非失敗的 attempt 問過以後就是「上游有回、但沒有這一列」，同一個價格 session 再問幾次答案都一樣。`buildPostCloseSyncMeta` 在 success／partial 時把「有要求、不在 failedCodes、也沒拿到可用報價」的碼記成 `sync.unquotedCodes`；完成判斷與 cold-start 判斷都把這些碼排除，但只限發起那次 attempt 的價格 session（`eventQuoteHorizon`：盤後是當日，盤前／週末／假日是上一個交易日）和現在相同。全部空回覆（quotes 為空）記成 failed，不記 unquoted，所以上游故障仍走下面的有限視窗恢復；批次 HTTP 錯誤、abort、degraded fallback 失敗都在 failedCodes，也不算。新加入、上一個 attempt 沒問過的碼照樣重驗；進入下一個 session 時 unquoted 排除失效，快取已有逐碼 `eventQuotes` 時每碼再問一次。例外（既有缺口，FIX2 同樣，非本段新增）：快取沒有 `eventQuotes` 時，完成判斷沿上一段的舊版相容判斷，只看全域 marketDate 與每碼正價；上一個 session 不列、但保留舊價的碼會被當成已完成，下一個 session 不會自動再問，要等手動同步或全域 marketDate 不再符合當下 session。補語意測試與修這個相容判斷另案處理，本 decision 不保證這種快取的跨 session 重問。取捨：不採「同一組缺碼每日上限」，因為上限仍要每天替每個結構碼花 N 輪、還得另記缺碼組合；直接用上游已經給的答案，每個 session 只花一次。代價：若 MIS 在一個成功回應裡暫時漏掉某個本來有列的碼，那檔等到下一個 session 或手動同步才補（快取沒有 `eventQuotes` 時見上面例外；與 #1415 之前「成功即當日完成」相同）。回了列但日期較舊（混日）的碼不算 unquoted，仍走有限恢復；若某檔長期回舊日期列，仍是每小時至多 16 輪，本輪未對真 MIS 驗證這類碼是否存在。

每個手動 subscriber 各自收到成功／失敗結果；加入真正取價中的 task 不另花額度。手動 force 若加入只有 serverToday ping／gate 略過的 task，待其結束後接續自己的取價。手動可以例外重試，但實際嘗試仍記入共同帳本，避免自動 caller 緊接著補打；手動與跨視窗不受五分鐘 fixture 的 9 requests 上限保證。

休市判定只依 `market.js:isTradingDay`；before-close、週日、平日假日的 cold-start 可取得上一完整交易日，日期與完整性仍由實際價格證據決定，不以 calendar 推定成功、不偽造 marketDate、不清空事件。

本機 reservation 無法持久化，或本機狀態在取價前損壞時，自動 caller fail closed，直到手動重試。quota 恢復本身不自動探測；手動仍可讀價並重新 reserve，durable envelope 仍寫不進去時回報既有失敗訊息。可修復的壞 budget 先持久化修復一次，下一 caller 必須退避。一般上游 missing／old／HTTP／abort 不屬此前置損壞，按共同預算自然重試。今日 partial／failed 的 legacy gate 仍可由 evidenceRetry 繞過；只拿掉這個 bypass 會阻斷缺碼恢復（M9 tooth），因此以成功及全碼覆蓋條件限制 bypass。

驗證：`check:market-feedback-loop` 已接 `verify:local:static`；測試在 `tests/hooks/useMarketData.feedbackLoop.test.jsx`。真頁面 mock witness 在 `tests/e2e/marketFeedbackLoop.spec.mjs`，`clock.install` 讓 wall time 與 timers 都前進，375／1280 各觀察至少 300 實時間秒，原 fixture 手動完成後無後續操作，事先固定 TWSE ≤ 6／close-price ≤ 3／合計 ≤ 9。還原原碼須超限變紅；退避後資料恢復另以 hook 與 mutation 驗證，零請求本身不證明恢復路徑。

上游一直取價失敗時仍有限週期輪詢：16 碼全部空回覆（failed，不記 unquoted）、沒有後續 manual 的四個對齊視窗 `[0,3600)` 一小時模擬為 TWSE 32＋close-price 16＝48 client requests。這不是一小時 wall-clock、任意滑動區間或正式耗額證據；degraded 的每碼 FinMind fallback 另計，每碼每個 actual attempt 至多一次。本輪長時段模擬收據在工作樹 `.tmp/p1-header-status-e2e/long-window-counts.json`，未作永久 CI gate；視窗上限與到期恢復由上述 tracked hook gate 維護。

成功後固定 oracle：正式認證停用設定（普通 MIS 當日價＋official unavailable，無 synthetic approval），ritual／self-heal／兩者共掛各在成功後模擬 60 分鐘新增取價 0 次；真頁面 375／1280 成功後各 300 實時間秒 TWSE 0／close-price 0；e2e fixture 照真實 MIS 不回 seed 的 9990 那一列，成功後仍是 0，且 `unquotedCodes` 等於 `[9990]`。0 不代表 QS 估值認證完成。

週末／假日與平日盤前 cold start 若持續取價失敗，steady-state 仍為每個對齊 15 分鐘視窗最多 4 次 actual attempts，四窗一小時 16 輪；16 碼普通回覆相當於 TWSE 32＋close-price 16＝48 client requests，degraded fallback 另計。取得全碼可用的上一交易日價格後 session-gate 停止；不是每天固定只試一次。長期缺價最常見的觸發不是上游故障，而是結構上取不到價的碼（興櫃、過期權證、非台股代碼）；FIX2 的「每碼都要有價」條件讓這類碼使成功與 cold start 永遠不成立，每小時 16 輪不停，FIX3 以上段 session 範圍的 unquoted 排除處理。剩下的有限視窗恢復只服務真正的取價失敗：保留它而不加每日上限，理由是晚到資料或短暫上游故障可以在沒有人工介入下恢復；代價是上游長時間故障時仍持續上述輪詢。此改變明確限於缺價狀態，不外推為成功後負載、正式耗額或任意滑動一小時上限。tracked gate 新增週日／盤前各一小時模擬速率見證；本機 FIX2 收據位於 `.tmp/p1-header-status-e2e/fix2/`。
