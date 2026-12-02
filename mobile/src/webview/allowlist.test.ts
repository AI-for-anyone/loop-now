import { classifyWebViewUrl, isExpectedHostPairUrl, isSubframeUrlAllowed } from './allowlist'

const RELAY_ORIGINS = ['https://relay.loop-now.app', 'https://loop-now.app']
const HOST = 'studio1234.loop-now.app'

describe('WebView URL allowlist', () => {
  it('allows HTTPS URLs on the active host hostname', () => {
    expect(classifyWebViewUrl('https://studio1234.loop-now.app/', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'allow',
    })
    expect(classifyWebViewUrl('https://studio1234.loop-now.app/pair#one-time-code', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'allow',
    })
    expect(classifyWebViewUrl('https://STUDIO1234.loop-now.app/p/demo/agents?tab=1', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'allow',
    })
  })

  it('allows relay origins and intercepts /open/{hostId} for native handling', () => {
    expect(classifyWebViewUrl('https://loop-now.app/', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'allow',
    })
    expect(classifyWebViewUrl('https://relay.loop-now.app/healthz', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'allow',
    })
    expect(classifyWebViewUrl('https://loop-now.app/open/host_abc', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'relay-open',
      hostId: 'host_abc',
    })
  })

  it('routes other hosts, sibling subdomains, and external websites to the system browser', () => {
    expect(classifyWebViewUrl('https://other9999.loop-now.app/', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'external',
      url: 'https://other9999.loop-now.app/',
    })
    expect(classifyWebViewUrl('https://studio1234.loop-now.app.evil.example/', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'external',
      url: 'https://studio1234.loop-now.app.evil.example/',
    })
    expect(classifyWebViewUrl('https://example.com/docs', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'external',
      url: 'https://example.com/docs',
    })
    expect(classifyWebViewUrl('http://studio1234.loop-now.app/', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'external',
      url: 'http://studio1234.loop-now.app/',
    })
    expect(classifyWebViewUrl('mailto:support@example.com', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'external',
      url: 'mailto:support@example.com',
    })
  })

  it('blocks file:// and dangerous schemes completely', () => {
    expect(classifyWebViewUrl('file:///etc/passwd', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'file_scheme',
    })
    expect(classifyWebViewUrl('FILE:///data/user/0/app.loopnow.mobile/files', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'file_scheme',
    })
    expect(classifyWebViewUrl('javascript:alert(1)', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'disallowed_scheme',
    })
    expect(classifyWebViewUrl('data:text/html,<script>alert(1)</script>', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'disallowed_scheme',
    })
    expect(classifyWebViewUrl('intent://scan/#Intent;end', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'disallowed_scheme',
    })
    expect(classifyWebViewUrl('not a url', HOST, RELAY_ORIGINS)).toEqual({
      kind: 'block',
      reason: 'invalid_url',
    })
  })

  it('lets frames inside the page load, except local files and script URLs', () => {
    expect(isSubframeUrlAllowed('about:srcdoc')).toBe(true)
    expect(isSubframeUrlAllowed('about:blank')).toBe(true)
    expect(isSubframeUrlAllowed('blob:https://studio.loop-now.app/5f1c')).toBe(true)
    expect(isSubframeUrlAllowed('https://studio.loop-now.app/raw/x')).toBe(true)
    expect(isSubframeUrlAllowed('https://example.org/embed')).toBe(true)
    expect(isSubframeUrlAllowed('file:///etc/hosts')).toBe(false)
    expect(isSubframeUrlAllowed('FILE:///etc/hosts')).toBe(false)
    expect(isSubframeUrlAllowed(' javascript:alert(1)')).toBe(false)
    expect(isSubframeUrlAllowed('vbscript:x')).toBe(false)
    expect(isSubframeUrlAllowed('')).toBe(false)
  })

  it('validates expected host /pair#<code> URLs', () => {
    expect(isExpectedHostPairUrl('https://studio1234.loop-now.app/pair#abc123', HOST)).toBe(true)
    expect(isExpectedHostPairUrl('https://studio1234.loop-now.app/pair', HOST)).toBe(false)
    expect(isExpectedHostPairUrl('https://other.loop-now.app/pair#abc123', HOST)).toBe(false)
    expect(isExpectedHostPairUrl('http://studio1234.loop-now.app/pair#abc123', HOST)).toBe(false)
  })
})
