import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useWindowButtons } from '@/features/desktop/desktop'
import { t } from '@/i18n'
import { apiUrl, defaultAgentsPath, errorBody, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, openPhoneDrawer, sidebar } from '@/test/shell'
import { SIDEBAR_COLLAPSED_KEY } from './AppLayout'
import { routes } from './routes'
import { sideButtonLeft } from './side-button'

// The button that folds the left side and opens it again: one button that stays where it is, while the page slides over the left side.
const button = () => screen.getByRole('button', { name: /^(Collapse|Expand) navigation$/ })
const leftSide = () => screen.queryByRole('navigation', { name: 'Main navigation' })
const page = () => document.querySelector<HTMLElement>('[data-desk-sheet]')!.parentElement!
const room = () => page().style.getPropertyValue('--side-room')
const start = () => page().style.getPropertyValue('--side')

async function open() {
  server.use(...baseHandlers([makeAgent({ name: 'dev-helper' })]))
  renderRoutes(routes, defaultAgentsPath)
  await within(sidebar()).findByRole('link', { name: /^dev-helper/ })
}

// A person who has not asked their computer for less motion (in tests no media query matches otherwise).
function withMotion() {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({ matches: query === '(prefers-reduced-motion: no-preference)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  onTestFinished(() => {
    window.matchMedia = original
  })
}

beforeEach(() => window.localStorage.removeItem(SIDEBAR_COLLAPSED_KEY))
afterEach(() => {
  delete window.loopNowDesktop
  window.localStorage.removeItem(SIDEBAR_COLLAPSED_KEY)
})

describe('the button of the left side', () => {
  it('is the same button in the same place whether the left side is open or folded, and keeps the focus', async () => {
    await open()
    const user = userEvent.setup()
    const before = button()
    const place = before.getAttribute('style')
    const icon = before.innerHTML
    expect(within(sidebar()).queryByRole('button', { name: 'Collapse navigation' })).toBeNull()
    await user.click(before)
    expect(leftSide()).toBeNull()
    expect(button()).toBe(before)
    expect(button()).toHaveAccessibleName('Expand navigation')
    expect(button()).toHaveFocus()
    expect(button().getAttribute('style')).toBe(place)
    expect(button().innerHTML).toBe(icon)
    await user.keyboard('{Enter}')
    expect(leftSide()).not.toBeNull()
    expect(button()).toBe(before)
    expect(button()).toHaveFocus()
    expect(button().getAttribute('style')).toBe(place)
  })

  it('the first bar of the page leaves room for it only while the left side is folded', async () => {
    await open()
    const user = userEvent.setup()
    expect(room()).toBe('0px')
    await user.click(button())
    // 10 px to the button, 28 px of button and 8 px of space, less the 8 px where the page begins.
    expect([start(), room()]).toEqual(['8px', '38px'])
    await user.click(button())
    expect(room()).toBe('0px')
  })

  // The time of a slide stands still until the test moves it on: on a slow computer it would be over between two clicks.
  function holdSlide() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    return () => act(() => vi.advanceTimersByTime(1000))
  }

  it('while the page slides over the left side, that is still there and takes no clicks; then it is gone', async () => {
    withMotion()
    await open()
    const side = sidebar()
    act(() => button().focus())
    const finish = holdSlide()
    fireEvent.click(button())
    expect(side).toBeInTheDocument()
    expect(side.closest('[inert]')).not.toBeNull()
    expect(page()).toHaveClass('nav:transition-[margin-left]')
    finish()
    expect(side).not.toBeInTheDocument()
    expect(page()).not.toHaveClass('nav:transition-[margin-left]')
    expect(button()).toHaveFocus()
  })

  it('opened again half way, the left side stays and takes clicks at once', async () => {
    withMotion()
    await open()
    const side = sidebar()
    const finish = holdSlide()
    fireEvent.click(button())
    expect(side.closest('[inert]')).not.toBeNull()
    fireEvent.click(button())
    expect(side.closest('[inert]')).toBeNull()
    expect(page()).toHaveClass('nav:transition-[margin-left]')
    finish()
    expect(page()).not.toHaveClass('nav:transition-[margin-left]')
    expect(sidebar()).toBe(side)
  })
})

