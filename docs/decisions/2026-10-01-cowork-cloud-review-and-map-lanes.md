# Cowork 改純雲端：週四週六口吻審稿線（v2.3）＋週三產業地圖發布線（v2.11）

日期：2026-10-01

狀態：Claude 與 Codex 雙向明文簽字，簽的是**實作前設計**。

| 線           | Codex 簽字 | Claude 簽字 |
| ------------ | ---------- | ----------- |
| 審稿線 v2.3  | R14        | R35         |
| 地圖線 v2.11 | R34        | R35         |

討論全文在 `.tmp/cowork-cloud-migration/discussion.md`（R1–R35）。該檔不進 git，所以本檔自成一體。

本人裁示（podcast `decisions/owner-rulings.jsonl`）：R053、R054、R055、R056、R057、R058。

推翻：podcast R047 交給 Cowork 的「錄音日狀態回報＋週三 Artifact（本機 VM）」分工。依 R053、R055，Cowork 只負責事後的口吻建議。

## 本人原話

- R053：「cowork其實只要在週四跟週六去讀notion的週三週五podcast原稿，然後給出口吻跟品味的修改建議然後回饋在noiton，放在一個你們約定好可以讀的地方即可，你跟codex要固定在錄節目前一天觸發去看這個優化建議到你們持續優化的腳本或程式中，然後週三跟週五你主筆，codex互審」
- R054：「用telegram bot推播」（錄音日狀態推播）
- R055：「cowork只負責事後優化建議，當然就不用開」
- R056：「不是跟你說過已播完，去看rss就好」
- R057：「產業地圖一樣用notion這樣會比較省硬碟空間對吧」
- R058：「甲」（地圖線接受偶爾停在舊版或 pending，需要人工修）

## 為什麼

舊的 Cowork 排程（`trig_01MdbaS6jd2FfFLD9NXCPvp5`）用 `device_bash` 在本機 Claude VM 裡讀寫 podcast 資料夾，VM 用 du 量約 8.5 GiB。本人要把排程搬到雲端讀 Notion，好讓 VM 能退役。這個舊 trigger 已在 2026-10-01 改成 `enabled=false`。

## 共同事實（2026-10-01 實測）

- **純雲端 routine**（不綁 folder、不綁 device）可以自然觸發，在 Anthropic 的沙箱裡執行，也能推播（回傳 `Mobile push requested.`）。台股的兩支 routine 從 9/17 起每個交易日都有 run 紀錄。
- **陷阱：** 純雲端 routine 的 `allowed_tools` 預設仍然包含 `mcp__remote-devices__device_bash`。不綁 device，不等於碰不到 Mac。新 routine 要整個拿掉 remote-devices server。
- **Notion connector 的權限等同本人的 OAuth。** `permitted_tools=[]` 等於完全不收窄：實測可用的工具有 44 個，包括 `update-page`、`move-pages`。prompt 裡的規則不是 ACL。
- **Mac 的 `claude -p` 載不到 Artifact 工具**（claude-code #80606 回報）。無人值守的 Artifact 發布只能交給雲端 routine。官方免核准重發必須五個條件同時成立，平台並沒有文件保證的「舊 base 原子拒絕」。

## 審稿線 v2.3

### 元件

| 元件                                                                                                                                 | 寫入者                                          | 現況                                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------------------------------- |
| Notion「韭菜之聲｜Cowork 審稿區」（`3ec41c31-5276-8171-a4b8-c8d04ee64396`，掛在 韭菜之聲IP 底下）                                    | Claude 建一次                                   | 已建、已讀回；程式 integration 讀寫都已實證        |
| 待審清單（`…81f8-9faf-db521bb829af`）：`expect` 行（registry 的 exact EP＋air_date）＋ `row` 行（只收內外兩層都 `DELIVERED` 的交付） | `publish-review-index-to-notion.mjs`（Codex）   | 已寫入並讀回                                       |
| 口吻品味準則投影（`…81f9-bf9f-e48d0804c2d9`）：三份 canonical 的最小片段，附各來源 SHA；`criteria_sha256`＝正文的 hash               | `publish-voice-criteria-to-notion.mjs`（Codex） | 已寫入並讀回                                       |
| 雲端審稿 routine `trig_01U3eu1AMvsNmh5gzYHigYLp`（週四、週六台北 09:30；不帶 remote-devices；只接 Notion；推播開啟）                 | Claude（RemoteTrigger create）                  | **停用中**；Run now 煙測已通過                     |
| 審稿頁：第一個區塊是 json code block（`cowork-review/1`）；每次只新建、永不更新                                                      | 雲端 routine                                    | 指令：`.tmp/review-line-impl/prompt-review-v23.md` |
| intake 契約 `tools/lib/cowork-review-contract.mjs`                                                                                   | Claude                                          | 純函式加測試；與 Codex 逐輪互審中                  |
| intake runner（週二、週四 20:00）＋處置帳本＋consumer 接線                                                                           | Claude                                          | 尚未實作                                           |

### 確定性契約（摘要）

**header 三欄互斥：**

| 欄位                 | 可用值                                               |
| -------------------- | ---------------------------------------------------- |
| `review_status`      | `ok_n`、`ok_0`、`no_episode`                         |
| `source_freshness`   | `fresh`、`source_stale`（`no_episode` 時為 `n/a`）   |
| `criteria_freshness` | `match`、`criteria_stale`（`no_episode` 時為 `n/a`） |

