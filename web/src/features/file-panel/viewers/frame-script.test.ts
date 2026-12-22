import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The script the server puts at the end of a page in the preview's frame. The other end of its messages is HtmlViewer.
const source = readFileSync(join(import.meta.dirname, '../../../../../internal/server/httpapi/folder_raw_frame.js'), 'utf8')
const page = '/api/v1/agents/a1/folder/raw/site/index.html'

let ending: AbortController
let asked: unknown[]
const open = window.open

function run(name = 'loop-now-preview') {
  window.name = name
  window.history.replaceState(null, '', page)
  const script = document.body.appendChild(document.createElement('script'))
  Object.defineProperty(document, 'currentScript', { value: script, configurable: true })
  const listen = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListener) => listen(type, listener, { signal: ending.signal })) as never)
  new Function(source)()
  vi.mocked(window.addEventListener).mockRestore()
}

// Whether a click on the link was taken over, and which address was sent to the console.
function click(html: string) {
  document.body.innerHTML = html
  const link = document.querySelector('a')!
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  // What the browser would do with the click otherwise is not part of this test page.
  let taken = false
  window.addEventListener('click', (last) => {
    taken = last.defaultPrevented
    last.preventDefault()
  }, { once: true })
  link.dispatchEvent(event)
  return { taken, asked: asked.map((message) => (message as { url: string }).url) }
}

beforeEach(() => {
  ending = new AbortController()
  asked = []
  vi.spyOn(window, 'postMessage').mockImplementation(((message: unknown) => void asked.push(message)) as never)
})
afterEach(() => {
  ending.abort()
  window.open = open
  window.name = ''
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

describe('the script in a page of the preview', () => {
  it('leaves links to other pages of the folder and to a section to the browser', () => {
    run()
    for (const href of ['two.html', '../other/index.htm', 'two.html?x=1#part', '#part', './']) {
      expect(click(`<a href="${href}">x</a>`), href).toEqual({ taken: false, asked: [] })
    }
  })

  it('sends the full address of another site to the console', () => {
    run()
    expect(click('<a href="https://example.com/a?b=c#d">x</a>')).toEqual({ taken: true, asked: ['https://example.com/a?b=c#d'] })
  })

  it.each([
    ['a path from the root, which is the console and not the folder', '/about', '/about'],
    ['a PDF, which a sandboxed frame cannot show', 'files/report.pdf', '/api/v1/agents/a1/folder/raw/site/files/report.pdf'],
    ['a file to save', 'data.zip', '/api/v1/agents/a1/folder/raw/site/data.zip'],
    ['a page to save', 'two.html" download="', '/api/v1/agents/a1/folder/raw/site/two.html'],
  ])('sends %s', (_, href, address) => {
    run()
    expect(click(`<a href="${href}">x</a>`)).toEqual({ taken: true, asked: [window.location.origin + address] })
  })

  it('leaves alone what the page handles itself, and addresses that are no page', () => {
    run()
    expect(click('<a href="https://example.com/" onclick="">x</a>').asked).toHaveLength(1)
    asked.length = 0
    document.body.innerHTML = '<a href="https://example.com/">x</a>'
    const link = document.querySelector('a')!
    link.addEventListener('click', (event) => event.preventDefault())
    link.click()
    expect(asked).toEqual([])
    expect(click('<a href="javascript:void 0">x</a>')).toEqual({ taken: false, asked: [] })
  })

  it('asks for window.open too, which gives the page no window', () => {
    run()
    expect(window.open('https://example.com/opened')).toBeNull()
    expect(window.open('/console')).toBeNull()
    expect(asked).toEqual([{ type: 'loop-now:leave', url: 'https://example.com/opened' }, { type: 'loop-now:leave', url: `${window.location.origin}/console` }])
  })

  it('does nothing in a frame that is not the preview', () => {
    run('chart')
    expect(click('<a href="https://example.com/">x</a>')).toEqual({ taken: false, asked: [] })
    expect(window.open).toBe(open)
  })
})
