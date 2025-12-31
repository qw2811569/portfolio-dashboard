# 2026-08-01 · BlamePrompt 移除：工具自陳健康不可採信

狀態：已決議、已執行（工具已移除）
相關：鐵律 11（semantic-class closure gate）、鐵律 15（確定性重複流程進 runner）

BlamePrompt 是 VS Code 的 AI provenance 擴充（記錄「這行 code 是哪次 AI 對話生的」），
2026-03 起裝在本機。2026-08-01 三方（Claude / Codex / Qwen）實測後移除。
本檔記錄的不是工具本身，是兩個會重演的教訓。

## 教訓一：工具的自我健康檢查與實際執行狀態可以完全脫鉤

`git notes --ref=blameprompt` 停在 2026-06-21，之後 985 個 commit 零 receipt。
同一時間 `blameprompt doctor` 持續回報 `7/7 checks passed — all good!`，
其中包含 `✓ Git hooks installed`。

根因：installer 把 attach 寫進 `.git/hooks/post-commit`，但本 repo 設定
`core.hooksPath=.husky/_`，git 因此**永遠不讀 `.git/hooks/`**。檔案存在、內容正確、
權限正確，就是沒有執行路徑會碰到它。`doctor` 的判定是「該檔案存在且含 `blameprompt`
字串」，**不解析 `core.hooksPath`**。

具體後果：`55e9901c` 明載 `Co-Authored-By: Claude`、`scripts/qwen-image-generate.mjs`
整支 271 行出自該 commit，工具查詢結果是 `ai_lines: 0 · human_pct: 100.0`——
**AI 寫的碼被標成人類寫的**。

抓取端（`~/.claude/settings.json` 的 10 個 checkpoint hook）一直正常，所以 receipts
持續累積卻從未歸檔：65 個 `.blameprompt` 目錄、123 MB、13,708 筆，橫跨 5/04~8/01。

**可推廣的判準**：任何宣稱「已安裝／已接線」的工具，驗收要看**執行路徑**
（git 真正會跑哪個檔、systemd 真正載入哪個 unit），不看工具自己的回報。
本 repo 既有的 `feedback_gate_without_teeth_stays_toothless`、
`feedback_fake_honesty_signal_worse_than_none` 是同一族。

## 教訓二：uninstall 會刪掉 `.gitignore` 的忽略規則

Codex 讀 `uninstall.rs` 事前預測、執行後實測命中：`blameprompt uninstall` 的
`Cleaned .gitignore` 會移除根 `.gitignore` 的：

```
# BlamePrompt staging (auto-generated)
.blameprompt/
```

同時它**不保證清掉巢狀目錄**——實測留下 2 個 `.blameprompt/`。兩者相加的危險組合是：
含 prompt 摘要的殘留檔案在忽略規則消失後變成 untracked，等著被誤 commit 進 GitHub。

本次沒有外洩，純屬僥倖：那 2 個殘留剛好落在 `.claude/worktrees/` 與 `docs/self-media/`，
本來就被別的規則忽略。

**移除任何會寫 `.gitignore` 的工具，順序必須是**：先快照 `.gitignore` →
uninstall → diff 驗證 → `find` 掃殘留（**不能用 glob，`**`預設不進隱藏目錄**）→`git status` 確認無新曝光。

## 為什麼移除而非修好

修復方案做過並驗證可行（attach 接到 `.husky/post-commit`，端到端
`[BlamePrompt] 1 receipt(s) attached to c3926da6`，2026-06-21 以來第一次成功）。
移除的理由不是修不好，是**價值不足以支撐維護成本**：

- **統計層不可信**：`analytics` 與 `report` 對同一 repo 給出 247 vs 1 個 AI commit、
  $4935 vs $3772；`analytics` 自身 OVERVIEW 說 262 sessions、BY USER 說 7779。
- **日期 filter 是假的**：`--from 1900-01-01` 仍回傳 4,102 筆。CLI 在 filter 撈不到
  committed entry 時會自動塞 staging 充數，且不告知——「查無資料」與「查到一堆」
  在輸出上不可區分。
- **`audit --format table` 在中文 prompt 上 panic**（`audit.rs:135` 對 UTF-8 硬切
  byte boundary），本 repo prompt 幾乎全中文。
- **唯一不可替代的能力有替代品**：「這行為什麼長這樣」可由 GitLens 的
  LINE HISTORY / FILE HISTORY + 本 repo 詳盡的 commit body 回答。那份資料跟著 git 走，
  不會脫節；BlamePrompt 的平行帳本會。

## 執行紀錄（2026-08-01）

1. `blameprompt logout` — 關閉雲端 aggregate sync（傳的是每日統計非對話內容，
   但本 repo 貢獻者只有一人，協作價值為零）
2. 13,708 筆積壓移到 `~/blameprompt-archive/2026-08-01/`（含 `MANIFEST.json`）——
   **移出 repo 樹而非刪除**
3. `git bundle create ~/blameprompt-archive/2026-08-01/blameprompt-notes.bundle
refs/notes/blameprompt`（294 notes，`git bundle verify` 通過）
4. `blameprompt uninstall --keep-notes` — 移除 7 支 git hooks、10 個 Claude Code hooks、
   git shim、`~/.blameprompt/`、`~/.zshrc` PATH
5. 殘留清理：2 個巢狀 `.blameprompt/`、CLI binary、兩份 VS Code 擴充
   （`~/.vscode/extensions/` 與 `~/.vscode-server/extensions/`）、
   兩份 `extensions.json` 的登記條目
6. 保留 `refs/notes/blameprompt`（294 筆）——移除工具不必然要銷毀歷史資料；
   要清用 `git notes --ref=blameprompt` 或還原 bundle

## 未採用

**不寫通用的 orphaned-hook gate**。誘惑是留一支 `check:orphaned-git-hooks` 擋下
「任何工具把 hook 裝進 git 不會執行的位置」。不做的理由：本 repo 目前沒有其他
git-hook-based 的外部工具，寫一支沒有 live 觸發源的 gate 等於再造一個
「存在但不會跑」的東西——正是本檔要記的那個錯。哪天真的再裝這類工具，
回頭讀本檔再補。
