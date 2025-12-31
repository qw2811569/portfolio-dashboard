// v2 App shell — 5 tabs + device toggle (desktop / mobile)
//
// PR-1 of canonical visual acceptance charter (2026-05-08):
// `window.__designState` lets `scripts/capture-canonical-baselines.mjs`
// inject per-row state (which tab / which drawer / which device) before
// the canvas mounts, so visual gates can capture canonical baselines
// without UI click chains. See
// `docs/decisions/2026-05-08-canonical-visual-acceptance-charter.md`.
function App() {
  const initial = (typeof window !== 'undefined' && window.__designState) || {}
  const [tab, setTab] = useState(initial.tab || 'dashboard')
  const [prevTab, setPrevTab] = useState(initial.tab || 'dashboard')
  const [drawer, setDrawer] = useState(initial.drawer || null)
  const [eventDrawer, setEventDrawer] = useState(initial.eventDrawer || null)
  const [device, setDevice] = useState(initial.device || 'desktop') // desktop / mobile / both

  const tabs = [
    ['dashboard', '首頁'],
    ['holdings', '持倉'],
    ['daily', '收盤'],
    ['research', '研究'],
    ['news', '情報'],
    ['trade', '上傳'],
    ['log', '日誌'],
  ]

  const tabIndex = (k) => tabs.findIndex(([id]) => id === k)
  const switchTab = (k) => {
    setPrevTab(tab)
    setTab(k)
  }
  const direction = tabIndex(tab) >= tabIndex(prevTab) ? 'l' : 'r'
  const paneClass = device === 'desktop' ? 'pane-fade' : 'pane-slide-' + direction

  const renderPane = (frameKind) => {
    switch (tab) {
      case 'dashboard':
        return <PaneDashboard />
      case 'holdings':
        return <PaneHoldings onOpen={(h) => setDrawer(h)} />
      case 'daily':
        return <PaneDaily />
      case 'research':
        return <PaneResearch />
      case 'news':
        return <PaneNews device={frameKind} onOpenEvent={(e) => setEventDrawer(e)} />
      case 'trade':
        return <PaneTrade />
      case 'log':
        return <PaneLog />
      default:
        return null
    }
  }

  const Frame = ({ kind }) => (
    <div className={'frame frame-' + kind}>
      <header className="topbar">
        <div className="shell topbar-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 7,
                background: 'var(--ink)',
                color: 'var(--bone-soft)',
                display: 'grid',
                placeItems: 'center',
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: '0.05em',
                flexShrink: 0,
              }}
            >
              JCV
            </div>
            <div className="serif" style={{ fontSize: 15, whiteSpace: 'nowrap' }}>
              持倉看板
            </div>
            {kind === 'desktop' && <Caps style={{ marginLeft: 4 }}>v2</Caps>}
          </div>
          {kind === 'desktop' && (
            <div className="tabs">
              {tabs.map(([k, l]) => (
                <button
                  key={k}
                  className={'tab ' + (tab === k ? 'active' : '')}
                  onClick={() => switchTab(k)}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <main key={tab} className={paneClass}>
        {renderPane(kind)}
      </main>

      {kind === 'mobile' && (
        <nav className="mobile-bottomnav">
          {tabs.map(([k, l]) => (
            <button
              key={k}
              className={'mtab ' + (tab === k ? 'active' : '')}
              onClick={() => switchTab(k)}
            >
              <span className="midot" />
              <span>{l}</span>
            </button>
          ))}
        </nav>
      )}

      <footer className="foot">
        <div
          className="shell"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Caps>v2 · Editorial Quiet</Caps>
          <div style={{ fontSize: 11, color: 'var(--iron)' }}>
            {window.PORTFOLIO.date} · {window.PORTFOLIO.time}
          </div>
        </div>
      </footer>
    </div>
  )

  return (
    <div>
      <DeviceToggle device={device} setDevice={setDevice} />
      <div className={'stage stage-' + device}>
        {(device === 'desktop' || device === 'both') && <Frame kind="desktop" />}
        {(device === 'mobile' || device === 'both') && <Frame kind="mobile" />}
      </div>
      <Drawer stock={drawer} onClose={() => setDrawer(null)} />
      <EventDrawer event={eventDrawer} onClose={() => setEventDrawer(null)} />
    </div>
  )
}

function DeviceToggle({ device, setDevice }) {
  return (
    <div
      style={{
        position: 'fixed',
        bottom: 20,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 100,
        display: 'flex',
        gap: 4,
        padding: 4,
        background: 'var(--ink)',
        borderRadius: 999,
        boxShadow: '0 12px 36px rgba(11,18,14,0.18)',
      }}
    >
      {[
        ['desktop', '桌機'],
        ['mobile', '手機'],
        ['both', '並排'],
      ].map(([k, l]) => (
        <button
          key={k}
          onClick={() => setDevice(k)}
          style={{
            padding: '8px 16px',
            borderRadius: 999,
            fontSize: 12,
            border: 0,
            cursor: 'pointer',
            fontFamily: 'inherit',
            background: device === k ? 'var(--cta)' : 'transparent',
            color: device === k ? 'var(--bone-soft)' : 'rgba(250,250,250,0.6)',
            transition: 'all 200ms',
          }}
        >
          {l}
        </button>
      ))}
    </div>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />)
