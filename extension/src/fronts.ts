// What the person sees: the tab in front of each window and the window with the focus, now and just before (from
// Chrome's events, and from a fresh look before each Agent action). A click or key in an Agent tab can make its page open
// a new tab (a link to a new tab, window.open), which Chrome puts in front of its window, or a popup window, which takes
// the focus; the extension puts back what was in front just before (background.ts).

export const NO_WINDOW = -1

interface Shown {
  now: number
  before?: number
}

export class Fronts {
  private tabs = new Map<number, Shown>()
  private focus: Shown | undefined

  // seen is a fresh look at the tab in front of a window.
  seen(windowId: number, tabId: number): void {
    const f = this.tabs.get(windowId)
    if (f?.now === tabId) return
    this.tabs.set(windowId, { now: tabId, before: f?.now })
  }

  // activated: Chrome says a tab came to the front of its window.
  activated(windowId: number, tabId: number): void {
    this.seen(windowId, tabId)
  }

  // shownBefore is the tab a window showed just before tabId came to the front (whether or not Chrome has said so yet).
  shownBefore(windowId: number, tabId: number): number | undefined {
    const f = this.tabs.get(windowId)
    if (!f) return undefined
    return f.now === tabId ? f.before : f.now
  }

  // windowClosed forgets a window.
  windowClosed(windowId: number): void {
    this.tabs.delete(windowId)
  }

  // focused: a window got the focus (NO_WINDOW: Chrome is not the front app).
  focused(windowId: number): void {
    if (this.focus?.now === windowId) return
    this.focus = { now: windowId, before: this.focus?.now }
  }

  // focusedBefore is the window that had the focus just before windowId took it (NO_WINDOW: Chrome was not the front app).
  focusedBefore(windowId: number): number | undefined {
    if (!this.focus) return undefined
    return this.focus.now === windowId ? this.focus.before : this.focus.now
  }
}

// Openings are the Agent tabs whose page just said it opens a new tab or window (the debugger's Page.windowOpen, which
// comes before Chrome creates it): the next tab created is that Agent's, whatever Chrome names as its opener.
export class Openings {
  private list: { from: number; at: number }[] = []
  private readonly withinMs: number

  constructor(withinMs: number) {
    this.withinMs = withinMs
  }

  opening(from: number, now: number): void {
    this.list.push({ from, at: now })
  }

  // take is the Agent tab of the oldest opening said within withinMs before now, once.
  take(now: number): number | undefined {
    this.list = this.list.filter((o) => now - o.at <= this.withinMs)
    return this.list.shift()?.from
  }
}
