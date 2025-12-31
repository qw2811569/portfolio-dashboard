// @ts-check
// #1296 PR-W/R/U: store, reader, real hook and LOCK/UI witnesses; browser path checked by wiring witness.
import { spawnSync } from 'node:child_process'

const witnesses = [
  'tests/design-fidelity/chips.test.jsx',
  'tests/design-fidelity/chips-disclosure.test.jsx',
  'tests/components/chips/ChipsPanel.test.jsx',
  'tests/components/chips/ChipsPanel.disclosure.test.jsx',
  'tests/api/_lib/chips/sector-flow-resolver.test.js',
  'tests/api/chips-overview.test.js',
  'tests/hooks/api/useChipsOverview.sector-contract.test.jsx',
  'tests/hooks/api/useChipsOverview.test.jsx',
  'tests/lib/chipsProvenance.test.js',
  'tests/api/cron/collect-chips.sector-outcome.test.js',
  'tests/api/cron/collect-chips.test.js',
  'tests/api/_lib/chips-snapshot-store.test.js',
  'tests/api/twse-catalog-shape-contract.test.js',
  'tests/integration/chipsCoverageNote.chain.test.jsx',
  'tests/scripts/verify-chain-wiring.test.js',
]
const result = spawnSync(
  process.execPath,
  ['node_modules/vitest/vitest.mjs', 'run', ...witnesses],
  {
    stdio: 'inherit',
  }
)
if (result.error) console.error(result.error)
process.exit(result.status ?? 1)
