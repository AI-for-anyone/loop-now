import { describe, expect, it } from 'vitest'
import { inMobileApp } from './mobile-app'

describe('inMobileApp', () => {
  it('recognizes the LoopNowApp user agent token appended by the mobile WebView', () => {
    expect(
      inMobileApp(
        'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/133.0.0.0 Mobile Safari/537.36 LoopNowApp/0.1.0',
      ),
    ).toBe(true)
    expect(
      inMobileApp(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LoopNowApp/0.2.3-beta.1',
      ),
    ).toBe(true)
    expect(inMobileApp('LoopNowApp')).toBe(true)
  })

  it('returns false for regular desktop and mobile browsers and unrelated tokens', () => {
    expect(
      inMobileApp(
        'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe(false)
    expect(inMobileApp('Mozilla/5.0 NotLoopNowApp/0.1.0')).toBe(false)
    expect(inMobileApp('Mozilla/5.0 LoopNowAppExtra/0.1.0')).toBe(false)
    expect(inMobileApp('')).toBe(false)
  })
})
