# Podcast 資產管理與調度架構（R35-R36 三方定案）

- 日期：2026-07-27
- 參與：Codex（架構／impl-reality）· Qwen（hostile QA／鏈式詰問）· Claude（ground-truth keeper／仲裁）
- 過程：`.tmp/ep40-role-boundary/reviews.md` 的 R35（盤點）與 R36（設計，鏈式 Codex → Qwen）
- 狀態：**四個決策雙方明文簽字，零保留意見**
- 詞彙：本文用 `codebase-design` 的 module／interface／seam／adapter／depth／leverage／locality，
  不用 component／service／API／boundary。詞彙定義見
  `~/.claude/plugins/cache/mattpocock/mattpocock-skills/1.2.0/skills/engineering/codebase-design/SKILL.md`

---

## 起點：用戶說「檔案越來越多，要更聰明的方式管理」

拆下來其實是四個不同的問題，只有第一個是「檔案」：

1. 三個選股區塊的原始產物散在沒版控的地方（研究層）
2. 追蹤池十檔與備選池之間零接線（沒有 FK，只有一句中文）
3. `signal_score` 每次算完就沒了，答不出「連續幾週低於 40」
4. 「低於 40 要提出來討論、你允許才換」這個機制**沒有掛在任何地方**

---

## 最重要的發現：40 分觸發不是「還沒做」，是「做了被吞掉」

docs/podcast/2026-07-01/trade-decision.md:14（目前可用 Git 歷史查無此路徑，找不到原檔）：

```
| 3693 | 營邦 | (條件型) | Radar | 39 | **觀望** | 出貨 | 🔴偏貴 | Radar — waiting for catalyst (signal_score=39) |
```

**39 分，低於 40，輸出「觀望」，沒有任何人被告知。**
根因：`scripts/lib/trade-decision-algo.mjs:502-508` 的 Radar 分支不看分數高低，一律回觀望。

這比「機制不存在」難修——機制不存在就加一個；訊號被吸收掉的話，新閘掛錯層會再被吞一次。
所以 C 的第一優先不是「先有歷史」（Qwen R35 的排序），而是
**「獨立 trigger ＋ 同一筆 durable event」**（Codex C-CODEX-1 的改寫，Qwen R36 明文接受）。

---

## 根因（用 codebase-design 的話講）：一個 seam 上兩個 adapter，interface 寬度不一致

`docs/podcast/tracking-universe.md` 是十檔追蹤池的權威來源，**但它不是 module，是一張裸表**。
7 個 call site 讀它，其中兩個各自寫了自己的 markdown parser：

| adapter | file:line                                | interface 寬度                                                                                                                |
| ------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| sync    | `scripts/sync-tracking-universe.mjs:123` | `[, code, name, source, primaryLabel, valuationMethod, statusRaw, eventHorizon, exitSignals, joinedDate]` — **10 欄全讀**     |
| cron    | `scripts/podcast-cron.mjs:243`           | `[, code, name, source, primaryLabel, valuation, statusRaw, , , joinedDate]` — **兩個裸逗號跳過 eventHorizon 與 exitSignals** |

表的欄位順序是
`# | 代碼 | 名稱 | 來源 | 主導label | 估值法 | status | event_horizon | 警戒/下車訊號 | 加入日`，
所以那兩個裸逗號正是 event_horizon 與下車訊號。

**後果鏈**：

1. cron 讀不到下車訊號 → `scripts/podcast-cron.mjs:750-753` 只好硬造兩個常數
   ```js
   const exitSignals = [
     { signal: '外資連 5D 賣', triggered: false },
     { signal: 'PER 過高', triggered: false },
   ]
   ```
   **永遠 false**。3037 的「法人轉賣」真的成立、Markdown 也寫著，evaluator 收不到。
2. sync 讀得到、payload 也寫了（`:170-188`），但 `computeContentHash` 漏掉 exit_signals（`:153-166`）
   → 下車條件被改，舊 reviewed hash 仍看似有效。
3. `check-tracking-universe.mjs` 根本不 parse 這張表（只驗 frontmatter）
   → **測試跨的 seam 跟 runtime 跨的不是同一個**。這就是「看起來有測、其實沒測到」的來源。

用 deletion test 檢查：刪掉任一個 parser，複雜度會在該 caller 重新長出來——
但它已經長了兩份且不一致，所以這個重複沒有換到 locality，只換到 drift。
**修 sync 不等於修 cron**，事實正是如此：`exit_signals` 接進了 sync，沒接進 cron。

