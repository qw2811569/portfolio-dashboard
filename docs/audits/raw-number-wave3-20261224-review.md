# 第三批 27 處數字退場審查

- reviewer：`claude-opus-5-6`（Claude Code）；implementer：Gemini
- 程式：commit `35c653b3bc073724fd39e995a848d35415212389`，再補看接在後面的 `fe625fb34f192b57feb4adba902251061f141988`；舊版：`26b00593ff0f6d5aa478dbe8eac92698f86ca196`
- 讀法那份：`raw-number-wave3-20261224-helper-review.md`，ACCEPT，subjectManifestHash `ab6ac40254a2e3ef1c6e887c7d86823ce9299b04f8ab9fffe8af3a47255c6558`
- 方法：逐筆讀新舊程式，在另一份複本實跑新舊對照和改壞測試（本機 Node v24.13.1，不是 CI）。Linux 的原檢查我沒有跑。

## 結論

27 筆都 ACCEPT，沒有擋住的。有兩筆草稿理由的文字要換（814288d0、a621f6c1），已換。我試過改理由文字，指紋不會變，所以不用重簽。

`fe625fb` 改了籌碼頁以後，只有 8f49d078 和 f0a788e9 的指紋變了，這兩筆重簽。它們的機器收據記著整個 `src` 的檔案指紋。前後兩份收據逐欄比對，只有 `src/components/chips/ChipsPanel.jsx` 的指紋和由它算出的總指紋不同；驗證結果、輸入和輸出都沒變。其他 25 筆和共用讀法的指紋沒變。

## 第 0 步：籌碼頁小修（0bcb745）

ACCEPT，沒有漏個股。

我用假資料畫了六種狀態：正常、降級、偏舊、沒有產業資料、主機回 500（錯誤訊息裡故意放代號和股名）、沒有持股。回傳裡都塞了個股列和焦點卡。載入中和載入後的整頁 HTML（含提示字和屬性）都找不到代號或股名；同一份資料換成一般模式就找得到，所以這個查法有效。市場資金流有回來就照常顯示。

三個小問題，都不擋（第 1、3 點 `fe625fb` 已改）：

1. **已改。** 只看合計時，黑色區塊寫「持倉族群判讀暫無資料」「目前缺少可驗證的持倉族群對應」。其實資料有回來，是設定不給看。`ChipsPanel.jsx` 應該在只看合計時改說「這個組合只看合計，不判讀持倉族群」。現在的測試把這句錯的話也釘住了，要一起改。
2. 組合裡沒有持股時，`src/hooks/api/useChipsOverview.js:159` 不會去問主機，畫面卻寫「資金光譜暫時無法讀取」。這正是「沒問卻說讀不到」。這是舊有的，不是這次造成，也不限只看合計的組合。
3. **已改。** 新測試只查文字裡的代號，沒查股名和提示字。改查整段 HTML 的代號和股名就補上了。

`fe625fb` 只讀了程式，沒有再跑測試或畫畫面。新的句子只在只看合計時出現，一般組合的句子沒變；句子是寫死的，不會帶出個股。同一個 commit 另外兩處只動測試：背景鎖定那條改用按鈕代號，按到的是同一顆按鈕；冒煙測試放行 `/api/portfolio-lists` 的 503，所以冒煙測試綠燈不代表清單真的存進主機，換版後要另外存一筆再讀回來確認。

其他頁沒找到同一種問題。交易日誌在只看合計時也不問後台，但畫面說的是「只看合計，不列逐筆」，沒有說讀不到。

## 刪掉的目標價 6 筆

舊程式把鉅亨的統計值包成一家叫「Cnyes 共識」的假券商報告。新程式不再造假報告，統計值走 `targetAggregate`（`src/hooks/usePortfolioDerivedData.js:123-148`），由持股明細的 `TargetReferenceRows` 顯示。

用同一份假資料（平均 120、中位數 130）實跑：

