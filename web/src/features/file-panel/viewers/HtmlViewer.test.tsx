import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ViewerProps } from '../types'
import { testFolder } from '@/test/file-panel'
import { FileBody } from '.'

const { file } = testFolder({})
const props = (more: Partial<ViewerProps> = {}): ViewerProps => ({ file: file('site/page.html'), revision: '1', mode: 'preview', ...more })
const frames = (container: HTMLElement) => [...container.querySelectorAll('iframe')]
const post = (from: HTMLIFrameElement, data: unknown) =>
  act(() => { window.dispatchEvent(new MessageEvent('message', { data, source: from.contentWindow, origin: 'null' })) })
const leave = (url: unknown) => ({ type: 'loop-now:leave', url })

afterEach(() => { vi.useRealTimers() })

describe('a web page', () => {
  it('runs in a sandboxed frame on the raw view, never with the console as its origin', () => {
    const { container } = render(<FileBody {...props({ file: file('site/page.html', '?a=1#part') })} />)
    const [frame] = frames(container)
    expect(frame).toHaveAttribute('src', `${file('site/page.html').rawURL}?a=1#part`)
    expect(frame!.getAttribute('sandbox')!.split(' ').sort()).toEqual(['allow-forms', 'allow-scripts'])
    expect(frame).toHaveAttribute('name', 'loop-now-preview')
    expect(frame).toHaveAccessibleName('page.html')
  })

  it('keeps the old version until the new one has loaded', () => {
    const { container, rerender } = render(<FileBody {...props()} />)
    const [old] = frames(container)
    fireEvent.load(old!)
    rerender(<FileBody {...props({ revision: '2' })} />)
    const [first, next] = frames(container)
    expect(first).toBe(old)
    expect(next).not.toBeVisible()
    fireEvent.load(next!)
    expect(frames(container)).toEqual([next])
    expect(next).toBeVisible()
  })

  it('does not wait for a page that never finishes loading', () => {
    vi.useFakeTimers()
    const { container, rerender } = render(<FileBody {...props()} />)
    fireEvent.load(frames(container)[0]!)
    rerender(<FileBody {...props({ revision: '2' })} />)
    const next = frames(container)[1]!
    act(() => { vi.advanceTimersByTime(3000) })
    expect(frames(container)).toEqual([next])
  })
})

describe('a link to another site', () => {
  it('asks first and shows the whole address; only the button opens it, in the browser', async () => {
    const { container } = render(<FileBody {...props()} />)
    const address = 'https://example.com/a/long/path?with=a&query=1#and-more'
    post(frames(container)[0]!, leave(address))
    const dialog = await screen.findByRole('alertdialog', { name: 'Open example.com?' })
    expect(dialog).toHaveTextContent(address)
    const open = screen.getByRole('link', { name: 'Open in browser' })
    expect(open).toHaveAttribute('href', address)
    expect(open).toHaveAttribute('target', '_blank')
    expect(open).toHaveAttribute('rel', 'noopener noreferrer')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('names a file of the folder that the frame cannot show, and opens it the same way', async () => {
    const { container } = render(<FileBody {...props()} />)
    const address = new URL(file('site/季度 report.pdf').rawURL, window.location.href).href // check-english: zh (a Chinese file name)
    post(frames(container)[0]!, leave(address))
    expect(await screen.findByRole('alertdialog', { name: 'Open 季度 report.pdf?' })).toBeInTheDocument() // check-english: zh (a Chinese file name)
    expect(screen.getByRole('link', { name: 'Open in browser' })).toHaveAttribute('href', address)
  })

  it('writes to a mail address the same way', async () => {
    const { container } = render(<FileBody {...props()} />)
    post(frames(container)[0]!, leave('mailto:ann@example.com?subject=Hi'))
    expect(await screen.findByRole('alertdialog', { name: 'Write to ann@example.com?' })).toBeInTheDocument()
  })

  it.each([
    ['another kind of address', leave('javascript:alert(1)')],
    ['a file', leave('file:///etc/passwd')],
    ['an app', leave('vscode://x')],
    ['no address', leave(7)],
    ['nonsense', leave('::')],
    ['another message', { type: 'other', url: 'https://example.com' }],
    ['nothing', null],
  ])('ignores %s', (_, data) => {
    const { container } = render(<FileBody {...props()} />)
    post(frames(container)[0]!, data)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('ignores messages from anything but its own frame', () => {
    render(<FileBody {...props()} />)
    const other = document.body.appendChild(document.createElement('iframe'))
    post(other, leave('https://example.com/'))
    act(() => { window.dispatchEvent(new MessageEvent('message', { data: leave('https://example.com/'), source: window })) })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    other.remove()
  })

  it('asks again at once when the person follows another link', async () => {
    const { container } = render(<FileBody {...props()} />)
    post(frames(container)[0]!, leave('https://example.com/one'))
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    post(frames(container)[0]!, leave('https://example.org/two'))
    expect(await screen.findByRole('alertdialog', { name: 'Open example.org?' })).toBeInTheDocument()
  })

  it('asks one question at a time, and a page that keeps asking gets no new one right after an answer', async () => {
    const { container } = render(<FileBody {...props()} />)
    const [frame] = frames(container)
    for (let i = 0; i < 50; i++) post(frame!, leave(`https://example.com/${i}`))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('https://example.com/0')
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    post(frame!, leave('https://example.com/again'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('a page that sends its frame to another site', () => {
  // What Chrome does: the console's policy stops it, says so on the console's document, and the frame loads an error page.
  const stopped = (frame: HTMLIFrameElement, uri: string) => {
    act(() => {
      document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'frame-src', blockedURI: uri }))
    })
    fireEvent.load(frame)
  }

  it('is replaced by a note with the site, and shown again when the person asks', async () => {
    const { container } = render(<FileBody {...props()} />)
    fireEvent.load(frames(container)[0]!)
    stopped(frames(container)[0]!, 'https://example.com')
    expect(frames(container)).toEqual([])
    expect(screen.getByText('This page tried to go to https://example.com, which is not shown here.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show the page again' }))
    expect(frames(container)).toHaveLength(1)
  })

  it('is shown again when the file changes', () => {
    const { container, rerender } = render(<FileBody {...props()} />)
    stopped(frames(container)[0]!, 'https://example.com')
    rerender(<FileBody {...props({ revision: '2' })} />)
    expect(frames(container)).toHaveLength(1)
  })

  it('does not take a page that moves to another page of its folder for one', () => {
    const { container } = render(<FileBody {...props()} />)
    fireEvent.load(frames(container)[0]!)
    fireEvent.load(frames(container)[0]!)
    expect(frames(container)).toHaveLength(1)
  })
})
