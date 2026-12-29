import { useId, type ReactNode } from 'react'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { ErrorAlert } from '@/components/ErrorAlert'
import { NavIcon } from '@/components/NavIcon'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { headingButtonClass } from './ProjectSection'
import { headingClass } from './side-row'
import { usePlatformFold } from './use-platform-fold'

const text = t.shell
const words = t.leftSide

// What the folded group still tells, as a folded project does: an amber dot while one of its Agents waits for the person, and how many
// there are.
export function PlatformMarks({ count, waits }: { count: number; waits: boolean }) {
  return (
    <>
      {waits && (
        <span data-platform-waits title={words.project.waits} className="inline-flex">
          <span aria-hidden="true" className="size-2 rounded-full bg-attention-dot" />
          <span className="sr-only">{words.project.waits}</span>
        </span>
      )}
      {count > 0 && (
        <span data-platform-count title={words.project.agents(count)} className="min-w-4 text-center text-[12px] leading-4 font-normal text-sidebar-group tabular-nums">
          {count}
        </span>
      )}
    </>
  )
}

// The platform's Agents on the left side of a computer. Their heading looks like a project's, but its name leads to no page, so all of it
// folds and unfolds them.
export function PlatformSection({
  headingId,
  count,
  loading,
  error,
  empty,
  waits,
  reachable,
  onCreateAgent,
  children,
}: {
  headingId: string
  count: number
  loading: boolean
  error: unknown
  empty: boolean
  waits: boolean
  reachable: boolean
  onCreateAgent: () => void
  children: ReactNode
}) {
  const { folded, toggle } = usePlatformFold()
  const panelId = useId()
  const Chevron = folded ? ChevronRightIcon : ChevronDownIcon
  return (
    <section aria-labelledby={headingId} className="mt-5">
      <div className={cn('group/platform relative hover:bg-sidebar-hover', headingClass)}>
        {/* It lies over the arrow, the name and the marks; “+” lies over it. */}
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={folded ? undefined : panelId}
          aria-label={folded ? text.tree.expandPlatform : text.tree.collapsePlatform}
          onClick={toggle}
          className="absolute inset-0 cursor-pointer rounded-[8px] outline-none focus-visible:shadow-focus"
        />
        <Chevron aria-hidden="true" className="size-3.5 place-self-center text-sidebar-group group-hover/platform:text-sidebar-fg" strokeWidth={2} />
        {/* “+” stands at the right edge, in the place of the number and the dot; on a touch screen, beside them. */}
        <h2 id={headingId} className={cn('truncate', count === 0 ? 'pr-5' : !folded && 'group-hover/platform:pr-5 pointer-coarse:pr-5')}>
          {text.groups.platformAgents}
        </h2>
        {folded && (
          <span className="flex items-center gap-2 group-hover/platform:hidden group-has-[[data-new]:focus-visible]/platform:hidden pointer-coarse:mr-6">
            <PlatformMarks count={count} waits={waits} />
          </span>
        )}
        <button
          type="button"
          data-new
          aria-label={text.tree.newPlatformAgent}
          title={text.tree.newPlatformAgent}
          disabled={!reachable}
          onClick={onCreateAgent}
          className={cn(
            headingButtonClass,
            'absolute top-1 right-1',
            count > 0 && 'opacity-0 group-hover/platform:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
          )}
        >
          <NavIcon name="plus" className="size-3.5 [stroke-width:2.2]" />
        </button>
      </div>
      {!folded && (
        <div id={panelId} className="grid min-w-0">
          {children}
          {loading && <p className="px-2 text-[12px] leading-4 text-sidebar-muted">{t.common.loading}</p>}
          {error ? <ErrorAlert error={error} className="text-[13px]" /> : null}
          {empty && <p className="py-2 pr-2 pl-7 text-[12px] leading-4 text-sidebar-muted">{t.agents.empty}</p>}
        </div>
      )}
    </section>
  )
}