| 情況            | 舊畫面                                            | 新畫面                                                 |
| --------------- | ------------------------------------------------- | ------------------------------------------------------ |
| 有憑據、3 天前  | 共識 120 元，另有一列「Cnyes共識 130 元」日期不明 | 機構統計平均 120 元、截至日、6 家、鉅亨網、距離 +20.0% |
| 有憑據、60 天前 | 無可核對共識，另列 130 元和統計參考 120 元        | 120 元，標明已過 30 天、只供參考                       |
| 沒憑據          | 無可核對共識，另列 130 元和統計參考 120 元        | 無可核對共識，統計參考 120 元                          |
| 只有中位數      | 統計參考 130 元，另列 130 元                      | 統計參考 130 元                                        |

算出來的目標價新舊相同。少掉的只有假報告那一列，所以使用者沒少看到該看的。

## 另外發現（不擋這次簽字）

1. **總覽「重複持股」讀不到股數時仍寫「0 股」。** 實跑：同一檔在兩個組合，其中一個股數是 null、空白或看不懂的字，畫面寫「0 股」，同一頁又寫「損益不含 1 檔股數讀不到」。原因是 `src/hooks/usePortfolioDerivedData.js:1642` 的 `Number(item.qty) || 0`。改成 `parseFormattedNumber(item.qty)` 就會顯示「股數讀不到」。這是舊有的，要股數壞掉又剛好兩個組合都有才會遇到。那一行是清單上另一筆，改它要另外簽，也會讓這裡同檔的 6 筆指紋失效，所以建議換版後另開一張。
2. **財報表單和解析結果列表目前沒有畫面在用。** 記成交頁固定用 `targetOnly: true`（`src/components/trade/TradePanel.jsx:1906`），財報那半張不會出現；`ParseResults` 在 `src` 裡沒有別的地方使用。這 6 筆換得對，只是本人現在看不到差別。

## 要換掉的兩段理由（已換）

- 814288d0：「由 buildNextWatchlistItem 自己保證：新現價是 0 時資料日一律是 null；新現價大於 0 時，空值讀成 0 或 null 都不等於它，都算有變。不管傳進來哪一種空值，存進去的日期都一樣。」
- a621f6c1：「把這一處改回 Number() 對空值看不出差別，由同一個函式保證：null、空白、看不懂的字先由 isInvalidQtyLike 擋下給 null，false 用 ?? 0 補成 0。跟舊版比則不同：舊版送 0 股，現在送 null。」

## 27 筆

### a6e5fea7 財報表單 `revenueYoY`

- subjectManifestHash：`5a22b67706dae7b9834e08406e1b6afc9f81a0c2bc4ec77f8ee2da1756cd2473`
- 舊 `src/components/trade/TradePanel.jsx:1492` `Number(fundamentalDraft.revenueYoY)`；新 `src/components/trade/TradePanel.jsx:1542` `parseFormattedNumber(fundamentalDraft.revenueYoY)`。種類：換讀法。
- 空字串新舊都存 null。只打空白、null、false：舊存 0，新存 null。0 都存 0。「1,080」：舊 NaN（存檔時變成沒填），新 1080。看不懂的字：新舊最後都是沒填。
- 「沒有搬到別處」成立。逐位置對舊版：本檔 1540、1542 行 兩次讀取（先判空字串、再轉數字）舊版 1492 行就是這兩次；`src/lib/dailyAnalysisRuntime.js:2573`、`:2575` 舊版在 2544、2546 行，前後文逐字相同，讀的是每日訊號，不是這張表單。
- 量不到的理由成立，它也沒有宣稱新舊相同。null 不會變 0 是這段程式自己保證的：值先過共用讀法才交出去，跟傳進來什麼無關。
- 測試「fundamentals form revenueYoY: reads 1,080, keeps 0, and leaves a blank or a word empty」會抓到。我試了兩種改壞：改回 `Number()` 紅在 1,080；改成只去逗號再 `Number()` 紅在空白變 0。
- 判定：**ACCEPT**

### 20aac556 財報表單 `revenueMoM`

