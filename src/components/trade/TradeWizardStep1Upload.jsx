import { useRef, useState } from 'react'
import { todayStorageDate } from '../../lib/datetime.js'
import { parseManualTradeNumericInputs } from '../../lib/tradeParseUtils.js'
import TradeScreenshotPreview from './TradeScreenshotPreview.jsx'

const uploadCards = Object.freeze([
  {
    key: 'image',
    inputId: 'fi',
    testId: 'trade-wizard-upload-zone',
    kicker: '檔案',
    title: '上傳成交單(CSV/截圖)',
    body: '選擇券商 CSV、純文字成交單或截圖後解析。',
  },
  {
    key: 'text',
    inputId: 'trade-wizard-text-input',
    kicker: '文字',
    title: '貼上成交內容',
    body: '從 LINE / Email 貼純文字，逐筆抽出。',
  },
  {
    key: 'manual',
    inputId: 'manual-trade-code-input',
    testId: 'manual-trade-entry',
    kicker: '手動',
    title: '一筆一筆登',
    body: '6 個欄位：代號 / 名稱 / 動作 / 日期 / 股數 / 價格。',
  },
])

function toDateInputValue(value) {
  const raw = String(value || '').trim()
  const match = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (!match) return todayStorageDate()
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
}

function getSelectedFileKind(file) {
  const type = String(file?.type || '').toLowerCase()
  const name = String(file?.name || '').toLowerCase()
  if (
    type === 'text/csv' ||
    type === 'text/plain' ||
    name.endsWith('.csv') ||
    name.endsWith('.txt')
  ) {
    return 'text'
  }
  if (type.startsWith('image/')) return 'image'
  return ''
}

