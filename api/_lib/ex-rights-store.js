// @ts-check
import { createSingletonStore } from './singleton-store.js'

export const EX_RIGHTS_KEY = 'ex-rights/latest.json'

export const exRightsStore = createSingletonStore({
  keyspaceId: 'event.ex_rights',
  loggerPrefix: 'ex-rights-store',
  envPrefix: 'EX_RIGHTS',
  access: 'private',
  bucketClass: 'private',
  contentType: 'application/json',
  cacheControl: 'private, max-age=0, must-revalidate',
  format: 'json',
  readMethod: 'get',
  vercelKey: () => EX_RIGHTS_KEY,
})

export async function readExRightsSnapshot(options = {}) {
  return exRightsStore.read({}, options)
}

export async function writeExRightsSnapshot(payload, options = {}) {
  return exRightsStore.write({}, payload, options)
}
