import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildRedirectSite, newPath, notFoundPage, redirectPage } from '../scripts/pages-redirect'

// Runs the inline script of a page against a stand-in for window.location and returns where it sent the browser.
function runScript(html: string, location: { pathname: string; search: string; hash: string }): string | undefined {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]
  expect(script).toBeDefined()
  let went: string | undefined
  new Function('location', script!)({ ...location, replace: (url: string) => (went = url) })
  return went
}

describe('newPath', () => {
  it.each([
    ['index.html', '/'],
    ['zh/index.html', '/zh/'],
    ['plugins/index.html', '/plugins/'],
    ['guide/getting-started.html', '/guide/getting-started'],
    ['zh/guide/concepts.html', '/zh/guide/concepts'],
    ['install.html', '/install']
  ])('%s is %s on the new site', (file, path) => {
    expect(newPath(file)).toBe(path)
  })
})

describe('redirectPage', () => {
  const html = redirectPage('https://loop-now.app/guide/getting-started')

  it('sends people and crawlers to the same page on loop-now.app', () => {
    expect(html).toContain('<meta http-equiv="refresh" content="0; url=https://loop-now.app/guide/getting-started">')
    expect(html).toContain('<link rel="canonical" href="https://loop-now.app/guide/getting-started">')
    // A noindex beside the canonical link could pass to the new page.
    expect(html).not.toContain('noindex')
    expect(html).toContain('<a href="https://loop-now.app/guide/getting-started">')
  })

  it('keeps the query and the anchor of the old address', () => {
    expect(runScript(html, { pathname: '/loop-now/guide/getting-started', search: '?a=1', hash: '#install' })).toBe(
      'https://loop-now.app/guide/getting-started?a=1#install'
    )
  })

  it('escapes the address in HTML and in the script', () => {
    const odd = redirectPage('https://loop-now.app/a"b<c>')
    expect(odd).not.toContain('a"b<c>')
    expect(runScript(odd, { pathname: '/', search: '', hash: '' })).toBe('https://loop-now.app/a"b<c>')
  })
})

describe('notFoundPage', () => {
  const html = notFoundPage('https://loop-now.app', '/loop-now/')

  it.each([
    ['/loop-now/guide/old-page', '?q=1', '#x', 'https://loop-now.app/guide/old-page?q=1#x'],
    ['/loop-now/assets/app.abc.js', '', '', 'https://loop-now.app/assets/app.abc.js'],
    ['/loop-now/zh/', '', '', 'https://loop-now.app/zh/'],
    ['/loop-now', '', '', 'https://loop-now.app/'],
    ['/elsewhere', '', '', 'https://loop-now.app/elsewhere']
  ])('sends %s%s%s to %s', (pathname, search, hash, expected) => {
    expect(runScript(html, { pathname, search, hash })).toBe(expected)
  })

  it('sends browsers without scripts to the new home, and names no canonical page', () => {
    expect(html).toContain('<meta http-equiv="refresh" content="0; url=https://loop-now.app/">')
    expect(html).toContain('<a href="https://loop-now.app/">')
    expect(html).not.toContain('canonical')
  })
})

describe('buildRedirectSite', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('writes a redirect for every page of the build, a 404 that redirects too, and keeps install.md', () => {
    dir = mkdtempSync(join(tmpdir(), 'loop-now-pages-redirect-'))
    const dist = join(dir, 'dist')
    const out = join(dir, 'out')
    mkdirSync(join(dist, 'zh/guide'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<h1>home</h1>')
    writeFileSync(join(dist, '404.html'), '<h1>missing</h1>')
    writeFileSync(join(dist, 'zh/index.html'), '<h1>zh</h1>')
    writeFileSync(join(dist, 'zh/guide/concepts.html'), '<h1>concepts</h1>')
    writeFileSync(join(dist, 'assets/app.js'), 'console.log(1)')
    writeFileSync(join(dist, 'install.md'), '# Install Loop Now\n')

    const written = buildRedirectSite({ dist, out, origin: 'https://loop-now.app', oldBase: '/loop-now/' })

    expect(written.sort()).toEqual(['404.html', 'index.html', 'install.md', 'zh/guide/concepts.html', 'zh/index.html'])
    expect(readFileSync(join(out, 'zh/guide/concepts.html'), 'utf8')).toContain('url=https://loop-now.app/zh/guide/concepts"')
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('url=https://loop-now.app/"')
    expect(readFileSync(join(out, '404.html'), 'utf8')).toContain('location.replace')
    expect(readFileSync(join(out, 'install.md'), 'utf8')).toBe('# Install Loop Now\n')
    expect(existsSync(join(out, 'assets/app.js'))).toBe(false)
  })

  it('refuses a build with no pages', () => {
    const root = (dir = mkdtempSync(join(tmpdir(), 'loop-now-pages-redirect-')))
    mkdirSync(join(root, 'dist'))
    expect(() => buildRedirectSite({ dist: join(root, 'dist'), out: join(root, 'out') })).toThrow(/no pages/)
  })
})
