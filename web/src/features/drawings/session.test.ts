import { http, HttpResponse } from 'msw'
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl } from '@/test/api'
import { agentActor, element, fakeDrawings, makeDrawing, person, platformActor } from '@/test/drawings'
import { FakeEventSource } from '@/test/fake-event-source'
import { server } from '@/test/server'
import { DrawingSession, type EditorPort } from './session'

type Element = Schemas['DrawingElement']

// An editor that holds elements and keeps the newer of two states, without drawing anything.
function fakeEditor(content: Schemas['DrawingContent']) {
  const elements = new Map([...content.elements, ...content.deletedElements].map((item) => [item.id, item]))
  const editor = {
    appState: { viewBackgroundColor: '#ffffff', gridModeEnabled: false, ...content.appState } as Schemas['DrawingAppState'],
    files: {} as Record<string, { mimeType: string; dataURL: string }>,
    applied: [] as { elements: string[]; undoable: boolean; appState: Schemas['DrawingAppState'] | null }[],
    get: (id: string) => elements.get(id),
    draw: (...items: Element[]) => items.forEach((item) => elements.set(item.id, item)),
  }
  const port: EditorPort = {
    elements: () => [...elements.values()],
    appState: () => editor.appState,
    files: () => editor.files,
    apply: (change) => {
      editor.applied.push({ elements: change.elements.map((item) => item.id), undoable: change.undoable, appState: change.appState })
      for (const item of change.elements) if ((elements.get(item.id)?.version ?? -1) < item.version) elements.set(item.id, item)
      Object.assign(editor.appState, change.appState)
    },
    addFiles: (files) => Object.assign(editor.files, Object.fromEntries(files.map((file) => [file.id, file]))),
  }
  return { editor, port }
}

const sessions: DrawingSession[] = []
afterEach(() => sessions.splice(0).forEach((session) => session.stop()))

async function open({ elements = [element('1')], drawing = makeDrawing(), attach = true, retryMs = 20 } = {}) {
  const fake = fakeDrawings([drawing])
  fake.contentOf(drawing.id).elements = elements
  server.use(...fake.handlers)
  const session = new DrawingSession(drawing.id, { sendMs: 5, retryMs, timeoutMs: 1000 })
  sessions.push(session)
  const source = FakeEventSource.latest()
  source.open()
  source.emit('snapshot', { drawing, revision: fake.contentOf(drawing.id).revision })
  await waitFor(() => expect(session.getState().phase).toBe('ready'))
  const { editor, port } = fakeEditor(session.getState().content!)
  const detach = attach ? session.attach(port) : () => {}
  const change = (data: Partial<Schemas['SseDrawingContentChanged']>) => source.emit('content.changed', { revision: 2, clientId: 'another-window', by: person, restoredVersionId: null, elements: [], appState: null, ...data })
  const loads = () => fake.state.requests.filter((line) => line === `GET /drawings/${drawing.id}`).length
  return { fake, session, source, editor, port, detach, drawing, change, loads }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40))

describe('a drawing that is opened', () => {
  it('asks for the content only once it follows what happens to it', async () => {
    const drawing = makeDrawing()
    const fake = fakeDrawings([drawing])
    server.use(...fake.handlers)
    const session = new DrawingSession(drawing.id)
    sessions.push(session)
    await settle()
    expect(fake.state.requests).toEqual([])
    FakeEventSource.latest().emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
    expect(fake.state.requests).toEqual([`GET /drawings/${drawing.id}`])
  })

  it('writes nothing by being opened, also when the editor repairs something while it loads', async () => {
    const { fake, session, editor, port, detach } = await open({ attach: false })
    detach()
    editor.draw(element('1', 2))
    session.attach(port)
    session.changed()
    await settle()
    expect(fake.state.changes).toEqual([])
  })

  it('says that it is gone, and opens when it comes back', async () => {
    const drawing = makeDrawing()
    const fake = fakeDrawings([])
    server.use(...fake.handlers)
    const session = new DrawingSession(drawing.id)
    sessions.push(session)
    FakeEventSource.latest().fail()
    await waitFor(() => expect(session.getState().phase).toBe('gone'))
    fake.state.drawings.push(drawing)
    session.reopen()
    FakeEventSource.latest().emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
  })

  it('says that its file cannot be read, until it can', async () => {
    const drawing = makeDrawing({ readable: false })
    const fake = fakeDrawings([drawing])
    server.use(...fake.handlers)
    const session = new DrawingSession(drawing.id)
    sessions.push(session)
    const source = FakeEventSource.latest()
    source.emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().phase).toBe('unreadable'))
    fake.state.drawings[0] = { ...drawing, readable: true }
    source.emit('drawing.changed', { drawing: fake.state.drawings[0] })
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
  })

  it('tries again while the server cannot be reached', async () => {
    const drawing = makeDrawing()
    const fake = fakeDrawings([drawing])
    let failures = 2
    server.use(http.get(apiUrl(`/drawings/${drawing.id}`), () => (failures-- > 0 ? HttpResponse.error() : undefined)), ...fake.handlers)
    const session = new DrawingSession(drawing.id, { retryMs: 5 })
    sessions.push(session)
    FakeEventSource.latest().emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
  })
})

