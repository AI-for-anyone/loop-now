import { describe, expect, it } from 'vitest'
import { visitCounterReportOrigin, visitCounterScriptOrigin, visitCounterTag, withVisitCounter } from '../scripts/visit-counter'

const tag = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "041e392a33dc4c128e8ceadfd203169b"}'></script>`

describe('visitCounterTag', () => {
  it("is Cloudflare Web Analytics' snippet for loop-now.app", () => {
    expect(visitCounterTag).toBe(tag)
    expect(visitCounterScriptOrigin).toBe('https://static.cloudflareinsights.com')
    expect(visitCounterReportOrigin).toBe('https://cloudflareinsights.com')
  })

  it('names only the site tag, so the script reports to cloudflareinsights.com and follows in-page navigation', () => {
    // beacon.min.js posts to https://cloudflareinsights.com/cdn-cgi/rum when the settings have no "version" (that is the
    // automatic setup's, which posts to the page's own /cdn-cgi/rum) and no "send"; with no "spa" it counts each page
    // the single-page site moves to.
    const settings = JSON.parse(/data-cf-beacon='([^']*)'/.exec(visitCounterTag)![1]!)
    expect(settings).toEqual({ token: '041e392a33dc4c128e8ceadfd203169b' })
  })
})

describe('withVisitCounter', () => {
  const page = '<!DOCTYPE html>\n<html lang="en">\n  <head>\n    <title>A</title>\n  </head>\n  <body>\n    <div id="app"></div>\n  </body>\n</html>'

  it('puts the snippet at the end of the body, once, and changes nothing else', () => {
    expect(withVisitCounter(page)).toBe(page.replace('  </body>', `  ${tag}\n</body>`))
  })

  it('refuses a page that has no end of body or already counts its visits, rather than counting nothing or twice', () => {
    expect(() => withVisitCounter('<html><head></head></html>')).toThrow(/<\/body>/)
    expect(() => withVisitCounter(withVisitCounter(page))).toThrow(/already/)
  })

  it("lets the counter through a policy the page sets itself (the demo console's connect-src 'self')", () => {
    const demo = `<head>\n<meta charset="UTF-8" />\n<meta http-equiv="Content-Security-Policy" content="connect-src 'self'" />\n</head><body></body>`
    expect(withVisitCounter(demo)).toContain(`<meta http-equiv="Content-Security-Policy" content="connect-src 'self' https://cloudflareinsights.com" />`)
  })

  it("adds the counter's script and report to the directives that would stop them, and leaves the rest as it is", () => {
    const policy = (content: string) =>
      /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(withVisitCounter(`<head><meta http-equiv="Content-Security-Policy" content="${content}"></head><body></body>`))![1]
    expect(policy("script-src 'self'; img-src 'self'")).toBe("script-src 'self' https://static.cloudflareinsights.com; img-src 'self'")
    // A missing directive falls back to default-src: the counter gets its own, with default-src's sources.
    expect(policy("default-src 'self'")).toBe("default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com")
    // 'none' allows nothing only on its own.
    expect(policy("connect-src 'none'")).toBe('connect-src https://cloudflareinsights.com')
    // Nothing to widen: a policy that stops neither.
    expect(policy("img-src 'self'")).toBe("img-src 'self'")
  })
})
