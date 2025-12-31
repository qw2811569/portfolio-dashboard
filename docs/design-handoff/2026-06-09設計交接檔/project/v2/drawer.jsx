// v2 Drawer (Layer 3) — 完整 HoldingDetailPane fields per handoff §3.4
function Drawer({ stock, onClose }) {
  const open = !!stock
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    if (open) document.body.classList.add('drawer-open')
    else document.body.classList.remove('drawer-open')
    return () => document.body.classList.remove('drawer-open')
  }, [open])

  return (
    <>
      <div className={'drawer-backdrop ' + (open ? 'open' : '')} onClick={onClose} />
      <aside className={'drawer ' + (open ? 'open' : '')}>
        {stock && <DrawerBody stock={stock} onClose={onClose} />}
      </aside>
    </>
  )
}

function DrawerBody({ stock, onClose }) {
  const weight = (stock.market / window.PORTFOLIO.totalMarket) * 100
  return (
    <div style={{ padding: '32px 36px 80px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Caps>持倉詳情 · HoldingDetailPane</Caps>
        <button
          onClick={onClose}
          className="btn ghost"
          style={{ padding: '6px 14px', fontSize: 12 }}
        >
          關閉 ESC
        </button>
      </div>

      {/* Identity */}
      <div style={{ marginTop: 28 }}>
        <div className="num" style={{ fontSize: 13, color: 'var(--iron)' }}>
          {stock.code}
        </div>
        <h2
          className="serif"
          style={{
            margin: '8px 0 0',
            fontSize: 'clamp(32px, 4vw, 48px)',
            letterSpacing: '-0.02em',
          }}
        >
          {stock.name}
        </h2>
        <div style={{ marginTop: 8, fontSize: 13, color: 'var(--iron)' }}>
          {stock.industry} ·{' '}
          {stock.kind === 'warrant' ? '權證' : stock.kind === 'etf' ? 'ETF' : '個股'}
        </div>
      </div>

      {/* Layer 1 · P&L hero */}
      <div style={{ marginTop: 40 }}>
        <Caps>P&L</Caps>
        <div
          className={'num ' + (stock.pnl >= 0 ? 'pos' : 'neg')}
          style={{
            fontSize: 'clamp(56px, 9vw, 96px)',
            marginTop: 8,
            lineHeight: 0.95,
            letterSpacing: '-0.04em',
          }}
        >
          {stock.pnl >= 0 ? '+' : '−'}${Math.abs(stock.pnl).toLocaleString()}
        </div>
        <div
          className={'num display-md ' + (stock.pnl >= 0 ? 'pos' : 'neg')}
          style={{ marginTop: 4 }}
        >
          {stock.pct >= 0 ? '+' : ''}
          {stock.pct.toFixed(2)}%
        </div>
      </div>

      {/* Position 4-grid */}
      <DSection caps="Position · 部位">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 24 }}>
          <DCell label="持有股數" value={stock.shares.toLocaleString()} />
          <DCell label="市值" value={'$' + stock.market.toLocaleString()} />
          <DCell label="成本" value={'$' + stock.cost} />
          <DCell label="現價" value={'$' + stock.price} />
        </div>
        <div style={{ marginTop: 18, fontSize: 12, color: 'var(--iron)' }} className="num">
          佔總部位 {weight.toFixed(1)}%
        </div>
      </DSection>

      {/* Thesis */}
      <DSection caps="Thesis · 買進論述">
        <p
          className="serif"
          style={{ fontSize: 17, lineHeight: 1.7, color: 'var(--ink-soft)', maxWidth: 580 }}
        >
          {(stock.code === '702157' &&
            '主力在 4/15 進場後價量同步推升，距到期 3.5 個月、價內度高。預期觸價 4.20 後分批兌現，停利點 3.80。') ||
            (stock.code === '3013' &&
              '7 月買進邏輯：IT 訂單回升 + 第三季產能滿載。但 4 月法說毛利下修，邏輯已脫鉤，今晚決策。') ||
            '尚未記下買進理由。建議今晚 ritual 補登，方便日後復盤判斷對錯。'}
        </p>
        <button className="btn ghost" style={{ marginTop: 14, fontSize: 12 }}>
          編輯論述 →
        </button>
      </DSection>

      {/* Pillar status — 三支柱 per §2.3 */}
      <DSection caps="Pillars · 三支柱">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: 18,
          }}
        >
          <Pillar
            label="事件"
            status={stock.code === '3013' ? 'risk' : 'ok'}
            note={stock.code === '3013' ? '法說毛利下修' : '無重大事件'}
          />
          <Pillar
            label="風險"
            status={stock.code === '3013' ? 'risk' : stock.pnl < 0 ? 'watch' : 'ok'}
            note={stock.code === '3013' ? '已觸停損 -21%' : stock.pnl < 0 ? '輕微回檔' : '可接受'}
          />
          <Pillar
            label="基本面"
            status={['3013', '4583'].includes(stock.code) ? 'watch' : 'ok'}
            note={['3013', '4583'].includes(stock.code) ? '需更新' : '近期已更新'}
          />
        </div>
      </DSection>

      {/* Valuation */}
      <DSection caps="Valuation · 估值">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 18 }}>
          <DCell
            label="券商均目標"
            value={
              stock.kind === 'warrant'
                ? '—'
                : stock.code === '3017'
                  ? '$2,150'
                  : stock.code === '2330'
                    ? '$1,180'
                    : '$' + Math.round(stock.price * 1.15)
            }
            small
          />
          <DCell label="距目標價" value={stock.kind === 'warrant' ? '—' : '+15%'} small />
          <DCell label="覆蓋家數" value={stock.kind === 'warrant' ? '0' : '8'} small />
        </div>
      </DSection>

      {/* Freshness */}
      <DSection caps="Freshness · 資料新鮮度">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <FreshChip label="收盤價" status="fresh" sub="13:31" />
          <FreshChip label="法人" status="fresh" sub="13:50" />
          <FreshChip
            label="基本面"
            status={['3013', '4583'].includes(stock.code) ? 'stale' : 'fresh'}
            sub={['3013', '4583'].includes(stock.code) ? '14 天前' : '昨日'}
          />
          <FreshChip
            label="目標價"
            status={stock.kind === 'warrant' ? 'missing' : 'fresh'}
            sub={stock.kind === 'warrant' ? '不適用' : '本週'}
          />
        </div>
      </DSection>

      {/* Recent daily mentions */}
      <DSection caps="Recent · 近 7 日 ritual 提及">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {(stock.code === '3013'
            ? [
                ['04/26 五', '已連 2 週站不上季線，建議停損'],
                ['04/24 三', '法說毛利下修，邏輯脫鉤'],
                ['04/22 一', '量縮綠 K，警示'],
              ]
            : stock.code === '702157'
              ? [
                  ['04/26 五', '主力沒收手，繼續抱'],
                  ['04/23 二', '量增 30%，站穩月線'],
                ]
              : [['04/26 五', '無特殊提及，列在順風帶']]
          ).map(([d, body]) => (
            <div
              key={d}
              style={{
                paddingTop: 12,
                borderTop: '1px solid rgba(11,18,14,0.06)',
                display: 'flex',
                gap: 14,
              }}
            >
              <Caps style={{ width: 80, flexShrink: 0 }}>{d}</Caps>
              <div style={{ fontSize: 14, color: 'var(--ink-soft)', lineHeight: 1.6 }}>{body}</div>
            </div>
          ))}
        </div>
      </DSection>

      {/* Institutional flow */}
      <DSection caps="Flow · 法人動向 · 5 日">
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 72 }}>
          {[2, -1, 3, 5, 4].map((v, i) => {
            const h = Math.abs(v) * 12
            const pos = v >= 0
            return (
              <div
                key={i}
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <div
                  style={{
                    height: pos ? h : 0,
                    background: 'var(--cta)',
                    width: '100%',
                    borderRadius: 2,
                  }}
                />
                <div style={{ height: 1, background: 'rgba(11,18,14,0.15)', width: '100%' }} />
                <div
                  style={{
                    height: pos ? 0 : h,
                    background: 'var(--negative)',
                    width: '100%',
                    borderRadius: 2,
                  }}
                />
              </div>
            )
          })}
        </div>
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--iron)' }} className="num">
          外資 5 日累計 +13 張
        </div>
      </DSection>

      {/* 產業新聞 · 精簡卡 B */}
      <StockNews stock={stock} />
    </div>
  )
}

