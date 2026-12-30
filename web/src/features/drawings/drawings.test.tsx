import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, type HttpHandler } from 'msw'
import { useLayoutEffect } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { routes } from '@/app/routes'
import { SIDEBAR_EXPANDED_PROJECTS_KEY } from '@/app/sidebar-tree-state'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { agentsUrl, apiUrl, defaultProject, errorBody, makeAgent, projectsUrl } from '@/test/api'
import { agentActor, element, fakeDrawings, makeDrawing, person, platformActor } from '@/test/drawings'
import { FakeEventSource } from '@/test/fake-event-source'
import { consoleParty, externalParty, fakeInbox, makeIdentity, makeInboxMessage } from '@/test/inbox'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, findProjectAgentsList, openPhoneDrawer, panel, setWindowWidth, sidebar } from '@/test/shell'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'
import type { DrawingEditorProps } from './editor/DrawingEditor'
import type { EditorPort } from './session'

// The real editor needs a canvas and is checked in a browser. This one has what the pages around it live on: it attaches to the session, has
// the focus, and is mounted once for as long as a drawing stays open.
const mounted = vi.hoisted(() => ({ ports: new Map<string, unknown>(), count: 0, onTask: (() => {}) as (taskId: string | null) => void }))
vi.mock('./editor/DrawingEditor', () => ({
  default: function Editor({ session, content, name, viewOnly, onImport, onTask }: DrawingEditorProps) {
    useLayoutEffect(() => {
      const elements = [...content.elements]
      const port: EditorPort = {
        elements: () => elements,
        appState: () => ({}),
        files: () => ({}),
        apply: ({ elements: changed }) => {
          elements.push(...changed)
        },
        addFiles: () => {},
      }
      mounted.count++
      mounted.ports.set(session.id, port)
      mounted.onTask = onTask
      return session.attach(port)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session])
    return (
      <div role="group" aria-label={viewOnly ? drawingText.view(name) : drawingText.editor(name)} data-own-keys="">
        <textarea aria-label="canvas" className="excalidraw" />
        <button type="button" onClick={() => onImport(new File(['{"elements":[]}'], 'Dropped.excalidraw'))}>
          drop a file
        </button>
      </div>
    )
  },
}))

vi.mock('./editor/SceneView', () => ({
  default: ({ scene, name }: { scene: { elements: unknown[] }; name: string }) => (
    <div role="group" aria-label={drawingText.view(name)}>
      {scene.elements.length} shown
    </div>
  ),
}))

const text = { ...t.drawings, ...drawingText }
const web = makeAgent({ name: 'loop-now-web' })
const other = makeAgent({ name: 'loop-now-server' })
const agentPage = `/p/${encodeURIComponent(defaultProject.name)}/agents/${web.id}/chat`

const sourceOf = (path: string) => waitFor(() => {
  const source = FakeEventSource.instances.findLast(({ url, readyState }) => url.endsWith(path) && readyState !== FakeEventSource.CLOSED)
  if (!source) throw new Error(`no connection to ${path}`)
  return source
})

type Setup = { drawings?: ReturnType<typeof makeDrawing>[]; path?: string; open?: boolean; handlers?: HttpHandler[]; began?: boolean }
async function setup({ drawings = [makeDrawing({ name: 'Plan' })], path = agentPage, open = true, handlers = [], began = true }: Setup = {}) {
  window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([defaultProject.id]))
  const fake = fakeDrawings(drawings)
  server.use(...handlers, ...fake.handlers, http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })), ...baseHandlers([web, other]))
  // A drawing's own events begin with where it stands; there are none for one that is not there.
  vi.stubGlobal(
    'EventSource',
    class extends FakeEventSource {
      constructor(url: string) {
        super(url)
        const id = /\/drawings\/([^/]+)\/events$/.exec(url)?.[1]
        if (!id) return
        setTimeout(() =>
          act(() => {
            const drawing = fake.state.drawings.find((one) => one.id === id)
            if (!drawing) return this.fail()
            this.open()
            this.emit('snapshot', { drawing, revision: fake.contentOf(id).revision })
          }),
        )
      }
    },
  )
  const user = userEvent.setup()
  const view = renderRoutes(routes, path)
  const list = await sourceOf('/drawings/events')
  const send = (type: string, data: unknown) => act(async () => list.emit(type, data))
  await act(async () => list.open())
  if (began) await send('snapshot', { drawings })
  if (open && drawings.length > 0 && !path.startsWith('/drawings')) await user.click(await line())
  return { user, fake, send, ...view }
}

const line = () => within(sidebar()).findByRole('button', { name: new RegExp(`^${text.list(defaultProject.name)}`) })
const taskLine = () => within(sidebar()).findByRole('button', { name: new RegExp(`^${t.leftSide.task.list(defaultProject.name)}`) })
const rows = () => within(within(sidebar()).getByRole('list', { name: text.list(defaultProject.name) })).getAllByRole('link').map((link) => link.textContent)
const row = (name: string) => within(sidebar()).findByRole('link', { name })
const editor = (name: string) => screen.findByRole('group', { name: text.editor(name) })
const inOrder = (elements: Element[]) => elements.every((element, index) => index === 0 || Boolean(elements[index - 1]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING))

beforeEach(() => {
  mounted.ports.clear()
  mounted.count = 0
  setWindowWidth(1400)
})

