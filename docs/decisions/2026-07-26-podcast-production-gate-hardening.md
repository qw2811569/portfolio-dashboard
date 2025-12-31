# Podcast 製作流程 gate 硬化（九個 P0）

**日期**：2026-07-26
**狀態**：九個 P0 全完成（詳見文末續篇）｜fixture 27/27｜週五 17/17｜週三 18 關紅 1（十檔待裁決）
**三方簽字**：Claude／Codex／Qwen，R27 收斂（`.tmp/ep40-role-boundary/reviews.md`）
**gate 驗證**：`node scripts/check-consensus-round.mjs .tmp/ep40-role-boundary/reviews.md --require-signoff` PASS

---

## 為什麼有這份

EP40 出卡當晚，計分母體連改四輪。用戶問「你們到底怎麼對齊圖卡的，明明一件小事搞成這樣」，
接著問「你們有討論嗎？還是他們回報給你，你只做一次裁決？沒有達到完美互評」。

第二問題比第一個嚴重。機械稽核 R14–R25 的討論記錄：Qwen 13 輪只有 4 輪真的引用 Codex，
**R24 那輪兩份完全互不引用**——那是 hub-and-spoke，不是互評。
`docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md` §2/§4 早就規定過，照樣犯。

**元模式是「規則復發」不是「規則不夠」。** 所以這輪補的全部是機械驗，不是再寫一條規則。

## 定案（三方明文簽字）

### 九個現況 P0（依修復順序）

| #   | P0                                                                       | 狀態               |
| --- | ------------------------------------------------------------------------ | ------------------ |
| 1   | 大盤數據零 gate（MI_INDEX 欄位／單位／`net = buy − sell`／雙來源交叉驗） | **DONE**（R28-29） |
| 2   | 族群榜零 gate（雙市場普通股母體、池內冒充全市場）                        | **DONE**（R30）    |
| 3   | TPEx MA20 回看窗漏還原                                                   | **DONE**           |
| 4   | 圖卡視覺 QA 無共用 base                                                  | **DONE**（R33）    |
| 5   | TDR 被當普通股                                                           | **DONE**           |
| 6   | 交易窗無預期交易日驗證                                                   | **DONE**           |
| 7   | 本機 seal 冒充公開發布                                                   | **DONE**           |
| 8   | 報酬口徑 gate 未串進 aggregate                                           | **DONE**           |
| 9   | 錄音版本與稿／卡無 binding                                               | **DONE**           |

### 升級觸發器（現況 P1-P2，條件成立即升 P0）

- Notion 接上 live mutation → P0
- shorts 自動發布 → P0（且 `depends_on` 必含 `transcript_valid`）
- 逐字稿餵下游 → P0

分現況／目標態兩軸標記，是因為 13 個 P0 會稀釋優先序——「現在就會爆」和「自動化後才會爆」
不該同級（Qwen R26 §A，Codex R27 採納）。

### 每個 P0 的完成定義（四項全中）

1. **修生產端不是消費端**
2. **gate 驗輸出不驗原始碼**
3. **過 mutation 測試**（注入錯輸入必非零退出且點名）
4. **串進 `ep-deliverables.check-all.mjs`**

### 驗收標準

**「gate 全綠」不是驗收標準，擋得住已知錯輸入才是。** gate 全 PASS 有三種可能：
(1) 流程真的有效 (2) 這集恰好沒犯錯 (3) gate 本身有洞。只有 negative fixture 能分辨。

套件：`tools/run-negative-fixtures.mjs`（**27/27 全綠，0 待建**）。

---

## 已完成項的技術紀錄

### P0-3 · TPEx MA20 回看窗（三個獨立缺陷）

上一輪（2026-07-25）宣稱「已修」，實際只修了消費端的比對邏輯，生產端沒動。

1. **取數範圍仍是觀察窗**：`fetch_corporate_actions` 過濾條件是
   `price_start < event_day <= week_end`（5 天），但 MA20 回看 20 個交易日。
   中美晶 5483（7/23 除息，在觀察週內）抓得到，環球晶 6488（7/16，窗內週外）抓不到。
   **修消費端不修生產端等於沒修。**
2. **`all([])` 是 vacuous truth**：空的除息陣列讓 `ma20_adjust_verified` 回 `true`。
   178 檔在說謊。**假的誠實訊號比沒有訊號更危險。**
3. **只扣現金股利**：除權（配股）與現金增資完全沒還原。

修法：

- 新增 `MAX_LOOKBACK_DAYS = 20` 常數，取數範圍改為「所有下游指標中最長回看窗」。
  加 ma60／布林／RSI 時**必須同步調大**。
