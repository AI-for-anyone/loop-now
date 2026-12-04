// The extension's service worker: it connects to the Loop Now server on this computer (found as connection.ts says: a
// development folder's loop-now.json, a pairing the person made, or Chrome's native messaging), keeps the Agent tabs in the shared
// "Loop Now" tab group (with the tabs the person hands over to an Agent from the popup), and does the browser tools'
// work in them. Reading uses chrome.scripting, and a screenshot of a tab in front chrome.tabs.captureVisibleTab; acting
// (clicking, typing, pressing keys, uploading files) and a screenshot of a tab that is not in front attach the debugger
// (Chrome shows its "started debugging" bar then), which lets go after IDLE_DETACH_MS without use. Nothing an Agent does
// changes which tab the person sees, and no file chooser it opens shows a system window (see choosers.ts).
import { captureIfFront } from './capture.ts'
import { chooserNote, Choosers } from './choosers.ts'
import { Fronts, NO_WINDOW, Openings } from './fronts.ts'
import { findServer, loopbackServer, NATIVE_HOST, pairWith, type Source } from './connection.ts'
import { keyEvents, parseKey } from './keys.ts'
import { Owned, type OwnedTab, type OwnerLabel } from './owned.ts'
import { soon } from './soon.ts'

// BUILD_ID is stamped by the build; build-id.txt in the folder says which build is on disk. When Loop Now replaced the
// folder with a newer build, the extension reloads itself to run it.
const BUILD_ID = '__BUILD_ID__'
const CONNECT_PATH = '/browser-extension/v1/connect'
const PING_MS = 20_000
// Chrome keeps its "started debugging" bar about 5 s after the debugger lets go, so the bar goes about 15 s after the
// last input (measured on Chrome 158 by TestRealChromeDebuggerBar).
const IDLE_DETACH_MS = 10_000
const LOAD_WAIT_MS = 20_000
const GROUP_TITLE = 'Loop Now'
const MAX_SCREENSHOT_WIDTH = 1600
const REQUEST_TIMEOUT_MS = 15_000
// How long upload_file waits for the file chooser its click opens (a page may open it a moment later).
const CHOOSER_WAIT_MS = 5_000
// How long a click on a page with a file field still waits for a chooser the page opens a moment after it (a page's
// "one second later" comes 1 to 2 s later in a tab in the background, where Chrome runs timers once a second).
const LATE_CHOOSER_MS = 2_000
// The attribute that marks an element for the debugger to find (page.ts).
const MARK = 'data-loop-now-mark'
// How soon after an Agent tab's page said it opens a tab or window the new one must come to be taken as its.
const OPENING_MS = 3_000

type State = 'connecting' | 'connected' | 'offline' | 'refused' | 'no-config'

let ws: WebSocket | null = null
let state: State = 'offline'
let refusal = ''
let server = ''
let source: Source | '' = ''
let pingTimer: ReturnType<typeof setInterval> | undefined
let owned = new Owned()
let groupId: number | undefined
const loaded = restore()

// ---- What is kept while Chrome runs (the worker stops when idle; tab ids last until Chrome restarts) ----

async function restore(): Promise<void> {
  const got = await chrome.storage.session.get(['tabs', 'groupId'])
  owned = Owned.from(got.tabs as OwnedTab[] | undefined)
  groupId = typeof got.groupId === 'number' ? got.groupId : undefined
  // Tabs closed while the worker was stopped.
  for (const t of owned.list()) {
    try {
      await chrome.tabs.get(t.tabId)
    } catch {
      owned.remove(t.tabId)
    }
  }
  // A debugger session left by a worker that stopped.
  for (const t of owned.list()) chrome.debugger.detach({ tabId: t.tabId }).catch(() => undefined)
  await save()
}

async function save(): Promise<void> {
  await chrome.storage.session.set({ tabs: owned.list(), groupId })
  await badge()
}

async function badge(): Promise<void> {
  const n = owned.agents()
  await chrome.action.setBadgeBackgroundColor({ color: '#f26b3a' })
  await chrome.action.setBadgeText({ text: state === 'connected' && n > 0 ? String(n) : state === 'connected' ? '' : '!' })
  await chrome.action.setTitle({ title: statusText() })
}

function statusText(): string {
  switch (state) {
    case 'connected':
      return chrome.i18n.getMessage('statusConnected')
    case 'connecting':
      return chrome.i18n.getMessage('statusConnecting')
    case 'refused':
      return chrome.i18n.getMessage('statusRefused', [refusal])
    case 'no-config':
      return chrome.i18n.getMessage('statusNoConfig')
  }
  return chrome.i18n.getMessage('statusOffline')
}

// ---- The connection ----

async function readFile(name: string): Promise<string | null> {
  try {
    const r = await fetch(chrome.runtime.getURL(name), { cache: 'no-store' })
    return r.ok ? await r.text() : null
  } catch {
    return null
  }
}

// reloadIfReplaced reloads the extension when the folder on disk holds another build (once per build).
async function reloadIfReplaced(): Promise<boolean> {
  const onDisk = (await readFile('build-id.txt'))?.trim()
  if (!onDisk || onDisk === BUILD_ID || BUILD_ID.startsWith('__')) return false
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor')
  if (reloadedFor === onDisk) return false
  await chrome.storage.local.set({ reloadedFor: onDisk })
  chrome.runtime.reload()
  return true
}

// connecting is the connect() in progress: the worker's start, install and alarm can all call it at once, and a second
// socket would replace the first at the server while a call may be on its way through it.
let connecting: Promise<void> | null = null

function connect(): Promise<void> {
  connecting ??= openSocket().finally(() => {
    connecting = null
  })
  return connecting
}

