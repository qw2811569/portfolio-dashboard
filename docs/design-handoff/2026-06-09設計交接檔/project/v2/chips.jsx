// /chips · 籌碼面 — 市場資金流向 → 悄悄佈局雷達 → 你的持倉籌碼
// 數據口徑：三大法人買賣超（日更 17:30）、集保大戶持股（每週五更）、融資水位（日更）

// ───────────────────────── mock data ─────────────────────────

// 本週三大法人類股買賣超（億元）· ●=你有持倉的類股
const CHIP_FLOW_IN = [
  { sector: '散熱', amt: 86, held: true },
  { sector: '重電', amt: 54, held: true },
  { sector: '記憶體', amt: 41, held: true },
  { sector: 'CCL / PCB', amt: 28, held: true },
]
const CHIP_FLOW_OUT = [
  { sector: '金融', amt: 47 },
  { sector: '航運', amt: 38 },
  { sector: '光學', amt: 22 },
  { sector: '食品', amt: 9 },
]

// 悄悄佈局雷達 · 量價未動但籌碼在集中的標的
const CHIP_RADAR = [
  {
    code: '3324',
    name: '雙鴻',
    industry: '散熱',
    headline: '投信連 8 日買超，股價只動了 2.1%。',
    signals: ['投信連 8 日買超 4,360 張', '大戶比例 3 週 +1.8pp', '量縮 32% 但價穩'],
    relation: '與你的奇鋐（3017）同族群——錢還在往散熱流。',
  },
  {
    code: '1519',
    name: '華城',
    industry: '重電',
    headline: '外資回頭，融資卻在退場。',
    signals: ['外資連 4 日買超 2,150 張', '融資 5 日 −6.8%', '大戶比例 3 週 +0.9pp'],
    relation: '與你的士電（1503）同族群——士電被賣、華城被買，留意族群內換股。',
  },
  {
    code: '2368',
    name: '金像電',
    industry: 'CCL / PCB',
    headline: '橫盤 4 週，400 張大戶悄悄加了 2.3pp。',
    signals: ['大戶比例連 4 週上升', '法人 5 日小買 +890 張', '股價區間 ±3% 內'],
    relation: '與你的台燿（6274）、華通（2313）同供應鏈。',
  },
]

// 你的持倉籌碼 · 法人5日(張) / 大戶3週(pp) / 融資5日(%) / 評語
const CHIP_HOLDINGS = {
  2313: { inst: 5200, big: 1.2, margin: -3.2, verdict: '集中' },
  3017: { inst: 1820, big: -0.9, margin: 8.4, verdict: '背離' },
  3013: { inst: -2400, big: -1.6, margin: 12.1, verdict: '鬆動' },
  3443: { inst: -380, big: -0.4, margin: 1.0, verdict: '觀察' },
  4583: { inst: -120, big: -0.2, margin: -0.8, verdict: '觀察' },
  3491: { inst: 640, big: 0.8, margin: -2.1, verdict: '集中' },
  8227: { inst: -90, big: -0.3, margin: 4.2, verdict: '鬆動' },
  3006: { inst: 1100, big: 0.6, margin: -1.5, verdict: '沉澱' },
  2308: { inst: 2900, big: 0.4, margin: -0.6, verdict: '集中' },
  1503: { inst: -510, big: -0.5, margin: 2.8, verdict: '鬆動' },
  6862: { inst: 60, big: 0.1, margin: 0.0, verdict: '觀察' },
  1717: { inst: -200, big: -0.1, margin: 0.5, verdict: '觀察' },
  6770: { inst: 830, big: 0.3, margin: -1.2, verdict: '沉澱' },
  2543: { inst: -40, big: 0.0, margin: 0.3, verdict: '觀察' },
  3231: { inst: 1500, big: 0.2, margin: -0.9, verdict: '沉澱' },
  6274: { inst: 210, big: 0.1, margin: 0.4, verdict: '觀察' },
}

