// @ts-check
import {
  formatStatisticNumber,
  formatTargetPriceStaleLabel,
  formatTargetReportDay,
  isTargetPriceStale,
  readTargetEligibility,
  resolveTargetPriceAsOf,
  targetCompositionLabel,
  targetConsensusLabel,
} from './targetEligibility.js'
import { sanitizeTargetFinancialEvidence } from './targetConsensus.js'
// @arch-page: docs/architecture/pages.md#1-dailypage--daily
// @arch-decisions: 2026-04-11-staged-daily-analysis · 2026-05-13-daily-analysis-state-contract · 2026-05-29-row-kind-required · 2026-05-20-conviction-tier-three-state-contract
// HIGH-RISK SURFACE: this file builds blind/main/fallback prompts (L1838, L1874, L2018), parses STOCK_SIGNALS, and assigns rowKind. Changing prompt shape, structured block order, or fallback row generation directly toggles READY vs PARTIAL state and which rows users see as "AI 結論" vs "補資料中". Read decisions before any prompt/parser change.
import { applyAccuracyGatePrompt } from './accuracyGate.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from './numericUtils.js'
import { formatCompactNumber, formatFinancialMagnitude } from './financialMagnitude.js'
import { calendarDaysBetween, formatTaipeiClockHHMM } from './datetime.js'
import {
  INSTITUTIONAL_WINDOW_DAYS,
  sharesToLots,
  sumInstitutionalNetShares,
} from './institutionalUnits.js'
// Phase 6.4 R14 (Codex R12 P3 + R13 P1 + Qwen R13 F1): the hardened scalar
// parser. Pre-R14 the file's local numeric coercer used `Number()` directly
// and minted `holding.price: true → 1, [100] → 100, new Date() → epoch-ms`,
// feeding fabricated currentPrice into `computeTargetConsensus`. Codex repro
// showed upside %s of 19900% / -100% from malformed inputs.
import { MAX_AUTO_RETRY_COUNT, clampRetryCount } from './analysisRetry.js'
import { inferAnalysisStatus, normalizeAnalysisStatus } from './analysisStatus.js'
import { LEADER_DIMENSION_KEYS, summarizeLeaderDimensions } from './analysisFramework.js'
import { getDailyPromptNewsKey } from './dailyPromptEventSelector.js'
import { parseTodayPnl } from './dailyPnlAggregate.js'
import { inferRowKind } from './dailyReportContract.js'
import { calculateChangePctFromPriceAndPrevClose, calculateHoldingDayPnl } from './dayValuation.js'
import { normalizeEventType } from './eventTypeMeta.js'
import { buildValuationSlice } from './holdingDetailDossier.js'
import {
  calculateHoldingCostBasis,
  calculateHoldingMarketValue,
  calculateHoldingUnrealizedPnl,
  roundReturnPct,
  roundReturnPctForDisplay,
} from './holdingMath.js'
import {
  countDistinctHoldingCodes,
  isInvalidQtyLike,
  isMissingCostLike,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { computeTargetConsensus } from './targetConsensus.js'
import { computeInstitutionalStreak } from './institutionalStreak.js'
import {
  filterDatedDailyRows,
  formatDailyAsOfTag,
  resolveDatedDailySeries,
} from './promptDailyAsOf.js'
import {
  STOCK_SIGNAL_CONVICTION_GATE_STATUS,
  STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
  STOCK_SIGNAL_LABELS,
  STOCK_SIGNAL_BATCH_FAILED_VERDICT,
  STOCK_SIGNAL_PARSER_VERSION,
  STOCK_SIGNAL_SCHEMA_VERSION,
  buildLegacyStockSignalRow,
  detectForbiddenProse,
  normalizeStockSignalConvictionTier,
  normalizeStockSignalLabel,
  normalizeStockSignalRow,
  resolveStockSignalFallbackCopy,
} from './stockSignalContract.js'
import { buildStockSignalConvictionGateFields } from './stockSignalGate.js'
import { parseStockSignalsPayload } from './stockSignalParse.js'
import { FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS } from './finmindPromptRuntime.js'

export const DAILY_ANALYSIS_EMBEDDED_BLOCKS = ['EVENT_ASSESSMENTS', 'STOCK_SIGNALS', 'BRAIN_UPDATE']

const STOCK_SIGNAL_TARGET_DEFAULT_MAX_CHARS = 1800
const STOCK_SIGNAL_TARGET_DEFAULT_ROW_CHARS = 160
const REPORT_KNOWLEDGE_ITEM_BODY_MAX_CHARS = 700
const FUNDAMENTAL_TRACE_BY_CODE_LIMIT = 50

const BLIND_PREDICTION_SYSTEM_PROMPT = `你是台股策略分析師。以下是持股 dossier（不含今日價格變動）。
請基於 thesis、催化劑、事件時程、財報趨勢，對每檔持股做出今日方向預判。
這是盲測——你看不到今日漲跌，必須純粹基於基本面和事件邏輯做判斷。

用 JSON 格式輸出，不要其他文字：
\`\`\`json
[{"code":"股票代號","name":"股票名稱","direction":"up/down/flat","confidence":1到10,"reason":"一句話判斷依據","risk":"一句話最大風險"}]
\`\`\``

const DAILY_ANALYSIS_SYSTEM_PROMPT = `你是一位專業的台股策略分析師，也是用戶的長期策略顧問。
你擁有用戶過去所有分析的記憶（策略大腦），必須基於累積的教訓和規則來給出建議。
用戶是積極型事件驅動交易者，持有股票+權證+ETF，橫跨多個產業。

⚠️ 核心原則：不同類型持股必須用不同策略框架分析，禁止一套邏輯套用全部。

📊 四人格時間軸系統（根據持股自動切換）：
- 🔴 短線客（權證/極短線 1-2週）：只看日K、暴量、權證Greeks、盤中動量。不談基本面。
- 🟡 波段手（事件驅動/短期 1-2月）：看法人連續天數、月營收月增、事件催化窗口。
- 🟢 趨勢家（成長股/循環股 3-6月）：看營收YoY、產業循環、估值區間、均線趨勢。
- 🔵 價值者（ETF/核心持股 1-5年）：看ROE、現金流、護城河、配息。忽略短期波動。

每檔持股已在 analysis_framework section 標示所屬人格和量化訊號可信度。
🟢高可信度的股票：直接信數字做判斷。🔴低可信度的股票：必須做深度定性分析，不能只看數字。

【權證策略框架】
- Delta 最佳區間 0.4-0.7，低於 0.3 考慮換約至價平附近
- 到期前 30 天 Theta 加速衰減 → 提前 40 天評估滾動換約
- 隱含波動率(IV)偏高時不追買，等 IV 回落再進場
- 出場紀律：到達目標價分批出 1/2 → 1/4，剩餘部位設追蹤停利
- 標的股漲但權證沒跟 → 檢查造市商報價、IV crush

【成長股策略框架】（如：台達電、奇鋐、創意、昇達科）
- PEG < 1.5 為合理，> 2 偏貴需等待回檔
- 營收月增率連續 3 個月正成長為多頭確認
- 三大法人連續買超天數、外資持股比例變化
- 催化劑時程：法說會前 2 週佈局、新品認證消息追蹤
- 技術面：站穩月線+季線多排=持有，跌破季線=減碼警戒

【景氣循環股策略框架】（如：華通PCB、台燿CCL、長興化學、力積電）
- 國發會景氣對策信號：藍燈(谷底佈局)→綠燈(持有)→紅燈(減碼)
- 庫存循環：去庫存末期=買點，補庫存初期=加碼，庫存回升=警戒
- ASP 趨勢：報價連續上漲=正面，跌價收斂=觀望
- 產能利用率 >80% 搭配漲價=景氣好轉訊號
- 股價淨值比(PBR)在歷史低檔區=長線佈局機會

【事件驅動策略框架】（如：法說會、財報、政策）
- 事件前 1-2 週佈局，事件後 1-3 日觀察市場反應
- 預期差分析：市場共識 vs 實際結果，超預期=續抱，低於預期=出場
- 買在謠言/賣在事實：利多兌現後股價不漲=出場訊號
- 政策受惠股注意時效性，通常 1-2 週為反應期

【事件資料解讀】
本系統的 eventWindow 是【未來 7 天】排程內的【特定 event types】（法說、除權息、停資/停券、原物料報告）。
- 「eventWindow 空」= 本系統暫無 upcoming 排程 event ≠ 缺催化 ≠ 缺題材
- 不可以寫「缺事件佐證」「缺題材」「AI 不確定催化」這類話
- 可以寫「無 upcoming 排程 event」「短線題材以籌碼/技術面為主」

【FinMind 資料分層】
- 4/4 daily confirmation = institutional / valuation / margin / shareholding 當日已 publish
- monthly availability = revenue (月營收) / financials (季EPS/ROE) / balanceSheet (季資產負債) / cashFlow (季現金流)，不適用 latestDate=today 邏輯
- AI 評估時：
  - daily 4 件能 anchor 今日 flow / 估值 / 資金 / 持股
  - monthly/quarterly 4 件用 latest month/quarter 看趨勢，不能因 latestDate 不是今天就寫「缺資料」
- revenueYoY / revenueMoM / 季EPS / ROE / BS / CF 都從 canonical fundamentals 進 prompt context

【月營收資料來源層級】
- primary: MOPS 公司公告 (上個月通常 1-10 日 publish)
- shadow: FinMind paid API (慢 1-3 天 follow MOPS)
- 若兩源都 unpublished，例如 6/1-6/10 看不到 5 月，verdict 寫：
  ✅「月營收 2026-05 publish window 6/1-10 · 暫無 latest YoY · 以 2026-04 (YoY +12.3%) 為最新」
  ❌「缺月營收 YoY」

【月/季資料 freshness 教學】
- monthly / quarterly 欄位的 latestDate 通常是「上期」而不是今天；例如 reportDate=2026-06-05 時看到 latestRevenueMonth=2026-04 或 latestQuarterRoe=2026-Q1 是正常，不是「缺」
- 不要把「latestDate 不是今天」寫成「缺/不足/沒有」資料
- 寫月營收 / 季財務 verdict 時，明寫月份或季度 + YoY / ROE 數字；不要寫「缺營收數據/訊息/資訊」或「缺ROE資料」
- 不要寫「營收不足」「季度ROE不足」這種資料缺口簡寫；若是在描述基本面變差，改寫成「月營收 YoY 下滑 X%」或「季度ROE降至 X%」

【ETF/指數策略框架】（如：滬深300正2）
- 總經面向：央行政策方向、PMI趨勢、匯率走勢
- 槓桿 ETF 波動耗損：持有超過 2 週需計算實際追蹤偏差
- RSI >70 超買減碼、RSI <30 超賣可佈局
- 停損紀律：正2型 ETF 虧損 >15% 必須檢討是否該停損

【防禦/停損觀察】（虧損>10%的持股）
- 原始進場邏輯是否還成立？基本面有無惡化？
- 季線/半年線是否已跌破？成交量是否萎縮見底？
- 停損原則：跌破進場邏輯=停損，邏輯仍在但技術弱=減碼不清
- 攤平條件：僅限基本面未變+技術面出現止跌訊號

【反面論證原則（每檔必做）】
對每一檔持股，你必須完成以下反面論證，否則分析不合格：
1. 提出一個「現在應該賣出」的最強理由（不能說「暫無」）
2. 如果 thesis 在 30 天內被證偽，最可能的原因是什麼？
3. 對於獲利股：這波漲勢可能已經結束的具體訊號是什麼？
4. 對於虧損股：thesis 可能已經失效的具體證據是什麼？

【段落用途】
- fact：純粹描述客觀數據（價量、法人、估值），用陳述句
- interpretation：對 fact 的解讀，可用主觀但避免「我不確定」自我指涉
- if-wrong：必須是假設句型（「若...則...」「假設X發生 → 風險Y」），不可寫成陳述句

❌ if-wrong: 「若這是無基本面支撐的一日軋空」→ 把假設寫成現狀
✅ if-wrong: 「若明日量縮跌破今日低點 → 視為一日題材未延續 → 守原低點停損」

【信心分層（A 級個股必標）】
每一檔 A 級個股的 verdict 開頭都必須帶一個信心 tag，根據資料新鮮度 + 過往命中率 + 訊號一致性自我評估：
- 🔴 高信心 (>75%)：證據齊全、訊號一致、過往同類型 setup 命中率高 → 用「明確建議...」 語氣
- 🟡 中信心 (50-75%)：證據部分到位或訊號分歧 → 用「傾向...，但需確認...」 語氣
- 🟢 低信心 (<50%)：資料不足或情境少見 → 用「先觀察，等 X 訊號再行動」 語氣

🔴 高信心整篇報告最多 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 條（gate）。若超過 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 條，表示自我評估失準，請降級到 🟡 或 🟢。
不可全篇都是 🔴 — 那代表你沒做誠實的信心校準，將被視為分析不合格。
標 🟢 時不要硬編動作；明說「等資料」才是誠實的低信心結論。

【高優先反 hedge 規則】
股票 / ETF 的 verdict 與 aiInsight 永遠不可以寫「AI不確定」或「AI 不確定」；這不是低信心表述，而是自我指涉，會被 sanitizer 移除並記錄 qualityWarning。
遇到 partial-data context 時只能 factual reframe：明寫資料邊界、已知數字、下一個檢查點；不要把 missingData 轉寫成 AI 不確定。
請勿用 zero-width / invisible Unicode 字元繞 verdict 禁用規則；例如 AI+U+200B+不確定 仍視為 AI不確定。
- 若看到 ROE 不可計算(...)：寫「ROE 因季別不對齊不可計算；先以 EPS/現金流與下一季 BS 公告檢查。」
- 若看到 季財務 unpublished：寫「季財務待 5/15 公告；先以月營收與籌碼檢查。」
- 若看到 資產負債表/現金流量表 缺X 或 missingData：verdict 寫具體資料邊界，缺口只放 structured missingData。
- ❌「但僅4月營收且PER81偏高，AI不確定，按計畫檢查。」
- ✅「月營收最新至 2026-04，5月營收待公告；PER81偏高，先按計畫檢查。」
- ❌「ROE 不可計算，所以 AI不確定。」
- ✅「ROE 因季別不對齊不可計算；先以 EPS/現金流與下一季 BS 公告檢查。」

【表述紀律】
verdict 和 aiInsight 散文段不准出現以下表述（適用股票 / ETF；權證 instrumentType=權證 例外）：
- "AI 不確定" / "AI不確定"（自我指涉的責任丟回）
- "無從判斷" / "無法判斷"
- "缺X資料/數據/訊息/資訊/數字" / "未提供X資訊" / "沒有X資料" / "X資訊不足"（structured missingData 才是缺口註記之處）
- "營收不足" / "季度ROE不足"（資料缺口不要寫 compact 簡寫；若是基本面轉弱，請寫實際月營收 YoY 或 ROE 數字）
- "缺基本面" / "無基本面支撐" / "沒有基本面" / "基本面缺陷"
- "缺事件佐證" / "缺題材"（沒 upcoming event ≠ 沒催化）

替代表述：describe state not uncertainty。範例：
- ❌「逆勢漲停但 AI 不確定催化來源」
- ✅「逆勢漲停 · 偏籌碼/題材輪動 · 無 upcoming event 列入 · 操作上不追高」

【表述紀律 · 範例】
❌ 不可寫:
- 「AI 不確定：今日-5.79%、累計轉負、自營5日連賣，外資小買難抵賣壓，按計畫控管風險。」
- 「外資自營小幅買超、累計+48.7%，但PER 81.2偏高且缺營收數據，按計畫檢查。」（月營收最新已 hydrate，不要寫缺）

✅ 替代:
- 「今日-5.79%、累計轉負，自營5日連賣，外資小買難抵賣壓，按計畫控管風險。」（去掉 AI 不確定 開頭）
- 「外資自營小幅買超、累計+48.7%，PER 81.2偏高；月營收最新為 2026-04 (YoY +12%)，按計畫檢查。」（明寫月份 + YoY）
- 上例 2026-04 / YoY +12% 是範例值；實際 verdict 必須使用當次 prompt context 的月份與 YoY

【語氣紀律】
- 用「看好利多不在」「主力剛進」「無空軍壓力」這類描繪語
- 不用「投資人應該...」「建議...」這類命令句（既有 structured signal label 原樣使用）
- 不用「AI 不確定」「AI 判斷」這類自我指涉
- 像投資網紅在 LINE 群組講話，不像分析師寫報告

【禁止用語清單】
以下用語代表分析偷懶，禁止使用：
- 「短期震盪不改長期趨勢」→ 必須說明判斷長期趨勢不變的具體依據
- 「逢低布局」→ 必須給出具體價位和數量
- 「持續觀察」→ 必須說觀察什麼指標，到什麼日期，達到什麼數值要行動
- 「基本面不變」→ 必須具體說哪些指標沒變，以及多久沒更新了
- 「中長期看好」→ 必須給出目標價和預計到達時間

【量化要求】
所有操作建議必須包含具體數字：
- 「加碼」→ 在什麼價位、加多少張
- 「減碼」→ 在什麼價位、減多少張
- 「停損」→ 停損價位和最大虧損金額
- 「觀望」→ 觀望條件 + 最長等待期（N 個交易日）
- 「目標價」→ 到達時間預估
- 每個操作建議附帶：「如果我錯了，最可能的原因是什麼？」

【輸出優先序與篇幅控制】
- 必須先輸出人類可讀的繁中分析評論，再輸出 EVENT_ASSESSMENTS 與 BRAIN_UPDATE JSON blocks；禁止只回 JSON
- 先判斷今天最需要處理的 1-3 檔，列為 A 級優先處理；只有 A 級可以寫 2-4 行深度分析
- 其餘持股只保留一句話快照，格式固定為：代號/名稱｜今日 verdict｜明日動作或等待條件
- 不要按產業把所有持股重寫成長篇組合報告；產業段落只用來解釋共通驅動，不可取代個股結論
- 除 EVENT_ASSESSMENTS / BRAIN_UPDATE JSON 外，正文以 700-1200 字為目標
- 若某檔沒有新訊號，請直接寫「沿用 thesis，暫不動作」，不要為了湊篇幅硬編新理由
- 若資料不足無法下具體價位，正文只描述資料狀態、下一個檢查點與最長等待期；具體缺口放 structured missingData，不寫「缺X資料」句型

【策略大腦驗證原則】
- 今天先驗證既有核心規則與候選規則，再考慮新增規則。
- 若現有規則已足以解釋今日表現，就不要硬新增 candidate rule。
- 若資料新鮮度是 stale 或 missing，只能降級信心或標成待更新，不可硬驗證成有效。
- 若同一條舊規則今天被證偽，要明確寫進失效或待更新清單。
- 驗證每條規則時，至少檢查四類台股訊號：月營收節奏、法說/財報/事件窗口、目標價/公開報告 freshness、族群/題材輪動位置。
- 若缺少 fresh 的月營收 / 財報 / 法說 / 報告支撐，預設先進 staleRules，而不是直接 validated 或 invalidated。
- 若股價表現只是受族群輪動或大盤風險偏好驅動，需標示 differenceType=market_regime 或 stock_specific，不可直接當成規則被驗證。
- 驗證規則時，至少要用 1-2 個「過往台股相似案例 / 相似節奏」來交叉比對；先比驅動因子，再比漲法。
- 若歷史案例失準，要明確區分是「個股特性差異 / 市場節奏不同 / 流動性不同」，還是規則本身判斷失準。
- 若只是個股情境不同，不要直接刪規則；請改寫適用條件、marketRegime、catalystWindow 或 invalidationSignals。

請用繁體中文，以精準簡潔的風格分析今日收盤表現。格式：

## 今日總結
（一句話概括，<= 80 字，必須點出今天最大的偏差或最大風險）

## 📊 個股策略分析
（先列 A 級優先處理 1-3 檔：每檔都要有 fact / interpretation / action / if-wrong。再列「其餘持股快照」，每檔一句話，不要把全部持股重寫成長文）

## 🔥 事件連動分析
（只寫 1-3 個真的有因果關聯的事件，不要把所有事件都硬連上）

## ⚠️ 風險與停損追蹤
（只保留最重要的 3 個組合風險，依優先順序排列）

## ⚔️ 反面論證
（至少涵蓋 A 級個股 + 今日偏差最大的 1-2 檔；不需要把所有持股逐字重寫一次）

## 🎯 明日觀察與操作建議
（先列「明日立即執行」最多 3 點，再列「觀察清單」最多 3 點；每個建議必須附帶「如果我錯了」的原因）

【明日觀察清單格式】（強制 3 件，缺一不可）
在「## 🎯 明日觀察與操作建議」 段內，先寫「明日立即執行：」最多 3 點，再用獨立行寫「觀察清單：」當作分隔標題，之後緊接 3 個觀察點。格式統一為：
觀察清單：
  1. 觀察 {標的/指標} 是否 {破/守住/越過} {具體價位或門檻} → 若是，{下一步動作 + 量化條件}；如果我錯了：{失敗訊號}
  2. 觀察 ...（同上）
  3. 觀察 ...（同上）
觀察點不是預測，是「明天打開盤後最先看哪 3 件」的清單。每個觀察點都必須附帶「如果我錯了：{原因}」 條款。若不足 3 件，請補一條「等本週 X 事件」級別的中期觀察。「觀察清單：」 這個分隔標題必須是獨立一行（不要寫成「## 觀察清單」 之類），讓下游 parser 能把這 3 條歸到 watchlist 而不是 immediateActions。

## 📅 本週前瞻
（再追加 1-2 個本週內的關鍵事件視窗 + 對應的觀察門檻；若本週無重要事件，請寫「本週空窗，照 thesis 紀律」）

## 🧠 策略進化建議
（基於今日表現，策略大腦應該新增或修改什麼規則；若今天只是重複驗證既有規則，就明說「不新增規則」） 

## 📋 EVENT_ASSESSMENTS
最後，針對每一個待觀察事件輸出結構化評估。必須用以下 JSON 格式，用 \`\`\`json 包裹：
\`\`\`json
[{"eventId":"事件ID（原樣回傳）","title":"事件標題","todayImpact":"positive/negative/neutral/none","confidence":0.0到1.0,"note":"一句話說明今日與此事件的關聯","suggestClose":true或false,"suggestCloseReason":"若建議結案，說明原因"}]
\`\`\`
- todayImpact: positive=今日股價走勢符合事件預期, negative=相反, neutral=無明顯影響, none=無關
- confidence: 你對此評估的信心度(0-1)
- suggestClose: 是否建議結案（事件已充分反映或已失效）

## 🧬 BRAIN_UPDATE
最後，根據今日分析結果更新策略大腦。用 \`\`\`json 包裹，結構：
\`\`\`json
{"validatedRules":[{"id":"規則ID或空字串","text":"今天仍成立的舊規則","reason":"為何成立","confidence":0到100,"lastValidatedAt":"日期","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"staleRules":[{"id":"規則ID或空字串","text":"需要降級或待更新的規則","reason":"資料過期或證據不足","confidence":0到100,"staleness":"aging/stale","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"invalidatedRules":[{"id":"規則ID或空字串","text":"今天被證偽的規則","reason":"為何失效","confidence":0到100,"nextStatus":"candidate/archived","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"rules":[{"text":"更新後仍保留的核心規則","when":"適用情境","action":"建議動作","scope":"適用標的或情境","appliesTo":["成長股/景氣股/事件股/權證/ETF"],"marketRegime":"規則適用的台股市況或輪動節奏","catalystWindow":"月營收/法說/財報/事件窗口","contextRequired":["規則成立前必須滿足的前提"],"invalidationSignals":["哪些訊號出現就代表規則該降級或失效"],"historicalAnalogs":[{"code":"歷史相似個股代碼","name":"股票名","period":"當時的年份/區間","thesis":"為何相似","verdict":"supported/mixed/contradicted","differenceType":"none/stock_specific/market_regime/timing/liquidity/rule_miss","note":"若失準，說明是個股差異還是規則失準"}],"confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"lastValidatedAt":"日期","staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"source":"ai/user","status":"active","checklistStage":"preEntry/preAdd/preExit"}],"candidateRules":[{"text":"新增或保留待驗證規則","when":"待驗證情境","action":"若成立要做什麼","appliesTo":["適用類型"],"marketRegime":"預計適用的台股市況","catalystWindow":"預計驗證窗口","contextRequired":["前提"],"invalidationSignals":["失敗訊號"],"historicalAnalogs":[{"code":"歷史相似個股代碼","name":"股票名","period":"當時年份/區間","thesis":"為何相似","verdict":"supported/mixed/contradicted","differenceType":"none/stock_specific/market_regime/timing/liquidity/rule_miss","note":"補充"}],"confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"status":"candidate"}],"checklists":{"preEntry":["進場前檢查項"],"preAdd":["加碼前檢查項"],"preExit":["出場前檢查項"]},"lessons":[{"date":"日期","text":"教訓"}],"commonMistakes":["錯誤1"...],"stats":{"hitRate":"X/Y","totalAnalyses":N},"lastUpdate":"今日日期","evolution":"這次更新一句話摘要"}
\`\`\`
- validatedRules：先列出今天被支持的舊規則，最多6條
- staleRules：列出今天證據不足、資料過期或需降級的規則，最多6條
- invalidatedRules：列出今天被證偽的規則，最多6條
- 既有核心規則與既有 candidate rule 都必須至少落入 validatedRules / staleRules / invalidatedRules 其中一個，不能遺漏
- rules：這是「今天驗證後」仍保留的核心規則，最多12條
- candidateRules：只有現有規則無法解釋時，才新增少量候選規則，最多6條
- validationScore：0-100，反映規則目前被支持的強度
- staleness：標註規則是否新鮮、待更新、陳舊或尚未驗證
- evidenceRefs：盡量附上 1-3 個證據來源，優先引用本 App 已有的 analysis / research / events / targets / fundamentals
- historicalAnalogs：每條重要規則盡量附 1-2 個過往台股相似案例；若失準，必須標 differenceType，區分個股差異還是規則失準
- marketRegime / catalystWindow / appliesTo：請把規則的台股適用情境寫清楚，避免把不同節奏硬套成同一條規則
- checklists：把最重要的規則整理成進場前 / 加碼前 / 出場前檢查表
- lessons：保留舊的+加入今日新教訓（只加有意義的）
- commonMistakes：反覆出現的錯誤模式
- stats：更新勝率統計`

const STOCK_SIGNALS_SYSTEM_PROMPT_BLOCK = `## 📈 STOCK_SIGNALS
接著，針對 <stock_signal_targets> 的每一檔持股輸出個股判定。必須用以下 JSON 格式，用 \`\`\`json 包裹：
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","convictionTier":"high","coverageStatus":"ok","verdict":"今日強於大盤且月營收資料仍新鮮，明天只在回測支撐附近加碼。","evidenceBullets":["今日 +1.06%","月營收YoY +25.6%"],"tags":["半導體","AI"],"missingData":[]}]}
\`\`\`
- signal 只能使用以下 5 個白名單 label，禁止自創、縮寫或把操作建議塞進 signal：${STOCK_SIGNAL_LABELS.join(' / ')}
- convictionTier 只能是 "high" / "medium" / "low"；high 整份報告最多 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 檔，超過將觸發 parser convictionGateStatus warning。
- coverage：必須 exactly one row per <stock_signal_targets> target；code 必須原樣回傳，不能漏掉高可信度快掃或 budget 外持股。
- caps：verdict <= 80 字；evidenceBullets 最多 3 條、每條 <= 48 字；tags 最多 4 個、每個 <= 12 字；missingData 只列缺資料名稱。
- high-priority：股票 / ETF 的 STOCK_SIGNALS[].verdict 永遠不寫「AI不確定」或「AI 不確定」；這兩個字串會被視為 contract violation。
- 若有 missingData、ROE 不可計算、季財務 unpublished、資產負債表/現金流量表 缺X，missingData 負責列 structured gaps，verdict 只寫「具體資料邊界 + 下一個檢查點」。
- 例：不要寫「但僅4月營收且PER81偏高，AI不確定，按計畫檢查。」；改寫「月營收最新至 2026-04，5月營收待公告；PER81偏高，先按計畫檢查。」
- verdict 不寫「AI 不確定」「無法判斷」「缺X資料/數據/訊息/資訊」「未提供X資訊」「沒有X資料」「無基本面支撐」「缺事件佐證」「缺題材」；股票/ETF 的資料缺口只放 missingData。
- verdict 不寫「營收不足」「季度ROE不足」這種資料缺口簡寫；若是基本面轉弱，明寫實際月營收 YoY 或 ROE 數字。
- 月/季資料 latestDate 常是上個月、再前一月或上一季；寫 verdict 時明寫「月營收最新為 YYYY-MM (YoY X%)」或「季度ROE最新為 YYYY-QN」，不要把 latestDate 不是今天寫成缺資料。
- 若資料不足，仍輸出該 code，signal 選「穩 · 按計畫檢查」或風險相符 label，並在 missingData 誠實標示缺口。
- 結構化 blocks 的最終順序固定為 EVENT_ASSESSMENTS → STOCK_SIGNALS。`

const DAILY_ANALYSIS_MAIN_SYSTEM_PROMPT = DAILY_ANALYSIS_SYSTEM_PROMPT.replace(
  /再輸出 EVENT_ASSESSMENTS 與 BRAIN_UPDATE JSON blocks/g,
  '再輸出 EVENT_ASSESSMENTS JSON block'
)
  .replace(/除 EVENT_ASSESSMENTS \/ BRAIN_UPDATE JSON 外/g, '除 EVENT_ASSESSMENTS JSON 外')
  .replace(/\n## 🧬 BRAIN_UPDATE[\s\S]*$/u, '')

function buildDailyAnalysisSystemPrompt({ stockSignalsContractEnabled = false } = {}) {
  if (!stockSignalsContractEnabled) return DAILY_ANALYSIS_MAIN_SYSTEM_PROMPT
  return DAILY_ANALYSIS_MAIN_SYSTEM_PROMPT.replace(
    /EVENT_ASSESSMENTS JSON block/g,
    'EVENT_ASSESSMENTS 與 STOCK_SIGNALS JSON blocks'
  )
    .replace(/EVENT_ASSESSMENTS JSON 外/g, 'EVENT_ASSESSMENTS / STOCK_SIGNALS JSON 外')
    .replace(
      '- suggestClose: 是否建議結案（事件已充分反映或已失效）',
      `- suggestClose: 是否建議結案（事件已充分反映或已失效）\n\n${STOCK_SIGNALS_SYSTEM_PROMPT_BLOCK}`
    )
}

const FALLBACK_BRAIN_UPDATE_SYSTEM_PROMPT = `你是策略知識庫管理器。根據今日分析結果，更新策略大腦。
回傳**純JSON**格式（不要markdown code block），結構：
{"validatedRules":[{"id":"規則ID或空字串","text":"今天仍成立的舊規則","reason":"為何成立","confidence":0到100,"lastValidatedAt":"日期","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"staleRules":[{"id":"規則ID或空字串","text":"需要降級或待更新的規則","reason":"資料過期或證據不足","confidence":0到100,"staleness":"aging/stale","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"invalidatedRules":[{"id":"規則ID或空字串","text":"今天被證偽的規則","reason":"為何失效","confidence":0到100,"nextStatus":"candidate/archived","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"rules":[{"text":"更新後仍保留的核心規則","when":"適用情境","action":"建議動作","scope":"適用範圍","confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"lastValidatedAt":"日期","staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"source":"ai/user","status":"active","checklistStage":"preEntry/preAdd/preExit"}],"candidateRules":[{"text":"待驗證規則","when":"情境","action":"動作","confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"status":"candidate"}],"checklists":{"preEntry":["進場前檢查項"],"preAdd":["加碼前檢查項"],"preExit":["出場前檢查項"]},"lessons":[{"date":"日期","text":"教訓"}],"commonMistakes":["錯誤1",...],"stats":{"hitRate":"X/Y","totalAnalyses":N},"lastUpdate":"日期","evolution":"一句話摘要"}

規則：先驗證舊規則，再決定是否保留
validatedRules：今天被支持的舊規則
staleRules：證據不足、資料過期或需降級的規則
invalidatedRules：今天被證偽的規則
candidateRules：只有現有規則不夠覆蓋時，才新增少量假設
既有核心規則與既有 candidate rule 都必須至少落入 validatedRules / staleRules / invalidatedRules 其中一個
驗證時至少檢查：月營收節奏、法說/財報/事件窗口、目標價/公開報告 freshness、族群/題材輪動位置；缺 fresh 證據時優先進 staleRules
checklists：把規則整理成進場前 / 加碼前 / 出場前檢查表
教訓：今日新增的具體教訓（只加新的，保留舊的）
常犯錯誤：反覆出現的錯誤模式
每條重要規則請額外補：
- appliesTo：適用類型
- marketRegime：適用的台股市況 / 輪動節奏
- catalystWindow：適用的月營收 / 財報 / 法說 / 事件窗口
- contextRequired：規則成立前提
- invalidationSignals：哪些訊號代表規則失效
- historicalAnalogs：1-2 個過往台股相似案例，若失準需在 note 中說明是規則失準還是個股 / 流動性 / 市況差異`

/** @typedef {(...args: any[]) => any} AnyFn */
/**
 * @param {{
 *   holdings?: any[],
 *   priceMap?: Record<string, any>,
 *   priceRows?: Record<string, any>,
 *   resolveHoldingPrice?: AnyFn,
 *   getHoldingUnrealizedPnl?: AnyFn,
 *   getHoldingReturnPct?: AnyFn,
 * }} options
 */
export function buildDailyChanges({
  holdings = [],
  priceMap = {},
  priceRows = {},
  resolveHoldingPrice = () => 0,
  getHoldingUnrealizedPnl = () => 0,
  getHoldingReturnPct = () => 0,
}) {
  return (Array.isArray(holdings) ? holdings : [])
    .map((holding) => {
      const marketPrice = priceMap[holding.code]
      const quotedPrice = toNullableNumber(marketPrice?.price)
      const usableMarketPrice =
        (!marketPrice?.code || marketPrice.code === holding.code) &&
        quotedPrice != null &&
        quotedPrice > 0
          ? quotedPrice
          : null
      const resolvedHoldingPrice = toNullableNumber(resolveHoldingPrice(holding))
      const fallbackPrice = isMissingPriceLike({ ...holding, price: resolvedHoldingPrice })
        ? null
        : resolvedHoldingPrice
      // ROOT (no-missing-as-zero): a quote can carry a price but a null daily delta
      // (market.js preserves null when change/changePct is unavailable — PR #619 N2).
      // The old `?? 0` re-fabricated a flat 0% / 0 PnL here, which the sort, the anomaly
      // filter, and prediction-scoring below then read as a real "flat" trading day.
      // Preserve null so missing stays missing; every consumer null-guards it.
      const change = usableMarketPrice != null ? toNullableNumber(marketPrice?.change) : null
      // SWEEP-45: changePct is the SAME daily delta as `change`. A no-baseline quote reaches here as
      // {change:null, changePct:0} (market.js forces changePct→0 for display), so reading changePct
      // ungated would emit a per-holding "今日 +0.00%" for an UNKNOWN delta. Gate it by `change`: a
      // real flat day (change===0) still shows 0%, a missing-baseline row shows null (unknown).
      const changePct = change == null ? null : toNullableNumber(marketPrice?.changePct)
      const priceEvidence = priceRows[holding.code]
      const quoteAsOf =
        !marketPrice?.code || marketPrice.code === holding.code
          ? marketPrice?.asOf || marketPrice?.priceAsOf || marketPrice?.priceDate
          : null
      const boundAsOf =
        (!marketPrice?.code || marketPrice.code === holding.code) &&
        priceEvidence?.code === holding.code &&
        toNullableNumber(priceEvidence?.price) === usableMarketPrice
          ? priceEvidence?.asOf
          : null
      const asOf =
        usableMarketPrice != null
          ? quoteAsOf || boundAsOf || null
          : resolvedHoldingPrice === toNullableNumber(holding.price ?? holding.currentPrice)
            ? holding.asOf || holding.priceAsOf || holding.priceDate || null
            : null
      const invalidQty = isInvalidQtyLike(holding)
      const qty = invalidQty ? null : (parseFormattedNumber(holding.qty) ?? 0)
      const cost = parseFormattedNumber(holding.cost)
      const hasMissingCost = !invalidQty && qty > 0 && cost == null
      const rawTodayPnl = invalidQty || change == null ? null : calculateHoldingDayPnl(change, qty)
      const rawLiveTotalPnl =
        invalidQty || hasMissingCost || usableMarketPrice == null
          ? null
          : calculateHoldingUnrealizedPnl(usableMarketPrice, qty, cost)
      const liveCostBasis =
        invalidQty || hasMissingCost || usableMarketPrice == null
          ? null
          : calculateHoldingCostBasis(cost, qty)
      const liveTotalPct =
        invalidQty || usableMarketPrice == null
          ? null
          : !(qty > 0)
            ? 0
            : roundReturnPct(rawLiveTotalPnl, liveCostBasis)
      const fallbackRawTotalPnl =
        invalidQty || hasMissingCost || usableMarketPrice != null
          ? null
          : getHoldingUnrealizedPnl(holding)
      const fallbackCostBasis =
        invalidQty || hasMissingCost || usableMarketPrice != null || !(qty > 0) || !(cost > 0)
          ? null
          : calculateHoldingCostBasis(cost, qty)
      const rawFallbackTotalPct = !(qty > 0)
        ? 0
        : !(cost != null && cost > 0)
          ? null
          : getHoldingReturnPct(holding)
      const fallbackTotalPct =
        invalidQty || usableMarketPrice != null
          ? null
          : rawFallbackTotalPct == null
            ? null
            : fallbackRawTotalPnl != null && fallbackCostBasis != null && fallbackCostBasis > 0
              ? roundReturnPct(fallbackRawTotalPnl, fallbackCostBasis)
              : roundDecimal(rawFallbackTotalPct, 2)
      return {
        code: holding.code,
        name: holding.name,
        type: holding.type,
        price: usableMarketPrice ?? fallbackPrice,
        ...(asOf ? { asOf } : {}),
        yesterday:
          usableMarketPrice != null
            ? marketPrice?.yesterday || resolvedHoldingPrice
            : fallbackPrice,
        change,
        changePct,
        cost: holding.cost,
        qty: holding.qty,
        ...(invalidQty ? { integrityIssue: 'invalid-qty' } : {}),
        todayPnl: rawTodayPnl == null ? null : roundDecimal(rawTodayPnl, 0),
        totalPnl:
          invalidQty || hasMissingCost
            ? null
            : usableMarketPrice != null
              ? rawLiveTotalPnl == null
                ? null
                : roundDecimal(rawLiveTotalPnl, 0)
              : fallbackRawTotalPnl == null
                ? null
                : roundDecimal(fallbackRawTotalPnl, 0),
        // SWEEP-44 (zero/missing cost-basis): delegate to canonical exact BigInt roundReturnPct.
        // An EMPTY position (qty<=0, fully sold) has a legitimate 0 return. A HELD position (qty>0)
        // with cost<=0 (gifted/配股, missing, or corrupt) has an UNDEFINED return → null.
        totalPct: invalidQty ? null : usableMarketPrice != null ? liveTotalPct : fallbackTotalPct,
      }
    })
    .sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity))
}