async function openSocket(): Promise<void> {
  await loaded
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return
  if (await reloadIfReplaced()) return
  const cfg = await findServer({
    folder: async () => JSON.parse((await readFile('loop-now.json')) ?? 'null'),
    paired: async () => ((await chrome.storage.local.get('pairing')).pairing as { server: string; key: string } | undefined) ?? null,
    native: () => chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'connection' }),
  })
  if (!cfg) {
    state = 'no-config'
    server = ''
    source = ''
    await badge()
    return
  }
  server = cfg.server
  source = cfg.source
  const version = await chromeVersion()
  // The handlers go on before anything else is awaited: a socket to this computer can open at once, and an open event
  // without its handler would leave the hello unsaid.
  const sock = new WebSocket(cfg.server.replace(/^http/, 'ws') + CONNECT_PATH)
  ws = sock
  state = 'connecting'
  sock.onopen = () => {
    send(sock, { type: 'hello', key: cfg.key, version: chrome.runtime.getManifest().version, chrome: version, tabs: owned.forServer(), source: cfg.source })
    clearInterval(pingTimer)
    // A message every PING_MS keeps the worker alive while connected (Chrome stops an idle one after 30 s).
    pingTimer = setInterval(() => send(sock, { type: 'ping' }), PING_MS)
  }
  sock.onmessage = (ev) => {
    let m: Message
    try {
      m = JSON.parse(String(ev.data)) as Message
    } catch {
      return
    }
    void onMessage(sock, m)
  }
  sock.onclose = () => {
    if (ws !== sock) return
    ws = null
    clearInterval(pingTimer)
    for (const p of requests.values()) p.reject(new Error(chrome.i18n.getMessage('statusOffline')))
    requests.clear()
    if (state !== 'refused') state = 'offline'
    void badge()
  }
  await badge()
}

// chromeVersion is Chrome's full version (the user agent string only says 158.0.0.0).
async function chromeVersion(): Promise<string> {
  const data = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(hints: string[]): Promise<{ fullVersionList?: { brand: string; version: string }[] }> } }).userAgentData
  try {
    const list = (await data?.getHighEntropyValues(['fullVersionList']))?.fullVersionList ?? []
    const v = list.find((b) => b.brand === 'Google Chrome') ?? list.find((b) => b.brand === 'Chromium')
    if (v) return v.version
  } catch {
    // Fall back to the user agent string.
  }
  return navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? ''
}

function send(sock: WebSocket | null, m: unknown): void {
  if (sock && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m))
}

interface Message {
  type: string
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: string
  close?: number[]
  release?: number[]
}

// Requests to the server for the popup (agents, hand_over), answered by response messages.
const requests = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
let nextRequest = 0

function request(method: string, params: Record<string, unknown>): Promise<unknown> {
  const sock = ws
  if (!sock || sock.readyState !== WebSocket.OPEN || state !== 'connected') return Promise.reject(new Error(statusText()))
  const id = ++nextRequest
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      requests.delete(id)
      reject(new Error(chrome.i18n.getMessage('statusOffline')))
    }, REQUEST_TIMEOUT_MS)
    requests.set(id, {
      resolve: (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      },
    })
    send(sock, { type: 'request', id, method, params })
  })
}

async function onMessage(sock: WebSocket, m: Message): Promise<void> {
  switch (m.type) {
    case 'welcome': {
      state = 'connected'
      refusal = ''
      for (const id of m.close ?? []) {
        owned.remove(id)
        await chrome.tabs.remove(id).catch(() => undefined)
      }
      await releaseTabs(m.release ?? [])
      await save()
      return
    }
    case 'response': {
      const p = requests.get(m.id ?? -1)
      if (!p) return
      requests.delete(m.id!)
      if (m.error) p.reject(new Error(m.error))
      else p.resolve(m.result)
      return
    }
    case 'refused':
      state = 'refused'
      refusal = m.error ?? ''
      await badge()
      return
    case 'call': {
      const id = m.id
      try {
        const result = await call(m.method ?? '', m.params ?? {})
        send(sock, { type: 'result', id, result })
      } catch (e) {
        send(sock, { type: 'result', id, error: e instanceof Error ? e.message : String(e), code: e instanceof CodedError ? e.code : undefined })
      }
    }
  }
}

// CodedError is an error the server knows by its code (protocol.go): no_window, Chrome has no window to open a tab in.
class CodedError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

// tabsChanged tells the server the Agent tabs (soon, once for a burst of changes, and at least once a second while
// they keep changing) and keeps them.
const tabsChanged = soon(
  () => {
    send(ws, { type: 'tabs', tabs: owned.forServer() })
    void save()
  },
  200,
  1000,
)

// ---- The tools ----

interface TabResult {
  tabId: number
  url: string
  title: string
  owner: string
  openedAt: number
}

