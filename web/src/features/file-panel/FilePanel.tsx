import { useTabDrag } from '@/lib/tab-drag'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Link as RouterLink, useInRouterContext } from 'react-router'
import { AlertTriangle, ChevronDown, ChevronLeft, ExternalLink, Folder, Maximize2, Minimize2, PanelRight, RotateCw, X } from 'lucide-react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { mac } from '@/features/chat/composer-style'
import { fileCardAppearance } from '@/features/chat/file-cards'
import { DrawingListContext } from '@/features/drawings/actions'
import { DrawingTabIcon } from '@/features/drawings/DrawingTabIcon'
import { DrawingPanelTools } from '@/features/drawings/lazy'
import { UnseenDot } from '@/features/drawings/UnseenDot'
import { useUnseenDrawing } from '@/features/drawings/use-seen-drawings'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { BottomSheet } from '@/features/phone/BottomSheet'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { FilePanelResizeHandle } from './FilePanelResizeHandle'
import { useFilePanel, type DrawingSlot, type PanelTab, type PanelViewMode } from './panel-context'
import { panelPageIcon, panelPageName } from './panel-pages'
import { usePanelView } from './panel-view'
import {
  FILE_PANEL_WIDTH_DEFAULT,
  FILE_PANEL_WIDTH_MIN,
  clampFilePanelWidth,
  filePanelWidth,
  maxFilePanelWidth,
} from './panel-width'
import { hasSource, viewerKind } from './types'
import { useFileWatch } from './use-file-watch'
import { FileBody } from './viewers'

// Marks the history entry a phone's panel adds, so the system Back closes the panel instead of leaving the page.
const PHONE_HISTORY_FLAG = '__loopNowFilePanel'

const onPanelEntry = (): boolean => (window.history.state as Record<string, unknown> | null)?.[PHONE_HISTORY_FLAG] === true

function ModeToggle({
  mode,
  onChange,
}: {
  mode: PanelViewMode
  onChange: (next: PanelViewMode) => void
}) {
  const copy = t.filePanel
  return (
    <div
      role="group"
      aria-label={copy.modeGroup}
      className="file-panel-seg inline-flex shrink-0 items-center rounded-[9px] p-[2.5px]"
    >
      <button
        type="button"
        aria-pressed={mode === 'preview'}
        onClick={() => onChange('preview')}
        className={cn(
          'inline-flex h-6 cursor-pointer items-center rounded-[7px] px-2.5 text-[12px] font-medium transition-colors outline-none focus-visible:shadow-focus',
          mode === 'preview' ? 'file-panel-seg-active font-semibold text-ink' : 'text-ink-500 hover:text-ink',
        )}
      >
        {copy.preview}
      </button>
      <button
        type="button"
        aria-pressed={mode === 'source'}
        onClick={() => onChange('source')}
        className={cn(
          'inline-flex h-6 cursor-pointer items-center rounded-[7px] px-2.5 text-[12px] font-medium transition-colors outline-none focus-visible:shadow-focus',
          mode === 'source' ? 'file-panel-seg-active font-semibold text-ink' : 'text-ink-500 hover:text-ink',
        )}
      >
        {copy.source}
      </button>
    </div>
  )
}

function PanelNote({
  message,
  href,
  onReload,
}: {
  message: string
  href: string
  onReload?: () => void
}) {
  const copy = t.filePanel
  return (
    <div
      role="status"
      data-file-panel-note=""
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--file-panel-hairline)] bg-tint-yellow/70 px-4 py-2.5 text-[13px] text-ink"
    >
      <AlertTriangle className="size-4 shrink-0 text-ink-700" strokeWidth={1.8} aria-hidden="true" />
      <span className="min-w-0 flex-1">{message}</span>
      <div className="flex shrink-0 items-center gap-2">
        {onReload && (
          <button
            type="button"
            onClick={onReload}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-ticket border border-hairline bg-surface-control px-2.5 text-[12px] font-medium text-ink hover:bg-surface-hover focus-visible:shadow-focus"
          >
            <RotateCw className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
            {copy.reload}
          </button>
        )}
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-7 items-center gap-1 rounded-ticket border border-hairline bg-surface-control px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-surface-hover focus-visible:shadow-focus"
        >
          <ExternalLink className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
          {copy.openInBrowser}
        </a>
      </div>
    </div>
  )
}

