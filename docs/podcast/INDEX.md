# 🎙️ 韭菜之聲 Podcast — 持倉看板側入口

**最後更新**：2026-08-08（星期六）

**這是什麼**：本檔只索引持倉看板 repo 擁有的資料引擎、能力 spec 與決議，再用 repository-qualified link 導向 private `jcv-self-media`。它不複製內容清單、研究 PLAYBOOK 或 runtime 產物 inventory。

> **定位**：Podcast 消費持倉看板的收盤源、估值引擎與 cron；Podcast 內容、個股／族群研究 corpus、內容規範與其 gates 由 `jcv-self-media` 擁有。

## 我想找…

| 我想找…                                  | 去哪裡                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 某集成品、逐字稿、圖卡、voice 或製作規範 | [`jcv-self-media:podcast/INDEX.md`](https://github.com/qw2811569/jcv-self-media/blob/main/podcast/INDEX.md)                                                                                                                                                                    |
| 產業／個股完整研究 PLAYBOOK 與研究 gate  | [`jcv-self-media:research/PLAYBOOK.md`](https://github.com/qw2811569/jcv-self-media/blob/main/research/PLAYBOOK.md)；合併前可讀 [`fcf6f13` immutable snapshot](https://github.com/qw2811569/jcv-self-media/blob/fcf6f13ecbe4322b138188ef9290b49b04617805/research/PLAYBOOK.md) |
| 選股思路、追蹤股池、驗證規範、cron 計畫  | 本檔「持倉看板擁有的能力」                                                                                                                                                                                                                                                     |
| 某股為何顯示某估值尺                     | [`scripts/lib/podcast-finmind-fetcher.mjs`](../../scripts/lib/podcast-finmind-fetcher.mjs) 與 [`scripts/lib/podcast-valuation.mjs`](../../scripts/lib/podcast-valuation.mjs)                                                                                                   |
| Podcast cron 誠實規則                    | [`2026-06-05-podcast-cron-dashboard-honesty.md`](../decisions/2026-06-05-podcast-cron-dashboard-honesty.md)                                                                                                                                                                    |
| 收盤源、daily cron、新鮮度等專案能力決議 | [`by-topic/data-pipeline.md`](../decisions/by-topic/data-pipeline.md) 與 [`by-topic/freshness.md`](../decisions/by-topic/freshness.md)                                                                                                                                         |
| Cron 的 runtime 產物契約                 | [`2026-05-29-mvp-cron-plan.md`](./2026-05-29-mvp-cron-plan.md)；動態輸出不在本 INDEX 建 shadow list                                                                                                                                                                            |

## 三層邊界

| 層                   | 權威位置                                                                  | 版控狀態                                  |
| -------------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| 產品資料引擎／能力   | `portfolio-dashboard:docs/podcast/`、`scripts/lib/podcast-*`              | ✅ 本 repo tracked                        |
| 自媒體內容／研究能力 | [`qw2811569/jcv-self-media`](https://github.com/qw2811569/jcv-self-media) | ✅ private repo tracked；❌ 不進本 repo   |
| Cron runtime 產物    | 由 tracked cron plan 與程式定義                                           | ❌ 不在本 INDEX 列 local／gitignored 路徑 |

## 持倉看板擁有的能力

| 檔                                                                                                 | 說明                                                                   |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [stock-selection-strategy-framework.md](./stock-selection-strategy-framework.md)                   | 選股三思路框架 v1.3；產品 validation chain 的權威末端                  |
| [stock-tracking-and-strategy-validation-spec.md](./stock-tracking-and-strategy-validation-spec.md) | 個股追蹤／驗證系統：L0-L4+BLOCK quality gate、signal_score、命中率門檻 |
| [tracking-universe.md](./tracking-universe.md)                                                     | 唯一權威追蹤股池 schema＋名單（改動須 PR）                             |
| [2026-05-29-mvp-cron-plan.md](./2026-05-29-mvp-cron-plan.md)                                       | Operational plan；不是內容 corpus                                      |

## 決議

決議唯一索引是 [`../decisions/index.md`](../decisions/index.md)，Podcast 主題入口是 [`../decisions/by-topic/podcast.md`](../decisions/by-topic/podcast.md)。本檔不複製決議清單。

- Podcast 產出物本身：[`2026-06-05-podcast-cron-dashboard-honesty.md`](../decisions/2026-06-05-podcast-cron-dashboard-honesty.md)
- 個股／族群 research repo 邊界：[`2026-08-04-research-corpus-belongs-to-self-media.md`](../decisions/2026-08-04-research-corpus-belongs-to-self-media.md)
- 共用資料能力：[`by-topic/data-pipeline.md`](../decisions/by-topic/data-pipeline.md)、[`by-topic/freshness.md`](../decisions/by-topic/freshness.md)

## 歸位紀律

- 產品資料引擎／spec 留在本 repo，並由本檔或 decisions index 指到唯一 authority。
- Podcast 內容、個股／族群完整研究、PLAYBOOK、skill 與 research gates 進 `jcv-self-media`；本 repo 只留 repository-qualified pointer。
- Cron 動態產物照 tracked plan 生成，不在 tracked INDEX 列本機路徑或逐日細目。