function tabResult(t: OwnedTab): TabResult {
  return { tabId: t.tabId, url: t.url, title: t.title, owner: t.owner, openedAt: t.openedAt }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

async function call(method: string, p: Record<string, unknown>): Promise<unknown> {
  await loaded
  const owner = typeof p.owner === 'string' ? p.owner : undefined
  const tabId = num(p.tabId)
  const tab = tabId !== null && method !== 'close_tabs' && method !== 'release_tabs' ? owned.check(tabId, owner) : undefined
  const result = await run(method, p, owner, tab)
  // A file chooser the page opened after the action that led to it had answered: told with the next result on the tab.
  const text = (result as { text?: unknown } | undefined)?.text
  if (tab && method !== 'upload_file' && method !== 'tabs_close' && typeof text === 'string') {
    const c = choosers.untold(tab.tabId)
    const x = num(p.x)
    const y = num(p.y)
    if (c) (result as { text: string }).text = `${text}\n${await chooserNote(tab.tabId, c, x !== null && y !== null ? { x, y } : null)}`
  }
  return result
}

async function run(method: string, p: Record<string, unknown>, owner: string | undefined, tab: OwnedTab | undefined): Promise<unknown> {
  if (tab && (method === 'click' || method === 'type' || method === 'press_key' || method === 'upload_file')) await lookBeforeActing(tab.tabId)
  switch (method) {
    case 'tabs_create':
      return await openTab(str(p.url), owner ?? '', (p.label as OwnerLabel | undefined) ?? { agent: '' })
    case 'navigate':
      return await navigate(tab!, str(p.url))
    case 'read_page':
      return { text: await inPage(tab!.tabId, 'snapshot', [str(p.filter) || 'all']) }
    case 'get_page_text':
      return { text: await inPage(tab!.tabId, 'text', []) }
    case 'find':
      return { text: await inPage(tab!.tabId, 'find', [str(p.text)]) }
    case 'describe':
      return await inPage(tab!.tabId, 'describe', [str(p.ref) || null, num(p.x), num(p.y)])
    case 'screenshot':
      return await screenshot(tab!)
    case 'click':
      return await click(tab!, p)
    case 'type':
      return await type(tab!, p)
    case 'press_key':
      return await pressKey(tab!, str(p.key))
    case 'upload_file':
      return await uploadFile(tab!, p)
    case 'scroll':
      return { text: await inPage(tab!.tabId, 'scroll', [str(p.direction) || null, num(p.amount), str(p.ref) || null]) }
    case 'wait':
      return await wait(tab, num(p.seconds), str(p.text))
    case 'tabs_close':
      await closeTabs([tab!.tabId])
      return { text: `Closed tab ${tab!.tabId}.`, tab: tabResult(tab!) }
    case 'close_tabs':
      await closeTabs(Array.isArray(p.tabIds) ? (p.tabIds as number[]) : [])
      return {}
    case 'release_tabs':
      await releaseTabs(Array.isArray(p.tabIds) ? (p.tabIds as number[]) : [])
      return {}
    case 'close_all':
      // The answer says which Agent tabs are left, so Loop Now does not wait for the next list to know.
      await closeAll()
      return { tabs: owned.forServer() }
  }
  throw new Error(`The extension does not know ${method}; Loop Now and its extension may be different versions.`)
}

// groupWindow is the window of the Loop Now group, or the window an Agent's first tab opens in.
async function groupWindow(): Promise<number | undefined> {
  if (groupId !== undefined) {
    try {
      return (await chrome.tabGroups.get(groupId)).windowId
    } catch {
      groupId = undefined
    }
  }
  try {
    return (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id
  } catch {
    return undefined
  }
}

async function addToGroup(tabId: number): Promise<void> {
  if (groupId !== undefined) {
    try {
      await chrome.tabs.group({ groupId, tabIds: [tabId] })
      return
    } catch {
      groupId = undefined
    }
  }
  groupId = await chrome.tabs.group({ tabIds: [tabId] })
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'orange' })
}

async function openTab(url: string, owner: string, label: OwnerLabel): Promise<unknown> {
  const windowId = await groupWindow()
  // No Chrome window at all: the extension opens none. On macOS a new window comes over what the person is doing
  // (Chrome ignores "minimized" for an unfocused window, and a focused one takes their keyboard); Loop Now asks the
  // person to open one instead.
  if (windowId === undefined) throw new CodedError('Chrome has no window open.', 'no_window')
  const tab = await chrome.tabs.create({ windowId, url, active: false })
  const t: OwnedTab = { tabId: tab.id!, owner, label, openedAt: Date.now(), url: tab.pendingUrl ?? tab.url ?? url, title: tab.title ?? '' }
  owned.add(t)
  await addToGroup(t.tabId)
  await save()
  const done = await loadedTab(t.tabId)
  tabsChanged()
  return { text: `Opened tab ${t.tabId}: ${done.title} — ${done.url}`, tab: tabResult(done) }
}

// loadedTab waits until a tab has loaded (or LOAD_WAIT_MS passed) and returns it as kept.
async function loadedTab(tabId: number): Promise<OwnedTab> {
  const deadline = Date.now() + LOAD_WAIT_MS
  for (;;) {
    const tab = await chrome.tabs.get(tabId)
    owned.update(tabId, tab.url ?? tab.pendingUrl, tab.title)
    if (tab.status === 'complete' || Date.now() > deadline) break
    await sleep(150)
  }
  return owned.check(tabId, undefined)
}

async function navigate(t: OwnedTab, url: string): Promise<unknown> {
  if (url === 'back') await chrome.tabs.goBack(t.tabId)
  else if (url === 'forward') await chrome.tabs.goForward(t.tabId)
  else await chrome.tabs.update(t.tabId, { url })
  await sleep(200)
  const done = await loadedTab(t.tabId)
  tabsChanged()
  return { text: `Tab ${t.tabId} is on ${done.title} — ${done.url}`, tab: tabResult(done) }
}

type PageFn = keyof LoopNowPage

// inPage runs one of page.js's functions in a tab (injecting page.js first; it keeps its element refs).
async function inPage(tabId: number, fn: PageFn, args: unknown[]): Promise<any> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] })
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (name: string, a: unknown[]) => {
        const page = (globalThis as unknown as { __loopNow: Record<string, (...x: unknown[]) => unknown> }).__loopNow
        try {
          return { ok: true, value: page[name](...a) }
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
      },
      args: [fn, args],
    })
    const r = res?.result as { ok: boolean; value?: unknown; error?: string } | undefined
    if (!r) throw new Error('The page did not answer.')
    if (!r.ok) throw new Error(r.error)
    return r.value
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/cannot be scripted|Cannot access|chrome:\/\//i.test(msg)) {
      throw new Error(`This page cannot be read or used by the extension (${msg}). Only web pages (http and https) can.`)
    }
    throw e instanceof Error ? e : new Error(msg)
  }
}

