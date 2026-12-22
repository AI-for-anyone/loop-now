import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link as RouterLink, useInRouterContext } from 'react-router'
import { AlertTriangle, ChevronLeft, ExternalLink, Folder, Maximize2, Minimize2, RotateCw, X } from 'lucide-react'
import { fileCardAppearance } from '@/features/chat/file-cards'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { FilePanelResizeHandle } from './FilePanelResizeHandle'
import { useFilePanel, type PanelViewMode } from './panel-context'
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

const PHONE_HISTORY_FLAG = '__loopNowFilePanel'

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

export function FilePanel({
  mainWidth,
  phone,
}: {
  mainWidth: number
  phone: boolean
}) {
  const panel = useFilePanel()
  const inRouter = useInRouterContext()
  const [preferredWidth, setPreferredWidth] = useState<number>(() => filePanelWidth.read())
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const pushedPhoneHistoryRef = useRef(false)

  const open = (panel?.tabs.length ?? 0) > 0
  const activeTab = panel?.activeTab ?? null
  const activeFile = activeTab?.file ?? null
  const watch = useFileWatch(activeFile, open)

  // On a phone, push a history entry when opening so the system Back button closes the panel instead of leaving the page.
  useEffect(() => {
    if (!phone || !open || !panel) return
    if (!pushedPhoneHistoryRef.current) {
      try {
        const nextState = { ...(typeof window.history.state === 'object' && window.history.state !== null ? window.history.state : {}), [PHONE_HISTORY_FLAG]: true }
        window.history.pushState(nextState, '')
        pushedPhoneHistoryRef.current = true
      } catch {
        // Ignore restricted history environments.
      }
    }
    const onPopState = () => {
      pushedPhoneHistoryRef.current = false
      panel.closePanel()
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  }, [phone, open, panel])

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
    if (phone && pushedPhoneHistoryRef.current) {
      pushedPhoneHistoryRef.current = false
      try {
        window.history.back()
      } catch {
        // Fallback below closes directly.
      }
    }
    panel.closePanel()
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

  const iconBtnClass =
    'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus'

  const renderFolderAction = () => {
    if (!activeFile.folderLink) return null
    if (inRouter) {
      return (
        <RouterLink
          to={activeFile.folderLink}
          aria-label={copy.showInFolder}
          title={copy.showInFolder}
          className={iconBtnClass}
        >
          <Folder className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
        </RouterLink>
      )
    }
    return (
      <a
        href={activeFile.folderLink}
        aria-label={copy.showInFolder}
        title={copy.showInFolder}
        className={iconBtnClass}
      >
        <Folder className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
      </a>
    )
  }

  return (
    <aside
      role="region"
      aria-label={copy.label}
      data-file-panel=""
      data-layout={layout}
      onKeyDown={onPanelKeyDown}
      style={layout === 'docked' ? { width: currentWidth } : undefined}
      className={cn(
        'file-panel-surface flex min-w-0 flex-col text-ink',
        layout === 'docked' && 'relative h-full shrink-0 border-l border-[var(--file-panel-seam)]',
        layout === 'overlay' && 'absolute inset-0 z-20',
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
            <button
              type="button"
              onClick={watch.reload}
              aria-label={copy.reload}
              title={copy.reload}
              className={iconBtnClass}
            >
              <RotateCw className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <a
              href={rawHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={copy.openInBrowser}
              title={copy.openInBrowser}
              className={iconBtnClass}
            >
              <ExternalLink className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
            </a>
          </div>

          {(canToggleSource || multi) && (
            <div className="file-panel-chrome flex items-center justify-between gap-2 border-t border-[var(--file-panel-hairline)] px-3 py-2">
              {canToggleSource ? (
                <ModeToggle mode={effectiveMode} onChange={(next) => panel.setMode(activeFile.rawURL, next)} />
              ) : (
                <span />
              )}
              {multi && (
                <div
                  role="tablist"
                  aria-label={copy.tabsLabel}
                  className="file-panel-tablist flex min-w-0 items-center gap-1 overflow-x-auto py-0.5"
                >
                  {panel.tabs.map((tab, idx) => {
                    const selected = tab.file.rawURL === activeFile.rawURL
                    return (
                      <button
                        key={tab.file.rawURL}
                        ref={(el) => {
                          tabRefs.current[idx] = el
                        }}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => panel.selectTab(tab.file.rawURL)}
                        onKeyDown={(e) => onTabKeyDown(e, idx)}
                        className={cn(
                          'max-w-[140px] shrink-0 truncate rounded-full px-2.5 py-1 text-[12px] font-medium outline-none focus-visible:shadow-focus',
                          selected ? 'file-panel-seg-active font-semibold text-ink' : 'text-ink-500',
                        )}
                      >
                        {tab.file.name}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </header>
      ) : (
        <header className="shrink-0 border-b border-[var(--file-panel-hairline)]">
          {multi && (
            <div className="file-panel-chrome flex h-10 items-center gap-1.5 border-b border-[var(--file-panel-hairline)] pr-2.5 pl-3">
              <div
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
                        onClick={() => panel.closeTab(tab.file.rawURL)}
                        className="ml-0.5 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-ink-500 opacity-65 hover:bg-surface-hover hover:text-ink hover:opacity-100 focus-visible:opacity-100 focus-visible:shadow-focus"
                      >
                        <X className="size-3" strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {canDock && (
                  <button
                    type="button"
                    onClick={panel.toggleExpanded}
                    aria-label={panel.expanded ? copy.restore : copy.expand}
                    title={panel.expanded ? copy.restore : copy.expand}
                    className={iconBtnClass}
                  >
                    {panel.expanded ? (
                      <Minimize2 className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Maximize2 className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleClosePanel}
                  aria-label={copy.close}
                  title={copy.close}
                  className={iconBtnClass}
                >
                  <X className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className={cn('flex items-center gap-2.5 pr-3 pl-4', multi ? 'h-10' : 'h-[46px]')}>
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
              <button
                type="button"
                onClick={watch.reload}
                aria-label={copy.reload}
                title={copy.reload}
                className={iconBtnClass}
              >
                <RotateCw className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
              </button>
              {renderFolderAction()}
              <a
                href={rawHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={copy.openInBrowser}
                title={copy.openInBrowser}
                className={iconBtnClass}
              >
                <ExternalLink className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
              </a>
              {!multi && (
                <>
                  <span className="mx-1 h-3.5 w-px bg-[var(--file-panel-seam)]" aria-hidden="true" />
                  {canDock && (
                    <button
                      type="button"
                      onClick={panel.toggleExpanded}
                      aria-label={panel.expanded ? copy.restore : copy.expand}
                      title={panel.expanded ? copy.restore : copy.expand}
                      className={iconBtnClass}
                    >
                      {panel.expanded ? (
                        <Minimize2 className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Maximize2 className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClosePanel}
                    aria-label={copy.close}
                    title={copy.close}
                    className={iconBtnClass}
                  >
                    <X className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
                  </button>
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

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-active-tab-index={activeIndex}
      >
        {watch.status !== 'too-large' && (
          <FileBody key={activeFile.rawURL} file={activeFile} revision={watch.revision} mode={effectiveMode} />
        )}
      </div>
    </aside>
  )
}
