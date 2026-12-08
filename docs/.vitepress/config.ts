import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type HeadConfig, type Plugin } from 'vitepress'
import { MermaidMarkdown } from 'vitepress-plugin-mermaid'
import { writeHeadersFile } from '../../site/scripts/headers'
import { withVisitCounter } from '../../site/scripts/visit-counter'
import { siteFor, siteTarget } from './site'

// Which site this build is for (site.ts): the Cloudflare website by default, the GitHub Pages preview with
// LOOP_NOW_SITE=github-pages.
const site = siteFor(siteTarget(process.env.LOOP_NOW_SITE))
const { base, links } = site
const siteUrl = site.url
const github = links.repo
const market = links.market
const here = dirname(fileURLToPath(import.meta.url))
const docsRoot = resolve(here, '..')
const repoRoot = resolve(docsRoot, '..')

// The newest release tag (vX.Y.Z, no pre-releases) for the home page's version line, read when the site is built so it
// is never typed by hand. On Cloudflare the site Worker writes the latest published release over it as pages are
// served (site/src/release.ts), so a release shows without a new build; this value is what the page shows until the
// Worker knows one, and whenever it is newer than the one the Worker knows (the Worker reads it from the built home
// page). A full clone has the tags; a clone without them asks the public repository for their names; a build
// that cannot get them shows "Latest release" instead.
function newestRelease(names: string[]): string | null {
  const releases = names
    .map((name) => name.trim())
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    .map((name) => ({ name, parts: name.slice(1).split('.').map(Number) as [number, number, number] }))
  releases.sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2])
  return releases[0]?.name ?? null
}
function latestRelease(): string | null {
  const git = (args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      return ''
    }
  }
  const local = newestRelease(git(['tag', '--list', 'v*']).split('\n'))
  if (local) return local
  const remote = git(['ls-remote', '--tags', '--refs', `${links.repo}.git`, 'refs/tags/v*'])
  return newestRelease(remote.split('\n').map((line) => line.split('refs/tags/')[1] ?? ''))
}
const release = latestRelease()
if (!release) console.warn('docs: no vX.Y.Z tag found; the home page shows "Latest release" without a version')

