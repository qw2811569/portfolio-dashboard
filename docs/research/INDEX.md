# Research 索引

**用途**：持倉看板的市場資料源、產品設計與技術調研；不是 spec／decision。
**更新**：2026-08-08（星期六）

> **個股／族群完整分析不在本 repo。** Canonical PLAYBOOK、個案 corpus 與 research gates 都在 private repo [`qw2811569/jcv-self-media`](https://github.com/qw2811569/jcv-self-media)；入口是 [`research/PLAYBOOK.md`](https://github.com/qw2811569/jcv-self-media/blob/main/research/PLAYBOOK.md)，合併前可讀 [`fcf6f13` immutable snapshot](https://github.com/qw2811569/jcv-self-media/blob/fcf6f13ecbe4322b138188ef9290b49b04617805/research/PLAYBOOK.md)。本 INDEX 不重列個案、流程或 gate 路徑，避免 private corpus 的 shadow inventory 漂移。
>
> 依據：[`../decisions/2026-08-04-research-corpus-belongs-to-self-media.md`](../decisions/2026-08-04-research-corpus-belongs-to-self-media.md)。`check:content-boundary` 會擋個股／族群 corpus 回流。

## 命名規則（只適用產品 research）

```text
docs/research/<topic>.md
docs/research/<topic>/INDEX.md  # 大型產品研究帶 INDEX
```

不用日期前綴；research 是持續累積、供產品 spec／decision 使用的素材。

## 根目錄產品 research

| File                                                                                                       | 摘要                                                                                                       |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [2026-05-11-margin-shareholding-realtime-sources.md](./2026-05-11-margin-shareholding-realtime-sources.md) | 融資、持股與即時資料來源盤點                                                                               |
| [2026-05-12-chart-provider-deeplink.md](./2026-05-12-chart-provider-deeplink.md)                           | 圖表供應商 deep-link 技術調研                                                                              |
| [taiwan-stock-data-sources-v3-deep.md](./taiwan-stock-data-sources-v3-deep.md)                             | 台股資料源 canonical research（FinMind／Yahoo／Goodinfo／cnyes 等）                                        |
| [vercel-cost-investigation.md](./vercel-cost-investigation.md)                                             | Vercel cost root cause；已由 `docs/decisions/2026-04-25-vercel-full-decoupling.md` supersede，保留歷史脈絡 |

## 大型產品研究子專案

| Subdir                                                         | 狀態        | 摘要                                                                              |
| -------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------- |
| [`dashboard-redesign/INDEX.md`](./dashboard-redesign/INDEX.md) | 🟢 R20 完成 | 持倉看板互動介面重設計；Round 1-20 multi-LLM 研究，產品 spec 草案在 `docs/specs/` |

`docs/research/dashboard-redesign/` 是產品設計調研，依 owner decision 留在本 repo；本次收斂不移動、不改寫其 52 檔。

## 跟 specs／decisions 的差別

- **Research**：探索、開放結尾，不一定有 action
- **Decision**：拍板，記錄為何做 X 不做 Y
- **Spec**：implementation contract

一輪產品 research 收斂後，把決定寫入 decision／spec；個股／族群內容研究則從一開始就在 `jcv-self-media` 執行。