- subjectManifestHash：`68bcf07b783278b8beb55b7d4a722283edf5f1635b74e83ac8d6078a658719c1`
- 舊 `src/components/trade/TradePanel.jsx:1493` `Number(fundamentalDraft.revenueMoM)`；新 `src/components/trade/TradePanel.jsx:1546` `parseFormattedNumber(fundamentalDraft.revenueMoM)`。種類：換讀法。
- 空字串新舊都存 null。只打空白、null、false：舊存 0，新存 null。0 都存 0。「1,080」：舊 NaN（存檔時變成沒填），新 1080。看不懂的字：新舊最後都是沒填。
- 「沒有搬到別處」成立。逐位置對舊版：本檔 1544、1546 行 兩次讀取（先判空字串、再轉數字）舊版 1493 行就是這兩次。
- 量不到的理由成立，它也沒有宣稱新舊相同。null 不會變 0 是這段程式自己保證的：值先過共用讀法才交出去，跟傳進來什麼無關。
- 測試「fundamentals form revenueMoM: reads 1,080, keeps 0, and leaves a blank or a word empty」會抓到。我試了兩種改壞：改回 `Number()` 紅在 1,080；改成只去逗號再 `Number()` 紅在空白變 0。
- 判定：**ACCEPT**

### c4a59bb1 財報表單 `eps`

- subjectManifestHash：`2511d8532ac6a09f68fc572a55c073d79f51f53220369094ac0a4ad164d416f8`
- 舊 `src/components/trade/TradePanel.jsx:1495` `Number(fundamentalDraft.eps)`；新 `src/components/trade/TradePanel.jsx:1548` `parseFormattedNumber(fundamentalDraft.eps)`。種類：換讀法。
- 空字串新舊都存 null。只打空白、null、false：舊存 0，新存 null。0 都存 0。「1,080」：舊 NaN（存檔時變成沒填），新 1080。看不懂的字：新舊最後都是沒填。
- 「沒有搬到別處」成立。逐位置對舊版：本檔 1548 行 兩次讀取（先判空字串、再轉數字）舊版 1495 行就是這兩次；`src/lib/valuationRulers.js:595` 舊版同一行、逐字相同，讀的是估值模型。
- 量不到的理由成立，它也沒有宣稱新舊相同。null 不會變 0 是這段程式自己保證的：值先過共用讀法才交出去，跟傳進來什麼無關。
- 測試「fundamentals form eps: reads 1,080, keeps 0, and leaves a blank or a word empty」會抓到。我試了兩種改壞：改回 `Number()` 紅在 1,080；改成只去逗號再 `Number()` 紅在空白變 0。
- 判定：**ACCEPT**

### 59d0f04e 財報表單 `grossMargin`

- subjectManifestHash：`cd41ff490c8680ee026a775c5d70742df12ad2bb79ad2e98be8e6287bff8bbcf`
- 舊 `src/components/trade/TradePanel.jsx:1497` `Number(fundamentalDraft.grossMargin)`；新 `src/components/trade/TradePanel.jsx:1552` `parseFormattedNumber(fundamentalDraft.grossMargin)`。種類：換讀法。
- 空字串新舊都存 null。只打空白、null、false：舊存 0，新存 null。0 都存 0。「1,080」：舊 NaN（存檔時變成沒填），新 1080。看不懂的字：新舊最後都是沒填。
- 「沒有搬到別處」成立。逐位置對舊版：本檔 1550、1552 行 兩次讀取（先判空字串、再轉數字）舊版 1497 行就是這兩次。
- 量不到的理由成立，它也沒有宣稱新舊相同。null 不會變 0 是這段程式自己保證的：值先過共用讀法才交出去，跟傳進來什麼無關。
- 測試「fundamentals form grossMargin: reads 1,080, keeps 0, and leaves a blank or a word empty」會抓到。我試了兩種改壞：改回 `Number()` 紅在 1,080；改成只去逗號再 `Number()` 紅在空白變 0。
- 判定：**ACCEPT**

### d179232d 財報表單 `roe`