### 同一個病的其他發作點

- **宣告的讀路徑不是 runtime reality**：`tracking-universe.md:13-14` 說 cron 透過 `tracked-stocks-store` 讀，
  實則 cron 寫死 `UNIVERSE_PATH` 直接 `readFile`（`podcast-cron.mjs:55`），store 只由 sync 另寫，
  key 永遠 `latest.json`（`api/_lib/tracked-stocks-store.js:26,36-38`）。**兩個 roster 都可自稱 canonical。**
- **schema 不是可信的 wire contract**：`source` enum 只有裸「創意圖卡」（`schemas/tracking-universe.schema.json:74-86`），
  實表是「創意圖卡 ABF 第3層」；`event_horizon` 宣告 ISO date，實表存 prose。
  且 status 的乾淨 enum 是靠 sync 的 `statusRaw.replace(/\*\*/g,'').split('(')[0]`（`:128-134`）偷偷正規化撐住——
  **任何新 consumer 不照抄這段削尾邏輯就會全數被拒。**
- **schema 宣告了但沒接線**：`removal_rationale`／`addition_rationale` 在
  `schemas/tracking-universe.schema.json:119-130`，sync payload 沒有這兩欄（`:170-188`）。

---

## 四個決策（雙方簽字）

### A — 研究層：A3，主 repo 只收可解析結論，大 raw 進 content-addressed 儲存

**不搬整包。** 落點契約：

1. **主 repo `docs/podcast/data/`**：schemas、artifact registry、三池小型 immutable snapshot、`latest` pointer。
   （注意根 `/data/` 本來被 ignore，`.gitignore:9`，所以是 `docs/podcast/data/` 不是 root `data/`）
2. **外部 content-addressed 儲存**：大 raw／PDF／HTML／PNG，以
   `artifact_id + sha256 + bytes + media_type + produced_at + producer_version + retention_class` 定址，manifest 留主 repo。
3. **`.tmp/` 只作 workspace／cache**，任何 canonical FK 禁止指它（`.gitignore:26-27` 已定義它 transient）。
4. **已在 durable git 的舊材料**：registry 指 full commit + path + content hash，不重複搬。

**否決 A1（搬進 `jcv-self-media`）**：內容 repo 明定不上主專案 VM（`docs/self-media/podcast/INDEX.md:22-24`），
而 cron 從主 repo 讀（`podcast-cron.mjs:55`）。候選池只 commit 到內容 repo → systemd VM 沒 checkout →
sub-40 發生時 candidate lookup ENOENT。

**否決 A2（90M 全搬進 `source-artifacts/`）**：實測 `.tmp/nv-amd-tw-overlap` 是 92,516 KiB／1,620 檔，
含三份各約 10 MiB raw JSON、數 MB execution log、PDF render——並非都有 canonical 價值。
主 repo pack 已 1.50 GiB 且無 LFS。做成慣例會線性累積，且 reviewer 在數千 generated files 裡看不到真正的 candidate diff。

**Qwen 補的失效模式（Codex 沒想到）**：A3 說「舊材只指永久可達 ref」，
但 `aadfec1` **現在不成立**——只有本機分支 `codex-p2-security-hardening` 可達，origin 沒有。
所以 **registry entry 寫入前要有 hard gate：ref 必須已 push 到 origin**；
過不了 gate 的就地凍結必要 extract 進 tracked snapshot，不准只留未 push 的 ref 指針。

**已做的處置**：建 annotated tag `podcast-research-2026-05-22` 指向 `aadfec1`（防 gc）。
**尚未 push——所以按上面的 gate，這筆還不算救回來。**

### B — 備選池：一個 registry，三個獨立版本的 pool

三個 stable group id（`guc-asic-chain`／`nv-amd-overlap`／`h2-doubler`），
各有自己的 `pool_version`、snapshot、score namespace、freshness。
沿用 `sector-taxonomy.json:1-20` 的 `version + groups` 可重現精神。

**為什麼不是一個扁平排行榜**：三種方法的分數不可比——
創意鏈只有人工直接性分層（無統一分數）、真重疊是 O2/O1I tier、A 級是七維 100 分。
混排會讓「沒有比較過」偽裝成「排第二」。**創意池沒有分數就誠實留 `null`。**

**為什麼不是三份各自發明 schema**：三個月後欄位一定漂。

`tracking-universe` 的 membership 要有 `membership_id` 與
`source_refs[] = {pool_id, pool_version, candidate_id}`；
現在那句「真重疊 + 5-28 A 級」只當 display projection。

