// @ts-check

export function log(msg) {
  const ts = new Date().toISOString().slice(11, 19)
  console.log(`[${ts}] ${msg}`)
}

export function formatErrorForLog(error) {
  return error?.stack || error?.message || String(error)
}

export function handleUncaughtException(error) {
  log(`[FATAL uncaughtException] ${formatErrorForLog(error)}`)
}

export function handleUnhandledRejection(reason) {
  log(`[unhandledRejection] ${formatErrorForLog(reason)}`)
}

let handlersRegistered = false
export function registerProcessErrorHandlers() {
  if (handlersRegistered) return
  handlersRegistered = true
  process.on('uncaughtException', handleUncaughtException)
  process.on('unhandledRejection', handleUnhandledRejection)
}
