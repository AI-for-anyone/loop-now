// The extension's service worker: it connects to the Loop Now server on this computer (found as connection.ts says: a
// development folder's loop-now.json, a pairing the person made, or Chrome's native messaging), keeps the Agent tabs in the shared
// "Loop Now" tab group (with the tabs the person hands over to an Agent from the popup), and does the browser tools'
// work in them. Reading uses chrome.scripting and chrome.tabs.captureVisibleTab; only clicking, typing and pressing
// keys attach the debugger (Chrome shows its "started debugging" bar then), which lets go after IDLE_DETACH_MS without
// input.
import { captureIfFront } from './capture.ts'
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
        send(sock, { type: 'result', id, error: e instanceof Error ? e.message : String(e) })
      }
    }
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
  let tab: chrome.tabs.Tab
  if (windowId === undefined) {
    const win = await chrome.windows.create({ url, focused: false })
    if (!win?.tabs?.[0]) throw new Error('Chrome did not open a window for the tab.')
    tab = win.tabs[0]
  } else {
    tab = await chrome.tabs.create({ windowId, url, active: false })
  }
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

// screenshot brings the tab to the front of its window and captures what the window shows. captureVisibleTab takes
// whatever tab is in front, so the picture is kept only when this tab was in front before and after the capture and no
// other tab of the window came to the front in between.
async function screenshot(t: OwnedTab): Promise<unknown> {
  const tab = await chrome.tabs.update(t.tabId, { active: true })
  if (!tab) throw new Error(`Tab ${t.tabId} is gone.`)
  const windowId = tab.windowId
  let switched = false
  const onActivated = (info: { tabId: number; windowId: number }) => {
    if (info.windowId === windowId && info.tabId !== t.tabId) switched = true
  }
  chrome.tabs.onActivated.addListener(onActivated)
  try {
    await sleep(250)
    const vp = (await inPage(t.tabId, 'viewport', [])) as { width: number; height: number; dpr: number }
    const shot = await captureIfFront(
      () => isFront(t.tabId, windowId),
      () => switched,
      () => chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }),
    )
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
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated)
  }
}

function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

// ---- Input through the debugger ----

const attached = new Map<number, ReturnType<typeof setTimeout> | undefined>()

async function debug(tabId: number, method: string, params: Record<string, unknown>): Promise<unknown> {
  if (!attached.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!/already attached/i.test(msg)) throw new Error(`Chrome did not let the extension act in this tab: ${msg}`)
    }
    attached.set(tabId, undefined)
  }
  clearTimeout(attached.get(tabId))
  attached.set(
    tabId,
    setTimeout(() => void detach(tabId), IDLE_DETACH_MS),
  )
  return await chrome.debugger.sendCommand({ tabId }, method, params)
}

async function detach(tabId: number): Promise<void> {
  clearTimeout(attached.get(tabId))
  attached.delete(tabId)
  await chrome.debugger.detach({ tabId }).catch(() => undefined)
}

async function mouseClick(tabId: number, x: number, y: number, button: string, double: boolean): Promise<void> {
  await debug(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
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
  await mouseClick(t.tabId, x!, y!, str(p.button) || 'left', p.double === true)
  await sleep(300)
  const done = await loadedTab(t.tabId)
  tabsChanged()
  const el = d.element ? ` (${d.element.role} "${d.element.name}")` : ''
  return { text: `Clicked ${what}${el}. The tab is on ${done.title} — ${done.url}`, tab: tabResult(done) }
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
  void loaded.then(() => {
    if (owned.remove(tabId)) {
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

chrome.tabs.onCreated.addListener((tab) => {
  void loaded.then(async () => {
    const t = tab.id === undefined ? undefined : owned.adopt(tab.id, tab.openerTabId, tab.pendingUrl ?? tab.url ?? '', tab.title ?? '', Date.now())
    if (!t) return
    await addToGroup(t.tabId).catch(() => undefined)
    tabsChanged()
  })
})

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) {
    clearTimeout(attached.get(source.tabId))
    attached.delete(source.tabId)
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
