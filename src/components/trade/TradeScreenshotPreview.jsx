// @ts-check
import { createElement as h } from 'react'

/**
 * The uploaded picture, kept beside the inputs so the owner can copy the figures from it. It scrolls
 * inside its own box: a phone screenshot at full width stays readable without pushing the inputs away.
 *
 * @param {{ url?: string, name?: string, onRemove?: () => void }} props
 */
export default function TradeScreenshotPreview({ url = '', name = '', onRemove }) {
  if (!url) return null
  return h(
    'div',
    { className: 'trade-screenshot-preview', 'data-testid': 'trade-screenshot-preview' },
    h(
      'div',
      { className: 'trade-screenshot-frame' },
      h('img', { src: url, alt: `上傳的截圖 ${name}`.trim() })
    ),
    onRemove
      ? h(
          'button',
          {
            type: 'button',
            className: 'btn ghost',
            'data-testid': 'trade-screenshot-remove',
            onClick: onRemove,
          },
          '移除圖片'
        )
      : null
  )
}
