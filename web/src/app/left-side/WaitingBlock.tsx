import { useId, useState } from 'react'
import { ChevronDownIcon, ChevronUpIcon, CircleQuestionMarkIcon, HandIcon } from 'lucide-react'
import { mac } from '@/features/chat/composer-style'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { RowEnd, RowText } from './SideRow'
import { sideRowClass } from './side-row'
import type { WaitingThing } from './waiting'

const text = t.leftSide
const SHOWN = 4

// What kind of thing waits: a hand for an approval, a question mark for a question.
export function KindTile({ approval }: { approval: boolean }) {
  const Icon = approval ? HandIcon : CircleQuestionMarkIcon
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-attention text-attention-fg">
      <Icon className="size-4" strokeWidth={2} />
    </span>
  )
}

// What waits for the person, on top of the tree: a click opens its card beside the left side. Not there while nothing waits.
export function WaitingBlock({ things, now, openId, onOpen }: { things: WaitingThing[]; now: number; openId: string | null; onOpen: (id: string) => void }) {
  const headingId = useId()
  const [all, setAll] = useState(false)
  if (things.length === 0) return null
  const shown = all ? things : things.slice(0, SHOWN)
  const Chevron = all ? ChevronUpIcon : ChevronDownIcon
  return (
    <section aria-labelledby={headingId} data-waiting className="mb-4 rounded-[12px] bg-sidebar-wait p-1 [box-shadow:inset_0_0_0_1px_var(--sheet-edge)]">
      <div className="flex h-8 items-center gap-2 px-1 text-[13px] text-attention-text">
        <h2 id={headingId} className="font-semibold">
          <span aria-hidden="true">
            {text.waiting.title} <span className="ml-1 tabular-nums">{things.length}</span>
          </span>
          <span className="sr-only">{text.waiting.count(things.length)}</span>
        </h2>
        <kbd className="ml-auto font-sans text-[12px] leading-4 text-sidebar-group">{text.waiting.shortcut(mac)}</kbd>
      </div>
      <ul aria-labelledby={headingId}>
        {shown.map((thing) => {
          const time = text.since(Math.max(0, now - Date.parse(thing.at)))
          const open = thing.id === openId
          return (
            <li key={thing.id}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-label={[thing.title, thing.sub, time].join(' · ')}
                data-waiting-row={thing.id}
                onClick={() => onOpen(thing.id)}
                className={cn(sideRowClass(false, 'px-1'), 'hover:bg-sidebar-wait-hover', open && 'bg-sidebar-wait-hover [box-shadow:inset_0_0_0_1px_var(--sheet-edge)]')}
              >
                <KindTile approval={thing.approval} />
                <RowText title={<span className="min-w-0 truncate">{thing.title}</span>} line={thing.sub} tone="wait" current={false} />
                <RowEnd>
                  <span className="text-[12px] leading-4 whitespace-nowrap tabular-nums">{time}</span>
                </RowEnd>
              </button>
            </li>
          )
        })}
      </ul>
      {things.length > SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((value) => !value)}
          className="flex h-8 w-full cursor-pointer items-center gap-3 rounded-[8px] px-1 text-[12px] text-sidebar-muted outline-none hover:bg-sidebar-wait-hover hover:text-sidebar-fg focus-visible:shadow-focus"
        >
          <span aria-hidden="true" className="grid w-8 shrink-0 place-items-center">
            <Chevron className="size-4" strokeWidth={1.75} />
          </span>
          {all ? text.waiting.less : text.waiting.more(things.length - SHOWN)}
        </button>
      )}
    </section>
  )
}
