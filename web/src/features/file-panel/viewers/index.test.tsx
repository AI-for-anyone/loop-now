import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { server } from '@/test/server'
import type { ViewerProps } from '../types'
import { testFolder } from '@/test/file-panel'
import { FileBody } from '.'

const view = (props: ViewerProps) => (
  <MemoryRouter>
    <FileBody {...props} />
  </MemoryRouter>
)
const code = (container: HTMLElement) => container.querySelector('.code-view code')?.textContent

describe('FileBody', () => {
  it('marks its root with the kind of the file', () => {
    const { file } = testFolder({ 'sales.csv': 'a,b\n' })
    const { container } = render(view({ file: file('sales.csv'), revision: '1', mode: 'preview' }))
    expect(container.firstElementChild).toHaveAttribute('data-file-body', 'csv')
  })

  it('shows code with line numbers and colors', async () => {
    const { file } = testFolder({ 'main.go': 'package main\n\nfunc main() {}\n' })
    const { container } = render(view({ file: file('main.go'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(code(container)).toBe('package main\n\nfunc main() {}\n'))
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('package')
    expect(container.querySelector('.code-view [aria-hidden]')!.textContent).toBe('1\n2\n3')
  })

  it('keeps the old content until the new version is there, in the same scroll area', async () => {
    const { file, files } = testFolder({ 'run.log': 'one\n' })
    const { container, rerender } = render(view({ file: file('run.log'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(code(container)).toBe('one\n'))
    const area = container.querySelector('.code-view')
    files['run.log'] = 'one\ntwo\n'
    rerender(view({ file: file('run.log'), revision: '2', mode: 'preview' }))
    expect(code(container)).toBe('one\n')
    await waitFor(() => expect(code(container)).toBe('one\ntwo\n'))
    expect(container.querySelector('.code-view')).toBe(area)
  })

  it('keeps the last content when the file cannot be read any more', async () => {
    const { file, files, requests } = testFolder({ 'run.log': 'one\n' })
    const { container, rerender } = render(view({ file: file('run.log'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(code(container)).toBe('one\n'))
    delete files['run.log']
    rerender(view({ file: file('run.log'), revision: '2', mode: 'preview' }))
    await waitFor(() => expect(requests).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(code(container)).toBe('one\n')
  })

  it('does not start over for every version of a file that is being written: one load at a time, the last version wins', async () => {
    const { file } = testFolder({})
    const answers: (() => void)[] = []
    server.use(http.get(file('run.log').rawURL, () => new Promise<Response>((resolve) => {
      const version = answers.length + 1
      answers.push(() => resolve(new HttpResponse(`version ${version}`)))
    })))
    const { container, rerender } = render(view({ file: file('run.log'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(answers).toHaveLength(1))
    rerender(view({ file: file('run.log'), revision: '2', mode: 'preview' }))
    rerender(view({ file: file('run.log'), revision: '3', mode: 'preview' }))
    answers[0]!()
    await waitFor(() => expect(code(container)).toBe('version 1'))
    await waitFor(() => expect(answers).toHaveLength(2))
    answers[1]!()
    await waitFor(() => expect(code(container)).toBe('version 2'))
    expect(answers).toHaveLength(2)
  })

  it('never shows one file under the name of another', async () => {
    const { file } = testFolder({ 'a.txt': 'text of a', 'b.txt': 'text of b' })
    const { container, rerender } = render(view({ file: file('a.txt'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(code(container)).toBe('text of a'))
    rerender(view({ file: file('b.txt'), revision: '1', mode: 'preview' }))
    expect(code(container)).toBeUndefined()
    await waitFor(() => expect(code(container)).toBe('text of b'))
  })

  it('says so when a file cannot be read, is no text, or is empty', async () => {
    const { file } = testFolder({ 'bin.txt': new Uint8Array([0, 1, 2]), 'empty.txt': '' })
    for (const [path, note] of [['gone.txt', "This file can't be read right now."], ['bin.txt', "This file isn't text, so it can't be shown here."], ['empty.txt', 'This file is empty.']]) {
      const { unmount } = render(view({ file: file(path!), revision: '1', mode: 'preview' }))
      expect(await screen.findByText(note!)).toBeInTheDocument()
      unmount()
    }
  })

  it('shows a picture, and the new one once it has loaded', async () => {
    const { file, files, requests } = testFolder({ 'shot.png': new Uint8Array([1, 2, 3]) })
    const { rerender } = render(view({ file: file('shot.png'), revision: '1', mode: 'preview' }))
    const first = (await screen.findByRole('img', { name: 'shot.png' })).getAttribute('src')!
    expect(first).toMatch(/^(data:image\/png|blob:)/)
    files['shot.png'] = new Uint8Array([4, 5, 6])
    rerender(view({ file: file('shot.png'), revision: '2', mode: 'preview' }))
    expect(screen.getByRole('img', { name: 'shot.png' })).toHaveAttribute('src', first)
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot.png' }).getAttribute('src')).not.toBe(first))
    expect(requests).toEqual(['GET raw shot.png', 'GET raw shot.png'])
    fireEvent.error(screen.getByRole('img', { name: 'shot.png' }))
    expect(screen.getByText("This picture can't be shown.")).toBeInTheDocument()
  })

  it('plays video and audio from the raw view, never by itself, and loads a changed file again', () => {
    const { file, requests } = testFolder({})
    const { container, rerender } = render(view({ file: file('clip.mp4'), revision: '1', mode: 'preview' }))
    const video = container.querySelector('video')!
    expect(video).toHaveAttribute('src', `${file('clip.mp4').rawURL}#t=0.001`)
    expect(video).toHaveAttribute('controls')
    expect(video.autoplay).toBe(false)
    rerender(view({ file: file('clip.mp4'), revision: '2', mode: 'preview' }))
    expect(container.querySelector('video')).not.toBe(video)
    fireEvent.error(container.querySelector('video')!)
    expect(screen.getByText("This file can't be played here.")).toBeInTheDocument()

    rerender(view({ file: file('song.mp3'), revision: '1', mode: 'preview' }))
    expect(container.querySelector('audio')).toHaveAttribute('src', file('song.mp3').rawURL)
    expect(requests).toEqual([])
  })

  it('shows the source of a page and of a table', async () => {
    const { file } = testFolder({ 'page.html': '<h1>Hi</h1>', 'data.csv': 'a;b\n' })
    const { container, rerender } = render(view({ file: file('page.html'), revision: '1', mode: 'source' }))
    await waitFor(() => expect(code(container)).toBe('<h1>Hi</h1>'))
    expect(container.querySelector('iframe')).toBeNull()
    rerender(view({ file: file('data.csv'), revision: '1', mode: 'source' }))
    await waitFor(() => expect(code(container)).toBe('a;b\n'))
  })

  it('reads the file as it is now, not a copy the browser kept', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const { file } = testFolder({ 'a.txt': 'x' })
    const { container } = render(view({ file: file('a.txt'), revision: '1', mode: 'preview' }))
    await waitFor(() => expect(code(container)).toBe('x'))
    expect(fetched.mock.calls[0]![1]).toMatchObject({ cache: 'no-cache' })
  })
})
