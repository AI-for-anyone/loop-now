import { t } from '@/i18n'
import { locale } from '@/i18n/locale'

// The strip at the top of the demo console (config.demo): says that nothing here runs, and where to get the real thing (the
// website's home page in the UI's language; the demo is served by the website). One line; on a phone the sentence gives way
// first, the label and the link stay. Beside the button of the folded left side it is as high as a page's bar.
export function DemoBanner() {
  return (
    <div
      role="note"
      data-demo-banner
      className="side-room flex h-8 shrink-0 items-center gap-2.5 border-b border-hairline-strong bg-tint-yellow px-3 text-[13px] leading-none text-ink sm:px-5 nav:h-[clamp(32px,calc(var(--side-room)*2),48px)] nav:pl-[max(20px,var(--side-room))]"
    >
      <span className="shrink-0 rounded-ticket border border-ink/70 px-1.5 py-[3px] text-[11.5px] font-bold tracking-wide uppercase">{t.app.demo.label}</span>
      <span className="min-w-0 truncate text-ink-700">{t.app.demo.body}</span>
      <a href={locale === 'zh-CN' ? '/zh/' : '/'} className="ml-auto shrink-0 font-semibold text-ink underline underline-offset-2 hover:text-ink-700">
        {t.app.demo.install}
      </a>
    </div>
  )
}
