// The popup of the toolbar button: whether this Chrome is connected to Loop Now, the Agent tabs in the "Loop Now" group
// with the Agent each belongs to, closing one, "Stop all", and opening Loop Now's Browser settings.

interface PopupTab {
  tabId: number
  title: string
  url: string
  label: { agent: string; task?: number }
}

interface PopupState {
  state: 'connecting' | 'connected' | 'offline' | 'refused' | 'no-config'
  refusal: string
  server: string
  tabs: PopupTab[]
}

const msg = (key: string, subs?: string[]) => chrome.i18n.getMessage(key, subs)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

async function ask(type: string, tabId?: number): Promise<PopupState> {
  return (await chrome.runtime.sendMessage({ type, tabId })) as PopupState
}

function render(s: PopupState): void {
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
  document.getElementById('tabs-heading')!.textContent = msg('tabsHeading', [String(s.tabs.length)])
  const list = document.getElementById('tabs')!
  list.replaceChildren()
  if (s.tabs.length === 0) list.append(el('li', 'empty', msg('noTabs')))
  for (const t of s.tabs) {
    const row = el('li', 'tab')
    const title = el('span', 'title', t.title || t.url)
    title.title = t.url
    const owner = el('span', 'owner', t.label.task ? msg('ownerTask', [t.label.agent, String(t.label.task)]) : t.label.agent)
    const close = el('button', 'close', '×')
    close.type = 'button'
    close.title = msg('closeTab')
    close.setAttribute('aria-label', `${msg('closeTab')}: ${t.title || t.url}`)
    close.addEventListener('click', () => void ask('close-tab', t.tabId).then(render))
    row.append(title, owner, close)
    list.append(row)
  }
  // "Stop all" stays available with no tab: an action waiting for an approval has none yet, and stopping ends it too.
  const open = document.getElementById('open') as HTMLButtonElement
  open.disabled = !s.server
  open.onclick = () => void chrome.tabs.create({ url: `${s.server}/settings/browser` }).then(() => window.close())
}

for (const node of document.querySelectorAll<HTMLElement>('[data-msg]')) node.textContent = msg(node.dataset.msg!)
document.getElementById('stop')!.addEventListener('click', () => void ask('stop-all').then(render))
void ask('connect').then(render)
