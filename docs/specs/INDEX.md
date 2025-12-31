# Specs 索引

**用途**：實作 contract（要做什麼 · 怎麼做）· spec 落地後不擅自改，要改要寫新 spec 標 supersede。
**Updated**：2026-08-29

## 命名規則

```
docs/specs/YYYY-MM-DD-<topic>.md
```

per `docs/audits/INDEX.md` 整體 doc 規則表。

## 現有 specs

| Spec                                                                                         | 日期                          | 狀態                       | 摘要                                                                                        |
| -------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------- | ------------------------------------------------------------------------------------------- |
| [2026-04-18-portfolio-dashboard-sa.md](./2026-04-18-portfolio-dashboard-sa.md)               | 2026-04-18                    | 🟢 canonical               | 持倉看板 System Analysis · 9 tab + 6 route page 主架構 · PM / Stakeholder 視角              |
| [2026-04-18-portfolio-dashboard-sd.md](./2026-04-18-portfolio-dashboard-sd.md)               | 2026-04-18                    | 🟢 canonical               | 持倉看板 System Design · 元件 / state owner map · Engineer / Designer / QA 視角             |
| [2026-04-28-dashboard-redesign-spec.md](./2026-04-28-dashboard-redesign-spec.md)             | 2026-04-28（2026-08-29 重錨） | 🟢 可動工                  | 持倉看板互動介面重設計 · 27 個定位點依今日 code 重錨（4 已完成 / 6 還在 / 8 搬家 / 9 死了） |
| [2026-05-13-daily-analysis-state-contract.md](./2026-05-13-daily-analysis-state-contract.md) | 2026-05-13                    | 🟢 Chapter A-D implemented | 收盤分析狀態契約 + 降級規則 · 驅動本 session 12 個 ops PR                                   |
| [2026-05-25-b014-today-priority-list.md](./2026-05-25-b014-today-priority-list.md)           | 2026-05-25                    | 🟡 design (Wave 4b)        | B-014 TodayPriorityList ranking contract + fixture · UI impl pending Wave 4c                |
| [2026-08-29-redesign-status.md](./2026-08-29-redesign-status.md)                             | 2026-08-29                    | 🟢 現況頁                  | 給用戶的白話現況：重設計 27 格死活 + 8 個待拍板問題（工程細節在 2026-04-28 那份）           |

## 相關 publish mirror 與歷史視覺稿

- `docs/portfolio-spec-report/sa.md`、`sd.md` 是本目錄 SA、SD 的 publish mirror（`spec-doc.js` 渲染用副本），source 仍是這裡的 .md；兩檔檔頭寫明已 drift，不要在那邊編輯。
- 同目錄的 `pages/*.html` 與預覽 PNG 是 2026-Q2 的 mockup／render 產出，屬歷史視覺稿，不是現行 UI；現行 UI 以各頁 DESIGN-LOCK 為準。見 [2026-10-01 decision](../decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md) §4.5。

## 跟其他類別的差別

- **Spec**: 要做什麼 / 怎麼做 · implement contract
- **Decision**: 為何選 A 不選 B · 產品策略 / 架構選擇
- **SA / SD vs spec-report**: SA/SD 是 source，spec-report/ 的 `sa.md`／`sd.md` 是 publish 渲染副本（不直接編輯 publish 端）

## 開新 spec 前必做

canonical：`docs/decisions/2026-07-25-sa-sd-spec-preflight.md`（7 步 + 兩個 discovery probe）· 操作入口 `.claude/skills/spec-preflight/`。本 INDEX 不複述步驟（避免 drift）。

## 台股共同參考資料

- [2026-10-29-shared-tw-refdata-contract.md](./2026-10-29-shared-tw-refdata-contract.md) — 方案 A 步驟 0；契約與合法封存離線樣本，P3／P4 待簽，不改 consumer。