- 台股完整還原公式（三類公司行動同一條）：
  `(收盤 − 現金股利 + 認購率 × 認購價) ÷ (1 + 配股率 + 認購率)`
  - 除息：環球晶 6488 現金 5.7
  - 除權：信驊 5274 現金 0、配股率 0.1 —— 只扣現金等於完全沒還原
  - 現金增資：進泰電子 3465 現金 0、配股 0、認購率 0.198 —— 前兩項都 0，整列被丟掉
- `data/tpex-corporate-actions.json` **累積帳本**：`tpex_exright_prepost` 是滾動視窗
  （2026-07-26 實測只回溯到 07-15，但回看窗要 06-26），永遠蓋不滿。
  每次抓取併進帳本，覆蓋範圍隨時間長大；覆蓋 = 所有抓取窗聯集後的**最大連續區間**，
  中斷過就誠實回報缺口。工具：`tools/build-corporate-action-ledger.mjs`
- 來源蓋不滿回看窗 → `ma20_adjust_verified` 輸出 `None`，且
  `exit_4_below_ma20` 降級為 `exit_4_below_ma20_unverified`（`needs_adjudication`）。
  **沒驗過的月線不准用來硬退。**

**影響實測**：月線判定翻轉 31 檔（全是被誤判破月線，信驊 14893 → 14366.86）。
`base_trigger` 母體修前修後**完全相同**（1402／2317／2412／3231／6669），
EP40 已發佈的卡不受影響——但那是運氣（翻轉的都是過不了法人門檻的上櫃中小股），不是 gate 擋住的。

**假 gate**：`audit-price-indicators.mjs` 用 regex 在**原始碼**裡 grep `ma20_dividends` 變數名，
對任何含該字串的程式都回 PASS——它讓上一輪的「已修」看起來驗過了。已降級為 ADVISORY 並在
輸出頂端明說自己不是 gate。取代品 `tools/check-ma20-coverage.mjs` 驗**輸出**：
拿掃描產出的回看窗對照官方除權息日曆逐檔對帳。

### P0-5 · TDR 被當普通股

`is_common_stock` 只驗 `[1-9]\d{3}` 字形，TDR 也是四碼（91xx）。
新增 `is_ordinary_share(stock_id, company)`：字形 + **官方產業別 ≠ 91（存託憑證）**。
查不到公司基本資料就不算普通股——寧可漏收也不要把非普通股放進全市場排名。
排除紀錄寫進 metadata（宣稱「全市場」就要說清楚排除了什麼）。

實測精準排除 9103 美德醫療-DR／9105 泰金寶-DR／9136 巨騰-DR，「查無基本資料」0 檔，
節點 1932 → 1929，候選母體不變。

### P0-6 · 完整交易週驗證

原本只驗「起 < 迄」與末日存在，打錯參數餵三日窗也能跑完，還產出自稱「本週」的法人累計。
新增：窗必須蓋滿它所屬那個 ISO 週的所有交易日。三日窗現在 `ABORT ... exit 2`。

### P0-7 · 發布證明三級 schema

`local_seal`（只有本機 SHA）／`url_claimed`（有網址未驗）／`url_verified`（readback 確認）。

用戶 R24「不該用一個 IG 連結當唯一證明」與 Codex R25「本機 seal 不等於公開承諾」
**解的不是同一個問題**：SHA 是完整性主體，`proof.type` 是公開狀態，分開記就不衝突。

- `mark-published.mjs` 依有無網址寫 `proof.type`
- `verify-publication.mjs` 做 readback。**只驗 HTTP 200 不夠**——已刪貼文常導向登入頁也回 200，
  必須在回應內容找到識別特徵
- `check-scoring-population.mjs` 開獎時對 `local_seal` 母體發 WARNING（不擋 exit code：
  真的發過但沒留網址是常見情況，擋掉會讓開獎做不下去），但月底不得列入「公開承諾命中率」
- `monthly-performance.mjs` 三分區：`url_verified+frozen` ／ `sealed 但未驗證` ／ `reconstructed`

### P0-8 · 報酬口徑 gate 串進 aggregate

`check-ep-return-basis.mjs` 存在但沒被任何流程呼叫（孤兒）。實測它有牙——
抓到 EP39 的 footer 宣告了 TWSE T86／TPEX insti／tpex_exright_prepost 三個來源，
但它們**不在任何 `source_trace`**，沒實際餵進計算＝假背書。

