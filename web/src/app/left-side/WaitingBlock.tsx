import { useEffect, useId, useRef, useState } from 'react'
import { mac } from '@/features/chat/composer-style'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { headingClass } from './side-row'
import type { WaitingThing } from './waiting'

const text = t.leftSide
const SHOWN = 3

// What waits for the person, on a sheet above the list, which scrolls without it: a click opens its card beside the left side. It takes
// its room all the time, so it shows few rows, and opened its rows scroll inside it. Not there while nothing waits.
export function WaitingBlock({ things, now, openId, onOpen }: { things: WaitingThing[]; now: number; openId: string | null; onOpen: (id: string) => void }) {
  const headingId = useId()
  const [all, setAll] = useState(false)
  const listRef = useRef<HTMLUListElement>(null)
  // ⌘J goes through all of them, also through those scrolled out of the sheet.
  useEffect(() => {
    if (openId) listRef.current?.querySelector('[aria-expanded="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [openId])
  if (things.length === 0) return null
  const shown = all ? things : things.slice(0, SHOWN)
  return (
    <section aria-labelledby={headingId} data-waiting className="@container overflow-hidden rounded-[10px] border border-waiting-edge bg-sidebar-raised pb-1">
      <div className={cn(headingClass, 'pr-3')}>
        <span aria-hidden="true" className="size-2 place-self-center rounded-full bg-attention-dot" />
        <h2 id={headingId} className="truncate">
          <span aria-hidden="true">
            {text.waiting.title} <span className="ml-1 font-normal text-sidebar-group tabular-nums">{things.length}</span>
          </span>
          <span className="sr-only">{text.waiting.count(things.length)}</span>
        </h2>
        <kbd className="hidden font-sans text-[12px] leading-4 font-normal text-sidebar-group @[216px]:block">{text.waiting.shortcut(mac)}</kbd>
      </div>
      {/* The padding is room for the focus ring, which would be cut off where the rows scroll. */}
      <ul ref={listRef} aria-labelledby={headingId} className="no-scrollbar -my-1 max-h-[40dvh] scroll-py-1 overflow-y-auto p-1">
        {shown.map((thing) => {
          const time = text.since(Math.max(0, now - Date.parse(thing.at)))
          const open = thing.id === openId
          const runtime = thing.kind === 'question' && thing.item.message.question?.kind === 'permission'
          const words = [thing.title, thing.sub, time]
          if (runtime) words.push(text.waiting.kinds.question)
          return (
            <li key={thing.id}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-label={words.join(' · ')}
                title={words.join('\n')}
                data-waiting-row={thing.id}
                onClick={() => onOpen(thing.id)}
                className={cn(
                  'group grid h-12 w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] content-center gap-x-3 rounded-[7px] pr-2 pl-6 text-left outline-none hover:bg-waiting-hover focus-visible:shadow-focus',
                  open && 'bg-waiting-open hover:bg-waiting-open',
                )}
              >
                <span className="truncate text-[13px] leading-5 text-sidebar-fg">
                  {runtime && <span className="mr-1.5 rounded border border-current px-1 text-[11px] font-medium text-sidebar-muted">{text.waiting.kinds.question}</span>}
                  {thing.title}
                </span>
                <span className="text-[12px] leading-5 whitespace-nowrap text-sidebar-group tabular-nums group-hover:text-sidebar-muted group-aria-expanded:text-sidebar-muted">{time}</span>
                <span className="col-span-2 flex min-w-0 text-[12px] leading-4 text-sidebar-group group-hover:text-sidebar-muted group-aria-expanded:text-sidebar-muted">
                  {thing.kind === 'message' ? (
                    <>
                      <span className="truncate">{thing.who}</span>
                      <span className="shrink-0 whitespace-pre"> {text.waiting.wroteWords}</span>
                      {thing.inTask && <span className="min-w-0 shrink-[999] truncate whitespace-pre"> · {thing.inTask}</span>}
                    </>
                  ) : (
                    <span className="truncate">{thing.sub}</span>
                  )}
                </span>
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
          className="mx-1 flex h-8 w-[calc(100%-8px)] cursor-pointer items-center rounded-[7px] pr-2 pl-6 text-[12px] text-sidebar-group outline-none hover:bg-waiting-hover hover:text-sidebar-fg focus-visible:shadow-focus"
        >
          {all ? text.waiting.less : text.waiting.more(things.length - SHOWN)}
        </button>
      )}
    </section>
  )
}