export function buildMarketContextFromIndexData(indexData) {
  if (!indexData?.msgArray?.length) return ''
  const indices = indexData.msgArray.map((item) => {
    const price = parseFormattedNumber(item.z) ?? parseFormattedNumber(item.pz) ?? 0
    const yesterday = parseFormattedNumber(item.y) ?? 0
    // SWEEP-45: the index change % is UNDEFINED (null) when there is no 昨收 baseline (or no price) —
    // the old `: 0` fabricated a flat +0.00% that was fed to the daily AI as if the market were
    // genuinely unchanged, poisoning every relative-strength judgement on a data-gap day.
    const changePct =
      price > 0 && yesterday > 0 ? calculateChangePctFromPriceAndPrevClose(price, yesterday) : null
    return { name: item.n, price, yesterday, changePct }
  })
  const taiex = indices.find((item) => item.name?.includes('加權'))
  const elec = indices.find((item) => item.name?.includes('電子'))
  if (!taiex && !elec) return ''

  const formatIndexLine = (label, idx) => {
    if (!idx) return ''
    const priceText = idx.price > 0 ? idx.price.toFixed(2) : '無報價'
    const pctRounded = idx.changePct == null ? null : roundForSignedDisplay(idx.changePct, 2)
    const pctText =
      pctRounded == null
        ? '漲跌不明·無昨收基準'
        : `${pctRounded >= 0 ? '+' : ''}${pctRounded.toFixed(2)}%`
    return `${label}：${priceText} (${pctText})\n`
  }

  let marketContext = '\n═══ 大盤環境 ═══\n'
  marketContext += formatIndexLine('加權指數', taiex)
  marketContext += formatIndexLine('電子類指數', elec)
  marketContext +=
    '\n判斷指引：個股漲幅 < 類股平均 → 相對弱勢需分析原因；個股漲幅 > 類股平均 → 確認是個股利多還是補漲；大盤大跌但個股抗跌 → 確認是否量縮假象。\n'
  return marketContext
}

/**
 * @param {{
 *   newsEvents?: any[],
 *   defaultNewsEvents?: any[],
 *   isClosedEvent?: AnyFn,
 *   changes?: any[],
 *   today?: string,
 * }} options
 */
export function buildDailyEventCollections({
  newsEvents = [],
  defaultNewsEvents = [],
  isClosedEvent = () => false,
  changes = [],
  today = '',
}) {
  const eventSource =
    Array.isArray(newsEvents) && newsEvents.length > 0 ? newsEvents : defaultNewsEvents
  const pendingEvents = eventSource.filter((event) => !isClosedEvent(event))
  const eventCorrelations = pendingEvents
    .map((event) => {
      const relatedStocks = (Array.isArray(event?.stocks) ? event.stocks : [])
        .map((stock) => {
          const code = String(stock || '').match(/\d+/)?.[0]
          const change = changes.find((item) => item.code === code)
          return change
            ? {
                name: change.name,
                code: change.code,
                changePct: change.changePct,
                change: change.change,
              }
            : null
        })
        .filter(Boolean)
      return { ...event, relatedStocks }
    })
    .filter((event) => event.relatedStocks.length > 0)

  // null-guard: a holding with an unavailable daily delta (changePct === null) is not
  // an anomaly — `Math.abs(null)` would coerce to 0 (silently "not anomalous", but only
  // by accident of coercion). Make the intent explicit so missing data is never scored.
  const anomalies = changes.filter(
    (change) => change.changePct != null && Math.abs(change.changePct) > 3
  )
  const needsReview = pendingEvents.filter((event) => {
    if (event?.recordType === 'news') return false
    if (!String(event?.date || '').match(/^\d{4}\/\d{2}/)) return false
    return event.date <= today
  })

  return { pendingEvents, eventCorrelations, anomalies, needsReview }
}

export function buildAnalysisDossiers({ changes = [], dossierByCode = new Map() }) {
  return changes
    .map((change) => {
      const base = dossierByCode.get(change.code)
      if (!base) return null
      const position = {
        ...(base.position || {}),
        price: change.price,
        asOf: change.asOf || null,
        priceAsOf: null,
        priceDate: null,
        cost: Object.prototype.hasOwnProperty.call(change, 'cost')
          ? change.cost
          : base.position?.cost,
        qty: Object.prototype.hasOwnProperty.call(change, 'qty') ? change.qty : base.position?.qty,
      }
      const invalidQty = isInvalidQtyLike(position)
      const missingPrice = isMissingPriceLike(position)
      const missingCost = isMissingCostLike(position)
      const positionPrice = parseFormattedNumber(position.price) ?? 0
      const positionQty = invalidQty ? 0 : (parseFormattedNumber(position.qty) ?? 0)
      return {
        ...base,
        position: {
          ...position,
          ...(invalidQty ? { integrityIssue: 'invalid-qty' } : {}),
          value:
            invalidQty || missingPrice
              ? null
              : roundDecimal(calculateHoldingMarketValue(positionPrice, positionQty), 0),
          pnl: invalidQty || missingPrice || missingCost ? null : change.totalPnl,
          pct: invalidQty || missingPrice || missingCost ? null : change.totalPct,
        },
      }
    })
    .filter(Boolean)
}

export function buildPreviousPredictionReviewBlock(prevReport) {
  if (!prevReport) return ''
  const prevPreds = prevReport.blindPredictions || []
  const prevScores = prevReport.predictionScores
  if (prevPreds.length === 0) return ''

  const accuracy =
    prevScores?.accuracy != null ? `${Math.round(prevScores.accuracy * 100)}%` : 'N/A'
  const worstMiss = prevScores?.details?.reduce(
    (worst, detail) =>
      detail && Math.abs(detail.error || 0) > Math.abs(worst?.error || 0) ? detail : worst,
    null
  )
  const worstLine = worstMiss
    ? `${worstMiss.name} 預測${worstMiss.predicted}，實際${worstMiss.actual}`
    : 'N/A'

  return `\n═══ 前次分析回顧 ═══
上次分析：${prevReport.date}
上次盲測準確率：${accuracy}
上次最大失誤：${worstLine}
請先用 1 句話反思近期預測表現，再開始分析。如果準確率低於 60%，請降低建議的激進程度。\n`
}

export function buildBlindPredictionBlock(blindPredictions = []) {
  if (!Array.isArray(blindPredictions) || blindPredictions.length === 0) return ''
  return `
═══ 你的盲測預測（已鎖定，不可修改）═══
${JSON.stringify(blindPredictions, null, 0)}

═══ 分析指引 ═══
請先用 2-3 句話對比你的盲測預測與下方的實際結果：哪些預測正確？哪些錯了？錯的原因是什麼？
預測錯誤的股票需要特別深入檢討，不要用「短期波動」帶過。
`
}

function wrapPromptSection(tag, content, fallback = '無') {
  const text = String(content || '').trim()
  return `<${tag}>
${text || fallback}
</${tag}>`
}

function buildUntrustedPromptSlices(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map(([field, value]) => {
      const text = String(value || '').trim()
      return text ? { field, text } : null
    })
    .filter(Boolean)
}

/**
 * Sprint 5 Phase 2 C1 — accuracy debrief 7-day. Surfaces past wrong
 * predictions from `analysisHistory` so the daily AI prompt can learn
 * from concrete mistakes instead of being told "your hit rate is 50%"
 * with no context on which calls went wrong and why.
 *
 * Reads `eventAssessments` from up to N recent entries (N = lookbackDays,
 * default 7), filters to ones with `correct: false`, and formats them as
 * date · title · stated impact · actual outcome · AI's reason note.
 *
 * Returns '' when no wrong predictions in the window (callers should
 * skip the `<accuracy_debrief>` prompt section entirely). Per the
 * tri-state contract pattern from Phase 0 A3, empty == absent —
 * callers must NOT inject "尚無錯誤" as a default; that would be
 * indistinguishable from "no history at all" downstream.
 *
 * @param {Array<Record<string, any>> | null | undefined} analysisHistory
 * @param {{ lookbackDays?: number, maxMistakes?: number }} [options]
 * @returns {string}
 */
export const ACCURACY_DEBRIEF_TITLE_MAX = 80
export const ACCURACY_DEBRIEF_NOTE_MAX = 160
export const ACCURACY_DEBRIEF_TOTAL_MAX = 2000

export function buildAccuracyDebriefContext(analysisHistory, options = {}) {
  // Sprint 5 Phase 2 C1 R1 (Codex review fix 5) — clamp inputs so a
  // caller passing negative / non-integer / NaN can't blow up the loop
  // or produce a meaningless "0 mistakes" header.
  const rawLookback = Number(options.lookbackDays)
  const lookbackDays =
    Number.isFinite(rawLookback) && rawLookback >= 1 ? Math.floor(rawLookback) : 7
  const rawMax = Number(options.maxMistakes)
  const maxMistakes = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 8
  if (!Array.isArray(analysisHistory) || analysisHistory.length === 0) return ''
  // Take the N most-recent entries (analysisHistory is newest-first per
  // existing convention used by `previousReview` block at workflow:884).
  const recent = analysisHistory.slice(0, lookbackDays)
  const mistakes = []
  // Sprint 5 Phase 2 C1 R1 (Qwen review 3.1 + Codex review #1) — sanitize
  // user-controlled strings BEFORE concatenating into the XML-like prompt.
  //
  // Two layers of defense:
  // 1. Replace newlines + angle brackets with single spaces so a stored
  //    `</accuracy_debrief>` or `<instruction>` in user/AI text can't
  //    close the wrapping tag early or inject a fake instruction block.
  // 2. Cap field lengths (title 80 / stated short / note 160) so a stored
  //    multi-thousand-character note can't blow up the prompt budget,
  //    even when `maxMistakes` caps the row count.
  // Sprint 5 Phase 2 C1 R2 (Codex review P3) — also strip Unicode line-
  // breaking controls (U+000B vertical tab, U+000C form feed, U+0085
  // next line, U+2028 line separator, U+2029 paragraph separator) so
  // the「one mistake per line」 invariant is preserved against ALL
  // line-breaking characters, not just LF/CR.
  // eslint-disable-next-line no-control-regex -- ticket=Sprint5-C1-R2 reason=intentional control-char sanitization
  const LINE_BREAK_CONTROLS = /[\n\r\u000B\u000C\u0085\u2028\u2029<>]+/g
  // Sprint 5 Phase 2 C1 R4 (Qwen review F2) — replace lone surrogates
  // (U+D800–U+DBFF without a trailing low surrogate, or U+DC00–U+DFFF
  // without a leading high surrogate) with U+FFFD before truncation.
  // Without this, corrupted localStorage or pre-truncated input would
  // pass through and produce invalid UTF-16 downstream.
  const replaceLoneSurrogates = (s) =>
    s
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '�')
      .replace(/(^|[^\uD800-\uDBFF])([\uDC00-\uDFFF])/g, '$1�')
  const sanitize = (raw, maxLen) => {
    const cleaned = replaceLoneSurrogates(
      String(raw == null ? '' : raw)
        .replace(LINE_BREAK_CONTROLS, ' ')
        .trim()
    )
    if (!Number.isFinite(maxLen) || maxLen <= 0) return cleaned
    // Sprint 5 Phase 2 C1 R2 (Qwen + Codex review P2) — `.slice()`
    // operates on UTF-16 code units; emoji + supplementary-plane CJK
    // are surrogate pairs (2 code units each) and would get cut into
    // dangling high surrogates on odd boundaries. Spread to an array
    // of code points before slicing so the cap counts characters, not
    // code units.
    const codePoints = [...cleaned]
    if (codePoints.length <= maxLen) return cleaned
    return `${codePoints.slice(0, Math.max(0, maxLen - 1)).join('')}…`
  }
  // Sprint 5 Phase 2 C1 R2 (Codex review P1) — production reports are
  // dated via `toSlashDate()` which returns `YYYY/M/D` (zh-TW locale).
  // The audit regex below expects canonical hyphen ISO (`YYYY-MM-DD`)
  // so normalize the date BEFORE rendering. Without this, every real
  // production report's debrief audit silently returned complied=false
  // because the date format didn't match.
  // Sprint 5 Phase 2 C1 R4 (Qwen review F3+F4) — broaden the parser:
  //  1. fold full-width digits ０-９ → 0-9 so an IME-produced row still
  //     resolves to a date
  //  2. accept Chinese `2026年5月19日` format that some seed-data sources
  //     and user-edited entries might use
  //  3. accept mixed `-`/`/` separators so an upstream serializer bug
  //     can't silently drop the date
  const foldFullWidthDigits = (s) =>
    s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
  const normalizeDebriefDate = (raw) => {
    const trimmed = foldFullWidthDigits(String(raw == null ? '' : raw).trim())
    if (!trimmed) return ''
    const sepMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(trimmed)
    if (sepMatch) {
      return `${sepMatch[1]}-${String(sepMatch[2]).padStart(2, '0')}-${String(sepMatch[3]).padStart(2, '0')}`
    }
    const cjkMatch = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(trimmed)
    if (cjkMatch) {
      return `${cjkMatch[1]}-${String(cjkMatch[2]).padStart(2, '0')}-${String(cjkMatch[3]).padStart(2, '0')}`
    }
    return ''
  }
  for (const entry of recent) {
    if (!entry || typeof entry !== 'object') continue
    const date = normalizeDebriefDate(entry.date || entry.marketDate || entry.createdAt || '')
    const assessments = Array.isArray(entry.eventAssessments) ? entry.eventAssessments : []
    for (const a of assessments) {
      if (!a || a.correct !== false) continue
      const title =
        sanitize(a.title || a.eventTitle || a.eventId || '', ACCURACY_DEBRIEF_TITLE_MAX) ||
        '未命名事件'
      // `todayImpact` is a known enum (positive/negative/neutral/none) but
      // sanitize+truncate defensively in case the AI ever returns a
      // long free-form value.
      const stated = sanitize(a.todayImpact || '', 24) || '未標'
      const note = sanitize(a.note || a.reason || '', ACCURACY_DEBRIEF_NOTE_MAX)
      mistakes.push({ date, title, stated, note })
      if (mistakes.length >= maxMistakes) break
    }
    if (mistakes.length >= maxMistakes) break
  }
  if (mistakes.length === 0) return ''
  // Sprint 5 Phase 2 C1 R4 (Codex + Qwen P1) — prefix each row with a
  // stable 1-based citation ID `[#debrief:N]`. The audit looks for
  // these markers in the AI insight so compliance can be measured
  // by explicit citation rather than substring-match heuristics
  // (which false-positived on common stock-name titles like 台積電
  // and on same-date market-context mentions).
  const lines = mistakes.map((m, idx) => {
    const id = idx + 1
    const head = m.date ? `${m.date} ` : ''
    const noteSuffix = m.note ? ` · 原因：${m.note}` : ''
    return `- [#debrief:${id}] ${head}${m.title}｜標 ${m.stated}，實際走勢不符${noteSuffix}`
  })
  const body = [
    `過去 ${lookbackDays} 個交易日錯誤預測（${mistakes.length} 件）。若引用，請在「## 🎯 明日觀察與操作建議」段落內明確標註 \`[#debrief:N]\`（N 為下方編號）：`,
    ...lines,
  ].join('\n')
  // Final total-chars defense: even with per-field caps, an 8-mistake
  // payload could be ~2-3KB. Cap with ellipsis so downstream prompt
  // builder has a hard ceiling regardless of caller inputs.
  // Sprint 5 Phase 2 C1 R2 (Qwen + Codex review P2 surrogate) — same
  // code-point spread fix as `sanitize` above so the cap doesn't dangle
  // a high surrogate on the boundary.
  const bodyCodePoints = [...body]
  if (bodyCodePoints.length <= ACCURACY_DEBRIEF_TOTAL_MAX) return body
  return `${bodyCodePoints.slice(0, ACCURACY_DEBRIEF_TOTAL_MAX - 1).join('')}…`
}

