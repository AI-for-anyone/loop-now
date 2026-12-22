// The server puts this script at the end of an HTML file that a frame asks for (folder_raw.go). In the console's own
// preview (its frame has this name, see HtmlViewer.tsx) a link out of the folder's pages does not open: its address goes
// to the console, which asks the person. In any other frame, such as one inside the page itself, it does nothing.
(() => {
  document.currentScript.remove()
  if (window.name !== 'loop-now-preview') return
  const viewer = window.parent
  const resolve = (address) => {
    try {
      const url = new URL(address, document.baseURI)
      return /^(https?|mailto):$/.test(url.protocol) ? url : null
    } catch {
      return null
    }
  }
  // The folder this page is in. Its other pages open in the frame, which has no other windows. Everything else is the
  // person's call: another site, the console's own addresses, and files a sandboxed frame can neither show nor save.
  const folder = location.pathname.replace(/^(.*?\/raw\/).*$/, '$1')
  const staysHere = (url) => url.origin === location.origin && url.pathname.startsWith(folder) && /(\.x?html?|\/)$/i.test(url.pathname)
  const ask = (url) => viewer.postMessage({ type: 'loop-now:leave', url: url.href }, '*')
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const link = event.composedPath().find((node) => node instanceof Element && node.matches('a[href], area[href]'))
    if (!link) return
    // An SVG link's href is an object.
    const url = resolve(typeof link.href === 'string' ? link.href : link.href.baseVal)
    if (!url) return
    const save = link.hasAttribute('download')
    const here = staysHere(url) && !save
    if (here && !/^_(blank|top|parent)$/i.test(link.target)) return
    event.preventDefault()
    if (here) location.href = url.href
    else ask(url)
  })
  window.open = (address) => {
    const url = address ? resolve(address) : null
    if (url && staysHere(url)) location.href = url.href
    else if (url) ask(url)
    return null
  }
})()