describe('what the person draws', () => {
  it('is sent soon, only what changed, under the name of this window', async () => {
    const { fake, session, editor } = await open({ elements: [element('1'), element('2')] })
    editor.draw(element('2', 2), element('3'))
    session.changed()
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.changes[0]!.elements!.map((item) => item.id)).toEqual(['2', '3'])
    expect(fake.state.changes[0]).not.toHaveProperty('appState')
    expect(fake.state.changes[0]!.clientId).toMatch(/^[\w-]{8,64}$/)
    session.changed()
    await settle()
    expect(fake.state.changes).toHaveLength(1)
  })

  it('goes on to be sent when more is drawn during a request', async () => {
    const { fake, session, editor } = await open()
    editor.draw(element('2'))
    session.changed()
    await waitFor(() => expect(fake.state.requests.at(-1)).toMatch(/^POST/))
    editor.draw(element('2', 2))
    session.changed()
    await waitFor(() => expect(fake.contentOf(session.id).elements.find((item) => item.id === '2')?.version).toBe(2))
  })

  it('does not include elements that were gone before they were ever saved', async () => {
    const { fake, session, editor } = await open()
    editor.draw(element('2', 3, { isDeleted: true }), element('1', 2, { isDeleted: true }))
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.changes[0]!.elements!.map((item) => item.id)).toEqual(['1'])
  })

  it('includes a setting of the drawing, alone', async () => {
    const { fake, session, editor } = await open()
    editor.appState = { ...editor.appState, viewBackgroundColor: '#fff9db' }
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.changes[0]).toEqual({ clientId: expect.any(String), appState: { viewBackgroundColor: '#fff9db' } })
  })

  it('is kept and sent again until it is saved, and meanwhile the drawing says so', async () => {
    const { fake, session, editor } = await open()
    fake.state.refuse = () => HttpResponse.error()
    editor.draw(element('2'))
    session.changed()
    await waitFor(() => expect(session.getState().save).toBe('retrying'))
    fake.state.refuse = null
    await waitFor(() => expect(session.getState().save).toBe('ok'))
    expect(fake.contentOf(session.id).elements.map((item) => item.id)).toEqual(['1', '2'])
  })

  it('is sent at once when the connection is back', async () => {
    const { fake, session, editor, source, drawing } = await open({ retryMs: 60_000 })
    fake.state.refuse = () => HttpResponse.error()
    editor.draw(element('2'))
    session.changed()
    await waitFor(() => expect(session.getState().save).toBe('retrying'))
    fake.state.refuse = null
    source.emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().save).toBe('ok'))
  })

  it('that is too much for a drawing is not sent over and over, only when it changes', async () => {
    const { fake, session, editor } = await open()
    fake.state.refuse = () => HttpResponse.json({ error: { code: 'payload_too_large', message: 'x' } }, { status: 413 })
    editor.draw(element('2'))
    session.changed()
    await waitFor(() => expect(session.getState().save).toBe('too_large'))
    const asked = fake.state.requests.length
    await settle()
    expect(fake.state.requests).toHaveLength(asked)
    fake.state.refuse = null
    editor.draw(element('2', 2, { isDeleted: true }))
    editor.draw(element('1', 2))
    session.changed()
    await waitFor(() => expect(session.getState().save).toBe('ok'))
  })

  it('is still saved after the drawing is closed, and only then the connection ends', async () => {
    const { fake, session, editor, detach, source } = await open()
    fake.state.refuse = () => HttpResponse.error()
    editor.draw(element('2'))
    session.changed()
    detach()
    session.close()
    await waitFor(() => expect(session.getState().save).toBe('retrying'))
    expect(source.readyState).not.toBe(FakeEventSource.CLOSED)
    fake.state.refuse = null
    await waitFor(() => expect(source.readyState).toBe(FakeEventSource.CLOSED))
    expect(fake.contentOf(session.id).elements.map((item) => item.id)).toEqual(['1', '2'])
  })

  it('and is not saved yet is in the content when the drawing is opened again meanwhile', async () => {
    const { fake, session, editor, detach } = await open()
    fake.state.refuse = () => HttpResponse.error()
    editor.draw(element('2'))
    session.changed()
    detach()
    session.close()
    await waitFor(() => expect(session.getState().save).toBe('retrying'))
    session.reopen()
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
    expect(session.getState().content!.elements.map((item) => item.id)).toEqual(['1', '2'])
    const again = fakeEditor(session.getState().content!)
    session.attach(again.port)
    fake.state.refuse = null
    await waitFor(() => expect(fake.contentOf(session.id).elements.map((item) => item.id)).toEqual(['1', '2']))
  })

  it('goes out with the page when the tab is closed', async () => {
    const { fake, session, editor } = await open()
    editor.draw(element('2'))
    session.changed()
    expect(session.flushBeforeUnload()).toBe(false)
    // The page is gone: nothing else can send it.
    session.stop()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.changes[0]!.elements!.map((item) => item.id)).toEqual(['2'])
  })

  it('keeps the tab open when it is too much to go out with the page', async () => {
    const { session, editor } = await open()
    editor.draw(element('2', 1, { text: 'x'.repeat(70_000) }))
    session.changed()
    expect(session.flushBeforeUnload()).toBe(true)
  })
})

