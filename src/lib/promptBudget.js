import { calculateHoldingCostBasis, calculateHoldingMarketValue } from './holdingMath.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'

/**
 * Resolve a holding's prompt-priority sort weight using the canonical fallback chain:
 *   1. Market value (`value`)
 *   2. Price × qty (`price * qty`)
 *   3. Cost × qty (`cost * qty`) — FOR SORTING ONLY; never display cost as market value.
 * In this project `price === 0` means no market quote, so falling back to `cost * qty` when
 * `value === 0` and `price === 0` is intentional.
 * Preserves genuine `0` when inputs cleanly evaluate to 0, and returns `null` when all three
 * sources are unavailable so callers sort those holdings strictly last.
 *
 * @param {{ value?: unknown, price?: unknown, cost?: unknown, qty?: unknown }} [input]
 * @returns {number | null}
 */
export function resolveHoldingPromptWeight({ value, price, cost, qty } = {}) {
  const parsedValue = parseFormattedNumber(value)
  if (parsedValue != null && parsedValue > 0) return parsedValue

  const parsedQty = parseFormattedNumber(qty)
  const parsedPrice = parseFormattedNumber(price)
  if (parsedPrice != null && parsedPrice > 0 && parsedQty != null && parsedQty > 0) {
    return calculateHoldingMarketValue(parsedPrice, parsedQty)
  }

  const parsedCost = parseFormattedNumber(cost)
  if (parsedCost != null && parsedCost > 0 && parsedQty != null && parsedQty > 0) {
    return calculateHoldingCostBasis(parsedCost, parsedQty)
  }

  // Genuine zero position:
  // - qty === 0 (sold / closed position), OR
  // - explicit zero cost basis (parsedCost === 0) with non-negative qty, OR
  // - explicit value === 0 when NOT an unpriced held position (price === 0 with qty > 0 means no quote).
  const isUnpricedHeld =
    parsedQty != null && parsedQty > 0 && !(parsedPrice != null && parsedPrice > 0)
  if (
    parsedQty === 0 ||
    (parsedQty != null && parsedQty >= 0 && parsedCost === 0) ||
    (parsedValue === 0 && !isUnpricedHeld)
  ) {
    return 0
  }

  return null
}

/**
 * Descending weight comparator that places `null`/unreadable weights strictly last (even after `0`).
 *
 * @param {unknown} leftWeight
 * @param {unknown} rightWeight
 * @returns {number}
 */
export function comparePromptWeightDesc(leftWeight, rightWeight) {
  const left = parseFormattedNumber(leftWeight)
  const right = parseFormattedNumber(rightWeight)
  if (left == null && right == null) return 0
  if (left == null) return 1
  if (right == null) return -1
  return right - left
}

function normalizePromptText(value) {
  return String(value ?? '').trim()
}

const DEFAULT_TRUNCATION_ELLIPSIS = '\n...(已截斷)'

export function truncatePromptText(
  text,
  maxChars,
  { ellipsis = DEFAULT_TRUNCATION_ELLIPSIS } = {}
) {
  const source = normalizePromptText(text)
  const budget = Number(maxChars)
  if (!Number.isFinite(budget) || budget <= 0) return ''
  if (source.length <= budget) return source

  const suffix = normalizePromptText(ellipsis)
  const keep = Math.max(0, budget - suffix.length)
  const head = source.slice(0, keep).trimEnd()
  return head ? `${head}${suffix}` : suffix.slice(0, budget)
}

function normalizeExtraOmittedCount(value) {
  return Number.isInteger(value) && value > 0 ? value : 0
}

/**
 * Select complete entries that fit alongside their exact omission note in one pass.
 * Searches k from maxKeep down to 1 so note(k) + entries[0..k-1] is guaranteed <= budget
 * with zero oscillation and zero half-cut entries. When even 1 complete entry cannot fit,
 * falls back to truncating the top-ranked entry under an honest 0-complete-entries note.
 */
