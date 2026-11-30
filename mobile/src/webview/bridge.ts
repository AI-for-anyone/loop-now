// Minimal JavaScript bridge injected into host WebViews.
// Purpose:
// 1. Detect HTTP 401 responses from same-origin /api/v1/ requests so the native shell can
//    re-run the relay open flow automatically when the console displays its pairing gate.
// 2. Detect successful /api/v1/context responses to confirm the device session cookie is active.
// 3. Report document title updates for the native header.

// User-agent suffix appended to host WebViews so the embedded console hides controls the app bar already owns.
export const WEBVIEW_USER_AGENT_APP_NAME = 'LoopNowApp'

export function buildWebViewApplicationName(appVersion: string): string {
  const version = appVersion.trim().replace(/\s+/g, '')
  return version ? `${WEBVIEW_USER_AGENT_APP_NAME}/${version}` : WEBVIEW_USER_AGENT_APP_NAME
}

export type WebViewBridgeMessage =
  | { type: 'unauthenticated' }
  | { type: 'authenticated' }
  | { type: 'title'; title: string }

export const WEBVIEW_BRIDGE_SCRIPT = `(function() {
  if (window.__loopNowMobileBridgeInstalled) return;
  window.__loopNowMobileBridgeInstalled = true;
  var seenAuthResult = false;

  function post(payload) {
    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function reportTitle() {
    if (typeof document !== 'undefined' && typeof document.title === 'string') {
      post({ type: 'title', title: document.title });
    }
  }

  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      var reqUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input || ''));
      return origFetch.apply(this, arguments).then(function(res) {
        try {
          var parsed = new URL(reqUrl, window.location.href);
          if (parsed.origin === window.location.origin && parsed.pathname.indexOf('/api/v1/') === 0) {
            if (res.status === 401 && window.location.pathname !== '/pair') {
              seenAuthResult = true;
              post({ type: 'unauthenticated' });
            } else if (res.ok && parsed.pathname === '/api/v1/context') {
              seenAuthResult = true;
              post({ type: 'authenticated' });
            }
          }
        } catch (_) {}
        return res;
      });
    };

    // Fallback for cached console loads where /api/v1/context ran before onPageStarted injected this bridge.
    setTimeout(function() {
      if (seenAuthResult || window.location.pathname === '/pair') return;
      origFetch('/api/v1/context', { credentials: 'same-origin' }).then(function(res) {
        if (seenAuthResult || window.location.pathname === '/pair') return;
        if (res.status === 401) {
          seenAuthResult = true;
          post({ type: 'unauthenticated' });
        } else if (res.ok) {
          seenAuthResult = true;
          post({ type: 'authenticated' });
        }
      }).catch(function() {});
    }, 900);
  }

  ['pushState', 'replaceState'].forEach(function(method) {
    var orig = history[method];
    if (typeof orig === 'function') {
      history[method] = function() {
        var ret = orig.apply(this, arguments);
        setTimeout(reportTitle, 0);
        return ret;
      };
    }
  });
  window.addEventListener('popstate', reportTitle);
  document.addEventListener('DOMContentLoaded', reportTitle);
})(); true;`

export function parseWebViewBridgeMessage(raw: string): WebViewBridgeMessage | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as { type?: unknown; title?: unknown }
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.type === 'unauthenticated') return { type: 'unauthenticated' }
    if (parsed.type === 'authenticated') return { type: 'authenticated' }
    if (parsed.type === 'title' && typeof parsed.title === 'string') {
      return { type: 'title', title: parsed.title }
    }
    return null
  } catch {
    return null
  }
}
