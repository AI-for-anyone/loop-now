import { FolderIcon, InboxIcon, SlidersHorizontalIcon, SquareTerminalIcon, type LucideIcon } from 'lucide-react'
import { useTerminalAccess } from '@/api/terminal'
import { t } from '@/i18n'
import type { PanelPageKind } from './panel-context'

// The pages an Agent's conversation can have beside it, in the order its menus offer them.
export const panelPages: readonly PanelPageKind[] = ['folder', 'terminal', 'config', 'inbox']

export const panelPageIcon: Record<PanelPageKind, LucideIcon> = {
  folder: FolderIcon,
  terminal: SquareTerminalIcon,
  config: SlidersHorizontalIcon,
  inbox: InboxIcon,
}

export const panelPageName = (page: PanelPageKind): string => t.agents.tabs[page]

// The pages this console can open: the terminal only where it may be used.
export function useOfferedPages(): readonly PanelPageKind[] {
  const terminal = useTerminalAccess().data?.allowed === true
  return terminal ? panelPages : panelPages.filter((page) => page !== 'terminal')
}
