// v2 Hero — Layer 1 · Zero-Click Awareness
function Hero() {
  const p = window.PORTFOLIO
  const today = useCountUp(p.todayPnl, 1100, [])
  const totalPnl = useCountUp(p.totalPnl, 1100, [])
  const health = useCountUp(p.health, 1100, [])

  const hostRef = useRef(null)
  const dotRef = useRef(null)
  useEffect(() => {
    const host = hostRef.current
    const dot = dotRef.current
    if (!host || !dot) return
    const onMove = (e) => {
      const r = host.getBoundingClientRect()
      dot.style.left = e.clientX - r.left + 'px'
      dot.style.top = e.clientY - r.top + 'px'
      dot.style.opacity = '1'
    }
    const onLeave = () => {
      dot.style.opacity = '0'
    }
    host.addEventListener('mousemove', onMove)
    host.addEventListener('mouseleave', onLeave)
    return () => {
      host.removeEventListener('mousemove', onMove)
      host.removeEventListener('mouseleave', onLeave)
    }
  }, [])

  return (
    <section
      ref={hostRef}
      className="spotlight-host"
      style={{ position: 'relative', paddingTop: 64, paddingBottom: 88, overflow: 'hidden' }}
    >
      <div className="sunburst" />
      <div ref={dotRef} className="spotlight-dot" />
      <div className="watermark bottom-right" aria-hidden="true">
        PORTFOLIO
      </div>
      <div className="shell" style={{ position: 'relative', zIndex: 2 }}>
        <div
          className="fade-up"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 16,
          }}
        >
          <Caps>持倉看板 · {window.PORTFOLIO.date}</Caps>
          <Caps style={{ color: 'var(--cta)' }}>● 資料剛剛更新 · {window.PORTFOLIO.time}</Caps>
        </div>

        <h1
          className="serif fade-up delay-1"
          style={{
            margin: '40px 0 0',
            fontSize: 'clamp(56px, 7.5vw, 104px)',
            lineHeight: 0.98,
            letterSpacing: '-0.04em',
            maxWidth: 920,
          }}
        >
          今天，你的部位
          <br />
          <span style={{ color: 'var(--cta)' }}>順風</span>，但有一檔該收手。
        </h1>

        {/* Hero number — today P&L 真的「大」起來，$ 縮為上標尺寸 */}
        <div
          className="fade-up delay-2"
          style={{
            marginTop: 56,
            display: 'flex',
            alignItems: 'flex-end',
            gap: 'clamp(16px, 3vw, 36px)',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <Caps>今日 P&L</Caps>
            <div className="num hero-num pos" style={{ marginTop: 10 }}>
              {fmtMoneyTSX(today, true)}
            </div>
            <div
              className="caps"
              style={{ marginTop: 14, color: 'var(--cta)', letterSpacing: '0.24em' }}
            >
              {fmtPct(p.todayPct)} · 較昨日收盤
            </div>
          </div>
        </div>

        {/* Pull quote — 網紅語錄，不是 chip + small text */}
        <p className="pullquote fade-up delay-3" style={{ marginTop: 56, maxWidth: 720 }}>
          看好利多剛兌現，主力沒收手。台達電、奇鋐、華通三檔權值補漲，你的部位在順風帶。
        </p>

        {/* Three KPI · 不是 card 而是 inline 排版 */}
        <div
          className="fade-up delay-4"
          style={{
            marginTop: 64,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 'clamp(20px, 3vw, 56px)',
            borderTop: '1px solid rgba(11,18,14,0.08)',
            paddingTop: 36,
          }}
        >
          <KpiInline
            label="總部位"
            value={fmtMoney(p.totalMarket)}
            sub="20 檔 · 個股 55% · 權證 42%"
          />
          <KpiInline
            label="累積 P&L"
            value={fmtMoney(p.totalPnl, true)}
            sub="11 賺 · 9 賠 · 勝率 55%"
            tone="pos"
          />
          <KpiInline
            label="健康度"
            value={`${Math.round(health)} / 100`}
            sub="分散度健康 · 權證集中"
          />
        </div>

        {/* Next action + warning · 兩行 inline，不是 card */}
        <div
          className="fade-up delay-5"
          style={{
            marginTop: 56,
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
            maxWidth: 720,
          }}
        >
          <NextLine
            kind="action"
            label="下一步"
            body="完成今日盤後復盤（3 步驟還剩 2 步 · 約 8 分鐘）"
          />
          <NextLine
            kind="warn"
            label="提醒"
            body="3013 晟銘電 觸發停損預警 -21.65% · 下方展開細節"
          />
          <div style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button className="btn primary lg">現在開始復盤 →</button>
            <button className="btn ghost lg">先看 3013 細節</button>
          </div>
        </div>
      </div>
    </section>
  )
}

function KpiInline({ label, value, sub, tone }) {
  return (
    <div>
      <Caps>{label}</Caps>
      <div className={'num display-lg ' + (tone === 'pos' ? 'pos' : '')} style={{ marginTop: 8 }}>
        {value}
      </div>
      <div style={{ marginTop: 8, fontSize: 12, color: 'var(--iron)' }}>{sub}</div>
    </div>
  )
}

function NextLine({ kind, label, body }) {
  const color = kind === 'warn' ? 'var(--cta-soft)' : 'var(--cta)'
  const symbol = kind === 'warn' ? '⚠' : '▸'
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 14,
        paddingTop: 18,
        borderTop: '1px solid rgba(11,18,14,0.06)',
      }}
    >
      <span style={{ color, fontSize: 18, flexShrink: 0, marginTop: 1, fontWeight: 700 }}>
        {symbol}
      </span>
      <div style={{ flex: 1 }}>
        <Caps style={{ color }}>{label}</Caps>
        <div style={{ marginTop: 6, fontSize: 16, lineHeight: 1.5, color: 'var(--ink)' }}>
          {body}
        </div>
      </div>
    </div>
  )
}

window.Hero = Hero
