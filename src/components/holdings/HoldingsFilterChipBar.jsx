// @ts-check
import { createElement as h, useState } from 'react'
import { A, C, alpha } from '../../theme.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { readCanonicalCaptureModeFromWindow } from '../../hooks/useAppShellUiState.js'
import { Card, TextFieldDialog } from '../common'

function toFilterTestIdSegment(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function renderChipButton({
  testId,
  label,
  count,
  active = false,
  tone = 'default',
  canonical = false,
  compact = false,
  compactCapture = false,
  onClick = () => {},
}) {
  const isPillTone = tone === 'intent' || tone === 'industry' || tone === 'secondary'
  // v2 HOLDINGS-PAGE-SPEC §7.99 Animation 5 + ref impl
  // docs/design-handoff/2026-06-09設計交接檔/project/v2/styles.css:166-176 define
  // the canonical filter pill: idle = iron text on transparent / hairline,
  // active = ink fill + bone-soft text, transition 200ms ease.
  // (§3.2 spec text claims active = cta orange — verified drift vs ref impl;
  // ref impl + §7.99 win as ground truth; documented in audit doc.)
  const toneMeta = isPillTone
    ? {
        activeBorder: C.ink,
        activeBackground: C.ink,
        activeColor: 'var(--bone-soft, #fafaf7)',
        idleBorder: 'var(--bone-deep, #e5e2dd)',
        idleBackground: 'transparent',
        idleColor: C.iron,
      }
    : {
        activeBorder: alpha(C.cta, A.strongLine),
        activeBackground: alpha(C.cta, '16'),
        activeColor: C.ink,
        idleBorder: alpha(C.charcoal, '26'),
        idleBackground: C.bone,
        idleColor: C.textSec,
      }
  const isIndustryTone = tone === 'industry'

  return h(
    'button',
    {
      key: testId,
      type: 'button',
      'data-testid': testId,
      'data-canonical-filter-pill': canonical ? 'true' : undefined,
      'data-canonical-filter-key': canonical
        ? String(testId).replace(/^holdings-filter-primary-/, '')
        : undefined,
      'aria-pressed': active,
      className: isPillTone
        ? `holdings-canonical-filter-pill${active ? ' is-active' : ''}`
        : `holdings-canonical-filter-pill-secondary${active ? ' is-active' : ''}`,
      onClick,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: isPillTone ? 5 : 8,
        minHeight: compactCapture ? 34 : isIndustryTone ? 34 : isPillTone ? 32 : 44,
        padding: compactCapture
          ? '6px 14px'
          : compact && isPillTone
            ? '5px 14px'
            : isPillTone
              ? '6px 16px'
              : '10px 14px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: isPillTone ? 999 : 8,
        border: `1px solid ${active ? toneMeta.activeBorder : toneMeta.idleBorder}`,
        background: active ? toneMeta.activeBackground : toneMeta.idleBackground,
        color: active ? toneMeta.activeColor : toneMeta.idleColor,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: compact && isPillTone ? 12 : isPillTone ? 13 : 12,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: active ? 800 : 700,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        // v2 HOLDINGS-PAGE-SPEC §7.99 Animation 5 + ref styles.css:171 —
        // `transition: all 200ms ease`. This is the only place in the codebase
        // where `transition: all` is intentional; the spec marks it as one of
        // the few legitimate use cases ("少數可以用 transition: all 的場景").
        transition: 'all 200ms ease',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        boxShadow: 'none',
        flexShrink: 0,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        letterSpacing: 0,
      },
    },
    h('span', null, label),
    typeof count === 'number' &&
      h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: compactCapture ? 18 : 22,
            height: compactCapture ? 18 : isPillTone ? 18 : 22,
            padding: isPillTone ? 0 : '0 6px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            background: active ? 'transparent' : 'transparent',
            color: active ? 'var(--bone-soft, #fafafa)' : C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: compact && isPillTone ? 12 : isPillTone ? 13 : compactCapture ? 13 : 15,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
          },
        },
        count
      )
  )
}

