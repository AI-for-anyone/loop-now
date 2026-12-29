import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSkin, setThemeMode } from '@/theme/store'
import { Markdown } from './Markdown'
import { renderMermaid, type MermaidDrawing } from './mermaid-renderer'
vi.mock('./mermaid-renderer', () => ({ renderMermaid: vi.fn() }))
const draw = vi.mocked(renderMermaid)
const source = 'flowchart LR\n A-->B\n'
const fence = (code = source) => '```mermaid\n' + code + '```'
const svg = '<svg role="img" aria-label="Test diagram"><text>Done</text></svg>'
const drawing = (extra: Partial<MermaidDrawing> = {}): MermaidDrawing => ({ svg, width: 320, height: 160, ...extra })
beforeEach(() => { vi.useFakeTimers(); draw.mockReset() })
afterEach(() => vi.useRealTimers())
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(310) })
const realTimers = () => { vi.useRealTimers(); return userEvent.setup() }

it('draws each diagram in its own card named by its kind; flowcharts show their counts, the word mermaid is gone', async () => {
  draw.mockResolvedValueOnce(drawing({ boxes: 2, lines: 1 })).mockResolvedValueOnce(drawing())
  render(<Markdown text={fence() + '\n\n' + fence('sequenceDiagram\n A->>B: Hi\n')} />)
  await settle()
  expect(screen.getAllByRole('img', { name: 'Test diagram' })).toHaveLength(2)
  expect(draw.mock.calls.map(call => call[0])).toEqual([source, 'sequenceDiagram\n A->>B: Hi\n'])
  const flow = screen.getByRole('region', { name: 'Flowchart' })
  expect(within(flow).getByText('Flowchart')).toBeVisible()
  expect(within(flow).getByText('2 boxes · 1 line')).toBeVisible()
  const sequence = screen.getByRole('region', { name: 'Sequence diagram' })
  expect(within(sequence).getByText('Sequence diagram')).toBeVisible()
  expect(within(sequence).queryByText(/box/)).toBeNull()
  for (const card of [flow, sequence]) {
    for (const name of ['Source', 'Copy', 'Enlarge']) expect(within(card).getByRole('button', { name })).toBeVisible()
  }
  expect(screen.queryByText(/mermaid/i)).toBeNull()
})

it('Source swaps the drawing for the source code in place and back; Copy copies the original source', async () => {
  draw.mockResolvedValue(drawing())
  const { container } = render(<Markdown text={fence()} />)
  await settle()
  const user = realTimers()
  await user.click(screen.getByRole('button', { name: 'Source' }))
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.querySelector('code.language-mermaid')).toHaveTextContent('flowchart LR A-->B')
  expect(screen.getByRole('button', { name: 'Enlarge' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Diagram' }))
  expect(screen.getByRole('img', { name: 'Test diagram' })).toBeVisible()
  expect(container.querySelector('code.language-mermaid')).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Copy' }))
  await expect(navigator.clipboard.readText()).resolves.toBe(source)
  // The page redraws after the clipboard has the text, not in the same moment.
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
})

it('draws at its natural size and never wider; a wide diagram shrinks to 70% at most, then scrolls sideways', async () => {
  draw.mockResolvedValue(drawing({ width: 712, height: 400 }))
  const { container } = render(<Markdown text={fence()} />)
  await settle()
  const box = container.querySelector<HTMLElement>('[data-mermaid-diagram]')!
  expect(box).toContainElement(screen.getByRole('img', { name: 'Test diagram' }))
  expect(box.style.maxWidth).toBe('712px')
  expect(box.style.minWidth).toBe('498.4px')
  expect(box.style.width).toBe('100%')
  expect(box.parentElement).toHaveClass('overflow-x-auto')
})

it('Enlarge opens the diagram over the window at 100% or more; buttons, keys, wheel and drag zoom and pan; Esc or the close button closes and focus returns', async () => {
  draw.mockResolvedValue(drawing())
  render(<Markdown text={fence()} />)
  await settle()
  const user = realTimers()
  const enlarge = screen.getByRole('button', { name: 'Enlarge' })
  await user.click(enlarge)
  let dialog = screen.getByRole('dialog', { name: 'Flowchart' })
  expect(within(dialog).getByRole('img', { name: 'Test diagram' })).toBeVisible()
  expect(dialog.querySelector('[data-mermaid-viewport]')).toHaveFocus()
  const level = within(dialog).getByRole('status')
  expect(level).toHaveTextContent('100%')
  await user.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
  expect(level).toHaveTextContent('125%')
  await user.click(within(dialog).getByRole('button', { name: 'Zoom out' }))
  await user.click(within(dialog).getByRole('button', { name: 'Zoom out' }))
  expect(level).toHaveTextContent('80%')
  await user.click(within(dialog).getByRole('button', { name: 'Fit to window' }))
  expect(level).toHaveTextContent('100%')

  const viewport = dialog.querySelector<HTMLElement>('[data-mermaid-viewport]')!
  const stage = dialog.querySelector<HTMLElement>('[data-mermaid-stage]')!
  expect(stage.style.width).toBe('320px')
  expect(stage.style.height).toBe('160px')
  fireEvent.wheel(viewport, { deltaY: -100, clientX: 0, clientY: 0 })
  expect(level).not.toHaveTextContent('100%')
  const zoomed = stage.style.transform
  fireEvent.pointerDown(viewport, { pointerId: 1, button: 0, clientX: 10, clientY: 10 })
  fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 60, clientY: 40 })
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 60, clientY: 40 })
  expect(stage.style.transform).not.toBe(zoomed)
  expect(stage.style.transform).toMatch(/^translate\(\S+px, \S+px\) scale\(\S+\)$/)

  viewport.focus()
  await user.keyboard('0')
  expect(level).toHaveTextContent('100%')
  await user.keyboard('+')
  expect(level).toHaveTextContent('125%')
  await user.keyboard('-')
  expect(level).toHaveTextContent('100%')
  const placed = stage.style.transform
  await user.keyboard('{ArrowRight}')
  expect(stage.style.transform).not.toBe(placed)

  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(enlarge).toHaveFocus()

  await user.click(enlarge)
  dialog = screen.getByRole('dialog', { name: 'Flowchart' })
  await user.click(within(dialog).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(enlarge).toHaveFocus()
})

