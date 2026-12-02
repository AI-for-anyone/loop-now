// Strict WebView navigation allowlist for Loop Now host consoles.
// Only https://<that host's hostname> and the Loop Now relay origins may load inside the WebView.
// file:// and executable/internal schemes are always blocked; all other http(s)/mailto/tel links
// open in the system browser.

export type WebViewNavigationDecision =
  | { kind: 'allow' }
  | { kind: 'relay-open'; hostId: string }
  | { kind: 'external'; url: string }
  | { kind: 'block'; reason: 'file_scheme' | 'disallowed_scheme' | 'invalid_url' }

const BLOCKED_SCHEMES = new Set([
  'file:',
  'javascript:',
  'data:',
  'blob:',
  'content:',
  'intent:',
  'vbscript:',
  'about:',
])

const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:'])

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, '')
}

function normalizeOriginSet(relayOrigins: readonly string[]): Set<string> {
  const result = new Set<string>()
  for (const raw of relayOrigins) {
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        result.add(parsed.origin.toLowerCase())
      }
    } catch {
      // Skip invalid relay origin entries.
    }
  }
  return result
}

export function classifyWebViewUrl(
  rawUrl: string,
  hostHostname: string,
  relayOrigins: readonly string[],
): WebViewNavigationDecision {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { kind: 'block', reason: 'invalid_url' }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { kind: 'block', reason: 'invalid_url' }
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'file:') {
    return { kind: 'block', reason: 'file_scheme' }
  }
  if (BLOCKED_SCHEMES.has(protocol)) {
    return { kind: 'block', reason: 'disallowed_scheme' }
  }

  const normalizedTargetHost = normalizeHostname(hostHostname)
  const normalizedUrlHost = normalizeHostname(parsed.hostname)

  // Allow the active computer's own HTTPS origin (default port 443 only).
  if (
    protocol === 'https:' &&
    normalizedTargetHost !== '' &&
    normalizedUrlHost === normalizedTargetHost &&
    (parsed.port === '' || parsed.port === '443')
  ) {
    return { kind: 'allow' }
  }

  // Allow relay origins; intercept /open/<hostId> links so the native shell handles switching/re-pairing.
  const allowedRelayOrigins = normalizeOriginSet(relayOrigins)
  if (allowedRelayOrigins.has(parsed.origin.toLowerCase())) {
    const openMatch = parsed.pathname.match(/^\/open\/([^/]+)\/?$/)
    if (openMatch && openMatch[1]) {
      try {
        return { kind: 'relay-open', hostId: decodeURIComponent(openMatch[1]) }
      } catch {
        return { kind: 'relay-open', hostId: openMatch[1] }
      }
    }
    return { kind: 'allow' }
  }

  if (EXTERNAL_SCHEMES.has(protocol)) {
    return { kind: 'external', url: parsed.toString() }
  }

  return { kind: 'block', reason: 'disallowed_scheme' }
}

export function isExpectedHostPairUrl(redirectTo: string, hostHostname: string): boolean {
  try {
    const parsed = new URL(redirectTo)
    const normalizedTarget = normalizeHostname(hostHostname)
    return (
      parsed.protocol === 'https:' &&
      normalizeHostname(parsed.hostname) === normalizedTarget &&
      (parsed.port === '' || parsed.port === '443') &&
      parsed.pathname === '/pair' &&
      parsed.hash.length > 1
    )
  } catch {
    return false
  }
}

// Frames inside an allowed page (about:srcdoc, blob: previews, embeds) may load, except local files
// and script URLs.
export function isSubframeUrlAllowed(rawUrl: string): boolean {
  const scheme = rawUrl.trim().toLowerCase().split(':', 1)[0]
  return scheme !== '' && scheme !== 'file' && scheme !== 'javascript' && scheme !== 'vbscript'
}
