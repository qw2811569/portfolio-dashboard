// v2 route panes — 持倉首頁(dashboard) / 持倉 / 收盤 / 研究 / 情報
function PaneDashboard() {
  return (
    <>
      <Hero />
      <div className="divider" />
      <section style={{ paddingBottom: 80 }}>
        <div className="shell">
          <SectionTitle kicker="本週 · 你做對了什麼" title="三件事，一句話。" />
          <div
            style={{
              marginTop: 40,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 32,
            }}
          >
            <RecapItem
              code="702157"
              name="華星光元大58購"
              pct="+157.66%"
              body="主力剛進場那天你跟到，沒空軍壓力。"
              tone="up"
            />
            <RecapItem
              code="3017"
              name="奇鋐"
              pct="+35.59%"
              body="你 1,400 進場，法人連 5 日買超站穩月線。"
              tone="up"
            />
            <RecapItem
              code="3013"
              name="晟銘電"
              pct="-21.65%"
              body="該收手了。連 2 週站不上季線，今晚 ritual 決。"
              tone="warn"
            />
          </div>
        </div>
      </section>
    </>
  )
}

function RecapItem({ code, name, pct, body, tone }) {
  const color = tone === 'warn' ? 'var(--cta-soft)' : 'var(--cta)'
  return (
    <div style={{ paddingTop: 24, borderTop: '2px solid ' + color }}>
      <div className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
        {code}
      </div>
      <div className="serif" style={{ marginTop: 4, fontSize: 22, letterSpacing: '-0.01em' }}>
        {name}
      </div>
      <div className="num" style={{ marginTop: 8, fontSize: 28, color }}>
        {pct}
      </div>
      <p style={{ marginTop: 14, fontSize: 14, lineHeight: 1.65, color: 'var(--ink-soft)' }}>
        {body}
      </p>
    </div>
  )
}

function PaneHoldings({ onOpen, layout }) {
  return <Holdings onOpen={onOpen} layout={layout} />
}

// === Daily · 三 state · per handoff §5.3/§15 不變式 #3 ===
function PaneDaily() {
  const [state, setState] = useState('ready') // waiting / partial / ready

  return (
    <section style={{ paddingTop: 64, paddingBottom: 80, position: 'relative' }}>
      <div className="sunburst" style={{ height: '60%' }} />
      <div className="shell" style={{ position: 'relative', zIndex: 2 }}>
        <SectionTitle
          kicker="收盤分析 · 每日 ritual · 約 8 分鐘"
          title={
            state === 'waiting'
              ? '等明早 08:30。'
              : state === 'partial'
                ? '資料已收齊。'
                : '盤後三步驟。'
          }
          lead={
            state === 'waiting'
              ? '今天還沒收盤，現在做沒意義。明早 08:30 後再回來。'
              : state === 'partial'
                ? '今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。'
                : '不是即時 feed，是每天一次的儀式。完成它，明天才看得清。'
          }
        />

        {/* state 切換器 — 純 demo · 真實 flow 由 dailyReportComposer 推導 */}
        <div
          style={{
            marginTop: 32,
            display: 'inline-flex',
            gap: 4,
            padding: 4,
            border: '1px solid rgba(11,18,14,0.10)',
            borderRadius: 999,
          }}
        >
          {[
            ['waiting', 'WAITING · 等收盤'],
            ['partial', 'PARTIAL · 補資料中'],
            ['ready', 'READY · 已分析'],
          ].map(([k, l]) => (
            <button
              key={k}
              onClick={() => setState(k)}
              className="num"
              style={{
                padding: '6px 14px',
                borderRadius: 999,
                fontSize: 11,
                letterSpacing: '0.05em',
                border: 0,
                cursor: 'pointer',
                fontFamily: 'inherit',
                background: state === k ? 'var(--ink)' : 'transparent',
                color: state === k ? 'var(--bone-soft)' : 'var(--iron)',
                transition: 'all 200ms',
              }}
            >
              {l}
            </button>
          ))}
        </div>

        {state === 'waiting' && <DailyWaiting />}
        {state === 'partial' && <DailyPartial />}
        {state === 'ready' && <DailyReady />}
      </div>
    </section>
  )
}