function selectBudgetedEntries({
  normalizedEntries,
  fullText,
  maxChars,
  maxEntries,
  outerOmitted,
  noteJoiner,
  entryJoiner,
  buildNote,
}) {
  const budget = toNullableNumber(maxChars)
  if (budget != null && budget > 0) {
    // When outer caller omitted entries, check whether all inner entries still fit intact
    // with the outer omission note before cutting down to maxEntries.
    if (outerOmitted > 0) {
      const outerNote = buildNote({
        omittedEntries: [],
        totalOmittedCount: outerOmitted,
        retainedCount: normalizedEntries.length,
      })
      const combinedAll = fullText ? `${outerNote}${noteJoiner}${fullText}` : outerNote
      if (combinedAll.length <= budget) {
        return {
          text: combinedAll,
          truncated: true,
          retainedKeys: normalizedEntries.map((entry) => entry.key),
          omittedKeys: [],
        }
      }
    }

    const ranked = [...normalizedEntries].sort(
      (a, b) => comparePromptWeightDesc(a.weight, b.weight) || a.index - b.index
    )
    const maxKeep = Math.min(ranked.length, Math.max(1, maxEntries))

    for (let k = maxKeep; k >= 1; k -= 1) {
      const kept = ranked.slice(0, k)
      const keptIndexes = new Set(kept.map((entry) => entry.index))
      const omittedEntries = normalizedEntries.filter((entry) => !keptIndexes.has(entry.index))
      const note = buildNote({
        omittedEntries,
        totalOmittedCount: omittedEntries.length + outerOmitted,
        retainedCount: k,
      })
      const candidate = `${note}${noteJoiner}${kept.map((entry) => entry.text).join(entryJoiner)}`
      if (candidate.length <= budget) {
        return {
          text: candidate,
          truncated: true,
          retainedKeys: kept.map((entry) => entry.key),
          omittedKeys: omittedEntries.map((entry) => entry.key),
        }
      }
    }

    const zeroNote = buildNote({
      omittedEntries: normalizedEntries,
      totalOmittedCount: normalizedEntries.length + outerOmitted,
      retainedCount: 0,
    })
    const fallbackSource = ranked[0] ? `${zeroNote}${noteJoiner}${ranked[0].text}` : zeroNote
    // Zero-complete-entries note can be shorter than the k=1 note, which would let ranked[0] fit
    // intact while claiming 0 complete entries; cap at length - 1 so entry 1 is always truncated.
    const fallbackLimit = ranked[0] ? Math.min(budget, fallbackSource.length - 1) : maxChars
    return {
      text: truncatePromptText(fallbackSource, fallbackLimit),
      truncated: true,
      retainedKeys: [],
      omittedKeys: normalizedEntries.map((entry) => entry.key),
    }
  }

  return {
    text: '',
    truncated: true,
    retainedKeys: [],
    omittedKeys: normalizedEntries.map((entry) => entry.key),
  }
}

export function formatRecentLessons(lessons, { limit = 3 } = {}) {
  return (Array.isArray(lessons) ? lessons : [])
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .slice(-Math.max(1, limit))
    .map((item) => `- [${item.date || '日期未填'}] ${item.text.trim()}`)
    .join('\n')
}

