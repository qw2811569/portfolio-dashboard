// v2 · /trade + /log panes
// Trade — 4 step wizard · disclaimer modal · per handoff §9
// Log — journal list + detail · per handoff §10

// =============== /trade ===============
function PaneTrade() {
  const [step, setStep] = useState('upload') // upload / parse / preview / done
  const [disclaimer, setDisclaimer] = useState(false) // ack state
  const [showModal, setShowModal] = useState(false)

  const startConfirm = () => {
    if (!disclaimer) {
      setShowModal(true)
      return
    }
    setStep('done')
  }

  return (
    <section style={{ paddingTop: 56, paddingBottom: 80, position: 'relative' }}>
      <div className="shell">
        <SectionTitle
          kicker="上傳成交 · TradeCapture · 4 步驟"
          title="把今天的成交放進來。"
          lead="支援券商截圖／文字貼上／手動輸入。解析後會先預覽部位變動，確認再套用。"
        />

        {/* Step indicator */}
        <div
          style={{ marginTop: 40, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          {[
            ['upload', '1 · 上傳'],
            ['parse', '2 · 解析'],
            ['preview', '3 · 預覽'],
            ['done', '4 · 完成'],
          ].map(([k, l], i, arr) => {
            const cur = ['upload', 'parse', 'preview', 'done'].indexOf(step)
            const me = ['upload', 'parse', 'preview', 'done'].indexOf(k)
            const state = me < cur ? 'done' : me === cur ? 'active' : 'todo'
            return (
              <React.Fragment key={k}>
                <button
                  onClick={() => me <= cur && setStep(k)}
                  className="num"
                  style={{
                    padding: '8px 16px',
                    borderRadius: 999,
                    fontSize: 12,
                    border:
                      '1px solid ' +
                      (state === 'active'
                        ? 'var(--ink)'
                        : state === 'done'
                          ? 'var(--cta)'
                          : 'rgba(11,18,14,0.12)'),
                    background: state === 'active' ? 'var(--ink)' : 'transparent',
                    color:
                      state === 'active'
                        ? 'var(--bone-soft)'
                        : state === 'done'
                          ? 'var(--cta)'
                          : 'var(--iron)',
                    cursor: me <= cur ? 'pointer' : 'default',
                    fontFamily: 'inherit',
                    letterSpacing: '0.05em',
                  }}
                >
                  {l}
                </button>
                {i < arr.length - 1 && (
                  <span style={{ width: 16, height: 1, background: 'rgba(11,18,14,0.12)' }} />
                )}
              </React.Fragment>
            )
          })}
        </div>

        <div className="pane-fade" key={step} style={{ marginTop: 40 }}>
          {step === 'upload' && <TradeUpload onNext={() => setStep('parse')} />}
          {step === 'parse' && (
            <TradeParse onBack={() => setStep('upload')} onNext={() => setStep('preview')} />
          )}
          {step === 'preview' && (
            <TradePreview
              onBack={() => setStep('parse')}
              onConfirm={startConfirm}
              disclaimer={disclaimer}
            />
          )}
          {step === 'done' && (
            <TradeDone
              onReset={() => {
                setStep('upload')
              }}
            />
          )}
        </div>

        {/* Disclaimer modal */}
        {showModal && (
          <DisclaimerModal
            onCancel={() => setShowModal(false)}
            onAck={() => {
              setDisclaimer(true)
              setShowModal(false)
              setStep('done')
            }}
          />
        )}
      </div>
    </section>
  )
}

function TradeUpload({ onNext }) {
  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: 18,
        }}
      >
        <UploadCard
          kicker="圖片"
          title="貼上券商截圖"
          body="複製成交截圖貼到下方框，AI 自動解析。"
        />
        <UploadCard
          kicker="文字"
          title="貼上成交內容"
          body="從 LINE / Email 貼純文字，逐筆抽出。"
        />
        <UploadCard
          kicker="手動"
          title="一筆一筆登"
          body="9 個欄位：代號 / 日期 / 動作 / 股數 / 價格..."
        />
      </div>

      <div style={{ marginTop: 32 }}>
        <Caps>示範：今日 1 筆解析中</Caps>
        <div
          style={{
            marginTop: 14,
            padding: 28,
            borderRadius: 12,
            border: '1px dashed rgba(11,18,14,0.20)',
            background: 'rgba(236,102,45,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 8, height: 8, borderRadius: 999, background: 'var(--cta)' }} />
            <Caps style={{ color: 'var(--cta)' }}>已收到 · 富邦.png · 142KB</Caps>
          </div>
          <div className="serif" style={{ marginTop: 14, fontSize: 22, letterSpacing: '-0.01em' }}>
            偵測到 2 筆成交 · 信心 96%
          </div>
          <p style={{ marginTop: 8, fontSize: 13, color: 'var(--iron)', lineHeight: 1.6 }}>
            04/28 14:02 · 解析時間 2.4s · 待你進入下一步確認
          </p>
        </div>
      </div>

      <div style={{ marginTop: 32, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn primary" onClick={onNext}>
          進入解析確認 →
        </button>
      </div>
    </div>
  )
}

function UploadCard({ kicker, title, body }) {
  return (
    <div
      style={{
        padding: 24,
        borderRadius: 12,
        border: '1px solid rgba(11,18,14,0.10)',
        background: 'var(--bone-soft)',
      }}
    >
      <Caps>{kicker}</Caps>
      <div className="serif" style={{ marginTop: 12, fontSize: 20, letterSpacing: '-0.01em' }}>
        {title}
      </div>
      <p style={{ marginTop: 10, fontSize: 13, color: 'var(--iron)', lineHeight: 1.6 }}>{body}</p>
    </div>
  )
}

function TradeParse({ onBack, onNext }) {
  const trades = [
    { date: '04/28', action: 'BUY', code: '3017', name: '奇鋐', qty: 1, price: 1905, conf: 99 },
    { date: '04/28', action: 'SELL', code: '3013', name: '晟銘電', qty: 10, price: 99, conf: 96 },
  ]
  return (
    <div>
      <Caps>解析結果 · 04/28 · 信心 96%</Caps>
      <div style={{ marginTop: 14, borderTop: '1px solid rgba(11,18,14,0.10)' }}>
        {trades.map((t, i) => (
          <div
            key={i}
            style={{
              display: 'grid',
              gridTemplateColumns: '64px 60px 1fr 80px 100px 60px',
              gap: 14,
              alignItems: 'center',
              padding: '18px 0',
              borderBottom: '1px solid rgba(11,18,14,0.06)',
            }}
          >
            <Caps>{t.date}</Caps>
            <span
              className="num"
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: t.action === 'BUY' ? 'var(--cta)' : 'var(--negative)',
              }}
            >
              {t.action}
            </span>
            <div>
              <div className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
                {t.code}
              </div>
              <div className="serif" style={{ marginTop: 2, fontSize: 16 }}>
                {t.name}
              </div>
            </div>
            <div className="num" style={{ fontSize: 14 }}>
              {t.qty} 張
            </div>
            <div className="num" style={{ fontSize: 14 }}>
              ${t.price}
            </div>
            <div className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
              {t.conf}%
            </div>
          </div>
        ))}
      </div>

      <div
        style={{ marginTop: 24, padding: 20, borderRadius: 8, background: 'rgba(11,18,14,0.04)' }}
      >
        <Caps>備註 · 可選</Caps>
        <textarea
          placeholder="這次進場 / 出場理由 · 為下次復盤留線索"
          style={{
            marginTop: 10,
            width: '100%',
            minHeight: 72,
            padding: 12,
            border: '1px solid rgba(11,18,14,0.10)',
            borderRadius: 6,
            background: 'var(--bone-soft)',
            fontFamily: 'inherit',
            fontSize: 14,
            lineHeight: 1.6,
            resize: 'vertical',
          }}
        />
      </div>

      <div style={{ marginTop: 24, display: 'flex', justifyContent: 'space-between' }}>
        <button className="btn ghost" onClick={onBack}>
          ← 退回上傳
        </button>
        <button className="btn primary" onClick={onNext}>
          看部位變動 →
        </button>
      </div>
    </div>
  )
}

function TradePreview({ onBack, onConfirm, disclaimer }) {
  return (
    <div>
      <Caps>部位變動預覽 · 套用後生效</Caps>
      <div
        style={{
          marginTop: 18,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 18,
        }}
      >
        <DiffCard
          code="3017"
          name="奇鋐"
          before="2 張 / 成本 1,400"
          after="3 張 / 成本 1,568"
          delta="+1 張"
          tone="add"
        />
        <DiffCard
          code="3013"
          name="晟銘電"
          before="29 張 / 成本 125.91"
          after="19 張 / 成本 125.91"
          delta="−10 張"
          tone="cut"
        />
      </div>

      <div
        style={{
          marginTop: 24,
          paddingTop: 18,
          borderTop: '1px solid rgba(11,18,14,0.10)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: 18,
        }}
      >
        <DCellLite label="新增筆數" value="2" />
        <DCellLite label="實現損益" value="−$269" sub="3013 部分出清" tone="neg" />
        <DCellLite label="新總部位" value="$1,012,452" sub="+$1,505" />
      </div>

      <div
        style={{
          marginTop: 28,
          padding: 18,
          borderRadius: 8,
          background: disclaimer ? 'rgba(236,102,45,0.06)' : 'rgba(60,60,60,0.06)',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <span
          style={{
            fontSize: 14,
            color: disclaimer ? 'var(--cta)' : 'var(--negative)',
            fontWeight: 700,
          }}
        >
          {disclaimer ? '✓' : '○'}
        </span>
        <div>
          <div style={{ fontSize: 13 }}>{disclaimer ? '已簽署使用聲明' : '尚未簽署使用聲明'}</div>
          <div style={{ fontSize: 12, color: 'var(--iron)' }}>
            {disclaimer ? '本季有效。下次自動跳過。' : '套用前需確認 — 點下一步會跳出聲明視窗。'}
          </div>
        </div>
      </div>

      <div style={{ marginTop: 24, display: 'flex', justifyContent: 'space-between' }}>
        <button className="btn ghost" onClick={onBack}>
          ← 退回解析
        </button>
        <button className="btn cta" onClick={onConfirm}>
          確認套用 →
        </button>
      </div>
    </div>
  )
}

function DiffCard({ code, name, before, after, delta, tone }) {
  const color = tone === 'add' ? 'var(--cta)' : 'var(--negative)'
  return (
    <div
      style={{
        padding: 20,
        borderRadius: 12,
        background: 'var(--bone-soft)',
        border: '1px solid rgba(11,18,14,0.08)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <Caps>{code}</Caps>
        <span className="serif" style={{ fontSize: 18 }}>
          {name}
        </span>
        <span className="num" style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700, color }}>
          {delta}
        </span>
      </div>
      <div style={{ marginTop: 14, fontSize: 12, color: 'var(--iron)' }} className="num">
        前：{before}
      </div>
      <div style={{ marginTop: 4, fontSize: 13 }} className="num">
        後：{after}
      </div>
    </div>
  )
}

function DCellLite({ label, value, sub, tone }) {
  return (
    <div>
      <Caps>{label}</Caps>
      <div className={'num display-md ' + (tone === 'neg' ? 'neg' : '')} style={{ marginTop: 6 }}>
        {value}
      </div>
      {sub && (
        <div style={{ marginTop: 4, fontSize: 12, color: 'var(--iron)' }} className="num">
          {sub}
        </div>
      )}
    </div>
  )
}

function TradeDone({ onReset }) {
  return (
    <div style={{ paddingTop: 32 }}>
      <div
        style={{
          padding: '40px 36px',
          borderRadius: 16,
          background: 'var(--ink)',
          color: 'var(--bone-soft)',
        }}
      >
        <Caps style={{ color: 'rgba(250,250,250,0.6)' }}>套用完成 · 04/28 14:08</Caps>
        <div
          className="serif"
          style={{
            marginTop: 14,
            fontSize: 'clamp(28px, 3vw, 40px)',
            lineHeight: 1.25,
            letterSpacing: '-0.02em',
          }}
        >
          2 筆已記入。
          <br />
          日誌與部位都同步好了。
        </div>
        <p style={{ marginTop: 14, fontSize: 13, color: 'rgba(250,250,250,0.6)', lineHeight: 1.6 }}>
          下次想看交易紀錄到「日誌」分頁。盤後 ritual 會自動把這 2 筆納入今日復盤。
        </p>
        <div style={{ marginTop: 24, display: 'flex', gap: 8 }}>
          <button className="btn cta">前往日誌</button>
          <button
            className="btn ghost"
            style={{ borderColor: 'rgba(250,250,250,0.2)', color: 'var(--bone-soft)' }}
            onClick={onReset}
          >
            再上傳一筆
          </button>
        </div>
      </div>
    </div>
  )
}

function DisclaimerModal({ onCancel, onAck }) {
  const [check, setCheck] = useState(false)
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(11,18,14,0.42)',
        backdropFilter: 'blur(6px)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 999,
        padding: 20,
      }}
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(560px, 100%)',
          background: 'var(--bone-soft)',
          borderRadius: 16,
          padding: '36px 36px 32px',
          boxShadow: '0 30px 80px rgba(11,18,14,0.30)',
        }}
      >
        <Caps>使用聲明 · 季度</Caps>
        <h3
          className="serif"
          style={{ margin: '14px 0 0', fontSize: 28, letterSpacing: '-0.015em', lineHeight: 1.25 }}
        >
          這套系統是復盤工具，
          <br />
          不是投資建議。
        </h3>
        <ul
          style={{
            marginTop: 18,
            paddingLeft: 18,
            fontSize: 14,
            lineHeight: 1.85,
            color: 'var(--ink-soft)',
          }}
        >
          <li>所有 AI 觀察都是基於你提供的成交紀錄做回顧</li>
          <li>內含的買 / 賣建議僅供參考，最終決策請自行判斷</li>
          <li>不保證準確度，過去命中率不代表未來表現</li>
          <li>本聲明每季簽一次（90 天），到期會再請你確認</li>
        </ul>
        <label
          style={{
            marginTop: 22,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            cursor: 'pointer',
            padding: '12px 14px',
            borderRadius: 8,
            background: check ? 'rgba(236,102,45,0.08)' : 'rgba(11,18,14,0.04)',
            transition: 'background 200ms',
          }}
        >
          <input
            type="checkbox"
            checked={check}
            onChange={(e) => setCheck(e.target.checked)}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: '#EC662D' }}
          />
          <span style={{ fontSize: 13 }}>我已閱讀並同意上述條款</span>
        </label>
        <div style={{ marginTop: 24, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn ghost" onClick={onCancel}>
            取消
          </button>
          <button
            className="btn cta"
            onClick={onAck}
            disabled={!check}
            style={{ opacity: check ? 1 : 0.4, pointerEvents: check ? 'auto' : 'none' }}
          >
            同意並套用
          </button>
        </div>
      </div>
    </div>
  )
}