function renderFilterGroupRow(group) {
  if (!group || !Array.isArray(group.chips) || group.chips.length === 0) return null

  return h(
    'div',
    {
      key: group.key,
      'data-testid': `holdings-filter-group-${group.key}`,
      style: {
        display: 'grid',
        gap: 6,
      },
    },
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          color: C.textMute,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          letterSpacing: '0.18em',
        },
      },
      group.label
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          gap: 8,
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          paddingBottom: 4,
          scrollbarWidth: 'none',
        },
      },
      group.chips.map((chip) =>
        renderChipButton({
          testId: `holdings-filter-${group.key}-${toFilterTestIdSegment(chip.key)}`,
          label: chip.label,
          count: chip.count,
          active: chip.active,
          tone: 'secondary',
          onClick: chip.onClick,
        })
      )
    )
  )
}

export function HoldingsFilterChipBar({ filterBar }) {
  const isMobile = useIsMobile()
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const isMobileCanonicalCapture = isMobile && isCanonicalCaptureMode
  const [mobileAdvancedOpen, setMobileAdvancedOpen] = useState(false)
  const [desktopExpanded, setDesktopExpanded] = useState(false)
  const [saveDialogOpen, setSaveDialogOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveError, setSaveError] = useState('')
  const safeFilterBar = filterBar && typeof filterBar === 'object' ? filterBar : null
  if (!safeFilterBar || safeFilterBar.totalCount === 0) return null

  const primaryChips = Array.isArray(safeFilterBar.primaryChips) ? safeFilterBar.primaryChips : []
  const filterGroups = Array.isArray(safeFilterBar.filterGroups) ? safeFilterBar.filterGroups : []
  const savedFilters = Array.isArray(safeFilterBar.savedFilters) ? safeFilterBar.savedFilters : []
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const activeFilterCount = Number(safeFilterBar.activeFilterCount) || 0
  const showAdvancedBody = (!isMobile && desktopExpanded) || (isMobile && mobileAdvancedOpen)
  const industryChips = Array.isArray(safeFilterBar.industryChips)
    ? safeFilterBar.industryChips
    : []
  const v3QuickChips = Array.isArray(safeFilterBar.v3QuickChips)
    ? safeFilterBar.v3QuickChips
    : primaryChips
  const concentrationCoverageNote = String(safeFilterBar.concentrationCoverageNote || '').trim()

  if (!showAdvancedBody) {
    return h(
      'div',
      {
        'data-testid': 'holdings-filter-collapsed-summary',
        className: 'holdings-canonical-filter-bar',
        style: {
          margin: isMobileCanonicalCapture
            ? '26px 0 18px'
            : isMobile
              ? '28px 0 22px'
              : '44px 0 34px',
          display: 'grid',
          gap: isMobile ? 12 : 14,
          padding: isMobile ? '14px 14px 12px' : '16px 18px',
          border: '1px solid var(--bone-deep, #e5e2dd)',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-20
          borderRadius: 8,
          background: 'rgba(250, 250, 247, 0.72)',
        },
      },
      // 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.1 alignment: the design
      // canvas allows only the six canonical quick chips + sort control.
      // When the caller passes an empty `industryChips` list (as the
      // production wiring now does after PR #404) the industry layer
      // and its divider drop out entirely so the rail collapses to the
      // single canonical row.
      industryChips.length > 0
        ? h(
            'div',
            {
              'data-testid': 'holdings-filter-industry-layer',
              style: {
                display: 'grid',
                gap: 8,
              },
            },
            h(
              'div',
              {
                className: 'caps',
                style: {
                  color: C.textMute,
                },
              },
              '持倉產業族群分布'
            ),
            h(
              'div',
              {
                'data-testid': 'holdings-filter-industry-row',
                className: 'holdings-filter-industry-row',
                style: {
                  display: 'flex',
                  gap: 8,
                  flexWrap: isMobile ? 'nowrap' : 'wrap',
                  overflowX: isMobile ? 'auto' : undefined,
                  WebkitOverflowScrolling: isMobile ? 'touch' : undefined,
                  scrollbarWidth: isMobile ? 'none' : undefined,
                  paddingBottom: isMobile ? 2 : 0,
                },
              },
              industryChips.map((chip) =>
                renderChipButton({
                  testId: `holdings-filter-industry-${toFilterTestIdSegment(chip.key)}`,
                  label: chip.label,
                  count: chip.count,
                  active: chip.active,
                  tone: 'industry',
                  compact: isMobile,
                  compactCapture: isMobileCanonicalCapture,
                  onClick: chip.onClick,
                })
              )
            )
          )
        : null,
      industryChips.length > 0
        ? h('div', {
            'aria-hidden': 'true',
            style: {
              height: 1,
              background: 'var(--bone-deep, #e5e2dd)',
            },
          })
        : null,
      h(
        'div',
        {
          className: 'holdings-canonical-filter-bottom-row',
          style: {
            display: 'flex',
            alignItems: isMobile ? 'stretch' : 'center',
            justifyContent: 'space-between',
            gap: isMobile ? 12 : 16,
            flexDirection: isMobile ? 'column' : 'row',
          },
        },
        h(
          'div',
          {
            className: 'holdings-canonical-filter-pills',
            'data-testid': 'holdings-filter-secondary-row',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: isMobile ? 8 : 10,
              flexWrap: 'wrap',
              flex: '1 1 auto',
              minWidth: 0,
            },
          },
          v3QuickChips.map((chip) =>
            renderChipButton({
              testId: `holdings-filter-primary-${chip.key}`,
              label: chip.label,
              count: chip.count,
              active: chip.active,
              tone: 'intent',
              canonical: true,
              compact: isMobile,
              compactCapture: isMobileCanonicalCapture,
              onClick: chip.onClick,
            })
          )
        ),
        h(
          'div',
          {
            className: 'holdings-canonical-sort-control',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: isMobile ? 10 : 14,
              marginLeft: isMobile ? 0 : 'auto',
              width: isMobile ? '100%' : 'auto',
              justifyContent: isMobile ? 'space-between' : 'flex-end',
              flexWrap: isMobileCanonicalCapture ? 'nowrap' : undefined,
            },
          },
          h(
            'span',
            {
              style: {
                color: C.textMute,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: isMobile ? 12 : 13,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: '0.18em',
              },
            },
            '排序'
          ),
          h(
            'select',
            {
              'data-testid': 'holdings-v2-sort-select',
              'aria-label': '排序',
              className: 'holdings-canonical-sort-select',
              value: `${safeFilterBar.sortBy || 'pnlAbs'}:${safeFilterBar.sortDir || 'desc'}`,
              onChange: (event) => {
                const [nextSortBy, nextSortDir] = String(event.target.value).split(':')
                safeFilterBar.onSortChange?.(nextSortBy, nextSortDir)
              },
              style: {
                minHeight: isMobileCanonicalCapture ? 36 : isMobile ? 38 : 34,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 999,
                border: `1px solid ${alpha(C.ink, '18')}`,
                background: 'transparent',
                color: C.text,
                padding: isMobileCanonicalCapture
                  ? '0 28px 0 12px'
                  : isMobile
                    ? '0 34px 0 14px'
                    : '0 34px 0 12px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: isMobile ? 12 : 13,
                fontFamily: 'var(--font-body)',
                cursor: 'pointer',
                flex: isMobile ? '1 1 auto' : '0 0 auto',
              },
            },
            h('option', { value: 'pnlAbs:desc' }, 'P&L 絕對值'),
            h('option', { value: 'pct:desc' }, '報酬率'),
            h('option', { value: 'value:desc' }, '市值')
          )
        ),
        null
      ),
      concentrationCoverageNote
        ? h(
            'div',
            {
              'data-testid': 'holdings-concentration-coverage-note',
              className: 'text-xs',
              style: { color: C.textMute },
            },
            concentrationCoverageNote
          )
        : null
    )
  }

  const handleSaveSubmit = () => {
    const result = safeFilterBar.onSaveCurrentFilter?.(saveName)
    if (!result?.ok) {
      setSaveError(result?.error || '暫時存不起來，先檢查條件。')
      return
    }
    setSaveDialogOpen(false)
    setSaveName('')
    setSaveError('')
  }

  const savedControls = h(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'flex-end',
        gap: 8,
        flexWrap: 'wrap',
        justifyContent: isMobile ? 'space-between' : 'flex-end',
        width: isMobile ? '100%' : 'auto',
      },
    },
    savedFilters.length > 0 &&
      h(
        'label',
        {
          style: {
            display: 'grid',
            gap: 4,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            color: C.textMute,
            minWidth: isMobile ? '100%' : 220,
            flex: isMobile ? '1 1 100%' : '0 1 220px',
          },
        },
        '已存篩選',
        h(
          'select',
          {
            'data-testid': 'holdings-filter-saved-select',
            value: safeFilterBar.activeSavedFilterId || '',
            onChange: (event) => safeFilterBar.onApplySavedFilter?.(event.target.value),
            style: {
              minHeight: 44,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: C.radii.md,
              border: `1px solid ${C.border}`,
              background: C.raised,
              color: C.text,
              padding: '0 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              width: '100%',
            },
          },
          h('option', { value: '' }, '套用已存篩選'),
          savedFilters.map((item) => h('option', { key: item.id, value: item.id }, item.name))
        )
      ),
    h(
      'button',
      {
        type: 'button',
        'data-testid': 'holdings-filter-save',
        disabled: !safeFilterBar.canSaveCurrentFilter,
        onClick: () => {
          setSaveDialogOpen(true)
          setSaveName('')
          setSaveError('')
        },
        style: {
          minHeight: 44,
          padding: '10px 14px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 8,
          border: `1px solid ${alpha(C.cta, '32')}`,
          background: safeFilterBar.canSaveCurrentFilter ? alpha(C.cta, '14') : alpha(C.iron, '10'),
          color: safeFilterBar.canSaveCurrentFilter ? C.text : C.textMute,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
          cursor: safeFilterBar.canSaveCurrentFilter ? 'pointer' : 'not-allowed',
          whiteSpace: 'nowrap',
        },
      },
      '存為篩選'
    )
  )

  const searchField = h(
    'label',
    {
      style: {
        display: 'grid',
        gap: 4,
        minWidth: 0,
        flex: '1 1 280px',
      },
    },
    h(
      'span',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          color: C.textMute,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          letterSpacing: '0.18em',
        },
      },
      '搜尋'
    ),
    h('input', {
      'data-testid': 'holdings-filter-search',
      type: 'search',
      value: safeFilterBar.searchQuery || '',
      placeholder: '輸入代碼 / 股票名 / 投資理由關鍵字，例如 2330、台積電、AI',
      onChange: (event) => safeFilterBar.onSearchChange?.(event.target.value),
      style: {
        minHeight: 44,
        width: '100%',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: C.radii.md,
        border: `1px solid ${C.border}`,
        background: C.raised,
        color: C.text,
        padding: '0 12px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 13,
        boxSizing: 'border-box',
      },
    })
  )

  return h(
    'div',
    null,
    h(
      Card,
      {
        style: {
          marginBottom: 8,
          padding: '12px 12px 10px',
        },
      },
      h(
        'div',
        {
          'data-testid': 'holdings-filter-chip-bar',
          style: {
            display: 'grid',
            gap: 12,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            },
          },
          searchField,
          savedControls
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'grid',
                gap: 4,
              },
            },
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                },
              },
              activeFilterCount > 0 || safeFilterBar.debouncedSearchQuery
                ? `可行動範圍 · ${safeFilterBar.filteredCount} / ${safeFilterBar.totalCount} 檔`
                : `全部先攤開 · ${safeFilterBar.totalCount} 檔`
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                },
              },
              activeFilterCount > 0 &&
                h(
                  'span',
                  {
                    'data-testid': 'holdings-filter-active-count',
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      borderRadius: 8,
                      minHeight: 24,
                      padding: '0 8px',
                      background: alpha(C.cta, '16'),
                      color: C.ink,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontWeight: 700,
                    },
                  },
                  `${activeFilterCount} 個條件`
                ),
              safeFilterBar.debouncedSearchQuery &&
                h(
                  'span',
                  {
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      borderRadius: 8,
                      minHeight: 24,
                      padding: '0 8px',
                      background: alpha(C.iron, '10'),
                    },
                  },
                  `搜尋：${safeFilterBar.debouncedSearchQuery}`
                )
            ),
            concentrationCoverageNote
              ? h(
                  'div',
                  {
                    'data-testid': 'holdings-concentration-coverage-note',
                    className: 'text-xs',
                    style: { color: C.textMute },
                  },
                  concentrationCoverageNote
                )
              : null
          ),
          activeFilterCount > 0 &&
            h(
              'button',
              {
                type: 'button',
                'data-testid': 'holdings-filter-clear',
                onClick: safeFilterBar.onClearAll,
                style: {
                  minHeight: 44,
                  padding: '10px 14px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  border: `1px solid ${alpha(C.cta, A.strongLine)}`,
                  background: C.surface,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                },
              },
              '清除所有篩選'
            )
        ),
        h(
          'div',
          {
            'data-testid': 'holdings-filter-primary-row',
            style: {
              display: 'flex',
              gap: 8,
              overflowX: 'auto',
              WebkitOverflowScrolling: 'touch',
              paddingBottom: 4,
              scrollbarWidth: 'none',
            },
          },
          primaryChips.map((chip) =>
            renderChipButton({
              testId: `holdings-filter-primary-${chip.key}`,
              label: chip.label,
              count: chip.count,
              active: chip.active,
              tone: 'intent',
              onClick: chip.onClick,
            })
          )
        ),
        isMobile &&
          filterGroups.some((group) => group.chips.length > 0) &&
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'holdings-filter-mobile-toggle',
              'aria-expanded': showAdvancedBody,
              'aria-controls': 'holdings-filter-advanced-body',
              onClick: () => setMobileAdvancedOpen((open) => !open),
              style: {
                minHeight: 44,
                padding: '10px 14px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                border: `1px solid ${alpha(C.amber, '32')}`,
                background: alpha(C.amber, '10'),
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                cursor: 'pointer',
                justifySelf: 'start',
              },
            },
            showAdvancedBody ? '收起進階篩選' : '展開進階篩選'
          ),
        !isMobile &&
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'holdings-filter-desktop-collapse',
              onClick: () => setDesktopExpanded(false),
              style: {
                minHeight: 40,
                padding: '8px 12px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                border: `1px solid ${C.border}`,
                background: C.surface,
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                cursor: 'pointer',
                justifySelf: 'start',
              },
            },
            '收合篩選'
          ),
        showAdvancedBody &&
          h(
            'div',
            {
              id: 'holdings-filter-advanced-body',
              'data-testid': 'holdings-filter-advanced-body',
              style: {
                display: 'grid',
                gap: 12,
              },
            },
            filterGroups.map(renderFilterGroupRow)
          )
      )
    ),
    h(TextFieldDialog, {
      open: saveDialogOpen,
      title: '儲存 holdings filter',
      subtitle: '這裡只存主 / 副 chip 組合；搜尋字會另外處理。',
      label: 'filter 名稱',
      value: saveName,
      onChange: (event) => {
        setSaveName(event.target.value)
        if (saveError) setSaveError('')
      },
      onSubmit: handleSaveSubmit,
      onCancel: () => {
        setSaveDialogOpen(false)
        setSaveError('')
        setSaveName('')
      },
      submitLabel: '儲存',
      placeholder: '例：法說前先看 / 集中度檢查',
      submitDisabled: !safeFilterBar.canSaveCurrentFilter,
      error: saveError,
    })
  )
}
