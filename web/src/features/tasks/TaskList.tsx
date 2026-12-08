import { useEffect, useEffectEvent, useId, useState, type ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { Link } from 'react-router'
import type { Schemas } from '@/api/client'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ErrorAlert } from '@/components/ErrorAlert'
import { SelectChevron } from '@/components/SelectChevron'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { segmentedClass } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { pageWindow, PHONE_TASK_TABS, TASK_SORTS, TASK_TABS, tabCount, type TaskSortOption } from './task-list-params'
import type { TaskListView } from './useTaskListView'

// An Agent the responsible-Agent menu offers; hint tells same-named Agents of different projects apart.
export interface AgentOption {
  id: string
  name: string
  hint?: string
}

const chipClass =
  'relative inline-flex h-8 max-w-full min-w-0 items-center gap-2 rounded-ticket border border-hairline-strong bg-surface-control pr-1.5 pl-2.5 text-[12.5px] font-medium text-ink focus-within:shadow-focus'

// The bar above the task list: status tabs with exact counts, then the project menu (all-projects page only), the
// responsible-Agent menu, the search box and the order. On a phone the tabs scroll sideways and the rest wraps below.
// In the phone shell the tabs are a row of thumb-sized chips, and the other filters show only when opened from the top bar.
export function TaskListToolbar({
  view,
  projects,
  agents,
  phone = false,
  filtersOpen = true,
  needsYou,
}: {
  view: TaskListView
  projects?: Schemas['Project'][]
  agents: AgentOption[]
  phone?: boolean
  filtersOpen?: boolean
  // How many tasks wait for the person (the Needs you chip); undefined while it is being worked out.
  needsYou?: number
}) {
  const { state, update, query } = view
  const counts = query.data?.counts
  const projectSelectId = useId()
  const sortSelectId = useId()
  const sort = `${state.sort}-${state.order}` as TaskSortOption
  return (
    <div
      data-task-toolbar
      className={cn(
        'flex shrink-0 border-b border-hairline bg-surface-canvas',
        phone ? 'flex-col' : 'flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-1.5 sm:px-6',
      )}
    >
      <div
        role="group"
        aria-label={t.tasks.filters.label}
        className={cn(
          phone
            ? 'flex gap-2 overflow-x-auto px-3 py-2.5 no-scrollbar'
            : cn(segmentedClass, 'inline-flex h-8 max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-input border-hairline bg-surface-subtle p-0.5 no-scrollbar'),
        )}
      >
        {(phone ? PHONE_TASK_TABS : TASK_TABS).map((item) => {
          const active = item === state.status
          return (
            <button
              key={item}
              type="button"
              aria-pressed={active}
              onClick={() => update({ status: item })}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap transition-colors outline-none focus-visible:shadow-focus',
                phone
                  ? cn(
                      'h-9 rounded-full px-3.5 text-[14px] font-semibold',
                      active ? 'bg-ink text-surface-canvas' : 'border border-hairline-strong bg-surface-control text-ink-700',
                    )
                  : cn(
                      'h-7 rounded-[calc(var(--skin-radius-input)-2px)] px-2.5 text-[12.5px]',
                      active ? 'bg-surface-control font-semibold text-ink shadow-surface' : 'font-medium text-ink-500 hover:text-ink',
                    ),
              )}
            >
              {t.tasks.filters[item]}
              <span className={cn('font-mono text-[11px] tabular-nums', phone ? (active ? 'opacity-75' : 'text-ink-500') : active ? 'text-ink-700' : 'text-ink-500')}>
                {item === 'waiting' ? (needsYou ?? '') : counts ? tabCount(item, counts) : ''}
              </span>
            </button>
          )
        })}
      </div>

      <div
        data-task-filters
        className={cn('flex min-w-0 flex-1 flex-wrap items-center gap-2', phone ? 'px-3 pb-2.5' : 'sm:justify-end', phone && !filtersOpen && 'hidden')}
      >
        {projects && (
          <span className={chipClass}>
            <label htmlFor={projectSelectId} className="shrink-0 text-ink-500">
              {t.tasks.projectFilter}
            </label>
            <select
              id={projectSelectId}
              value={view.selectedProject ? view.selectedProject.name : ''}
              onChange={(event) => update({ project: event.target.value })}
              className="max-w-[110px] min-w-0 cursor-pointer appearance-none truncate bg-transparent pr-[18px] font-medium text-ink outline-none sm:max-w-[140px]"
            >
              <option value="">{t.tasks.allProjects}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.name}>
                  {project.name}
                </option>
              ))}
            </select>
            <SelectChevron />
          </span>
        )}
        <AgentMenu value={state.agent} agents={agents} onChange={(agent) => update({ agent })} />
        <TaskSearch value={state.q} onChange={(q, replace) => update({ q }, { replace })} />
        <span className={chipClass}>
          <label htmlFor={sortSelectId} className="sr-only">
            {t.tasks.list.sort}
          </label>
          <select
            id={sortSelectId}
            value={sort}
            onChange={(event) => {
              const [key, order] = event.target.value.split('-') as [typeof state.sort, typeof state.order]
              update({ sort: key, order })
            }}
            className="max-w-[150px] min-w-0 cursor-pointer appearance-none truncate bg-transparent pr-[18px] font-medium text-ink outline-none"
          >
            {TASK_SORTS.map((option) => (
              <option key={option} value={option}>
                {t.tasks.list.sorts[option]}
              </option>
            ))}
          </select>
          <SelectChevron />
        </span>
      </div>
    </div>
  )
}