**不能直接拿「現在 39」對「進榜 89」**：cron 是四維 30/30/30/10，A 級是七維——兩把尺。
**Qwen 補的**：cron **內部**就已經裂成兩半——
`DEFAULT_SIGNAL_WEIGHTS = {value:.3, growth:.3, flow:.3, risk:.1}` 之外還有
`MOMENTUM_SIGNAL_WEIGHTS = {value:.15, growth:.3, flow:.45, risk:.1}`
（`scripts/lib/trade-decision-algo.mjs:134,140`，正是本分支的主題）。
所以 `source_score.namespace` 必須細到 `{model, weight_profile: default|momentum, git_sha}`，
否則 momentum 股的 60 跟 default 股的 60 同分不同義。

**snapshot 永不過期，推薦資格會過期**：`source_as_of` 永久保留，
`market_score_valid_until` 到下次週度 refresh，thesis 用獨立 `thesis_review_due_at`。
過期時仍列出候選但標 `stale`，**禁止宣稱次順位更好**。

### C — 分數時序：每次 cron 都 append，週數只由週三那槽投影

- **新開 keyspace `podcast_signal_score_log`**。不能塞 `tracked-stocks`（它是 per-portfolio `latest.json` singleton，
  `api/_lib/tracked-stocks-store.js:26,36-38`）；現有 append-log 只有 morning-note／daily-snapshot／restore-rehearsal
  三個 keyspace（`api/_lib/append-log-store.js:23-44`）；`run.log.jsonl` 無逐股分數（`podcast-cron.mjs:903-934`）。
- **每列**：`observation_id, run_id, attempt_id, observed_at, market_as_of, schedule_slot, week_key,
universe_version/hash, membership_id, code, signal_score, dimensions+rationales,
score_model_version+weight_profile+git_sha, data_quality, trade_action_projection,
trigger_results, proposal_required, candidate_registry_version, input_artifact_refs`
- **粒度**：Mon/Wed/Fri 三槽每次都 append（第一次 `<40` 當場就能提）；
  「連續幾週」只取每週第一個可信的 V2 observation，V2 缺失就是 `UNKNOWN`，
  **不得拿 V1/V3 偷補成看似連續**。
- **掛點在 cron orchestration，不在 action engine**：
  `evaluateReplacementTriggers(row, universePolicy)` 獨立產生 trigger result，
  **不讀 `trade_action.primary`**。Radar 吞分事故正證明 proposal 不能塞進 action engine。
- **`data/raw/<sha256>.json` 可沿用作 evidence blob，不可當 ledger**：
  單靠 hash 無法按 code/week 查詢，也沒有 append order。

**Qwen 補的兩個失效模式（Codex 沒想到）**：

- **(C-a) fail-closed 目前無落點。** Codex 說「`<40` 卻沒 durable outbox 就不得標 READY」，
  但 `level` 在 **Step 6** 就由 `resolveLevel({sourcesUsed,…})` 決定（`podcast-cron.mjs:822-828`），
  只看來源健康；Step 7 寫 artifacts、Step 8 寫 run.log、Step 9 寫 health（`:873,:903,:936`）都在 level 已定之後。
  **必須在 Step 6 與 Step 7 之間插獨立 gate**，能因「有 `<40` 但 outbox append 失敗」把 READY 降 BLOCK。
- **(C-b) regression fixture 會 vacuous green。** 用 3693=39 當 fixture 時，
  若只斷言「outbox 有一筆 3693」，一筆 `proposal_required:false` 的空殼也綠。
  必須斷言 `proposal_required === true && trigger_types 含 score_breach`；
  且 3693 是 Radar，要再加一檔「主攻 <40」case，否則 Radar 特有的吞分路徑過了、主攻路徑沒驗。

### D — 換股閘：三個逐股 trigger ＋ 一個月度整池 gate ＋ 不可偽造的核准

**三個 trigger，任一成立就開提案（不是自動換）**：

1. `score_breach`：任何一次 `<40`
2. `qualitative_invalidation`：已結構化的下車訊號命中
3. `horizon_or_thesis_expired`：事件走完、催化落空、thesis 結算

質化與事件**可以先於** 40 分。先例：`trade-decision-algo.mjs:486-492` 的 `status=C 級` 已經不看分數直接退出；
ep35 創意鏈是五日 -22.8% 主題退潮做「主題結算」，且該文件
**明確拒絕把壞股抽掉後偷換新股**（`ep35/scorecard-guc-chain-replacement-decision-2026-07-07.md:47-58,80-88`）。

