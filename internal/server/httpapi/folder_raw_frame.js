// The server puts this script at the end of an HTML file that a frame asks for (folder_raw.go). In the console's own
// preview (its frame has this name, see HtmlViewer.tsx) a link to another site does not open: its address goes to the
// console, which asks the person. In any other frame, such as one inside the page itself, it does nothing.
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
  // There are no other windows here: a page beside this one opens in the frame, any other address is the person's call.
  const open = (url) => {
    if (url.origin === location.origin) location.href = url.href
    else viewer.postMessage({ type: 'loop-now:leave', url: url.href }, '*')
  }
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const link = event.composedPath().find((node) => node instanceof Element && node.matches('a[href], area[href]'))
    if (!link || link.hasAttribute('download')) return
    // An SVG link's href is an object.
    const url = resolve(typeof link.href === 'string' ? link.href : link.href.baseVal)
    if (!url || (url.origin === location.origin && !/^_(blank|top|parent)$/i.test(link.target))) return
    event.preventDefault()
    open(url)
  })
  window.open = (address) => {
    const url = address ? resolve(address) : null
    if (url) open(url)
    return null
  }
})()
