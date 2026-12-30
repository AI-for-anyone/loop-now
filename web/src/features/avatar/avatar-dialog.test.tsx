import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATARS_STORAGE_KEY } from '@/api/agent-avatars'
import type { Schemas } from '@/api/client'
import { SIDEBAR_EXPANDED_PROJECTS_KEY } from '@/app/sidebar-tree-state'
import { routes } from '@/app/routes'
import { agentFace } from '@/lib/avatar'
import { agentsUrl, apiUrl, defaultProject, errorBody, makeAgent, toListItem } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsComputer, baseHandlers, sidebar } from '@/test/shell'
import type { Picture } from './picture'

// jsdom draws nothing: reading and drawing pictures is tried in a real browser.
const { readPicture } = vi.hoisted(() => ({ readPicture: vi.fn<(blob: Blob) => Promise<Picture>>() }))
vi.mock('./picture', async (original) => ({
  ...(await original<typeof import('./picture')>()),
  readPicture,
  drawCut: () => {},
  cutPicture: async () => new Blob(['square'], { type: 'image/png' }),
}))
const picture = (more: Partial<Picture> = {}): Picture => ({ canvas: document.createElement('canvas'), ratio: 1, transparent: false, ground: 'none', ...more })

const agent = makeAgent({ name: 'Writer' })
const other = makeAgent({ name: 'Editor' })
const LOGO = 'https://example.com/logo.svg'

beforeEach(() => {
  actAsComputer()
  window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([defaultProject.id]))
  readPicture.mockReset().mockImplementation(async () => picture())
})

// A server that keeps the chosen avatars.
function setup(avatars: Schemas['AgentAvatar'][] = [], { silent = false } = {}) {
  const seen = { lists: 0, fetched: [] as string[], put: [] as unknown[] }
  let kept = avatars
  const keep = (avatar: Schemas['AgentAvatar']) => {
    kept = [...kept.filter((a) => a.agentId !== avatar.agentId), ...(avatar.face || avatar.picture ? [avatar] : [])]
    return HttpResponse.json(avatar)
  }
  server.use(
    http.get(agentsUrl, () => HttpResponse.json({ agents: [agent, other].map((a) => toListItem(a)) })),
    ...baseHandlers([agent, other]),
    http.get(apiUrl('/agent-avatars'), () => {
      seen.lists++
      if (silent) return new Promise<never>(() => {})
      return HttpResponse.json({ avatars: kept })
    }),
    http.put(apiUrl('/agents/:agentId/avatar'), async ({ params, request }) => {
      const { face } = (await request.json()) as Schemas['AgentAvatarInput']
      seen.put.push(face)
      return keep({ agentId: String(params.agentId), face, picture: null })
    }),
    http.put(apiUrl('/agents/:agentId/avatar/picture'), ({ params, request }) => {
      seen.put.push(request.headers.get('Content-Type'))
      return keep({ agentId: String(params.agentId), face: null, picture: { version: 'aaaa' } })
    }),
    http.get(apiUrl('/agents/:agentId/avatar/picture'), () => new HttpResponse('old', { headers: { 'Content-Type': 'image/png' } })),
    http.post(apiUrl('/agent-avatars/fetch'), async ({ request }) => {
      seen.fetched.push(((await request.json()) as { url: string }).url)
      return new HttpResponse('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } })
    }),
  )
  return { user: userEvent.setup(), seen, ...renderRoutes(routes, '/skills') }
}

const row = (name = 'Writer') => within(sidebar()).findByRole('link', { name: new RegExp(`^${name}`) })
const drawn = async (name?: string) => {
  const link = await row(name)
  return link.querySelector('[data-agent-picture]')?.getAttribute('src') ?? link.querySelector('[data-agent-face]')?.getAttribute('data-agent-face')
}
const own = ({ kind, color } = agentFace(agent.id)) => `${kind}-${color}`
async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await within(sidebar()).findByRole('button', { name: 'Actions for Writer' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Change avatar' }))
  return screen.findByRole('dialog', { name: 'Change avatar' })
}
const use = () => screen.getByRole('button', { name: 'Use this' })
const back = () => screen.queryByRole('button', { name: 'Back to its own' })

function paste(texts: Record<string, string>, files: File[] = [], target: Element = document.activeElement!) {
  const event = createEvent.paste(target)
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: (type: string) => texts[type] ?? '' } })
  fireEvent(target, event)
}

