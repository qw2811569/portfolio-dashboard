// `node --require` 的 fault injection preload，給 `vitest-tempdir-isolation.test.js` 用。
//
// 為什麼需要它：`tests/setup.js` 有兩條路徑光靠「準備目錄狀態」到不了——
//
//   1. `_pidNamespaceId()` 回 `'unknown'`（Linux 上 `/proc` 讀不到）。
//      macOS 開發機永遠回 `'none'`，測不到 unknown 那一格。
//   2. marker 寫失敗。root 是 `mkdtempSync` 現做的，寫 marker 是下一行，
//      中間沒有縫可以塞一個「讓它失敗」的目錄狀態。
//
// 兩者都是 fail-safe 的關鍵路徑，而且 Qwen 的 mutation 證明它們當時 12/12 全綠
// （拿掉就沒人知道）。所以改用 preload 從外面注入故障——**production code 不開
// 任何測試後門**，`tests/setup.js` 裡不會有一個 `if (process.env.TEST_...)`。
//
// 用法（由測試設定）：
//
//   NODE_OPTIONS="--require <本檔>" TEMPDIR_FAULT=ns-unknown        node …
//   NODE_OPTIONS="--require <本檔>" TEMPDIR_FAULT=marker-write-fails node …

const fs = require('node:fs')

const fault = process.env.TEMPDIR_FAULT

if (fault === 'ns-unknown') {
  // 裝成 Linux（否則 `_pidNamespaceId` 走 `'none'` 那條早退），
  // 然後讓 `/proc/self/ns/pid` 讀不到 —— 這就是 `'unknown'` 的成因。
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  const realReadlink = fs.readlinkSync
  fs.readlinkSync = function readlinkSync(target, ...rest) {
    if (String(target) === '/proc/self/ns/pid') {
      const error = new Error('EACCES: permission denied, readlink')
      error.code = 'EACCES'
      throw error
    }
    return realReadlink.call(this, target, ...rest)
  }
}

if (fault === 'marker-write-fails') {
  const realWrite = fs.writeFileSync
  fs.writeFileSync = function writeFileSync(target, ...rest) {
    if (String(target).endsWith('.owner.json')) {
      const error = new Error('EACCES: permission denied, open')
      error.code = 'EACCES'
      throw error
    }
    return realWrite.call(this, target, ...rest)
  }
}

if (fault === 'cleanup-fails') {
  // `removeFileTempRoot()` 的「清理失敗必須炸」那半沒有 witness：改回 swallow
  // 之後 gate 全綠、run exit 0、root 靜默留下（窮舉 sweep）。
  // 讓對私有 root 的 `rmSync` 丟 EACCES，看 run 會不會非零退出。
  const realRm = fs.rmSync
  fs.rmSync = function rmSync(target, ...rest) {
    const text = String(target)
    if (/[/\\]vitest-\d+-[^/\\]*$/.test(text)) {
      const error = new Error('EACCES: permission denied, rm')
      error.code = 'EACCES'
      throw error
    }
    return realRm.call(this, target, ...rest)
  }
}

if (fault === 'chmod-silently-noop') {
  // FAT／exFAT／某些 FUSE mount 的 `chmod` 是 no-op：呼叫成功、權限沒變。
  // production 的 `_ensureOwnedNamespace()` 因此在 chmod 之後**再 lstat 一次**，
  // 對不上就 throw。
  //
  // 那段一直沒有 witness——我當時的理由是「本 repo 的 CI 上沒有 chmod 會靜默
  // 失效的檔案系統可以測」，於是把它降級成 best-effort。Codex 最終簽字指出
  // 那個理由不成立：不需要找一個 FAT 磁碟，注入讓 chmod no-op 就夠了。
  const realChmod = fs.chmodSync
  fs.chmodSync = function chmodSync(target, mode) {
    if (String(target).endsWith('portfolio-vitest')) {
      // 假裝成功，什麼都不做——正是那些檔案系統的行為。
      return undefined
    }
    return realChmod.call(this, target, mode)
  }
}
