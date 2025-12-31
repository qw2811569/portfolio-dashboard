# 個股／族群完整分析的研究 corpus 歸 self-media repo，不歸產品 repo

日期：2026-08-04
狀態：定案（owner 裁定 · Claude / Codex / Qwen 三方盤點與執行計畫收斂）
性質：**owner override**——推翻既有 canonical 的相反明文（見 §2）

## 1. 觸發

owner 在 GitHub 通知看到一批研究 PR 進了產品 repo，逐句表態三次：

1. > 「我發現另一個對話好像把有關你的支線放到 github 的持倉看板了」
2. > 「日月光 3711 完整分析進版控、矽晶圓… 這些都是**你們的**不是**主 repo 的**」
3. > 「**個股研究的確都是韭菜之聲那個 podcast 的**」

第 3 句解掉前兩句的歧義：**個股／族群完整分析屬 podcast／自媒體線，歸 private repo `qw2811569/jcv-self-media`，不歸產品 repo `qw2811569/portfolio-dashboard`。**

後續 owner 另外明確追加三次：

- `docs/archive/2026-Q2/single-stock-cases/podcast-6862-*`「也是你們這邊的」
- 群創 `innolux-3481`「也要搬走」
- 2026-08-05 再次明確：「**群創也是屬於 podcast 的**」

⚠ 最後這句很重要，因為 Codex 在 R2 曾把「已 merge 的 innolux 該一併搬走」標成
**一致性推論、不是 owner 逐字命令**，並要求另外確認。owner 已於 2026-08-05 逐字確認，
**該推論升格為明文裁定**，不再需要標註保留。

## 2. 這是 override —— 現行 canonical 命令的是相反的事

寫下本檔的直接理由：Codex 在 R2 指出「這條裁定沒有 durable decision 出處」，而**現行文件還在命令把研究放進主 repo**。不寫下來，下一個人讀 canonical 會照舊放回去。

固定 base `67a45bb8` 實查：

| 位置                                         | 現行明文                                                               | 本決議之後                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `docs/research/PLAYBOOK.md:54`               | 「開 `docs/research/<topic>/`＋INDEX.md」                              | 改寫；PLAYBOOK canonical 移入 self-media，主 repo 留 pointer |
| `docs/research/PLAYBOOK.md:123-130`          | 只有**成品 PDF** 進 `docs/self-media/stock-reports/`，corpus 留主 repo | corpus 一併進 self-media                                     |
| `docs/research/INDEX.md:19,28`               | 收錄個股完整分析（innolux row）                                        | 移除細目，只留 private-repo pointer                          |
| `docs/podcast/INDEX.md`（早期 editorial 段） | 自承三份草稿「屬內容、嚴格說該在 self-media，**屬歷史暫不動**」        | 「暫不動」解除，隨本批遷移                                   |
| `docs/decisions/by-topic/podcast.md:10-15`   | 既有 authority 只涵蓋逐字稿／圖卡／各集草稿                            | 射程擴及個股／族群研究 corpus                                |

## 3. 邊界（三方窮盡分類，Codex 主辦、Qwen 獨立複掃收斂）

分類法**不靠檔名關鍵字**——關鍵字法已被實證會漏（`scripts/research/yt/**` 一個品牌字都沒有；`test_transcribe_cli.py:40-46` 甚至刻意驗證 prompt 不含「奎叔／韭菜之聲」）。

對帳（固定 base `67a45bb8`）：

```
move=57  owner=3  delete=0  keep=2465  total=2525
git ls-tree -r origin/main 的 tracked blob = 2525
未分類 = 0 · 重複分類 = 0
```

### 搬（57）

- **內容 corpus 31**：`docs/research/innolux-3481/**`（24）、`docs/archive/2026-Q2/single-stock-cases/**`（4，含 6862 深度分析／thread 版／verification report、3013 Threads 貼文）、`docs/podcast/2026-05-06/**`、`docs/podcast/2026-05-15/**`
- **內容生產 capability 26**：`docs/research/PLAYBOOK.md`、`.claude/skills/sector-deep-dive/SKILL.md`、`scripts/research/yt/**`、`scripts/research/*.py` 系 gate、`scripts/check-research-{reviews,artifact-consistency}.mjs` 與其測試

### 留主 repo（2465，其中三個曾被誤判）

- `docs/research/dashboard-redesign/**`（52）——產品設計調研，下游是產品 spec
- `docs/podcast/tracking-universe.md`（code 引用 14 處）、`2026-05-29-mvp-cron-plan.md`（5）、`stock-tracking-and-strategy-validation-spec.md`（1）
- `docs/podcast/stock-selection-strategy-framework.md`——**Claude 曾誤判為該搬**。它 code 引用 = 0，但是「code → validation spec → cron plan → framework」權威鏈的末端，且 `docs/podcast/INDEX.md` 把它列冊為 ENGINE。Codex 與 Qwen 獨立收斂到同一結論
- `scripts/lib/podcast-*.mjs` 等 cron pipeline 與 `deploy/` 的 timer——產品 runtime
- `docs/decisions/*podcast*`——決議日誌屬主 repo

