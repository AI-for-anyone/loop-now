// Injected into an Agent tab (chrome.scripting, the extension's isolated world, top frame only): reads the page for the
// browser tools. It keeps element refs (e1, e2, …) for the page's lifetime, so read_page, find, click and type agree on
// them. It is a classic script: running it again keeps what it has.

interface LoopNowPage {
  snapshot(filter: string): string
  text(): string
  find(query: string): string
  describe(ref: string | null, x: number | null, y: number | null): { url: string; title: string; element: { role: string; name: string } | null }
  center(ref: string): { x: number; y: number }
  scroll(direction: string | null, amount: number | null, ref: string | null): string
  hasText(text: string): boolean
  selectFocused(): void
  viewport(): { width: number; height: number; dpr: number }
  // mark puts a mark (an attribute the debugger can find the element by) on the element with ref, and says whether it
  // is a file field; markedRef is the ref of the element with a mark (which goes), unmark takes a mark away.
  mark(ref: string, mark: string): { file: boolean; multiple: boolean; disabled: boolean }
  markedRef(mark: string): string | null
  unmark(mark: string): void
  // hasFileField: the page has a file field (an input of type file), shown or not.
  hasFileField(): boolean
}

;(() => {
  const g = globalThis as unknown as { __loopNow?: LoopNowPage }
  if (g.__loopNow) return

  const MAX_LINES = 3000
  const MAX_CHARS = 60000
  const byRef = new Map<string, WeakRef<Element>>()
  const refs = new WeakMap<Element, string>()
  let next = 1

  const refOf = (el: Element): string => {
    let r = refs.get(el)
    if (!r) {
      r = `e${next++}`
      refs.set(el, r)
      byRef.set(r, new WeakRef(el))
    }
    return r
  }

  const elementOf = (ref: string): Element => {
    const el = byRef.get(ref)?.deref()
    if (!el || !el.isConnected) throw new Error(`There is no element ${ref} on the page any more; read the page again (read_page or find).`)
    return el
  }

  const clean = (s: string | null | undefined, max = 100): string => {
    const t = (s ?? '').replace(/\s+/g, ' ').trim()
    return t.length > max ? `${t.slice(0, max)}…` : t
  }

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD'])
  const LANDMARKS: Record<string, string> = { NAV: 'navigation', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary', FORM: 'form', DIALOG: 'dialog' }
  const INTERACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem'])
  // Roles whose name already carries their text: their children are not listed.
  const LEAF = new Set([...INTERACTIVE, 'heading', 'img'])

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0]
    if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit
    const tag = el.tagName
    switch (tag) {
      case 'A':
        return el.hasAttribute('href') ? 'link' : ''
      case 'BUTTON':
      case 'SUMMARY':
        return 'button'
      case 'SELECT':
        return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox'
      case 'TEXTAREA':
        return 'textbox'
      case 'OPTION':
        return 'option'
      case 'IMG':
        return el.getAttribute('alt') === '' ? '' : 'img'
      case 'H1':
      case 'H2':
      case 'H3':
      case 'H4':
      case 'H5':
      case 'H6':
        return 'heading'
      case 'INPUT': {
        const type = (el as HTMLInputElement).type
        if (type === 'hidden') return ''
        if (type === 'checkbox' || type === 'radio') return type
        if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image' || type === 'file') return 'button'
        if (type === 'range') return 'slider'
        if (type === 'number') return 'spinbutton'
        if (type === 'search') return 'searchbox'
        return 'textbox'
      }
    }
    if ((el as HTMLElement).isContentEditable && !(el.parentElement as HTMLElement | null)?.isContentEditable) return 'textbox'
    return LANDMARKS[tag] ?? ''
  }

  const nameOf = (el: Element, role: string): string => {
    const label = el.getAttribute('aria-label')
    if (label) return clean(label)
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
      if (clean(text)) return clean(text)
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const labels = el.labels ? [...el.labels].map((l) => l.textContent).join(' ') : ''
      if (clean(labels)) return clean(labels)
      if (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'button' || el.type === 'reset')) return clean(el.value)
      const ph = el.getAttribute('placeholder')
      if (ph) return clean(ph)
    }
    if (el instanceof HTMLImageElement) return clean(el.alt || el.title)
    const title = el.getAttribute('title')
    if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return clean(title)
    const text = clean((el as HTMLElement).innerText ?? el.textContent)
    return text || clean(title)
  }

  const hidden = (el: Element): boolean => {
    if (el.getAttribute('aria-hidden') === 'true' || (el as HTMLElement).hidden) return true
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return true
    if (s.display === 'contents') return false
    const r = el.getBoundingClientRect()
    return r.width === 0 && r.height === 0 && s.overflow !== 'visible'
  }

  const extras = (el: Element, role: string): string => {
    const parts: string[] = []
    if (role === 'heading') parts.push(`level=${el.tagName.match(/^H(\d)$/)?.[1] ?? el.getAttribute('aria-level') ?? ''}`)
    if (el instanceof HTMLInputElement && el.type === 'file') {
      // A file field: upload_file takes its ref.
      parts.push(el.multiple ? 'file-field(several files)' : 'file-field')
      if (el.files?.length) parts.push(`files="${clean([...el.files].map((f) => f.name).join(', '), 80)}"`)
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) parts.push(el.checked ? 'checked' : 'unchecked')
      else if (el.type !== 'password' && el.value) parts.push(`value="${clean(el.value, 80)}"`)
      else if (el.type === 'password' && el.value) parts.push('value=(hidden)')
    }
    if (el instanceof HTMLSelectElement) parts.push(`value="${clean(el.selectedOptions[0]?.textContent ?? '', 80)}"`)
    if (role === 'link') {
      const href = el.getAttribute('href')
      if (href && !href.startsWith('javascript:')) parts.push(`href=${clean(href, 120)}`)
    }
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') parts.push('disabled')
    if (el.getAttribute('aria-expanded')) parts.push(`expanded=${el.getAttribute('aria-expanded')}`)
    if (document.activeElement === el) parts.push('focused')
    return parts.length ? ` ${parts.join(' ')}` : ''
  }

  const header = (): string[] => [
    `Page: ${clean(document.title, 200)} — ${location.href}`,
    `Viewport ${innerWidth}x${innerHeight}, scrolled to ${Math.round(scrollX)},${Math.round(scrollY)} of ${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight}`,
  ]

  const snapshot = (filter: string): string => {
    const interactiveOnly = filter === 'interactive'
    const lines = header()
    let chars = lines.join('\n').length
    let cut = false
    const push = (depth: number, line: string): void => {
      if (cut) return
      if (lines.length >= MAX_LINES || chars + line.length > MAX_CHARS) {
        cut = true
        return
      }
      const l = `${'  '.repeat(Math.min(depth, 12))}- ${line}`
      lines.push(l)
      chars += l.length + 1
    }
    const walk = (parent: ParentNode, depth: number): void => {
      for (const node of parent.childNodes) {
        if (cut) return
        if (node.nodeType === Node.TEXT_NODE) {
          if (interactiveOnly) continue
          const t = clean(node.textContent, 200)
          if (t) push(depth, `text "${t}"`)
          continue
        }
        if (!(node instanceof Element) || SKIP.has(node.tagName)) continue
        if (hidden(node)) continue
        if (node.tagName === 'IFRAME') {
          if (!interactiveOnly) push(depth, `iframe "${clean(node.getAttribute('title') ?? node.getAttribute('src'))}" (its content is not read)`)
          continue
        }
        const role = roleOf(node)
        const show = role !== '' && (!interactiveOnly || INTERACTIVE.has(role))
        if (show) push(depth, `${role} "${nameOf(node, role)}" [ref=${refOf(node)}]${extras(node, role)}`)
        if (show && LEAF.has(role)) continue
        const inner = show ? depth + 1 : depth
        if (node.shadowRoot) walk(node.shadowRoot, inner)
        walk(node, inner)
      }
    }
    if (document.body) walk(document.body, 0)
    if (cut) lines.push('… the page goes on; use find, or scroll and read again.')
    return lines.join('\n')
  }

  const text = (): string => {
    const body = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
    const max = 100000
    return [...header(), '', body.length > max ? `${body.slice(0, max)}\n… (cut at ${max} characters)` : body].join('\n')
  }

  const find = (query: string): string => {
    const q = query.toLowerCase().trim()
    const hits: string[] = []
    const seen = new Set<Element>()
    const visit = (parent: ParentNode): void => {
      for (const el of parent.children) {
        if (hits.length >= 25) return
        if (SKIP.has(el.tagName) || hidden(el)) continue
        const role = roleOf(el)
        if (role) {
          const name = nameOf(el, role)
          if (name.toLowerCase().includes(q)) {
            hits.push(`- ${role} "${name}" [ref=${refOf(el)}]${extras(el, role)}`)
            seen.add(el)
            if (LEAF.has(role)) continue
          }
        } else {
          const own = [...el.childNodes]
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent)
            .join(' ')
          if (clean(own, 1000).toLowerCase().includes(q) && !seen.has(el)) {
            hits.push(`- text "${clean(own, 160)}" in <${el.tagName.toLowerCase()}> [ref=${refOf(el)}]`)
          }
        }
        if (el.shadowRoot) visit(el.shadowRoot)
        visit(el)
      }
    }
    if (document.body) visit(document.body)
    if (hits.length === 0) return `Nothing on the page matches "${query}". ${header()[0]}`
    return [`${hits.length}${hits.length >= 25 ? '+' : ''} match(es) for "${query}":`, ...hits].join('\n')
  }

  const at = (x: number, y: number): Element => {
    const el = document.elementFromPoint(x, y)
    if (!el) throw new Error(`There is nothing at x=${x} y=${y} in the visible part of the page (viewport ${innerWidth}x${innerHeight}).`)
    return el
  }

  const describe: LoopNowPage['describe'] = (ref, x, y) => {
    let el: Element | null = null
    if (ref) el = elementOf(ref)
    else if (x !== null && y !== null) el = at(x, y)
    if (!el) return { url: location.href, title: document.title, element: null }
    // A click on text inside a button or link is a click on that button or link.
    let target: Element | null = el
    while (target && !roleOf(target)) target = target.parentElement
    const shown = target ?? el
    const role = roleOf(shown) || shown.tagName.toLowerCase()
    return { url: location.href, title: document.title, element: { role, name: nameOf(shown, role) } }
  }

  const center = (ref: string): { x: number; y: number } => {
    const el = elementOf(ref)
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) throw new Error(`Element ${ref} is not visible on the page, so it cannot be clicked.`)
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  }

  const scroll: LoopNowPage['scroll'] = (direction, amount, ref) => {
    if (ref) {
      elementOf(ref).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    } else {
      const step = amount ?? (direction === 'left' || direction === 'right' ? innerWidth : innerHeight) * 0.8
      const dx = direction === 'left' ? -step : direction === 'right' ? step : 0
      const dy = direction === 'up' ? -step : direction === 'down' ? step : 0
      scrollBy({ left: dx, top: dy, behavior: 'instant' })
    }
    return `Scrolled. ${header()[1]}`
  }

  const hasText = (t: string): boolean => (document.body?.innerText ?? '').includes(t)

  const selectFocused = (): void => {
    const el = document.activeElement
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.select()
    } else if (el instanceof HTMLElement && el.isContentEditable) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
  }

  const viewport = () => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })

  const MARK = 'data-loop-now-mark'

  // deep finds the first element matching selector in the document and in the open shadow roots inside it.
  const deep = (root: ParentNode, selector: string): Element | null => {
    const hit = root.querySelector(selector)
    if (hit) return hit
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const inner = deep(el.shadowRoot, selector)
        if (inner) return inner
      }
    }
    return null
  }

  const marked = (m: string): Element | null => deep(document, `[${MARK}="${CSS.escape(m)}"]`)

  const mark: LoopNowPage['mark'] = (ref, m) => {
    const el = elementOf(ref)
    el.setAttribute(MARK, m)
    const file = el instanceof HTMLInputElement && el.type === 'file'
    return { file, multiple: file && (el as HTMLInputElement).multiple, disabled: file && (el as HTMLInputElement).disabled }
  }

  const markedRef = (m: string): string | null => {
    const el = marked(m)
    if (!el) return null
    el.removeAttribute(MARK)
    return refOf(el)
  }

  const unmark = (m: string): void => {
    marked(m)?.removeAttribute(MARK)
  }

  const hasFileField = (): boolean => deep(document, 'input[type="file" i]') !== null

  g.__loopNow = { snapshot, text, find, describe, center, scroll, hasText, selectFocused, viewport, mark, markedRef, unmark, hasFileField }
})()
