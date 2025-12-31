// @ts-check

import { createLlmDispatcher } from '../workers/llm-dispatcher.mjs'
import { createAnalystReportsWorker } from '../workers/analyst-reports-worker.mjs'
import {
  DISPATCH_DATA_ROOT,
  IS_MAIN_MODULE,
  WORKSPACE_ROOT,
} from './config.mjs'
import { broadcast } from './sessions.mjs'
import { log } from './logging.mjs'

export const dispatcher = createLlmDispatcher({
  workspaceRoot: WORKSPACE_ROOT,
  dataRoot: DISPATCH_DATA_ROOT,
  broadcast,
  log,
  retentionEnabled: Boolean(IS_MAIN_MODULE),
})

export const analystReportsWorker = createAnalystReportsWorker({ logger: console })
