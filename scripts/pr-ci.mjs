#!/usr/bin/env node
// @ts-check
// Explicit preparation only: inspecting or merging a PR never dispatches CI implicitly.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const READY_LABEL = 'ci:merge-ready'
const REPO = 'qw2811569/portfolio-dashboard'
const SHA = /^[a-f0-9]{40}$/u

/** @param {string[]} args */
function gh(args) {
  return execFileSync(process.env.GH_BIN || 'gh', [...args, '--repo', REPO], {
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

/** @param {number} pr @param {(args: string[]) => string} [run] */
export function prepareCi(pr, run = gh) {
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error('--pr must be a positive integer')
  const read = () => {
    const value = JSON.parse(
      run([
        'pr',
        'view',
        String(pr),
        '--json',
        'headRefOid,baseRefName,state,isCrossRepository,labels',
      ])
    )
    if (
      value.state !== 'OPEN' ||
      value.baseRefName !== 'main' ||
      value.isCrossRepository !== false ||
      !SHA.test(value.headRefOid) ||
      !Array.isArray(value.labels) ||
      value.labels.some((label) => typeof label.name !== 'string')
    )
      throw new Error('requires an open same-repository PR targeting main with an exact head')
    return value
  }
  const initial = read()
  const confirm = () => {
    const current = read()
    if (current.headRefOid !== initial.headRefOid)
      throw new Error('PR head changed; prepare the new head explicitly')
    return current
  }
  const labels = JSON.parse(
    run(['label', 'list', '--search', READY_LABEL, '--limit', '100', '--json', 'name'])
  )
  if (!Array.isArray(labels)) throw new Error('invalid label inventory')
  if (!labels.some((label) => label.name === READY_LABEL))
    run([
      'label',
      'create',
      READY_LABEL,
      '--color',
      '0e8a16',
      '--description',
      'Request full CI for the current PR head',
    ])
  if (initial.labels.some((label) => label.name === READY_LABEL)) {
    confirm()
    run(['pr', 'edit', String(pr), '--remove-label', READY_LABEL])
  }
  confirm()
  run(['pr', 'edit', String(pr), '--add-label', READY_LABEL])
  const final = confirm()
  if (!final.labels.some((label) => label.name === READY_LABEL))
    throw new Error('ready label was not retained')
  return { status: 'requested-not-verified', pr, head: initial.headRefOid, label: READY_LABEL }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--pr' || !/^[1-9]\d*$/u.test(args[1]))
      throw new Error('usage: npm run pr:ci -- --pr <number>')
    console.log(JSON.stringify(prepareCi(Number(args[1]))))
  } catch (error) {
    console.error(`[pr:ci] ${error.message}`)
    process.exitCode = 1
  }
}
