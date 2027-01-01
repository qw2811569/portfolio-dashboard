import {
  buildOwnerTargetReport,
  manualTargetTransactionMessage,
} from '../../lib/ownerTargetReport.js'
import { formatTaipeiDate } from '../../lib/datetime.js'
import { createTargetFormEditSession } from '../../lib/targetReportMerge.js'
import { createElement as h, useState, useLayoutEffect } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Button, TextFieldDialog } from '../common'
import { parseFormattedNumber } from '../../lib/numericUtils.js'
import {
  assessTradeParseQuality,
  parseManualTradeNumericInputs,
  resolveTradeSourceRowId,
  summarizeTradeBatch,
} from '../../lib/tradeParseUtils.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { TradeDisclaimerModal } from './TradeDisclaimerModal.jsx'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import TradeWizard from './TradeWizard.jsx'
import TradeLastUploadCard from './TradeLastUploadCard.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

function TradeHoldingScope({ holdings = [], aggregateOnly = false }) {
  const rows = Array.isArray(holdings) ? holdings.filter((holding) => holding?.code) : []
  // B-030 (Wave 5, full-sweep 2026-05-25): mobile renders holdings
  // as a vertical list instead of flex-wrap chips. Pre-fix the
  // 28px-high chips on mobile kept the same horizontal density as
  // desktop, producing 3-4 line wraps that masked the real
  // headcount and made it hard to scan which codes are in scope
  // for the trade entry. Desktop layout unchanged.
  const isMobile = useIsMobile()
  if (rows.length === 0) return null

  return h(
    Card,
    {
      'data-testid': 'trade-holding-scope',
      'data-trade-holding-layout': aggregateOnly ? 'aggregate-only' : isMobile ? 'list' : 'chips',
      style: {
        marginBottom: 12,
        padding: '12px 14px',
        border: `1px solid ${C.borderSub}`,
        background: alpha(C.card, 'f4'),
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          marginBottom: aggregateOnly ? 6 : 10,
        },
      },
      h('div', { style: { ...lbl, marginBottom: 0, color: C.textSec } }, '目前持倉'),
      h(
        'div',
        {
          className: 'num',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-10
            fontSize: 12,
            color: C.textMute,
          },
        },
        `${rows.length} 檔`
      )
    ),
    aggregateOnly
      ? h(
          'div',
          {
            'data-testid': 'trade-holding-scope-aggregate-only',
            role: 'status',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-10
              fontSize: 12,
              color: C.textMute,
            },
          },
          '這個組合只看合計，不列現有持股明細。'
        )
      : h(
          'div',
          {
            style: isMobile
              ? {
                  display: 'grid',
                  gap: 6,
                  // B-030 R3 (Codex Wave 5 P2): the grid CONTAINER must
                  // be width-constrained AND its tracks must default to
                  // `minmax(0, 1fr)` so the row tracks don't size to
                  // content. Without this, a long name expanded the row
                  // past the card width (probed 470px in a 320px scope,
                  // body.scrollWidth=505 on a 360px viewport).
                  width: '100%',
                  minWidth: 0,
                  gridTemplateColumns: 'minmax(0, 1fr)',
                }
              : { display: 'flex', gap: 6, flexWrap: 'wrap' },
          },
          rows.map((holding) =>
            h(
              'span',
              {
                key: holding.code,
                'data-trade-holding-code': holding.code,
                style: {
                  display: isMobile ? 'flex' : 'inline-flex',
                  alignItems: 'center',
                  justifyContent: isMobile ? 'space-between' : 'flex-start',
                  gap: isMobile ? 8 : 5,
                  // B-030 R2 (Codex Wave 5 P2): keep mobile rows on ONE
                  // line so the dense list reads "36px tap-target list"
                  // not "freely-wrapping multi-line cards." Long zh-TW
                  // names (e.g. 元大滬深300正2 + suffix) were expanding
                  // rows to ~59px on 390/360px viewports.
                  // B-030 R3 (Codex P2 R2): add box-sizing + width: 100%
                  // + minWidth: 0 + overflow: hidden so the grid item
                  // shrinks to its track instead of growing past the
                  // card. Without these, R2's ellipsis on the name span
                  // never fired because the row itself expanded to fit
                  // the content's natural width.
                  ...(isMobile
                    ? {
                        boxSizing: 'border-box',
                        width: '100%',
                        minWidth: 0,
                        overflow: 'hidden',
                      }
                    : {}),
                  minHeight: isMobile ? 36 : 28,
                  maxHeight: isMobile ? 44 : undefined,
                  padding: isMobile ? '8px 10px' : '4px 8px',
                  border: `1px solid ${C.borderSub}`,
                  background: C.surface,
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-10
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-10
                  fontWeight: 700,
                },
              },
              h(
                'span',
                {
                  className: 'num',
                  // B-030 R2 (Codex P2): code stays full-width on the
                  // left and never shrinks under name truncation.
                  style: isMobile ? { flexShrink: 0 } : undefined,
                },
                holding.code
              ),
              String(holding.name || '').trim()
                ? h(
                    'span',
                    {
                      style: {
                        color: C.textMute,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-10
                        fontWeight: 500,
                        // B-030 R2 (Codex P2): name truncates with
                        // ellipsis on mobile so long zh-TW names don't
                        // wrap. Desktop keeps the full label (chip
                        // layout already absorbs the width via flex-wrap).
                        ...(isMobile
                          ? {
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: '1 1 auto',
                              textAlign: 'right',
                            }
                          : {}),
                      },
                    },
                    holding.name
                  )
                : null
            )
          )
        )
  )
}

