# 三方共識即決定 · 非收斂裁決機制

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§3.1–3.2 三輪未簽字後仍須裁決、不得問 user 的強制流程，以及 §4 對應自測；§11 對鐵律 9 的「review 超過 3 輪不收斂→開裁決輪、不是停點」修改。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- **日期**：2026-08-05
- **狀態**：**SIGNED · 2:0 · 生效**（Codex 保留意見無；Qwen 兩條保留意見見 §7）
- **裁決紀錄**：`.tmp/consensus-mechanism/`（`codex.log` / `qwen.log` / `*-exchange.log` / `GROUND-TRUTH.md`）
- **falsification 條件**：見 §8。**沒有 §8 就只能標「暫行」，不得標「共識」。**

> ⚠️ **本文件是可被推翻的紀錄，不是不可質疑的定案。**
> 「三方共識」這個標籤本身就是新的權威 artifact —— 貼上去之後，後人質疑它會感覺像在違反共識。
> 那正是本 repo 一再吃虧的假 all-clear。要推翻本決議，帶 §8 的任一條件來，不需要先取得誰的同意。

---

## 1. 起因：兩條鐵律在交集處打架

user 逐字指示：

> 「你們三方討論完就直接做，這種程式碼的事情你們要有充分討論的機制，
> 然後達到共識代替我下決定，更新到規範內」

| 鐵律 | 現行文字                                                | 在「程式碼問題長期不收斂」的交集指向 |
| ---- | ------------------------------------------------------- | ------------------------------------ |
| 9    | 真停點僅限 …／**review 超過 3 輪不收斂**／…             | 停下來問 user                        |
| 14   | A/B level 決策不問用戶…程式碼問題直接開 multi-LLM round | 三方自己決                           |

**Founding violation #1／#2**：候選 6 五輪審查（8/7/5 → 9/8/6 → 9/8/8 → 9/8.5/7.5 → 8.5/8/8）
未簽字，Claude 依鐵律 9 停止並向 user 提 A/B/C **兩次**，
兩次都違反鐵律 14 與 memory `feedback_stop_asking_abc`。

**規則有洞時，執行者會挑對自己輕鬆的那條。** 這不是紀律問題，是規範缺陷。

## 2. 分界：誰決定什麼

### 2.1 兩層判準（Qwen 修正 Claude 草案，Codex 附議）

1. **git 不能回復** → 問 user。（不變）
2. **git 能回復，但會產出別人會依賴的權威 artifact** → **仍由三方決**，
   但決議必須附 **probe 清單 ＋ 存活下來的攻擊**；
   **擋不住的 gate 不得以「已關閉」身份 merge**（只能以明示的非權威身份出貨，或 DEFER）。
3. 其餘 → 三方決。

**權威 artifact 清單**：gate · baseline · index · decision doc · receipt · authority flip。

> 理由（Qwen 原句）：git revert 撤得掉文字，撤不掉「別人已經當真」的信任狀態。
> 本 repo 自己就是活證據 —— `eslint.config.js` 那句「fully eradicated — ZERO occurrences」
> 寫下時語法上為真，之後世界漂移，它就成了半年的假 all-clear。

### 2.2 bucket 歸屬有爭議時

**預設歸低升級 bucket（三方決）。** 誤判「不升級」可被 §6 的 user 介入救回；
誤判「升級」正是本機制要修的病。**不對稱，所以預設方向唯一。**

### 2.3 仍必須問 user

產品方向與功能取捨 · 商業判斷 · 對外具名／公開發布 · 花錢 ·
動到真實第三方或不可逆的外部 mutation（live TLS、rotate secret、刪除外部資源）·
與既有 owner 裁定衝突。

## 3. 裁決輪（Arbitration Round）

### 3.1 觸發

任一成立即觸發，**不得停下來問 user**：

- 對抗審查達 **3 輪未簽字**
- 任一維度分數**連兩輪不上升**
- 出現**分數回退**

### 3.2 流程

