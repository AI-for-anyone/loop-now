import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { PanelLeft, Settings } from 'lucide-react'
import { deviceAuth } from '@/api/client'
import { drawingKeys, type Drawing } from '@/api/drawings'
import { useProjects } from '@/api/queries'
import { config } from '@/config'
import { BrandWordmark } from '@/components/BrandWordmark'
import { NavIcon } from '@/components/NavIcon'
import { Toasts } from '@/components/Toasts'
import { mac } from '@/features/chat/composer-style'
import { hasInsetTitleBar, inDesktopWindow, useDesktopNavigation, useWindowButtons } from '@/features/desktop/desktop'
import { UpdateQuestion } from '@/features/desktop/UpdateQuestion'
import { ComputerSwitcher } from '@/features/devices/ComputerSwitcher'
import { RelayHostsProvider } from '@/features/devices/RelayHostsProvider'
import { PairPage } from '@/features/devices/PairPage'
import { panelKey } from '@/features/agents/agent-pages'
import { DrawingHosts } from '@/features/drawings/lazy'
import { DrawingsProvider } from '@/features/drawings/DrawingsProvider'
import { FilePanel } from '@/features/file-panel/FilePanel'
import { FilePanelProvider } from '@/features/file-panel/FilePanelProvider'
import { useFilePanel } from '@/features/file-panel/panel-context'
import { PageBesidePanel } from '@/features/file-panel/PageBesidePanel'
import { WaitingShownContext } from '@/features/console-inbox/waiting-shown'
import { useInboxLive } from '@/features/inbox/useInboxLive'
import { postToApp } from '@/features/mobile/app-bridge'
import { inMobileApp } from '@/features/mobile/mobile-app'
import { takeLaunchTarget } from '@/features/phone/last-chat'
import { PhoneBarFrame } from '@/features/phone/PhoneBar'
import { PhoneShellContext, type PhoneShell } from '@/features/phone/phone-shell'
import { t } from '@/i18n'
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MIN,
  clampSidebarWidth,
  maxSidebarWidth,
  sidebarWidth,
} from '@/lib/sidebar-width'
import { phoneShellQuery, useMediaQuery, usePhoneShell } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useTheme } from '@/theme/store'
import { CommandPalette } from './CommandPalette'
import { ConnectionBanner } from './ConnectionBanner'
import { DemoBanner } from './DemoBanner'
import { useOpenPlatformForPage } from './left-side/use-platform-fold'
import { useWaiting } from './left-side/use-waiting'
import { WaitingCard } from './left-side/WaitingCard'
import { PhoneDrawer } from './PhoneDrawer'
import { Sidebar } from './Sidebar'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { besideSideButton, sideButtonLeft } from './side-button'

const text = t.shell

export const SIDEBAR_COLLAPSED_KEY = 'loop-now.sidebar-collapsed'

function subscribeResize(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

const getViewportWidth = () => window.innerWidth

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

function writeSidebarCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed))
  } catch {
    // When browser storage is unavailable, collapse state still works for the current session.
  }
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLElement && el.isContentEditable) return true
  return el.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]') !== null
}

// Matches the width at which the sidebar switches between the wide and narrow layouts (--breakpoint-nav in index.css).
const wide = '(min-width: 56.3125rem)'

const SHEET_MARGIN = 8

// How long the page takes to slide over the left side, or off it.
const SLIDE_MS = 200

// Whether the left side was folded or opened a moment ago: the page is sliding over it or off it, and it is still there under the page.
// For people who want no motion it comes and goes at once.
function useSlide(folded: boolean): boolean {
  const moves = useMediaQuery('(prefers-reduced-motion: no-preference)')
  const [at, setAt] = useState<boolean | 'between'>(folded)
  const next = moves ? 'between' : folded
  if (at !== folded && at !== next) setAt(next)
  useEffect(() => {
    if (at !== 'between') return
    // The first frame of the slide may come a little late.
    const timer = window.setTimeout(() => setAt(folded), SLIDE_MS + 50)
    return () => window.clearTimeout(timer)
  }, [at, folded])
  return at === 'between'
}