describe('what has no bar of its own leaves the line beside the button free', () => {
  it('a task that is not there', async () => {
    server.use(...baseHandlers([makeAgent()]), http.get(apiUrl('/tasks/:taskId'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })))
    renderRoutes(routes, `/p/test-project/tasks/${crypto.randomUUID()}`)
    const text = await screen.findByText(t.tasks.missing)
    expect(text.previousElementSibling).toHaveAttribute('data-barless-top')
  })

  it('an Agent that is not there', async () => {
    server.use(...baseHandlers([makeAgent()]), http.get(apiUrl('/agents/:agentId'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })))
    renderRoutes(routes, `/p/test-project/agents/${crypto.randomUUID()}/chat`)
    const text = await screen.findByText(t.agents.notFound)
    expect(text.previousElementSibling).toHaveAttribute('data-barless-top')
  })
})

describe('the button in the desktop app', () => {
  let fullScreen: (on: boolean) => void
  const unsubscribe = vi.fn()
  beforeEach(() => {
    unsubscribe.mockClear()
    window.loopNowDesktop = {
      platform: 'darwin',
      notify: vi.fn(),
      setBadge: vi.fn(),
      onNavigate: () => () => {},
      onFullScreen: (listener) => {
        fullScreen = listener
        return unsubscribe
      },
    }
  })

  it("stands right of the window's own buttons; in full screen, where these are put away, it takes their place", async () => {
    await open()
    const brand = () => sidebar().firstElementChild as HTMLElement
    expect(button()).toHaveStyle({ left: '84px' })
    expect(brand()).toHaveStyle({ paddingLeft: '120px' })
    act(() => fullScreen(true))
    expect(button()).toHaveStyle({ left: '10px' })
    expect(brand()).toHaveStyle({ paddingLeft: '46px' })
    act(() => fullScreen(false))
    expect(button()).toHaveStyle({ left: '84px' })
    expect(brand()).toHaveStyle({ paddingLeft: '120px' })
  })

  it('a page that loads in full screen knows it before its first frame', async () => {
    window.loopNowDesktop!.onFullScreen = (listener) => {
      listener(true)
      return () => {}
    }
    const Place = () => <p>{sideButtonLeft(useWindowButtons())}</p>
    const host = document.createElement('div')
    // As in the browser: outside of act, which would run every effect before anyone can look.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    env.IS_REACT_ACT_ENVIRONMENT = false
    const root = createRoot(host)
    try {
      const first = new Promise<string | null>((resolve) => new MutationObserver(() => resolve(host.textContent)).observe(host, { childList: true, subtree: true }))
      root.render(<Place />)
      expect(await first).toBe('10')
    } finally {
      root.unmount()
      env.IS_REACT_ACT_ENVIRONMENT = true
    }
  })

  it('the bar beside it leaves room for both, in full screen for the button alone', async () => {
    await open()
    await userEvent.setup().click(button())
    expect(room()).toBe('112px')
    act(() => fullScreen(true))
    expect(room()).toBe('38px')
  })

  it('takes clicks instead of moving the window: its area comes after every bar that moves it', async () => {
    await open()
    const area = document.querySelector<HTMLElement>('[data-side-button-area]')!
    expect(area).toHaveClass('window-no-drag')
    expect(area.style.left).toBe(button().style.left)
    const bars = [...document.querySelectorAll('.window-drag')]
    expect(bars.length).toBeGreaterThan(1)
    for (const bar of bars) expect(bar.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('an older app that cannot tell about full screen: the place of its buttons stays free', async () => {
    delete window.loopNowDesktop!.onFullScreen
    await open()
    expect(button()).toHaveStyle({ left: '84px' })
  })

  it("in a window as narrow as a phone the bar and the drawer make room for the window's buttons too, and move the window", async () => {
    actAsPhone()
    server.use(...baseHandlers([makeAgent({ name: 'dev-helper' })]))
    renderRoutes(routes, defaultAgentsPath)
    const bar = await waitFor(() => document.querySelector<HTMLElement>('[data-phone-bar]')!)
    expect(bar).toHaveClass('window-drag', 'pl-[78px]')
    const drawer = await openPhoneDrawer(userEvent.setup())
    expect(drawer.firstElementChild).toHaveClass('window-drag', 'pt-[52px]')
    act(() => fullScreen(true))
    expect(bar).not.toHaveClass('pl-[78px]')
    expect(drawer.firstElementChild).not.toHaveClass('pt-[52px]')
  })

  it('on Windows, whose window has a title bar of its own, it stands at the left edge', async () => {
    window.loopNowDesktop = { ...window.loopNowDesktop!, platform: 'win32' }
    await open()
    expect(button()).toHaveStyle({ left: '10px' })
    expect(document.querySelector('[data-side-button-area]')).toBeNull()
  })
})
