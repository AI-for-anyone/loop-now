// The GitHub Pages site once the website is on Cloudflare: every old address under
// https://ai-for-anyone.github.io/loop-now/ sends the browser to the same path on https://loop-now.app, so old links keep
// working. .github/workflows/pages.yml publishes it instead of the full site when the repository variable
// SITE_ON_CLOUDFLARE is true.
//
//   node site/scripts/pages-redirect.ts <docs build> <out>
//
// <docs build> is docs/.vitepress/dist from the Cloudflare build (the default): its pages are the addresses to keep.
// Each page becomes a small page at the same path that redirects (meta refresh, canonical link, and a script that keeps
// the query and the anchor); search engines take an immediate refresh with a canonical link as a permanent move, so no
// noindex (which could pass to the new page). 404.html redirects any other path the same way. install.md is copied as it is, so an
// agent given the old address still reads the guide. Plain Node, no packages.
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

export const defaultOrigin = 'https://loop-now.app'
export const defaultOldBase = '/loop-now/'

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A JavaScript string literal that is safe inside <script>.
const scriptString = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c')

/** The address of a page file of the VitePress build (clean URLs): guide/a.html is /guide/a, zh/index.html is /zh/. */
export function newPath(file: string): string {
  const path = file.split(sep).join('/').replace(/\.html$/, '')
  if (path === 'index') return '/'
  return `/${path.replace(/(^|\/)index$/, '$1')}`
}

function page(target: string, script: string, canonical: boolean): string {
  const href = escapeHtml(target)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Loop Now has moved to loop-now.app</title>
${canonical ? `<link rel="canonical" href="${href}">\n` : ''}<meta http-equiv="refresh" content="0; url=${href}">
<script>${script}</script>
</head>
<body>
<p>Loop Now has moved: <a href="${href}">${href}</a></p>
</body>
</html>
`
}

/** A page that sends the browser to target, keeping the query and the anchor it was opened with. */
export function redirectPage(target: string): string {
  return page(target, `location.replace(${scriptString(target)} + location.search + location.hash)`, true)
}

/**
 * The 404 page: any other path under oldBase goes to the same path on origin; without scripts, to the new home. GitHub
 * Pages serves it with status 404, so it names no canonical page.
 */
export function notFoundPage(origin: string, oldBase: string): string {
  const base = oldBase.replace(/\/$/, '')
  const script =
    `var p = location.pathname, b = ${scriptString(base)};` +
    ` if (p === b || p.indexOf(b + '/') === 0) p = p.slice(b.length) || '/';` +
    ` location.replace(${scriptString(origin)} + p + location.search + location.hash)`
  return page(`${origin}/`, script, false)
}

export interface RedirectSiteOptions {
  /** The Cloudflare build of the docs site (docs/.vitepress/dist). */
  dist: string
  /** Where to write the redirect site; created if missing. */
  out: string
  /** The new site, without a trailing slash. */
  origin?: string
  /** The path the GitHub Pages site lives under. */
  oldBase?: string
}

/** Writes the redirect site and returns the files written, relative to out. */
export function buildRedirectSite({ dist, out, origin = defaultOrigin, oldBase = defaultOldBase }: RedirectSiteOptions): string[] {
  const pages = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => relative(dist, join(entry.parentPath, entry.name)))
    .filter((file) => file !== '404.html')
  if (pages.length === 0) throw new Error(`pages-redirect: no pages in ${dist}; build docs/ first`)
  const written: string[] = []
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(out, file)), { recursive: true })
    writeFileSync(join(out, file), content)
    written.push(file.split(sep).join('/'))
  }
  for (const file of pages) write(file, redirectPage(`${origin}${newPath(file)}`))
  write('404.html', notFoundPage(origin, oldBase))
  if (existsSync(join(dist, 'install.md'))) {
    copyFileSync(join(dist, 'install.md'), join(out, 'install.md'))
    written.push('install.md')
  }
  return written
}

if (import.meta.main) {
  const [dist, out] = process.argv.slice(2)
  if (!dist || !out) {
    console.error('usage: node site/scripts/pages-redirect.ts <docs build> <out>')
    process.exit(2)
  }
  const written = buildRedirectSite({ dist, out })
  console.log(`pages-redirect: ${written.length} files in ${out}, each old address goes to ${defaultOrigin}`)
}
