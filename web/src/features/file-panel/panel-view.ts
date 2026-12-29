import { createContext, useContext } from 'react'
import { isDrawingTab, isFileTab, useFilePanel, type PanelTab } from './panel-context'
import { canDockFilePanel } from './panel-width'

export interface PanelView {
  tabs: readonly PanelTab[]
  activeTab: PanelTab | null
  open: boolean
  canDock: boolean
  // docked: beside the page. overlay and phone: over it.
  layout: 'docked' | 'overlay' | 'phone'
}

// What the panel shows in this window, and where. On a phone, and beside a page that offers no pages of its own (an Agent that is gone),
// it has files and drawings only.
export function usePanelView(mainWidth: number, phone: boolean): PanelView {
  const panel = useFilePanel()
  const all = panel?.tabs ?? []
  const tabs = phone || !panel?.offersPages ? all.filter((tab) => isFileTab(tab) || isDrawingTab(tab)) : all
  const canDock = !phone && canDockFilePanel(mainWidth)
  return {
    tabs,
    activeTab: tabs.find((tab) => tab.id === panel?.activeTab?.id) ?? tabs[0] ?? null,
    open: tabs.length > 0 && panel?.open === true,
    canDock,
    layout: phone ? 'phone' : panel?.expanded || !canDock ? 'overlay' : 'docked',
  }
}

// Whether the panel lies over the page: then nobody sees the page.
export const PageCoveredContext = createContext(false)
export const usePageCovered = (): boolean => useContext(PageCoveredContext)
