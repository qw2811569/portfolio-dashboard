// Gate：PR 的 base 被改掉時，不得沿用舊 base 上拿到的綠燈。
//
// ## 為什麼這支測試餵 event fixture，而不是 parse workflow 的 `if:`
//
// 這個判斷原本是 `pr-scope.yml` 的一行 step condition，witness 是「parse YAML、
// 比對條件字串」。那條路擋不住靜態繳械，而且每擋掉一種，下一種就換個形狀：
//
//   continue-on-error: true       步驟失敗、job 照樣通過
//   if: false && <原條件>          步驟永遠不執行
//   if: action == 'synchronize' && action == 'edited' && <原條件>
//                                 互斥但**保留所有既有子串**，guard 永遠不可達
//
// 前兩個我加進 `staticallyDefeated()` 的 regex allowlist 之後，Codex 用第三個
// 繞過去，**21/21 仍綠**。他的結論是對的：那是拿 source assertion 修 source
// assertion，繼續擴 allowlist 是輸的遊戲。
//
// 收斂方式是把判斷搬進 `scripts/check-base-retarget.mjs`，workflow 只剩
// 「跑這支」。這裡餵真的 event payload 驗**行為**——條件寫成什麼形狀都不影響
// 結論，因為測的是「這個 event 進來會不會拒絕」。

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { classifyEvent } from '../../scripts/check-base-retarget.mjs'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/check-base-retarget.mjs')

/** 跑真的 CLI，餵一份 event payload。 */
function runOn(event) {
  const dir = mkdtempSync(path.join(tmpdir(), 'base-retarget-'))
  try {
    const file = path.join(dir, 'event.json')
    writeFileSync(file, JSON.stringify(event))
    const result = spawnSync(process.execPath, [SCRIPT, '--event', file], {
      cwd: REPO,
      encoding: 'utf8',
    })
    return {
      status: result.status,
      output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const retargeted = {
  action: 'edited',
  changes: { base: { ref: { from: 'main' } } },
  pull_request: { base: { ref: 'chore/other' } },
}

describe('check-base-retarget', () => {
  it('base 被改掉要拒絕，並講出改成什麼', () => {
    const result = runOn(retargeted)

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/base 被改掉了/)
    expect(result.output, '沒講出從哪改到哪，讀的人不知道發生什麼').toMatch(/main.*chore\/other/s)
  })

  it('改 title 的 edited 不擋 —— 那是這支 workflow 的正常用途', () => {
    // `edited` 也會因為改 title／body 觸發。改 body 重跑 scope 正是
    // `pr-scope.yml` 存在的理由，擋掉它等於整支不能用。
    const result = runOn({ action: 'edited', changes: { title: { from: '舊標題' } } })

    expect(result.status, result.output).toBe(0)
    expect(result.output).toMatch(/base 沒有被改動/)
  })

  it('synchronize / opened 不擋', () => {
    for (const action of ['synchronize', 'opened', 'reopened']) {
      const result = runOn({ action })
      expect(result.status, `${action}: ${result.output}`).toBe(0)
    }
  })

  it('讀不到 event payload 要 exit 2，不是靜靜通過', () => {
    // 「不知道發生什麼事」不能當成「沒事」。
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_PATH: '' },
    })
    expect(result.status).toBe(2)
    expect(String(result.stderr)).toMatch(/沒有 event payload/)
  })

  it('event payload 壞掉要 exit 2', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'base-retarget-bad-'))
    try {
      const file = path.join(dir, 'event.json')
      writeFileSync(file, '{ 這不是 JSON')
      const result = spawnSync(process.execPath, [SCRIPT, '--event', file], {
        cwd: REPO,
        encoding: 'utf8',
      })
      expect(result.status).toBe(2)
      expect(String(result.stderr)).toMatch(/讀不動/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('classifyEvent 是純函式，沒有 changes.base 就不算 retarget', () => {
    expect(classifyEvent(retargeted).retargeted).toBe(true)
    expect(classifyEvent({ action: 'edited' }).retargeted).toBe(false)
    expect(classifyEvent({ action: 'edited', changes: {} }).retargeted).toBe(false)
    expect(classifyEvent({ action: 'edited', changes: { base: null } }).retargeted).toBe(false)
    expect(classifyEvent({}).retargeted).toBe(false)
    expect(classifyEvent(null).retargeted).toBe(false)
  })

  it('workflow 只是薄接線：那一步沒有 if，而且真的跑這支 script', () => {
    // 這條**不是**在驗條件內容（那正是被繞過的形狀），是在確認判斷已經
    // 不在 YAML 裡了——有 `if:` 就代表決策又跑回 workflow，靜態繳械又有得玩。
    const workflow = parseYaml(
      readFileSync(path.join(REPO, '.github/workflows/pr-scope.yml'), 'utf8')
    )
    const step = workflow.jobs['pr-scope'].steps.find((s) => /base retarget/i.test(s.name ?? ''))

    expect(step, 'pr-scope 沒有 base retarget 那一步').toBeTruthy()
    expect(step.run, '沒有呼叫 check-base-retarget.mjs').toMatch(/check-base-retarget\.mjs/)
    expect(
      step.if,
      `那一步又長回 if:（${step.if}）—— 決策跑回 YAML，靜態繳械又有得玩`
    ).toBeUndefined()
    expect(step['continue-on-error'], '加了 continue-on-error＝失敗也不擋').toBeFalsy()
  })
})
