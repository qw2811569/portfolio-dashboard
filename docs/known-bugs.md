# Known Bugs Log

> 🜕 2026-08-25（**二次更正**）：本檔第一版更正寫「這兩份在 git history 從來不存在」，
> **那是錯的**——`git log --all --diff-filter=A` 明確命中 `772926bf`
> （2026-04-15 `docs(research): user-authored podcast + threads drafts + data snapshots`），
> 後於 `166f1a22`（R135 cleanup）刪除。下面 `Report:` 欄位裡的
> docs/6862-verification-report.md（已於 `166f1a22` 刪除） 與 docs/podcast-6862-三集瑞-KY-深度分析.md（已於 `166f1a22` 刪除）
> **曾經存在、現已刪除**。所以照路徑找不到檔案是正常的——要看內容請
> `git show 772926bf:docs/6862-verification-report.md`。
>
> 這條更正本身就是教訓：第一版我用了太窄的 glob 就斷言「從來不存在」，
> 把「我沒查到」寫成「它不存在」。
> 保留原文是因為這是有日期的 bug 記錄；只是別照著去找檔案。

## 2026-04-13 · 6862 2025Q2 淨利解讀錯

- Report：docs/6862-verification-report.md（已於 `166f1a22` 刪除） 寫「Q2 淨利 17k」
- 真相：我們把 H1 累計當單季 · FinMind 月營收 sum 2025Q2 ≈ 649M
- Status：2026-04-18 R105 period handling 修 → KB 615 audit 驗證

## 2026-04-13 · 月份標籤偏差（`3 月暴跌 48%` vs `2 月暴跌 48%`）

- Report：docs/podcast-6862-三集瑞-KY-深度分析.md（已於 `166f1a22` 刪除）
- 真相：報告月份標錯 · 實 3 月反彈 YoY -16.9%
- Status：待修

## 2026-04-13 · IPO 歷史高點誤

- Report：docs/podcast-6862-三集瑞-KY-深度分析.md（已於 `166f1a22` 刪除） 稱「上市以來最高 228」
- 真相：IPO 日 2024-10-23 已 high 284 close 259
- Status：待修

## 2026-04-13 · TLVR 數據誇大

- Report：docs/podcast-6862-三集瑞-KY-深度分析.md（已於 `166f1a22` 刪除） 稱「3~5x」
- 真相：來源 CMoney 實寫「30%~50%」
- Status：待修
