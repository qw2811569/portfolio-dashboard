// @ts-check
/**
 * task-seed 還魂 bug（claude-md slim #859 review 挖到·2026-07-26 修）：
 *
 * 舊行為：loadTasks() 讀完 canonical TASK_PERSIST_PATH 後，每次都再 overlay
 * deprecated 的 coordination/llm-bus/agent-bridge-tasks.json，且 normalizeTask(raw, cur)
 * raw-seed 優先 → canonical 上的編輯/刪除會被 2026-04-15 的 stale 14-task 名單
 * 「還魂」蓋回。修法 = 整個 seed 機制拆除（CLAUDE.md 語意：佇列檔不存在 = 空 queue）。
 *
 * 本測試 = 還魂的 distinguishing witness：deprecated 檔放一個 canonical 沒有的
 * task，loadTasks 後它必須不存在（修前這支會紅）。
 *
 * Per memory project_ci_self_hosted_on_jcv_dev_vm：env 必須在 import config 前 pin 到 tmp。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'task-seed-'))
const dataRoot = join(root, 'data')
mkdirSync(join(root, 'coordination', 'llm-bus'), { recursive: true })
mkdirSync(dataRoot, { recursive: true })

// deprecated 舊檔：帶一個 canonical 沒有的 task（還魂彈）
writeFileSync(
  join(root, 'coordination', 'llm-bus', 'agent-bridge-tasks.json'),
  JSON.stringify({ _deprecated: true, tasks: [{ id: 'stale-zombie', title: '2026-04 舊名單殘留' }] })
)
// canonical：只有一個 live task
writeFileSync(
  join(dataRoot, 'tasks.json'),
  JSON.stringify({ live1: { id: 'live1', title: 'canonical 現役', status: 'pending' } })
)

process.env.WORKSPACE_ROOT = root
process.env.AGENT_BRIDGE_DATA_ROOT = dataRoot

const { loadTasks } = await import('../../agent-bridge-standalone/server/task-store.mjs')
const { tasks } = await import('../../agent-bridge-standalone/server/state.mjs')

describe('task-store — deprecated seed 不得還魂', () => {
  it('loadTasks 只讀 canonical：live task 在、stale seed task 不在', () => {
    loadTasks()
    expect(tasks.has('live1')).toBe(true)
    expect(tasks.has('stale-zombie')).toBe(false)
  })

  it('程式碼層不再有 seed 讀取面（舊常數/函式已拆·組字防 exact-grep 誤中）', async () => {
    // 分段組字：repo 對死 symbol 的 exact grep 必須 0，測試自己不能把原字串放回去
    const deadConst = ['TASK', 'SEED', 'PATH'].join('_')
    const deadFn = ['read', 'Seed', 'Tasks'].join('')
    const cfg = await import('../../agent-bridge-standalone/server/config.mjs')
    expect(deadConst in cfg).toBe(false)
    const store = await import('../../agent-bridge-standalone/server/task-store.mjs')
    expect(deadFn in store).toBe(false)
  })
})
