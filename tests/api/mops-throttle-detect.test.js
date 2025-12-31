import { describe, expect, it } from 'vitest'

import { detectMopsHtmlThrottle } from '../../api/_lib/mops-throttle-detect.js'

describe('detectMopsHtmlThrottle', () => {
  it('detects Chinese MOPS busy/throttle pages', () => {
    expect(
      detectMopsHtmlThrottle(`
        <html>
          <body>
            <div class="message">查詢過於頻繁，系統忙碌，請稍後再試。</div>
          </body>
        </html>
      `)
    ).toBe(true)
  })

  it('detects English rate-limit pages case-insensitively', () => {
    expect(
      detectMopsHtmlThrottle(`
        <html><body>Too Many Requests. Please wait; RATE LIMIT throttle active.</body></html>
      `)
    ).toBe(true)
  })

  it('does not treat normal no-data MOPS table HTML as throttle', () => {
    expect(
      detectMopsHtmlThrottle(`
        <table>
          <tr><th>公司代號</th><th>公司名稱</th><th>營業收入</th></tr>
          <tr><td colspan="3">查無資料</td></tr>
        </table>
      `)
    ).toBe(false)
  })
})
