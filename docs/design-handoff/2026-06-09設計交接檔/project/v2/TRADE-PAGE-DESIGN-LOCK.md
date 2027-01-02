# TRADE · 交易與手動券商報告 顯示契約 · LOCK

**Authority**：本人 2026-10-10(Sat) 裁決：「加可留空的發布日欄」；「有日期＋附報告來源才進券商共識與距離%；留空照存、可見、不算入。」共用資格見 HOLDINGS LOCK 契約 9。契約 1 的卡片標題、欄位文案、輸入錯誤與結果原因分列，以及契約 4 的掛載位置，不是本人裁決：依 `CLAUDE.md` 鐵律 14 由 Codex＋Claude 雙方明文簽字後採納，LOCK PR 引用雙方原文。
**Last reconciled**：2026-10-15(Thu) by Claude（#1170 PR3a 前置：契約 1 修訂、新增契約 4 掛載位置；LOCK 先行，表單由 PR3a 落地；同日依 Codex R1 F1 把合格、新舊與選中目標分開，並補持倉真入口正負 fixture），against main `2fbf913fbd0ee977c54fc01c49831e3c2b989251`；2026-10-10(Sat) by Codex，against main `31c1fa3ad32d6ac08460bd6f75ed1f5968002159`。
**Test**：`tests/design-fidelity/trade.test.jsx`（契約 2 已由 #1360 實作；契約 1、4 的條款原文由同檔 LOCK 錨點與整份 digest 釘住，只證本檔沒被改、不證畫面，畫面行為由 PR3a 補；契約 3 由 OCR writer PR 補）。
**生效範圍**：本 LOCK 先行；契約 1、3、4 是後續 manual／OCR writer PR 的目標，LOCK 合併不代表表單已掛載或已實作。

## 契約 1 · 券商報告表單（原 `ManualUpdateForms` 的目標價卡）

卡片標題逐字「手動登錄券商目標價」（與持倉頁個人「手動目標價」欄分開標示，見契約 3）。保留股票代碼、目標價與券商欄：股票代碼 label「股票代碼」、placeholder「如 3006」；目標價 label「目標價（元）」、placeholder「如 205」；券商 label 逐字「券商」、placeholder 逐字「如 元大投顧」（不得示範統計值或共識名稱）；按鈕「新增 / 更新目標價」沿用。新增有可存取 label 的「報告發布日（可留空）」與「報告來源連結（可留空）」欄。日期預設空白、不得填今天；用原生日期輸入，`max` 為台北今天（與讀側資格同一個台北曆日時鐘）；日期為完整年月日，驗證後以 YYYY-MM-DD 保存；表單內不另顯示日期，顯示來源日的地方（持倉參考列等）用完整西元年＋星期。本版來源只支援以 http:// 或 https:// 開頭的單一連結（文件附件要等有文件存放處，屆時另修本 LOCK），本版 writer 不寫 `sourceDocumentId`（讀側 `targetReportSource` 對它不檢查格式，自由文字寫進去會被當成可定位來源）。來源欄說明逐字「請填券商原始報告的連結；新聞或 AI 研究文不算原始報告。本人登錄由你聲明，尚未經機器核對。」這是本人聲明責任與文案，不另造網址內容分類器。缺日或來源照存為未知參考，不阻止使用者記錄。

說明逐字：「填寫報告發布日與原始報告來源，並確認是這筆券商資料，才能納入券商共識與距離（過舊的報告不計入）；留空仍會保存為參考。」（這句只講必要條件，不寫成「填了即可」；實際是否計入與距離屬於誰，照下方「合格、新舊、選中目標是三件事」。）取代現行過渡說明「目標價先保存為參考；報告日期與來源尚未核對。」（#1360 起；更早的「系統會自動計算多家均值」已移除）。完整日期與可定位報告來源由本人保存操作聲明 stock／firm／target／reportDate 同綁，記 owner-attested、標「本人登錄」，依本人裁決可入共識；機器驗證另分 source-verified。不把僅日期或僅 URL、自動 writer 或 AI 字串當本人聲明；券商名／數值等基本欄非法則不寫入，保留輸入並顯示錯誤。缺完整來源綁定可存參考，不假稱已納入；本人聲明不包裝成機器已驗真。

