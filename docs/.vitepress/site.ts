// Where the site is served and the addresses it links to, shared by the config (head tags, sitemap, robots.txt, the
// Cloudflare headers) and the home page. The same pages build for two places, chosen with LOOP_NOW_SITE:
// - cloudflare (the default): the website at https://loop-now.app, served by the site Worker (site/), where the
//   relay's "My computers" page is on the same origin at /computers;
// - github-pages: the preview at https://ai-for-anyone.github.io/loop-now/ that .github/workflows/pages.yml publishes
//   while the repository variable SITE_ON_CLOUDFLARE is not set. Its "My computers" link is the absolute
//   https://loop-now.app/computers.

export type SiteTarget = 'cloudflare' | 'github-pages'

/** The build target named by LOOP_NOW_SITE; unset or empty means cloudflare. */
export function siteTarget(value: string | undefined): SiteTarget {
  if (!value || value === 'cloudflare') return 'cloudflare'
  if (value === 'github-pages') return value
  throw new Error(`LOOP_NOW_SITE must be cloudflare or github-pages, not ${JSON.stringify(value)}`)
}

const repo = 'https://github.com/AI-for-anyone/loop-now'

/**
 * The public link of the iPhone app (a TestFlight public link); empty while the iPhone app cannot be downloaded. Set,
 * the home page offers "iPhone (TestFlight)" beside the Android app and stops saying the iPhone app is on the way.
 */
export const iphoneAppUrl: string = ''

export function siteFor(target: SiteTarget) {
  const cloudflare = target === 'cloudflare'
  const base = cloudflare ? '/' : '/loop-now/'
  const origin = cloudflare ? 'https://loop-now.app' : 'https://ai-for-anyone.github.io'
  /** The site's absolute address, ending with "/". */
  const url = `${origin}${base}`
  return {
    target,
    base,
    origin,
    url,
    links: {
      repo,
      releases: `${repo}/releases`,
      latestRelease: `${repo}/releases/latest`,
      // Every release since v0.5.0 carries the Android app under this name; GitHub sends this address to the newest.
      androidApp: `${repo}/releases/latest/download/LoopNow-android.apk`,
      iphoneApp: iphoneAppUrl,
      issues: `${repo}/issues`,
      newIssue: `${repo}/issues/new`,
      // The install guide written for agents, published as plain text beside the pages (buildEnd in config.ts).
      installGuide: `${url}install.md`,
      market: 'https://github.com/AI-for-anyone/loop-now-market',
      // The relay's page that lists a signed-in person's computers: on the same origin on Cloudflare (the site Worker
      // hands it to the relay); its full address for the GitHub Pages preview.
      computers: cloudflare ? '/computers' : 'https://loop-now.app/computers',
      // The demo console (the console on sample data, nothing runs), built into the Cloudflare site only (config.ts).
      demo: cloudflare ? '/demo/' : 'https://loop-now.app/demo/'
    }
  } as const
}
