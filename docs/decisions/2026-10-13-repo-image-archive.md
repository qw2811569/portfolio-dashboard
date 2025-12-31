# P1 歷史圖檔封存與產圖輸出

日期：2026-10-13(Tue)。狀態：本機施工；不 push／merge／部署。

使用者授權按 proposal 與 Claude `APPROVED_WITH_AMENDMENT` 施工：ARCHIVE 98 張，加上原 SHRINK 19 張也封存；batch1 的 30 張 P2 圖只列帳。KEEP 5 張與中文路徑 38 張不動。來源與逐張 hash 見[封存說明](../archives/p1-repo-images/55ccf7e81754823a190b9e4605e07da639d89275.md)。

這是 [E2E evidence decision](./2026-10-03-e2e-evidence-output.md) §3 所要求的另案處置：D4 原先的「46 張不搬不刪」在本次已核准範圍改為 44 張保留 bytes 的私人封存，兩張 hero comparator 仍在原 path。封存圖仍只證明舊 run，不充當新驗收。

本案明列取代下列舊行為敘述，理由是產圖預設已改為 ignored run，且指定歷史 PNG 已私人封存：

- [2026-10-03 E2E evidence decision](./2026-10-03-e2e-evidence-output.md) D4 的「46 張 tracked PNG 不搬不刪」，改為 44 張保留 bytes 的私人封存、兩張 hero 基準保留原 path；matrix 歷史快照定性與 signoff 標示不變。
- [2026-10-03 E2E evidence decision](./2026-10-03-e2e-evidence-output.md) D5a 括號句「單獨執行時的預設仍是更新文件資產」及同點的 tracked 預設路徑，改為單獨執行也預設寫 `.tmp/portfolio-report-previews/run-*`；full-smoke 的既有 `--out` 仍有效。
- [2026-10-01 歷史視覺稿定性](./2026-10-01-overview-cross-portfolio-today-verdict-withheld.md) §4.5 第一點的「`assets/` 留著給 render scripts 用」與兩張 dashboard PNG「可由 `scripts/render-portfolio-report-previews.mjs` 從它重生」兩句，改為原 PNG 按封存說明保存；腳本只產生 ignored run 的新 artifact，不寫回 `assets/`。

§4.5 的歷史視覺稿定性與不改寫、不重生歷史紀錄的裁決仍有效；本案只調整原件保存位置，不重拍或改寫圖檔。相關文件的圖連結改指封存說明。

九支產圖入口預設寫 ignored run，拒絕 tracked 樹、非 ignored 路徑與指回 tracked 樹的 symlink。一般 `--out` 包含 full-smoke 的既有 artifact 目錄仍可用，每次輸出在獨立 run 子目錄，收據列 filename、bytes 與 SHA256。報告預覽採 viewport、scale 1；原本有界的單頁 clip 保留。遠端來源 URL 必須明確提供，字型就緒檢查保留。

設計複審只綁定原 proposal／inventory 的分類與 amendment，並非施工後 code review：Claude 原文 SHA256 `561873e74b4fd45d12542c6fd85becf005c5fb700195a2ffe72f3e4ac61d9e3a`。本輪遵照「不再派工」界線，不取得或冒稱新的 agent 簽字。

Git 歷史保留所有原 blob；普通移除 commit 只減少更新後的工作樹，不回收歷史 pack。私人封存不隨 clone 分發，還原依來源 commit 或封存 hash。未修改其他 worktree 或重寫歷史。