// isFront reports whether a tab is the one its window shows.
async function isFront(tabId: number, windowId: number): Promise<boolean> {
  const [front] = await chrome.tabs.query({ active: true, windowId })
  return front?.id === tabId
}

// screenshot captures a tab as it is now, without changing which tab its window shows. A tab in front (the person sees
// it) is captured as its window shows it, with no debugger and so no "started debugging" bar; captureVisibleTab takes
// whatever tab is in front, so that picture is kept only when this tab was in front before and after the capture and no
// other tab came to the front in between. Any other tab (most often: the person looks at their own tab) is captured
// where it is, through the debugger: Chrome draws it for the capture.
async function screenshot(t: OwnedTab): Promise<unknown> {
  const tab = await chrome.tabs.get(t.tabId)
  const vp = (await inPage(t.tabId, 'viewport', [])) as { width: number; height: number; dpr: number }
  let shot = tab.active && !attached.has(t.tabId) ? await shotInFront(t.tabId, tab.windowId).catch(() => undefined) : undefined
  if (!shot) {
    const r = (await debug(t.tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 85 })) as { data: string }
    shot = `data:image/jpeg;base64,${r.data}`
  }
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / vp.width)
  const width = Math.round(vp.width * scale)
  const height = Math.round(vp.height * scale)
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob(), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
  const canvas = new OffscreenCanvas(width, height)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
  const data = base64(new Uint8Array(await blob.arrayBuffer()))
  const note = scale < 1 ? ` The image is ${Math.round(scale * 100)}% of the page's size: divide its x and y by ${scale.toFixed(3)} for click.` : ' Its x and y are what click takes.'
  return { text: `Screenshot of tab ${t.tabId} (${t.title}), ${width}x${height}.${note}`, image: { data, mimeType: 'image/jpeg', width, height } }
}

// shotInFront captures the window of a tab in front, keeping the picture only when the tab stayed in front.
async function shotInFront(tabId: number, windowId: number): Promise<string> {
  if ((await chrome.windows.get(windowId)).state === 'minimized') throw new Error('The window is minimized.')
  let switched = false
  const onActivated = (info: { tabId: number; windowId: number }) => {
    if (info.windowId === windowId && info.tabId !== tabId) switched = true
  }
  chrome.tabs.onActivated.addListener(onActivated)
  try {
    return await captureIfFront(
      () => isFront(tabId, windowId),
      () => switched,
      () => chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }),
    )
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated)
  }
}

function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

// ---- The debugger ----

// A tab the debugger is attached to: ready once it is set up (its file choosers caught); timer lets go of it when idle.
interface Session {
  ready: Promise<void>
  timer?: ReturnType<typeof setTimeout>
}

const attached = new Map<number, Session>()
const choosers = new Choosers()
// When the extension last sent input (mouse, keys, text) to a tab.
const lastInput = new Map<number, number>()

// catchChoosers has Chrome catch the file choosers of a tab's page (or of one of its frames: sessionId): none shows a
// system window, each comes as Page.fileChooserOpened. Frames of another site are targets of their own; they are
// attached as they come (Target.setAutoAttach) and set up the same way (onEvent below).
async function catchChoosers(target: chrome.debugger.DebuggerSession): Promise<void> {
  await chrome.debugger.sendCommand(target, 'Page.enable')
  await chrome.debugger.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: true })
  await chrome.debugger.sendCommand(target, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => undefined)
}

function attach(tabId: number): Promise<void> {
  const known = attached.get(tabId)
  if (known) return known.ready
  const ready = (async () => {
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!/already attached/i.test(msg)) throw new Error(`Chrome did not let the extension act in this tab: ${msg}`)
    }
    try {
      await catchChoosers({ tabId })
    } catch (e) {
      await chrome.debugger.detach({ tabId }).catch(() => undefined)
      const msg = e instanceof Error ? e.message : String(e)
      throw new Error(`Chrome did not let the extension catch file choosers in this tab (${msg}), so it does not act there: a chooser could open a system window over the person's Chrome.`)
    }
  })()
  const s: Session = { ready }
  attached.set(tabId, s)
  ready.catch(() => {
    if (attached.get(tabId) === s) attached.delete(tabId)
  })
  return ready
}

// debug sends a command to a tab (or to one of its frames: sessionId), attaching first; the debugger lets go of the tab
// IDLE_DETACH_MS after the last command.
async function debug(tabId: number, method: string, params: Record<string, unknown>, sessionId?: string): Promise<unknown> {
  await attach(tabId)
  const s = attached.get(tabId)
  if (s) {
    clearTimeout(s.timer)
    s.timer = setTimeout(() => void detach(tabId), IDLE_DETACH_MS)
  }
  if (method.startsWith('Input.')) lastInput.set(tabId, Date.now())
  return await chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params)
}

async function detach(tabId: number): Promise<void> {
  clearTimeout(attached.get(tabId)?.timer)
  attached.delete(tabId)
  await chrome.debugger.detach({ tabId }).catch(() => undefined)
}

// paint has Chrome draw a tab that is not in front before mouse input: Chrome aims the input by what it last drew, and a
// tab it never drew (one opened in the background) loses it.
async function paint(tabId: number): Promise<void> {
  if ((await chrome.tabs.get(tabId)).active) return
  await debug(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } })
}

