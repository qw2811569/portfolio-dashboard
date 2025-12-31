// ④ MIT Press · 品牌色 · 採用 Migrant Journal 的版型結構
// 採用網站色：bone #E7E0D6 / ink #0B120E / cta 橘 #EC662D
// 字體：Cormorant Garamond + EB Garamond + Noto Serif TC + DM Mono
// 版型：封面深色 + 目錄、內頁左側章節色塊 + 兩欄主文 + 三層 marginalia + 大數字圖

const MITBRAND = {
  bone: '#E7E0D6',
  boneSoft: '#FAFAFA',
  boneDeep: '#D9D3D1',
  surface: '#EFEEEC',
  ink: '#0B120E',
  inkSoft: '#2F3232',
  iron: '#838585',
  cta: '#EC662D',
}

function Style04Cover({ data }) {
  return (
    <div
      style={{
        width: 595,
        height: 842,
        background: '#FFFFFF',
        color: MITBRAND.ink,
        position: 'relative',
        overflow: 'hidden',
        fontFamily: '"EB Garamond", serif',
      }}
    >
      {/* 頂雙線 */}
      <div
        style={{
          position: 'absolute',
          top: 56,
          left: 56,
          right: 56,
          height: 1,
          background: MITBRAND.ink,
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: 60,
          left: 56,
          right: 56,
          height: 1,
          background: MITBRAND.ink,
        }}
      />

      <div
        style={{
          position: 'absolute',
          top: 76,
          left: 56,
          right: 56,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 9,
          letterSpacing: '0.3em',
          textTransform: 'uppercase',
          color: MITBRAND.ink,
        }}
      >
        <span>順 · Shun</span>
        <span>Vol. I · No. XLVII</span>
      </div>

      {/* C 版重做 — 黑色窄高條當「書脊」貼左邊，主標在白底大字 */}
      {/* 左側書脊：縱排日期，全黑窄條 */}
      <div
        style={{
          position: 'absolute',
          top: 130,
          left: 56,
          width: 56,
          height: 580,
          background: MITBRAND.ink,
          color: '#FFFFFF',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '24px 0',
          alignItems: 'center',
        }}
      >
        <div
          style={{
            writingMode: 'vertical-rl',
            transform: 'rotate(180deg)',
            fontFamily: '"DM Mono", monospace',
            fontSize: 10,
            letterSpacing: '0.3em',
            textTransform: 'uppercase',
            color: '#FFFFFF',
          }}
        >
          MON · 28 IV MMXXV
        </div>
        <div
          style={{
            fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
            fontWeight: 900,
            fontSize: 22,
            color: MITBRAND.cta,
            letterSpacing: '-0.02em',
            lineHeight: 1,
            textAlign: 'center',
          }}
        >
          順
        </div>
        <div
          style={{
            writingMode: 'vertical-rl',
            fontFamily: '"DM Mono", monospace',
            fontSize: 9,
            letterSpacing: '0.3em',
            textTransform: 'uppercase',
            color: '#FFFFFF',
            opacity: 0.6,
          }}
        >
          № 047
        </div>
      </div>

      {/* 主標 — 白底大字粗黑體，跟書脊對話 */}
      <div style={{ position: 'absolute', top: 150, left: 140, right: 56 }}>
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 13,
            color: MITBRAND.cta,
            letterSpacing: '0.04em',
            marginBottom: 28,
          }}
        >
          An edition prepared for a single reader.
          <br />
          <span style={{ color: MITBRAND.iron }}>—— for 你</span>
        </div>
        <div
          style={{
            fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
            fontWeight: 900,
            fontSize: 96,
            lineHeight: 0.92,
            letterSpacing: '-0.04em',
            color: MITBRAND.ink,
          }}
        >
          2025.
          <br />
          04.28
        </div>
        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: `2px solid ${MITBRAND.ink}`,
            fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
            fontWeight: 900,
            fontSize: 56,
            lineHeight: 1,
            letterSpacing: '-0.03em',
            color: MITBRAND.cta,
          }}
        >
          收盤分析
        </div>
        <div
          style={{
            marginTop: 14,
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 16,
            color: MITBRAND.inkSoft,
            letterSpacing: '0.02em',
          }}
        >
          A Tailwind Day.
        </div>
      </div>

      {/* 目錄 */}
      <div
        style={{
          position: 'absolute',
          top: 540,
          left: 140,
          right: 56,
          paddingTop: 14,
          borderTop: `1px solid ${MITBRAND.ink}`,
        }}
      >
        <div
          style={{
            fontFamily: '"DM Mono", monospace',
            fontSize: 9,
            letterSpacing: '0.25em',
            textTransform: 'uppercase',
            color: MITBRAND.cta,
            marginBottom: 10,
          }}
        >
          contents
        </div>
        {[
          { sec: '§1', title: "今日之力 · On the day's gain", p: '07' },
          { sec: '§2', title: "一友之信 · A friend's letter", p: '14' },
          { sec: '§3', title: '持有之倫 · The ethic of holding', p: '22' },
          { sec: '§4', title: '明日之問 · A question for tomorrow', p: '31' },
        ].map((c, i) => (
          <div
            key={i}
            style={{
              display: 'grid',
              gridTemplateColumns: '30px 1fr auto',
              padding: '8px 0',
              borderBottom: i === 3 ? 'none' : `1px dotted ${MITBRAND.boneDeep}`,
              fontFamily: '"Noto Serif TC", serif',
              fontSize: 12,
              color: MITBRAND.ink,
              alignItems: 'baseline',
            }}
          >
            <div
              style={{
                fontFamily: '"Cormorant Garamond", serif',
                fontStyle: 'italic',
                color: MITBRAND.cta,
              }}
            >
              {c.sec}
            </div>
            <div>{c.title}</div>
            <div style={{ fontFamily: '"DM Mono", monospace', fontSize: 10, color: MITBRAND.iron }}>
              {c.p}
            </div>
          </div>
        ))}
      </div>

      {/* 底部雙線 */}
      <div
        style={{
          position: 'absolute',
          bottom: 60,
          left: 56,
          right: 56,
          height: 1,
          background: MITBRAND.ink,
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: 56,
          left: 56,
          right: 56,
          height: 1,
          background: MITBRAND.ink,
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: 32,
          left: 56,
          right: 56,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 9,
          letterSpacing: '0.22em',
          textTransform: 'uppercase',
          color: MITBRAND.ink,
        }}
      >
        <span>Mon · 28 Apr · MMXXV</span>
        <span>Edition for 你</span>
      </div>
    </div>
  )
}

