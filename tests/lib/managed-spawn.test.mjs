// Seam：owner process 被 SIGKILL 後，direct child 於 5 秒內停止服務且原 PID 消失。
// 由 Linux kernel 的 PR_SET_PDEATHSIG 執行，不依賴 parent 或 child 的任何 JS callback。
//
// 為什麼是這個 seam（2026-07-27 事故）：
// PID 4013155 從一支被取消的 CI run 活了 24 天、吃掉四核機器約 1/4 CPU。
// 它的 SIGTERM handler 已註冊（agent-bridge-standalone/server.mjs:87-88），
// 但實測送 SIGTERM 五秒不退、SIGKILL 才收 —— event loop 已經卡死。
// 任何走 event loop 的收屍法（afterEach cleanup、stdin EOF handler、SIGTERM handler）
// 在這個狀態下都失效，所以契約必須由 kernel 執行。
//
// 平台策略（用戶 2026-07-28 裁示）：非 Linux 一律 fail-unsupported，不得默默 skip。
// 本機（macOS）看得到「此平台無法保證契約」，Linux CI 才是真裁判。

import { describe, expect, it } from 'vitest'

import { spawnManaged } from '../../scripts/lib/managed-spawn.mjs'

const NOOP_CHILD = [process.execPath, ['-e', 'setInterval(() => {}, 1000)']]

describe('spawnManaged 在無法執行契約的平台上拒絕產出 child', () => {
  it.skipIf(process.platform === 'linux')(
    '非 Linux：拋錯且不留下任何 child handle',
    () => {
      // 這裡驗的是「拿不到一個沒被保護的長命 child」，不是回報值等於某個 flag。
      // 期望值來自事故本身：無保護的長命 child 就是那隻活了 24 天的孤兒；
      // 平台既然給不了 kernel 保證，helper 就不該讓呼叫端拿到它。
      let handle = 'NOT_ASSIGNED'
      let thrown = null

      try {
        handle = spawnManaged(...NOOP_CHILD)
      } catch (error) {
        thrown = error
      }

      expect(thrown, '無法保證契約時必須拋錯，不得靜默 spawn').not.toBeNull()
      expect(handle, '拋錯後不得回傳任何 child handle').toBe('NOT_ASSIGNED')
      // 訊息要讓人看得出「沒驗過」而不是「驗過了」——這是 fail-unsupported 的重點。
      expect(String(thrown.message)).toMatch(/unsupported|不支援/i)
    },
  )
})