describe('the left side', () => {
  it('has a line with the number of drawings, folded at first and remembered', async () => {
    const { user } = await setup({ open: false, drawings: [makeDrawing({ name: 'Plan' }), makeDrawing({ name: 'Flow' })] })
    expect(await line()).toHaveAttribute('aria-expanded', 'false')
    expect(await line()).toHaveTextContent(`${text.heading}2`)
    await user.click(await line())
    expect(await line()).toHaveAttribute('aria-expanded', 'true')
    expect(JSON.parse(window.localStorage.getItem('loop-now.sidebar-open-drawings')!)).toEqual([defaultProject.id])
  })

  it('is without the line when the project has none; a new one is in the project’s menu', async () => {
    const { user, fake } = await setup({ drawings: [] })
    expect(within(sidebar()).queryByText(text.heading)).toBeNull()
    await user.click(await within(sidebar()).findByRole('button', { name: t.shell.tree.projectActions(defaultProject.name) }))
    await user.click(await screen.findByRole('menuitem', { name: text.create }))
    expect(await editor(text.untitled)).toBeInTheDocument()
    expect(fake.state.created).toEqual([{ name: text.untitled }])
    expect(within(panel()).getByRole('tab', { name: text.untitled })).toHaveAttribute('aria-selected', 'true')
  })

  describe('stands below the tasks and above the Agents', () => {
    const task = { ...makeTaskDetail(defaultProject.id, defaultProject.name).task, number: 7, title: 'Build it', status: 'running' as const, reason: null }
    // The piece of the tree's line at the left of a row goes on below it.
    const goesOn = (row: HTMLElement) => row.closest<HTMLElement>('.before\\:border-tree-line')!.classList.contains('after:bg-tree-line')

    it('and the line of the tree goes on to the last Agent', async () => {
      await setup({ handlers: [taskListHandler(() => [task])] })
      const tasks = await taskLine()
      const agents = within(await findProjectAgentsList()).getAllByRole('link')
      expect(inOrder([tasks, await line(), await row('Plan'), ...agents])).toBe(true)
      expect([tasks, await line(), ...agents].map(goesOn)).toEqual([true, true, true, false])
    })

    it('or the word that there are none: then the line ends with it', async () => {
      await setup({ handlers: [taskListHandler(() => [task]), http.get(agentsUrl, () => HttpResponse.json({ agents: [] }))], path: `/p/${encodeURIComponent(defaultProject.name)}` })
      const none = await waitFor(() => within(within(sidebar()).getByRole('list', { name: t.shell.groups.projects })).getByText(t.agents.empty))
      const tasks = await taskLine()
      expect(inOrder([tasks, await line(), none])).toBe(true)
      expect([tasks, await line()].map(goesOn)).toEqual([true, false])
    })
  })

  it('that comes in above the Agent that is shown keeps the Agent in view', async () => {
    let brought = 0
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.textContent.includes(web.name)) brought++
    }
    onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView)
    const drawings = [makeDrawing({ name: 'Plan' })]
    const { user, send } = await setup({ began: false, open: false, drawings, handlers: [taskListHandler(() => [])] })
    await findProjectAgentsList()
    await waitFor(() => expect(brought).toBeGreaterThan(0))
    await act(async () => {})
    const early = brought
    await send('snapshot', { drawings })
    await line()
    expect(brought).toBeGreaterThan(early)
    // After that the tree is the person's to scroll.
    const settled = brought
    await user.click(await line())
    expect(brought).toBe(settled)
  })

  it('shows five, last changed first, and the rest in place', async () => {
    const drawings = Array.from({ length: 7 }, (_, index) => makeDrawing({ name: `D${index}`, updatedAt: `2026-10-12T08:0${index}:00Z` }))
    const { user } = await setup({ drawings })
    expect(rows()).toEqual(['D6', 'D5', 'D4', 'D3', 'D2'])
    await user.click(within(sidebar()).getByRole('button', { name: text.more(2) }))
    expect(rows()).toHaveLength(7)
    await user.click(within(sidebar()).getByRole('button', { name: text.less }))
    expect(rows()).toHaveLength(5)
  })

  it('opens a drawing beside the page and marks its row', async () => {
    const { user, router } = await setup()
    await user.click(await row('Plan'))
    expect(await editor('Plan')).toBeInTheDocument()
    expect(router.state.location.pathname).toContain(web.id)
    expect(await row('Plan')).toHaveAttribute('aria-current', 'true')
    expect(await row('Plan')).toHaveAttribute('href', expect.stringMatching(/^\/drawings\//))
    await user.click(within(panel()).getByRole('button', { name: t.filePanel.closeTab('Plan') }))
    expect(await row('Plan')).not.toHaveAttribute('aria-current')
  })

  it('makes a drawing of a file dropped on the line', async () => {
    const { fake } = await setup()
    const dropped = new File(['{"type":"excalidraw","elements":[{"id":"a","type":"ellipse"}]}'], 'Sketch.excalidraw')
    fireEvent.drop(await line(), { dataTransfer: { files: [dropped], types: ['Files'] } })
    expect(await editor('Sketch')).toBeInTheDocument()
    expect(fake.state.created).toEqual([{ name: 'Sketch', scene: { type: 'excalidraw', elements: [{ id: 'a', type: 'ellipse' }] } }])
  })

  it('says so when a dropped file is no drawing', async () => {
    const { fake } = await setup()
    fireEvent.drop(await line(), { dataTransfer: { files: [new File(['hello'], 'Sketch.excalidraw')], types: ['Files'] } })
    expect(await screen.findByText(text.failed.notADrawing('Sketch.excalidraw'))).toBeInTheDocument()
    expect(fake.state.created).toEqual([])
  })
})

describe('a link to a drawing in a message that waits', () => {
  // 1400 px leave room for the panel beside the page, 950 px do not.
  it.each([
    [1400, 'beside the page: the card stays', 1],
    [950, 'over the page: the card, which would lie on it, closes', 0],
  ])('at %s px it opens %s', async (width, _, cards) => {
    setWindowWidth(width)
    const drawing = makeDrawing({ name: 'Plan' })
    const message = makeInboxMessage({ from: externalParty(makeIdentity()), to: consoleParty, text: `The plan is drawn.\n\n[Plan](/drawings/${drawing.id})` })
    const { user, router } = await setup({ drawings: [drawing], handlers: fakeInbox({ messages: [message], projectOf: () => defaultProject.id }).handlers })
    await screen.findByRole('list', { name: /waits? for you$/ })
    await user.keyboard('{Meta>}j{/Meta}')
    await user.click(await within(screen.getByRole('dialog')).findByRole('link', { name: t.agentDrawings.card.open('Plan') }))
    expect(await editor('Plan')).toBeInTheDocument()
    expect(router.state.location.pathname).toContain(web.id)
    expect(document.querySelectorAll('[data-waiting-card]')).toHaveLength(cards)
  })
})