走 per-episode `return-basis.config.json`。**缺 config 不准靜默跳過**——
週三集缺 config 直接 FAIL，週五集明列「不適用」與理由。

### P0-9 · 錄音 × 稿 × 卡 綁定

`tools/bind-recording.mjs`：錄音當下把音檔、稿、上架文案、所有卡（HTML 與圖）的 SHA-256
一起蓋章。之後任一邊改動 `--verify` 指出是哪一邊漂了。

**自己第一版就犯了要堵的錯**：只掃子目錄的 `.png`，漏掉 EP39 放頂層的 `.jpg` 卡，
綁定範圍 2 項 vs 實際 8 項。改成遞迴掃 + 認 `png|jpe?g|webp|html`。

時長用 ffprobe，取不到就誠實留 `null`——不用檔案大小猜（bitrate 會變）。

---

## 附帶修正（不在九個 P0 內但同輪發現）

- **主 gate 分 slot**：週三集不該被要求週五才有的產物（definition-lock／scoring-population／
  issuance snapshot）。不適用的關**明列理由**，不靜默跳過（Qwen R26 B-1：
  「操作者跑完 7/7 會以為所有 gate 都過了」）。
- **lint 規則加 `since_episode`**：§13.5B 框架開場詞與造作詞是 EP40 才依用戶回饋新增的，
  回頭判 EP39 紅等於用今天的規則罰昨天的人，而且會讓 gate 每次都紅、訓練操作者忽略它。
- **freeze 的 slot 抽取**：`rowText.slice(-12)` 盲切字元，一列兩檔時（「玉山金 2884／第一金 2892
  … +1.0／+1.5% 真沒動」）把價格欄一起切進來還被截頭。改抽最後一個 `<td>`。
- **名冊觀察窗**：EP40 手打成 `2026-07-28~2026-08-01`（週二到週六），與 frozen snapshot 差一天。
  修值同時加 gate（手打的東西一定會再錯）：起訖必須週一/週五，且與 snapshot 逐字一致。
- **五集逐檔名冊** `data/forecast-roster.json`：EP32/34/36/38/40 最後一頁逐檔點名，
  含 `role`（primary／evidence／counter_example／self_holding／reference_marker）與
  `scoring_unit`（group／stock）。族群制集數以族群為一次試驗，
  否則 EP34「矽晶圓」會膨成合晶＋中美晶兩次，分母虛胖（16 次 → 10 次）。

---

## 已封存產出的處理原則

`published_at` 已蓋章的產出**不准覆寫**。有缺陷就留原檔當歷史紀錄，
另存 `.corrected.json` ＋ `correction-note.md` 寫清楚缺陷、影響實測、母體有沒有變。
gate 有更正版就驗更正版並在輸出說明。

EP40 實例：`ep40/biaotai-scan.json`（原始，有三個 MA20 缺陷）保留，
`ep40/biaotai-scan.corrected.json` 是修復後重跑，`biaotai-scan.correction-note.md` 記錄影響。

---

## 相關

- `docs/self-media/podcast/LOOP-PROMPT.md` — 續做的 loop 提示詞與停止判準
- `docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md` — 被違反的那份 protocol
- memory `project_scan_ma20_dividend_adjustment_bug`、`feedback_hub_and_spoke_review_is_not_mutual_qa`

---

## 續篇：九個 P0 全部完成 + 生產端閉環（R29–R34）

**狀態**：九個 P0 全完成｜fixture 27/27｜週五 17/17 關｜週三 18 關紅 1（🜕 原寫「十檔待用戶裁決」。**2026-08-25 二次更正**：我上一版說「已於 2026-08-12 完成」，證據取自本機工作樹——**版控裡不是那樣**。`docs/podcast/tracking-universe.md:9-10` 在版控上仍是 `last_reviewed: 2026-07-27` ／ `reviewed_by: chenkuichen`；`2026-08-12` ／ `Codex+Qwen-user-directed` 只存在未 commit 的工作樹。**這條仍未完成**。）

### 補完的部分

