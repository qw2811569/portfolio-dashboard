// @ts-check
import { createElement as h } from 'react'
import Md from '../Md.jsx'

/**
 * @param {{ text?: any, color?: any, style?: any, variant?: any, [key: string]: any }} props
 */
export function MarkdownText({ text = '', color, style = null, variant = 'compact', ...rest }) {
  const value = String(text || '').trim()
  if (!value) return null

  return h(
    'div',
    {
      ...rest,
      style: {
        maxWidth: '100%',
        overflowWrap: 'anywhere',
        wordBreak: 'break-word',
        ...style,
      },
    },
    h(Md, { text: value, color, variant })
  )
}

export default MarkdownText
