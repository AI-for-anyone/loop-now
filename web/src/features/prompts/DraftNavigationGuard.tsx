import { useCallback, useState, type ReactNode } from 'react'
import { DirtyContext, sameRenamedProjectPage, useReportUnsaved } from './draft-navigation'
import { LeaveGuard } from './LeaveGuard'

// Knows which of the forms inside it hold changes that are not saved, and asks before they are lost: itself on a page with an address of its
// own, or the page around it (an Agent's pages, AgentPage).
export function DraftNavigationGuard({ children, projectName }: { children: ReactNode; projectName?: string }) {
  const [forms, setForms] = useState<Record<string, boolean>>({})
  const register = useCallback((id: string, dirty: boolean | null) => {
    setForms((previous) => {
      if (dirty === null) {
        if (!(id in previous)) return previous
        const next = { ...previous }
        delete next[id]
        return next
      }
      return previous[id] === dirty ? previous : { ...previous, [id]: dirty }
    })
  }, [])
  const dirty = Object.values(forms).some(Boolean)
  const askedAround = useReportUnsaved(dirty)
  return (
    <DirtyContext.Provider value={register}>
      {children}
      {!askedAround && <LeaveGuard loses={(from, to) => dirty && from.pathname !== to.pathname && !sameRenamedProjectPage(from.pathname, to.pathname, projectName)} />}
    </DirtyContext.Provider>
  )
}