// The console's frame: replaces the shell with the pairing gate as soon as the remote door rejects requests as unauthenticated (401),
// unmounting live streams and polls until the device pairs again.
export function AppLayout() {
  const unauthenticated = useSyncExternalStore(deviceAuth.subscribe, deviceAuth.isUnauthenticated)
  if (unauthenticated) return <PairPage mode="gate" />
  return (
    <RelayHostsProvider>
      <AppLayoutShell />
    </RelayHostsProvider>
  )
}

// The height the phone shell gets: what the on-screen keyboard leaves visible, when the browser lays the page out behind the keyboard
// instead of making it shorter (iOS; browsers without interactive-widget=resizes-content). The page is kept at the top meanwhile, so
// the top bar stays in view. Null when nothing is hidden (the shell is 100dvh).
function subscribeVisible(onChange: () => void) {
  const viewport = window.visualViewport
  if (!viewport) return () => {}
  const handle = () => {
    if (window.innerHeight - viewport.height > 1 && (window.scrollY !== 0 || viewport.offsetTop !== 0)) window.scrollTo(0, 0)
    onChange()
  }
  viewport.addEventListener('resize', handle)
  viewport.addEventListener('scroll', handle)
  return () => {
    viewport.removeEventListener('resize', handle)
    viewport.removeEventListener('scroll', handle)
  }
}

function visibleHeight(): number | null {
  const viewport = window.visualViewport
  if (!viewport) return null
  return window.innerHeight - viewport.height > 1 ? Math.round(viewport.height) : null
}

function useVisibleHeight(enabled: boolean): number | null {
  const height = useSyncExternalStore(subscribeVisible, visibleHeight, () => null)
  return enabled ? height : null
}

// A swipe to the right opens the phone drawer (as in ChatGPT's app). It may start anywhere: phones keep the very edge for their own
// back gesture. Not over something that scrolls sideways (code, tables, chip rows) or a text field, and only a mostly level swipe.
const SWIPE = 64

function scrollsSideways(target: EventTarget | null, root: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== root; node = node.parentElement) {
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || (node instanceof HTMLElement && node.isContentEditable)) return true
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflow = window.getComputedStyle(node).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

function openSwipe(onOpen: () => void) {
  return (event: ReactTouchEvent) => {
    const touch = event.touches[0]
    const root = event.currentTarget as HTMLElement
    if (!touch || event.touches.length > 1 || scrollsSideways(event.target, root)) return
    const startX = touch.clientX
    const startY = touch.clientY
    const move = (moveEvent: TouchEvent) => {
      const point = moveEvent.touches[0]
      if (!point) return
      const dx = point.clientX - startX
      const dy = Math.abs(point.clientY - startY)
      if (dy > 24 && dy > dx) cleanup()
      else if (dx > SWIPE && dy < dx * 0.5) {
        cleanup()
        onOpen()
      }
    }
    const cleanup = () => {
      root.removeEventListener('touchmove', move)
      root.removeEventListener('touchend', cleanup)
      root.removeEventListener('touchcancel', cleanup)
    }
    root.addEventListener('touchmove', move, { passive: true })
    root.addEventListener('touchend', cleanup)
    root.addEventListener('touchcancel', cleanup)
  }
}

// A swipe to the left on the open drawer closes it.
function closeSwipe(onClose: () => void) {
  return (event: ReactTouchEvent) => {
    const touch = event.touches[0]
    if (!touch) return
    const target = event.currentTarget as HTMLElement
    const startX = touch.clientX
    const startY = touch.clientY
    const move = (moveEvent: TouchEvent) => {
      const point = moveEvent.touches[0]
      if (!point) return
      const dx = startX - point.clientX
      if (dx > SWIPE && Math.abs(point.clientY - startY) < dx * 0.6) {
        cleanup()
        onClose()
      }
    }
    const cleanup = () => {
      target.removeEventListener('touchmove', move)
      target.removeEventListener('touchend', cleanup)
    }
    target.addEventListener('touchmove', move, { passive: true })
    target.addEventListener('touchend', cleanup)
  }
}

