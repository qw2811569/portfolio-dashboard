// PDF 報告封面探索 · 兩個確定方向
const { useEffect } = React

const REPORT_DATA = {
  date: '2025 · 04 · 28',
  weekday: '週一',
  totalValue: '1,240,580',
  todayChange: '+7,560',
  todayPct: '+0.61',
  weatherEn: 'A Tailwind Day',
  contributors: [
    { ticker: '2330', name: '台積電', contribution: '+5,820', pct: '+1.42' },
    { ticker: '2454', name: '聯發科', contribution: '+1,240', pct: '+0.88' },
  ],
}

function App() {
  useEffect(() => {
    document.title = 'PDF 封面 · C / D 兩款'
  }, [])
  return (
    <DesignCanvas
      title="收盤分析報告 · 封面"
      subtitle="C 版書脊 / D 版超大 28 — 使用者輸出時可二選一"
    >
      <DCSection id="covers" title="兩款確定的封面方向">
        <DCArtboard id="c-cover" label="C 版 · 黑色窄高條書脊（穩重時尚）" width={595} height={842}>
          <Style04Cover data={REPORT_DATA} />
        </DCArtboard>
        <DCArtboard
          id="d-cover"
          label="D 版 · 超大 28 typographic poster（大膽時尚）"
          width={595}
          height={842}
        >
          <Style04ACover data={REPORT_DATA} />
        </DCArtboard>
      </DCSection>
    </DesignCanvas>
  )
}

const root = ReactDOM.createRoot(document.getElementById('root'))
root.render(<App />)