1. **各方獨立提交**（不看彼此草稿）：`MIN_SHIPPABLE` / `BLOCKERS`（附 file:line 與
   「不修會怎樣」）/ `VOTE`（`SPLIT`／`CONTINUE`／`DEFER`）/ `IF_I_LOSE`
2. **主持人實跑複驗**兩造的 load-bearing 宣稱，產出 `GROUND-TRUTH.md`。
   **交鋒以複驗為準，不以任一方轉述為準 —— 包含主持人自己的。**
3. **交換原文**（鐵律 12），逐條 concede 或反駁
4. **決議**（見 §3.3）
5. 結果寫進 decision doc，含三方原始立場、各方跑過的 probe（**mutation ＋ 輸出，不是結論**）、
   以及 §8 的 falsification 條件。**輸的一方的 `IF_I_LOSE` 逐字保留。**

### 3.3 投票權：Claude 不投票

> 🜕 **本節的投票機制目前無法執行，勿照著跑。** 用戶 2026-08-22 停用 Qwen（CLAUDE.md §情境觸發「不得再派」），
> 而下面這條把兩個投票席位之一指名為 Qwen。少一個投票者之後，`2:0`／`1:1 → tiebreaker` 沒有任何合法組態。
> **這裡不自行改寫成兩方或讓 Claude 補位**：`:84` 記載 Claude 不投票的理由是「結構性雙算」，
> 讓 arbiter 兼投票者正是這份決議要防的東西。需要一輪新的共識或 owner 裁定，不是靜默重新詮釋。

**Codex : Qwen 2:0 定案；1:1 → tiebreaker（第四個獨立 session，只讀三方原文與 diff）一票定案。**

> 理由（Qwen）：球員兼裁判的問題不在 Claude 會不會投錯，而在**結構性雙算** ——
> brief 是 Claude 寫的、decision doc 是 Claude 草的、選項框架是 Claude 排的，
> 再給 Claude 一票，等於 framing 權力被計了兩次。
> 而本次事故的當事人正是 Claude 的判斷。

**主持人的框架權同樣是違規載體**（brief 措辭、附錄取捨、事實陳述的取捨）——
這是 §5 probe 清單義務存在的原因。

### 3.4 hard blocker 不可被投票掉（Codex）

**已重現的事實性缺陷（`REPRODUCIBLE_DEFECT`）不得以多數票排除。**
它只能被「修好」或「證明不可重現」移除。
**`2:1` 不得稱為「共識」** —— 只能記為「多數裁決」，異議與 `IF_I_LOSE` 逐字入檔。

### 3.5 CONTINUE 的終止條件（Qwen）

**`CONTINUE` 票必須附終止條件**（下一輪攻什麼軸、什麼證據出現就收）。
**連兩張無新證據的 CONTINUE → 強制改投 SPLIT／DEFER 或開 tiebreaker。**
否則裁決輪只是無限迴圈的新名字。

### 3.6 分數只是背景音（Qwen）

裁決對象是 **存活 findings 清單**，不是分數。
分數必須帶 **methodology tag**（`live-verified` / `static-only`）；
**`static-only` 的分數不得作為簽字依據**（鐵律 8 的教訓）。

### 3.7 DEFER 的有效條件（Qwen）

`DEFER` 不附 **owner ＋ reopen trigger** 者無效。
（教訓：64 個 backlog 項目靜默死在 `.tmp/`。）

### 3.8 tiebreaker 限制（Codex）

tiebreaker **不得自行發明第四方案**，只能在既有選項中擇一。

## 4. Claude 的角色限制

- Claude 是 **on-record arbiter**，不是決定者，**不投票**。
- Claude **不得**把三方已收斂的結論再包裝成選項丟給 user。
- **自測**：如果我正在為 user 草擬 A/B/C，而該題落在 §2 的「三方決」→
  **那個動作本身就是違規訊號**，立刻改開裁決輪。

## 5. probe 清單義務

裁決紀錄若只有結論沒有攻擊清單，後人無法判斷「哪片域沒測過」。
**紀錄必須讓下一個 audit 看得出未測域。**

## 6. user 介入

user 隨時可推翻任何共識。這不是機制失效，是 owner 權限。
但 **Claude 不得主動製造介入需求**。

