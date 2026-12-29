import { useTerminalAccess } from '@/api/terminal'
import { t } from '@/i18n'
import { useFilePanel } from './panel-context'
import { panelPageIcon, panelPageName, panelPages } from './panel-pages'

// What a new tab shows: the pages that open beside this conversation. The terminal is there only when this console may use it.
export function NewTabPage() {
  const panel = useFilePanel()
  const terminal = useTerminalAccess().data?.allowed === true
  return (
    <div data-new-tab className="@container flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-[clamp(32px,16vh,160px)] pb-8">
      <div className="mx-auto w-full max-w-[440px]">
        <h2 className="text-[13px] leading-5 font-medium text-ink-500">{t.filePanel.open}</h2>
        <ul className="mt-3 grid grid-cols-1 gap-2 @[320px]:grid-cols-2">
          {panelPages.filter((page) => page !== 'terminal' || terminal).map((page) => {
            const Icon = panelPageIcon[page]
            return (
              <li key={page} className="flex">
                <button
                  type="button"
                  onClick={() => panel?.openPage(page)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-3 rounded-[12px] border border-hairline bg-surface-subtle p-4 text-left transition-colors outline-none hover:border-hairline-strong hover:bg-surface-hover focus-visible:shadow-focus"
                >
                  <Icon aria-hidden="true" className="size-[18px] shrink-0 text-ink-500" strokeWidth={1.75} />
                  <span className="min-w-0">
                    <span className="block text-[14px] leading-5 font-medium text-ink">{panelPageName(page)}</span>
                    <span className="mt-0.5 block text-[12.5px] leading-[18px] text-ink-500">{t.filePanel.pages[page]}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
