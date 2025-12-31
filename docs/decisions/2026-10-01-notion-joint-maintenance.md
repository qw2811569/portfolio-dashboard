# Notion 由 Claude 與 Codex 共同維護（含 Cowork）

日期：2026-10-01
狀態：本人裁示（podcast owner-rulings `R052`）；Claude 起草並簽署；Codex 覆核 R1–R6 `NOT SIGNED`，逐輪修正後 R7 `SIGN-OFF`（`.tmp/disk-space-strategy/codex-notion-review.md`；見文末〈覆核紀錄〉）
推翻（只推翻「誰可以讀寫」這一點，安全紀律全數保留）：

- `AGENTS.md`〈Notion On This Host〉的「Do not delegate Notion reads or writes to Claude」
- `docs/self-media/podcast/INDEX.md` 〈Notion 直連 LOCK（2026-07-15）〉的「讀寫 Notion 集數一律用 Codex 已設定的 `notion` MCP…不得繞道 Claude 消耗額度」
- `docs/self-media/podcast/cowork-workflow.md` 的「Claude／Cowork 不代讀寫 Notion」與「不把憑證或 Notion 工作交給 Claude」

## 本人原話

「notion你們兩個共同維護，包含cowork」

## 為什麼改

- 舊規則的理由有兩個：
  - 這台 Mac 是遠端操作的主機，本機 OAuth 版 Notion 連線在遠端 shell 會失敗（`docs/runbooks/notion-mcp-remote-host.md`）。
  - 避免消耗 Claude 額度。
  - 所以當時只讓 Codex 用 token-backed stdio `notion` MCP 操作。
- 新需求：本人提議把週三週五 Cowork 排程改成純雲端，資料從 Notion／Drive 讀，本機 VM 才能退役（討論 `.tmp/disk-space-strategy/discussion.md` R3–R19）。只准 Codex 讀寫，Cowork 就只能讀 Codex 轉述的回執，拿不到 live 頁面。
- 本人裁示：三方都可以維護。額度的顧慮由本人承擔，這則裁示就是授權。
- 第一個理由在 Claude 端已經不成立：2026-10-01 `claude mcp list` 顯示 **`claude.ai Notion` ✔ Connected**。它走 claude.ai 雲端中繼，不依賴本機 Keychain。

## 新規則

1. **誰可以讀寫**：Claude Code、Codex、Cowork 雲端排程都可以讀寫 Notion。
2. **各用自己的連線，不互抄憑證**

   | 誰          | 用哪條連線                                                                                                                           |
   | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
   | Codex       | 本機 token-backed stdio `notion` MCP（runbook 不變）                                                                                 |
   | Claude Code | `claude.ai Notion` connector（`mcp__claude_ai_Notion__*`）。不讀、不複製 Codex 的 integration token 或 `~/.codex/config.toml` 的憑證 |
   | Cowork      | trigger 上掛的 Notion connector（`mcp.notion.com`）                                                                                  |

   Claude Code 使用者設定裡另有一個 `notion`（HTTP，Needs authentication），那是用不到的舊設定，不作為 Claude 的連線。

   「各用自己的連線」只約束**用 connector 直接操作 Notion** 的工作。podcast 程式寫入時，用的是這台 Mac 的本機憑證，而不是執行者的 connector：
   - 錄音程式透過 `codex mcp get notion --json` 取得 stdio 設定（`tools/lib/notion-stdio-client.mjs:1-13`）。
   - 逐字稿工具預設讀 `~/.codex/config.toml`，也可以讀 `NOTION_TOKEN`（`sync-transcript-to-notion.mjs:64-75,194-231`）。

   Claude 可以啟動這些程式，但不讀取、不印出、不轉存 token。「Claude 可執行程式」也不代表已驗證 Claude 自己的 connector 能完成同樣的寫入。

3. **安全紀律（三方都適用，沿用舊 LOCK）**
   - 改之前先 fetch exact page，並核對頁名。只做窄改，不整頁取代。改完再 fetch 一次，核對 block 的順序與數量。
   - 不印出憑證、headers、token、cookie。
   - 不拿 Notion desktop 的 SQLite 快取，或本機的 `draft.md`，當作 live 頁面。
   - 自己這邊連不上，不代表 Notion 斷線。先查自己的連線狀態。