/**
 * Upload Dropzone
 */
export function UploadDropzone({
  img,
  parsed: _parsed,
  dragOver,
  setDragOver,
  processFile,
  processFiles,
  parseShot,
  parsing,
  parseErr,
  uploads = [],
  activeUploadId = null,
  activeUploadIndex = -1,
  selectUpload,
  removeUpload,
  clearUploads,
}) {
  const uploadCount = Array.isArray(uploads) ? uploads.length : 0

  const handleFiles = (fileList) => {
    if (processFiles) {
      processFiles(fileList)
      return
    }
    processFile?.(fileList?.[0] || null)
  }

  return h(
    'div',
    { 'data-testid': 'upload-dropzone' },
    h(
      'div',
      {
        onDragOver: (e) => {
          e.preventDefault()
          setDragOver(true)
        },
        onDragLeave: () => setDragOver(false),
        onDrop: (e) => {
          e.preventDefault()
          setDragOver(false)
          handleFiles(e.dataTransfer.files)
        },
        onClick: () => document.getElementById('fi').click(),
        className: 'ui-card',
        style: {
          border: `1px dashed ${dragOver ? C.borderStrong : C.border}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 12,
          padding: '24px 16px',
          textAlign: 'center',
          cursor: 'pointer',
          background: dragOver ? C.subtleElev : C.card,
          marginBottom: 12,
          transition: 'all 0.2s',
        },
      },
      h('input', {
        'data-testid': 'trade-upload-input',
        id: 'fi',
        type: 'file',
        multiple: true,
        accept: 'image/*',
        onChange: (e) => handleFiles(e.target.files),
        style: { display: 'none' },
      }),
      img
        ? h(
            'div',
            null,
            h('img', {
              src: img,
              alt: '',
              style: {
                maxHeight: 200,
                maxWidth: '100%',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                objectFit: 'contain',
                marginBottom: 8,
              },
            }),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 11, color: C.textMute } },
              '點擊新增更多截圖或切換待處理圖片'
            )
          )
        : h(
            'div',
            null,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('div', { style: { fontSize: 32, marginBottom: 8, opacity: 0.5 } }, '↑'),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 13, fontWeight: 500, color: C.textSec } },
              '上傳已成交截圖'
            ),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 11, color: C.textMute, marginTop: 4 } },
              '支援一次加入多張，買進 · 賣出回報皆可'
            )
          )
    ),
    uploadCount > 0 &&
      h(
        Card,
        {
          style: {
            marginBottom: 12,
            borderLeft: `2px solid ${alpha(C.positive, '35')}`,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              marginBottom: 8,
            },
          },
          h(
            'div',
            null,
            h('div', { style: lbl }, '待處理截圖佇列'),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 11, color: C.textMute } },
              uploadCount > 1
                ? `第 ${activeUploadIndex + 1} / ${uploadCount} 張，補登完成後會自動切下一張`
                : '單張模式，解析完成後可直接寫入持倉與交易日誌'
            )
          ),
          uploadCount > 1 &&
            h(
              Button,
              {
                onClick: clearUploads,
                size: 'xs',
              },
              '清空全部'
            )
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          uploads.map((upload, index) => {
            const isActive = upload.id === activeUploadId
            const statusLabel = upload.parseErr
              ? '解析失敗'
              : upload.parsed?.trades?.length
                ? `${upload.parsed.trades.length} 筆`
                : '待解析'

            return h(
              'div',
              {
                key: upload.id,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  background: isActive ? C.subtleElev : C.subtle,
                  border: `1px solid ${isActive ? C.borderStrong : C.border}`,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  padding: '4px 8px',
                },
              },
              h(
                'button',
                {
                  className: 'ui-btn',
                  onClick: () => selectUpload?.(upload.id),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: isActive ? C.text : C.textSec,
                    cursor: 'pointer',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: isActive ? 600 : 500,
                  },
                },
                `${index + 1}. ${upload.name}`
              ),
              h(
                'span',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 11, color: upload.parseErr ? C.textSec : C.textMute } },
                statusLabel
              ),
              h(
                'button',
                {
                  className: 'ui-btn',
                  onClick: () => removeUpload?.(upload.id),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: C.textMute,
                    cursor: 'pointer',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                  },
                  'aria-label': `移除 ${upload.name}`,
                },
                '×'
              )
            )
          })
        )
      ),
    img &&
      h(
        Button,
        {
          onClick: parseShot,
          disabled: parsing,
          style: {
            width: '100%',
            padding: '12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: C.radii.md,
            background: parsing ? C.subtle : C.cardHover,
            color: parsing ? C.textMute : C.text,
            border: `1px solid ${parsing ? C.border : alpha(C.amber, '40')}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 13,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 500,
            cursor: parsing ? 'not-allowed' : 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: '0.02em',
          },
        },
        parsing
          ? '解析中...'
          : `解析目前這張${uploadCount > 1 ? `（${activeUploadIndex + 1}/${uploadCount}）` : ''}`
      ),
    parseErr &&
      h(
        'div',
        {
          style: {
            marginTop: 8,
            background: C.upBg,
            border: `1px solid ${alpha(C.up, '20')}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: C.radii.md,
            padding: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.text,
          },
        },
        parseErr
      )
  )
}

/**
 * Parse Results
 */
export function ParseResults({
  parsed,
  setParsed,
  qs,
  memoAns,
  memoIn,
  setMemoIn,
  memoStep,
  submitMemo,
  skipMemo,
  tradeDate,
  setTradeDate,
  memoBatchMode,
  uploadCount = 0,
  activeUploadIndex = -1,
  isPreviewReady = false,
  previewEntries = [],
  confirmTradePreview,
  submittingTrade = false,
  disclaimerAckedAt = '',
  openTradeDisclaimer,
}) {
  const [editingField, setEditingField] = useState(null)
  const [editingValue, setEditingValue] = useState('')
  const [editingError, setEditingError] = useState('')

  if (!parsed?.trades?.length) return null

  const openFieldEditor = (tradeIndex, field, value) => {
    setEditingField({ tradeIndex, field })
    setEditingValue(String(value ?? ''))
    setEditingError('')
  }

  const closeFieldEditor = () => {
    setEditingField(null)
    setEditingValue('')
    setEditingError('')
  }

  const submitFieldEdit = () => {
    if (!editingField) return
    const { tradeIndex, field } = editingField
    const isNumericField = field === 'qty' || field === 'price'
    const parsedNumber = isNumericField ? parseFormattedNumber(editingValue) : null

    if (
      field === 'qty' &&
      (parsedNumber == null || !Number.isInteger(parsedNumber) || parsedNumber <= 0)
    ) {
      setEditingError('請輸入有效的正整數股數')
      return
    }
    if (field === 'price' && (parsedNumber == null || parsedNumber <= 0)) {
      setEditingError('請輸入大於 0 的有效成交價')
      return
    }

    const nextValue = isNumericField ? parsedNumber : editingValue.trim()
    if (!isNumericField && !String(nextValue || '').trim()) {
      setEditingError('欄位不可留白')
      return
    }

    setParsed((prev) => {
      const trades = [...prev.trades]
      trades[tradeIndex] = { ...trades[tradeIndex], [field]: nextValue }
      return { ...prev, trades }
    })
    closeFieldEditor()
  }

  const batchSummary = summarizeTradeBatch(parsed)
  const quality = assessTradeParseQuality(parsed)

  return h(
    'div',
    { 'data-testid': 'trade-parse-results' },
    h(TextFieldDialog, {
      open: Boolean(editingField),
      title: editingField
        ? `修正${{ qty: '股數', price: '成交價', name: '名稱', code: '代碼' }[editingField.field]}`
        : '修正欄位',
      subtitle: '修正 OCR 辨識結果，避免錯誤寫回交易紀錄與持倉。',
      label: editingField
        ? `新的${{ qty: '股數', price: '成交價', name: '名稱', code: '代碼' }[editingField.field]}`
        : '欄位',
      value: editingValue,
      onChange: (event) => setEditingValue(event.target.value),
      onSubmit: submitFieldEdit,
      onCancel: closeFieldEditor,
      submitLabel: '套用修正',
      placeholder: editingField
        ? String(parsed.trades?.[editingField.tradeIndex]?.[editingField.field] ?? '')
        : '',
      inputMode:
        editingField?.field === 'qty'
          ? 'numeric'
          : editingField?.field === 'price'
            ? 'decimal'
            : undefined,
      type: 'text',
      error: editingError,
    }),
    h(
      Card,
      { style: { marginBottom: 12 } },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          null,
          h('div', { style: lbl }, '解析結果'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.textMute } },
            uploadCount > 1
              ? `目前是第 ${activeUploadIndex + 1} / ${uploadCount} 張，完成後會自動跳到下一張`
              : '點擊欄位可修正 OCR，完成後會直接寫入交易日誌與持倉'
          )
        ),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('span', { style: { fontSize: 11, color: C.textMute } }, '點擊可修正')
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'minmax(140px, 220px) auto',
            gap: 8,
            alignItems: 'end',
            marginBottom: 12,
          },
        },
        h(
          'label',
          { style: { display: 'grid', gap: 4 } },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, color: C.textMute } }, '成交日期'),
          h('input', {
            'data-testid': 'trade-date-input',
            value: tradeDate || '',
            onChange: (event) => setTradeDate?.(event.target.value),
            placeholder: '例如 2026/03/28',
            style: {
              width: '100%',
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              fontFamily: 'inherit',
            },
          })
        ),
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              color: memoBatchMode === '混合' ? C.amber : C.textMute,
              background: memoBatchMode === '混合' ? C.amberBg : C.subtle,
              border: `1px solid ${memoBatchMode === '混合' ? alpha(C.amber, '25') : C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.6,
            },
          },
          memoBatchMode === '混合'
            ? '這批截圖同時包含買進與賣出，備忘錄會用批次問題記錄這次整體調整。'
            : `這張截圖會一次寫入 ${parsed.trades.length} 筆${memoBatchMode}交易。`
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))',
            gap: 8,
            marginBottom: 12,
          },
        },
        h(
          'div',
          {
            style: {
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '批次摘要'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.text, fontWeight: 600 } },
            `${batchSummary.tradeCount} 筆成交`
          )
        ),
        h(
          'div',
          {
            style: {
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '買 / 賣分布'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.text, fontWeight: 600 } },
            `${batchSummary.buyCount} 買 / ${batchSummary.sellCount} 賣`
          )
        ),
        h(
          'div',
          {
            style: {
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '估計成交金額'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.text, fontWeight: 600 } },
            batchSummary.totalNotional == null
              ? '—'
              : `${Math.round(batchSummary.totalNotional).toLocaleString()} 元`
          ),
          batchSummary.totalNotional == null
            ? h(
                'div',
                {
                  className: 'trade-summary-sub',
                  'data-testid': 'trade-batch-notional-note',
                },
                '讀不到股數或價格'
              )
            : batchSummary.unknownNotionalCount > 0
              ? h(
                  'div',
                  {
                    className: 'trade-summary-sub',
                    'data-testid': 'trade-batch-notional-note',
                  },
                  `另有 ${batchSummary.unknownNotionalCount} 筆讀不到股數或價格，沒算進去`
                )
              : null
        ),
        h(
          'div',
          {
            style: {
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 8px',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '涉及標的'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.text, fontWeight: 600 } },
            batchSummary.codes.length ? batchSummary.codes.join(', ') : '待確認'
          )
        )
      ),
      quality.needsManualReview &&
        h(
          'div',
          {
            style: {
              marginBottom: 12,
              background: quality.confidence === 'low' ? C.upBg : C.amberBg,
              border: `1px solid ${alpha(quality.confidence === 'low' ? C.up : C.amber, '25')}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 12px',
            },
          },
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                color: quality.confidence === 'low' ? C.up : C.amber,
                marginBottom: 4,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: '0.04em',
              },
            },
            quality.confidence === 'low' ? 'OCR 低信心警示' : 'OCR 需要人工覆核'
          ),
          quality.issues.map((issue, index) =>
            h(
              'div',
              {
                key: `issue-${index}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 11, color: C.textSec, lineHeight: 1.6 },
              },
              `• ${issue}`
            )
          ),
          quality.rowWarnings.length > 0 &&
            h(
              'div',
              {
                style: {
                  marginTop: 8,
                  display: 'grid',
                  gap: 4,
                },
              },
              quality.rowWarnings.map((warning, warningIndex) =>
                h(
                  'div',
                  {
                    key: `row-warning-${warning.sourceRowId || warning.index}-${warningIndex}`,
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 12,
                      color: C.textSec,
                      background: C.card,
                      border: `1px solid ${C.border}`,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      borderRadius: 7,
                      padding: '4px 8px',
                    },
                  },
                  `第 ${warning.index + 1} 筆 ${warning.name || warning.code || '未命名交易'}：${warning.issues.join('、')}`
                )
              )
            )
        ),
      parsed.trades.map((t, i) => {
        const tradeSourceRowId = resolveTradeSourceRowId(t, i)
        const rowWarnings = quality.rowWarnings.filter(
          (warning) =>
            String(warning?.sourceRowId || '').trim() &&
            String(warning.sourceRowId).trim() === tradeSourceRowId
        )
        const toggleAction = () =>
          setParsed((prev) => {
            const trades = [...prev.trades]
            trades[i] = { ...trades[i], action: trades[i].action === '買進' ? '賣出' : '買進' }
            return { ...prev, trades }
          })

        return h(
          'div',
          {
            key: i,
            style: {
              padding: '8px 0',
              borderBottom: i < parsed.trades.length - 1 ? `1px solid ${C.borderSub}` : 'none',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
            h(
              'span',
              {
                onClick: toggleAction,
                style: {
                  background: t.action === '買進' ? C.upBg : C.downBg,
                  color: t.action === '買進' ? C.up : C.down,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                  padding: '4px 8px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 4,
                  cursor: 'pointer',
                  border: `1px dashed ${t.action === '買進' ? C.up : C.down}44`,
                },
              },
              `${t.action} ↔`
            ),
            h(
              'span',
              {
                onClick: () => openFieldEditor(i, 'name', t.name),
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 14, fontWeight: 600, color: C.text, cursor: 'pointer' },
              },
              t.name
            ),
            h(
              'span',
              {
                onClick: () => openFieldEditor(i, 'code', t.code),
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 12, color: C.textMute, cursor: 'pointer' },
              },
              t.code
            )
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 } },
            h(
              'span',
              {
                onClick: () => openFieldEditor(i, 'qty', t.qty),
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  cursor: 'pointer',
                  borderBottom: `1px dashed ${C.borderStrong}`,
                },
              },
              // 2026-06-10 thousand-separator sweep (順帶修復) — was "1000股".
              (() => {
                const parsedQty = parseFormattedNumber(t.qty)
                return `${parsedQty != null ? parsedQty.toLocaleString('zh-TW') : '—'} 股`
              })()
            ),
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('span', { style: { fontSize: 11, color: C.textMute } }, '@'),
            h(
              'span',
              {
                onClick: () => openFieldEditor(i, 'price', t.price),
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  cursor: 'pointer',
                  borderBottom: `1px dashed ${C.borderStrong}`,
                },
              },
              `${t.price != null ? `${t.price.toLocaleString()}元` : '—'}`
            )
          ),
          rowWarnings.map((rowWarning, warningIndex) =>
            h(
              'div',
              {
                key: `inline-row-warning-${tradeSourceRowId}-${warningIndex}`,
                style: {
                  marginTop: 4,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textSec,
                  background: C.amberBg,
                  border: `1px solid ${alpha(C.amber, '20')}`,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 6,
                  padding: '4px 8px',
                },
              },
              `請確認：${rowWarning.issues.join('、')}`
            )
          )
        )
      }),
      parsed.note &&
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 12, color: C.textMute, marginTop: 8 } }, parsed.note),
      parsed.targetPriceUpdates?.length > 0 &&
        h(
          'div',
          {
            style: {
              marginTop: 8,
              background: alpha(C.positive, '12'),
              border: `1px solid ${alpha(C.positive, '20')}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 7,
              padding: '8px 8px',
            },
          },
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
            '偵測到目標價更新'
          ),
          parsed.targetPriceUpdates.map((u, i) =>
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { key: i, style: { fontSize: 11, color: C.textSec } },
              `${u.code} · ${u.firm} → ${u.target != null ? `${u.target.toLocaleString()}元` : '—'}`
            )
          )
        )
    ),

    h(
      Card,
      { style: { borderLeft: `2px solid ${alpha(C.ink, '40')}` } },
      h('div', { style: lbl }, '交易備忘錄'),
      memoAns.map((a, i) =>
        String(a || '').trim()
          ? h(
              'div',
              { key: i, style: { marginBottom: 12 } },
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 12, color: C.textMute, marginBottom: 4 } },
                `Q${i + 1}. ${qs[i]}`
              ),
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    color: C.textSec,
                    background: C.subtle,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 6,
                    padding: '8px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1.6,
                  },
                },
                a
              )
            )
          : null
      ),
      isPreviewReady
        ? h(
            'div',
            {
              'data-testid': 'trade-preview-panel',
              style: {
                marginTop: 4,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 12,
                border: `1px solid ${alpha(C.orange, '24')}`,
                background: alpha(C.orange, '10'),
                padding: '12px 12px',
              },
            },
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, fontWeight: 700, color: C.textSec, marginBottom: 6 } },
              '寫入預覽'
            ),
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                  marginBottom: 10,
                },
              },
              '這一步先確認即將寫入的交易內容。系統只會記錄你已完成的交易，不會生成買賣建議。'
            ),
            previewEntries.length > 0 &&
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gap: 8,
                    marginBottom: 10,
                  },
                },
                previewEntries.map((entry) =>
                  h(
                    'div',
                    {
                      key: entry.id,
                      style: {
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        borderRadius: C.radii.md,
                        border: `1px solid ${C.border}`,
                        background: C.card,
                        padding: '10px 10px',
                      },
                    },
                    h(
                      'div',
                      {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                          marginBottom: 4,
                        },
                      },
                      h(
                        'div',
                        {
                          style: {
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                          },
                        },
                        h(
                          'span',
                          {
                            style: {
                              minHeight: 28,
                              padding: '4px 8px',
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              borderRadius: 8,
                              background: entry.action === '買進' ? C.upBg : C.downBg,
                              color: entry.action === '買進' ? C.textSec : C.down,
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontWeight: 700,
                            },
                          },
                          entry.action
                        ),
                        h(
                          'span',
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          { style: { fontSize: 13, fontWeight: 700, color: C.text } },
                          `${entry.name || entry.code} ${entry.code ? `· ${entry.code}` : ''}`
                        )
                      ),
                      h(
                        'span',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        { style: { fontSize: 11, color: C.textMute } },
                        `${entry.date} ${entry.time}`
                      )
                    ),
                    h(
                      'div',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } },
                      `${entry.qty.toLocaleString()} 股 @ ${entry.price.toLocaleString()} 元`
                    )
                  )
                )
              ),
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: disclaimerAckedAt ? C.textMute : C.amber,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                  marginBottom: 10,
                },
              },
              disclaimerAckedAt
                ? `交易提醒已確認：${disclaimerAckedAt.slice(0, 10)}`
                : '尚未完成交易提醒確認；按下確認時會先請你勾選一次。'
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: 8,
                  flexWrap: 'wrap',
                },
              },
              h(
                Button,
                {
                  onClick: () => openTradeDisclaimer?.('entry'),
                  style: {
                    flex: '1 1 180px',
                  },
                },
                '查看交易提醒'
              ),
              h(
                Button,
                {
                  'data-testid': 'trade-confirm-btn',
                  onClick: () => confirmTradePreview?.(),
                  disabled: submittingTrade,
                  variant: 'filled',
                  color: 'blue',
                  style: {
                    flex: '1 1 220px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                  },
                },
                submittingTrade ? '寫入中...' : '確認寫入交易'
              )
            )
          )
        : [
            h(
              'div',
              {
                key: 'memo-question',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 500,
                  color: C.textSec,
                  marginBottom: 8,
                },
              },
              `Q${memoStep + 1}/${qs.length}. ${qs[memoStep]}`
            ),
            h('textarea', {
              key: 'memo-input',
              value: memoIn,
              onChange: (e) => setMemoIn(e.target.value),
              placeholder: '輸入你的想法... (Enter 送出)',
              style: {
                width: '100%',
                background: C.subtle,
                border: `1px solid ${C.border}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                padding: '8px',
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                resize: 'none',
                minHeight: 70,
                fontFamily: 'inherit',
                marginBottom: 8,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
              },
            }),
            h(
              Button,
              {
                key: 'memo-submit',
                onClick: submitMemo,
                disabled: !memoIn.trim(),
                style: {
                  width: '100%',
                  padding: '12px',
                  border: 'none',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: memoIn.trim() ? alpha(C.fillTeal, '40') : C.subtle,
                  color: memoIn.trim() ? C.onFill : C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 13,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 500,
                  cursor: memoIn.trim() ? 'pointer' : 'not-allowed',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '0.02em',
                },
              },
              memoStep === qs.length - 1
                ? '完成備忘 · 前往預覽'
                : `下一題 (${memoStep + 1}/${qs.length})`
            ),
            skipMemo &&
              h(
                Button,
                {
                  key: 'memo-skip',
                  'data-testid': 'skip-memo-btn',
                  onClick: skipMemo,
                  style: {
                    width: '100%',
                    padding: '8px',
                    border: `1px solid ${C.border}`,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 8,
                    background: 'transparent',
                    color: C.textMute,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 400,
                    cursor: 'pointer',
                    marginTop: 4,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    letterSpacing: '0.02em',
                  },
                },
                '跳過備忘，先看預覽'
              ),
          ]
    )
  )
}