**Qwen 抓到的最危險假綠（D-a）**：修好 sync 的 content hash 會讓月度 gate 正確偵測下車訊號變動，
**但 `qualitative_invalidation` 的實際 consumer 是 cron，而 cron 的 parser 跳過那兩欄**。
所以會出現「hash 含 exit_signals、月度 gate 全綠、看似質化下車已結構化」，
但真的成立時 cron 依舊收不到、proposal 不開。
**修 D 必須同期改 `parseUniverse` 抽出第 7、8 欄並接進 evaluator**，不能只修 sync hash。

**月度 gate 的日期檢查目前是瞎的（D-b）**：`check-tracking-universe.mjs:90-99` 只在
「檔內日期**全部**早於 as-of」才 FAIL（`past.length === dates.length`）。
body 含變更紀錄等全文，只要任何一處出現一個未來日期，真正已過期的 horizon 就不報。
要改讀 structured `review_due_at`／`event_horizon`，不是 regex 掃全文。

#### 誤報成本：Qwen 讀真實分數分佈後推翻了「第一次 <40 就開提案」

實際兩週分數：

| 日期            | 3037   | 3711 | 8046 | 3189 | 3231 | 3693   | 6669 | 2356 | 2376 | 8086 |
| --------------- | ------ | ---- | ---- | ---- | ---- | ------ | ---- | ---- | ---- | ---- |
| 2026-06-26 (V3) | **40** | 46   | 53   | 49   | 50   | **41** | 48   | 51   | 53   | 51   |
| 2026-07-01 (V2) | 44     | 46   | 60   | 47   | 50   | **39** | 53   | 55   | 57   | 49   |

整池壓縮在 39–60，六檔在 44–53，離 40 都是一週壞數據之遙。
3693 是 41→39、**兩點**就越線；3037 同窗 40→44 遠離。**這是分數抖動，不是 thesis 崩壞。**
照 Codex 原案會每週輪流對一檔抖動股開正式提案，一個月約 4 份，理由都是「總分抖過 39 兩點」——
**用戶會不看**，叫狼四次後無腦 REJECT，真正那份也被一起否掉。

但也**不能加 N 週門檻**，那會把真正的 3693 重新埋回去。

**定案（Qwen 提，Claude 採納）：拆成兩個 predicate。**

- 每次 `<40` **立刻**寫入 durable ledger（不埋，下週可答 streak）。
- 升成**對用戶的 proposal** 要有第二個獨立 channel 佐證，三選一：
  (a) 質化下車訊號命中；
  (b) **承載 thesis 的那一維**崩（聰明錢股看 flow、吹的牛股看 growth，該維跌破自身 band，非只看加權總分）；
  (c) 持續（同檔近 3 槽 ≥2 槽 `<40`）。
- 裸總分抖動、四維穩定、無質化訊號 → 落 outbox 為 `watch`
  （dashboard 顯示「低於門檻·未佐證」），佐證出現自動升 proposal。

**兩頭都贏**：3693 的 `event_horizon`「2026-06-01 keynote + 下次法說」**已過期**
（`tracking-universe.md:34`）→ 走 `horizon_or_thesis_expired`，**獨立於分數**，第一次 `<40` 當天就 surface，
沒被 N 週門檻拖到；裸抖動股停在 `watch`，不消耗注意力。

**reframe**：trigger 不是 `total<40`，是 `total<40 AND (維度崩 OR 質化 OR 持續)`；
outbox 同時持 `watch` 與 `proposal_required` 兩態。

#### 核准的身分：現在是可偽造的

`docs/self-media/podcast/tools/check-visual-signoff.mjs:23`：

```js
const signBy = arg('--sign')
```

吃任意字串，零身分驗證，`:48-66` 直接寫進 `reviewed_by`。
**任何 agent 跑 `--sign 奎叔` 就能簽。** 現有 receipt 證明的是「內容沒被改」，不是「真的是你批准的」。
照抄這套做換股核准 = agent 可以自己批准自己換股。

**定案（Qwen 提出可實作方案）**：

威脅模型是「有 shell、能讀整個 filesystem、能跑任何 tool 的 agent」。
原則：**agent 在本機讀得到的任何 secret，agent 就能複製**——
所以身分必須建立在 agent **沒有**的東西上：一把在 agent 環境外、需互動解鎖的私鑰。

