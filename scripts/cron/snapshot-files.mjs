import {
  createNestedDataPathResolver,
  writeTextFile,
  deleteLocalFile,
  listLocalFiles,
} from '../../api/_lib/local-json-store.js'
import { withLocalWriteLock } from '../../api/_lib/local-write-lock.js'

// The prefix stores already route through SSD. Only the manifest, checkpoint
// and dated marker still use the worker's raw file interface.
export function snapshotFiles(root) {
  const resolve = createNestedDataPathResolver(root)
  const file = (key) => {
    if (
      !/^(?:snapshot\/(?:daily-manifest|localStorage-checkpoint)\/\d{4}-\d\d-\d\d\.json|last-success\/daily-snapshot\/\d{4}-\d\d-\d\d\.txt)$/.test(
        key
      )
    )
      throw new Error('unexpected snapshot key')
    return resolve(key)
  }
  return {
    token: '',
    putImpl: async (key, text) => {
      const target = file(key)
      await withLocalWriteLock(target, () => writeTextFile(target, text))
      return { pathname: key }
    },
    listImpl: async ({ prefix }) => ({ blobs: await listLocalFiles(root, { prefix }) }),
    delImpl: async (keys) => {
      for (const key of keys) {
        const target = file(key)
        await withLocalWriteLock(target, () => deleteLocalFile(target))
      }
    },
  }
}
