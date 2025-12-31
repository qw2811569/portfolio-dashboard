import { withApiAuth } from './_lib/auth-middleware.js'
import { callAiRaw, ensureAiConfigured } from './_lib/ai-provider.js'
import { applyAccuracyGatePrompt } from '../src/lib/accuracyGate.js'
import { projectHoldingDossierForModel } from '../src/lib/contracts/index.mjs'
import { toNullableNumber } from '../src/lib/numericUtils.js'
import {
  isIdentifiableTargetFirm,
  parseTargetReportDay,
  targetFirmIdentity,
} from '../src/lib/targetEligibility.js'
import { formatTaipeiDate } from '../src/lib/datetime.js'

function extractText(data) {
  return Array.isArray(data?.content)
    ? data.content
        .filter((item) => item?.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text)
        .join('\n\n')
    : ''
}

const FUNDAMENTAL_UNITS = {
  revenueYoY: 'percent',
  revenueMoM: 'percent',
  eps: 'TWD/share',
  grossMargin: 'percent',
  roe: 'percent',
}

const textValue = (value) => (typeof value === 'string' ? value.trim() : '')

// Only a server-owned collector may supply originalSources. Neither request JSON,
// AI citations nor previously stored dossier data establishes original-source authority.
// The collector/authority registry is a later #1171 package; the live default is closed.
async function loadOriginalSources() {
  return []
}

export function validateResearchExtraction(parsed, { code, originalSources = [], today }) {
  const rejected = []
  const day = parseTargetReportDay(today)
  const sources = Array.isArray(originalSources) ? originalSources : []
  const findSource = (id, kind) => {
    const matches = sources.filter((source) => textValue(source?.id) === textValue(id))
    if (!textValue(id) || matches.length !== 1) return null
    const source = matches[0]
    const date = parseTargetReportDay(source.date)
    return source.kind === kind &&
      source.code === code &&
      textValue(source.sourceDocumentId) &&
      textValue(source.revision) &&
      date &&
      day &&
      date <= day
      ? { ...source, date }
      : null
  }
  const bindingFor = (source) => ({
    evidenceId: source.id,
    sourceDocumentId: source.sourceDocumentId,
    sourceRevision: source.revision,
    code,
    date: source.date,
  })
  const reports = []
  const seen = new Set()
  for (const row of Array.isArray(parsed?.targets?.reports) ? parsed.targets.reports : []) {
    const source = findSource(row?.evidenceId, 'broker-report')
    const target = toNullableNumber(row?.target)
    const firm = targetFirmIdentity(row?.firm)
    if (
      !source ||
      !isIdentifiableTargetFirm(firm) ||
      firm !== targetFirmIdentity(source.firm) ||
      target == null ||
      target <= 0 ||
      target !== toNullableNumber(source.target) ||
      parseTargetReportDay(row.date) !== source.date ||
      row.currency !== 'TWD' ||
      source.currency !== 'TWD' ||
      sources.some(
        (other) =>
          other?.kind === 'broker-report' &&
          other.code === code &&
          targetFirmIdentity(other.firm) === firm &&
          parseTargetReportDay(other.date) === source.date &&
          toNullableNumber(other.target) != null &&
          toNullableNumber(other.target) !== target
      )
    ) {
      rejected.push({ kind: 'target', reason: 'original-source-mismatch' })
      continue
    }
    const key = `${code}:${firm}:${source.date}:${target}`
    if (seen.has(key)) continue
    seen.add(key)
    reports.push({
      firm: textValue(source.firm),
      target,
      date: source.date,
      sourceDocumentId: source.sourceDocumentId,
      provenance: {
        // This is a source match, not an owner attestation or reader-registry approval.
        evidenceKind: 'original-source-matched',
        ...bindingFor(source),
        binding: {
          code,
          firm: source.firm,
          target,
          reportDate: source.date,
          source: source.sourceDocumentId,
        },
      },
    })
  }

  const values = {}
  const evidence = {}
  const dates = new Set()
  const periods = new Map()
  for (const [field, unit] of Object.entries(FUNDAMENTAL_UNITS)) {
    const candidate = parsed?.fundamentals?.[field]
    if (candidate == null) continue
    const citation = parsed?.fundamentals?.evidence?.[field]
    const source = findSource(citation?.evidenceId, 'fundamentals-release')
    const value = toNullableNumber(candidate)
    const periodKey = field.startsWith('revenue') ? 'revenueMonth' : 'quarter'
    const periodPattern =
      periodKey === 'revenueMonth' ? /^\d{4}\/(0[1-9]|1[0-2])$/ : /^\d{4}Q[1-4]$/
    if (
      !source ||
      source.field !== field ||
      value == null ||
      value !== toNullableNumber(source.value) ||
      source.unit !== unit ||
      citation.unit !== unit ||
      !periodPattern.test(textValue(source.period)) ||
      citation.period !== source.period ||
      parsed.fundamentals[periodKey] !== source.period ||
      parseTargetReportDay(citation.date) !== source.date ||
      sources.some(
        (other) =>
          other?.kind === 'fundamentals-release' &&
          other.code === code &&
          other.field === field &&
          other.period === source.period &&
          (other.unit !== unit ||
            (toNullableNumber(other.value) != null && toNullableNumber(other.value) !== value))
      )
    ) {
      rejected.push({ kind: 'fundamental', field, reason: 'original-source-mismatch' })
      continue
    }
    values[field] = value
    evidence[field] = { ...bindingFor(source), unit, period: source.period }
    dates.add(source.date)
    const fieldPeriods = periods.get(periodKey) || new Set()
    fieldPeriods.add(source.period)
    periods.set(periodKey, fieldPeriods)
  }
  // The current dossier schema has one updatedAt and one period per group. Do not
  // label observations from different releases/periods with a shared fabricated date.
  const incompatible = dates.size > 1 || [...periods.values()].some((items) => items.size > 1)
  if (incompatible)
    rejected.push({ kind: 'fundamentals', reason: 'mixed-release-dates-or-periods' })
  const fundamentals =
    Object.keys(values).length && !incompatible
      ? {
          ...values,
          ...Object.fromEntries([...periods].map(([key, items]) => [key, [...items][0]])),
          updatedAt: [...dates][0],
          source: [...new Set(Object.values(evidence).map((item) => item.sourceDocumentId))].join(
            '; '
          ),
          evidence,
        }
      : null
  return {
    fundamentals,
    targets: { reports },
    validation: {
      status: !sources.length
        ? 'original-sources-unavailable'
        : reports.length || fundamentals
          ? 'source-matched'
          : 'no-matched-data',
      rejected,
    },
  }
}

