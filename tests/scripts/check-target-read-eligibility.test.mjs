import { describe, it, expect } from 'vitest'
import { checkTargetProvenanceWriters } from '../../scripts/check-target-provenance-writers.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  checkTargetReadEligibility,
  TARGET_READ_CONSUMERS,
} from '../../scripts/check-target-read-eligibility.mjs'
function withTree(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'target-read-gate-'))
  try {
    const required = new Set([
      ...Object.keys(TARGET_READ_CONSUMERS),
      'src/lib/targetEligibility.js',
      'src/lib/targetStaleness.js',
      'src/lib/dateUtils.js',
    ])
    for (const file of required) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.copyFileSync(file, path.join(root, file))
    }
    fn(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
describe('target read AST ratchet', () => {
  // Whole-repo AST scan, so it scales with runner load: 3.2 s on the dev VM (load ~8) but
  // 21.7 s on the shared CI runner (run 38307204226, #1392), past Vitest's 15 s default.
  // 60 s is ~2.8x that CI run and ~1.8x the 33.8 s worst case Codex measured under bounded CPU
  // contention (#1392 R1). This is a time limit, not a hang
  // watchdog: the scan is synchronous, so it blocks the timer and a true hang is not preempted.
  it(
    'passes the actual consumer inventory',
    () => expect(checkTargetReadEligibility()).toEqual([]),
    60_000
  )
  it('rejects a bypass inside a sink even with an unused import and helper call elsewhere', () =>
    withTree((root) => {
      const file = path.join(root, 'src/lib/dashboardHeadline.js')
      const source = fs
        .readFileSync(file, 'utf8')
        .replace(
          'const selected = resolveOperationalTarget(dossier?.position || {}, dossier)',
          'const selected = null'
        )
      fs.writeFileSync(
        file,
        source + '\nfunction decoy(d) { return resolveOperationalTarget(d.position, d) }\n'
      )
      expect(
        checkTargetReadEligibility(root).some((error) => error.includes('resolveValuationState'))
      ).toBe(true)
    }))
  it('rejects a removed consumer independently of the consensus helper', () =>
    withTree((root) => {
      fs.unlinkSync(path.join(root, 'scripts/lib/podcast-context-enricher.mjs'))
      expect(
        checkTargetReadEligibility(root).some((error) => error.includes('podcast-context-enricher'))
      ).toBe(true)
    }))
})

it('rejects a newly introduced raw consumer path', () =>
  withTree((root) => {
    const file = path.join(root, 'src/lib/newTargetConsumer.js')
    fs.writeFileSync(file, 'export function distance(d) { return d.targetPrice - d.price }')
    expect(
      checkTargetReadEligibility(root).some((error) => error.includes('new target field path'))
    ).toBe(true)
  }))

it('rejects a new consumer that destructures targets instead of using dotted access', () =>
  withTree((root) => {
    fs.writeFileSync(
      path.join(root, 'src/lib/newTargetConsumer.js'),
      'export function distance({ targetPrice, price }) { return targetPrice - price }'
    )
    expect(
      checkTargetReadEligibility(root).some((error) => error.includes('new target field path'))
    ).toBe(true)
  }))

describe('named provenance writer bypass containment', () => {
  const probes = [
    [
      'src/lib/probe.js',
      "const make = createPersonalTargetOrigin; make('SYNTH', 120)",
      'unauthorized personal origin writer',
    ],
    [
      'src/lib/probe.js',
      "import * as tp from './targetProvenance.js'; tp.createPersonalTargetOrigin('SYNTH', 120)",
      'unauthorized personal origin writer',
    ],
    [
      'src/lib/probe.js',
      "const row = { 'evidenceKind': 'owner-attested' }",
      'automatic owner-attested literal writer',
    ],
    [
      'src/lib/probe.js',
      "const o = {}; o.kind = 'owner-personal'",
      'unauthorized personal origin assignment',
    ],
    [
      'src/lib/probe.js',
      't.addThesis({ targetPrice: 120 })',
      'new thesis target call requires source audit',
    ],
    [
      'scripts/backfill-probe.mjs',
      "const row = { evidenceKind: 'owner-attested' }",
      'automatic owner-attested literal writer',
    ],
    [
      'agent-bridge-standalone/workers/probe.mjs',
      "const row = { evidenceKind: 'owner-attested' }",
      'automatic owner-attested literal writer',
    ],
  ]
  it.each(probes)('blocks the named writer path %#', (file, source, reason) =>
    withTree((root) => {
      for (const writer of [
        'src/hooks/usePortfolioDossierActions.js',
        'src/hooks/useThesisTracking.js',
      ]) {
        fs.mkdirSync(path.dirname(path.join(root, writer)), { recursive: true })
        fs.copyFileSync(writer, path.join(root, writer))
      }
      expect(checkTargetProvenanceWriters(root)).toEqual([])
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), source)
      expect(checkTargetProvenanceWriters(root).some((error) => error.includes(reason))).toBe(true)
    })
  )
})

