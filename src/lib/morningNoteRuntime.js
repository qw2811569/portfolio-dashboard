// @ts-check
import { detectForbiddenProse } from './stockSignalContract.js'

const MORNING_NOTE_TEXT_FIELDS = ['headline', 'summary', 'lead']
const MORNING_NOTE_ITEM_FIELDS = ['title', 'body']
const MORNING_NOTE_COLLECTION_FIELDS = ['items', 'focusPoints']

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeText(value) {
  return String(value || '').trim()
}

function normalizeWarningHits(value) {
  const hits = []
  const seen = new Set()
  for (const hit of Array.isArray(value) ? value : []) {
    const normalized = normalizeText(hit)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    hits.push(normalized.slice(0, 80))
    if (hits.length >= 8) break
  }
  return hits
}

function normalizeMorningNoteQualityWarningEntry(warning) {
  if (!isRecord(warning)) return null
  const source = normalizeText(warning.source).slice(0, 80)
  const hits = normalizeWarningHits(warning.hits)
  if (!source || hits.length === 0) return null
  return { source, hits }
}

function getQualityWarningKey(warning) {
  return `${warning.source}:${warning.hits.join('|')}`
}

export function normalizeMorningNoteQualityWarnings(value = []) {
  const warnings = []
  const seen = new Set()
  for (const warning of Array.isArray(value) ? value : []) {
    const normalized = normalizeMorningNoteQualityWarningEntry(warning)
    if (!normalized) continue
    const key = getQualityWarningKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    warnings.push(normalized)
    if (warnings.length >= 12) break
  }
  return warnings
}

export function normalizeMorningNoteAnalysisTrace(value) {
  if (!isRecord(value)) return null
  const steps = isRecord(value.steps) ? value.steps : {}
  const qualityWarnings = normalizeMorningNoteQualityWarnings(steps.qualityWarnings)
  if (qualityWarnings.length === 0) return null
  return {
    steps: {
      qualityWarnings,
    },
  }
}

function scanTextField(source, value) {
  const hits = detectForbiddenProse(value, '股票')
  return hits.length > 0 ? { source: `morningNote.${source}`, hits } : null
}

function detectMorningNoteForbiddenProse(report) {
  if (!isRecord(report)) return []
  const warnings = []
  for (const field of MORNING_NOTE_TEXT_FIELDS) {
    const warning = scanTextField(field, report[field])
    if (warning) warnings.push(warning)
  }

  for (const collectionField of MORNING_NOTE_COLLECTION_FIELDS) {
    const items = Array.isArray(report[collectionField]) ? report[collectionField] : []
    items.forEach((item, index) => {
      if (!isRecord(item)) return
      for (const field of MORNING_NOTE_ITEM_FIELDS) {
        const warning = scanTextField(`${collectionField}[${index}].${field}`, item[field])
        if (warning) warnings.push(warning)
      }
    })
  }

  return normalizeMorningNoteQualityWarnings(warnings)
}

export function withMorningNoteQualityWarnings(report) {
  if (!isRecord(report)) return report
  const newWarnings = detectMorningNoteForbiddenProse(report)
  if (newWarnings.length === 0) return report

  const trace = isRecord(report.analysisTrace) ? report.analysisTrace : {}
  const steps = isRecord(trace.steps) ? trace.steps : {}
  const qualityWarnings = normalizeMorningNoteQualityWarnings([
    ...normalizeMorningNoteQualityWarnings(steps.qualityWarnings),
    ...newWarnings,
  ])

  report.analysisTrace = {
    ...trace,
    steps: {
      ...steps,
      qualityWarnings,
    },
  }
  return report
}
