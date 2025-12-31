// 依 abs(pnl) 相對最大值，決定一行的視覺權重層級
window.emphasisOf = function (h, maxAbs) {
  const ratio = maxAbs ? Math.abs(h.pnl) / maxAbs : 0
  if (ratio >= 0.35) return 'lead'
  if (ratio < 0.08) return 'muted'
  return 'normal'
}

// v2 Holdings — Layer 2 list w/ accordion · Layer 3 drawer
function Holdings({ onOpen, layout = 'uniform' }) {
  const rhythm = layout === 'rhythm'
  const [filter, setFilter] = useState('all') // all / stock / warrant / etf / loss / win
  const [sort, setSort] = useState('pnl')
  const [openCode, setOpenCode] = useState('702157') // default expand the best
  const [metric, setMetric] = useState('cumulative') // today | cumulative
  const [view, setView] = useState('spectrum') // spectrum | agate | list

  const rows = useMemo(() => {
    let r = [...window.HOLDINGS]
    if (filter === 'stock') r = r.filter((h) => h.kind === 'stock')
    else if (filter === 'warrant') r = r.filter((h) => h.kind === 'warrant')
    else if (filter === 'etf') r = r.filter((h) => h.kind === 'etf')
    else if (filter === 'loss') r = r.filter((h) => h.pnl < 0)
    else if (filter === 'win') r = r.filter((h) => h.pnl > 0)
    if (sort === 'pnl') r.sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
    else if (sort === 'pct') r.sort((a, b) => b.pct - a.pct)
    else if (sort === 'market') r.sort((a, b) => b.market - a.market)
    return r
  }, [filter, sort])

  const maxAbs = useMemo(() => Math.max(...window.HOLDINGS.map((h) => Math.abs(h.pnl))), [])

  const mval = (h) =>
    metric === 'today' ? { pct: h.todayPct, pnl: h.todayPnl } : { pct: h.pct, pnl: h.pnl }
  const net = window.HOLDINGS.reduce((s, h) => s + mval(h).pnl, 0)
  const wins = window.HOLDINGS.filter((h) => mval(h).pnl > 0).length
  const losses = window.HOLDINGS.filter((h) => mval(h).pnl < 0).length
  const dangerH = window.HOLDINGS.find((h) => h.signal === 'cut')

  return (
    <section style={{ paddingTop: 48 }}>
      <div className="shell">
        {/* 一眼狀態 · glance header */}
        <div
          className="fade-up"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            flexWrap: 'wrap',
            gap: 24,
          }}
        >
          <div>
            <Caps>持倉看板 · {window.PORTFOLIO.date.split(' · ')[0]}</Caps>
            <div
              className="serif glance-headline"
              style={{
                margin: '18px 0 0',
                fontSize: 'clamp(30px, 4vw, 48px)',
                letterSpacing: '-0.03em',
                lineHeight: 1.04,
              }}
            >
              {metric === 'today' ? '今日' : '累積'}
              {net >= 0 ? '順風' : '逆風'}，<span style={{ color: 'var(--cta)' }}>一檔</span>
              該收手。
            </div>
            <div style={{ marginTop: 12, fontSize: 14, color: 'var(--iron)' }}>
              {wins} 紅 {losses} 綠 · 只有 {dangerH.name} 觸發停損
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <Caps>{metric === 'today' ? '本日損益' : '未實現累積'}</Caps>
            <div
              className={'num glance-num ' + (net >= 0 ? 'pos' : 'neg')}
              style={{
                marginTop: 8,
                fontSize: 'clamp(34px, 4.6vw, 56px)',
                letterSpacing: '-0.03em',
                lineHeight: 1,
              }}
            >
              {net >= 0 ? '+' : '−'}
              <span style={{ fontSize: '0.5em', verticalAlign: '0.2em', opacity: 0.5 }}>$</span>
              {Math.abs(Math.round(net)).toLocaleString()}
            </div>
          </div>
        </div>

        {/* 形式切換 + 本日/累積 */}
        <div
          style={{
            marginTop: 34,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div className="tabs">
            {[
              ['spectrum', '光譜'],
              ['agate', '報紙'],
              ['list', '清單'],
            ].map(([k, l]) => (
              <button
                key={k}
                className={'tab ' + (view === k ? 'active' : '')}
                onClick={() => setView(k)}
              >
                {l}
              </button>
            ))}
          </div>
          {view !== 'list' && <MetricSeg metric={metric} setMetric={setMetric} />}
        </div>

        {view === 'spectrum' && <SpectrumApp metric={metric} onOpen={onOpen} />}
        {view === 'agate' && <AgateApp metric={metric} onOpen={onOpen} />}

        {view === 'list' && (
          <>
            {/* Filter bar */}
            <div
              style={{
                marginTop: 28,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 16,
                flexWrap: 'wrap',
              }}
            >
              <div className="tabs">
                {[
                  ['all', '全部 20'],
                  ['stock', '個股 16'],
                  ['warrant', '權證 3'],
                  ['etf', 'ETF 1'],
                  ['win', '賺 11'],
                  ['loss', '賠 8'],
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Caps>排序</Caps>
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  style={{
                    border: '1px solid rgba(11,18,14,0.15)',
                    background: 'transparent',
                    padding: '6px 12px',
                    borderRadius: 999,
                    fontSize: 13,
                    fontFamily: 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  <option value="pnl">P&L 絕對值</option>
                  <option value="pct">報酬率</option>
                  <option value="market">市值</option>
                </select>
              </div>
            </div>

            <div style={{ marginTop: 24, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
              {rows.map((h) => (
                <Row
                  key={h.code}
                  h={h}
                  open={openCode === h.code}
                  rhythm={rhythm}
                  emphasis={rhythm ? window.emphasisOf(h, maxAbs) : 'normal'}
                  onToggle={() => setOpenCode(openCode === h.code ? null : h.code)}
                  onOpenDetail={() => onOpen(h)}
                />
              ))}
            </div>

            <div
              style={{
                marginTop: 32,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 16,
              }}
            >
              <Caps>顯示 {rows.length} / 20 檔</Caps>
              <button className="btn ghost" onClick={() => setOpenCode(null)}>
                全部摺疊
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}

// ── 本日/累積 切換 ──
function MetricSeg({ metric, setMetric }) {
  return (
    <div
      style={{
        display: 'inline-flex',
        padding: 3,
        border: '1px solid rgba(11,18,14,0.14)',
        borderRadius: 999,
        gap: 2,
      }}
    >
      {[
        ['today', '本日'],
        ['cumulative', '累積'],
      ].map(([k, l]) => {
        const on = metric === k
        return (
          <button
            key={k}
            onClick={() => setMetric(k)}
            className="caps"
            style={{
              padding: '7px 16px',
              borderRadius: 999,
              border: 0,
              cursor: 'pointer',
              fontFamily: 'inherit',
              background: on ? 'var(--ink)' : 'transparent',
              color: on ? 'var(--bone-soft)' : 'var(--iron)',
              letterSpacing: '0.14em',
              fontSize: 10,
              transition: 'all .2s',
            }}
          >
            {l}
          </button>
        )
      })}
    </div>
  )
}

// ── A · 賺賠光譜（diverging comb，本日/累積，平滑 morph，點開抽屜）──
function SpectrumApp({ metric, onOpen }) {
  const [hov, setHov] = useState(null)
  const mv = (h) =>
    metric === 'today' ? { pct: h.todayPct, pnl: h.todayPnl } : { pct: h.pct, pnl: h.pnl }
  const items = [...window.HOLDINGS].sort((a, b) => mv(a).pct - mv(b).pct)
  const champ = window.HOLDINGS.reduce((a, b) => (mv(b).pnl > mv(a).pnl ? b : a))
  const danger = window.HOLDINGS.find((h) => h.signal === 'cut')
  const maxM = Math.max(...window.HOLDINGS.map((h) => h.market))
  const cap =
    metric === 'cumulative'
      ? 45
      : Math.max(...window.HOLDINGS.map((h) => Math.abs(h.todayPct))) * 1.08
  const half = 140
  return (
    <div style={{ position: 'relative', width: '100%', height: half * 2 + 76, marginTop: 44 }}>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: half,
          height: 1,
          background: 'rgba(11,18,14,0.14)',
        }}
      />
      <Caps style={{ position: 'absolute', left: 0, top: half + 8, fontSize: 9 }}>損益平衡</Caps>
      <Caps style={{ position: 'absolute', right: 0, top: 0, fontSize: 9, color: 'var(--iron)' }}>
        ↑ 賺
      </Caps>
      <Caps
        style={{ position: 'absolute', right: 0, bottom: 0, fontSize: 9, color: 'var(--iron)' }}
      >
        ↓ 賠
      </Caps>
      {items.map((h, i) => {
        const v = mv(h)
        const x = 3 + (i / (items.length - 1)) * 94
        const off = Math.abs(v.pct) > cap
        const len = Math.min(1, Math.abs(v.pct) / cap) * half * 0.9
        const up = v.pct >= 0
        const w = 3 + (Math.sqrt(h.market) / Math.sqrt(maxM)) * 8
        const isC = h === champ,
          isS = h === danger
        const col = isC
          ? 'var(--cta)'
          : isS
            ? '#0B120E'
            : up
              ? 'rgba(11,18,14,0.5)'
              : 'rgba(11,18,14,0.22)'
        const show = isC || isS || hov === h.code
        const align = x > 84 ? 'right' : x < 16 ? 'left' : 'center'
        return (
          <div
            key={h.code}
            onMouseEnter={() => setHov(h.code)}
            onMouseLeave={() => setHov(null)}
            onClick={() => onOpen(h)}
            style={{
              position: 'absolute',
              left: x + '%',
              top: 0,
              bottom: 0,
              width: 26,
              transform: 'translateX(-50%)',
              cursor: 'pointer',
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: '50%',
                marginLeft: -w / 2,
                top: up ? half - len : half,
                width: w,
                height: len,
                background: col,
                borderRadius: w,
                transition:
                  'top .45s cubic-bezier(.2,.7,.2,1), height .45s cubic-bezier(.2,.7,.2,1), background .25s',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: '50%',
                marginLeft: -3,
                top: (up ? half - len : half + len) - 3,
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: col,
                transition: 'top .45s cubic-bezier(.2,.7,.2,1)',
              }}
            />
            {show && (
              <div
                style={{
                  position: 'absolute',
                  left: '50%',
                  transform:
                    align === 'right'
                      ? 'translateX(-100%)'
                      : align === 'left'
                        ? 'none'
                        : 'translateX(-50%)',
                  top: up ? half - len - 42 : half + len + 12,
                  textAlign: align,
                  whiteSpace: 'nowrap',
                }}
              >
                <div className="serif" style={{ fontSize: 13, letterSpacing: '-0.005em' }}>
                  {h.name.length > 5 ? h.name.slice(0, 5) : h.name}
                  {isS && (
                    <span
                      className="caps"
                      style={{ color: 'var(--cta)', fontSize: 8, marginLeft: 4 }}
                    >
                      停損
                    </span>
                  )}
                </div>
                <div
                  className={'num ' + (isS ? '' : isC || up ? 'pos' : 'neg')}
                  style={{ fontSize: 12, color: isS ? 'var(--ink)' : undefined }}
                >
                  {v.pct >= 0 ? '+' : '−'}
                  {Math.abs(v.pct).toFixed(1)}%{off ? ' ↗' : ''}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ── E · 報紙金融版（兩欄 broadsheet，本日/累積，點 row 開抽屜）──
function AgateApp({ metric, onOpen }) {
  const mv = (h) =>
    metric === 'today' ? { pct: h.todayPct, pnl: h.todayPnl } : { pct: h.pct, pnl: h.pnl }
  const sorted = [...window.HOLDINGS].sort((a, b) => mv(b).pnl - mv(a).pnl)
  const half = Math.ceil(sorted.length / 2)
  const cols = [sorted.slice(0, half), sorted.slice(half)]
  const netP = window.HOLDINGS.reduce((s, h) => s + mv(h).pnl, 0)
  const Headr = () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '52px 1fr 78px 88px 60px',
        gap: 12,
        padding: '0 0 7px',
        borderBottom: '1.5px solid var(--ink)',
      }}
    >
      {['代碼', '名稱', '市值', '損益', '報酬'].map((c, i) => (
        <Caps key={i} style={{ fontSize: 9, textAlign: i >= 2 ? 'right' : 'left' }}>
          {c}
        </Caps>
      ))}
    </div>
  )
  const Rw = ({ h }) => {
    const v = mv(h),
      pos = v.pnl >= 0,
      isS = h === danger0
    return (
      <div
        onClick={() => onOpen(h)}
        style={{
          display: 'grid',
          gridTemplateColumns: '52px 1fr 78px 88px 60px',
          gap: 12,
          padding: '9px 0',
          borderBottom: '1px solid rgba(11,18,14,0.07)',
          alignItems: 'baseline',
          cursor: 'pointer',
        }}
      >
        <span className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
          {h.code}
        </span>
        <span
          className="serif"
          style={{
            fontSize: 15,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {h.name}
          {isS && (
            <span className="caps" style={{ color: 'var(--cta)', fontSize: 8, marginLeft: 5 }}>
              停損
            </span>
          )}
        </span>
        <span
          className="num"
          style={{ fontSize: 13, textAlign: 'right', color: 'var(--ink-soft)' }}
        >
          {Math.round(h.market).toLocaleString()}
        </span>
        <span
          className={'num ' + (pos ? 'pos' : 'neg')}
          style={{ fontSize: 13, textAlign: 'right' }}
        >
          {pos ? '+' : '−'}
          {Math.abs(Math.round(v.pnl)).toLocaleString()}
        </span>
        <span
          className={'num ' + (pos ? 'pos' : 'neg')}
          style={{ fontSize: 13, textAlign: 'right' }}
        >
          {pos ? '+' : '−'}
          {Math.abs(v.pct).toFixed(1)}
        </span>
      </div>
    )
  }
  const danger0 = window.HOLDINGS.find((h) => h.signal === 'cut')
  return (
    <div style={{ marginTop: 36 }}>
      <div
        style={{ display: 'grid', gridTemplateColumns: '1fr 1px 1fr', gap: 32 }}
        className="agate-cols"
      >
        <div>
          {Headr()}
          {cols[0].map((h) => (
            <Rw key={h.code} h={h} />
          ))}
        </div>
        <div style={{ background: 'rgba(11,18,14,0.14)' }} />
        <div>
          {Headr()}
          {cols[1].map((h) => (
            <Rw key={h.code} h={h} />
          ))}
        </div>
      </div>
      <div
        style={{
          marginTop: 22,
          paddingTop: 12,
          borderTop: '1.5px solid var(--ink)',
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'baseline',
          gap: 40,
        }}
      >
        <div style={{ textAlign: 'right' }}>
          <Caps>合計市值</Caps>
          <div className="num" style={{ fontSize: 18, marginTop: 4 }}>
            ${Math.round(window.PORTFOLIO.totalMarket).toLocaleString()}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <Caps>{metric === 'today' ? '本日損益' : '合計損益'}</Caps>
          <div
            className={'num ' + (netP >= 0 ? 'pos' : 'neg')}
            style={{ fontSize: 22, marginTop: 4 }}
          >
            {netP >= 0 ? '+' : '−'}${Math.abs(Math.round(netP)).toLocaleString()}
          </div>
        </div>
      </div>
    </div>
  )
}

function Row({ h, open, onToggle, onOpenDetail, rhythm = false, emphasis = 'normal' }) {
  const tone = h.pnl > 0 ? 'up' : h.pnl < 0 ? (h.signal === 'cut' ? 'warning' : 'down') : 'flat'
  const pnlClass = h.pnl > 0 ? 'pos' : h.pnl < 0 ? 'neg' : 'flat-c'
  const kindBadge = h.kind === 'warrant' ? '權證' : h.kind === 'etf' ? 'ETF' : '個股'
  const series = useMemo(() => window.sparkSeries(h.code, h.price, h.pct), [h.code, h.price, h.pct])

  // 有節奏版：依層級調整字級 / 透明度，讓主角放大、尾段壓低
  const lead = rhythm && emphasis === 'lead'
  const muted = rhythm && emphasis === 'muted'
  const nameSize = lead ? 22 : muted ? 15 : 18
  const pnlSize = lead ? 24 : muted ? 15 : 18
  const rowOpacity = muted ? 0.62 : 1
  const rowPad = lead ? '24px 8px' : muted ? '13px 8px' : '18px 8px'

  return (
    <>
      <div
        className={'row ' + (open ? 'expanded' : '')}
        onClick={onToggle}
        style={rhythm ? { opacity: rowOpacity, padding: rowPad } : undefined}
      >
        <div
          className={'bar ' + tone}
          style={lead ? { height: 48 } : muted ? { height: 26 } : undefined}
        />
        <div className="num" style={{ fontSize: 13, color: 'var(--iron)' }}>
          {h.code}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="serif" style={{ fontSize: nameSize, letterSpacing: '-0.005em' }}>
              {h.name}
            </span>
            <span className="caps industry" style={{ fontSize: 10, color: 'var(--iron)' }}>
              {kindBadge} · {h.industry}
            </span>
            {h.tag && (
              <span
                style={{
                  fontSize: 10,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: h.signal === 'cut' ? 'var(--negative)' : 'var(--cta)',
                  color: 'var(--bone-soft)',
                  letterSpacing: '0.05em',
                }}
              >
                {h.tag}
              </span>
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 12, color: 'var(--iron)' }} className="num">
            {h.shares.toLocaleString()} 股 · 成本 {h.cost} · 現價 {h.price}
          </div>
        </div>
        <div
          className="row-spark"
          style={{ display: 'flex', alignItems: 'center', opacity: muted ? 0.7 : 1 }}
        >
          <Sparkline series={series} positive={h.pnl >= 0} />
        </div>
        <div style={{ textAlign: 'right' }}>
          <div
            className={'num ' + pnlClass}
            style={{
              fontSize: pnlSize,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 8,
            }}
          >
            <span className="row-spark-mobile" style={{ display: 'none' }}>
              <Sparkline series={series} positive={h.pnl >= 0} mini />
            </span>
            <span>
              {h.pnl >= 0 ? '+' : '−'}
              <span
                className="sym"
                style={{
                  fontSize: '0.7em',
                  verticalAlign: '0.1em',
                  opacity: 0.55,
                  marginRight: '0.05em',
                }}
              >
                $
              </span>
              {Math.abs(h.pnl).toLocaleString()}
            </span>
          </div>
          <div className={'num ' + pnlClass} style={{ fontSize: 12, opacity: 0.8 }}>
            {h.pct >= 0 ? '+' : ''}
            {h.pct.toFixed(2)}%
          </div>
        </div>
        <div className="row-chev-cell" style={{ textAlign: 'right' }}>
          <span className="chev">›</span>
        </div>
      </div>

      <div className="acc" aria-hidden={!open}>
        <div className="acc-inner">
          <div className="acc-pad">
            <RowDetail h={h} onOpenDetail={onOpenDetail} />
          </div>
        </div>
      </div>
    </>
  )
}

function PriceAxis({ h }) {
  // 4 點座標：52w低 · 成本 · 現價 · 目標
  // 目標價：若無法人目標，用 cost * 1.15 做估算
  const low52 = +(h.cost * 0.75).toFixed(0) // 模擬 52 週低（cost * 0.75）
  const target = h.kind === 'warrant' ? null : +(h.price * 1.13).toFixed(0)
  const pts = [low52, h.cost, h.price, target].filter(Boolean)
  const min = pts[0]
  const max = pts[pts.length - 1]
  const range = max - min || 1
  const pct = (v) => ((v - min) / range) * 100

  const isAboveCost = h.price >= h.cost

  const costPos = pct(h.cost)
  const targetPos = target ? pct(target) : null
  const pricePos = pct(h.price)
  // Auto-anchor labels near the track edges so they don't overflow the
  // accordion column on narrow viewports (mobile clips $3.62 → "$3.").
  const priceAlign = pricePos >= 92 ? 'right' : pricePos <= 8 ? 'left' : 'center'
  const priceTransform =
    priceAlign === 'right'
      ? 'translateX(-100%)'
      : priceAlign === 'left'
        ? 'none'
        : 'translateX(-50%)'
  // when cost % and target % are within 14 percentage points, target label
  // collides with cost label. Drop the target text label (keep tick + bottom
  // range marker $XXX which already conveys the value).
  const targetTooCloseToCost = targetPos !== null && Math.abs(targetPos - costPos) < 14

  const Label = ({ val, label, pos, align = 'center', highlight }) => (
    <div
      style={{
        position: 'absolute',
        left: pos + '%',
        transform:
          align === 'center'
            ? 'translateX(-50%)'
            : align === 'right'
              ? 'translateX(-100%)'
              : 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start',
        gap: 3,
        whiteSpace: 'nowrap',
      }}
    >
      <div
        style={{ fontSize: 10, color: highlight || 'var(--iron)', whiteSpace: 'nowrap' }}
        className="caps"
      >
        {label}
      </div>
      <div
        style={{
          width: 2,
          height: 14,
          background: highlight || 'var(--bone-deep)',
          alignSelf: 'center',
        }}
      />
    </div>
  )

  return (
    <div>
      <Caps>價格位置</Caps>
      <div style={{ marginTop: 18, position: 'relative', height: 72 }}>
        {/* 底部軌道：灰色全寬 */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 38,
            height: 2,
            background: 'var(--bone-deep)',
            borderRadius: 1,
          }}
        />

        {/* 成本→現價 填色段 */}
        {(() => {
          const x1 = pct(Math.min(h.cost, h.price))
          const x2 = pct(Math.max(h.cost, h.price))
          return (
            <div
              style={{
                position: 'absolute',
                left: x1 + '%',
                width: x2 - x1 + '%',
                top: 38,
                height: 2,
                background: isAboveCost ? 'var(--cta)' : 'var(--negative)',
                borderRadius: 1,
              }}
            />
          )
        })()}

        {/* 現價→目標 虛線段（橘色虛線） */}
        {target &&
          h.price < target &&
          (() => {
            const x1 = pct(h.price)
            const x2 = pct(target)
            return (
              <div
                style={{
                  position: 'absolute',
                  left: x1 + '%',
                  width: x2 - x1 + '%',
                  top: 38,
                  height: 2,
                  background: `repeating-linear-gradient(90deg, var(--cta) 0, var(--cta) 4px, transparent 4px, transparent 8px)`,
                  opacity: 0.45,
                }}
              />
            )
          })()}

        {/* 現價節點（大點） */}
        <div
          style={{
            position: 'absolute',
            left: pct(h.price) + '%',
            top: 32,
            width: 14,
            height: 14,
            borderRadius: '50%',
            background: isAboveCost ? 'var(--cta)' : 'var(--negative)',
            border: '2px solid white',
            transform: 'translateX(-50%)',
            boxShadow:
              '0 0 0 3px ' + (isAboveCost ? 'rgba(236,102,45,0.22)' : 'rgba(184,58,58,0.18)'),
            zIndex: 2,
          }}
        />

        {/* 52週低 */}
        <Label val={low52} label="52w低" pos={pct(low52)} align="left" />

        {/* 成本 */}
        <Label val={h.cost} label="成本" pos={pct(h.cost)} align="center" highlight="var(--ink)" />

        {/* 現價（下方） */}
        <div
          style={{
            position: 'absolute',
            left: pricePos + '%',
            top: 50,
            transform: priceTransform,
            fontSize: 12,
            color: isAboveCost ? 'var(--cta)' : 'var(--negative)',
            fontFamily: 'IBM Plex Mono, monospace',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          ${h.price}
        </div>

        {/* 目標價（若太靠近成本則只畫 tick，避免 label 重疊；下方 range 標籤仍顯示 $XXX） */}
        {target && !targetTooCloseToCost && (
          <Label val={target} label="目標" pos={pct(target)} align="right" highlight="var(--cta)" />
        )}
        {target && targetTooCloseToCost && (
          <div
            style={{
              position: 'absolute',
              left: pct(target) + '%',
              top: 24,
              transform: 'translateX(-100%)',
              width: 2,
              height: 14,
              background: 'var(--cta)',
            }}
          />
        )}

        {/* 底部標籤列 */}
        <div
          style={{
            position: 'absolute',
            top: 62,
            left: 0,
            right: 0,
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <div className="num" style={{ fontSize: 10, color: 'var(--iron)' }}>
            ${low52}
          </div>
          <div className="num" style={{ fontSize: 10, color: 'var(--iron)' }}>
            {target ? '$' + target : ''}
          </div>
        </div>
      </div>

      {/* 一行摘要 */}
      <div
        style={{
          marginTop: 6,
          fontSize: 12,
          color: isAboveCost ? 'var(--cta)' : 'var(--negative)',
        }}
        className="num"
      >
        {isAboveCost
          ? `+${((h.price / h.cost - 1) * 100).toFixed(1)}% 超過成本${target ? ` · 距目標 ${((target / h.price - 1) * 100).toFixed(1)}%` : ''}`
          : `${((h.price / h.cost - 1) * 100).toFixed(1)}% 低於成本`}
      </div>
    </div>
  )
}

function RowDetail({ h, onOpenDetail }) {
  const insightMap = {
    702157:
      '標的華星光本週站穩月線、量增 30%。權證價內度高，距到期 3.5 個月。主力剛進場那天你跟到，沒空軍壓力，抱緊處理。',
    3013: '連 3 日量縮綠 K，已跌破季線。你 7 月買進的「IT 訂單回升」邏輯已脫鉤。建議：今晚 ritual 確認停損點。',
  }
  const insight =
    insightMap[h.code] || '本檔目前沒有特殊訊號。展開可看法人動向與成本／市價落差，或進入詳情頁。'

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
        gap: 32,
        paddingTop: 6,
      }}
    >
      <div>
        <PriceAxis h={h} />
      </div>
      <div>
        <Caps>市值佔比</Caps>
        <div className="num display-md" style={{ marginTop: 8 }}>
          {((h.market / window.PORTFOLIO.totalMarket) * 100).toFixed(1)}
          <span style={{ fontSize: 14, color: 'var(--iron)' }}> %</span>
        </div>
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--iron)' }} className="num">
          市值 ${h.market.toLocaleString()}
        </div>
      </div>
      <div
        style={{ gridColumn: '1 / -1', paddingTop: 18, borderTop: '1px solid rgba(11,18,14,0.06)' }}
      >
        <Caps>AI 觀察 · 信心 88% · 已過 AccuracyGate</Caps>
        <p
          className="serif"
          style={{
            marginTop: 10,
            fontSize: 17,
            lineHeight: 1.65,
            color: 'var(--ink-soft)',
            maxWidth: 680,
          }}
        >
          {insight}
        </p>
        <div style={{ marginTop: 18, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={onOpenDetail}>
            展開完整詳情 →
          </button>
        </div>
      </div>
    </div>
  )
}

// 有節奏版 header — 彙總敘事 + 結構分布條（隨 filter 變動）
function HoldingsSummary({ rows, filter }) {
  const all = window.HOLDINGS
  const total = window.PORTFOLIO.totalMarket

  // ── 結構分布（永遠看全組合，不隨 filter 變）──
  const kindMkt = { stock: 0, warrant: 0, etf: 0 }
  all.forEach((h) => {
    kindMkt[h.kind] += h.market
  })
  const seg = [
    { key: 'stock', label: '個股', mkt: kindMkt.stock, color: 'var(--ink-soft)' },
    { key: 'warrant', label: '權證', mkt: kindMkt.warrant, color: 'var(--cta)' },
    { key: 'etf', label: 'ETF', mkt: kindMkt.etf, color: '#5A8C7B' },
  ]
  const top3 = [...all].sort((a, b) => b.market - a.market).slice(0, 3)
  const top3Pct = Math.round((top3.reduce((s, h) => s + h.market, 0) / total) * 100)
  const warrantPct = Math.round((kindMkt.warrant / total) * 100)

  // ── 敘事（看當前 filter 下的這群）──
  const wins = rows.filter((h) => h.pnl > 0)
  const losses = rows.filter((h) => h.pnl < 0)
  const topWin = wins.length ? wins.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null
  const topLoss = losses.length ? losses.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null
  const cut = rows.find((h) => h.signal === 'cut')
  const fmt = (n) => Math.abs(Math.round(n)).toLocaleString()

  const Win = ({ children }) => <span style={{ color: 'var(--cta)' }}>{children}</span>
  const Loss = ({ children }) => <span style={{ color: 'var(--ink)' }}>{children}</span>

  let narrative
  if (filter === 'win') {
    const sum = wins.reduce((s, h) => s + h.pnl, 0)
    narrative = (
      <>
        {wins.length} 檔翻紅，合計 <Win>+${fmt(sum)}</Win>。
        {topWin && (
          <>
            其中 <Win>{topWin.name}</Win> 一檔就扛 +${fmt(topWin.pnl)}。
          </>
        )}
      </>
    )
  } else if (filter === 'loss') {
    const sum = losses.reduce((s, h) => s + h.pnl, 0)
    narrative = (
      <>
        {losses.length} 檔翻綠，合計 <Loss>−${fmt(sum)}</Loss>。
        {cut ? (
          <>
            其中 <Loss>{cut.name}</Loss> 已觸發停損 {cut.pct.toFixed(1)}%，該收手。
          </>
        ) : (
          topLoss && (
            <>
              <Loss>{topLoss.name}</Loss> 拖最兇 −${fmt(topLoss.pnl)}。
            </>
          )
        )}
      </>
    )
  } else if (filter === 'warrant' || filter === 'stock' || filter === 'etf') {
    const s = seg.find((x) => x.key === filter)
    const pct = Math.round((s.mkt / total) * 100)
    narrative = (
      <>
        {s.label} {rows.length} 檔，市值 ${fmt(s.mkt)}，佔總部位 {pct}%。
        {topWin && (
          <>
            最會賺的是 <Win>{topWin.name}</Win> +${fmt(topWin.pnl)}。
          </>
        )}
      </>
    )
  } else {
    narrative = (
      <>
        {wins.length} 檔紅、{losses.length} 檔綠。
        {topWin && (
          <>
            <Win>{topWin.name}</Win> 扛最多 +${fmt(topWin.pnl)}
          </>
        )}
        {topLoss && (
          <>
            ，
            {cut && cut.code === topLoss.code ? (
              <>
                <Loss>{topLoss.name}</Loss> 觸發停損該收手
              </>
            ) : (
              <>
                <Loss>{topLoss.name}</Loss> 拖最兇 −${fmt(topLoss.pnl)}
              </>
            )}
          </>
        )}
        。
      </>
    )
  }

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Caps>
          持倉 · {all.length} 檔 · {window.PORTFOLIO.date.split(' · ')[0]}
        </Caps>
        {cut && filter === 'all' && <Caps style={{ color: 'var(--cta)' }}>● 1 檔觸發停損預警</Caps>}
      </div>

      {/* 敘事：中等 serif，補真資訊，不再是巨型廢話標題 */}
      <h2
        className="serif"
        style={{
          margin: '18px 0 0',
          fontSize: 'clamp(26px, 3.4vw, 40px)',
          lineHeight: 1.22,
          letterSpacing: '-0.025em',
          maxWidth: 880,
          textWrap: 'pretty',
          fontWeight: 800,
        }}
      >
        {narrative}
      </h2>

      {/* 結構分布條 */}
      <div style={{ marginTop: 34, maxWidth: 880 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            marginBottom: 12,
          }}
        >
          <Caps>部位結構 · 依市值</Caps>
          <Caps style={{ color: 'var(--iron)' }}>
            前 3 大佔 {top3Pct}%{warrantPct >= 30 ? ' · 權證集中度偏高' : ''}
          </Caps>
        </div>
        <div
          style={{
            display: 'flex',
            height: 10,
            borderRadius: 999,
            overflow: 'hidden',
            background: 'var(--bone)',
          }}
        >
          {seg
            .filter((s) => s.mkt > 0)
            .map((s, i) => (
              <div
                key={s.key}
                style={{
                  width: (s.mkt / total) * 100 + '%',
                  background: s.color,
                  borderRight: i < seg.length - 1 ? '1.5px solid var(--bone-soft)' : 'none',
                }}
              />
            ))}
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          {seg
            .filter((s) => s.mkt > 0)
            .map((s) => (
              <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 2,
                    background: s.color,
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{s.label}</span>
                <span className="num" style={{ fontSize: 13, color: 'var(--iron)' }}>
                  {Math.round((s.mkt / total) * 100)}%
                </span>
              </div>
            ))}
        </div>
      </div>
    </div>
  )
}

window.Holdings = Holdings
