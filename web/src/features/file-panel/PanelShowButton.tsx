import { PanelRight } from 'lucide-react'
import { mac } from '@/features/chat/composer-style'
import { t } from '@/i18n'
import { useFilePanel } from './panel-context'

// Brings the panel back, from the far right of the page's bar: the same place its own button hides it from. With
// nothing open in it there is no button.
export function PanelShowButton() {
  const panel = useFilePanel()
  if (!panel || panel.open || panel.tabs.length === 0 || !panel.offersPages) return null
  return (
    <button
      type="button"
      data-panel-show=""
      aria-label={t.filePanel.show}
      title={`${t.filePanel.show} (${t.filePanel.toggleShortcut(mac)})`}
      onClick={panel.togglePanel}
      className="window-no-drag inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus nav:-mr-3.5"
    >
      <PanelRight aria-hidden="true" className="size-4" strokeWidth={1.75} />
    </button>
  )
}