// The mark of the drawing in a tab.
function DrawingIcon({ tab, className }: { tab: PanelTab; className: string }) {
  const drawings = useContext(DrawingListContext)
  return <DrawingTabIcon progress={tab.kind === 'drawing' && drawings?.some(({ id, progress }) => id === tab.drawingId && progress)} className={className} />
}

// The open files on a phone: a chip that says which one of them this is, and a sheet to change to another one or close one. With one file
// left there is nothing to choose, and both go away.
function PhoneTabs({
  tabs,
  nameOf,
  unseen,
  activeIndex,
  onSelect,
  onClose,
}: {
  tabs: readonly PanelTab[]
  nameOf: (tab: PanelTab) => string
  unseen: (tab: PanelTab) => boolean
  activeIndex: number
  onSelect: (id: string) => void
  onClose: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const copy = t.filePanel
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="file-panel-seg-active inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full pr-2.5 pl-3 text-[13px] font-medium text-ink outline-none focus-visible:shadow-focus"
      >
        {copy.tabCount(activeIndex + 1, tabs.length)}
        <ChevronDown className="size-3.5" strokeWidth={2} aria-hidden="true" />
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} title={copy.label} showTitle>
        <ul className="flex flex-col pb-1">
          {tabs.map((tab, index) => (
            <li key={tab.id} className="flex items-center gap-1 border-b border-hairline last:border-b-0">
              <button
                type="button"
                aria-current={index === activeIndex ? 'true' : undefined}
                aria-label={unseen(tab) ? t.agentDrawings.unseen(nameOf(tab)) : undefined}
                onClick={() => {
                  onSelect(tab.id)
                  setOpen(false)
                }}
                className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-ticket px-1 text-left outline-none focus-visible:shadow-focus"
              >
                {tab.kind === 'file' ? (
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: fileCardAppearance(tab.file.path).color }} aria-hidden="true" />
                ) : (
                  <DrawingIcon tab={tab} className="-mx-1 size-4 text-ink-500" />
                )}
                <span className="min-w-0">
                  <span className={cn('block truncate text-[15px] text-ink', index === activeIndex && 'font-semibold')}>{nameOf(tab)}</span>
                  {tab.kind === 'file' && <span className="block truncate font-mono text-[12px] text-ink-500">{tab.file.path}</span>}
                </span>
                {unseen(tab) && <UnseenDot />}
              </button>
              <button
                type="button"
                aria-label={copy.closeTab(nameOf(tab))}
                onClick={() => onClose(tab.id)}
                className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-ticket text-ink-500 outline-none focus-visible:shadow-focus"
              >
                <X className="size-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </BottomSheet>
    </>
  )
}

// One tab of the strip: its icon (a file has a dot in its kind's color), its name, and the button that closes it.
function PanelTabItem({
  tab,
  name,
  unseen,
  selected,
  buttonRef,
  onSelect,
  onKeyDown,
  onClose,
}: {
  tab: PanelTab
  name: string
  // A drawing an Agent changed and the person has not looked at.
  unseen: boolean
  selected: boolean
  buttonRef: (element: HTMLButtonElement | null) => void
  onSelect: (event: ReactMouseEvent) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  onClose: () => void
}) {
  const Icon = tab.kind === 'page' ? panelPageIcon[tab.id] : null
  return (
    <div
      className={cn(
        'group/tab window-no-drag flex h-8 max-w-[200px] min-w-0 shrink-0 items-center rounded-[8px] pr-1.5 pl-2.5 transition-colors',
        selected ? 'bg-surface-active text-ink' : 'text-ink-500 hover:bg-surface-hover hover:text-ink',
      )}
    >
      <button
        ref={buttonRef}
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        aria-label={unseen ? t.agentDrawings.unseen(name) : undefined}
        title={tab.kind === 'file' ? tab.file.path : undefined}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[6px] text-left text-[13px] font-medium outline-none focus-visible:shadow-focus"
      >
        {Icon && <Icon className="size-[15px] shrink-0" strokeWidth={1.75} aria-hidden="true" />}
        {tab.kind === 'drawing' && <DrawingIcon tab={tab} className="size-[15px]" />}
        {tab.kind === 'file' && (
          <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: fileCardAppearance(tab.file.path).color }} aria-hidden="true" />
        )}
        <span className="truncate">{name}</span>
        {unseen && <UnseenDot />}
      </button>
      <button
        type="button"
        aria-label={t.filePanel.closeTab(name)}
        onClick={onClose}
        className={cn(
          'ml-1 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-ink-500 outline-none hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 focus-visible:shadow-focus',
          !selected && 'opacity-0 group-hover/tab:opacity-100',
        )}
      >
        <X className="size-3" strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  )
}

