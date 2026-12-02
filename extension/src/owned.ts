// The Agent tabs this extension keeps: which running instance of an Agent opened each one (its owner), how Loop Now
// names that owner, and when it was opened. Only these tabs can be used; the person's own tabs are never touched,
// unless the person hands one over to an Agent (handed): then it is that Agent's until they take it back, and it is
// given back, never closed, when the Agent is done with it.

export interface OwnerLabel {
  agent: string
  task?: number
}

export interface OwnedTab {
  tabId: number
  owner: string
  label: OwnerLabel
  openedAt: number
  url: string
  title: string
  handed?: boolean
}

// The shape the server reads (hello and tabs messages).
export interface ServerTab {
  tabId: number
  url: string
  title: string
  owner: string
  openedAt: number
  handed?: boolean
}

export class Owned {
  private tabs = new Map<number, OwnedTab>()

  static from(list: OwnedTab[] | undefined): Owned {
    const o = new Owned()
    for (const t of list ?? []) o.tabs.set(t.tabId, t)
    return o
  }

  list(): OwnedTab[] {
    return [...this.tabs.values()].sort((a, b) => a.openedAt - b.openedAt || a.tabId - b.tabId)
  }

  get(tabId: number): OwnedTab | undefined {
    return this.tabs.get(tabId)
  }

  has(tabId: number): boolean {
    return this.tabs.has(tabId)
  }

  add(t: OwnedTab): void {
    this.tabs.set(t.tabId, t)
  }

  remove(tabId: number): boolean {
    return this.tabs.delete(tabId)
  }

  // update records a tab's address and title; false when nothing changed or the tab is not an Agent's.
  update(tabId: number, url: string | undefined, title: string | undefined): boolean {
    const t = this.tabs.get(tabId)
    if (!t) return false
    let changed = false
    if (url !== undefined && url !== t.url) {
      t.url = url
      changed = true
    }
    if (title !== undefined && title !== t.title) {
      t.title = title
      changed = true
    }
    return changed
  }

  // adopt makes a tab an Agent tab's page opened (a link to a new tab) belong to the same owner; one opened from a tab
  // the person handed over counts as handed too (the person may have opened it), so it is given back, not closed.
  adopt(tabId: number, openerTabId: number | undefined, url: string, title: string, now: number): OwnedTab | undefined {
    if (openerTabId === undefined || this.tabs.has(tabId)) return undefined
    const opener = this.tabs.get(openerTabId)
    if (!opener) return undefined
    const t: OwnedTab = { tabId, owner: opener.owner, label: opener.label, openedAt: now, url, title }
    if (opener.handed) t.handed = true
    this.tabs.set(tabId, t)
    return t
  }

  // check returns the tab an instance may use, or throws what the model is told.
  check(tabId: number, owner: string | undefined): OwnedTab {
    const t = this.tabs.get(tabId)
    if (!t || (owner !== undefined && t.owner !== owner)) {
      throw new Error(`Tab ${tabId} is not one of your tabs, so it cannot be used.`)
    }
    return t
  }

  // agents is how many Agents (by name) have tabs open.
  agents(): number {
    return new Set(this.list().map((t) => t.label.agent)).size
  }

  forServer(): ServerTab[] {
    return this.list().map((t) => {
      const s: ServerTab = { tabId: t.tabId, url: t.url, title: t.title, owner: t.owner, openedAt: t.openedAt }
      if (t.handed) s.handed = true
      return s
    })
  }

  // split divides tabs into the ones an Agent opened (to close) and the ones the person handed over (to give back).
  split(ids: number[]): { close: number[]; release: number[] } {
    const close: number[] = []
    const release: number[] = []
    for (const id of ids) {
      const t = this.tabs.get(id)
      if (t) (t.handed ? release : close).push(id)
    }
    return { close, release }
  }
}