// =============== /log ===============
const LOG_DATA = [
  {
    id: 'l1',
    date: '04/28',
    time: '14:08',
    action: 'BUY',
    code: '3017',
    name: '奇鋐',
    qty: 1,
    price: 1905,
    source: 'parse',
    memo: '法人連 5 日買超，加碼一張',
    amount: 1905,
  },
  {
    id: 'l2',
    date: '04/28',
    time: '14:08',
    action: 'SELL',
    code: '3013',
    name: '晟銘電',
    qty: 10,
    price: 99,
    source: 'parse',
    memo: '法說毛利下修，先出 1/3',
    amount: 990,
    realized: -269,
  },
  {
    id: 'l3',
    date: '04/24',
    time: '10:32',
    action: 'BUY',
    code: '8227',
    name: '巨有科技',
    qty: 5,
    price: 128,
    source: 'manual',
    memo: 'AI 題材回檔加碼',
    amount: 640,
  },
  {
    id: 'l4',
    date: '04/22',
    time: '13:45',
    action: 'BUY',
    code: '702157',
    name: '華星光元大58購',
    qty: 4000,
    price: 1.29,
    source: 'audit',
    memo: '主力進場那天跟到',
    amount: 5160,
  },
  {
    id: 'l5',
    date: '04/18',
    time: '09:12',
    action: 'BUY',
    code: '2308',
    name: '台達電',
    qty: 1,
    price: 1287.5,
    source: 'parse',
    memo: '電源股長線抱',
    amount: 1287.5,
  },
  {
    id: 'l6',
    date: '04/15',
    time: '11:24',
    action: 'SELL',
    code: '6770',
    name: '力積電',
    qty: 5,
    price: 71.7,
    source: 'manual',
    memo: '部分減碼',
    amount: 358.5,
    realized: 18,
  },
]

