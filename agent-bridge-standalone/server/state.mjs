// @ts-check

import { createLoginRateLimiter } from '../lib/auth-tiers.mjs'

export const sessions = new Map()
export const tasks = new Map()
export const processes = new Map()
export const wsClients = new Set()
export const localActivity = new Map()
export const dashboardTokens = new Map()
export const dashboardLoginLimiter = createLoginRateLimiter()

// SECURITY (B1 #12): the PIN login route has been rate limited for a while, but a caller presenting a
// bridge bearer token never went through it — so credential guessing against /agent-bridge/, which nginx
// proxies publicly (deploy/nginx-jcv-https.conf:108-122), was unmetered. Same limiter, keyed the same
// way, applied to failed HTTP auth regardless of which credential was offered.
export const bridgeAuthLimiter = createLoginRateLimiter()

export const mutableState = {
  localActivityPersistTimer: null,
  localActivityPersistPromise: null,
  localActivityPersistDisabled: false,
  taskArchiveScheduler: null,
  isShuttingDown: false,
}
