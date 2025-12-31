import { publicErrorMessage } from '../../../src/lib/safeErrorMessage.js'

export function SafeComponent({ err }) {
  const message = publicErrorMessage(err, '安全錯誤訊息')
  return <div onError={(e) => console.warn(e.type)}>{message}</div>
}
