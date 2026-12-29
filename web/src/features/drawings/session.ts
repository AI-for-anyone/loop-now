import { api, ApiError, call, deviceAuth, type Schemas } from '@/api/client'
import { checkDeviceSession } from '@/api/devices'
import { connectDrawingEvents, type DrawingEvent } from '@/api/events'
import { base64Of, bytesOf } from './picture-bytes'

export type DrawingElement = Schemas['DrawingElement']
export type DrawingAppState = Schemas['DrawingAppState']
export type PictureFile = { id: string; mimeType: string; dataURL: string }

// The editor as the session sees it (editor/port.ts has the real one): the session knows nothing of Excalidraw.
export interface EditorPort {
  // All elements that are worth saving, the deleted ones included.
  elements: () => readonly DrawingElement[]
  appState: () => DrawingAppState
  files: () => Readonly<Record<string, { mimeType: string; dataURL: string }>>
  // Merges what others changed, element by element. Undoable: ⌘Z takes it back. So it does with what Agents and programs did, not with
  // what another person drew, and not with what Loop Now keeps up to date itself.
  apply: (change: { elements: readonly DrawingElement[]; appState: DrawingAppState | null; undoable: boolean }) => void
  addFiles: (files: PictureFile[]) => void
}

export interface DrawingSessionState {
  // waiting: the server did not answer yet, asking again. gone: deleted, or its file is not there. unreadable: the file is not a drawing.
  phase: 'loading' | 'waiting' | 'ready' | 'gone' | 'unreadable' | 'too_large'
  drawing: Schemas['Drawing'] | null
  // What an editor that opens now begins with.
  content: Schemas['DrawingContent'] | null
  // The Agents drawing in it now, as far as the server tells.
  agentsDrawing: readonly Schemas['DrawingActor'][]
  // Whether what was drawn here is saved. retrying: not yet, sent again and again. too_large, refused: not, until it changes. picture: all but a picture.
  save: 'ok' | 'retrying' | 'too_large' | 'refused' | 'picture'
}

const NOBODY: DrawingSessionState['agentsDrawing'] = []

interface Timing {
  sendMs: number
  retryMs: number
  timeoutMs: number
}

// Browsers let a request finish after its page is closed only up to 64 KiB.
const MAX_LAST_WORDS = 60_000

const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const keyOf = (element: DrawingElement) => `${element.version}:${element.versionNonce ?? 0}`
const isNewer = (a: DrawingElement, b: DrawingElement | undefined) => !b || a.version > b.version || (a.version === b.version && (a.versionNonce ?? 0) < (b.versionNonce ?? 0))
const pictureOf = (element: DrawingElement) => (element.type === 'image' && !element.isDeleted && typeof element.fileId === 'string' ? element.fileId : null)

// What is drawn and not saved yet, in a form that no longer needs the editor.
interface Unsaved {
  elements: DrawingElement[]
  appState: DrawingAppState
}

// One drawing in this window and its connection to the server. It follows the drawing's events, brings the content in step with them
// (GET /drawings/{drawingId}/events tells how revisions are compared), and sends what the person draws in small groups. It outlives
// its editor for as long as something is not saved.
export class DrawingSession {
  private state: DrawingSessionState = { phase: 'loading', drawing: null, content: null, agentsDrawing: NOBODY, save: 'ok' }
  private listeners = new Set<() => void>()
  private readonly clientId = randomId()
  private readonly timing: Timing
  private disconnect: (() => void) | null = null
  private port: EditorPort | null = null
  private closed = false

  private revision: number | null = null
  private loading = false
  // Arrived before the content or the editor was there.
  private waiting: Extract<DrawingEvent, { type: 'content.changed' }>[] = []

  // The state of each element and setting the server has, as far as this window knows.
  private savedElements = new Map<string, string>()
  private savedSettings = new Map<string, string>()
  private savedPictures = new Set<string>()
  private refusedPictures = new Set<string>()
  // Left by an editor that is gone.
  private left: (Unsaved & { files: ReturnType<EditorPort['files']> }) | null = null
  private fetching = new Set<string>()

  private sendTimer: ReturnType<typeof setTimeout> | null = null
  private loadTimer: ReturnType<typeof setTimeout> | null = null
  private pictureTimer: ReturnType<typeof setTimeout> | null = null
  private sending = false

  readonly id: string

  constructor(id: string, timing: Partial<Timing> = {}) {
    this.id = id
    this.timing = { sendMs: 300, retryMs: 2000, timeoutMs: 15_000, ...timing }
    this.connect()
  }

  // ---- State ----

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(change: Partial<DrawingSessionState>) {
    const keys = Object.keys(change) as (keyof DrawingSessionState)[]
    if (keys.every((key) => this.state[key] === change[key])) return
    this.state = { ...this.state, ...change }
    this.listeners.forEach((listener) => listener())
  }