- subjectManifestHash：`de702328663d3901aafe6017483d3d69d3d12162ec69990149212406a6691a72`
- 舊 `src/components/trade/TradePanel.jsx:1498` `Number(fundamentalDraft.roe)`；新 `src/components/trade/TradePanel.jsx:1553` `parseFormattedNumber(fundamentalDraft.roe)`。種類：換讀法。
- 空字串新舊都存 null。只打空白、null、false：舊存 0，新存 null。0 都存 0。「1,080」：舊 NaN（存檔時變成沒填），新 1080。看不懂的字：新舊最後都是沒填。
- 「沒有搬到別處」成立。逐位置對舊版：本檔 1553 行 兩次讀取（先判空字串、再轉數字）舊版 1498 行就是這兩次；`src/lib/personaEngine.js:380` 舊版同一行、逐字相同，只是把數字印進一句話。
- 量不到的理由成立，它也沒有宣稱新舊相同。null 不會變 0 是這段程式自己保證的：值先過共用讀法才交出去，跟傳進來什麼無關。
- 測試「fundamentals form roe: reads 1,080, keeps 0, and leaves a blank or a word empty」會抓到。我試了兩種改壞：改回 `Number()` 紅在 1,080；改成只去逗號再 `Number()` 紅在空白變 0。
- 判定：**ACCEPT**

### cd6e5b0c 解析結果股數 `t.qty`

- subjectManifestHash：`260ace60aca95d4791e2ad7f031151381fc81d5d210f88bf98ea1b07ac03cfd9`
- 舊 `src/components/trade/TradePanel.jsx:878` `Number(t.qty)`；新 `src/components/trade/TradePanel.jsx:909-910`。種類：換讀法。
- null、空白、false：舊印「0 股」，新印「— 股」。0 都印「0 股」。「1,080」：舊印「非數值 股」，新印「1,080 股」。看不懂的字：舊「非數值 股」，新「— 股」。
- 量不到的理由成立。null 不會變 0 是同一段自己擋的：`parsedQty != null` 才印數字。
- 測試「parsed trade list qty: reads 1,080 shares and never prints a missing count as 0」會抓到。改回 `Number()` 紅在 1,080；只去逗號的寫法紅在「— 股」。
- 判定：**ACCEPT**

### 7cc151a4 手動成交股數 `manual.qty`

- subjectManifestHash：`eb556f748a4d14e1a7faea9ffd5cea838c0e99b3cf8d09ff5df2e4c6c081ecf5`
- 舊 `src/components/trade/TradeWizardStep1Upload.jsx:91` `Number(manual.qty) > 0`；新由同檔 88 行呼叫 `parseManualTradeNumericInputs`，在 `src/lib/tradeParseUtils.js:82` 轉換。種類：搬走並換讀法。
- null、空白、false、0：新舊都不能按「新增」。「1,080」：舊的不能送，新的送出數字 1080。看不懂的字：新舊都不能送，新的多一句錯誤說明。小數股數以前送得出去，現在擋下。
- 例外理由成立。新函式自己擋兩次：空字串先給 null；結果要大於 0 才算有效。就算傳進來的是 null 也送不出 0。
- 測試「manual trade qty: reads 1,080 and never sends a blank as 0」會抓到。改回 `Number(qtyRaw)` 紅在 1,080。空白那一半有兩道擋，拆掉一道仍是綠的，兩道都拆才紅，符合程式實際行為。
- 判定：**ACCEPT**

### 21f99653 手動成交價格 `manual.price`

- subjectManifestHash：`05c81395a28aef1a7faee7b9fc38eaeb4d2c9b78fa4cebfba53382e418acf3b9`
- 舊 `src/components/trade/TradeWizardStep1Upload.jsx:91` `Number(manual.price) > 0`；新由同檔 88 行呼叫 `parseManualTradeNumericInputs`，在 `src/lib/tradeParseUtils.js:83` 轉換。種類：搬走並換讀法。
- null、空白、false、0：新舊都不能按「新增」。「1,080」：舊的不能送，新的送出數字 1080。看不懂的字：新舊都不能送，新的多一句錯誤說明。
- 例外理由成立。新函式自己擋兩次：空字串先給 null；結果要大於 0 才算有效。就算傳進來的是 null 也送不出 0。
- 測試「manual trade price: reads 1,080 and never sends a blank as 0」會抓到。改回 `Number(priceRaw)` 紅在 1,080。空白那一半有兩道擋，拆掉一道仍是綠的，兩道都拆才紅，符合程式實際行為。
- 判定：**ACCEPT**

