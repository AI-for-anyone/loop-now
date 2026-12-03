// The home page's version: the newest release tag the build found (config.ts) until the site Worker says otherwise. On
// Cloudflare the Worker (site/src/home.ts) writes the latest published release into the home pages it serves, as the
// text and the data-release attribute of the version element. The page takes it from the attribute when it starts, so
// its first render matches the HTML; a home page the site's router opens from another page asks the Worker's
// /version.json instead. The GitHub Pages build has no Worker and keeps the build's tag.

const releasePattern = /^v\d+\.\d+\.\d+$/

// The latest release once this tab knows it, and the request asking for it.
let live: string | undefined
let asking: Promise<string | null> | undefined

/** The release to render first: the one this tab knows, else the one the Worker wrote into the page, else built. */
export function firstRelease(built: string | null): string | null {
  if (live === undefined && typeof document !== 'undefined') {
    const written = document.querySelector('[data-release]')?.getAttribute('data-release') ?? ''
    if (releasePattern.test(written)) live = written
  }
  return live ?? built
}

/** The latest release from the Worker (at most one request per tab); null when it knows none or cannot be reached. */
export function liveRelease(versionUrl: string): Promise<string | null> {
  if (live !== undefined) return Promise.resolve(live)
  asking ??= fetch(versionUrl, { headers: { Accept: 'application/json' } })
    .then((response) => (response.ok ? response.json() : null))
    .then((body: { release?: unknown } | null) => {
      const release = body?.release
      if (typeof release === 'string' && releasePattern.test(release)) live = release
      return live ?? null
    })
    .catch(() => null)
    .finally(() => {
      asking = undefined
    })
  return asking
}
