import { parseFormattedNumber } from './numericUtils.js'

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
    return parsedPrice * parsedQty
  }

  const parsedCost = parseFormattedNumber(cost)
  if (parsedCost != null && parsedCost > 0 && parsedQty != null && parsedQty > 0) {
    return parsedCost * parsedQty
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

/**
 * Assemble `[note, ...entries]` exactly the way the budgeted builders do (note joined to the entry
 * block by `noteJoiner`, entries joined to each other by `entryJoiner`), and report which entries
 * actually survived the final truncatePromptText — by POSITION, not by substring or key.
 *
 * A `text.includes(entry.text)` check is unsound: it matches duplicate text, an entry's text embedded
 * in another entry's cut tail, or text that only appears inside the note. Instead we record each
 * entry's [start,end) offset in the assembled string and mark it survived only when its end lies within
 * the visible head (the same `budget - suffix.length` boundary truncatePromptText keeps). Entries are
 * tracked by their original index so duplicate keys never collapse.
 * @returns {{ text: string, survivors: Array<{ index: number, key: string }> }}
 */
function assembleBudgetedText(note, orderedEntries, { noteJoiner, entryJoiner, maxChars }) {
  let combined = note || ''
  const spans = []
  orderedEntries.forEach((entry, position) => {
    if (combined) combined += position === 0 ? noteJoiner : entryJoiner
    combined += entry.text
    spans.push({ entry, end: combined.length })
  })

  const text = truncatePromptText(combined, maxChars)
  const source = normalizePromptText(combined)
  const budget = Number(maxChars)
  // Mirror truncatePromptText exactly: an invalid budget (NaN / <=0) makes it emit '' — so NOTHING
  // reached the prompt and no entry survived (keep = 0). Otherwise keep = the whole thing when it fits,
  // else the visible-head boundary (budget - suffix length). Without the invalid-budget case, keep would
  // fall back to source.length and retainedKeys would overstate while text is empty (Codex R2).
  let keep = 0
  if (Number.isFinite(budget) && budget > 0) {
    keep =
      source.length > budget
        ? Math.max(0, budget - normalizePromptText(DEFAULT_TRUNCATION_ELLIPSIS).length)
        : source.length
  }
  const survivors = spans.filter((span) => span.end <= keep).map((span) => span.entry)
  return { text, survivors }
}

function assembleWithFinalOmissionNote({
  allEntries,
  orderedRetained,
  extraOmittedCount,
  buildNote,
  noteJoiner,
  entryJoiner,
  maxChars,
}) {
  const outerOmitted =
    Number.isInteger(extraOmittedCount) && extraOmittedCount > 0 ? extraOmittedCount : 0
  const initialRetainedIndexes = new Set(orderedRetained.map((entry) => entry.index))
  const initialOmitted = allEntries.filter((entry) => !initialRetainedIndexes.has(entry.index))
  let note = buildNote({
    omittedEntries: initialOmitted,
    totalOmittedCount: initialOmitted.length + outerOmitted,
    retainedCount: orderedRetained.length,
  })
  let result = assembleBudgetedText(note, orderedRetained, {
    noteJoiner,
    entryJoiner,
    maxChars,
  })

  // Recompute the omission note from the entries that ACTUALLY survived char truncation,
  // combining outer and inner omissions into a single honest count.
  for (let pass = 0; pass < 4; pass += 1) {
    const survivorIndexes = new Set(result.survivors.map((entry) => entry.index))
    const finalOmitted = allEntries.filter((entry) => !survivorIndexes.has(entry.index))
    const nextNote = buildNote({
      omittedEntries: finalOmitted,
      totalOmittedCount: finalOmitted.length + outerOmitted,
      retainedCount: result.survivors.length,
    })
    if (nextNote === note) break
    note = nextNote
    result = assembleBudgetedText(note, orderedRetained, {
      noteJoiner,
      entryJoiner,
      maxChars,
    })
  }

  return result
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

  const outerOmitted =
    Number.isInteger(extraOmittedCount) && extraOmittedCount > 0 ? extraOmittedCount : 0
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

  const orderedRetained = [...normalizedEntries]
    .sort((a, b) => comparePromptWeightDesc(a.weight, b.weight) || a.index - b.index)
    .slice(0, Math.max(1, maxEntries))

  // retainedKeys and the omission note must reflect what ACTUALLY reached the prompt after final
  // char truncation, merging any outer omission count into the same single sentence.
  const { text, survivors } = assembleWithFinalOmissionNote({
    allEntries: normalizedEntries,
    orderedRetained,
    extraOmittedCount: outerOmitted,
    buildNote: ({ omittedEntries, totalOmittedCount, retainedCount }) => {
      const omittedLabels = omittedEntries
        .map((entry) => entry.name || entry.code)
        .filter(Boolean)
        .slice(0, 6)
        .join('、')
      return [
        '【prompt budget】持股摘要過長，已省略較小部位',
        `${totalOmittedCount}檔，僅保留最大部位${retainedCount}檔`,
        omittedLabels ? `（略過：${omittedLabels}${omittedEntries.length > 6 ? '…' : ''}）` : '',
      ]
        .filter(Boolean)
        .join('')
    },
    noteJoiner: '\n\n',
    entryJoiner: joiner,
    maxChars,
  })
  const survivorIndexes = new Set(survivors.map((entry) => entry.index))
  return {
    text,
    truncated: true,
    retainedKeys: survivors.map((entry) => entry.key),
    omittedKeys: normalizedEntries
      .filter((entry) => !survivorIndexes.has(entry.index))
      .map((entry) => entry.key),
  }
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

  const outerOmitted =
    Number.isInteger(extraOmittedCount) && extraOmittedCount > 0 ? extraOmittedCount : 0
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

  const orderedRetained = [...normalizedEntries]
    .sort((a, b) => comparePromptWeightDesc(a.weight, b.weight) || a.index - b.index)
    .slice(0, Math.max(1, maxEntries))

  // Survivors and omission count decided by final char-truncated positions (#46 / PD-96 M5).
  const { text, survivors } = assembleWithFinalOmissionNote({
    allEntries: normalizedEntries,
    orderedRetained,
    extraOmittedCount: outerOmitted,
    buildNote: ({ totalOmittedCount, retainedCount }) =>
      [
        '【prompt budget】供應鏈/主題 context 過長，已改為只保留核心部位',
        `${totalOmittedCount}檔已省略，僅保留${retainedCount}檔`,
      ].join(''),
    noteJoiner: '\n',
    entryJoiner: joiner,
    maxChars,
  })
  const survivorIndexes = new Set(survivors.map((entry) => entry.index))
  return {
    text,
    truncated: true,
    retainedKeys: survivors.map((entry) => entry.key),
    omittedKeys: normalizedEntries
      .filter((entry) => !survivorIndexes.has(entry.index))
      .map((entry) => entry.key),
  }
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