### b12ac40b 重複持股的股數 `portfolio.qty`

- subjectManifestHash：`3f436f9c68fe6dcb6625716bdfef3e56a6e500370bb9a46d22270898a9d33283`
- 舊 `src/components/overview/OverviewPanel.jsx:597` `Number(portfolio.qty)`；新同檔 646-647 行。種類：換讀法。
- 這一行本身：null、空白、false 舊印「0 股」，新印「股數讀不到」。0 都印「0 股」。「1,080」舊印「非數值 股」，新印「1,080 股」。看不懂的字舊印「非數值 股」，新印「股數讀不到」。
- 量不到的理由成立，null 由同一行的 `qtyNum == null` 擋下。測試「holding owned by two portfolios qty: reads 1,080 shares and says so when a count cannot be read」兩種改壞都會紅。
- **但使用者現在還是會看到「0 股」。** 上一手 `src/hooks/usePortfolioDerivedData.js:1642` 寫 `Number(item.qty) || 0`，讀不到的股數在進這個元件前就變成 0。見下面「另外發現」第 1 點。簽這一筆是因為這一行換對了；那一行是清單上另一筆，還沒退場。
- 判定：**ACCEPT**

### 214e06eb 目標價 `aggregate.medianTarget`（判斷是不是數字）

- subjectManifestHash：`c30cfcbaba69a43b393085ade627edc45c7076c496ddda1d9b5c87ef26947937`
- 舊 `src/hooks/usePortfolioDerivedData.js:63`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### 98cbd5f4 目標價 `aggregate.medianTarget`（判斷大於 0）

- subjectManifestHash：`0549bab810e931c0afba1e9eeda0faf862712b9bee7acf5e362999743211f89d`
- 舊 `src/hooks/usePortfolioDerivedData.js:63`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### c6435ca8 目標價 `aggregate.medianTarget`（取值）

- subjectManifestHash：`830b77961586acc588d143fd52d8f56c7dc394a5329dd42251b8f9a9f8254321`
- 舊 `src/hooks/usePortfolioDerivedData.js:64`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### 334ea4a3 目標價 `aggregate.meanTarget`（判斷是不是數字）

- subjectManifestHash：`f12f36b3cd6332a6d907edf44b6ada8ded1f30f81834619cba3ef80ffbd66582`
- 舊 `src/hooks/usePortfolioDerivedData.js:65`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### 805feb1c 目標價 `aggregate.meanTarget`（判斷大於 0）

- subjectManifestHash：`874765de070703fa743533362120402babe8cc61195c783c4afbb5a20cf4d733`
- 舊 `src/hooks/usePortfolioDerivedData.js:65`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### 4fbf22fa 目標價 `aggregate.meanTarget`（取值）

- subjectManifestHash：`cf4020e89bc7d12907270226ac40d06101d5b1a5063094d9f37a7ae74179a7be`
- 舊 `src/hooks/usePortfolioDerivedData.js:66`，在 `buildAggregateConsensusTargets` 裡；整個函式已刪除。種類：整段刪掉。沒有例外。
- null、空白、false、0、「1,080」、看不懂的字：舊的都當沒有這個目標價。新路徑 `src/hooks/usePortfolioDerivedData.js:129-132` 用 `toNullableNumber` 再判大於 0，結果一樣是沒有。
- 使用者沒少看到統計目標價，見「刪掉的目標價 6 筆」。
- 判定：**ACCEPT**

### b8829c31 首頁檔數 `context.holdingCount`

- subjectManifestHash：`7fff23ed34baf881aba4298d304b227aed3e4d65d3786e8e995d20156d4d6b78`
- 舊 `src/lib/accuracyGateUi.js:165`，在 `buildDashboardBody` 裡；那兩行已刪除。種類：整段刪掉。沒有例外。
- 舊的 null、空白、false、0、「1,080」、看不懂的字都變 0，句子就不寫檔數。新的句子完全不用這個值。
- 少掉的是「目前有 N 檔持倉的首頁依據還沒站穩」。新句子直接說財報／營收沒抓到和原因。檔數在頁首和組合摘要仍看得到（`src/components/Header.jsx:1408`、`src/components/overview/OverviewPanel.jsx:485`），所以沒少看到該看的。
- 判定：**ACCEPT**

