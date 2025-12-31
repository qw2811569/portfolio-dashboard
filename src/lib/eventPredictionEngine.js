/**
 * 事件自動預測引擎 — 不用 AI，用知識庫規則 + 當下的營收/籌碼/收盤分析訊號
 *
 * 邏輯：
 * 1. 事件類型比對知識庫的 news-correlation 規則
 * 2. 籌碼面佐證：法人在事件前的動向
 * 3. 營收 YoY 與上次收盤分析結論
 *
 * ⚠️ **這個引擎目前不會學。** 檔頭原本寫「用歷史反饋」、邏輯第 2 條原本寫
 * 「歷史分析反饋：之前類似事件的預測準確度」——那條迴路兩層都是斷的：
 *
 *   - 沒有生產者：`historicalAccuracy` 在 src/ 與 api/ 全域只出現在本檔內部，
 *     唯一呼叫端 `src/stores/eventStore.js` 傳的 context 沒有這個 key。
 *   - 消費端是裝飾：下面那個分支只 push 一行說明文字，不動 `score`，而
 *     `direction` 與 `confidence` 完全由 `score` 決定。
 *
 * 留著「會學」的宣稱比沒有這個宣稱更糟——它讓每一個讀到這裡的人（含 LLM）
 * 以為這件事已經做了。接電的設計與驗收條件寫在
 * `docs/decisions/2026-08-30-event-prediction-self-evolution-loop.md`。
 */

// 事件類型 → 預設方向（從知識庫歸納）
const EVENT_TYPE_BIAS = {
  // 利多型事件
  法說: 'neutral', // 法說會前不確定，要看預期差
  營收: 'neutral', // 營收公布要看 YoY
  新品: 'positive',
  訂單: 'positive',
  擴產: 'positive',
  漲價: 'positive',
  // 利空型事件
  降價: 'negative',
  裁員: 'negative',
  減資: 'negative',
  下修: 'negative',
  // 中性
  除權息: 'neutral',
  股東會: 'neutral',
  FOMC: 'neutral',
  央行: 'neutral',
}

/**
 * 自動預測事件方向
 * @param {Object} event — 事件物件 {title, type, stocks, date, ...}
 * @param {Object} context — 額外 context
 *   - revenueYoY: 相關個股的營收 YoY
 *   - foreignFlow: 外資近 5 日買賣超
 *   - lastAnalysisVerdict: 上次收盤分析對該股的結論
 *   - historicalAccuracy: 歷史同類事件的預測準確度。**目前沒有任何呼叫端會傳它**，
 *     而且它只影響 reasons 文字、不影響 direction/confidence（見檔頭）。
 * @returns {{ direction: 'up'|'down'|'flat', confidence: number, reasons: string[] }}
 */
export function predictEventDirection(event, context = {}) {
  const title = (event.title || event.type || '').toLowerCase()
  const reasons = []
  let score = 0

  // 1. 事件類型基礎判斷
  for (const [keyword, bias] of Object.entries(EVENT_TYPE_BIAS)) {
    if (title.includes(keyword)) {
      if (bias === 'positive') {
        score += 1
        reasons.push(`${keyword}事件偏多`)
      }
      if (bias === 'negative') {
        score -= 1
        reasons.push(`${keyword}事件偏空`)
      }
    }
  }

  // 2. 營收佐證（如果有）
  if (context.revenueYoY != null) {
    if (context.revenueYoY > 15) {
      score += 1
      reasons.push(`營收YoY +${context.revenueYoY.toFixed(0)}% 佐證`)
    }
    if (context.revenueYoY < -10) {
      score -= 1
      reasons.push(`營收YoY ${context.revenueYoY.toFixed(0)}% 拖累`)
    }
  }

  // 3. 法人動向佐證
  if (context.foreignFlow != null) {
    if (context.foreignFlow > 0) {
      score += 1
      reasons.push('外資偏多佐證')
    }
    if (context.foreignFlow < 0) {
      score -= 1
      reasons.push('外資偏空佐證')
    }
  }

  // 4. 上次分析結論回饋
  if (context.lastAnalysisVerdict) {
    const v = context.lastAnalysisVerdict.toLowerCase()
    if (v.includes('看多') || v.includes('加碼') || v.includes('買進')) {
      score += 1
      reasons.push('收盤分析偏多')
    }
    if (v.includes('看空') || v.includes('減碼') || v.includes('停損')) {
      score -= 1
      reasons.push('收盤分析偏空')
    }
  }

  // 5. 歷史同類事件準確度 —— ⚠️ 這一段**不參與計分**。
  // 它只在 reasons 裡多印一行字；score 沒有被動到，所以 direction 與
  // confidence 不受影響。而且今天沒有任何呼叫端會傳 historicalAccuracy，
  // 所以這個分支在 production 從來沒有執行過。
  // 不刪掉是因為它是「回饋要接在哪裡」的定位錨；接電時這裡必須改成真的動
  // score，並附一個「把係數歸零會變紅」的 mutation
  // （docs/decisions/2026-08-30-event-prediction-self-evolution-loop.md）。
  if (context.historicalAccuracy != null && context.historicalAccuracy > 0.6) {
    reasons.push(`歷史同類事件準確度 ${(context.historicalAccuracy * 100).toFixed(0)}%（僅供參考，未計入分數）`)
  }

  // 判定
  const direction = score >= 2 ? 'up' : score <= -2 ? 'down' : 'flat'
  const confidence = Math.min(0.9, Math.max(0.2, 0.5 + Math.abs(score) * 0.1))

  if (reasons.length === 0) reasons.push('訊號不足，預設中性')

  return { direction, confidence, reasons }
}

/**
 * 批次預測所有待觀察事件
 */
export function predictAllEvents(events, contextByStock = {}) {
  return (events || []).map((event) => {
    const stockCode = (event.stocks || [])[0] || ''
    const ctx = contextByStock[stockCode] || {}
    const prediction = predictEventDirection(event, ctx)
    return {
      ...event,
      pred: prediction.direction,
      predConfidence: prediction.confidence,
      predReasons: prediction.reasons,
      predSource: 'knowledge-engine', // 標記是知識庫引擎判的，不是 AI
    }
  })
}
