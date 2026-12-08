// The website's visit counter: Cloudflare Web Analytics, set up by hand for loop-now.app, so Cloudflare injects it
// nowhere (not into the relay's pages, not into the consoles people open at their computer's <id>.loop-now.app address)
// and the site's own build puts the snippet into each of its pages: docs/.vitepress/config.ts, for the Cloudflare build
// only, into every page it renders and into the demo console's page. Its two origins are in the site's
// Content-Security-Policy (headers.ts). Plain Node, no packages: the docs build imports it.

/** Where the counter's script comes from. */
export const visitCounterScriptOrigin = 'https://static.cloudflareinsights.com'

/** Where the script reports each visit (POST /cdn-cgi/rum). */
export const visitCounterReportOrigin = 'https://cloudflareinsights.com'

/**
 * The snippet Cloudflare gives for the site loop-now.app. The token is the site's public tag, in every counted page,
 * not a secret. With nothing set but the token, the script reports to visitCounterReportOrigin and counts each page the
 * single-page site moves to as a page view; it sets no cookie and stores nothing in the browser.
 */
export const visitCounterTag = `<script defer src="${visitCounterScriptOrigin}/beacon.min.js" data-cf-beacon='{"token": "041e392a33dc4c128e8ceadfd203169b"}'></script>`

/**
 * A page that counts its visits: the snippet at the end of its body and, when the page sets a policy of its own in a
 * <meta> (the demo console's connect-src 'self'), that policy letting the counter's script and report through as well,
 * since a browser enforces both policies. Throws rather than build a page that counts nothing or twice.
 */
export function withVisitCounter(html: string): string {
  if (html.includes(`${visitCounterScriptOrigin}/beacon.min.js`)) throw new Error('visit counter: the page already has it')
  const end = html.toLowerCase().lastIndexOf('</body>')
  if (end < 0) throw new Error('visit counter: the page has no </body> to put it before')
  const page = `${html.slice(0, end)}${visitCounterTag}\n${html.slice(end)}`
  return page.replace(/<meta\b[^>]*>/gi, (meta) => {
    if (!/\shttp-equiv\s*=\s*["']?content-security-policy\b/i.test(meta)) return meta
    if (!/\scontent\s*="[^"]*"/i.test(meta)) throw new Error(`visit counter: cannot read the policy of ${meta}`)
    return meta.replace(/(\scontent\s*=\s*")([^"]*)"/i, (_, start: string, policy: string) => `${start}${withCounterSources(policy)}"`)
  })
}

// The policy with the counter's script in script-src and its report in connect-src. A directive the policy lacks falls
// back to default-src, so with a default-src the counter gets its own directive with default-src's sources.
function withCounterSources(policy: string): string {
  const directives = policy
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .filter(([name]) => name)
  const named = (name: string) => directives.find(([own]) => own!.toLowerCase() === name)
  const fallback = named('default-src')
  for (const [name, origin] of [
    ['script-src', visitCounterScriptOrigin],
    ['connect-src', visitCounterReportOrigin]
  ] as const) {
    const sources = (named(name) ?? fallback)?.slice(1)
    if (!sources) continue
    const widened = [name, ...sources.filter((source) => source.toLowerCase() !== "'none'"), origin]
    const own = named(name)
    if (own) own.splice(0, own.length, ...widened)
    else directives.push(widened)
  }
  return directives.map((directive) => directive.join(' ')).join('; ')
}