### 814288d0 觀察清單現價 `comparisonItem.currentPrice`

- subjectManifestHash：`7a86eb7dfec6a55b079e3bf6adf01014a1d5e46e8957980c114e0b175570ccee`
- 舊 `src/hooks/useWatchlistActions.js:34`；新同檔 41 行，在 `buildNextWatchlistItem` 裡。種類：搬走並換讀法。
- 這個值只用來決定「價格有沒有變」，影響存檔的資料日。null、空白、false、0、看不懂的字：新舊存進去的日期都一樣。「1,080」對上新價 1080：舊的算有變、日期改成今天，新的算沒變、保留原日期。
- **草稿理由要換掉**：它靠上一手先跑 `normalizeWatchlist()`，不符合規則第 121 行。真正的保證在這個函式自己裡面：新現價是 0 時資料日一律是 null；新現價大於 0 時，空值不管讀成 0 或 null 都不等於它，所以都算有變。跟傳進來什麼無關。我用 17 種輸入配 5 種新價實算，空值沒有任何差別。
- 改回 `Number()` 沒有測試會紅，證據檔也照實寫空的。這是因為結果本來就相同，不是漏測。
- 判定：**ACCEPT**

### 5c9d448f 報價 `quote.price`

- subjectManifestHash：`5e0ad04af84e3049d051da5247c810f190bddf2473935f7598f43e4f174bb4b6`
- 舊 `src/lib/market.js:34`；新同一行。種類：換讀法。
- null、空白、false、0、看不懂的字：新舊都丟掉這檔報價。「1,080」：舊的丟掉，新的讀成 1080。
- 例外理由成立，同函式 41 行 `price == null || price <= 0` 自己擋。實跑改壞版對空值沒有差別；測試「stored quotes price: reads 1,080」會紅。
- 判定：**ACCEPT**

### 6f4be37d 昨收 `quote.yesterday`

- subjectManifestHash：`58a65e73415fb7fa4a5fa7f5cd16fcdb777006add2a96667f785c46193f21e77`
- 舊 `src/lib/market.js:35`；新同一行。種類：換讀法。
- null、空白、false、0、看不懂的字：新舊都是 null。「1,080」：舊 null，新 1080。
- 例外理由成立，同函式 64 行要大於 0 才留。實跑改壞版對空值沒有差別；測試「stored quotes yesterday: reads 1,080 and leaves a blank empty」會紅。
- 判定：**ACCEPT**

### f0a788e9 漲跌 `quote.change`（存報價時）

- subjectManifestHash：`c2d1acc65346512f1230d8387c33b5d878c73d4b68092c1e304c45c64bd9e998`
- 舊 `src/lib/market.js:39`；新同一行。種類：換讀法。沒有例外。
- null：新舊都是 null。空白、false：舊 0（看起來像平盤），新 null。0 都是 0。「1,080」：舊 null，新 1080。看不懂的字：新舊都 null。
- 測試「stored quotes change: a blank is missing, a real 0 stays 0」改回 `Number()` 會紅。
- 判定：**ACCEPT**

### 8f49d078 漲跌幅 `quote.changePct`

- subjectManifestHash：`cdc3ab75a1c929e80be8cdad30a29654cf8d626f457bb1818a2b4d195905e35f`
- 舊 `src/lib/market.js:40`；新同一行。種類：換讀法。沒有例外。
- null：新舊都是 null。空白、false：舊 0%，新 null。0 都是 0。「1,080」：舊 null，新 1080。看不懂的字：新舊都 null。
- 測試「stored quotes changePct: a blank is missing, a real 0 stays 0」改回 `Number()` 會紅。
- 判定：**ACCEPT**

### d73cf3ff 漲跌方向 `quote.change`（`getPriceStatus`）