function PageSlot({ shown, onSlot }: { shown: boolean; onSlot: (slot: HTMLElement | null) => void }) {
  return <div ref={onSlot} data-panel-pages="" className={cn('@container/panel min-h-0 flex-1 flex-col overflow-hidden', shown ? 'flex' : 'hidden')} />
}

const tabName = (tab: PanelTab): string => {
  if (tab.kind === 'file') return tab.file.name
  if (tab.kind === 'drawing') return tab.name
  return panelPageName(tab.id)
}

// Where the drawing that is shown goes: its editor lives outside of the panel and is moved in here (DrawingHosts).
function DrawingPlace({ drawingId, onSlot }: { drawingId: string; onSlot: (slot: DrawingSlot | null) => void }) {
  const slot = useCallback((element: HTMLElement | null) => onSlot(element && { drawingId, element }), [drawingId, onSlot])
  return <div ref={slot} data-panel-drawing="" className="min-h-0 flex-1 overflow-hidden" />
}

// The right side of the page's sheet: tabs with files and the Agent's own pages. Its first line is as high as the page's own bar,
// so the two read as one. On a phone it shows files only, over the whole screen.
export function FilePanel({
  mainWidth,
  phone,
  topBar = 48,
}: {
  mainWidth: number
  phone: boolean
  // The height of the bar over the main area in windows without the sidebar.
  topBar?: number
}) {
  const panel = useFilePanel()
  const inRouter = useInRouterContext()
  const desktop = hasInsetTitleBar()
  const [preferredWidth, setPreferredWidth] = useState<number>(() => filePanelWidth.read())
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  // The tab with unsaved changes that is about to be closed.
  const [closing, setClosing] = useState<string | null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const { ref: tabStripRef, props: tabDrag } = useTabDrag(panel?.moveTab)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const { tabs, activeTab, open, canDock, layout } = usePanelView(mainWidth, phone)
  const drawings = useContext(DrawingListContext)
  const nameOf = (tab: PanelTab) => (tab.kind === 'drawing' ? drawings?.find(({ id }) => id === tab.drawingId)?.name : undefined) ?? tabName(tab)
  const isUnseen = useUnseenDrawing()
  const unseen = (tab: PanelTab) => tab.kind === 'drawing' && !(open && tab === activeTab) && (drawings?.some((drawing) => drawing.id === tab.drawingId && isUnseen(drawing)) ?? false)
  const fileTab = activeTab?.kind === 'file' ? activeTab : null
  const activeFile = fileTab?.file ?? null
  const watch = useFileWatch(activeFile, open)

  // Opening something moves focus into the panel, so Escape works in it. Before the effects of what was opened, which may put it on one of
  // its own parts.
  const focusRequest = panel?.focusRequest ?? 0
  const answeredRequest = useRef(focusRequest)
  useLayoutEffect(() => {
    if (answeredRequest.current === focusRequest) return
    answeredRequest.current = focusRequest
    panelRef.current?.focus({ preventScroll: true })
  }, [focusRequest])

  // A hidden panel is silent.
  useEffect(() => {
    if (!open) panelRef.current?.querySelectorAll<HTMLMediaElement>('video, audio').forEach((media) => media.pause())
  }, [open])

  // With many tabs open the strip scrolls; the one that is shown is always in view.
  const activeId = activeTab?.id
  const tabCount = tabs.length
  useEffect(() => {
    const strip = tabStripRef.current
    const tab = strip?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement
    if (!strip || !tab) return
    const view = strip.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    if (box.left < view.left) strip.scrollLeft -= view.left - box.left
    else if (box.right > view.right) strip.scrollLeft += box.right - view.right
  }, [activeId, tabCount, tabStripRef])

  // ⇧⌘B / Ctrl+Shift+B shows and hides the panel, also while writing.
  const togglePanel = panel?.togglePanel
  const offersPages = panel?.offersPages === true
  useEffect(() => {
    if (phone || !offersPages || !togglePanel) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'b') return
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return
      event.preventDefault()
      togglePanel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [phone, offersPages, togglePanel])

  // On a phone the open panel has its own history entry. The entry itself is marked, so the panel of another page, or of a page that
  // was left and opened again, gets its own.
  const closePanel = panel?.closePanel
  useEffect(() => {
    if (!phone || !open || !closePanel) return
    if (!onPanelEntry()) {
      try {
        window.history.pushState({ ...(window.history.state as object | null), [PHONE_HISTORY_FLAG]: true }, '')
      } catch {
        // Ignore restricted history environments.
      }
    }
    const onPopState = () => {
      if (!onPanelEntry()) closePanel()
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [phone, open, closePanel])

  if (!panel || !activeTab) return null

  const copy = t.filePanel
  const canToggleSource = activeFile !== null && hasSource(viewerKind(activeFile.path))
  const effectiveMode: PanelViewMode = fileTab && canToggleSource ? fileTab.mode : 'preview'
  const rawHref = activeFile ? `${activeFile.rawURL}${activeFile.suffix}` : ''
  const multi = tabs.length > 1
  const maxWidth = maxFilePanelWidth(mainWidth)
  const currentWidth = clampFilePanelWidth(dragWidth ?? preferredWidth, mainWidth)

  const handleClosePanel = () => {
    const leaveEntry = phone && onPanelEntry()
    panel.closePanel()
    if (leaveEntry) window.history.back()
  }
  // Beside a page that can bring the panel back, it is put away with its tabs.
  const leavePanel = () => (offersPages ? panel.togglePanel() : handleClosePanel())

  const closeNow = (id: string) => {
    if (multi) panel.closeTab(id)
    else handleClosePanel()
  }
  const handleCloseTab = (id: string) => (panel.isDirty(id) ? setClosing(id) : closeNow(id))

  // In the Agent's own pages Escape belongs to what is being typed, in a drawing to what is being drawn.
  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if ((activeTab.kind === 'page' || activeTab.kind === 'drawing') && event.target !== event.currentTarget) return
    event.preventDefault()
    leavePanel()
  }

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = tabs.length
    if (count < 2 || event.altKey) return
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = count - 1
    if (nextIndex === null) return
    event.preventDefault()
    const targetTab = tabs[nextIndex]
    if (!targetTab) return
    panel.selectTab(targetTab.id)
    tabRefs.current[nextIndex]?.focus()
  }

  const shownDrawing = activeTab.kind === 'drawing' ? (drawings?.find(({ id }) => id === activeTab.drawingId) ?? null) : null
  const activeIndex = Math.max(0, tabs.indexOf(activeTab))

  const iconBtnClass = cn(
    'window-no-drag inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus',
    phone ? 'size-9' : 'size-7',
  )
  const iconClass = phone ? 'size-[17px]' : 'size-[15px]'
  const barIconClass = 'size-4'

  const folderProps = { 'aria-label': copy.showInFolder, title: copy.showInFolder, className: iconBtnClass }
  const folderIcon = <Folder className={iconClass} strokeWidth={1.75} aria-hidden="true" />
  const fileTools = activeFile && (
    <>
      <button type="button" onClick={watch.reload} aria-label={copy.reload} title={copy.reload} className={iconBtnClass}>
        <RotateCw className={iconClass} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {activeFile.folderLink &&
        (inRouter ? (
          <RouterLink to={activeFile.folderLink} {...folderProps}>{folderIcon}</RouterLink>
        ) : (
          <a href={activeFile.folderLink} {...folderProps}>{folderIcon}</a>
        ))}
      <a
        href={rawHref}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={copy.openInBrowser}
        title={copy.openInBrowser}
        className={iconBtnClass}
      >
        <ExternalLink className={iconClass} strokeWidth={1.75} aria-hidden="true" />
      </a>
    </>
  )
  const expandLabel = panel.expanded ? copy.restore : copy.expand
  const ExpandIcon = panel.expanded ? Minimize2 : Maximize2
  const hideLabel = offersPages ? copy.hide : copy.close

  return (
    <aside
      ref={panelRef}
      role="region"
      tabIndex={-1}
      aria-label={copy.label}
      data-file-panel=""
      data-layout={layout}
      // Hidden, not gone: its pages and files stay as they are.
      hidden={!open}
      onKeyDown={onPanelKeyDown}
      // The phone shell's swipe for its drawer does not start on a file.
      onTouchStart={phone ? (event) => event.stopPropagation() : undefined}
      style={{ '--file-panel-top': `${topBar}px`, ...(layout === 'docked' && { width: currentWidth }) } as CSSProperties}
      className={cn(
        // Focus lands here only to give Escape a place; a ring around half the window would say more than that.
        'window-no-drag min-w-0 flex-col text-ink outline-none focus-visible:shadow-none',
        open ? 'flex' : 'hidden',
        // Without the sidebar the page scrolls as a whole and is as tall as what is in it: the panel is as tall as the window then.
        layout === 'docked' &&
          'relative h-full shrink-0 border-l border-hairline max-nav:sticky max-nav:top-[var(--file-panel-top)] max-nav:h-[calc(100dvh-var(--file-panel-top))] max-nav:self-start',
        layout === 'overlay' && 'absolute inset-0 z-20 max-nav:fixed max-nav:top-[var(--file-panel-top)]',
        layout === 'phone' && 'fixed inset-0 z-40 h-dvh',
      )}
    >
      {layout === 'docked' && (
        <FilePanelResizeHandle
          width={currentWidth}
          min={FILE_PANEL_WIDTH_MIN}
          max={maxWidth}
          mainWidth={mainWidth}
          onPreview={setDragWidth}
          onCommit={(nextWidth) => {
            setPreferredWidth(nextWidth)
            filePanelWidth.write(nextWidth)
          }}
          onReset={() => {
            setDragWidth(null)
            setPreferredWidth(FILE_PANEL_WIDTH_DEFAULT)
            filePanelWidth.clear()
          }}
        />
      )}

      <div data-file-panel-sheet className="riso-scrollbar flex min-h-0 min-w-0 flex-1 flex-col bg-surface-canvas">
      {phone ? (
        <header className="flex shrink-0 flex-col border-b border-[var(--file-panel-hairline)]">
          <div className="flex h-[52px] items-center gap-1.5 px-2.5">
            <button
              type="button"
              onClick={handleClosePanel}
              aria-label={copy.back}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-[9px] pr-2 pl-1 text-[14px] font-semibold text-riso-blue outline-none hover:bg-surface-hover focus-visible:shadow-focus"
            >
              <ChevronLeft className="size-[18px]" strokeWidth={2.2} aria-hidden="true" />
              <span>{copy.back}</span>
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold text-ink" title={activeFile?.path}>
                {nameOf(activeTab)}
              </div>
              {activeFile && <div className="truncate font-mono text-[11px] text-ink-500">{activeFile.path}</div>}
            </div>
            <div className="flex shrink-0 items-center">{fileTools}</div>
          </div>

          {(canToggleSource || multi) && (
            <div className="file-panel-chrome flex items-center justify-between gap-2 border-t border-[var(--file-panel-hairline)] px-3 py-2">
              {canToggleSource ? (
                <ModeToggle mode={effectiveMode} onChange={(next) => panel.setMode(activeTab.id, next)} />
              ) : (
                <span />
              )}
              {multi && <PhoneTabs tabs={tabs} nameOf={nameOf} unseen={unseen} activeIndex={activeIndex} onSelect={panel.selectTab} onClose={handleCloseTab} />}
            </div>
          )}
        </header>
      ) : (
        <header className="shrink-0">
          {/* In the desktop app this line is where the window's title bar is: it moves the window. Over the whole page it is the page's first
              bar, and leaves the same room at its left. */}
          <div
            data-panel-bar=""
            className={cn(
              'flex h-12 items-center gap-1 border-b border-hairline px-2.5',
              desktop && 'window-drag',
              layout === 'overlay' && 'side-room nav:pl-[max(10px,var(--side-room))]',
            )}
          >
            <div {...tabDrag} role="tablist" aria-label={copy.tabsLabel} className="file-panel-tablist flex min-w-0 items-center gap-1 overflow-x-auto py-1">
              {tabs.map((tab, index) => (
                <PanelTabItem
                  key={tab.id}
                  tab={tab}
                  name={nameOf(tab)}
                  unseen={unseen(tab)}
                  selected={tab.id === activeTab.id}
                  buttonRef={(element) => {
                    tabRefs.current[index] = element
                  }}
                  // A click on a drawing goes on drawing in it; with the keys (a click without a count) one stays on the tabs.
                  onSelect={({ detail }) => (tab.kind === 'drawing' && detail > 0 ? panel.openDrawing({ id: tab.drawingId, name: tab.name }) : panel.selectTab(tab.id))}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  onClose={() => handleCloseTab(tab.id)}
                />
              ))}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
              {canDock && (
                <button type="button" onClick={panel.toggleExpanded} aria-label={expandLabel} title={expandLabel} className={iconBtnClass}>
                  <ExpandIcon className={barIconClass} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={leavePanel}
                aria-label={hideLabel}
                title={offersPages ? `${hideLabel} (${copy.toggleShortcut(mac)})` : hideLabel}
                className={iconBtnClass}
              >
                {offersPages ? (
                  <PanelRight className={barIconClass} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <X className={barIconClass} strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {activeFile && (
            <div data-file-tools="" className="flex h-10 items-center gap-2.5 border-b border-hairline pr-2.5 pl-4">
              <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-500" title={activeFile.path}>
                {activeFile.path}
              </span>
              {canToggleSource && <ModeToggle mode={effectiveMode} onChange={(next) => panel.setMode(activeTab.id, next)} />}
              <div className="flex shrink-0 items-center gap-0.5">{fileTools}</div>
            </div>
          )}
          {activeTab.kind === 'drawing' && <DrawingPanelTools drawingId={activeTab.drawingId} drawing={shownDrawing} />}
        </header>
      )}

      {activeFile && watch.status === 'deleted' && <PanelNote message={copy.notes.deleted} href={rawHref} onReload={watch.reload} />}
      {activeFile && watch.status === 'too-large' && (
        <PanelNote message={copy.notes.tooLarge(activeFile.maxBytes)} href={rawHref} />
      )}
      {activeFile && watch.status === 'unreachable' && (
        <PanelNote message={copy.notes.unreachable} href={rawHref} onReload={watch.reload} />
      )}

      {activeFile && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {watch.status !== 'too-large' && (
            <FileBody key={activeFile.rawURL} file={activeFile} revision={watch.revision} mode={effectiveMode} />
          )}
        </div>
      )}
      {activeTab.kind === 'drawing' && open && <DrawingPlace drawingId={activeTab.drawingId} onSlot={panel.setDrawingSlot} />}
      {/* The page beside the panel renders the Agent's own pages in here (AgentPage). */}
      {!phone && <PageSlot shown={activeTab.kind === 'page'} onSlot={panel.setPageSlot} />}
      </div>
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(next) => !next && setClosing(null)}
        title={t.common.unsavedTitle}
        body={t.common.unsavedLeave}
        confirmLabel={t.common.leave}
        onConfirm={() => {
          if (closing !== null) closeNow(closing)
          setClosing(null)
        }}
      />
    </aside>
  )
}
