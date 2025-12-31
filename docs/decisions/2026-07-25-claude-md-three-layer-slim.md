# claude.md 三層精簡（Anthropic Claude 5 context engineering）

- **日期**：2026-07-25 討論 · 2026-07-26 落地
- **狀態**：✅ 三方共識 LOCK（Claude R1 → Qwen R2 → Codex R3 → R4 候選 → R5 雙 sign-off → R6 吸收保留條款）
- **實作**：PR-A #855（infra gate）+ PR-B（rename + 重寫 + 遷移，本檔隨行）
- **討論全文**：`.tmp/claude-md-simplify/discussion.md`（local artifact · R1-R6 六輪）

## 觸發

用戶要求依 Anthropic 官方〈The new rules of context engineering for Claude 5 generation models〉精簡專案規則檔。文章要點：Anthropic 砍 Claude Code system prompt 80%+ 無性能損失；規則 → 判斷式指引；CLAUDE.md 只放 gotcha + 推不出來的事；progressive disclosure；同一資訊不重複多處。

彼時 `claude.md` 已 551 行（落地時 574，#851 加鐵律 11）——「違反一次就升全文進 claude.md」的 ratchet 是膨脹根因。

## 決議：三層 authority

| 層  | 位置                                      | 放什麼                                                                         | 載入                            |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------- |
| 1   | `CLAUDE.md`（repo root · 大寫 canonical） | 路由 + 鐵律一行版（trigger + action + exception）+ 推不出來的 gotcha + pointer | auto-load 每 session            |
| 2   | `docs/decisions/`                         | 規則契約全文 + 歷史教訓敘事                                                    | 需要才讀（層1 pointer 指路）    |
| 3   | `.claude/skills/`                         | 操作流程（派工、spec preflight）                                               | 觸發式載入 · **必 git-tracked** |

衝突時 canonical（層2）贏；層1 是索引不是全文。

## 關鍵決策（D1-D7 + 兩修正）

- **D1 gate 三件套**：層1 trigger+罰則+pointer / 層2 全文 / 層3 可選 skill。B 節（spec preflight）兩個 discovery probe 在 validator 出現前暫留層1。
- **D2 鐵律**：語意全留；舊鐵律 1（每 session 重讀）併入「Session 開頭先讀」；「五條」數字字樣刪（早已不止五條）；編號不凍結但**遷移先行**（semantic name + decision path = public API；行號/heading level/條數 = 非 API）。
- **D3 教訓敘事**：全文搬 decision doc；層1 留 3-5 字錨點。
- **D4 結構 gate**：`check:claude-md-size`（LIMIT=200）掛 `verify:local:static`；ci.yml dashboard filter 補 root 規則檔雙 case + `.claude/skills/**`（先前 claude-md-only PR 的 verify-local 全 SKIPPED，#833/#818/#556 實證）。
- **D5 行數**：190 soft / 200 hard（實際落地 ~100 行）。
- **D6 prose=teeth 三節保形**：鐵律 7（「你們」=三方，語意觸發零結構 enforcement）壓 3-4 行留層1；B 節兩個 grep probe 留層1；devtools 禁令一行入鐵律區。
- **D7 大寫 canonical（案甲）**：git 原只 track 小寫 `claude.md`，Linux checkout（VM/CI）下官方 loader（repo root 的 [CLAUDE.md](../../CLAUDE.md)）不載入 → 層1 前提在非 macOS 為假。兩步 `git mv` 改大寫；`launch-claude-vm.sh` 補 `cd CLAUDE_VM_REPO_DIR`（原從 SSH login cwd 跑，規則檔永不進 context）。棄案乙（`.claude/CLAUDE.md` import shim：macOS 雙載風險 + 依賴 import 展開行為）。
- **修正 1（Codex R5）**：PR-A 掛 gate 時用 no-growth 基線（560→後因 #851 調 580），PR-B 內容縮減同 commit 降 200 — 避免 gate 在重寫前擋死自己。
- **修正 2（Codex R5）**：rename + 全量 reference migration + rewrite **atomic 同 PR（PR-B）落地**；CI filter 雙 case 先於 **PR-A** 落地（改名前後都 match）— 避免中間狀態 Linux 上小寫 pointer 全 dead。

## Reference 政策（此後生效）

- 引用規則檔一律 **semantic 名稱**（「鐵律 6」「§盤後新鮮度」）+ decision doc 路徑。
- **禁止 `CLAUDE.md:行號` 式引用**——行號會漂，歷史上 3 處行號引用全部指錯內容（`coordination/llm-bus/README.md` 引 `:13`、`version-snapshot.mjs` 引 `:12`、ep38 rundown 引 `line 28` 均已斷）。
- 升級 ratchet 改寫：違反 ≥1 次 → 層1 加**一行** trigger+pointer，全文寫 decision doc/memory。禁塞全文進層1。
  - **2026-07-29 amend（三方明文簽字：Claude / Codex / Qwen）**：門檻由「≥1 次」收緊為**同一可反證 invariant 在 ≥2 個獨立執行機會失守**（跨 session，或同 session 修正後再犯）；同一 incident 的多個症狀只算 1 次。單次例外限**有外部 receipt、且一般 rollback 無法同時恢復原狀並消除已交付／已公開後果**的事故，並須三方明文簽字。
    **為什麼收緊**：本輪一次段落列出八條改進，若照「≥1 次」全數可升，等於重演本決議要解的 509 行膨脹——「代價大」不等於「會再犯」，而 ratchet 要擋的是後者。實例：「拆 PR 前先驗各半能否獨立變綠」這輪只發生一次，按新門檻**不進層 1**，全文留 `docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md`。
    **可機械化者**：runner 必須與規則同一支 PR 接上 CLI／CI／timer，層 1 只留入口；不得先貼一條指向不存在指令的規則（那正是本輪判死 CODEOWNERS 的同型病）。

## Migration manifest（PR-B 已遷）

`coordination/llm-bus/README.md`（行號引用×2 + tasks.json deprecated 語意）· `agent-bridge-standalone/lib/version-snapshot.mjs` · `docs/audits/2026-05-10-news-and-holdings-drawer-audit.md`（§6 → 鐵律 6 semantic 註）· `docs/specs/INDEX.md`（B 節 attribution）· `docs/finmind-api-reference.md` · `docs/NOW.md` · `docs/status/current-work.md` · `docs/templates/qwen-brief-template.md` · `.claude/skills/{dispatch-agents,spec-preflight}/SKILL.md`。

**範圍外 follow-up（gitignored path·不在本 PR tree）**：`docs/self-media/podcast/ep38/rundown.md`（內含指向舊 claude.md 行號的已斷引用）與 `docs/self-media/podcast/handoff-gate.md`（鐵律編號引用）— merge 後於工作樹補遷，屬 external-to-git artifacts，不列入 atomic manifest 完成聲明。

## 拆出去的 canonical docs（本輪新增）

- `2026-07-25-sa-sd-spec-preflight.md`（舊 B 節全文 + R6.9/R6.10/R7.5 教訓）
- `2026-07-21-go-environment-faithful-evidence.md`（鐵律 8 全文）
- `2026-07-24-backlog-chain-no-stop.md`（鐵律 9 全文）
- `2026-07-24-per-section-trio-retro.md`（鐵律 10 全文）
- `2026-07-25-semantic-class-closure-gate.md`（鐵律 11 全文）
- `docs/runbooks/vm-full-stack-sync.md` 新增 §timers（舊 E 節 timer inventory）
