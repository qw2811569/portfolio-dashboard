# EP46 發布時間線更正，並作廢 agent 起草的失效線

- 日期：2026-08-21
- 狀態：定案（owner 裁定 · Claude / Codex / Qwen 四輪互評）
- 性質：**部分取代** `2026-08-15-biaotai-selection-a2-provisional.md` §「EP46 pre-publication owner override」的事實前提；該檔其餘裁定（A2 exact rule、NO-CAP、preflight 契約）**不變**

## 1. 要更正什麼

`2026-08-15-biaotai-selection-a2-provisional.md:79` 寫：

> 「EP46 尚未首次發布，且已錄 Podcast 沒有口頭點名 Card4 個股，主持人授權在 `2026-08-17(Mon)` 評估窗開始前，使用同一 selection-week frozen inputs 依 A2 重算並全鏈重封。」

**「EP46 尚未首次發布」在寫下的當時已經不成立。** 實查對外管道：

| 事件 | 時間（Asia/Taipei） | 來源 |
| --- | --- | --- |
| EP46 音檔上架 | **2026-08-14(Fri) 22:39** | Firstory RSS `pubDate`；Apple Podcasts API `releaseDate=2026-08-14T14:39:38Z`，episode id `1000783326453` |
| A2 依該裁定重算並重封 | 2026-08-15(Sat) 07:10 | `ep46/selection-preflight.json.generated_at=2026-08-14T23:10:37.567Z` |
| EP46 卡④「下週族群風向」貼出 IG | **2026-08-16(Sun)** | `https://www.instagram.com/p/DcGqeNGFOAy/`，carousel read-back 與 repo 卡 SSIM 0.997696 |
| 觀察窗開始 | 2026-08-17(Mon) | `ep46/forecast-contracts.json.window` |
| 觀察窗結束 | 2026-08-21(Fri) | 同上；`reveal_episode = EP48` |

正確分類是 **post-audio-publication / pre-card-publication / pre-observation-window**。

## 2. 這個更正改變什麼、不改變什麼

**不改變**：卡④八檔的事前性成立。重算發生在卡公開之前、觀察窗之前，且音檔對八檔零提及
（`ep46-逐字稿.md` 與兩份音檔文字檔逐檔 grep：聯強／旭隼／奇鋐／創意／群聯／義隆／辛耘／穎崴 **全 0 次**）。
`ep-planning-checklist.md` §2.2.6 早已裁定「母體＝上一集發佈圖卡點名個股；卡上點名、口播漏唸照樣計分」。
因此 **EP48 有資格稱為「EP46 IG 卡④八檔的正式逐檔開獎」**，但**不得**稱音檔曾公開點名那八檔。

**改變**：
1. `2026-08-15` 那份的 `pre_publication` 事實敘述作廢，改依本檔的三段分類。
2. `docs/self-media/podcast/tools/lib/strategy-evaluation-loop.mjs` 把
   `owner_override_stage === 'pre_publication'` 當硬條件，須隨本檔改成新分類。
3. 「有沒有上架」一律查對外管道，不得用 repo 欄位推論——見 §4。

## 3. EP46 八條 invalidation 失效線：作廢

`ep46/forecast-contracts.json` 每一檔都帶一條個股價格失效線（聯強 MA20 90.065、奇鋐週高×1.02＝3386.4⋯）。實查：

- 主持人本人 2026-08-21 明講：**「我每檔沒有寫一條線喔」**、
  「我的判斷基準是跟大盤的走勢去對比，你要求每週的四格都要背離根本強人所難」。
- 全 repo **沒有任何 producer 產生 invalidation**；契約 schema 也沒有任何一格記誰定的、誰簽的。
- `EPISODE-PLAYBOOK.md` 明寫「誰產：Claude⋯**裁決權在主持人側**」——宣告了裁決權在他那側，卻沒有任何 gate 在驗。
- `ep-planning-checklist.md` 舊版把 invalidation 列**必填**，於是 agent 每週替四格各編一條。
- 那八個門檻數字逐條 grep 公開卡 HTML、口播稿、逐字稿、上架文案：**命中 0**。只活在內部 JSON。

**裁定**：這八條是未經 owner 接受的 agent 內部草稿，**不是公開承諾**，一律作廢。
判定基準回到主持人實際使用的尺——`threshold` 的期末超額報酬（個股除權息還原總報酬扣同窗發行量加權股價報酬指數）。

作廢須經 `post_result_adjudication.invalidation_void` 明文留痕（void_id／source_episode／
decided_at／authority=owner／scope／reason），並在 EP48 對外揭露；不得靜默不算。

**往後**：`invalidation` 改**選填**；要寫就必須帶 `authored_by`，agent 起草的還要
`owner_signoff{by, at, reviewed_text, signed_payload_sha256}`，缺任一項開獎時 BLOCK。

## 4. 「有沒有上架」的權威來源

不得用 `published-calls.json` 的 `published_at`／`published_urls` 是否為空來推論。
2026-08-21 Claude、Codex、Qwen 三方都拿空欄位當「EP46 沒發布過」的證據，
據此推出「EP48 不是真的開獎」——**空欄位是沒回填，不是事實**。

權威來源記在 `docs/self-media/podcast/publication-channels.json`：
Apple Podcasts 節目 id ＋ 單集查詢 API、IG 貼文網址、逐集上架日。
主持人指示原話：「不確定有沒有上架時，去看我給的網址。」

**節目上架 ≠ 卡上個股公開**：兩條管道要分開查。

## 5. 這份決議自己住哪

決議層 canonical 一律住主 repo `docs/decisions/`（CLAUDE.md 三層 authority；
`2026-08-04-research-corpus-belongs-to-self-media.md` 搬的是研究 corpus，決議層沒動）。
`docs/self-media` 需要讀它時，放**逐 byte 唯讀副本**於 repo 內，程式只讀自己 repo 的副本，
不得用 `../../decisions/…` 跳出 repo——那讓一份 gate 只在巢狀佈局的機器上跑得動，
CI 與 VM 都拿不到（PR jcv-self-media#45 首次跑 CI 即 8 支 ENOENT）。

## 6. 已知未關

- 跨 repo 逐 byte 對帳 gate 需要主 repo 的 read-only deploy key，尚未配置；在那之前兩側各自
  以 SHA 常數自我檢查守最低線（原 bytes 滅失即紅），但對「主 repo 已更正、副本還是舊的」是瞎的。
- self-media 另有五處跨 repo 引用（tracking-universe、.env.local ×2、`../../../.tmp`、transcribe.py）待同批處理。
