#!/usr/bin/env node
// @ts-check
/** Read-only GitHub replay; fetches objects but never runs PR code, pushes or merges. */
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import {
  createClock,
  localRequiredChecks,
  mergeRequiredChecks,
  requiredChecks,
  verifyRequiredChecks,
} from './merge-pr.mjs'
import { assessOptimisticHistory } from './lib/optimistic-merge-policy.mjs'

const { values } = parseArgs({ options: { output: { type: 'string' }, main: { type: 'string' } } })
if (!values.output) throw new Error('--output is required to preserve the replay receipt')
const repo = 'qw2811569/portfolio-dashboard'
function command(bin, args) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`${bin} ${args[0]} failed: ${result.stderr}`)
  return result.stdout.trim()
}
const prs = JSON.parse(
  command('gh', [
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--limit',
    '100',
    '--json',
    'number,title,isDraft,headRefOid,headRefName,baseRefName',
  ])
)
if (prs.length === 100) throw new Error('open PR list may be truncated')
command('git', ['fetch', 'origin', 'main', '--quiet'])
const main = values.main || command('git', ['rev-parse', 'origin/main'])
if (!/^[0-9a-f]{40}$/.test(main)) throw new Error('main must be an exact SHA')
const clock = createClock(10 * 60_000, 'read-only backlog replay')
const required = mergeRequiredChecks(requiredChecks(repo, clock), localRequiredChecks(repo))
if (!required.length) throw new Error('required check policy is empty')
const receipt = {
  repo,
  at: new Date().toISOString(),
  main,
  required,
  open: prs.length,
  candidates: prs.filter((pr) => !pr.isDraft).length,
  results: [],
}
for (const pr of prs) {
  if (pr.isDraft || pr.baseRefName !== 'main') {
    receipt.results.push({ ...pr, disposition: 'excluded-draft-or-other-base' })
    continue
  }
  try {
    command('git', ['fetch', 'origin', `refs/pull/${pr.number}/head`, '--quiet'])
    const proof = assessOptimisticHistory(pr.headRefOid, main)
    const checks = verifyRequiredChecks(repo, pr.headRefOid, required, clock)
    const identity = JSON.parse(
      command('gh', [
        'pr',
        'view',
        String(pr.number),
        '--repo',
        repo,
        '--json',
        'headRefOid,state,isDraft',
      ])
    )
    if (identity.headRefOid !== pr.headRefOid || identity.state !== 'OPEN' || identity.isDraft)
      throw new Error('PR identity changed during replay')
    receipt.results.push({
      ...pr,
      proof,
      checks,
      disposition: !proof.ok
        ? 'rebase-and-reverify'
        : checks.failures.length
          ? 'wait-or-repair-exact-head-checks'
          : 'eligible-with-armed-watch',
    })
  } catch (error) {
    receipt.results.push({ ...pr, disposition: 'unproven-refuse', reason: String(error) })
  }
}
receipt['currentMainAfterReplay'] = command('git', [
  'ls-remote',
  'origin',
  'refs/heads/main',
]).split(/\s+/)[0]
receipt['mainMovedDuringReplay'] = receipt['currentMainAfterReplay'] !== main
writeFileSync(values.output, `${JSON.stringify(receipt, null, 2)}\n`)
console.log(
  JSON.stringify(
    {
      output: values.output,
      main,
      candidates: receipt.candidates,
      dispositions: receipt.results.map(({ number, disposition }) => ({ number, disposition })),
    },
    null,
    2
  )
)
