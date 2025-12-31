import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { writeFileSync, rmSync, readFileSync } from 'node:fs'
import path from 'node:path'

const GATE = path.join(process.cwd(), 'scripts/check-b2-checkjs.mjs')
const run = (config) => spawnSync('node', config ? [GATE, config] : [GATE], { encoding: 'utf8', cwd: process.cwd() })
const TMP = []
afterAll(() => { for (const f of TMP) rmSync(f, { force: true }) })

describe('check-b2-checkjs gate — fails CLOSED on compiler/config failure (Codex R8-2 / R9)', () => {
  it('a missing config → non-zero (global TS5058, program never built)', () => {
    const res = run('tsconfig.DEFINITELY-DOES-NOT-EXIST.json')
    expect(res.status).toBe(1)
    expect(`${res.stdout}${res.stderr}`).toMatch(/FAIL-CLOSED/)
  })
  it('a MALFORMED tsconfig (positioned .json syntax error) → non-zero (Codex R9 R8-2)', () => {
    const bad = path.join(process.cwd(), 'tsconfig.__b2gatetest_bad__.json')
    writeFileSync(bad, '{ "compilerOptions": { "strict": true,, } }') // invalid JSON → positioned .json(L,C) error
    TMP.push(bad)
    const res = run('tsconfig.__b2gatetest_bad__.json')
    expect(res.status).toBe(1)
    expect(`${res.stdout}${res.stderr}`).toMatch(/FAIL-CLOSED/)
  })
  it('a config with only ONE of the two target roots → non-zero (Codex R11-3)', () => {
    const one = path.join(process.cwd(), 'tsconfig.__b2gatetest_one__.json')
    writeFileSync(one, JSON.stringify({ extends: './tsconfig.json', compilerOptions: { allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true }, include: [], files: ['scripts/lib/official-corporate-actions.mjs'] }))
    TMP.push(one)
    const res = run('tsconfig.__b2gatetest_one__.json')
    expect(res.status).toBe(1)
    expect(`${res.stdout}${res.stderr}`).toMatch(/expected target NOT in config roots/)
  }, 60000)
  it('a config with an UNRELATED extra root → non-zero (Codex R11-3)', () => {
    const extra = path.join(process.cwd(), 'tsconfig.__b2gatetest_extra__.json')
    // ALL 5 expected B2 modules PLUS one unrelated root → the ONLY difference is the
    // extra root, so this isolates the `rootSet.size !== EXPECTED.length` size guard
    // (Codex PR-3b-2 H-d: a list missing an expected module would instead trip the
    // missing-target guard and leave the size guard mutant-green).
    writeFileSync(extra, JSON.stringify({ extends: './tsconfig.json', compilerOptions: { allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true }, include: [], files: ['scripts/lib/official-corporate-actions.mjs', 'scripts/lib/podcast-official-events.mjs', 'scripts/lib/podcast-official-ohlc.mjs', 'scripts/lib/podcast-b2-return.mjs', 'scripts/lib/podcast-return-reconciliation.mjs', 'scripts/lib/podcast-b2-identity.mjs', 'scripts/lib/podcast-b2-inputs.mjs', 'scripts/check-b2-checkjs.mjs'] }))
    TMP.push(extra)
    const res = run('tsconfig.__b2gatetest_extra__.json')
    expect(res.status).toBe(1)
    expect(`${res.stdout}${res.stderr}`).toMatch(/EXACTLY the expected/)
  }, 60000)
  it('the clean config over the 5 B2 modules → exit 0', () => {
    const res = run() // default tsconfig.checkjs.b2.json
    expect(res.status).toBe(0)
    expect(`${res.stdout}${res.stderr}`).toMatch(/checkJS clean/)
  }, 60000)
  it('the tsconfig pins EXACTLY the 5 mandatory B2 modules (drop-a-target guard) — Codex re-round #4', () => {
    // An INDEPENDENT pin: dropping a module from BOTH the gate EXPECTED and the config
    // files passes the gate's internal size/equality check, but must fail HERE. This
    // list is hardcoded on purpose — it is the third, out-of-band copy.
    const MANDATORY = [
      'scripts/lib/official-corporate-actions.mjs',
      'scripts/lib/podcast-official-events.mjs',
      'scripts/lib/podcast-official-ohlc.mjs',
      'scripts/lib/podcast-b2-return.mjs',
      'scripts/lib/podcast-return-reconciliation.mjs',
      // PR-3b-3: the catalog-identity attestation + the input orchestrator.
      'scripts/lib/podcast-b2-identity.mjs',
      'scripts/lib/podcast-b2-inputs.mjs',
    ]
    const cfg = JSON.parse(readFileSync(path.join(process.cwd(), 'tsconfig.checkjs.b2.json'), 'utf8'))
    expect([...cfg.files].sort()).toEqual([...MANDATORY].sort())
  })
})
