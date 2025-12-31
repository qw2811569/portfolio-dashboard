#!/usr/bin/env bash
':' //; exec node "$0" "$@"
// @ts-check
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildRetentionDryRunReport,
  readDispatchRetentionConfig,
  readTaskArchiveConfig,
} from '../lib/retention.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bridgeRoot = path.resolve(__dirname, '..')
const dataRoot = path.resolve(process.env.AGENT_BRIDGE_DATA_ROOT || path.join(bridgeRoot, 'data'))
const dispatchDir = path.join(dataRoot, 'dispatches')
const tasksPath = path.join(dataRoot, 'tasks.json')
const args = new Set(process.argv.slice(2))

if (args.has('--help') || args.has('-h')) {
  console.log([
    'Usage: bash agent-bridge-standalone/scripts/agent-bridge-retention-report.mjs --dry-run',
    '',
    'Reports which dispatches/tasks would move to month archive files.',
    'The script is dry-run only; live rotation is performed by the server/dispatcher schedulers.',
  ].join('\n'))
  process.exit(0)
}

if (!args.has('--dry-run')) {
  console.error('Refusing to run without --dry-run; retention mutation is owned by the live schedulers.')
  process.exit(2)
}

const report = buildRetentionDryRunReport({
  dataRoot,
  dispatchDir,
  tasksPath,
  env: process.env,
})
const dispatchConfig = readDispatchRetentionConfig(process.env)
const taskConfig = readTaskArchiveConfig(process.env)

console.log(JSON.stringify({
  dryRun: true,
  dataRoot,
  config: {
    dispatchRetentionDays: dispatchConfig.retentionDays,
    dispatchRetentionMinKeep: dispatchConfig.minKeep,
    dispatchRetentionIntervalHours: dispatchConfig.intervalHours,
    taskArchiveDays: taskConfig.archiveDays,
    taskArchiveIntervalHours: taskConfig.intervalHours,
  },
  dispatch: {
    scannedCount: report.dispatch.scannedCount,
    archiveCount: report.dispatch.archiveCount,
    keepCount: report.dispatch.keepCount,
    archiveByMonth: report.dispatch.archiveByMonth,
    archiveIds: report.dispatch.archiveIds,
  },
  tasks: {
    scannedCount: report.tasks.scannedCount,
    archiveCount: report.tasks.archiveCount,
    keepCount: report.tasks.keepCount,
    archiveByMonth: report.tasks.archiveByMonth,
    archiveIds: report.tasks.archiveIds,
  },
  status: report.status,
}, null, 2))
