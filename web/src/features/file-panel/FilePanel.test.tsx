import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import { t } from '@/i18n'
import { FilePanel } from './FilePanel'
import { FilePanelProvider } from './FilePanelProvider'
import { useOpenFile } from './open-file'
import { panelFile, type ViewerProps } from './types'

// Mock the viewers module so real pdf.js / heavy viewers never break panel tests at merge time.
vi.mock('@/features/file-panel/viewers', () => ({
  FileBody: ({ file, revision, mode }: ViewerProps) => (
    <div data-testid="mock-file-body" data-file={file.rawURL} data-mode={mode} data-revision={revision}>
      {file.name}:{mode}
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
    </div>
  )
}

function renderPanel({ pageKey = '/p/proj/agents/a1', mainWidth = 1200, phone = false } = {}) {
  return render(
    <MemoryRouter>
      <FilePanelProvider pageKey={pageKey}>
        <Triggers />
        <FilePanel mainWidth={mainWidth} phone={phone} />
      </FilePanelProvider>
    </MemoryRouter>,
  )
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

    rerender(
      <MemoryRouter>
        <FilePanelProvider pageKey="/p/proj/agents/a1">
          <Triggers />
          <FilePanel mainWidth={680} phone={false} />
        </FilePanelProvider>
      </MemoryRouter>,
    )
    expect(screen.getByRole('region', { name: t.filePanel.label })).toHaveAttribute('data-layout', 'overlay')
  })

  it('keeps tabs scoped per page: hides when leaving and restores on return', async () => {
    const { rerender } = renderPanel({ pageKey: '/p/proj/agents/a1' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })
    expect(screen.getByRole('region', { name: t.filePanel.label })).toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <FilePanelProvider pageKey="/p/proj/agents/a2">
          <Triggers />
          <FilePanel mainWidth={1200} phone={false} />
        </FilePanelProvider>
      </MemoryRouter>,
    )
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()

    rerender(
      <MemoryRouter>
        <FilePanelProvider pageKey="/p/proj/agents/a1">
          <Triggers />
          <FilePanel mainWidth={1200} phone={false} />
        </FilePanelProvider>
      </MemoryRouter>,
    )
    expect(screen.getByRole('region', { name: t.filePanel.label })).toBeInTheDocument()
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

  it('fills the screen on phone and closes on system back (popstate)', async () => {
    renderPanel({ mainWidth: 390, phone: true })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open MD' }))
    })
    const panel = screen.getByRole('region', { name: t.filePanel.label })
    expect(panel).toHaveAttribute('data-layout', 'phone')

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
  })
})
