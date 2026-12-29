import { http, HttpResponse, type HttpHandler } from 'msw'
import type { Schemas } from '@/api/client'
import { apiUrl, defaultProject, errorBody } from './api'

type Drawing = Schemas['Drawing']
type Element = Schemas['DrawingElement']

let seq = 0
export const person: Schemas['DrawingActor'] = { kind: 'person', agentId: null, agentName: null }
export const agentActor = (name = 'loop-now-web'): Schemas['DrawingActor'] => ({ kind: 'agent', agentId: '00000000-0000-7000-8000-0000000000aa', agentName: name })
export const platformActor: Schemas['DrawingActor'] = { kind: 'platform', agentId: null, agentName: null }

export function makeDrawing(overrides: Partial<Drawing> = {}): Drawing {
  const number = ++seq
  const name = overrides.name ?? `Plan ${number}`
  return {
    id: `00000000-0000-7000-8000-00000d${String(number).padStart(6, '0')}`,
    projectId: defaultProject.id,
    name,
    path: `drawings/${name}.excalidraw`,
    createdAt: '2026-10-12T08:00:00Z',
    updatedAt: '2026-10-12T08:00:00Z',
    updatedBy: person,
    elementCount: 1,
    readable: true,
    progress: false,
    ...overrides,
  }
}

export const element = (id: string, version = 1, more: Partial<Element> = {}): Element => ({ id, type: 'rectangle', version, versionNonce: 1, index: `a${id}`, isDeleted: false, ...more })

const newer = (a: Element, b: Element | undefined) => !b || a.version > b.version || (a.version === b.version && (a.versionNonce ?? 0) < (b.versionNonce ?? 0))

