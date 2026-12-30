import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import { t } from '@/i18n'
import { FilePanel } from './FilePanel'
import { FilePanelProvider } from './FilePanelProvider'
import { useOpenFile } from './open-file'
import { useFilePanel } from './panel-context'
import { panelFile, type ViewerProps } from './types'

// Mock the viewers module so real pdf.js / heavy viewers never break panel tests at merge time.
vi.mock('@/features/file-panel/viewers', () => ({
  FileBody: ({ file, revision, mode }: ViewerProps) => (
    <div data-testid="mock-file-body" data-file={file.rawURL} data-mode={mode} data-revision={revision}>
      {file.name}:{mode}
      {file.path.endsWith('.mp4') && <video />}
    </div>
  ),
}))

const stubFolder: ReplyFolderContext = {
  roots: [],
  maxBytes: 20 * 1024 * 1024,
  contentURL: (p) => `/api/content/${p}`,
  rawURL: (p) => `/api/raw/${p}`,
  folderLink: (p) => `/p/proj/agents/a1?tab=files&path=${encodeURIComponent(p)}`,
}

function Triggers() {
  const openFile = useOpenFile()
  const open = (path: string, suffix = '') => {
    const pf = panelFile(stubFolder, path, suffix)
    if (pf) openFile?.(pf)
  }
  return (
    <div>
      <button type="button" onClick={() => open('plans/plan.md')}>
        Open MD
      </button>
      <button type="button" onClick={() => open('reports/index.html', '#sec-2')}>
        Open HTML
      </button>
      <button type="button" onClick={() => open('docs/spec.pdf')}>
        Open PDF
      </button>
      <button type="button" onClick={() => open('exports/data.csv')}>
        Open CSV
      </button>
      <button type="button" onClick={() => open('media/clip.mp4')}>
        Open video
      </button>
    </div>
  )
}

// A page that offers pages of its own, as an Agent's conversation does: its panel can be hidden and shown.
function OffersPages() {
  const offerPages = useFilePanel()?.offerPages
  useEffect(() => offerPages?.(), [offerPages])
  return null
}

function tree({ pageKey = '/p/proj/agents/a1', mainWidth = 1200, phone = false, offers = false } = {}) {
  return (
    <MemoryRouter>
      <FilePanelProvider pageKey={pageKey}>
        <Triggers />
        {offers && <OffersPages />}
        <FilePanel mainWidth={mainWidth} phone={phone} />
      </FilePanelProvider>
    </MemoryRouter>
  )
}

const renderPanel = (options?: Parameters<typeof tree>[0]) => render(tree(options))
const region = () => screen.getByRole('region', { name: t.filePanel.label })
const openByName = async (...names: string[]) => {
  for (const name of names) await act(async () => fireEvent.click(screen.getByRole('button', { name })))
}