describe('the avatars that were chosen', () => {
  it('stand in place of the monsters, from one request', async () => {
    const { seen } = setup([
      { agentId: agent.id, face: null, picture: { version: 'abcd' } },
      { agentId: other.id, face: { kind: 'dragon', color: 'violet' }, picture: null },
    ])
    await waitFor(async () => expect(await drawn()).toBe(apiUrl(`/agents/${agent.id}/avatar/picture?v=abcd`)))
    expect(await drawn('Editor')).toBe('dragon-violet')
    expect(seen.lists).toBe(1)
    // A row that is dragged moves as a whole.
    expect((await row()).querySelector('[data-agent-picture]')).toHaveAttribute('draggable', 'false')
  })

  it('are there at once at the next start, before the server answers', async () => {
    window.localStorage.setItem(AVATARS_STORAGE_KEY, JSON.stringify([{ agentId: agent.id, face: null, picture: { version: 'abcd' } }, { agentId: other.id, face: { kind: 'unicorn', color: 'sky' }, picture: null }]))
    setup([], { silent: true })
    expect(await drawn()).toContain('v=abcd')
    // What this version of the console cannot draw is left out.
    expect(await drawn('Editor')).toBe(own(agentFace(other.id)))
  })

  it('are asked for again when the window gets the focus', async () => {
    const { seen } = setup()
    await row()
    await waitFor(() => expect(seen.lists).toBe(1))
    act(() => void window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(seen.lists).toBe(2))
  })

  it('a picture that does not load shows the monster', async () => {
    setup([{ agentId: agent.id, face: null, picture: { version: 'abcd' } }])
    await waitFor(async () => expect(await drawn()).toContain('v=abcd'))
    fireEvent.error((await row()).querySelector('[data-agent-picture]')!)
    expect(await drawn()).toBe(own())
  })
})