function PaneLog() {
  const [selected, setSelected] = useState('l2')
  const [filter, setFilter] = useState('all') // all / buy / sell
  const [query, setQuery] = useState('')

  const rows = useMemo(() => {
    let r = [...LOG_DATA]
    if (filter === 'buy') r = r.filter((x) => x.action === 'BUY')
    else if (filter === 'sell') r = r.filter((x) => x.action === 'SELL')
    if (query) r = r.filter((x) => x.code.includes(query) || x.name.includes(query))
    return r
  }, [filter, query])

  const sel = LOG_DATA.find((x) => x.id === selected)
  const realized = LOG_DATA.reduce((s, x) => s + (x.realized || 0), 0)

  return (
    <section style={{ paddingTop: 56, paddingBottom: 80 }}>
      <div className="shell">
        <SectionTitle
          kicker="交易日誌 · TradeLog · 6 筆"
          title="所有成交，一覽到底。"
          lead="本機紀錄 + 後台 audit 合併。每筆可查 memo、解析來源、套用後部位。"
        />

        {/* 統計列 */}
        <div
          style={{
            marginTop: 40,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: 18,
            paddingBottom: 24,
            borderBottom: '1px solid rgba(11,18,14,0.08)',
          }}
        >
          <DCellLite label="今年總筆數" value="48" />
          <DCellLite label="本月" value="12" sub="比上月 +3" />
          <DCellLite
            label="累積實現損益"
            value={realized >= 0 ? '+$' + realized : '−$' + Math.abs(realized)}
            tone={realized < 0 ? 'neg' : ''}
          />
          <DCellLite label="後台同步" value="✓ 即時" sub="audit 04/28 14:08" />
        </div>

        {/* Filter + search */}
        <div
          style={{
            marginTop: 24,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div className="tabs">
            {[
              ['all', '全部'],
              ['buy', '買 4'],
              ['sell', '賣 2'],
            ].map(([k, l]) => (
              <button
                key={k}
                className={'tab ' + (filter === k ? 'active' : '')}
                onClick={() => setFilter(k)}
              >
                {l}
              </button>
            ))}
          </div>
          <input
            placeholder="搜尋代號 / 名稱"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              padding: '8px 14px',
              border: '1px solid rgba(11,18,14,0.15)',
              borderRadius: 999,
              fontSize: 13,
              fontFamily: 'inherit',
              background: 'transparent',
              minWidth: 160,
            }}
          />
        </div>

        {/* 列表 + 詳情 */}
        <div
          style={{
            marginTop: 24,
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)',
            gap: 28,
          }}
          className="log-grid"
        >
          <div style={{ borderTop: '1px solid rgba(11,18,14,0.08)' }}>
            {rows.map((r) => (
              <LogRow
                key={r.id}
                r={r}
                active={selected === r.id}
                onClick={() => setSelected(r.id)}
              />
            ))}
            {rows.length === 0 && (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--iron)', fontSize: 14 }}>
                篩出來是空的，換個關鍵字試試。
              </div>
            )}
          </div>

          <aside
            style={{
              position: 'sticky',
              top: 80,
              alignSelf: 'flex-start',
              padding: 24,
              borderRadius: 12,
              background: 'var(--surface)',
              border: '1px solid rgba(11,18,14,0.06)',
            }}
          >
            {sel ? (
              <LogDetail r={sel} />
            ) : (
              <div style={{ color: 'var(--iron)', fontSize: 14 }}>選一筆看詳情</div>
            )}
          </aside>
        </div>
      </div>
    </section>
  )
}