兩個 freshness 不能自行宣告，必須能由欄位推導出來：

- `source_freshness`：比較 `page_last_edited_time` 與 `readback_at`。
- `criteria_freshness`：比較 expected 與 seen。

**key 格式：** `EP<N>｜<page_id>｜<projection_sha256 前 12 碼>｜<criteria_sha256 前 12 碼>`。`no_episode` 頁的 key 是 `no_episode｜<air_date>`，只帶最小欄位，而且 notes 必填。

**建議的初始狀態與優先序：** `not_applicable_stale` ＞ `provisional` ＞ `new`。

- `source_stale` 時，逐字比對最新交付版的**單一段落**：先做 NFC、把空白壓成一格、頭尾 trim，再以 code point 計數。
- `criteria_stale` 時標成 `provisional`，要等雙方依當前 canonical 重核後，才能進主筆 brief。

**baseline 檢查（`EPISODE_PAGE_BASELINE_MISMATCH`）：**

- 拿 `data/delivery-jobs/ep<N>/latest.json` 的 `notion.managed_ids`、`readback_sha256`、title，比對 live 頁的完整 children。
- 只宣稱「與已驗的程式 baseline 不符」，不歸因是誰改的。
- 缺 baseline 時 fail closed（`BASELINE_UNAVAILABLE`）。
- verifier 只給 intake 用；交付同步路徑一行都不改，只做兩件事：export `children()`、在最終 state 加 `title`。

### 殘餘風險

- Cowork 技術上可以在任何頁面底下建頁、改頁。防線只有兩層：prompt 規則，以及事後的 baseline 偵測。
- 待審清單只收 `DELIVERED` 的交付。EP55、EP57、EP58、EP59 的 delivery state 都沒有走到 `DELIVERED`，同樣情況下週四、週六只會產出 `no_episode`。

## 週三地圖線 v2.11（R058：甲）

- **Mac 產出完整成品。** 錄音日 gate（台北當日、週三 slot、exact ep）加上來源凍結。LLM 只產「提案 JSON」，由 runner 做確定性渲染；checker 另外產生獨立的 validation receipt。
- **不可變候選頁。** generation 在 Mac 本機 `mkdir` 鎖下分配；遇到殘鎖就 fail closed，不自動回收。Notion 寫入時切塊（每段 rich-text ≤1,800 字元、每個 code block ≤100 段），走 staging 再 ready。
- **雲端 publisher。** 21:10、23:10 兩個時窗，加上 NOOP 原生讀回。發布 gate 要求下列條件**全部**成立：
  - ready 頁、獨立的 validation receipt、讀回重組後的成品 SHA，三者精確相符
  - 同一 generation 是唯一一頁
  - 發布前先寫 intent
  - 永不 `force`、永不 delete
- **週四只做唯讀稽核**，只代表稽核那一刻的觀測。
- **安全性質（照實寫）：**
  - 只發布當場重驗通過的候選。
  - 週三盡力收斂；週四偵測到失配時標 pending 並通知。
  - 帶 receipt 的結果可以追溯。
- **不保證：**
  - 嚴格互斥：沒有原子原語，也沒有文件保證。
  - 不會短暫倒退、不會重複發布。
  - 一定收斂：失配可能持續到人工處置為止。
  - 每次發布都有完整收據。
- **寫入規則：**
  - 唯讀讀回不受錄音日 gate 限制。
  - 例行寫入必須同時符合錄音日、週三 slot、active episode（`wednesday-artifact.md:96`）。
  - 非錄音日的一次性寫入，每次都要本人當次明示授權。
- **時程：** 2026-10-07(Wed) 當週標 pending。2026-10-14(Wed) 只是**目標**，能否上線看三層收據：隔離測試、正式受控、自然 run。

## 驗收階梯（兩線共用）

1. 隔離 witness：測試頁、測試 Artifact、測試 routine。審稿線另要做越界偵測（新增子頁、同一 ID 改字）。
2. 正式 ID 受控 Run now。
3. 自然 run，同時要求 run log 中 device 呼叫為 0 次。

**Run now 不算自然 run**，設計上的簽字也不等於上線驗收。

## VM 退役的獨立 gate

依序全部通過才算：

1. 10/02 舊 trigger 沒有新的 run。
2. 新任務完成兩次自然 run，且 device 呼叫為 0 次。
3. 兩支台股 routine 各抽最近 5 次 run，device 呼叫皆為 0 次。
4. 備份 `local-agent-mode-sessions`。
5. 結束 Desktop，確認 `lsof` 沒有占用。
6. 刪除 `vm_bundles`，並量 `df` 前後差。
7. 觀察到下一次自然 run，確認 VM 沒有被重建。

## 相關

- R052 Notion 共同維護：[2026-10-01-notion-joint-maintenance](./2026-10-01-notion-joint-maintenance.md)
- 實作收據：`.tmp/cowork-cloud-migration/impl-receipts.md`
- R056「已播完以 RSS 為準」已實作，Codex R3 判 LGTM 10/10/10 並雙簽：`prepare-industry-map-week.mjs` 在 finalize 當下用 `sync-published-registry.py --proof` 重驗 RSS。EP59 已以 RSS 證明 finalize 為 covered。