4. **寫入分工**
   - **為什麼不能只靠自律**（Codex R1 指出）：
     - 三個 connector 之間沒有共用鎖。
     - `data/delivery-jobs/ep<N>/latest.json` 只是進度紀錄，不是可原子取得的鎖。
     - delivery job 讀稿時會先放掉 writer guard（`tools/run-podcast-delivery-job.mjs:602-605`），之後才寫 Notion（`:858-861`）。所以「先查它閒著，再去改」一定有空窗。
   - **Podcast 集數頁**（「主題與內容」資料庫裡的錄音頁、逐字稿頁）：
     - 只能經由 podcast 程式寫入：`run-podcast-delivery-job.mjs`（錄前交付）、`sync-staged-recording-notion.mjs`（錄音稿同步）、`sync-transcript-to-notion.mjs`（錄後逐字稿）。
     - **只有 delivery job 持本機 production lock**（`run-podcast-delivery-job.mjs:946` 的 `withProductionLock`）。兩支 sync 工具**沒有**取這把鎖（Codex R2 查證：`sync-staged-recording-notion.mjs:16-33`、`sync-transcript-to-notion.mjs:1742-1787,1806-1837`），所以只在該集沒有 delivery job 執行或排程時手動執行。這是程序規則，不是程式保證。讓所有寫集數頁的 CLI 共用同一把鎖，列為 EP60 之後的改進（另案 PR）。
     - Claude 或 Codex 都可以**執行**這些程式。憑證由程式自己讀取，執行者不碰 token。
     - 任何一方（含 Cowork）都**不能用 connector 直接寫**集數頁。
     - **要改集數頁的內容**：沒有任何程式會去讀 review 裡的修改請求（Codex R2 查證）。正確做法是由 Code（Claude 或 Codex）審核後，改該程式讀的來源檔（錄前 delivery job：`draft.md`、`title-and-description.md`；錄音稿同步：`cowork/staged/` 的 `broadcast-script.md`、`title-and-description.md`；逐字稿同步：逐字稿來源與 corrections），再執行對應程式。既有頁的來源改版時，兩類程式的停法不同：
       - **錄音頁**（delivery job、錄音稿同步）會以 `NOTION_SOURCE_CHANGED_REVIEW_REQUIRED` 停下（`tools/lib/notion-recording-delivery.mjs:69-72`、`sync-staged-recording-notion.mjs:22-24`），交人工處理，不繞過。
       - **逐字稿工具**沒有這個錯誤碼。它把上次推上去的 live 頁尾 hash 記在 `data/notion-sync-state.json`；下次若比對不符，就以 exit 3 拒絕覆蓋（`sync-transcript-to-notion.mjs:6-11,1424-1436`）。`--accept-live-drift` 會強制覆蓋，工具自己標為高風險，只能在人工確認漂移來源之後使用。
       - 逐字稿工具不會搜尋或建立頁面，必須用 `--page-id` 指定。逐字稿工具第一次同步某頁時（`data/notion-sync-state.json` 沒有該 page ID），只會印 `live_drift=UNKNOWN`，不會擋（`sync-transcript-to-notion.mjs:1440-1445`）。這時必須先不帶 `--apply` 跑一次，並 fetch 該頁，人工確認頁尾沒有本人手改，確認後才能 `--apply`。這是程序規則，不是程式保證。讓它在沒有紀錄時 fail-closed，已併入改進項 `podcast-notion-sync-shared-lock`。
     - Cowork 沒有本機程式可跑，它的修改建議寫在回報裡，由 Code 決定要不要改來源。
     - 既有條件照舊：
       - 同步前，由非主筆的一方驗當版內容。
       - 本人手改的頁、沒有歸屬回執的頁，保留原件，交人工核對。錄音頁程式有實作這條；逐字稿工具第一次同步時沒有，要照上面的人工確認流程。
       - 不建立第二頁。
     - delivery job 目前沒有「暫停某一集」的機制，所以**不提供人工接手集數頁的路徑**。之後需要的話，另開 PR 做 hold 機制。
   - **其他 Notion 頁面**（非集數頁）：
     - 三方都可以用自己的 connector 直接維護。
     - 做法：改之前 fetch exact，只做窄改，改完讀回。
     - 讀回時如果發現不是自己做的變動，就停手回報，不要覆蓋。
   - `tools/build-cowork-brief.mjs:1688` 產生的「Cowork 排程只讀回報」，是研究／寫稿階段對 repo 檔的限制（R047），不是 Notion 禁令。本次不改程式。
5. **收據**：任何一方寫入 Notion，都要留下 exact page／block ID 與讀回時間。沒有收據就不宣稱「已同步」。
   - 例外，照實寫出：逐字稿工具目前會讀回，並把 after snapshot 寫在 `--out-dir`（`sync-transcript-to-notion.mjs:901-902`），但**沒有記錄明確的讀回時間**。`synced_at` 是讀回之後寫 sidecar 的時間，不能拿來當讀回時間。
   - 補上之前，逐字稿同步的收據只能寫「已讀回、時間未記錄」，不滿足本條的讀回時間要求。補 `readback_at` 已併入改進項 `podcast-notion-sync-shared-lock`。
   - 對外狀態也要跟著這條走：逐字稿同步在補上 `readback_at` 之前，任何一方（包括 Cowork 的回報）都**不得**說「Notion 已同步」，只能說「逐字稿已寫入並讀回，讀回時間未記錄（收據未完成）」。

## 本次一併修改

- `AGENTS.md`〈Notion On This Host〉
- `docs/runbooks/notion-mcp-remote-host.md` 的 Required Workflow 第 1 條：改成「Codex 用自己的連線，不把 Codex 的 Notion 工作轉給 Claude」，並指回本檔。
- `docs/self-media/podcast/INDEX.md` 〈Notion 直連 LOCK〉
- `docs/self-media/podcast/cowork-workflow.md` 相關兩段

