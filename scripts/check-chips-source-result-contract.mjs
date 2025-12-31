// @ts-check
// Structural guard supplements the runtime witnesses wired in the same npm gate.
import { readFileSync } from 'node:fs'

const builder = readFileSync('api/_lib/chips/build-record.js', 'utf8')
const panel = readFileSync('src/components/chips/ChipsPanel.jsx', 'utf8')
const failures = ['api/chips-overview.js', 'api/cron/collect-chips.js'].map((path) =>
  readFileSync(path, 'utf8')
)
const checks = [
  [
    builder.includes('classifyChipSourceResult(result.value)'),
    'official datasets must share the classifier',
  ],
  [
    builder.includes('institutional: officialDataset(instRes)') &&
      builder.includes('margin: officialDataset(marginRes)'),
    'both official datasets must use the classifier',
  ],
  [
    !builder.includes("data.institutional.ok ? 'ok'") && !builder.includes("data.margin.ok ? 'ok'"),
    'transport success must not overwrite sources',
  ],
  [
    builder.includes('institutional: persistedSource(data.institutional.source)') &&
      builder.includes('margin: persistedSource(data.margin.source)') &&
      builder.includes(
        "Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'coreObservations'))"
      ),
    'source metadata must reach the record, with raw evidence persisted only in coreBuild',
  ],
  [
    failures.every(
      (source) =>
        source.includes('institutional: failedChipSource(') &&
        source.includes('margin: failedChipSource(')
    ),
    'catastrophic failures must keep structured shape',
  ],
  [
    panel.includes('classifyChipRecordGap(s.chip)') && panel.includes('coreGapCount > 0'),
    'UI must consume source completeness',
  ],
]
const failed = checks.filter(([ok]) => !ok)
for (const [, reason] of failed) console.error(reason)
if (failed.length) process.exitCode = 1
else console.log('chips source result contract: structural anchors PASS (runtime witnesses follow)')
