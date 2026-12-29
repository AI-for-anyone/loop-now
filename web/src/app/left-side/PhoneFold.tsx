import type { ReactNode } from 'react'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { t } from '@/i18n'
import { phoneLineClass } from './side-row'
import { AlarmDot, type Alarm } from './SideRow'

// The tasks or the drawings of a project in the phone's drawer: a line that folds them, with their number and a dot for what is folded away,
// then a row for each, one level below. The rows hang on a line of their own, which stands under the middle of the chevron, as the Agents
// hang below their project.
export function PhoneFold({
  list,
  heading,
  count,
  alarm,
  open,
  onOpenChange,
  children,
}: {
  // What the list is called for a screen reader.
  list: string
  heading: string
  count: number
  alarm?: Alarm
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-label={[list, count, alarm && t.leftSide.task.status[alarm]].filter(Boolean).join(' · ')}
        onClick={() => onOpenChange(!open)}
        className={phoneLineClass}
      >
        <span className="grid w-6 shrink-0 place-items-center">
          <Chevron aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </span>
        <span className="min-w-0 flex-1 truncate">{heading}</span>
        {alarm && <AlarmDot tone={alarm} className="-mr-2" />}
        <span aria-hidden="true" className="min-w-9 text-center tabular-nums">
          {count}
        </span>
      </button>
      {open && (
        <ul aria-label={list} className="ml-[19px] flex min-w-0 flex-col gap-0.5 border-l border-sidebar-border pl-2.5">
          {children}
        </ul>
      )}
    </>
  )
}
