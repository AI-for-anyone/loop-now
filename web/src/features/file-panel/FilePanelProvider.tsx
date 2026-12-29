import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { OpenFileContext } from './open-file'
import {
  FilePanelContext,
  isDrawingTab,
  isPageTab,
  type DrawingSlot,
  type DrawingTab,
  type FilePanelContextValue,
  type PageTab,
  type PanelPageAddress,
  type PanelPageKind,
  type PanelTab,
  type PanelViewMode,
} from './panel-context'
import { hasSource, viewerKind, type PanelFile } from './types'

interface PagePanelState {
  tabs: PanelTab[]
  activeId: string | null
  hidden: boolean
  // The panel fills the area.
  expanded: boolean
}

type Pages = Record<string, PagePanelState>

const EMPTY_PAGE: PagePanelState = { tabs: [], activeId: null, hidden: false, expanded: false }
const NEW_TAB: PanelTab = { id: 'new', kind: 'new' }
const START: Pick<PageTab, 'address' | 'visit'> = { address: { search: '', hash: '' }, visit: 0 }

const without = (pages: Pages, key: string): Pages => {
  if (!(key in pages)) return pages
  const next = { ...pages }
  delete next[key]
  return next
}

// Puts a tab in the place of the new tab it was opened from, else at the end. One that is open already keeps its place, and the new tab it
// was chosen in goes.
const withTab = (tabs: readonly PanelTab[], tab: PanelTab, activeId: string | null): PanelTab[] => {
  const fromNew = activeId === NEW_TAB.id
  if (tabs.some(({ id }) => id === tab.id)) return tabs.filter(({ kind }) => !fromNew || kind !== 'new').map((item) => (item.id === tab.id ? tab : item))
  return fromNew ? tabs.map((item) => (item.kind === 'new' ? tab : item)) : [...tabs, tab]
}

