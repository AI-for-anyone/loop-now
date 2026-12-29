import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import { ConfigPage } from '@/features/agent-config/ConfigPage'
import { ChatPage } from '@/features/chat/ChatPage'
import { PanelPageContext, type PanelPage } from '@/features/file-panel/page-address'
import { useFilePanel, type PageTab, type PanelPageKind } from '@/features/file-panel/panel-context'
import { panelPages } from '@/features/file-panel/panel-pages'
import { AgentFolderTab } from '@/features/folders/FolderSections'
import { AgentInboxTab } from '@/features/inbox/AgentInboxTab'
import { UnsavedContext } from '@/features/prompts/draft-navigation'
import { LeaveGuard } from '@/features/prompts/LeaveGuard'
import { LazyTerminalPanel } from '@/features/terminal/LazyTerminalPage'
import { usePhoneShell } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { agentPageOf, sameAgent } from './agent-pages'

const content: Record<PanelPageKind, () => ReactNode> = {
  config: () => <ConfigPage />,
  folder: () => <AgentFolderTab />,
  inbox: () => <AgentInboxTab />,
  terminal: () => <LazyTerminalPanel />,
}

// What an Agent's address shows. The conversation always stays; the Agent's settings, folder, inbox and terminal open beside it, in the panel, and
// so do links to their addresses. A phone's window has room for one page, so there each address is a page of its own.
// All of the Agent's routes use this one element: going from one to another keeps what is there as it is.
export function AgentPage() {
  const phone = usePhoneShell()
  const panel = useFilePanel()!
  const navigate = useNavigate()
  const navigation = useNavigationType()
  const { pathname, search, hash, key } = useLocation()
  const { root = pathname, page = null } = agentPageOf(pathname) ?? {}
  // The page this address is for, when it is not the conversation.
  const own = page === 'chat' ? null : page
  const beside = !phone
  const { offerPages, openPage, pages: tabs } = panel

  // Before anything is drawn: a panel that was open here is there at once.
  useLayoutEffect(() => (beside ? offerPages() : undefined), [beside, offerPages])

  // Beside the conversation a page is no step of its own. Its address gives way to that of the conversation: when the person came from
  // there, by going back to it, so that Back still leads to where they were before.
  const fromChat = useRef(false)
  useEffect(() => {
    const back = fromChat.current && navigation === 'PUSH'
    fromChat.current = page === 'chat'
    if (page === null) void navigate(`${root}/chat${search}${hash}`, { replace: true })
    else if (beside && own) {
      openPage(own, search || hash ? { search, hash } : undefined)
      if (back) void navigate(-1)
      else void navigate(`${root}/chat`, { replace: true })
    }
  }, [beside, page, own, root, search, hash, key, navigation, navigate, openPage])

  const [place, setPlace] = useState<HTMLElement | null>(null)
  const open = panelPages.filter((kind) => kind === own || tabs.some(({ id }) => id === kind))
  // Leaving the Agent closes its pages; in a phone's window so does leaving the address of one that has no tab.
  const closes = (kind: PanelPageKind, from: string, to: string) =>
    !sameAgent(from, to) || (phone && agentPageOf(to)?.page !== kind && !tabs.some(({ id }) => id === kind))
  return (
    <>
      {(beside || own === null) && <ChatPage />}
      {phone && own && <div ref={setPlace} className="contents" />}
      {open.map((kind) => {
        const tab = tabs.find(({ id }) => id === kind)
        const here = phone && kind === own
        return <OpenPage key={kind} kind={kind} tab={here ? undefined : tab} place={here ? place : beside && tab ? panel.pageSlot : null} shown={kind === panel.activeTab?.id} />
      })}
      <LeaveGuard loses={(from, to) => open.some((kind) => panel.isDirty(kind) && closes(kind, from.pathname, to.pathname))} />
    </>
  )
}

// One of the Agent's pages. It stays while its tab is open, also behind another tab, in a hidden panel or in a window that has become as
// narrow as a phone: what is typed in it is not lost. tab: its tab in the panel; without one it has the window's address.
function OpenPage({ kind, tab, place, shown }: { kind: PanelPageKind; tab: PageTab | undefined; place: HTMLElement | null; shown: boolean }) {
  const { setAddress, setDirty } = useFilePanel()!
  const { address, visit, opened } = tab ?? {}
  const value = useMemo<PanelPage | null>(
    () => (address && visit !== undefined && opened !== undefined ? { address, visit, opened, setAddress: (next) => setAddress(kind, next) } : null),
    [address, visit, opened, kind, setAddress],
  )
  const setUnsaved = useCallback((unsaved: boolean) => setDirty(kind, unsaved), [kind, setDirty])
  return (
    <Movable place={place}>
      <div data-panel-page={kind} className={tab ? cn('min-h-0 flex-1 flex-col', shown ? 'flex' : 'hidden') : 'contents'}>
        <PanelPageContext value={value}>
          <UnsavedContext value={setUnsaved}>{content[kind]()}</UnsavedContext>
        </PanelPageContext>
      </div>
    </Movable>
  )
}

// Content that keeps its state when it moves to another place on the page: it stands in an element of its own, and that is what moves.
// It starts with its first place, so that it finds itself on the page, and waits unseen while there is none.
function Movable({ place, children }: { place: HTMLElement | null; children: ReactNode }) {
  const [element] = useState(() => {
    const own = document.createElement('div')
    own.className = 'contents'
    return own
  })
  const [started, setStarted] = useState(place !== null)
  if (place && !started) setStarted(true)
  return (
    <>
      <At place={place} element={element} />
      {started && createPortal(children, element)}
    </>
  )
}

// Puts the element in its place. It stands before the content, so its effect runs before those of the content.
function At({ place, element }: { place: HTMLElement | null; element: HTMLElement }) {
  useLayoutEffect(() => {
    place?.append(element)
    return () => element.remove()
  }, [place, element])
  return null
}
