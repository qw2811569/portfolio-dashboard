# Podcast raw 備份 — A3 CAS 契約的實務降級版（三方定案 ＋ 用戶裁決）

- 日期：2026-07-30
- 參與：Codex（設計／impl）· Qwen（hostile QA／獨立驗算）· Claude（ground-truth／仲裁）· 用戶（backend 裁決）
- 母決議：`2026-07-27-podcast-asset-architecture.md` 決策 A（A3）
- 前置：本文接續 R1／R2 兩輪三方零保留共識（過程在 `.tmp/ep41/`），
  但**用戶在共識之後換掉了 backend**，所以本文同時記錄「談定了什麼」與「實際落地的是什麼」。

---

## 事情怎麼變的

三方花兩輪把 A3 的 CAS 契約談到零保留：公開 GCS bucket、create-only、
generation-pinned readback、匿名 GET 可重驗、遠端一律不刪。工期估 4–6 個工作日，
用戶本人要花 60–105 分鐘（建 bucket／IAM／逐份核准）。

然後用戶說了一句：

> 「Google Drive 你把它變成每次我要做 podcast 的內容，固定上傳不就好了？」

**這句話合法地砍掉了「公開可重驗」這個需求。** 他要的是備份，不是存證。
三方談的是存證，所以那份契約有一大半在新 backend 上失效或變得不必要。

**本文的核心紀律：換了備份，就不准繼續用存證的口吻說話。**

---

## 為什麼不走 Google Drive MCP（實測後放棄）

- `create_file`／`download_file_content` 都要求檔案以 base64 穿過模型 context。
  實測最大一份 raw 4.10 MB → base64 5.46 MB；一集引用集 30.1 MB。**傳不動。**
- `get_file_metadata` **不回 `md5Checksum`**，所以「傳過去有沒有壞」只能整份下載重算，
  同樣穿 context。**傳不了，也驗不了。**
- 實測 1.4 KB 那份確實傳成功（`fileSize` 1467 相符），但驗證要靠人手搬 base64，
  當場就搬錯一次。**過程需要人手工搬 bytes 的方案，本質上不可靠。**

改走 **rclone**：硬碟直推 Drive，不經 context，`rclone check` 逐檔比對 MD5，可續傳。
一次性設定要用戶本人在瀏覽器授權（OAuth 是他的憑證，不可代勞）。

同一個原則後來又用了一次：Notion 逐字稿也改成
`tools/sync-transcript-to-notion.mjs` 直接打 REST API，bytes 不進任何模型 context。
（先前手貼 8,309 字，兩次都貼錯。）

---

## A3 的 16 條契約，換 backend 後剩什麼

Qwen 逐條判定，Claude 複驗。分四類：

### ✅ 完整倖存（2 條）

| # | 條款 | 為什麼活下來 |
| --- | --- | --- |
| 2 | gate 不碰網路 | 與 backend 無關。`backup-raw.mjs --check` 純本機零網路，上傳是獨立一步。避免了「斷網假綠」 |
| 12 | Step 0 `.gitignore` 護欄 | 與 backend 無關，且新方案正確依賴它 |

### 🔵 真的不需要了（用戶合法放棄，pivot 正確）

- **匿名公開 restore**、**`public_eligibility` 欄**、**world-readable bucket**。
  這些是存證才需要、備份不需要的東西。私人備份不需要別人能驗。

### 🔴 還需要、但這個 backend 結構性給不了

| 條款 | Drive 的實況 |
| --- | --- |
| create-only／不可覆寫 | Drive 無 `ifGenerationMatch`；`rclone copy` 不是 create-only |
| 遠端一律不刪／retention 分級 | Drive 無 WORM／retention-lock，垃圾桶會清 |
| generation-pinned readback | Drive 不對 rclone 暴露 generation |