// Holds the open tabs for everything inside it, scoped per pageKey so leaving a page hides its panel and returning restores it.
// Nothing is persisted across reloads here (panel width lives in FilePanel via localStorage).
export function FilePanelProvider({
  pageKey = 'default',
  agentKey = pageKey,
  children,
}: {
  pageKey?: string
  // Whose own pages are open. It is another key than pageKey in a phone's window, where each address has files of its own.
  agentKey?: string
  children: ReactNode
}) {
  const [pages, setPages] = useState<Pages>({})
  // The latest pages, for handlers: they decide what else to do (where focus goes) from the state they change.
  const latest = useRef(pages)
  const [focusRequest, setFocusRequest] = useState(0)
  const [offers, setOffers] = useState(0)
  const [pageSlot, setPageSlot] = useState<HTMLElement | null>(null)
  const [drawingSlot, setDrawingSlot] = useState<DrawingSlot | null>(null)
  // What had focus when a page's panel opened; closing or hiding the panel gives it back.
  const returnFocus = useRef(new Map<string, HTMLElement>())
  // The pages in the panel with changes that are not saved. Only asked when a tab is closed, so nothing renders for it.
  const dirtyPages = useRef(new Set<string>())

  const update = useCallback((next: Pages) => {
    latest.current = next
    setPages(next)
  }, [])

  const current = pages[pageKey] ?? EMPTY_PAGE
  const agentTabs = (pages[agentKey] ?? EMPTY_PAGE).tabs
  const agentPages = useMemo(() => agentTabs.filter(isPageTab), [agentTabs])
  const activeTab = useMemo(
    () => current.tabs.find((tab) => tab.id === current.activeId) ?? current.tabs[0] ?? null,
    [current.tabs, current.activeId],
  )

  // Changes this page's panel and shows it, with focus.
  const show = useCallback(
    (change: (page: PagePanelState) => Partial<PagePanelState>) => {
      const page = latest.current[pageKey] ?? EMPTY_PAGE
      const focused = document.activeElement
      if ((page.tabs.length === 0 || page.hidden) && focused instanceof HTMLElement && focused !== document.body) {
        returnFocus.current.set(pageKey, focused)
      }
      update({ ...latest.current, [pageKey]: { ...page, ...change(page), hidden: false } })
      setFocusRequest((count) => count + 1)
    },
    [pageKey, update],
  )

  // The focus goes back when the page is drawn without the panel: until then the panel may lie over what had it.
  const [closed, setClosed] = useState<{ key: string } | null>(null)
  useEffect(() => {
    if (!closed) return
    const had = returnFocus.current.get(closed.key)
    returnFocus.current.delete(closed.key)
    // The button that shows the panel is not there while the panel is, so by now it is another one.
    const target = had?.isConnected ? had : document.querySelector<HTMLElement>('[data-panel-show]')
    // Without scrolling: the conversation may have moved on since the panel was opened.
    target?.focus({ preventScroll: true })
  }, [closed])
  const giveFocusBack = useCallback(() => {
    const focused = document.activeElement
    // Someone who writes in the page while the panel goes keeps the cursor.
    if (focused && focused !== document.body && !focused.closest('[data-file-panel]')) returnFocus.current.delete(pageKey)
    else setClosed({ key: pageKey })
  }, [pageKey])

  const openFile = useCallback(
    (file: PanelFile) =>
      show(({ tabs, activeId }) => {
        const open = tabs.find((tab) => tab.id === file.rawURL)
        return { tabs: withTab(tabs, { id: file.rawURL, kind: 'file', file, mode: open?.kind === 'file' ? open.mode : 'preview' }, activeId), activeId: file.rawURL }
      }),
    [show],
  )

  const openDrawing = useCallback(
    ({ id, name }: { id: string; name: string }) =>
      show(({ tabs, activeId }) => {
        const tab: DrawingTab = { id: `drawing:${id}`, kind: 'drawing', drawingId: id, name }
        return { tabs: withTab(tabs, tab, activeId), activeId: tab.id }
      }),
    [show],
  )

  const openPage = useCallback(
    (page: PanelPageKind, address?: PanelPageAddress) =>
      show(({ tabs, activeId }) => {
        const open = tabs.find((tab) => tab.id === page)
        const was = open?.kind === 'page' ? open : START
        const tab: PageTab = { id: page, kind: 'page', address: address ?? was.address, visit: address ? was.visit + 1 : was.visit }
        return { tabs: withTab(tabs, tab, activeId), activeId: page }
      }),
    [show],
  )

  const openNew = useCallback(
    () => show(({ tabs }) => ({ tabs: tabs.some((tab) => tab.kind === 'new') ? tabs : [...tabs, NEW_TAB], activeId: NEW_TAB.id })),
    [show],
  )

  const putAway = useCallback(() => {
    const page = latest.current[pageKey]
    if (page) update({ ...latest.current, [pageKey]: { ...page, hidden: true } })
  }, [pageKey, update])

  const togglePanel = useCallback(() => {
    const page = latest.current[pageKey] ?? EMPTY_PAGE
    if (page.tabs.length === 0) openNew()
    else if (page.hidden) show(() => ({}))
    else {
      putAway()
      giveFocusBack()
    }
  }, [pageKey, openNew, show, putAway, giveFocusBack])

  const selectTab = useCallback(
    (id: string) => {
      const page = latest.current[pageKey]
      if (!page?.tabs.some((tab) => tab.id === id)) return
      update({ ...latest.current, [pageKey]: { ...page, activeId: id } })
    },
    [pageKey, update],
  )

  const closePanel = useCallback(() => {
    update(without(latest.current, pageKey))
    giveFocusBack()
  }, [pageKey, update, giveFocusBack])

  const closeTab = useCallback(
    (id: string) => {
      const page = latest.current[pageKey]
      const index = page?.tabs.findIndex((tab) => tab.id === id) ?? -1
      if (!page || index < 0) return
      const tabs = page.tabs.filter((tab) => tab.id !== id)
      if (tabs.length === 0) {
        closePanel()
        return
      }
      const activeId = page.activeId === id ? (tabs[index] ?? tabs[index - 1]).id : page.activeId
      update({ ...latest.current, [pageKey]: { ...page, tabs, activeId } })
      // The button that was pressed is gone with its tab: focus stays in the panel.
      setFocusRequest((count) => count + 1)
    },
    [pageKey, update, closePanel],
  )

  const dropDrawing = useCallback(
    (drawingId: string) => {
      const id: DrawingTab['id'] = `drawing:${drawingId}`
      const here = latest.current[pageKey]
      const wasShown = here !== undefined && !here.hidden && (here.tabs.find((tab) => tab.id === here.activeId) ?? here.tabs[0])?.id === id
      const elsewhere = Object.entries(latest.current).flatMap(([key, page]) => {
        const tabs = key === pageKey ? page.tabs : page.tabs.filter((tab) => tab.id !== id)
        return tabs.length > 0 ? [[key, tabs.length === page.tabs.length ? page : { ...page, tabs }] as const] : []
      })
      update(Object.fromEntries(elsewhere))
      closeTab(id)
      return wasShown
    },
    [pageKey, update, closeTab],
  )

  const openDrawings = useMemo(() => new Set(Object.values(pages).flatMap(({ tabs }) => tabs.filter(isDrawingTab).map((tab) => tab.drawingId))), [pages])

  const changeTabs = useCallback(
    (change: (tab: PanelTab) => PanelTab) => {
      const page = latest.current[pageKey]
      if (page) update({ ...latest.current, [pageKey]: { ...page, tabs: page.tabs.map(change) } })
    },
    [pageKey, update],
  )

  const setMode = useCallback(
    (id: string, mode: PanelViewMode) =>
      changeTabs((tab) => (tab.kind === 'file' && tab.id === id ? { ...tab, mode: hasSource(viewerKind(tab.file.path)) ? mode : 'preview' } : tab)),
    [changeTabs],
  )

  const setAddress = useCallback(
    (page: PanelPageKind, address: PanelPageAddress) => changeTabs((tab) => (tab.kind === 'page' && tab.id === page ? { ...tab, address } : tab)),
    [changeTabs],
  )

  const setDirty = useCallback((page: PanelPageKind, dirty: boolean) => {
    if (dirty) dirtyPages.current.add(page)
    else dirtyPages.current.delete(page)
  }, [])
  const isDirty = useCallback((id: string) => dirtyPages.current.has(id), [])

  const toggleExpanded = useCallback(() => {
    const page = latest.current[pageKey]
    if (page) update({ ...latest.current, [pageKey]: { ...page, expanded: !page.expanded } })
  }, [pageKey, update])

  const offerPages = useCallback(() => {
    setOffers((count) => count + 1)
    return () => setOffers((count) => count - 1)
  }, [])

  const contextValue = useMemo<FilePanelContextValue>(
    () => ({
      tabs: current.tabs,
      activeTab,
      pages: agentPages,
      open: current.tabs.length > 0 && !current.hidden,
      expanded: current.expanded,
      offersPages: offers > 0,
      focusRequest,
      openFile,
      openDrawing,
      dropDrawing,
      openDrawings,
      openPage,
      openNew,
      selectTab,
      closeTab,
      closePanel,
      togglePanel,
      putAway,
      setMode,
      setAddress,
      setDirty,
      isDirty,
      toggleExpanded,
      offerPages,
      pageSlot,
      setPageSlot,
      drawingSlot,
      setDrawingSlot,
    }),
    [current.tabs, current.hidden, current.expanded, activeTab, agentPages, offers, focusRequest, openFile, openDrawing, dropDrawing, openDrawings, openPage, openNew, selectTab, closeTab, closePanel, togglePanel, putAway, setMode, setAddress, setDirty, isDirty, toggleExpanded, offerPages, pageSlot, drawingSlot],
  )

  return (
    <FilePanelContext.Provider value={contextValue}>
      <OpenFileContext.Provider value={openFile}>{children}</OpenFileContext.Provider>
    </FilePanelContext.Provider>
  )
}
