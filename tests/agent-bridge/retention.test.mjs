// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildRetentionStatus,
  rotateDispatchRetention,
  rotateTaskArchive,
} from '../../agent-bridge-standalone/lib/retention.mjs'

const NOW = Date.parse('2026-06-01T00:00:00.000Z')

/**
 * @param {string} filePath
 * @param {unknown} payload
 */
function writeJson(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2))
}

/**
 * @param {string} filePath
 */
function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

describe('agent bridge retention', () => {
  let tmpRoot
  let dataRoot
  let dispatchDir

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-retention-test-'))
    dataRoot = path.join(tmpRoot, 'data')
    dispatchDir = path.join(dataRoot, 'dispatches')
    fs.mkdirSync(dispatchDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('moves expired dispatch records to a monthly archive and keeps recent live files', () => {
    writeJson(path.join(dispatchDir, 'old-dispatch.json'), {
      taskId: 'old-dispatch',
      status: 'completed',
      updatedAt: Date.parse('2026-01-15T12:00:00.000Z'),
    })
    writeJson(path.join(dispatchDir, 'recent-dispatch.json'), {
      taskId: 'recent-dispatch',
      status: 'completed',
      updatedAt: Date.parse('2026-05-31T12:00:00.000Z'),
    })

    const plan = rotateDispatchRetention({
      dispatchDir,
      dataRoot,
      retentionDays: 90,
      minKeep: 1,
      now: NOW,
    })

    expect(plan.archiveIds).toEqual(['old-dispatch'])
    expect(fs.existsSync(path.join(dispatchDir, 'old-dispatch.json'))).toBe(false)
    expect(fs.existsSync(path.join(dispatchDir, 'recent-dispatch.json'))).toBe(true)
    expect(readJson(path.join(dataRoot, 'dispatches-archive-2026-01.json'))).toMatchObject({
      'old-dispatch': { taskId: 'old-dispatch', status: 'completed' },
    })
  })

  it('honors the min-keep floor by keeping the latest N dispatches even when all are old', () => {
    for (const [id, updatedAt] of [
      ['old-1', '2026-01-01T00:00:00.000Z'],
      ['old-2', '2026-01-02T00:00:00.000Z'],
      ['old-3', '2026-01-03T00:00:00.000Z'],
    ]) {
      writeJson(path.join(dispatchDir, `${id}.json`), {
        taskId: id,
        status: 'completed',
        updatedAt: Date.parse(updatedAt),
      })
    }

    const plan = rotateDispatchRetention({
      dispatchDir,
      dataRoot,
      retentionDays: 1,
      minKeep: 2,
      now: NOW,
    })

    expect(plan.archiveIds).toEqual(['old-1'])
    expect(fs.existsSync(path.join(dispatchDir, 'old-1.json'))).toBe(false)
    expect(fs.existsSync(path.join(dispatchDir, 'old-2.json'))).toBe(true)
    expect(fs.existsSync(path.join(dispatchDir, 'old-3.json'))).toBe(true)
  })

  it('moves completed tasks older than the task archive window and leaves active/recent tasks live', () => {
    const tasks = new Map([
      ['old-completed', {
        id: 'old-completed',
        status: 'completed',
        completedAt: Date.parse('2026-01-20T00:00:00.000Z'),
      }],
      ['recent-completed', {
        id: 'recent-completed',
        status: 'completed',
        completedAt: Date.parse('2026-05-20T00:00:00.000Z'),
      }],
      ['old-pending', {
        id: 'old-pending',
        status: 'pending',
        completedAt: Date.parse('2026-01-10T00:00:00.000Z'),
      }],
    ])

    const plan = rotateTaskArchive({
      tasks,
      dataRoot,
      archiveDays: 60,
      now: NOW,
    })

    expect(plan.archiveIds).toEqual(['old-completed'])
    expect(tasks.has('old-completed')).toBe(false)
    expect(tasks.has('recent-completed')).toBe(true)
    expect(tasks.has('old-pending')).toBe(true)
    expect(readJson(path.join(dataRoot, 'tasks-archive-2026-01.json'))).toMatchObject({
      'old-completed': { id: 'old-completed', status: 'completed' },
    })
  })

  it('dry-run mode returns the archive plan without mutating dispatches or tasks', () => {
    writeJson(path.join(dispatchDir, 'dry-old.json'), {
      taskId: 'dry-old',
      status: 'completed',
      updatedAt: Date.parse('2026-01-01T00:00:00.000Z'),
    })
    const tasks = new Map([
      ['dry-task', {
        id: 'dry-task',
        status: 'completed',
        completedAt: Date.parse('2026-01-01T00:00:00.000Z'),
      }],
    ])

    const dispatchPlan = rotateDispatchRetention({
      dispatchDir,
      dataRoot,
      retentionDays: 1,
      minKeep: 0,
      now: NOW,
      dryRun: true,
    })
    const taskPlan = rotateTaskArchive({
      tasks,
      dataRoot,
      archiveDays: 1,
      now: NOW,
      dryRun: true,
    })

    expect(dispatchPlan.archiveIds).toEqual(['dry-old'])
    expect(taskPlan.archiveIds).toEqual(['dry-task'])
    expect(fs.existsSync(path.join(dispatchDir, 'dry-old.json'))).toBe(true)
    expect(tasks.has('dry-task')).toBe(true)
    expect(fs.existsSync(path.join(dataRoot, 'dispatches-archive-2026-01.json'))).toBe(false)
    expect(fs.existsSync(path.join(dataRoot, 'tasks-archive-2026-01.json'))).toBe(false)
  })

  it('builds retention status with live counts, archived months, and last rotation time', () => {
    writeJson(path.join(dataRoot, 'tasks-archive-2026-04.json'), {})
    writeJson(path.join(dataRoot, 'dispatches-archive-2026-05.json'), {})

    expect(buildRetentionStatus({
      dataRoot,
      dispatchCount: 7,
      taskCount: 11,
      lastRotationAt: '2026-06-01T00:00:00.000Z',
    })).toEqual({
      dispatchCount: 7,
      taskCount: 11,
      archivedMonths: ['2026-04', '2026-05'],
      lastRotationAt: '2026-06-01T00:00:00.000Z',
    })
  })
})
