// @ts-check
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { sourceProgram } from './missing-data-sinks.mjs'
import {
  MISSING_DATA_TOKEN_IDS,
  MANAGED_MISSING_DATA_JOBS,
  MISSING_DATA_ACTIONS,
  missingDataToken,
  missingDataSchedule,
  renderMissingDataToken,
} from '../../src/lib/missingDataCopy.js'

/** Source identity check; deliberately makes no claim about live systemd state. */
export function validateScheduleSources(root) {
  const issues = []
  const installer = fs.readFileSync(path.join(root, 'deploy/install-cron-systemd.sh'), 'utf8')
  const block = /^TIMERS=\(\n([\s\S]*?)^\)/mu.exec(installer)?.[1]
  if (!block) return [{ code: 'SCHEDULE_SOURCE', detail: 'cannot resolve managed TIMERS array' }]
  const managed = new Set(block.split('\n').map((line) => `${line.trim()}.timer`))
  for (const [job, unit] of Object.entries(MANAGED_MISSING_DATA_JOBS)) {
    if (!/^jcv-[a-z0-9-]+\.timer$/u.test(unit) || !managed.has(unit)) {
      issues.push({ code: 'SCHEDULE_SOURCE', detail: `unmanaged timer identity: ${job}` })
      continue
    }
    const timer = fs.readFileSync(path.join(root, 'deploy/systemd', unit), 'utf8')
    if (!managed.has(unit) || !/^OnCalendar=.+$/mu.test(timer))
      issues.push({
        code: 'SCHEDULE_SOURCE',
        detail: `${job}/${unit} is not a managed calendar timer`,
      })
    const service = /^Unit=(.+)$/mu.exec(timer)?.[1] || unit.replace(/\.timer$/u, '.service')
    if (
      !/^jcv-[a-z0-9-]+\.service$/u.test(service) ||
      !fs.existsSync(path.join(root, 'deploy/systemd', service))
    )
      issues.push({ code: 'SCHEDULE_SOURCE', detail: `${unit} has no source service` })
  }
  const actionFile = 'src/components/common/AccuracyGateBlock.jsx'
  const { program, checker } = sourceProgram(
    new Map([[actionFile, fs.readFileSync(path.join(root, actionFile), 'utf8')]])
  )
  const source = program.getSourceFile(actionFile)
  let retryParameter = false,
    retryInvocation = false
  const walk = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'AccuracyGateBlock') {
      let retrySymbol
      const parameter = (part) => {
        if (ts.isBindingElement(part) && part.name.getText() === 'onRetry')
          retrySymbol = checker.getSymbolAtLocation(part.name)
        ts.forEachChild(part, parameter)
      }
      node.parameters.forEach(parameter)
      retryParameter = !!retrySymbol
      const body = (part) => {
        if (
          ts.isCallExpression(part) &&
          checker.getSymbolAtLocation(part.expression) === retrySymbol &&
          retrySymbol
        )
          retryInvocation = true
        ts.forEachChild(part, body)
      }
      if (node.body) body(node.body)
    } else ts.forEachChild(node, walk)
  }
  if (source) walk(source)
  if (
    MISSING_DATA_ACTIONS.length !== 1 ||
    MISSING_DATA_ACTIONS[0] !== 'AccuracyGateBlock.onRetry' ||
    !retryParameter ||
    !retryInvocation
  )
    issues.push({
      code: 'ACTION_SOURCE',
      detail: 'action must name the existing component callback and invocation',
    })
  // Fixed candidate output contract, still awaiting independent review.
  // Never generated from definitions or today's discovery manifest.
  const expected = {
    unavailable: { label: '目前沒有可用資料', body: '現有資料不足以支持完整結論。' },
    incomplete: { label: '目前資料不完整', body: '目前僅有部分資料，請留意資料日期。' },
  }
  if (JSON.stringify(MISSING_DATA_TOKEN_IDS) !== JSON.stringify(Object.keys(expected)))
    issues.push({
      code: 'TOKEN_REGISTRY',
      detail: 'token IDs changed without independent registry contract review',
    })
  for (const [id, model] of Object.entries(expected)) {
    const actual = renderMissingDataToken(missingDataToken(id))
    if (actual.label !== model.label || actual.body !== model.body)
      issues.push({
        code: 'TOKEN_REGISTRY',
        detail: `token output differs from reviewed contract: ${id}`,
      })
  }
  const identities = [
    [
      { kind: 'scheduled', job: 'daily-confirmation', unit: 'jcv-confirm-daily-report.timer' },
      '依排程再次檢查；以當次回應為準。',
    ],
    [
      { kind: 'action-triggered', action: 'AccuracyGateBlock.onRetry' },
      '操作後重新檢查；以當次回應為準。',
    ],
  ]
  for (const [identity, expectedNextCheck] of identities) {
    const actual = renderMissingDataToken(
      missingDataToken('incomplete'),
      missingDataSchedule(identity)
    )
    if (actual.nextCheck !== expectedNextCheck)
      issues.push({
        code: 'TOKEN_REGISTRY',
        detail: 'schedule output differs from reviewed attempt-only contract',
      })
  }
  return issues
}