async function mouseClick(tabId: number, x: number, y: number, button: string, double: boolean): Promise<void> {
  await paint(tabId)
  // Not waited for: Chrome answers a mouse move in a tab in the background only after about 5 s (it waits for a frame
  // that does not come); the press after it delivers it, in order.
  void debug(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }).catch(() => undefined)
  const clicks = double ? 2 : 1
  for (let n = 1; n <= clicks; n++) {
    await debug(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: n })
    await debug(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: n })
  }
}

async function click(t: OwnedTab, p: Record<string, unknown>): Promise<unknown> {
  const ref = str(p.ref)
  let x = num(p.x)
  let y = num(p.y)
  let what = `x=${x} y=${y}`
  if (ref) {
    const c = (await inPage(t.tabId, 'center', [ref])) as { x: number; y: number }
    ;({ x, y } = c)
    what = ref
  }
  const d = (await inPage(t.tabId, 'describe', [null, x, y])) as { element: { role: string; name: string } | null }
  const fileField = (await inPage(t.tabId, 'hasFileField', [])) as boolean
  const since = Date.now()
  await mouseClick(t.tabId, x!, y!, str(p.button) || 'left', p.double === true)
  await sleep(300)
  const done = await loadedTab(t.tabId)
  // A page with a file field may open its chooser a moment after the click.
  const chooser = choosers.take(t.tabId, since) ?? (fileField ? await choosers.wait(t.tabId, since, LATE_CHOOSER_MS) : undefined)
  tabsChanged()
  const el = d.element ? ` (${d.element.role} "${d.element.name}")` : ''
  const asked = chooser ? ` ${await chooserNote(t.tabId, chooser, { x: x!, y: y! })}` : ''
  return { text: `Clicked ${what}${el}. The tab is on ${done.title} — ${done.url}${asked}`, tab: tabResult(done) }
}

async function type(t: OwnedTab, p: Record<string, unknown>): Promise<unknown> {
  const ref = str(p.ref)
  if (ref) {
    const c = (await inPage(t.tabId, 'center', [ref])) as { x: number; y: number }
    await mouseClick(t.tabId, c.x, c.y, 'left', false)
  }
  if (p.clear === true) await inPage(t.tabId, 'selectFocused', [])
  const text = str(p.text)
  if (text) await debug(t.tabId, 'Input.insertText', { text })
  else if (p.clear === true) await pressKeys(t.tabId, 'Delete')
  return { text: `Typed ${text.length} character(s)${ref ? ` into ${ref}` : ''}.` }
}

const isMac = navigator.userAgent.includes('Mac')

async function pressKeys(tabId: number, key: string): Promise<void> {
  for (const ev of keyEvents(parseKey(key, isMac))) await debug(tabId, 'Input.dispatchKeyEvent', ev)
}

async function pressKey(t: OwnedTab, key: string): Promise<unknown> {
  await pressKeys(t.tabId, key)
  await sleep(200)
  const done = await loadedTab(t.tabId)
  tabsChanged()
  return { text: `Pressed ${key}. The tab is on ${done.title} — ${done.url}`, tab: tabResult(done) }
}

// ---- Uploading files ----

const noFileAccess =
  'Chrome does not let the Loop Now extension put files of this computer into pages: its "Allow access to file URLs" switch is off. ' +
  'Tell the person to turn it on (chrome://extensions › Loop Now › Details › Allow access to file URLs). Nothing was uploaded.'

function tooMany(field: string, n: number): string {
  return `The file field ${field} takes one file, and ${n} were given: upload one, or find a field that takes several. Nothing was uploaded.`
}

// uploadFile puts files into a page's file field, as upload_file: the field itself (the ref of an input of type file),
// or the one whose chooser opens when the element with ref (or the point x, y) is clicked; Chrome catches that chooser
// (no system window) and the files go to its field. Chrome reads the files, and the page gets its input and change
// events as if the person had picked them.
async function uploadFile(t: OwnedTab, p: Record<string, unknown>): Promise<unknown> {
  const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string') : []
  if (paths.length === 0) throw new Error('upload_file needs the paths of the files.')
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) throw new Error(noFileAccess)
  const ref = str(p.ref)
  let point: { x: number; y: number }
  let what: string
  if (ref) {
    const m = crypto.randomUUID()
    const field = (await inPage(t.tabId, 'mark', [ref, m])) as { file: boolean; multiple: boolean; disabled: boolean }
    try {
      if (field.file) {
        if (field.disabled) throw new Error(`The file field ${ref} is disabled, so it takes no file now. Nothing was uploaded.`)
        if (!field.multiple && paths.length > 1) throw new Error(tooMany(ref, paths.length))
        return uploaded(t, ref, await setFiles(t.tabId, paths, { objectId: await markedObject(t.tabId, m) }))
      }
    } finally {
      await inPage(t.tabId, 'unmark', [m]).catch(() => undefined)
    }
    point = (await inPage(t.tabId, 'center', [ref])) as { x: number; y: number }
    what = `Element ${ref}`
  } else {
    point = { x: num(p.x) ?? 0, y: num(p.y) ?? 0 }
    what = `The point x=${point.x} y=${point.y}`
  }
  // Not a file field: the click is to open the page's file chooser, which gets the files.
  const since = Date.now()
  await mouseClick(t.tabId, point.x, point.y, 'left', false)
  const c = await choosers.wait(t.tabId, since, CHOOSER_WAIT_MS)
  if (!c) {
    throw new Error(
      `${what} takes no file: clicking it opened no file chooser within ${CHOOSER_WAIT_MS / 1000} s. ` +
        "Give upload_file the file field's ref, or the ref of the button or area that opens the page's file chooser (read_page or find). Nothing was uploaded.",
    )
  }
  if (c.backendNodeId === undefined) {
    throw new Error(
      `${what} opened the page's own file picker (showOpenFilePicker and the like), which upload_file cannot fill; no system window opened, and the page was told nothing was picked. ` +
        'Look for a file field or another button for adding files.',
    )
  }
  if (!c.multiple && paths.length > 1) throw new Error(tooMany(ref || `opened at x=${point.x} y=${point.y}`, paths.length))
  return uploaded(t, ref || `opened at x=${point.x} y=${point.y}`, await setFiles(t.tabId, paths, { backendNodeId: c.backendNodeId }, c.sessionId))
}

