import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { checkTargetProvenanceWriters } from '../../scripts/check-target-provenance-writers.mjs'
function probe(file, source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'target-writer-gate-'))
  try {
    fs.mkdirSync(path.join(root, 'src/hooks'), { recursive: true })
    for (const f of ['usePortfolioDossierActions.js', 'useThesisTracking.js'])
      fs.copyFileSync(`src/hooks/${f}`, path.join(root, 'src/hooks', f))
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), source)
    return checkTargetProvenanceWriters(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
describe('personal origin writer AST boundary', () => {
  // Same whole-repo AST scan shape as check-target-read-eligibility's inventory case (#1392):
  // 5.0 s on the dev VM (load ~8); that case ran ~7x slower on the shared CI runner, which
  // would put this one near 35 s (Codex R1 measured 46–47 s under bounded CPU contention).
  // Same explicit 60 s time limit, and likewise not a watchdog for a synchronous hang.
  it(
    'passes the real writer scope',
    () => expect(checkTargetProvenanceWriters()).toEqual([]),
    60_000
  )
  it('rejects restored OCR scalar wiring', () =>
    expect(
      probe(
        'src/hooks/useTradeCaptureRuntime.js',
        'function finalize() { updateTargetPrice(update.code, update.target) }'
      ).some((e) => e.includes('OCR personal scalar'))
    ).toBe(true))
  it('rejects an automatic owner origin writer outside the two permitted forms', () =>
    expect(
      probe('api/ocr.js', "const x = createPersonalTargetOrigin('SYNTH', 150)").some((e) =>
        e.includes('unauthorized personal')
      )
    ).toBe(true))
  it('rejects auto-minting owner attestation', () =>
    expect(
      probe('api/ocr.js', "const x = { evidenceKind: 'owner-attested' }").some((e) =>
        e.includes('automatic owner-attested')
      )
    ).toBe(true))
})

it('rejects an aliased automatic personal-origin call', () =>
  expect(
    probe(
      'api/ocr.js',
      "import { createPersonalTargetOrigin as forge } from './targetProvenance.js'; const x = forge('SYNTH', 120)"
    ).some((e) => e.includes('unauthorized personal'))
  ).toBe(true))
it('rejects a literal spoofed personal origin', () =>
  expect(
    probe(
      'api/ocr.js',
      "const targetOrigin = { kind: 'owner-personal', code: 'SYNTH', value: 120 }"
    ).some((e) => e.includes('unauthorized personal'))
  ).toBe(true))
it('rejects a new active quick-form thesis target writer', () =>
  expect(
    probe(
      'src/hooks/usePortfolioThesisRuntime.js',
      'function save() { return upsertThesis(code, { targetPrice: raw }) }'
    ).some((e) => e.includes('new thesis target'))
  ).toBe(true))

it('rejects an automatic writer importing the manual attestation factory under an alias', () =>
  expect(
    probe(
      'api/ocr.js',
      "import { buildOwnerTargetReport as forge } from '../src/lib/ownerTargetReport.js'; forge({code:'SYNTH',target:120})"
    ).some((e) => e.includes('unauthorized owner-form attestation factory'))
  ).toBe(true))