function StockNews({ stock }) {
  const [open, setOpen] = React.useState(false)

  // 從 EVENTS 拿跟這檔有關的近 3 天事件
  const related = (window.EVENTS || [])
    .filter((e) => e.ticker === stock.code && e.dayOffset >= -1 && e.dayOffset <= 7)
    .sort((a, b) => a.dayOffset - b.dayOffset || a.time - b.time)
    .slice(0, 5)

  // impact → dot 樣式
  const dot = (impact) =>
    ({
      high: { symbol: '●', color: 'var(--cta)' },
      med: { symbol: '◎', color: 'var(--iron)' },
      low: { symbol: '○', color: 'var(--bone-deep)' },
    })[impact] || { symbol: '○', color: 'var(--bone-deep)' }

  const formatDay = (offset) => {
    if (offset === -1) return '昨日'
    if (offset === 0) return '今天'
    if (offset === 1) return '明天'
    return `+${offset}d`
  }

  const laneColor = (lane) => {
    const found = (window.EVENT_LANES || []).find((l) => l.code === lane)
    return found ? found.color : 'var(--iron)'
  }

  return (
    <DSection caps={`產業新聞 · ${related.length ? related.length + ' 則相關' : '近期無相關'}`}>
      {related.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--iron)', lineHeight: 1.6 }}>
          近 8 天無與 {stock.code} 直接相關的事件紀錄。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {(open ? related : related.slice(0, 3)).map((ev, i) => {
            const d = dot(ev.impact)
            const lc = laneColor(ev.lane)
            const isLast = i === (open ? related.length - 1 : Math.min(2, related.length - 1))
            return (
              <div
                key={ev.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '18px 56px 1fr',
                  gap: 12,
                  padding: '11px 0',
                  alignItems: 'flex-start',
                  borderBottom: isLast ? 'none' : '1px solid rgba(11,18,14,0.06)',
                }}
              >
                {/* impact dot */}
                <span style={{ color: d.color, fontSize: 11, paddingTop: 1 }}>{d.symbol}</span>
                {/* 天 + 時間 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span
                    style={{
                      fontFamily: 'IBM Plex Mono, monospace',
                      fontSize: 10,
                      color: lc,
                      letterSpacing: '0.04em',
                      fontWeight: 600,
                    }}
                  >
                    {formatDay(ev.dayOffset)}
                  </span>
                  <span className="num" style={{ fontSize: 9, color: 'var(--iron)' }}>
                    {String(Math.floor(ev.time)).padStart(2, '0')}:
                    {String(Math.round((ev.time % 1) * 60)).padStart(2, '0')}
                  </span>
                </div>
                {/* 標題 */}
                <div
                  style={{
                    fontSize: 13,
                    lineHeight: 1.5,
                    color: 'var(--ink)',
                    fontWeight: ev.impact === 'high' ? 600 : 500,
                  }}
                >
                  {ev.title}
                  <div style={{ marginTop: 2, fontSize: 10, color: 'var(--iron)' }}>
                    {ev.source}
                  </div>
                </div>
              </div>
            )
          })}

          {related.length > 3 && (
            <button
              onClick={() => setOpen((o) => !o)}
              style={{
                marginTop: 8,
                padding: '6px 0',
                border: 0,
                background: 'transparent',
                cursor: 'pointer',
                fontFamily: 'IBM Plex Mono, monospace',
                fontSize: 10,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: 'var(--cta)',
                textAlign: 'left',
              }}
            >
              {open ? '收起 ↑' : `顯示全部 ${related.length} 則 →`}
            </button>
          )}
        </div>
      )}
    </DSection>
  )
}