// In the console a drawing opens in the panel beside the page.
function DrawingsInPanel({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const panel = useFilePanel()!
  const { openDrawing, dropDrawing } = panel
  const open = useCallback(
    (id: string) => openDrawing({ id, name: client.getQueryData<Drawing[]>(drawingKeys.list)?.find((drawing) => drawing.id === id)?.name ?? t.drawings.untitled }),
    [client, openDrawing],
  )
  return <DrawingsProvider onOpen={open} onRemoved={dropDrawing}>{children}</DrawingsProvider>
}

// The authenticated console frame: the draggable, collapsible unified sidebar tree plus the main area.
// At widths ≤ 900 the sidebar folds into a drawer. On a phone (narrower than 640, or turned sideways) the frame is the phone shell: one
// top bar that pages fill in, the drawer from the left, and the main area as the only thing that scrolls; it is as tall as what the
// keyboard leaves visible, so the bar and the message box both stay on screen while typing.
function AppLayoutShell() {
  const location = useLocation()
  const navigate = useNavigate()
  const projects = useProjects()
  const list = projects.data?.projects

  // The drawer stays open only at the URL where it was opened: clicking any entry changes the URL and closes it automatically.
  const [drawerAt, setDrawerAt] = useState<string | null>(null)
  const drawerOpen = drawerAt === location.key
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const desktop = hasInsetTitleBar()
  const windowButtons = useWindowButtons()
  const sliding = useSlide(sidebarCollapsed)
  const embedded = inMobileApp()
  useOpenPlatformForPage(location.pathname)
  const phone = usePhoneShell()
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null)
  const openDrawer = useCallback(() => setDrawerAt(location.key), [location.key])
  const phoneShell = useMemo<PhoneShell | null>(() => (phone ? { slot: barSlot, openDrawer } : null), [phone, barSlot, openDrawer])
  // The phone app opens the console at its root: go to the conversation the person had open last instead (once per load).
  const [launchTarget] = useState(() => takeLaunchTarget(location.pathname, location.search, location.hash))
  const { skin, resolvedTheme } = useTheme()
  const waiting = useWaiting(!phone)
  const { next: nextWaiting, close: closeWaiting } = waiting
  const [newOpen, setNewOpen] = useState(false)
  const visibleHeight = useVisibleHeight(phone)

  // Tell the phone app whether this console draws its own top bar, so the app hides its header and matches the status bar.
  useEffect(() => {
    if (!embedded) return
    const bar = phone ? document.querySelector('[data-phone-bar]') : null
    const background = bar ? window.getComputedStyle(bar).backgroundColor || null : null
    postToApp({ type: 'phone-bar', shown: phone, background })
  }, [embedded, phone, skin, resolvedTheme, barSlot])

  const setCollapsed = useCallback((nextValue: boolean | ((prev: boolean) => boolean)) => {
    setSidebarCollapsed((prev) => {
      const resolved = typeof nextValue === 'function' ? nextValue(prev) : nextValue
      writeSidebarCollapsed(resolved)
      return resolved
    })
  }, [])

  // Global keyboard shortcuts: ⌘K / Ctrl+K toggles the command palette; ⌘B / Ctrl+B toggles the desktop sidebar
  // (skipped while editing text); ⌘, / Ctrl+, opens Settings; ⌘J / Ctrl+J opens the card of what waits for the person, then the next one;
  // ⌘N opens New in the desktop app (browsers keep it for a new window).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        // While a drawing has the focus its keys are the editor's own.
        if (event.target instanceof Element && event.target.closest('[data-own-keys]')) return
        event.preventDefault()
        setDrawerAt(null)
        closeWaiting()
        setPaletteOpen((open) => !open)
      } else if (key === 'b') {
        if (isEditableElement(document.activeElement) || (event.target instanceof Element && isEditableElement(event.target))) return
        event.preventDefault()
        setCollapsed((prev) => !prev)
      } else if (key === ',') {
        event.preventDefault()
        setDrawerAt(null)
        setPaletteOpen(false)
        void navigate('/settings')
      } else if (key === 'j') {
        // Not over a dialog that is open.
        if (phone || document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return
        event.preventDefault()
        nextWaiting()
      } else if (key === 'n' && inDesktopWindow() && !phone) {
        event.preventDefault()
        if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return
        closeWaiting()
        // Below the wide layout the menu is in the drawer.
        if (window.matchMedia(wide).matches) setCollapsed(false)
        else setDrawerAt(location.key)
        setNewOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate, setCollapsed, phone, nextWaiting, closeWaiting, location.key])

  // Close the drawer when the window becomes wide enough for the permanent sidebar, so no invisible overlay is left behind. A phone
  // turned sideways can be that wide and keeps its drawer.
  useEffect(() => {
    const query = window.matchMedia(wide)
    const phoneQuery = window.matchMedia(phoneShellQuery)
    const onChange = () => {
      if (query.matches && !phoneQuery.matches) setDrawerAt(null)
    }
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  // Open one inbox event stream on entering the console; messages sent to you, the "needs you" summary and every inbox view rely on it for
  // live updates.
  useInboxLive()
  useDesktopNavigation()

  const viewportWidth = useSyncExternalStore(subscribeResize, getViewportWidth, () => 1440)
  const [preferredWidth, setPreferredWidth] = useState<number>(() => sidebarWidth.read())
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const maxWidth = maxSidebarWidth(viewportWidth)
  const currentSidebarWidth = clampSidebarWidth(dragWidth ?? preferredWidth, viewportWidth)
  const sidebarShown = !sidebarCollapsed && !phone && viewportWidth >= 901
  // From the wide layout on, the page is a sheet with a margin of 8 px on the desk.
  const framed = !phone && viewportWidth >= 901
  const mainWidth = Math.max(0, viewportWidth - (sidebarShown ? currentSidebarWidth : framed ? SHEET_MARGIN : 0) - (framed ? SHEET_MARGIN : 0))
  // Where the page's sheet begins, and the room its first bar leaves for the left side's button.
  const place = {
    '--side': `${sidebarShown ? currentSidebarWidth : SHEET_MARGIN}px`,
    '--side-room': `${sidebarCollapsed ? besideSideButton(windowButtons) - SHEET_MARGIN : 0}px`,
  } as CSSProperties
  const agentKey = panelKey(location.pathname)
  const sidebarWaiting = {
    waiting: waiting.things,
    openWaitingId: waiting.open?.id ?? null,
    onOpenWaiting: waiting.toggle,
    newOpen,
    onNewOpenChange: setNewOpen,
  }

  return (
    <PhoneShellContext.Provider value={phoneShell}>
      <FilePanelProvider pageKey={phone ? location.pathname : agentKey} agentKey={agentKey}>
      <DrawingsInPanel>
      <div
        data-phone-shell={phone ? '' : undefined}
        className={cn('flex text-ink', phone ? 'riso-paper h-dvh overflow-hidden' : 'relative min-h-screen bg-sidebar-bg max-nav:bg-surface-canvas nav:h-screen')}
        style={phone && visibleHeight !== null ? { height: visibleHeight } : undefined}
        onTouchStart={phone && !drawerOpen ? openSwipe(openDrawer) : undefined}
      >
        {!phone && (
          <button
            type="button"
            data-side-button
            aria-label={sidebarCollapsed ? text.expandNav : text.collapseNav}
            title={`${sidebarCollapsed ? text.expandNav : text.collapseNav} (${text.sidebarShortcut(mac)})`}
            onClick={() => setCollapsed((prev) => !prev)}
            style={{ left: sideButtonLeft(windowButtons) }}
            className={cn(
              'window-no-drag absolute top-[18px] z-[26] inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] outline-none focus-visible:shadow-focus max-nav:hidden',
              sidebarCollapsed ? 'text-ink-500 hover:bg-surface-hover hover:text-ink' : 'text-sidebar-group hover:bg-sidebar-hover hover:text-sidebar-fg',
              !windowButtons && 'motion-safe:transition-[left] motion-safe:duration-200',
            )}
          >
            <PanelLeft aria-hidden="true" className="size-4" strokeWidth={1.75} />
          </button>
        )}
        {(!sidebarCollapsed || sliding) && !phone && (
          // It stays where it is; the page slides over it. At rest its right edge lies over the page's, so that it can be dragged.
          <div inert={sidebarCollapsed} style={{ width: currentSidebarWidth }} className={cn('absolute inset-y-0 left-0 max-nav:hidden', !sliding && 'z-20')}>
            <Sidebar
              projects={list}
              projectsError={projects.error}
              windowButtons={windowButtons}
              {...sidebarWaiting}
              onOpenPalette={() => setPaletteOpen(true)}
            />
            <SidebarResizeHandle
              width={currentSidebarWidth}
              min={SIDEBAR_WIDTH_MIN}
              max={maxWidth}
              onPreview={setDragWidth}
              onCommit={(nextWidth) => {
                setPreferredWidth(nextWidth)
                sidebarWidth.write(nextWidth)
              }}
              onReset={() => {
                setDragWidth(null)
                setPreferredWidth(SIDEBAR_WIDTH_DEFAULT)
                sidebarWidth.clear()
              }}
            />
          </div>
        )}
        <DialogPrimitive.Root open={drawerOpen} onOpenChange={(open) => setDrawerAt(open ? location.key : null)}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className={cn('fixed inset-0 z-40 bg-black/40', !phone && 'nav:hidden')} />
            <DialogPrimitive.Content
              aria-describedby={undefined}
              data-phone-drawer={phone ? '' : undefined}
              onTouchStart={phone ? closeSwipe(() => setDrawerAt(null)) : undefined}
              className={cn('fixed inset-y-0 left-0 z-50 shadow-dialog outline-none', phone ? 'w-[min(318px,84vw)]' : 'w-[min(296px,86vw)] nav:hidden')}
            >
              <DialogPrimitive.Title className="sr-only">{text.nav}</DialogPrimitive.Title>
              {phone ? (
                <PhoneDrawer projects={list} projectsError={projects.error} windowButtons={windowButtons} onClose={() => setDrawerAt(null)} />
              ) : (
                <Sidebar
                  projects={list}
                  projectsError={projects.error}
                  windowButtons={windowButtons}
                  {...sidebarWaiting}
                  onOpenWaiting={(id) => {
                    setDrawerAt(null)
                    waiting.show(id)
                  }}
                  onClose={() => setDrawerAt(null)}
                  onOpenPalette={() => {
                    setDrawerAt(null)
                    setPaletteOpen(true)
                  }}
                />
              )}
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
        <div
          data-sidebar-collapsed={sidebarCollapsed ? 'true' : undefined}
          // Not when the window's own buttons come back from full screen: they are there at once.
          data-side-room-glides={sliding || !windowButtons ? '' : undefined}
          style={phone ? undefined : place}
          className={cn(
            'relative flex min-w-0 flex-1 flex-col nav:min-h-0',
            !phone && 'nav:ml-(--side) nav:py-2 nav:pr-2',
            sliding && 'nav:z-10 nav:bg-sidebar-bg nav:transition-[margin-left] nav:duration-200 nav:ease-[cubic-bezier(0.2,0.8,0.2,1)]',
          )}
        >
          {/* On macOS the strip above the sheets drags the window, like the one above the left side. */}
          {desktop && <span aria-hidden="true" data-sheet-strip className="window-drag absolute inset-x-0 top-0 h-2 max-nav:hidden" />}
          {phone ? (
            <PhoneBarFrame slotRef={setBarSlot} windowButtons={windowButtons} />
          ) : (
          <header
            data-mobile-header
            data-embedded={embedded ? 'true' : undefined}
            className={cn(
              'sticky top-0 z-30 flex shrink-0 items-center border-b border-sidebar-border bg-sidebar-bg text-sidebar-fg nav:hidden',
              embedded ? 'h-[42px] justify-between gap-2 px-3 pt-0.5 pb-1.5' : 'gap-2.5 px-3.5',
              !embedded && (windowButtons ? 'h-16 pl-[84px]' : 'h-12'),
              desktop && 'window-drag',
            )}
          >
            <button
              type="button"
              aria-label={text.menu}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerAt(location.key)}
              className={cn(
                'inline-flex shrink-0 items-center justify-center rounded-ticket border border-sidebar-border bg-sidebar-control-bg text-sidebar-control-fg outline-none hover:bg-sidebar-hover focus-visible:shadow-focus',
                embedded ? 'size-[34px]' : 'size-9',
              )}
            >
              <NavIcon name="menu" className="[stroke-width:2.6]" />
            </button>
            {!embedded && <BrandWordmark className="shrink-0" />}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {!embedded && <ComputerSwitcher />}
              <Link
                to="/settings"
                aria-label={text.items.settings}
                title={`${text.items.settings} (${text.settingsShortcut(mac)})`}
                className={cn(
                  'inline-flex shrink-0 items-center justify-center rounded-ticket border border-sidebar-border bg-sidebar-control-bg text-sidebar-control-fg transition-colors outline-none hover:bg-sidebar-hover focus-visible:shadow-focus',
                  embedded ? 'size-[34px]' : 'size-8',
                )}
              >
                <Settings className="size-4" strokeWidth={1.8} />
              </Link>
            </div>
          </header>
          )}
          {/* One sheet: the page, and beside it, parted by a line only, the panel. */}
          <div data-desk-sheet className={cn('relative flex min-h-0 flex-1 flex-col', !phone && 'desk-sheet bg-surface-canvas')}>
            {config.demo && <DemoBanner />}
            <ConnectionBanner />
            <div className="relative flex min-h-0 flex-1">
              <PageBesidePanel mainWidth={mainWidth} phone={phone}>
                <main className={cn('min-h-0 min-w-0 flex-1', phone && 'relative overflow-y-auto overscroll-contain')}>
                  <WaitingShownContext.Provider value={sidebarShown}>
                    {launchTarget && location.pathname === '/' ? <Navigate to={launchTarget} replace /> : <Outlet />}
                  </WaitingShownContext.Provider>
                </main>
              </PageBesidePanel>
              <FilePanel mainWidth={mainWidth} phone={phone} topBar={embedded ? 42 : windowButtons ? 64 : 48} />
            </div>
          </div>
        </div>
        {waiting.open && !phone && (
          <WaitingCard
            key={waiting.open.id}
            thing={waiting.open}
            listed={waiting.listed}
            task={waiting.taskOf(waiting.open)}
            projects={list ?? []}
            left={sidebarShown ? currentSidebarWidth : 0}
            mainWidth={mainWidth}
            draft={waiting.draft}
            onDraft={waiting.setDraft}
            reply={waiting.reply}
            onReply={waiting.setReply}
            onClose={closeWaiting}
          />
        )}
        {/* The button does not drag the window. Of areas that lie over each other the last one in the page counts, and the bars that drag it
            come after the button. */}
        {desktop && <span aria-hidden="true" data-side-button-area style={{ left: sideButtonLeft(windowButtons) }} className="window-no-drag pointer-events-none absolute top-[18px] size-7 max-nav:hidden" />}
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} projects={list} />
        <UpdateQuestion />
        <Toasts />
      </div>
      <DrawingHosts />
      </DrawingsInPanel>
      </FilePanelProvider>
    </PhoneShellContext.Provider>
  )
}
