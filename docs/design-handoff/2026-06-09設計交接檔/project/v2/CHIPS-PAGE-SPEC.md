# 籌碼頁面規格 · Chips Page Spec

> 給接手 Claude Code：本文件規範籌碼 surface——v2 第三層敘事的資金面頁面。對應 mockup：`v2/chips.jsx` · canonical React 接線：`src/components/AppPanels.jsx` → `src/components/chips/ChipsPanel.jsx`（資料由 `usePortfolioPanelsContextComposer` 提供）。
>
> **互補關係**：
>
> - 「持倉」頁 = 基本面（你買了什麼）
> - 「情報」頁 = 消息面（新聞 + 事件）
> - 「**籌碼**」頁 = 資金面（誰在買賣你的股票 + 誰在悄悄佈局）
> - 「收盤」頁 = 每日 ritual

---

## 0. 為什麼有這頁？產品原則

### 0.1 取代「研究」頁

舊「研究」頁的進化提案 / 準確度數字會帶來「我們顯示不準卻不能提高準確度，反而增加使用者焦慮」的反向價值（用戶 chat5 原話）。撤掉。

換成「籌碼」頁，補足產品三層敘事的最後一塊：

- Layer 1：**消息面**（情報 page）
- Layer 2：**基本面**（持倉 page）
- Layer 3：**資金面**（chips page · 本頁）

### 0.2 三段敘事弧（CRITICAL · 順序不能換）

| 段  | 主題               | 視角                             |
| --- | ------------------ | -------------------------------- |
| § 1 | 錢往哪裡跑         | 市場宏觀（誰受寵 / 誰被丟）      |
| § 2 | 誰在悄悄買         | 全市場雷達（量價未動但籌碼集中） |
| § 3 | 你的股票，誰在買賣 | 持倉個人化（焦點背離 + 體檢表）  |

從宏觀 → 觀察名單 → 個人化，視角逐步收斂。**最後落在持倉**——產品永遠關心的核心。

### 0.3 不要做的事（明確刪減）

- ❌ 不做**借券餘額**（資訊密度太高、解讀門檻太高）
- ❌ 不做**分點進出**（同上）
- ❌ 不做**個股深度研究** / **進化提案** / **準確度展示**（研究頁的全部功能）
- ❌ 雷達卡 **不是買進建議**——只是觀察名單（妙語：「跟你持倉的關係」要寫清楚）
- ❌ 不做**整頁 hero**（每頁都有 hero 會稀釋首頁的存在感）

---

## 1. 頁面結構（由上到下）

```
[SectionTitle § 1]                 kicker(籌碼面 · MM/DD 盤後更新) + title「錢往哪裡跑。」+ lead
[資金流入 / 流出 雙欄條形圖]         橘色 = 流入 · 深灰 = 流出 · ●代表你有持倉
[Ink 結論塊]                       黑底 + 橘色 highlight 一個短詞 + 白話結論
─── divider ───
[SectionTitle § 2]                 kicker(悄悄佈局雷達 · 量價未動 · 籌碼先行) + title「誰在悄悄買。」+ lead
[ChipRadarCard × 3]                自適應 grid · code chip + headline + bullet signals + 與你持倉關係
─── divider ───
[SectionTitle § 3]                 kicker(持倉籌碼 · 大戶資料每週五更新) + title「你的股票，誰在買賣。」+ lead
[ChipFocusCard × 3]                背離焦點 · 左 code+headline / 右 body
[ChipHoldingRow × N]               全持倉體檢表 · 6 欄 grid · 手機收 4 欄
[手機提示]                          「權證與 ETF 不適用個股籌碼，已略過 N 檔。手機版省略大戶與融資欄」
```

整頁 `paddingTop: 64`、`paddingBottom: 80`。section 之間用 `.divider` 隔。

---

## 2. § 1 — 錢往哪裡跑

### 2.1 SectionTitle

- **kicker**：`籌碼面 · MM / DD 盤後更新`（用最新交易日；非交易日 fallback 前一交易日）
- **title**：`錢往哪裡跑。`（serif 大字 · 句點不省）
- **lead**：「三大法人本週的買賣超，按類股拆開。橘色是錢進來的地方，深灰是錢離開的——橘點代表你有持倉。」

### 2.2 雙欄條形圖（資金流入 / 流出）

兩欄並排（desktop · 手機自然 stack）：

