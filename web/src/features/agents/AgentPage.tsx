import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router'
import { ConfigPage } from '@/features/agent-config/ConfigPage'
import { ChatPage } from '@/features/chat/ChatPage'
import { PanelPageContext, type PanelPage } from '@/features/file-panel/page-address'
import { useFilePanel, type PageTab, type PanelPageKind } from '@/features/file-panel/panel-context'
import { AgentFolderTab } from '@/features/folders/FolderSections'
import { AgentInboxTab } from '@/features/inbox/AgentInboxTab'
import { LazyTerminalPanel } from '@/features/terminal/LazyTerminalPage'
import { usePhoneShell } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { agentPageOf, agentPageRoot } from './agent-pages'

const content: Record<PanelPageKind, () => ReactNode> = {
  config: () => <ConfigPage />,
  folder: () => <AgentFolderTab />,
  inbox: () => <AgentInboxTab />,
  terminal: () => <LazyTerminalPanel />,
}

// What an Agent's address shows. The conversation always stays; the Agent's settings, folder and inbox open beside it, in the panel, and
// so do links to their addresses. A phone has room for one page, so there each address is a page of its own.
// All of the Agent's routes use this one element: going from one to another keeps the conversation as it is.
export function AgentPage() {
  const phone = usePhoneShell()
  const panel = useFilePanel()
  const navigate = useNavigate()
  const { pathname, search, hash } = useLocation()
  const page = agentPageOf(pathname)
  const beside = !phone && panel !== null
  const offerPages = panel?.offerPages
  const openPage = panel?.openPage

  useEffect(() => (beside ? offerPages?.() : undefined), [beside, offerPages])

  useEffect(() => {
    if (!beside || page === 'chat') return
    openPage?.(page, search || hash ? { search, hash } : undefined)
    void navigate(`${agentPageRoot(pathname)}/chat`, { replace: true })
  }, [beside, page, openPage, navigate, pathname, search, hash])

  if (!beside) return page === 'chat' ? <ChatPage /> : content[page]()
  return (
    <>
      <ChatPage />
      {panel.pageSlot &&
        createPortal(
          panel.tabs.filter((tab) => tab.kind === 'page').map((tab) => <PanelPageView key={tab.id} tab={tab} shown={tab.id === panel.activeTab?.id} />),
          panel.pageSlot,
        )}
    </>
  )
}

// One of the Agent's pages in the panel. It stays while its tab is open, also behind another tab: what is typed in it is not lost.
function PanelPageView({ tab, shown }: { tab: PageTab; shown: boolean }) {
  const panel = useFilePanel()!
  const { setAddress, setDirty } = panel
  const latest = useRef({ setAddress, setDirty })
  useEffect(() => {
    latest.current = { setAddress, setDirty }
  })
  const value = useMemo<PanelPage>(
    () => ({
      address: tab.address,
      visit: tab.visit,
      setAddress: (address) => latest.current.setAddress(tab.id, address),
      setDirty: (dirty) => latest.current.setDirty(tab.id, dirty),
    }),
    [tab.address, tab.visit, tab.id],
  )
  return (
    <div data-panel-page={tab.id} className={cn('min-h-0 flex-1 flex-col', shown ? 'flex' : 'hidden')}>
      <PanelPageContext.Provider value={value}>{content[tab.id]()}</PanelPageContext.Provider>
    </div>
  )
}
