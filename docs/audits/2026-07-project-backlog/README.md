# 2026-07 全專案 Bug Sweep — Backlog（權威來源）

> **這是待修 backlog 的權威來源。** 之前只存在 `.tmp/`（gitignore·會被清掉），反覆遺失、反覆靠人記憶。三方（Codex/Qwen/Claude）2026-07-23 共識：promote 進 git 當**不可逆安全網**。
>
> **兩層**：sweep 的 **findings 內容**是 frozen evidence（原始清單不改）；每條的 **status（`[OPEN]/[PARTIAL]/[CLOSED]`）是 LIVE**，隨 PR merge 維護。`finding-manifest.json` 釘死原始 185 個 id，`backlog:check` 保證沒有一條會消失。

> 清償迴圈的執行協定（詞彙、四問、證據標準、已知陷阱）：[`LOOP.md`](./LOOP.md)。

## 檔案（findings 文字＝ `.tmp/` 原文；只有 status 標記與檔頭是手動 live 編輯 · 這些 md 已進 `.prettierignore`，prettier 不得 reflow，否則會破壞 frozen 內容）

| 檔                                                 | 來源（原 `.tmp/`）                       | 內容                                                                                                                                                                                                                                      |
| -------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`master-bug-ledger.md`](./master-bug-ledger.md)   | `.tmp/rootcause/master-bug-ledger.md`    | 全專案 hostile bug sweep。Pass 1 · src/lib（169 檔）done 2026-06-29：suspects 126 → **confirmed 59**（P0 0 · P1 31 · P2 28）· run wf_c3a520c9 · 295 agents · 對抗式 verify 存活。**Pass 2 hooks / Pass 3 components / Pass 4 api 待跑**。 |
| [`consensus-roadmap.md`](./consensus-roadmap.md)   | `.tmp/bug-reverify/consensus-roadmap.md` | 修復計畫：**185 findings → 14 batch**，三方 Deep Consensus 簽字，含依賴圖 + 每 batch 根修 approach + touched files(file:line) + verification + PR 切法 + L2/L3 成本。                                                                     |
| [`worklist-full.md`](./worklist-full.md)           | `.tmp/bug-reverify/worklist-full.md`     | 185 條逐項，namespaced ID（`P1-#10`/`A-#14`/`Z-#183`…原裸 `#10` 會撞號）。**status 欄位 live 維護。**                                                                                                                                     |
| [`finding-manifest.json`](./finding-manifest.json) | （tracker 產生）                         | 原始 185 個 canonical finding id（frozen anchor）。`backlog:check` 保證沒有一條從 worklist 消失（never-forget）。                                                                                                                         |

## ⚠️ 使用須知

- **原始 sweep baseline = `origin/main` @ `b6ae37da8`（2026-07-18 複驗）**。findings 的 file:line 是當時的座標。
- **狀態是 LIVE 的**：`worklist-full.md` 每條 `[OPEN]/[PARTIAL]/[CLOSED]` 由人/agent 維護，**每個 PR merge 時把該批 findings 翻 [CLOSED]**（PR-template 有 `Backlog-IDs` 欄提醒）。查現況/下一批跑：
  - `npm run backlog:status`（= `node scripts/backlog-tracker.mjs status`）→ tally + 下一批要做什麼
  - `npm run backlog:check` → 格式/唯一 id/orphan CI gate（已接 verify:local:static）
- **動手修某項前對「當下 merged main」重驗 open/closed**（memory `feedback_verify_against_merged_main_not_feature_worktree`）——某些項可能已在後續 PR 修掉但 worklist 還沒翻。
- 用戶決策（2026-07-23）：**B1 跨帳戶越權（IDOR）排最後做**，其他 batch（B2→B14）先清；tracker 已把 B1 強制排在 NEXT 之後。
- 目前指哪一批、還開幾條，一律跑 `npm run backlog:status`（不在此文件寫死，否則下一批就 stale）。Batch 2 已 merge（#827），對應 8 條已在 worklist 翻 `[CLOSED]`。
- **`backlog:check` 保證的範圍（on-record）**：沒有 canonical finding 會消失；每條的 **身份欄（file / line / priority / roadmap batch）不會漂**（manifest projection 逐欄 pin + code 內 sha256 錨定，改 manifest 需連 code sha 一起改＝reviewed code diff）；status↔`closed #N` 對稱、roadmap id 唯一/無 orphan、batch 連續、格式/CRLF。**不 gate 的**：finding 的 **desc 文字、batch title、章節 prose 計數（如「族 A · 9 項」）**＝顯示層，靠 prettierignore + 慣例保持 frozen，改了是 cosmetic drift（正常使用會看到），不進 CI gate（避免 manifest 膨脹）。

## 相關

- Memory：`project_master_bug_backlog_canonical`（recall 入口）· `project_deep_root_cause_gates_2026-06-21`（ROOT-A~H 是**另一條**已 ship 的 root 系列）· `project_vm_full_audit_2026-07-16`。
- 紀律：每 batch = 隔離 worktree from origin/main → 三方 CLI brief（不 solo）→ 互評 10/10/10 → 每 finding exact tooth + 對 merged main verify → push→PR→CI 綠→merge。

## ⚠️ 完整清單 = 249（不只 185/14-batch）

- [`all-findings-249.json`](./all-findings-249.json) — 全專案 hostile sweep **完整** findings（P0×2 P1×19 P2×104 P3×124·api/lib/components/hooks）。原在 `.tmp/bug-reverify/`（會消失），2026-07-24 promote 進 git。
- 🜕 **2026-08-25：worklist 那 185 條已全數 CLOSED**（`npm run backlog:status` → Total 185 · OPEN 0）。249 與 185 的 64 是兩份清單的數量差，**不是未修條數**。目前逐項判定由 `outside-worklist-triage.json` 提供，tracker 從該檔計算；不從數量差推導待辦。
- [`RECONCILIATION-249-vs-185.md`](./RECONCILIATION-249-vs-185.md) — 249 vs git worklist(185) 對帳：**35 條完整清單有、git backlog 沒有**（P1×7 P2×14 P3×14）。這是 2026-07-24 的歷史 file-level 對帳下限，**不是現行待修數**；現行 finding-level triage 讀 `outside-worklist-triage.json` 及 `npm run backlog:status`。

`outside-worklist-triage.json` 的 `dispositionSha256` 是依 row ID 數值排序後，
`[id, verdict, anchor, evidence]` 陣列的 JSON SHA256（字串不裁空白、缺值視為 null）。
它只偵測未同步更新 checksum 的意外漂移，不是複審收據，也不防止內容與 checksum 同步改寫。
維護時先審查 disposition diff 與來源依據，再重算；現有 identity／coverage 與 anchor gate 仍各自負責其驗證範圍。