function LogRow({ r, active, onClick }) {
  const buy = r.action === 'BUY'
  return (
    <div
      onClick={onClick}
      style={{
        display: 'grid',
        gridTemplateColumns: '8px 60px 50px 1fr auto auto',
        gap: 14,
        alignItems: 'center',
        padding: '16px 12px',
        borderBottom: '1px solid rgba(11,18,14,0.06)',
        cursor: 'pointer',
        transition: 'background 180ms',
        background: active ? 'rgba(236,102,45,0.06)' : 'transparent',
      }}
    >
      <span
        style={{
          width: 4,
          height: 24,
          borderRadius: 2,
          background: active ? 'var(--cta)' : 'transparent',
        }}
      />
      <Caps>{r.date}</Caps>
      <span
        className="num"
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: buy ? 'var(--cta)' : 'var(--negative)',
          letterSpacing: '0.05em',
        }}
      >
        {r.action}
      </span>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <span className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
            {r.code}
          </span>
          <span className="serif" style={{ fontSize: 16 }}>
            {r.name}
          </span>
        </div>
        <div
          style={{
            marginTop: 2,
            fontSize: 12,
            color: 'var(--iron)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {r.memo}
        </div>
      </div>
      <div className="num" style={{ fontSize: 13, textAlign: 'right' }}>
        {r.qty} × ${r.price}
      </div>
      <span className="chev" style={{ fontSize: 18, color: active ? 'var(--cta)' : 'var(--iron)' }}>
        ›
      </span>
    </div>
  )
}

