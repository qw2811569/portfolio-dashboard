function normalizeEnvValue(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
}

export function isProductionRuntimeEnv(env = process.env) {
  const vercelFlag = normalizeEnvValue(env?.VERCEL)
  if (vercelFlag && vercelFlag !== '0' && vercelFlag !== 'false') return true
  if (normalizeEnvValue(env?.NODE_ENV) === 'production') return true

  const appEnv =
    [env?.APP_ENV, env?.VERCEL_ENV, 'development'].map(normalizeEnvValue).find(Boolean) ||
    'development'
  return appEnv === 'production'
}