// The responsible-Agent menu: every Agent that can own a step, each with its avatar mark; an Agent named in the URL but
// not offered (deleted, or of another project) still shows as chosen. Without a choice the button says only what it
// filters by.
function AgentMenu({ value, agents, onChange }: { value: string; agents: AgentOption[]; onChange: (agent: string) => void }) {
  const chosen = agents.find((agent) => agent.id === value)
  const itemClass =
    'flex min-h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-ticket px-2.5 py-1 text-[13.5px] outline-none select-none data-[highlighted]:bg-surface-hover data-[state=checked]:bg-surface-active data-[state=checked]:font-semibold'
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={t.common.labelledValue(t.tasks.list.agentFilter, chosen?.name ?? (value || t.tasks.list.allAgents))} className={cn(chipClass, 'cursor-pointer outline-none focus-visible:shadow-focus')}>
          <span aria-hidden="true" className={cn('shrink-0', value ? 'text-ink-500' : 'pr-[18px]')}>
            {t.tasks.list.agentFilter}
          </span>
          {value && (
            <>
              <AgentAvatar size="sm" id={value} />
              <span aria-hidden="true" className="max-w-[120px] min-w-0 truncate pr-[18px]">
                {chosen?.name ?? value}
              </span>
            </>
          )}
          <SelectChevron />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] w-[min(280px,calc(100vw-24px))] overflow-y-auto rounded-panel border border-hairline-strong bg-surface-elevated p-1.5 text-ink shadow-floating outline-none"
        >
          <DropdownMenu.RadioGroup value={value} onValueChange={onChange} aria-label={t.tasks.list.agentFilter}>
            <DropdownMenu.RadioItem value="" className={itemClass}>
              <span className="min-w-0 flex-1 truncate">{t.tasks.list.allAgents}</span>
              <DropdownMenu.ItemIndicator>
                <CheckIcon aria-hidden="true" className="size-3.5" />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>
            {agents.map((agent) => (
              <DropdownMenu.RadioItem key={agent.id} value={agent.id} className={itemClass}>
                <AgentAvatar size="sm" id={agent.id} />
                <span className="min-w-0 flex-1 truncate" title={agent.name}>
                  {agent.name}
                  {agent.hint && <span className="ml-1.5 text-[12px] font-normal text-ink-500">{agent.hint}</span>}
                </span>
                <DropdownMenu.ItemIndicator>
                  <CheckIcon aria-hidden="true" className="size-3.5" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// The search box: filters as you type (after a short pause), Esc clears it; it follows the URL when that changes from
// outside (back/forward, Clear filters), but not when the URL only catches up with what it sent, so letters typed
// meanwhile stay.
function TaskSearch({ value, onChange }: { value: string; onChange: (q: string, replace: boolean) => void }) {
  const [text, setText] = useState(value)
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    setText(value)
  }
  const send = useEffectEvent((q: string) => {
    if (q === value) return
    setSeen(q)
    onChange(q, true)
  })
  useEffect(() => {
    const timer = setTimeout(() => send(text), 250)
    return () => clearTimeout(timer)
  }, [text])
  const clear = () => {
    setText('')
    setSeen('')
    if (value !== '') onChange('', false)
  }
  return (
    <span className={cn(chipClass, 'min-w-[150px] flex-1 gap-1.5 pr-1 sm:w-44 sm:flex-none')}>
      <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" strokeWidth={2.2} />
      <input
        type="search"
        aria-label={t.tasks.list.search}
        placeholder={t.tasks.list.searchPlaceholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            clear()
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] font-medium text-ink outline-none placeholder:font-normal placeholder:text-ink-500 [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button type="button" aria-label={t.tasks.list.clearSearch} onClick={clear} className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-500 outline-none hover:text-ink focus-visible:shadow-focus">
          <XIcon aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </span>
  )
}

// The list itself: loading, the error, the empty states (no task at all, or none that matches), the table and the pages.
// header and rows draw the table (inside a box with className); empty is what a list without any task says.
export function TaskListBody({
  view,
  header,
  rows,
  empty,
  className,
  needsYou,
}: {
  view: TaskListView
  header: ReactNode
  rows: (tasks: Schemas['TaskSummary'][]) => ReactNode
  empty: ReactNode
  className?: string
  // The tasks waiting for the person, shown instead of the page when the Needs you chip is chosen (the phone list).
  needsYou?: { tasks: Schemas['TaskSummary'][]; loading: boolean; error: unknown }
}) {
  const { query, filtered, clear } = view
  if (needsYou && view.state.status === 'waiting') return <NeedsYouList view={view} needsYou={needsYou} rows={rows} />
  const data = query.data
  return (
    <>
      <ErrorAlert error={query.error} />
      {query.isPending && <p className="text-[13.5px] text-ink-500">{t.tasks.loading}</p>}
      {data && data.total === 0 && !filtered && empty}
      {data && data.total === 0 && filtered && (
        <section role="status" className="flex flex-wrap items-center gap-3 rounded-card border border-hairline bg-surface-subtle/50 px-5 py-4">
          <p className="text-[13.5px] text-ink-700">{t.tasks.list.noMatch}</p>
          <Button type="button" variant="secondary" size="xs" onClick={clear}>
            {t.tasks.list.clearFilters}
          </Button>
        </section>
      )}
      {data && data.tasks.length > 0 && (
        <div aria-busy={query.isPlaceholderData || undefined} className={cn('transition-opacity', query.isPlaceholderData && 'opacity-60', className)}>
          {header}
          {rows(data.tasks)}
          <TaskListPager view={view} total={data.total} />
        </div>
      )}
    </>
  )
}

// The Needs you list: every task waiting for the person (there are few, so no pages), narrowed by the search and the Agent filter.
function NeedsYouList({
  view,
  needsYou,
  rows,
}: {
  view: TaskListView
  needsYou: { tasks: Schemas['TaskSummary'][]; loading: boolean; error: unknown }
  rows: (tasks: Schemas['TaskSummary'][]) => ReactNode
}) {
  const q = view.state.q.trim().toLowerCase()
  const number = /^#?(\d+)$/.exec(q)?.[1]
  const agent = view.state.agent
  const tasks = needsYou.tasks.filter(
    (task) =>
      (!q || task.title.toLowerCase().includes(q) || (task.branch ?? '').toLowerCase().includes(q) || (number !== undefined && task.number === Number(number))) &&
      (!agent || task.currentAgentId === agent || task.currentNodes.some((node) => node.agentId === agent)),
  )
  return (
    <>
      <ErrorAlert error={needsYou.error} />
      {needsYou.loading && tasks.length === 0 && <p className="text-[13.5px] text-ink-500">{t.tasks.loading}</p>}
      {!needsYou.loading && tasks.length === 0 && (
        <p role="status" className="py-8 text-center text-[14.5px] text-ink-500">
          {t.tasks.list.nothingNeedsYou}
        </p>
      )}
      {tasks.length > 0 && rows(tasks)}
    </>
  )
}

// Page numbers with previous/next under the list, and where the list is; a phone shows ‹ 3 / 4 › instead of numbers.
function TaskListPager({ view, total }: { view: TaskListView; total: number }) {
  const { state, pages, pageHref } = view
  const page = Math.min(state.page, pages)
  const step = (to: number, label: string, icon: ReactNode, iconFirst: boolean) => {
    const content = (
      <>
        {iconFirst && icon}
        <span className="sr-only sm:not-sr-only">{label}</span>
        {!iconFirst && icon}
      </>
    )
    const cls = 'inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-ticket px-2 text-[12.5px] font-medium'
    return to < 1 || to > pages ? (
      <span aria-disabled="true" className={cn(cls, 'text-ink-500/50')}>
        {content}
      </span>
    ) : (
      <Link to={pageHref(to)} aria-label={label} className={cn(cls, 'text-ink-700 no-underline outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus')}>
        {content}
      </Link>
    )
  }
  return (
    <nav aria-label={t.tasks.list.pages} className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {pages > 1 ? (
        <div className="flex items-center gap-0.5">
          {step(page - 1, t.tasks.list.previous, <ChevronLeftIcon aria-hidden="true" className="size-3.5" />, true)}
          <span className="hidden items-center gap-0.5 sm:flex">
            {pageWindow(page, pages).map((item, index) =>
              item === 'gap' ? (
                <span key={`gap-${index}`} aria-hidden="true" className="px-1 font-mono text-[12px] text-ink-500">
                  …
                </span>
              ) : (
                <Link
                  key={item}
                  to={pageHref(item)}
                  aria-label={t.tasks.list.page(item)}
                  aria-current={item === page ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-8 min-w-8 items-center justify-center rounded-ticket px-2 font-mono text-[12.5px] tabular-nums no-underline outline-none focus-visible:shadow-focus',
                    item === page ? 'border border-hairline-strong bg-surface-control font-semibold text-ink shadow-surface' : 'text-ink-700 hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  {item}
                </Link>
              ),
            )}
          </span>
          <span aria-hidden="true" className="px-1.5 font-mono text-[12.5px] text-ink-700 tabular-nums sm:hidden">
            {page} / {pages}
          </span>
          {step(page + 1, t.tasks.list.next, <ChevronRightIcon aria-hidden="true" className="size-3.5" />, false)}
        </div>
      ) : (
        <span />
      )}
      <p className="text-[12px] text-ink-500 tabular-nums">
        {pages > 1 && <span className="hidden sm:inline">{t.tasks.list.pageOf(page, pages)} · </span>}
        {t.tasks.list.total(total)}
      </p>
    </nav>
  )
}

// The progress in the page header: in progress, blocked (red when any) and completed, for the list's project, Agent and
// search.
export function TaskProgress({ counts }: { counts: Schemas['TaskStatusCounts'] }) {
  const active = tabCount('active', counts)
  return (
    <div data-tasks-summary aria-label={t.tasks.progress.title} className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-500">
      <span className="inline-flex items-baseline gap-1">
        <span className="font-mono font-semibold text-ink tabular-nums">{active}</span>
        <span>{t.tasks.progress.active}</span>
      </span>
      <span aria-hidden="true" className="text-ink-500/50">·</span>
      <span className="inline-flex items-baseline gap-1">
        <span className={cn('font-mono font-semibold tabular-nums', counts.blocked > 0 ? 'text-red-text' : 'text-ink-700')}>{counts.blocked}</span>
        <span>{t.tasks.progress.blocked}</span>
      </span>
      <span aria-hidden="true" className="text-ink-500/50">·</span>
      <span className="inline-flex items-baseline gap-1">
        <span className="font-mono font-semibold text-green-text tabular-nums">{counts.completed}</span>
        <span>{t.tasks.progress.completed}</span>
      </span>
    </div>
  )
}
