# Design Handoff Index · 持倉看板重設計

**最後更新**：2026-08-25
**Purpose**：說明 `docs/design-handoff/` 底下**現在還存在**的交接包各是什麼、哪一包是 gate 真的在讀的。

> 🜕 2026-08-25 更正：本檔在此之前是 2026-04-30 版的讀檔順序，八個項目裡**七個指向已刪除的路徑**
> （`2026-04-30/`、`設計交接檔/`、`設計交接第三版本/`）。那三個目錄由使用者刪除、
> 於 `9004ae90`（2026-05-07 `chore(docs): remove stale design-handoff mockups (user-deleted)`）進版控，
> 但本索引沒跟著改，之後三個多月一直在指路給讀者撞 dead link。
> 舊內容不另存考古：被指的檔案本身已經不在，保留指標只會再誤導一次；要看原文請 `git show 9004ae90^`。

## 現存的包（依 gate 依賴程度排序）

| 路徑                             | 是什麼                                            | 誰在讀                                                                    |
| -------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| `2026-06-09設計交接檔/project/v2/` | **最新一包**，內含七份 `*-DESIGN-LOCK.md`         | ⭐ `tests/design-fidelity/` 只讀這一包；CLAUDE.md「改 UI 前找 LOCK」也指這裡 |
| `2026-05-05設計交接檔/`            | 前一包：四份 page spec + desktop/mobile 截圖 24 張 | 無自動 gate；查設計沿革與截圖用                                            |
| `2026-04-30-dashboard-architecture-and-content.md` | 04-30 那批唯一倖存的檔：production IA / content / state contract | `docs/decisions/2026-04-28-dashboard-redesign.md` 引用                     |

**要改 `src/components/` 或 `src/pages/` 的 UI**：找 `2026-06-09設計交接檔/project/v2/` 底下對應那頁的
`*-DESIGN-LOCK.md`，沒有就先寫 LOCK；改完 `npx vitest run tests/design-fidelity/<page>` 必綠。
契約全文：`docs/decisions/2026-06-11-design-fidelity-gate.md`。

## 兩包 README 裡的 `untitled/` 是什麼

兩包都是 claude.ai/design 的匯出檔，README 是該工具產的樣板，裡面一律把 bundle 根目錄稱作
`untitled/`。匯入本 repo 時目錄被改名成日期，`untitled/` 這個名字**在版控裡從來沒存在過**。
兩包 README 開頭已各補一行對照，內文其餘保持匯出原樣（依「匯入 artifact 不覆寫原設計意圖」的舊政策）。

## 目前 Primary IA

Production primary navigation：

`首頁 / 持倉 / 收盤 / 研究 / 情報 / 上傳 / 日誌`

- `overview` 保留為後台 / 管理視角，不放 primary nav。
- `watchlist` 和 `events` 保留 legacy/deep route，但視覺上歸到 `情報`。
- Production route scaffold 不刪，避免破壞既有 URL 與 state contract。

實際 panel key 與 tab 以程式為準，別靠本檔記憶：

```
grep -o "panelKey: '[a-z]*'" src/components/AppPanels.jsx | sort -u
grep -o "k: '[a-z]*'" src/lib/navigationTabs.js | sort -u
```
