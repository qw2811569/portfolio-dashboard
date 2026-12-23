// @ts-check
import { C, alpha } from '../../theme.js'
import { Button, Card } from '../common'
import StreamingText from '../common/StreamingText.jsx'

export default function DailyHero({ hero, copyText, streaming = false, reportDay = null }) {
  const summaryLabel = reportDay ? `${reportDay} 摘要` : '今日摘要'
  const handleCopy = async () => {
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: clipboard API graceful fallback for embedded browsers (best-effort UX, no error surface needed)
    try {
      await navigator.clipboard?.writeText(copyText || hero?.text || '')
    } catch {
      // Clipboard is best-effort in embedded browsers.
    }
  }

  return (
    <Card data-testid="daily-ritual-hero" variant="hero">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div className="caps">{reportDay ? `${reportDay} 盤後` : '今日盤後'}</div>
          <div className="display-md" style={{ color: C.text, marginTop: 8 }}>
            {hero?.waiting ? '沒有可用摘要' : streaming ? '即時摘要' : summaryLabel}
          </div>
        </div>
        <Button data-testid="daily-copy-summary" onClick={handleCopy}>
          複製{reportDay ? ` ${summaryLabel}` : summaryLabel}
        </Button>
      </div>
      <div
        className="surface-card"
        style={{
          marginTop: 12,
          padding: '12px 12px',
          background: alpha(C.surface, 'f6'),
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- reason: hero body uses 14px/1.8 paragraph rhythm; intentionally not editorial-pullquote (Codex rejected `::before "` quote semantics for AI summary). Pending dedicated body-paragraph helper class.
          fontSize: 14,
          // eslint-disable-next-line codebase-rules/no-style-typography -- reason: paired with fontSize 14 above for body lead reading rhythm.
          lineHeight: 1.8,
          whiteSpace: 'pre-wrap',
        }}
      >
        <StreamingText text={hero?.text} streaming={streaming} />
      </div>
    </Card>
  )
}
