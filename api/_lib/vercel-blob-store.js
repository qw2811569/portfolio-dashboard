// @ts-check
// Wrapper around @vercel/blob to isolate the dependency surface.
// Uses lazy import so callers don't load the package at module init.
//
// Migration plan (Phase 3 M):
// - M1 (this): 5 storage adapters import from here instead of @vercel/blob
// - M2: API endpoints / libs / workers also route through adapters (not this wrapper directly)
// - N: remove the @vercel/blob dep.
//
// 2026-08-24 修正這條的觸發條件。原文寫的是
//     "N: K (bigstock GCS migration) complete + 0 vercel primary"
// 而 bigstock 是**被棄用**（2026-05-21 擱置、2026-07-26 owner 再確認）不是被 migrate，
// 所以「K 完成」這個前置條件依原文**永遠不會成立**——等於把移除計畫掛在一個不會發生的事件上。
//
// 真正的條件與 bigstock 無關，而且是可機械檢查的兩條：
//   (a) 每個 store 的 `STORAGE_PRIMARY_*` 都不是 `vercel`；且
//   (b) 沒有任何 store 還開著 shadow —— `hybrid-store.js:72-78` 的
//       `resolveShadowBackendName()` 在 primary='gcs' 時把 shadow 指向 'vercel'，
//       所以只要 `policy.shadowWrite`／`shadowRead` 還是 true，blob 就仍在被寫/讀。
// 兩條都成立時，`grep -rl vercel-blob-store api/` 應該只剩本檔自己，那時 dep 才能拔。
//
// 現況（2026-08-24 實查）：仍有 8 支以上的 adapter import 本檔，dep 仍然承重。

let cachedModule = null
let pendingModule = null

async function loadModule() {
  if (cachedModule) return cachedModule
  if (!pendingModule) {
    pendingModule = import('@vercel/blob').then(
      (mod) => {
        cachedModule = mod
        return mod
      },
      (error) => {
        pendingModule = null
        throw error
      }
    )
  }
  return pendingModule
}

export async function blobGet(...args) {
  const mod = await loadModule()
  return mod.get(...args)
}

export async function blobPut(...args) {
  const mod = await loadModule()
  return mod.put(...args)
}

export async function blobList(...args) {
  const mod = await loadModule()
  return mod.list(...args)
}

export async function blobHead(...args) {
  const mod = await loadModule()
  return mod.head(...args)
}

export async function blobDel(...args) {
  const mod = await loadModule()
  return mod.del(...args)
}