// The home page's @font-face rules, taken from the console's font list (web/src/styles/fonts.css, the same self-hosted
// files): the slices that hold a character of the home page's own files, except Noto Sans SC's Chinese slices. Chinese
// body text uses the system's Chinese face (PingFang, Noto Sans CJK, YaHei; see home.css), which saves a phone about a
// megabyte of fonts; the Chinese display face stays a web font, mostly from its own small cut (below). Imported as
// 'virtual:home-fonts.css'.
function homeFonts(): Plugin {
  const homeDir = join(here, 'theme/home')
  const fontsCss = join(repoRoot, 'web/src/styles/fonts.css')
  // A path beside the home files, so the font URLs below resolve relative to it; the file itself never exists.
  const id = join(homeDir, 'fonts.virtual.css')
  const inRange = (range: string, code: number) =>
    range.split(',').some((part) => {
      const [lo, hi = lo] = part.trim().replace(/^U\+/i, '').split('-')
      const low = parseInt(lo.replace(/\?/g, '0'), 16)
      const high = parseInt((hi === lo ? lo.replace(/\?/g, 'F') : hi), 16)
      return code >= low && code <= high
    })
  return {
    name: 'loop-now-home-fonts',
    enforce: 'pre',
    resolveId: (source) => (source === 'virtual:home-fonts.css' ? id : undefined),
    load(path) {
      if (path !== id) return
      const used = new Set<number>()
      for (const file of readdirSync(homeDir)) {
        const path = join(homeDir, file)
        if (!statSync(path).isFile()) continue
        this.addWatchFile(path)
        for (const ch of readFileSync(path, 'utf8')) used.add(ch.codePointAt(0)!)
      }
      this.addWatchFile(fontsCss)
      const fontsDir = relative(homeDir, join(repoRoot, 'web/src/assets/fonts'))
      const faces = readFileSync(fontsCss, 'utf8').match(/@font-face\s*{[^}]*}/g) ?? []
      const kept = faces.filter((face) => {
        if (face.includes("'Noto Sans SC'") && !face.includes('noto-sans-sc-latin')) return false
        const range = /unicode-range:\s*([^;]+);/.exec(face)?.[1]
        return !range || [...used].some((code) => inRange(range, code))
      })
      // Last, so it wins for its characters: the Chinese headings' own cut of the display face (docs/scripts/
      // home-display-font.mjs). Characters it lacks still come from the slices above.
      const subsetInfo = join(homeDir, 'fonts/zcool-home.json')
      this.addWatchFile(subsetInfo)
      const subset = JSON.parse(readFileSync(subsetInfo, 'utf8')) as { unicodeRange: string }
      const headings = `@font-face {
  font-family: 'ZCOOL QingKe HuangYou';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url('./fonts/zcool-home.woff') format('woff');
  unicode-range: ${subset.unicodeRange};
}`
      return [...kept.map((face) => face.replace(/url\('\.\.\/assets\/fonts\//g, `url('${fontsDir}/`)), headings].join('\n')
    }
  }
}

// The site description per language, also the sharing description of pages without their own.
const descriptions = {
  en: 'A local multi-agent workspace, built to extend with plugins.',
  zh: '让多个 AI Agent 在本地协作，用插件扩展它们的能力。'
}

// The two home pages, with their sharing image (1200×630, docs/public/home) and their language for Open Graph.
const homes: Record<string, { path: string; image: string; alt: string; locale: string }> = {
  'index.md': {
    path: '',
    image: 'home/og-en.png',
    alt: 'Loop Now — your coding agents, one workspace',
    locale: 'en_US'
  },
  'zh/index.md': {
    path: 'zh/',
    image: 'home/og-zh.png',
    alt: 'Loop Now — 你的编程 Agent，组队干活',
    locale: 'zh_CN'
  }
}

// The demo console at /demo/ (loop-now.app/demo, linked from the home pages and the app's sign-in screen): the console
// from web/ built in demo mode (web/vite.demo.config.ts), which runs on sample data inside the page and calls no server.
// Only the Cloudflare site has it, and the site's visit counter is added to its page here, so web/ itself never counts.
// web/'s packages are installed first when they are missing, as in Cloudflare's build, which starts with only site/'s
// and docs/'s.
function buildDemo(outDir: string) {
  const web = join(repoRoot, 'web')
  const vite = join(web, 'node_modules', 'vite', 'bin', 'vite.js')
  if (!existsSync(vite)) {
    // web/ pins npm's exact version (engine-strict); the demo needs only its packages, whichever npm installs them. The
    // docs build runs with NODE_ENV=production (VitePress sets it), under which npm would leave out the dev packages,
    // Vite among them: ask for them, and install without that variable.
    const { NODE_ENV: _, ...env } = process.env
    execFileSync('npm', ['ci', '--include=dev', '--no-audit', '--no-fund', '--engine-strict=false'], { cwd: web, env, stdio: 'inherit' })
  }
  execFileSync(process.execPath, [vite, 'build', '--config', 'vite.demo.config.ts', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: web,
    stdio: 'inherit'
  })
  for (const entry of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue
    const page = join(entry.parentPath, entry.name)
    writeFileSync(page, withVisitCounter(readFileSync(page, 'utf8')))
  }
}

export default defineConfig({
  base,
  cleanUrls: true,
  lastUpdated: true,
  ignoreDeadLinks: [/^http:\/\/localhost/],
  sitemap: {
    // With a trailing slash, so the sitemap's relative page paths resolve under the base.
    hostname: siteUrl
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#2443B5' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'Loop Now' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
  ],
  // ```mermaid blocks become <Mermaid graph="…"> (theme/Mermaid.vue draws them). Only the plugin's markdown step: its
  // Vite step (withMermaid) would put Mermaid into every page's scripts.
  markdown: {
    config: (md) => {
      md.use(MermaidMarkdown)
    }
  },
  vite: {
    plugins: [homeFonts()],
    define: {
      __LOOP_NOW_RELEASE__: JSON.stringify(release),
      __LOOP_NOW_SITE__: JSON.stringify(site.target)
    },
    // The home page uses the console's self-hosted fonts from web/src/assets/fonts.
    server: { fs: { allow: [repoRoot] } }
  },
  // Sharing tags per page, kept in the page's own head data so the client swaps them on every in-site navigation (a
  // transformHead tag would stay from the first page loaded): the page's title and description; the home pages also
  // get their own card image, canonical address and language alternates.
  transformPageData(pageData) {
    const home = homes[pageData.relativePath]
    const zh = pageData.relativePath.startsWith('zh/')
    const title = pageData.frontmatter.titleTemplate === false ? pageData.title : `${pageData.title} | Loop Now`
    const description = pageData.description || (zh ? descriptions.zh : descriptions.en)
    const head: HeadConfig[] = [
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:image', content: `${siteUrl}${home ? home.image : 'og-console.png'}` }]
    ]
    if (home) {
      const url = `${siteUrl}${home.path}`
      head.push(
        ['meta', { property: 'og:image:width', content: '1200' }],
        ['meta', { property: 'og:image:height', content: '630' }],
        ['meta', { property: 'og:image:alt', content: home.alt }],
        ['meta', { property: 'og:url', content: url }],
        ['meta', { property: 'og:locale', content: home.locale }],
        ['link', { rel: 'canonical', href: url }],
        ['link', { rel: 'alternate', hreflang: 'en', href: siteUrl }],
        ['link', { rel: 'alternate', hreflang: 'zh-CN', href: `${siteUrl}zh/` }],
        ['link', { rel: 'alternate', hreflang: 'x-default', href: siteUrl }]
      )
    }
    pageData.frontmatter.head = [...(pageData.frontmatter.head ?? []), ...head]
  },
  // The home pages use no Inter, so they skip the default theme's preload of it. On Cloudflare every page counts its
  // visits (site/scripts/visit-counter.ts); this runs only when the pages are built, never in `vitepress dev`.
  transformHtml(code, _id, { pageData }) {
    const html = homes[pageData.relativePath] ? code.replace(/<link rel="preload" href="[^"]*inter-roman-latin[^"]*"[^>]*>/, '') : code
    return site.target === 'cloudflare' ? withVisitCounter(html) : html
  },
  // Also publish the agent install guide as plain text at /install.md (the home page's prompt points at it), a
  // robots.txt that names the sitemap, and for Cloudflare the demo console at /demo/ and the static assets' _headers
  // (security headers, with the hashes of the inline scripts of every page, the demo's included; site/scripts/headers.ts).
  buildEnd({ outDir }) {
    copyFileSync(join(docsRoot, 'install.md'), join(outDir, 'install.md'))
    writeFileSync(join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}sitemap.xml\n`)
    if (site.target === 'cloudflare') {
      buildDemo(join(outDir, 'demo'))
      writeHeadersFile(outDir)
    }
  },
  themeConfig: {
    logo: '/favicon.svg',
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: github }]
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en',
      title: 'Loop Now',
      description: descriptions.en,
      themeConfig: {
        nav: [
          {
            text: 'Guide',
            items: [
              { text: 'Getting started', link: '/guide/getting-started' },
              { text: 'Concepts', link: '/guide/concepts' },
              { text: 'Architecture', link: '/guide/architecture' },
              { text: 'Agents in your Chrome', link: '/guide/browser' }
            ]
          },
          { text: 'Plugins', link: '/plugins/' },
          {
            text: 'Reference',
            items: [
              { text: 'Configuration', link: '/reference/configuration' },
              { text: 'Contributing', link: '/reference/contributing' }
            ]
          },
          { text: 'Market', link: market }
        ],
        sidebar: [
          {
            text: 'Guide',
            items: [
              { text: 'Getting started', link: '/guide/getting-started' },
              { text: 'Concepts', link: '/guide/concepts' },
              { text: 'Architecture', link: '/guide/architecture' },
              { text: 'Agents in your Chrome', link: '/guide/browser' }
            ]
          },
          {
            text: 'Plugins',
            items: [
              { text: 'Overview', link: '/plugins/' },
              { text: 'Specification', link: '/plugins/spec' },
              { text: 'Publishing to the market', link: '/plugins/publish' }
            ]
          },
          {
            text: 'Reference',
            items: [
              { text: 'Configuration', link: '/reference/configuration' },
              { text: 'Contributing', link: '/reference/contributing' }
            ]
          }
        ],
        editLink: {
          pattern: 'https://github.com/AI-for-anyone/loop-now/edit/main/docs/:path',
          text: 'Edit this page on GitHub'
        },
        outline: { level: [2, 3] },
        docFooter: { prev: 'Previous page', next: 'Next page' },
        footer: {
          message: `Released under the Apache-2.0 License. · <a href="${base}privacy">Privacy</a>`,
          copyright: 'Copyright © AI-for-anyone'
        }
      }
    },
    zh: {
      label: '简体中文',
      lang: 'zh-CN',
      link: '/zh/',
      title: 'Loop Now',
      description: descriptions.zh,
      themeConfig: {
        nav: [
          {
            text: '指南',
            items: [
              { text: '快速上手', link: '/zh/guide/getting-started' },
              { text: '核心概念', link: '/zh/guide/concepts' },
              { text: '架构', link: '/zh/guide/architecture' },
              { text: 'Agent 用你的 Chrome', link: '/zh/guide/browser' }
            ]
          },
          { text: '插件', link: '/zh/plugins/' },
          {
            text: '参考',
            items: [
              { text: '配置项', link: '/zh/reference/configuration' },
              { text: '参与贡献（英文）', link: '/reference/contributing' }
            ]
          },
          { text: '插件市场', link: market }
        ],
        sidebar: [
          {
            text: '指南',
            items: [
              { text: '快速上手', link: '/zh/guide/getting-started' },
              { text: '核心概念', link: '/zh/guide/concepts' },
              { text: '架构', link: '/zh/guide/architecture' },
              { text: 'Agent 用你的 Chrome', link: '/zh/guide/browser' }
            ]
          },
          {
            text: '插件',
            items: [
              { text: '插件体系概览', link: '/zh/plugins/' },
              { text: '插件规范', link: '/zh/plugins/spec' },
              { text: '发布到插件市场', link: '/zh/plugins/publish' }
            ]
          },
          {
            text: '参考',
            items: [
              { text: '配置项', link: '/zh/reference/configuration' },
              { text: '参与贡献（英文）', link: '/reference/contributing' }
            ]
          }
        ],
        editLink: {
          pattern: 'https://github.com/AI-for-anyone/loop-now/edit/main/docs/:path',
          text: '在 GitHub 上编辑此页'
        },
        outline: { level: [2, 3] },
        docFooter: { prev: '上一页', next: '下一页' },
        footer: {
          message: `基于 Apache-2.0 许可证发布。 · <a href="${base}zh/privacy">隐私说明</a>`,
          copyright: 'Copyright © AI-for-anyone'
        }
      }
    }
  }
})
