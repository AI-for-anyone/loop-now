import {
  buildWebViewApplicationName,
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

  it('terminates injected script with true for Android/iOS compatibility', () => {
    expect(WEBVIEW_BRIDGE_SCRIPT.trim().endsWith('true;')).toBe(true)
    expect(WEBVIEW_BRIDGE_SCRIPT).toContain('/api/v1/context')
  })
})
