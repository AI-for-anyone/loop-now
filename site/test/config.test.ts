import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { experimental_readRawConfig } from 'wrangler'
import { homePaths, rangePatterns, redirects, relayPatterns, versionPaths, workerFirstPatterns } from '../src/index'

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { rawConfig: config } = experimental_readRawConfig({ config: resolve(siteDir, 'wrangler.jsonc') })

describe('wrangler.jsonc', () => {
  it('is the loop-now-site Worker with the router as its entry', () => {
    expect(config.name).toBe('loop-now-site')
    expect(config.main).toBe('src/index.ts')
  })

  it('sends no telemetry and answers only at loop-now.app, its custom domain', () => {
    expect(config.send_metrics).toBe(false)
    expect(config.workers_dev).toBe(false)
    expect(config.preview_urls).toBe(false)
    expect(config.routes).toEqual([{ pattern: 'loop-now.app', custom_domain: true }])
    expect(config.route).toBeUndefined()
  })

  it('serves the VitePress build with clean addresses and its 404 page', () => {
    expect(resolve(siteDir, config.assets?.directory ?? '')).toBe(resolve(siteDir, '../docs/.vitepress/dist'))
    expect(config.assets?.binding).toBe('ASSETS')
    expect(config.assets?.html_handling).toBe('auto-trailing-slash')
    expect(config.assets?.not_found_handling).toBe('404-page')
  })

  it('runs the Worker first for exactly the paths the router handles itself: the relay, its redirects, the videos, the home pages and the version', () => {
    expect(workerFirstPatterns).toEqual([...relayPatterns, ...Object.keys(redirects), ...rangePatterns, ...homePaths, ...versionPaths])
    expect(homePaths).toEqual(['/', '/zh/'])
    expect(versionPaths).toEqual(['/version.json'])
    expect(config.assets?.run_worker_first).toEqual([...workerFirstPatterns])
  })

  it('binds RELAY to the relay Worker', () => {
    expect(config.services).toEqual([{ binding: 'RELAY', service: 'loop-now-relay' }])
  })

  it('reads the latest release from the public GitHub API of the Loop Now repository', () => {
    expect(config.vars).toEqual({
      LATEST_RELEASE_URL: 'https://api.github.com/repos/AI-for-anyone/loop-now/releases/latest'
    })
  })
})