function LogDetail({ r }) {
  const buy = r.action === 'BUY'
  return (
    <div>
      <Caps>單筆詳情</Caps>
      <div
        style={{
          marginTop: 12,
          display: 'flex',
          alignItems: 'baseline',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span
          className="num"
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: buy ? 'var(--cta)' : 'var(--negative)',
            padding: '2px 8px',
            borderRadius: 4,
            background: buy ? 'rgba(236,102,45,0.10)' : 'rgba(60,60,60,0.08)',
          }}
        >
          {r.action}
        </span>
        <span className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
          {r.code}
        </span>
      </div>
      <h4 className="serif" style={{ margin: '8px 0 0', fontSize: 24, letterSpacing: '-0.01em' }}>
        {r.name}
      </h4>
      <div className="num" style={{ marginTop: 4, fontSize: 12, color: 'var(--iron)' }}>
        {r.date} · {r.time}
      </div>

      <div
        style={{
          marginTop: 24,
          paddingTop: 18,
          borderTop: '1px solid rgba(11,18,14,0.08)',
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: 16,
        }}
      >
        <DCell label="股數" value={r.qty.toLocaleString()} />
        <DCell label="價格" value={'$' + r.price} />
        <DCell label="金額" value={'$' + r.amount.toLocaleString()} small />
        {r.realized != null && (
          <DCell
            label="實現損益"
            value={(r.realized >= 0 ? '+$' : '−$') + Math.abs(r.realized)}
            small
          />
        )}
      </div>

      <div style={{ marginTop: 24, paddingTop: 18, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
        <Caps>備註</Caps>
        <p
          className="serif"
          style={{ marginTop: 8, fontSize: 15, lineHeight: 1.7, color: 'var(--ink-soft)' }}
        >
          {r.memo}
        </p>
      </div>

      <div
        style={{ marginTop: 20, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
      >
        <Caps>來源</Caps>
        <span
          className="num"
          style={{
            fontSize: 11,
            padding: '3px 10px',
            borderRadius: 999,
            background:
              r.source === 'audit'
                ? 'rgba(11,18,14,0.08)'
                : r.source === 'parse'
                  ? 'rgba(236,102,45,0.10)'
                  : 'rgba(131,133,133,0.10)',
            color: r.source === 'parse' ? 'var(--cta)' : 'var(--ink-soft)',
            letterSpacing: '0.05em',
          }}
        >
          {r.source === 'audit' ? '後台 AUDIT' : r.source === 'parse' ? 'AI 解析' : '手動輸入'}
        </span>
      </div>
    </div>
  )
}

window.PaneTrade = PaneTrade
window.PaneLog = PaneLog
