import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { OpenFileContext } from './open-file'
import { FilePanelContext, type FilePanelContextValue, type PanelTab, type PanelViewMode } from './panel-context'
import { hasSource, viewerKind, type PanelFile } from './types'

interface PagePanelState {
  tabs: PanelTab[]
  activeUrl: string | null
}

const EMPTY_PAGE: PagePanelState = { tabs: [], activeUrl: null }

// Holds the open files for everything inside it, scoped per pageKey so leaving a page hides its panel and returning restores it.
// Nothing is persisted across reloads here (panel width lives in FilePanel via localStorage).
export function FilePanelProvider({
  pageKey = 'default',
  children,
}: {
  pageKey?: string
  children: ReactNode
}) {
  const [pages, setPages] = useState<Record<string, PagePanelState>>({})
  const [expanded, setExpanded] = useState(false)
  const returnFocusRef = useRef<Map<string, HTMLElement | null>>(new Map())

  const current = pages[pageKey] ?? EMPTY_PAGE
  const activeTab = useMemo(
    () => current.tabs.find((tab) => tab.file.rawURL === current.activeUrl) ?? current.tabs[0] ?? null,
    [current.tabs, current.activeUrl],
  )

  const restoreFocus = useCallback((key: string) => {
    const target = returnFocusRef.current.get(key)
    returnFocusRef.current.delete(key)
    if (target && target.isConnected) {
      target.focus()
    }
  }, [])

  const openFile = useCallback(
    (file: PanelFile) => {
      setPages((prev) => {
        const page = prev[pageKey] ?? EMPTY_PAGE
        if (page.tabs.length === 0 && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          returnFocusRef.current.set(pageKey, document.activeElement)
        }
        const existingIndex = page.tabs.findIndex((tab) => tab.file.rawURL === file.rawURL)
        if (existingIndex >= 0) {
          const nextTabs = page.tabs.slice()
          nextTabs[existingIndex] = { ...nextTabs[existingIndex], file }
          return { ...prev, [pageKey]: { tabs: nextTabs, activeUrl: file.rawURL } }
        }
        const nextTabs: PanelTab[] = [...page.tabs, { file, mode: 'preview' }]
        return { ...prev, [pageKey]: { tabs: nextTabs, activeUrl: file.rawURL } }
      })
    },
    [pageKey],
  )

  const selectTab = useCallback(
    (rawURL: string) => {
      setPages((prev) => {
        const page = prev[pageKey]
        if (!page || !page.tabs.some((tab) => tab.file.rawURL === rawURL)) return prev
        return { ...prev, [pageKey]: { ...page, activeUrl: rawURL } }
      })
    },
    [pageKey],
  )

  const closeTab = useCallback(
    (rawURL: string) => {
      let becameEmpty = false
      setPages((prev) => {
        const page = prev[pageKey]
        if (!page) return prev
        const idx = page.tabs.findIndex((tab) => tab.file.rawURL === rawURL)
        if (idx < 0) return prev
        const nextTabs = page.tabs.filter((tab) => tab.file.rawURL !== rawURL)
        if (nextTabs.length === 0) {
          becameEmpty = true
          const next = { ...prev }
          delete next[pageKey]
          return next
        }
        const nextActive =
          page.activeUrl === rawURL ? (nextTabs[idx] ?? nextTabs[idx - 1] ?? nextTabs[0]).file.rawURL : page.activeUrl
        return { ...prev, [pageKey]: { tabs: nextTabs, activeUrl: nextActive } }
      })
      if (becameEmpty) {
        setExpanded(false)
        restoreFocus(pageKey)
      }
    },
    [pageKey, restoreFocus],
  )

  const closePanel = useCallback(() => {
    setPages((prev) => {
      if (!(pageKey in prev)) return prev
      const next = { ...prev }
      delete next[pageKey]
      return next
    })
    setExpanded(false)
    restoreFocus(pageKey)
  }, [pageKey, restoreFocus])

  const setMode = useCallback(
    (rawURL: string, mode: PanelViewMode) => {
      setPages((prev) => {
        const page = prev[pageKey]
        if (!page) return prev
        const idx = page.tabs.findIndex((tab) => tab.file.rawURL === rawURL)
        if (idx < 0) return prev
        const tab = page.tabs[idx]
        const effectiveMode: PanelViewMode = hasSource(viewerKind(tab.file.path)) ? mode : 'preview'
        if (tab.mode === effectiveMode) return prev
        const nextTabs = page.tabs.slice()
        nextTabs[idx] = { ...tab, mode: effectiveMode }
        return { ...prev, [pageKey]: { ...page, tabs: nextTabs } }
      })
    },
    [pageKey],
  )

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev)
  }, [])

  const contextValue = useMemo<FilePanelContextValue>(
    () => ({
      tabs: current.tabs,
      activeUrl: activeTab?.file.rawURL ?? null,
      activeTab,
      expanded,
      openFile,
      selectTab,
      closeTab,
      closePanel,
      setMode,
      toggleExpanded,
    }),
    [current.tabs, activeTab, expanded, openFile, selectTab, closeTab, closePanel, setMode, toggleExpanded],
  )

  return (
    <FilePanelContext.Provider value={contextValue}>
      <OpenFileContext.Provider value={openFile}>{children}</OpenFileContext.Provider>
    </FilePanelContext.Provider>
  )
}