  // ---- Connection and content ----

  private connect() {
    this.disconnect = connectDrawingEvents(this.id, {
      onEvent: this.receive,
      // Without the connection nobody knows who draws; the next snapshot tells.
      onState: (state) => {
        if (state !== 'open') this.set({ agentsDrawing: NOBODY })
      },
      onClosed: async () => {
        if (deviceAuth.door() !== 'local' && !(await checkDeviceSession())) return false
        // A drawing that is not there has no events; asking for it says which it is.
        if (this.revision === null) await this.load()
        return this.state.phase !== 'gone'
      },
    })
  }

  private receive = (event: DrawingEvent) => {
    switch (event.type) {
      case 'snapshot':
        this.set({ drawing: event.data.drawing, agentsDrawing: event.data.agentsDrawing ?? NOBODY })
        if (this.state.phase !== 'ready' || event.data.revision !== this.revision) void this.load()
        // The connection was away and is back: what could not be sent goes now.
        if (this.state.save === 'retrying') void this.send()
        return
      case 'content.changed':
        this.waiting.push(event)
        this.drain()
        return
      case 'agents.drawing':
        this.set({ agentsDrawing: event.data.agents.length > 0 ? event.data.agents : NOBODY })
        return
      case 'drawing.changed': {
        const { drawing } = event.data
        this.set({ drawing })
        if (drawing.readable && (this.state.phase === 'unreadable' || this.state.phase === 'too_large')) void this.load()
        return
      }
      case 'drawing.removed':
        this.revision = null
        this.set({ phase: 'gone', agentsDrawing: NOBODY })
    }
  }

  private async load() {
    if (this.loading) return
    this.loading = true
    if (this.loadTimer !== null) clearTimeout(this.loadTimer)
    this.loadTimer = null
    try {
      const content = await call(api.GET('/drawings/{drawingId}', { params: { path: { drawingId: this.id } }, signal: AbortSignal.timeout(this.timing.timeoutMs) }))
      this.loading = false
      if (!this.disconnect) return
      this.bringIn(content)
      this.set({ phase: 'ready', drawing: content.drawing })
      this.drain()
      this.changed()
    } catch (error) {
      this.loading = false
      if (!this.disconnect) return
      const phase = error instanceof ApiError ? ({ 404: 'gone', 409: 'unreadable', 413: 'too_large' } as const)[error.status] : undefined
      if (phase) {
        this.set({ phase })
        return
      }
      // An editor that is open goes on; it is only behind for a while.
      if (this.state.phase !== 'ready') this.set({ phase: 'waiting' })
      this.loadTimer = setTimeout(() => void this.load(), this.timing.retryMs)
    }
  }

  // The whole content, asked for: the beginning, or what makes up for changes that were missed.
  private bringIn(content: Schemas['DrawingContent']) {
    const all = [...content.elements, ...content.deletedElements]
    content.fileIds.forEach((id) => this.savedPictures.add(id))
    if (this.port) {
      const listed = new Set(all.map((element) => element.id))
      // The server had it and no longer lists it at all: it was deleted long ago, and must not come back from here.
      const forgotten = this.port
        .elements()
        .filter((element) => !element.isDeleted && !listed.has(element.id) && this.savedElements.get(element.id) === keyOf(element))
        .map((element) => ({ ...element, isDeleted: true, version: element.version + 1 }))
      this.apply([...all, ...forgotten], content.appState, false)
      this.revision = content.revision
      return
    }
    const elements = new Map(all.map((element) => [element.id, element]))
    all.forEach((element) => this.savedElements.set(element.id, keyOf(element)))
    for (const element of this.left?.elements ?? []) if (isNewer(element, elements.get(element.id))) elements.set(element.id, element)
    this.revision = content.revision
    this.set({ content: { ...content, elements: [...elements.values()].filter((element) => !element.isDeleted), deletedElements: [...elements.values()].filter((element) => element.isDeleted), appState: { ...content.appState, ...this.left?.appState } } })
  }

  private apply(elements: readonly DrawingElement[], appState: DrawingAppState | null, undoable: boolean) {
    if (!this.port) return
    // A setting changed here and not saved yet stays as it is here.
    const unsaved = this.unsaved().appState
    const settings = appState && Object.fromEntries(Object.entries(appState).filter(([name]) => !(name in unsaved)))
    elements.forEach((element) => this.savedElements.set(element.id, keyOf(element)))
    for (const [name, value] of Object.entries(settings ?? {})) this.savedSettings.set(name, JSON.stringify(value))
    this.port.apply({ elements, appState: settings, undoable })
    for (const element of elements) {
      const fileId = pictureOf(element)
      if (fileId) this.savedPictures.add(fileId)
    }
    this.fetchPictures()
  }

