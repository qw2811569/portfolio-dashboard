import { isInsiderPortfolio } from './tradeAiResponse.js'

export const ACCURACY_GATE_MARKER = '【Accuracy Gate】'

// SWEEP-8 (#1): the gate is wrapped in a non-content HTML-comment fence so re-application can find
// and replace a PRIOR gate block exactly (idempotent), and so untrusted note content — which cannot
// reproduce the fence — can never masquerade as an applied gate. The AI ignores HTML comments.
const GATE_FENCE_BEGIN = '<!--ACCURACY_GATE:BEGIN-->'
const GATE_FENCE_END = '<!--ACCURACY_GATE:END-->'
const GATE_FENCE_BLOCK = /<!--ACCURACY_GATE:BEGIN-->[\s\S]*?<!--ACCURACY_GATE:END-->/g

export function buildAccuracyGatePrompt({
  portfolio = null,
  sourceLabel = 'dossier / tradeLog / events / target reports',
  confidenceThreshold = 0.7,
} = {}) {
  return `${GATE_FENCE_BEGIN}
${ACCURACY_GATE_MARKER}
- 只可引用已提供或可驗證的資料；若引用事實，至少點出 ticker、日期與 source/url，缺一就明講資料不足。
- 所有數字必須與 ${sourceLabel} 對齊；不得自行補數、改寫或移花接木。
- 若信心度 < ${confidenceThreshold}，必須明示低信心狀態（用具體資料邊界 + 下一檢查點 + missingData 結構化欄位描述），並取消 buy/sell / action hint / 強結論。
- 禁用「AI 不確定」/「AI不確定」/「無法判斷」/「無從判斷」等自我指涉 hedge wording；改用 factual reframe，例如「月營收最新至 2026-04，5月營收待公告；以此為基準觀察」。
- 取消強結論不等於寫責任丟回 wording；該明寫「等資料」「先按計畫檢查」「下次檢視點為 X 月 Y 日」這類 actionable language。
- ${isInsiderPortfolio(portfolio) ? '目前組合是公司代表 / 合規模式，只能輸出風險摘要與待驗證事項，不得給買賣建議。' : '若輸入標示為公司代表 / 合規模式，立刻改為風險摘要，不得給買賣建議。'}
- 回答前先自我檢查：有引用資料？有具體 ticker？有日期？有來源？若沒有，就降級成 text-only / risk-only。
${GATE_FENCE_END}`
}

export function applyAccuracyGatePrompt(prompt, options = {}) {
  // SWEEP-8 (#1, security + idempotency): the old `text.includes(MARKER) → return text` let untrusted
  // note/event content (e.g. promptTemplateCatalog notesContext) carry a stray '【Accuracy Gate】' and
  // SILENTLY DISABLE the entire anti-fabrication + insider/compliance gate. The gate is ALSO legitimately
  // double-applied — client builders (dailyAnalysisRuntime / eventReviewRuntime / stressTestRuntime) gate
  // the prompt, then POST it to /api/analyze which gates AGAIN. So we: (1) remove any prior fenced gate
  // block, (2) strip stray fences/markers untrusted content may carry, (3) append exactly one fresh
  // fenced gate. Result: un-bypassable (a bare marker can't disable it) AND idempotent (re-application
  // yields one clean gate, never a duplicate or a marker-less body fragment).
  const cleaned = String(prompt || '')
    .replace(GATE_FENCE_BLOCK, '')
    .replaceAll(GATE_FENCE_BEGIN, '')
    .replaceAll(GATE_FENCE_END, '')
    .replaceAll(ACCURACY_GATE_MARKER, '')
    .trim()
  const gate = buildAccuracyGatePrompt(options)
  return cleaned ? `${cleaned}\n\n${gate}` : gate
}