**輸入錯誤（不寫入、保留全部輸入）**：日期欄有未完成或無效輸入（瀏覽器 `validity.badInput`）或晚於台北今天，結果列逐字「報告發布日需為今天或更早的完整日期，未提交」；來源欄非空但不是 http:// 或 https:// 開頭的單一連結，結果列逐字「報告來源需為 http:// 或 https:// 開頭的連結，未提交」；其他基本欄非法沿用契約 2 的「目標資料無效，未提交」。日期錯誤不得改存成今天，也不得當成留空照存。

**保存讀回成功後的結果列（逐字，取第一個成立的）**：

1. 結構回傳 saved，且這筆經共用讀側資格（HOLDINGS 契約 9）判定合格：「已保存，已納入券商資料」
2. 日期或來源任一留空：「已保存為參考，報告日期或來源尚未核對」
3. 日期與來源齊全，但券商名稱無法辨識（含留空時存成的「手動輸入」）：「已保存為參考，券商名稱無法辨識，未納入券商資料」
4. 日期與來源齊全、券商可辨識，但這家券商有未釐清的同日數值衝突：「已保存為參考；這家券商有同日報告數值衝突，待釐清」
5. 以上皆不成立而這筆仍未合格（結構結果沒有給出 2–4 的原因）：「已保存為參考，未納入券商資料」；不得落回第 2 句。

合格與原因由提交結果的結構欄位決定，元件不得自算資格；unchanged、保存待確認、保存未完成、衝突、組合已切換照契約 2。

**合格、新舊、選中目標是三件事**：結果列第 1–5 句只回答「這筆是否合格」，由共用讀側資格（HOLDINGS 契約 9 共用資格第 1、2 點）判定。第 1 句「已納入券商資料」只表示這筆已存成合格券商資料，不保證它計入目前共識，也不保證持倉頁出現它的距離。新舊另依每家只取最新一筆合格報告與各用途 freshness 門檻：同券商有更新的合格報告、或報告超過門檻時都不計入。距離另依同一選中目標（HOLDINGS 契約 9 第 4 點；現行 `resolveOperationalTarget` 要有有效的同股票現價截至日，個人／論述目標優先於券商共識，高離散時不形成可操作目標），所以持倉頁的距離不一定是這筆報告的距離。結果列不為新舊或選中目標另加句子，表單也不自算這兩件事。

**Selector／oracle（後續新增）**：`manual-target-report-form`、`manual-target-report-date`、`manual-target-report-source`、`manual-target-report-help`、`manual-target-report-result`；日期與來源 input 由 label 可定位。真表單依序驗：留空保存參考、僅日期保存參考、僅來源保存參考、完整合法日＋可定位來源（URL 語法有效）＋合法券商名／目標值＋本人明確保存四欄同綁形成合格 owner-attested；非法日不變成今日；未來日與未打完的日期不寫入；非連結來源不寫入；券商無法辨識與衝突隔離各回對應原因；結構結果未給原因時回第 5 句；同券商已有較新合格報告時補登一筆較舊的合格報告，結果列仍回第 1 句，但共識貢獻仍是較新那筆。資格用真 reader 判定，不 mock。

## 契約 2 · 衝突與提交結果