## 7. Qwen 的保留意見（逐字保留）

1. **A3 投票權**：主持人裁「Claude 不投票」，我支持；但對方原文明確反對
   （「實質改成兩方制」），未 concede。依機制自身的規則，此條應以**多數裁決**（非共識）入檔，
   對方反對意見與 IF_I_LOSE 逐字保留 —— **機制要先對自己演示如何對待異議。**
2. **pre-response hook 不可攜**：各 CLI 未提供 hook 點之前，
   `verify:local:static` 的 `check:consensus-pending` 是唯一硬層，
   decision doc 應如實標註此限制，**不得宣稱三層皆已就緒**。

## 8. falsification 條件（沒有這節就只能標「暫行」）

出現以下任一，本決議自動失效並須重開裁決輪：

1. 裁決輪跑完但 `check:consensus-pending` 從未在任何 CI run 真正失敗過（gate 沒牙）
2. 任一 `REPRODUCIBLE_DEFECT` 被多數票排除而後在 production 出現
3. 連續兩次裁決輪的結論與主持人 brief 的初步立場完全一致（框架權未被有效約束）
4. 出現第三次向 user 丟 A/B/C 的工程題升級
5. `DEFER` 項目超過 30 天無人碰且 reopen trigger 未觸發

## 9. 執行狀態

- `check:consensus-pending`（規格見 §10）—— **未實作**，Part 2 的一部分
- CLAUDE.md 鐵律 9／14 的修改 —— 見 §11
- 首次適用：候選 6 → 裁決輪 2:0 `SPLIT`，見 `2026-08-02-deepening-candidates-chain.md`

## 10. `check:consensus-pending` 規格（Qwen，待實作）

**掃**：`.tmp/consensus-mechanism/` 的題目 manifest。

**失敗條件**（任一 → exit 1）：

1. 存在 `status=DRAFT`／未簽字題目且無對應裁決輪 artifact
2. 工程題卻標 `ASK_USER`
3. `REPRODUCIBLE_DEFECT` 出現在 `MIN_SHIPPABLE`
4. `SPLIT` 但缺一半的 receipt
5. 全歧異或平手而無 tiebreaker 紀錄
6. `status=final` 而 `falsification_conditions` 為空
7. ballot hash 與存檔原文不符（tamper）

**掛在哪（三層，不是多選）**：

| 層  | 位置                      | 強度                                     | 可攜               |
| --- | ------------------------- | ---------------------------------------- | ------------------ |
| 1   | `launch-*.sh` 啟動注入    | warning（印未簽字題目＋模板）            | 是                 |
| 2   | **`verify:local:static`** | **exit 1 —— 未簽字題目搭不上任何 merge** | **是（唯一硬層）** |
| 3   | pre-response hook         | 最早抓意圖                               | **否**（見 §7.2）  |

**Mutation 測試**（`tests/scripts/check-consensus-pending.test.mjs`，進 CI）：
M1 DRAFT＋無 manifest → exit 1 且點名 · M2 完整 manifest → exit 0 ·
M3 工程題＋ASK_USER → exit 1 · M4 REPRODUCIBLE_DEFECT 在 MIN_SHIPPABLE → exit 1 ·
M5 SPLIT 缺一半 receipt → exit 1 · M6 篡改 ballot hash → exit 1 ·
M7 final＋falsification 空 → exit 1 ·
**M8（fail-on-old）重放本次事故時間線（未簽字候選 6 ＋ 兩次 A/B/C）→ 必須報警**。

## 11. 對 CLAUDE.md 的修改

**鐵律 9**：停點清單中的「review 超過 3 輪不收斂」改為
「→ 開裁決輪（`2026-08-05-trio-consensus-decides.md`），**不是**停點」。

**鐵律 14**：補 pointer 指向本決議。

CLAUDE.md 只加 **一行 trigger ＋ pointer**（升級 ratchet：禁把全文塞進 CLAUDE.md）。

## 12. 機制對自身的管轄

本決議自己就是權威 artifact。**日後修改必須走新裁決輪或 user，不得由主持人單方修。**
