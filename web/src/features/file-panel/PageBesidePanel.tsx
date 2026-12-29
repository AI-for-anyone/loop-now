import type { ReactNode } from 'react'
import { PageCoveredContext, usePanelView } from './panel-view'

// The page at the left of the panel, on the same sheet. While the panel lies over it, nothing in it can be reached.
export function PageBesidePanel({ mainWidth, phone, children }: { mainWidth: number; phone: boolean; children: ReactNode }) {
  const { open, layout } = usePanelView(mainWidth, phone)
  const covered = open && layout !== 'docked'
  return (
    <PageCoveredContext value={covered}>
      <div data-sheet inert={covered} className="riso-grain relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface-canvas">
        {children}
      </div>
    </PageCoveredContext>
  )
}
