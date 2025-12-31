// @ts-check
//
// crash-domain witness 的 child 端：走到 `rename` **之前**停住、寫一個訊號檔，
// 然後 spin 住等 parent `SIGKILL`。
//
// 2026-08-25 Codex R8：`beforeRename` 只證明「同 process 丟錯時目標檔沒被動」，
// 沒有證明 commit 裡宣稱的 kill／hook-timeout failure domain。這支補那一段。
//
// 用**檔案**當訊號不用 IPC：spin loop 會擋住 event loop，`process.send` 送不出去
// （第一版就是這樣卡住的）。spin 而不是 `await` 也是刻意的——await 會讓 rename
// 排進 microtask queue 然後在 SIGKILL 之前就跑完。
import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { writeContractAtomic } from '../../scripts/lib/turn-contract-store.mjs'

const [, , file, signal, payload] = process.argv
writeContractAtomic(file, payload, {
  beforeRename: () => {
    writeFileSync(signal, 'ready')
    const until = Date.now() + 30000
    while (Date.now() < until) {
      /* 等 parent 送 SIGKILL */
    }
  },
})
