// @ts-check
import { it, expect } from 'vitest'
import { cliSuite, retirementSuite } from '../fixtures/raw-number-ratchet/run.mjs'
it('uses a real immutable Git base and never writes on failed update', () => {
  expect(cliSuite().status).toBe('PASS')
}, 30000)
it('enforces cumulative B0 retirement across fresh PR bases', () => {
  expect(retirementSuite('T3c')[0].status).toBe('PASS')
}, 30000)

import { fix1Suite } from '../fixtures/raw-number-ratchet/fix1.mjs'
it('closes Claude R1 cases with measured operands, exact machine sets and immutable evidence', () => {
  expect(fix1Suite()).toHaveLength(7)
}, 120000)

import { fix2Suite } from '../fixtures/raw-number-ratchet/fix2.mjs'
it('R2 fail-closed regressions and eleven explicitly known machine acceptance limitations', () => {
  expect(fix2Suite()).toHaveLength(21)
}, 120000)

import { fix3Suite } from '../fixtures/raw-number-ratchet/fix3.mjs'
it('R3 base evidence, pure const attribution, permission and independent mutation regressions', () => {
  expect(fix3Suite()).toHaveLength(22)
}, 180000)

import { fix4Suite } from '../fixtures/raw-number-ratchet/fix4.mjs'
it('R4 frozen module, base/head intersection and composite CallExpression regressions', () => {
  expect(fix4Suite()).toHaveLength(4)
}, 90000)

import { scopedSuite } from '../fixtures/raw-number-ratchet/scoped.mjs'
for (const id of [
  'green',
  'edge',
  'roots',
  'oracle',
  'review',
  'dependency',
  'omissions',
  'deletions',
  'boundaries',
  'pure-retarget',
  'debt',
  'legacy',
  'legacy-upgrade',
  'code-deleted',
  'repro',
  'canonical',
  'base-consumer',
  'advance',
  'named-lineage',
  'lineage',
  'intentional',
  'ledger',
])
  it(`binds scoped evidence through the real CLI/CI wrapper: ${id}`, () => {
    expect(scopedSuite(id)).toHaveLength(1)
  }, 90000)
