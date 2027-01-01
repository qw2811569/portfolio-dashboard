// Phase 6.5 R3 fix #3 (Charter P2 triangulated P1, user-impact data-integrity):
// Pre-R3 this file hard-coded fabricated position changes (2張→3張 / 29張→19張),
// fabricated realized P&L (−$269), and a fabricated total portfolio value
// ($1,012,452) for any trade whose stock code happened to be '3013' or '3017'.
// A real user who legitimately traded one of these two stocks saw fictional
// financial numbers in the preview step. Removed entirely: the preview now
// always uses the computed `preview.changes` data, regardless of stock code.
// If demo/canonical data is needed for design QA in the future, it should be
// gated behind an explicit `isDemo` prop or fixture mode, not a stock-code
// allow-list.

import { toNullableNumber } from '../../lib/numericUtils.js'
import { isBuyTradeMissingFee, isBuyTradeMissingTax } from '../../lib/tradeApply.js'

function buildPreviewCards(preview) {
  return (preview?.changes || []).map((change) => ({
    code: change.code,
    name: change.name,
    // ROOT-A: 市值 shows 「—」 for a missing-price holding (beforeValue/afterValue null), not a fabricated
    // 「市值 0」, to match the 新總部位 total. qty stays Number(...||0): tradeApply always emits a numeric
    // qty (?? 0) and a real 0 (已清空) is meaningful, so that ||0 is benign.
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- qty always numeric (tradeApply ?? 0); real 0 = 已清空
    before: `${Number(change.beforeQty || 0).toLocaleString()} 股 / 市值 ${
      change.beforeValue == null ? '—' : Number(change.beforeValue).toLocaleString()
    }`,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- qty always numeric (tradeApply ?? 0); real 0 = 已清空
    after: `${Number(change.afterQty || 0).toLocaleString()} 股 / 市值 ${
      change.afterValue == null ? '—' : Number(change.afterValue).toLocaleString()
    }`,
    delta:
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      Number(change.afterQty || 0) - Number(change.beforeQty || 0) >= 0
        ? // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          `+${Number(change.afterQty || 0) - Number(change.beforeQty || 0)} 股`
        : // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          `${Number(change.afterQty || 0) - Number(change.beforeQty || 0)} 股`,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    tone: Number(change.afterQty || 0) >= Number(change.beforeQty || 0) ? 'add' : 'cut',
    // A position that goes from 0 股 to >0 is a brand-new holding. Flag it
    // loudly so a mistyped code (e.g. 02330 for 2330, now that the manual
    // form accepts 4~6-digit codes) is caught here as "新標的" rather than
    // silently minting a ghost holding. Legitimate new buys see it too — it
    // simply confirms "this is a new position".
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    isNew: Number(change.beforeQty || 0) === 0 && Number(change.afterQty || 0) > 0,
  }))
}

