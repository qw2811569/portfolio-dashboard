// @ts-check
/**
 * `tasks.json` 是 task queue 的唯一來源（server/config.mjs 原文），但兩條路徑會
 * 讓它靜默消失：
 *
 *   1. `persistTasks()` 直接寫 canonical path — process/VM 在寫入中止就留下截斷檔。
 *   2. `loadTasks()` parse 失敗只 log，接著把空 map persist 回同一個路徑 —
 *      原本還能人工救援的殘檔被永久抹掉，dashboard 顯示健康的 0 tasks。
 *
 * 本測試是第 2 條的 distinguishing witness：壞掉的位元組必須還在磁碟上（改名保存），
 * 不能被覆寫。
 *
 * Per memory project_ci_self_hosted_on_jcv_dev_vm：env 必須在 import config 前 pin 到 tmp。
 */
import fs from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'task-corrupt-'))
const dataRoot = join(root, 'data')
mkdirSync(dataRoot, { recursive: true })

const CORRUPT_BYTES = '{"live1": {"id": "live1", "title": "半個檔'
writeFileSync(join(dataRoot, 'tasks.json'), CORRUPT_BYTES)

process.env.WORKSPACE_ROOT = root
process.env.AGENT_BRIDGE_DATA_ROOT = dataRoot

const { loadTasks, persistTasks } = await import(
  '../../agent-bridge-standalone/server/task-store.mjs'
)
const { tasks } = await import('../../agent-bridge-standalone/server/state.mjs')

describe('task-store — 破損的 queue 不得被靜默抹掉', () => {
  it('parse 失敗時把殘檔改名保存，而不是覆寫成空 queue', () => {
    loadTasks()

    const backups = readdirSync(dataRoot).filter((name) => name.includes('.corrupted-'))
    expect(backups).toHaveLength(1)
    // 原始位元組必須逐字保留，不能只是「有一個檔」。
    expect(readFileSync(join(dataRoot, backups[0]), 'utf-8')).toBe(CORRUPT_BYTES)
    expect(tasks.size).toBe(0)
  })

  it('canonical path 只被 rename 覆上，不曾就地寫入', () => {
    // 這條才是 torn-write 的 distinguishing witness。「沒有 temp 殘檔 + JSON 合法」
    // 在直寫版本上也成立，分辨不出兩者；真正的不變式是 canonical path 從頭到尾
    // 沒有被開啟寫入過，所以中途死掉不會留下半個檔。
    tasks.clear()
    tasks.set('t0', { id: 't0', title: 'witness', status: 'pending' })

    const canonical = join(dataRoot, 'tasks.json')
    const writeTargets = []
    const renameTargets = []
    // 修法把 fd 傳給 writeFileSync，直寫版本傳的是 path，所以三個都要看。
    const writeSpy = vi.spyOn(fs, 'writeFileSync')
    const openSpy = vi.spyOn(fs, 'openSync')
    const renameSpy = vi.spyOn(fs, 'renameSync')
    try {
      persistTasks()
      for (const call of writeSpy.mock.calls) writeTargets.push(String(call[0]))
      for (const call of openSpy.mock.calls) writeTargets.push(String(call[0]))
      for (const call of renameSpy.mock.calls) renameTargets.push(String(call[1]))
    } finally {
      writeSpy.mockRestore()
      openSpy.mockRestore()
      renameSpy.mockRestore()
    }

    expect(writeTargets).not.toContain(canonical)
    expect(writeTargets.some((target) => target.includes('.tmp-'))).toBe(true)
    expect(renameTargets).toContain(canonical)
  })

  it('persistTasks 不留下 temp 檔，且寫出的是完整 JSON', () => {
    tasks.clear()
    tasks.set('t1', { id: 't1', title: 'atomic', status: 'pending' })

    persistTasks()

    const leftovers = readdirSync(dataRoot).filter((name) => name.includes('.tmp-'))
    expect(leftovers).toEqual([])
    const written = JSON.parse(readFileSync(join(dataRoot, 'tasks.json'), 'utf-8'))
    expect(written.t1.title).toBe('atomic')
  })
})