// 背離焦點卡 · 只挑「價」和「籌碼」說不同故事的
const CHIP_FOCUS = [
  {
    code: '3017',
    name: '奇鋐',
    tone: 'warn',
    tag: '出貨嫌疑',
    headline: '股價 +36%，大戶卻連 2 週減碼。',
    body: '法人還在買（5 日 +1,820 張），但 400 張以上大戶比例兩週掉了 0.9pp，融資反而增加 8.4%——籌碼從大手換到散手。配合 KD 高檔背離，分批獲利的理由又多一條。',
  },
  {
    code: '3013',
    name: '晟銘電',
    tone: 'warn',
    tag: '有人低接',
    headline: '跌破停損線，投信卻連 3 日小買。',
    body: '整體法人 5 日仍賣超 2,400 張，但投信連 3 日各買 100 多張。有人在接刀，不代表你該接——這不構成翻多理由，停損紀律照走，只是值得記在今晚復盤裡。',
  },
  {
    code: '2313',
    name: '華通',
    tone: 'good',
    tag: '籌碼健康',
    headline: '外資連 6 日買超，大戶同步加碼。',
    body: '5 日法人買超 5,200 張、大戶比例 3 週 +1.2pp、融資還在減——價漲、大戶加、散戶退，三個訊號同向，是你持倉裡籌碼結構最乾淨的一檔。',
  },
]

// ───────────────────────── components ─────────────────────────

function ChipFlowRow({ sector, amt, held, max, dir }) {
  const w = Math.max(6, (amt / max) * 100)
  const isIn = dir === 'in'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
      <span
        style={{
          width: 88,
          fontSize: 13,
          fontWeight: 700,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {sector}
        {held && (
          <span
            title="你有持倉"
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: 'var(--cta)',
              flexShrink: 0,
            }}
          ></span>
        )}
      </span>
      <div
        style={{
          flex: 1,
          height: 6,
          background: 'var(--bone-deep)',
          borderRadius: 999,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: w + '%',
            height: '100%',
            borderRadius: 999,
            background: isIn ? 'var(--cta)' : 'var(--negative)',
            opacity: isIn ? 1 : 0.55,
          }}
        ></div>
      </div>
      <span
        className="num"
        style={{
          width: 64,
          textAlign: 'right',
          fontSize: 14,
          color: isIn ? 'var(--cta)' : 'var(--negative)',
        }}
      >
        {isIn ? '+' : '−'}
        {amt} 億
      </span>
    </div>
  )
}