// What a file field got: the files as the page was told about them (seen), and what it holds now; a page may take the
// files and empty the field at once, so it can be picked again.
interface Got {
  seen: string[] | null
  now: string[]
}

function uploaded(t: OwnedTab, where: string, got: Got): unknown {
  const files = got.seen ?? got.now
  if (files.length === 0) {
    return { text: `Chrome put the files into the file field (${where}) of tab ${t.tabId}, but the page was not told and the field holds none now; read the page to see whether it has them.` }
  }
  const emptied = got.seen !== null && got.now.length === 0 ? ' The page took them and emptied the field, as some pages do: do not upload them again.' : ''
  return {
    text: `Put ${files.length} file(s) into the file field (${where}) of tab ${t.tabId}: ${files.join(', ')}. The page got them as if the person had picked them.${emptied}`,
  }
}

// watchField notes, in the field's own page, the files it holds when the page is told (its input or change event),
// before the page's own handlers run: a listener in the capture phase on the field's window (or its shadow root, which
// change does not leave). this is the field.
const watchField = `function () {
  const field = this
  const root = field.getRootNode()
  const at = root instanceof Document ? root.defaultView : root
  const rec = { field, seen: null }
  const note = (e) => {
    if (e.target === field && rec.seen === null) rec.seen = Array.from(field.files || [], (f) => f.name + ' (' + f.size + ' bytes)')
  }
  at.addEventListener('input', note, true)
  at.addEventListener('change', note, true)
  rec.stop = () => {
    at.removeEventListener('input', note, true)
    at.removeEventListener('change', note, true)
  }
  return rec
}`

// takeWatch stops a watchField and returns what it saw and what the field holds now. this is the watch.
const takeWatch = `function () {
  this.stop()
  return { seen: this.seen, now: Array.from(this.field.files || [], (f) => f.name + ' (' + f.size + ' bytes)') }
}`

// setFiles has Chrome put files into a file field (by its object, or by its node in a session) and returns what the page
// got.
async function setFiles(tabId: number, paths: string[], node: { objectId?: string; backendNodeId?: number }, sessionId?: string): Promise<Got> {
  let objectId = node.objectId
  if (!objectId) {
    const r = (await debug(tabId, 'DOM.resolveNode', { backendNodeId: node.backendNodeId }, sessionId)) as { object: { objectId?: string } }
    objectId = r.object.objectId
  }
  const watch = objectId
    ? ((await debug(tabId, 'Runtime.callFunctionOn', { objectId, functionDeclaration: watchField }, sessionId).catch(() => undefined)) as { result?: { objectId?: string } } | undefined)
    : undefined
  try {
    await debug(tabId, 'DOM.setFileInputFiles', { files: paths, ...node }, sessionId)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/not allowed/i.test(msg)) throw new Error(noFileAccess)
    throw new Error(`Chrome did not put the files into the field: ${msg}. Nothing was uploaded.`)
  }
  const names = paths.map((p) => p.split(/[\\/]/).pop() ?? p)
  const watchId = watch?.result?.objectId
  if (!watchId) return { seen: null, now: names }
  const r = (await debug(tabId, 'Runtime.callFunctionOn', { objectId: watchId, functionDeclaration: takeWatch, returnByValue: true }, sessionId)) as {
    result: { value?: Got }
  }
  return r.result.value ?? { seen: null, now: names }
}

// markedObject is the element page.js marked, as the debugger names it in the page (its object id).
async function markedObject(tabId: number, mark: string): Promise<string> {
  const find =
    `(() => { const sel = '[${MARK}="${mark}"]'; const find = (root) => { const hit = root.querySelector(sel); if (hit) return hit; ` +
    `for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { const f = find(el.shadowRoot); if (f) return f } } return null }; return find(document) })()`
  const r = (await debug(tabId, 'Runtime.evaluate', { expression: find })) as { result: { objectId?: string } }
  if (!r.result.objectId) throw new Error('The file field is not on the page any more; read the page again. Nothing was uploaded.')
  return r.result.objectId
}

// refOfNode is the ref (as read_page gives them) of a node of a tab's page that the debugger names by its backend node
// id; undefined when it has none (it is in a frame).
async function refOfNode(tabId: number, backendNodeId: number): Promise<string | undefined> {
  const r = (await debug(tabId, 'DOM.resolveNode', { backendNodeId })) as { object: { objectId?: string } }
  if (!r.object.objectId) return undefined
  const m = crypto.randomUUID()
  await debug(tabId, 'Runtime.callFunctionOn', {
    objectId: r.object.objectId,
    functionDeclaration: 'function (a, m) { this.setAttribute(a, m) }',
    arguments: [{ value: MARK }, { value: m }],
  })
  const ref = (await inPage(tabId, 'markedRef', [m])) as string | null
  if (ref) return ref
  // Not in the page itself (in a frame of it): no ref, and no mark left behind.
  await debug(tabId, 'Runtime.callFunctionOn', { objectId: r.object.objectId, functionDeclaration: 'function (a) { this.removeAttribute(a) }', arguments: [{ value: MARK }] })
  return undefined
}