function DailyWaiting() {
  // 昨天 AI 預測 vs 今天實際
  const yClaims = [
    {
      code: '2330',
      name: '台積電',
      claim: '順風 · 主升段未走完',
      actual: '+3.20%',
      hit: true,
      cite: '收 1,045 · 站穩季線',
    },
    {
      code: '3017',
      name: '奇鋐',
      claim: '熱風險 · 不建議追價',
      actual: '+5.40%',
      hit: false,
      cite: '一日噴 5%，散戶湧入',
    },
    {
      code: '2891',
      name: '中信金',
      claim: '穩風 · 持續持有',
      actual: '+1.22%',
      hit: true,
      cite: '配息題材發酵中',
    },
    {
      code: '2454',
      name: '聯發科',
      claim: '逆風 · 留意停損',
      actual: '-2.71%',
      hit: true,
      cite: '外資賣超 14 億',
    },
    {
      code: '3013',
      name: '晟銘電',
      claim: '危險 · 建議停損',
      actual: '-3.10%',
      hit: true,
      cite: '已破停損線',
    },
  ]

  // 今天盤中值得明早看的事 — teaser，不展開
  const teasers = [
    { tag: '法人', body: '外資從上週連 3 賣轉買超 96 億', weight: '高' },
    { tag: '個股', body: '聯發科盤中跌破季線 1,080，下殺賣壓加重', weight: '中' },
    { tag: '個股', body: '奇鋐量放大 2.3 倍，融資餘額單日 +12%', weight: '中' },
  ]

  return (
    <div className="pane-fade">
      {/* 頂部 2 步驟 — 全 todo */}
      <div
        style={{
          marginTop: 40,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: 14,
          maxWidth: 720,
        }}
      >
        <Step n={1} title="等收盤資料" sub="14:30 後抓齊" state="todo" />
        <Step n={2} title="AI 拆解" sub="明早 08:30" state="todo" />
      </div>

      {/* 主視覺雙欄 — 左黑底 hero / 右倒數 + 持倉浮動 */}
      <div
        style={{
          marginTop: 24,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
          gap: 14,
          alignItems: 'stretch',
        }}
      >
        <div
          style={{
            padding: '32px 36px 36px',
            borderRadius: 14,
            background: 'var(--ink)',
            color: 'var(--bone-soft)',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--cta)' }} />
            <Caps style={{ color: 'rgba(250,250,250,0.55)' }}>WAITING · 4/28（二）13:42</Caps>
          </div>
          <h3
            className="serif"
            style={{
              margin: '20px 0 0',
              fontSize: 'clamp(32px, 3.4vw, 48px)',
              lineHeight: 1.18,
              letterSpacing: '-0.025em',
            }}
          >
            昨天的判斷，
            <br />
            <span style={{ color: 'var(--cta)' }}>4 / 5 中</span>。今天明早再驗。
          </h3>
          <p
            style={{
              marginTop: 18,
              fontSize: 14,
              color: 'rgba(250,250,250,0.65)',
              lineHeight: 1.7,
              maxWidth: 540,
            }}
          >
            盤還沒收，分析現在做沒意義。但你可以先看「昨天的 AI
            對不對」，再看「今天盤中發生了什麼」。
          </p>
        </div>

        <div
          style={{
            padding: '28px 28px 24px',
            borderRadius: 14,
            background: '#fff',
            border: '1px solid rgba(11,18,14,0.08)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <Caps>下次 ritual · 倒數</Caps>
            <div
              className="num"
              style={{
                marginTop: 10,
                fontSize: 'clamp(40px, 5vw, 64px)',
                lineHeight: 1,
                letterSpacing: '-0.04em',
                color: 'var(--ink)',
              }}
            >
              17:42:08
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--iron)' }}>
              4/29（三）08:30 · 約 17 小時
            </div>
          </div>
          <div
            style={{
              marginTop: 22,
              paddingTop: 16,
              borderTop: '1px solid rgba(11,18,14,0.06)',
              display: 'flex',
              gap: 24,
            }}
          >
            <div>
              <Caps>持倉浮動 · 盤中</Caps>
              <div
                className="num pos"
                style={{ marginTop: 6, fontSize: 22, letterSpacing: '-0.02em' }}
              >
                +12,840
              </div>
              <div className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
                +0.42%
              </div>
            </div>
            <div>
              <Caps>5 日命中率</Caps>
              <div
                className="num pos"
                style={{ marginTop: 6, fontSize: 22, letterSpacing: '-0.02em' }}
              >
                78%
              </div>
              <div className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
                4 / 5 天
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* === 昨天的 AI 判斷 vs 今天實際 === */}
      <div style={{ marginTop: 72 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Caps>昨天 AI 判斷 · 今日盤中驗證 · 4 / 5 中</Caps>
          <Caps style={{ color: 'var(--iron)' }}>13:42 · 距收盤 18 分</Caps>
        </div>
        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column' }}>
          {yClaims.map((y, i) => {
            const isPos = y.actual.startsWith('+')
            return (
              <div
                key={y.code}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '90px minmax(0, 1.4fr) minmax(0, 1.6fr) 90px 28px',
                  gap: 16,
                  alignItems: 'center',
                  padding: '16px 0',
                  borderTop: '1px solid rgba(11,18,14,0.06)',
                }}
              >
                <div>
                  <span className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
                    {y.code}
                  </span>
                  <div style={{ fontSize: 13, color: 'var(--ink)' }}>{y.name}</div>
                </div>
                <div
                  className="serif"
                  style={{ fontSize: 16, lineHeight: 1.4, color: 'var(--ink-soft)' }}
                >
                  {y.claim}
                </div>
                <div style={{ fontSize: 13, color: 'var(--iron)' }}>{y.cite}</div>
                <div
                  className={'num ' + (isPos ? 'pos' : 'neg')}
                  style={{ textAlign: 'right', fontSize: 18, letterSpacing: '-0.015em' }}
                >
                  {y.actual}
                </div>
                <div
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    display: 'grid',
                    placeItems: 'center',
                    background: y.hit ? 'var(--cta)' : 'transparent',
                    border: y.hit ? 'none' : '1px solid rgba(11,18,14,0.18)',
                    color: y.hit ? '#fff' : 'var(--iron)',
                    fontSize: 11,
                  }}
                >
                  {y.hit ? '✓' : '✗'}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* === 今天盤中 3 件值得明早看的事 === */}
      <div style={{ marginTop: 64 }}>
        <Caps>今天盤中 · 3 件值得明早看的事</Caps>
        <div
          style={{ marginTop: 20, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}
        >
          {teasers.map((t, i) => (
            <div
              key={i}
              style={{
                padding: '24px 24px 28px',
                borderRadius: 14,
                background: '#fff',
                border: '1px solid rgba(11,18,14,0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <Caps>{t.tag}</Caps>
                <span
                  className="num"
                  style={{
                    fontSize: 10,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: t.weight === '高' ? 'var(--cta)' : 'var(--bone)',
                    color: t.weight === '高' ? '#fff' : 'var(--ink-soft)',
                  }}
                >
                  {t.weight}
                </span>
              </div>
              <div
                className="serif"
                style={{
                  fontSize: 18,
                  lineHeight: 1.4,
                  letterSpacing: '-0.01em',
                  color: 'var(--ink)',
                }}
              >
                {t.body}
              </div>
              <div
                className="num"
                style={{ marginTop: 'auto', fontSize: 11, color: 'var(--iron)' }}
              >
                明早 AI 將展開
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* === pullquote === */}
      <p className="pullquote" style={{ marginTop: 64, maxWidth: 760 }}>
        每天一次的儀式，比一天看十次的 feed 更接近真相。<em>把今天剩下的時間留給生活</em>，明早
        08:30 再花 8 分鐘把昨天看清楚。
      </p>

      {/* 行動列 */}
      <div
        style={{
          marginTop: 40,
          paddingTop: 24,
          borderTop: '1px solid rgba(11,18,14,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div>
          <Caps>同時可做</Caps>
          <div className="serif" style={{ marginTop: 6, fontSize: 22, letterSpacing: '-0.01em' }}>
            把今天的成交補登好，明早 AI 直接吃。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn ghost">看完整昨日分析</button>
          <button className="btn ghost">歷史命中率</button>
          <button className="btn primary">補登今日成交 →</button>
        </div>
      </div>
    </div>
  )
}

function DailyPartial() {
  // 5 天 AI 課責 — 每天的判斷與驗證
  const accountability = [
    { date: '04/22', call: '建議減碼權證集中部位', result: '隔日權證 -8.2%', hit: true },
    { date: '04/23', call: '看好半導體權值反彈', result: '次日台積電 +2.4%', hit: true },
    { date: '04/24', call: '中信金穩風 · 續抱', result: '近 3 日 +2.8%', hit: true },
    { date: '04/25', call: '聯發科警示停損', result: '今日 -2.71% · 觸發', hit: true },
    { date: '04/28', call: '奇鋐熱風險 · 不追價', result: '今日仍 +5.4% · AI 判錯', hit: false },
  ]

  // 今日預覽 — teaser，不展開
  const previews = [
    { tag: '異常', body: '聯發科外資賣超連 3 日，量能反向放大', weight: '高' },
    { tag: '異常', body: '奇鋐融資餘額 24 小時跳增 12%', weight: '中' },
    { tag: '法人', body: '外資從連 3 賣轉買超 96 億', weight: '高' },
    { tag: '事件', body: '台積電法說預估上修 · 5/2 公布', weight: '中' },
    { tag: '個股', body: '3013 晟銘電破預設停損線 -21.65%', weight: '高' },
  ]

  const hitCount = accountability.filter((a) => a.hit).length

  return (
    <div className="pane-fade">
      {/* 頂部 2 步驟 */}
      <div
        style={{
          marginTop: 40,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: 14,
          maxWidth: 720,
        }}
      >
        <Step n={1} title="日報已產出" sub="13:36 · 2.4s" state="done" />
        <Step n={2} title="AI 分析" sub="待你開始" state="todo" />
      </div>

      {/* 主視覺雙欄 */}
      <div
        style={{
          marginTop: 24,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
          gap: 14,
          alignItems: 'stretch',
        }}
      >
        <div
          style={{
            padding: '32px 36px 36px',
            borderRadius: 14,
            background: 'var(--ink)',
            color: 'var(--bone-soft)',
            position: 'relative',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--cta)' }} />
              <Caps style={{ color: 'rgba(250,250,250,0.55)' }}>PARTIAL · 13:50 · 資料剛收齊</Caps>
            </div>
            <h3
              className="serif"
              style={{
                margin: '20px 0 0',
                fontSize: 'clamp(32px, 3.4vw, 48px)',
                lineHeight: 1.18,
                letterSpacing: '-0.025em',
              }}
            >
              本週 AI 命中 4 / 5。
              <br />
              今天 <span style={{ color: 'var(--cta)' }}>有 5 件事</span> 等你看。
            </h3>
            <p
              style={{
                marginTop: 18,
                fontSize: 14,
                color: 'rgba(250,250,250,0.65)',
                lineHeight: 1.7,
                maxWidth: 540,
              }}
            >
              AI 不會自己跑 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。
            </p>
          </div>
          <div style={{ marginTop: 28, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn cta">開始 AI 分析 →</button>
            <button
              className="btn ghost"
              style={{ borderColor: 'rgba(250,250,250,0.2)', color: 'var(--bone-soft)' }}
            >
              看部位再決定
            </button>
          </div>
        </div>

        {/* 右：今日 1-line 速覽 */}
        <div
          style={{
            padding: '28px 28px 24px',
            borderRadius: 14,
            background: '#fff',
            border: '1px solid rgba(11,18,14,0.08)',
          }}
        >
          <Caps>今日速覽 · 不分析，只給數字</Caps>
          <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column' }}>
            {[
              ['加權指數', '21,540', '+0.82%', 'pos'],
              ['外資買賣超', '+96.4 億', '連 3 賣轉買', 'pos'],
              ['你的今日浮動', '+18,420', '+0.61%', 'pos'],
              ['你的今日異常', '2 檔', '聯發科 / 3013', 'warn'],
            ].map((row, i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr auto auto',
                  gap: 12,
                  alignItems: 'baseline',
                  padding: '12px 0',
                  borderTop: i ? '1px solid rgba(11,18,14,0.06)' : 'none',
                }}
              >
                <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{row[0]}</span>
                <span
                  className="num"
                  style={{ fontSize: 18, color: 'var(--ink)', letterSpacing: '-0.01em' }}
                >
                  {row[1]}
                </span>
                <span
                  className={'num ' + (row[3] === 'pos' ? 'pos' : row[3] === 'warn' ? '' : 'neg')}
                  style={{ fontSize: 11, color: row[3] === 'warn' ? 'var(--cta-soft)' : undefined }}
                >
                  {row[2]}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* === AI 5 日課責 === */}
      <div style={{ marginTop: 72 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Caps>本週 AI 課責 · 5 日 · 4 中 1 錯</Caps>
          <Caps style={{ color: 'var(--cta)' }}>命中率 80% · 高於平均</Caps>
        </div>
        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column' }}>
          {accountability.map((a, i) => (
            <div
              key={a.date}
              style={{
                display: 'grid',
                gridTemplateColumns: '70px minmax(0, 1.4fr) minmax(0, 1.6fr) 28px',
                gap: 16,
                alignItems: 'center',
                padding: '16px 0',
                borderTop: '1px solid rgba(11,18,14,0.06)',
              }}
            >
              <span className="num" style={{ fontSize: 12, color: 'var(--iron)' }}>
                {a.date}
              </span>
              <div className="serif" style={{ fontSize: 16, lineHeight: 1.4, color: 'var(--ink)' }}>
                {a.call}
              </div>
              <div style={{ fontSize: 13, color: a.hit ? 'var(--ink-soft)' : 'var(--cta-soft)' }}>
                {a.result}
              </div>
              <div
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 999,
                  display: 'grid',
                  placeItems: 'center',
                  background: a.hit ? 'var(--cta)' : 'transparent',
                  border: a.hit ? 'none' : '1px solid var(--cta-soft)',
                  color: a.hit ? '#fff' : 'var(--cta-soft)',
                  fontSize: 11,
                }}
              >
                {a.hit ? '✓' : '✗'}
              </div>
            </div>
          ))}
        </div>
        <p
          style={{
            marginTop: 18,
            fontSize: 13,
            color: 'var(--iron)',
            lineHeight: 1.65,
            maxWidth: 640,
          }}
        >
          AI 不藏錯。4/28 把奇鋐判為熱風險不建議追價，但今天它仍噴 5.4% —
          這條會被記入下週的進化提案。
        </p>
      </div>

      {/* === 今日 AI 預備分析 5 件事 — teaser === */}
      <div style={{ marginTop: 64 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Caps>今天 AI 預備分析 · 5 件事</Caps>
          <Caps style={{ color: 'var(--iron)' }}>按下開始才會展開</Caps>
        </div>
        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column' }}>
          {previews.map((p, i) => (
            <div
              key={i}
              style={{
                display: 'grid',
                gridTemplateColumns: '40px 56px 1fr 60px',
                gap: 16,
                alignItems: 'center',
                padding: '14px 0',
                borderTop: '1px solid rgba(11,18,14,0.06)',
              }}
            >
              <span className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
                0{i + 1}
              </span>
              <Caps style={{ color: 'var(--iron)' }}>{p.tag}</Caps>
              <div
                className="serif"
                style={{ fontSize: 16, lineHeight: 1.45, color: 'var(--ink)' }}
              >
                {p.body}
              </div>
              <span
                className="num"
                style={{
                  fontSize: 10,
                  padding: '3px 10px',
                  borderRadius: 999,
                  textAlign: 'center',
                  background: p.weight === '高' ? 'var(--cta)' : 'var(--bone)',
                  color: p.weight === '高' ? '#fff' : 'var(--ink-soft)',
                }}
              >
                {p.weight}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* === 總體結論 === */}
      <div style={{ marginTop: 72 }}>
        <Caps>準備好了 · 預計 8 分鐘</Caps>
        <h3
          className="serif"
          style={{
            margin: '20px 0 0',
            fontSize: 'clamp(40px, 5vw, 72px)',
            lineHeight: 1.02,
            letterSpacing: '-0.035em',
            maxWidth: 980,
          }}
        >
          資料齊了，
          <br />
          <span style={{ color: 'var(--cta)' }}>剩下的</span> 是你的 8 分鐘。
        </h3>
        <p className="pullquote" style={{ marginTop: 36, maxWidth: 760 }}>
          收盤價、法人買賣、持股事件 — 13:50 全到齊。AI 已 standby，<em>等你下指令</em>
          。沒有自動跑這件事，因為這是儀式，不是通知。
        </p>
      </div>

      {/* 行動列 */}
      <div
        style={{
          marginTop: 48,
          paddingTop: 24,
          borderTop: '1px solid rgba(11,18,14,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div>
          <Caps>下一步</Caps>
          <div className="serif" style={{ marginTop: 6, fontSize: 22, letterSpacing: '-0.01em' }}>
            開始 AI 分析，約 8 分鐘看完今天。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn ghost">看昨天的分析</button>
          <button className="btn primary">開始 AI 分析 →</button>
        </div>
      </div>
    </div>
  )
}

function FreshRow({ label, status, sub }) {
  const isDone = status === 'done'
  const symbol = isDone ? '✓' : '○'
  const color = isDone ? 'var(--cta)' : 'var(--iron)'
  return (
    <div style={{ paddingTop: 18, borderTop: '1px solid rgba(11,18,14,0.08)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="num" style={{ color, fontSize: 14, fontWeight: 700 }}>
          {symbol}
        </span>
        <Caps>{label}</Caps>
      </div>
      <div
        className="num"
        style={{ marginTop: 8, fontSize: 18, color: isDone ? 'var(--ink)' : 'var(--iron)' }}
      >
        {sub}
      </div>
    </div>
  )
}

function DailyReady() {
  const myPicks = [
    {
      code: '2330',
      name: '台積電',
      pct: 3.2,
      weight: 28,
      signal: '順風 · 加碼有理',
      verdict: { kind: 'tail', word: '順風', tail: '，外資買超權值核心，主升段未走完。' },
      lead: 'AI 判讀為 <em>順風</em>。外資買超 96 億有 41% 集中在台積電一檔，季線站穩+5G 終端拉貨潮，主升段未走完 — 你 28% 的權重在這波是 alpha 來源，不必動。',
      kpis: [
        { lbl: '外資買超', val: '+39.4億', cls: 'pos', sub: '連 7 買' },
        { lbl: '法人目標', val: '$1,150', cls: '', sub: '中信投顧' },
        { lbl: '季線', val: '$967', cls: '', sub: '站穩 8 日' },
      ],
    },
    {
      code: '3017',
      name: '奇鋐',
      pct: 5.4,
      weight: 9,
      signal: '熱風險 · 觀察追價',
      verdict: { kind: 'tail', word: '熱', tail: '，散熱題材一日噴 5%，留意尾盤鎖定。' },
      lead: '散熱題材一日噴 <em>+5.4%</em>，AI 判定為熱風險訊號。融資增 12%、外資只買 0.8 億 — 散戶在追，這種波段你已賺一段，<em>不建議追價</em>，等回測 5 日線。',
      kpis: [
        { lbl: '融資餘額', val: '+12%', cls: '', sub: '本週' },
        { lbl: '外資買超', val: '+0.8億', cls: '', sub: '偏低' },
        { lbl: '建議停利', val: '$358', cls: '', sub: '提高至此' },
      ],
    },
    {
      code: '2891',
      name: '中信金',
      pct: 1.22,
      weight: 8,
      signal: '穩風 · 持續持有',
      verdict: { kind: 'tail', word: '穩', tail: '，金融股低 beta 防禦腳，續抱即可。' },
      lead: '盤整中緩漲 <em>+1.22%</em>，配息題材尚未發酵。AI 判定為穩風 — 這是部位裡的低 beta 腳，<em>不需動作</em>。',
      kpis: [
        { lbl: '殖利率', val: '5.8%', cls: '', sub: '高於同業' },
        { lbl: '除息月份', val: '六月', cls: '', sub: '還有 2 個月' },
        { lbl: '法人持股', val: '42%', cls: '', sub: '穩定' },
      ],
    },
    {
      code: '2454',
      name: '聯發科',
      pct: -2.71,
      weight: 11,
      signal: '逆風 · 檢查停損',
      verdict: { kind: 'tail', word: '逆風', tail: '，AI 觸發 -3% Gate，建議今晚審視部位。' },
      lead: '今天 <em>-2.71%</em>，外資賣超 14 億，是你今日最大拖累。AI 觸發 AccuracyGate（-3% threshold），建議今晚做一次部位檢查 — <em>不是叫你賣，是叫你想清楚為什麼還抱</em>。',
      kpis: [
        { lbl: '外資賣超', val: '-14.2億', cls: 'neg', sub: '連 3 賣' },
        { lbl: '季線支撐', val: '$1,098', cls: '', sub: '已破 5 日線' },
        { lbl: '停損距離', val: '-2.4%', cls: 'neg', sub: '$1,080' },
      ],
    },
    {
      code: '3013',
      name: '晟銘電',
      pct: -3.1,
      weight: 4,
      signal: '危險 · 已破停損',
      verdict: { kind: 'tail', word: '危險', tail: '，已破停損線 -21.65%，請今晚做決定。' },
      lead: '從成本累計 <em>-21.65%</em>，已破停損線。AI 不會幫你賣 — 但這檔留著的成本，是讓你錯過台積電加碼。<em>今晚請做一個決定</em>。',
      kpis: [
        { lbl: '累計虧損', val: '-21.65%', cls: 'neg', sub: '破停損線' },
        { lbl: '產業對比', val: '-8%', cls: 'neg', sub: '同業平均' },
        { lbl: '機會成本', val: '0.5%', cls: '', sub: '少加碼台積電' },
      ],
    },
  ]
  const maxAbs = Math.max(...myPicks.map((p) => Math.abs(p.pct)))

  const toneOf = (signal) =>
    signal.startsWith('順風')
      ? 'pos'
      : signal.startsWith('穩')
        ? 'neutral'
        : signal.startsWith('熱')
          ? 'warn'
          : signal.startsWith('逆風')
            ? 'warn'
            : 'neg'

  return (
    <div className="pane-fade">
      {/* 頂部 2 步驟 */}
      <div
        style={{
          marginTop: 40,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: 14,
          maxWidth: 720,
        }}
      >
        <Step n={1} title="日報已產出" sub="13:36 · 2.4s" state="done" />
        <Step n={2} title="分析中…" sub="AI 拆解 + 異常檢測" state="active" />
      </div>

      {/* 主視覺雙欄 */}
      <div
        style={{
          marginTop: 24,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
          gap: 14,
          alignItems: 'stretch',
        }}
      >
        {/* 左：黑底英雄重點 */}
        <div
          style={{
            padding: '32px 36px 36px',
            borderRadius: 14,
            background: 'var(--ink)',
            color: 'var(--bone-soft)',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--cta)' }} />
            <Caps style={{ color: 'rgba(250,250,250,0.55)' }}>AA · 今日重點 · 信心 88% (DD ✓)</Caps>
          </div>
          <h3
            className="serif"
            style={{
              margin: '20px 0 0',
              fontSize: 'clamp(32px, 3.4vw, 48px)',
              lineHeight: 1.18,
              letterSpacing: '-0.025em',
            }}
          >
            大盤站穩季線，
            <br />
            <span style={{ color: 'var(--cta)' }}>半導體權值股</span> 再度引領反彈。
          </h3>
          <p
            style={{
              marginTop: 18,
              fontSize: 14,
              color: 'rgba(250,250,250,0.65)',
              lineHeight: 1.7,
              maxWidth: 540,
            }}
          >
            外資買超 96 億，集中在台積電、聯電、世界先進。你的部位在這波是順風 —
            但建議檢查聯發科停損點。
          </p>
        </div>

        {/* 右：持倉今日表現 */}
        <div
          style={{
            padding: '28px 28px 24px',
            borderRadius: 14,
            background: '#fff',
            border: '1px solid rgba(11,18,14,0.08)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Caps>M · 你的持倉今日表現</Caps>
          </div>
          <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {myPicks.map((p) => {
              const w = (Math.abs(p.pct) / maxAbs) * 100
              const isPos = p.pct >= 0
              return (
                <div
                  key={p.code}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px 1fr 64px',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
                      {p.code}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--ink)' }}>{p.name}</span>
                  </div>
                  <div
                    style={{
                      position: 'relative',
                      height: 8,
                      background: 'var(--bone)',
                      borderRadius: 999,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        top: 0,
                        bottom: 0,
                        left: isPos ? 0 : 'auto',
                        right: isPos ? 'auto' : 0,
                        width: w + '%',
                        background: isPos ? 'var(--cta)' : 'var(--negative)',
                        borderRadius: 999,
                      }}
                    />
                  </div>
                  <span
                    className={'num ' + (isPos ? 'pos' : 'neg')}
                    style={{ textAlign: 'right', fontSize: 13 }}
                  >
                    {isPos ? '+' : ''}
                    {p.pct.toFixed(2)}%
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* === 總體結論 — hero 文案語言 === */}
      <div style={{ marginTop: 80 }}>
        <Caps>總體結論 · AccuracyGate ✓ · 信心 88%</Caps>
        <h3
          className="serif"
          style={{
            margin: '20px 0 0',
            fontSize: 'clamp(40px, 5vw, 72px)',
            lineHeight: 1.02,
            letterSpacing: '-0.035em',
            maxWidth: 980,
          }}
        >
          今天，半導體權值
          <br />
          <span style={{ color: 'var(--cta)' }}>幫你扛住</span>了一檔該賣的。
        </h3>
        <p className="pullquote" style={{ marginTop: 36, maxWidth: 760 }}>
          台積電、奇鋐、中信金順風推 5 檔權重；聯發科逆風扣 1 檔；3013 晟銘電破停損 — 淨效應
          +0.82%，但若 3013 沒破線，你今天會多賺 0.34%。明天起，<em>每多抱一天 3013，就少賺一份</em>
          。
        </p>
      </div>

      {/* === 個股逐檔分析 === */}
      <StockBreakdownSection myPicks={myPicks} toneOf={toneOf} />

      {/* 行動列 */}
      <div
        style={{
          marginTop: 56,
          paddingTop: 24,
          borderTop: '1px solid rgba(11,18,14,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div>
          <Caps>今日 ritual · 完成</Caps>
          <div className="serif" style={{ marginTop: 6, fontSize: 22, letterSpacing: '-0.01em' }}>
            帶一份今日報告走，明早 08:30 再見。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn ghost"
            onClick={() => window.open('daily-report-print.html', '_blank')}
          >
            預覽報告
          </button>
          <button
            className="btn primary"
            onClick={() => window.open('daily-report-print.html', '_blank')}
          >
            輸出今日 PDF →
          </button>
        </div>
      </div>
    </div>
  )
}

function StockBreakdownSection({ myPicks, toneOf }) {
  // filter: 'all' | 'alert' | 'pos' | 'neg'
  const [filter, setFilter] = useState('alert')
  const [expanded, setExpanded] = useState(false)

  // 為每檔計算 tone & 是否「平靜」
  const enriched = myPicks.map((p) => {
    const t = toneOf(p.signal)
    const isAlert = t === 'warn' || t === 'neg'
    const isPos = t === 'pos'
    return { ...p, tone: t, isAlert, isPos }
  })

  const filters = [
    { k: 'all', label: '全部', count: enriched.length },
    { k: 'alert', label: '今日異常', count: enriched.filter((p) => p.isAlert).length },
    { k: 'pos', label: '順風', count: enriched.filter((p) => p.isPos).length },
    { k: 'neg', label: '逆風', count: enriched.filter((p) => p.tone === 'neg').length },
  ]

  const matches = enriched.filter((p) => {
    if (filter === 'all') return true
    if (filter === 'alert') return p.isAlert
    if (filter === 'pos') return p.isPos
    if (filter === 'neg') return p.tone === 'neg'
    return true
  })
  const others = enriched.filter((p) => !matches.includes(p))

  return (
    <div style={{ marginTop: 64 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Caps>個股拆解 · {enriched.length} 檔 · 按 weight 排序</Caps>
        <Caps style={{ color: 'var(--iron)' }}>每檔約 30 秒</Caps>
      </div>

      {/* === Filter chips · editorial 風 === */}
      <div
        className="bd-filters"
        style={{ marginTop: 18, display: 'flex', flexWrap: 'wrap', gap: 6, paddingBottom: 4 }}
      >
        {filters.map((f) => {
          const active = filter === f.k
          return (
            <button
              key={f.k}
              onClick={() => setFilter(f.k)}
              className="num"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 14px',
                borderRadius: 999,
                fontSize: 12,
                letterSpacing: '0.04em',
                border: '1px solid ' + (active ? 'var(--ink)' : 'rgba(11,18,14,0.12)'),
                background: active ? 'var(--ink)' : 'transparent',
                color: active ? 'var(--bone-soft)' : 'var(--ink-soft)',
                cursor: 'pointer',
                fontFamily: 'inherit',
                transition: 'all 180ms',
              }}
            >
              <span style={{ fontWeight: 500 }}>{f.label}</span>
              <span
                style={{
                  fontSize: 10,
                  padding: '1px 6px',
                  borderRadius: 999,
                  minWidth: 18,
                  textAlign: 'center',
                  background: active ? 'rgba(250,250,250,0.16)' : 'rgba(11,18,14,0.06)',
                  color: active ? 'var(--bone-soft)' : 'var(--iron)',
                }}
              >
                {f.count}
              </span>
            </button>
          )
        })}
      </div>

      {/* === Matched 檔 — 完整 hero 卡 === */}
      <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column' }}>
        {matches.length === 0 ? (
          <div
            style={{
              padding: '40px 0',
              borderTop: '1px solid rgba(11,18,14,0.06)',
              borderBottom: '1px solid rgba(11,18,14,0.06)',
            }}
          >
            <p className="serif" style={{ fontSize: 18, color: 'var(--iron)', lineHeight: 1.5 }}>
              這個分類今天沒有異動 — 切換上方標籤看其他。
            </p>
          </div>
        ) : (
          matches.map((p, i) => (
            <StockBreakdown key={p.code} stock={p} index={enriched.indexOf(p) + 1} tone={p.tone} />
          ))
        )}
      </div>

      {/* === Others — 摺疊「平靜」區 === */}
      {others.length > 0 && (
        <div style={{ marginTop: 24 }}>
          {!expanded ? (
            <button
              onClick={() => setExpanded(true)}
              style={{
                width: '100%',
                textAlign: 'left',
                padding: '20px 24px',
                borderRadius: 14,
                border: '1px dashed rgba(11,18,14,0.18)',
                background: 'transparent',
                cursor: 'pointer',
                fontFamily: 'inherit',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 14,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <Caps>另外 {others.length} 檔</Caps>
                <div
                  className="serif"
                  style={{
                    marginTop: 6,
                    fontSize: 18,
                    lineHeight: 1.4,
                    color: 'var(--ink)',
                    letterSpacing: '-0.01em',
                  }}
                >
                  今天 <em style={{ color: 'var(--cta)', fontStyle: 'normal' }}>跟你預期一樣</em>
                  ，沒有異動。
                </div>
                <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {others.map((o) => (
                    <span
                      key={o.code}
                      className="num"
                      style={{ fontSize: 11, color: 'var(--iron)' }}
                    >
                      {o.code} {o.name}
                    </span>
                  ))}
                </div>
              </div>
              <span className="num" style={{ fontSize: 12, color: 'var(--cta)', flexShrink: 0 }}>
                展開全部 →
              </span>
            </button>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px 0',
                  borderTop: '1px solid rgba(11,18,14,0.06)',
                }}
              >
                <Caps>另外 {others.length} 檔 · 平靜</Caps>
                <button
                  onClick={() => setExpanded(false)}
                  className="num"
                  style={{
                    border: 0,
                    background: 'transparent',
                    fontSize: 11,
                    color: 'var(--iron)',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  收起 ↑
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {others.map((p) => (
                  <StockBreakdown
                    key={p.code}
                    stock={p}
                    index={enriched.indexOf(p) + 1}
                    tone={p.tone}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function StockBreakdown({ stock, index, tone }) {
  const borderColor =
    tone === 'pos' ? 'var(--cta)' : tone === 'neg' || tone === 'warn' ? 'var(--ink)' : 'var(--iron)'
  const verdictColor =
    tone === 'pos'
      ? 'var(--cta)'
      : tone === 'neg' || tone === 'warn'
        ? 'var(--ink-soft)'
        : 'var(--iron)'
  const isPos = stock.pct >= 0

  return (
    <div
      className="stock-bd-card"
      style={{
        display: 'grid',
        gridTemplateColumns: '210px 1fr',
        gap: 48,
        padding: '28px 0 28px 28px',
        borderTop: '1px solid rgba(11,18,14,0.07)',
        borderLeft: '4px solid ' + borderColor,
        alignItems: 'flex-start',
      }}
    >
      {/* L · meta */}
      <div>
        <div style={{ display: 'flex', gap: 10 }}>
          <span
            className="num"
            style={{ fontSize: 11, color: 'var(--iron)', letterSpacing: '0.06em' }}
          >
            0{index}
          </span>
          <span className="num" style={{ fontSize: 11, color: 'var(--iron)' }}>
            {stock.code}
          </span>
        </div>
        <div
          className="serif"
          style={{
            marginTop: 10,
            fontSize: 24,
            fontWeight: 900,
            letterSpacing: '-0.02em',
            lineHeight: 1.1,
          }}
        >
          {stock.name}
        </div>
        <Caps style={{ marginTop: 5, color: verdictColor }}>{stock.signal}</Caps>
        <div
          style={{
            marginTop: 16,
            paddingTop: 13,
            borderTop: '1px solid rgba(11,18,14,0.07)',
            display: 'flex',
            gap: 24,
          }}
        >
          <div>
            <Caps>今日</Caps>
            <div
              className="num"
              style={{
                marginTop: 4,
                fontSize: 21,
                letterSpacing: '-0.02em',
                color: isPos ? 'var(--cta)' : 'var(--ink)',
              }}
            >
              {isPos ? '+' : ''}
              {stock.pct.toFixed(2)}%
            </div>
          </div>
          <div>
            <Caps>權重</Caps>
            <div
              className="num"
              style={{ marginTop: 4, fontSize: 21, color: 'var(--ink)', letterSpacing: '-0.02em' }}
            >
              {stock.weight}%
            </div>
          </div>
        </div>
      </div>

      {/* R · body */}
      <div>
        <h4
          className="serif"
          style={{
            margin: 0,
            fontSize: 20,
            lineHeight: 1.35,
            letterSpacing: '-0.015em',
            maxWidth: 500,
          }}
        >
          AI 判定為 <span style={{ color: verdictColor }}>{stock.verdict.word}</span>
          {stock.verdict.tail}
        </h4>
        <p
          style={{
            marginTop: 13,
            fontFamily: "'Noto Serif TC', serif",
            fontSize: 14,
            lineHeight: 1.75,
            color: 'var(--ink-soft)',
            maxWidth: 520,
          }}
          dangerouslySetInnerHTML={{ __html: stock.lead }}
        />
        {stock.kpis && (
          <div
            style={{
              marginTop: 20,
              paddingTop: 16,
              borderTop: '1px solid rgba(11,18,14,0.07)',
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
            }}
          >
            {stock.kpis.map((k, i) => (
              <div
                key={i}
                style={{
                  paddingRight: i < 2 ? 20 : 0,
                  paddingLeft: i > 0 ? 20 : 0,
                  borderRight: i < 2 ? '1px solid rgba(11,18,14,0.07)' : 'none',
                }}
              >
                <Caps>{k.lbl}</Caps>
                <div
                  className="num"
                  style={{
                    marginTop: 5,
                    fontSize: 18,
                    fontWeight: 500,
                    letterSpacing: '-0.02em',
                    color:
                      k.cls === 'pos'
                        ? 'var(--cta)'
                        : k.cls === 'neg'
                          ? 'var(--ink)'
                          : 'var(--ink)',
                  }}
                >
                  {k.val}
                </div>
                <div style={{ fontSize: 11, color: 'var(--iron)', marginTop: 3, fontWeight: 500 }}>
                  {k.sub}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Step({ n, title, sub, state }) {
  const isActive = state === 'active'
  const isDone = state === 'done'
  const bg = isActive ? 'var(--ink)' : isDone ? 'var(--cta)' : 'transparent'
  const fg = isActive || isDone ? 'var(--bone-soft)' : 'var(--iron)'
  const border = isActive ? 'var(--ink)' : isDone ? 'var(--cta)' : 'rgba(11,18,14,0.12)'
  return (
    <div
      style={{
        padding: 24,
        borderRadius: 16,
        background: bg,
        color: fg,
        border: '1px solid ' + border,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div
          style={{
            width: 24,
            height: 24,
            borderRadius: 999,
            background: isDone ? 'var(--bone-soft)' : isActive ? 'var(--cta)' : 'var(--bone-deep)',
            color: isDone ? 'var(--cta)' : isActive ? 'var(--bone-soft)' : 'var(--iron)',
            display: 'grid',
            placeItems: 'center',
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          {isDone ? '✓' : n}
        </div>
        <Caps
          style={{ color: fg === 'var(--bone-soft)' ? 'rgba(250,250,250,0.6)' : 'var(--iron)' }}
        >
          STEP {n}
        </Caps>
      </div>
      <div className="serif" style={{ marginTop: 14, fontSize: 22 }}>
        {title}
      </div>
      <div style={{ marginTop: 6, fontSize: 12, opacity: 0.75 }}>{sub}</div>
    </div>
  )
}

function PaneResearch() {
  return (
    <section style={{ paddingTop: 64, paddingBottom: 80 }}>
      <div className="shell">
        <SectionTitle
          kicker="全組合研究 · 每週五 ritual"
          title="本週 5 天，準了 78%。"
          lead="AI 覆盤過去 5 個交易日的預測，把準的判斷加 weight、錯的記教訓。"
        />
        <div
          style={{
            marginTop: 56,
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)',
            gap: 48,
            alignItems: 'flex-start',
          }}
        >
          <div>
            <Caps>本週 5 天預測準度</Caps>
            <div style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {[
                ['04/21 一', 80],
                ['04/22 二', 72],
                ['04/23 三', 65],
                ['04/24 四', 88],
                ['04/25 五', 85],
              ].map(([d, p]) => (
                <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  <span
                    className="num"
                    style={{ width: 80, fontSize: 13, color: 'var(--ink-soft)' }}
                  >
                    {d}
                  </span>
                  <div
                    style={{
                      flex: 1,
                      height: 4,
                      background: 'var(--bone-deep)',
                      borderRadius: 999,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: p + '%',
                        height: '100%',
                        background:
                          p >= 80 ? 'var(--cta)' : p >= 70 ? 'var(--cta-soft)' : 'var(--bone-deep)',
                      }}
                    />
                  </div>
                  <span className="num" style={{ width: 48, textAlign: 'right', fontSize: 13 }}>
                    {p}%
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <Caps>進化提案</Caps>
            <div
              className="num"
              style={{ marginTop: 8, fontSize: 'clamp(56px, 7vw, 84px)', letterSpacing: '-0.03em' }}
            >
              3
            </div>
            <p style={{ fontSize: 14, color: 'var(--iron)', lineHeight: 1.6 }}>
              條待你 approve · 14 條維持 · 0 條建議刪除
            </p>
            <button className="btn primary" style={{ marginTop: 20 }}>
              查看提案 →
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

function PaneNews({ device, onOpenEvent }) {
  const [view, setView] = useState('stream') // stream | timeline
  const [activeLane, setActiveLane] = useState('all')

  const items = [
    {
      tickers: [
        ['2330', '+3.20%', 'up'],
        ['2454', '-2.71%', 'warn'],
      ],
      time: '13:42 · 工商時報',
      headline: '外資連 3 日買超台積電 1.4 萬張，N2 量產時程提前到 2026 H1',
      body: '你持倉 2330 台積電將直接受惠。建議：維持持有，觀察 N2 客戶名單公布。',
    },
    {
      tickers: [['3017', '+5.4%', 'up']],
      time: '11:18 · MoneyDJ',
      headline: '奇鋐 Q1 營收創高，伺服器散熱訂單能見度延伸到 2026 Q3',
      body: '你的奇鋐部位 +35.6%，法人連 5 日買超。短線過熱，可考慮分批獲利。',
    },
    {
      tickers: [['3013', '-3.1%', 'warn']],
      time: '10:05 · 經濟日報',
      headline: '晟銘電法說會：IT 訂單能見度低於預期，毛利率指引下修',
      body: '你持倉 3013 晟銘電已觸發停損預警 -21.65%。建議：今晚復盤確認應對策略。',
    },
  ]

  return (
    <section style={{ paddingTop: 64, paddingBottom: 80 }}>
      <div className="shell">
        <SectionTitle kicker="情報脈絡 · 04 / 28" title="只挑跟你持倉有關的。" />

        {/* Segmented control · view switch */}
        <div
          style={{
            marginTop: 32,
            display: 'inline-flex',
            padding: 4,
            background: 'rgba(11,18,14,0.06)',
            borderRadius: 999,
          }}
        >
          {[
            ['stream', '文字流'],
            ['timeline', '時間軸'],
          ].map(([k, l]) => (
            <button
              key={k}
              onClick={() => setView(k)}
              style={{
                padding: '8px 20px',
                borderRadius: 999,
                border: 0,
                cursor: 'pointer',
                fontSize: 12,
                fontFamily: 'inherit',
                background: view === k ? 'var(--ink)' : 'transparent',
                color: view === k ? 'var(--bone-soft)' : 'var(--ink-soft)',
                transition: 'all 200ms',
              }}
            >
              {l}
            </button>
          ))}
        </div>

        {view === 'timeline' && <LanePills active={activeLane} setActive={setActiveLane} />}

        {view === 'stream' ? (
          <div style={{ marginTop: 48, display: 'flex', flexDirection: 'column', gap: 36 }}>
            {items.map((n, i) => (
              <article
                key={i}
                style={{ paddingTop: 28, borderTop: '1px solid rgba(11,18,14,0.08)' }}
                className="fade-up"
                data-delay={i}
              >
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {n.tickers.map(([t, p, tone], j) => (
                    <span
                      key={j}
                      className="num"
                      style={{
                        fontSize: 11,
                        padding: '4px 10px',
                        borderRadius: 999,
                        background:
                          tone === 'warn' ? 'rgba(60,60,60,0.08)' : 'rgba(236,102,45,0.10)',
                        color: tone === 'warn' ? 'var(--negative)' : 'var(--cta)',
                      }}
                    >
                      {t} {p}
                    </span>
                  ))}
                  <Caps style={{ marginLeft: 4 }}>{n.time}</Caps>
                </div>
                <h3
                  className="serif"
                  style={{
                    marginTop: 16,
                    fontSize: 'clamp(20px, 2vw, 26px)',
                    lineHeight: 1.35,
                    letterSpacing: '-0.01em',
                  }}
                >
                  {n.headline}
                </h3>
                <p
                  style={{
                    marginTop: 12,
                    fontSize: 14,
                    color: 'var(--ink-soft)',
                    lineHeight: 1.7,
                    maxWidth: 720,
                  }}
                >
                  {n.body}
                </p>
              </article>
            ))}
          </div>
        ) : device === 'mobile' ? (
          <TimelineMobile activeLane={activeLane} onOpen={onOpenEvent} />
        ) : (
          <TimelineDesktop activeLane={activeLane} onOpen={onOpenEvent} />
        )}
      </div>
    </section>
  )
}

window.PaneDashboard = PaneDashboard
window.PaneHoldings = PaneHoldings
window.PaneDaily = PaneDaily
window.PaneResearch = PaneResearch
window.PaneNews = PaneNews