function normalizeManualTradeCode(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
}

function isValidManualTradeCode(value) {
  const normalized = normalizeManualTradeCode(value)
  return /^\d{4}$/.test(normalized) || /^\d{6}$/.test(normalized) || /^\d{5}[A-Z]$/.test(normalized)
}

/**
 * Manual Trade Entry — 手動輸入買進/賣出
 */
export function ManualTradeEntry({ setParsed, toSlashDate }) {
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [action, setAction] = useState('賣出')
  const [qty, setQty] = useState('')
  const [price, setPrice] = useState('')
  const [submitError, setSubmitError] = useState('')
  const normalizedCode = normalizeManualTradeCode(code)
  const numeric = parseManualTradeNumericInputs({ qty, price })
  const numericError = numeric.error || submitError
  const canSubmit = isValidManualTradeCode(normalizedCode) && numeric.valid

  const handleSubmit = () => {
    if (!canSubmit) {
      setSubmitError(numeric.error || '請輸入有效股票代碼、股數與成交價')
      return
    }
    setParsed({
      trades: [
        {
          code: normalizedCode,
          name: name.trim() || normalizedCode,
          action,
          qty: numeric.qty,
          price: numeric.price,
        },
      ],
      targetPriceUpdates: [],
      tradeDate: toSlashDate(),
      note: '手動輸入',
    })
    setCode('')
    setName('')
    setQty('')
    setPrice('')
    setSubmitError('')
  }

  const inputStyle = {
    background: C.cardBg,
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    color: C.text,
    padding: '4px 8px',
    fontSize: 11,
    width: '100%',
  }
  const selectStyle = {
    background: C.cardBg,
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    color: C.text,
    padding: '4px 8px',
    fontSize: 11,
    width: '100%',
    cursor: 'pointer',
  }

  return h(
    Card,
    { 'data-testid': 'manual-trade-entry', style: { marginTop: 12 } },
    h('div', { style: lbl }, '手動新增交易'),
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 } },
      h('input', {
        'data-testid': 'manual-trade-code-input',
        style: inputStyle,
        placeholder: '股票代碼',
        value: code,
        inputMode: 'numeric',
        onChange: (e) => {
          setSubmitError('')
          setCode(e.target.value)
        },
      }),
      h('input', {
        'data-testid': 'manual-trade-name-input',
        style: inputStyle,
        placeholder: '名稱（選填）',
        value: name,
        onChange: (e) => setName(e.target.value),
      }),
      h(
        'select',
        {
          'data-testid': 'manual-trade-action-select',
          'aria-label': '手動交易方向',
          style: selectStyle,
          value: action,
          onChange: (e) => setAction(e.target.value),
        },
        h('option', { value: '買進' }, '買進'),
        h('option', { value: '賣出' }, '賣出')
      ),
      h('input', {
        'data-testid': 'manual-trade-qty-input',
        style: inputStyle,
        placeholder: '股數',
        type: 'text',
        inputMode: 'numeric',
        value: qty,
        onChange: (e) => {
          setSubmitError('')
          setQty(e.target.value)
        },
      }),
      h('input', {
        'data-testid': 'manual-trade-price-input',
        style: inputStyle,
        placeholder: '價格',
        type: 'text',
        inputMode: 'decimal',
        value: price,
        onChange: (e) => {
          setSubmitError('')
          setPrice(e.target.value)
        },
      }),
      h(
        Button,
        {
          'data-testid': 'manual-trade-submit-btn',
          disabled: !canSubmit,
          onClick: handleSubmit,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { fontSize: 11, padding: '4px 12px' },
        },
        '新增'
      )
    ),
    numericError
      ? h(
          'div',
          {
            role: 'alert',
            'data-testid': 'manual-trade-numeric-error',
            className: 'text-xs',
            style: { color: C.down, marginTop: 6 },
          },
          numericError
        )
      : null
  )
}

