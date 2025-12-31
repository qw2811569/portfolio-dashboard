# docs/ 索引

> 📌 `docs/` 目錄索引。接手 current truth 先讀 `NOW.md`。

最後更新：2026-09-30 UTC（只改 `docs/portfolio-spec-report/` 那一行的定位 · 其餘內容最後一次改寫 2026-04-28）

## 🔑 First · 任何問題先 grep `docs/CANONICAL-INDEX.md`

找不到的題目，才去 `.tmp/` / `docs/research/` 翻。過去踩過的舊檔已經 archive 到 `docs/archive/2026-Q2/`。

## 先讀順序

1. [`NOW.md`](NOW.md) — current truth / active sprint / runtime / open questions
2. [`../README.md`](../README.md) — 專案上手、最短導航
3. [`AI_COLLABORATION_GUIDE.md`](AI_COLLABORATION_GUIDE.md) — AI / 人類協作規則
4. [`specs/2026-04-18-portfolio-dashboard-sa.md`](specs/2026-04-18-portfolio-dashboard-sa.md) — 系統分析（What）
5. [`specs/2026-04-18-portfolio-dashboard-sd.md`](specs/2026-04-18-portfolio-dashboard-sd.md) — 系統設計（How）
6. [`portfolio-spec-report/architecture.md`](portfolio-spec-report/architecture.md) — 架構 blocker / TODO
7. [`decisions/index.md`](decisions/index.md) — 正式決議索引
8. [`status/current-work.md`](status/current-work.md) — 長篇 live work log

## 文檔群組

- `docs/specs/`：主規格與 SA/SD
- `docs/decisions/`：正式決議（有 override 關係時以這裡為準）
- `docs/status/`：live 狀態與審計報告
- `docs/research/`：研究與 feasibility brief
- `docs/portfolio-spec-report/`：混合目錄。`pages/*.html` 與預覽 PNG 是 2026-Q2 的歷史視覺稿（非現行 UI）；`sa.md`／`sd.md` 是 SA／SD 的 publish mirror；`tokens.css` 仍是 `theme:sync` 的來源（見 [2026-10-01 decision](decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md) §4.5）
- `docs/qa/`：測試 / 驗證報告（accessibility / cross-browser / insider-enforcement）

## 次讀文件

- [`QUICK_START.md`](QUICK_START.md) — 1 分鐘接手版
- [`SERVER_ACCESS_GUIDE.md`](SERVER_ACCESS_GUIDE.md) — 本地 / 遠端開發入口
- [`finmind-api-reference.md`](finmind-api-reference.md) — FinMind 資料集與 repo-side caveat
- [`known-bugs.md`](known-bugs.md) — 已知資料/邏輯坑

## 舊檔判讀

- 檔頭有 `SUPERSEDED` 的，只保留歷史脈絡，不作 current action 依據
- append-only round 文件若與 `docs/decisions/*.md` 或較新 round 衝突，以較新者為準
- 若只想知道現在真相，不要從 archive 開始（`docs/archive/2026-Q2/status-history/todo-live.md` 等已歸檔）— 從 `docs/NOW.md` 開始