- subjectManifestHash：`e70c6f2ddfdd18a69fc9cc316f018dc8c6167d141358f1d66985a42d2b14a6e1`
- 舊 `src/lib/market.js:530`；新 `src/lib/market.js:527`。種類：換讀法。
- null、空白、false、0、看不懂的字：新舊都回「flat」。「1,080」：舊「flat」，新「up」。
- 例外理由成立，同一行 `?? 0` 自己補 0，後面只比大小。測試「stored quotes up or down: reads a change of 1,080」會紅。目前 `src` 裡沒有別的地方呼叫這個函式。
- 判定：**ACCEPT**

### 88d7bba8 送研究的價格 `stock.price`

- subjectManifestHash：`622237ca7382adfde233a81a96c771be23e3d7484f4a1972b747fcf477abf4fa`
- 舊 `src/lib/researchRequestRuntime.js:10`；新同一行。種類：換讀法。
- null、空白、false、0、看不懂的字：新舊都是 0，接著判成缺價，市值和損益送 null。「1,080」：舊的當缺價，新的送 1080。
- 例外理由成立，同一行 `?? 0` 自己補。測試「stock sent to research price: reads 1,080」會紅。
- 判定：**ACCEPT**

### a621f6c1 送研究的股數 `stock.qty`

- subjectManifestHash：`6b1bfbd2c6b2d08091b2868785e8b663555d38ea535bad2defc3d67977769472`
- 舊 `src/lib/researchRequestRuntime.js:12`；新 `src/lib/researchRequestRuntime.js:11-12`。種類：換讀法。
- null、空白、看不懂的字：舊送 0 股，市值和損益照送；新送 null，市值和損益也送 null。false、0：新舊都是 0。「1,080」：舊 0 股，新 1080。
- **草稿理由有一句要改**：「對空值新舊結果相同」不對，跟舊版比是不同的，而且新的才對。成立的是另一句：同函式 9 行 `isInvalidQtyLike` 先擋下，所以把這一處改回 `Number()` 對空值看不出差別。這由函式自己保證，我實跑確認過。
- 測試「stock sent to research qty: reads 1,080」會紅。
- 判定：**ACCEPT**

### fac5ffad 送研究的市值 `stock.value`

- subjectManifestHash：`94089cb18edca7785f6d835587f11892c609fe20ae681e4a11b85cabbe04b40f`
- 舊 `src/lib/researchRequestRuntime.js:21`；新 `src/lib/researchRequestRuntime.js:18-19`。種類：換讀法。
- null、空白、false、0、看不懂的字：新舊都改用價格乘股數。「1,080」：舊的也改用價格乘股數，新的用 1080。
- 例外理由成立，19 行的 `||` 把 null 和 0 當同一件事。測試「stock sent to research value: reads 1,080」會紅。
- 判定：**ACCEPT**

### 924a6da9 送研究的損益 `stock.pnl`

- subjectManifestHash：`fb3e05c1b172c7c207014c4bfc10f6ed5cf286f23f4420bade0b2e8203f8ce51`
- 舊 `src/lib/researchRequestRuntime.js:31`；新 `src/lib/researchRequestRuntime.js:28`。種類：換讀法。
- 有價有成本時，null、空白、false、0、看不懂的字：新舊都送 0。「1,080」：舊 0，新 1080。
- 例外理由成立，同一行 `?? 0` 自己補。測試「stock sent to research pnl: reads 1,080」會紅。讀不到的損益仍當 0 送出，舊版就這樣，不是這次造成。
- 判定：**ACCEPT**

### 24f162a7 送研究的報酬率 `stock.pct`

- subjectManifestHash：`e8700e53e3d29ca36f77b3587ea30f9d371892708c2e6fa8414bcd5c87ff0bac`
- 舊 `src/lib/researchRequestRuntime.js:36`；新 `src/lib/researchRequestRuntime.js:32-34`。種類：換讀法。
- null：新舊都送 null。空白、false、0、看不懂的字：新舊都送 0。「1,080」：舊 0，新 1080。
- 例外理由成立，null 由同一段 `stock.pct == null` 擋，其餘由 `?? 0` 補。測試「stock sent to research pct: reads 1,080」會紅。
- 判定：**ACCEPT**
