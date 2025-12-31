export function BadComponent({ err }) {
  const error = err || new Error('hidden')
  const resolvedAuditError = error
  const apiError = error
  const service = { error }
  const e = error
  const { message } = error
  const { message: errMsg } = error
  setError(error.message)
  emitSaved(`Bad ${error?.message}`)
  emitSaved(`Bare ${e?.message}`)
  emitSaved(`Audit ${resolvedAuditError.message}`)
  emitSaved(`API ${apiError?.message}`)
  showFailure(error?.message)
  const content = { error: error?.message }
  const model = { message: service.error.message }
  return (
    <div>
      <span>{apiError?.message}</span>
      <p>Detail: {apiError?.message}</p>
      <p>Event detail: {e?.message}</p>
      {resolvedAuditError.message}
      <p>Raw: {error}</p>
      {error}
    </div>
  )
}
