import path from 'node:path'

// Deployment-wide cutover. Legacy cloud settings (including per-call overrides)
// must never turn an SSD miss into a network request or mirror a private write.
export const SSD_POLICY = Object.freeze({ primary: 'local', shadowRead: false, shadowWrite: false })

export function localOnly(env = process.env) {
  if (env.PD_STORAGE_LOCAL_ONLY !== '1') return false
  if (!path.isAbsolute(String(env.STORAGE_LOCAL_DATA_DIR || '').trim())) {
    throw new Error('PD_STORAGE_LOCAL_ONLY requires absolute STORAGE_LOCAL_DATA_DIR')
  }
  return true
}

export function supportsConditionalWrite(primary) {
  return localOnly() ? primary === 'local' : primary === 'gcs'
}

export function isLocalVersion(token) {
  return localOnly() && /^local:[a-f0-9]{64}$/u.test(token)
}
