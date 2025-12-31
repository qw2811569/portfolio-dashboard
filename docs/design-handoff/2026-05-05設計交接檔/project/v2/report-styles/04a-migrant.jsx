// ④-A · Migrant Journal · 品牌色版
// 採用網站色：bone #E7E0D6 / ink #0B120E / cta 橘 #EC662D
// 字體：Cormorant Garamond + EB Garamond + Noto Serif TC + DM Mono
// 結構：彩色章節色塊 + 三層 marginalia + 大數字當圖表 — 全部換到品牌色

const BRAND = {
  bone: '#E7E0D6',
  boneSoft: '#FAFAFA',
  boneDeep: '#D9D3D1',
  surface: '#EFEEEC',
  ink: '#0B120E',
  inkSoft: '#2F3232',
  iron: '#838585',
  cta: '#EC662D',
  ctaSoft: '#F0A145',
}

function Style04ACover({ data }) {
  return (
    <div
      style={{
        width: 595,
        height: 842,
        background: '#FFFFFF',
        color: BRAND.ink,
        position: 'relative',
        overflow: 'hidden',
        fontFamily: '"EB Garamond", serif',
      }}
    >
      {/* 頂部刊頭 */}
      <div
        style={{
          position: 'absolute',
          top: 56,
          left: 56,
          right: 56,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 9,
          letterSpacing: '0.3em',
          textTransform: 'uppercase',
          color: BRAND.ink,
        }}
      >
        <span>順 · Shun · Vol. I</span>
        <span>No. 047</span>
      </div>
      <div
        style={{
          position: 'absolute',
          top: 88,
          left: 56,
          right: 56,
          height: 1,
          background: BRAND.ink,
        }}
      />

      {/* D 版重做 — 極端比例：超大 28、其餘小字當註腳，建立視覺事件 */}
      {/* 主視覺事件：超大數字 28 */}
      <div
        style={{
          position: 'absolute',
          top: 110,
          left: 30,
          fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
          fontWeight: 900,
          fontSize: 540,
          lineHeight: 0.78,
          letterSpacing: '-0.06em',
          color: BRAND.ink,
        }}
      >
        28
      </div>

      {/* 橘色「收盤分析」垂直貼在 28 右側 */}
      <div
        style={{
          position: 'absolute',
          top: 200,
          right: 56,
          writingMode: 'vertical-rl',
          fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
          fontWeight: 900,
          fontSize: 64,
          letterSpacing: '-0.02em',
          color: BRAND.cta,
          lineHeight: 1,
        }}
      >
        收盤分析
      </div>

      {/* 年月小字塞在 28 上方左側 */}
      <div
        style={{
          position: 'absolute',
          top: 130,
          left: 56,
          fontFamily: '"DM Mono", monospace',
          fontSize: 11,
          letterSpacing: '0.3em',
          textTransform: 'uppercase',
          color: BRAND.ink,
          fontWeight: 600,
        }}
      >
        2025 · IV · MON
      </div>

      {/* 尊榮小語 — 跨在 28 下方，當作底線 */}
      <div
        style={{
          position: 'absolute',
          top: 580,
          left: 56,
          right: 56,
          paddingTop: 16,
          borderTop: `2px solid ${BRAND.ink}`,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
        }}
      >
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 16,
            color: BRAND.cta,
            letterSpacing: '0.02em',
            lineHeight: 1.4,
          }}
        >
          An edition prepared
          <br />
          for a single reader.
        </div>
        <div
          style={{
            textAlign: 'right',
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 22,
            color: BRAND.ink,
            letterSpacing: '0.01em',
          }}
        >
          A Tailwind Day.
        </div>
      </div>

      {/* 底部 — 目錄左、編號右 */}
      <div style={{ position: 'absolute', bottom: 90, left: 56, width: 280 }}>
        <div
          style={{
            fontFamily: '"DM Mono", monospace',
            fontSize: 8,
            letterSpacing: '0.25em',
            textTransform: 'uppercase',
            color: BRAND.cta,
            marginBottom: 8,
          }}
        >
          contents
        </div>
        {[
          { sec: '§1', title: '今日之力', p: '07' },
          { sec: '§2', title: '一友之信', p: '14' },
          { sec: '§3', title: '持有之倫', p: '22' },
          { sec: '§4', title: '明日之問', p: '31' },
        ].map((c, i) => (
          <div
            key={i}
            style={{
              display: 'grid',
              gridTemplateColumns: '26px 1fr auto',
              padding: '4px 0',
              fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
              fontSize: 11,
              fontWeight: 600,
              color: BRAND.ink,
              alignItems: 'baseline',
            }}
          >
            <div
              style={{
                fontFamily: '"Cormorant Garamond", serif',
                fontStyle: 'italic',
                color: BRAND.cta,
                fontWeight: 400,
              }}
            >
              {c.sec}
            </div>
            <div>{c.title}</div>
            <div
              style={{
                fontFamily: '"DM Mono", monospace',
                fontSize: 9,
                color: BRAND.iron,
                fontWeight: 400,
              }}
            >
              {c.p}
            </div>
          </div>
        ))}
      </div>

      <div style={{ position: 'absolute', bottom: 90, right: 56, textAlign: 'right' }}>
        <div
          style={{
            fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
            fontWeight: 900,
            fontSize: 64,
            lineHeight: 1,
            letterSpacing: '-0.04em',
            color: BRAND.ink,
          }}
        >
          For
          <br />你
        </div>
        <div
          style={{
            marginTop: 8,
            fontFamily: '"DM Mono", monospace',
            fontSize: 9,
            letterSpacing: '0.25em',
            textTransform: 'uppercase',
            color: BRAND.iron,
          }}
        >
          № 047
        </div>
      </div>

      {/* 底部 */}
      <div
        style={{
          position: 'absolute',
          bottom: 36,
          left: 56,
          right: 56,
          paddingTop: 8,
          borderTop: `1px solid ${BRAND.ink}`,
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: '"DM Mono", monospace',
          fontSize: 9,
          letterSpacing: '0.22em',
          textTransform: 'uppercase',
          color: BRAND.ink,
        }}
      >
        <span>Mon · 28 · IV · MMXXV</span>
        <span>順 · Shun · 047</span>
      </div>
    </div>
  )
}