1. 產一把 ed25519。**公鑰** commit 進 `docs/podcast/data/approval-pubkeys.json`（tracked、pinned）；
   **私鑰**放 macOS keychain／Secure Enclave，需 Touch ID／passphrase 互動解鎖，agent subprocess 讀不到。
   > ⚠️ 已由 [2026-10-15 修正 decision](./2026-10-15-podcast-approval-signature-correction.md) 更正（ed25519 進不了 Secure Enclave；兩種威脅模型被混成一種）。
2. `approve-proposal.mjs <proposal_id>`：算 `proposal_sha256 + base_universe_hash` →
   觸發互動解鎖 → 簽 `{proposal_sha256, base_universe_hash, nonce, decision, approved_at, actor_user_id}` → 寫 receipt。
3. `apply-membership-transition.mjs` **五驗**：
   (a) 簽名對 pinned 公鑰有效；(b) `proposal_sha256` == 現 proposal（內容未改）；
   (c) `base_universe_hash` == 現 universe（無漂移）；(d) `nonce` 未用過（replay guard）；(e) `decision===APPROVE`。
4. **agent 為什麼偽造不了**：agent 有公鑰不能簽，能跑 approve script 但簽名那步要生物辨識／passphrase，
   非互動環境給不出來。`--sign 奎叔` 產不出有效簽名 → (a) 直接 FAIL。

**誠實殘留**：若已解鎖的私鑰或 GitHub token 進了 agent 環境，此方案降級為無效。
安全邊界是「用戶的互動憑證必須留在 agent 環境外」。

#### 換股後不直接改 current row，先 append membership transition

`transition_id, approved_proposal_id/receipt_id, code, effective_from, effective_to,
entry_basis, exit_basis, final_return, removal_rationale, replaced_by, prior/new universe_version`

**為什麼**：`scripts/lib/podcast-return-reconciliation.mjs:103-140` 只迭代當下 active stocks。
直接從 Markdown 刪 3037，下次對帳就完全沒有 3037，**過去的輸家像沒存在過**。

**call→reveal 與 roster membership 是兩條 ledger，不能互相覆寫**：
每集 `published-calls.json` 有 stable `call_id` 與 issuance window，公開後以 versions 聯集、不得刪輸家
（`tools/mark-published.mjs:47-84`）。換股時：outgoing 在 effective date 凍 final return，
但未 reveal 的 call 仍照原 window 結算；incoming 從新 membership 的次日開盤起算，不倒灌舊十檔；
episode evaluator 永遠讀 issuance snapshot，不讀今天的 active roster。

---

## 被推翻的判斷（記錄下來避免重犯）

| 原判斷                                   | 誰推翻                     | 實際                                                                                                                                                                                                                                                                                              |
| ---------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 兩個 podcast 目錄／兩份 INDEX = 雙重權威 | S-CODEX-1，Qwen 同意       | 兩份 INDEX **都主動放棄全域權威並互指**（`docs/podcast/INDEX.md:5`；`docs/self-media/podcast/INDEX.md:3`）。分域本來正確。真正的雙權威是 production-guideline：內容側宣告主 repo 那份**只能是 stub**（`production-guideline.md:3`），但主 repo 實檔是 **357 行完整規範**，主 INDEX 還列它為入口。 |
| `.tmp/` 是「研究層」                     | S-CODEX-3，Qwen 同意並補刀 | `.tmp` 是 **storage class** 不是層。同一資料夾混了 canonical 結論、raw、PDF render、execution log。分類的 operable key 不是資料夾也不是大小，是**有沒有 runtime／verifier 會讀它**。                                                                                                              |
| 創意鏈只剩一張圖，備選要重做             | R35 Codex                  | `aadfec1:docs/podcast/2026-05-22/research-notes.md` 有完整四層表（角色／牽連／當日籌碼三欄）＋兩張原始 PNG。「current checkout grep 不到」≠「repo 沒有」。                                                                                                                                        |
| 一檔可以是 B 級但分數 39                 | S-CODEX-6，Qwen 同意       | 依 framework `:123-126`，39 就是 C，不可能同時是 B。且 schema 的 status enum（主攻/Watch/Radar/C級/NEED_FILL）**根本沒有 B**——framework 的 A/B/C 從來沒被存成任何欄位。要拆成 `selection_grade`／`runtime_signal_band`／`runtime_status`／`replacement_trigger`。                                 |
| Claude 的四層資產模型                    | S-CODEX-3 + Qwen 4-3       | 作為**邏輯職責**對，作為**物理資料夾映射**錯。研究不是一層，是 storage-class 問題。                                                                                                                                                                                                               |
| 建 tag 就救回來了                        | Qwen 4-1                   | tag 只在本機、未 push。且只救到創意（在 aadfec1 裡），A 級的 28 欄 CSV 仍在 gitignored `.tmp/doubler-pack/`。                                                                                                                                                                                     |

