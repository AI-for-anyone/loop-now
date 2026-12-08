import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { headersFile, inlineScriptHashes, writeHeadersFile } from '../scripts/headers'

const alertHash = 'bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI='
const datasetScript = ';(()=>{document.documentElement.dataset.x="1"})()'
const datasetHash = '+Q5knLjq5mlet6QnE1hXoIfMPiCtEd7bqkU6F7weuDU='

// The rules of a _headers file: path line, then its indented "Name: value" lines.
function rules(file: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>()
  let current: Map<string, string> | undefined
  for (const line of file.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    if (!/^\s/.test(line)) {
      current = new Map()
      out.set(line.trim(), current)
      continue
    }
    const at = line.indexOf(':')
    current!.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
  }
  return out
}

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((part) => {
      const [name, ...values] = part.trim().split(/\s+/)
      return [name!, values]
    })
  )
}

describe('inlineScriptHashes', () => {
  it('hashes each inline script exactly as written, and skips scripts with a src', () => {
    const html = `<!doctype html><html><head>
<script id="check-dark-mode">alert(1)</script>
<script type="module" src="/assets/app.js"></script>
<script>${datasetScript}</script>
</head><body><script src="/x.js" defer></script></body></html>`
    expect(inlineScriptHashes(html)).toEqual([alertHash, datasetHash])
  })

  it('skips data blocks that browsers never run', () => {
    expect(inlineScriptHashes('<script type="application/json">{"a":1}</script>')).toEqual([])
    expect(inlineScriptHashes('<script type="module">alert(1)</script>')).toEqual([alertHash])
  })
})

describe('headersFile', () => {
  const file = headersFile([datasetHash, alertHash, alertHash])
  const parsed = rules(file)

  it('sets the security headers on every path', () => {
    const all = parsed.get('/*')!
    expect(all.get('X-Content-Type-Options')).toBe('nosniff')
    expect(all.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(all.get('X-Frame-Options')).toBe('DENY')
    expect(all.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
    expect(all.get('Permissions-Policy')).toContain('camera=()')
  })

  it('allows only the site itself, the inline scripts of the build by their hashes (sorted, once each) and the visit counter (its script and its report)', () => {
    const csp = directives(parsed.get('/*')!.get('Content-Security-Policy')!)
    expect(csp.get('default-src')).toEqual(["'self'"])
    expect(csp.get('script-src')).toEqual(["'self'", 'https://static.cloudflareinsights.com', `'sha256-${datasetHash}'`, `'sha256-${alertHash}'`])
    expect(csp.get('font-src')).toEqual(["'self'"])
    expect(csp.get('media-src')).toEqual(["'self'"])
    expect(csp.get('img-src')).toEqual(["'self'", 'data:'])
    // The counter's snippet (manual setup) reports each visit to cloudflareinsights.com/cdn-cgi/rum.
    expect(csp.get('connect-src')).toEqual(["'self'", 'https://cloudflareinsights.com'])
    expect(csp.get('object-src')).toEqual(["'none'"])
    expect(csp.get('frame-ancestors')).toEqual(["'none'"])
    expect(csp.get('base-uri')).toEqual(["'self'"])
    expect(csp.get('form-action')).toEqual(["'self'"])
    // The counter's script and its report are the only things from another site, and no wildcard anywhere.
    const outside = [...csp.entries()].flatMap(([name, values]) => values.filter((value) => /^https?:/.test(value)).map((value) => `${name} ${value}`))
    expect(outside).toEqual(['script-src https://static.cloudflareinsights.com', 'connect-src https://cloudflareinsights.com'])
    for (const values of csp.values()) {
      for (const value of values) expect(value).not.toMatch(/\*|unsafe-eval/)
    }
    expect(csp.get('script-src')).not.toContain("'unsafe-inline'")
  })

  it('caches the hashed build files (the docs’ and the demo console’s) for a year and leaves the rest to revalidate', () => {
    expect(parsed.get('/assets/*')!.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(parsed.get('/demo/assets/*')!.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect([...parsed.keys()].filter((path) => [...parsed.get(path)!.keys()].includes('Cache-Control'))).toEqual(['/assets/*', '/demo/assets/*'])
  })

  it('serves the install guide as UTF-8 Markdown text', () => {
    expect(parsed.get('/install.md')!.get('Content-Type')).toBe('text/markdown; charset=utf-8')
  })

  it('keeps within the limits of a _headers file', () => {
    for (const line of file.split('\n')) expect(line.length).toBeLessThanOrEqual(2000)
    expect(parsed.size).toBeLessThanOrEqual(100)
  })

  it('refuses a policy too long for one line', () => {
    const many = Array.from({ length: 60 }, (_, i) => Buffer.alloc(32, i).toString('base64'))
    expect(() => headersFile(many)).toThrow(/2000/)
  })
})

describe('writeHeadersFile', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('collects the inline scripts of every page of the build and writes _headers beside them', () => {
    dir = mkdtempSync(join(tmpdir(), 'loop-now-site-headers-'))
    mkdirSync(join(dir, 'zh/guide'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<script>alert(1)</script>')
    writeFileSync(join(dir, 'zh/guide/x.html'), `<script>${datasetScript}</script><script>alert(1)</script>`)
    writeFileSync(join(dir, 'zh/guide/not-a-page.js'), '<script>ignored()</script>')

    writeHeadersFile(dir)

    const csp = directives(rules(readFileSync(join(dir, '_headers'), 'utf8')).get('/*')!.get('Content-Security-Policy')!)
    expect(csp.get('script-src')).toEqual(["'self'", 'https://static.cloudflareinsights.com', `'sha256-${datasetHash}'`, `'sha256-${alertHash}'`])
  })
})
