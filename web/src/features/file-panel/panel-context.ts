import { createContext, useContext } from 'react'
import type { PanelFile } from './types'

export type PanelViewMode = 'preview' | 'source'

export interface PanelTab {
  file: PanelFile
  mode: PanelViewMode
}

export interface FilePanelContextValue {
  tabs: readonly PanelTab[]
  activeTab: PanelTab | null
  expanded: boolean
  // Grows when the person opened a file or closed one of several: the panel takes focus then, so Escape closes it. Coming back to a
  // page with an open panel does not move focus.
  focusRequest: number
  openFile: (file: PanelFile) => void
  selectTab: (rawURL: string) => void
  closeTab: (rawURL: string) => void
  closePanel: () => void
  setMode: (rawURL: string, mode: PanelViewMode) => void
  toggleExpanded: () => void
}

export const FilePanelContext = createContext<FilePanelContextValue | null>(null)

export function useFilePanel(): FilePanelContextValue | null {
  return useContext(FilePanelContext)
}
