// The site Worker in the Workers runtime (workerd, through wrangler's test harness) with its own wrangler.jsonc: the
// run_worker_first list, HTMLRewriter, the Cache API, the static assets and the RELAY binding (dev/echo-relay.ts in
// place of the relay). Two things are swapped for the test: the assets are test/fixtures/site, a stand-in for the docs
// build (the two home pages with the version element HomePage.vue renders, a page that is not a home page, and the demo
// console's page and one of its files), and the latest-release source is a local server that answers like github.com's
// latest-release address.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestHarness, experimental_readRawConfig, type TestHarness } from 'wrangler'

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { rawConfig } = experimental_readRawConfig({ config: resolve(siteDir, 'wrangler.jsonc') })

// The stand-in for GitHub: a latest-release address under /up redirects to the page of the release in tag (as
// github.com does, with a relative address here), a release page answers 200 (the Worker must not follow the redirect
// to it), anything else fails; it keeps the headers of every request.
let tag = 'v0.4.0'
const seen: { url: string; headers: IncomingHttpHeaders }[] = []
const github: Server = createServer((request, response) => {
  seen.push({ url: request.url ?? '', headers: request.headers })
  const url = request.url ?? ''
  if (url.startsWith('/up/') && url.endsWith('/releases/latest')) {
    response.writeHead(302, { Location: url.replace(/\/latest$/, `/tag/${tag}`) })
    response.end()
  } else if (url.startsWith('/up/') && url.includes('/releases/tag/')) {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end('<!doctype html><title>Release</title>')
  } else {
    response.writeHead(503, { 'Content-Type': 'application/json' })
    response.end('{"message":"unavailable"}')
  }
})

let harness: TestHarness

// The site Worker with the given latest-release source, beside the echo relay.
function workers(source: string) {
  return {
    root: siteDir,
    workers: [
      {
        config: {
          ...rawConfig,
          assets: { ...rawConfig.assets, directory: 'test/fixtures/site' },
          vars: { LATEST_RELEASE_URL: source }
        }
      },
      { configPath: 'dev/echo-relay.jsonc' }
    ]
  }
}

// wrangler's test harness sends the Workers' outbound requests through this process's fetch (outboundService in
// createTestHarness, wrangler 4.170), which follows a redirect itself before the Workers runtime sees it. The runtime
// follows redirects on its own for a Worker that asks it to, so requests to the stand-in get every redirect back as it
// is, and the Worker's own redirect mode decides, as on Cloudflare.
const nodeFetch = globalThis.fetch

beforeAll(async () => {
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done))
  const { port } = github.address() as AddressInfo
  const standIn = `http://127.0.0.1:${port}/`
  globalThis.fetch = (input, init) => {
    const request = new Request(input, init)
    return nodeFetch(request, request.url.startsWith(standIn) ? { redirect: 'manual' } : {})
  }
  harness = createTestHarness(workers(`${standIn}down/releases/latest`))
  await harness.listen()
}, 60_000)

afterAll(async () => {
  await harness?.close()
  globalThis.fetch = nodeFetch
  await new Promise((done) => github.close(done))
})

// The harness takes Miniflare's own request options; the tests only set a method and headers.
const page = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  harness.fetch(`https://loop-now.app${path}`, init)
// The attribute and the text of the page's version elements (the home page has two version lines; both must agree).
function releaseIn(html: string): string[] | undefined {
  const found = [...html.matchAll(/<span data-release="([^"]*)">([^<]*)<\/span>/g)].map((match) => `${match[1]}|${match[2]}`)
  if (found.length === 0 || new Set(found).size !== 1) throw new Error(`version elements disagree or are missing: ${found.join(', ')}`)
  return found[0]!.split('|')
}

