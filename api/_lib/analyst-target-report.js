import { toNullableNumber } from '../../src/lib/numericUtils.js'
import {
  automaticTargetDateFields,
  readAutomaticTargetChannel,
} from '../../src/lib/portfolioReadings.js'

const sourceUrlFields = ['sourceUrl', 'source_url', 'reportUrl', 'url']

function firstText(...values) {
  return values.find((value) => typeof value === 'string' && value.trim())?.trim() || null
}

export function parseAnalystSourceUrl(value) {
  const url = firstText(value)
  const authority = url?.match(/^https?:\/\/([^\\\s/?#]+)[^\\\s]*$/i)?.[1]
  // As in ownerTargetReport.js, do not let URL parse a second scheme as the host.
  return authority && !/https?:$/i.test(authority) && URL.canParse(url) ? url : null
}

export function buildAnalystTargetReportFields(item) {
  const ingestionChannel = readAutomaticTargetChannel(item) || 'analyst-reports'
  const sourceUrl =
    [...sourceUrlFields.map((field) => item[field]), item.provenance?.sourceUrl]
      .map(parseAnalystSourceUrl)
      .find(Boolean) || null
  const sourceDocumentId = firstText(item.sourceDocumentId, item.provenance?.sourceDocumentId)
  const documentHash = firstText(item.documentHash, item.contentHash)
  const observationId = firstText(item.observationId, item.id, item.hash)
  const evidence = firstText(item.evidence, item.targetEvidence, item.sourceQuote)
  return {
    // None of the current automated sources can prove the original report's publication day.
    ...automaticTargetDateFields(item),
    sourceUrl,
    ...(sourceDocumentId ? { sourceDocumentId } : {}),
    ...(documentHash ? { documentHash } : {}),
    ...(observationId ? { observationId } : {}),
    ...(evidence ? { evidence } : {}),
    provenance: { evidenceKind: 'unknown', ingestionChannel },
  }
}

export function normalizeAnalystTargetItems(payload) {
  if (!Array.isArray(payload?.items)) return payload
  return {
    ...payload,
    items: payload.items.map((item) => {
      const target = toNullableNumber(item?.target)
      if (target == null || target <= 0) return item
      const urls = Object.fromEntries(
        sourceUrlFields
          .filter((field) => Object.hasOwn(item, field))
          .map((field) => [field, parseAnalystSourceUrl(item[field])])
      )
      // The portfolio writer and reader also consult URL aliases when sourceUrl is absent.
      const normalized = { ...item, ...urls, ...buildAnalystTargetReportFields(item) }
      delete normalized.reportDate
      return normalized
    }),
  }
}
