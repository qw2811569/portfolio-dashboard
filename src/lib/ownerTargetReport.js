// @ts-check
import { formatTaipeiDate } from './datetime.js'
import { toNullableNumber } from './numericUtils.js'
import {
  parseTargetReportDay,
  readTargetEligibility,
  isIdentifiableTargetFirm,
} from './targetEligibility.js'
import { targetTransactionMessage, targetExactIdentity } from './targetReportMerge.js'

/** Only the explicit manual form submission may create an owner attestation. */
/** @param {any} input @param {{badDateInput?: boolean, today?: string}} [options] */
export function buildOwnerTargetReport(
  input,
  { badDateInput = false, today = formatTaipeiDate() } = {}
) {
  const code = String(input.code || '').trim()
  const firm = String(input.firm || '').trim() || '手動輸入'
  const target = toNullableNumber(input.target)
  const rawDate = String(input.date || '').trim()
  const date = parseTargetReportDay(rawDate)
  const sourceUrl = String(input.sourceUrl || '').trim()
  if (badDateInput || (rawDate && (!date || date > today)))
    return { error: '報告發布日需為今天或更早的完整日期，未提交' }
  if (sourceUrl) {
    let url
    try {
      url = new URL(sourceUrl)
    } catch {
      /* rejected below */
    }
    const authority = sourceUrl.match(/^https?:\/\/([^/?#]*)/i)?.[1] || ''
    if (!/^https?:\/\/[^\s]+$/i.test(sourceUrl) || !url?.hostname || /https?:$/i.test(authority))
      return { error: '報告來源需為 http:// 或 https:// 開頭的連結，未提交' }
  }
  if (!code || target == null || target <= 0) return { error: '目標資料無效，未提交' }
  const row = {
    code,
    firm,
    target,
    date,
    sourceUrl,
    ...(date && sourceUrl
      ? {
          provenance: {
            evidenceKind: 'owner-attested',
            ingestionChannel: 'owner-form',
            attestedBy: 'owner',
            // Stable per observation: retrying an identical submission remains unchanged.
            attestationId: JSON.stringify([code, firm, target, date, sourceUrl]),
            binding: { code, firm, target, reportDate: date, source: sourceUrl },
          },
        }
      : {}),
  }
  return { row }
}

/** Describe eligibility using the same reader and conflict ledger as consumer surfaces. */
/** @param {any} state @param {any[]} batch */
export function describeSubmittedTargetReports(state, batch) {
  return batch.map((submitted) => {
    const code = String(submitted.code || '').trim()
    const entry = state?.[code] || {}
    const read = readTargetEligibility({
      code,
      targets: entry.reports,
      targetConflicts: entry.targetConflicts,
    })
    const row = read.rows.find(
      (item) => targetExactIdentity(item.row, code) === targetExactIdentity(submitted, code)
    )
    return {
      eligible: row?.eligible === true,
      reason:
        !submitted.date || !submitted.sourceUrl
          ? 'missing-evidence'
          : !isIdentifiableTargetFirm(submitted.firm)
            ? 'unknown-firm'
            : row?.dateStatus === 'conflict'
              ? 'conflict'
              : 'unqualified',
    }
  })
}

/** @param {any} result */
export function manualTargetTransactionMessage(result) {
  if (
    result?.requestedCount > 1 ||
    result?.status !== 'saved' ||
    result?.persistenceStatus !== 'saved'
  )
    return targetTransactionMessage(result)
  const qualification = result.reportQualifications?.[0]
  if (qualification?.eligible) return '已保存，已納入券商資料'
  if (qualification?.reason === 'missing-evidence') return '已保存為參考，報告日期或來源尚未核對'
  if (qualification?.reason === 'unknown-firm')
    return '已保存為參考，券商名稱無法辨識，未納入券商資料'
  if (qualification?.reason === 'conflict')
    return '已保存為參考；這家券商有同日報告數值衝突，待釐清'
  return '已保存為參考，未納入券商資料'
}