function Style04APage({ data }) {
  return (
    <div
      style={{
        width: 595,
        height: 842,
        background: '#FFFFFF',
        color: BRAND.ink,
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
          color: BRAND.iron,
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
            color: BRAND.ink,
          }}
        >
          §1 · on the day's gain
        </span>
        <span>p. 07</span>
      </div>

      {/* 章節色塊 — 左側窄條，用 ink 深色 */}
      <div
        style={{
          position: 'absolute',
          top: 70,
          left: 56,
          width: 4,
          height: 740,
          background: BRAND.ink,
        }}
      />

      {/* 章節編號 */}
      <div style={{ position: 'absolute', top: 88, left: 76 }}>
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontSize: 14,
            fontStyle: 'italic',
            color: BRAND.cta,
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
            color: BRAND.ink,
            marginTop: 4,
          }}
        >
          Where the <em style={{ fontStyle: 'italic', color: BRAND.cta }}>+0.61%</em>
          <br />
          came from.
        </div>
        <div
          style={{
            marginTop: 8,
            fontFamily: '"Noto Serif TC", serif',
            fontSize: 15,
            color: BRAND.inkSoft,
            lineHeight: 1.5,
          }}
        >
          那 +7,560 從何而來
        </div>
      </div>

      {/* 主文 — 兩欄 */}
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
          color: BRAND.ink,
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
              color: BRAND.cta,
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

      {/* 三欄旁註 */}
      <div style={{ position: 'absolute', top: 280, right: 56, width: 140 }}>
        {/* 大數字 fig */}
        <div
          style={{ paddingBottom: 16, borderBottom: `1px solid ${BRAND.ink}`, marginBottom: 16 }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.22em',
              textTransform: 'uppercase',
              color: BRAND.cta,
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
              color: BRAND.cta,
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
              color: BRAND.inkSoft,
              lineHeight: 1.5,
              marginTop: 4,
            }}
          >
            單檔貢獻佔比
          </div>
        </div>

        {/* 旁註 a — 用 cta 橘細線 */}
        <div
          style={{
            paddingLeft: 10,
            borderLeft: `2px solid ${BRAND.cta}`,
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 13,
            lineHeight: 1.45,
            color: BRAND.inkSoft,
            marginBottom: 24,
          }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: BRAND.cta,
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
            borderLeft: `2px solid ${BRAND.cta}`,
            fontFamily: '"Noto Serif TC", serif',
            fontSize: 11,
            lineHeight: 1.7,
            color: BRAND.ink,
          }}
        >
          <div
            style={{
              fontFamily: '"DM Mono", monospace',
              fontSize: 8,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: BRAND.cta,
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
          borderTop: `1px solid ${BRAND.ink}`,
        }}
      >
        <div
          style={{
            fontFamily: '"Cormorant Garamond", serif',
            fontStyle: 'italic',
            fontSize: 22,
            lineHeight: 1.4,
            color: BRAND.ink,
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
            color: BRAND.iron,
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
          color: BRAND.iron,
        }}
      >
        <span>順 · 047</span>
        <span
          style={{
            fontStyle: 'italic',
            textTransform: 'none',
            fontFamily: '"Cormorant Garamond", serif',
            fontSize: 11,
            color: BRAND.ink,
          }}
        >
          a journal of holding
        </span>
        <span>07</span>
      </div>
    </div>
  )
}

Object.assign(window, { Style04ACover, Style04APage })