| 項目        | 產出                                                                                                   | 關鍵性質                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| P0-1 大盤   | `collect-market-pack.mjs`＋`check-market-pack.mjs`＋`market-pack.schema.json`                          | 只讀「股票」欄不讀「整體市場」欄；只取價格指數不取報酬指數；漲停取股票欄括號值 |
| P0-2 族群榜 | `collect-sector-board.mjs`＋`check-sector-board.mjs`＋`sector-taxonomy.json`                           | 母體 code-set exact；領軍＝必要∩充分；catch-all 明文宣告                       |
| P0-4 圖卡   | `card-qa-base.mjs`＋`check-card-qa.mjs`＋`check-card-source-alignment.mjs`＋`check-visual-signoff.mjs` | 不依賴 episode-local shot.mjs；PNG 綁資料版本；人眼 receipt 綁 PNG 指紋        |
| 週三補齊    | `check-tracking-universe.mjs`＋`check-holdings-signoff.mjs`                                            | 檢視 vs 更新分離；持倉簽核綁段內容指紋                                         |
| 共用層      | `lib/market-fetch.mjs`＋`lib/ordinary-share.mjs`＋`check-predicate-parity.mjs`＋`promote-draft.mjs`    | 欄名定位禁位置 fallback；規則檔＋parity＋canary 三層                           |

### TDD 框架（R34 三方定案）

**「先紅後綠作為框架是錯的，作為紀律是對的。錯在單元，不在動作。」**（Qwen）

古典 TDD 假設「測試即規格」，但 gate 的規格是一個**性質**（對所有壞輸入失敗、對所有好輸入通過），
不是一個案例。gate 可以對你寫的 fixture 綠了，同時對浮水印誤報、對合法全零叫狼、
對零自然案例的分支完全沒覆蓋。**綠不等於對**；Codex 補另一面：**綠也可能是假的**
（fixture 沒真 mutation、gate crash、測試域沒走到）。

**上位框架 = Calibrate → Classify → Fixture the gaps**（Qwen 的流程）
**＋ 五項驗收性質**（Codex）：Sensitivity／Specificity／Coverage／Wiring／Runtime reliability。

實證：這輪六個問題**全部在 Calibrate 被看到，沒有一個是先寫 fixture 預測到的**。
fixture 的角色是**鎖住 calibration 的發現**，不是先於它的預測。

先紅後綠保留在 WITNESSES → IMPLEMENT 的內圈。十檔與持倉兩個 gate 就是這樣做的：
witness 先寫（gate 不存在時 0/7、1/8 全紅）→ 才寫 gate → 11/11、8/8。

### 反覆出現的三個教訓

**一、假的誠實訊號比沒有訊號更危險。**
`ma20_adjust_verified` 在 178 檔上說 true（`all([])` 的 vacuous truth）；
`decoded output hash` 名字叫 decoded 但驗的是 TIFF 容器含 metadata；
十檔 gate 只看 `last_updated` 的話，touch 時間戳就綠但月度檢視沒發生。
**修法都是同一種：讓「驗不了」跟「驗過了」是兩種結果。**

**二、誤報跟漏報一樣讓 gate 失效。**
浮水印被判溢出（它刻意超界）、`scrollHeight>clientHeight` 被判裁字（實為尾端 margin）、
外資自營商 50% 交易日合法全零被報警、PNG 無損重編碼被判畫面變了、
QA checker 被算進 render 指紋。**每一個都會讓操作者學會無腦裁決。**
所以有「反向 fixture」：#16／#24 驗的是**合法輸入不被誤擋**。

**三、機制建立前的舊集數不回溯判紅。**
lint 規則加 `since_episode`、卡類三個 gate 生效於 EP40、持倉生效於 EP42。
回溯判紅會讓 gate 永遠紅，人就學會忽略——但訊息裡要明說「實跑會抓到真缺陷」不假裝沒事。

### ~~待用戶裁決~~ 🜕 已完成（2026-08-25 實查）

🜕 **2026-08-25 二次更正——這條仍未完成。**

上一版寫「`tracking-universe.md:9-10` 現在是 `last_reviewed: 2026-08-12` ／
`reviewed_by: Codex+Qwen-user-directed`」。那是**讀本機工作樹**得到的值。
版控上（`git show <branch>:docs/podcast/tracking-universe.md`）仍是：

```
last_reviewed: 2026-07-27
reviewed_by: chenkuichen
```

新值只活在未 commit 的工作樹，對 clone 端、CI、其他 LLM 都不存在——
正是本輪一直在修的 class（`feedback_authority_only_in_working_tree`），
而我在驗證自己的宣稱時又犯了一次。

**所以這節維持開放**：十檔的具名檢視要嘛還沒做、要嘛做了沒進版控。原文保留於下：

`docs/podcast/tracking-universe.md` 的十檔（2356／2376／3037／3189／3231／3693／3711／6669／8046／8086）
自 2026-05-29 未檢視。用戶確認名單未變，但原設計是**每月檢視**——
gate 現在要求 `last_reviewed`＋`reviewed_by`＋`reviewed_roster_hash`。
名單不變是合法結果，但要有人具名說「看過，維持」才算數。
