import {
  buildWebViewApplicationName,
  isDarkColor,
  parseBarColor,
  parseWebViewBridgeMessage,
  WEBVIEW_BRIDGE_SCRIPT,
  WEBVIEW_USER_AGENT_APP_NAME,
} from './bridge'

describe('WebView bridge', () => {
  it('formats the LoopNowApp user-agent application suffix with the app version', () => {
    expect(WEBVIEW_USER_AGENT_APP_NAME).toBe('LoopNowApp')
    expect(buildWebViewApplicationName('0.1.0')).toBe('LoopNowApp/0.1.0')
    expect(buildWebViewApplicationName(' 0.2.1-beta.1 ')).toBe('LoopNowApp/0.2.1-beta.1')
    expect(buildWebViewApplicationName('   ')).toBe('LoopNowApp')
  })

  it('parses valid bridge messages', () => {
    expect(parseWebViewBridgeMessage('{"type":"unauthenticated"}')).toEqual({
      type: 'unauthenticated',
    })
    expect(parseWebViewBridgeMessage('{"type":"authenticated"}')).toEqual({
      type: 'authenticated',
    })
    expect(parseWebViewBridgeMessage('{"type":"title","title":"Loop Now — Agents"}')).toEqual({
      type: 'title',
      title: 'Loop Now — Agents',
    })
  })

  it('ignores invalid or unknown payloads', () => {
    expect(parseWebViewBridgeMessage('')).toBeNull()
    expect(parseWebViewBridgeMessage('not-json')).toBeNull()
    expect(parseWebViewBridgeMessage('{"type":"other"}')).toBeNull()
    expect(parseWebViewBridgeMessage('{"type":"title","title":123}')).toBeNull()
  })

  it("parses the console's phone-bar state and app actions", () => {
    expect(parseWebViewBridgeMessage('{"type":"phone-bar","shown":true,"background":"rgb(250, 250, 250)"}')).toEqual({
      type: 'phone-bar',
      shown: true,
      background: 'rgb(250, 250, 250)',
    })
    expect(parseWebViewBridgeMessage('{"type":"phone-bar","shown":false,"background":null}')).toEqual({
      type: 'phone-bar',
      shown: false,
      background: null,
    })
    // Only hex and rgb()/rgba() colours reach the app's styles.
    expect(parseWebViewBridgeMessage('{"type":"phone-bar","shown":true,"background":"url(x)"}')).toEqual({
      type: 'phone-bar',
      shown: true,
      background: null,
    })
    expect(parseWebViewBridgeMessage('{"type":"phone-bar","shown":"yes"}')).toBeNull()
    expect(parseWebViewBridgeMessage('{"type":"show-computers"}')).toEqual({ type: 'show-computers' })
    expect(parseWebViewBridgeMessage('{"type":"reload"}')).toEqual({ type: 'reload' })
    expect(parseWebViewBridgeMessage('{"type":"open-settings"}')).toEqual({ type: 'open-settings' })
  })

  it('accepts only plain colours for the bar and tells dark ones apart', () => {
    expect(parseBarColor('#F3EFE6')).toBe('#F3EFE6')
    expect(parseBarColor(' rgba(0, 0, 0, 0.5) ')).toBe('rgba(0, 0, 0, 0.5)')
    expect(parseBarColor('red; background: url(x)')).toBeNull()
    expect(parseBarColor(42)).toBeNull()
    expect(isDarkColor('rgb(0, 0, 0)')).toBe(true)
    expect(isDarkColor('#000')).toBe(true)
    expect(isDarkColor('rgb(250, 250, 250)')).toBe(false)
    expect(isDarkColor('#F3EFE6')).toBe(false)
  })

  it('tells the console that this app takes its actions', () => {
    expect(WEBVIEW_BRIDGE_SCRIPT).toContain('window.__loopNowAppActions = 1')
  })

  it('terminates injected script with true for Android/iOS compatibility', () => {
    expect(WEBVIEW_BRIDGE_SCRIPT.trim().endsWith('true;')).toBe(true)
    expect(WEBVIEW_BRIDGE_SCRIPT).toContain('/api/v1/context')
  })
})