  private drain() {
    while (this.waiting.length > 0) {
      if (this.revision === null || this.loading || !this.port) return
      const { data } = this.waiting.shift()!
      if (data.revision <= this.revision) continue
      if (data.revision > this.revision + 1 || !data.elements) {
        void this.load()
        return
      }
      this.revision = data.revision
      if (data.clientId === this.clientId) data.elements.forEach((element) => this.savedElements.set(element.id, keyOf(element)))
      else this.apply(data.elements, data.appState, data.by.kind === 'agent' || data.by.kind === 'file' || data.restoredVersionId !== null)
    }
  }

  // ---- The editor ----

  // The editor holds the content now. The return value takes it away again; what it had not sent is kept.
  attach(port: EditorPort): () => void {
    const unsaved = new Set(this.left?.elements.map((element) => element.id))
    this.port = port
    // Opening a drawing writes nothing, also when the editor repairs elements or fills in settings while it loads them.
    for (const element of port.elements()) if (!unsaved.has(element.id)) this.savedElements.set(element.id, keyOf(element))
    for (const [name, value] of Object.entries(port.appState())) if (!(name in (this.left?.appState ?? {}))) this.savedSettings.set(name, JSON.stringify(value))
    this.left = null
    this.fetchPictures()
    this.drain()
    if (unsaved.size > 0) this.changed()
    return () => {
      if (this.port !== port) return
      const elements = port.elements()
      const appState = port.appState()
      this.left = { ...this.unsaved(), files: { ...port.files() } }
      this.port = null
      const { content } = this.state
      if (content) this.set({ content: { ...content, elements: elements.filter((element) => !element.isDeleted), deletedElements: elements.filter((element) => element.isDeleted), appState } })
    }
  }

  // Something in the editor changed, or may have.
  changed = () => {
    if (this.sendTimer !== null || this.sending || !this.disconnect) return
    this.sendTimer = setTimeout(() => void this.send(), this.state.save === 'retrying' ? this.timing.retryMs : this.timing.sendMs)
  }

  // Send now what is not saved, without waiting for more.
  flush() {
    if (this.isUnsaved()) void this.send()
  }

  private unsaved(): Unsaved {
    const elements = this.port ? this.port.elements() : (this.left?.elements ?? [])
    const settings = this.port ? this.port.appState() : (this.left?.appState ?? {})
    return {
      elements: elements.filter((element) => {
        const saved = this.savedElements.get(element.id)
        return saved === undefined ? !element.isDeleted : saved !== keyOf(element)
      }),
      appState: Object.fromEntries(Object.entries(settings).filter(([name, value]) => this.savedSettings.get(name) !== JSON.stringify(value))),
    }
  }

  isUnsaved(): boolean {
    const { elements, appState } = this.unsaved()
    return elements.length > 0 || Object.keys(appState).length > 0
  }

  private body({ elements, appState }: Unsaved): Schemas['DrawingChanges'] {
    return { clientId: this.clientId, ...(elements.length > 0 && { elements }), ...(Object.keys(appState).length > 0 && { appState }) }
  }

  private pictures(elements: readonly DrawingElement[]) {
    const files = this.port?.files() ?? this.left?.files ?? {}
    return [...new Set(elements.map(pictureOf))].flatMap((id) => (id && files[id] && !this.savedPictures.has(id) && !this.refusedPictures.has(id) ? [{ id, ...files[id] }] : []))
  }

  private async send() {
    if (this.sending || !this.disconnect) return
    if (this.sendTimer !== null) clearTimeout(this.sendTimer)
    this.sendTimer = null
    const unsaved = this.unsaved()
    if (unsaved.elements.length === 0 && Object.keys(unsaved.appState).length === 0) {
      this.set({ save: this.savedState() })
      this.endWhenDone()
      return
    }
    this.sending = true
    // As they are now: the editor goes on changing them while the request is under way.
    const elements = unsaved.elements.map((element) => [element.id, keyOf(element)] as const)
    const body = structuredClone(this.body(unsaved))
    try {
      for (const { id, mimeType, dataURL } of this.pictures(unsaved.elements)) await this.sendPicture(id, mimeType, dataURL)
      await call(api.POST('/drawings/{drawingId}/changes', { params: { path: { drawingId: this.id } }, body, signal: AbortSignal.timeout(this.timing.timeoutMs) }))
      elements.forEach(([id, key]) => this.savedElements.set(id, key))
      for (const [name, value] of Object.entries(body.appState ?? {})) this.savedSettings.set(name, JSON.stringify(value))
      this.sending = false
      this.set({ save: this.savedState() })
      if (this.isUnsaved()) this.changed()
      this.endWhenDone()
    } catch (error) {
      this.sending = false
      const status = error instanceof ApiError ? error.status : 0
      if (status === 404) {
        this.revision = null
        this.set({ phase: 'gone' })
        this.endWhenDone()
      } else if (status === 413) this.set({ save: 'too_large' })
      else if (status === 422) this.set({ save: 'refused' })
      else {
        this.set({ save: 'retrying' })
        this.changed()
      }
    }
  }

