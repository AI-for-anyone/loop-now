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

// jsdom has no layout: the tests give the text and the whole content (text and images) their rendered heights, in lines of
// the bubble's line height (16px × 1.7), and trigger size changes themselves.
const LINE = 27.2
const layout = { text: 0, content: 0 }
function lines(text: number, images = 0) {
  layout.text = text * LINE
  layout.content = text * LINE + images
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
    if (this.hasAttribute('data-fold-text')) return layout.text
    if (this.hasAttribute('data-fold-content')) return layout.content
    return 0
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const logOf = (count: number) => Array.from({ length: count }, (_, i) => `#${i + 1} Pulling fs layer`).join('\n')
const bubbleOf = (text: string) => screen.getByText((_, element) => element?.hasAttribute('data-user-bubble') === true && element.textContent === text)

describe('Long user message fold', () => {
  it('a short message is shown whole, with no button', () => {
    lines(3)
    render(<UserChatBubble foldKey="short" text={logOf(3)} time="09:14" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.querySelector('[data-fold-region]')).not.toHaveStyle({ maxHeight: `${8 * LINE}px` })
    expect(document.querySelector('[data-fold-fade]')).toBeNull()
  })

  it('a message taller than 12 lines shows its first 8 lines with a fade, and a button naming all its lines', () => {
    lines(300)
    const text = logOf(300)
    render(<UserChatBubble foldKey="log" text={text} time="09:14" />)
    const button = screen.getByRole('button', { name: 'Show more (300 lines)' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    const region = document.getElementById(button.getAttribute('aria-controls')!)
    expect(region).toHaveAttribute('data-fold-region')
    expect(region).toHaveStyle({ maxHeight: `${8 * LINE}px` })
    expect(region).toHaveClass('overflow-hidden')
    expect(document.querySelector('[data-fold-fade]')).toHaveAttribute('aria-hidden', 'true')
    // The whole text stays in the page (copy, selection, find, screen readers); the button's words are not part of it.
    expect(bubbleOf(text)).toBeInTheDocument()
    expect(region).toHaveTextContent('#300 Pulling fs layer')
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
    expect(region).not.toHaveClass('overflow-hidden')
    expect(region).not.toHaveStyle({ maxHeight: `${8 * LINE}px` })
    expect(document.querySelector('[data-fold-fade]')).toBeNull()
    fireEvent.click(less)
    expect(screen.getByRole('button', { name: 'Show more (300 lines)' })).toHaveAttribute('aria-expanded', 'false')
    expect(region).toHaveStyle({ maxHeight: `${8 * LINE}px` })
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

  it('opens when the browser scrolls the folded text to show a find match there', () => {
    lines(300)
    render(<UserChatBubble foldKey="find" text={logOf(300)} time="09:14" />)
    const region = document.querySelector<HTMLElement>('[data-fold-region]')!
    region.scrollTop = 400
    fireEvent.scroll(region)
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('images that make a short message tall fold it, without a line count', () => {
    lines(2, 500)
    render(<UserChatBubble foldKey="images" text="Here are the screenshots" time="09:14" images={<ul aria-label="Images" />} />)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument()
  })

  it('takes the interrupt fill for its fade', () => {
    lines(300)
    render(<UserChatBubble foldKey="pink" interrupted text={logOf(300)} time="09:14" />)
    expect(document.querySelector('[data-user-bubble]')!.className).toContain('[--fold-bg:var(--tint-pink-2)]')
  })
})
