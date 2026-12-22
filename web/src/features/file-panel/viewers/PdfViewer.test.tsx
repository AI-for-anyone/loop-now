import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { testFolder } from '@/test/file-panel'
import { FileBody } from '.'
import type { OpenPdfOptions, PdfView } from './pdf-view'

// pdf.js draws on a canvas, which the test page does not have: here it is a list of calls. What it draws was looked at in a real browser.
const pdf = vi.hoisted(() => ({ opened: [] as { host: HTMLElement; text: string; options: OpenPdfOptions; view: PdfView; answer: (error?: unknown) => void }[] }))

vi.mock('./pdf-view', () => ({
  isLocked: (error: unknown) => error === 'locked',
  openPdf: (host: HTMLElement, bytes: ArrayBuffer, options: OpenPdfOptions) =>
    new Promise<PdfView>((resolve, reject) => {
      let place = { page: 1, scale: 0.75, fit: true }
      const set = (change: Partial<typeof place>) => {
        place = { ...place, ...change }
        options.onPlace(place)
      }
      const view: PdfView = {
        pages: 12,
        place: () => place,
        goTo: vi.fn((page: number) => set({ page })),
        goToLink: vi.fn(),
        zoom: vi.fn((step: 1 | -1) => set({ scale: place.scale + step / 4, fit: false })),
        fitWidth: vi.fn(() => set({ scale: 0.75, fit: true })),
        reveal: vi.fn(),
        destroy: vi.fn(),
      }
      pdf.opened.push({ host, text: new TextDecoder().decode(bytes), options, view, answer: (error) => (error === undefined ? resolve(view) : reject(error)) })
    }),
}))

beforeEach(() => {
  pdf.opened.length = 0
})

const answer = (index: number, error?: unknown) => act(async () => pdf.opened[index]!.answer(error))

async function open(suffix = '') {
  const { file, files } = testFolder({ 'report.pdf': 'version 1' })
  const element = (revision: string, link = suffix) => (
    <MemoryRouter>
      <FileBody file={file('report.pdf', link)} revision={revision} mode="preview" />
    </MemoryRouter>
  )
  const { rerender, unmount } = render(element('1'))
  await waitFor(() => expect(pdf.opened).toHaveLength(1))
  return {
    files,
    unmount,
    follow: (link: string) => rerender(element('1', link)),
    change: (revision: string, text: string) => {
      files['report.pdf'] = text
      rerender(element(revision))
    },
  }
}

describe('PdfViewer', () => {
  it('shows a PDF when its first page is drawn, with its page number, its number of pages and its size', async () => {
    await open()
    expect(screen.queryByRole('group', { name: 'PDF page and zoom' })).toBeNull()
    await answer(0)
    expect(pdf.opened[0]!.view.reveal).toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'PDF page and zoom' })).toHaveTextContent('/ 12')
    expect(screen.getByRole('textbox', { name: 'Page' })).toHaveValue('1')
    expect(screen.getByText('75%')).toBeInTheDocument()
  })

  it('goes to the page that is typed, and back to the real number when that is no page', async () => {
    await open()
    await answer(0)
    const { view } = pdf.opened[0]!
    const box = screen.getByRole('textbox', { name: 'Page' })
    fireEvent.change(box, { target: { value: '7' } })
    expect(view.goTo).not.toHaveBeenCalled()
    fireEvent.submit(box)
    expect(view.goTo).toHaveBeenCalledWith(7)
    expect(box).toHaveValue('7')
    fireEvent.change(box, { target: { value: '99' } })
    fireEvent.blur(box)
    expect(view.goTo).toHaveBeenLastCalledWith(12)
    fireEvent.change(box, { target: { value: 'x' } })
    fireEvent.blur(box)
    expect(view.goTo).toHaveBeenCalledTimes(2)
    expect(box).toHaveValue('12')
  })

  it('follows the page the person scrolls to', async () => {
    await open()
    await answer(0)
    act(() => pdf.opened[0]!.options.onPlace({ page: 4, scale: 0.75, fit: true }))
    expect(screen.getByRole('textbox', { name: 'Page' })).toHaveValue('4')
  })

  it('zooms in and out, and back to the width of the panel', async () => {
    await open()
    await answer(0)
    const { view } = pdf.opened[0]!
    const fit = screen.getByRole('button', { name: 'Fit width' })
    expect(fit).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(view.zoom).toHaveBeenLastCalledWith(1)
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect(fit).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(view.zoom).toHaveBeenLastCalledWith(-1)
    fireEvent.click(fit)
    expect(view.fitWidth).toHaveBeenCalled()
    expect(fit).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps the old version until the new one is drawn at the same place', async () => {
    const { change } = await open()
    await answer(0)
    const old = pdf.opened[0]!.view
    change('2', 'version 2')
    await waitFor(() => expect(pdf.opened).toHaveLength(2))
    expect(pdf.opened[1]!.text).toBe('version 2')
    expect(pdf.opened[1]!.options.like).toBe(old)
    expect(old.destroy).not.toHaveBeenCalled()
    await answer(1)
    expect(pdf.opened[1]!.view.reveal).toHaveBeenCalled()
    expect(old.destroy).toHaveBeenCalled()
  })

  it('opens one version at a time, and the last one in the end', async () => {
    const { change } = await open()
    change('2', 'version 2')
    change('3', 'version 3')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(pdf.opened).toHaveLength(1)
    await answer(0)
    await waitFor(() => expect(pdf.opened.at(-1)!.text).toBe('version 3'))
    expect(pdf.opened.length).toBeLessThanOrEqual(3)
  })

  it('says that a damaged file cannot be opened, and shows it as soon as a version can be', async () => {
    const { change } = await open()
    await answer(0, new Error('Invalid PDF structure.'))
    expect(screen.getByRole('note')).toHaveTextContent("This PDF can't be opened. The file may be damaged.")
    change('2', 'version 2')
    await waitFor(() => expect(pdf.opened).toHaveLength(2))
    await answer(1)
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Page' })).toBeInTheDocument()
  })

  it('says that a PDF has a password', async () => {
    await open()
    await answer(0, 'locked')
    expect(screen.getByRole('note')).toHaveTextContent('This PDF has a password. Open it in the browser.')
  })

  it('keeps showing the version before a damaged one, and says so', async () => {
    const { change } = await open()
    await answer(0)
    change('2', 'half a file')
    await waitFor(() => expect(pdf.opened).toHaveLength(2))
    await answer(1, new Error('Invalid PDF structure.'))
    expect(screen.getByRole('note')).toHaveTextContent("The new version of this PDF can't be opened. This is the version before it.")
    expect(pdf.opened[0]!.view.destroy).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Page' })).toBeInTheDocument()
  })

  it('goes to the page a link names, also when the file is open already', async () => {
    const { follow } = await open('#page=3')
    expect(pdf.opened[0]!.options.link).toBe('page=3')
    await answer(0)
    follow('#page=5')
    expect(pdf.opened[0]!.view.goToLink).toHaveBeenCalledWith('page=5')
    expect(pdf.opened).toHaveLength(1)
  })

  it('stops the loading and lets the document go when the panel closes', async () => {
    const { unmount } = await open()
    await answer(0)
    unmount()
    expect(pdf.opened[0]!.options.signal.aborted).toBe(true)
    expect(pdf.opened[0]!.view.destroy).toHaveBeenCalled()
  })
})