it('on error keeps the copyable source in the card and the rest of the message', async () => {
  draw.mockRejectedValue(new Error('parse error'))
  render(<Markdown text={'Text before\n\n' + fence() + '\n\nText after'} />)
  await settle()
  const card = screen.getByRole('region', { name: 'Flowchart' })
  expect(within(card).getByText('Couldn\'t draw the diagram; showing the source')).toBeVisible()
  expect(within(card).queryByRole('button', { name: 'Source' })).toBeNull()
  expect(within(card).queryByRole('button', { name: 'Enlarge' })).toBeNull()
  expect(screen.getByText('Text before')).toBeVisible(); expect(screen.getByText('Text after')).toBeVisible()
  const user = realTimers()
  await user.click(within(card).getByRole('button', { name: 'Copy' }))
  await expect(navigator.clipboard.readText()).resolves.toBe(source)
})

it('while streaming an unclosed block shows only the source, draws once closed, other bytes do not redraw', async () => {
  draw.mockResolvedValue(drawing())
  const { rerender } = render(<Markdown cursor text={'```mermaid\nflowchart LR\n A-->'} />)
  await settle(); expect(draw).not.toHaveBeenCalled()
  expect(screen.getByText('Diagram still streaming; waiting for the code block to finish')).toBeVisible()
  expect(screen.getByRole('region', { name: 'Flowchart' })).toBeVisible()
  rerender(<Markdown cursor text={fence()} />)
  await settle(); expect(draw).toHaveBeenCalledTimes(1); expect(screen.getByRole('img')).toBeVisible()
  rerender(<Markdown cursor text={fence() + '\n\nThe body keeps streaming'} />)
  await settle(); expect(draw).toHaveBeenCalledTimes(1)
})

it('merges quick changes, a late request cannot overwrite the newer source, a failure leaves no old diagram', async () => {
  let resolveOld!: (value: MermaidDrawing) => void
  draw.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  const { rerender, container } = render(<Markdown text={fence()} />)
  await settle()
  rerender(<Markdown text={fence('flowchart LR\n B-->C\n')} />)
  rerender(<Markdown text={fence('flowchart LR\n C-->D\n')} />)
  draw.mockRejectedValueOnce(new Error('invalid')); await settle()
  expect(draw).toHaveBeenCalledTimes(2)
  await act(async () => resolveOld(drawing()))
  expect(container.querySelector('svg')).toBeNull()
  expect(screen.getByText('Couldn\'t draw the diagram; showing the source')).toBeVisible()
})

it('a changed source hides the old diagram at once, results after unmount do not reach the DOM', async () => {
  draw.mockResolvedValueOnce(drawing())
  const { rerender, container, unmount } = render(<Markdown text={fence()} />)
  await settle(); expect(container.querySelector('svg')).not.toBeNull()
  let resolveLater!: (value: MermaidDrawing) => void
  draw.mockImplementationOnce(() => new Promise(resolve => { resolveLater = resolve }))
  rerender(<Markdown text={fence('flowchart LR\n C-->D\n')} />)
  expect(container.querySelector('svg')).toBeNull(); await settle(); unmount()
  await act(async () => resolveLater(drawing())); expect(container).toBeEmptyDOMElement()
})

it('re-renders live when theme mode or skin switches', async () => {
  draw.mockResolvedValue(drawing())
  render(<Markdown text={fence()} />)
  await settle()
  expect(draw).toHaveBeenLastCalledWith(source, { skin: 'mono', resolvedTheme: 'light' })

  act(() => setThemeMode('dark'))
  await settle()
  expect(draw).toHaveBeenLastCalledWith(source, { skin: 'mono', resolvedTheme: 'dark' })

  act(() => setSkin('plate'))
  await settle()
  expect(draw).toHaveBeenLastCalledWith(source, { skin: 'plate', resolvedTheme: 'light' })
})
