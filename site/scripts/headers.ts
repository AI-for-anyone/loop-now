// The response headers of the site's own pages and files on Cloudflare, written into the build as the static assets'
// _headers file. docs/.vitepress/config.ts calls writeHeadersFile at the end of a Cloudflare build. The relay's pages
// (forwarded by src/index.ts) keep the relay's own headers. Plain Node, no packages: the docs build imports it.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Limits of a _headers file.
const maxLine = 2000
const maxRules = 100

/**
 * The SHA-256 hashes (base64) of the scripts written inline in a page, in their order: VitePress puts its appearance
 * check and its page map there. A CSP hash covers the exact text between the tags.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = []
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attributes = match[1] ?? ''
    if (/\ssrc\s*=/i.test(attributes)) continue
    // Data blocks (JSON and the like) never run, so the policy does not need them.
    const type = /\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase()
    if (type && type !== 'module' && type !== 'text/javascript' && type !== 'application/javascript') continue
    hashes.push(createHash('sha256').update(match[2] ?? '', 'utf8').digest('base64'))
  }
  return hashes
}

/**
 * Where Cloudflare Web Analytics' script comes from. Cloudflare puts it into every page it serves for loop-now.app
 * (automatic setup), under a versioned path, hence the whole origin. It reports the visit to the page's own
 * /cdn-cgi/rum, which Cloudflare answers before the Worker, so connect-src needs nothing beyond 'self'.
 */
const visitCounterOrigin = 'https://static.cloudflareinsights.com'

/**
 * The Content-Security-Policy of the site: everything from the site itself, the build's inline scripts by hash, and
 * the visit counter's script. Styles allow inline: the code highlighting writes style attributes into the pages (and
 * Mermaid writes <style> into the diagrams it draws). img-src allows data: for the icons the theme's CSS carries inline.
 */
export function contentSecurityPolicy(scriptHashes: Iterable<string>): string {
  const scripts = [...new Set(scriptHashes)].sort().map((hash) => `'sha256-${hash}'`)
  return [
    "default-src 'self'",
    ["script-src 'self'", visitCounterOrigin, ...scripts].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "media-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
}

/** The _headers file for a build whose inline scripts have these hashes. */
export function headersFile(scriptHashes: Iterable<string>): string {
  const rules: [path: string, headers: Record<string, string>][] = [
    [
      '/*',
      {
        'Content-Security-Policy': contentSecurityPolicy(scriptHashes),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
      }
    ],
    // Vite names these files by their content, so a changed file has a new name. Everything else keeps Cloudflare's
    // default: cached, revalidated with its ETag on each use.
    ['/assets/*', { 'Cache-Control': 'public, max-age=31536000, immutable' }],
    // The same for the demo console's own build (web/, at /demo/).
    ['/demo/assets/*', { 'Cache-Control': 'public, max-age=31536000, immutable' }],
    // The install guide agents read (the home page's prompt points at it).
    ['/install.md', { 'Content-Type': 'text/markdown; charset=utf-8' }]
  ]
  if (rules.length > maxRules) throw new Error(`_headers: ${rules.length} rules, at most ${maxRules}`)
  const lines = ['# Written by site/scripts/headers.ts when docs/ is built for Cloudflare.']
  for (const [path, headers] of rules) {
    lines.push(path)
    for (const [name, value] of Object.entries(headers)) lines.push(`  ${name}: ${value}`)
  }
  for (const line of lines) {
    if (line.length > maxLine) {
      throw new Error(`_headers: a line of ${line.length} characters, at most ${maxLine}: ${line.slice(0, 80)}…`)
    }
  }
  return `${lines.join('\n')}\n`
}

/** Writes outDir/_headers for the build in outDir, with the inline scripts of all its pages. */
export function writeHeadersFile(outDir: string): void {
  const hashes = new Set<string>()
  for (const entry of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue
    for (const hash of inlineScriptHashes(readFileSync(join(entry.parentPath, entry.name), 'utf8'))) hashes.add(hash)
  }
  writeFileSync(join(outDir, '_headers'), headersFile(hashes))
}