describe('the site Worker in the Workers runtime', () => {
  it('leaves the home pages as built while GitHub has never answered', async () => {
    const en = await page('/')
    expect(en.status).toBe(200)
    expect(releaseIn(await en.text())).toEqual(['', 'v0.3.9'])
    const zh = await page('/zh/')
    expect(releaseIn(await zh.text())).toEqual(['', 'Latest release'])
    // The release the pages show is the build's (read from the built home page), and why GitHub's is not known.
    const version = (await (await page('/version.json')).json()) as Record<string, unknown>
    expect(version).toEqual({ release: 'v0.3.9', source: 'build', checkedAt: expect.any(String), lastError: 'GitHub answered 503' })
    expect(Date.now() - Date.parse(version.checkedAt as string)).toBeLessThan(60_000)
  })

  it('writes the latest release into both home pages, text and attribute', async () => {
    const { port } = github.address() as AddressInfo
    await harness.update(workers(`http://127.0.0.1:${port}/up/releases/latest`))
    const en = await page('/')
    expect(en.status).toBe(200)
    expect(en.headers.get('Content-Type')).toMatch(/^text\/html/)
    const html = await en.text()
    expect(releaseIn(html)).toEqual(['v0.4.0', 'v0.4.0'])
    expect(html.match(/data-release="v0\.4\.0">v0\.4\.0<\/span> · macOS on Apple silicon<\/p>/g)).toHaveLength(2)
    const zh = await page('/zh/')
    expect(releaseIn(await zh.text())).toEqual(['v0.4.0', 'v0.4.0'])
  })

  it('answers /version.json with the same release, from GitHub, without an error', async () => {
    const response = await page('/version.json')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ release: 'v0.4.0', source: 'github', checkedAt: expect.any(String), lastError: null })
  })

  it('asks GitHub once, without following the redirect, with the site as User-Agent and nothing of the visitor', async () => {
    seen.length = 0
    tag = 'v0.4.1'
    const { port } = github.address() as AddressInfo
    await harness.update(workers(`http://127.0.0.1:${port}/up/again/releases/latest`))
    await page('/', { headers: { Cookie: '__session=secret', Authorization: 'Bearer secret', 'X-Forwarded-For': '203.0.113.9' } })
    expect(seen.map(({ url }) => url)).toEqual(['/up/again/releases/latest'])
    const { headers } = seen[0]!
    expect(headers['user-agent']).toMatch(/^loop-now-site .*loop-now\.app/)
    expect(headers.cookie).toBeUndefined()
    expect(headers.authorization).toBeUndefined()
    expect(JSON.stringify(headers)).not.toContain('secret')
    expect(JSON.stringify(headers)).not.toContain('203.0.113.9')
  })

  it('gives the changed page its own ETag and answers 304 to it, and 200 once the release changes', async () => {
    const first = await page('/')
    const etag = first.headers.get('ETag')
    expect(etag).toMatch(/^W\/".+v0\.4\.1"$/)
    expect(first.headers.get('Content-Length')).toBeNull()
    await first.arrayBuffer()
    const again = await page('/', { headers: { 'If-None-Match': etag! } })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    // A page a browser kept from before the release, or the build's own ETag: the new page in full.
    const stale = await page('/', { headers: { 'If-None-Match': etag!.replace('v0.4.1', 'v0.4.0') } })
    expect(stale.status).toBe(200)
    expect(releaseIn(await stale.text())).toEqual(['v0.4.1', 'v0.4.1'])
  })

  it('answers HEAD for a home page without a body', async () => {
    const response = await page('/', { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('gives a page of the demo console, opened directly, the demo’s page, and leaves the demo’s files to the assets', async () => {
    for (const path of ['/demo/', '/demo/p/notes-app/tasks', '/demo/settings']) {
      const response = await page(path)
      expect(response.status, path).toBe(200)
      expect(await response.text(), path).toContain('data-demo-console')
    }
    const file = await page('/demo/assets/demo.js')
    expect(file.status).toBe(200)
    expect(await file.text()).toContain('stands in')
    expect((await page('/demo/assets/gone.js')).status).toBe(404)
  })

  it('serves every other page as built, without the Worker', async () => {
    const response = await page('/guide/getting-started')
    expect(response.status).toBe(200)
    expect(releaseIn(await response.text())).toEqual(['', 'v0.3.9'])
  })

  it('keeps the release of the build when the latest on GitHub is older (a site built after the release)', async () => {
    tag = 'v0.3.8'
    const { port } = github.address() as AddressInfo
    await harness.update(workers(`http://127.0.0.1:${port}/up/older/releases/latest`))
    expect(releaseIn(await (await page('/')).text())).toEqual(['', 'v0.3.9'])
    expect(await (await page('/version.json')).json()).toEqual({
      release: 'v0.3.9',
      source: 'build',
      checkedAt: expect.any(String),
      lastError: null
    })
  })

  it.each(['/computers', '/open/abc?x=1', '/api/hosts', '/healthz'])('still hands %s to the relay', async (path) => {
    const response = await page(path)
    expect(response.headers.get('X-Echo-Relay')).toBe('1')
    const echo = (await response.json()) as { url: string }
    // The local runtime gives the request as http; the path and query are what matters here.
    expect(new URL(echo.url).pathname + new URL(echo.url).search).toBe(path)
  })
})