export default function TradeWizardStep1Upload({
  onParseText,
  onParseFile,
  onManualTrade,
  parsing,
  defaultTradeDate = todayStorageDate(),
  file = null,
  fileUrl = '',
  onSelectFile,
  screenshotUnavailable = false,
}) {
  const [text, setText] = useState('')
  const textInputRef = useRef(null)
  const manualCodeInputRef = useRef(null)
  const [manual, setManual] = useState({
    code: '',
    name: '',
    // Null until the owner picks a day: the field then follows today, also past midnight.
    date: null,
    action: '買進',
    qty: '',
    price: '',
  })
  const manualDate = manual.date ?? toDateInputValue(defaultTradeDate)
  const normalizedManualCode = String(manual.code || '')
    .trim()
    .toUpperCase()
  // Taiwan instrument codes: 4~6 digits, optionally one trailing letter.
  // Covers ordinary stocks (2330), 4/5/6-digit ETFs (0050 / 00878 / 00940 /
  // 006208), leveraged/inverse ETFs (00637L / 00632R), and preferred shares
  // (2891B / 2881A). The old 4|6|5+letter triad silently rejected plain
  // 5-digit ETFs and 4-digit+letter preferreds, leaving the button greyed
  // with no feedback. Aligns with the existing code shape in
  // crossPortfolioEvents.js (`\d{4,6}[A-Z]?L?`, looser — that one is an
  // extraction regex, this one is anchored validation).
  const manualCodeValid = /^\d{4,6}[A-Z]?$/.test(normalizedManualCode)
  const manualCodeError = String(manual.code || '').trim() !== '' && !manualCodeValid
  const manualNumeric = parseManualTradeNumericInputs({ qty: manual.qty, price: manual.price })
  const canManual = manualCodeValid && manualNumeric.valid && Boolean(manualDate)
  const selectedFileKind = getSelectedFileKind(file)
  const parseFileLabel =
    selectedFileKind === 'text'
      ? '解析 CSV/文字'
      : selectedFileKind === 'image'
        ? '解析截圖'
        : '解析成交單'

  const handleFileChange = (event) => {
    // Closing the file dialog without choosing must not throw away the picture already here.
    const nextFile = event.target.files?.[0]
    if (nextFile) onSelectFile?.(nextFile)
    // Let the same file be chosen again after it was removed.
    event.target.value = ''
  }

  return (
    <div className="trade-upload-step">
      <div className="trade-upload-card-grid">
        {uploadCards.map((card) => (
          <label
            key={card.key}
            htmlFor={card.inputId}
            data-testid={card.testId}
            className="trade-upload-card trade-upload-card-button"
          >
            <div className="caps trade-card-kicker">{card.kicker}</div>
            <div className="trade-card-title">{card.title}</div>
            <p className="trade-card-body">{card.body}</p>
          </label>
        ))}
      </div>

      <div className="trade-functional-panel" aria-label="交易輸入控制">
        <div className="caps">三種方式選一種，在這裡輸入</div>
        {file ? (
          <div className="trade-upload-queue">
            <span>待處理成交單</span>
            <span> · {file.name}</span>
          </div>
        ) : null}
        <input
          data-testid="trade-wizard-file-input"
          id="fi"
          type="file"
          accept="image/*,.csv,.txt,text/csv,text/plain"
          onChange={handleFileChange}
          className="trade-hidden-input"
        />
        <input
          data-testid="trade-upload-input"
          type="file"
          accept="image/*,.csv,.txt,text/csv,text/plain"
          onChange={handleFileChange}
          className="trade-hidden-input"
          hidden
        />
        <button type="button" onClick={() => onParseFile?.(file)} disabled={parsing || !file}>
          {parsing ? '解析中...' : parseFileLabel}
        </button>
        {screenshotUnavailable ? (
          <div
            className="trade-action-warning trade-screenshot-unavailable"
            data-testid="trade-screenshot-unavailable"
            role="alert"
          >
            <p>截圖辨識目前不能用。圖片還在下面，請看著它貼上文字，或手動一筆一筆登。</p>
            <div className="trade-action-row">
              <button
                type="button"
                data-testid="trade-screenshot-use-text"
                onClick={() => textInputRef.current?.focus()}
              >
                改貼文字
              </button>
              <button
                type="button"
                data-testid="trade-screenshot-use-manual"
                onClick={() => manualCodeInputRef.current?.focus()}
              >
                改手動登
              </button>
            </div>
          </div>
        ) : null}
        <TradeScreenshotPreview
          url={fileUrl}
          name={file?.name}
          onRemove={() => onSelectFile?.(null)}
        />

        <textarea
          data-testid="trade-wizard-text-input"
          id="trade-wizard-text-input"
          ref={textInputRef}
          aria-label="貼上成交內容"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="例如：12/22 買進 2330 台積電 1張 @ 950"
        />
        <p className="trade-manual-hint">
          一行一筆，要有日期、代號、買賣、數量和成交價。1 張算 1000 股。數量寫上張或股、價格寫上元，
          才不會讀反，例如：12/22 買進 2330 台積電 1000股
          950元。沒寫日期會先當成今天，沒寫單位會先當成股，那筆要你核對過才能套用。
        </p>
        <button
          data-testid="trade-wizard-parse-text-btn"
          type="button"
          onClick={() => onParseText?.(text)}
          disabled={parsing || !text.trim()}
        >
          {parsing ? '解析中...' : '解析文字'}
        </button>

        <p className="trade-manual-hint">手動逐筆 · 股數以「股」計（1 張 = 1000 股）。</p>
        <div className="trade-manual-grid">
          <input
            data-testid="manual-trade-code-input"
            id="manual-trade-code-input"
            ref={manualCodeInputRef}
            value={manual.code}
            onChange={(event) => setManual((prev) => ({ ...prev, code: event.target.value }))}
            placeholder="股票代碼"
            aria-label="成交的股票代碼"
          />
          <input
            data-testid="manual-trade-name-input"
            value={manual.name}
            onChange={(event) => setManual((prev) => ({ ...prev, name: event.target.value }))}
            placeholder="名稱（選填）"
          />
          <select
            data-testid="manual-trade-action-select"
            value={manual.action}
            onChange={(event) => setManual((prev) => ({ ...prev, action: event.target.value }))}
          >
            <option value="買進">買進</option>
            <option value="賣出">賣出</option>
          </select>
          <input
            data-testid="manual-trade-date-input"
            id="manual-trade-date-input"
            value={manualDate}
            type="date"
            onChange={(event) => setManual((prev) => ({ ...prev, date: event.target.value }))}
            aria-label="成交日期"
          />
          <input
            data-testid="manual-trade-qty-input"
            id="manual-trade-qty-input"
            value={manual.qty}
            type="text"
            inputMode="numeric"
            onChange={(event) => setManual((prev) => ({ ...prev, qty: event.target.value }))}
            placeholder="股數"
          />
          <input
            data-testid="manual-trade-price-input"
            id="manual-trade-price-input"
            value={manual.price}
            type="text"
            inputMode="decimal"
            onChange={(event) => setManual((prev) => ({ ...prev, price: event.target.value }))}
            placeholder="價格"
          />
          <button
            data-testid="manual-trade-submit-btn"
            type="button"
            onClick={() =>
              onManualTrade?.({
                ...manual,
                date: manualDate,
                code: normalizedManualCode,
                qty: manualNumeric.qty,
                price: manualNumeric.price,
              })
            }
            disabled={!canManual}
          >
            新增
          </button>
        </div>
        {manualCodeError ? (
          <p className="trade-wizard-error" data-testid="manual-trade-code-error" role="alert">
            代號格式不符。請輸入 4~6 碼數字，權證或特別股可加 1
            個英文字（例：00878、00940、2891B、00637L）。
          </p>
        ) : null}
        {manualNumeric.error ? (
          <p className="trade-wizard-error" data-testid="manual-trade-numeric-error" role="alert">
            {manualNumeric.error}
          </p>
        ) : null}
      </div>
    </div>
  )
}
