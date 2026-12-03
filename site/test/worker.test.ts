// The site Worker in the Workers runtime (workerd, through wrangler's test harness) with its own wrangler.jsonc: the
// run_worker_first list, HTMLRewriter, the Cache API, the static assets and the RELAY binding (dev/echo-relay.ts in
// place of the relay). Two things are swapped for the test: the assets are test/fixtures/site, a stand-in for the docs
// build (the two home pages with the version element HomePage.vue renders, and a page that is not a home page), and the
// latest-release source is a local server that answers like GitHub's API.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestHarness, experimental_readRawConfig, type TestHarness } from 'wrangler'

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { rawConfig } = experimental_readRawConfig({ config: resolve(siteDir, 'wrangler.jsonc') })

// The stand-in for GitHub: /up answers a published release, /down fails; it keeps the headers of every request.
let tag = 'v0.4.0'
const seen: { url: string; headers: IncomingHttpHeaders }[] = []
const github: Server = createServer((request, response) => {
  seen.push({ url: request.url ?? '', headers: request.headers })
  if (request.url?.startsWith('/up/')) {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ tag_name: tag, draft: false, prerelease: false }))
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

beforeAll(async () => {
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done))
  const { port } = github.address() as AddressInfo
  harness = createTestHarness(workers(`http://127.0.0.1:${port}/down/releases/latest`))
  await harness.listen()
}, 60_000)

afterAll(async () => {
  await harness?.close()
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
    expect(await (await page('/version.json')).json()).toEqual({ release: null })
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

  it('answers /version.json with the same release', async () => {
    const response = await page('/version.json')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ release: 'v0.4.0' })
  })

  it('asks GitHub with the site as User-Agent and nothing of the visitor', async () => {
    seen.length = 0
    tag = 'v0.4.1'
    const { port } = github.address() as AddressInfo
    await harness.update(workers(`http://127.0.0.1:${port}/up/again/releases/latest`))
    await page('/', { headers: { Cookie: '__session=secret', Authorization: 'Bearer secret', 'X-Forwarded-For': '203.0.113.9' } })
    expect(seen).toHaveLength(1)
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

  it('serves every other page as built, without the Worker', async () => {
    const response = await page('/guide/getting-started')
    expect(response.status).toBe(200)
    expect(releaseIn(await response.text())).toEqual(['', 'v0.3.9'])
  })

  it.each(['/computers', '/open/abc?x=1', '/api/hosts', '/healthz'])('still hands %s to the relay', async (path) => {
    const response = await page(path)
    expect(response.headers.get('X-Echo-Relay')).toBe('1')
    const echo = (await response.json()) as { url: string }
    // The local runtime gives the request as http; the path and query are what matters here.
    expect(new URL(echo.url).pathname + new URL(echo.url).search).toBe(path)
  })
})
