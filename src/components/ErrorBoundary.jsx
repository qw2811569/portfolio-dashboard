// @ts-check

import { createElement as h, Component } from 'react'
import { captureClientDiagnostic, uploadCachedClientDiagnostics } from '../lib/runtimeLogger.js'
import { C } from '../theme.js'

/**
 * @typedef {{
 *   children?: any,
 *   scope?: string | null,
 *   title?: string,
 *   description?: string,
 *   actionLabel?: string,
 *   onReset?: () => void,
 *   style?: Record<string, any>,
 * }} ErrorBoundaryProps
 *
 * @typedef {{
 *   hasError: boolean,
 *   error: any,
 *   errorInfo: any,
 *   diagnosticId: string | null,
 *   diagnosticDelivery: 'pending' | 'sent' | 'local-only' | null,
 *   uploadStatus: string | null,
 *   uploadPending: boolean,
 * }} ErrorBoundaryState
 *
 * @typedef {{
 *   props: ErrorBoundaryProps,
 *   state: ErrorBoundaryState,
 *   setState: (
 *     state:
 *       | Partial<ErrorBoundaryState>
 *       | ((prev: ErrorBoundaryState, props: ErrorBoundaryProps) => Partial<ErrorBoundaryState> | null)
 *       | null,
 *     callback?: () => void
 *   ) => void,
 * }} TypedBoundary
 */

/**
 * @extends {Component<ErrorBoundaryProps, ErrorBoundaryState>}
 */
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      diagnosticId: null,
      diagnosticDelivery: null,
      uploadStatus: null,
      uploadPending: false,
    }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, errorInfo) {
    const boundaryThis = /** @type {TypedBoundary} */ (/** @type {unknown} */ (this))
    const diagnostic = captureClientDiagnostic('error-boundary', error, {
      scope: boundaryThis.props.scope || null,
      title: boundaryThis.props.title || null,
      componentStack: errorInfo?.componentStack || null,
    })
    boundaryThis.setState({
      error,
      errorInfo,
      diagnosticId: diagnostic.id,
      diagnosticDelivery: 'pending',
      uploadStatus: null,
    })
    const delivery =
      diagnostic.delivery && typeof diagnostic.delivery.then === 'function'
        ? diagnostic.delivery
        : Promise.resolve('local-only')
    void delivery.then(
      (delivery) => {
        if (boundaryThis.state.diagnosticId !== diagnostic.id) return
        boundaryThis.setState({
          diagnosticDelivery: delivery === 'sent' ? 'sent' : 'local-only',
        })
      },
      () => {
        if (boundaryThis.state.diagnosticId !== diagnostic.id) return
        boundaryThis.setState({ diagnosticDelivery: 'local-only' })
      }
    )
  }

  handleReset = () => {
    const boundaryThis = /** @type {TypedBoundary} */ (/** @type {unknown} */ (this))
    boundaryThis.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      diagnosticId: null,
      diagnosticDelivery: null,
      uploadStatus: null,
      uploadPending: false,
    })
    if (boundaryThis.props.onReset) {
      boundaryThis.props.onReset()
    }
  }

  handleUploadCachedDiagnostics = async () => {
    const boundaryThis = /** @type {TypedBoundary} */ (/** @type {unknown} */ (this))
    boundaryThis.setState({ uploadPending: true, uploadStatus: null })
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- telemetry resend is a best-effort footer action, not render recovery
    try {
      const result = await uploadCachedClientDiagnostics()
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const accepted = Number(result?.accepted || 0)
      boundaryThis.setState({
        uploadPending: false,
        uploadStatus: accepted > 0 ? `已上傳 ${accepted} 筆` : '沒有本機歷史紀錄',
      })
    } catch {
      boundaryThis.setState({ uploadPending: false, uploadStatus: '上傳失敗' })
    }
  }

  render() {
    const boundaryThis = /** @type {TypedBoundary} */ (/** @type {unknown} */ (this))
    if (!boundaryThis.state.hasError) {
      return boundaryThis.props.children
    }

    const title = boundaryThis.props.title || '這個區塊'
    const description =
      boundaryThis.props.description || '這個區塊暫時發生錯誤，其他功能仍可繼續使用。'
    const actionLabel = boundaryThis.props.actionLabel || '重試區塊'
    const deliveryText =
      boundaryThis.state.diagnosticDelivery === 'sent'
        ? '✅ 已送後台'
        : boundaryThis.state.diagnosticDelivery === 'local-only'
          ? '⚠️ 僅本機保存'
          : '傳送中...'
    const detailText = boundaryThis.state.diagnosticId
      ? `診斷編號：${boundaryThis.state.diagnosticId} · ${deliveryText}`
      : '錯誤內容僅本機保存，請稍後再試。'
    const containerStyle = {
      padding: '16px',
      background: C.card,
      border: `2px solid ${C.down}`,
      borderRadius: 12,
      margin: 0,
      ...boundaryThis.props.style,
    }

    return h(
      'div',
      { style: containerStyle },
      h(
        'h2',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { color: C.down, marginBottom: 8, fontSize: 18, lineHeight: 1.3 } },
        `${title} 發生錯誤`
      ),
      h(
        'p',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { color: C.text, marginBottom: 8, fontSize: 14, lineHeight: 1.7 } },
        description
      ),
      h(
        'details',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { color: C.textMute, fontSize: 12, whiteSpace: 'pre-wrap' } },
        h('summary', { style: { cursor: 'pointer', marginBottom: 4 } }, '查看錯誤詳情'),
        h('div', null, detailText)
      ),
      h(
        'div',
        {
          style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 },
        },
        h(
          'button',
          {
            onClick: this.handleReset,
            style: {
              padding: '8px 16px',
              background: C.cta,
              color: C.onFill,
              border: 'none',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              cursor: 'pointer',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              minHeight: 44,
            },
          },
          actionLabel
        ),
        h(
          'button',
          {
            onClick: this.handleUploadCachedDiagnostics,
            disabled: boundaryThis.state.uploadPending,
            style: {
              padding: '8px 12px',
              background: 'transparent',
              color: C.text,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              cursor: boundaryThis.state.uploadPending ? 'wait' : 'pointer',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              minHeight: 44,
            },
          },
          boundaryThis.state.uploadPending ? '上傳中...' : '上傳本機歷史紀錄'
        ),
        boundaryThis.state.uploadStatus
          ? h(
              'span',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { color: C.textMute, fontSize: 12 } },
              boundaryThis.state.uploadStatus
            )
          : null
      )
    )
  }
}