// The server's part of drawings, as the contract has it: a list and the content of each. What it was asked is in `requests`, in order; set
// `refuse` to answer the next requests that save with an error.
export function fakeDrawings(initial: Drawing[] = []) {
  const state = {
    drawings: [...initial],
    deleted: new Map<string, Drawing>(),
    content: new Map<string, { revision: number; elements: Element[]; appState: Schemas['DrawingAppState']; files: Map<string, { type: string; bytes: ArrayBuffer }> }>(),
    versions: new Map<string, { version: Schemas['DrawingVersion']; file: Schemas['DrawingFile'] }[]>(),
    requests: [] as string[],
    changes: [] as Schemas['DrawingChanges'][],
    created: [] as Schemas['DrawingInput'][],
    refuse: null as null | (() => Response),
  }
  const contentOf = (id: string) => {
    if (!state.content.has(id)) state.content.set(id, { revision: 1, elements: [], appState: {}, files: new Map() })
    return state.content.get(id)!
  }
  const find = (id: unknown) => state.drawings.find((drawing) => drawing.id === id)
  const missing = () => HttpResponse.json(errorBody('not_found'), { status: 404 })
  const note = (request: Request) => state.requests.push(`${request.method} ${new URL(request.url).pathname.replace(/^.*\/api\/v1/, '')}`)
  const freeName = (name: string, projectId: string) => {
    const taken = new Set(state.drawings.filter((drawing) => drawing.projectId === projectId).map((drawing) => drawing.name.toLowerCase()))
    if (!taken.has(name.toLowerCase())) return name
    let number = 2
    while (taken.has(`${name} ${number}`.toLowerCase())) number++
    return `${name} ${number}`
  }
  const handlers: HttpHandler[] = [
    http.get(apiUrl('/drawings'), ({ request }) => {
      const projectId = new URL(request.url).searchParams.get('projectId')
      return HttpResponse.json({ drawings: state.drawings.filter((drawing) => !projectId || drawing.projectId === projectId) })
    }),
    http.post(apiUrl('/projects/:projectId/drawings'), async ({ request, params }) => {
      note(request)
      const input = (await request.json()) as Schemas['DrawingInput']
      state.created.push(input)
      const projectId = String(params.projectId)
      const drawing = makeDrawing({ projectId, name: freeName(input.name ?? find(input.copyOf)?.name ?? 'Untitled', projectId), elementCount: input.scene?.elements.length ?? 0 })
      state.drawings.unshift(drawing)
      return HttpResponse.json(drawing, { status: 201 })
    }),
    http.post(apiUrl('/projects/:projectId/progress-drawing'), ({ request, params }) => {
      note(request)
      const projectId = String(params.projectId)
      const there = state.drawings.find((drawing) => drawing.projectId === projectId && drawing.progress)
      if (there) return HttpResponse.json(there)
      const drawing = makeDrawing({ projectId, name: freeName('Progress', projectId), progress: true, updatedBy: platformActor })
      state.drawings.unshift(drawing)
      return HttpResponse.json(drawing)
    }),
    http.get(apiUrl('/drawings/:id'), ({ request, params }) => {
      note(request)
      const drawing = find(params.id)
      if (!drawing) return missing()
      if (!drawing.readable) return HttpResponse.json(errorBody('drawing_unreadable'), { status: 409 })
      const { revision, elements, appState, files } = contentOf(drawing.id)
      return HttpResponse.json({ drawing, revision, elements: elements.filter((item) => !item.isDeleted), deletedElements: elements.filter((item) => item.isDeleted), appState, fileIds: [...files.keys()] } satisfies Schemas['DrawingContent'])
    }),
    http.patch(apiUrl('/drawings/:id'), async ({ request, params }) => {
      note(request)
      const drawing = find(params.id)
      if (!drawing) return missing()
      const { name } = (await request.json()) as Schemas['DrawingRename']
      if (state.drawings.some((other) => other !== drawing && other.projectId === drawing.projectId && other.name.toLowerCase() === name.toLowerCase())) return HttpResponse.json(errorBody('name_conflict'), { status: 409 })
      const renamed = { ...drawing, name, path: `drawings/${name}.excalidraw` }
      state.drawings[state.drawings.indexOf(drawing)] = renamed
      return HttpResponse.json(renamed)
    }),
    http.delete(apiUrl('/drawings/:id'), ({ request, params }) => {
      note(request)
      const drawing = find(params.id)
      if (!drawing) return missing()
      state.drawings.splice(state.drawings.indexOf(drawing), 1)
      state.deleted.set(drawing.id, drawing)
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(apiUrl('/drawings/:id/undelete'), ({ request, params }) => {
      note(request)
      const drawing = state.deleted.get(String(params.id)) ?? find(params.id)
      if (!drawing) return missing()
      state.deleted.delete(drawing.id)
      if (!find(drawing.id)) state.drawings.unshift(drawing)
      return HttpResponse.json(drawing)
    }),
    http.post(apiUrl('/drawings/:id/changes'), async ({ request, params }) => {
      note(request)
      if (state.refuse) return state.refuse()
      if (!find(params.id)) return missing()
      const body = (await request.json()) as Schemas['DrawingChanges']
      state.changes.push(body)
      const content = contentOf(String(params.id))
      for (const item of body.elements ?? []) {
        const at = content.elements.findIndex((old) => old.id === item.id)
        if (!newer(item, content.elements[at])) continue
        if (at < 0) content.elements.push(item)
        else content.elements[at] = item
      }
      Object.assign(content.appState, body.appState)
      content.revision++
      return HttpResponse.json({ revision: content.revision })
    }),
    http.put(apiUrl('/drawings/:id/files/:fileId'), async ({ request, params }) => {
      note(request)
      if (state.refuse) return state.refuse()
      contentOf(String(params.id)).files.set(String(params.fileId), { type: request.headers.get('Content-Type') ?? '', bytes: await request.arrayBuffer() })
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(apiUrl('/drawings/:id/files/:fileId'), ({ request, params }) => {
      note(request)
      const file = contentOf(String(params.id)).files.get(String(params.fileId))
      return file ? new HttpResponse(file.bytes, { headers: { 'Content-Type': file.type } }) : missing()
    }),
    http.get(apiUrl('/drawings/:id/versions'), ({ params }) => HttpResponse.json({ versions: (state.versions.get(String(params.id)) ?? []).map((entry) => entry.version) })),
    http.get(apiUrl('/drawings/:id/versions/:versionId'), ({ params }) => {
      const entry = state.versions.get(String(params.id))?.find((one) => one.version.id === params.versionId)
      return entry ? HttpResponse.json(entry.file) : missing()
    }),
    http.post(apiUrl('/drawings/:id/versions/:versionId/restore'), ({ request, params }) => {
      note(request)
      return HttpResponse.json({ revision: ++contentOf(String(params.id)).revision })
    }),
  ]
  return { state, contentOf, handlers }
}
