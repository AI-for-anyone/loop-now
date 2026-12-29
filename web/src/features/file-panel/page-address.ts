import { createContext, useContext, useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { PanelPageAddress } from './panel-context'

export interface PanelPage {
  address: PanelPageAddress
  visit: number
  opened: number
  setAddress: (address: PanelPageAddress) => void
}

// Set for a page that is open in the panel; null for one that has the window's address.
export const PanelPageContext = createContext<PanelPage | null>(null)

// Where an Agent's page is: from the window's address when it is the page there, from its tab when it is in the panel.
export function usePageAddress() {
  const page = useContext(PanelPageContext)
  const location = useLocation()
  const navigate = useNavigate()
  const { search, hash } = page ? page.address : location
  return {
    search: useMemo(() => new URLSearchParams(search), [search]),
    hash,
    // Another one for each link that opened the page, also the same link again. In the panel the page stays open, so this is what tells
    // it that it was asked to go somewhere.
    visit: page ? String(page.visit) : location.key,
    // How often the page was opened in the panel; 0 where it has the window's address.
    opened: page?.opened ?? 0,
    // Replaces ?search; the #section goes.
    replaceSearch: (next: URLSearchParams) => {
      const text = `?${next.toString()}`
      if (page) page.setAddress({ search: text, hash: '' })
      else void navigate({ search: text, hash: '' }, { replace: true })
    },
  }
}