function Style04Page({ data }) {
  return (
    <div
      style={{
        width: 595,
        height: 842,
        background: '#FFFFFF',
        color: MITBRAND.ink,
        position: 'relative',
        overflow: 'hidden',
        fontFamily: '"EB Garamond", serif',
      }}
    >
      {/* 頁眉 */}
      <div
        style={{
          position: 'absolute',
          top: 36,
          left: 56,
          right: 56,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 8,
          letterSpacing: '0.22em',
          textTransform: 'uppercase',
          color: MITBRAND.iron,
        }}
      >
        <span>28 · IV · MMXXV</span>
        <span
          style={{
            fontStyle: 'italic',
            textTransform: 'none',
            letterSpacing: '0.05em',
            fontFamily: '"Cormorant Garamond", serif',
            fontSize: 11,
            color: MITBRAND.ink,
          }}
        >
          §1 · on the day's gain
        </span>
        <span>p. 07</span>
      </div>

      {/* 章節色塊 — 取自 4-A，左側窄條 */}
      <div
        style={{
          position: 'absolute',
          top: 70,
          left: 56,
          width: 4,
          height: 740,
          background: MITBRAND.ink,
        }}
      />

      {/* 章節編號 + 標題 */}
      <div style={{ position: 'absolute', top: 88, left: 76, right: 220 }}>
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontSize: 14,
            fontStyle: 'italic',
            color: MITBRAND.cta,
            letterSpacing: '0.05em',
          }}
        >
          § 1.1
        </div>
        <div
          style={{
            fontFamily: '"Cormorant Garamond", "Noto Serif TC", serif',
            fontSize: 44,
            fontWeight: 400,
            lineHeight: 1.1,
            letterSpacing: '-0.01em',
            color: MITBRAND.ink,
            marginTop: 4,
          }}
        >
          Where the <em style={{ fontStyle: 'italic', color: MITBRAND.cta }}>+0.61%</em>
          <br />
          came from.
        </div>
        <div
          style={{
            marginTop: 8,
            fontFamily: '"Noto Serif TC", serif',
            fontSize: 15,
            color: MITBRAND.inkSoft,
            lineHeight: 1.5,
          }}
        >
          那 +7,560 從何而來
        </div>
      </div>

      {/* 主文兩欄 */}
      <div
        style={{
          position: 'absolute',
          top: 280,
          left: 76,
          right: 220,
          columnCount: 2,
          columnGap: 24,
          fontFamily: '"Noto Serif TC", serif',
          fontSize: 11.5,
          lineHeight: 1.85,
          color: MITBRAND.ink,
          textAlign: 'justify',
        }}
      >
        <p style={{ margin: '0 0 12px' }}>
          <span
            style={{
              fontFamily: '"Cormorant Garamond", serif',
              fontSize: 56,
              float: 'left',
              lineHeight: 0.85,
              marginRight: 5,
              marginTop: 4,
              color: MITBRAND.cta,
              fontWeight: 400,
            }}
          >
            今
          </span>
          日的 +7,560 中，有 5,820 來自台積電——換算之，約莫四分之三的力氣，是一位老朋友替你扛下的。
        </p>
        <p style={{ margin: '0 0 12px', textIndent: '1.5em' }}>
          這不是壞事。但它應當被記下：當組合的順風日來自一處，逆風日也將來自同處。
        </p>
        <p style={{ margin: '0 0 12px', textIndent: '1.5em' }}>
          你已持有它 412 天。這是它第 89
          次替你扛下單日最大貢獻——平均每四到五個交易日，它就會以這個姿態出現。
        </p>
      </div>

      {/* 三層 marginalia */}
      <div style={{ position: 'absolute', top: 280, right: 56, width: 140 }}>
        {/* 大數字 */}
        <div
          style={{ paddingBottom: 16, borderBottom: `1px solid ${MITBRAND.ink}`, marginBottom: 16 }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.22em',
              textTransform: 'uppercase',
              color: MITBRAND.cta,
              marginBottom: 6,
            }}
          >
            fig. 1.1
          </div>
          <div
            style={{
              fontFamily: '"Cormorant Garamond", serif',
              fontSize: 56,
              lineHeight: 0.9,
              color: MITBRAND.cta,
              letterSpacing: '-0.03em',
              fontWeight: 400,
            }}
          >
            77<span style={{ fontSize: 26 }}>%</span>
          </div>
          <div
            style={{
              fontFamily: '"Noto Serif TC", serif',
              fontSize: 10,
              color: MITBRAND.inkSoft,
              lineHeight: 1.5,
              marginTop: 4,
            }}
          >
            單檔貢獻佔比
          </div>
        </div>

        {/* 旁註 a */}
        <div
          style={{
            paddingLeft: 10,
            borderLeft: `2px solid ${MITBRAND.cta}`,
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 13,
            lineHeight: 1.45,
            color: MITBRAND.inkSoft,
            marginBottom: 24,
          }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: MITBRAND.cta,
              marginBottom: 4,
              fontStyle: 'normal',
            }}
          >
            note 1.1.a
          </div>
          The 89th time
          <br />a friend has
          <br />
          carried the day
          <br />
          since you began.
        </div>

        {/* 旁註 b 中文 */}
        <div
          style={{
            paddingLeft: 10,
            borderLeft: `2px solid ${MITBRAND.cta}`,
            fontFamily: '"Noto Serif TC", serif',
            fontSize: 11,
            lineHeight: 1.7,
            color: MITBRAND.ink,
          }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: MITBRAND.cta,
              marginBottom: 4,
            }}
          >
            note 1.1.b
          </div>
          四分之三的順風
          <br />
          來自單一處。
        </div>
      </div>

      {/* 引文 */}
      <div
        style={{
          position: 'absolute',
          left: 76,
          right: 56,
          bottom: 130,
          paddingTop: 18,
          borderTop: `1px solid ${MITBRAND.ink}`,
        }}
      >
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 22,
            lineHeight: 1.4,
            color: MITBRAND.ink,
            textAlign: 'center',
            padding: '0 40px',
          }}
        >
          "When the wind comes from one direction,
          <br />
          so will the storm."
        </div>
        <div
          style={{
            marginTop: 8,
            textAlign: 'center',
            fontFamily: '"DM Mono", monospace',
            fontSize: 8,
            letterSpacing: '0.22em',
            textTransform: 'uppercase',
            color: MITBRAND.iron,
          }}
        >
          —— editorial, §1.1
        </div>
      </div>

      {/* 頁腳 */}
      <div
        style={{
          position: 'absolute',
          bottom: 36,
          left: 76,
          right: 56,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 8,
          letterSpacing: '0.22em',
          textTransform: 'uppercase',
          color: MITBRAND.iron,
        }}
      >
        <span>順</span>
        <span
          style={{
            fontStyle: 'italic',
            textTransform: 'none',
            fontFamily: '"Cormorant Garamond", serif',
            fontSize: 11,
            color: MITBRAND.ink,
          }}
        >
          a quiet daily
        </span>
        <span>07</span>
      </div>
    </div>
  )
}

Object.assign(window, { Style04Cover, Style04Page })
