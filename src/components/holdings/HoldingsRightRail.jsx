// @ts-check
import { getDailyPrinciple } from '../../lib/dailyPrinciples.js'
import { buildTodayActions } from '../../lib/holdingsActionRail.js'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'

/**
 * @typedef {'alert'|'warning'|'watch'|'mute'} ActionTone
 */

/**
 * @typedef {object} ActionItemData
 * @property {ActionTone} [tone]
 * @property {string | number | null | undefined} [code]
 * @property {string | undefined} [title]
 * @property {string | undefined} [body]
 */

/**
 * @typedef {object} ToneMeta
 * @property {string} color
 * @property {string} bg
 * @property {string} border
 */

/**
 * @typedef {object} ToneMetaCollection
 * @property {ToneMeta} alert
 * @property {ToneMeta} warning
 * @property {ToneMeta} watch
 * @property {ToneMeta} mute
 */

/**
 * @typedef {object} ActionItemProps
 * @property {ActionItemData} item
 * @property {string | number | undefined} [key]
 */

/**
 * @typedef {object} RailCardProps
 * @property {string} eyebrow
 * @property {string} title
 * @property {unknown} [children]
 * @property {string} [color]
 */

/**
 * @typedef {object} ActionCardsProps
 * @property {ActionItemData[]} [items]
 */

/**
 * @typedef {object} HoldingsRightRailProps
 * @property {Array<unknown>} [holdings]
 * @property {Array<unknown>} [holdingDossiers]
 * @property {unknown} [dailyReport]
 * @property {Array<unknown>} [alerts]
 */

const railTitle = {
  fontSize: 13,
  fontWeight: 800,
  color: C.text,
  marginBottom: 8,
}

const railEyebrow = {
  fontSize: 11,
  fontWeight: 700,
  color: C.textMute,
  letterSpacing: '0.18em',
  marginBottom: 3,
}

/** @type {ToneMetaCollection} */
const toneMeta = {
  alert: { color: C.down, bg: alpha(C.down, '12'), border: alpha(C.down, '28') },
  warning: { color: C.text, bg: alpha(C.charcoal, '10'), border: alpha(C.charcoal, '24') },
  watch: { color: C.text, bg: alpha(C.iron, '10'), border: alpha(C.iron, '26') },
  mute: { color: C.textSec, bg: alpha(C.textMute, '10'), border: alpha(C.textMute, '18') },
}

/**
 * @param {ActionItemProps} props
 * @returns {unknown}
 */
function ActionItem(props) {
  const { item } = props
  const tone = toneMeta[item?.tone] || toneMeta.mute

  return (
    <li
      style={{
        display: 'grid',
        gap: 3,
        padding: '9px 10px',
        border: `1px solid ${tone.border}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        background: tone.bg,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
        <span style={{ minWidth: 0, color: C.text, fontSize: 12, fontWeight: 800 }}>
          {item.title}
        </span>
        {item.code ? (
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          <span className="tn" style={{ flex: '0 0 auto', color: C.textMute, fontSize: 11 }}>
            {item.code}
          </span>
        ) : null}
      </div>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ color: tone.color, fontSize: 12, lineHeight: 1.5 }}>{item.body}</div>
    </li>
  )
}

/**
 * @param {RailCardProps} props
 * @returns {unknown}
 */
function RailCard(props) {
  const { eyebrow, title, children, color = C.ink } = props
  return (
    <Card
      variant="subtle"
      style={{
        padding: '14px 14px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        borderLeft: `3px solid ${color}`,
      }}
    >
      <div style={railEyebrow}>{eyebrow}</div>
      <div style={railTitle}>{title}</div>
      {children}
    </Card>
  )
}

/**
 * @returns {unknown}
 */
export function PrincipleSummary() {
  const principle = getDailyPrinciple(new Date())

  return (
    <RailCard eyebrow="心法" title="心法卡摘要" color={C.charcoal}>
      <div
        style={{
          color: C.text,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 13,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.65,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
        }}
      >
        {principle.quote}
      </div>
      {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
      <div style={{ color: C.textMute, fontSize: 11, marginTop: 8 }}>{principle.author}</div>
      <div
        style={{
          marginTop: 10,
          paddingTop: 10,
          borderTop: `1px solid ${C.border}`,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.5,
        }}
      >
        今天先看這個：先照提醒與投資論述檢查，不因盤中情緒改變原本策略。
      </div>
    </RailCard>
  )
}

/**
 * @param {ActionCardsProps} props
 * @returns {unknown}
 */
export function TodayDoCard(props) {
  const { items = [] } = props
  return (
    <RailCard eyebrow="立即" title="今天先做" color={C.cta}>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {items.map((item, index) => (
          <ActionItem key={`${item.code || item.title}-${index}`} item={item} />
        ))}
      </ul>
    </RailCard>
  )
}

/**
 * @param {ActionCardsProps} props
 * @returns {unknown}
 */
export function TodayDontCard(props) {
  const { items = [] } = props
  return (
    <RailCard eyebrow="暫緩" title="今天不做" color={C.textMute}>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {items.map((item, index) => (
          <ActionItem key={`${item.code || item.title}-${index}`} item={item} />
        ))}
      </ul>
    </RailCard>
  )
}

/**
 * @param {ActionCardsProps} props
 * @returns {unknown}
 */
export function RiskAlertCard(props) {
  const { items = [] } = props
  return (
    <RailCard eyebrow="風險" title="風險提醒" color={C.down}>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {items.map((item, index) => (
          <ActionItem key={`${item.code || item.title}-${index}`} item={item} />
        ))}
      </ul>
    </RailCard>
  )
}

/**
 * @param {HoldingsRightRailProps} props
 * @returns {unknown}
 */
export default function HoldingsRightRail(props) {
  const { holdings = [], holdingDossiers = [], dailyReport = null, alerts = [] } = props
  const actions = buildTodayActions({
    holdings,
    dossiers: holdingDossiers,
    dailyReport,
    alerts,
  })

  return (
    <aside
      data-testid="holdings-right-rail"
      style={{
        display: 'grid',
        gap: 10,
        alignContent: 'start',
      }}
    >
      <PrincipleSummary />
      <TodayDoCard items={actions.doItems} />
      <TodayDontCard items={actions.dontItems} />
      <RiskAlertCard items={actions.riskItems} />
    </aside>
  )
}
