// 不自己設 AGENT_BRIDGE_DATA_ROOT、直接用 tests/setup.js 給的預設：task-store 真的寫檔時，
// 路徑必須落在這個 worker 自己的暫存根（os.tmpdir() 在 setup 之後就是它），不是 repo 的
// agent-bridge-standalone/data，也不是呼叫端環境裡的值。
// 這支同時是 tests/api/test-output-roots-isolation.test.mjs 的 Bridge consumer（Codex #1264 R3：
// 原本三支 consumer 都不寫 task-store，那條 witness 對 Bridge 是空的）。
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

import { TASK_PERSIST_PATH } from '../../agent-bridge-standalone/server/config.mjs'
import { tasks } from '../../agent-bridge-standalone/server/state.mjs'
import { persistTasks } from '../../agent-bridge-standalone/server/task-store.mjs'

// 先真的寫，再斷言路徑（Codex #1264 R5）：斷言放在寫之前，root 錯的時候就在寫檔前 abort，
// 外部 snapshot 那條永遠看不到 Bridge 的寫入。
it('persistTasks 走 setup 的預設 root：寫在 worker 的暫存根裡、讀得回來', () => {
  tasks.clear()
  tasks.set('setup-default-probe', {
    id: 'setup-default-probe',
    title: 'setup default root probe',
    status: 'pending',
  })
  persistTasks()
  const saved = JSON.parse(readFileSync(TASK_PERSIST_PATH, 'utf8'))
  expect(saved['setup-default-probe'].title).toBe('setup default root probe')
  const privateRoot = path.resolve(os.tmpdir())
  expect(path.resolve(TASK_PERSIST_PATH).startsWith(privateRoot + path.sep)).toBe(true)
})