同步 action／reducer 只回提交結果（committedCount、status、conflicts）；保存完成由 promise／事件與對應 transactionId 另回報。整體結果須區分 `committedCount`（記憶體 state 已提交）、`persistedCount`（已有本機持久化 readback）與 `persistenceStatus`；只有持久化讀回成功才稱「已保存」，尚待完成僅稱「已提交，保存待確認」，失敗則「保存未完成」並保留重試資訊，不冒稱雲端已同步。清空表單只在對應資料已有本機持久化 readback 成功時執行；`unchanged` 僅證明資料未新增，不豁免保存核對，保存待確認或失敗時保留輸入與重試資訊；conflict／invalid 不清空輸入、不出儲存成功；衝突隔離紀錄跨重新載入保留，直到來源證明解決；衝突說「同日報告數值衝突，待釐清」。unchanged 明示「資料相同，未新增」。target batch 原子驗證，目標失敗不報全部成功；新聞、成交與基本面獨立成功只回報已完成部分，不遮掉目標衝突。

## 契約 3 · OCR 券商資料不變個人目標

OCR 目標只走 broker observation／共用 writer，不呼叫 `updateTargetPrice` 設個人 scalar。OCR 未讀到可核對發布日則存 null／unknown，來源圖／頁或原句可定位，不能拿成交日與掃描日代替。`TradeWizardStep3Preview`／`TradeWizardStep4Apply` 如顯示目標預覽與結果，逐筆加日期狀態、來源與未同步原因；未知數字仍可見，不先算距離。可靠個人目標的另一路手動設定保留，與 broker form 分開標示。

**Selector／oracle（後續新增）**：`trade-target-preview-row`、`trade-target-apply-result`；未知 OCR 前後 personal scalar 值及 origin 不變，broker reference 可見；衝突只說 target 未同步，成交 audit 成功不能被說成目標成功。375px 與桌面表單無水平溢位，日期／來源欄仍可輸入，未知與衝突文案不被截斷。

## 契約 4 · 券商報告表單的掛載位置與入口

**為什麼要寫**：`ManualUpdateForms` 自 2026-04-26（commit 19a208a79，Trade 改四步 wizard）起沒有任何掛載點，契約 1 描述的表單使用者摸不到。只直接 render 元件的測試不算掛載驗收。

**掛載位置**：導覽「上傳成交」（`panelKey: 'trade'`）實際 render 的 `TradePanel`。券商報告卡 `[data-testid="manual-target-report-form"]` 放在 hero 之後、裝著 `TradeHoldingScope` 與 `TradeWizard` 的那個 `trade-canonical-shell` 內，緊接在 `TradeWizard` 之後；與 `TradeWizard` 同一個可寫條件（`readOnly` 時兩者都不出現；現行 App 不傳 `readOnly`，所以「我」與示範乙都可寫）；不隨 wizard 步驟（`data-trade-step` 的 upload／parse／preview／done）隱藏或移位。

**只掛這一張卡**：「手動更新財報 / 營收」卡不掛載（它的「資料日期」留空會補登錄日，屬另案）；本 LOCK 不授權任何 PR 把它接上畫面。

**組合**：「我」與示範乙都看得到，寫入當下作用中的組合；提交時組合已切換照契約 2 回「組合已切換，目標未提交」。

**版面**：375px 單欄、每欄全寬可輸入、頁面無水平捲動；桌面可並排；標題、說明、來源說明與結果列逐字完整可見、不截斷。每個 input 與按鈕通過全站 tap target 稽核（`tests/e2e/globalTapTargets.spec.mjs` 的 `route.trade` 情境）。