**這三條寫進 `honest_limits`，明文降級，不再宣稱「證據不會被動」。**
唯一的緩衝是 content-addressing 本身：`data/raw` 的檔名即 sha，
同名⟺同內容，所以正常路徑下 `rclone copy` 的覆寫風險不發生。
**但這個保護只涵蓋 `data/raw`，不涵蓋校準輸入**（見下）。

### ⚪ 原則仍在、pivot 完全沒做（債務，不是被解決）

`#7` refs 須指向 durable bytes ／ `#8` derived artifact 帶 refs ／ `#9` source_class ⊥ provenance_mode ／
`#10` legacy 三層 attestation ＋ pack 進 git ／ `#11` revision_key 由 receipt 產生 ／
`#13` calibration 葉節點誠實標註 ／ `#14` sector-board evidence 缺牙 ／ `#15` `_formula` 誠實 bug ／
`#16` collector refactor 前提未落地。

**這九條是 provenance 問題不是 storage 問題，換 backend 不會碰到它們。**
列為 follow-up，見文末。

---

## 實際落地的東西

### 1 · `tools/backup-raw.mjs`

```
--check   純本機零網路，驗收據涵蓋現有 raw   → 掛進 check-all（19 關之一）
預設      rclone copy → rclone check → 寫收據 → 獨立一步，不掛 gate
```

遠端 `gdrive:韭菜之聲-raw-備份`（可用 `PODCAST_RAW_REMOTE` 覆寫）。

### 2 · 涵蓋兩批，不是一批

| 批 | 份數 | 大小 | 性質 |
| --- | ---: | ---: | --- |
| `data/raw` | 76 | 35.8 MB | content-addressed，檔名即 sha |
| `.cache/twse` 的 `bfi_/t86_/mi_*` | 183 | 320.8 MB | **mutable cache 檔名**，非 content-addressed |

排除 `calib_raw.json`（320 MB 重複 aggregate）。
遠端實況（`rclone size` 直接問 Drive 驗證）：**259 objects / 356,594,114 bytes**。

**為什麼校準輸入非收不可**：`check-market-pack` 判法人交叉驗紅綠，用的是
`flow-tolerance-calibration.json` 的十個 `per_actor_leg[key].floor`
（`check-market-pack.mjs:125-134,438-450`）。那十個值由 60 個交易日校準而來，
其 exact inputs 實測 **179/180 不在 `data/raw`** ——
`calibrate-flow-tolerance.mjs:48-83` 跑一段嵌入 Python 直接抓 TWSE 寫 `.cache/twse`，
**完全不經 `fetchOfficial`／`freezeRaw`**。

只備 `data/raw` 等於**備了次要的、讓最關鍵的裸奔**，而 gate 還印綠勾。
這是「假誠實訊號比沒有更危險」的教科書案例。

### 3 · 收據的四條誠實限制

1. 只證明寫入當下遠端與本機一致；不證明之後沒有人去 Drive 刪掉它們。
2. 私人雲端備份，不是可公開重驗的存證。
3. Drive 無 WORM、`rclone copy` 非 create-only；A3 的「不刪」「不覆寫」給不了，只能靠人不刪。
4. 校準輸入是 mutable cache 檔名；官方修訂後同名覆寫，**舊版不會留下**。
   備份只是止血，真正的修法是讓 calibrate 走 `freezeRaw`。

### 4 · 收據不進 git

`data/raw-backup-receipt.json` 明擋在 `.gitignore`。
它宣稱「這台機器把 raw 備份到某個私人 Drive 了」——進 git 之後，
乾淨 clone 會拿到一張自己**無法查證、也無法據以 restore** 的別人家備份聲明，
而 `check-all` 會對它印 PASS ＝ **假綠**。收據是生產者機器的本機狀態，不是可攜產物。

### 5 · gate 可攜性

沒有 `data/raw` 時（乾淨 clone／CI）印「不適用（非生產者機器）」並警告該環境無法重驗；
**有 raw 卻沒收據仍然紅——這裡不是逃生口。** 兩側都驗過。