function ChipRadarCard({ item, idx }) {
  return (
    <article
      className="tile fade-up"
      data-delay={idx}
      style={{ cursor: 'default', display: 'flex', flexDirection: 'column', gap: 0 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span
          className="num"
          style={{
            fontSize: 11,
            padding: '4px 10px',
            borderRadius: 999,
            background: 'rgba(236,102,45,0.10)',
            color: 'var(--cta)',
          }}
        >
          {item.code} {item.name}
        </span>
        <Caps>{item.industry}</Caps>
      </div>
      <h4
        className="serif"
        style={{ margin: '14px 0 0', fontSize: 19, lineHeight: 1.4, letterSpacing: '-0.01em' }}
      >
        {item.headline}
      </h4>
      <ul
        style={{
          margin: '14px 0 0',
          padding: 0,
          listStyle: 'none',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {item.signals.map((s, i) => (
          <li
            key={i}
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
              fontSize: 13,
              color: 'var(--ink-soft)',
              lineHeight: 1.5,
            }}
          >
            <span
              style={{
                width: 5,
                height: 5,
                borderRadius: 999,
                background: 'var(--cta-soft)',
                flexShrink: 0,
                transform: 'translateY(-2px)',
              }}
            ></span>
            <span>{s}</span>
          </li>
        ))}
      </ul>
      <p
        style={{
          margin: '16px 0 0',
          paddingTop: 14,
          borderTop: '1px solid rgba(11,18,14,0.07)',
          fontSize: 12.5,
          lineHeight: 1.65,
          color: 'var(--iron)',
        }}
      >
        {item.relation}
      </p>
    </article>
  )
}

function ChipFocusCard({ item, idx }) {
  const isWarn = item.tone === 'warn'
  return (
    <article
      className="chip-focus fade-up"
      data-delay={idx}
      style={{
        padding: '26px 0',
        borderTop: '1px solid rgba(11,18,14,0.08)',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
        gap: 28,
        alignItems: 'flex-start',
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            className="num"
            style={{
              fontSize: 11,
              padding: '4px 10px',
              borderRadius: 999,
              background: isWarn ? 'rgba(60,60,60,0.08)' : 'rgba(236,102,45,0.10)',
              color: isWarn ? 'var(--negative)' : 'var(--cta)',
            }}
          >
            {item.code} {item.name}
          </span>
          <Caps style={{ color: isWarn ? 'var(--negative)' : 'var(--cta)' }}>{item.tag}</Caps>
        </div>
        <h4
          className="serif"
          style={{
            margin: '12px 0 0',
            fontSize: 'clamp(19px, 1.8vw, 23px)',
            lineHeight: 1.4,
            letterSpacing: '-0.01em',
          }}
        >
          {item.headline}
        </h4>
      </div>
      <p
        style={{
          margin: 0,
          fontSize: 14,
          lineHeight: 1.75,
          color: 'var(--ink-soft)',
          maxWidth: 560,
        }}
      >
        {item.body}
      </p>
    </article>
  )
}

function ChipHoldingRow({ h, c }) {
  const verdictStyle = {
    集中: { color: 'var(--cta)' },
    沉澱: { color: 'var(--cta-soft)' },
    背離: { color: 'var(--negative)' },
    鬆動: { color: 'var(--negative)' },
    觀察: { color: 'var(--iron)' },
  }[c.verdict]
  const fmt = (n, unit, digits = 1) =>
    (n > 0 ? '+' : n < 0 ? '−' : '') +
    Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: digits }) +
    unit
  const toneOf = (n) => (n > 0 ? 'var(--cta)' : n < 0 ? 'var(--negative)' : 'var(--iron)')
  return (
    <div
      className="chip-grid"
      style={{
        display: 'grid',
        gridTemplateColumns: '64px 1fr 96px 80px 80px 52px',
        gap: 14,
        alignItems: 'center',
        padding: '13px 4px',
        borderBottom: '1px solid rgba(11,18,14,0.06)',
      }}
    >
      <span className="num" style={{ fontSize: 13 }}>
        {h.code}
      </span>
      <span
        style={{
          fontSize: 13.5,
          fontWeight: 700,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {h.name}
      </span>
      <span className="num" style={{ fontSize: 13, textAlign: 'right', color: toneOf(c.inst) }}>
        {fmt(c.inst, ' 張', 0)}
      </span>
      <span className="num" style={{ fontSize: 13, textAlign: 'right', color: toneOf(c.big) }}>
        {fmt(c.big, 'pp')}
      </span>
      <span className="num" style={{ fontSize: 13, textAlign: 'right', color: toneOf(-c.margin) }}>
        {fmt(c.margin, '%')}
      </span>
      <span style={{ fontSize: 12, fontWeight: 800, textAlign: 'right', ...verdictStyle }}>
        {c.verdict}
      </span>
    </div>
  )
}

function PaneChips() {
  const stocks = window.HOLDINGS.filter((h) => h.kind === 'stock' && CHIP_HOLDINGS[h.code])
  const skipped = window.HOLDINGS.length - stocks.length
  const maxFlow = Math.max(...CHIP_FLOW_IN.map((d) => d.amt), ...CHIP_FLOW_OUT.map((d) => d.amt))

  return (
    <section style={{ paddingTop: 64, paddingBottom: 80 }} data-screen-label="籌碼">
      <div className="shell">
        {/* ── 1 · 市場資金流向 ── */}
        <SectionTitle
          kicker="籌碼面 · 04 / 28 盤後更新"
          title="錢往哪裡跑。"
          lead="三大法人本週的買賣超，按類股拆開。橘色是錢進來的地方，深灰是錢離開的——橘點代表你有持倉。"
        />
        <div
          style={{
            marginTop: 48,
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: 48,
            alignItems: 'flex-start',
          }}
        >
          <div>
            <Caps style={{ marginBottom: 20 }}>本週資金流入</Caps>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {CHIP_FLOW_IN.map((d) => (
                <ChipFlowRow key={d.sector} {...d} max={maxFlow} dir="in" />
              ))}
            </div>
          </div>
          <div>
            <Caps style={{ marginBottom: 20 }}>本週資金流出</Caps>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {CHIP_FLOW_OUT.map((d) => (
                <ChipFlowRow key={d.sector} {...d} max={maxFlow} dir="out" />
              ))}
            </div>
          </div>
        </div>
        <div
          style={{
            marginTop: 40,
            padding: '32px 36px 36px',
            borderRadius: 14,
            background: 'var(--ink)',
            color: 'var(--bone-soft)',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--cta)' }}
            ></span>
            <Caps style={{ color: 'rgba(250,250,250,0.55)' }}>本週判讀</Caps>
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
            <span style={{ color: 'var(--cta)' }}>主流還沒換邊</span>，<br />
            錢還在你的場子裡。
          </h3>
          <p
            style={{
              marginTop: 18,
              fontSize: 14,
              color: 'rgba(250,250,250,0.65)',
              lineHeight: 1.7,
              maxWidth: 560,
            }}
          >
            你的四大持倉族群本週都在資金流入側。被賣最重的金融、航運你都沒有部位——這週的輪動跟你無關。
          </p>
        </div>

        <div className="divider"></div>

        {/* ── 2 · 悄悄佈局雷達 ── */}
        <SectionTitle
          kicker="悄悄佈局雷達 · 量價未動 · 籌碼先行"
          title="誰在悄悄買。"
          lead="量還沒爆、價還沒動，但籌碼已經在集中的標的。每檔都標注它跟你持倉的關係——這是觀察名單，不是買進建議。"
        />
        <div
          style={{
            marginTop: 44,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: 14,
          }}
        >
          {CHIP_RADAR.map((item, i) => (
            <ChipRadarCard key={item.code} item={item} idx={i} />
          ))}
        </div>

        <div className="divider"></div>

        {/* ── 3 · 你的持倉籌碼 ── */}
        <SectionTitle
          kicker="持倉籌碼 · 大戶資料集保每週五更新（本期 04 / 25）"
          title="你的股票，誰在買賣。"
          lead="先看三檔「價」和「籌碼」說不同故事的，再掃一遍全部持倉的籌碼體檢。"
        />

        <div style={{ marginTop: 40 }}>
          {CHIP_FOCUS.map((item, i) => (
            <ChipFocusCard key={item.code} item={item} idx={i} />
          ))}
        </div>

        <div style={{ marginTop: 56 }}>
          <Caps style={{ marginBottom: 16 }}>全持倉籌碼體檢 · {stocks.length} 檔</Caps>
          <div
            className="chip-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: '64px 1fr 96px 80px 80px 52px',
              gap: 14,
              padding: '0 4px 10px',
              borderBottom: '1px solid rgba(11,18,14,0.12)',
            }}
          >
            <Caps>代號</Caps>
            <Caps>個股</Caps>
            <Caps style={{ textAlign: 'right' }}>法人 5 日</Caps>
            <Caps style={{ textAlign: 'right' }}>大戶 3 週</Caps>
            <Caps style={{ textAlign: 'right' }}>融資 5 日</Caps>
            <Caps style={{ textAlign: 'right' }}>評語</Caps>
          </div>
          <div>
            {stocks.map((h) => (
              <ChipHoldingRow key={h.code} h={h} c={CHIP_HOLDINGS[h.code]} />
            ))}
          </div>
          <p style={{ marginTop: 18, fontSize: 12, color: 'var(--iron)', lineHeight: 1.6 }}>
            權證與 ETF 不適用個股籌碼，已略過 {skipped}{' '}
            檔。融資以「減少」為健康（橘色）、增加為警示。
            <span className="chip-mobile-note">
              {' '}
              手機版省略大戶與融資欄，轉横向或桌機看完整體檢。
            </span>
          </p>
        </div>
      </div>
    </section>
  )
}

window.PaneChips = PaneChips
