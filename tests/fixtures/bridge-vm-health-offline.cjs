// `node --require` preload：給 spawn bridge server 的測試用（#1420）。
//
// bridge 的 ops snapshot 會去探 `agent-bridge-standalone/ops-snapshot.mjs` 的 VM_HEALTH_TARGETS
// ——正式機 34.80.207.76 與 bigstock——每建一次 snapshot 打 6 個 health URL。用到它的測試
// 驗的是 auth／release 行為，不驗 VM 健康度，所以這兩台在 child 裡一律回 503：請求不出門，
// snapshot 走「VM 不可用」那條路。其他對外連線照樣由 `tests/support/network-guard.cjs`
// 擋下並讓測試紅。
//
// 主機名寫死而不是從 ops-snapshot 讀：VM 換 IP 時這裡沒跟上，network guard 會把新 IP 擋下
// 並報紅，不會靜默出門。
'use strict'

const VM_HEALTH_HOSTS = new Set(['34.80.207.76', '35.236.155.62.sslip.io'])
const next = globalThis.fetch

globalThis.fetch = async function vmHealthOffline(input, ...rest) {
  const url = new URL(typeof input === 'string' ? input : (input?.href ?? input?.url))
  if (VM_HEALTH_HOSTS.has(url.hostname)) {
    return new Response('vm health is offline in tests', { status: 503 })
  }
  return next(input, ...rest)
}
