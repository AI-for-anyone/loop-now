import { useFilePanel } from '@/features/file-panel/panel-context'

// The drawing the panel shows beside the page now; null when it shows something else or is away.
export function useShownDrawing(): string | null {
  const panel = useFilePanel()
  return panel?.open && panel.activeTab?.kind === 'drawing' ? panel.activeTab.drawingId : null
}