function DSection({ caps, children }) {
  return (
    <div style={{ marginTop: 40, paddingTop: 24, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
      <Caps>{caps}</Caps>
      <div style={{ marginTop: 16 }}>{children}</div>
    </div>
  )
}

function DCell({ label, value, small }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--iron)', letterSpacing: '0.05em' }} className="caps">
        {label}
      </div>
      <div className="num" style={{ marginTop: 6, fontSize: small ? 18 : 22 }}>
        {value}
      </div>
    </div>
  )
}

function Pillar({ label, status, note }) {
  const map = {
    ok: { color: 'var(--cta)', symbol: '●', text: 'OK' },
    watch: { color: 'var(--cta-soft)', symbol: '◐', text: 'WATCH' },
    risk: { color: 'var(--negative)', symbol: '◆', text: 'RISK' },
  }
  const m = map[status]
  return (
    <div style={{ paddingTop: 14, borderTop: '2px solid ' + m.color }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ color: m.color, fontSize: 12 }}>{m.symbol}</span>
        <Caps>{label}</Caps>
        <Caps style={{ marginLeft: 'auto', color: m.color }}>{m.text}</Caps>
      </div>
      <div style={{ marginTop: 8, fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.5 }}>
        {note}
      </div>
    </div>
  )
}

function FreshChip({ label, status, sub }) {
  const map = {
    fresh: { bg: 'rgba(236,102,45,0.10)', fg: 'var(--cta)', text: '最新' },
    stale: { bg: 'rgba(60,60,60,0.10)', fg: 'var(--negative)', text: '偏舊' },
    missing: { bg: 'rgba(11,18,14,0.06)', fg: 'var(--iron)', text: '待補' },
  }
  const m = map[status]
  return (
    <div
      style={{
        padding: '8px 14px',
        borderRadius: 8,
        background: m.bg,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Caps style={{ color: m.fg }}>{m.text}</Caps>
        <span style={{ fontSize: 12, color: 'var(--ink)' }}>{label}</span>
      </div>
      <div className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
        {sub}
      </div>
    </div>
  )
}

window.Drawer = Drawer

// ─────────────────── Event Drawer ───────────────────
function EventDrawer({ event, onClose }) {
  const open = !!event
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    if (open) document.body.classList.add('drawer-open')
    else document.body.classList.remove('drawer-open')
    return () => document.body.classList.remove('drawer-open')
  }, [open])

  return (
    <>
      <div className={'drawer-backdrop ' + (open ? 'open' : '')} onClick={onClose} />
      <aside className={'drawer ' + (open ? 'open' : '')}>
        <div className="drawer-handle" />
        {event && <EventDrawerBody event={event} onClose={onClose} />}
      </aside>
    </>
  )
}