| 流入（橘色）     | 流出（深灰） |
| ---------------- | ------------ |
| 散熱 +86 億      | 金融 −47 億  |
| 重電 +54 億      | 航運 −38 億  |
| 記憶體 +41 億    | 光學 −22 億  |
| CCL / PCB +28 億 | 食品 −9 億   |

每列：sector 名 + 橘點（如你有持倉）/ bar / 金額 + 「億」單位。
條形 = `Math.max(6%, (amt / globalMax) * 100%)` 避免短條完全消失。

### 2.3 Ink 結論塊（視覺錨點）

固定 ink 黑底 + bone-soft 字 + 一個橘色 highlight 短詞。模板：

```
[caps 本週判讀]
[serif XL]
  {橘色 short verdict}，
  {白色 follow-up 一句}。
[14px subline]
  {2-3 句白話解釋你的持倉跟資金流向的關係}
```

範例：

> 「**主流還沒換邊**，錢還在你的場子裡。」
> 「你的四大持倉族群本週都在資金流入側。被賣最重的金融、航運你都沒有部位——這週的輪動跟你無關。」

---

## 3. § 2 — 悄悄佈局雷達

### 3.1 SectionTitle

- **kicker**：`悄悄佈局雷達 · 量價未動 · 籌碼先行`
- **title**：`誰在悄悄買。`
- **lead**：「量還沒爆、價還沒動，但籌碼已經在集中的標的。每檔都標注它跟你持倉的關係——這是觀察名單，不是買進建議。」

### 3.2 ChipRadarCard

`tile` class · `fade-up` 進場 · 自適應 grid `repeat(auto-fit, minmax(280px, 1fr))` · gap 14。

每張內容：

```
[mono pill 小]  {code} {name}            [caps 小]  {industry}
[serif 19px]  {headline}
[ul]
 • {signal 1}
 • {signal 2}
 • {signal 3}
[hr]
[12.5px iron]  與你的持倉的關係
```

### 3.3 訊號 (signals)

`bullet` 風格 · 至少 3 條（資料不足可空）。例：

- 「投信連 8 日買超 4,360 張」
- 「大戶比例 3 週 +1.8pp」
- 「量縮 32% 但價穩」

### 3.4 「與你持倉的關係」

每張卡尾必出，**降低焦慮**用，明確說：「這檔跟你持倉是同類股」或「換股訊號」。

---

## 4. § 3 — 你的股票，誰在買賣

### 4.1 SectionTitle

- **kicker**：`持倉籌碼 · 大戶資料集保每週五更新（本期 MM / DD）`
- **title**：`你的股票，誰在買賣。`
- **lead**：「先看三檔『價』和『籌碼』說不同故事的，再掃一遍全部持倉的籌碼體檢。」

### 4.2 ChipFocusCard × 3（背離焦點）

2-column grid（minmax(0, 1fr) minmax(0, 1.5fr)）· 分隔線 `borderTop 1px rgba(11,18,14,0.08)`.

左：code+name pill + tag（出貨嫌疑 / 有人低接 / 籌碼健康）+ serif headline
右：14px 內文 max-width 560px

tone：

- `warn` → 深灰 pill 底 + negative color
- `good` → 橘 pill 底 + cta color

### 4.3 ChipHoldingRow（全持倉體檢表）

**Desktop** 6 欄 grid：

| 欄        | 寬  | 內容                                        |
| --------- | --- | ------------------------------------------- |
| 代號      | 64  | `.num` 13px                                 |
| 個股      | 1fr | 13.5px bold                                 |
| 法人 5 日 | 96  | `.num` 13px · 右對齊 · +/− 著色             |
| 大戶 3 週 | 80  | `.num` 13px · pp · 右對齊                   |
| 融資 5 日 | 80  | `.num` 13px · % · **反色**（融資 ↑ = 警示） |
| 評語      | 52  | 12px bold · 5 verdict 之一                  |

**Mobile (< 640px)** 收成 4 欄（隱藏大戶 + 融資）：

```
[代號]  [個股 1fr]  [法人 5 日]  [評語]
```

加 mobile note：「權證與 ETF 不適用個股籌碼，已略過 N 檔。融資以『減少』為健康（橘色）、增加為警示。手機版省略大戶與融資欄，轉橫向或桌機看完整體檢。」

### 4.4 Verdict 5 態（mockup 原始）

