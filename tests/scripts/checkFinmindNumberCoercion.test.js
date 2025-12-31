import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = 'scripts/check-finmind-number-coercion.mjs'
const tempDirs = []

function writeFixture(source) {
  const directory = mkdtempSync(path.join(tmpdir(), 'finmind-number-gate-'))
  tempDirs.push(directory)
  const file = path.join(directory, 'finmindFixture.js')
  writeFileSync(file, source)
  return file
}

function runGate(...targets) {
  return spawnSync(process.execPath, [SCRIPT, ...targets], { encoding: 'utf8' })
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('scripts/check-finmind-number-coercion', () => {
  it('passes against the repository FinMind adapter/API scope', () => {
    const result = runGate()

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK')
  })

  it('fails on a reintroduced local coercion helper and raw external row field', () => {
    const fixture = writeFixture(`
function toFiniteNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
export const normalize = (row) => Number(row.Amount)
export const normalizeOptional = (row) => Number(row?.OptionalAmount)
export const normalizeReadField = (row) => Number(readField(row, ['amount']))
`)
    const result = runGate(fixture)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('local nullable-number helper')
    expect(result.stderr).toContain('raw Number(row.field)')
    expect(result.stderr).toContain('raw Number(readField(row, ...))')
    expect(result.stderr).toContain('toNullableNumber')
  })

  it('catches the coercion-primitive bypasses (parseFloat / unary+ / template / optional-bracket)', () => {
    // Qwen QA: these also skip toNullableNumber's typeof guard, so the gate must flag them too.
    const fixture = writeFixture(`
export const a = (row) => parseFloat(row.foo)
export const b = (row) => +row.bar
export const c = (row) => Number(\`\${row.baz}\`)
export const d = (row) => Number(row?.['qux'])
`)
    const result = runGate(fixture)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('parseFloat/parseInt(row.field)')
    expect(result.stderr).toContain('unary + on row.field')
    expect(result.stderr).toContain('template coercion')
    expect(result.stderr).toContain('raw Number(row.field)')
  })

  it('allows canonical parsing, regex captures, and a reasoned exception', () => {
    const fixture = writeFixture(`
import { toNullableNumber } from '../src/lib/numericUtils.js'
export function normalize(row, match) {
  const externalValue = toNullableNumber(row.Amount)
  const regexCapture = Number(match[1])
  // finmind-number-coercion: allow -- schema validation guarantees a scalar number
  const schemaValidated = Number(row.ValidatedAmount)
  return { externalValue, regexCapture, schemaValidated }
}
`)
    const result = runGate(fixture)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK')
  })
})
