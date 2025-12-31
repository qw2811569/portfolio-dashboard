// /情報 · 時間軸視角 · TimelineDesktop（橫向 lanes）+ TimelineMobile（縱向流）
// Today: 2026/04/28 · 週二 13:37 · NOW = day 0 + time 13.6

const NOW_TIME = 13.6
const DAY_RANGE = { past: -1, future: 7 } // 過去 24h ~ 未來 7 天

const dayLabels = (offset) => {
  const base = new Date('2026-04-28T00:00:00')
  base.setDate(base.getDate() + offset)
  const w = ['日', '一', '二', '三', '四', '五', '六'][base.getDay()]
  const md = `${base.getMonth() + 1}/${String(base.getDate()).padStart(2, '0')}`
  if (offset === -1) return { md, w, rel: '昨日' }
  if (offset === 0) return { md, w, rel: '今天' }
  if (offset === 1) return { md, w, rel: '明天' }
  return { md, w, rel: `+${offset}d` }
}

const formatTime = (t) => {
  const h = Math.floor(t)
  const m = Math.round((t - h) * 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

const laneByCode = (code) => window.EVENT_LANES.find((l) => l.code === code)

// ─────────────────── Lane filter pills (shared) ───────────────────
function LanePills({ active, setActive }) {
  const all = ['all', ...window.EVENT_LANES.map((l) => l.code)]
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 16 }}>
      {all.map((code) => {
        const meta = code === 'all' ? { label: '全部', color: 'var(--ink)' } : laneByCode(code)
        const isActive = active === code
        return (
          <button
            key={code}
            onClick={() => setActive(code)}
            style={{
              padding: '6px 12px',
              borderRadius: 999,
              border: '1px solid ' + (isActive ? meta.color : 'rgba(11,18,14,0.12)'),
              background: isActive ? meta.color : 'transparent',
              color: isActive ? '#FAFAFA' : 'var(--ink-soft)',
              fontSize: 11,
              fontWeight: 600,
              fontFamily: 'inherit',
              cursor: 'pointer',
              letterSpacing: code === 'all' ? '0.05em' : 0,
              transition: 'all 180ms',
            }}
          >
            {meta.label}
          </button>
        )
      })}
    </div>
  )
}