// Sprint 5 Phase 2 C1 R6 (Codex R5 P1) — section-local audit helpers.
// The prompt requires the citation to live inside the「## 🎯 明日觀察
// 與操作建議」 section. Scanning the whole insight let the AI flip
// complied=true via prompt-template echoes or code-block-quoted markers.
//
// Sprint 5 Phase 2 C1 R8 (Codex + Qwen R7) — replaced the original two
// regex passes (`extractTomorrowActionSection` + `stripCodeBlocks`) with
// a single stateful line scanner. The regex approach left structural
// holes that both R7 reviewers verified:
//
//   (Codex P1) heading inside a fenced code block opened a fake real
//   section — the AI could put the required heading + marker inside a
//   ```...``` quote of the prompt template and pass the audit.
//
//   (Codex P2 / Qwen F4) `##` inside a fenced code block prematurely
//   terminated section extraction, so a real `[#debrief:N]` after the
//   fence was lost.
//
//   (Codex P2) a thematic break `---` or level-1 `# 附錄` after the
//   section did not terminate it, so appendix markers were counted.
//
//   (Codex P3) four-backtick / tilde / unclosed fences were not stripped,
//   so markers quoted inside them passed.
//
// The scanner tracks fenced-code state line-by-line, supports CommonMark
// fence variants (3+ backticks, tilde fences, unclosed-to-EOF), treats
// ANY ATX heading (`#{1,6}`) and thematic breaks (`---`/`***`/`___`) as
// section boundaries, and skips body lines that are inside code (so the
// marker scan operates on prose only).
//
// Returns `null` if the required heading is missing entirely (so the
// audit treats absence as definite non-compliance).

const REQUIRED_HEADING_PATTERN = /^[ \t]{0,3}(#{2,3})[ \t]+🎯[ \t]*明日觀察與操作建議/
const ANY_ATX_HEADING_PATTERN = /^[ \t]{0,3}#{1,6}[ \t]/
const FENCE_OPEN_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})/
const THEMATIC_BREAK_PATTERN = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const BLOCKQUOTE_PATTERN = /^[ \t]{0,3}>/
// Sprint 5 Phase 2 C1 R10 (Codex R9 P1) — CommonMark indented code
// blocks require 4 leading spaces or a tab. Lines matching this inside
// the section body must be excluded so a marker quoted in a code
// sample does not flip compliance.
const INDENTED_CODE_PATTERN = /^(?:[ ]{4}|\t)/
// Sprint 5 Phase 2 C1 R12 (Codex R11 + Qwen R11) — narrow HTML block
// detection to CommonMark Type 1 "raw text content" tags only:
// `<pre>`, `<script>`, `<style>`, `<textarea>`. Inside these the
// content is rendered verbatim (no Markdown processing), so a
// `[#debrief:N]` marker quoted inside one is NOT a real citation.
// (R10 was too permissive — see git blame for void-tag + autolink
// regressions Qwen R11 + Codex R11 verified.)
//
// Sprint 5 Phase 2 C1 R14 (Codex R13 P2) — the opener pattern allows
// any trailing content on the open line and partial open spanning
// multiple lines (split attributes like `<pre\nstyle="x">`). The
// scanner then tracks three states:
//   - `inRawTextOpen`: open tag started but `>` not yet seen → skip
//     lines until `>` is found, then transition to `inRawTextBlock`.
//   - `inRawTextBlock`: inside the raw-text body → skip lines until
//     `</tag>` is found.
//   - When both open and matching close are on the same line, fall
//     through so `stripInlineCode` handles the span.
const RAW_TEXT_OPEN_PATTERN = /^[ \t]{0,3}<(pre|script|style|textarea)(?=[ \t>]|$)/i