export function buildBudgetedHoldingSummary(
  entries,
  { maxChars = 3000, maxEntries = 5, joiner = '\n\n', extraOmittedCount = 0 } = {}
) {
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry, index) => {
      const text = normalizePromptText(entry?.text)
      if (!text) return null
      return {
        key: String(entry?.key || entry?.code || entry?.name || index),
        code: String(entry?.code || '').trim(),
        name: String(entry?.name || '').trim(),
        weight: parseFormattedNumber(entry?.weight),
        index,
        text,
      }
    })
    .filter(Boolean)

  const outerOmitted = normalizeExtraOmittedCount(extraOmittedCount)
  const fullText = normalizedEntries.map((entry) => entry.text).join(joiner)
  // Only short-circuit as "everything fits" for a finite positive budget with no outer omission.
  // An invalid budget (NaN / <=0 / Infinity) must NOT early-return the full text — truncatePromptText
  // treats it as invalid and emits '', so we fall through where nothing survives (Codex R3).
  if (outerOmitted === 0) {
    if (Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 && fullText.length <= maxChars) {
      return {
        text: fullText,
        truncated: false,
        retainedKeys: normalizedEntries.map((entry) => entry.key),
        omittedKeys: [],
      }
    }
  }

  return selectBudgetedEntries({
    normalizedEntries,
    fullText,
    maxChars,
    maxEntries,
    outerOmitted,
    noteJoiner: '\n\n',
    entryJoiner: joiner,
    buildNote: ({ omittedEntries, totalOmittedCount, retainedCount }) => {
      const omittedLabels = omittedEntries
        .map((entry) => entry.name || entry.code)
        .filter(Boolean)
        .slice(0, 6)
        .join('、')
      return [
        '【prompt budget】持股摘要過長，已省略較小部位',
        retainedCount > 0
          ? `${totalOmittedCount}檔，僅保留最大部位${retainedCount}檔`
          : `${totalOmittedCount}檔，僅保留0檔完整內容`,
        omittedLabels ? `（略過：${omittedLabels}${omittedEntries.length > 6 ? '…' : ''}）` : '',
      ]
        .filter(Boolean)
        .join('')
    },
  })
}

export function buildBudgetedCoverageContext(
  entries,
  { maxChars = 900, maxEntries = 5, joiner = '\n', extraOmittedCount = 0 } = {}
) {
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .map((entry, index) => {
      const text = normalizePromptText(entry?.text)
      if (!text) return null
      return {
        key: String(entry?.key || entry?.code || entry?.name || index),
        code: String(entry?.code || '').trim(),
        name: String(entry?.name || '').trim(),
        weight: parseFormattedNumber(entry?.weight),
        index,
        text,
      }
    })
    .filter(Boolean)

  const outerOmitted = normalizeExtraOmittedCount(extraOmittedCount)
  const fullText = normalizedEntries.map((entry) => entry.text).join(joiner)
  // Only short-circuit as "everything fits" for a finite positive budget with no outer omission.
  if (outerOmitted === 0) {
    if (Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 && fullText.length <= maxChars) {
      return {
        text: fullText,
        truncated: false,
        retainedKeys: normalizedEntries.map((entry) => entry.key),
        omittedKeys: [],
      }
    }
  }

  return selectBudgetedEntries({
    normalizedEntries,
    fullText,
    maxChars,
    maxEntries,
    outerOmitted,
    noteJoiner: '\n',
    entryJoiner: joiner,
    buildNote: ({ totalOmittedCount, retainedCount }) =>
      [
        '【prompt budget】供應鏈/主題 context 過長，已改為只保留核心部位',
        retainedCount > 0
          ? `${totalOmittedCount}檔已省略，僅保留${retainedCount}檔`
          : `${totalOmittedCount}檔已省略，僅保留0檔完整內容`,
      ].join(''),
  })
}

export function buildBudgetedBrainContext({
  fullText = '',
  userRulesText = '',
  recentLessonsText = '',
  maxChars = 1500,
}) {
  const normalizedFullText = normalizePromptText(fullText)
  if (normalizedFullText.length <= maxChars) {
    return {
      text: normalizedFullText,
      truncated: false,
    }
  }

  const fallback = [
    '══ 策略大腦（prompt budget mode）══',
    userRulesText ? `✅ 用戶確認規則：\n${userRulesText}` : '✅ 用戶確認規則：無',
    recentLessonsText ? `📚 最近 3 條教訓：\n${recentLessonsText}` : '📚 最近 3 條教訓：無',
    '⚠️ 其餘 AI 規則、候選規則、checklist 與統計資訊因 prompt 預算暫時省略。',
    '══════════════════════════',
  ]
    .filter(Boolean)
    .join('\n\n')

  return {
    text: truncatePromptText(fallback, maxChars),
    truncated: true,
  }
}