function EventDrawerBody({ event, onClose }) {
  const lane = window.EVENT_LANES.find((l) => l.code === event.lane)
  const dayLab = (() => {
    const base = new Date('2026-04-28T00:00:00')
    base.setDate(base.getDate() + event.dayOffset)
    const w = ['日', '一', '二', '三', '四', '五', '六'][base.getDay()]
    return `${base.getFullYear()} / ${String(base.getMonth() + 1).padStart(2, '0')} / ${String(base.getDate()).padStart(2, '0')} · 週${w}`
  })()
  const formatTime = (t) => {
    const h = Math.floor(t)
    const m = Math.round((t - h) * 60)
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
  const isPast = event.dayOffset < 0 || (event.dayOffset === 0 && event.time < 13.6)

  // 連結到持倉
  const holding = event.ticker ? window.HOLDINGS.find((h) => h.code === event.ticker) : null

  return (
    <div style={{ padding: '32px 36px 80px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Caps>事件詳情 · EventPane</Caps>
        <button
          onClick={onClose}
          className="btn ghost"
          style={{ padding: '6px 14px', fontSize: 12 }}
        >
          關閉 ESC
        </button>
      </div>

      {/* Lane tag */}
      <div style={{ marginTop: 28, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 10, height: 10, borderRadius: 2, background: lane.color }} />
        <Caps style={{ color: lane.color }}>{lane.label}</Caps>
        {event.impact === 'high' && (
          <span
            style={{
              marginLeft: 'auto',
              fontSize: 10,
              fontWeight: 700,
              color: 'var(--cta)',
              letterSpacing: '0.08em',
            }}
          >
            ● HIGH IMPACT
          </span>
        )}
      </div>

      {/* Title */}
      <h2
        className="serif"
        style={{
          margin: '16px 0 0',
          fontSize: 'clamp(28px, 3.6vw, 40px)',
          lineHeight: 1.3,
          letterSpacing: '-0.015em',
        }}
      >
        {event.title}
      </h2>

      {/* Time + status */}
      <div
        style={{
          marginTop: 20,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 24,
          paddingTop: 20,
          borderTop: '1px solid rgba(11,18,14,0.08)',
        }}
      >
        <div>
          <Caps>日期</Caps>
          <div className="num" style={{ marginTop: 6, fontSize: 16 }}>
            {dayLab}
          </div>
        </div>
        <div>
          <Caps>時間</Caps>
          <div className="num" style={{ marginTop: 6, fontSize: 16 }}>
            {formatTime(event.time)}
          </div>
        </div>
        <div>
          <Caps>狀態</Caps>
          <div style={{ marginTop: 6, fontSize: 14, color: isPast ? 'var(--iron)' : 'var(--cta)' }}>
            {isPast ? '已發生' : '未發生'}
          </div>
        </div>
      </div>

      {/* Linked holding */}
      {holding && (
        <div
          style={{ marginTop: 32, padding: 20, background: 'rgba(11,18,14,0.04)', borderRadius: 8 }}
        >
          <Caps>對應持倉</Caps>
          <div
            style={{
              marginTop: 12,
              display: 'flex',
              alignItems: 'baseline',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <span className="num" style={{ fontSize: 13, color: 'var(--iron)' }}>
              {holding.code}
            </span>
            <span className="serif" style={{ fontSize: 22 }}>
              {holding.name}
            </span>
            <span
              className={'num ' + (holding.pct >= 0 ? 'pos' : 'neg')}
              style={{ marginLeft: 'auto', fontSize: 18 }}
            >
              {holding.pct >= 0 ? '+' : ''}
              {holding.pct.toFixed(2)}%
            </span>
          </div>
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--iron)' }}>
            {holding.industry} · 市值 ${holding.market.toLocaleString()} · 損益{' '}
            {holding.pnl >= 0 ? '+' : '−'}${Math.abs(holding.pnl).toLocaleString()}
          </div>
        </div>
      )}

      {/* Source */}
      <div style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
        <Caps>資料來源</Caps>
        <div style={{ marginTop: 8, fontSize: 14, color: 'var(--ink-soft)' }}>{event.source}</div>
      </div>

      {/* Suggested action */}
      <div style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
        <Caps>建議動作</Caps>
        <p
          className="serif"
          style={{
            marginTop: 12,
            fontSize: 16,
            lineHeight: 1.7,
            color: 'var(--ink-soft)',
            maxWidth: 560,
          }}
        >
          {event.lane === 'signal' && '今晚 ritual 確認觸發條件是否成立，記錄應對策略到日誌。'}
          {event.lane === 'earnings' &&
            '法說會前準備：覆盤買進論述、列出三個關鍵 Q&A 想聽到的答案。'}
          {event.lane === 'dividend' && '確認除息日、股利金額、是否參與。權證持有者注意調整。'}
          {event.lane === 'policy' && '事件可能觸發大盤情緒。檢查整體曝險、現金水位是否需要調整。'}
          {event.lane === 'institution' && '法人動向與你的判斷一致嗎？不一致時，問自己：誰錯了？'}
          {event.lane === 'industry' && '產業面影響可能滲透到多檔持倉。檢查有哪些受惠 / 受害標的。'}
          {event.lane === 'unlock' && '解禁時間點注意賣壓。短線可能有壓力，長線看公司基本面。'}
          {event.lane === 'news' && '單一新聞不足以改變部位。但若連續 3 條相關新聞，視為訊號。'}
        </p>
      </div>

      <div style={{ marginTop: 36, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {holding && <button className="btn cta">查看持倉詳情</button>}
        <button className="btn ghost">設提醒</button>
      </div>
    </div>
  )
}

window.EventDrawer = EventDrawer
