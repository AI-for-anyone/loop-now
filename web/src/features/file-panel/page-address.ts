import { createContext, useContext, useEffect, useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { PanelPageAddress } from './panel-context'

export interface PanelPage {
  address: PanelPageAddress
  visit: number
  setAddress: (address: PanelPageAddress) => void
  // Whether the page holds changes that are not saved: closing its tab asks first.
  setDirty: (dirty: boolean) => void
}

// Set for a page that is shown in the panel; null for one that has the window's address.
export const PanelPageContext = createContext<PanelPage | null>(null)
export const usePanelPage = (): PanelPage | null => useContext(PanelPageContext)

// Tells the panel, when the page is in it, whether the page holds changes that are not saved.
export function useUnsavedInPanel(dirty: boolean) {
  const setDirty = usePanelPage()?.setDirty
  useEffect(() => {
    if (!setDirty) return
    setDirty(dirty)
    return () => setDirty(false)
  }, [setDirty, dirty])
}

// Where an Agent's page is: from the window's address when it is the page there, from its tab when it is in the panel.
export function usePageAddress() {
  const page = usePanelPage()
  const location = useLocation()
  const navigate = useNavigate()
  const { search, hash } = page ? page.address : location
  return {
    search: useMemo(() => new URLSearchParams(search), [search]),
    hash,
    // Another one for each link that opened the page, also the same link again. In the panel the page stays open, so this is what tells
    // it that it was asked to go somewhere.
    visit: page ? String(page.visit) : location.key,
    // Replaces ?search; the #section goes.
    replaceSearch: (next: URLSearchParams) => {
      const text = `?${next.toString()}`
      if (page) page.setAddress({ search: text, hash: '' })
      else void navigate({ search: text, hash: '' }, { replace: true })
    },
  }
}
