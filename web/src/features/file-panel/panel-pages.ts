import { FolderIcon, InboxIcon, SlidersHorizontalIcon, SquareTerminalIcon, type LucideIcon } from 'lucide-react'
import { t } from '@/i18n'
import type { PanelPageKind } from './panel-context'

// The pages an Agent's conversation can have beside it, in the order the new tab offers them.
export const panelPages: readonly PanelPageKind[] = ['folder', 'terminal', 'config', 'inbox']

export const panelPageIcon: Record<PanelPageKind, LucideIcon> = {
  folder: FolderIcon,
  terminal: SquareTerminalIcon,
  config: SlidersHorizontalIcon,
  inbox: InboxIcon,
}

export const panelPageName = (page: PanelPageKind): string => (page === 'terminal' ? t.terminal.title : t.agents.tabs[page])
