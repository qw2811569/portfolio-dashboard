// v2 Holdings — Layer 2 list w/ accordion · Layer 3 drawer
function Holdings({ onOpen }) {
  const [filter, setFilter] = useState('all') // all / stock / warrant / etf / loss / win
  const [sort, setSort] = useState('pnl')
  const [openCode, setOpenCode] = useState('702157') // default expand the best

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

  return (
    <section style={{ paddingTop: 48 }}>
      <div className="shell">
        <SectionTitle
          kicker="持倉 · 20 檔 · 點哪行就展哪行"
          title="一行就是一檔。"
          lead="預設只展開最該看的一檔，其餘收起。不切頁、不跳轉，全部都在這一頁。"
        />

        {/* Filter bar — 不再「橘黃光譜」糊成一片，只用一個橘色當 active */}
        <div
          style={{
            marginTop: 40,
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
      </div>
    </section>
  )
}

function Row({ h, open, onToggle, onOpenDetail }) {
  const tone = h.pnl > 0 ? 'up' : h.pnl < 0 ? (h.signal === 'cut' ? 'warning' : 'down') : 'flat'
  const pnlClass = h.pnl > 0 ? 'pos' : h.pnl < 0 ? 'neg' : 'flat-c'
  const kindBadge = h.kind === 'warrant' ? '權證' : h.kind === 'etf' ? 'ETF' : '個股'
  const series = useMemo(() => window.sparkSeries(h.code, h.price, h.pct), [h.code, h.price, h.pct])

  return (
    <>
      <div className={'row ' + (open ? 'expanded' : '')} onClick={onToggle}>
        <div className={'bar ' + tone} />
        <div className="num" style={{ fontSize: 13, color: 'var(--iron)' }}>
          {h.code}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="serif" style={{ fontSize: 18, letterSpacing: '-0.005em' }}>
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
        <div className="row-spark" style={{ display: 'flex', alignItems: 'center' }}>
          <Sparkline series={series} positive={h.pnl >= 0} />
        </div>
        <div style={{ textAlign: 'right' }}>
          <div
            className={'num ' + pnlClass}
            style={{
              fontSize: 18,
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
        <div style={{ width: 40, textAlign: 'right' }}>
          <span className="chev">›</span>
        </div>
        <div />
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

function RowDetail({ h, onOpenDetail }) {
  const inRange = ((h.price - h.cost) / Math.max(h.cost, 0.01)) * 100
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
        <Caps>成本 vs 現價</Caps>
        <div style={{ marginTop: 14, position: 'relative', height: 52 }}>
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: 24,
              height: 2,
              background: 'var(--bone-deep)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: 24,
              height: 2,
              width: Math.min(50, Math.abs(inRange) * 0.5) + '%',
              background: inRange >= 0 ? 'var(--cta)' : 'var(--negative)',
              transform: inRange >= 0 ? 'none' : 'translateX(-100%)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: 18,
              width: 2,
              height: 14,
              background: 'var(--ink)',
              transform: 'translateX(-50%)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: 0,
              transform: 'translateX(-50%)',
              fontSize: 10,
              color: 'var(--iron)',
            }}
            className="caps"
          >
            成本
          </div>
          <div
            style={{ position: 'absolute', left: 0, top: 36, fontSize: 11, color: 'var(--iron)' }}
            className="num"
          >
            ${h.cost}
          </div>
          <div
            style={{ position: 'absolute', right: 0, top: 36, fontSize: 11, color: 'var(--iron)' }}
            className="num"
          >
            ${h.price}
          </div>
        </div>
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

window.Holdings = Holdings