describe('the menu of a drawing', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
    await user.click(within(sidebar()).getByRole('button', { name: text.actions('Plan') }))
    await user.click(await screen.findByRole('menuitem', { name: item }))
  }

  it('renames it', async () => {
    const { user } = await setup()
    await choose(user, text.menu.rename)
    const name = await screen.findByRole('textbox', { name: text.rename.name })
    await user.clear(name)
    await user.type(name, 'a/b')
    await user.click(screen.getByRole('button', { name: text.rename.submit }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text.rename.rules)
    await user.clear(name)
    await user.type(name, 'Roadmap{Enter}')
    expect(await row('Roadmap')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('duplicates it and shows the copy', async () => {
    const { user, fake } = await setup()
    await choose(user, text.menu.duplicate)
    expect(await editor('Plan 2')).toBeInTheDocument()
    expect(fake.state.created).toEqual([{ copyOf: fake.state.drawings.find(({ name }) => name === 'Plan')!.id }])
  })

  it('copies its address', async () => {
    const { user, fake } = await setup()
    await choose(user, text.menu.copyLink)
    expect(await screen.findByText(text.linkCopied)).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/drawings/${fake.state.drawings[0]!.id}`)
  })

  it('deletes it with its tab, and undo brings both back', async () => {
    const { user } = await setup()
    await user.click(await row('Plan'))
    await editor('Plan')
    await choose(user, text.menu.delete)
    expect(await screen.findByText(text.deleted('Plan'))).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: text.editor('Plan') })).toBeNull()
    expect(within(sidebar()).queryByRole('link', { name: 'Plan' })).toBeNull()
    await user.click(screen.getByRole('button', { name: text.undo }))
    expect(await editor('Plan')).toBeInTheDocument()
  })
})

describe('the old versions of a drawing', () => {
  it('are listed with day and time, shown one at a time, and one is restored', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, fake } = await setup({ drawings: [drawing] })
    const version = (id: string, updatedAt: string, count: number) => ({
      version: { id, updatedAt, updatedBy: person, elementCount: count },
      file: { type: 'excalidraw' as const, version: 2, elements: Array.from({ length: count }, (_, at) => element(`${id}-${at}`)), appState: {}, files: {} },
    })
    fake.state.versions.set(drawing.id, [version('late', '2026-10-12T10:00:00Z', 3), version('early', '2026-10-11T09:30:00Z', 2)])
    await user.click(await within(sidebar()).findByRole('button', { name: text.actions('Plan') }))
    await user.click(await screen.findByRole('menuitem', { name: text.menu.versions }))
    const dialog = await screen.findByRole('dialog', { name: text.versions.title('Plan') })
    const list = await within(dialog).findByRole('list', { name: text.versions.list })
    const [late, early] = within(list).getAllByRole('button')
    expect(early).toHaveTextContent(text.versions.at('2026-10-11T09:30:00Z'))
    expect(late).toHaveAttribute('aria-pressed', 'true')
    expect(await within(dialog).findByText('3 shown')).toBeInTheDocument()
    await user.click(early!)
    expect(await within(dialog).findByText('2 shown')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: text.versions.restore }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(fake.state.requests).toContain(`POST /drawings/${drawing.id}/versions/early/restore`)
  })
})

describe('in the panel', () => {
  it('keeps the last three open ones as they are, and takes the others down', async () => {
    const drawings = ['A', 'B', 'C', 'D'].map((name) => makeDrawing({ name }))
    const { user } = await setup({ drawings })
    for (const name of ['A', 'B', 'C']) {
      await user.click(await row(name))
      await editor(name)
    }
    await user.click(await row('A'))
    await user.click(await row('C'))
    expect(mounted.count).toBe(3)
    await user.click(await row('D'))
    await editor('D')
    await user.click(await row('B'))
    await editor('B')
    expect(mounted.count).toBe(5)
  })

  it('stays as it is while the person goes to another Agent and back', async () => {
    const { user, router } = await setup()
    await user.click(await row('Plan'))
    await editor('Plan')
    await act(() => router.navigate(agentPage.replace(web.id, other.id)))
    expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull()
    await act(() => router.navigate(agentPage))
    expect(await screen.findByRole('tab', { name: 'Plan' })).toBeInTheDocument()
    expect(mounted.count).toBe(1)
  })

  it('leaves its keys to the editor: Escape does not close the panel and ⌘K is not the palette', async () => {
    const { user } = await setup()
    await user.click(await row('Plan'))
    await user.click(within(await editor('Plan')).getByRole('textbox', { name: 'canvas' }))
    await user.keyboard('{Escape}')
    expect(panel()).toBeVisible()
    await user.keyboard('{Meta>}k{/Meta}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has the keys again when it is shown again: by its row, its tab, or with the panel', async () => {
    const { user } = await setup({ drawings: [makeDrawing({ name: 'Plan' }), makeDrawing({ name: 'Flow' })] })
    const canvas = async (name: string) => within(await editor(name)).getByRole('textbox', { name: 'canvas' })
    const tab = (name: string) => within(panel()).getByRole('tab', { name })
    for (const name of ['Plan', 'Flow']) {
      await user.click(await row(name))
      await editor(name)
    }
    await user.click(await row('Plan'))
    expect(await canvas('Plan')).toHaveFocus()
    await user.click(tab('Flow'))
    expect(await canvas('Flow')).toHaveFocus()
    await user.keyboard('{Shift>}{Meta>}b{/Meta}{/Shift}')
    expect(screen.queryByRole('region', { name: t.filePanel.label })).toBeNull()
    await user.keyboard('{Shift>}{Meta>}b{/Meta}{/Shift}')
    expect(await canvas('Flow')).toHaveFocus()
    // Someone who goes through the tabs with the keys stays on them.
    act(() => tab('Flow').focus())
    await user.keyboard('{ArrowLeft}')
    expect(tab('Plan')).toHaveFocus()
    expect(tab('Plan')).toHaveAttribute('aria-selected', 'true')
  })

  it('says that something is not saved only while that is so', async () => {
    const { user, fake } = await setup()
    await user.click(await row('Plan'))
    await editor('Plan')
    const id = fake.state.drawings[0]!.id
    const port = mounted.ports.get(id) as EditorPort
    fake.state.refuse = () => new Response(null, { status: 503 })
    ;(port.elements() as unknown[]).push(element('new'))
    const { openSession, closeSession } = await import('./sessions')
    const session = openSession(id)
    act(() => session.changed())
    expect(await within(panel()).findByText(text.save.retrying)).toBeInTheDocument()
    fake.state.refuse = null
    await waitFor(() => expect(within(panel()).queryByText(text.save.retrying)).toBeNull(), { timeout: 4000 })
    closeSession(session)
  })

  it('a drawing deleted elsewhere says so and can be brought back', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, fake, send } = await setup({ drawings: [drawing] })
    await user.click(await row('Plan'))
    await editor('Plan')
    fake.state.drawings.length = 0
    fake.state.deleted.set(drawing.id, drawing)
    await send('drawing.removed', { drawingId: drawing.id, projectId: drawing.projectId })
    const stream = await sourceOf(`/drawings/${drawing.id}/events`)
    await act(async () => stream.emit('drawing.removed', { drawingId: drawing.id, projectId: drawing.projectId }))
    expect(await within(panel()).findByText(text.state.gone)).toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: text.state.bringBack }))
    expect(await editor('Plan')).toBeInTheDocument()
  })

  it('a file dropped on it becomes another drawing', async () => {
    const { user, fake } = await setup()
    await user.click(await row('Plan'))
    await user.click(within(await editor('Plan')).getByRole('button', { name: 'drop a file' }))
    expect(await editor('Dropped')).toBeInTheDocument()
    expect(fake.state.created).toHaveLength(1)
  })
})

describe('a drawing an Agent changed', () => {
  const words = t.agentDrawings
  const byAgent = (drawing: ReturnType<typeof makeDrawing>, minute: number) => ({ drawing: { ...drawing, updatedBy: agentActor(), updatedAt: `2026-10-12T09:${String(minute).padStart(2, '0')}:00Z` } })
  const dots = (within: HTMLElement) => within.querySelectorAll('[data-unseen-dot]').length

  it('has a dot on its row and on the folded line until the person opens it', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, send } = await setup({ drawings: [drawing, makeDrawing({ name: 'Flow' })] })
    expect(dots(sidebar())).toBe(0)
    await send('drawing.changed', byAgent(drawing, 1))
    expect(await row(words.unseen('Plan'))).toBeInTheDocument()
    expect(dots(sidebar())).toBe(1)
    expect(screen.queryByRole('group', { name: text.editor('Plan') })).toBeNull()
    await user.click(await line())
    expect(await line()).toHaveAccessibleName(new RegExp(words.unseenInside))
    expect(dots(sidebar())).toBe(1)
    await user.click(await line())
    await user.click(await row(words.unseen('Plan')))
    await editor('Plan')
    expect(dots(sidebar())).toBe(0)
    // What it changes while the person looks on is no news either, also after they leave.
    await send('drawing.changed', byAgent(drawing, 2))
    await user.click(await row('Flow'))
    await editor('Flow')
    expect(dots(document.body)).toBe(0)
  })

  it('has the dots in the phone’s drawer too', async () => {
    actAsPhone()
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, send } = await setup({ open: false, drawings: [drawing, makeDrawing({ name: 'Flow' })] })
    const drawer = await openPhoneDrawer(user)
    const fold = await within(drawer).findByRole('button', { name: new RegExp(`^${text.list(defaultProject.name)}`) })
    expect(dots(drawer)).toBe(0)
    await send('drawing.changed', byAgent(drawing, 1))
    await waitFor(() => expect(fold).toHaveAccessibleName(new RegExp(words.unseenInside)))
    expect(dots(fold)).toBe(1)
    await user.click(fold)
    expect(fold).not.toHaveAccessibleName(new RegExp(words.unseenInside))
    expect(dots(await within(drawer).findByRole('link', { name: words.unseen('Plan') }))).toBe(1)
    expect(dots(drawer)).toBe(1)
  })

  it('has a dot on its tab while another one is shown', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, send } = await setup({ drawings: [drawing, makeDrawing({ name: 'Flow' })] })
    await user.click(await row('Plan'))
    await editor('Plan')
    await user.click(await row('Flow'))
    await editor('Flow')
    await send('drawing.changed', byAgent(drawing, 1))
    await user.click(await within(panel()).findByRole('tab', { name: words.unseen('Plan') }))
    expect(within(panel()).getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true')
    expect(dots(document.body)).toBe(0)
  })

  it('has none for what a person changed', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { send } = await setup({ drawings: [drawing] })
    await send('drawing.changed', { drawing: { ...drawing, updatedAt: '2026-10-12T09:00:00Z', updatedBy: person } })
    expect(dots(document.body)).toBe(0)
  })

  it('says in the open drawing who draws, for as long as the server says so', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user } = await setup({ drawings: [drawing] })
    await user.click(await row('Plan'))
    await editor('Plan')
    const stream = await sourceOf(`/drawings/${drawing.id}/events`)
    await act(async () => stream.emit('agents.drawing', { agents: [agentActor('loop-now-web')] }))
    expect(within(panel()).getByText(words.now.one('loop-now-web'))).toBeInTheDocument()
    await act(async () => stream.emit('agents.drawing', { agents: [] }))
    expect(within(panel()).queryByText(words.now.one('loop-now-web'))).toBeNull()
  })
})

describe('the progress drawing of a project', () => {
  const progress = makeDrawing({ name: 'Progress', progress: true, updatedAt: '2026-10-12T08:00:00Z', updatedBy: platformActor })
  const menu = async (user: Awaited<ReturnType<typeof setup>>['user']) => user.click(await within(sidebar()).findByRole('button', { name: t.shell.tree.projectActions(defaultProject.name) }))

  it('stays the first of the drawings, with an icon of its own there and on its tab, and without a dot', async () => {
    const plan = makeDrawing({ name: 'Plan', updatedAt: '2026-10-12T09:00:00Z' })
    const { user, send } = await setup({ drawings: [plan, progress] })
    expect(rows()).toEqual(['Progress', 'Plan'])
    await send('drawing.changed', { drawing: { ...plan, updatedAt: '2026-10-12T10:00:00Z' } })
    expect(rows()).toEqual(['Progress', 'Plan'])
    await send('drawing.changed', { drawing: { ...progress, updatedAt: '2026-10-12T11:00:00Z' } })
    expect(rows()).toEqual(['Progress', 'Plan'])
    expect(document.querySelector('[data-unseen-dot]')).toBeNull()
    const icons = (inside: HTMLElement) => inside.querySelectorAll('[data-progress-icon]').length
    expect([icons(await row('Progress')), icons(await row('Plan'))]).toEqual([1, 0])
    await user.click(await row('Plan'))
    await user.click(await row('Progress'))
    expect(['Progress', 'Plan'].map((name) => icons(within(panel()).getByRole('tab', { name })))).toEqual([1, 0])
  })

  it('is the first in the phone’s drawer too', async () => {
    actAsPhone()
    const { user } = await setup({ open: false, drawings: [makeDrawing({ name: 'Plan', updatedAt: '2026-10-12T09:00:00Z' }), progress] })
    const drawer = await openPhoneDrawer(user)
    await user.click(await within(drawer).findByRole('button', { name: new RegExp(`^${text.list(defaultProject.name)}`) }))
    const links = within(within(drawer).getByRole('list', { name: text.list(defaultProject.name) })).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Progress', 'Plan'])
    expect(links.map((link) => link.querySelector('[data-progress-icon]') !== null)).toEqual([true, false])
  })

  it('is made from the project’s menu while there is none, and shown', async () => {
    const { user, fake, send } = await setup({ drawings: [makeDrawing({ name: 'Plan' })] })
    await menu(user)
    await user.click(await screen.findByRole('menuitem', { name: text.createProgress }))
    expect(await editor('Progress')).toBeInTheDocument()
    expect(fake.state.requests).toContain(`POST /projects/${defaultProject.id}/progress-drawing`)
    expect(rows()).toEqual(['Progress', 'Plan'])
    await menu(user)
    await screen.findByRole('menuitem', { name: text.create })
    expect(screen.queryByRole('menuitem', { name: text.createProgress })).toBeNull()
    await user.keyboard('{Escape}')
    const made = fake.state.drawings.find((drawing) => drawing.progress)!
    await send('drawing.removed', { drawingId: made.id, projectId: made.projectId })
    await menu(user)
    expect(await screen.findByRole('menuitem', { name: text.createProgress })).toBeInTheDocument()
  })

  it('is not offered before the console knows whether there is one', async () => {
    const { user } = await setup({ drawings: [], began: false })
    await menu(user)
    await screen.findByRole('menuitem', { name: text.create })
    expect(screen.queryByRole('menuitem', { name: text.createProgress })).toBeNull()
  })
})

describe('a chosen card of a task', () => {
  const summary = { ...makeTaskDetail(defaultProject.id, defaultProject.name).task, number: 726, title: 'Every Agent can draw' }
  const slip = () => screen.queryByRole('region', { name: text.task.label })
  const pick = (taskId: string | null) => act(async () => mounted.onTask(taskId))
  const detail = (task: () => Partial<typeof summary>) => http.get(apiUrl('/tasks/:taskId'), () => HttpResponse.json({ ...makeTaskDetail(defaultProject.id, defaultProject.name), task: { ...summary, ...task() } }))
  const openIt = async (drawing: ReturnType<typeof makeDrawing>, task: () => Partial<typeof summary>, more: Setup = {}) => {
    const view = await setup({ drawings: [drawing], handlers: [detail(task)], ...more })
    if (more.path === undefined) await view.user.click(await row(drawing.name))
    await editor(drawing.name)
    return view
  }

  it('says which task it is, how it stands, and opens it', async () => {
    const { user, router } = await openIt(makeDrawing({ name: 'Plan' }), () => ({}))
    expect(slip()).toBeNull()
    await pick(summary.id)
    const there = await screen.findByRole('region', { name: text.task.label })
    expect(there).toHaveTextContent('#726 Every Agent can draw')
    expect(there).toHaveTextContent(`${t.leftSide.task.blocked} · ${summary.reason}`)
    await pick(null)
    expect(slip()).toBeNull()
    await pick(summary.id)
    await user.click(await screen.findByRole('link', { name: t.leftSide.ask.openTask }))
    expect(router.state.location.pathname).toBe(`/p/${defaultProject.name}/tasks/${summary.id}`)
  })

  it.each([
    ['running', { status: 'running' as const, reason: null }, () => t.leftSide.task.doing('task-checker', 'Quality check')],
    ['being prepared', { status: 'preparing' as const, reason: null, currentNodes: [], currentStepTitle: null, steps: [] }, () => t.leftSide.task.preparing],
    ['finished', { status: 'completed' as const, reason: null }, () => t.tasks.statuses.completed],
    ['cancelled', { status: 'cancelled' as const, reason: null }, () => t.tasks.statuses.cancelled],
  ])('has the console’s words for one that is %s', async (_, task, words) => {
    await openIt(makeDrawing({ name: 'Plan' }), () => task)
    await pick(summary.id)
    expect(await screen.findByRole('region', { name: text.task.label })).toHaveTextContent(words())
  })

  it('follows its task as soon as Loop Now changes the drawing', async () => {
    let status: 'running' | 'completed' = 'running'
    const progress = makeDrawing({ name: 'Progress', progress: true, updatedBy: platformActor })
    const { send } = await openIt(progress, () => ({ status, reason: null }))
    await pick(summary.id)
    await screen.findByRole('region', { name: text.task.label })
    status = 'completed'
    await send('drawing.changed', { drawing: { ...progress, updatedAt: '2026-10-12T11:00:00Z' } })
    await waitFor(() => expect(slip()).toHaveTextContent(t.tasks.statuses.completed))
  })

  it('says so when its task is gone, with nothing to open', async () => {
    await openIt(makeDrawing({ name: 'Plan' }), () => ({}), { handlers: [http.get(apiUrl('/tasks/:taskId'), () => HttpResponse.json(errorBody('not_found'), { status: 404 }))] })
    await pick(summary.id)
    expect(await screen.findByText(text.task.gone)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: t.leftSide.ask.openTask })).toBeNull()
  })

  it('goes to the task’s page from the drawing’s own page', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user, router } = await openIt(drawing, () => ({}), { path: `/drawings/${drawing.id}` })
    await pick(summary.id)
    await user.click(await screen.findByRole('link', { name: t.leftSide.ask.openTask }))
    expect(router.state.location.pathname).toBe(`/p/${defaultProject.name}/tasks/${summary.id}`)
  })
})

describe('a page of its own', () => {
  it('has the drawing, its project and the way there', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    await setup({ drawings: [drawing], path: `/drawings/${drawing.id}` })
    expect(await editor('Plan')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: t.shell.nav })).toBeNull()
    expect(await screen.findByRole('link', { name: text.page.toProject(defaultProject.name) })).toHaveAttribute('href', `/p/${defaultProject.name}`)
    await waitFor(() => expect(document.title).toBe(text.page.title('Plan', defaultProject.name)))
  })

  it('deleted and brought back, it leaves no message over its menu', async () => {
    const drawing = makeDrawing({ name: 'Plan' })
    const { user } = await setup({ drawings: [drawing], path: `/drawings/${drawing.id}` })
    await editor('Plan')
    const stream = await sourceOf(`/drawings/${drawing.id}/events`)
    await user.click(await screen.findByRole('button', { name: text.moreActions }))
    await user.click(await screen.findByRole('menuitem', { name: text.menu.delete }))
    expect(await screen.findByText(text.deleted('Plan'))).toBeInTheDocument()
    await act(async () => stream.emit('drawing.removed', { drawingId: drawing.id, projectId: drawing.projectId }))
    await user.click(await screen.findByRole('button', { name: text.state.bringBack }))
    expect(await editor('Plan')).toBeInTheDocument()
    expect(document.querySelector('[data-toast]')).toBeNull()
  })

  it('says when the drawing is gone, with a way back', async () => {
    await setup({ drawings: [], path: '/drawings/00000000-0000-7000-8000-0000000000ff' })
    expect(await screen.findByText(text.state.gone)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: text.state.toConsole })).toHaveAttribute('href', '/')
  })
})

describe('on a phone', () => {
  it('the drawer has the rows, and a drawing is there to look at', async () => {
    actAsPhone()
    const { user } = await setup({ open: false })
    const drawer = await openPhoneDrawer(user)
    await user.click(await within(drawer).findByRole('button', { name: new RegExp(`^${text.list(defaultProject.name)}`) }))
    await user.click(await within(drawer).findByRole('link', { name: 'Plan' }))
    expect(await screen.findByRole('group', { name: text.view('Plan') })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: t.shell.nav })).toBeNull()
  })

  it('the line stands above the Agents, at their level, and the drawings hang one level below it', async () => {
    actAsPhone()
    const { user } = await setup({ open: false, drawings: Array.from({ length: 6 }, (_, index) => makeDrawing({ name: `Plan ${index}` })) })
    const drawer = await openPhoneDrawer(user)
    const fold = await within(drawer).findByRole('button', { name: new RegExp(`^${text.list(defaultProject.name)}`) })
    await user.click(fold)
    const agents = await within(drawer).findByRole('list', { name: t.shell.tree.projectAgents(defaultProject.name) })
    const drawings = within(drawer).getByRole('list', { name: text.list(defaultProject.name) })
    expect(inOrder([fold, drawings, agents])).toBe(true)
    expect(fold.parentElement).toBe(agents.parentElement)
    expect(agents).not.toHaveClass('border-l')
    // Under the middle of the chevron: the row's padding of 8px, half of the chevron's 24px, less the line itself.
    expect(fold).toHaveClass('px-2')
    expect(fold.firstElementChild).toHaveClass('w-6')
    expect(drawings).toHaveClass('ml-[19px]', 'border-l', 'pl-2.5')
    expect(within(drawings).getAllByRole('link')).toHaveLength(5)
    expect(within(drawings).getByRole('button', { name: text.more(1) })).toBeInTheDocument()
  })
})

describe('drawings in the browser', () => {
  const key = 'loop-now.drawing-tabs.v1'
  const alpha = { ...defaultProject, name: 'alpha' }
  const beta = { ...alpha, id: 'beta-id', name: 'beta' }
  const gamma = { ...alpha, id: 'gamma-id', name: 'gamma' }
  const plan = makeDrawing({ name: 'Plan', elementCount: 0 })
  const progress = makeDrawing({ name: 'Progress', progress: true })
  const second = makeDrawing({ name: 'Progress', progress: true, projectId: beta.id })
  const drawings = [plan, progress, second]
  const page = (id: string) => `/drawings/${id}`
  const start = (path = page(plan.id), began = true) =>
    setup({ drawings, path, began, handlers: [http.get(projectsUrl, () => HttpResponse.json({ projects: [alpha, beta, gamma] }))] })
  const tab = (name: RegExp) => screen.getByRole('tab', { name })
  const home = () => tab(/All drawings/)
  const alt = (code: string, target: Window | Element = window) => fireEvent.keyDown(target, { code, altKey: true })
  const stored = (storage = sessionStorage) => JSON.parse(storage.getItem(key)!)

  it('reorders drawing tabs without navigating and remembers the new shortcuts', async () => {
    const last = makeDrawing({ name: 'Last' })
    const all = [...drawings, last]
    const ids = all.map(({ id }) => id)
    sessionStorage.setItem(key, JSON.stringify({ ids }))
    const options = { drawings: all, path: page(plan.id) }
    const view = await setup(options)
    await editor('Plan')
    const button = tab(/Last/)
    const strip = button.parentElement!.parentElement!
    Object.defineProperties(strip, { scrollWidth: { value: 400 }, clientWidth: { value: 300 } })
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 300, 32)
    Array.from(strip.children).forEach((item, i) => {
      item.getBoundingClientRect = () => new DOMRect(i * 100, 0, 100, 32)
    })
    const drag = (target: Element, pointerType = 'mouse', cancel = false) => {
      const pointer = { pointerType, pointerId: 1, button: 0 }
      fireEvent.pointerDown(target, { ...pointer, clientX: 350 })
      if (target === button && pointerType === 'mouse') button.focus()
      fireEvent.pointerMove(window, { ...pointer, clientX: 140 })
      if (cancel) fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.pointerUp(window, { ...pointer, clientX: 140 })
    }
    drag(button, 'touch')
    drag(button.nextElementSibling!)
    fireEvent.doubleClick(tab(/Plan/))
    const input = screen.getByRole('textbox', { name: text.rename.name })
    drag(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    const previous = tab(/Plan/)
    previous.focus()
    drag(button, 'mouse', true)
    fireEvent.click(button)
    expect(stored().ids).toEqual(ids)
    drag(button)
    fireEvent.click(button)
    expect(previous).toHaveFocus()
    expect(view.router.state.location.pathname).toBe(options.path)
    const order = [plan.id, last.id, progress.id, second.id]
    expect(stored().ids).toEqual(order)
    expect(stored(localStorage).ids).toEqual(order)
    fireEvent.wheel(strip, { deltaY: 80 })
    expect(strip.scrollLeft).toBe(80)
    view.unmount()
    await setup(options)
    await editor('Plan')
    alt('Digit2')
    await editor('Last')
    const focused = tab(/Last/)
    focused.focus()
    fireEvent.keyDown(focused, { key: 'ArrowLeft', altKey: true })
    expect(focused).toHaveFocus()
    expect(stored().ids[0]).toBe(last.id)
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(stored().ids).toEqual(order)
  })

  it('seeds a new window from local storage and waits for the list before removing missing drawings', async () => {
    localStorage.setItem(key, JSON.stringify({ ids: [second.id, 'missing'], lastProjectId: beta.id }))
    const { router, send } = await start(page(plan.id), false)
    await editor('Plan')
    expect(stored().ids).toEqual([second.id, 'missing', plan.id])
    await send('snapshot', { drawings })
    await waitFor(() => expect(stored()).toEqual({ ids: [second.id, plan.id], lastProjectId: alpha.id }))
    await act(() => router.navigate(page(progress.id)))
    expect(tab(/Progress.*alpha/)).toHaveAttribute('aria-selected', 'true')
    expect(stored(localStorage)).toEqual(stored())
    expect(stored().ids).toEqual([second.id, plan.id, progress.id])
    await send('drawing.removed', { drawingId: second.id, projectId: beta.id })
    await waitFor(() => expect(stored().ids).toEqual([plan.id, progress.id]))
  })

  it('keeps a deleted URL open for recovery even after a reload without any drawing metadata', async () => {
    const gone = makeDrawing({ name: 'Gone' })
    const { user, fake } = await start(page(gone.id))
    fake.state.deleted.set(gone.id, gone)
    await screen.findByText(text.state.gone)
    expect(stored().ids).toEqual([gone.id])
    await user.click(screen.getByRole('button', { name: text.state.bringBack }))
    expect(await editor('Gone')).toBeVisible()
    expect(tab(/Gone/)).toHaveAttribute('aria-selected', 'true')
    await user.click(home())
    expect(screen.getByRole('link', { name: 'Gone' })).toHaveAttribute('href', page(gone.id))
  })

  it('cancels a tab drag before Escape can leave the overview', async () => {
    const ids = [plan.id, progress.id]
    sessionStorage.setItem(key, JSON.stringify({ ids }))
    const { user, router } = await start()
    await editor('Plan')
    await user.click(home())
    await screen.findByRole('searchbox')
    const button = tab(/Plan/)
    button.focus()
    const pointer = { pointerType: 'mouse', pointerId: 1, button: 0 }
    fireEvent.pointerDown(button, { ...pointer, clientX: 50 })
    fireEvent.pointerMove(window, { ...pointer, clientX: 200 })
    expect(button.parentElement).toHaveAttribute('data-dragged')
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(button.parentElement).not.toHaveAttribute('data-dragged')
    fireEvent.pointerUp(window, { ...pointer, clientX: 200 })
    fireEvent.click(button)
    expect(router.state.location.pathname).toBe('/drawings')
    expect(stored().ids).toEqual(ids)
    fireEvent.keyDown(button, { key: 'Escape' })
    await waitFor(() => expect(router.state.location.pathname).toBe(page(plan.id)))
  })

  it('can undo a deletion from the overview without leaving the overview', async () => {
    const { user, router } = await start('/drawings')
    await user.click(await screen.findByRole('button', { name: text.actions(plan.name) }))
    await user.click(await screen.findByRole('menuitem', { name: text.menu.delete }))
    await screen.findByText(text.deleted(plan.name))
    await waitFor(() => expect(screen.queryByRole('link', { name: plan.name })).toBeNull())
    await user.click(screen.getByRole('button', { name: text.undo }))
    expect(await screen.findByRole('link', { name: plan.name })).toBeVisible()
    expect(router.state.location.pathname).toBe('/drawings')
  })

  it('keeps the editor and its focus through other tabs and the overview and marks only unseen Agent changes', async () => {
    sessionStorage.setItem(key, JSON.stringify({ ids: [second.id], lastProjectId: null }))
    const { user, send, router } = await start()
    const original = await editor('Plan')
    await user.click(tab(/Progress.*beta/))
    await editor('Progress')
    await send('drawing.changed', { drawing: { ...plan, updatedBy: agentActor('Artist'), updatedAt: '2026-10-12T11:00:00Z' } })
    await waitFor(() => expect(tab(/Plan/).querySelector('[data-unseen-dot]')).toBeTruthy())
    await user.click(home())
    expect(router.state.location.pathname).toBe('/drawings')
    expect(screen.getByRole('link', { name: /Plan/ }).querySelector('[data-unseen-dot]')).toBeTruthy()
    expect(screen.getByText(/Artist/)).toBeVisible()
    await user.click(tab(/Plan/))
    expect(await editor('Plan')).toBe(original)
    expect(within(original).getByRole('textbox')).toHaveFocus()
    expect(tab(/Plan/).querySelector('[data-unseen-dot]')).toBeNull()
    expect(mounted.count).toBe(2)
    alt('KeyP')
    await screen.findByRole('searchbox')
    alt('KeyP', document.activeElement!)
    await waitFor(() => expect(router.state.location.pathname).toBe(page(plan.id)))
  })

  it('closes to the right, then left, then overview and leaves other tabs alone on middle click', async () => {
    sessionStorage.setItem(key, JSON.stringify({ ids: drawings.map(({ id }) => id), lastProjectId: null }))
    const { user, router, fake } = await start()
    await editor('Plan')
    alt('Digit2')
    await waitFor(() => expect(tab(/Progress.*alpha/)).toHaveAttribute('aria-selected', 'true'))
    await user.click(screen.getByRole('button', { name: t.filePanel.closeTab(text.page.title('Progress', 'alpha')) }))
    await waitFor(() => expect(tab(/Progress.*beta/)).toHaveAttribute('aria-selected', 'true'))
    alt('KeyN')
    await editor(text.untitled)
    expect(fake.state.drawings[0]?.projectId).toBe(beta.id)
    alt('KeyW')
    await waitFor(() => expect(router.state.location.pathname).toBe(page(second.id)))
    alt('Digit1')
    await waitFor(() => expect(router.state.location.pathname).toBe(page(plan.id)))
    fireEvent(tab(/Progress.*beta/), new MouseEvent('auxclick', { button: 1, bubbles: true }))
    expect(stored().ids).toEqual([plan.id])
    expect(router.state.location.pathname).toBe(page(plan.id))
    alt('KeyW')
    await screen.findByRole('searchbox')
    expect(stored().ids).toEqual([])
  })

  it('keeps a fast double click in the name field when the tab finishes opening', async () => {
    sessionStorage.setItem(key, JSON.stringify({ ids: [second.id], lastProjectId: null }))
    const { user } = await start()
    await editor('Plan')
    const other = tab(/Progress.*beta/)
    // Both clicks land before the router finishes switching drawings.
    await act(async () => {
      fireEvent.click(other)
      fireEvent.click(other)
      fireEvent.doubleClick(other)
    })
    await editor('Progress')
    expect(screen.getByRole('textbox', { name: text.rename.name })).toHaveFocus()
    await user.keyboard('Design{Enter}')
    expect(await screen.findByRole('tab', { name: /Design.*beta/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('renames in place, respects composition and text editing, and keeps the name on conflict or cancellation', async () => {
    const { user, fake } = await start()
    const canvas = within(await editor('Plan')).getByRole('textbox')
    for (const code of ['KeyP', 'KeyW', 'KeyN']) expect(alt(code, canvas)).toBe(true)
    expect(fireEvent.keyDown(window, { altKey: true, code: 'KeyW', isComposing: true })).toBe(true)
    expect(fireEvent.keyDown(window, { metaKey: true, key: 's' })).toBe(false)
    const change = async (next: string) => {
      await user.dblClick(tab(/Plan/))
      const input = screen.getByRole('textbox', { name: text.rename.name })
      await user.clear(input)
      await user.type(input, next)
    }
    await change('Other{Escape}')
    expect(fake.state.requests.some((request) => request.startsWith('PATCH'))).toBe(false)
    await change('Progress{Enter}')
    expect(await screen.findByText(text.rename.taken)).toBeVisible()
    await change('Roadmap')
    await user.tab()
    expect(await screen.findByRole('tab', { name: /Roadmap/ })).toBeVisible()
    expect(fake.state.created).toHaveLength(0)
  })

  it('lists even empty projects, filters, searches, and opens the first match in order', async () => {
    const { user, router } = await start('/drawings')
    const search = await screen.findByRole('searchbox')
    const section = screen.getByRole('region', { name: text.list('alpha') })
    expect(within(section).getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/drawings/')).map((link) => link.getAttribute('href'))).toEqual([page(progress.id), page(plan.id)])
    expect(within(section).getByText('Empty')).toBeVisible()
    expect(section.querySelector('img')?.src).toContain(`/drawings/${progress.id}/picture.svg`)
    expect(within(section).queryByRole('button', { name: text.createProgress })).toBeNull()
    expect(screen.getByRole('button', { name: /gamma.*0/ })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /beta.*1/ }))
    expect(screen.queryByRole('region', { name: text.list('alpha') })).toBeNull()
    await user.click(screen.getByRole('button', { name: /^All\b/ }))
    await user.type(search, 'plan')
    expect(screen.queryByRole('link', { name: /Progress/ })).toBeNull()
    await user.keyboard('{Escape}')
    expect(search).toHaveValue('')
    await user.type(search, 'BETA{Enter}')
    await editor('Progress')
    expect(router.state.location.pathname).toBe(page(second.id))
    await user.click(home())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(router.state.location.pathname).toBe(page(second.id)))
  })

  it.each([text.create, text.createProgress])('offers %s for a project without drawings', async (action) => {
    const { user, fake } = await start('/drawings')
    const section = await screen.findByRole('region', { name: text.list('gamma') })
    await user.click(within(section).getByRole('button', { name: action }))
    await editor(action === text.create ? text.untitled : 'Progress')
    expect(fake.state.drawings[0]?.projectId).toBe(gamma.id)
    expect(stored().lastProjectId).toBe(gamma.id)
  })

  it.each(['/drawings?project=beta-id', page(second.id)])('imports each file in its own tab in the current project at %s', async (path) => {
    const { fake } = await start(path)
    if (path.includes('?')) await screen.findByRole('region', { name: text.list('beta') })
    else await editor('Progress')
    const files = ['First', 'Second'].map((name) => new File(['{"elements":[]}'], name + '.excalidraw'))
    fireEvent.drop(screen.getByRole('main'), { dataTransfer: { files, types: ['Files'] } })
    for (const name of [/First/, /Second/]) expect(await screen.findByRole('tab', { name })).toHaveTextContent('beta')
    expect(fake.state.created).toHaveLength(2)
    if (!path.includes('?')) expect(tab(/Progress/)).toBeVisible()
  })
})
