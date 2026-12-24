#!/usr/bin/env node
// @ts-check
// Fixture witness with isolated mutant runners: no CI dispatch, network or git mutation.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { main, verifyPrTree } from './ci-reuse-pr-verification.mjs'
import { mainCi } from './lib/main-ci-safety.mjs'
import { fixture, MAIN, REPO, rejectionCases } from '../tests/fixtures/ci-pr-tree-reuse.mjs'

const originalVerifier = resolve('scripts/ci-reuse-pr-verification.mjs')
const originalSafety = resolve('scripts/lib/main-ci-safety.mjs')
const runner = resolve('tests/fixtures/ci-pr-tree-reuse-mutation-runner.mjs')
const checkCore = (verify, f) =>
  assert.equal(verify(f.options).reuse, false, 'unsafe PR evidence must require full CI')
const checkWatch = (watch, f) =>
  assert.equal(
    watch(REPO, MAIN, 9, f.io).state,
    'unverified',
    'watch must independently reject unsafe evidence'
  )
const probeEnv = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_REPOSITORY: REPO,
  GITHUB_SHA: MAIN,
}
const positive = fixture()
assert.equal(verifyPrTree(positive.options).reuse, true)
assert.equal(mainCi(REPO, MAIN, 9, positive.io).state, 'success')
for (const [name, mutate] of rejectionCases()) {
  const f = fixture()
  mutate(f)
  try {
    checkCore(verifyPrTree, f)
    checkWatch(mainCi, f)
  } catch (error) {
    throw new Error(`${name}: ${error.message}`)
  }
}
console.log(
  `PASS: 2 positive and ${rejectionCases().length * 2} negative in-process API fixture verdicts`
)
for (const value of [undefined, '', 'false', 'other', 'TRUE', 'True', 'true ', '1']) {
  const f = fixture()
  assert.equal(
    main(['probe'], { ...probeEnv, CI_MAIN_TREE_REUSE: value }, { api: f.api, out: () => {} })
      .reuse,
    false
  )
  assert.equal(f.calls.length, 0)
  const previous = process.env.CI_MAIN_TREE_REUSE
  try {
    if (value === undefined) delete process.env.CI_MAIN_TREE_REUSE
    else process.env.CI_MAIN_TREE_REUSE = value
    assert.equal(mainCi(REPO, MAIN, 9, f.io).state, 'success')
  } finally {
    if (previous === undefined) delete process.env.CI_MAIN_TREE_REUSE
    else process.env.CI_MAIN_TREE_REUSE = previous
  }
}
assert.equal(
  main(
    ['probe'],
    { ...probeEnv, CI_MAIN_TREE_REUSE: 'true' },
    { api: fixture().api, out: () => {} }
  ).reuse,
  true
)
console.log(
  'PASS: probe refuses 8 inactive values before API reads; literal true with valid evidence reuses; watch verifies independently of the switch'
)

mkdirSync('.tmp', { recursive: true })
const root = mkdtempSync(resolve('.tmp/ci-pr-tree-mutations-'))
try {
  const variants = [
    {
      name: 'ignore staged activation variable',
      file: originalVerifier,
      export: 'main',
      from: "if (env.CI_MAIN_TREE_REUSE !== 'true')",
      to: 'if (false)',
      assertion: 'unset activation variable must require full CI even for valid same-tree evidence',
    },
    {
      name: 'remove tree comparison',
      file: originalVerifier,
      export: 'verifyPrTree',
      from: 'main.commit.tree.sha === tested.commit.tree.sha',
      to: 'true',
      scenario: 'different tested tree',
      assertion: 'unsafe PR evidence must require full CI',
    },
    {
      name: 'treat skipped as success',
      file: originalVerifier,
      export: 'verifyPrTree',
      from: "const success = (value) => value?.status === 'completed' && value?.conclusion === 'success'",
      to: "const success = (value) => value?.status === 'completed' && ['success', 'skipped'].includes(value?.conclusion)",
      scenario: 'verify:local:static (lint + typecheck + checks): skipped',
      assertion: 'unsafe PR evidence must require full CI',
    },
    {
      name: 'remove independent watch verification',
      file: originalSafety,
      export: 'mainCi',
      from: [
        'const verification = verifyPrTree({',
        '          api: (resource) => {',
        '            const log = /^actions\\/jobs\\/([1-9][0-9]*)\\/logs$/u.exec(resource)',
        '            return log ? readJobLog(repo, Number(log[1])) : readApi(repo, resource)',
        '          },',
        '          repo,',
        '          mainSha: head,',
        '          workflowId,',
        '          claim,',
        '        })',
      ].join('\n'),
      to: "const verification = { reuse: true, reason: 'mutant trusts marker', proof: claim }",
      scenario: 'different tested tree',
      assertion: 'watch must independently reject unsafe evidence',
    },
  ]
  for (let index = 0; index < variants.length; index++) {
    const variant = variants[index]
    let source = readFileSync(variant.file, 'utf8')
    assert.equal(source.split(variant.from).length, 2, `unique mutation anchor: ${variant.name}`)
    source = source
      .replace(variant.from, variant.to)
      .replace(
        /from '(\.{1,2}\/[^']+)'/gu,
        (_match, relative) => `from '${new URL(relative, pathToFileURL(variant.file)).href}'`
      )
    const path = resolve(root, `mutant-${index}.mjs`)
    writeFileSync(path, source)
    const child = spawnSync(
      process.execPath,
      [runner, path, variant.export, variant.scenario || ''],
      {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { PATH: process.env.PATH, HOME: root },
      }
    )
    const killed =
      !child.error &&
      child.status === 1 &&
      child.stderr.includes('AssertionError:') &&
      child.stderr.includes(variant.assertion)
    assert.ok(
      killed,
      `${child.status === 0 ? 'SURVIVED' : 'INVALID'}: ${variant.name} (exit=${child.status}, error=${child.error?.code || 'none'})\n${child.stderr}`
    )
    console.log(`RED as required: ${variant.name}\n${child.stderr.trim()}`)
  }
  console.log(
    'PASS: all 4 behavior mutations killed; fixture evidence is not a live main/watch receipt'
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
