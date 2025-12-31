// @ts-check

import { readFileSync } from 'node:fs'
import path from 'node:path'

const CONFIG_PATH = path.resolve(process.cwd(), 'config', 'broker-redaction-env.json')
const FALLBACK_CONFIG = Object.freeze({
  exact: [
    'SHIOAJI_API_KEY',
    'SHIOAJI_SECRET_KEY',
    'SHIOAJI_CERT_PATH',
    'SHIOAJI_CA_PATH',
    'SHIOAJI_CERT_PASSWORD',
    'SHIOAJI_CERT_PASS',
    'SHIOAJI_ACCOUNT',
    'SHIOAJI_ACCOUNT_ID',
    'SHIOAJI_ACCT',
    'SHIOAJI_PERSON_ID',
    'SHIOAJI_PERSONAL_ID',
    'SHIOAJI_ID_NO',
    'SHIOAJI_NATIONAL_ID',
  ],
  patterns: [
    '^SHIOAJI_.*(API_?KEY|SECRET|CERT|CA_?PATH|PASSWORD|PASS|ACCOUNT|ACCT|PERSON_?ID|PERSONAL_?ID|ID_?NO|NATIONAL_?ID).*$',
  ],
})

function loadBrokerRedactionConfig() {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    return {
      exact: Array.isArray(parsed?.exact) ? parsed.exact : FALLBACK_CONFIG.exact,
      patterns: Array.isArray(parsed?.patterns) ? parsed.patterns : FALLBACK_CONFIG.patterns,
    }
  } catch {
    return FALLBACK_CONFIG
  }
}

const config = loadBrokerRedactionConfig()

export const BROKER_REDACT_ENV_KEYS = Object.freeze(
  config.exact.map((key) => String(key || '').trim()).filter(Boolean)
)

const BROKER_REDACT_ENV_PATTERNS = Object.freeze(
  config.patterns
    .map((pattern) => {
      try {
        return new RegExp(String(pattern))
      } catch {
        return null
      }
    })
    .filter(Boolean)
)

export function isBrokerRedactEnvKey(key) {
  const normalized = String(key || '').trim()
  if (!normalized) return false
  return (
    BROKER_REDACT_ENV_KEYS.includes(normalized) ||
    BROKER_REDACT_ENV_PATTERNS.some((pattern) => pattern.test(normalized))
  )
}

export function getBrokerRedactEnvKeys(env = process.env) {
  const keys = new Set(BROKER_REDACT_ENV_KEYS)
  for (const key of Object.keys(env || {})) {
    if (isBrokerRedactEnvKey(key)) keys.add(key)
  }
  return [...keys].sort()
}

export function redactBrokerText(value, env = process.env) {
  let text = String(value || '')
  for (const key of getBrokerRedactEnvKeys(env)) {
    const secret = String(env?.[key] || '').trim()
    if (secret && secret.length >= 4) {
      text = text.replaceAll(secret, `[REDACTED:${key}]`)
    }
  }
  return text
}