describe('the dialog that changes an avatar', () => {
  it('opens with the focus in the address and nothing to apply', async () => {
    const { user } = setup()
    await open(user)
    expect(screen.getByLabelText('Address of a picture on the web')).toHaveFocus()
    expect(use()).toBeDisabled()
    expect(back()).toBeNull()
  })

  it('a pasted address goes into the field and is fetched at once; the picture replaces the monster', async () => {
    const { user, seen } = setup()
    await open(user)
    paste({ 'text/plain': LOGO })
    expect(await screen.findByRole('group', { name: /^Position of the picture/ })).toBeInTheDocument()
    expect(seen.fetched).toEqual([LOGO])
    expect(screen.getByLabelText('Address of a picture on the web')).toHaveValue(LOGO)
    await user.click(use())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(seen.put).toEqual(['image/png'])
    expect(await drawn()).toContain('v=aaaa')
    expect(await within(sidebar()).findByRole('button', { name: 'Actions for Writer' })).toHaveFocus()
  })

  it('takes a pasted picture, a chosen file and a data: address without asking the server', async () => {
    const { user, seen } = setup()
    await open(user)
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    paste({}, [file])
    await waitFor(() => expect(use()).toBeEnabled())
    expect(readPicture).toHaveBeenLastCalledWith(file)
    await user.upload(document.querySelector<HTMLInputElement>('[data-avatar-file]')!, file)
    await waitFor(() => expect(readPicture).toHaveBeenCalledTimes(2))
    paste({ 'text/plain': 'data:image/gif;base64,AAAA' })
    await waitFor(() => expect(readPicture).toHaveBeenCalledTimes(3))
    expect(readPicture.mock.lastCall![0].type).toBe('image/gif')
    expect(seen.fetched).toEqual([])
  })

  it('takes what is dropped anywhere in the window', async () => {
    const { user, seen } = setup()
    await open(user)
    const dataTransfer = { files: [], getData: (type: string) => (type === 'text/html' ? `<img src="${LOGO}">` : '') }
    fireEvent.dragOver(document.body, { dataTransfer })
    expect(screen.getByText('Let go to use it')).toBeInTheDocument()
    expect(fireEvent.drop(document.body, { dataTransfer })).toBe(false)
    await waitFor(() => expect(seen.fetched).toEqual([LOGO]))
  })

  it.each([
    ['not_a_picture', 422, /That's no picture/],
    ['picture_refused', 422, /didn't give the picture/],
    ['picture_unreachable', 422, /can't be reached/],
    ['picture_address_not_allowed', 422, /its local network/],
    ['payload_too_large', 413, /more than 10 MB/],
    ['validation_failed', 422, /not a web address/],
  ] as const)('%s: one sentence at the address, and the avatar stays', async (code, status, words) => {
    const { user, seen } = setup()
    server.use(http.post(apiUrl('/agent-avatars/fetch'), () => HttpResponse.json(errorBody(code, 'The site answered 404.'), { status })))
    await open(user)
    await user.type(screen.getByLabelText('Address of a picture on the web'), 'example.com/a.png{Enter}')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(words)
    expect(alert).not.toHaveTextContent('404')
    expect(use()).toBeDisabled()
    expect(seen.put).toEqual([])
  })

  it('says so when what was typed is no address, a file cannot be read, or a paste has nothing in it', async () => {
    const { user, seen } = setup()
    await open(user)
    const field = screen.getByLabelText('Address of a picture on the web')
    await user.type(field, 'whale{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('not a web address')
    await user.type(field, 's')
    expect(screen.queryByRole('alert')).toBeNull()
    readPicture.mockRejectedValue(new Error('broken'))
    paste({}, [new File(['x'], 'a.heic', { type: 'image/heic' })])
    expect(await screen.findByRole('alert')).toHaveTextContent("can't be opened")
    paste({ 'text/plain': 'just words' }, [], use().closest('[role=dialog]')!)
    expect(await screen.findByRole('alert')).toHaveTextContent('no picture in it')
    expect(seen.fetched).toEqual([])
  })

  it('a newer picture wins over one that is still being fetched', async () => {
    const { user } = setup()
    let answer = () => {}
    server.use(http.post(apiUrl('/agent-avatars/fetch'), async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return new HttpResponse('late')
    }))
    await open(user)
    paste({ 'text/plain': LOGO })
    expect(await screen.findByText('Getting the picture…')).toBeInTheDocument()
    paste({}, [new File(['x'], 'a.png', { type: 'image/png' })])
    await waitFor(() => expect(use()).toBeEnabled())
    answer()
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(readPicture).toHaveBeenCalledTimes(1)
  })

  it('offers a ground only for a picture with transparent parts, and chooses one that keeps it visible', async () => {
    const { user } = setup()
    await open(user)
    paste({}, [new File(['x'], 'photo.jpg', { type: 'image/jpeg' })])
    await waitFor(() => expect(use()).toBeEnabled())
    expect(screen.queryByRole('radiogroup', { name: 'Background' })).toBeNull()
    readPicture.mockResolvedValue(picture({ transparent: true, ground: 'white' }))
    paste({}, [new File(['x'], 'logo.png', { type: 'image/png' })])
    expect(await screen.findByRole('radio', { name: 'White' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'None' }))
    expect(screen.getByRole('radio', { name: 'None' })).toBeChecked()
  })

  it('another monster, and back to its own', async () => {
    const { user, seen } = setup()
    await open(user)
    await user.click(screen.getByRole('radio', { name: 'Monster' }))
    expect(use()).toBeDisabled()
    const kind = agentFace(agent.id).kind === 'dragon' ? 'Cat' : 'Dragon'
    await user.click(screen.getByRole('radio', { name: kind }))
    await user.click(screen.getByRole('radio', { name: 'Violet' }))
    await user.click(use())
    await waitFor(async () => expect(await drawn()).toBe(`${kind.toLowerCase()}-violet`))

    await open(user)
    // It opens with the monster it has.
    expect(screen.getByRole('radio', { name: kind })).toBeChecked()
    expect(use()).toBeDisabled()
    await user.click(back()!)
    expect(back()).toBeNull()
    await waitFor(() => expect(use()).toHaveFocus())
    await user.click(use())
    await waitFor(async () => expect(await drawn()).toBe(own()))
    expect(seen.put).toEqual([{ kind: kind.toLowerCase(), color: 'violet' }, null])
  })

  it('opens with the picture it has, which can be cut anew', async () => {
    const { user } = setup([{ agentId: agent.id, face: null, picture: { version: 'abcd' } }])
    await waitFor(async () => expect(await drawn()).toContain('v=abcd'))
    await open(user)
    const square = await screen.findByRole('group', { name: /^Position of the picture/ })
    expect(use()).toBeDisabled()
    act(() => square.focus())
    await user.keyboard('++')
    expect(use()).toBeEnabled()
  })

  it('one finger moves the picture, two make it larger', async () => {
    const { user } = setup()
    await open(user)
    paste({}, [new File(['x'], 'a.png', { type: 'image/png' })])
    const square = await screen.findByRole('group', { name: /^Position of the picture/ })
    square.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 }) as DOMRect
    const size = () => screen.getByRole('slider', { name: 'Size' }).getAttribute('aria-valuetext')
    fireEvent.pointerDown(square, { pointerId: 1, button: 0, clientX: 80, clientY: 100 })
    fireEvent.pointerMove(square, { pointerId: 1, clientX: 90, clientY: 100 })
    expect(size()).toBe('1.0 times')
    fireEvent.pointerDown(square, { pointerId: 2, button: 0, clientX: 130, clientY: 100 })
    fireEvent.pointerMove(square, { pointerId: 2, clientX: 170, clientY: 100 })
    expect(size()).toBe('2.0 times')
    fireEvent.pointerUp(square, { pointerId: 1 })
    fireEvent.pointerMove(square, { pointerId: 2, clientX: 100, clientY: 100 })
    expect(size()).toBe('2.0 times')
  })

  it('stays open and says why when saving fails', async () => {
    const { user } = setup()
    server.use(http.put(apiUrl('/agents/:agentId/avatar/picture'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })))
    await open(user)
    paste({}, [new File(['x'], 'a.png', { type: 'image/png' })])
    await waitFor(() => expect(use()).toBeEnabled())
    await user.click(use())
    expect(await screen.findByRole('alert')).toHaveTextContent('This Agent was deleted')
    expect(use()).toBeEnabled()
  })
})
