// v2 shared atoms
const { useState, useEffect, useRef, useMemo } = React

// counter-up hook
window.useCountUp = function (target, duration = 900, deps = []) {
  const [val, setVal] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const from = 0
    let raf
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setVal(from + (target - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line
  }, deps)
  return val
}

window.fmtMoney = (n, sign = false) => {
  const s = Math.round(n).toLocaleString()
  if (sign && n > 0) return '+$' + s
  if (n < 0) return '-$' + Math.round(-n).toLocaleString()
  return '$' + s
}
// Returns JSX with $ rendered smaller via .sym, and +/− via .sign (same scale as $)
window.fmtMoneyTSX = (n, sign = false) => {
  const abs = Math.round(Math.abs(n)).toLocaleString()
  const prefix = n < 0 ? '−' : sign && n > 0 ? '+' : ''
  return (
    <>
      {prefix && <span className="sign">{prefix}</span>}
      <span className="sym">$</span>
      <span>{abs}</span>
    </>
  )
}
window.fmtPct = (n, sign = true) => (sign && n > 0 ? '+' : '') + n.toFixed(2) + '%'

// Caps label
window.Caps = ({ children, style }) => (
  <div className="caps" style={style}>
    {children}
  </div>
)

// Section title — serif huge
window.SectionTitle = ({ kicker, title, lead }) => (
  <div>
    {kicker && <Caps style={{ marginBottom: 14 }}>{kicker}</Caps>}
    <h2 className="serif display-xl" style={{ margin: 0 }}>
      {title}
    </h2>
    {lead && (
      <p
        style={{
          marginTop: 18,
          maxWidth: 580,
          fontSize: 16,
          lineHeight: 1.65,
          color: 'var(--ink-soft)',
        }}
      >
        {lead}
      </p>
    )}
  </div>
)

// Deterministic 7-day spark series · seeded by code so it's stable across renders
window.sparkSeries = (code, currentPrice, pct) => {
  // seed from code
  let seed = 0
  for (let i = 0; i < code.length; i++) seed = (seed * 31 + code.charCodeAt(i)) >>> 0
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return ((seed >>> 8) & 0xffff) / 0xffff
  }
  // start price ~ current / (1 + pct/100), end at current
  const start = currentPrice / (1 + (pct || 0) / 100)
  const points = []
  const n = 14 // ~14 candles for richer line
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const trend = start + (currentPrice - start) * t
    const jitter = (rnd() - 0.5) * Math.abs(currentPrice - start) * 0.45
    points.push(trend + jitter)
  }
  points[points.length - 1] = currentPrice // anchor end
  return points
}

// Sparkline component · default 60×22 · positive = cta orange, negative = ink
// `mini` mode: 36×14, no dot, thinner stroke, no fill — for compact rows
window.Sparkline = ({ series, w = 60, h = 22, positive = true, dot = true, mini = false }) => {
  if (!series || series.length < 2) return null
  if (mini) {
    w = 36
    h = 14
    dot = false
  }
  const min = Math.min(...series)
  const max = Math.max(...series)
  const range = max - min || 1
  const stepX = w / (series.length - 1)
  const points = series.map((v, i) => [i * stepX, h - ((v - min) / range) * h])
  const path = points
    .map(([x, y], i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1))
    .join(' ')
  // closed area path: line + bottom-right + bottom-left + Z
  const lastX = points[points.length - 1][0]
  const areaPath = path + ` L ${lastX.toFixed(1)} ${h} L 0 ${h} Z`
  const lastY = points[points.length - 1][1]
  const stroke = positive ? 'var(--cta)' : 'var(--ink-soft)'
  const fillId = `spark-fill-${positive ? 'p' : 'n'}-${mini ? 'm' : 'r'}`
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      style={{ display: 'block', overflow: 'visible' }}
    >
      {!mini && (
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={positive ? '#EC662D' : '#3D4945'} stopOpacity="0.18" />
            <stop offset="100%" stopColor={positive ? '#EC662D' : '#3D4945'} stopOpacity="0" />
          </linearGradient>
        </defs>
      )}
      {!mini && <path d={areaPath} fill={`url(#${fillId})`} stroke="none" />}
      <path
        d={path}
        fill="none"
        stroke={stroke}
        strokeWidth={mini ? 1.1 : 1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={mini ? 0.7 : 0.9}
      />
      {dot && <circle cx={lastX} cy={lastY} r="2.4" fill={stroke} />}
      {dot && <circle cx={lastX} cy={lastY} r="5" fill={stroke} opacity="0.18" />}
    </svg>
  )
}