export default function TradeWizardStep3Preview({
  preview,
  onBack,
  onApply,
  onRequestDisclaimer,
  rowErrors = [],
  selectedErrorRowIds = [],
  onToggleErrorRow,
  onConfirmFiltered,
  applying = false,
  blockReason = '',
  disclaimerAcked = false,
  aggregateOnly = false,
}) {
  const hasTrades = Boolean(preview?.trades?.length)
  const applicableTradeCount = Array.isArray(preview?.trades) ? preview.trades.length : 0
  const disclaimerBlockReason = disclaimerAcked ? '' : '套用前需先簽署使用聲明。'
  const confirmDisabled =
    applying || Boolean(blockReason) || !hasTrades || Boolean(disclaimerBlockReason)
  const confirmTitle = blockReason || disclaimerBlockReason || undefined
  const cards = buildPreviewCards(preview)
  const selectableRowErrors = (Array.isArray(rowErrors) ? rowErrors : []).filter(
    (rowError) => rowError?.selectable && String(rowError?.sourceRowId || '').trim()
  )
  const groupedRowErrors = Array.from(
    selectableRowErrors
      .reduce((map, rowError) => {
        const sourceRowId = String(rowError.sourceRowId).trim()
        const existing = map.get(sourceRowId)
        // safe-error-render: message is curated locally by tradeApply.js warnings from normalized trade fields
        const message = String(rowError?.message || '').trim()
        if (!existing) {
          map.set(sourceRowId, {
            sourceRowId,
            sourceIndex: rowError.sourceIndex,
            code: rowError.code,
            name: rowError.name,
            messages: message ? [message] : [],
          })
        } else if (message && !existing.messages.includes(message)) {
          existing.messages.push(message)
        }
        return map
      }, new Map())
      .values()
  )
  const selectedRowIdSet = new Set(
    (Array.isArray(selectedErrorRowIds) ? selectedErrorRowIds : [])
      .map((sourceRowId) => String(sourceRowId || '').trim())
      .filter(Boolean)
  )
  const selectedErrorCount = groupedRowErrors.filter((rowError) =>
    selectedRowIdSet.has(rowError.sourceRowId)
  ).length
  // `realizedPnl` comes from `previewTradeApply`: the sum over the sales whose
  // average cost is known, null when none is, 0 when nothing is sold. A missing
  // value shows `—`, never `$0` (R4, Codex R3 PR #214 P1). Same for `totalValue`:
  // `preview.after` only exists when the apply path computed a new snapshot.
  const realizedField = preview?.realizedPnl
  const realizedRaw = realizedField == null ? null : Number(realizedField)
  const realizedValue =
    realizedRaw == null || Number.isNaN(realizedRaw)
      ? '—'
      : realizedRaw === 0
        ? '$0'
        : `${realizedRaw < 0 ? '−' : '+'}$${Math.abs(realizedRaw).toLocaleString()}`
  const realizedUnknownCount = toNullableNumber(preview?.realizedUnknownCount)
  const missingBuyFeeCount = toNullableNumber(preview?.missingBuyFeeCount) ?? 0
  const previewTrades = Array.isArray(preview?.trades) ? preview.trades : []
  const missingBuyTaxCount =
    toNullableNumber(preview?.missingBuyTaxCount) ??
    previewTrades.filter((trade) => isBuyTradeMissingTax(trade)).length
  const hasMissingBuyFee =
    missingBuyFeeCount > 0 ||
    (preview?.missingBuyFeeCount == null &&
      previewTrades.some((trade) => isBuyTradeMissingFee(trade)))
  const hasMissingBuyTax = missingBuyTaxCount > 0
  const buyFeeTaxNote =
    hasMissingBuyFee && hasMissingBuyTax
      ? '手續費、交易稅沒填，均價沒算進去'
      : hasMissingBuyFee
        ? '手續費沒填，均價沒算進去'
        : hasMissingBuyTax
          ? '交易稅沒填，均價沒算進去'
          : ''
  const hasSale = previewTrades.some((trade) => trade?.action === '賣出')
  const realizedSub =
    realizedRaw == null || Number.isNaN(realizedRaw)
      ? preview?.blockReasons?.length
        ? '賣出超過持有，先不算'
        : '成本不明，算不出來'
      : realizedRaw === 0 && !hasSale
        ? '這次沒有賣出'
        : [
            '沒扣賣出的手續費和交易稅',
            realizedUnknownCount ? `另有 ${realizedUnknownCount} 筆成本不明，沒算進去` : '',
          ]
            .filter(Boolean)
            .join('。')
  const realizedTone =
    realizedRaw == null || Number.isNaN(realizedRaw) || realizedRaw === 0
      ? ''
      : realizedRaw > 0
        ? 'is-positive'
        : 'is-negative'

  // ROOT-A: a held position with no resolvable price carries `value: null` (holdings.js isMissingPrice).
  // Summing those as 0 silently understates the post-apply total the user reads to confirm their new
  // position. Sum only priced rows and flag when any are missing, instead of fabricating a complete-
  // looking number. A genuine qty<=0 position keeps its real 0 (value 0, not null) and is still counted.
  const afterRows = Array.isArray(preview?.after) ? preview.after : null
  const pricedValues = afterRows
    ? afterRows.map((item) => toNullableNumber(item?.value)).filter((value) => value != null)
    : []
  const hasMissingPrice = afterRows ? pricedValues.length < afterRows.length : false
  // A blocked sale would take out the whole holding, and the difference tells how much was held.
  const hidesBlockedTotal = aggregateOnly && Boolean(preview?.blockReasons?.length)
  const totalSum =
    afterRows && !hidesBlockedTotal ? pricedValues.reduce((sum, value) => sum + value, 0) : null
  const totalValue = totalSum == null ? '—' : `$${totalSum.toLocaleString()}`
  const totalSub =
    totalSum == null
      ? hidesBlockedTotal
        ? '這批會被擋下，先不算'
        : '待計算'
      : hasMissingPrice
        ? '套用後估算（部分標的缺價，未計入）'
        : '套用後估算'

  return (
    <div data-testid="trade-preview-panel" className="trade-preview-step">
      <div className="caps trade-preview-kicker">部位變動預覽 · 套用後生效</div>

      {preview?.sameDayOrderNote ? (
        <div data-testid="trade-preview-same-day-order-note" className="trade-action-warning">
          {preview.sameDayOrderNote}
        </div>
      ) : null}
      {preview?.lateBackfillNote ? (
        <div data-testid="trade-preview-late-backfill-note" className="trade-action-warning">
          {preview.lateBackfillNote}
        </div>
      ) : null}
      {missingBuyFeeCount > 0 ? (
        <div data-testid="trade-preview-missing-buy-fee-note" className="trade-action-warning">
          {`有 ${missingBuyFeeCount} 筆買進沒填手續費，均價沒算進去`}
        </div>
      ) : null}

      <div className="trade-diff-grid">
        {cards.length ? (
          cards.map((card) => (
            <div key={card.code} data-testid="trade-wizard-diff-row" className="trade-diff-card">
              <div className="trade-diff-head">
                <span className="caps">{card.code}</span>
                {!aggregateOnly || (card.name && card.name !== card.code) ? (
                  <span className="trade-diff-name">{card.name}</span>
                ) : null}
                {!aggregateOnly && card.isNew ? (
                  <span className="trade-diff-new" data-testid="trade-diff-new">
                    新標的
                  </span>
                ) : null}
                {!aggregateOnly ? (
                  <span className={`num trade-diff-delta ${card.tone === 'add' ? 'is-add' : ''}`}>
                    {card.delta}
                  </span>
                ) : null}
              </div>
              {!aggregateOnly ? (
                <>
                  <div className="num trade-diff-before">前：{card.before}</div>
                  <div className="num trade-diff-after">後：{card.after}</div>
                </>
              ) : null}
            </div>
          ))
        ) : (
          <div className="trade-empty-preview">沒有持倉差異，請返回檢查交易內容。</div>
        )}
      </div>

      <div className="trade-preview-summary">
        <div>
          <div className="caps">新增筆數</div>
          <div className="num trade-summary-value">{applicableTradeCount}</div>
        </div>
        <div>
          <div className="caps">實現損益</div>
          {aggregateOnly ? (
            <div
              className="num trade-summary-value"
              data-testid="trade-preview-realized-aggregate-only"
            >
              這個組合不列單筆損益
            </div>
          ) : (
            <>
              <div
                className={['num', 'trade-summary-value', realizedTone].filter(Boolean).join(' ')}
              >
                {realizedValue}
              </div>
              <div className="num trade-summary-sub">{realizedSub}</div>
            </>
          )}
          {buyFeeTaxNote ? (
            <div data-testid="trade-preview-buy-fee-tax-note" className="num trade-summary-sub">
              {buyFeeTaxNote}
            </div>
          ) : null}
        </div>
        <div>
          <div className="caps">新總部位</div>
          <div className="num trade-summary-value">{totalValue}</div>
          <div className="num trade-summary-sub">{totalSub}</div>
        </div>
      </div>

      <div className={`trade-disclaimer-inline ${disclaimerAcked ? 'is-acked' : ''}`}>
        <span aria-hidden="true">{disclaimerAcked ? '✓' : '○'}</span>
        <div>
          <div>{disclaimerAcked ? '已簽署使用聲明' : '尚未簽署使用聲明'}</div>
          <p>
            {disclaimerAcked
              ? '本季有效。下次自動跳過。'
              : '套用前需確認，簽署後才會寫入部位與日誌。'}
          </p>
        </div>
        {!disclaimerAcked ? (
          <button
            data-testid="trade-disclaimer-open-btn"
            type="button"
            className="btn ghost"
            onClick={onRequestDisclaimer}
            disabled={applying || Boolean(blockReason) || !hasTrades}
            style={{
              marginLeft: 'auto',
              flexShrink: 0,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            簽署使用聲明
          </button>
        ) : null}
      </div>

      {!applying && blockReason ? (
        <div data-testid="trade-preview-block-reason" className="trade-preview-block-reason">
          {/* safe-error-render: blockReason is curated local Chinese copy, not an Error.message */}
          {blockReason}
        </div>
      ) : null}

      {!applying && groupedRowErrors.length ? (
        <fieldset data-testid="trade-apply-row-errors" className="trade-apply-row-errors">
          <legend className="caps">整批尚未套用</legend>
          <p>勾選要排除的錯誤列，確認後會先重新預覽；其餘交易不會在這一步自動套用。</p>
          <div className="trade-apply-row-error-list">
            {groupedRowErrors.map((rowError) => {
              const sourceRowId = rowError.sourceRowId
              const rowNumber =
                Number.isInteger(rowError.sourceIndex) && rowError.sourceIndex >= 0
                  ? rowError.sourceIndex + 1
                  : null
              const label = [
                rowError.code,
                !aggregateOnly || (rowError.name && rowError.name !== rowError.code)
                  ? rowError.name
                  : '',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <label key={sourceRowId} className="trade-apply-row-error">
                  <input
                    type="checkbox"
                    checked={selectedRowIdSet.has(sourceRowId)}
                    onChange={() => onToggleErrorRow?.(sourceRowId)}
                    disabled={applying || typeof onToggleErrorRow !== 'function'}
                    aria-label={`排除${rowNumber ? `第 ${rowNumber} 筆 ` : ''}${label || sourceRowId}`}
                  />
                  <span>
                    <strong>
                      {rowNumber ? `第 ${rowNumber} 筆 · ` : ''}
                      {label || sourceRowId}
                    </strong>
                    {/* safe-error-render: message is curated locally by buildSellOvershootWarning from normalized trade quantities */}
                    <span>{rowError.messages.join('；')}</span>
                  </span>
                </label>
              )
            })}
          </div>
          <button
            data-testid="trade-confirm-filtered-btn"
            type="button"
            className="btn ghost"
            disabled={
              applying || selectedErrorCount === 0 || typeof onConfirmFiltered !== 'function'
            }
            onClick={() => onConfirmFiltered?.(Array.from(selectedRowIdSet))}
          >
            {selectedErrorCount > 0
              ? `確認排除 ${selectedErrorCount} 筆並重新預覽`
              : '先勾選要排除的列'}
          </button>
        </fieldset>
      ) : null}

      <div className="trade-action-row trade-action-row-between">
        <button type="button" className="btn ghost" onClick={onBack} disabled={applying}>
          ← 退回解析
        </button>
        <button
          data-testid="trade-confirm-btn"
          data-applying={applying ? 'true' : 'false'}
          type="button"
          className="btn cta"
          onClick={onApply}
          disabled={confirmDisabled}
          title={confirmTitle}
        >
          {applying ? '套用中...' : '確認套用 →'}
        </button>
      </div>
    </div>
  )
}
