// @ts-check
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { OverlayPortal, useOverlayBlockingStyle } from './AppOverlay.jsx'
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'

function getResultOptionId(idPrefix, index) {
  return `${idPrefix}-option-${index}`
}

function groupResults(results) {
  return results.reduce((accumulator, item, index) => {
    const group = accumulator.get(item.source) || []
    group.push({ ...item, _index: index })
    accumulator.set(item.source, group)
    return accumulator
  }, new Map())
}

/**
 * @param {{
 *   mobileRestoreFocusRef?: { current: HTMLElement | null } | null,
 *   aggregateOnly?: boolean,
 *   open?: any,
 *   query?: any,
 *   results?: any,
 *   activeIndex?: any,
 *   onQueryChange?: any,
 *   onKeyDown?: any,
 *   onHoverItem?: any,
 *   onSelectItem?: any,
 *   onClose?: any,
 * }} props
 */
export default function CmdKPalette({
  mobileRestoreFocusRef = null,
  aggregateOnly = false,
  open = false,
  query = '',
  results = [],
  activeIndex = 0,
  onQueryChange = () => {},
  onKeyDown = () => {},
  onHoverItem = () => {},
  onSelectItem = () => {},
  onClose = () => {},
}) {
  const inputRef = useRef(null)
  const panelRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const fabRef = useRef(/** @type {HTMLButtonElement | null} */ (null))
  const reactId = useId()
  const idPrefix = `cmd-k-${reactId.replace(/[^a-zA-Z0-9_-]/gu, '')}`
  const paletteId = `${idPrefix}-palette`
  const resultListboxId = `${idPrefix}-results`
  const emptyResultsId = `${idPrefix}-empty-results`
  const isMobile = useIsMobile()
  const [viewportHeight, setViewportHeight] = useState(null)
  const overlayBlockingStyle = useOverlayBlockingStyle()

  useOverlayIsolation({
    active: open,
    container: () => panelRef.current,
    initialFocus: () => inputRef.current,
    restoreFocus: () => (isMobile ? mobileRestoreFocusRef?.current : fabRef.current),
    strictRestore: true,
    onEscape: onClose,
  })

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined

    const updateViewportHeight = () => {
      const height = window.visualViewport?.height
      const overlay = panelRef.current?.parentElement
      const style = overlay ? window.getComputedStyle(overlay) : null
      const padding =
        isMobile && style ? parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) : 0
      // Unresolved computed padding has no reliable cap; never treat missing layout data as zero.
      setViewportHeight(
        Number.isFinite(height) && Number.isFinite(padding) ? Math.max(0, height - padding) : null
      )
    }

    updateViewportHeight()

    if (!window.visualViewport) return undefined

    window.visualViewport.addEventListener('resize', updateViewportHeight)
    return () => window.visualViewport.removeEventListener('resize', updateViewportHeight)
  }, [open, isMobile])

  const groupedResults = useMemo(() => groupResults(results), [results])
  const safeActiveIndex =
    results.length > 0
      ? Math.min(Math.max(Number.isInteger(activeIndex) ? activeIndex : 0, 0), results.length - 1)
      : -1

  const openFromFab = () => {
    window.dispatchEvent(new CustomEvent('cmdk:open'))
  }

  return (
    <>
      <style>{`
        .cmd-k-modal {
          max-height: 100dvh;
        }

        @supports not (height: 100dvh) {
          .cmd-k-modal {
            max-height: 100vh;
          }
        }
      `}</style>

      {!isMobile && !open ? (
        <button
          ref={fabRef}
          type="button"
          aria-label="開啟全局搜尋"
          className="cmd-k-fab"
          onClick={openFromFab}
          style={{
            position: 'fixed',
            right: 'max(16px, env(safe-area-inset-right))',
            bottom: 'max(16px, env(safe-area-inset-bottom))',
            zIndex: 1190,
            width: 56,
            height: 56,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: '50%',
            border: `1px solid ${alpha(C.positive, '40')}`,
            background: alpha(C.raised, 'f8'),
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            boxShadow: `0 18px 40px ${alpha(C.ink, '18')}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 24,
            cursor: 'pointer',
            ...overlayBlockingStyle,
          }}
        >
          {/* Phase 6.5 R3 fix #5 (Charter P2 triangulated P2): replaced
           * 🔍 emoji with SVG icon. Spec §5.2 + §8 prohibits emoji /
           * 表情符號 in product UI. */}
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16" y1="16" x2="21" y2="21" />
          </svg>
        </button>
      ) : null}

      {open ? (
        <OverlayPortal
          id={paletteId}
          kind="blocking"
          aria-hidden="false"
          style={{
            zIndex: 1200,
            background: alpha(C.appBg, 'ee'),
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            padding: isMobile
              ? 'max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left))'
              : '9vh 16px 24px',
          }}
          onClick={onClose}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="全局搜尋"
            className="cmd-k-modal"
            style={{
              width: isMobile ? '100%' : 'min(760px, 100%)',
              height: isMobile ? '100%' : 'auto',
              maxHeight: viewportHeight ? `${viewportHeight}px` : undefined,
              display: 'flex',
              flexDirection: 'column',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: isMobile ? 0 : 16,
              background: alpha(C.raised, 'fb'),
              border: isMobile ? 'none' : `1px solid ${C.borderStrong}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              boxShadow: isMobile ? 'none' : `0 36px 90px ${alpha(C.ink, '18')}, ${C.shellShadow}`,
              overflow: 'hidden',
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                padding: '16px 16px 12px',
                flexShrink: 0,
                borderBottom: `1px solid ${C.borderSub}`,
                background: alpha(C.surface, '70'),
              }}
            >
              {isMobile ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                  <button
                    data-testid="cmd-k-close"
                    type="button"
                    aria-label="關閉全局搜尋"
                    onClick={onClose}
                    style={{
                      minWidth: 44,
                      minHeight: 44,
                      color: C.text,
                      background: C.subtle,
                      border: `1px solid ${C.border}`,
                      cursor: 'pointer',
                    }}
                  >
                    ×
                  </button>
                </div>
              ) : null}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 12,
                  border: `1px solid ${C.borderStrong}`,
                  background: alpha(C.raised, 'f0'),
                  padding: '12px 16px',
                }}
              >
                {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
                <span style={{ color: C.textMute, fontSize: 14 }}>{isMobile ? '搜尋' : '⌘K'}</span>
                <input
                  ref={inputRef}
                  role="combobox"
                  value={query}
                  onChange={(event) => onQueryChange(event.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder={
                    aggregateOnly ? '搜尋事件、頁面或指令' : '搜尋持股代碼、事件、報告或指令'
                  }
                  aria-label="搜尋內容"
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls={resultListboxId}
                  aria-describedby={results.length === 0 ? emptyResultsId : undefined}
                  aria-activedescendant={
                    results.length > 0 ? getResultOptionId(idPrefix, safeActiveIndex) : undefined
                  }
                  style={{
                    flex: 1,
                    background: 'transparent',
                    border: 'none',
                    color: C.text,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 16,
                    fontFamily: 'var(--font-body)',
                  }}
                />
              </div>
              {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
              <div style={{ marginTop: 8, fontSize: 11, color: C.textMute }}>
                {isMobile ? '點一下結果即可跳轉' : '`Enter` 跳轉 · `↑↓` 選擇 · `Esc` 關閉'}
              </div>
            </div>

            <div
              id={resultListboxId}
              role="listbox"
              aria-label="搜尋結果"
              style={{
                flex: results.length > 0 ? 1 : '0 0 auto',
                minHeight: 0,
                overflowY: results.length > 0 ? 'auto' : 'visible',
                padding:
                  results.length > 0
                    ? isMobile
                      ? '12px 16px max(24px, env(safe-area-inset-bottom))'
                      : '12px 12px 16px'
                    : 0,
              }}
            >
              {results.length > 0 &&
                Array.from(groupedResults.entries()).map(([groupName, items]) => (
                  <section
                    key={groupName}
                    role="group"
                    aria-label={`${groupName}結果`}
                    style={{ marginBottom: 8 }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        padding: isMobile ? '8px 12px 8px' : '8px 12px 4px',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 12,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontWeight: 700,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        letterSpacing: '0.12em',
                        color: C.textMute,
                        textTransform: 'uppercase',
                      }}
                    >
                      {groupName}
                    </div>
                    {items.map((item) => {
                      const selected = item._index === safeActiveIndex
                      return (
                        <div
                          key={item.id}
                          id={getResultOptionId(idPrefix, item._index)}
                          role="option"
                          aria-selected={selected ? 'true' : 'false'}
                          onMouseEnter={() => onHoverItem(item._index)}
                          onClick={() => onSelectItem(item)}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            border: `1px solid ${selected ? alpha(C.positive, '44') : 'transparent'}`,
                            background: selected ? alpha(C.positive, '12') : 'transparent',
                            color: C.text,
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            borderRadius: 12,
                            padding: isMobile ? '16px 16px' : '12px 12px',
                            cursor: 'pointer',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                                fontSize: isMobile ? 15 : 14,
                                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                                fontWeight: 600,
                                color: selected ? C.positive : C.text,
                              }}
                            >
                              {item.title}
                            </div>
                            <div
                              style={{
                                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                                fontSize: isMobile ? 12 : 11,
                                color: C.textMute,
                                marginTop: 4,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {item.subtitle}
                            </div>
                          </div>
                          <span
                            style={{
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 12,
                              color: selected ? C.text : C.textMute,
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 8,
                              border: `1px solid ${selected ? alpha(C.positive, '30') : C.borderSub}`,
                              padding: isMobile ? '4px 8px' : '4px 8px',
                              flexShrink: 0,
                            }}
                          >
                            {item.source}
                          </span>
                        </div>
                      )
                    })}
                  </section>
                ))}
            </div>
            {results.length === 0 ? (
              <div
                id={emptyResultsId}
                style={{
                  flex: 1,
                  padding: isMobile ? '48px 24px' : '32px 16px',
                  textAlign: 'center',
                  color: C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 14,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                }}
              >
                {aggregateOnly
                  ? '找不到符合結果，試試事件名稱或頁面名稱。'
                  : '找不到符合結果，試試股票代碼、事件名稱或頁面名稱。'}
              </div>
            ) : null}
          </div>
        </OverlayPortal>
      ) : null}
    </>
  )
}
