// @ts-check
import { useEffect, useMemo, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { Button, Card } from './Base.jsx'

const LIVE_REGION_STYLE = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

const EMPTY_ANNOUNCEMENT = { key: '', text: '' }

/**
 * @param {{ banner?: any, onRetryAll?: any, onLogin?: any, loginHref?: any, enableLogin?: any }} props
 */
export function UpstreamHealthBanner({
  banner = null,
  onRetryAll = null,
  onLogin = null,
  loginHref = '',
  enableLogin = false,
}) {
  const hasLoginAction = Boolean(enableLogin && (loginHref || typeof onLogin === 'function'))
  const resolvedLoginHref = useMemo(() => {
    if (loginHref) return loginHref
    return ''
  }, [loginHref])
  const isBlockingAuth = Boolean(
    banner && banner.kind === 'auth' && banner.action === 'login' && hasLoginAction
  )
  const announcementRole = isBlockingAuth ? 'alert' : 'status'
  const announcementText = banner ? [banner.headline, banner.body].filter(Boolean).join(' ') : ''
  const announcementKey = banner
    ? JSON.stringify([announcementRole, announcementText])
    : EMPTY_ANNOUNCEMENT.key
  const [publishedAnnouncement, setPublishedAnnouncement] = useState(EMPTY_ANNOUNCEMENT)

  useEffect(() => {
    if (!announcementKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reason: invalidating the last published key after a banner clears prevents null→same-banner from reusing old text at mount; the rendered region is already empty via the key mismatch.
      setPublishedAnnouncement((current) =>
        current.key || current.text ? EMPTY_ANNOUNCEMENT : current
      )
      return undefined
    }

    const publish = () => {
      setPublishedAnnouncement({ key: announcementKey, text: announcementText })
    }

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const frameId = window.requestAnimationFrame(publish)
      return () => {
        if (typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(frameId)
          return
        }
        clearTimeout(frameId)
      }
    }

    const timeoutId = setTimeout(publish, 0)
    return () => clearTimeout(timeoutId)
  }, [announcementKey, announcementText])

  const publishedText =
    publishedAnnouncement.key === announcementKey ? publishedAnnouncement.text : ''
  const liveRegions = (
    <>
      <span
        data-testid="upstream-health-polite-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        style={LIVE_REGION_STYLE}
      >
        {!isBlockingAuth ? publishedText : ''}
      </span>
      <span
        data-testid="upstream-health-assertive-announcement"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        style={LIVE_REGION_STYLE}
      >
        {isBlockingAuth ? publishedText : ''}
      </span>
    </>
  )

  if (!banner) return <>{liveRegions}</>

  const tone =
    banner.kind === 'auth'
      ? {
          border: alpha(C.amber, '38'),
          background: alpha(C.card, 'f6'),
          accent: C.amber,
        }
      : {
          border: alpha(C.down, '24'),
          background: alpha(C.card, 'f6'),
          accent: C.textSec,
        }

  return (
    <>
      {liveRegions}
      <Card
        data-testid="upstream-health-banner"
        data-upstream-kind={banner.kind}
        style={{
          marginBottom: 8,
          borderLeft: `3px solid ${tone.accent}`,
          borderColor: tone.border,
          background: tone.background,
        }}
      >
        <div style={{ display: 'grid', gap: 10 }}>
          {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
          <div style={{ fontSize: 14, fontWeight: 700, color: C.text, lineHeight: 1.55 }}>
            {banner.headline}
          </div>
          {banner.body ? (
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            <div style={{ fontSize: 12, color: C.textSec, lineHeight: 1.75 }}>{banner.body}</div>
          ) : null}
          {banner.action === 'login' && hasLoginAction ? (
            resolvedLoginHref ? (
              <a
                href={resolvedLoginHref}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: 44,
                  minHeight: 44,
                  width: 'fit-content',
                  padding: '10px 14px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  border: `1px solid ${alpha(C.amber, '2a')}`,
                  background: alpha(C.amber, '12'),
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '0.18em',
                  textDecoration: 'none',
                }}
              >
                {banner.actionLabel}
              </a>
            ) : (
              <Button
                data-testid="upstream-health-login"
                color="amber"
                size="sm"
                style={{ width: 'fit-content', textTransform: 'none' }}
                onClick={() => onLogin?.()}
              >
                {banner.actionLabel}
              </Button>
            )
          ) : (
            <Button
              data-testid="upstream-health-retry"
              color="amber"
              size="sm"
              style={{ width: 'fit-content', textTransform: 'none' }}
              onClick={() => onRetryAll?.()}
            >
              {banner.actionLabel}
            </Button>
          )}
        </div>
      </Card>
    </>
  )
}
