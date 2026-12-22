import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { OpenFileContext } from './open-file'
import { FilePanelContext, type FilePanelContextValue, type PanelTab, type PanelViewMode } from './panel-context'
import { hasSource, viewerKind, type PanelFile } from './types'

interface PagePanelState {
  tabs: PanelTab[]
  activeUrl: string | null
  // The panel fills the area.
  expanded: boolean
}

type Pages = Record<string, PagePanelState>

const EMPTY_PAGE: PagePanelState = { tabs: [], activeUrl: null, expanded: false }

const without = (pages: Pages, key: string): Pages => {
  if (!(key in pages)) return pages
  const next = { ...pages }
  delete next[key]
  return next
}

// Holds the open files for everything inside it, scoped per pageKey so leaving a page hides its panel and returning restores it.
// Nothing is persisted across reloads here (panel width lives in FilePanel via localStorage).
export function FilePanelProvider({
  pageKey = 'default',
  children,
}: {
  pageKey?: string
  children: ReactNode
}) {
  const [pages, setPages] = useState<Pages>({})
  // The latest pages, for handlers: they decide what else to do (where focus goes) from the state they change.
  const latest = useRef(pages)
  const [focusRequest, setFocusRequest] = useState(0)
  // What had focus when a page's panel opened; closing the panel gives it back.
  const returnFocus = useRef(new Map<string, HTMLElement>())

  const update = useCallback((next: Pages) => {
    latest.current = next
    setPages(next)
  }, [])

  const current = pages[pageKey] ?? EMPTY_PAGE
  const activeTab = useMemo(
    () => current.tabs.find((tab) => tab.file.rawURL === current.activeUrl) ?? current.tabs[0] ?? null,
    [current.tabs, current.activeUrl],
  )

  const openFile = useCallback(
    (file: PanelFile) => {
      const page = latest.current[pageKey] ?? EMPTY_PAGE
      const focused = document.activeElement
      if (page.tabs.length === 0 && focused instanceof HTMLElement && focused !== document.body) {
        returnFocus.current.set(pageKey, focused)
      }
      const known = page.tabs.some((tab) => tab.file.rawURL === file.rawURL)
      const tabs: PanelTab[] = known
        ? page.tabs.map((tab) => (tab.file.rawURL === file.rawURL ? { ...tab, file } : tab))
        : [...page.tabs, { file, mode: 'preview' }]
      update({ ...latest.current, [pageKey]: { ...page, tabs, activeUrl: file.rawURL } })
      setFocusRequest((count) => count + 1)
    },
    [pageKey, update],
  )

  const selectTab = useCallback(
    (rawURL: string) => {
      const page = latest.current[pageKey]
      if (!page?.tabs.some((tab) => tab.file.rawURL === rawURL)) return
      update({ ...latest.current, [pageKey]: { ...page, activeUrl: rawURL } })
    },
    [pageKey, update],
  )

  const closePanel = useCallback(() => {
    update(without(latest.current, pageKey))
    const target = returnFocus.current.get(pageKey)
    returnFocus.current.delete(pageKey)
    // Without scrolling: the conversation may have moved on since the file was opened.
    if (target?.isConnected) target.focus({ preventScroll: true })
  }, [pageKey, update])

  const closeTab = useCallback(
    (rawURL: string) => {
      const page = latest.current[pageKey]
      const index = page?.tabs.findIndex((tab) => tab.file.rawURL === rawURL) ?? -1
      if (!page || index < 0) return
      const tabs = page.tabs.filter((tab) => tab.file.rawURL !== rawURL)
      if (tabs.length === 0) {
        closePanel()
        return
      }
      const activeUrl = page.activeUrl === rawURL ? (tabs[index] ?? tabs[index - 1]).file.rawURL : page.activeUrl
      update({ ...latest.current, [pageKey]: { ...page, tabs, activeUrl } })
      // The button that was pressed is gone with its tab: focus stays in the panel.
      setFocusRequest((count) => count + 1)
    },
    [pageKey, update, closePanel],
  )

  const setMode = useCallback(
    (rawURL: string, mode: PanelViewMode) => {
      const page = latest.current[pageKey]
      if (!page) return
      const tabs = page.tabs.map((tab) =>
        tab.file.rawURL === rawURL ? { ...tab, mode: hasSource(viewerKind(tab.file.path)) ? mode : 'preview' } : tab,
      )
      update({ ...latest.current, [pageKey]: { ...page, tabs } })
    },
    [pageKey, update],
  )

  const toggleExpanded = useCallback(() => {
    const page = latest.current[pageKey]
    if (page) update({ ...latest.current, [pageKey]: { ...page, expanded: !page.expanded } })
  }, [pageKey, update])

  const contextValue = useMemo<FilePanelContextValue>(
    () => ({
      tabs: current.tabs,
      activeTab,
      expanded: current.expanded,
      focusRequest,
      openFile,
      selectTab,
      closeTab,
      closePanel,
      setMode,
      toggleExpanded,
    }),
    [current.tabs, current.expanded, activeTab, focusRequest, openFile, selectTab, closeTab, closePanel, setMode, toggleExpanded],
  )

  return (
    <FilePanelContext.Provider value={contextValue}>
      <OpenFileContext.Provider value={openFile}>{children}</OpenFileContext.Provider>
    </FilePanelContext.Provider>
  )
}