describe('FilePanel', () => {
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    window.localStorage.clear()
    fetchSpy.mockReset()
    fetchSpy.mockResolvedValue(new Response(null, { status: 200, headers: { etag: '"e1"', 'content-length': '512' } }))
    vi.stubGlobal('fetch', fetchSpy)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens a file in a single-bar header, toggles preview/source for markdown, and hides the toggle for pdf', async () => {
    renderPanel()
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })

    const panel = screen.getByRole('region', { name: t.filePanel.label })
    expect(panel).toHaveAttribute('data-layout', 'docked')
    expect(within(panel).getByTestId('mock-file-body')).toHaveAttribute('data-mode', 'preview')

    fireEvent.click(within(panel).getByRole('button', { name: t.filePanel.source }))
    expect(within(panel).getByTestId('mock-file-body')).toHaveAttribute('data-mode', 'source')

    // Opening PDF shows tabs and hides Preview/Source because PDF has no source mode.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open PDF' }))
    })
    expect(within(panel).getAllByRole('tab')).toHaveLength(2)
    expect(within(panel).queryByRole('button', { name: t.filePanel.source })).toBeNull()
    expect(within(panel).getByTestId('mock-file-body')).toHaveAttribute('data-mode', 'preview')
  })

  it('reorders panel tabs without selecting the dragged file', async () => {
    renderPanel()
    await act(async () => {
      for (const name of ['Open MD', 'Open HTML', 'Open CSV']) fireEvent.click(screen.getByRole('button', { name }))
    })
    const tabs = () => screen.getAllByRole('tab')
    const original = tabs()
    const strip = original[0]!.parentElement!.parentElement!
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 300, 32)
    original.forEach((button, index) => {
      expect(button.parentElement).toHaveClass('window-no-drag')
      button.parentElement!.getBoundingClientRect = () => new DOMRect(index * 100, 0, 100, 32)
    })
    for (const cancel of [true, false]) {
      const pointer = { pointerType: 'mouse', pointerId: 2, button: 0 }
      fireEvent.pointerDown(original[1]!, { ...pointer, clientX: 150 })
      fireEvent.pointerMove(window, { ...pointer, clientX: 40 })
      if (cancel) fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.pointerUp(window, { ...pointer, clientX: 40 })
      fireEvent.click(original[1]!)
      expect(tabs()).toEqual(cancel ? original : [original[1], original[0], original[2]])
      expect(original[2]).toHaveAttribute('aria-selected', 'true')
    }
    original[1]!.focus()
    fireEvent.keyDown(original[1]!, { key: 'ArrowRight', altKey: true })
    expect(tabs()).toEqual(original)
    expect(original[1]).toHaveFocus()
  })

  it('deduplicates tabs by rawURL, supports arrow-key tab navigation, and closes the middle tab cleanly', async () => {
    renderPanel()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
      fireEvent.click(screen.getByRole('button', { name: 'Open HTML' }))
      fireEvent.click(screen.getByRole('button', { name: 'Open CSV' }))
    })

    const panel = screen.getByRole('region', { name: t.filePanel.label })
    expect(within(panel).getAllByRole('tab')).toHaveLength(3)

    // Re-opening MD focuses it instead of adding a fourth tab.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })
    const tabs = within(panel).getAllByRole('tab')
    expect(tabs).toHaveLength(3)
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')

    // ArrowRight moves to the second tab (index.html).
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })
    expect(within(panel).getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true')

    // Closing the middle tab activates its right neighbor (data.csv).
    fireEvent.click(within(panel).getByRole('button', { name: t.filePanel.closeTab('index.html') }))
    const remaining = within(panel).getAllByRole('tab')
    expect(remaining).toHaveLength(2)
    expect(remaining[1]).toHaveAttribute('aria-selected', 'true')
    expect(within(panel).getByTestId('mock-file-body')).toHaveAttribute('data-file', '/api/raw/exports/data.csv')
  })

  it('closes on Escape when focus is inside the panel and restores focus to the trigger', async () => {
    renderPanel()
    const trigger = screen.getByRole('button', { name: 'Open MD' })
    trigger.focus()
    await act(async () => {
      fireEvent.click(trigger)
    })

    const panel = screen.getByRole('region', { name: t.filePanel.label })
    const closeBtn = within(panel).getByRole('button', { name: t.filePanel.close })
    closeBtn.focus()
    fireEvent.keyDown(closeBtn, { key: 'Escape' })

    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('takes focus when a file is opened and keeps it when one of several is closed, so Escape closes the panel', async () => {
    renderPanel()
    const trigger = screen.getByRole('button', { name: 'Open MD' })
    trigger.focus()
    await openByName('Open MD', 'Open PDF')
    expect(document.activeElement).toBe(region())

    const close = within(region()).getByRole('button', { name: t.filePanel.closeTab('spec.pdf') })
    close.focus()
    fireEvent.click(close)
    expect(document.activeElement).toBe(region())

    const focused = vi.spyOn(trigger, 'focus')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    // The conversation is not scrolled back to the link.
    expect(focused).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('leaves Escape to a dialog that is open over the panel', async () => {
    renderPanel()
    await openByName('Open MD')
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    event.preventDefault()
    act(() => void region().dispatchEvent(event))
    expect(region()).toBeInTheDocument()
  })

  it('is silent while it is hidden: a video that plays in it stops', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    renderPanel({ offers: true })
    await openByName('Open video')
    expect(pause).not.toHaveBeenCalled()
    const video = region().querySelector('video')
    fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.hide }))
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
    expect(video).toBeInTheDocument()
    expect(pause.mock.contexts).toEqual([video])
  })

  it('covers the page while its width is dragged, so a web page in the panel does not take the pointer', async () => {
    renderPanel()
    await openByName('Open HTML')
    const handle = within(region()).getByRole('separator', { name: t.filePanel.resize })
    const width = () => region().style.width
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 620 })
    expect(handle.querySelector('[data-drag-shield]')).toHaveClass('fixed', 'inset-0')
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 720 })
    expect(width()).toBe('480px')
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 720 })
    expect(handle.querySelector('[data-drag-shield]')).toBeNull()
    expect(width()).toBe('480px')
    expect(window.localStorage.getItem('loop-now.filePanelWidth')).toBe('480')
  })

  it('scrolls the tab strip to the file that is shown', async () => {
    renderPanel()
    await openByName('Open MD', 'Open HTML')
    const box = (left: number, right: number) => ({ left, right, width: right - left, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => '' })
    const strip = within(region()).getByRole('tablist')
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === strip) return box(0, 200)
      return this.textContent?.startsWith('data.csv') ? box(230, 310) : box(-100, -20)
    })
    try {
      await openByName('Open CSV')
      expect(strip.scrollLeft).toBe(110)
      fireEvent.click(within(strip).getByRole('tab', { name: 'plan.md' }))
      expect(strip.scrollLeft).toBe(10)
    } finally {
      rects.mockRestore()
    }
  })

  it('over the whole page its top bar leaves room for the button of the folded left side; in the desktop app the bar moves the window', async () => {
    const before = window.loopNowDesktop
    window.loopNowDesktop = { platform: 'darwin', notify: vi.fn(), setBadge: vi.fn(), onNavigate: () => () => {} }
    try {
      renderPanel()
      await openByName('Open MD')
      // What is under the panel does not take its clicks.
      expect(region()).toHaveClass('window-no-drag')
      const bar = () => region().querySelector('.window-drag')!
      expect(bar()).not.toHaveClass('nav:pl-[max(10px,var(--side-room))]')
      fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.expand }))
      expect(bar()).toHaveClass('nav:pl-[max(10px,var(--side-room))]')
    } finally {
      window.loopNowDesktop = before
    }
  })

  it('switches to overlay layout on narrow windows and when expanded', async () => {
    const { rerender } = renderPanel({ mainWidth: 1200 })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })
    const panel = screen.getByRole('region', { name: t.filePanel.label })
    expect(panel).toHaveAttribute('data-layout', 'docked')

    fireEvent.click(within(panel).getByRole('button', { name: t.filePanel.expand }))
    expect(panel).toHaveAttribute('data-layout', 'overlay')

    fireEvent.click(within(panel).getByRole('button', { name: t.filePanel.restore }))
    expect(panel).toHaveAttribute('data-layout', 'docked')

    rerender(tree({ pageKey: '/p/proj/agents/a1', mainWidth: 680 }))
    expect(screen.getByRole('region', { name: t.filePanel.label })).toHaveAttribute('data-layout', 'overlay')
  })

  it('keeps tabs scoped per page: hides when leaving and restores on return', async () => {
    const { rerender } = renderPanel({ pageKey: '/p/proj/agents/a1' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })
    expect(screen.getByRole('region', { name: t.filePanel.label })).toBeInTheDocument()

    rerender(tree({ pageKey: '/p/proj/agents/a2', mainWidth: 1200 }))
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()

    rerender(tree({ pageKey: '/p/proj/agents/a1', mainWidth: 1200 }))
    expect(screen.getByRole('region', { name: t.filePanel.label })).toBeInTheDocument()
  })

  it('fills the area on the page where that was chosen only, and still does after coming back', async () => {
    const { rerender } = renderPanel({ pageKey: '/a' })
    await openByName('Open MD')
    fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.expand }))

    rerender(tree({ pageKey: '/b' }))
    await openByName('Open PDF')
    expect(region()).toHaveAttribute('data-layout', 'docked')

    rerender(tree({ pageKey: '/a' }))
    expect(region()).toHaveAttribute('data-layout', 'overlay')
    // Closing the last file ends it: the next one opens beside the conversation.
    fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.close }))
    await openByName('Open MD')
    expect(region()).toHaveAttribute('data-layout', 'docked')
  })

  it('keeps FileBody mounted under a deleted note on 404, and shows a too-large note on 413', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 404 }))
    renderPanel()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
      await Promise.resolve()
    })

    const panel = screen.getByRole('region', { name: t.filePanel.label })
    expect(within(panel).getByText(t.filePanel.notes.deleted)).toBeInTheDocument()
    expect(within(panel).getByTestId('mock-file-body')).toBeInTheDocument()

    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 413 }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open PDF' }))
      await Promise.resolve()
    })
    const note = within(panel).getByRole('status')
    expect(within(note).getByText(t.filePanel.notes.tooLarge(stubFolder.maxBytes))).toBeInTheDocument()
    expect(within(panel).queryByTestId('mock-file-body')).toBeNull()
    expect(within(note).getByRole('link', { name: t.filePanel.openInBrowser })).toHaveAttribute('href', '/api/raw/docs/spec.pdf')
  })

  describe('on a phone', () => {
    const back = () =>
      act(async () => {
        const done = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
        window.history.back()
        await done
      })

    beforeEach(() => window.history.replaceState({ key: 'page' }, ''))

    it('fills the screen, and the system Back closes it without leaving the page', async () => {
      const depth = window.history.length
      renderPanel({ mainWidth: 390, phone: true })
      await openByName('Open MD', 'Open PDF')
      expect(region()).toHaveAttribute('data-layout', 'phone')
      expect(window.history.length).toBe(depth + 1)

      await back()
      expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
      expect(window.history.state).toEqual({ key: 'page' })
    })

    it('leaves no history entry behind when it is closed by its own button', async () => {
      renderPanel({ mainWidth: 390, phone: true })
      await openByName('Open MD')
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
      fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.back }))
      await act(async () => void (await popped))
      expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
      expect(window.history.state).toEqual({ key: 'page' })
    })

    it('has its own history entry on each page', async () => {
      const { rerender } = renderPanel({ pageKey: '/a', mainWidth: 390, phone: true })
      await openByName('Open MD')
      // The person goes to another page and opens a file there.
      act(() => window.history.pushState({ key: 'other' }, ''))
      rerender(tree({ pageKey: '/b', mainWidth: 390, phone: true }))
      await openByName('Open PDF')
      await back()
      expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
      expect(window.history.state).toEqual({ key: 'other' })
    })

    it('shows the file in its folder, and lists the open files to change to one or close one', async () => {
      renderPanel({ mainWidth: 390, phone: true })
      await openByName('Open MD')
      expect(within(region()).getByRole('link', { name: t.filePanel.showInFolder })).toHaveAttribute('href', stubFolder.folderLink!('plans/plan.md'))
      expect(within(region()).queryByRole('button', { name: t.filePanel.tabCount(1, 1) })).toBeNull()

      await openByName('Open HTML', 'Open PDF')
      fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.tabCount(3, 3) }))
      const sheet = () => screen.getByRole('dialog', { name: t.filePanel.label })
      fireEvent.click(within(sheet()).getByRole('button', { name: /^plan\.md/ }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(region()).getByTestId('mock-file-body')).toHaveAttribute('data-file', '/api/raw/plans/plan.md')

      // Closing keeps the list open while there is something to choose.
      fireEvent.click(within(region()).getByRole('button', { name: t.filePanel.tabCount(1, 3) }))
      fireEvent.click(within(sheet()).getByRole('button', { name: t.filePanel.closeTab('index.html') }))
      expect(within(sheet()).getAllByRole('listitem')).toHaveLength(2)
      fireEvent.click(within(sheet()).getByRole('button', { name: t.filePanel.closeTab('plan.md') }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(within(region()).getByTestId('mock-file-body')).toHaveAttribute('data-file', '/api/raw/docs/spec.pdf')
    })

    it("a swipe on the file does not open the console's drawer", async () => {
      const swipe = vi.fn()
      render(<div onTouchStart={swipe}>{tree({ mainWidth: 390, phone: true })}</div>)
      await openByName('Open MD')
      fireEvent.touchStart(within(region()).getByTestId('mock-file-body'))
      expect(swipe).not.toHaveBeenCalled()
    })
  })
})
