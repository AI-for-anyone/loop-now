import { createContext, useContext } from 'react'
import type { PanelFile } from './types'

export type PanelViewMode = 'preview' | 'source'

// The Agent's own pages that open beside its conversation.
export type PanelPageKind = 'folder' | 'terminal' | 'config' | 'inbox'

// Where a page in the panel is: what its address had after the path when it was a page of its own (?tab=, ?path=, #section).
export interface PanelPageAddress {
  search: string
  hash: string
}

export interface FileTab {
  id: string
  kind: 'file'
  file: PanelFile
  mode: PanelViewMode
}

export interface PageTab {
  id: PanelPageKind
  kind: 'page'
  address: PanelPageAddress
  // Grows with every link that opened the page at an address, also the same one again.
  visit: number
}

// A drawing of a project (features/drawings). name: as it was when it was opened, for when it is no longer in the list.
export interface DrawingTab {
  id: `drawing:${string}`
  kind: 'drawing'
  drawingId: string
  name: string
}

// The page of the "+" button: what can be opened here.
export interface NewTab {
  id: 'new'
  kind: 'new'
}

export type PanelTab = FileTab | PageTab | DrawingTab | NewTab

export const isFileTab = (tab: PanelTab): tab is FileTab => tab.kind === 'file'
export const isDrawingTab = (tab: PanelTab): tab is DrawingTab => tab.kind === 'drawing'
export const isPageTab = (tab: PanelTab): tab is PageTab => tab.kind === 'page'

export interface DrawingSlot {
  drawingId: string
  element: HTMLElement
}

export interface FilePanelContextValue {
  tabs: readonly PanelTab[]
  activeTab: PanelTab | null
  // The Agent's own pages that are open in its panel. In a phone's window the panel shows files only; these wait until it is wide again.
  pages: readonly PageTab[]
  // Whether the panel is shown. A hidden panel keeps its tabs.
  open: boolean
  expanded: boolean
  // Whether the page beside the panel offers pages of its own (an Agent's conversation does): then there is a "+", and the panel can be
  // hidden, because the page has a button that brings it back.
  offersPages: boolean
  // Grows when the person opened something or closed one of several tabs: the panel takes focus then, so Escape works in it. Coming back
  // to a page with an open panel does not move focus.
  focusRequest: number
  openFile: (file: PanelFile) => void
  openDrawing: (drawing: { id: string; name: string }) => void
  // Takes a drawing that was deleted out of the panel of every page; whether it was the one shown.
  dropDrawing: (drawingId: string) => boolean
  // The drawings with a tab in the panel of any page.
  openDrawings: ReadonlySet<string>
  // Opens a page, or goes to it when it is open; without an address it stays where it was.
  openPage: (page: PanelPageKind, address?: PanelPageAddress) => void
  openNew: () => void
  selectTab: (id: string) => void
  closeTab: (id: string) => void
  closePanel: () => void
  // Shows or hides the panel; showing one without tabs opens a new tab.
  togglePanel: () => void
  // Hides the panel for someone who goes on in the page beside it: the focus stays where it is.
  putAway: () => void
  setMode: (id: string, mode: PanelViewMode) => void
  setAddress: (page: PanelPageKind, address: PanelPageAddress) => void
  // A page with changes that are not saved: closing its tab asks first.
  setDirty: (page: PanelPageKind, dirty: boolean) => void
  isDirty: (id: string) => boolean
  toggleExpanded: () => void
  // Called by the page that offers its pages, while it is shown; returns what takes the offer back.
  offerPages: () => () => void
  // Where the panel wants the pages: the page beside it renders them in here, so they keep that page's Agent and project.
  pageSlot: HTMLElement | null
  setPageSlot: (slot: HTMLElement | null) => void
  // Where the panel wants the drawing it shows; null while it shows none.
  drawingSlot: DrawingSlot | null
  setDrawingSlot: (slot: DrawingSlot | null) => void
}

export const FilePanelContext = createContext<FilePanelContextValue | null>(null)

export function useFilePanel(): FilePanelContextValue | null {
  return useContext(FilePanelContext)
}
