// A worker may interpolate a roster, amount, symbol, file path or upstream
// response anywhere in its message. Emit only known descriptions, never the
// raw message, stack, cause, request or other properties of the exception.
const descriptions = [
  [/^UNKNOWN \[silent-drop-log\] authoritySource=remote /, 'silent-drop remote storage inactive'],
  [/permission denied|EACCES|EPERM/i, 'permission denied'],
  [/no space|ENOSPC/i, 'no space left'],
  [/no such file|ENOENT/i, 'file not found'],
  [/timeout|timed out|ETIMEDOUT/i, 'operation timed out'],
  [/ELOCKED|already locked/i, 'lock busy'],
  [/FINMIND_CACHE_DIR conflicts with the SSD directory/, 'FinMind cache conflicts with SSD root'],
  [/requires absolute STORAGE_LOCAL_DATA_DIR/i, 'absolute SSD root required'],
  [/missing tracked stocks/i, 'missing tracked stocks'],
  [/missing local holdings/i, 'missing local holdings'],
  [/missing local snapshot input/i, 'missing local snapshot input'],
  [/invalid completion receipt/i, 'invalid completion receipt'],
  [/no close-price snapshot/i, 'no close-price snapshot'],
  [/FINMIND_TOKEN is required/i, 'FinMind configuration missing'],
  [/FinMind user_info failed/i, 'FinMind tier query failed'],
  [/fetch failed|network|ECONN|ENOTFOUND/i, 'network failure'],
  [/invalid|malformed|JSON/i, 'invalid input'],
  [/missing|required/i, 'required input missing'],
  [/write failed/i, 'write failed'],
  [/read failed/i, 'read failed'],
]
export function safeDiagnostic(error) {
  const name =
    typeof error?.name === 'string' && /^[A-Za-z]{0,40}Error$/.test(error.name)
      ? error.name
      : 'Error'
  const code =
    typeof error?.code === 'string' && /^[A-Z][A-Z_]{1,47}$/.test(error.code)
      ? error.code
      : 'UNKNOWN'
  const message = typeof error?.message === 'string' ? error.message : ''
  const description =
    descriptions.find(([pattern]) => pattern.test(code + ' ' + message))?.[1] ?? '[redacted]'
  return 'name=' + name + ' code=' + code + ' message=' + description
}

export function reportError(context, error) {
  process.stderr.write(context + ' ' + safeDiagnostic(error) + '\n')
}

// Only data-bearing worker loggers use this adapter. Their progress strings
// include account IDs, per-stock names and amounts, or whole result objects.
export function privateLogger(job) {
  function diagnostic(level, args) {
    // Node emits deprecations via console.error, even on a successful job.
    // Preserve the public warning identifier without the PID, stack or text.
    const deprecation =
      typeof args[0] === 'string' &&
      /^\(node:\d+\) \[(DEP\d{4})\] DeprecationWarning:/.exec(args[0])
    if (deprecation) {
      process.stderr.write(job + ' warn DeprecationWarning ' + deprecation[1] + '\n')
      return
    }
    const error = args.find((value) => value instanceof Error)
    reportError(job + ' ' + level, error ?? { message: args[0] })
  }
  return {
    info() {}, // per-account / per-stock progress; runCron reports the outcome
    warn: (...args) => diagnostic('warn', args),
    error: (...args) => diagnostic('error', args),
  }
}
