import { t } from '@/i18n'
import { cn } from '@/lib/utils'

// Running task count next to Tasks in the sidebar: number of tasks whose status is running across all projects; hidden when 0 or
// unread. Renders a compact blue spinner and tabular count; screen readers and tooltips read the full sentence.
export function RunningTaskBadge({ count, className }: { count: number | undefined; className?: string }) {
  if (!count) return null
  const label = t.shell.runningTasks(count)
  return (
    <span
      title={label}
      className={cn('inline-flex shrink-0 items-center gap-1 text-[12px] leading-none font-semibold text-riso-blue tabular-nums', className)}
    >
      <span className="sr-only">{label}</span>
      <span
        aria-hidden="true"
        className="size-3 shrink-0 rounded-full border-2 border-riso-blue/25 border-t-riso-blue motion-safe:animate-spin"
      />
      <span aria-hidden="true">{count}</span>
    </span>
  )
}
