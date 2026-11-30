import { parseWebViewBridgeMessage, WEBVIEW_BRIDGE_SCRIPT } from './bridge'

describe('WebView bridge', () => {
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