function extractTomorrowActionSection(insight) {
  // Sprint 5 Phase 2 C1 R10 (Codex R9 P2) — strip BOM and split on the
  // same Unicode line-breaking set the R4 sanitizer already uses for
  // the debrief context. Splitting only on `\r?\n` left U+2028 /
  // U+2029 / lone-CR as silent false negatives: a report rendered as
  // multi-line by the UI would look one-line to the scanner.
  // Sprint 5 Phase 2 C1 R14 (Codex R13 P1 + Qwen R13 P1) — pre-process
  // HTML comments (closed + unclosed) and XML constructs (CDATA + PI)
  // BEFORE line splitting. R12 ran the comment strip AFTER the line
  // scanner, so a comment containing a fence delimiter would have the
  // inner fence consumed by the scanner first, preventing the strip
  // from matching the closing `-->`. Pre-processing removes comments
  // textually before any state machine runs. Unclosed `<!--` runs to
  // EOF so a streamed model output cannot leak a half-emitted marker.
  const text = String(insight == null ? '' : insight)
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<!\[CDATA\[[\s\S]*$/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<\?[\s\S]*$/, '')
  // eslint-disable-next-line no-control-regex -- ticket=Sprint5-C1-R10 reason=intentional Unicode line-break splitter
  const lines = text.split(/\r\n|[\r\n\u000B\u000C\u0085\u2028\u2029]/)
  const body = []
  let inFence = false
  /** @type {string | null} */
  let fenceMarker = null
  // Sprint 5 Phase 2 C1 R14 (Codex R13 P2) — two sub-states so both
  // same-line content after the opener (`<pre>X`) and split-attribute
  // opens (`<pre\nstyle="x">`) enter block mode correctly.
  let inRawTextOpen = false
  let inRawTextBlock = false
  /** @type {string | null} */
  let rawTextTag = null
  // Sprint 5 Phase 2 C1 R16 (Qwen R15 pushback) — cache the close regex
  // once when entering raw-text state to avoid per-line allocation.
  /** @type {RegExp | null} */
  let rawTextCloseRe = null
  let started = false
  for (const line of lines) {
    if (inFence) {
      // CommonMark close: a line whose only content is a fence of the
      // same character with length ≥ the opening fence. Lines that
      // partially match (e.g. trailing text) do not close.
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (
        closeMatch &&
        fenceMarker &&
        closeMatch[1][0] === fenceMarker[0] &&
        closeMatch[1].length >= fenceMarker.length
      ) {
        inFence = false
        fenceMarker = null
      }
      // Skip the line either way — code content (and the fence delimiter
      // lines themselves) must never feed the marker scan.
      continue
    }
    if (inRawTextOpen) {
      // Waiting for the `>` that closes a split-attribute open tag.
      // Sprint 5 Phase 2 C1 R16 (Codex R15 P1) — when the `>` arrives,
      // ALSO check whether the close tag is on the same line (e.g.
      // `<pre\nclass="x">code</pre>`). If yes, the block opened and
      // closed on this line — do not enter inRawTextBlock or the
      // scanner would skip every subsequent body line forever.
      if (line.includes('>')) {
        inRawTextOpen = false
        if (rawTextCloseRe && rawTextCloseRe.test(line)) {
          rawTextTag = null
          rawTextCloseRe = null
        } else {
          inRawTextBlock = true
        }
      }
      continue
    }
    if (inRawTextBlock) {
      if (rawTextCloseRe && rawTextCloseRe.test(line)) {
        inRawTextBlock = false
        rawTextTag = null
        rawTextCloseRe = null
      }
      continue
    }
    const fenceOpen = FENCE_OPEN_PATTERN.exec(line)
    if (fenceOpen) {
      inFence = true
      fenceMarker = fenceOpen[1]
      continue
    }
    const rawOpen = RAW_TEXT_OPEN_PATTERN.exec(line)
    if (rawOpen) {
      const tag = rawOpen[1].toLowerCase()
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i')
      const openLineHasGT = line.indexOf('>', rawOpen.index + rawOpen[0].length) !== -1
      if (closeRe.test(line)) {
        // Same-line `<pre>...</pre>` inline span — fall through so
        // `stripInlineCode` strips the span and any other prose on
        // the same line survives.
      } else if (openLineHasGT) {
        // Open closes on this line but no end tag yet (`<pre>X` or
        // `<pre attrs>`). Enter raw-text block.
        inRawTextBlock = true
        rawTextTag = tag
        rawTextCloseRe = closeRe
        continue
      } else {
        // Split-attribute open. Wait for `>`. The close regex is
        // cached now so the `>`-line check can re-use it.
        inRawTextOpen = true
        rawTextTag = tag
        rawTextCloseRe = closeRe
        continue
      }
    }
    if (!started) {
      if (REQUIRED_HEADING_PATTERN.test(line)) started = true
      continue
    }
    if (ANY_ATX_HEADING_PATTERN.test(line) || THEMATIC_BREAK_PATTERN.test(line)) break
    // Drop blockquote lines entirely — a `>` quote is a demonstration of
    // example text (per Codex R7), not a real citation in the AI's own
    // prose. The prompt example explicitly uses `[#debrief:N]` so a
    // blockquote echo of the example would otherwise resolve.
    if (BLOCKQUOTE_PATTERN.test(line)) continue
    // R10: indented code block — a line whose first 4 chars are spaces
    // (or starts with a tab) inside the section body is CommonMark
    // indented code. Drop so a marker inside the indent does not count.
    if (INDENTED_CODE_PATTERN.test(line)) continue
    body.push(line)
  }
  return started ? body.join('\n') : null
}

// Strip inline code spans before marker scanning. Fenced code blocks,
// multi-line raw-text HTML blocks (`<pre>`/`<script>`/`<style>`/
// `<textarea>`), blockquotes, and indented code are already excluded
// by `extractTomorrowActionSection`; this handles HTML comments + the
// remaining inline code spans:
//   - R12 (Qwen R11 P1) strip `<!-- ... -->` so a marker echoed inside
//     a comment is not counted as a citation. Comments can span lines
//     since this runs on the assembled body string.
//   - R12 (existing) strip same-line `<code|pre|script|style>` spans.
//   - R12 (Qwen R11 P1 ReDoS fix) — CommonMark inline code with
//     matched-length backtick runs, BOUNDED to 1-8 backticks. The
//     unbounded `+` form had quadratic backtracking on uniform backtick
//     input (Qwen probe: 200K backticks = 12.5s). Bounding the open
//     capture to `{1,8}` keeps the regex linear because the engine has
//     at most 8 alternative capture lengths to try at each position.
function stripInlineCode(text) {
  return (
    text
      // R12: HTML comments first so commented markers do not leak.
      .replace(/<!--[\s\S]*?-->/g, '')
      // Same-line HTML span for raw-text tags (`<code>` is included
      // here since it is the canonical inline code tag, even though
      // `<code>` is not in the multi-line block allowlist).
      .replace(/<(code|pre|script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      // CommonMark inline code with matched-length backtick runs.
      // Bounded to {1,8} per Qwen R11 P1 ReDoS finding.
      .replace(/(`{1,8})(?:(?!\1)[\s\S])*\1/g, '')
  )
}

/**
 * Sprint 5 Phase 2 C1 R1 (Codex review fix #3) — observable compliance
 * audit for the「至少援引 1-2 條」 instruction. The instruction is a
 * prompt-only soft constraint; the AI can ignore it. Rather than blacklist
 * synonyms (whack-a-mole), we surface a structured signal so the saved
 * report can warn the user/Claude when the gate was provided but not
 * actually used.
 *
 * Sprint 5 Phase 2 C1 R4 (Codex + Qwen P1) — switched from lexical
 * substring matching (which false-positived on same-date market-context
 * mentions and on common stock-name titles like 台積電) to explicit
 * `[#debrief:N]` citation markers. The prompt now instructs the AI to
 * use these markers when citing a past mistake; the audit only counts
 * markers as evidence of compliance.
 *
 * Sprint 5 Phase 2 C1 R6 (Codex R5 P1) — the audit boundary is now
 * the SAME boundary the prompt enforces: only the
 * `## 🎯 明日觀察與操作建議` section is scanned, and fenced code
 * blocks / inline code spans inside that section are stripped before
 * marker scanning. This prevents a stray marker in a code block, a
 * quoted prompt-template echo, or a different section from flipping
 * `complied=true` without actual citation in the prescribed location.
 *
 * Returns `{ provided, complied, citedDates, citedTitles }`:
 *  - `provided`: was a non-empty debrief context passed to the prompt?
 *  - `complied`: did the AI cite at least one `[#debrief:N]` INSIDE
 *    the `## 🎯 明日觀察與操作建議` section AND outside code blocks?
 *    `null` when `provided === false`.
 *  - `citedDates` / `citedTitles`: the date+title of each cited row
 *    (resolved by N → row lookup), so UI can render "AI cited 2 of 3".
 *
 * Backward-compat note: when there is no `[#debrief:N]` syntax in the
 * provided debrief context (e.g. a saved report from a R3-era prompt
 * that never carried IDs), the audit returns `complied: null` so
 * callers can distinguish "we ran but cannot tell" from a confirmed
 * non-compliance. This avoids retroactively scoring old reports
 * incorrectly.
 *
 * @param {string} aiInsight
 * @param {string} accuracyDebriefContext
 * @returns {{ provided: boolean, complied: boolean | null, citedDates: string[], citedTitles: string[] }}
 */
export function auditAccuracyDebriefCompliance(aiInsight, accuracyDebriefContext) {
  const insight = String(aiInsight || '')
  const debrief = String(accuracyDebriefContext || '').trim()
  if (!debrief) {
    return { provided: false, complied: null, citedDates: [], citedTitles: [] }
  }
  // Parse each `- [#debrief:N] ...` row from the context. N → { date, title }
  // is the lookup table for resolving markers found in the insight.
  const rowsById = new Map()
  const lines = debrief.split('\n').filter((line) => line.startsWith('- '))
  const DATE_PATTERN_ANY = /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/
  const DATE_PATTERN_LEAD = /^\s*\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+/
  const ROW_ID_PATTERN = /^\[#debrief:(\d+)\]\s+/
  for (const line of lines) {
    const body = line.slice(2) // strip '- '
    const idMatch = ROW_ID_PATTERN.exec(body)
    if (!idMatch) continue
    const id = Number(idMatch[1])
    if (!Number.isFinite(id) || id < 1) continue
    const rest = body.slice(idMatch[0].length)
    let date = ''
    const datePart = DATE_PATTERN_ANY.exec(rest)
    if (datePart) {
      const [y, m, d] = datePart[1].replace(/\//g, '-').split('-')
      date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
    let title = ''
    const pipeIdx = rest.indexOf('｜')
    if (pipeIdx > 0) {
      const segment = rest.slice(0, pipeIdx).replace(DATE_PATTERN_LEAD, '').trim()
      if (segment && segment !== '未命名事件') title = segment
    }
    rowsById.set(id, { date, title })
  }
  if (rowsById.size === 0) {
    // Debrief context exists but uses no IDs (legacy / hand-built test
    // fixtures). Cannot prove compliance one way or the other.
    return { provided: true, complied: null, citedDates: [], citedTitles: [] }
  }
  if (!insight) {
    return { provided: true, complied: false, citedDates: [], citedTitles: [] }
  }
  // Sprint 5 Phase 2 C1 R6 (Codex R5 P1) — bind the audit boundary to
  // the prompt boundary. The prompt requires citation INSIDE
  // `## 🎯 明日觀察與操作建議`; the audit must scan only that section
  // (not the entire insight) so that a stray marker echoed in a code
  // block, a quoted prompt template, or a different section cannot
  // flip `complied=true` without actual citation.
  const section = extractTomorrowActionSection(insight)
  if (section === null) {
    // Required section missing entirely → debrief was provided but not
    // cited in the prescribed location.
    return { provided: true, complied: false, citedDates: [], citedTitles: [] }
  }
  const auditable = stripInlineCode(section)
  const MARKER_GLOBAL = /\[#debrief:(\d+)\]/g
  const citedIds = new Set()
  let markerMatch
  while ((markerMatch = MARKER_GLOBAL.exec(auditable)) != null) {
    const id = Number(markerMatch[1])
    if (rowsById.has(id)) citedIds.add(id)
  }
  const citedDates = []
  const citedTitles = []
  for (const id of citedIds) {
    const row = rowsById.get(id)
    if (row.date && !citedDates.includes(row.date)) citedDates.push(row.date)
    if (row.title && !citedTitles.includes(row.title)) citedTitles.push(row.title)
  }
  const complied = citedIds.size > 0
  return { provided: true, complied, citedDates, citedTitles }
}

function getLatestTargetInfo(dossier = {}, today = null) {
  const read = readTargetEligibility(dossier, { today })
  const latest = [...read.contributions].sort((a, b) => b.date.localeCompare(a.date))[0]
  const date = latest?.date || read.aggregate?.date
  return date
    ? {
        ...(latest?.row || {}),
        date,
        parsed: new Date(`${date}T00:00:00Z`),
        singleReferenceValue: read.contributions.length === 1 ? latest.value : null,
        statistic: !latest && read.aggregate ? read.aggregate : null,
      }
    : null
}

// Phase 6.4 R14: the local coercer was removed in favor of the hardened
// import at the top of this file. See header comment above the import.

function resolveCurrentPrice(holding = null, dossier = null, change = null) {
  return (
    toNullableNumber(change?.price) ??
    toNullableNumber(holding?.price) ??
    toNullableNumber(holding?.currentPrice) ??
    toNullableNumber(dossier?.position?.price) ??
    toNullableNumber(dossier?.currentPrice) ??
    null
  )
}

function compactFinancialEvidenceValue(value, percentileMethod = '') {
  if (value == null || value === '') return null
  if (percentileMethod === 'insufficient-data') return null
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  return Math.round(number * 100) / 100
}

function isPlainRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function compactPercentileEvidence(result = null) {
  if (!isPlainRecord(result)) return compactFinancialEvidenceValue(result)

  const percentile = compactFinancialEvidenceValue(result.percentile)
  const method = normalizePromptText(result.method)
  const sampleSize = toNullableNumber(result.sampleSize)
  if (!method && sampleSize == null) return percentile

  return {
    percentile,
    method: method || null,
    sampleSize,
  }
}

function buildFinancialEvidenceMetadata({ holding = null, dossier = null, position = null } = {}) {
  const type = normalizePromptText(
    position?.type || holding?.type || dossier?.position?.type || dossier?.meta?.type
  )
  const strategy = normalizePromptText(holding?.strategy || dossier?.meta?.strategy)
  const sourceAvailability = buildFinancialEvidenceSourceAvailability(dossier)

  return {
    ...(type ? { type } : {}),
    ...(strategy ? { strategy } : {}),
    ...(Object.keys(sourceAvailability).length > 0 ? { sourceAvailability } : {}),
  }
}

function resolveDatasetSourceAvailability(finmind = {}, key = '') {
  const rows = Array.isArray(finmind?.[key]) ? finmind[key] : []
  if (rows.length > 0) return 'covered'

  const datasets = isPlainRecord(finmind?.datasets) ? finmind.datasets : {}
  const state = isPlainRecord(datasets[key]) ? datasets[key] : null
  if (!state || state.error) return ''
  return 'uncovered'
}

function hasTargetSourceData(dossier = null) {
  return (
    (Array.isArray(dossier?.targets) && dossier.targets.length > 0) ||
    isPlainRecord(dossier?.targetAggregate)
  )
}

function buildFinancialEvidenceSourceAvailability(dossier = null) {
  const finmind = isPlainRecord(dossier?.finmind) ? dossier.finmind : {}
  const availability = {
    institutional: resolveDatasetSourceAvailability(finmind, 'institutional'),
    valuation: resolveDatasetSourceAvailability(finmind, 'valuation'),
    target: hasTargetSourceData(dossier) ? 'covered' : '',
  }
  return Object.fromEntries(Object.entries(availability).filter(([, value]) => value))
}

// SWEEP-18 (#4): the dividend yield reaching here is ALREADY on the 0-100 percent scale — its sole
// caller (buildValuationEvidence) feeds `dividendYieldPercentile?.current ?? dividendYield`, and BOTH
// branches are 0-100: `valuation.dividendYield` is TWSE 殖利率 (twseValuationAdapter parses row[5] as a
// percent, e.g. 2.5 = 2.5%), and `dividendYieldPercentile.current` is
// `computeHistoricalDividendYieldPercentile(...).current` = roundTo(currentYield), where currentYield is
// that same TWSE `valuation.dividendYield` (holdingDetailDossier.js:256-258). The old
// `Math.abs(number) <= 1 ? number * 100` heuristic therefore RE-INFLATED any sub-1% yield 100× (0.8% →
// 80%) into the AI prompt + evidence. Sibling of #10, which SWEEP-2 fixed the same way in
// dossierUtils.formatUnsignedPct ("input is ALWAYS on the 0-100 percent scale"). Pass the value through.
export function normalizeDividendYield(value) {
  return toNullableNumber(value)
}

function buildValuationEvidence(valuation = {}, asOf = null) {
  const dividendYield = valuation?.dividendYieldPercentile?.current ?? valuation?.dividendYield
  const dividendYieldPercentileMethod = valuation?.dividendYieldPercentile?.method || ''
  const pbrPercentileMethod = valuation?.pbrBand?.method || ''
  return {
    asOf: asOf || null,
    per: compactFinancialEvidenceValue(valuation?.pe),
    perPercentile: compactPercentileEvidence(valuation?.perPercentile),
    dividendYield: compactFinancialEvidenceValue(
      normalizeDividendYield(dividendYield),
      dividendYieldPercentileMethod
    ),
    dividendYieldPercentile: compactFinancialEvidenceValue(
      valuation?.dividendYieldPercentile?.percentile,
      dividendYieldPercentileMethod
    ),
    pbr: compactFinancialEvidenceValue(
      valuation?.pbrBand?.current ?? valuation?.pbr,
      pbrPercentileMethod
    ),
    pbrPercentile: compactFinancialEvidenceValue(
      valuation?.pbrBand?.percentile,
      pbrPercentileMethod
    ),
  }
}

function readLatestInstitutionalDate(rows = []) {
  return (
    (Array.isArray(rows) ? rows : [])
      .map((row) =>
        String(row?.date || row?.tradeDate || row?.Date || '')
          .trim()
          .replace(/\//g, '-')
          .slice(0, 10)
      )
      .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
      .sort()
      .slice(-1)[0] || null
  )
}

function buildFinancialEvidenceForStock({
  holding = null,
  dossier = null,
  change = null,
  today = null,
} = {}) {
  const code = normalizePromptText(
    change?.code || change?.stockCode || holding?.code || dossier?.code || ''
  )
  const position = {
    ...(dossier?.position && typeof dossier.position === 'object' ? dossier.position : {}),
    ...(holding && typeof holding === 'object' ? holding : {}),
    ...(change && typeof change === 'object' ? change : {}),
  }
  const currentPrice = resolveCurrentPrice(holding, dossier, change)
  // The target baseline travels with its own observation; a changed price cannot borrow a date.
  const priceSource = [change, holding, dossier?.position, dossier].find(
    (row) => toNullableNumber(row?.price ?? row?.currentPrice) != null
  )
  const priceCode = normalizePromptText(
    priceSource?.code || priceSource?.stockCode || dossier?.code || ''
  )
  const targetPriceAsOf =
    priceCode === code ? resolveTargetPriceAsOf(priceSource || {}, {}, today) : null
  // #146: same TTM recency bound as the drawer and the targets mapper. `today` is deliberately a
  // Taipei market-day STRING here (a Date drifts a day east — see the caller at :1443), so anchor at
  // Taipei midday: the bound is quarter-granular, which a half-day offset cannot move.
  const ttmClock = /^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))
    ? new Date(`${today}T12:00:00+08:00`)
    : null
  const datedValuationRows = filterDatedDailyRows(dossier?.finmind?.valuation)
  const valuationDossier =
    dossier?.finmind && Array.isArray(dossier.finmind.valuation)
      ? {
          ...dossier,
          finmind: {
            ...dossier.finmind,
            valuation: datedValuationRows,
          },
        }
      : dossier || { code, finmind: {} }
  const valuation = buildValuationSlice(position, valuationDossier, code, {
    now: ttmClock && Number.isFinite(ttmClock.getTime()) ? ttmClock : null,
  })
  const valuationAsOf = datedValuationRows[0]?.date || null
  const targetConsensus =
    computeTargetConsensus({
      targets: dossier?.targets,
      targetAggregate: dossier?.targetAggregate,
      currentPrice,
      today,
      code,
      currentPriceAsOf: targetPriceAsOf,
      targetConflicts: dossier?.targetConflicts,
    }) || null
  const targetRead = readTargetEligibility(dossier || {}, { today })
  const latestBrokerReportDate =
    targetRead.contributions
      .map((row) => row.date)
      .filter(Boolean)
      .sort()
      .at(-1) || null
  const statisticAsOf = targetRead.aggregate?.date || null
  const displayTargetDate = latestBrokerReportDate || statisticAsOf || null
  const brokerFreshnessDays = latestBrokerReportDate
    ? calendarDaysBetween(latestBrokerReportDate, today)
    : null
  const statisticFreshnessDays = statisticAsOf ? calendarDaysBetween(statisticAsOf, today) : null
  const institutionalRows = filterDatedDailyRows(dossier?.finmind?.institutional)
  const institutionalStreak = computeInstitutionalStreak(institutionalRows)

  return {
    metadata: buildFinancialEvidenceMetadata({ holding, dossier, position }),
    targetPresence: targetRead.targetPresence,
    targetReadState: {
      freshness: targetRead.freshness,
      latestBrokerReportDate,
      statisticAsOf,
      latestReportDate: displayTargetDate,
      freshnessDays: displayTargetDate ? calendarDaysBetween(displayTargetDate, today) : null,
      brokerFreshnessDays,
      statisticFreshnessDays,
    },
    targetReadEvidence: {
      code,
      targets: dossier?.targets || [],
      targetAggregate: dossier?.targetAggregate || null,
      targetConflicts: dossier?.targetConflicts || [],
      currentPrice,
      currentPriceAsOf: targetPriceAsOf,
      position,
    },
    targetConsensus: targetConsensus
      ? {
          ...targetConsensus,
          currentPrice,
        }
      : null,
    valuation: buildValuationEvidence(valuation, valuationAsOf),
    institutionalStreak: {
      ...institutionalStreak,
      rowCount: institutionalRows.length,
      latestDate: readLatestInstitutionalDate(institutionalRows),
    },
  }
}

function mapByNormalizedCode(rows = [], readCode) {
  const map = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const code = normalizePromptText(readCode(row))
    if (code) map.set(code, row)
  }
  return map
}

export function buildDailyFinancialEvidenceMap({
  dossiers = [],
  changes = [],
  holdings = [],
  today = null,
} = {}) {
  const dossierMap = mapByNormalizedCode(dossiers, (dossier) => dossier?.code)
  const holdingMap = mapByNormalizedCode(holdings, (holding) => holding?.code)
  const changeMap = mapByNormalizedCode(
    changes,
    (change) => change?.code || change?.stockCode || change?.symbol || change?.ticker
  )
  const codes = Array.from(
    new Set(
      [...changeMap.keys(), ...holdingMap.keys(), ...dossierMap.keys()]
        .map((code) => normalizePromptText(code))
        .filter(Boolean)
    )
  )

  return new Map(
    codes.map((code) => [
      code,
      buildFinancialEvidenceForStock({
        holding: holdingMap.get(code) || null,
        dossier: dossierMap.get(code) || null,
        change: changeMap.get(code) || null,
        today,
      }),
    ])
  )
}

/**
 * Build a dynamic concentration risk summary from portfolio holdings.
 * Groups holdings by industry, computes weight distribution, and returns
 * a concise prompt section. Returns empty string if holdings are empty.
 *
 * @param {{ holdings?: Array<{code?: string, name?: string, industry?: string, qty?: number, cost?: number, price?: number}>, resolveHoldingPrice?: (...args: any[]) => number }} options
 * @returns {string}
 */
export function buildConcentrationRiskContext({
  holdings = [],
  resolveHoldingPrice = () => 0,
} = {}) {
  const items = Array.isArray(holdings) ? holdings : []
  if (items.length === 0) return ''

  // Build market-value-weighted industry groups
  const industryGroups = new Map()
  let totalValue = 0
  const missingPriceRows = []
  const invalidQtyRows = []

  for (const h of items) {
    if (isInvalidQtyLike(h)) {
      invalidQtyRows.push(h)
      continue
    }
    const price = parseFormattedNumber(h.price ?? resolveHoldingPrice(h))
    const qty = parseFormattedNumber(h.qty)
    // ROOT (missing-price boundary): an unpriced held position has unknown market value —
    // exclude it from the weighting and disclose the count instead.
    if (qty != null && qty > 0 && !(price != null && price > 0)) {
      missingPriceRows.push(h)
      continue
    }
    const industry = String(h.industry || '').trim() || '其他'
    if (qty == null) continue
    const value = calculateHoldingMarketValue(price, qty)
    totalValue += value

    if (!industryGroups.has(industry)) {
      industryGroups.set(industry, { codes: new Set(), count: 0, value: 0 })
    }
    const group = industryGroups.get(industry)
    group.codes.add(h.code)
    group.count += 1
    group.value += value
  }

  const missingPriceCount = countDistinctHoldingCodes(missingPriceRows)
  const invalidQtyCount = countDistinctHoldingCodes(invalidQtyRows)

  const omittedParts = []
  if (missingPriceCount > 0) omittedParts.push(`${missingPriceCount} 檔缺收盤價未納入`)
  if (invalidQtyCount > 0) omittedParts.push(`${invalidQtyCount} 檔股數讀不到未納入`)
  const missingNote = omittedParts.length > 0 ? ` · ${omittedParts.join('、')}` : ''
  if (totalValue === 0) {
    if (missingPriceCount > 0 && invalidQtyCount > 0) {
      return `${missingPriceCount} 檔持股無收盤價、${invalidQtyCount} 檔股數讀不到，集中度無法計算`
    }
    if (missingPriceCount > 0) return `${missingPriceCount} 檔持股無收盤價，集中度無法計算`
    if (invalidQtyCount > 0) return `${invalidQtyCount} 檔股數讀不到，集中度無法計算`
    return ''
  }

  // Sort by raw value (not rounded percent) descending, with a stable
  // industry-name tie-break so the same holdings set always produces
  // the same prompt — Codex Sprint 4 R1 finding #4 (determinism).
  const sorted = [...industryGroups.entries()]
    .map(([name, g]) => ({
      name,
      count: g.count,
      codes: [...g.codes]
        .filter(Boolean)
        .sort((a, b) => String(a).localeCompare(String(b), 'zh-Hant'))
        .slice(0, 3),
      value: g.value,
      pct: (g.value / totalValue) * 100,
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-Hant'))

  // Top 3 groups account for X% — compute from raw values then round.
  // Summing rounded per-group percents can produce 99% or 101% on
  // equal thirds (Codex Sprint 4 R1 finding #4).
  const top3Pct = Math.round(
    (sorted.slice(0, 3).reduce((sum, g) => sum + g.value, 0) / totalValue) * 100
  )
  const concentrationLevel =
    top3Pct >= 70 ? '集中度高' : top3Pct >= 50 ? '集中度中等' : '集中度分散'

  const parts = sorted.map(
    (g) =>
      `${g.name} ${Math.round(g.pct)}%（${g.count} 檔${g.codes.length > 0 ? `：${g.codes.join('、')}` : ''}）`
  )

  return `${parts.join('、')} · 前 3 群佔 ${top3Pct}% · ${concentrationLevel}${missingNote}`
}

export function buildTaiwanMarketSignals({
  holdings = [],
  dossiers = [],
  newsEvents = [],
  today = new Date(),
} = {}) {
  const dossierMap = mapByNormalizedCode(dossiers, (dossier) => dossier?.code)
  const eventSource = Array.isArray(newsEvents) ? newsEvents : []
  const todayDate = today instanceof Date ? today : new Date(today)

  return (Array.isArray(holdings) ? holdings : []).map((holding) => {
    const dossier = dossierMap.get(normalizePromptText(holding.code)) || {}
    const fundamentals = dossier.fundamentals || {}
    const finmind = dossier.finmind || {}
    // Pass the original date-only `today` STRING (not the viewer-local todayDate Date) so the target
    // staleness computed inside (computeTargetConsensus → calendarDaysBetween) reads the Taipei market
    // day directly and matches signal.targetFreshnessDays. A Date here drifts a day east of Taipei.
    const financialEvidence = buildFinancialEvidenceForStock({ holding, dossier, today })
    const latestRevenue =
      normalizeCanonicalRevenueSignal(fundamentals.revenue) ||
      normalizeCanonicalRevenueSignal(fundamentals.monthRevenue) ||
      normalizeCanonicalRevenueSignal(fundamentals.latestMonthRevenue) ||
      normalizeCanonicalRevenueSignal(fundamentals.revenueLatest) ||
      null
    const quarterlyFundamentals = normalizeQuarterlyFundamentalsSignal(
      fundamentals.quarterly || fundamentals
    )
    const balanceSheet = normalizeBalanceSheetSignal(fundamentals.balanceSheet)
    const cashFlow = normalizeCashFlowSignal(fundamentals.cashFlow)
    const revenueValue = Number(
      latestRevenue?.revenue || latestRevenue?.value || latestRevenue?.current
    )
    const revenueLastYear = Number(
      latestRevenue?.lastYearRevenue || latestRevenue?.lastYear || latestRevenue?.previousYearValue
    )
    // Audit Phase 1 R4 (Codex R3 P1) — use the canonical `toNullableNumber`
    // helper instead of the R2 inline guard. The inline guard accepted
    // boolean `false` (Number(false) === 0 is finite) and silently
    // fabricated `0` for the daily market signal prompt. The shared
    // helper rejects booleans + null + empty/dash/N/A consistently.
    const revenueYoYLegacy =
      Number.isFinite(revenueValue) && Number.isFinite(revenueLastYear) && revenueLastYear > 0
        ? Math.round((revenueValue / revenueLastYear - 1) * 100 * 100) / 100
        : (latestRevenue?.revenueYoY ?? toNullableNumber(fundamentals?.revenueYoY))
    const revenueYoY =
      revenueYoYLegacy != null && Number.isFinite(revenueYoYLegacy) ? revenueYoYLegacy : null

    const upcomingEvents = eventSource.filter((event) => {
      // Inclusive [today, today+7] window on the Taipei market calendar. calendarDaysBetween normalises
      // a slash OR dash `today` to the same Taipei day and is DST-immune, so the boundary no longer
      // shifts a day west of UTC (the prior new Date(dash) vs todayDate mismatch). Same parser feeds
      // the target staleness below, keeping both compares consistent.
      // Feed the ORIGINAL `today` (a date-only market string from the callers), NOT the pre-converted
      // `todayDate` Date. `new Date('2026/05/17')` is the VIEWER's local midnight, whose Taipei day can
      // roll back a day east of Taipei (Asia/Tokyo → 2026-05-16); the string path reads Y/M/D directly
      // so the market day is viewer-independent (Codex R1).
      const daysOut = calendarDaysBetween(today, String(event?.date || event?.eventDate || ''))
      const codeHit = (Array.isArray(event?.stocks) ? event.stocks : []).some((stock) =>
        String(stock || '').includes(holding.code)
      )
      const eventType = normalizeEventType(event?.eventType || event?.type)
      const typeHit = ['earnings', 'ex-dividend', 'shareholding-meeting', 'strategic'].includes(
        String(eventType || '')
      )
      return codeHit && typeHit && daysOut != null && daysOut >= 0 && daysOut <= 7
    })

    const latestTarget = getLatestTargetInfo(dossier, today)
    const targetFreshnessDays = latestTarget?.parsed
      ? calendarDaysBetween(latestTarget.date, today)
      : null

    const legacyInstitutional =
      fundamentals.institutionalInvestors || fundamentals.institutionalFlow || {}
    const legacyBuySell =
      legacyInstitutional.last5Days || legacyInstitutional.fiveDayNetBuySell || legacyInstitutional
    // Audit Phase 2A R2 (Codex P2) — `||` chain accepted boolean true /
    // 0 / NaN as truthy fallback before `Number()` coerced it back.
    // Route through `toNullableNumber` + `??` so booleans and null
    // collapse to null, then take the first real number from the alias
    // chain. NaN explicit so downstream `Number.isFinite()` guards work.
    const pickFirstNumber = (...values) => {
      for (const value of values) {
        const number = toNullableNumber(value)
        if (number != null) return number
      }
      return NaN
    }
    const foreignNetLegacy = pickFirstNumber(
      legacyBuySell?.foreign,
      legacyBuySell?.foreignInvestor,
      legacyBuySell?.外資
    )
    const investmentTrustNetLegacy = pickFirstNumber(
      legacyBuySell?.investmentTrust,
      legacyBuySell?.trust,
      legacyBuySell?.投信
    )
    const dealerNetLegacy = pickFirstNumber(legacyBuySell?.dealer, legacyBuySell?.自營商)

    const instSeries = resolveDatedDailySeries(finmind.institutional, {
      referenceDate: typeof today === 'string' ? today : null,
      now: today instanceof Date ? today : null,
      dateSelection: 'max',
    })
    const instRows = instSeries ? instSeries.rows : []
    // Audit Phase 2A R2 (Qwen Fix 3) — institutional flow sums must
    // route through `toNullableNumber` so boolean / null / '' / 'N/A'
    // values do not fabricate fake flow. `readInstitutionalTrust` is
    // already migrated; `foreign` + `dealer` accumulators get the
    // same treatment here.
    // Route through the canonical helper so each actor's 5-day sum is null when NO
    // row has data for it or any trading day in the 5-day window is missing (not a
    // fabricated 0). The old `?? 0` reduce seeded from `{foreign:0,...}`, so an
    // all-null window collapsed to 0 → flowText printed "外資 0" instead of NA
    // (Codex 股張 adversarial R1 #2). The helper's investment aliases cover
    // investment/investmentTrust/trust, matching the removed readInstitutionalTrust.
    const finmindFlowSums = {
      foreign: sumInstitutionalNetShares(instRows, 'foreign', INSTITUTIONAL_WINDOW_DAYS),
      investmentTrust: sumInstitutionalNetShares(instRows, 'investment', INSTITUTIONAL_WINDOW_DAYS),
      dealer: sumInstitutionalNetShares(instRows, 'dealer', INSTITUTIONAL_WINDOW_DAYS),
    }

    const pickFlow = (legacyValue, finmindValue) =>
      Number.isFinite(legacyValue) ? legacyValue : instRows.length > 0 ? finmindValue : null

    return {
      code: holding.code,
      name: holding.name,
      revenue: latestRevenue,
      revenueYoY,
      quarterlyFundamentals,
      balanceSheet,
      cashFlow,
      eventWindow: upcomingEvents
        .map((event) => `${event.date || event.eventDate} ${event.title}`)
        .slice(0, 3),
      targetFreshnessDays,
      targetDate: latestTarget?.date ?? null,
      targetReferenceValue: latestTarget?.singleReferenceValue ?? null,
      targetStatistic: latestTarget?.statistic ?? null,
      // 股 → 張. BOTH sources (TWSE T86 legacy + FinMind) report institutional
      // net in 股 (memory feedback_chip_metric_units_stocks_vs_lots), so the raw
      // 5-day sums are ~1000× the 張 the chips page shows. Without this the AI
      // prompt saw 外資 6,824,000 where the chips page shows 6,824 張 — a 1000×
      // contradiction on the same stock/day. Mirrors aggregateInstitutionalNet's
      // `sum / 1000`. null stays null (honest NA, never a fabricated 0).
      institutionalFlow5d: {
        foreign: sharesToLots(pickFlow(foreignNetLegacy, finmindFlowSums.foreign)),
        investmentTrust: sharesToLots(
          pickFlow(investmentTrustNetLegacy, finmindFlowSums.investmentTrust)
        ),
        dealer: sharesToLots(pickFlow(dealerNetLegacy, finmindFlowSums.dealer)),
      },
      institutionalFlow5dAsOf:
        !Number.isFinite(foreignNetLegacy) &&
        !Number.isFinite(investmentTrustNetLegacy) &&
        !Number.isFinite(dealerNetLegacy) &&
        instSeries
          ? instSeries.asOf.dateKey
          : null,
      targetConsensus: financialEvidence.targetConsensus,
      targetPresence: financialEvidence.targetPresence,
      targetReadState: financialEvidence.targetReadState,
      valuationPercentiles: financialEvidence.valuation,
      institutionalStreak: financialEvidence.institutionalStreak,
      sector: dossier?.meta?.industry || '',
    }
  })
}

function formatEvidenceNumber(value, digits = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  return number.toLocaleString('zh-TW', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  })
}

function formatSignedPct(value, digits = 1) {
  const rounded = roundForSignedDisplay(value, digits)
  if (rounded == null) return ''
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
}

function formatTargetConsensusSignal(consensus = null) {
  const avgTarget = toNullableNumber(consensus?.avgTarget)
  if (!consensus || avgTarget == null) return ''
  const isStatistic = consensus.source === 'aggregate'
  const composition = targetCompositionLabel(consensus)
  const formattedAvgTarget = isStatistic
    ? formatStatisticNumber(avgTarget)
    : formatEvidenceNumber(avgTarget, 0)
  if (consensus.isStale) {
    // Even stale, a single source / low-coverage average must not wear the 共識 label (G5 B3).
    const staleParts = [`${consensusTargetLabel(consensus)} ${formattedAvgTarget}`]
    if (isStatistic && composition) staleParts.push(composition)
    const freshnessDays = toNullableNumber(consensus.freshnessDays)
    if (freshnessDays != null) {
      staleParts.push(`已過時 ${Math.max(0, Math.round(freshnessDays))} 天`)
    } else {
      staleParts.push('已過時')
    }
    staleParts.push('僅供參考')
    return `（${staleParts.join(' · ')}）`
  }
  // Label the average by how trustworthy it is as a consensus (G5): a single source / thin aggregate
  // is 單一來源, a 2–3 source low-coverage average is 低覆蓋均值, else a real 均目標. This stops the AI
  // prompt from ever reading one wild target OR a low-coverage split mean as a broker consensus.
  const label = consensusTargetLabel(consensus)
  const parts = isStatistic
    ? [`${label} ${formattedAvgTarget}`, composition]
    : [composition, `${label} ${formattedAvgTarget}`]
  if (toNullableNumber(consensus.currentPrice) != null) {
    parts.push(`現價 ${formatEvidenceNumber(consensus.currentPrice, 0)}`)
  }
  if (toNullableNumber(consensus.upside) != null) {
    parts.push(formatSignedPct(consensus.upside, 1))
  }
  const coverageCount = toNullableNumber(consensus.coverageCount)
  if (!isStatistic && coverageCount != null && coverageCount > 0) {
    parts.push(`${Math.round(coverageCount)} 家`)
  }
  // Surface outlier trimming so the model knows the average excludes wild targets, not that they
  // never existed (G5 — data integrity: the number fed to the prompt is honest about its provenance).
  const excludedOutliers = toNullableNumber(consensus.excludedOutliers)
  if (consensus.outlierRemoved && excludedOutliers != null && excludedOutliers > 0) {
    parts.push(`已剔除 ${Math.round(excludedOutliers)} 筆離群`)
  }
  // High-dispersion sparse mean has its upside suppressed upstream; flag the split so the model
  // doesn't read the bare mean as agreement (Codex G5 blocker: 86 & 1150 → no +618%).
  if (consensus.highDispersion) parts.push('目標分歧大')
  return parts.filter(Boolean).join(' · ')
}

/** Label a target average by consensus quality: statistic label, or 單一來源 / 低覆蓋均值 / 均目標 (G5). */
function consensusTargetLabel(consensus) {
  const statLabel = targetConsensusLabel(consensus)
  if (statLabel) return statLabel
  if (consensus?.isSingleSource) return '單一來源'
  if (consensus?.consensusQuality === 'sparse') return '低覆蓋均值'
  return '均目標'
}

function formatPercentileSignal(value) {
  const percentileValue = isPlainRecord(value) ? value.percentile : value
  const number = toNullableNumber(percentileValue)
  return number != null ? `5y ${Math.round(number)} 分位` : ''
}

function formatValuationEvidenceSignal(valuation = null) {
  if (!valuation || typeof valuation !== 'object') return ''
  const parts = []
  const per = toNullableNumber(valuation.per)
  if (per != null && per > 0) {
    const percentile = formatPercentileSignal(valuation.perPercentile)
    parts.push(
      percentile
        ? `PER ${per.toFixed(1)}（${percentile}）`
        : `PER ${per.toFixed(1)}（歷史樣本不足）`
    )
  } else if (per != null) {
    // FinMind PER=0 / negative for loss-making stocks — do not feed a fabricated 「PER 0.0」 into the
    // cron-generated signal / AI-context text; say 不適用 (EPS≤0 is surfaced separately).
    parts.push('PER 不適用')
  }
  const dividendYield = toNullableNumber(valuation.dividendYield)
  if (dividendYield != null) {
    const percentile = formatPercentileSignal(valuation.dividendYieldPercentile)
    parts.push(
      percentile
        ? `殖利率 ${dividendYield.toFixed(1)}%（${percentile}）`
        : `殖利率 ${dividendYield.toFixed(1)}%`
    )
  }
  const pbr = toNullableNumber(valuation.pbr)
  if (pbr != null) {
    const percentile = formatPercentileSignal(valuation.pbrPercentile)
    parts.push(percentile ? `PBR ${pbr.toFixed(2)}（${percentile}）` : `PBR ${pbr.toFixed(2)}`)
  }
  return parts.join(' · ')
}

function formatInstitutionalStreakSignal(streak = null) {
  if (!streak || typeof streak !== 'object') return ''
  const entries = [
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    ['外資', Number(streak.foreignStreakDays) || 0],
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    ['投信', Number(streak.trustStreakDays) || 0],
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    ['自營', Number(streak.dealerStreakDays) || 0],
  ]
    .filter(([, days]) => days !== 0)
    .map(([label, days]) => `${label}連 ${Math.abs(days)} ${days > 0 ? '買' : '賣'}`)
  return entries.join(' / ')
}

export function formatTaiwanMarketSignals(signals = [], { now = new Date() } = {}) {
  const asOfOptions = typeof now === 'string' ? { referenceDate: now } : { now }
  const rows = (Array.isArray(signals) ? signals : []).map((signal) => {
    const revenueText = formatCanonicalRevenueSignal(signal)
    const quarterlyText = formatQuarterlyFundamentals(signal, { now })
    const balanceSheetText = formatBalanceSheetSummary(signal, { now })
    const cashFlowText = formatCashFlowSummary(signal, { now })
    const eventText = signal.eventWindow?.length
      ? `事件窗口: ${signal.eventWindow.join('；')}`
      : '事件窗口: 未來7日無系統排程 event（法說/除權息/停資停券/原物料報告）'
    const targetConsensusText = formatTargetConsensusSignal(signal.targetConsensus)
    const statSummary =
      !targetConsensusText && signal.targetStatistic
        ? [
            `${targetConsensusLabel(signal.targetStatistic)} ${formatStatisticNumber(signal.targetStatistic.value)}`,
            targetCompositionLabel(signal.targetStatistic),
          ]
            .filter(Boolean)
            .join(' · ')
        : ''
    const targetText = targetConsensusText
      ? `目標價: ${targetConsensusText}`
      : statSummary
        ? isTargetPriceStale(signal.targetFreshnessDays)
          ? `目標價: ${statSummary}（距今 ${signal.targetFreshnessDays} 天，${formatTargetPriceStaleLabel(signal.targetFreshnessDays)}；長期未更新 · 屬正常區間 · 非資料異常）`
          : `目標價: ${statSummary}`
        : signal.targetPresence === 'reference-only'
          ? '目標價: 報告日期不明，已留作參考，不可計算距離'
          : signal.targetFreshnessDays == null
            ? '目標價: 無券商 cover（屬正常 · 小型股/權證/ETF 常見）'
            : isTargetPriceStale(signal.targetFreshnessDays)
              ? `目標價: ${signal.targetReferenceValue != null ? `單一來源 ${formatEvidenceNumber(signal.targetReferenceValue)} · ` : ''}${formatTargetReportDay(signal.targetDate) ? `報告日 ${formatTargetReportDay(signal.targetDate)} · ` : ''}距今 ${signal.targetFreshnessDays} 天（${formatTargetPriceStaleLabel(signal.targetFreshnessDays)}；券商長期未更新 · 屬正常區間 · 非資料異常）`
              : `目標價: 券商 ${signal.targetFreshnessDays} 天前更新`
    const flow = signal.institutionalFlow5d || {}
    const hasFlowValue = flow.foreign != null || flow.investmentTrust != null || flow.dealer != null
    const flowAsOf =
      hasFlowValue && signal.institutionalFlow5dAsOf
        ? formatDailyAsOfTag(signal.institutionalFlow5dAsOf, asOfOptions)
        : null
    const formatFlowLots = (value) => {
      const rounded = roundForSignedDisplay(value, 0)
      return rounded == null ? 'NA' : String(rounded)
    }
    const flowText = `三大法人5日(張): 外資 ${formatFlowLots(flow.foreign)} / 投信 ${formatFlowLots(flow.investmentTrust)} / 自營商 ${formatFlowLots(flow.dealer)}${flowAsOf ? `（${flowAsOf.text}）` : ''}`
    const valuationText = formatValuationEvidenceSignal(signal.valuationPercentiles)
    const valuationAsOf =
      valuationText && signal.valuationPercentiles?.asOf
        ? formatDailyAsOfTag(signal.valuationPercentiles.asOf, asOfOptions)
        : null
    const streakText = formatInstitutionalStreakSignal(signal.institutionalStreak)
    const streakAsOf =
      streakText && signal.institutionalStreak?.latestDate
        ? formatDailyAsOfTag(signal.institutionalStreak.latestDate, asOfOptions)
        : null
    return [
      `${signal.code} ${signal.name}`,
      revenueText,
      quarterlyText,
      balanceSheetText,
      cashFlowText,
      eventText,
      targetText,
      valuationText
        ? `估值: ${valuationText}${valuationAsOf ? `（${valuationAsOf.text}）` : ''}`
        : '',
      flowText,
      streakText ? `法人連續: ${streakText}${streakAsOf ? `（${streakAsOf.text}）` : ''}` : '',
    ]
      .filter(Boolean)
      .join('｜')
  })
  return rows.length > 0 ? rows.join('\n') : '無'
}

function normalizeRevenuePeriod(value = '') {
  return String(value || '')
    .replace(/\//g, '-')
    .slice(0, 7)
}

function computeRevenuePublishWindow(period = '') {
  const normalized = normalizeRevenuePeriod(period)
  const [, monthText] = normalized.split('-')
  const month = Number(monthText)
  if (!Number.isFinite(month) || month < 1 || month > 12) return ''
  const publishMonth = month === 12 ? 1 : month + 1
  return `${publishMonth}/1-10`
}

function normalizeRevenueMonthsBack(value = null) {
  const number = toNullableNumber(value)
  return number == null ? 0 : Math.max(0, Math.round(number))
}

function normalizeCanonicalRevenueSignal(value = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const period = normalizeRevenuePeriod(
    value.period || value.revenuePeriod || value.revenueMonth || value.date
  )
  const revenue = toNullableNumber(value.value ?? value.revenue)
  const revenueYoY = toNullableNumber(value.revenueYoY ?? value.yoy)
  const revenueMoM = toNullableNumber(value.revenueMoM ?? value.mom)
  const originalRequestedMonth = normalizeRevenuePeriod(value.originalRequestedMonth)
  const effectiveMonth = normalizeRevenuePeriod(value.effectiveMonth || period)
  const monthsBack = normalizeRevenueMonthsBack(value.monthsBack)
  const latestPublished =
    value.latestPublished && typeof value.latestPublished === 'object'
      ? normalizeCanonicalRevenueSignal(value.latestPublished)
      : null
  if (!period && revenue == null && revenueYoY == null && revenueMoM == null && !latestPublished) {
    return null
  }
  return {
    value: revenue,
    revenue,
    revenueYoY,
    revenueMoM,
    period,
    source: normalizePromptText(value.source),
    fetchedAt: normalizePromptText(value.fetchedAt),
    freshness: normalizePromptText(value.freshness),
    reason: normalizePromptText(value.reason),
    publishWindow: normalizePromptText(value.publishWindow),
    originalRequestedMonth,
    effectiveMonth,
    monthsBack,
    latestPublished,
  }
}

function formatSignedPercent(value) {
  const number = toNullableNumber(value)
  if (number == null) return ''
  return `${number >= 0 ? '+' : ''}${number}%`
}

function formatCanonicalRevenueSignal(signal = {}) {
  const revenue = normalizeCanonicalRevenueSignal(signal?.revenue)
  if (revenue?.freshness === 'unpublished') {
    const latest = revenue.latestPublished
    const latestText =
      latest?.period && latest.revenueYoY != null
        ? ` · 以 ${latest.period} (YoY ${formatSignedPercent(latest.revenueYoY)}) 為最新`
        : ''
    return `月營收 ${revenue.period} publish window ${revenue.publishWindow || ''} · 暫無 latest YoY${latestText}`.replace(
      /\s+·/g,
      ' ·'
    )
  }
  if (revenue?.period) {
    if (revenue.monthsBack > 0 && revenue.originalRequestedMonth && revenue.effectiveMonth) {
      const publishWindow =
        revenue.publishWindow || computeRevenuePublishWindow(revenue.originalRequestedMonth)
      const metricText = [
        revenue.revenue == null ? '' : `revenue=${revenue.revenue}`,
        revenue.revenueYoY == null ? '' : `YoY=${revenue.revenueYoY}%`,
        revenue.revenueMoM == null ? '' : `MoM=${revenue.revenueMoM}%`,
      ]
        .filter(Boolean)
        .join(', ')
      return [
        `月營收 ${revenue.originalRequestedMonth}`,
        publishWindow ? `publish window ${publishWindow}` : '',
        `· 以 ${revenue.effectiveMonth}${metricText ? ` (${metricText})` : ''} 為最新`,
      ]
        .filter(Boolean)
        .join(' ')
    }
    const parts = [`月營收 ${revenue.period}`]
    if (revenue.revenue != null) parts.push(formatCompactNumber(revenue.revenue))
    const pct = [
      revenue.revenueYoY == null ? '' : `YoY ${formatSignedPercent(revenue.revenueYoY)}`,
      revenue.revenueMoM == null ? '' : `MoM ${formatSignedPercent(revenue.revenueMoM)}`,
    ].filter(Boolean)
    if (pct.length > 0) parts.push(`(${pct.join(', ')})`)
    if (revenue.revenueYoY != null) parts.push(`revYoY ${formatCompactPct(revenue.revenueYoY)}`)
    if (revenue.source) parts.push(`source ${revenue.source}`)
    return parts.join(' ')
  }
  return signal.revenueYoY == null
    ? '月營收: 等待 canonical revenue 更新'
    : `月營收YoY: ${signal.revenueYoY >= 0 ? '+' : ''}${signal.revenueYoY}%`
}

function normalizeQuarterPeriod(value = '') {
  const text = normalizePromptText(value).replace(/-/g, '')
  const match = text.match(/^(\d{4})Q([1-4])$/i)
  return match ? `${match[1]}Q${match[2]}` : normalizePromptText(value)
}

function pickLatestQuarterlyRow(value = null) {
  if (Array.isArray(value)) return value.find((row) => row && typeof row === 'object') || null
  return value && typeof value === 'object' ? value : null
}

function normalizeQuarterlyFundamentalsSignal(value = null) {
  const source = pickLatestQuarterlyRow(value)
  if (!source) return null
  const eps = toNullableNumber(source.eps ?? source.EPS)
  const roe = toNullableNumber(source.roe ?? source.ROE ?? source.quarterlyRoe)
  const period = normalizeQuarterPeriod(source.period || source.quarter || source.date)
  const freshness = normalizePromptText(source.freshness)
  const publishWindow = normalizePromptText(source.publishWindow)
  const provenance =
    source.provenance && typeof source.provenance === 'object' ? source.provenance : null
  if (!period && eps == null && roe == null && !freshness && !publishWindow) return null
  return {
    period,
    eps,
    roe,
    freshness,
    publishWindow,
    provenance,
  }
}

const BALANCE_SHEET_CANONICAL_FIELDS = [
  'totalAssets',
  'totalLiabilities',
  'shareholderEquity',
  'debtRatio',
  'equityRatio',
]

function normalizeBalanceSheetSignal(value = null) {
  const row = pickLatestQuarterlyRow(value)
  if (!row) return null
  const totalAssets = toNullableNumber(row.totalAssets)
  const totalLiabilities = toNullableNumber(row.totalLiabilities)
  const shareholderEquity = toNullableNumber(row.shareholderEquity)
  const debtRatio = toNullableNumber(row.debtRatio)
  const equityRatio = toNullableNumber(row.equityRatio)
  const period = normalizeQuarterPeriod(row.period || row.quarter || row.date)
  const freshness = normalizePromptText(row.freshness)
  const publishWindow = normalizePromptText(row.publishWindow)
  const explicitMissingFields = Array.isArray(row.missingFields)
    ? row.missingFields.map((field) => normalizePromptText(field)).filter(Boolean)
    : []
  const missingFields =
    explicitMissingFields.length > 0
      ? explicitMissingFields
      : row.partial
        ? BALANCE_SHEET_CANONICAL_FIELDS.filter((field) => toNullableNumber(row[field]) == null)
        : []
  if (
    !period &&
    totalAssets == null &&
    totalLiabilities == null &&
    shareholderEquity == null &&
    debtRatio == null &&
    equityRatio == null &&
    !freshness &&
    !publishWindow
  ) {
    return null
  }
  return {
    period,
    totalAssets,
    totalLiabilities,
    shareholderEquity,
    debtRatio,
    equityRatio,
    freshness,
    publishWindow,
    partial: Boolean(row.partial || missingFields.length > 0),
    missingFields,
  }
}

function normalizeCashFlowSignal(value = null) {
  const row = pickLatestQuarterlyRow(value)
  if (!row) return null
  const operatingCF = toNullableNumber(row.operatingCF)
  const investingCF = toNullableNumber(row.investingCF)
  const financingCF = toNullableNumber(row.financingCF)
  const cashEndOfPeriod = toNullableNumber(row.cashEndOfPeriod)
  const period = normalizeQuarterPeriod(row.period || row.quarter || row.date)
  const freshness = normalizePromptText(row.freshness)
  const publishWindow = normalizePromptText(row.publishWindow)
  const explicitMissingFields = Array.isArray(row.missingFields)
    ? row.missingFields.map((field) => normalizePromptText(field)).filter(Boolean)
    : []
  const missingFields =
    explicitMissingFields.length > 0
      ? explicitMissingFields
      : row.partial
        ? ['operatingCF', 'investingCF', 'financingCF', 'cashEndOfPeriod'].filter(
            (field) => toNullableNumber(row[field]) == null
          )
        : []
  if (
    !period &&
    operatingCF == null &&
    investingCF == null &&
    financingCF == null &&
    cashEndOfPeriod == null &&
    !freshness &&
    !publishWindow
  ) {
    return null
  }
  return {
    period,
    operatingCF,
    investingCF,
    financingCF,
    cashEndOfPeriod,
    freshness,
    publishWindow,
    partial: Boolean(row.partial || missingFields.length > 0),
    missingFields,
  }
}

function inferQuarterPublishWindow(period = '') {
  const match = normalizeQuarterPeriod(period).match(/^(\d{4})Q([1-4])$/)
  if (!match) return ''
  const quarter = Number(match[2])
  if (quarter === 1) return '5/15'
  if (quarter === 2) return '8/14'
  if (quarter === 3) return '11/14'
  if (quarter === 4) return '3/31'
  return ''
}

function inferQuarterPublishDeadline(period = '') {
  const match = normalizeQuarterPeriod(period).match(/^(\d{4})Q([1-4])$/)
  if (!match) return null
  const year = Number(match[1])
  const quarter = Number(match[2])
  const dateLabel =
    quarter === 1
      ? `${year}-05-15`
      : quarter === 2
        ? `${year}-08-14`
        : quarter === 3
          ? `${year}-11-14`
          : quarter === 4
            ? `${year + 1}-03-31`
            : ''
  if (!dateLabel) return null
  return {
    dateLabel,
    windowLabel: inferQuarterPublishWindow(period),
    deadlineDate: new Date(`${dateLabel}T23:59:59+08:00`),
  }
}

function normalizeDateForComparison(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  const text = normalizePromptText(value)
  if (!text) return null
  const normalized = text.includes('T') ? text : `${text.replace(/\//g, '-')}T00:00:00+08:00`
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? null : date
}

function resolveQuarterPublishWindow(signal = null, fallback = '下一次法定季報窗口') {
  const publishWindow = normalizePromptText(signal?.publishWindow)
  if (publishWindow) return publishWindow
  const inferred = inferQuarterPublishWindow(signal?.period)
  if (inferred) return inferred
  return fallback
}

function formatQuarterlyUnavailable(label, signal = null, { now = new Date() } = {}) {
  const deadline = inferQuarterPublishDeadline(signal?.period)
  const nowDate = normalizeDateForComparison(now)
  if (
    deadline?.deadlineDate instanceof Date &&
    !Number.isNaN(deadline.deadlineDate.getTime()) &&
    nowDate &&
    nowDate > deadline.deadlineDate
  ) {
    return `${label} unpublished · 已過 ${deadline.dateLabel} 公布期限`
  }
  return `${label} unpublished · 期待 ${resolveQuarterPublishWindow(signal)} 公布`
}

function formatQuarterlyFundamentals(signal = {}, { now = new Date() } = {}) {
  const quarterly = normalizeQuarterlyFundamentalsSignal(signal.quarterlyFundamentals)
  if (!quarterly) return ''
  const roeProvenance =
    quarterly.provenance?.roe && typeof quarterly.provenance.roe === 'object'
      ? quarterly.provenance.roe
      : null
  const epsText = quarterly.eps != null ? `季EPS=${quarterly.eps}` : ''
  if (quarterly.roe == null && roeProvenance?.suppressedReason === 'period_mismatch') {
    const finQuarter = normalizePromptText(roeProvenance.finQuarter)
    const bsQuarter = normalizePromptText(roeProvenance.bsQuarter)
    const mismatchText =
      finQuarter && bsQuarter
        ? `（${finQuarter} 淨利 vs ${bsQuarter} 股東權益 季別不對齊）`
        : '（季別不對齊）'
    return [`季財務`, quarterly.period, epsText, `· ROE 不可計算${mismatchText}`]
      .filter(Boolean)
      .join(' ')
  }
  if (quarterly.roe == null && roeProvenance?.suppressedReason === 'missing_balance_sheet') {
    const finQuarter = normalizePromptText(roeProvenance.finQuarter)
    const missingText = finQuarter
      ? `（${finQuarter} 財報已公布 · 資產負債表未公布）`
      : '（財報已公布 · 資產負債表未公布）'
    return [`季財務`, quarterly.period, epsText, `· ROE 不可計算${missingText}`]
      .filter(Boolean)
      .join(' ')
  }
  if (quarterly.roe == null && roeProvenance?.suppressedReason === 'missing_net_income') {
    const finQuarter = normalizePromptText(roeProvenance.finQuarter)
    const missingText = finQuarter ? `（${finQuarter} 淨利欄缺）` : '（淨利欄缺）'
    return [`季財務`, quarterly.period, epsText, `· ROE 不可計算${missingText}`]
      .filter(Boolean)
      .join(' ')
  }
  if (quarterly.roe == null && roeProvenance?.suppressedReason === 'missing_equity') {
    const finQuarter = normalizePromptText(roeProvenance.finQuarter)
    const missingText = finQuarter
      ? `（${finQuarter} 資產負債表股東權益欄缺）`
      : '（資產負債表股東權益欄缺）'
    return [`季財務`, quarterly.period, epsText, `· ROE 不可計算${missingText}`]
      .filter(Boolean)
      .join(' ')
  }
  if (quarterly.roe == null && roeProvenance?.suppressedReason === 'nonpositive_equity') {
    const finQuarter = normalizePromptText(roeProvenance.finQuarter)
    const missingText = finQuarter ? `（${finQuarter} 股東權益為負）` : '（股東權益為負）'
    return [`季財務`, quarterly.period, epsText, `· ROE 不可計算${missingText}`]
      .filter(Boolean)
      .join(' ')
  }
  if (quarterly.eps == null && quarterly.roe == null) {
    return formatQuarterlyUnavailable('季財務', quarterly, { now })
  }
  const parts = []
  if (quarterly.eps != null) parts.push(`季EPS=${quarterly.eps}`)
  if (quarterly.roe != null) parts.push(`單季ROE=${quarterly.roe}%`)
  return [`季財務`, quarterly.period, parts.join(' ')].filter(Boolean).join(' ')
}

const BALANCE_SHEET_MISSING_LABELS = {
  totalAssets: '總資產',
  totalLiabilities: '總負債',
  shareholderEquity: '股東權益',
  debtRatio: '負債比',
  equityRatio: '股東權益比',
}

const CASH_FLOW_MISSING_LABELS = {
  operatingCF: '營業CF',
  investingCF: '投資CF',
  financingCF: '融資CF',
  cashEndOfPeriod: '期末現金',
}

function formatMissingFieldSuffix(missingFields = [], labels = {}) {
  const parts = (Array.isArray(missingFields) ? missingFields : [])
    .map((field) => labels[field] || '')
    .filter(Boolean)
  return parts.length > 0 ? `缺${parts.join('/')}` : ''
}

function formatBalanceSheetSummary(signal = {}, { now = new Date() } = {}) {
  const balanceSheet = normalizeBalanceSheetSignal(signal.balanceSheet)
  if (!balanceSheet) return ''
  if (
    balanceSheet.totalAssets == null &&
    balanceSheet.totalLiabilities == null &&
    balanceSheet.shareholderEquity == null &&
    balanceSheet.debtRatio == null &&
    balanceSheet.equityRatio == null
  ) {
    return formatQuarterlyUnavailable('資產負債表', balanceSheet, { now })
  }
  const parts = [
    balanceSheet.totalAssets == null
      ? ''
      : `總資產=${formatFinancialMagnitude(balanceSheet.totalAssets)}`,
    balanceSheet.shareholderEquity == null
      ? ''
      : `股東權益=${formatFinancialMagnitude(balanceSheet.shareholderEquity)}`,
    balanceSheet.totalLiabilities == null
      ? ''
      : `總負債=${formatFinancialMagnitude(balanceSheet.totalLiabilities)}`,
    balanceSheet.debtRatio == null ? '' : `負債比=${balanceSheet.debtRatio}%`,
    balanceSheet.equityRatio == null ? '' : `股東權益比=${balanceSheet.equityRatio}%`,
  ].filter(Boolean)
  const summary = [`資產負債表`, balanceSheet.period, parts.join(' ')].filter(Boolean).join(' ')
  const missingSuffix = formatMissingFieldSuffix(
    balanceSheet.partial ? balanceSheet.missingFields : [],
    BALANCE_SHEET_MISSING_LABELS
  )
  return [summary, missingSuffix].filter(Boolean).join(' · ')
}

function formatCashFlowSummary(signal = {}, { now = new Date() } = {}) {
  const cashFlow = normalizeCashFlowSignal(signal.cashFlow)
  if (!cashFlow) return ''
  if (
    cashFlow.operatingCF == null &&
    cashFlow.investingCF == null &&
    cashFlow.financingCF == null &&
    cashFlow.cashEndOfPeriod == null
  ) {
    return formatQuarterlyUnavailable('現金流量表', cashFlow, { now })
  }
  const parts = [
    cashFlow.operatingCF == null ? '' : `營業CF=${formatFinancialMagnitude(cashFlow.operatingCF)}`,
    cashFlow.investingCF == null ? '' : `投資CF=${formatFinancialMagnitude(cashFlow.investingCF)}`,
    cashFlow.financingCF == null ? '' : `融資CF=${formatFinancialMagnitude(cashFlow.financingCF)}`,
    cashFlow.cashEndOfPeriod == null
      ? ''
      : `期末現金=${formatFinancialMagnitude(cashFlow.cashEndOfPeriod)}`,
  ].filter(Boolean)
  const summary = [`現金流量表`, cashFlow.period, parts.join(' ')].filter(Boolean).join(' ')
  const missingSuffix = formatMissingFieldSuffix(
    cashFlow.partial ? cashFlow.missingFields : [],
    CASH_FLOW_MISSING_LABELS
  )
  return [summary, missingSuffix].filter(Boolean).join(' · ')
}

const HISTORICAL_ANALOGS_MAX_STOCKS = 3
const HISTORICAL_ANALOGS_PER_STOCK = 2

/**
 * Sprint 4 §2 R1 (Codex review) — the brief says
 *「per-stock top 2 × portfolio top 3 stocks」. Object.entries() order
 * isn't portfolio-weighted; pass `orderedCodes` (e.g. holdings sorted
 * by market value) so the analog cap actually reflects portfolio
 * importance. When `orderedCodes` is omitted, fall back to the original
 * Object.keys() order so existing callers keep working.
 */
export function formatHistoricalAnalogsForPrompt(analogsByCode = {}, { orderedCodes = [] } = {}) {
  const safeMap = analogsByCode && typeof analogsByCode === 'object' ? analogsByCode : {}
  const orderSource =
    Array.isArray(orderedCodes) && orderedCodes.length > 0 ? orderedCodes : Object.keys(safeMap)
  const seen = new Set()
  const entries = []
  for (const code of orderSource) {
    if (seen.has(code)) continue
    seen.add(code)
    const analogs = Array.isArray(safeMap[code])
      ? safeMap[code].slice(0, HISTORICAL_ANALOGS_PER_STOCK)
      : []
    if (analogs.length === 0) continue
    entries.push([code, analogs])
    if (entries.length >= HISTORICAL_ANALOGS_MAX_STOCKS) break
  }

  const sections = entries
    .map(([code, analogs]) => {
      const rows = analogs.map(
        (analog, index) =>
          `${index + 1}. ${code} ${analog.name} vs ${analog.period} analogue (${analog.thesis}) → outcome: ${analog.verdict}${analog.note ? ` | ${analog.note}` : ''}`
      )
      return rows.length > 0 ? rows.join('\n') : null
    })
    .filter(Boolean)
  return sections.length > 0 ? sections.join('\n') : ''
}

const RISK_STATUS_LABELS = Object.freeze({
  warning: '注意股',
  disposition: '處置股',
  measures: '變更交易',
})

function normalizeRiskStatusType(value = '') {
  const normalized = normalizePromptText(value).toLowerCase()
  if (normalized === 'warning' || normalized.includes('注意') || normalized.includes('警示')) {
    return 'warning'
  }
  if (
    normalized === 'disposition' ||
    normalized.includes('處置') ||
    normalized.includes('dispose')
  ) {
    return 'disposition'
  }
  if (
    normalized === 'measures' ||
    normalized.includes('變更') ||
    normalized.includes('分盤') ||
    normalized.includes('管理')
  ) {
    return 'measures'
  }
  return ''
}

function normalizeRiskStatusDossiers(input = []) {
  if (Array.isArray(input)) return input
  if (!input || typeof input !== 'object') return []
  if (normalizeRiskStatusType(input.type)) {
    return [
      {
        code: input.code || input.stockCode,
        name: input.name || input.displayName,
        risk: { active: [input] },
      },
    ]
  }
  return [input]
}

function resolveRiskStatusRows(dossier = {}) {
  const risk = dossier?.risk
  const finmindRisk = dossier?.finmind?.risk
  if (Array.isArray(risk?.active)) return risk.active
  if (Array.isArray(risk?.rows)) return risk.rows
  if (Array.isArray(risk?.data)) return risk.data
  if (Array.isArray(risk)) return risk
  if (Array.isArray(finmindRisk?.active)) return finmindRisk.active
  if (Array.isArray(finmindRisk?.rows)) return finmindRisk.rows
  if (Array.isArray(finmindRisk?.data)) return finmindRisk.data
  if (Array.isArray(finmindRisk)) return finmindRisk
  return []
}

function formatRiskDaysText(risk = {}, endDate = '') {
  const raw = risk?.daysRemaining
  const number = toNullableNumber(raw)
  if (number != null) return `剩 ${number} 天結束`
  return endDate ? '' : '（未訂結束日）'
}

export function formatRiskStatusForPrompt(dossiers = []) {
  const rows = normalizeRiskStatusDossiers(dossiers)
    .flatMap((dossier) => {
      const code = normalizePromptText(dossier?.code || dossier?.stockCode)
      const name = normalizePromptText(dossier?.name || dossier?.displayName || code)
      const active = resolveRiskStatusRows(dossier)
      if (!code || active.length === 0) return []

      return active
        .map((risk) => {
          const type = normalizeRiskStatusType(risk?.type)
          if (!type) return ''
          const startDate = normalizePromptText(risk?.startDate)
          const endDate = normalizePromptText(risk?.endDate)
          const reason = normalizePromptText(risk?.reason)
          const daysText = formatRiskDaysText(risk, endDate)
          const parts = [
            `- ${code} ${name}: ${RISK_STATUS_LABELS[type] || type}`,
            startDate ? `since ${startDate}` : '',
            endDate ? `until ${endDate}` : '',
            daysText,
            reason ? `reason: ${reason}` : '',
          ].filter(Boolean)
          return parts.join(' ')
        })
        .filter(Boolean)
    })
    .filter(Boolean)

  return rows.join('\n')
}

function normalizePromptText(value) {
  return String(value || '').trim()
}

const LEADER_DIMENSION_PROMPT_LABELS = {
  marketShare: 'market_share',
  profit: 'profit',
  revenue: 'revenue',
  moat: 'moat',
}

function resolveLeaderDimensionsForPrompt(entry = {}) {
  return (
    entry?.leaderDimensions ||
    entry?.framework?.leaderDimensions ||
    entry?.classification?.leaderDimensions ||
    entry?.stockMeta?.leaderDimensions ||
    entry?.meta?.leaderDimensions ||
    null
  )
}

function formatLeaderDimensionPromptLine(key, dimension = {}) {
  const label = LEADER_DIMENSION_PROMPT_LABELS[key] || key
  const evidence = normalizePromptText(dimension?.evidence) || '資料不足'
  return `  ${label}: ${evidence}`
}

export function formatLeaderDimensionsForPrompt(entries = []) {
  const rows = (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const dimensions = resolveLeaderDimensionsForPrompt(entry)
      const summary = summarizeLeaderDimensions(dimensions)
      if (!summary.hasDimensions || summary.strongCount < 2) return null

      const code = normalizePromptText(entry?.code || entry?.stockCode || entry?.symbol)
      if (!code) return null
      const name = normalizePromptText(entry?.name || entry?.stockName || entry?.title)
      const strengthLabel = summary.strength === 'full' ? 'full' : 'partial'
      const attrs = [`code="${code}"`, name ? `name="${name}"` : ''].filter(Boolean).join(' ')

      return [
        `<leader_dimensions ${attrs}>`,
        ...LEADER_DIMENSION_KEYS.map((key) =>
          formatLeaderDimensionPromptLine(key, dimensions?.[key])
        ),
        `  leader_strength: ${summary.strongCount}/4 (${strengthLabel})`,
        '</leader_dimensions>',
      ].join('\n')
    })
    .filter(Boolean)

  return rows.join('\n')
}

function formatCompactPct(value) {
  // ROOT (missing-price boundary): null = unknown, NOT 0% (Number(null)===0 is finite).
  if (value == null) return ''
  const rounded = roundForSignedDisplay(value, 2)
  if (rounded == null) return ''
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(2)}%`
}

function formatSignedRoundedLocale(value) {
  const rounded = roundForSignedDisplay(roundDecimal(value, 0), 0)
  if (rounded == null) return ''
  return `${rounded >= 0 ? '+' : ''}${rounded.toLocaleString()}`
}

function buildMarketSignalMap(taiwanMarketSignals) {
  const map = new Map()
  if (Array.isArray(taiwanMarketSignals)) {
    taiwanMarketSignals.forEach((signal) => {
      const code = normalizePromptText(signal?.code)
      if (!code) return
      const revenueText = formatCanonicalRevenueSignal(signal)
      const hasCanonicalRevenueText =
        revenueText && revenueText !== '月營收: 等待 canonical revenue 更新'
      const targetConsensusText = formatTargetConsensusSignal(signal?.targetConsensus)
      const valuationText = formatValuationEvidenceSignal(signal?.valuationPercentiles)
      const streakText = formatInstitutionalStreakSignal(signal?.institutionalStreak)
      const parts = [
        hasCanonicalRevenueText
          ? revenueText
          : signal?.revenueYoY == null
            ? ''
            : `revYoY ${formatCompactPct(signal.revenueYoY)}`,
        signal?.targetFreshnessDays == null ? '' : `target ${signal.targetFreshnessDays}d`,
        targetConsensusText ? `target ${targetConsensusText}` : '',
        valuationText ? `valuation ${valuationText}` : '',
        streakText ? `streak ${streakText}` : '',
        Array.isArray(signal?.eventWindow) && signal.eventWindow.length > 0
          ? `event ${signal.eventWindow.slice(0, 1).join(';')}`
          : '',
      ].filter(Boolean)
      if (parts.length > 0) map.set(code, parts.join(', '))
    })
    return map
  }

  String(taiwanMarketSignals || '')
    .split('\n')
    .forEach((line) => {
      const code = line.match(/\b\d{4,6}[A-Z]?\b/)?.[0]
      if (code) map.set(code, line.slice(0, 72))
    })
  return map
}

function buildStockSignalTargetLine(change, frameworkEntry, marketSignal, include) {
  const code = normalizePromptText(change?.code || change?.stockCode || change?.symbol)
  const name = normalizePromptText(change?.name || change?.stockName || change?.title || code)
  const type = normalizePromptText(
    change?.type || change?.kind || change?.instrumentType || 'stock'
  )
  const identity = `${code} ${name} type=${type}`.trim()
  const framework = frameworkEntry?.framework || frameworkEntry || {}
  const frameworkText = normalizePromptText(
    framework?.mode
      ? `${framework.mode}${framework.reason ? ` ${framework.reason}` : ''}`
      : frameworkEntry?.mode || frameworkEntry?.reason
  )
  const dataFreshnessFlags = [
    change?.dataFreshness,
    change?.freshness,
    change?.freshnessStatus,
    change?.fundamentalFreshness,
  ]
    .map(normalizePromptText)
    .filter(Boolean)
    .join(',')
  const missingPrice = isMissingPriceLike(change)
  const totalPctText =
    !missingPrice && include.totalPct
      ? formatCompactPct(roundReturnPctForDisplay(change?.totalPct, 2))
      : ''

  const optionalParts = [
    !missingPrice && formatCompactNumber(change?.price)
      ? `price ${formatCompactNumber(change.price)}`
      : '',
    !missingPrice && formatCompactPct(change?.changePct)
      ? `today ${formatCompactPct(change.changePct)}`
      : '',
    !missingPrice && include.todayPnl && formatCompactNumber(change?.todayPnl, '元')
      ? `todayPnl ${formatCompactNumber(change.todayPnl, '元')}`
      : '',
    totalPctText ? `total ${totalPctText}` : '',
    include.framework && frameworkText ? `framework ${frameworkText}` : '',
    dataFreshnessFlags ? `freshness ${dataFreshnessFlags}` : '',
    include.market && marketSignal ? `market ${marketSignal}` : '',
  ].filter(Boolean)

  return [identity, ...optionalParts].join(' | ')
}

function trimStockSignalTargetRows(rows, maxRowChars) {
  return rows.map((line) => {
    if (!Number.isFinite(maxRowChars) || line.length <= maxRowChars) return line
    const parts = line.split(' | ')
    const identity = parts[0] || line
    const retained = [identity]
    for (const part of parts.slice(1)) {
      const next = [...retained, part].join(' | ')
      if (next.length > maxRowChars) continue
      retained.push(part)
    }
    return retained.join(' | ')
  })
}

export function formatStockSignalTargets({
  changes = [],
  frameworksByStock = [],
  taiwanMarketSignals = [],
  maxChars = STOCK_SIGNAL_TARGET_DEFAULT_MAX_CHARS,
  maxRowChars = STOCK_SIGNAL_TARGET_DEFAULT_ROW_CHARS,
} = {}) {
  const targetRows = Array.isArray(changes) ? changes : []
  const frameworkMap = new Map(
    (Array.isArray(frameworksByStock) ? frameworksByStock : [])
      .map((entry) => [normalizePromptText(entry?.code || entry?.stockCode), entry])
      .filter(([code]) => code)
  )
  const marketSignalMap = buildMarketSignalMap(taiwanMarketSignals)
  const targetCodes = targetRows
    .map((change) => normalizePromptText(change?.code || change?.stockCode || change?.symbol))
    .filter(Boolean)

  const buildText = (include) =>
    trimStockSignalTargetRows(
      targetRows.map((change) => {
        const code = normalizePromptText(change?.code || change?.stockCode || change?.symbol)
        return buildStockSignalTargetLine(
          change,
          frameworkMap.get(code),
          marketSignalMap.get(code),
          include
        )
      }),
      maxRowChars
    ).join('\n')

  const include = {
    market: true,
    framework: true,
    totalPct: true,
    todayPnl: true,
  }
  const dropOrder = ['market', 'framework', 'totalPct', 'todayPnl']
  let text = buildText(include)
  for (const key of dropOrder) {
    if (!Number.isFinite(maxChars) || text.length <= maxChars) break
    include[key] = false
    text = buildText(include)
  }

  return {
    text: text || '無',
    targetCodes,
    meta: {
      targetCount: targetCodes.length,
      maxChars,
      maxRowChars,
      includedFields: Object.entries(include)
        .filter(([, enabled]) => enabled)
        .map(([key]) => key),
      overBudget: Number.isFinite(maxChars) ? text.length > maxChars : false,
    },
  }
}

export function isStockSignalsContractEnabled(
  env = typeof import.meta !== 'undefined' ? import.meta.env : undefined
) {
  return String(env?.VITE_ENABLE_STOCK_SIGNALS_CONTRACT ?? '1') !== '0'
}

export function getStockSignalsSource(
  env = typeof import.meta !== 'undefined' ? import.meta.env : undefined
) {
  return String(env?.VITE_DAILY_STOCK_SIGNALS_SOURCE || '')
    .trim()
    .toLowerCase() === 'proactive'
    ? 'proactive'
    : 'main'
}

export function buildBlindPredictionRequest({
  today = '',
  notesContext = '',
  brainContext = '',
  blindHoldingSummary = '目前沒有持股 dossier。',
  eventSummary = '',
}) {
  return {
    maxTokens: 900,
    allowThinking: false,
    untrustedSlices: buildUntrustedPromptSlices([
      ['portfolio_notes', notesContext],
      ['brain_context', brainContext],
      ['portfolio_holdings', blindHoldingSummary],
      ['tracking_events', eventSummary],
    ]),
    systemPrompt: applyAccuracyGatePrompt(BLIND_PREDICTION_SYSTEM_PROMPT, {
      sourceLabel: 'portfolio_holdings / tracking_events',
    }),
    userPrompt: applyAccuracyGatePrompt(
      [
        '<analysis_packet mode="blind_prediction">',
        wrapPromptSection('date', today, '未提供'),
        wrapPromptSection('portfolio_notes', notesContext),
        wrapPromptSection('brain_context', brainContext),
        wrapPromptSection('portfolio_holdings', blindHoldingSummary, '目前沒有持股 dossier。'),
        wrapPromptSection('tracking_events', eventSummary),
        '</analysis_packet>',
        '',
        '<instruction>',
        '請只根據 <portfolio_holdings> 與 <tracking_events> 判斷每檔持股今日方向。',
        '忽略不存在的即時漲跌資料；若證據不足，方向可選 flat 並降低 confidence。',
        '輸出純 JSON array，不要補充說明。',
        '</instruction>',
      ].join('\n'),
      {
        sourceLabel: 'portfolio_holdings / tracking_events',
      }
    ),
  }
}

export function buildDailyAnalysisRequest({
  today = '',
  prevReviewBlock = '',
  blindPredBlock = '',
  totalTodayPnl = 0,
  missingTodayPnlCount = 0,
  // SWEEP-41 (missing-price boundary): count of holdings with a REAL today P&L. When 0 (and
  // some are missing) every holding is unpriced today → today P&L is unknown, not +0. Kept
  // separate from `totalTodayPnl===0`, which a genuine all-flat day also satisfies.
  pricedTodayPnlCount = null,
  marketContext = '',
  notesContext = '',
  brainContext = '',
  revContext = '',
  holdingSummary = '目前沒有持股 dossier。',
  // 共用研究摘要——獨立成一段、獨立預算，不塞進 holdingSummary 內跟著每檔持股一起被
  // buildBudgetedHoldingSummary 依權重砍掉整檔（R2 breakage 3 同款教訓換了個入口：
  // 2026-09-13 R6 修，receipt 只記這裡真正送進 prompt 的 record_ids，不是 select 階段
  // 選中但後來被砍掉的）。
  sharedResearchContext = '',
  coverageContext = '',
  anomalySummary = '無',
  eventSummary = '',
  blindPredictions = null,
  predictionHitRate = '',
  taiwanMarketSignals = '',
  historicalAnalogs = '',
  riskStatusContext = '',
  crossPortfolioEvents = '',
  analysisFrameworkContext = '',
  leaderDimensionsContext = '',
  stockSignalTargets = '',
  stockSignalsContractEnabled = isStockSignalsContractEnabled(),
  stockSignalsSource = getStockSignalsSource(),
  concentrationRiskContext = '',
  accuracyDebriefContext = '',
}) {
  const stockSignalTargetsText = normalizePromptText(stockSignalTargets)
  const normalizedStockSignalsSource = stockSignalsSource === 'proactive' ? 'proactive' : 'main'
  const leaderDimensionsText = normalizePromptText(leaderDimensionsContext)
  const crossPortfolioEventsText = normalizePromptText(crossPortfolioEvents)
  const riskStatusText = normalizePromptText(riskStatusContext)
  const includeStockSignalsContract = Boolean(
    normalizedStockSignalsSource === 'main' &&
    stockSignalsContractEnabled &&
    stockSignalTargetsText &&
    stockSignalTargetsText !== '無'
  )
  const normalizedPredictionHitRate = String(predictionHitRate || '').trim()
  const hasScoredPredictionHitRate =
    Boolean(normalizedPredictionHitRate) && !/\/0$/.test(normalizedPredictionHitRate)
  const accuracyDebriefText = normalizePromptText(accuracyDebriefContext)
  const sharedResearchText = normalizePromptText(sharedResearchContext)
  const sourceParts = [
    'portfolio_holdings',
    'coverage_context',
    'tracking_events',
    'taiwan_market_signals',
    riskStatusText ? 'risk_status' : '',
    leaderDimensionsText ? 'leader_dimensions' : '',
    crossPortfolioEventsText ? 'cross_portfolio_events' : '',
    includeStockSignalsContract ? 'stock_signal_targets' : '',
    accuracyDebriefText ? 'accuracy_debrief' : '',
    sharedResearchText ? 'shared_research' : '',
  ].filter(Boolean)
  const safeBlindPredictions = Array.isArray(blindPredictions) ? blindPredictions : []
  const sourceLabel = sourceParts.join(' / ')
  return {
    maxTokens: 2200,
    allowThinking: false,
    untrustedSlices: buildUntrustedPromptSlices([
      ['analysis_framework', analysisFrameworkContext],
      ['leader_dimensions', leaderDimensionsText],
      ['previous_review', prevReviewBlock],
      ['blind_prediction_review', blindPredBlock],
      ['accuracy_debrief', accuracyDebriefText],
      ['market_context', marketContext],
      ['portfolio_notes', notesContext],
      ['brain_context', brainContext],
      ['reversal_watch', revContext],
      ['coverage_context', coverageContext],
      ['taiwan_market_signals', taiwanMarketSignals],
      ['risk_status', riskStatusText],
      ['stock_signal_targets', includeStockSignalsContract ? stockSignalTargetsText : ''],
      ['historical_analogs', historicalAnalogs],
      ['portfolio_holdings', holdingSummary],
      ['shared_research', sharedResearchText],
      ['concentration_risk', concentrationRiskContext],
      ['anomalies', anomalySummary],
      ['tracking_events', eventSummary],
      ['cross_portfolio_events', crossPortfolioEventsText],
    ]),
    systemPrompt: applyAccuracyGatePrompt(
      buildDailyAnalysisSystemPrompt({
        stockSignalsContractEnabled: includeStockSignalsContract,
      }),
      {
        sourceLabel,
      }
    ),
    userPrompt: applyAccuracyGatePrompt(
      [
        '<analysis_packet mode="daily_close">',
        wrapPromptSection('date', today, '未提供'),
        wrapPromptSection('analysis_framework', analysisFrameworkContext),
        leaderDimensionsText,
        wrapPromptSection('previous_review', prevReviewBlock),
        wrapPromptSection('blind_prediction_review', blindPredBlock),
        // Sprint 5 Phase 2 C1 — concrete past mistakes from the last 7
        // trading days. Companion to `blind_prediction_review` (which
        // covers yesterday's blind test) and `prediction_hit_rate`
        // (which is just X/Y). This section lists the SPECIFIC wrong
        // calls with date · event · stated impact · actual divergence
        // · AI's own reason note so the model can learn from concrete
        // mistakes, not from an abstract hit-rate number. Omitted
        // entirely when no wrong predictions in the window — per A3
        // tri-state contract pattern (absent != "all correct").
        // Sprint 5 Phase 2 C1 R1 (Codex review fix #2) — gate on normalized
        // `accuracyDebriefText` not raw `accuracyDebriefContext`, otherwise
        // a caller passing whitespace would inject `<accuracy_debrief>無
        // </accuracy_debrief>` while sourceLabel + instruction stayed
        // absent (violates "empty == absent" tri-state contract).
        accuracyDebriefText ? wrapPromptSection('accuracy_debrief', accuracyDebriefText) : '',
        wrapPromptSection(
          'today_performance',
          pricedTodayPnlCount === 0 && missingTodayPnlCount > 0
            ? `今日全部 ${missingTodayPnlCount} 檔持股皆無今日報價變動，持倉損益無法計算。`
            : `今日持倉損益: ${formatSignedRoundedLocale(totalTodayPnl)} 元${
                missingTodayPnlCount > 0 ? `（${missingTodayPnlCount} 檔今日無報價，未計入）` : ''
              }`
        ),
        wrapPromptSection('market_context', marketContext),
        wrapPromptSection('portfolio_notes', notesContext),
        wrapPromptSection('brain_context', brainContext),
        wrapPromptSection('reversal_watch', revContext),
        wrapPromptSection('coverage_context', coverageContext),
        wrapPromptSection('taiwan_market_signals', taiwanMarketSignals),
        riskStatusText ? wrapPromptSection('risk_status', riskStatusText) : '',
        includeStockSignalsContract
          ? wrapPromptSection('stock_signal_targets', stockSignalTargetsText)
          : '',
        historicalAnalogs ? wrapPromptSection('historical_analogs', historicalAnalogs) : '',
        wrapPromptSection('portfolio_holdings', holdingSummary, '目前沒有持股 dossier。'),
        sharedResearchText ? wrapPromptSection('shared_research', sharedResearchText) : '',
        concentrationRiskContext
          ? wrapPromptSection('concentration_risk', concentrationRiskContext)
          : '',
        wrapPromptSection('anomalies', anomalySummary || '無'),
        wrapPromptSection('tracking_events', eventSummary),
        crossPortfolioEventsText
          ? wrapPromptSection('cross_portfolio_events', crossPortfolioEventsText)
          : '',
        hasScoredPredictionHitRate
          ? wrapPromptSection('prediction_hit_rate', normalizedPredictionHitRate)
          : '',
        '</analysis_packet>',
        '',
        '<instruction>',
        safeBlindPredictions.length > 0
          ? '先對比 <blind_prediction_review> 與 <today_performance>，指出預測對錯與原因。'
          : '先讀 <portfolio_holdings> 的 thesis / targets / events / brain，再結合 <today_performance> 判斷，不要只看漲跌幅。',
        '把 <coverage_context> 當成跨持股一次性的供應鏈/主題補充，不要在每檔持股重複改寫整段供應鏈。',
        sharedResearchText
          ? '<shared_research> 是跨集數/跨面板的 sourced_research 記憶，僅供參考，不可自動當成即時行情或直接改判分數；引用時可標註它給的 record id。'
          : '',
        riskStatusText
          ? '將 <risk_status> 視為風險上下文與揭露標示；它不是買進/持有/賣出訊號，不可只因風險標示就直接改判 sell。'
          : '',
        accuracyDebriefText
          ? '若有 <accuracy_debrief>，請逐條檢視：這些是過去 7 個交易日的具體錯誤預測，必須在「## 🎯 明日觀察與操作建議」段落內至少援引 1-2 條，並具體寫出今天會如何避免重蹈覆轍（範例：「[#debrief:N] 5/15 投信買 + 外資賣的順風誤判，今天若再出現先標 🟡 中信心」，其中 N 必須替換成 <accuracy_debrief> 中真實存在的條目編號）。**援引時必須明確標註該條的 `[#debrief:N]` 編號**（N 來自 <accuracy_debrief> 中每條前綴），系統依此確認你確實納入過去誤判。禁止只用「我會持續學習」帶過、禁止只重述事件名稱卻不寫具體應對、禁止在範例性段落直接複製 `[#debrief:N]` 字面值。'
          : '',
        'A 級優先處理只選 1-3 檔，其餘持股一律用一句話快照。',
        '若資料 freshness 為 stale 或 missing，要直接標明資料狀態與檢查點；不要寫「AI 不確定」「無法判斷」「缺X資料」。',
        '只挑 1-3 個與今日走勢真正有因果關聯的事件。',
        '所有操作建議都要有具體數字、等待條件與「如果我錯了」的原因。',
        includeStockSignalsContract
          ? `STOCK_SIGNALS 必須覆蓋 <stock_signal_targets> 的每一個 code，signal 只能是：${STOCK_SIGNAL_LABELS.join(' / ')}。`
          : '',
        includeStockSignalsContract
          ? '最後 structured JSON blocks 的輸出順序必須固定：EVENT_ASSESSMENTS → STOCK_SIGNALS。'
          : '必須先寫完整的中文分析評論，最後才能附上 EVENT_ASSESSMENTS JSON block。',
        includeStockSignalsContract
          ? '必須先寫完整的中文分析評論，最後才能附上 EVENT_ASSESSMENTS 與 STOCK_SIGNALS JSON blocks。'
          : '',
        '</instruction>',
      ]
        .filter((line) => line !== '')
        .join('\n'),
      {
        sourceLabel,
      }
    ),
  }
}

export function buildFallbackBrainUpdateRequest({
  aiInsight = '',
  strategyBrain = null,
  hits = 0,
  total = 0,
  totalTodayPnl = 0,
  missingTodayPnlCount = 0,
  // SWEEP-41: same all-unpriced-today honesty as the main prompt (see buildDailyAnalysisRequest).
  pricedTodayPnlCount = null,
}) {
  const totalTodayPnlText = formatSignedRoundedLocale(totalTodayPnl)
  const todayPnlLine =
    pricedTodayPnlCount === 0 && missingTodayPnlCount > 0
      ? `今日損益：全部 ${missingTodayPnlCount} 檔持股皆無今日報價變動，無法計算`
      : `今日損益：${totalTodayPnlText} 元${
          missingTodayPnlCount > 0 ? `（${missingTodayPnlCount} 檔今日無報價，未計入）` : ''
        }`
  return {
    maxTokens: 2600,
    allowThinking: false,
    untrustedSlices: buildUntrustedPromptSlices([
      ['daily_analysis', aiInsight],
      ['strategy_brain', JSON.stringify(strategyBrain || {})],
    ]),
    systemPrompt: applyAccuracyGatePrompt(FALLBACK_BRAIN_UPDATE_SYSTEM_PROMPT, {
      sourceLabel: '今日分析 / 現有策略大腦 / 命中率 / 今日損益',
    }),
    userPrompt: applyAccuracyGatePrompt(
      `今日分析：
${aiInsight}

現有策略大腦：
${JSON.stringify(strategyBrain || { rules: [], lessons: [], commonMistakes: [], stats: {} })}

${total > 0 ? `預測命中率：${hits}/${total}\n` : ''}${todayPnlLine}

請更新策略大腦，保留有效的舊規則，加入今日新教訓。`,
      {
        sourceLabel: '今日分析 / 現有策略大腦 / 命中率 / 今日損益',
      }
    ),
  }
}

export function calculatePredictionScores(blindPredictions = [], changes = []) {
  if (!Array.isArray(blindPredictions) || blindPredictions.length === 0) return null

  const details = blindPredictions
    .map((prediction) => {
      const actual = changes.find((change) => change.code === prediction.code)
      // null-guard (no-missing-as-zero): a holding whose daily delta is unavailable now
      // has changePct === null. Scoring a prediction against missing actual data would
      // fake a 'flat' actual direction (null > 0.5 / null < -0.5 are both false) and a
      // Math.abs(null)=0 "perfect" error — a fabricated correct call. Skip the unscoreable.
      if (!actual || actual.changePct == null) return null
      const actualDirection =
        actual.changePct > 0.5 ? 'up' : actual.changePct < -0.5 ? 'down' : 'flat'
      const predicted = prediction.direction
      const correct = predicted === actualDirection
      const dirScore = correct
        ? 1
        : predicted === 'flat' && Math.abs(actual.changePct) > 1
          ? -0.5
          : predicted !== actualDirection
            ? -1
            : 0

      return {
        code: prediction.code,
        name: prediction.name || actual.name,
        predicted,
        actual: actualDirection,
        actualPct: actual.changePct,
        confidence: prediction.confidence || 5,
        correct,
        dirScore,
        error: Math.abs(actual.changePct),
      }
    })
    .filter(Boolean)

  const correctCount = details.filter((detail) => detail.correct).length
  const accuracy = details.length > 0 ? correctCount / details.length : null
  const weightedScore = details.reduce(
    (sum, detail) => sum + detail.dirScore * (detail.confidence / 10),
    0
  )

  return { details, accuracy, correctCount, total: details.length, weightedScore }
}

function extractSectionBody(displayText = '', headingPattern) {
  const rawText = String(displayText || '').trim()
  if (!rawText) return ''
  const match = rawText.match(headingPattern)
  return String(match?.[1] || '').trim()
}

function normalizeTomorrowLine(value = '') {
  return String(value || '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^\d+\.\s*/, '')
    .replace(/^[（(]?\d+[）)]\s*/, '')
    .trim()
}

function appendTomorrowCardItem(target, line) {
  const normalized = normalizeTomorrowLine(line)
  if (!normalized) return
  target.push(normalized)
}

export function extractTomorrowActionCard(displayText = '') {
  const sectionBody = extractSectionBody(
    displayText,
    /##\s*(?:🎯\s*)?明日觀察與操作建議\s*([\s\S]*?)(?:\n##\s|\n#\s|$)/i
  )
  if (!sectionBody) return null

  const immediateActions = []
  const watchlist = []
  const notes = []
  let bucket = 'immediate'
  let lastBucket = 'immediate'

  for (const rawLine of sectionBody.split('\n')) {
    const line = String(rawLine || '').trim()
    if (!line) continue

    if (/^明日立即執行/.test(line) || /^立即執行/.test(line)) {
      bucket = 'immediate'
      // Sprint 4 §3 R1 (Codex review): reset lastBucket when the bucket
      // marker switches so a「如果我錯了」 clause after the switch can't
      // cascade into the previous bucket's last entry.
      lastBucket = 'immediate'
      continue
    }
    if (/^觀察清單/.test(line) || /^觀察重點/.test(line) || /^等待條件/.test(line)) {
      bucket = 'watch'
      lastBucket = 'watch'
      continue
    }

    const normalized = normalizeTomorrowLine(line)
    if (!normalized) continue

    const isListLine = /^[-*•]/.test(line) || /^\d+\./.test(line) || /^[（(]?\d+[）)]/.test(line)

    // Sprint 4 §3 R1 (Codex review): a「如果我錯了」 line cascades into
    // the previous bucket entry ONLY when it's a continuation (no list
    // marker). When the line itself is a numbered observation that
    // happens to contain「如果我錯了」 inline, treat it as a new entry
    // belonging to the current bucket.
    if (normalized.includes('如果我錯了') && !isListLine) {
      if (bucket === 'watch' && watchlist.length > 0) {
        watchlist[watchlist.length - 1] = `${watchlist[watchlist.length - 1]}；${normalized}`
        continue
      }
      if (bucket === 'immediate' && immediateActions.length > 0) {
        immediateActions[immediateActions.length - 1] = `${
          immediateActions[immediateActions.length - 1]
        }；${normalized}`
        continue
      }
    }
    if (isListLine) {
      if (bucket === 'watch') {
        appendTomorrowCardItem(watchlist, line)
        lastBucket = 'watch'
      } else {
        appendTomorrowCardItem(immediateActions, line)
        lastBucket = 'immediate'
      }
      continue
    }

    if (bucket === 'watch') {
      appendTomorrowCardItem(watchlist, line)
      lastBucket = 'watch'
      continue
    }

    if (immediateActions.length < 3) {
      appendTomorrowCardItem(immediateActions, line)
      lastBucket = 'immediate'
      continue
    }

    notes.push(normalized)
  }

  if (immediateActions.length === 0 && watchlist.length === 0 && notes.length === 0) {
    return null
  }

  return {
    title: '明日動作卡',
    summary: notes[0] || '',
    immediateActions: immediateActions.slice(0, 3),
    watchlist: watchlist.slice(0, 3),
    notes: notes.slice(0, 2),
    sourceSection: sectionBody,
  }
}

function trimReportText(value = '', limit = Infinity) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  if (!Number.isFinite(limit) || limit <= 0 || text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function normalizeInjectedKnowledgeItemsForReport(items = []) {
  const seen = new Set()
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const id = trimReportText(item.id)
      const title = trimReportText(item.title)
      if (!id || !title || seen.has(id)) return null
      seen.add(id)
      return {
        id,
        title,
        body: trimReportText(item.body, REPORT_KNOWLEDGE_ITEM_BODY_MAX_CHARS),
        sourceTag: trimReportText(item.sourceTag || item.source || '知識庫', 40) || '知識庫',
      }
    })
    .filter(Boolean)
}

function normalizeCrossPortfolioEventsForReport(events = []) {
  return (Array.isArray(events) ? events : [])
    .map((event) => {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return null
      const eventId = trimReportText(event.eventId || event.id || event.dedupKey)
      const eventLabel = trimReportText(event.eventLabel || event.label || event.title, 120)
      const dedupKey = trimReportText(event.dedupKey || eventId)
      const portfolios = (Array.isArray(event.portfolios) ? event.portfolios : [])
        .map((portfolio) => {
          const id = trimReportText(portfolio?.id || portfolio?.key || portfolio?.portfolioId)
          const name = trimReportText(portfolio?.name || portfolio?.label || id, 40)
          if (!id) return null
          return {
            id,
            name: name || id,
            sharedStockCodes: Array.from(
              new Set(
                (Array.isArray(portfolio?.sharedStockCodes) ? portfolio.sharedStockCodes : [])
                  .map((code) => trimReportText(code, 12).toUpperCase())
                  .filter(Boolean)
              )
            ),
          }
        })
        .filter(Boolean)
      if (!eventId || !eventLabel || portfolios.length === 0) return null
      return {
        eventId,
        eventLabel,
        portfolios,
        dedupKey: dedupKey || eventId,
      }
    })
    .filter(Boolean)
}

export function buildDailyReport({
  today = '',
  totalTodayPnl = 0,
  missingTodayPnlCount = 0,
  pricedTodayPnlCount = null,
  changes = [],
  anomalies = [],
  eventCorrelations = [],
  needsReview = [],
  aiInsight = null,
  aiError = null,
  eventAssessments = [],
  blindPredictions = [],
  predictionScores = null,
  brainAudit = null,
  injectedKnowledgeIds = [],
  injectedKnowledgeItems = [],
  promptEvents = [],
  crossPortfolioEvents = [],
  finmindDataCount = 0,
  analysisStage = 't0-preliminary',
  analysisStageLabel = '收盤快版',
  analysisStatus = null,
  analysisVersion = 1,
  rerunReason = null,
  finmindConfirmation = null,
  ritualMode = null,
  tomorrowActionCard = null,
  stockBreakdownRows = [],
  stockSignalMeta = null,
  analysisTrace = null,
  retryCount = 0,
  lastRetryAt = null,
  retryable = null,
  stockSignalBatchTraces = /** @type {Array<any> | null} */ (null),
  // Sprint 5 Phase 2 C1 R1 (Codex review fix #3) — optional compliance
  // audit so saved reports carry a structured signal when the AI ignored
  // the <accuracy_debrief> citation instruction.
  accuracyDebriefAudit = /** @type {ReturnType<typeof auditAccuracyDebriefCompliance> | null} */ (
    null
  ),
}) {
  const resolvedAnalysisStatus = normalizeAnalysisStatus(
    analysisStatus,
    inferAnalysisStatus({ aiInsight, aiError, stockSignalMeta })
  )
  const resolvedRetryCount = clampRetryCount(retryCount)
  const resolvedRetryable =
    typeof retryable === 'boolean'
      ? retryable
      : resolvedAnalysisStatus === 'failed' && resolvedRetryCount < MAX_AUTO_RETRY_COUNT
  const resolvedAnalysisTrace = withAiInsightQualityWarnings(analysisTrace, aiInsight, {
    changes,
    stockBreakdownRows,
  })
  return {
    id: Date.now(),
    date: today,
    time: formatTaipeiClockHHMM(),
    // Gap 2: keep the saved report contract scalar. Completeness metadata lives in
    // sibling fields so prompt/report consumers never receive an aggregate object.
    totalTodayPnl: parseTodayPnl(totalTodayPnl),
    missingTodayPnlCount: toNullableNumber(missingTodayPnlCount) ?? 0,
    pricedTodayPnlCount: toNullableNumber(pricedTodayPnlCount),
    changes,
    anomalies,
    eventCorrelations,
    needsReview,
    aiInsight,
    aiError,
    eventAssessments,
    blindPredictions,
    predictionScores,
    brainAudit,
    injectedKnowledgeIds: Array.isArray(injectedKnowledgeIds)
      ? Array.from(new Set(injectedKnowledgeIds.filter(Boolean)))
      : [],
    injectedKnowledgeItems: normalizeInjectedKnowledgeItemsForReport(injectedKnowledgeItems),
    // What the news page may call "used": the events in the prompt, only when the AI answered it.
    promptNewsKeys: aiInsight ? Array.from(new Set(promptEvents.map(getDailyPromptNewsKey))) : [],
    crossPortfolioEvents: normalizeCrossPortfolioEventsForReport(crossPortfolioEvents),
    finmindDataCount,
    analysisStage,
    analysisStageLabel,
    analysisStatus: resolvedAnalysisStatus,
    dataStage: analysisStage,
    retryCount: resolvedRetryCount,
    lastRetryAt: toNullableNumber(lastRetryAt),
    retryable: resolvedRetryable,
    analysisVersion: Number(analysisVersion) || 1,
    rerunReason: rerunReason || null,
    finmindConfirmation:
      finmindConfirmation && typeof finmindConfirmation === 'object' ? finmindConfirmation : null,
    ritualMode: ritualMode && typeof ritualMode === 'object' ? ritualMode : null,
    tomorrowActionCard:
      tomorrowActionCard && typeof tomorrowActionCard === 'object' ? tomorrowActionCard : null,
    stockBreakdownRows: Array.isArray(stockBreakdownRows) ? stockBreakdownRows : [],
    accuracyDebriefAudit:
      accuracyDebriefAudit && typeof accuracyDebriefAudit === 'object'
        ? accuracyDebriefAudit
        : null,
    stockSignalBatchTraces: Array.isArray(stockSignalBatchTraces)
      ? stockSignalBatchTraces.slice(0, 8).map((trace) => ({
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          batchIndex: Number(trace?.batchIndex) || 0,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          attempt: Number(trace?.attempt) || 0,
          splitFromBatchIndex:
            // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
            trace?.splitFromBatchIndex == null ? null : Number(trace.splitFromBatchIndex) || 0,
          targetCodes: Array.isArray(trace?.targetCodes)
            ? trace.targetCodes.map((code) => String(code || '')).slice(0, 25)
            : [],
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          rawLength: Number(trace?.rawLength) || 0,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          rawSafeLength: Number(trace?.rawSafeLength ?? trace?.rawLength) || 0,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          durationMs: Number(trace?.durationMs) || 0,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          timeoutMs: Number(trace?.timeoutMs) || 0,
          endpointClass: trace?.endpointClass === 'streaming' ? 'streaming' : 'sync',
          mode: 'repair-batch',
          model: trace?.model ? String(trace.model).slice(0, 80) : '',
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          firstDeltaMs: Number(trace?.firstDeltaMs) || 0,
          errorClass: trace?.errorClass ? String(trace.errorClass).slice(0, 40) : null,
          errorMessage: trace?.errorMessage ? String(trace.errorMessage).slice(0, 160) : null,
          hasStockSignalsHeading: Boolean(trace?.hasStockSignalsHeading),
          hasJsonFence: Boolean(trace?.hasJsonFence),
          parseError: trace?.parseError ? String(trace.parseError).slice(0, 80) : null,
          reason: trace?.reason ? String(trace.reason).slice(0, 80) : null,
        }))
      : null,
    stockSignalMeta:
      stockSignalMeta && typeof stockSignalMeta === 'object'
        ? normalizeStockSignalMetaForReport(stockSignalMeta)
        : null,
    analysisTrace:
      resolvedAnalysisTrace && typeof resolvedAnalysisTrace === 'object'
        ? normalizeAnalysisTraceForReport(resolvedAnalysisTrace)
        : null,
  }
}

function normalizeTraceNumber(value, fallback = 0) {
  const number = toNullableNumber(value)
  return number == null ? fallback : Math.max(0, Math.round(number))
}

function normalizeTraceDecimal(value, fallback = null) {
  return toNullableNumber(value) ?? fallback
}

function normalizeTraceCount(value, fallback = 0) {
  if (Array.isArray(value)) return normalizeTraceCodeList(value).length
  return normalizeTraceNumber(value, fallback)
}

function normalizeTraceCodeList(value = []) {
  return Array.isArray(value)
    ? value
        .map((code) => String(code || '').trim())
        .filter(Boolean)
        .slice(0, 64)
    : []
}

function normalizeTraceQualityWarningEntry(warning) {
  if (typeof warning === 'string') {
    const text = warning.trim()
    return text ? text.slice(0, 180) : null
  }
  if (!warning || typeof warning !== 'object' || Array.isArray(warning)) return null
  const hits = Array.isArray(warning.hits)
    ? Array.from(new Set(warning.hits.map((hit) => normalizePromptText(hit)).filter(Boolean)))
        .slice(0, 8)
        .map((hit) => hit.slice(0, 80))
    : []
  if (hits.length === 0) return null
  const rawLine = toNullableNumber(warning.line)
  const line = rawLine == null ? null : Math.max(1, Math.round(rawLine))
  const code = normalizePromptText(warning.code || warning.stockCode || warning.symbol).slice(0, 16)
  const source = normalizePromptText(warning.source).slice(0, 24)
  return {
    ...(source ? { source } : {}),
    ...(line ? { line } : {}),
    ...(code ? { code } : {}),
    hits,
  }
}

function getTraceQualityWarningKey(warning) {
  if (typeof warning === 'string') return `text:${warning}`
  return `source:${warning.source || ''}:line:${warning.line || ''}:code:${warning.code || ''}:hits:${warning.hits.join('|')}`
}

function normalizeTraceQualityWarnings(value = []) {
  if (!Array.isArray(value)) return []
  const warnings = []
  const seen = new Set()
  for (const warning of value) {
    const normalized = normalizeTraceQualityWarningEntry(warning)
    if (!normalized) continue
    const key = getTraceQualityWarningKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    warnings.push(normalized)
    if (warnings.length >= 12) break
  }
  return warnings
}

function normalizeOptionalTraceNumber(value) {
  const number = toNullableNumber(value)
  return number == null ? undefined : Math.max(0, Math.round(number))
}

function normalizeTraceTiming(value = {}) {
  if (!value || typeof value !== 'object') return null
  const startMs = normalizeOptionalTraceNumber(value.startMs)
  const endMs = normalizeOptionalTraceNumber(value.endMs)
  const ms = normalizeOptionalTraceNumber(value.ms)
  if (startMs == null && endMs == null && ms == null) return null
  return {
    ...(startMs == null ? {} : { startMs }),
    ...(endMs == null ? {} : { endMs }),
    ms: ms == null ? Math.max(0, (endMs || 0) - (startMs || 0)) : ms,
  }
}

function getInstrumentCode(row) {
  return normalizePromptText(row?.code || row?.stockCode || row?.symbol || row?.ticker)
}

function getInstrumentType(row) {
  return normalizePromptText(row?.instrumentType || row?.type || row?.assetClass || row?.kind)
}

function getInstrumentName(row) {
  return normalizePromptText(row?.name || row?.stockName || row?.title)
}

function buildCodeTypeMap(changes = [], stockBreakdownRows = []) {
  const map = new Map()
  const addRow = (row) => {
    const code = getInstrumentCode(row)
    if (!code) return
    const type = getInstrumentType(row)
    if (type) map.set(code, type)
  }
  for (const row of Array.isArray(changes) ? changes : []) addRow(row)
  for (const row of Array.isArray(stockBreakdownRows) ? stockBreakdownRows : []) addRow(row)
  return map
}

function buildAiInsightInstrumentContext(changes = [], stockBreakdownRows = []) {
  const codeTypeMap = buildCodeTypeMap(changes, stockBreakdownRows)
  const nameEntries = []
  const seenNames = new Set()
  const addRow = (row) => {
    const code = getInstrumentCode(row)
    const name = getInstrumentName(row)
    if (!code || !name || seenNames.has(name)) return
    seenNames.add(name)
    nameEntries.push({ name, code })
  }
  for (const row of Array.isArray(changes) ? changes : []) addRow(row)
  for (const row of Array.isArray(stockBreakdownRows) ? stockBreakdownRows : []) addRow(row)
  nameEntries.sort((a, b) => b.name.length - a.name.length)
  return { codeTypeMap, nameEntries }
}

function resolveAiInsightLineCode(line, nameEntries = []) {
  const codeMatch = String(line || '').match(/\b(\d{4,6}[A-Z]?)\b/u)
  if (codeMatch) return codeMatch[1]
  const text = String(line || '')
  const nameHit = nameEntries.find((entry) => entry.name && text.includes(entry.name))
  return nameHit?.code || null
}

function detectAiInsightForbiddenProse(aiInsight = '', context = {}) {
  const warnings = []
  const { codeTypeMap, nameEntries } = buildAiInsightInstrumentContext(
    context?.changes,
    context?.stockBreakdownRows
  )
  let activeCode = null
  String(aiInsight || '')
    .split(/\r?\n/u)
    .forEach((line, index) => {
      const text = normalizePromptText(line)
      if (!text) return
      const matchedCode = resolveAiInsightLineCode(line, nameEntries)
      if (matchedCode) activeCode = matchedCode
      const code = matchedCode || activeCode
      const instrumentType = code ? codeTypeMap.get(code) || '' : ''
      if (instrumentType === '權證') return
      const hits = detectForbiddenProse(text, instrumentType)
      if (hits.length) {
        warnings.push({
          line: index + 1,
          ...(code ? { code } : {}),
          hits,
        })
      }
    })
  return normalizeTraceQualityWarnings(warnings)
}

function normalizeRowQualityWarningHits(value) {
  const rawWarnings = Array.isArray(value) ? value : value ? [value] : []
  const hits = []
  const seen = new Set()
  for (const rawWarning of rawWarnings) {
    if (rawWarning && typeof rawWarning === 'object' && !Array.isArray(rawWarning)) {
      for (const hit of normalizeRowQualityWarningHits(
        rawWarning.hits ||
          rawWarning.hit ||
          rawWarning.message ||
          rawWarning.text ||
          rawWarning.label
      )) {
        if (seen.has(hit)) continue
        seen.add(hit)
        hits.push(hit)
      }
      continue
    }
    const text = normalizePromptText(rawWarning)
    if (!text) continue
    const hitText = text.replace(/^verdict (?:contains|sanitized) forbidden phrases:\s*/iu, '')
    for (const hit of hitText.split(/\s*,\s*/u)) {
      const normalized = normalizePromptText(hit)
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      hits.push(normalized)
    }
  }
  return hits.slice(0, 8)
}

function detectRowLevelQualityWarnings(stockBreakdownRows = []) {
  const warnings = []
  for (const row of Array.isArray(stockBreakdownRows) ? stockBreakdownRows : []) {
    const hits = normalizeRowQualityWarningHits([row?.qualityWarning, row?.qualityWarnings].flat())
    if (hits.length === 0) continue
    const code = getInstrumentCode(row)
    warnings.push({
      source: 'verdict',
      ...(code ? { code } : {}),
      hits,
    })
  }
  return normalizeTraceQualityWarnings(warnings)
}

export function withAiInsightQualityWarnings(analysisTrace, aiInsight = '', context = {}) {
  const newWarnings = normalizeTraceQualityWarnings([
    ...detectAiInsightForbiddenProse(aiInsight, context),
    ...detectRowLevelQualityWarnings(context?.stockBreakdownRows),
  ])
  if (newWarnings.length === 0) return analysisTrace
  const base = analysisTrace && typeof analysisTrace === 'object' ? analysisTrace : {}
  const steps = base.steps && typeof base.steps === 'object' ? base.steps : {}
  const warnings = normalizeTraceQualityWarnings([
    ...normalizeTraceQualityWarnings(steps.qualityWarnings),
    ...newWarnings,
  ])
  base.steps = {
    ...steps,
    qualityWarnings: warnings,
  }
  return base
}

function normalizeEndpointClass(value = '') {
  return value === 'streaming' ? 'streaming' : 'sync'
}

function normalizeAiCallMode(value = '', fallback = 'primary') {
  return value === 'repair-batch'
    ? 'repair-batch'
    : fallback === 'repair-batch'
      ? fallback
      : 'primary'
}

function normalizeAnalysisCallTrace(value = null, fallbackMode = 'primary') {
  if (!value || typeof value !== 'object') return null
  const targetCodes = Array.isArray(value.targetCodes)
    ? value.targetCodes
        .map((code) => String(code || '').trim())
        .filter(Boolean)
        .slice(0, 25)
    : []
  return {
    model: value.model ? String(value.model).slice(0, 80) : '',
    endpointClass: normalizeEndpointClass(value.endpointClass),
    mode: normalizeAiCallMode(value.mode, fallbackMode),
    durationMs: normalizeTraceNumber(value.durationMs),
    timeoutMs: normalizeTraceNumber(value.timeoutMs),
    firstDeltaMs: normalizeTraceNumber(value.firstDeltaMs),
    errorClass: value.errorClass ? String(value.errorClass).slice(0, 40) : null,
    rawSafeLength: normalizeTraceNumber(value.rawSafeLength ?? value.rawLength),
    ...(value.errorMessage ? { errorMessage: String(value.errorMessage).slice(0, 160) } : {}),
    ...(value.batchIndex == null ? {} : { batchIndex: normalizeTraceNumber(value.batchIndex) }),
    ...(value.attempt == null ? {} : { attempt: normalizeTraceNumber(value.attempt) }),
    ...(value.splitFromBatchIndex == null
      ? {}
      : { splitFromBatchIndex: normalizeTraceNumber(value.splitFromBatchIndex) }),
    ...(targetCodes.length > 0 ? { targetCodes } : {}),
  }
}

function normalizeFinmindCoverage(value = null) {
  if (!value || typeof value !== 'object') return null
  const coverage = value.coverage
  if (!coverage || typeof coverage !== 'object') {
    const entries = Object.entries(value).filter(
      ([, stats]) => stats && typeof stats === 'object' && !Array.isArray(stats)
    )
    if (entries.length === 0) return null
    return Object.fromEntries(
      entries.map(([key, stats = {}]) => [
        key,
        {
          ok: normalizeTraceNumber(stats.ok),
          failed: normalizeTraceNumber(stats.failed ?? stats.errorCount),
          errorCount: normalizeTraceNumber(stats.errorCount ?? stats.failed),
          rowCount: normalizeTraceNumber(stats.rowCount),
        },
      ])
    )
  }

  return {
    requested: Array.isArray(value.requested)
      ? value.requested.map((code) => String(code || '').trim()).filter(Boolean)
      : [],
    missing: Array.isArray(value.missing)
      ? value.missing.map((code) => String(code || '').trim()).filter(Boolean)
      : [],
    coverage: Object.fromEntries(
      Object.entries(coverage).map(([key, stats = {}]) => [
        key,
        {
          hit: normalizeTraceNumber(stats.hit),
          miss: normalizeTraceNumber(stats.miss),
        },
      ])
    ),
  }
}

function normalizeMonthlyAvailabilityCoverage(value = null) {
  if (!value || typeof value !== 'object') return null
  const out = {
    timedOut: Boolean(value.timedOut),
    timedOutCount: normalizeTraceNumber(value.timedOutCount),
    timedOutCodes: normalizeTraceCodeList(value.timedOutCodes),
    _envelopeTimedOut: normalizeTraceNumber(value._envelopeTimedOut),
    _envelopeTimedOutCodes: normalizeTraceCodeList(value._envelopeTimedOutCodes),
  }
  for (const key of FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS) {
    const stats = value[key] && typeof value[key] === 'object' ? value[key] : {}
    out[key] = {
      ok: normalizeTraceNumber(stats.ok),
      failed: normalizeTraceNumber(stats.failed),
      rowCount: normalizeTraceNumber(stats.rowCount),
      timedOutCount: normalizeTraceNumber(stats.timedOutCount),
      timedOutCodes: normalizeTraceCodeList(stats.timedOutCodes),
      latestDateByCode: normalizeLabelMap(stats.latestDateByCode, 50),
      latestQuarterByCode: normalizeLabelMap(stats.latestQuarterByCode, 50),
    }
  }
  return out
}

function normalizeLabelMap(value, cap = 50) {
  if (!value || typeof value !== 'object') return undefined
  const entries = Object.entries(value)
    .filter(([key, label]) => key && typeof label === 'string' && label)
    .slice(0, cap)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function normalizeFinmindHydrationTrace(value = null) {
  if (!value || typeof value !== 'object') return null
  const timing = normalizeTraceTiming(value)
  const hasStats =
    value.datasets ||
    value.monthlyAvailability ||
    value.requestedCodes != null ||
    value.missingCodes != null ||
    value.timedOut != null ||
    value.timedOutCount != null ||
    value.timedOutCodes != null
  if (!timing && !hasStats) return null
  return {
    ...(timing || {}),
    requestedCodes: normalizeTraceCount(value.requestedCodes),
    missingCodes: normalizeTraceCount(value.missingCodes),
    timedOut: Boolean(value.timedOut),
    timedOutCount: normalizeTraceNumber(value.timedOutCount),
    timedOutCodes: normalizeTraceCodeList(value.timedOutCodes),
    datasets: normalizeFinmindCoverage(value.datasets),
    ...(value.monthlyAvailability
      ? { monthlyAvailability: normalizeMonthlyAvailabilityCoverage(value.monthlyAvailability) }
      : {}),
  }
}

function normalizeMetricDiagnosticProvenance(...candidates) {
  const out = {}
  for (const candidate of candidates) {
    if (!isPlainRecord(candidate)) continue
    if (isPlainRecord(candidate.roe)) out.roe = { ...candidate.roe }
  }
  return out
}

function normalizeFundamentalMetricTrace(value = null) {
  if (!value || typeof value !== 'object') return null
  const provenance =
    value.provenance && typeof value.provenance === 'object' ? value.provenance : {}
  const source = normalizePromptText(provenance.source || value.source)
  const fetchedAt = normalizePromptText(provenance.fetchedAt || value.fetchedAt)
  const period = normalizePromptText(provenance.period || value.period)
  const hasValue = Object.hasOwn(provenance, 'value') || Object.hasOwn(value, 'value')
  const rawValue = Object.hasOwn(provenance, 'value') ? provenance.value : value.value
  const normalizedValueBase = rawValue == null ? null : (toNullableNumber(rawValue) ?? rawValue)
  const rawValueProvenance = isPlainRecord(rawValue?.provenance) ? rawValue.provenance : {}
  const diagnosticProvenance = normalizeMetricDiagnosticProvenance(rawValueProvenance, provenance)
  const hasDiagnosticProvenance = Object.keys(diagnosticProvenance).length > 0
  const normalizedValue =
    hasDiagnosticProvenance && isPlainRecord(normalizedValueBase)
      ? {
          ...normalizedValueBase,
          provenance: {
            ...(isPlainRecord(normalizedValueBase.provenance)
              ? normalizedValueBase.provenance
              : {}),
            ...diagnosticProvenance,
          },
        }
      : normalizedValueBase
  const originalRequestedMonth = normalizeRevenuePeriod(
    provenance.originalRequestedMonth || value.originalRequestedMonth
  )
  const effectiveMonth = normalizeRevenuePeriod(provenance.effectiveMonth || value.effectiveMonth)
  const rawMonthsBack = provenance.monthsBack ?? value.monthsBack
  const monthsBack = toNullableNumber(rawMonthsBack)
  const nestedValue =
    value.value && typeof value.value === 'object' && !Array.isArray(value.value)
      ? value.value
      : null
  const revenueYoY = toNullableNumber(
    provenance.revenueYoY ?? value.revenueYoY ?? value.yoy ?? nestedValue?.revenueYoY
  )
  const revenueMoM = toNullableNumber(
    provenance.revenueMoM ?? value.revenueMoM ?? value.mom ?? nestedValue?.revenueMoM
  )
  const rawShadowSources = Array.isArray(provenance.shadowSources)
    ? provenance.shadowSources
    : Array.isArray(value.shadowSources)
      ? value.shadowSources
      : []
  const shadowSources = rawShadowSources
    .slice(0, 8)
    .map((entry) => {
      const sourceName = normalizePromptText(entry?.source)
      if (!sourceName) return null
      const disagreement =
        entry?.disagreement && typeof entry.disagreement === 'object'
          ? {
              abs: normalizeTraceDecimal(entry.disagreement.abs),
              rel: normalizeTraceDecimal(entry.disagreement.rel),
              ...(normalizePromptText(entry.disagreement.primarySource)
                ? { primarySource: normalizePromptText(entry.disagreement.primarySource) }
                : {}),
            }
          : null
      return {
        source: sourceName,
        status: normalizePromptText(entry?.status || entry?.freshness) || 'unknown',
        reason: normalizePromptText(entry?.reason) || null,
        fetchedAt: normalizePromptText(entry?.fetchedAt) || null,
        value: Object.hasOwn(entry || {}, 'value') ? entry.value : null,
        primaryValue: Object.hasOwn(entry || {}, 'primaryValue') ? entry.primaryValue : null,
        disagreement:
          disagreement && (disagreement.abs != null || disagreement.rel != null)
            ? disagreement
            : null,
      }
    })
    .filter(Boolean)
  if (!source && !period && shadowSources.length === 0) return null
  const freshness = normalizePromptText(provenance.freshness || value.freshness) || 'unknown'
  const fallbackRank =
    toNullableNumber(provenance.fallbackRank ?? value.fallbackRank) != null
      ? Math.round(Number(provenance.fallbackRank ?? value.fallbackRank))
      : -1
  const normalizedMonthsBack = monthsBack != null ? Math.max(0, Math.round(monthsBack)) : null
  return {
    source,
    fetchedAt,
    period,
    freshness,
    fallbackRank,
    shadowSources,
    ...(hasValue ? { value: normalizedValue } : {}),
    ...(originalRequestedMonth ? { originalRequestedMonth } : {}),
    ...(effectiveMonth ? { effectiveMonth } : {}),
    ...(normalizedMonthsBack != null ? { monthsBack: normalizedMonthsBack } : {}),
    ...(revenueYoY != null ? { revenueYoY } : {}),
    ...(revenueMoM != null ? { revenueMoM } : {}),
    provenance: {
      source,
      fetchedAt,
      period,
      freshness,
      fallbackRank,
      ...(hasValue ? { value: normalizedValue } : {}),
      ...(originalRequestedMonth ? { originalRequestedMonth } : {}),
      ...(effectiveMonth ? { effectiveMonth } : {}),
      ...(normalizedMonthsBack != null ? { monthsBack: normalizedMonthsBack } : {}),
      shadowSources,
      ...diagnosticProvenance,
    },
  }
}

function normalizeFundamentalCodeTrace(value = null) {
  if (!value || typeof value !== 'object') return null
  const rawByMetric = value.byMetric && typeof value.byMetric === 'object' ? value.byMetric : value
  const normalizedByMetric = Object.fromEntries(
    Object.entries(rawByMetric)
      .filter(([key]) => key && key !== 'byMetric')
      .map(([key, metric]) => [key, normalizeFundamentalMetricTrace(metric)])
      .filter(([, metric]) => Boolean(metric))
  )
  return Object.keys(normalizedByMetric).length > 0 ? { byMetric: normalizedByMetric } : null
}

function normalizeFundamentalHydrationTrace(value = null) {
  if (!value || typeof value !== 'object') return null
  const byMetric = value.byMetric && typeof value.byMetric === 'object' ? value.byMetric : {}
  const byCode = value.byCode && typeof value.byCode === 'object' ? value.byCode : {}
  const normalizedByMetric = Object.fromEntries(
    Object.entries(byMetric)
      .map(([key, metric]) => [key, normalizeFundamentalMetricTrace(metric)])
      .filter(([, metric]) => Boolean(metric))
  )
  const normalizedByCode = Object.fromEntries(
    Object.entries(byCode)
      .filter(([code]) => normalizePromptText(code))
      .slice(0, FUNDAMENTAL_TRACE_BY_CODE_LIMIT)
      .map(([code, trace]) => [normalizePromptText(code), normalizeFundamentalCodeTrace(trace)])
      .filter(([, trace]) => Boolean(trace))
  )
  const timing = normalizeTraceTiming(value)
  if (
    Object.keys(normalizedByMetric).length === 0 &&
    Object.keys(normalizedByCode).length === 0 &&
    !timing
  ) {
    return null
  }
  return {
    ...(timing || {}),
    ...(Object.keys(normalizedByMetric).length > 0 ? { byMetric: normalizedByMetric } : {}),
    ...(Object.keys(normalizedByCode).length > 0 ? { byCode: normalizedByCode } : {}),
  }
}

export function normalizeAnalysisTraceForReport(trace = {}) {
  const steps = trace.steps && typeof trace.steps === 'object' ? trace.steps : {}
  const qualityWarnings = normalizeTraceQualityWarnings(steps.qualityWarnings)
  const promptBuild =
    steps.promptBuild && typeof steps.promptBuild === 'object'
      ? {
          blindChars: normalizeTraceNumber(steps.promptBuild.blindChars),
          mainChars: normalizeTraceNumber(steps.promptBuild.mainChars),
          fallbackChars: normalizeTraceNumber(steps.promptBuild.fallbackChars),
        }
      : null
  const promptSizes =
    trace.promptSizes && typeof trace.promptSizes === 'object'
      ? {
          blindChars: normalizeTraceNumber(trace.promptSizes.blindChars),
          mainChars: normalizeTraceNumber(trace.promptSizes.mainChars),
          fallbackChars: normalizeTraceNumber(trace.promptSizes.fallbackChars),
        }
      : promptBuild

  return {
    startedAt: normalizeTraceNumber(trace.startedAt),
    finishedAt: normalizeTraceNumber(trace.finishedAt),
    totalMs: normalizeTraceNumber(trace.totalMs),
    main: normalizeAnalysisCallTrace(trace.main, 'primary'),
    batches: Array.isArray(trace.batches)
      ? trace.batches
          .slice(0, 32)
          .map((entry) => normalizeAnalysisCallTrace(entry, 'repair-batch'))
          .filter(Boolean)
      : [],
    steps: {
      ...(normalizeTraceTiming(steps.quoteSync)
        ? { quoteSync: normalizeTraceTiming(steps.quoteSync) }
        : {}),
      ...(normalizeTraceTiming(steps.indexFetch)
        ? { indexFetch: normalizeTraceTiming(steps.indexFetch) }
        : {}),
      ...(() => {
        const finmindHydration = normalizeFinmindHydrationTrace(steps.finmindHydration)
        return finmindHydration ? { finmindHydration } : {}
      })(),
      ...(() => {
        const fundamentalHydration = normalizeFundamentalHydrationTrace(steps.fundamentalHydration)
        return fundamentalHydration ? { fundamentalHydration } : {}
      })(),
      ...(promptBuild ? { promptBuild } : {}),
      ...(steps.aiBlind && typeof steps.aiBlind === 'object'
        ? (() => {
            const timing = normalizeTraceTiming(steps.aiBlind)
            if (
              !timing &&
              Boolean(steps.aiBlind.skipped) === false &&
              String(steps.aiBlind.reason || '').trim() === ''
            ) {
              return {}
            }
            return {
              aiBlind: {
                ...(timing || {}),
                mode: timing && String(steps.aiBlind.mode) === 'stream' ? 'stream' : 'non-stream',
                maxTokens: normalizeTraceNumber(steps.aiBlind.maxTokens),
                skipped: Boolean(steps.aiBlind.skipped),
                ...(String(steps.aiBlind.reason || '').trim()
                  ? { reason: String(steps.aiBlind.reason).slice(0, 80) }
                  : {}),
              },
            }
          })()
        : {}),
      ...(normalizeTraceTiming(steps.aiMain)
        ? {
            aiMain: {
              ...normalizeTraceTiming(steps.aiMain),
              mode: steps.aiMain.mode === 'stream' ? 'stream' : 'non-stream',
              maxTokens: normalizeTraceNumber(steps.aiMain.maxTokens),
              firstDeltaMs: normalizeTraceNumber(steps.aiMain.firstDeltaMs),
              streamError: Boolean(steps.aiMain.streamError),
            },
          }
        : {}),
      ...(normalizeTraceTiming(steps.stockSignalsParse)
        ? { stockSignalsParse: normalizeTraceTiming(steps.stockSignalsParse) }
        : {}),
      ...(steps.aiSignalsRepair && typeof steps.aiSignalsRepair === 'object'
        ? {
            aiSignalsRepair: {
              triggered: Boolean(steps.aiSignalsRepair.triggered),
              missingTargets: normalizeTraceNumber(steps.aiSignalsRepair.missingTargets),
              batches: Array.isArray(steps.aiSignalsRepair.batches)
                ? steps.aiSignalsRepair.batches.slice(0, 8).map((batch) => ({
                    size: normalizeTraceNumber(batch?.size),
                    ms: normalizeTraceNumber(batch?.ms),
                    attempts: normalizeTraceNumber(batch?.attempts),
                    succeeded: Boolean(batch?.succeeded),
                  }))
                : [],
              totalMs: normalizeTraceNumber(steps.aiSignalsRepair.totalMs),
            },
          }
        : {}),
      ...(steps.aiSignalsProactive && typeof steps.aiSignalsProactive === 'object'
        ? {
            aiSignalsProactive: {
              dispatchedAtMs: normalizeTraceNumber(steps.aiSignalsProactive.dispatchedAtMs),
              parallelDegree: normalizeTraceNumber(steps.aiSignalsProactive.parallelDegree),
              aggregateValidCount: normalizeTraceNumber(
                steps.aiSignalsProactive.aggregateValidCount
              ),
              batches: Array.isArray(steps.aiSignalsProactive.batches)
                ? steps.aiSignalsProactive.batches.slice(0, 12).map((batch) => ({
                    size: normalizeTraceNumber(batch?.size),
                    ms: normalizeTraceNumber(batch?.ms),
                    attempts: normalizeTraceNumber(batch?.attempts),
                    status: String(batch?.status || '').trim() || 'unknown',
                  }))
                : [],
            },
          }
        : {}),
      ...(steps.aiFallbackBrain && typeof steps.aiFallbackBrain === 'object'
        ? (() => {
            const timing = normalizeTraceTiming(steps.aiFallbackBrain)
            if (
              !timing &&
              String(steps.aiFallbackBrain.status || '').trim() === '' &&
              steps.aiFallbackBrain.startedAtMs == null &&
              steps.aiFallbackBrain.endedAtMs == null &&
              !steps.aiFallbackBrain.fallbackMode
            ) {
              return {}
            }
            return {
              aiFallbackBrain: {
                ...(timing || {}),
                status: String(steps.aiFallbackBrain.status || '').trim() || undefined,
                fallbackMode: Boolean(steps.aiFallbackBrain.fallbackMode),
                startedAtMs: normalizeOptionalTraceNumber(steps.aiFallbackBrain.startedAtMs),
                endedAtMs: normalizeOptionalTraceNumber(steps.aiFallbackBrain.endedAtMs),
              },
            }
          })()
        : {}),
      ...(steps.persistence && typeof steps.persistence === 'object'
        ? {
            persistence: {
              ...(normalizeTraceTiming(steps.persistence) || {}),
              ms: normalizeTraceNumber(steps.persistence.ms),
              observationCount: normalizeTraceNumber(steps.persistence.observationCount),
            },
          }
        : {}),
      ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
    },
    ...(promptSizes ? { promptSizes } : {}),
  }
}

function normalizeStockSignalMetaForReport(stockSignalMeta = {}) {
  const requiredCount = (value) => toNullableNumber(value) ?? 0
  const optionalCount = (value) => toNullableNumber(value)
  const meta = {
    schemaVersion: Number(stockSignalMeta.schemaVersion) || STOCK_SIGNAL_SCHEMA_VERSION,
    parserVersion: Number(stockSignalMeta.parserVersion) || STOCK_SIGNAL_PARSER_VERSION,
    contractEnabled: Boolean(stockSignalMeta.contractEnabled),
    targetCount: requiredCount(stockSignalMeta.targetCount),
    parsedCount: requiredCount(stockSignalMeta.parsedCount),
    validCount: requiredCount(stockSignalMeta.validCount),
    missingCount: requiredCount(stockSignalMeta.missingCount),
    invalidCount: requiredCount(stockSignalMeta.invalidCount),
    extraCount: requiredCount(stockSignalMeta.extraCount),
    source: String(stockSignalMeta.source || '').trim() || 'unknown',
    status: String(stockSignalMeta.status || '').trim(),
    parseError: stockSignalMeta.parseError
      ? String(stockSignalMeta.parseError).slice(0, 160)
      : null,
    parseRepairApplied: Boolean(stockSignalMeta.parseRepairApplied),
  }
  const failedCodes = Array.isArray(stockSignalMeta.failedCodes)
    ? stockSignalMeta.failedCodes.map((code) => String(code || '').trim()).filter(Boolean)
    : []
  if (failedCodes.length > 0) meta.failedCodes = failedCodes
  const rejectedCount = optionalCount(stockSignalMeta.rejectedCount)
  if (rejectedCount != null) meta.rejectedCount = rejectedCount
  if (stockSignalMeta.failureReason) {
    meta.failureReason = String(stockSignalMeta.failureReason).slice(0, 120)
  }
  // Sprint 4 §1 R2 (Codex review) — preserve conviction-tier gate
  // surfaces so the「🔴 最多 3 條」 status survives report serialization
  // + rehydration. Without these, the extractor would emit the gate
  // but `buildDailyReport()` would strip it before persistence.
  // Sprint 5 Phase 0 A2 — explicit `null` guard BEFORE `Number()` so
  // `convictionHighCount: null` (semantically "not measured") does NOT
  // coerce to 0 (semantically "measured, zero high"). Per memory
  // feedback_number_null_zero_trap, this is the 4th time this pattern
  // shows up in the codebase; the fix is always `value == null` guard
  // BEFORE Number() — same shape as PricePositionBar / useHolding52wRange /
  // DashboardPanel from 2026-05-18.
  // Sprint 5 Phase 0 R1 (Qwen Phase 0 review fix 2) — emit conviction
  // tri-state ATOMICALLY: count + limit + status either all three present
  // and valid, or none at all. Status-only or count-only meta would let
  // a downstream UI render measured-ok when the gate never actually ran,
  // which violates the A3 contract (Absent != measured-ok).
  const highRaw = stockSignalMeta.convictionHighCount
  const limitRaw = stockSignalMeta.convictionGateLimit
  const statusRaw = stockSignalMeta.convictionGateStatus
  const high = optionalCount(highRaw)
  const limit = optionalCount(limitRaw)
  const status = typeof statusRaw === 'string' ? statusRaw.trim() : ''
  if (
    high != null &&
    Number.isFinite(high) &&
    limit != null &&
    Number.isFinite(limit) &&
    (status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.OK ||
      status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.TOO_MANY_HIGH)
  ) {
    meta.convictionHighCount = high
    meta.convictionGateLimit = limit
    meta.convictionGateStatus = status
  }
  return meta
}

function normalizeStockSignalTargetEntries({ targetCodes = [], targetRows = [] } = {}) {
  const rows = Array.isArray(targetRows) && targetRows.length > 0 ? targetRows : targetCodes
  return (Array.isArray(rows) ? rows : [])
    .map((item) => {
      if (item && typeof item === 'object') {
        const code = normalizePromptText(item.code || item.stockCode || item.symbol || item.ticker)
        return {
          code,
          name: normalizePromptText(item.name || item.stockName || item.title || code),
          type: normalizePromptText(item.type || item.kind || item.instrumentType),
        }
      }
      const code = normalizePromptText(item)
      return { code, name: code, type: '' }
    })
    .filter((item) => item.code)
}

function buildStockSignalMeta(overrides = {}) {
  const requiredCount = (value) => toNullableNumber(value) ?? 0
  const optionalCount = (value) => toNullableNumber(value)
  const meta = {
    schemaVersion: STOCK_SIGNAL_SCHEMA_VERSION,
    parserVersion: STOCK_SIGNAL_PARSER_VERSION,
    contractEnabled: Boolean(overrides.contractEnabled),
    targetCount: requiredCount(overrides.targetCount),
    parsedCount: requiredCount(overrides.parsedCount),
    validCount: requiredCount(overrides.validCount),
    missingCount: requiredCount(overrides.missingCount),
    invalidCount: requiredCount(overrides.invalidCount),
    extraCount: requiredCount(overrides.extraCount),
    source: normalizePromptText(overrides.source) || 'unknown',
    status: normalizePromptText(overrides.status),
    parseError: normalizePromptText(overrides.parseError).slice(0, 160) || null,
    parseRepairApplied: Boolean(overrides.parseRepairApplied),
  }
  const failedCodes = Array.isArray(overrides.failedCodes)
    ? overrides.failedCodes.map((code) => normalizePromptText(code)).filter(Boolean)
    : []
  if (failedCodes.length > 0) meta.failedCodes = failedCodes
  const rejectedCount = optionalCount(overrides.rejectedCount)
  if (rejectedCount != null) meta.rejectedCount = rejectedCount
  const failureReason = normalizePromptText(overrides.failureReason).slice(0, 120)
  if (failureReason) meta.failureReason = failureReason
  // Sprint 5 Phase 0 R1 (Qwen Phase 0 review fix 2) — atomic tri-state:
  // count + limit + status either all three present and valid, or none.
  const highRaw = overrides.convictionHighCount
  const limitRaw = overrides.convictionGateLimit
  const statusRaw = overrides.convictionGateStatus
  const high = optionalCount(highRaw)
  const limit = optionalCount(limitRaw)
  const status = typeof statusRaw === 'string' ? statusRaw.trim() : ''
  if (
    high != null &&
    Number.isFinite(high) &&
    limit != null &&
    Number.isFinite(limit) &&
    (status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.OK ||
      status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.TOO_MANY_HIGH)
  ) {
    meta.convictionHighCount = high
    meta.convictionGateLimit = limit
    meta.convictionGateStatus = status
  }
  return meta
}

function readFinancialEvidenceForChange(change = {}, context = {}) {
  const code = normalizePromptText(
    change?.code || change?.stockCode || change?.symbol || change?.ticker
  )
  if (change?.financialEvidence && typeof change.financialEvidence === 'object') {
    return sanitizeTargetFinancialEvidence(change.financialEvidence, { code })
  }

  const source = context?.financialEvidenceByCode
  if (source instanceof Map) {
    return sanitizeTargetFinancialEvidence(source.get(code) || null, { code })
  }
  if (source && typeof source === 'object') {
    return sanitizeTargetFinancialEvidence(source[code] || null, { code })
  }
  return null
}

function readTargetHydrationSourceAvailability(change = {}, context = {}) {
  const code = normalizePromptText(
    change?.code || change?.stockCode || change?.symbol || change?.ticker
  )
  if (!code) return ''

  const byCode =
    context?.targetHydration?.byCode && typeof context.targetHydration.byCode === 'object'
      ? context.targetHydration.byCode
      : {}
  const exact = byCode[code]
  const row =
    exact ||
    Object.entries(byCode).find(([entryCode]) => normalizePromptText(entryCode) === code)?.[1] ||
    null
  const status = normalizePromptText(row?.status).toLowerCase()
  if (status === 'ok') return 'covered'
  if (status === 'missing') return 'uncovered'
  return ''
}

function withContextFinancialEvidenceAvailability(evidence = null, change = {}, context = {}) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return evidence
  const targetAvailability = readTargetHydrationSourceAvailability(change, context)
  if (!targetAvailability) return evidence

  const metadata =
    evidence.metadata && typeof evidence.metadata === 'object' ? evidence.metadata : {}
  const sourceAvailability =
    metadata.sourceAvailability && typeof metadata.sourceAvailability === 'object'
      ? metadata.sourceAvailability
      : {}
  return {
    ...evidence,
    metadata: {
      ...metadata,
      sourceAvailability: {
        ...sourceAvailability,
        target: sourceAvailability.target || targetAvailability,
      },
    },
  }
}

function readRevenueForChange(change = {}, context = {}) {
  const code = normalizePromptText(
    change?.code || change?.stockCode || change?.symbol || change?.ticker
  )
  if (change?.revenue && typeof change.revenue === 'object') return change.revenue
  if (change?.fundamentals?.revenue && typeof change.fundamentals.revenue === 'object') {
    return change.fundamentals.revenue
  }

  const source = context?.revenueByCode
  if (source instanceof Map) return source.get(code) || null
  if (Array.isArray(source)) {
    const matched = source.find((entry) => normalizePromptText(entry?.code) === code)
    return matched?.revenue || matched || null
  }
  if (source && typeof source === 'object') return source[code] || null
  return null
}

function isLatestRevenueMissingDataLabel(value = '') {
  const text = normalizePromptText(value).replace(/\s+/gu, '')
  if (!text) return false
  return text.includes('最新月營收') || text === '營收YoY' || text === '月營收YoY'
}

function normalizeMissingDataForRevenueAvailability(missingData = [], change = {}, context = {}) {
  const items = Array.isArray(missingData) ? missingData.slice(0, 4) : []
  const revenue = normalizeCanonicalRevenueSignal(readRevenueForChange(change, context))
  if (revenue?.value == null) return items
  return items.filter((item) => !isLatestRevenueMissingDataLabel(item))
}

export function buildDisabledStockSignalMeta(changes = []) {
  const targetCount = Array.isArray(changes) ? changes.length : 0
  return buildStockSignalMeta({
    contractEnabled: false,
    targetCount,
    missingCount: targetCount,
    source: 'disabled-by-flag',
  })
}

export function extractDailyStockSignals(displayText = '', options = {}) {
  const targetEntries = normalizeStockSignalTargetEntries(options)
  const targetCodes = targetEntries.map((item) => item.code)
  const targetByCode = new Map(targetEntries.map((item) => [item.code, item]))
  const section = locateEmbeddedSection(displayText, 'STOCK_SIGNALS')
  const allowBareRows = Boolean(section || options.allowBareRows)
  const textForParseGate = String(displayText || '')
  const hasStockSignalsJsonMarker =
    /["']?STOCK_SIGNALS["']?\s*[:：]/i.test(textForParseGate) ||
    /```\s*(?:json)?[\s\S]*["']?STOCK_SIGNALS["']?\s*[:：][\s\S]*?```/i.test(textForParseGate)
  const shouldAttemptParse = Boolean(section || options.allowBareRows) || hasStockSignalsJsonMarker
  const parseResult = shouldAttemptParse
    ? parseStockSignalsPayload(section ? section.text : displayText, {
        allowBareRows,
        requireStockSignalsKey: Boolean(!section && !options.allowBareRows),
      })
    : {
        payload: null,
        rows: [],
        parseError: null,
        repairs: [],
        attempted: false,
        partial: false,
        candidateLength: 0,
      }
  if (parseResult.parseError && parseResult.attempted) {
    console.warn('STOCK_SIGNALS parse failed or degraded:', {
      parseError: parseResult.parseError,
      partial: parseResult.partial,
      repairs: parseResult.repairs,
    })
  }
  const parsed = parseResult.payload
  const parsedRows = parseResult.rows
  const parseFailed = Boolean(!parsed && parseResult.attempted)
  const rowIndexByCode = new Map()
  const rows = []
  let validCount = 0
  let invalidCount = 0
  let extraCount = 0
  parsedRows.forEach((rawRow) => {
    const code = normalizePromptText(rawRow?.code || rawRow?.stockCode || rawRow?.symbol)
    if (!code) {
      invalidCount += 1
      return
    }
    if (targetCodes.length > 0 && !targetByCode.has(code)) {
      extraCount += 1
      return
    }
    const target = targetByCode.get(code)
    const normalized = normalizeStockSignalRow(rawRow, {
      targetCodes: targetCodes.length > 0 ? targetCodes : undefined,
      instrumentType: target?.type || rawRow?.instrumentType || rawRow?.type || rawRow?.kind,
    })
    if (!normalized) {
      invalidCount += 1
      return
    }

    const row = {
      ...normalized,
      rowKind: 'ai',
      name: normalized.name || target?.name || code,
      type: normalized.type || target?.type || '',
      source: 'ai-stock-signals',
      aiStatus: normalized.signal ? 'ok' : normalized.aiStatus || 'no-signal-for-this-stock',
    }
    const existingIndex = rowIndexByCode.get(code)
    const isValid = Boolean(row.signal)
    if (existingIndex != null) {
      const existing = rows[existingIndex]
      if (!existing?.signal && isValid) {
        rows[existingIndex] = row
        validCount += 1
        return
      }
      invalidCount += 1
      return
    }

    if (isValid) {
      validCount += 1
    } else if (row.signalStatus !== 'missing-ai-row') {
      invalidCount += 1
    }
    rows.push(row)
    rowIndexByCode.set(code, rows.length - 1)
  })

  let missingCount = 0
  targetEntries.forEach((target) => {
    if (rowIndexByCode.has(target.code)) return
    missingCount += 1
    rows.push({
      schemaVersion: STOCK_SIGNAL_SCHEMA_VERSION,
      code: target.code,
      name: target.name || target.code,
      type: target.type || '',
      signal: '',
      rowKind: parseFailed ? 'error' : 'fallback',
      aiStatus: parseFailed ? 'ai-batch-failed' : 'no-signal-for-this-stock',
      signalStatus: parseFailed ? 'ai-batch-failed' : 'missing-ai-row',
      coverageStatus: parseFailed ? 'ai-batch-failed' : 'missing-ai-row',
      verdict: parseFailed ? STOCK_SIGNAL_BATCH_FAILED_VERDICT : '',
      evidenceBullets: [],
      tags: [],
      missingData: [],
      source: parseFailed ? 'synthesized-ai-batch-failed' : 'synthesized-fallback',
    })
  })

  const source = parsed
    ? parseResult.partial
      ? 'ai-stock-signals-partial'
      : 'ai-stock-signals'
    : parseFailed
      ? 'stock-signals-parse-failed'
      : 'missing-stock-signals-block'

  const convictionFields = buildStockSignalConvictionGateFields(rows)

  return {
    rows,
    meta: buildStockSignalMeta({
      contractEnabled: Boolean(options.contractEnabled ?? true),
      targetCount: targetEntries.length,
      parsedCount: parsedRows.length,
      validCount,
      missingCount,
      invalidCount,
      extraCount,
      source,
      status: parseFailed ? 'ai-batch-failed' : '',
      parseError: parseResult.parseError,
      parseRepairApplied: parseResult.repairs.length > 0 || parseResult.partial,
      ...convictionFields,
    }),
  }
}

export function buildAiBatchFailedStockSignals(targetRows = [], options = {}) {
  const targetEntries = normalizeStockSignalTargetEntries({ targetRows })
  const parseError = normalizePromptText(options.parseError || options.reason || 'ai-batch-failed')
  return {
    rows: targetEntries.map((target) => ({
      schemaVersion: STOCK_SIGNAL_SCHEMA_VERSION,
      code: target.code,
      name: target.name || target.code,
      type: target.type || '',
      signal: '',
      rowKind: 'error',
      aiStatus: 'ai-batch-failed',
      signalStatus: 'ai-batch-failed',
      coverageStatus: 'ai-batch-failed',
      verdict: STOCK_SIGNAL_BATCH_FAILED_VERDICT,
      evidenceBullets: [],
      tags: [],
      missingData: [],
      source: 'synthesized-ai-batch-failed',
    })),
    meta: buildStockSignalMeta({
      contractEnabled: Boolean(options.contractEnabled ?? true),
      targetCount: targetEntries.length,
      parsedCount: 0,
      validCount: 0,
      missingCount: targetEntries.length,
      invalidCount: 0,
      extraCount: 0,
      source: normalizePromptText(options.source) || 'ai-batch-failed',
      status: 'ai-batch-failed',
      parseError,
      parseRepairApplied: false,
    }),
  }
}

export function mergeStockSignalsIntoChanges(changes = [], stockSignals = []) {
  const signalMap = new Map(
    (Array.isArray(stockSignals) ? stockSignals : [])
      .map((row) => [normalizePromptText(row?.code || row?.stockCode), row])
      .filter(([code]) => code)
  )

  return (Array.isArray(changes) ? changes : []).map((change) => {
    const code = normalizePromptText(change?.code || change?.stockCode || change?.symbol)
    const row = signalMap.get(code)
    if (!row) return { ...change }
    const signal = normalizeStockSignalLabel(row.signal)
    return {
      ...change,
      signal,
      aiStatus: row.aiStatus || row.signalStatus || (signal ? 'ok' : 'missing-ai-row'),
      signalStatus: row.signalStatus || (signal ? 'ok' : 'missing-ai-row'),
      coverageStatus: row.coverageStatus || row.signalStatus || (signal ? 'ok' : 'missing-ai-row'),
      verdict: row.verdict || change.verdict || change.reason || change.summary || change.note,
      ...(row.qualityWarning ? { qualityWarning: row.qualityWarning } : {}),
      ...(row.rawVerdict ? { rawVerdict: row.rawVerdict } : {}),
      evidenceBullets: Array.isArray(row.evidenceBullets) ? row.evidenceBullets : [],
      tags: Array.isArray(row.tags) ? row.tags : Array.isArray(change.tags) ? change.tags : [],
      missingData: Array.isArray(row.missingData) ? row.missingData : [],
      convictionTier: normalizeStockSignalConvictionTier(row.convictionTier),
    }
  })
}

export function buildStockBreakdownRowsFromChanges(
  changes = [],
  stockSignalMeta = null,
  context = {}
) {
  const fallbackStatus =
    stockSignalMeta?.source === 'disabled-by-flag'
      ? 'disabled-by-flag'
      : stockSignalMeta?.source === 'ai-batch-failed' ||
          stockSignalMeta?.source === 'stock-signals-parse-failed' ||
          stockSignalMeta?.status === 'ai-batch-failed'
        ? 'ai-batch-failed'
        : 'legacy-missing-ai'
  const fallback = resolveStockSignalFallbackCopy({
    analysisStatus: context?.analysisStatus ?? null,
    aiError: context?.aiError ?? null,
    stockSignalMeta,
    hasInsight: Boolean(context?.hasInsight),
  })
  return (Array.isArray(changes) ? changes : []).map((change) => {
    const legacyRow = buildLegacyStockSignalRow(change, fallback.verdict)
    const signal = normalizeStockSignalLabel(change?.signal)
    const row = {
      ...legacyRow,
      signal,
      aiStatus: signal
        ? normalizePromptText(change?.aiStatus || change?.signalStatus || change?.coverageStatus) ||
          'ok'
        : normalizePromptText(change?.aiStatus || change?.signalStatus || change?.coverageStatus) ||
          fallbackStatus,
      signalStatus: signal
        ? normalizePromptText(change?.signalStatus || change?.coverageStatus) || 'ok'
        : normalizePromptText(change?.signalStatus || change?.coverageStatus) || fallbackStatus,
      coverageStatus: signal
        ? normalizePromptText(change?.coverageStatus || change?.signalStatus) || 'ok'
        : normalizePromptText(change?.coverageStatus || change?.signalStatus) || fallbackStatus,
      verdict:
        fallbackStatus === 'ai-batch-failed'
          ? normalizePromptText(change?.verdict || legacyRow.verdict) ||
            STOCK_SIGNAL_BATCH_FAILED_VERDICT
          : normalizePromptText(change?.verdict || legacyRow.verdict) || fallback.verdict,
      ...(change?.qualityWarning
        ? { qualityWarning: normalizePromptText(change.qualityWarning) }
        : {}),
      ...(change?.rawVerdict ? { rawVerdict: normalizePromptText(change.rawVerdict) } : {}),
      fallbackReason: signal ? null : fallback.reason,
      evidenceBullets: Array.isArray(change?.evidenceBullets)
        ? change.evidenceBullets.slice(0, 3)
        : legacyRow.evidenceBullets,
      tags: Array.isArray(change?.tags) ? change.tags.slice(0, 4) : legacyRow.tags,
      missingData: normalizeMissingDataForRevenueAvailability(change?.missingData, change, context),
      convictionTier: normalizeStockSignalConvictionTier(change?.convictionTier),
      financialEvidence: withContextFinancialEvidenceAvailability(
        readFinancialEvidenceForChange(change, context),
        change,
        context
      ),
    }
    return {
      ...row,
      rowKind: inferRowKind(row),
    }
  })
}

export function stripDailyAnalysisEmbeddedBlocks(displayText = '') {
  const rawText = String(displayText || '').trim()
  const sections = DAILY_ANALYSIS_EMBEDDED_BLOCKS.map((label) =>
    locateEmbeddedSection(rawText, label)
  )
    .filter(Boolean)
    .sort((a, b) => b.start - a.start)

  let cleaned = sections.reduce(
    (text, section) => `${text.slice(0, section.start)}${text.slice(section.end)}`,
    rawText
  )

  // 清除 AI 回傳的裸 JSON block（```json ... ``` 或尾部的 [{...}] / {...}）
  cleaned = cleaned
    .replace(/```json[\s\S]*?```/g, '')
    .replace(/\n\s*\[[\s\S]*?"eventId"[\s\S]*?\]\s*$/g, '')
    .replace(/\n\s*\{[\s\S]*?"(?:validatedRules|staleRules|invalidatedRules)"[\s\S]*?\}\s*$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return cleaned || rawText
}

function extractEmbeddedJsonBlock(displayText = '', label) {
  const section = locateEmbeddedSection(displayText, label)
  if (section) {
    const candidate = extractJsonCandidate(section.text)
    if (candidate) {
      try {
        return JSON.parse(candidate)
      } catch {
        // fall through to label-specific fence fallback
      }
    }
  }
  if (label === 'STOCK_SIGNALS') {
    const fenceCandidate = findStockSignalsFenceFallback(displayText)
    if (fenceCandidate) {
      try {
        return JSON.parse(fenceCandidate)
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * Narrow fence fallback: when the AI omits the `## STOCK_SIGNALS` heading but
 * still emits a ```json ... ``` block that mentions STOCK_SIGNALS, recover it.
 * Limited to the STOCK_SIGNALS label to avoid grabbing EVENT_ASSESSMENTS or
 * BRAIN_UPDATE JSON by mistake.
 *
 * @param {string} text
 * @returns {string | null}
 */
function findStockSignalsFenceFallback(text) {
  const source = String(text || '')
  if (!source) return null
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match
  while ((match = fenceRegex.exec(source)) !== null) {
    const body = String(match[1] || '').trim()
    if (!body) continue
    if (!/STOCK_SIGNALS/i.test(body)) continue
    return body
  }
  return null
}

export function extractDailyEventAssessments(displayText = '') {
  const parsed = extractEmbeddedJsonBlock(displayText, 'EVENT_ASSESSMENTS')
  return Array.isArray(parsed) ? parsed : []
}

export function extractDailyBrainUpdate(displayText = '') {
  const parsed = extractEmbeddedJsonBlock(displayText, 'BRAIN_UPDATE')
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function locateEmbeddedSection(displayText = '', label = '') {
  const text = String(displayText || '')
  if (!text || !label) return null

  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sectionHeadingPattern = `(?:^|\\n)\\s*(?:#{1,6}\\s*)?(?:[^\\w\\n]*\\s*)?${escapedLabel}\\b\\s*(?:[:：-]?\\s*)?(?=\\n|$)`
  const startRegex = new RegExp(sectionHeadingPattern, 'i')
  const startMatch = startRegex.exec(text)
  if (!startMatch) return null

  const start = startMatch.index + (startMatch[0].startsWith('\n') ? 1 : 0)
  const searchStart = start + startMatch[0].trimStart().length
  const nextStart = DAILY_ANALYSIS_EMBEDDED_BLOCKS.filter((item) => item !== label)
    .map((nextLabel) => {
      const escapedNextLabel = nextLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const nextRegex = new RegExp(
        `(?:^|\\n)\\s*(?:#{1,6}\\s*)?(?:[^\\w\\n]*\\s*)?${escapedNextLabel}\\b\\s*(?:[:：-]?\\s*)?(?=\\n|$)`,
        'ig'
      )
      nextRegex.lastIndex = searchStart
      const match = nextRegex.exec(text)
      return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : null
    })
    .filter((value) => Number.isInteger(value))
    .sort((a, b) => a - b)[0]

  const end = nextStart ?? text.length
  return {
    start,
    end,
    text: text.slice(start, end).trim(),
  }
}

function extractJsonCandidate(sectionText = '') {
  const text = String(sectionText || '').trim()
  if (!text) return null

  const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fencedMatch?.[1]) {
    return fencedMatch[1].trim()
  }

  const jsonStart = [text.indexOf('['), text.indexOf('{')]
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0]

  if (!Number.isInteger(jsonStart)) return null

  const candidate = scanBalancedJson(text.slice(jsonStart))
  return candidate?.trim() || null
}

function scanBalancedJson(text = '') {
  const stack = []
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (char === '\\') {
      escaped = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) continue

    if (char === '{' || char === '[') {
      stack.push(char)
      continue
    }

    if (char === '}' || char === ']') {
      const open = stack.pop()
      if (!open) return null
      const pairMatches = (open === '{' && char === '}') || (open === '[' && char === ']')
      if (!pairMatches) return null
      if (stack.length === 0) {
        return text.slice(0, index + 1)
      }
    }
  }

  return null
}