### 6 · 誠實訊號不能被 aggregator 吃掉

`ep-deliverables.check-all.mjs:27` 只取子 gate 輸出的 `split('\n')[0]`。
`--check` 原本第一行是裝飾標題，導致 PASS/FAIL 原因與 ⚠ 警告**永遠不顯示**。
**這關最該守的就是誠實訊號，結果它自己破了。** 已改成第一行即結論。

**通用教訓**：任何要掛進 aggregate gate 的 checker，第一行必須是結論，不是標題。

---

## 對用戶的正確講法

不能講「每一集的物證都還在」。要講：

> 現在幫你備份到雲端的，是每一集用到的**原始來源檔**，加上**決定數字過不過關的校準檔**。
> Mac 壞了，這兩批救得回來。
> 但校準檔是用一般檔名存的，官方哪天改了數字、同名蓋掉，舊版就不會留下——
> 那個要改採集程式才根治，備份只是止血。

---

## Follow-up（本文不做，但要有人做）

| # | 事項 | 為什麼 |
| --- | --- | --- |
| F1 | `calibrate-flow-tolerance.mjs` 改走 `freezeRaw`／receipt-aware | 根治校準輸入非 content-addressed。備份只是止血 |
| F2 | `flow-tolerance-calibration.json` 補 `input_artifact_refs` ＋ 修 `_formula` | 該檔 `:3` 的 `_formula` 寫 `recommended_floor_ntd`，runtime 用 per-actor-leg，兩者實測差 4 倍。且同檔其餘底線欄位要一起對 runtime 驗一遍——這是一類不是一條 |
| F3 | `check-sector-board.mjs:79` 只驗 `raw_sha256` 欄位存在、不開檔重算 | 活的 gate 洞。mutation 實測：換成 `deadbeef…`（不存在的 raw）仍印 `PASS` |
| F4 | `sync-transcript-to-notion.mjs` 會覆蓋用戶在 Notion 的手改 | 實測：Codex 同步後，用戶自己編輯移除了 `奎叔：` 前綴。腳本再跑一次就蓋掉。需要「live 與上次同步結果不一致就停」 |
| F5 | EP39／EP40 主比喻未回寫 `voice-profile §8` | 漏報型缺口：lint 只驗「新稿有沒有用舊比喻」，不驗「上一集的比喻有沒有被加進表」 |
| F6 | rclone 用的是共用 Google client_id，**2026 年內停用** | 到期要換成自己的 client_id |
| F7 | remote 名 `gdrive` 是通用名 | 若用戶已有同名 remote 指向別的帳號，會靜默推去那裡 |

---

## 被推翻的判斷（記錄避免重犯）

| 原判斷 | 誰推翻 | 實際 |
| --- | --- | --- |
| Claude：`gcsHead` 可驗 size/sha | Codex | 只回 etag/generation/lastModified |
| Claude：`f3f96b8b…` 不存在、修訂物證沒保留 | Codex | 檔在、1467 B，正是修訂前的投信 +90.94 億 |
| Codex D7：exact historical bytes 已由 raw SHA 保存 | Qwen ＋ Claude 獨立實測 | 對 `.cache/official` 成立，對 `.cache/twse` 完全不成立 |
| Claude：pack「已過 gate 且已 push」 | Qwen | push 那半是假的，兩個 pack 都還是 `??` |
| Claude：`endpoint` 是可信欄位 | Qwen | 只拿來 dispatch parser，negative fixture 直接改寫它 |
| Claude：機械可證 52／需人工 ≤11 | Qwen | 漏抽 witness 閉包上游 8 份；正確是 45 機械／5 真殘留 |
| Qwen ＋ Claude：補 SHA 就能丟 cache | Codex | dangling reference；官方會修訂，重抓拿不回原 bytes |
| Claude：「每一集物證都還在你的雲端」 | Qwen | 當時涵蓋率 5%，最關鍵的 315.8 MB 裸奔 |
