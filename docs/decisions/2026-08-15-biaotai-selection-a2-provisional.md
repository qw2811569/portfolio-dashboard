# 誰先表態 A2 provisional：事件感知價階、排名前綴 preflight 與 NO-CAP

- 日期：2026-08-15
- 狀態：provisional live baseline。主持人核定命中率目標、NO-CAP 與 EP46 發布前可改名單；Q3 exact 公開名稱與 ±5 個百分點門檻是 agent 提案，未取得主持人逐字核定
- 共識來源：`.tmp/ep46-selection-optimization/three-way-review.md` Round C、D、E
- Canonical policy：`docs/self-media/podcast/data/biaotai-selection-policy-a2-r1-2026-08-15.json`

## 裁定與證據邊界

主持人的產品目標是提高每格正式訊號的命中率。依此目標，Q3、Q4 即使前兩名同產業也可同時入席；產業集中只做 disclosure／audit，**不得**改變 eligibility、rank、preflight 或 roster。禁止 lane sector cap，也禁止 global sector cap。

但這個目標不是績效證據。現有歷史中，能在同一 selection week、同一 eligibility 與完整 frozen inputs 下，只替換 A1／A2 ranker，並且兩邊 outcome 都已完成的 `paired decision-informative weeks n=0`。因此：

- A2 只能稱為較可解釋的 provisional baseline，不得稱為已提高命中率。
- A1、A2 目前都沒有 outcome superiority claim；不得把非配對舊 call、事後重建或 EP46 結果湊成樣本。
- 同週兩席、同產業個股與同一市場狀態高度相關，不得拆成獨立週數灌大 `n`。
- Owner 尚未另立最小有效樣本／期間以前，outcome 只做 descriptive reporting，不做自動 adoption。

## A2 provisional exact rule

### 1. 容量是上限，不是保底

四格皆為 `max_public=2`、`min_public=0`。每格可以公開 0、1 或 2 席；不跨格借席、不因版面補滿而降低門檻，也不把 overflow 當正式 call。

### 2. Q1 event-aware price stage

Q1 live eligibility 使用 `abs(price_stage_return_pct) <= 3.000000%`，上下界皆包含：

- 官方公司行動已驗證為 present：`price_stage_return_pct = adjusted_return_pct`。
- 官方公司行動已驗證為 absent：`price_stage_return_pct = raw_return_pct`。
- 公司行動資料缺失、未驗證或無法判定：狀態為 `UNKNOWN`，fail closed，不得 PASS。

這是全母體共用規則，不是看到單一股票後人工放行。Canonical JSON 與 evidence 必須從同一個 rounded-6 authoritative value 序列化；gate 可用完整精度計算，但不得用兩個精度版本造成 contract drift。

### 3. Q1 live rank

所有 eligibility gates 通過後，Q1 依下列 lexicographic order 排序：

1. `weak_share_ratio desc`
2. `q_weaker_side_over_adv desc`
3. `weak_ntd desc`
4. `recent2_weak_persistence desc`
5. `stock_id asc`

`stock_id` 只作最後 deterministic tie-break。A2 的治理理由是：`q >= 2%` 已經是 eligibility gate，live rank 先比較弱側買盤占股本；這不是 A2 命中率較高的證明。

### 4. Selected-prefix preflight

Preflight contract 固定為 `selected-prefix-preflight-v1`，只讀 selection-week frozen inputs，不進 score。`as_of` 必須是 selection week end；end-exclusive API 必須明寫次一日，並綁定 policy、selection snapshot、request、payload 與 source hashes。

每格由 provisional rank 1 往下依序解析：

1. `PASS`：取得一席。
2. `HARD_BLOCK`：不占席，繼續下一名。
3. `UNKNOWN`：只要落在 selection-determining prefix，該格即 fail closed，不得 freeze／publish。
4. 已取得 2 個 PASS，且第二個 PASS 以前所有候選都已解析，才可停止；其後 tail 可標記未評估。
5. 若不足 2 個 PASS，必須跑完整個 eligible pool，最後照實公開 0／1 席。

產業集中不得延長 prefix 或觸發換股，因為 NO-CAP 已是 owner 裁定。

## A1 shadow 與 prospective ledger

從下一個尚未發布週起，A2 live 與 A1 shadow 必須在 outcome 發生前、使用同一組 source hashes 同時 freeze。A1 只替換 Q1 排序為：

`q_weaker_side_over_adv desc → weak_share_ratio desc → weak_ntd desc → recent2_weak_persistence desc → stock_id asc`

其餘 event-aware price stage、eligibility、ranked-prefix preflight、`max_public=2` 與 NO-CAP 完全相同。只有 roster divergence 週能進 paired comparison；保存逐檔 excess 與原 issuance contract verdict，不得用 post-result owner ruling 回填模型成績。A1 是 shadow，不得進公開 roster。

