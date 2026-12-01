import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserChatBubble } from './ChatBubble'

// The user bubble is shared by Agent chat and task node chat, capped at 82% of the centered conversation column.
describe('User bubble', () => {
  it('is capped at 82% of the conversation column by default and with wide', () => {
    const { rerender } = render(<UserChatBubble text="Can you take a look" time="09:14" />)
    expect(screen.getByText('Can you take a look').closest('[data-user-bubble]')).toHaveClass('max-w-[82%]')
    rerender(<UserChatBubble wide text="Can you take a look" time="09:14" />)
    expect(screen.getByText('Can you take a look').closest('[data-user-bubble]')).toHaveClass('max-w-[82%]')
  })
})

// jsdom has no layout: the tests give the text its rendered height in lines of the bubble's line height (16px × 1.7), and a range
// of the text its bottom by the lines it spans (one per line break, a trailing break staying on its line, as in Chrome), and
// trigger size changes themselves.
const LINE = 27.2
const layout = { text: 0 }
function lines(text: number) {
  layout.text = text * LINE
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly targets = new Set<Element>()
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }
  observe(target: Element) {
    this.targets.add(target)
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  static resizeAll() {
    for (const observer of FakeResizeObserver.instances) if (observer.targets.size) observer.callback([], observer as unknown as ResizeObserver)
  }
}

beforeEach(() => {
  lines(0)
  FakeResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-fold-text') ? layout.text : 0
  })
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
    const spanned = this.toString().replace(/\n$/u, '').split('\n').length
    return new DOMRect(0, 0, 100, spanned * LINE - 3)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const logOf = (count: number) => Array.from({ length: count }, (_, i) => `#${i + 1} Pulling fs layer`).join('\n')
const bubbleOf = (text: string) => screen.getByText((_, element) => element?.hasAttribute('data-user-bubble') === true && element.textContent === text)
const rest = () => document.querySelector<HTMLElement>('[data-fold-rest]')!
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