describe('what others change', () => {
  it('is merged when it is the next revision; a person\'s change cannot be undone here', async () => {
    const { session, editor, change, loads } = await open()
    change({ elements: [element('2')] })
    expect(editor.get('2')).toBeDefined()
    expect(editor.applied).toEqual([{ elements: ['2'], undoable: false, appState: null }])
    change({ elements: [element('9')] })
    expect(editor.get('9')).toBeUndefined()
    session.changed()
    await settle()
    expect(loads()).toBe(1)
  })

  it('is not sent back', async () => {
    const { fake, session, change } = await open()
    change({ elements: [element('2')], appState: { viewBackgroundColor: '#eeeeee' } })
    session.changed()
    await settle()
    expect(fake.state.changes).toEqual([])
  })

  it('can be undone here when an Agent, another program or an old version changed it', async () => {
    const { editor, change } = await open()
    change({ revision: 2, clientId: null, by: agentActor(), elements: [element('2')] })
    change({ revision: 3, clientId: null, by: { kind: 'file', agentId: null, agentName: null }, elements: [element('3')] })
    change({ revision: 4, restoredVersionId: 'v1', elements: [element('4')] })
    change({ revision: 5, elements: [element('5')] })
    expect(editor.applied.map((change) => change.undoable)).toEqual([true, true, true, false])
  })

  it('cannot be undone here when Loop Now itself drew it', async () => {
    const { editor, change } = await open()
    change({ clientId: null, by: platformActor, elements: [element('2')] })
    expect(editor.applied).toEqual([{ elements: ['2'], undoable: false, appState: null }])
  })

  it('that this window sent itself only counts as the next revision', async () => {
    const { fake, session, editor, change, loads } = await open()
    editor.draw(element('2'))
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    change({ clientId: fake.state.changes[0]!.clientId, elements: [element('2')] })
    expect(editor.applied).toEqual([])
    change({ revision: 3, elements: [element('3')] })
    expect(editor.applied.map((change) => change.elements)).toEqual([['3']])
    expect(loads()).toBe(1)
  })

  it('is asked for again after a gap, when it was too much for a message, and after a reconnect that missed something', async () => {
    const { fake, editor, change, loads, source, drawing } = await open()
    const content = fake.contentOf(drawing.id)
    content.elements.push(element('2'), element('3'))
    content.revision = 4
    change({ revision: 4, elements: [element('3')] })
    await waitFor(() => expect(editor.get('2')).toBeDefined())
    expect(loads()).toBe(2)
    content.elements.push(element('4'))
    content.revision = 5
    change({ revision: 5, elements: null })
    await waitFor(() => expect(editor.get('4')).toBeDefined())
    content.elements.push(element('5'))
    content.revision = 6
    source.emit('snapshot', { drawing, revision: 6 })
    await waitFor(() => expect(editor.get('5')).toBeDefined())
    source.emit('snapshot', { drawing, revision: 6 })
    await settle()
    expect(loads()).toBe(4)
    expect(editor.applied.every((change) => !change.undoable)).toBe(true)
  })

  it('does not bring back what was deleted so long ago that the server no longer lists it', async () => {
    const { fake, session, editor, change, drawing } = await open({ elements: [element('1'), element('2')] })
    const content = fake.contentOf(drawing.id)
    content.elements = [element('1')]
    content.revision = 9
    editor.draw(element('3'))
    change({ revision: 9, elements: null })
    await waitFor(() => expect(editor.get('2')?.isDeleted).toBe(true))
    expect(editor.get('3')?.isDeleted).toBe(false)
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.changes[0]!.elements!.map((item) => item.id)).toEqual(['3'])
  })

  it('waits until the editor is there', async () => {
    const { session, change } = await open({ attach: false })
    change({ elements: [element('2')] })
    const { editor, port } = fakeEditor(session.getState().content!)
    session.attach(port)
    expect(editor.get('2')).toBeDefined()
  })
})

