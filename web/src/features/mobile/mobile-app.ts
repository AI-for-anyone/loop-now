// Marker appended to the WebView user agent by the Loop Now mobile app (mobile/src/webview/HostWebView.tsx),
// e.g. "LoopNowApp/0.1.0".
export const MOBILE_APP_UA_TOKEN = 'LoopNowApp'

const MOBILE_APP_UA_PATTERN = /(?:^|\s)LoopNowApp(?:\/[^\s]+)?(?:\s|$)/

// True when the console is loaded inside the Loop Now mobile app's WebView.
// Using the WebView user agent suffix avoids mutating URLs (preserving /pair#code hashes and query parameters),
// survives reloads and SPA navigation without storage, and is available synchronously before the first paint.
export function inMobileApp(userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : ''): boolean {
  return MOBILE_APP_UA_PATTERN.test(userAgent)
}
