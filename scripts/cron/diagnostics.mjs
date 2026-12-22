// A worker may interpolate a roster, amount, symbol, file path or upstream
// response anywhere in its message. Emit only known descriptions, never the
// raw message, stack, cause, request or other properties of the exception.
const descriptions = [
  [/^UNKNOWN \[verify-benchmark\] Telegram not configured$/, 'Telegram not configured'],
  [/^UNKNOWN \[verify-benchmark\] Telegram delivery failed$/, 'Telegram delivery failed'],
  [/^UNKNOWN \[silent-drop-log\] authoritySource=remote /, 'silent-drop remote storage inactive'],
  // Name the setting that only an operator can add. The whole message must match: it holds nothing else.
  [/^UNKNOWN 未設定 AI_API_KEY$/, 'missing config: AI_API_KEY'],
  [/^UNKNOWN 未設定 GEMINI_API_KEY$/, 'missing config: GEMINI_API_KEY'],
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

// The worker supplies stable codes for inputs that share an error message.
// Shared stores and caught checkpoint warnings use their fixed message text.
// Match before "JSON", network, etc. as paths can contain those words.
const snapshotInputs = new Map([
  ['MISSING_RESEARCH_INDEX', 'missing input: research-index'],
  ['MISSING_STRATEGY_BRAIN', 'missing input: strategy-brain'],
  ['MISSING_ANALYSIS_HISTORY_INDEX', 'missing input: analysis-history-index'],
  ['MISSING_SERVER_HOLDINGS', 'missing input: server holdings'],
])

const snapshotDescriptions = [
  [
    /^WORKSPACE_ROOT is required when launching through a symlinked path/,
    'missing config: WORKSPACE_ROOT',
  ],
  [/^BLOB_READ_WRITE_TOKEN is required for /, 'missing config: BLOB_READ_WRITE_TOKEN'],
  [/^PUB_BLOB_READ_WRITE_TOKEN is required for /, 'missing config: PUB_BLOB_READ_WRITE_TOKEN'],
  [/^GCS_BUCKET_PRIVATE is required for /, 'missing config: GCS_BUCKET_PRIVATE'],
  [/^STORAGE_LOCAL_DATA_DIR is required for /, 'missing config: STORAGE_LOCAL_DATA_DIR'],
  [/^missing required artifact:/, 'missing input: snapshot artifact'],
  [/^localStorage backup payload missing storage object/, 'missing input: backup storage'],
  [/checkpoint payload missing storage key or wrong type/, 'missing input: checkpoint storage'],
  [
    /^\[snapshot-worker\] local checkpoint .* is missing holdings keys /,
    'missing input: checkpoint holdings',
  ],
  [/^cron-lock: name required/, 'missing input: lock name'],
  [/^\[(?:hybrid|local-json)-store\] dataDir is required/, 'missing config: local data directory'],
  [/^\[local-json-store\] local key is required/, 'missing input: local storage key'],
  [/^\[snapshot-brain-store\] relativePath is required/, 'missing input: brain object path'],
  [
    /^\[snapshot-portfolio-state-store\] relativePath is required/,
    'missing input: portfolio state path',
  ],
  [
    /^(?:\[snapshot-(?:portfolio-state|research)-store\] )?portfolioId is required/,
    'missing input: portfolio ID',
  ],
  [/^\[last-success-store\] scope is required/, 'missing input: last success scope'],
  [/^\[append-log-store\] key is required/, 'missing input: log key'],
  [/^\[append-log-store\] append line is required/, 'missing input: log line'],
  [/^\[append-log-store\] Unsupported keyspace "<missing>"/, 'missing input: log keyspace'],
  [
    /^\[gcs-storage\] bucket name is required|^(?:\[[\w-]+\] )?GCS bucket is required for /,
    'missing config: GCS bucket',
  ],
  [/^blob pathname is required/, 'missing input: blob pathname'],
  [/^blob expiresAt is required/, 'missing input: blob expiration'],
  [/^\[prefix-store\] vercelPrefix is required/, 'missing config: Vercel prefix'],
  [/^\[prefix-store\] gcsPrefix is required/, 'missing config: GCS prefix'],
  [/^\[[\w-]+\] key is required/, 'missing input: storage key'],
  [/^\[singleton-store\] descriptor key is required/, 'missing input: storage descriptor key'],
  [/^\[[\w-]+\] resolveStoragePolicy is required/, 'missing config: storage policy'],
  [/^\[[\w-]+\] envPrefix is required/, 'missing config: storage environment prefix'],
  [/^\[[\w-]+\] localPath is required/, 'missing config: local storage path'],
  [/^\[[\w-]+\] vercelKey is required/, 'missing config: Vercel key'],
  [/^\[[\w-]+\] gcsKey is required/, 'missing config: GCS key'],
  [/\[close-price-store\] prices\.\S+\.ts is required/, 'missing input: close price timestamp'],
  [
    /\[close-price-store\] prices\.\S+\.exchange is required/,
    'missing input: close price exchange',
  ],
  [/\[close-price-store\] payload\.asOf is required/, 'missing input: close price asOf'],
  [/\[close-price-store\] \S+ is missing '/, 'missing input: close price field'],
  [
    /\[close-price-store\] meta\.universeCoverage .*missing portfolio/,
    'invalid input: close price coverage',
  ],
]

export function safeDiagnostic(error, context = '') {
  const name =
    typeof error?.name === 'string' && /^[A-Za-z]{0,40}Error$/.test(error.name)
      ? error.name
      : 'Error'
  const code =
    typeof error?.code === 'string' && /^[A-Z][A-Z_]{1,47}$/.test(error.code)
      ? error.code
      : 'UNKNOWN'
  const message = typeof error?.message === 'string' ? error.message : ''
  const snapshotDescription = context.startsWith('daily-snapshot ')
    ? (snapshotInputs.get(code) ??
      snapshotDescriptions.find(([pattern]) => pattern.test(message))?.[1])
    : undefined
  const description =
    snapshotDescription ??
    descriptions.find(([pattern]) => pattern.test(code + ' ' + message))?.[1] ??
    '[redacted]'
  return 'name=' + name + ' code=' + code + ' message=' + description
}

export function reportError(context, error) {
  process.stderr.write(context + ' ' + safeDiagnostic(error, context) + '\n')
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
