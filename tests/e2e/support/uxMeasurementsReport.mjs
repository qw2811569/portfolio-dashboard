// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D3; Codex R13 F4): the UX-21 measurements report, moved out of
// uxSimulation.spec.mjs so the code that WRITES the Markdown and the code that computes its screenshot links run here,
// executed by tests/scripts/ux-measurements-report.test.js. One `markdownPath` decides both where the Markdown is
// written and what its links are relative to — a link anchored to one file while the table is written to another
// (or a table that never carries the links) cannot be expressed here. No Playwright import.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { measurementLink } from './evidenceConsumers.mjs'

const PROJECT_ORDER = ['ios-safari', 'chromium']

/** rows previously persisted at `jsonPath`, or [] when the file is missing or not a JSON array */
function readRows(jsonPath) {
  if (!existsSync(jsonPath)) return []
  try {
    const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * The Markdown table for `rows`; each screenshot cell links to the cited file relative to `markdownPath`.
 * @param {{ phase: string, rows: Record<string, any>[], markdownPath: string, rootDir: string }} input
 */
export function renderMeasurementsMarkdown({ phase, rows, markdownPath, rootDir }) {
  const sortedRows = [...rows].sort((left, right) => {
    const projectDelta =
      PROJECT_ORDER.indexOf(left.projectName) - PROJECT_ORDER.indexOf(right.projectName)
    if (projectDelta !== 0) return projectDelta
    if (left.viewportWidth !== right.viewportWidth) return left.viewportWidth - right.viewportWidth
    return String(left.scenarioLabel || '').localeCompare(String(right.scenarioLabel || ''), 'en')
  })

  const lines = [
    `# UX-21 ${phase} measurements`,
    '',
    '| Project | Viewport | Scenario | View mode | Sticky px | Root px | Urgent | Notice | Screenshot |',
    '| --- | --- | --- | --- | ---: | ---: | --- | --- | --- |',
  ]
  for (const row of sortedRows) {
    lines.push(
      [
        row.projectName,
        row.viewportLabel,
        row.scenarioLabel,
        row.viewMode,
        row.stickyHeight,
        row.rootHeight,
        row.hasUrgentAlert ? 'yes' : 'no',
        row.hasHeaderNotice ? 'yes' : 'no',
        measurementLink(markdownPath, row.screenshotPath, rootDir),
      ]
        .join(' | ')
        .replace(/^/, '| ')
        .replace(/$/, ' |')
    )
  }
  return `${lines.join('\n')}\n`
}

/**
 * Merge `nextRows` into the rows already at `jsonPath` (one row per phase × project × viewport × scenario), write the
 * JSON, then write the Markdown table to `markdownPath` with links relative to that same path.
 * @param {{ jsonPath: string, markdownPath: string, phase: string, rootDir: string, nextRows: Record<string, any>[] }} input
 * @returns {Record<string, any>[]} the merged rows
 */
export function persistMeasurementRows({ jsonPath, markdownPath, phase, rootDir, nextRows }) {
  const merged = new Map()
  for (const row of [...readRows(jsonPath), ...nextRows]) {
    const key = [row.phase, row.projectName, row.viewportId, row.scenarioKey]
      .filter(Boolean)
      .join('::')
    merged.set(key, row)
  }
  const rows = [...merged.values()]
  writeFileSync(jsonPath, `${JSON.stringify(rows, null, 2)}\n`)
  writeFileSync(markdownPath, renderMeasurementsMarkdown({ phase, rows, markdownPath, rootDir }))
  return rows
}
