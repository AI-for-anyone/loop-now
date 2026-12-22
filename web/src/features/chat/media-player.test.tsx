import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { OpenFileContext } from '@/features/file-panel/open-file'
import { apiUrl } from '@/test/api'
import { server } from '@/test/server'
import type { ReplyFolderContext } from './local-images'
import { Markdown } from './Markdown'

const ROOT = '/var/work/agents/a1/workspace'
const MB = 1024 * 1024

function makeFolder(overrides: Partial<ReplyFolderContext> = {}): ReplyFolderContext {
  return {
    roots: [ROOT],
    rootsReady: true,
    contentURL: (rel) => apiUrl(`/agents/a1/folder/content?${new URLSearchParams({ path: rel })}`),
    rawURL: (rel) => apiUrl(`/agents/a1/folder/raw/${rel.split('/').map(encodeURIComponent).join('/')}`),
    folderLink: (rel) => `/p/demo/agents/a1/folder?${new URLSearchParams({ path: rel })}`,
    checkDirectory: async () => 'not-dir',
    maxBytes: 20 << 20,
    ...overrides,
  }
}

// HEAD answers for the raw view: sizes of the files that exist (media over the 20 MiB preview limit included), 404 otherwise.
function mockRawFiles(files: Record<string, number>) {
  const headCounts: Record<string, number> = {}
  const gets: string[] = []
  server.use(
    http.head(apiUrl('/agents/a1/folder/raw/*'), ({ request }) => {
      const encoded = new URL(request.url).pathname.split('/folder/raw/')[1] ?? ''
      const rel = encoded.split('/').map(decodeURIComponent).join('/')
      headCounts[rel] = (headCounts[rel] ?? 0) + 1
      const size = files[rel]
      if (size === undefined) return new HttpResponse(null, { status: 404 })
      return new HttpResponse(null, { status: 200, headers: { 'Content-Length': String(size) } })
    }),
    http.get(apiUrl('/agents/a1/folder/*'), ({ request }) => {
      gets.push(new URL(request.url).pathname)
      return new HttpResponse(null, { status: 404 })
    }),
  )
  return { headCounts, gets }
}

// A video's src carries a #t=0.001 media fragment so iPhone Safari (which ignores preload) draws the first frame; the request is
// the same raw view URL.
const firstFrame = (src: string) => `${src}#t=0.001`

function expectQuietPlayer(element: Element | null, src: string) {
  expect(element).not.toBeNull()
  expect(element).toHaveAttribute('src', src)
  expect(element).toHaveAttribute('controls')
  // Only the first frame and duration load; nothing plays (or makes a sound) until the person presses play.
  expect(element).toHaveAttribute('preload', 'metadata')
  expect(element).not.toHaveAttribute('autoplay')
  expect(element).not.toHaveAttribute('loop')
  expect((element as HTMLMediaElement).autoplay).toBe(false)
}