  private savedState(): DrawingSessionState['save'] {
    if (this.refusedPictures.size === 0) return 'ok'
    const shown = this.port?.elements() ?? this.left?.elements ?? []
    return shown.some((element) => this.refusedPictures.has(pictureOf(element) ?? '')) ? 'picture' : 'ok'
  }

  private async sendPicture(fileId: string, mimeType: string, dataURL: string) {
    try {
      const bytes = bytesOf(dataURL)
      await call(
        api.PUT('/drawings/{drawingId}/files/{fileId}', {
          params: { path: { drawingId: this.id, fileId } },
          body: bytes as unknown as string,
          bodySerializer: (body: unknown) => body as Uint8Array<ArrayBuffer>,
          headers: { 'Content-Type': mimeType },
          signal: AbortSignal.timeout(this.timing.timeoutMs * 4),
        }),
      )
      this.savedPictures.add(fileId)
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 413 && error.status !== 422)) throw error
      this.refusedPictures.add(fileId)
    }
  }

  private fetchPictures() {
    const { port } = this
    if (!port) return
    const files = port.files()
    const missing = new Set(port.elements().filter((element) => this.savedElements.has(element.id)).map(pictureOf).filter((id) => id !== null && !files[id] && !this.fetching.has(id)) as string[])
    for (const fileId of missing) {
      this.fetching.add(fileId)
      void this.fetchPicture(fileId).then(
        (file) => {
          this.fetching.delete(fileId)
          this.savedPictures.add(fileId)
          this.port?.addFiles([file])
        },
        (error: unknown) => {
          // Not there: it stays an empty frame. Otherwise ask again.
          if (error instanceof ApiError && error.status === 404) return
          this.fetching.delete(fileId)
          this.pictureTimer ??= setTimeout(() => {
            this.pictureTimer = null
            this.fetchPictures()
          }, this.timing.retryMs)
        },
      )
    }
  }

  private async fetchPicture(fileId: string): Promise<PictureFile> {
    let type = ''
    const bytes = await call(
      api.GET('/drawings/{drawingId}/files/{fileId}', { params: { path: { drawingId: this.id, fileId } }, parseAs: 'arrayBuffer' }).then((result) => {
        type = result.response.headers.get('Content-Type') ?? ''
        return result
      }),
    )
    const mimeType = type.split(';')[0]!.trim()
    return { id: fileId, mimeType, dataURL: `data:${mimeType};base64,${base64Of(new Uint8Array(bytes))}` }
  }

  // ---- The end ----

  // The page is being closed: what is not saved goes out with it. True when it is too much for that, or the server does not answer, and
  // the browser should ask the person first.
  flushBeforeUnload(): boolean {
    const unsaved = this.unsaved()
    if (!this.isUnsaved() || this.state.phase === 'gone') return false
    const body = this.body(unsaved)
    if (this.state.save === 'retrying' || this.pictures(unsaved.elements).length > 0 || new Blob([JSON.stringify(body)]).size > MAX_LAST_WORDS) {
      void this.send()
      return true
    }
    void call(api.POST('/drawings/{drawingId}/changes', { params: { path: { drawingId: this.id } }, body, keepalive: true })).catch(() => {})
    return false
  }

  // Nobody looks at the drawing any more. The connection ends when everything is saved.
  close() {
    this.closed = true
    this.endWhenDone()
    if (this.disconnect) this.flush()
  }

  private endWhenDone() {
    if (this.closed && !this.sending && (this.state.phase === 'gone' || !this.isUnsaved())) this.stop()
  }

  // Open it again: after close, or when a drawing that was gone is back.
  reopen() {
    this.closed = false
    this.revision = null
    this.waiting = []
    this.set({ phase: 'loading' })
    if (!this.disconnect || this.state.drawing === null) {
      this.stop()
      this.connect()
    } else void this.load()
  }

  get isStopped() {
    return this.disconnect === null
  }

  stop() {
    this.disconnect?.()
    this.disconnect = null
    for (const timer of [this.sendTimer, this.loadTimer, this.pictureTimer]) if (timer !== null) clearTimeout(timer)
    this.sendTimer = this.loadTimer = this.pictureTimer = null
  }
}