### 需 owner 個案裁定（3）

| 檔                                                            | 狀態                                                                                                                                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public/reports/demoinsider-desmond-client-report.html`      | **已處理**：owner 裁定移出，`#946` 已 merge（`0e94e157`），檔案本體保留在 repo 外                                                                                             |
| `docs/podcast/source-artifacts/2026-05-23-guc-asic-chain.md`  | 性質是內容，但被 `2026-07-27-podcast-asset-architecture.md:296,319-320` 這份**已簽署決議**釘在主 repo。三方裁定：**先立新 decision 裁定 registry 遷移，再動檔**，不得單方推翻 |
| `docs/podcast/source-artifacts/2026-05-28-a-grade-doubler.md` | 同上                                                                                                                                                                          |

## 4. 判準的坑（寫下來，避免重犯）

**「被 code 引用 = 0 → 是內容 → 可搬」不成立。** 兩個實證反例：

1. `stock-selection-strategy-framework.md` code 引用 0，卻是產品 spec 鏈末端（見 §3）
2. `podcast-6862-三集瑞-KY-深度分析.md` 有 **1 個假引用**——`coordination/llm-bus/runtime-execution-plan.md:288` 只是一行執行日誌。任何「被提到＝被引用」的寬鬆判法都會把它誤判成「有人在用」

正確判準要**分開計數 code 引用與 doc 引用**，並對 doc 引用逐條看是「權威鏈」還是「順手提到」。

另一個工具層的坑：`git ls-tree --name-only` 預設會把中文路徑轉成八進位跳脫，所以以中文關鍵字 grep 路徑**永遠不會命中**。要加 `-c core.quotePath=false -z`。

## 5. 執行順序

1. **PR-0 封邊界**：`.gitignore` + `.prettierignore` 加 `/docs/self-media/`；`ci.yml` 把這兩檔納入 path filter 並在 required job 加 `! git ls-files -s | grep -q '^160000 '`；配 `tests/scripts/check-no-gitlinks.test.mjs` 雙側 fixture + mutation tooth
2. **PR-0b 防回流 gate**：`scripts/check-content-backflow.mjs` + `docs/corpus-registry.json` + CI/CLI wiring + wiring test
3. **jcv-self-media 建 PR CI** —— 這是 replacement PR 的前置條件
4. **migration PR**：先 copy 到 self-media、commit/push、逐檔 hash 驗證成功，**才**刪主 repo 版本
5. 改寫 `PLAYBOOK.md` / `docs/research/INDEX.md` / `docs/podcast/INDEX.md`，收斂五支 research gate

**`.gitignore` 對已 tracked 檔零效果**（實證：本 repo 現有 44 個 tracked-yet-ignored 檔，`git ls-files -ci --exclude-standard | wc -l` → `44`），所以 PR-0 封的是「巢狀 repo 被 `git add -A` 夾帶」這個**當下活著的**洞，不是既有 corpus。順序是**先封再搬**，封住期間正好防「邊搬邊夾帶」。

## 6. 在飛的四支 research PR

`#920`（base=main）／`#921`／`#943`／`#944`（三者 base=`chore/research-ase`）是一個 stack，**不 merge 進主 repo**。GitHub 不能跨 repo retarget，所以在 self-media 開 replacement PR，驗證完再關原 PR。

不採「先 merge 再搬」——會把已判錯位置的內容永久寫進主 repo history，且同一批路徑／hash 要遷移兩次。

⚠ 搬路徑會讓所有 provenance receipt 失效（`#920` 綁 source hash、`#943` 綁 input hash、`#944` 綁 report SHA），**不能純 `cp`**，必須在新路徑重生產物後重跑 gate。

## 7. 不做的事

- **不做 git history rewrite。** owner 講的是 repo 歸屬，不是機密清除。要抹歷史需另行明確授權。
- **不搬 `dashboard-redesign/`。** 那是產品設計調研。
- **不把主 repo `package.json` 接到另一個 private repo。** `#943`／`#944` 現在把 research check 塞進主 repo `verify:local:static`，搬後改由 self-media 自己的 CI 跑。

## 8. 跨對話協調

兩條 Claude 線並行動同一個 repo。協調走 `docs/coordination/research-placement-migration.md`（append-only，`## Round N · <誰> · <日期>`），已記到 Round 4。

硬規則：禁止在 repo root 跑 `git add -A` / `git add .`；push 前驗 `git diff --cached --name-only | grep self-media` 為空。