describe('Reply video and audio players', () => {
  it('shows a video embed as a player where the embed stands, with the file name, size, and an Open action', async () => {
    const { gets } = mockRawFiles({ 'out/loop-now-trailer-16x9.mp4': 32 * MB })
    const folder = makeFolder()
    const reply = ['Trailer:', '', '![Trailer](out/loop-now-trailer-16x9.mp4)', '', 'Done.'].join('\n')

    const { container } = render(<Markdown folder={folder} text={reply} />)

    const card = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-md-media-card="out/loop-now-trailer-16x9.mp4"]')
      expect(found).not.toBeNull()
      return found!
    })
    const src = folder.rawURL!('out/loop-now-trailer-16x9.mp4')
    expectQuietPlayer(card.querySelector('video'), firstFrame(src))
    expect(card).toHaveAttribute('data-md-media-kind', 'video')
    expect(card).toHaveTextContent('loop-now-trailer-16x9.mp4')
    expect(card).toHaveTextContent('Video · 32 MB')
    const open = within(card).getByRole('link', { name: 'Open loop-now-trailer-16x9.mp4 in a new tab' })
    expect(open).toHaveAttribute('href', src)
    expect(open).toHaveAttribute('target', '_blank')
    expect(open).toHaveAttribute('rel', 'noopener noreferrer')
    expect(open).toHaveTextContent('Open')

    // In place: inside the embed's paragraph, between the text around it, and not in a file-card strip.
    const paragraphs = [...container.querySelectorAll('p')]
    expect(paragraphs.map((p) => p.textContent?.includes('loop-now-trailer-16x9.mp4'))).toEqual([false, true, false])
    expect(card.closest('[data-md-file-cards-strip]')).toBeNull()
    expect(container.querySelectorAll('video')).toHaveLength(1)
    // The page never downloads the file itself; the player streams it from the raw view.
    expect(gets).toEqual([])
  })

  it('turns the file card of a video or audio file named by a link, inline code, a bare path, or a fenced path into a player card', async () => {
    mockRawFiles({
      'clips/demo.webm': 3 * MB,
      'voice.m4a': 640 * 1024,
      'out/final.mov': 120 * MB,
      'fenced.mp3': 2 * MB,
      'report.pdf': 1024,
    })
    const folder = makeFolder()
    const reply = [
      `Clip: [demo](clips/demo.webm), voice \`voice.m4a\` and ${ROOT}/out/final.mov, plus [the report](report.pdf).`,
      '',
      '```text',
      `${ROOT}/fenced.mp3`,
      '```',
    ].join('\n')

    const { container } = render(<Markdown folder={folder} text={reply} />)

    await waitFor(() => expect(container.querySelectorAll('[data-md-media-card]')).toHaveLength(4))
    const strip = container.querySelector('[data-md-file-cards-strip]')!
    const inStrip = [...strip.querySelectorAll('[data-md-media-card]')].map((c) => c.getAttribute('data-md-media-card'))
    expect(inStrip).toEqual(['clips/demo.webm', 'voice.m4a', 'out/final.mov'])

    const demo = container.querySelector('[data-md-media-card="clips/demo.webm"]')!
    expectQuietPlayer(demo.querySelector('video'), firstFrame(folder.rawURL!('clips/demo.webm')))
    expect(demo).toHaveTextContent('Video · 3 MB')

    // Audio is a compact bar: an <audio> player, no <video>.
    const voice = container.querySelector('[data-md-media-card="voice.m4a"]')!
    expect(voice).toHaveAttribute('data-md-media-kind', 'audio')
    expectQuietPlayer(voice.querySelector('audio'), folder.rawURL!('voice.m4a'))
    expect(voice.querySelector('video')).toBeNull()
    expect(voice).toHaveTextContent('Audio · 640 KB')

    // No size cap for media: a 120 MB video still gets its player.
    expectQuietPlayer(container.querySelector('[data-md-media-card="out/final.mov"] video'), firstFrame(folder.rawURL!('out/final.mov')))

    // A path-only fenced block of an audio file becomes its player card.
    expectQuietPlayer(container.querySelector('[data-md-media-card="fenced.mp3"] audio'), folder.rawURL!('fenced.mp3'))
    expect(container.querySelectorAll('pre')).toHaveLength(0)

    // Other files keep their ordinary card.
    const pdf = container.querySelector('[data-md-file-card="report.pdf"]')!
    expect(pdf).toHaveAttribute('data-md-file-card-kind', 'pdf')
    expect(pdf.querySelector('video, audio')).toBeNull()

    // Inline links to media still open the raw view in a new tab, as before.
    expect(await screen.findByRole('link', { name: 'demo' })).toHaveAttribute('href', folder.rawURL!('clips/demo.webm'))
  })

  it('shows one player per file however many times the reply names or embeds it', async () => {
    const { headCounts } = mockRawFiles({ 'trailer.mp4': 5 * MB, 'song.mp3': MB })
    const folder = makeFolder()
    const reply = [
      `Made \`${ROOT}/trailer.mp4\` and \`song.mp3\`.`,
      '',
      '![Trailer](trailer.mp4)',
      '',
      '- again: trailer.mp4',
      '- and song.mp3',
      '',
      '![Same trailer](trailer.mp4)',
      '',
      '```text',
      `${ROOT}/song.mp3`,
      '```',
    ].join('\n')

    const { container } = render(<Markdown folder={folder} text={reply} />)

    await waitFor(() => expect(container.querySelectorAll('[data-md-media-card]')).toHaveLength(2))
    // Give every probe time to settle so a late second player would show up.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(container.querySelectorAll('video')).toHaveLength(1)
    expect(container.querySelectorAll('audio')).toHaveLength(1)
    // The embed is the trailer's player (not a strip card); the song, only named in text, gets one strip card.
    expect(container.querySelector('[data-md-media-card="trailer.mp4"]')!.closest('[data-md-file-cards-strip]')).toBeNull()
    expect(container.querySelector('[data-md-media-card="song.mp3"]')!.closest('[data-md-file-cards-strip]')).not.toBeNull()
    // The repeated embed is a link to the file.
    expect(await screen.findByRole('link', { name: 'Same trailer' })).toHaveAttribute('href', folder.rawURL!('trailer.mp4'))
    expect(headCounts['trailer.mp4']).toBe(1)
  })

  it('shows the not-found card for a missing media file, embedded or named, and nothing while the reply streams', async () => {
    mockRawFiles({ 'later.mp4': MB })
    const folder = makeFolder()
    const reply = ['![Gone](gone.mp4)', '', `Also [the old take](${ROOT}/old-take.wav).`].join('\n')

    const { container } = render(<Markdown folder={folder} text={reply} />)

    await waitFor(() => expect(container.querySelectorAll('[data-md-file-card-state="missing"]')).toHaveLength(2))
    const gone = container.querySelector('[data-md-file-card="gone.mp4"]')!
    expect(gone).toHaveAttribute('data-md-file-card-kind', 'video')
    expect(gone).toHaveTextContent('No longer in folder')
    expect(container.querySelector('[data-md-file-card="old-take.wav"]')).toHaveAttribute('data-md-file-card-kind', 'audio')
    expect(container.querySelector('video, audio')).toBeNull()

    // While a reply streams, no player (or card) is mounted.
    const streaming = render(<Markdown folder={folder} text={'![Later](later.mp4)\n\nAnd `later.mp4`'} cursor />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(streaming.container.querySelector('[data-md-media-card], [data-md-file-card], video, audio')).toBeNull()
    streaming.rerender(<Markdown folder={folder} text={'![Later](later.mp4)\n\nAnd `later.mp4`'} />)
    await waitFor(() => expect(streaming.container.querySelectorAll('video')).toHaveLength(1))
  })

  it('replaces a video the browser cannot play with a note and keeps the Open action, so no blank box is left', async () => {
    mockRawFiles({ 'hevc.mov': 8 * MB })
    const folder = makeFolder()

    const { container } = render(<Markdown folder={folder} text="![Phone video](hevc.mov)" />)

    const video = await waitFor(() => {
      const found = container.querySelector('[data-md-media-card="hevc.mov"] video')
      expect(found).not.toBeNull()
      return found!
    })
    fireEvent.error(video)

    const card = container.querySelector('[data-md-media-card="hevc.mov"]')!
    expect(card).toHaveAttribute('data-md-media-state', 'error')
    expect(card.querySelector('video')).toBeNull()
    expect(card).toHaveTextContent("This browser can't play it")
    expect(within(card as HTMLElement).getByRole('link', { name: 'Open hevc.mov in a new tab' })).toHaveAttribute('href', folder.rawURL!('hevc.mov'))
  })

  it('Open shows the file in the panel where there is one, and in the browser once this browser failed to play it', async () => {
    mockRawFiles({ 'clip.mp4': 8 * MB })
    const folder = makeFolder()
    const openFile = vi.fn()
    const user = userEvent.setup()
    const { container } = render(
      <OpenFileContext.Provider value={openFile}>
        <Markdown folder={folder} text="![Clip](clip.mp4)" />
      </OpenFileContext.Provider>,
    )

    await user.click(await screen.findByRole('link', { name: 'Open a preview of clip.mp4' }))
    expect(openFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: 'clip.mp4', rawURL: folder.rawURL!('clip.mp4') }))

    fireEvent.error(container.querySelector('video')!)
    await user.click(screen.getByRole('link', { name: 'Open clip.mp4 in a new tab' }))
    expect(openFile).toHaveBeenCalledTimes(1)
  })
})
