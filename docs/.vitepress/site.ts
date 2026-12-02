// Where the site is served and the addresses it links to, shared by the config (head tags, sitemap, robots.txt) and the
// home page. The site lives on GitHub Pages under /loop-now/ for now; moving it to its own domain means changing
// siteOrigin and base here, nothing else.
export const base = '/loop-now/'
export const siteOrigin = 'https://ai-for-anyone.github.io'
/** The site's absolute address, ending with "/". */
export const siteUrl = `${siteOrigin}${base}`

const repo = 'https://github.com/AI-for-anyone/loop-now'

export const links = {
  repo,
  releases: `${repo}/releases`,
  latestRelease: `${repo}/releases/latest`,
  issues: `${repo}/issues`,
  newIssue: `${repo}/issues/new`,
  // The install guide written for agents, as GitHub shows it; the website prompt points here until the site has its
  // own domain, where buildEnd also publishes it as /install.md.
  installGuide: `${repo}/blob/main/docs/install.md`,
  market: 'https://github.com/AI-for-anyone/loop-now-market',
  // The relay's page that lists a signed-in person's computers.
  computers: 'https://loop-now.app/'
} as const
