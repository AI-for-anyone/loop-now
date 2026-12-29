import type { ReactNode } from 'react'
import { FilePanelContext, type FilePanelContextValue } from '@/features/file-panel/panel-context'

// The panel beside a page as far as a message box asks about it: the drawing it shows, or hides.
export const WithDrawing = ({ drawingId, open = true, children }: { drawingId: string; open?: boolean; children: ReactNode }) => (
  <FilePanelContext value={{ open, activeTab: { id: `drawing:${drawingId}`, kind: 'drawing', drawingId, name: 'Flow' } } as FilePanelContextValue}>{children}</FilePanelContext>
)
