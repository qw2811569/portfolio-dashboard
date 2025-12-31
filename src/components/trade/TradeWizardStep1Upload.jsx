import { useState } from 'react'
import { todayStorageDate } from '../../lib/datetime.js'

const uploadCards = Object.freeze([
  {
    key: 'image',
    kicker: '檔案',
    title: '上傳成交單(CSV/截圖)',
    body: '選擇券商 CSV、純文字成交單或截圖後解析。',
  },
  {
    key: 'text',
    kicker: '文字',
    title: '貼上成交內容',
    body: '從 LINE / Email 貼純文字，逐筆抽出。',
  },
  {
    key: 'manual',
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
  onDemoNext,
  parsing,
  defaultTradeDate = todayStorageDate(),
}) {
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const [manual, setManual] = useState({
    code: '',
    name: '',
    date: toDateInputValue(defaultTradeDate),
    action: '買進',
    qty: '',
    price: '',
  })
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
  const canManual =
    manualCodeValid && Number(manual.qty) > 0 && Number(manual.price) > 0 && Boolean(manual.date)
  const selectedFileKind = getSelectedFileKind(file)
  const parseFileLabel =
    selectedFileKind === 'text'
      ? '解析 CSV/文字'
      : selectedFileKind === 'image'
        ? '解析截圖'
        : '解析成交單'

  const handleFileChange = (event) => {
    setFile(event.target.files?.[0] || null)
  }

  return (
    <div className="trade-upload-step">
      <div className="trade-upload-card-grid">
        {uploadCards.map((card) => {
          const content = (
            <>
              <div className="caps trade-card-kicker">{card.kicker}</div>
              <div className="trade-card-title">{card.title}</div>
              <p className="trade-card-body">{card.body}</p>
            </>
          )

          if (card.key === 'image') {
            return (
              <label
                key={card.key}
                htmlFor="fi"
                data-testid="trade-wizard-upload-zone"
                className="trade-upload-card trade-upload-card-button"
              >
                {content}
              </label>
            )
          }

          return (
            <div
              key={card.key}
              className="trade-upload-card"
              data-testid={card.key === 'manual' ? 'manual-trade-entry' : undefined}
            >
              {content}
            </div>
          )
        })}
      </div>

      {/* Audit Phase 2C R3 (Codex R2 P1) — pre-fix the demo block
          minted specific fabricated values (`富邦.png 142KB`,
          `2 筆成交 · 信心 96%`, `04/28 14:02 · 解析時間 2.4s`) as if
          they were real upload state. Now we render generic
          placeholder copy that explicitly signals this is a sample
          flow preview, not a current run. */}
      <div className="caps trade-demo-kicker">示範流程預覽 · 點下方按鈕進入互動範例</div>
      <div className="trade-demo-panel">
        <div className="trade-demo-received">
          <span className="trade-demo-dot" aria-hidden="true" />
          <span>已收到 · 對帳檔或截圖 · 解析中</span>
        </div>
        <div className="trade-demo-title">偵測到成交筆數 · 解析信心將顯示於此</div>
        <p className="trade-demo-copy">解析時間視來源檔案而定，等資料齊就可進下一步確認</p>
      </div>

      <div className="trade-action-row trade-action-row-end">
        <button type="button" className="btn primary" onClick={onDemoNext}>
          進入解析確認 →
        </button>
      </div>

      <div className="trade-functional-panel" aria-label="交易輸入控制">
        <div className="caps">實際輸入 · 可選</div>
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

        <textarea
          data-testid="trade-wizard-text-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="例如：買進 2330 台積電 100 股 @ 950"
        />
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
            value={manual.code}
            onChange={(event) => setManual((prev) => ({ ...prev, code: event.target.value }))}
            placeholder="股票代碼"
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
            value={manual.date}
            type="date"
            onChange={(event) => setManual((prev) => ({ ...prev, date: event.target.value }))}
            aria-label="成交日期"
          />
          <input
            data-testid="manual-trade-qty-input"
            id="manual-trade-qty-input"
            value={manual.qty}
            type="number"
            onChange={(event) => setManual((prev) => ({ ...prev, qty: event.target.value }))}
            placeholder="股數"
          />
          <input
            data-testid="manual-trade-price-input"
            id="manual-trade-price-input"
            value={manual.price}
            type="number"
            step="0.01"
            onChange={(event) => setManual((prev) => ({ ...prev, price: event.target.value }))}
            placeholder="價格"
          />
          <button
            data-testid="manual-trade-submit-btn"
            type="button"
            onClick={() => onManualTrade?.({ ...manual, code: normalizedManualCode })}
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
      </div>
    </div>
  )
}
