#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { evaluate, loadWorkflows } from './check-workflow-runner-routing.mjs'

/** @param {string} text @param {any} context */
export function renderGroup(text, context) {
  return text.replace(/\$\{\{(.*?)\}\}/gu, (_match, expression) =>
    String(evaluate('${{ ' + expression + ' }}', context))
  )
}

/** @param {any} [patch] */
export function eventContext(patch = {}) {
  const {
    eventName = 'pull_request',
    action = 'synchronize',
    label = '',
    head = 'a'.repeat(40),
    ref = 'topic',
    sourceRun = '',
  } = patch
  return {
    status: 'success',
    inputs: { source_run: sourceRun },
    github: {
      workflow: 'CI',
      repository: 'owner/repo',
      event_name: eventName,
      ref_name: ref,
      ref: `refs/heads/${ref}`,
      sha: head,
      run_id: '42',
      event: {
        action,
        label: { name: label },
        pull_request:
          eventName === 'pull_request'
            ? {
                number: 7,
                head: { ref, repo: { full_name: 'owner/repo' } },
              }
            : undefined,
      },
    },
    needs: {
      'detect-paths': { result: 'success', outputs: { 'agent-bridge': 'true', visual: 'true' } },
    },
  }
}

/** @param {Map<string, any>} workflows */
export function auditMergeReady(workflows) {
  const errors = []
  const ci = workflows.get('ci.yml'),
    visual = workflows.get('visual-canonical-gate.yml')
  const demand = eventContext({ action: 'labeled', label: 'ci:merge-ready' })
  const rows = [
    ['opened', eventContext({ action: 'opened' }), false],
    ['synchronize', eventContext(), false],
    [
      'reopened with retained label',
      eventContext({ action: 'reopened', label: 'ci:merge-ready' }),
      false,
    ],
    ['unrelated label', eventContext({ action: 'labeled', label: 'other' }), false],
    ['merge request', demand, true],
    ['main push', eventContext({ eventName: 'push', ref: 'main' }), true],
    ['explicit dispatch', eventContext({ eventName: 'workflow_dispatch' }), true],
    [
      'automatic recovery dispatch',
      eventContext({ eventName: 'workflow_dispatch', sourceRun: '100' }),
      false,
    ],
  ]
  for (const [description, ctx, wanted] of rows) {
    const job = ci.jobs['verify-local']
    if (evaluate(job.if, ctx, true) !== wanted) errors.push(`${description}: heavy eligibility`)
    const name = evaluate(job.name, ctx)
    if (name !== (wanted ? 'verify-local' : 'verify-local-deferred'))
      errors.push(`${description}: required context must be absent until demanded`)
    const bridge = evaluate(ci.jobs['verify-agent-bridge'].if, ctx, true)
    if (bridge !== wanted) errors.push(`${description}: bridge eligibility`)
  }
  for (const doc of [ci, visual]) {
    const types = doc.on?.pull_request?.types ?? []
    for (const type of ['opened', 'synchronize', 'reopened', 'labeled'])
      if (!types.includes(type)) errors.push(`${doc.name}: missing ${type} event`)
    if (doc.on.pull_request.paths || doc.on.pull_request['paths-ignore'])
      errors.push(`${doc.name}: path filters prevent cancellation when paths disappear`)
    if (
      renderGroup(doc.concurrency.group, demand) !==
      renderGroup(doc.concurrency.group, eventContext())
    )
      errors.push(`${doc.name}: new push must cancel demanded run`)
    if (evaluate(doc.concurrency['cancel-in-progress'], demand) !== true)
      errors.push(`${doc.name}: PR cancellation disabled`)
  }
  if (
    renderGroup(ci.concurrency.group, demand) !==
    renderGroup(ci.concurrency.group, eventContext({ eventName: 'workflow_dispatch' }))
  )
    errors.push('explicit dispatch must share the PR branch group')
  const recovery = eventContext({ eventName: 'workflow_dispatch', sourceRun: '100' })
  if (renderGroup(ci.concurrency.group, recovery) === renderGroup(ci.concurrency.group, demand))
    errors.push('inert recovery must not evict a newer pending or running preparation')
  if (evaluate(ci.jobs['detect-paths'].if, recovery, true))
    errors.push('legacy recovery must not allocate any runner')
  const push = eventContext({ eventName: 'push', ref: 'main' })
  if (evaluate(ci.concurrency['cancel-in-progress'], push) !== false)
    errors.push('main witness must not be cancelled')
  if (
    renderGroup(ci.concurrency.group, push) ===
    renderGroup(
      ci.concurrency.group,
      eventContext({ eventName: 'push', ref: 'main', head: 'b'.repeat(40) })
    )
  )
    errors.push('each main SHA needs its own group')
  if (
    evaluate(visual.jobs['detect-paths'].if, eventContext(), true) ||
    !evaluate(visual.jobs['detect-paths'].if, demand, true)
  )
    errors.push('visual path detection must run only on demand')
  const failedDetect = structuredClone(demand)
  failedDetect.needs['detect-paths'].result = 'failure'
  failedDetect.status = 'failure'
  if (!evaluate(ci.jobs['verify-local'].if, failedDetect, true))
    errors.push('failed detector must reach the heavy fail-closed guard')
  const filters = YAML.parse(visual.jobs['detect-paths'].steps[0].with.filters)
  if (!Array.isArray(filters.visual) || !filters.visual.includes('src/**'))
    errors.push('visual scope is missing')
  return errors
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = auditMergeReady(loadWorkflows(process.cwd()))
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  if (pkg.scripts['pr:ci'] !== 'node scripts/pr-ci.mjs') errors.push('preparation CLI is not wired')
  for (const error of errors) console.error(`[ci-merge-ready] ${error}`)
  if (errors.length) process.exitCode = 1
  else
    console.log('ci-merge-ready: PR demand, deferred contexts, cancellation and main safety PASS')
}
