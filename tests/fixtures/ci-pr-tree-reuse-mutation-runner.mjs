#!/usr/bin/env node
// @ts-check
// Dynamic mutant loading stays in the fixture runner, outside production scan roots.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { fixture, MAIN, REPO, rejectionCases } from './ci-pr-tree-reuse.mjs'

const [path, exportName, scenarioName] = process.argv.slice(2)
const mutant = await import(pathToFileURL(path).href)
const f = fixture()
if (scenarioName) {
  const scenario = rejectionCases().find(([name]) => name === scenarioName)
  assert.ok(scenario, 'negative witness exists independently of mutant')
  scenario[1](f)
}
const checks = {
  main: (probe) =>
    assert.equal(
      probe(
        ['probe'],
        {
          GITHUB_EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REPOSITORY: REPO,
          GITHUB_SHA: MAIN,
        },
        { api: f.api, out: () => {} }
      ).reuse,
      false,
      'unset activation variable must require full CI even for valid same-tree evidence'
    ),
  verifyPrTree: (verify) =>
    assert.equal(verify(f.options).reuse, false, 'unsafe PR evidence must require full CI'),
  mainCi: (watch) =>
    assert.equal(
      watch(REPO, MAIN, 9, f.io).state,
      'unverified',
      'watch must independently reject unsafe evidence'
    ),
}
assert.ok(Object.hasOwn(checks, exportName), 'known mutant export')
assert.equal(typeof mutant[exportName], 'function', 'mutant export must be callable')
try {
  checks[exportName](mutant[exportName])
} catch (error) {
  if (!(error instanceof assert.AssertionError)) throw error
  console.error(`AssertionError: ${error.message}`)
  process.exitCode = 1
}