function buildResearchExtractPromptPayload({ report, stock, dossier, originalSources }) {
  const sourceLabel = 'research report text / dossier summary / report metadata'
  const modelDossier = projectHoldingDossierForModel(dossier)

  return {
    system: applyAccuracyGatePrompt(
      `你是台股研究資料抽取器。你的任務是從研究報告文字中抽出可回寫到持股 dossier 的結構化資料。
只能抽出文字裡有明確提到的數字或來源，不可猜測。
0 不是缺值佔位符。除非原文真的明確寫出 0，否則缺資料一律填 null，不可用 0 代替。
目標價資料規則：
- 只提出原始來源包能逐項對應的券商報告候選；firm、target、報告日、currency 與 evidenceId 必須符合原件
- AI 自估目標價、研究日期、新聞日期與既有 dossier 不算原始來源，缺證填空陣列
- 基本面每個數字需附 evidenceId、原始發布日 date、period、unit；不得用研究日或 updatedAt 補日期
如果沒有明確資料，就填 null 或空陣列。
回傳純 JSON，不要 markdown，不要額外說明。

格式：
{
  "fundamentals": {
    "revenueMonth": "YYYY/MM" 或 null,
    "revenueYoY": 數字或 null,
    "revenueMoM": 數字或 null,
    "quarter": "YYYYQn" 或 null,
    "eps": 數字或 null,
    "grossMargin": 數字或 null,
    "roe": 數字或 null,
    "evidence": { "eps": { "evidenceId": "原件 ID", "date": "YYYY-MM-DD", "period": "YYYYQn", "unit": "TWD/share" } }
  },
  "targets": {
    "reports": [
      { "firm": "券商", "target": 數字, "date": "YYYY-MM-DD", "currency": "TWD", "evidenceId": "原件 ID" }
    ]
  }
}`,
      { sourceLabel }
    ),
    user: applyAccuracyGatePrompt(
      `股票：${stock?.name || report.name || ''}(${report.code})
研究日期（不是原始資料日）：${report.date || ''}

伺服器提供的原始來源包：
${JSON.stringify(originalSources)}

現有 dossier 摘要：
${JSON.stringify(modelDossier, null, 2)}

研究全文：
${report.text}

請抽出可回寫的財報/營收/目標價資料。若數字只是模糊描述或沒有明確來源，不要硬填。沒有明確數字時請填 null，不要填 0。`,
      { sourceLabel }
    ),
  }
}

export function createResearchExtractHandler({
  resolveOriginalSources = loadOriginalSources,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

    try {
      const { report, stock, dossier } = req.body || {}
      if (
        typeof report?.code !== 'string' ||
        !report.code.trim() ||
        typeof report?.text !== 'string' ||
        !report.text.trim()
      ) {
        return res.status(400).json({ error: '缺少 report.code 或 report.text' })
      }

      const originalSources = await resolveOriginalSources(report.code)
      if (!Array.isArray(originalSources) || !originalSources.length) {
        return res.status(200).json(
          validateResearchExtraction(null, {
            code: report.code,
            originalSources: [],
            today: formatTaipeiDate(new Date()),
          })
        )
      }
      ensureAiConfigured()
      const prompts = buildResearchExtractPromptPayload({ report, stock, dossier, originalSources })

      const data = await callAiRaw({
        system: prompts.system,
        maxTokens: 900,
        allowThinking: false,
        messages: [
          {
            role: 'user',
            content: prompts.user,
          },
        ],
      })

      const text = extractText(data)
        .replace(/```json|```/g, '')
        .trim()
      const parsed = JSON.parse(text)
      return res.status(200).json(
        validateResearchExtraction(parsed, {
          code: report.code,
          originalSources,
          today: formatTaipeiDate(new Date()),
        })
      )
    } catch (err) {
      return res.status(500).json({ error: '研究資料抽取失敗', detail: err.message })
    }
  }
}

export default withApiAuth(createResearchExtractHandler())