podcast 的兩個檔在 private repo `docs/self-media`，它的工作樹裡已經有別人還沒 commit 的修改。所以這次只改工作樹，不替那個 repo commit。

## 尚未實測（不把裁示當作寫入成功的證據）

- Claude 端 `claude.ai Notion` 顯示 Connected，只代表連線還在。它不代表對某一頁有寫入權限，也不代表寫入後能讀回。
- Cowork trigger 上的 Notion connector 能不能寫入，同樣還沒實測過。
- 任何一方第一次實際寫入 Notion 時，都要留下 exact page／block ID 和讀回收據。在那之前，不宣稱「某方已能維護 Notion」。

## 不在本次範圍

- 排程改成純雲端、Cowork 狀態頁、Drive 投影包：另外寫 decision。那是本人的提議，排在 EP60 之後。設計草案在上述討論的 R7、R9、R11。
- 程式碼：delivery job 寫 Notion 的程式不改。

## 覆核紀錄

- Codex R1（2026-10-01 06:20）：`NOT SIGNED`，指出五點：
  1. 「單一 writer」沒有跨 connector 的機制。
  2. `cowork-workflow.md` 還殘留 5 處舊的分工寫法（第 49、128、139、154、157 行）。
  3. runbook 用了禁用的 `codex exec` 救援命令。
  4. 文件寫「簽字見文末」，但文末其實沒有簽字。
  5. 跨 repo 連結依賴目錄掛載方式。
  - 本版已逐項修正：§4 改為「集數頁只經 podcast 程式寫入」；殘留寫法統一改掉；runbook 改用 launcher；本段取代原本的預先簽字寫法；連結加註前提。
- Codex R2（2026-10-01 06:27）：`NOT SIGNED`，指出三點：
  1. 「review 修改請求由程式套用」沒有 consumer。
  2. 兩支 sync 工具沒有取 production lock，卻被寫成持鎖。
  3. workflow 對頁 ID 來源與收據位置的說法和實作不符。
  - 本版已修正：改寫成「審核後改來源再跑程式」；明寫只有 delivery job 持鎖、sync 工具是受控手動入口，共用鎖列為後續 PR；workflow 兩句依實作改寫。
- Codex R3（2026-10-01 06:32）：`NOT SIGNED`，指出四點：
  1. workflow 用「同步程式」一詞涵蓋三支工具，逐字稿工具的頁面定位與回執路徑因此寫錯。
  2. `NOTION_SOURCE_CHANGED_REVIEW_REQUIRED` 被套用到逐字稿工具，但它沒有這個錯誤碼。
  3. 程式用的憑證與 connector 身分沒有分清楚。
  4. workflow 漏寫「未排程」。
     本版已修正：錄音頁與逐字稿工具分開寫（`--page-id`、`notion-redo-summary.json`／`data/notion-sync-state.json`、exit 3 漂移 gate、`--accept-live-drift`）；新增憑證說明；補上「未排程」；INDEX 註明是程序規則。
- Codex R4（2026-10-01 06:36）：`NOT SIGNED`，指出兩點：
  1. 逐字稿工具第一次同步、還沒有 sidecar 時，不會擋下沒有歸屬的頁尾，但文件寫成所有工具都有這項保護。
  2. workflow 把三支工具的回執欄位寫成同一套。
     本版修正：首跑改為如實寫出限制，並加上人工確認流程（先不帶 `--apply` 跑、fetch 頁面確認）；fail-closed 列入改進項。回執欄位改成按工具分列，這是讀了 `run-podcast-delivery-job.mjs:867-874`、`notion-recording-delivery.mjs:125-127`、`sync-transcript-to-notion.mjs:2004-2011` 之後寫的。
- Codex R5（2026-10-01 06:41）：`NOT SIGNED`，指出兩點：
  1. 逐字稿工具沒有明確的讀回時間，但 §5 要求要有；workflow 又把「共同最小資訊」寫得比 §5 的要求還少。
  2. 欄位清單漏了 `layout_version` 等欄位。
     本版修正：§5 照實寫出例外（「已讀回、時間未記錄」，不拿 `synced_at` 充當讀回時間）；workflow 改成「主要欄位，不是完整 schema」，補上 `layout_version`，並標明逐字稿工具沒有讀回時間；改進項併入補 `readback_at`。
- Codex R6（2026-10-01 06:45）：`NOT SIGNED`。問題：workflow 讓不符合 §5 的逐字稿收據，也能觸發不加任何限定的「Notion 已同步」對外回報。
  - 本版修正：§5 與 workflow 都改成逐字稿只能回報「已寫入並讀回、讀回時間未記錄（收據未完成）」。
  - 改進項的交叉引用改指 §4、§5。
- Codex R7（2026-10-01 06:48）：`SIGN-OFF`。簽字範圍：R052 文件規則和目前已核對的程式行為一致。
  - 沒有驗證的項目：Claude／Cowork connector 對特定頁面的權限、自然排程、live Notion 寫入讀回。
  - 共用鎖、首跑 fail-closed、`readback_at` 三項仍是已揭露的限制，由改進項另案實作，並要用實際 consumer 驗收。
- SIGN-OFF (Claude)：同意以本版為定案。