async function wait(t: OwnedTab | undefined, seconds: number | null, text: string): Promise<unknown> {
  if (!text || !t) {
    await sleep((seconds ?? 1) * 1000)
    return { text: `Waited ${seconds ?? 1} seconds.` }
  }
  const deadline = Date.now() + (seconds ?? 10) * 1000
  for (;;) {
    if (await inPage(t.tabId, 'hasText', [text])) return { text: `"${text}" is on the page.` }
    if (Date.now() > deadline) return { text: `"${text}" did not appear within ${seconds ?? 10} seconds.` }
    await sleep(300)
  }
}

async function closeTabs(ids: number[]): Promise<void> {
  const mine = ids.filter((id) => owned.has(id))
  for (const id of mine) {
    await detach(id)
    choosers.forget(id)
    owned.remove(id)
  }
  if (mine.length > 0) await chrome.tabs.remove(mine).catch(() => undefined)
  tabsChanged()
}

// releaseTabs gives tabs the person handed over back to them: no Agent's any more, out of the group, still open.
async function releaseTabs(ids: number[]): Promise<void> {
  const mine = ids.filter((id) => owned.has(id))
  for (const id of mine) {
    await detach(id)
    choosers.forget(id)
    owned.remove(id)
  }
  if (mine.length > 0) await chrome.tabs.ungroup(mine as [number, ...number[]]).catch(() => undefined)
  tabsChanged()
}

// closeAll closes every tab an Agent opened and gives back every tab the person handed over ("Stop all").
async function closeAll(): Promise<void> {
  const { close, release } = owned.split(owned.list().map((t) => t.tabId))
  await releaseTabs(release)
  await closeTabs(close)
}

// handOver hands one of the person's tabs (a web page that is no Agent's yet) to an Agent: the server makes it the
// Agent chat's, and it joins the Loop Now group.
async function handOver(tabId: number, agentId: string): Promise<void> {
  if (owned.has(tabId)) throw new Error(chrome.i18n.getMessage('handOverAlready'))
  const tab = await chrome.tabs.get(tabId)
  const url = tab.url ?? ''
  if (!/^https?:\/\//.test(url)) throw new Error(chrome.i18n.getMessage('handOverNotPage'))
  const r = (await request('hand_over', { tabId, agentId, url, title: tab.title ?? '' })) as { owner: string; label: OwnerLabel }
  owned.add({ tabId, owner: r.owner, label: r.label, openedAt: Date.now(), url, title: tab.title ?? '', handed: true })
  await addToGroup(tabId)
  await save()
  tabsChanged()
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

// ---- Chrome's events ----

chrome.tabs.onRemoved.addListener((tabId) => {
  choosers.forget(tabId)
  lastInput.delete(tabId)
  void loaded.then(() => {
    if (owned.remove(tabId)) {
      clearTimeout(attached.get(tabId)?.timer)
      attached.delete(tabId)
      tabsChanged()
    }
  })
})

chrome.tabs.onUpdated.addListener((tabId, info) => {
  void loaded.then(() => {
    if (owned.update(tabId, info.url, info.title)) tabsChanged()
  })
})

// ---- What the person sees ----

const fronts = new Fronts()
const openings = new Openings(OPENING_MS)

// lookBeforeActing takes a fresh look at the tab in front of an Agent tab's window and the window with the focus, before
// a click, typing, a key or an upload in it, which can make its page open a tab or a window.
async function lookBeforeActing(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId)
  const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId })
  if (front?.id !== undefined) fronts.seen(tab.windowId, front.id)
  const focused = await chrome.windows.getLastFocused().catch(() => undefined)
  if (focused?.id !== undefined) fronts.focused(focused.focused ? focused.id : NO_WINDOW)
}

// putBack puts the tab that was in front of a window just before an Agent's page opened a tab there back in front.
async function putBack(tab: chrome.tabs.Tab): Promise<void> {
  const before = tab.id === undefined ? undefined : fronts.shownBefore(tab.windowId, tab.id)
  if (before !== undefined && before !== tab.id) await chrome.tabs.update(before, { active: true }).catch(() => undefined)
}

// keepMinimized minimizes a popup window again while Chrome is still showing it (it shows a new window a moment after it
// says it made it, and a window not shown yet is not minimized), for 2 s.
async function keepMinimized(windowId: number, refocus?: () => Promise<void>): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const w = await chrome.windows.get(windowId).catch(() => undefined)
    if (!w) return
    if (w.state !== 'minimized') {
      await chrome.windows.update(windowId, { state: 'minimized' }).catch(() => undefined)
      await refocus?.()
    }
    await sleep(100)
  }
}

// keepAway deals with a window of its own an Agent's page opened (a popup), once its tab joined the Loop Now group:
// joining moved the tab into the group's window, behind the tab in front there, and Chrome closed the popup; when it did
// not (no group window), the popup is minimized. Either way the focus goes back to the Chrome window that had it (none
// when Chrome was not the front app: the popup brought Chrome forward, which cannot be undone here).
async function keepAway(tabId: number, popupWindowId: number): Promise<void> {
  const focused = fronts.focusedBefore(popupWindowId)
  const refocus = async () => {
    if (focused !== undefined && focused !== NO_WINDOW && focused !== popupWindowId) await chrome.windows.update(focused, { focused: true }).catch(() => undefined)
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab) return
  if (tab.windowId !== popupWindowId) return await refocus()
  await keepMinimized(popupWindowId, refocus)
}

chrome.tabs.onActivated.addListener((info) => fronts.activated(info.windowId, info.tabId))
chrome.windows.onFocusChanged.addListener((windowId) => fronts.focused(windowId))
chrome.windows.onRemoved.addListener((windowId) => fronts.windowClosed(windowId))