// ─────────────────── Desktop · 橫向 lanes ───────────────────
function TimelineDesktop({ activeLane, onOpen }) {
  const days = []
  for (let d = DAY_RANGE.past; d <= DAY_RANGE.future; d++) days.push(d)
  const lanes = window.EVENT_LANES

  // Filter
  const events = window.EVENTS.filter((e) => activeLane === 'all' || e.lane === activeLane)

  // Grid: each day = 1 column (140px); each lane = 1 row (auto)
  const dayCol = 140
  const labelCol = 120

  return (
    <div style={{ marginTop: 32, paddingBottom: 24, overflowX: 'auto' }}>
      <div style={{ minWidth: labelCol + dayCol * days.length }}>
        {/* Day header */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `${labelCol}px repeat(${days.length}, ${dayCol}px)`,
            alignItems: 'end',
          }}
        >
          <div />
          {days.map((d) => {
            const lab = dayLabels(d)
            const isToday = d === 0
            return (
              <div
                key={d}
                style={{ padding: '0 8px 12px', textAlign: 'left', position: 'relative' }}
              >
                <div
                  style={{
                    fontSize: 11,
                    letterSpacing: '0.08em',
                    color: 'var(--iron)',
                    textTransform: 'uppercase',
                    fontWeight: 600,
                  }}
                >
                  {lab.rel}
                </div>
                <div
                  className="num"
                  style={{
                    fontSize: 18,
                    fontWeight: 600,
                    color: isToday ? 'var(--cta)' : 'var(--ink)',
                    marginTop: 2,
                  }}
                >
                  {lab.md}
                </div>
                <div style={{ fontSize: 11, color: 'var(--iron)' }}>週{lab.w}</div>
              </div>
            )
          })}
        </div>

        {/* Lanes */}
        <div style={{ position: 'relative', borderTop: '1px solid rgba(11,18,14,0.12)' }}>
          {/* Today vertical line · 雷達掃光 */}
          <div
            className="now-line"
            style={{
              position: 'absolute',
              left: labelCol + dayCol * (0 - DAY_RANGE.past) + (NOW_TIME / 24) * dayCol,
              top: 0,
              bottom: 0,
              width: 1,
              background: 'var(--cta)',
              zIndex: 2,
              pointerEvents: 'none',
              overflow: 'visible',
            }}
          >
            <div className="now-sweep" />
            <div
              style={{
                position: 'absolute',
                top: -10,
                left: -28,
                padding: '2px 6px',
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: '#FAFAFA',
                background: 'var(--cta)',
                borderRadius: 3,
                whiteSpace: 'nowrap',
              }}
            >
              NOW · {formatTime(NOW_TIME)}
            </div>
            <div
              className="now-pulse"
              style={{
                position: 'absolute',
                top: 36,
                left: -3,
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--cta)',
              }}
            />
          </div>

          {lanes.map((lane) => {
            if (activeLane !== 'all' && activeLane !== lane.code) return null
            const laneEvents = events.filter((e) => e.lane === lane.code)
            return (
              <div
                key={lane.code}
                style={{
                  display: 'grid',
                  gridTemplateColumns: `${labelCol}px repeat(${days.length}, ${dayCol}px)`,
                  borderBottom: '1px solid rgba(11,18,14,0.06)',
                  minHeight: 64,
                  alignItems: 'stretch',
                }}
              >
                {/* Lane label */}
                <div
                  style={{
                    padding: '12px 16px 12px 0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    borderRight: '1px solid rgba(11,18,14,0.08)',
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: lane.color,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--ink)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {lane.label}
                  </span>
                </div>

                {/* Day cells */}
                {days.map((d) => {
                  const cellEvents = laneEvents
                    .filter((e) => e.dayOffset === d)
                    .sort((a, b) => a.time - b.time)
                  return (
                    <div
                      key={d}
                      style={{
                        position: 'relative',
                        padding: '6px 4px',
                        borderRight: '1px solid rgba(11,18,14,0.04)',
                      }}
                    >
                      {cellEvents.map((ev, i) => (
                        <EventCard
                          key={ev.id}
                          ev={ev}
                          lane={lane}
                          onOpen={onOpen}
                          stacked={i > 0}
                        />
                      ))}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function EventCard({ ev, lane, onOpen, stacked }) {
  const isPast = ev.dayOffset < 0 || (ev.dayOffset === 0 && ev.time < NOW_TIME)
  const dim = isPast ? 0.55 : 1
  return (
    <button
      onClick={() => onOpen(ev)}
      className="event-card"
      style={{
        width: '100%',
        textAlign: 'left',
        padding: '6px 8px',
        marginTop: stacked ? 4 : 0,
        background: '#FAFAFA',
        border: '1px solid rgba(11,18,14,0.08)',
        borderLeft: `3px solid ${lane.color}`,
        borderRadius: 4,
        cursor: 'pointer',
        opacity: dim,
        fontFamily: 'inherit',
        transition: 'all 180ms',
        display: 'block',
      }}
    >
      <div
        style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 }}
      >
        <span
          className="num"
          style={{ fontSize: 10, color: 'var(--iron)', fontWeight: 600, letterSpacing: '0.04em' }}
        >
          {formatTime(ev.time)}
        </span>
        {ev.ticker && (
          <span className="num" style={{ fontSize: 10, color: lane.color, fontWeight: 700 }}>
            {ev.ticker}
          </span>
        )}
      </div>
      <div
        style={{
          fontSize: 11,
          color: 'var(--ink)',
          lineHeight: 1.45,
          marginTop: 2,
          fontWeight: ev.impact === 'high' ? 600 : 500,
        }}
      >
        {ev.title}
      </div>
    </button>
  )
}

// ─────────────────── Mobile · 縱向流 ───────────────────
function TimelineMobile({ activeLane, onOpen }) {
  const days = []
  for (let d = DAY_RANGE.past; d <= DAY_RANGE.future; d++) days.push(d)
  const events = window.EVENTS.filter((e) => activeLane === 'all' || e.lane === activeLane)

  return (
    <div style={{ marginTop: 24, paddingBottom: 24 }}>
      {days.map((d) => {
        const lab = dayLabels(d)
        const dayEvents = events.filter((e) => e.dayOffset === d).sort((a, b) => a.time - b.time)
        if (dayEvents.length === 0) return null
        const isToday = d === 0
        return (
          <div key={d} style={{ marginBottom: 28 }}>
            {/* Day header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 10,
                padding: '8px 0',
                borderBottom: isToday ? '2px solid var(--cta)' : '1px solid rgba(11,18,14,0.12)',
                position: 'sticky',
                top: 0,
                background: 'var(--bone-soft)',
                zIndex: 1,
              }}
            >
              <span
                style={{
                  fontSize: 10,
                  letterSpacing: '0.08em',
                  fontWeight: 700,
                  color: isToday ? 'var(--cta)' : 'var(--iron)',
                  textTransform: 'uppercase',
                }}
              >
                {lab.rel}
              </span>
              <span
                className="num"
                style={{
                  fontSize: 16,
                  fontWeight: 600,
                  color: isToday ? 'var(--cta)' : 'var(--ink)',
                }}
              >
                {lab.md}
              </span>
              <span style={{ fontSize: 11, color: 'var(--iron)' }}>週{lab.w}</span>
              <span
                style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--iron)' }}
                className="num"
              >
                {dayEvents.length} 件
              </span>
            </div>

            {/* Events */}
            <div style={{ marginTop: 8 }}>
              {dayEvents.map((ev) => {
                const lane = laneByCode(ev.lane)
                const isPast = ev.dayOffset < 0 || (ev.dayOffset === 0 && ev.time < NOW_TIME)
                return (
                  <button
                    key={ev.id}
                    onClick={() => onOpen(ev)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '48px 4px 1fr',
                      gap: 12,
                      padding: '12px 0',
                      borderBottom: '1px solid rgba(11,18,14,0.06)',
                      background: 'transparent',
                      border: 0,
                      width: '100%',
                      textAlign: 'left',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      opacity: isPast ? 0.55 : 1,
                    }}
                  >
                    <div
                      className="num"
                      style={{ fontSize: 11, color: 'var(--iron)', fontWeight: 600, paddingTop: 2 }}
                    >
                      {formatTime(ev.time)}
                    </div>
                    <div style={{ background: lane.color, borderRadius: 2 }} />
                    <div>
                      <div
                        style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 2 }}
                      >
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            color: lane.color,
                            letterSpacing: '0.06em',
                            textTransform: 'uppercase',
                          }}
                        >
                          {lane.label}
                        </span>
                        {ev.ticker && (
                          <span
                            className="num"
                            style={{ fontSize: 10, fontWeight: 700, color: 'var(--ink)' }}
                          >
                            {ev.ticker}
                          </span>
                        )}
                        {ev.impact === 'high' && (
                          <span style={{ fontSize: 9, color: 'var(--cta)', fontWeight: 700 }}>
                            ●
                          </span>
                        )}
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          color: 'var(--ink)',
                          lineHeight: 1.45,
                          fontWeight: ev.impact === 'high' ? 600 : 500,
                        }}
                      >
                        {ev.title}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--iron)', marginTop: 4 }}>
                        {ev.source}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

window.TimelineDesktop = TimelineDesktop
window.TimelineMobile = TimelineMobile
window.LanePills = LanePills
