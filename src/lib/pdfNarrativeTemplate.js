// @ts-check

import { parseTodayPnl } from './dailyPnlAggregate.js'
import { roundDecimal, roundForSignedDisplay, toNullableNumber } from './numericUtils.js'

/**
 * Deterministic PDF narrative templates for P3-P5.
 *
 * Source-of-truth: v2 sprint plan §4 item 2.3 and HANDOFF.md §3.6.
 * The template only uses structured payload facts already available to
 * the static print renderer; it does not call an LLM or invent events.
 */

function safeArray(value) {
  return Array.isArray(value) ? value : []
}

function fmtSignedMoney(value) {
  const num = roundForSignedDisplay(roundDecimal(value, 0), 0)
  if (num == null) return '--'
  return `${num >= 0 ? '+' : ''}${num.toLocaleString('en-US')}`
}

function fmtSignedPct(value, digits = 2) {
  const num = roundForSignedDisplay(value, digits)
  if (num == null) return '--'
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}%`
}

function fmtPct(value, digits = 1) {
  const number = toNullableNumber(value)
  return number == null ? '--' : `${number.toFixed(digits)}%`
}

function toneForPnl(value) {
  const pnl = toNullableNumber(value) ?? 0
  if (pnl > 0) {
    return {
      directionWord: '撐住整天的加分',
      titleVerb: '帶頭加分',
      leadVerb: '領漲',
      secondVerb: '同向再添',
    }
  }
  if (pnl < 0) {
    return {
      directionWord: '今天的拖累',
      titleVerb: '壓住今天',
      leadVerb: '領跌',
      secondVerb: '同向再扣',
    }
  }
  return {
    directionWord: '整理盤面',
    titleVerb: '留在原地',
    leadVerb: '原地整理',
    secondVerb: '同步整理',
  }
}

function rankIndustries(allocation) {
  return safeArray(allocation)
    .slice()
    .sort((a, b) => {
      const diff =
        Math.abs(parseTodayPnl(b?.todayPnl) ?? 0) - Math.abs(parseTodayPnl(a?.todayPnl) ?? 0)
      if (diff !== 0) return diff
      return (toNullableNumber(b?.value) ?? 0) - (toNullableNumber(a?.value) ?? 0)
    })
}

function changesForIndustry(changes, industry, count) {
  return safeArray(changes)
    .filter((row) => row && row.industry === industry)
    .slice()
    .sort((a, b) => {
      const diff =
        Math.abs(parseTodayPnl(b?.todayPnl) ?? 0) - Math.abs(parseTodayPnl(a?.todayPnl) ?? 0)
      if (diff !== 0) return diff
      return String(a?.code || '').localeCompare(String(b?.code || ''), 'zh-Hant')
    })
    .slice(0, count)
}

function compareTopRows(top, second, sectionTone) {
  if (!top) return '本章沒有可引用的持倉變動。'
  const topName = String(top.name || top.code || '未命名持倉')
  const topPct = fmtSignedPct(top.changePct, 2)
  if (!second) {
    return `${topName} 以 ${topPct} ${sectionTone.leadVerb}，單檔貢獻 ${fmtSignedMoney(
      top.todayPnl
    )}。`
  }
  const secondName = String(second.name || second.code || '第二檔持倉')
  const secondPct = fmtSignedPct(second.changePct, 2)
  const sameDirection =
    (toNullableNumber(top.changePct) ?? 0) === 0 ||
    (toNullableNumber(second.changePct) ?? 0) === 0 ||
    Math.sign(toNullableNumber(top.changePct) ?? 0) ===
      Math.sign(toNullableNumber(second.changePct) ?? 0)
  if (sameDirection) {
    return `${topName} 以 ${topPct} ${sectionTone.leadVerb}，${secondName} ${sectionTone.secondVerb} ${secondPct}。`
  }
  return `${topName} 以 ${topPct} ${sectionTone.leadVerb}，${secondName} 反向收 ${secondPct}。`
}

function quotableMetric(row) {
  if (!row) return '「無可引用的持倉指標」'
  const name = String(row.name || row.code || '未命名持倉')
  return `「${name} ${fmtSignedPct(row.changePct, 2)} / ${fmtSignedMoney(row.todayPnl)}」`
}

function emptySection(rank) {
  return {
    rank,
    sectionLabel: `§ 2.${rank + 1}`,
    industry: '',
    title: '今日無顯著主題',
    kicker: 'No theme strong enough to lead this slot today.',
    paragraphs: ['今天沒有足夠的產業資料可產生章節導語。'],
    pullQuote: '「無可引用的持倉指標」',
    closing: '收尾：本章沒有可計算的產業損益。',
  }
}

function buildSection(rank, industryRow, payload) {
  if (!industryRow) return emptySection(rank)
  const industry = String(industryRow.industry || '其他')
  const todayPnl = parseTodayPnl(industryRow.todayPnl)
  const count = toNullableNumber(industryRow.count) ?? 0
  const pricedCount = toNullableNumber(industryRow.pricedCount) ?? count
  const todayPnlCount = toNullableNumber(industryRow.todayPnlCount) ?? count
  const weightPct = toNullableNumber(industryRow.weightPct) ?? 0
  const tone = toneForPnl(todayPnl)
  const rows = changesForIndustry(payload?.changes, industry, 3)
  const top = rows[0]
  const second = rows[1]
  const hasIncompletePriceCoverage = pricedCount < count
  const hasIncompletePnlCoverage = todayPnlCount < count
  const coverageLabel = hasIncompletePriceCoverage
    ? `已定價 ${pricedCount}/${count} 檔`
    : hasIncompletePnlCoverage
      ? `損益可計 ${todayPnlCount}/${count} 檔`
      : `${count} 檔合計`
  const subtotalLabel =
    hasIncompletePriceCoverage || hasIncompletePnlCoverage
      ? `${coverageLabel}，已知損益 ${fmtSignedMoney(todayPnl)}`
      : `${coverageLabel} ${fmtSignedMoney(todayPnl)}`
  const titleSubtotal =
    hasIncompletePriceCoverage || hasIncompletePnlCoverage
      ? `${coverageLabel} · 已知 ${fmtSignedMoney(todayPnl)}`
      : `${coverageLabel} ${fmtSignedMoney(todayPnl)}`
  const lede = `${industry} 是今天 ${tone.directionWord}，${subtotalLabel}，佔組合 ${fmtPct(
    weightPct,
    1
  )}。`
  const comparison = compareTopRows(top, second, tone)
  const closing = `${
    hasIncompletePriceCoverage || hasIncompletePnlCoverage ? '已知貢獻' : '合計貢獻'
  } ${fmtSignedMoney(todayPnl)} 到今日總損益。`
  return {
    rank,
    sectionLabel: `§ 2.${rank + 1}`,
    industry,
    title: `${industry} ${tone.titleVerb}，${titleSubtotal}`,
    kicker:
      hasIncompletePriceCoverage || hasIncompletePnlCoverage
        ? `${industry} · ${coverageLabel} · today ${fmtSignedMoney(todayPnl)}`
        : `${industry} · ${count} holdings · today ${fmtSignedMoney(todayPnl)}`,
    paragraphs: [lede, `${comparison} ${closing}`],
    pullQuote: quotableMetric(top),
    closing,
  }
}

/**
 * @param {Record<string, any> | null | undefined} payload
 * @param {number} [count]
 */
export function buildPdfNarrativeSections(payload, count = 3) {
  const ranked = rankIndustries(payload?.industryAllocation)
  return Array.from({ length: count }, (_, rank) => buildSection(rank, ranked[rank], payload || {}))
}

/**
 * Backward-friendly singular accessor for callers that render one page at a time.
 *
 * @param {Record<string, any> | null | undefined} payload
 * @param {number} [rank]
 */
export function buildPdfNarrativeTemplate(payload, rank = 0) {
  return buildPdfNarrativeSections(payload, rank + 1)[rank]
}