// A tab created just after an Agent tab's page said it opens one is that Agent's (Chrome names the tab in front as its
// opener, mostly the person's own); one whose opener is an Agent tab is too. Either way, what the person saw comes back
// at once.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id === undefined) return
  const from = openings.take(Date.now())
  // A tab opened in the window the Agent acted in: the tab in front before comes back at once.
  const inWindow = from !== undefined && tab.active && fronts.shownBefore(tab.windowId, tab.id) !== undefined
  if (inWindow) void putBack(tab)
  void loaded.then(async () => {
    const opener = from !== undefined && owned.has(from) ? from : tab.openerTabId
    const t = owned.adopt(tab.id!, opener, tab.pendingUrl ?? tab.url ?? '', tab.title ?? '', Date.now())
    if (!t) return
    await addToGroup(t.tabId).catch(() => undefined)
    if (from !== undefined && !inWindow) await keepAway(t.tabId, tab.windowId)
    tabsChanged()
  })
})

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) {
    clearTimeout(attached.get(source.tabId)?.timer)
    attached.delete(source.tabId)
  }
})

// The file choosers caught (see choosers.ts), and frames of other sites to catch them in as well.
chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId
  if (tabId === undefined) return
  const p = (params ?? {}) as { backendNodeId?: unknown; mode?: unknown; sessionId?: unknown; targetInfo?: { type?: unknown } }
  if (method === 'Page.windowOpen') {
    // Its page opens a tab or a window after the Agent's input (not the person's own click in the tab).
    const input = lastInput.get(tabId)
    if (owned.has(tabId) && input !== undefined && Date.now() - input <= OPENING_MS) openings.opening(tabId, Date.now())
  } else if (method === 'Page.fileChooserOpened') {
    const backendNodeId = typeof p.backendNodeId === 'number' ? p.backendNodeId : undefined
    // The field's ref, for the Agent; a field in a frame has none.
    const ref = backendNodeId !== undefined && !source.sessionId ? refOfNode(tabId, backendNodeId).catch(() => undefined) : undefined
    choosers.opened(tabId, { backendNodeId, multiple: p.mode === 'selectMultiple', sessionId: source.sessionId, at: Date.now(), ref })
  } else if (method === 'Target.attachedToTarget' && p.targetInfo?.type === 'iframe' && typeof p.sessionId === 'string') {
    void catchChoosers({ tabId, sessionId: p.sessionId }).catch(() => undefined)
  }
})

// ---- The popup ----

// pair trades a pairing code from Loop Now › Settings › Browser for the key, keeps both, and connects with them.
async function pair(address: string, code: string): Promise<void> {
  const at = loopbackServer(address)
  if (!at) throw new Error(chrome.i18n.getMessage('pairNotLocal'))
  const key = await pairWith(at, code)
  await chrome.storage.local.set({ pairing: { server: at, key } })
  await reconnect()
}

// forgetPairing drops the pairing, so the extension finds Loop Now by itself again.
async function forgetPairing(): Promise<void> {
  await chrome.storage.local.remove('pairing')
  await reconnect()
}

async function reconnect(): Promise<void> {
  const old = ws
  ws = null
  if (old) {
    old.onclose = null
    old.close()
  }
  clearInterval(pingTimer)
  for (const p of requests.values()) p.reject(new Error(chrome.i18n.getMessage('statusOffline')))
  requests.clear()
  state = 'offline'
  refusal = ''
  await connect()
  // Wait a moment for the server's welcome or refusal, so the popup shows how it went.
  const now = (): State => state
  for (let i = 0; i < 20 && now() === 'connecting'; i++) await sleep(100)
}

interface PopupState {
  state: State
  refusal: string
  server: string
  source: Source | ''
  tabs: { tabId: number; title: string; url: string; label: OwnerLabel; handed: boolean }[]
  // agents: the Agents a tab can be handed to (for 'agents'); error: why the popup's request did not work.
  agents?: unknown[]
  error?: string
}

chrome.runtime.onMessage.addListener((msg: { type: string; tabId?: number; agentId?: string; server?: string; code?: string }, _sender, reply) => {
  void (async () => {
    await loaded
    let agents: unknown[] | undefined
    let error: string | undefined
    try {
      switch (msg.type) {
        case 'popup-state':
          break
        case 'close-tab':
          if (msg.tabId !== undefined) await closeTabs([msg.tabId])
          break
        case 'take-back':
          if (msg.tabId !== undefined) await releaseTabs([msg.tabId])
          break
        case 'agents':
          agents = ((await request('agents', {})) as { agents: unknown[] }).agents
          break
        case 'hand-over':
          if (msg.tabId !== undefined && msg.agentId) await handOver(msg.tabId, msg.agentId)
          break
        case 'stop-all':
          await closeAll()
          send(ws, { type: 'stop' })
          break
        case 'connect':
          await connect()
          break
        case 'pair':
          await pair(msg.server ?? '', msg.code ?? '')
          break
        case 'forget-pairing':
          await forgetPairing()
          break
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    const out: PopupState = {
      state,
      refusal,
      server,
      source,
      tabs: owned.list().map((t) => ({ tabId: t.tabId, title: t.title, url: t.url, label: t.label, handed: t.handed === true })),
      agents,
      error,
    }
    reply(out)
  })()
  return true
})

// The worker starts on Chrome's start, on install, on an alarm or on an event; each start (re)connects. The alarm wakes a
// stopped worker every 30 s (the shortest Chrome allows) to reconnect.
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
chrome.alarms.onAlarm.addListener(() => void connect())
void chrome.alarms.create('reconnect', { periodInMinutes: 0.5 })
void connect()