describe('the drawing itself', () => {
  it('has its new name, and says when it is gone', async () => {
    const { session, source, drawing } = await open()
    source.emit('drawing.changed', { drawing: { ...drawing, name: 'Renamed' } })
    expect(session.getState().drawing?.name).toBe('Renamed')
    source.emit('drawing.removed', { drawingId: drawing.id, projectId: drawing.projectId })
    expect(session.getState().phase).toBe('gone')
    source.emit('snapshot', { drawing, revision: 1 })
    await waitFor(() => expect(session.getState().phase).toBe('ready'))
  })
})

describe('pictures', () => {
  const picture = { mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgo=' }

  it('are given to the server before the element that shows them, once', async () => {
    const { fake, session, editor } = await open()
    editor.files.abc = picture
    editor.draw(element('2', 1, { type: 'image', fileId: 'abc' }))
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    expect(fake.state.requests.slice(-2)).toEqual([`PUT /drawings/${session.id}/files/abc`, `POST /drawings/${session.id}/changes`])
    const saved = fake.contentOf(session.id).files.get('abc')!
    expect(saved.type).toBe('image/png')
    expect([...new Uint8Array(saved.bytes)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    editor.draw(element('2', 2, { type: 'image', fileId: 'abc' }))
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(2))
    expect(fake.state.requests.filter((line) => line.startsWith('PUT'))).toHaveLength(1)
  })

  it('that the server refuses do not hold back the rest of the drawing', async () => {
    const { fake, session, editor } = await open()
    server.use(http.put(apiUrl('/drawings/:id/files/:fileId'), () => HttpResponse.json({ error: { code: 'payload_too_large', message: 'x' } }, { status: 413 })))
    editor.files.abc = picture
    editor.draw(element('2', 1, { type: 'image', fileId: 'abc' }))
    session.changed()
    await waitFor(() => expect(fake.state.changes).toHaveLength(1))
    await waitFor(() => expect(session.getState().save).toBe('picture'))
    editor.draw(element('2', 2, { type: 'image', fileId: 'abc', isDeleted: true }))
    session.changed()
    await waitFor(() => expect(session.getState().save).toBe('ok'))
  })

  it('that others added are fetched when their element arrives, and those of the drawing when it opens', async () => {
    const shown = element('1', 1, { type: 'image', fileId: 'first' })
    const { fake, editor, change, session, port } = await open({ elements: [shown], attach: false })
    const files = fake.contentOf(session.id).files
    files.set('first', { type: 'image/png', bytes: new Uint8Array([1, 2]).buffer })
    files.set('second', { type: 'image/svg+xml', bytes: new Uint8Array([3]).buffer })
    session.attach(port)
    await waitFor(() => expect(editor.files.first).toMatchObject({ mimeType: 'image/png', dataURL: 'data:image/png;base64,AQI=' }))
    change({ elements: [element('2', 1, { type: 'image', fileId: 'second' })] })
    await waitFor(() => expect(editor.files.second).toMatchObject({ mimeType: 'image/svg+xml' }))
    expect(fake.state.requests.filter((line) => line.startsWith('PUT'))).toEqual([])
  })
})

it('tells who listens about each change of its state, and no more after it ended', async () => {
  const { session, source, drawing } = await open()
  const heard = vi.fn()
  const stop = session.subscribe(heard)
  source.emit('drawing.changed', { drawing: { ...drawing, name: 'A' } })
  expect(heard).toHaveBeenCalledTimes(1)
  stop()
  source.emit('drawing.changed', { drawing: { ...drawing, name: 'B' } })
  expect(heard).toHaveBeenCalledTimes(1)
})

describe('the Agents drawing in it', () => {
  const agent = agentActor()

  it('are those the server tells of, from the first moment on', async () => {
    const { session, source, drawing } = await open()
    expect(session.getState().agentsDrawing).toEqual([])
    source.emit('agents.drawing', { agents: [agent] })
    expect(session.getState().agentsDrawing).toEqual([agent])
    source.emit('agents.drawing', { agents: [] })
    expect(session.getState().agentsDrawing).toEqual([])
    source.emit('snapshot', { drawing, revision: 1, agentsDrawing: [agent] })
    expect(session.getState().agentsDrawing).toEqual([agent])
  })

  it('are nobody once the connection is lost or the drawing is gone', async () => {
    const { session, source, drawing } = await open()
    source.emit('agents.drawing', { agents: [agent] })
    source.fail()
    expect(session.getState().agentsDrawing).toEqual([])
    const again = await open()
    again.source.emit('agents.drawing', { agents: [agent] })
    again.source.emit('drawing.removed', { drawingId: again.drawing.id, projectId: drawing.projectId })
    expect(again.session.getState().agentsDrawing).toEqual([])
  })
})