**Selector／oracle**：從首頁經導覽「上傳成交」進入（不是直接開元件；「我」與示範乙、375px 與 1280px 各一次），斷言 `manual-target-report-form` 可見、DOM 順序在 `[data-testid="trade-wizard"]` 之後、兩個新欄可由 label 輸入、`document.documentElement.scrollWidth` 不大於視窗寬、頁面沒有「手動更新財報 / 營收」；jsdom 驗 `readOnly` 時表單不存在、非 `readOnly` 時恰好一張卡；wizard 進到 parse／preview／done 時表單仍在。送出後要在持倉頁真入口看到結果：合格報告列的 `holding-target-date-status` 含「本人登錄」與完整西元年＋星期。距離沿用 HOLDINGS 契約 9 的同一選中目標、現價截至日與各用途 freshness 規則，不因報告合格就保證顯示。正例 fixture 使用用途門檻內的最新合格報告、有效同股票現價截至日，且同股票沒有其他券商報告、統計值或個人／論述目標（只有一筆所以也不會高離散），才斷言 `holding-target-distance` 出現、屬券商目標而不是個人目標，數值等於（該報告目標價 − 現價）÷ 現價；另以來源資格合格但超過用途 freshness 門檻、其餘條件相同的 fixture 驗證：該報告列仍可見、`holding-target-date-status` 仍含「本人登錄」，`holding-target-distance` 不出現。日期留空的參考報告標「報告日期不明，已留作參考」，該報告不提供距離；若同股票另有可操作目標，不據此要求整個持倉的距離消失。有日期但不合格的參考列怎麼標，照 HOLDINGS 契約 9「顯示」段，本 LOCK 不另定；selector 照 HOLDINGS 契約 9。

## 契約 5 · 只看合計組合隱藏現有持股（2026-12-24）

- `!isViewModeEnabled('showHoldingsRows', viewMode)`（`insider-compressed`）時，上傳成交頁仍開放記成交，但不得列出既有持股或上次上傳的個股代號與名稱：`TradeHoldingScope` 只顯示檔數與 `trade-holding-scope-aggregate-only`（「這個組合只看合計，不列現有持股明細。」），`TradeLastUploadCard` 不渲染 `trade-last-upload-codes`，`TradeWizard` 第二步提醒不透露持有股數、別檔代號／股名或最近價格（賣超寫「賣出股數比持有的多，套用時會被擋下」、代號不符寫「代號和股名對不起來，請核對」、價格差太多寫「和最近的價格差很多，請核對」，當沖順序提示留著但不寫股數），`TradeWizardStep3Preview` 股名只印本人輸入（沒打只印代號）、隱藏 `前：`／`後：`、變動股數與「新標的」標籤，確認鈕 `title` 同步遮罩，「實現損益」顯示「這個組合不列單筆損益」；擋下與核對判斷不變。這批會被擋下時，新總部位印「—」，小字寫「這批會被擋下，先不算」。

## 契約 6 · 買進未填手續費、交易稅揭露（PD-93 · 2027-01-01；PD-107 · 2027-01-02 補交易稅）

- **買進未填手續費揭露（A3）**：`isBuyTradeMissingFee`（`src/lib/tradeApply.js`）判斷「買進且 `fee` 無法由 `parseFormattedNumber` 讀出（缺欄、`null`、空字串、「—」）或小於 0」；填 `0` 或「1,353」皆視為有填（且 `previewTradeApply` 的 `fee`／`tax` 解析改用 `parseFormattedNumber`，與 `holdings.js` 一致）。第三步預覽（`TradeWizardStep3Preview`）於「部位變動預覽」上方、`lateBackfillNote` 之後以既有 `.trade-action-warning` 樣式顯示 `有 N 筆買進沒填手續費，均價沒算進去`（`aggregateOnly` 組合與被擋下批次亦顯示，只印筆數不印代號）。不改均價公式，不在持股資料或日誌多存任何欄位。
- **買進未填手續費／交易稅摘要副註（PD-107）**：`isBuyTradeMissingTax`（`src/lib/tradeApply.js`）比照 `isBuyTradeMissingFee` 判斷買進 `tax` 缺值（填 `0` 也算有填）；第三步預覽在摘要格副註區（與賣出「沒扣賣出的手續費和交易稅」同位置、同口氣，selector `[data-testid="trade-preview-buy-fee-tax-note"]`）依實際缺漏欄位顯示「手續費、交易稅沒填，均價沒算進去」、「手續費沒填，均價沒算進去」或「交易稅沒填，均價沒算進去」，手續費與交易稅皆有填（含填 0）或無買進時不印。不改均價公式。