| Verdict | 條件（mockup）                                                                                         | tone color       |
| ------- | ------------------------------------------------------------------------------------------------------ | ---------------- |
| 集中    | 法人買 + 大戶加 + 融資減                                                                               | cta（橘）        |
| 沉澱    | 法人平 / 小買 + 大戶平 + 融資減                                                                        | cta-soft（燙金） |
| 背離    | 法人買 + 大戶減 + 融資增（or 反）                                                                      | negative（深灰） |
| 鬆動    | 法人賣 + 大戶減 + 融資增；**或法人「大賣」(≤ -1500 張 / strong_sell) 自身即鬆動**（即使大戶/融資皆平） | negative         |
| 觀察    | 三項皆平 / 資料不完整                                                                                  | iron             |

> **strong_sell 例外（2026-06-11 補）**：重倉法人單邊出貨（5 日 ≤ -1,500 張）本身就是籌碼鬆動訊號，不需大戶減 + 融資增同時成立。Live 2330 案例 inst=-73,870 張原落「觀察」被讀成中性，低估了出貨壓力——故 strong_sell 直接判 鬆動。一般「小賣」(sell · -400 ~ -1,500 張) 仍需大戶減或融資增才升級鬆動。

> **分歧換手例外（strong_sell 但大戶承接）**：法人大賣 **同時** 大戶 concentrate（加碼承接）→ 判「觀察 · 訊號分歧」而非鬆動。理由：「鬆動」字面是籌碼鬆動 = 強手離場，但 concentrate 是強手加碼，語意矛盾；故只要大戶在承接就不判鬆動，也不判「集中」（會把確定的法人大賣漆成多方橘色 · 對散戶危險）。**唯一例外**：融資同步「追進」（margin rise）時，散戶搶槓桿 + 法人出貨的當下流向才是真鬆動，蓋過較落後的週更大戶資料 → 維持鬆動。其餘（融資 drop / flat / 無資料）皆判觀察。reason =「法人賣但大戶承接，訊號分歧」。三方互評紀錄：Qwen 主張集中、Codex 主張鬆動 → Claude 仲裁取中性觀察；Qwen 二輪再抓 margin flat 邊界，carve-out 由 `=== drop` 放寬成 `!== rise`。

> **門檻採絕對張數（非流通股本/ADV 正規化）· 刻意如此**：strong_sell = -1,500 張、strong_buy = +1,500 張、buy/sell = ±400 張，全模組一律用**絕對張數**門檻（見 `api/_lib/chips/verdict.js` `CHIP_VERDICT_THRESHOLDS`）。鬆動 沿用同一套，不單獨為它做 float/ADV 正規化——否則同模組門檻語意不一致。**已知 trade-off**：超大型股（如 2330 日均量 20,000+ 張）-1,500 張可能偏噪音、易 over-fire；中小型股則 -1,500 張已是顯著賣壓。未來若要按流通股本 / 20 日均量正規化，是**跨全部 band 的一次性改動**（buy/sell/strong 都要動），不在本次 strong_sell gap fix scope 內，另開 decision 處理。

### 4.5 Verdict 無大戶資料 fallback（PR2 實作）

集保大戶 Sponsor-gated → register tier 拿不到。此時只用 2 個輸入維度（法人 5 日 + 融資 5 日）。**原本只輸出 4 個 verdict（集中/沉澱/背離/觀察），2026-06-11 起加 鬆動 共 5 個**（避免 register-tier 帳號的法人大賣被讀成中性）。「降級為 4 態」舊講法已過時：

| Verdict | 法人 5 日                                                                      | 融資 5 日 | tone     |
| ------- | ------------------------------------------------------------------------------ | --------- | -------- |
| 集中    | 大幅買超（≥ +1,500 張 / strong_buy）                                           | 減        | cta      |
| 沉澱    | 小買 / 平                                                                      | 平 / 減   | cta-soft |
| 背離    | 買 vs 融資 反向                                                                | 增        | negative |
| 鬆動    | 賣 + 融資追進；**或大賣 (strong_sell · ≤ -1,500 張) 自身**（無大戶資料仍可判） | 增 / —    | negative |
| 觀察    | 其他 / 資料不足                                                                | —         | iron     |

> 4 態 fallback 過去**沒有 鬆動**，導致 register-tier 帳號（拿不到大戶資料）即使出現法人大賣也只能落「觀察」。2026-06-11 補上：strong_sell 在無大戶資料下也直接判 鬆動，與 5 態一致。

每個 verdict 帶 `isFallback: true` → UI 顯示「推估結果，僅供參考」hint。

---

