// The popup of the toolbar button: whether this Chrome is connected to Loop Now (and connecting it with a pairing code when
// Loop Now did not set it up), the Agent tabs in the "Loop Now" group
// with the Agent each belongs to, closing one (or taking back one the person handed over), handing the current tab to
// an Agent, "Stop all", and opening Loop Now's Browser settings.

interface PopupTab {
  tabId: number
  title: string
  url: string
  label: { agent: string; task?: number }
  handed: boolean
}

interface HandAgent {
  agentId: string
  name: string
  project: string
  runtime: string
}

interface PopupState {
  state: 'connecting' | 'connected' | 'offline' | 'refused' | 'no-config'
  refusal: string
  server: string
  source: 'folder' | 'pairing' | 'nativeHost' | ''
  tabs: PopupTab[]
  agents?: HandAgent[]
  error?: string
}

const msg = (key: string, subs?: string[]) => chrome.i18n.getMessage(key, subs)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

async function ask(type: string, extra: { tabId?: number; agentId?: string; server?: string; code?: string } = {}): Promise<PopupState> {
  return (await chrome.runtime.sendMessage({ type, ...extra })) as PopupState
}

// current is the tab the popup was opened over.
async function current(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

function render(s: PopupState): void {
  last = s
  const status = document.getElementById('status')!
  status.dataset.state = s.state
  const text: Record<PopupState['state'], string> = {
    connected: msg('statusConnected'),
    connecting: msg('statusConnecting'),
    offline: msg('statusOffline'),
    refused: msg('statusRefused', [s.refusal]),
    'no-config': msg('statusNoConfig'),
  }
  status.textContent = text[s.state]
  // Not set up, or refused (a pairing whose key no longer works): connect with a code. Offline (the Loop Now it found,
  // such as the one Chrome's helper names, does not answer): offered behind a link, as another Loop Now may be the one
  // running. A development copy's own folder decides its server, so it is never offered there.
  const pairing = (s.state === 'no-config' || s.state === 'refused') && s.source !== 'folder'
  const offer = s.state === 'offline' && s.source !== 'folder'
  if (!offer) pairOpened = false
  const pair = document.getElementById('pair')!
  const show = pairing || (offer && pairOpened)
  if (show && pair.hidden) (document.getElementById('pair-server') as HTMLInputElement).value ||= 'http://127.0.0.1:8780'
  pair.hidden = !show
  const offerButton = document.getElementById('pair-offer')!
  offerButton.hidden = !offer || pairOpened
  offerButton.setAttribute('aria-expanded', String(show))
  // Refused: the code is the way back; not set up: the Loop Now app would also connect it by itself.
  document.getElementById('pair-intro')!.hidden = s.state !== 'no-config'
  document.getElementById('paired')!.hidden = s.source !== 'pairing'
  document.getElementById('tabs-heading')!.textContent = msg('tabsHeading', [String(s.tabs.length)])
  const list = document.getElementById('tabs')!
  list.replaceChildren()
  if (s.tabs.length === 0) list.append(el('li', 'empty', msg('noTabs')))
  for (const t of s.tabs) {
    const row = el('li', t.handed ? 'tab handed' : 'tab')
    const title = el('span', 'title', t.title || t.url)
    title.title = t.url
    let who = t.label.task ? msg('ownerTask', [t.label.agent, String(t.label.task)]) : t.label.agent
    if (t.handed) who = `${who} · ${msg('handedTag')}`
    const owner = el('span', 'owner', who)
    owner.title = who
    let action: HTMLButtonElement
    if (t.handed) {
      // The person's own tab: taking it back keeps it open.
      action = el('button', 'take-back', msg('takeBack'))
      action.setAttribute('aria-label', `${msg('takeBack')}: ${t.title || t.url}`)
      action.addEventListener('click', () => void ask('take-back', { tabId: t.tabId }).then(render))
    } else {
      action = el('button', 'close', '×')
      action.title = msg('closeTab')
      action.setAttribute('aria-label', `${msg('closeTab')}: ${t.title || t.url}`)
      action.addEventListener('click', () => void ask('close-tab', { tabId: t.tabId }).then(render))
    }
    action.type = 'button'
    row.append(title, owner, action)
    list.append(row)
  }
  const give = document.getElementById('give') as HTMLButtonElement
  give.disabled = s.state !== 'connected'
  if (give.disabled) closeGive()
  // "Stop all" stays available with no tab: an action waiting for an approval has none yet, and stopping ends it too.
  const open = document.getElementById('open') as HTMLButtonElement
  open.disabled = !s.server
  open.onclick = () => void chrome.tabs.create({ url: `${s.server}/settings/browser` }).then(() => window.close())
}

// pairOpened: the person opened "Connect with a code" from the offline offer.
let pairOpened = false
let last: PopupState | undefined

function closeGive(): void {
  document.getElementById('give-panel')!.hidden = true
  document.getElementById('give')!.setAttribute('aria-expanded', 'false')
}

function note(text: string): void {
  document.getElementById('give-note')!.textContent = text
}

// openGive shows the Agents the current tab can be handed to, or why it cannot be.
async function openGive(): Promise<void> {
  const panel = document.getElementById('give-panel')!
  if (!panel.hidden) return closeGive()
  panel.hidden = false
  document.getElementById('give')!.setAttribute('aria-expanded', 'true')
  const agents = document.getElementById('agents')!
  agents.replaceChildren()
  note('')
  const tab = await current()
  const s = await ask('popup-state')
  if (!tab?.id || !/^https?:\/\//.test(tab.url ?? '')) return note(msg('handOverNotPage'))
  if (s.tabs.some((t) => t.tabId === tab.id)) return note(msg('handOverAlready'))
  const got = await ask('agents')
  if (got.error) return note(msg('handOverFailed', [got.error]))
  if (!got.agents?.length) return note(msg('handOverNone'))
  note(msg('handOverPick'))
  for (const a of got.agents) {
    const li = el('li', '')
    const b = el('button', 'agent')
    b.type = 'button'
    b.append(el('span', 'agent-name', a.name), el('span', 'agent-where', a.project ? `${a.project} · ${a.runtime}` : a.runtime))
    b.addEventListener('click', () => {
      void ask('hand-over', { tabId: tab.id, agentId: a.agentId }).then((r) => {
        render(r)
        if (r.error) {
          agents.replaceChildren()
          note(msg('handOverFailed', [r.error]))
        } else closeGive()
      })
    })
    li.append(b)
    agents.append(li)
  }
}

// onPair trades the code for the key in the service worker, which then connects with it.
async function onPair(ev: SubmitEvent): Promise<void> {
  ev.preventDefault()
  const server = (document.getElementById('pair-server') as HTMLInputElement).value
  const code = (document.getElementById('pair-code') as HTMLInputElement).value
  const out = document.getElementById('pair-note')!
  if (code.trim() === '') {
    out.textContent = msg('pairNoCode')
    return
  }
  const submit = document.getElementById('pair-submit') as HTMLButtonElement
  submit.disabled = true
  submit.textContent = msg('pairing')
  out.textContent = ''
  const r = await ask('pair', { server, code })
  submit.disabled = false
  submit.textContent = msg('pairSubmit')
  if (r.error) out.textContent = msg('pairFailed', [r.error])
  else (document.getElementById('pair-code') as HTMLInputElement).value = ''
  render(r)
}

for (const node of document.querySelectorAll<HTMLElement>('[data-msg]')) node.textContent = msg(node.dataset.msg!)
document.getElementById('pair-form')!.addEventListener('submit', (ev) => void onPair(ev as SubmitEvent))
document.getElementById('forget')!.addEventListener('click', () => void ask('forget-pairing').then(render))
document.getElementById('pair-offer')!.addEventListener('click', () => {
  pairOpened = true
  if (last) render(last)
  document.getElementById('pair-code')!.focus()
})
document.getElementById('agents')!.setAttribute('aria-label', msg('handOverPick'))
document.getElementById('give')!.addEventListener('click', () => void openGive())
document.getElementById('stop')!.addEventListener('click', () => void ask('stop-all').then(render))
void ask('connect').then(render)
