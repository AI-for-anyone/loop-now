import type { Schemas } from '@/api/client'
import { activeTaskCount } from '@/api/tasks'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

// In-progress task count next to Tasks in the sidebar: tasks preparing, running or waiting for a reply across all projects, counted
// with activeTaskCount like the project home page and the tasks pages. Blocked tasks are not in it; those pages show them apart, in
// red. Hidden when 0 or unread. Renders a compact blue spinner and tabular count; screen readers and tooltips read the full sentence,
// with how many run (preparing counts as running) and how many wait for a reply.
export function ActiveTaskBadge({ counts, className }: { counts: Schemas['TaskCounts'] | undefined; className?: string }) {
  if (!counts) return null
  const count = activeTaskCount(counts)
  if (!count) return null
  const label = t.shell.activeTasks(count, counts.preparing + counts.running, counts.waiting)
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