/**
 * Manual Update Forms
 */
export function ManualUpdateForms({
  tpCode = '',
  tpFirm = '',
  tpVal = '',
  setTpCode = () => {},
  setTpFirm = () => {},
  setTpVal = () => {},
  fundamentalDraft,
  setFundamentalDraft,
  upsertTargetReport,
  upsertFundamentalsEntry,
  createDefaultFundamentalDraft,
  toSlashDate,
  targetOnly = false,
  targetDossiers = [],
}) {
  const [reportDate, setReportDate] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [dateInput, setDateInput] = useState(null)
  const [targetResult, setTargetResult] = useState('')
  const [targetEditSession] = useState(() => createTargetFormEditSession())
  useLayoutEffect(() => {
    targetEditSession.edit()
  }, [tpCode, tpFirm, tpVal, reportDate, sourceUrl, targetEditSession])
  useLayoutEffect(() => {
    targetEditSession.mount()
    return () => targetEditSession.unmount()
  }, [targetEditSession])
  const handleTargetCodeChange = (event) => {
    targetEditSession.edit()
    setTpCode(event.target.value)
  }
  const handleTargetValueChange = (event) => {
    targetEditSession.edit()
    setTpVal(event.target.value)
  }
  const handleTargetFirmChange = (event) => {
    targetEditSession.edit()
    setTpFirm(event.target.value)
  }
  const handleAddTarget = async () => {
    const editRevision = targetEditSession.getRevision()
    const requestRevision = targetEditSession.nextRequest()
    const prepared = buildOwnerTargetReport(
      {
        code: tpCode,
        firm: tpFirm,
        target: tpVal,
        date: reportDate,
        sourceUrl,
      },
      { badDateInput: Boolean(dateInput?.validity.badInput) }
    )
    if (prepared.error) {
      setTargetResult(prepared.error)
      return
    }
    const projected = targetDossiers.find((dossier) => dossier.code === prepared.row.code)
    const result = upsertTargetReport(prepared.row, {
      observedDossiersByCode: { [prepared.row.code]: projected || {} },
    })
    setTargetResult(manualTargetTransactionMessage(result))
    if (!['saved', 'unchanged'].includes(result?.status) || !result.persistence) return
    const receipt = await result.persistence
    if (!targetEditSession.isMounted() || requestRevision !== targetEditSession.getRequest()) return
    if (receipt.transactionId !== result.transactionId) {
      setTargetResult('保存未完成，請重試')
      return
    }
    const edited = editRevision !== targetEditSession.getRevision()
    setTargetResult(`${edited ? '前次提交：' : ''}${manualTargetTransactionMessage(receipt)}`)
    if (edited) return
    if (receipt.persistenceStatus !== 'saved' || receipt.persistedCount < 1) return
    setTpCode('')
    setTpFirm('')
    setTpVal('')
    setReportDate('')
    setSourceUrl('')
  }

  const handleSaveFundamentals = () => {
    const code = fundamentalDraft.code.trim()
    if (!code) return
    const ok = upsertFundamentalsEntry(code, {
      revenueMonth: fundamentalDraft.revenueMonth.trim() || null,
      revenueYoY:
        fundamentalDraft.revenueYoY === ''
          ? null
          : parseFormattedNumber(fundamentalDraft.revenueYoY),
      revenueMoM:
        fundamentalDraft.revenueMoM === ''
          ? null
          : parseFormattedNumber(fundamentalDraft.revenueMoM),
      quarter: fundamentalDraft.quarter.trim() || null,
      eps: fundamentalDraft.eps === '' ? null : parseFormattedNumber(fundamentalDraft.eps),
      grossMargin:
        fundamentalDraft.grossMargin === ''
          ? null
          : parseFormattedNumber(fundamentalDraft.grossMargin),
      roe: fundamentalDraft.roe === '' ? null : parseFormattedNumber(fundamentalDraft.roe),
      source: fundamentalDraft.source.trim() || '手動整理',
      updatedAt: fundamentalDraft.updatedAt.trim() || toSlashDate(),
      note: fundamentalDraft.note.trim(),
    })
    if (!ok) return
    setFundamentalDraft(createDefaultFundamentalDraft())
  }

  return h(
    'div',
    {
      style: {
        display: 'grid',
        gridTemplateColumns: targetOnly ? '1fr' : '1fr 1fr',
        gap: 8,
        marginTop: 12,
      },
    },
    h(
      Card,
      {
        'data-testid': 'manual-target-report-form',
        className: 'manual-target-report-form',
        style: { borderLeft: `2px solid ${alpha(C.positive, '40')}` },
      },
      h('div', { style: lbl }, '手動登錄券商目標價'),
      h(
        'div',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 11, color: C.textMute, marginBottom: 8, lineHeight: 1.6 } },
        '填寫報告發布日與原始報告來源，並確認是這筆券商資料，才能納入券商共識與距離（過舊的報告不計入）；留空仍會保存為參考。'
      ),
      h(
        'div',
        { className: 'manual-target-report-grid' },
        h(
          'div',
          null,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '股票代碼'),
          h('input', {
            'aria-label': '股票代碼',
            value: tpCode,
            onChange: handleTargetCodeChange,
            placeholder: '如 3006',
            style: {
              width: '100%',
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 7,
              padding: '8px 8px',
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              fontFamily: 'inherit',
            },
          })
        ),
        h(
          'div',
          null,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '目標價（元）'),
          h('input', {
            'aria-label': '目標價（元）',
            value: tpVal,
            onChange: handleTargetValueChange,
            placeholder: '如 205',
            type: 'number',
            style: {
              width: '100%',
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 7,
              padding: '8px 8px',
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              fontFamily: 'inherit',
            },
          })
        )
      ),
      h(
        'div',
        { style: { marginBottom: 8 } },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '券商'),
        h('input', {
          'aria-label': '券商',
          value: tpFirm,
          onChange: handleTargetFirmChange,
          placeholder: '如 元大投顧',
          style: {
            width: '100%',
            background: C.subtle,
            border: `1px solid ${C.border}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 7,
            padding: '8px 8px',
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            fontFamily: 'inherit',
          },
        })
      ),
      h(
        'label',
        null,
        '報告發布日（可留空）',
        h('input', {
          'data-testid': 'manual-target-report-date',
          type: 'date',
          value: reportDate,
          max: formatTaipeiDate(),
          ref: setDateInput,
          onChange: (event) => {
            targetEditSession.edit()
            setReportDate(event.target.value)
          },
        })
      ),
      h(
        'label',
        null,
        '報告來源連結（可留空）',
        h('input', {
          'data-testid': 'manual-target-report-source',
          type: 'url',
          value: sourceUrl,
          onChange: (event) => {
            targetEditSession.edit()
            setSourceUrl(event.target.value)
          },
        })
      ),
      h(
        'p',
        { 'data-testid': 'manual-target-report-help' },
        '請填券商原始報告的連結；新聞或 AI 研究文不算原始報告。本人登錄由你聲明，尚未經機器核對。'
      ),
      h(
        Button,
        {
          onClick: handleAddTarget,
          disabled: !tpCode.trim() || !tpVal,
          style: {
            width: '100%',
            padding: '8px',
            border: 'none',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            background: tpCode.trim() && tpVal ? alpha(C.fillTeal, '40') : C.subtle,
            color: tpCode.trim() && tpVal ? C.onFill : C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 500,
            cursor: tpCode.trim() && tpVal ? 'pointer' : 'not-allowed',
          },
        },
        '新增 / 更新目標價'
      ),
      h('div', { role: 'status', 'data-testid': 'manual-target-report-result' }, targetResult)
    ),

    !targetOnly &&
      h(
        Card,
        { style: { borderLeft: `2px solid ${alpha(C.amber, '40')}` } },
        h('div', { style: lbl }, '手動更新財報 / 營收'),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, color: C.textMute, marginBottom: 8, lineHeight: 1.6 } },
          '法說、月營收或財報出來後，把關鍵數字補進來，持股筆記就會一起更新。'
        ),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 } },
          h(
            'div',
            null,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '股票代碼'),
            h('input', {
              value: fundamentalDraft.code,
              onChange: (e) => setFundamentalDraft((prev) => ({ ...prev, code: e.target.value })),
              placeholder: '如 6274',
              style: {
                width: '100%',
                background: C.subtle,
                border: `1px solid ${C.border}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 7,
                padding: '8px 8px',
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                fontFamily: 'inherit',
              },
            })
          ),
          h(
            'div',
            null,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '資料日期'),
            h('input', {
              value: fundamentalDraft.updatedAt,
              onChange: (e) =>
                setFundamentalDraft((prev) => ({ ...prev, updatedAt: e.target.value })),
              placeholder: '如 2026/03/24',
              style: {
                width: '100%',
                background: C.subtle,
                border: `1px solid ${C.border}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 7,
                padding: '8px 8px',
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                fontFamily: 'inherit',
              },
            })
          )
        ),
        h(
          'div',
          { style: { marginBottom: 8 } },
          h(
            Button,
            {
              onClick: handleSaveFundamentals,
              disabled: !fundamentalDraft.code.trim(),
              style: {
                width: '100%',
                padding: '8px',
                border: 'none',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                background: fundamentalDraft.code.trim() ? alpha(C.fillAmber, '40') : C.subtle,
                color: fundamentalDraft.code.trim() ? C.onFill : C.textMute,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 500,
                cursor: fundamentalDraft.code.trim() ? 'pointer' : 'not-allowed',
              },
            },
            '儲存財報 / 營收摘要'
          )
        )
      )
  )
}

/**
 * Main Trade Panel
 */
export function TradePanel(props) {
  const {
    portfolioId,
    holdings,
    tradeLog,
    marketQuotes,
    watchlist,
    setHoldings,
    setTradeLog,
    tradeDisclaimer,
    setTradeDisclaimerChecked,
    acknowledgeTradeDisclaimer,
    dismissTradeDisclaimer,
    toSlashDate,
    flashSaved,
    readOnly = false,
    viewMode = 'retail',
  } = props
  const aggregateOnly = !isViewModeEnabled('showHoldingsRows', viewMode)

  return h(
    'div',
    { 'data-testid': 'trade-panel' },
    h(TradeDisclaimerModal, {
      open: !readOnly && Boolean(tradeDisclaimer?.open),
      checked: Boolean(tradeDisclaimer?.checked),
      onCheckedChange: setTradeDisclaimerChecked,
      onConfirm: acknowledgeTradeDisclaimer,
      onCancel: dismissTradeDisclaimer,
      mode: tradeDisclaimer?.mode || 'entry',
    }),
    h(
      'section',
      { className: 'trade-canonical-hero' },
      h(
        'div',
        { className: 'trade-canonical-shell' },
        // Phase 7 R2 (Codex+Qwen P2): kicker promised "上傳成交 · 4 步驟"
        // even in readOnly mode, contradicting the banner below. Replace
        // with neutral copy in readOnly so banner + kicker stay coherent.
        h(
          'div',
          { className: 'caps trade-kicker' },
          readOnly ? '成交檢視 · 唯讀視圖' : '上傳成交 · TradeCapture · 4 步驟'
        ),
        // Phase 7 (Option A): readOnly route-shell — wizard write path is
        // a migration-only no-op. Replace promise copy + wizard with a
        // banner pointing the user to the canonical mutation entry.
        h(
          'h2',
          { className: 'trade-title' },
          readOnly ? '本頁為唯讀視圖。' : '把今天的成交放進來。'
        ),
        h(
          'p',
          { className: 'trade-lead' },
          readOnly
            ? '此頁面目前僅供查看，無法寫入交易。請從主面板新增成交。'
            : '支援券商截圖／文字貼上／手動輸入。解析後會先預覽部位變動，確認再套用。'
        )
      )
    ),
    h(
      'div',
      { className: 'trade-canonical-shell' },
      // "最近一次上傳" is an uploader's nudge (you haven't uploaded in a
      // while). Read-only observers of another portfolio don't upload, and
      // showing their trade timing/direction/codes overshoots the read-only
      // boundary — so gate it to the owner, like the wizard below.
      !readOnly && h(TradeLastUploadCard, { tradeLog, aggregateOnly }),
      h(TradeHoldingScope, { holdings, aggregateOnly }),
      // Owner portfolio gets the canonical upload wizard; non-owner
      // portfolios stay read-only so observation surfaces cannot mutate
      // another portfolio's holdings/log.
      !readOnly &&
        h(TradeWizard, {
          portfolioId,
          holdings,
          tradeLog,
          marketQuotes,
          watchlist,
          setHoldings,
          setTradeLog,
          toSlashDate,
          flashSaved,
          disclaimerAckedAt: tradeDisclaimer?.ackedAt || '',
          viewMode,
        }),
      !readOnly && h(ManualUpdateForms, { ...props, key: portfolioId, targetOnly: true })
    )
  )
}