it('allows only persistTargetSnapshot target transport in portfolioUtils, rejecting any other function', () =>
  withTree((root) => {
    const file = path.join(root, 'src/lib/portfolioUtils.js')
    fs.writeFileSync(
      file,
      'export function persistTargetSnapshot(snapshot) { return snapshot.targets }'
    )
    expect(checkTargetReadEligibility(root)).toEqual([])
    fs.appendFileSync(file, '\nexport function rogue(snapshot) { return snapshot.targets }')
    expect(
      checkTargetReadEligibility(root).some((error) =>
        error.includes('portfolioUtils.js: new target field path')
      )
    ).toBe(true)
  }))

it('a nested same-name decoy cannot exempt a different portfolioUtils function', () =>
  withTree((root) => {
    const file = path.join(root, 'src/lib/portfolioUtils.js')
    fs.writeFileSync(
      file,
      'export function rogue() { function persistTargetSnapshot(snapshot) { return snapshot.targets } return persistTargetSnapshot({}) }'
    )
    expect(
      checkTargetReadEligibility(root).some((error) =>
        error.includes('portfolioUtils.js: new target field path')
      )
    ).toBe(true)
  }))

describe('target staleness constant and copy ratchet', () => {
  it.each([
    [
      'src/components/holdings/HoldingDrillPane.jsx',
      '\nconst bad1 = { freshnessDaysThreshold: 30 }\n',
      'hardcoded freshnessDaysThreshold: 30',
    ],
    [
      'src/lib/targetConsensus.js',
      '\nfunction bad2({ freshnessDaysThreshold = 90 } = {}) { return freshnessDaysThreshold }\n',
      'hardcoded freshnessDaysThreshold = 90',
    ],
    [
      'src/lib/holdingCompletion.js',
      '\nconst bad3 = (item) => item.ageDays > 30\n',
      'hardcoded target age threshold 30',
    ],
    [
      'src/lib/dailyAnalysisRuntime.js',
      '\nconst bad4 = (signal) => signal.targetFreshnessDays > 90\n',
      'hardcoded target age threshold 90',
    ],
    [
      'src/components/holdings/HoldingsTable.jsx',
      "\nconst bad5 = '已過 30 天，只供參考'\n",
      'hardcoded stale target copy literal',
    ],
    [
      'src/components/reports/StockBreakdownSection.jsx',
      "\nconst bad6 = '已過 90 天，只供參考'\n",
      'hardcoded stale target copy literal',
    ],
    ['api/research.js', "\nconst bad7 = '過期，僅參考'\n", 'hardcoded stale target copy literal'],
    [
      'src/lib/holdingCompletion.js',
      "\nconst bad8 = (item) => item['ageDays'] > 90\n",
      'hardcoded target age threshold 90',
    ],
    [
      'src/lib/holdingCompletion.js',
      '\nconst bad9 = (item) => (item.ageDays ?? 0) > 30\n',
      'hardcoded target age threshold 30',
    ],
  ])('rejects hardcoded target staleness %#', (file, snippet, reason) =>
    withTree((root) => {
      const target = path.join(root, file)
      fs.appendFileSync(target, snippet)
      expect(checkTargetReadEligibility(root).some((error) => error.includes(reason))).toBe(true)
    })
  )

  it('rejects hardcoded aging: 30 in dateUtils TARGETS_FRESHNESS_THRESHOLDS', () =>
    withTree((root) => {
      const file = path.join(root, 'src/lib/dateUtils.js')
      const source = fs
        .readFileSync(file, 'utf8')
        .replace('aging: TARGET_PRICE_STALE_DAYS', 'aging: 30')
      fs.writeFileSync(file, source)
      expect(
        checkTargetReadEligibility(root).some((error) =>
          error.includes('hardcoded TARGETS_FRESHNESS_THRESHOLDS aging: 30')
        )
      ).toBe(true)
    }))

  it('allows cronTargetsAdapter.js fetch-age maxAgeDays = 30', () =>
    withTree((root) => {
      const file = 'src/lib/dataAdapters/cronTargetsAdapter.js'
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.copyFileSync(file, path.join(root, file))
      expect(checkTargetReadEligibility(root)).toEqual([])
    }))
})