## 5. 共用元件 / 樣式

### 5.1 SectionTitle

復用既有 `<SectionTitle kicker="..." title="..." lead="..." />`（已在 daily / news / holdings 用）。
不要新建 chips 專用版本。

### 5.2 Caps

`<Caps>` · 11px mono · `letter-spacing: 0.06em` · iron color · uppercase 不適用中文，原樣顯示。

### 5.3 Ink 結論塊

復用 daily page §3 黑底 hero 樣式 + class。**不發明新東西**。如 daily 的 `var(--ink)` 黑塊。

### 5.4 fade-up 進場

`className="fade-up" data-delay={index}` · 已在 `index.css` 全域定義。

### 5.5 chip-grid 響應斷點

```css
.chip-grid {
  display: grid;
  grid-template-columns: 64px 1fr 96px 80px 80px 52px;
  gap: 14px;
}
@media (max-width: 640px) {
  .chip-grid {
    /* 收成 4 欄：代號 / 個股 / 法人 5 日 / 評語 */
    grid-template-columns: 56px 1fr 88px 48px;
  }
  .chip-grid [data-chip-col='big'],
  .chip-grid [data-chip-col='margin'] {
    display: none;
  }
}
```

---

## 6. 行為規範（接手請遵守）

1. ❌ **不要把雷達卡寫成「買進建議」** — 用詞要克制（「悄悄佈局」「觀察名單」）
2. ❌ **不要把研究頁的「進化提案」搬過來** — 它的價值跟「準確度展示」綁在一起，一起刪
3. ❌ **不要把 Ink 結論塊變白底** — 它是視覺錨點，跟 daily 共用模式
4. ❌ **不要在 chips 加 chart / sparkline** — 只有 bar 一種圖
5. ✅ **手機體檢表必須能讀** — 不能橫向 overflow（已加 chip-grid mobile rule）
6. ✅ **資料缺項標「資料補齊中」** — 不留空白格、不假裝資料齊
7. ✅ **背離警訊中等強度** — 卡片 tag 標一下就好，不置頂、不彈窗

---

## 7. 路由 / 導航

- **URL**：`/portfolio/:portfolioId/chips`
- **舊 `/research` URL**：`<Navigate to="../chips" replace />` 保 bookmarks
- **Tab 順序**：首頁 / 持倉 / 收盤 / **籌碼** / 情報 / 上傳 / 日誌
  - 籌碼放收盤後、情報前（資金面緊接決策後）
- **Nav 文字**：「籌碼」（兩個字）

---

## 8. 互動細節

- 雷達卡點擊**不展開**（無 detail pane） — 純資訊呈現
- 焦點卡點擊**不展開** — 同上
- 全持倉體檢表 row 點擊**不展開** — 跟「持倉」頁的 row accordion **不同**，這裡是純資訊
- 段落之間 `marginTop: 64`（大）/ `40`（中）/ `24`（小）
- Ink 結論塊 padding `32px 36px 36px` · borderRadius 14

---

## 9. 資料來源（PR2 wiring）

| Section             | 欄位                           | FinMind dataset                                                                                            | 更新節奏    |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------- |
| § 1 資金流入 / 流出 | 三大法人類股買賣超             | `TaiwanStockInstitutionalInvestorsBuySell` 聚合按類股                                                      | 日更 17:30  |
| § 2 雷達            | 投信連續買超 / 大戶比例 / 量價 | `TaiwanStockInstitutionalInvestorsBuySell` + `TaiwanStockHoldingSharesPer`（**Sponsor-gated · PR2 mock**） | 日更 + 週五 |
| § 3 法人 5 日       | 法人累計                       | 同上聚合 5 日                                                                                              | 日更        |
| § 3 大戶 3 週       | 大戶比例                       | `TaiwanStockHoldingSharesPer`（**Sponsor-gated · 標「資料補齊中」**）                                      | 週五        |
| § 3 融資 5 日       | 融資水位變化                   | `TaiwanStockMarginPurchaseShortSale` 5 日累計                                                              | 日更        |

FinMind 配額 1600/hr → 每日凌晨批次拉一次，前端讀 cache。

---

## 10. 字型最終提醒

- `.serif` className → Noto Sans TC weight 900
- `.num` className → IBM Plex Mono + tnum
- 黑塊內 caps 用 `rgba(250,250,250,0.55)`
- **不要在 inline style 寫 `fontWeight`**，會蓋掉 `.serif` 的 900