describe('Long user message fold', () => {
  it('a short message is shown whole, with no button', () => {
    lines(3)
    render(<UserChatBubble foldKey="short" text={logOf(3)} time="09:14" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(rest()).not.toHaveAttribute('hidden')
    expect(rest()).toBeEmptyDOMElement()
    expect(document.querySelector('[data-fold-fade]')).toBeNull()
  })

  it('a message taller than 12 lines shows its first 8 lines with a fade; the rest is hidden until found, and the button names all its lines', () => {
    lines(300)
    const text = logOf(300)
    render(<UserChatBubble foldKey="log" text={text} time="09:14" />)
    const button = screen.getByRole('button', { name: 'Show more (300 lines)' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    const region = document.getElementById(button.getAttribute('aria-controls')!)
    expect(region).toHaveAttribute('data-fold-region')
    expect(region).toHaveStyle({ maxHeight: `${8 * LINE}px` })
    // The text is cut where line 9 starts; the part after it is in the page, hidden until the browser's find reaches it.
    expect(rest()).toHaveAttribute('hidden', 'until-found')
    expect(rest()).toHaveClass('block')
    expect(rest().textContent!.startsWith('#9 Pulling fs layer')).toBe(true)
    expect(rest().previousSibling?.textContent).toBe(`${logOf(8)}\n`)
    expect(document.querySelector('[data-fold-fade]')).toHaveAttribute('aria-hidden', 'true')
    // The button's words are not part of the message text.
    expect(bubbleOf(text)).toBeInTheDocument()
  })

  it.each([9, 11, 12])('a message just over the 8 lines shown (%i lines) is not folded', (count) => {
    lines(count)
    render(<UserChatBubble foldKey={`near-${count}`} text={logOf(count)} time="09:14" />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('13 lines fold', () => {
    lines(13)
    render(<UserChatBubble foldKey="thirteen" text={logOf(13)} time="09:14" />)
    expect(screen.getByRole('button', { name: 'Show more (13 lines)' })).toBeInTheDocument()
  })

  it('a long paragraph without line breaks folds by its wrapped lines', () => {
    lines(40)
    render(<UserChatBubble foldKey="paragraph" text={'word '.repeat(2000)} time="09:14" />)
    expect(screen.getByRole('button', { name: 'Show more (40 lines)' })).toBeInTheDocument()
  })

  it('the button opens and closes the whole text, and says so to screen readers', () => {
    lines(300)
    render(<UserChatBubble foldKey="toggle" text={logOf(300)} time="09:14" />)
    fireEvent.click(screen.getByRole('button', { name: 'Show more (300 lines)' }))
    const less = screen.getByRole('button', { name: 'Show less' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    const region = document.getElementById(less.getAttribute('aria-controls')!)
    expect(region).not.toHaveStyle({ maxHeight: `${8 * LINE}px` })
    expect(rest()).not.toHaveAttribute('hidden')
    expect(rest()).not.toHaveClass('block')
    expect(document.querySelector('[data-fold-fade]')).toBeNull()
    fireEvent.click(less)
    expect(screen.getByRole('button', { name: 'Show more (300 lines)' })).toHaveAttribute('aria-expanded', 'false')
    expect(rest()).toHaveAttribute('hidden', 'until-found')
  })

  it('opens when the browser finds a match in the hidden part (beforematch)', () => {
    lines(300)
    render(<UserChatBubble foldKey="find" text={logOf(300)} time="09:14" />)
    act(() => {
      rest().dispatchEvent(new Event('beforematch'))
    })
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    expect(rest()).not.toHaveAttribute('hidden')
  })

  it('a copied selection takes the hidden part too: it is laid out again for the copy and folds back in the next frame', async () => {
    lines(300)
    render(<UserChatBubble foldKey="copy" text={logOf(300)} time="09:14" />)
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('[data-user-bubble]')!)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('copy', { bubbles: true }))
    expect(rest()).not.toHaveAttribute('hidden')
    expect(rest().style.display).toBe('inline')
    await nextFrame()
    expect(rest()).toHaveAttribute('hidden', 'until-found')
    expect(rest().style.display).toBe('')
    document.getSelection()!.removeAllRanges()
  })

  it('a copied selection that does not reach the hidden part leaves it folded', () => {
    lines(300)
    render(<UserChatBubble foldKey="copy-head" text={logOf(300)} time="09:14" />)
    const head = rest().previousSibling!
    const range = document.createRange()
    range.setStart(head, 0)
    range.setEnd(head, 5)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('copy', { bubbles: true }))
    expect(rest()).toHaveAttribute('hidden', 'until-found')
    document.getSelection()!.removeAllRanges()
  })

  it('an opened message stays open across re-renders and when its bubble is mounted again while the page lives', () => {
    lines(300)
    const { rerender, unmount } = render(<UserChatBubble foldKey="kept" text={logOf(300)} time="09:14" />)
    fireEvent.click(screen.getByRole('button', { name: 'Show more (300 lines)' }))
    rerender(<UserChatBubble foldKey="kept" text={logOf(300)} time="09:15" />)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    unmount()
    const again = render(<UserChatBubble foldKey="kept" text={logOf(300)} time="09:14" />)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    again.unmount()
    // Another message is folded by default.
    render(<UserChatBubble foldKey="other" text={logOf(300)} time="09:14" />)
    expect(screen.getByRole('button', { name: 'Show more (300 lines)' })).toBeInTheDocument()
  })

  it('is measured again when its size changes: a narrower column wraps more lines', () => {
    lines(10)
    render(<UserChatBubble foldKey="narrow" text={'word '.repeat(300)} time="09:14" />)
    expect(screen.queryByRole('button')).toBeNull()
    lines(20)
    act(() => FakeResizeObserver.resizeAll())
    expect(screen.getByRole('button', { name: 'Show more (20 lines)' })).toBeInTheDocument()
    lines(10)
    act(() => FakeResizeObserver.resizeAll())
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('images do not decide the fold; when the text folds, the images after it fold with it', () => {
    lines(2)
    const { unmount } = render(<UserChatBubble foldKey="images-short" text="Here are the screenshots" time="09:14" images={<ul aria-label="Images" />} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('list', { name: 'Images' })).toBeVisible()
    unmount()
    lines(300)
    render(<UserChatBubble foldKey="images-long" text={logOf(300)} time="09:14" images={<ul aria-label="Images" />} />)
    expect(document.querySelector('[data-fold-images]')).toHaveAttribute('hidden')
    fireEvent.click(screen.getByRole('button', { name: 'Show more (300 lines)' }))
    expect(document.querySelector('[data-fold-images]')).not.toHaveAttribute('hidden')
  })

  it('takes the interrupt fill for its fade', () => {
    lines(300)
    render(<UserChatBubble foldKey="pink" interrupted text={logOf(300)} time="09:14" />)
    expect(document.querySelector('[data-user-bubble]')!.className).toContain('[--fold-bg:var(--tint-pink-2)]')
  })
})
