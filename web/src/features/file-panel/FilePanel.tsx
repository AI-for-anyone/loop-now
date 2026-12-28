import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link as RouterLink, useInRouterContext } from 'react-router'
import { AlertTriangle, ChevronDown, ChevronLeft, ExternalLink, Folder, Maximize2, Minimize2, RotateCw, X } from 'lucide-react'
import { useSidebarControl } from '@/app/sidebar-context'
import { fileCardAppearance } from '@/features/chat/file-cards'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { BottomSheet } from '@/features/phone/BottomSheet'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { FilePanelResizeHandle } from './FilePanelResizeHandle'
import { useFilePanel, type PanelTab, type PanelViewMode } from './panel-context'
import {
  FILE_PANEL_WIDTH_DEFAULT,
  FILE_PANEL_WIDTH_MIN,
  canDockFilePanel,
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

// The open files on a phone: a chip that says which one of them this is, and a sheet to change to another one or close one. With one file
// left there is nothing to choose, and both go away.
function PhoneTabs({
  tabs,
  activeIndex,
  onSelect,
  onClose,
}: {
  tabs: readonly PanelTab[]
  activeIndex: number
  onSelect: (rawURL: string) => void
  onClose: (rawURL: string) => void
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
          {tabs.map(({ file }, index) => (
            <li key={file.rawURL} className="flex items-center gap-1 border-b border-hairline last:border-b-0">
              <button
                type="button"
                aria-current={index === activeIndex ? 'true' : undefined}
                onClick={() => {
                  onSelect(file.rawURL)
                  setOpen(false)
                }}
                className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-ticket px-1 text-left outline-none focus-visible:shadow-focus"
              >
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: fileCardAppearance(file.path).color }} aria-hidden="true" />
                <span className="min-w-0">
                  <span className={cn('block truncate text-[15px] text-ink', index === activeIndex && 'font-semibold')}>{file.name}</span>
                  <span className="block truncate font-mono text-[12px] text-ink-500">{file.path}</span>
                </span>
              </button>
              <button
                type="button"
                aria-label={copy.closeTab(file.name)}
                onClick={() => onClose(file.rawURL)}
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
  const { collapsed: sidebarCollapsed } = useSidebarControl()
  const desktop = hasInsetTitleBar()
  const [preferredWidth, setPreferredWidth] = useState<number>(() => filePanelWidth.read())
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const tabStripRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const open = (panel?.tabs.length ?? 0) > 0
  const activeTab = panel?.activeTab ?? null
  const activeFile = activeTab?.file ?? null
  const watch = useFileWatch(activeFile, open)

  // Opening a file moves focus into the panel, so Escape closes it.
  const focusRequest = panel?.focusRequest ?? 0
  const answeredRequest = useRef(focusRequest)
  useEffect(() => {
    if (answeredRequest.current === focusRequest) return
    answeredRequest.current = focusRequest
    panelRef.current?.focus({ preventScroll: true })
  }, [focusRequest])

  // With many files open the strip scrolls; the tab of the file that is shown is always in view.
  const activeUrl = activeFile?.rawURL
  const tabCount = panel?.tabs.length ?? 0
  useEffect(() => {
    const strip = tabStripRef.current
    const tab = strip?.querySelector('[role="tab"][aria-selected="true"]')?.parentElement
    if (!strip || !tab) return
    const view = strip.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    if (box.left < view.left) strip.scrollLeft -= view.left - box.left
    else if (box.right > view.right) strip.scrollLeft += box.right - view.right
  }, [activeUrl, tabCount])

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

  if (!panel || !open || !activeTab || !activeFile) return null

  const copy = t.filePanel
  const kind = viewerKind(activeFile.path)
  const canToggleSource = hasSource(kind)
  const effectiveMode: PanelViewMode = canToggleSource ? activeTab.mode : 'preview'
  const appearance = fileCardAppearance(activeFile.path)
  const rawHref = `${activeFile.rawURL}${activeFile.suffix}`
  const multi = panel.tabs.length > 1
  const canDock = !phone && canDockFilePanel(mainWidth)
  const layout: 'phone' | 'overlay' | 'docked' = phone ? 'phone' : panel.expanded || !canDock ? 'overlay' : 'docked'
  const maxWidth = maxFilePanelWidth(mainWidth)
  const currentWidth = clampFilePanelWidth(dragWidth ?? preferredWidth, mainWidth)

  const handleClosePanel = () => {
    const leaveEntry = phone && onPanelEntry()
    panel.closePanel()
    if (leaveEntry) window.history.back()
  }

  const handleCloseTab = (rawURL: string) => {
    if (multi) panel.closeTab(rawURL)
    else handleClosePanel()
  }

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      handleClosePanel()
    }
  }

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = panel.tabs.length
    if (count < 2) return
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = count - 1
    if (nextIndex === null) return
    event.preventDefault()
    const targetTab = panel.tabs[nextIndex]
    if (!targetTab) return
    panel.selectTab(targetTab.file.rawURL)
    tabRefs.current[nextIndex]?.focus()
  }

  const activeIndex = Math.max(
    0,
    panel.tabs.findIndex((tab) => tab.file.rawURL === activeFile.rawURL),
  )

  const iconBtnClass = cn(
    'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus',
    phone ? 'size-9' : 'size-7',
  )
  const iconClass = phone ? 'size-[17px]' : 'size-[15px]'

  const folderProps = { 'aria-label': copy.showInFolder, title: copy.showInFolder, className: iconBtnClass }
  const folderIcon = <Folder className={iconClass} strokeWidth={1.75} aria-hidden="true" />
  const fileTools = (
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
  const panelTools = (
    <>
      {canDock && (
        <button type="button" onClick={panel.toggleExpanded} aria-label={expandLabel} title={expandLabel} className={iconBtnClass}>
          <ExpandIcon className={iconClass} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
      <button type="button" onClick={handleClosePanel} aria-label={copy.close} title={copy.close} className={iconBtnClass}>
        <X className={iconClass} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </>
  )
  // In the desktop app the panel's top bar is where the window's title bar is: it moves the window, and leaves room for the window's
  // buttons when nothing is to the left of it.
  const titleBarClass = cn(desktop && 'window-drag', desktop && sidebarCollapsed && layout === 'overlay' && 'nav:pl-[84px]')

  return (
    <aside
      ref={panelRef}
      role="region"
      tabIndex={-1}
      aria-label={copy.label}
      data-file-panel=""
      data-layout={layout}
      onKeyDown={onPanelKeyDown}
      // The phone shell's swipe for its drawer does not start on a file.
      onTouchStart={phone ? (event) => event.stopPropagation() : undefined}
      style={{ '--file-panel-top': `${topBar}px`, ...(layout === 'docked' && { width: currentWidth }) } as CSSProperties}
      className={cn(
        'group/panel window-no-drag flex min-w-0 flex-col text-ink outline-none',
        // Without the sidebar the page scrolls as a whole and is as tall as what is in it: the panel is as tall as the window then.
        layout === 'docked' &&
          'relative h-full shrink-0 nav:ml-2 max-nav:sticky max-nav:border-l max-nav:border-[var(--file-panel-seam)] max-nav:top-[var(--file-panel-top)] max-nav:h-[calc(100dvh-var(--file-panel-top))] max-nav:self-start',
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

      {/* From the wide layout on, the panel is a sheet of its own beside the page's (or over it). */}
      <div data-file-panel-sheet className={cn('file-panel-surface flex min-h-0 min-w-0 flex-1 flex-col group-focus-visible/panel:shadow-focus', !phone && 'desk-sheet')}>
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
              <div className="truncate text-[14px] font-semibold text-ink" title={activeFile.path}>
                {activeFile.name}
              </div>
              <div className="truncate font-mono text-[11px] text-ink-500">{activeFile.path}</div>
            </div>
            <div className="flex shrink-0 items-center">{fileTools}</div>
          </div>

          {(canToggleSource || multi) && (
            <div className="file-panel-chrome flex items-center justify-between gap-2 border-t border-[var(--file-panel-hairline)] px-3 py-2">
              {canToggleSource ? (
                <ModeToggle mode={effectiveMode} onChange={(next) => panel.setMode(activeFile.rawURL, next)} />
              ) : (
                <span />
              )}
              {multi && <PhoneTabs tabs={panel.tabs} activeIndex={activeIndex} onSelect={panel.selectTab} onClose={handleCloseTab} />}
            </div>
          )}
        </header>
      ) : (
        <header className="shrink-0 border-b border-[var(--file-panel-hairline)]">
          {multi && (
            <div className={cn('file-panel-chrome flex h-10 items-center gap-1.5 border-b border-[var(--file-panel-hairline)] pr-2.5 pl-3', titleBarClass)}>
              <div
                ref={tabStripRef}
                role="tablist"
                aria-label={copy.tabsLabel}
                className="file-panel-tablist flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
              >
                {panel.tabs.map((tab, idx) => {
                  const selected = tab.file.rawURL === activeFile.rawURL
                  const dotColor = fileCardAppearance(tab.file.path).color
                  return (
                    <div
                      key={tab.file.rawURL}
                      className={cn(
                        'group/tab flex h-7 max-w-[190px] min-w-[76px] flex-1 items-center rounded-[8px] pr-1 pl-2.5 transition-colors',
                        selected ? 'file-panel-seg-active text-ink' : 'text-ink-500 hover:bg-surface-hover/60 hover:text-ink',
                      )}
                    >
                      <button
                        ref={(el) => {
                          tabRefs.current[idx] = el
                        }}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        title={tab.file.path}
                        onClick={() => panel.selectTab(tab.file.rawURL)}
                        onKeyDown={(e) => onTabKeyDown(e, idx)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[12.5px] font-medium outline-none focus-visible:shadow-focus"
                      >
                        <span
                          className="size-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: dotColor }}
                          aria-hidden="true"
                        />
                        <span className={cn('truncate', selected && 'font-semibold')}>{tab.file.name}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={copy.closeTab(tab.file.name)}
                        onClick={() => handleCloseTab(tab.file.rawURL)}
                        className="ml-0.5 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-ink-500 opacity-65 hover:bg-surface-hover hover:text-ink hover:opacity-100 focus-visible:opacity-100 focus-visible:shadow-focus"
                      >
                        <X className="size-3" strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">{panelTools}</div>
            </div>
          )}

          <div className={cn('flex items-center gap-2.5 pr-3 pl-4', multi ? 'h-10' : ['h-[46px]', titleBarClass])}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {!multi && (
                <>
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: appearance.color }}
                    aria-hidden="true"
                  />
                  <span className="truncate text-[13.5px] font-semibold text-ink" title={activeFile.path}>
                    {activeFile.name}
                  </span>
                </>
              )}
              {multi && (
                <span className="truncate font-mono text-[11.5px] text-ink-500" title={activeFile.path}>
                  {activeFile.path}
                </span>
              )}
            </div>

            {canToggleSource && (
              <ModeToggle mode={effectiveMode} onChange={(next) => panel.setMode(activeFile.rawURL, next)} />
            )}

            <div className="flex shrink-0 items-center gap-0.5">
              {fileTools}
              {!multi && (
                <>
                  <span className="mx-1 h-3.5 w-px bg-[var(--file-panel-seam)]" aria-hidden="true" />
                  {panelTools}
                </>
              )}
            </div>
          </div>
        </header>
      )}

      {watch.status === 'deleted' && <PanelNote message={copy.notes.deleted} href={rawHref} onReload={watch.reload} />}
      {watch.status === 'too-large' && (
        <PanelNote message={copy.notes.tooLarge(activeFile.maxBytes)} href={rawHref} />
      )}
      {watch.status === 'unreachable' && (
        <PanelNote message={copy.notes.unreachable} href={rawHref} onReload={watch.reload} />
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {watch.status !== 'too-large' && (
          <FileBody key={activeFile.rawURL} file={activeFile} revision={watch.revision} mode={effectiveMode} />
        )}
      </div>
      </div>
    </aside>
  )
}
