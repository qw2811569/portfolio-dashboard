# 2026-12-26 收盤分析 PDF 改為瀏覽器列印（退役伺服器 Playwright 算圖）

**狀態**：✅ 決議 · 2026-12-26（依 HA 2026-12-23 23:08 裁示及 2026-12-24 P4 補充）
**Owner**：PD-80（Wave 4 B）

## Decision

退役伺服器端 `api/daily-report-pdf.js` 與 `package.json` `dependencies.playwright`（保留 `devDependencies.playwright` 供測試使用）。收盤分析頁的「輸出 PDF」改為唯一路徑：

1. **點擊當下同步開啟列印頁**：移除 `await import(...)` 與 `/api/daily-report-pdf` 請求；直接使用已靜態匯入的 `isPrintableDailyReport`、`normalizeDailyPrintPayload`、`writeDailyPrintPayload` 寫入 `localStorage`，並立即呼叫 `window.open('/daily-report-print.html?payloadKey=…&cover=…', '_blank')`（不帶 `noopener,noreferrer` 以便偵測被阻擋）。
2. **被阻擋時提供同頁連結**：`window.open` 回 `null` 時以 `reason = 'popup-blocked'` 經 `resolvePdfExportErrorMessage` 在原頁顯示「瀏覽器擋住了新分頁。」與不加 `target="_blank"` 的連結。三個畫面（`FixedClosingReportView`、`DailyReadyState`、`DailyReportEvidenceSections`）共用同一原因解析。
3. **資料保留至 15 分鐘 TTL 到期**：列印頁讀取後不再立刻刪除 `localStorage` 鍵，重新整理或手機背景分頁恢復時仍可顯示。網址帶 `payloadKey` 但找不到、過期或損壞一律顯示「這個列印頁過期了，回收盤分析再按一次輸出 PDF」並附返回連結；「今日分析未完成」只留給沒有 `payloadKey` 且無資料時。刪除僅供測試用的 `readDailyPrintPayloadFromStorage`。
4. **手機 375px 可讀且可按**：僅改 `@media screen`（`@media print` 維持 A4 不變），將 A4 預覽縮放符合螢幕寬度並隱藏封面樣式切換；列印鈕高度 ≥44px、不折行；「關閉」鈕改為「回收盤分析」連結；手機一律在列印鈕下顯示分享→列印與 LINE 內建瀏覽器提示。
5. **只印報告本身資料**：列印從未經現在持股過濾的原始報告（文字過濾僅限該報告自己的 `changes` 名單）取值，並補固定格式正文（P4）、部分報價 `note`/`footnote` 與隱藏占比（P3）、AI 舊報告命中率截止於報告日（P2）、移除累積損益欄位、深色區塊加 `print-color-adjust: exact`、`document.title` 帶資料日與階段。
6. **AI 版「預覽報告」統一走同一條匯出動作**，移除 `resolvePdfExportErrorMessage('payload-too-large')` 中導向舊空白預覽頁的文案。

## Why

- 正式機未安裝 `playwright`，原本先打 `/api/daily-report-pdf` 必然失敗，且最久拖 25 秒才退回列印頁。
- 等待非同步請求後才呼叫 `window.open` 會被手機瀏覽器攔截為非使用者手勢彈窗；加上 `noopener` 讓程式無法得知失敗。
- 固定格式收盤報告的列印資料體積遠小於舊 AI 版（<200 KB），直接放瀏覽器儲存區即可避免在伺服器常駐 Chromium 程序。
- 原本 `daily-report-print.html` 讀完即刪導致重新整理變成「今日分析未完成」，且未設 `print-color-adjust: exact` 造成未勾選「背景圖形」時深色卡片字跡難辨。

## Supersedes / Impact

- 取代 2026-06-10 在 `api/daily-report-pdf.js` 導入的 VM 端 Playwright 算圖路徑。
- 更新 `docs/design-handoff/2026-06-09設計交接檔/project/v2/DAILY-PAGE-DESIGN-LOCK.md` 契約 7。
- 延伸 [2026-05-14-daily-pdf-error-reasons](./2026-05-14-daily-pdf-error-reasons.md)（新增 `'popup-blocked'` 原因）。
- 已知限制：iOS 18.2 以前的 Safari 不完全支援 `@page size`；iPhone 與 LINE 內建瀏覽器須於上線後以真機驗證。