---

## 實作順序（依「缺了前一步，後一步會壞成什麼」排）

1. **修 active-universe 的 seam**：把 markdown 表變成一個 deep module——
   單一 loader、小 interface（回傳 typed holdings 含 event_horizon 與結構化 exit predicate）、
   7 個 call site 全走它、hash 涵蓋全部決策欄。
   **這步做完，event_horizon 與下車訊號才對 runtime 存在。**
2. **建 artifact registry ＋ 三個 pool snapshot**；兩份 rescue transcription 降為 evidence。
   registry 寫入前跑 push-gate。
3. **建 score append-log ＋ 獨立 trigger outbox**，用 3693=39 當 regression fixture
   （斷言 `proposal_required===true`，另加一檔主攻 `<40` case）。
4. **建 proposal／approval store ＋ dashboard pending gate**；
   沒有 verified user receipt，apply transition 必 BLOCK。
   dashboard 要**同時讀 outbox 與 proposal store**，兩邊計數不一致就 FAIL
   （防 outbox→proposal 物化 worker 缺失導致「store 恆空 = 顯示無 pending = 綠」）。
5. **建 membership ledger**，改 return reconciliation；最後才允許真正 replace。
   transition 要驗 `final_return` 已凍結，不是只驗「有 effective_to」
   （否則刪股＋補一個 effective_to 就綠，輸家仍消失）。

**少任何一步的具體 breakage**：
先做 2 沒 1 → candidate FK 接到 invalid roster；
先做 3 沒 4 → 39 只換個地方躺；
先做 4 沒 5 → 核准一刪就抹掉歷史；
先做 5 沒 publication snapshot isolation → 新 roster 污染舊 call。

---

## 已執行

- 用戶貼回的兩份原始產物落進版控：
  `docs/podcast/source-artifacts/2026-05-28-a-grade-doubler.md`（A 級逐字轉錄，含 B 級 5 檔備選與升級條件）
  `docs/podcast/source-artifacts/2026-05-23-guc-asic-chain.md`（ASIC 五層逐檔名單，已依 Codex 更正指向 `aadfec1`）
- annotated tag `podcast-research-2026-05-22` → `aadfec1`（防 gc，**尚未 push**）

## ~~待用戶決定~~ 🜕 三條裡兩條已完成（2026-08-25 實查）

1. ~~**push tag `podcast-research-2026-05-22` 到 origin**~~ → **已在 origin**：
   `git ls-remote --tags origin` 回 `598fe587 refs/tags/podcast-research-2026-05-22`
2. ~~**十檔的商業判斷**：3693 營邦 `event_horizon` 已過期…~~ → **已結算退出**：
   `docs/podcast/tracking-universe.md:28` 寫「2026-07-27 起 3693 營邦已結算退出」，
   同檔 §59-60 記錄檢視結論（下車訊號成立；評估 O2 遞補不存在，全市場僅四檔且全在池內）
3. **實作要不要現在動工——這條沒查清楚，維持開放。** 已知的是本檔的研究層決策後來被
   `2026-08-04-research-corpus-belongs-to-self-media.md`（owner override）部分推翻，
   且 `docs/podcast/data/` 在主 repo 不存在。所以「A3 要不要動工」現在要先問「還算不算數」，
   不是原本那個排程問題。

**原文保留**（有日期的決議記錄不改寫）。留這節而不標明，會讓人以為三條都還卡在使用者身上——
實際上兩條早就完成了，剩的那條問題本身也變了。

---

## 兩位的簽字

- **Codex**：決策 A A3／B 一個 registry 三個獨立版本 pool／C 每次 append 且 trigger 獨立於 action／
  D 三 trigger ＋月度 gate ＋ hash-bound 核准。保留意見：無
- **Qwen**：六條 STATE 反駁全數同意（其中 2/4/5/6 找到更硬的證據）；四個決策全同意，
  各補一條 Codex 沒想到的失效模式（A registry 指未 push ref／B momentum 權重使 namespace 內部裂／
  C resolveLevel 無 fail-closed hook ＋ fixture vacuous green／D 質化 trigger 在 hash 修好後仍因 parser 跳欄而死）。
  保留意見：無