## Q3 provisional 語意與證據邊界

- Machine key：`foreign_trust_dual_sell_price_not_materially_lagging_market`
- Frozen source legacy label：**「③ 外資投信雙賣＋股價還撐著」**（agent 提案，並非主持人逐字裁定）
- 公開卡白話顯示：**「③ 外資投信雙賣＋股價貼近大盤」**
- 來源定義：外資與投信本週雙賣、近 2 日仍同向賣超，且相對對應市場基準報酬差的絕對值不超過 5 個百分點。

舊稱「法人賣＋價跌」會把實際可能上漲、只是沒有明顯落後大盤的股票說成下跌，已知語意錯誤不得因 freeze 繼續發布。2026-08-23 回查 user-only 訊息後，能證明的主持人原話只有 Q3 要表達「法人在賣」；找不到對「股價還撐著」或 ±5 個百分點的逐字核定。因此 frozen machine contract 暫不回寫以免破壞既有 hash，但公開顯示改成直接描述現行算法；±5 個百分點仍是待主持人另行裁決的 provisional 門檻，不得再寫成 Owner 裁定。

## EP46 pre-publication owner override

> 🜕 **本節的事實前提已被推翻，勿引用「EP46 尚未首次發布」。** 音檔實際在 2026-08-14(Fri) 22:39
> 就已上架；正確分類是 post-audio-publication / pre-card-publication / pre-observation-window。
> 見 [2026-08-21-ep46-publication-timeline-correction](./2026-08-21-ep46-publication-timeline-correction.md)。
> 本檔其餘裁定（A2 exact rule、NO-CAP、preflight 契約）不受影響。

EP46 尚未首次發布，且已錄 Podcast 沒有口頭點名 Card4 個股，主持人授權在 `2026-08-17(Mon)` 評估窗開始前，使用同一 selection-week frozen inputs 依 A2 重算並全鏈重封。A2 exact roster 為：

- Q1：聯強（2347）、旭隼（6409）
- Q2：奇鋐（3017）、創意（3443）
- Q3：群聯（8299）、義隆（2458）
- Q4：辛耘（3583）、穎崴（6515）

第一金（2892）為 `HARD_BLOCK`，不占 Q1 席次；豐泰（9910）是 A1 shadow 的差異席，不進 A2 正式 roster。Q2 仍受 `2026-08-14-biaotai-q2-new-entry-20pct.md` 約束，本 decision 不放寬該門檻。

這是看過 EP46 候選後的 post-selection、pre-publication owner override，不是 prospective 驗證。EP46 ledger 必須明記 `week_void=true`、`excluded_from_validation=true`；不論之後結果如何，都不得計入 A1／A2 paired outcome、八週 checkpoint 或任何 superiority claim。Podcast Card2 與已錄口播不因本 roster 改動；Card3 仍為 retrospective 且 `scored=false`。

## 首次發布前的 two-pass seal

任何尚未發布週都必須完成以下機械流程，才可生成／發布正式 roster：

1. Scanner first pass 產出 provisional rankings、selection snapshot hashes 與 `selection_preflight.gate=PENDING`。
2. `preflight-new-call.mjs` 以明確 `--as-of` 與 `--end-date-exclusive` 讀 first-pass scan，產出獨立、hash-bound receipt。
3. Scanner 使用完全相同的 frozen selection inputs，加 `--selection-preflight <receipt>` 跑 second pass；只有 receipt `gate=PASS` 才 materialize 正式 roster。
4. `check-biaotai-scan-capability.mjs` 驗 canonical scan 的 policy version/hash、ranked prefix、日期、來源 hash、席次與 Q3 machine/public semantics；通過後才可 seal dependent contracts／cards。

禁止手改 JSON。Receipt 缺失、`PENDING`／`FAIL`、prefix 內有 `UNKNOWN`、as-of 錯誤、hash 漂移或 checker 未 PASS，一律不得發布。EP46 因 roster 尚未發布，須照本流程 re-run、re-seal、re-freeze；首次發布後恢復 append-only，不得再以本 decision 替換 call。

## 明確未宣稱

- 不宣稱 A2 的歷史命中率高於 A1；目前 paired informative `n=0`。
- 不把八個 calendar weeks 或每格最多 16 個 calls 當成 16 個獨立樣本。
- 不為產業分散犧牲各格較強訊號；只揭露集中度。
- 不把「最多 2 席」誤寫成「每格一定 2 席」。
- 本 decision 記錄治理契約，不代表 EP46 卡片、freeze、contracts 或發布物已經重生完成。
