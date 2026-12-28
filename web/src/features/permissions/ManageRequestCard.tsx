import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRightIcon, CheckIcon, LoaderCircleIcon, MinusIcon, ShieldCheckIcon, Trash2Icon, XIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useModels } from '@/api/queries'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { t } from '@/i18n'
import { useRuntimeLookup } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { PermissionModeIcon } from './PermissionModePicker'
import { promptDiff, type DiffLine } from './prompt-diff'
import { usePermissionAnswer } from './usePermissionAnswer'

type Request = Schemas['PermissionRequest']
type Manage = Schemas['PermissionManage']
type Change = Schemas['PermissionManageChange']
type Mode = Schemas['PermissionMode']
const copy = t.permissions.request
const m = copy.manage

export const isDelete = (manage: Manage) => manage.action === 'delete_agent' || manage.action === 'delete_project'
const makesManager = (manage: Manage) => manage.action === 'create_agent' && manage.changes.some((change) => change.field === 'manager')

// The card's heading: who wants to do what, in the person's words.
export function manageTitle(manage: Manage): string {
  const who = manage.asker.name
  const name = manage.target.name
  switch (manage.action) {
    case 'create_project':
      return m.titles.create_project(who)
    case 'create_agent':
      return makesManager(manage) ? m.titles.create_manager(who) : m.titles.create_agent(who)
    default:
      return m.titles[manage.action](who, name)
  }
}

// Who asks: a global Agent, a project's Manager, or another Agent of a project.
function askerOf(manage: Manage): string {
  const { asker } = manage
  if (!asker.projectName) return m.whoPlatform(asker.name)
  return asker.isManager ? m.whoManager(asker.name, asker.projectName) : m.whoAgent(asker.name, asker.projectName)
}

// A model written as "<provider>/<modelId>": its CLI's name and the model's name, as the composer shows them ("Claude Code · Sonnet").
function ModelValue({ value }: { value: string }) {
  const runtimes = useRuntimeLookup()
  const slash = value.indexOf('/')
  const provider = slash < 0 ? value : value.slice(0, slash)
  const modelId = slash < 0 ? '' : value.slice(slash + 1)
  const models = useModels(provider || null)
  const model = models.data?.models.find((candidate) => candidate.id === modelId)
  const cli = runtimes.forProvider(provider)?.name ?? provider
  return <>{[cli, model?.name ?? modelId].filter(Boolean).join(' · ')}</>
}

// One value of a change as the card shows it.
function Value({ change, value, manage }: { change: Change; value: string | null; manage: Manage }) {
  if (value === null) return <>{m.none}</>
  switch (change.field) {
    case 'model':
      return <ModelValue value={value} />
    case 'permissionMode':
      return <>{t.permissions.modes[value as Mode]?.name ?? value}</>
    case 'manager':
      return <>{manage.action === 'create_agent' ? m.role : value}</>
    default:
      return <>{value}</>
  }
}

type Row = { field: Change['field']; label: string; from?: ReactNode; to: ReactNode; note?: ReactNode; wide?: boolean; diff?: DiffLine[] }

// The rows of the card: each change, from → to when it changes something there was; what a create gets; what a delete removes.
function rowsOf(manage: Manage): Row[] {
  return manage.changes.map((change) => {
    const label = change.field === 'manager' && manage.action !== 'create_agent' ? m.managerField : m.fields[change.field]
    const row: Row = { field: change.field, label, to: <Value change={change} value={change.to ?? (isDelete(manage) ? change.from : null)} manage={manage} /> }
    if (change.from !== null && change.to !== null && !isDelete(manage)) row.from = <Value change={change} value={change.from} manage={manage} />
    if (change.field === 'folder' && manage.createsFolder) row.note = m.folderNew
    if (change.field === 'permissionMode' && change.to === manage.asker.permissionMode && manage.action === 'create_agent') row.note = m.modeSame(manage.asker.name)
    if (change.field === 'manager' && manage.action === 'create_agent') row.note = change.from ? m.replaces(change.from) : m.roleNote
    if (change.field === 'prompt') row.wide = true
    // A Prompt that changes: the part that differs, as lines removed and added (a long Prompt would hide where it changes).
    if (change.field === 'prompt' && change.from !== null && change.to !== null && !isDelete(manage)) row.diff = promptDiff(change.from, change.to)
    return row
  })
}

// The columns of the rows (one on a phone; two, or three from lg, when there are more), and the last row stretched over what its line
// leaves empty, so no empty cell shows.
function columns(count: number): { grid: string; last: string } {
  if (count <= 1) return { grid: '', last: '' }
  if (count === 2 || count === 4) return { grid: 'sm:grid-cols-2', last: '' }
  const sm = count % 2 === 1 ? 'sm:col-span-2' : ''
  const lg = ['lg:col-span-1', 'lg:col-span-3', 'lg:col-span-2'][count % 3]
  return { grid: 'sm:grid-cols-2 lg:grid-cols-3', last: cn(sm, sm || count % 3 !== 0 ? lg : '') }
}

function Rows({ rows }: { rows: Row[] }) {
  const short = rows.filter((row) => !row.wide)
  const wide = rows.filter((row) => row.wide)
  const layout = columns(short.length)
  return (
    <dl className={cn('grid min-w-0 gap-px overflow-hidden rounded-input border border-hairline bg-hairline text-[14px]', layout.grid)}>
      {short.map((row, index) => (
        <div key={row.field} data-field={row.field} className={cn('grid min-w-0 content-start gap-0.5 bg-surface-subtle px-3 py-2', index === short.length - 1 && layout.last)}>
          <dt className="text-[12px] font-medium text-ink-500">{row.label}</dt>
          <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            {row.from !== undefined && (
              <>
                <span className="text-ink-500 line-through decoration-red-text/60">{row.from}</span>
                <ArrowRightIcon aria-hidden="true" className="size-3.5 shrink-0 translate-y-[2px] text-ink-500" />
              </>
            )}
            <span className={cn('min-w-0 font-semibold [overflow-wrap:anywhere]', row.from !== undefined ? 'text-green-text' : 'text-ink')}>{row.to}</span>
            {row.note && <span className="text-[12px] text-ink-500">{row.note}</span>}
          </dd>
        </div>
      ))}
      {wide.map((row) => (
        <div key={row.field} data-field={row.field} className="col-span-full grid min-w-0 content-start gap-0.5 bg-surface-subtle px-3 py-2">
          <dt className="text-[12px] font-medium text-ink-500">{row.label}</dt>
          {row.diff ? (
            <dd data-diff="" className="max-h-60 min-w-0 overflow-auto py-0.5 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-700 [overflow-wrap:anywhere]">
              {row.diff.map((line, index) => {
                // Removed and added lines are <del> and <ins>, so a screen reader says which is which.
                const Line = line.kind === 'removed' ? 'del' : line.kind === 'added' ? 'ins' : 'span'
                return (
                  <Line
                    key={index}
                    data-diff-line={line.kind}
                    className={cn(
                      'block min-h-[1.6em] border-l-2 pl-2 no-underline',
                      line.kind === 'removed' ? 'border-l-diff-del-fg bg-diff-del-bg text-diff-del-fg' : line.kind === 'added' ? 'border-l-diff-add-fg bg-diff-add-bg text-diff-add-fg' : 'border-l-transparent',
                    )}
                  >
                    {line.text}
                  </Line>
                )
              })}
            </dd>
          ) : (
            <dd className="max-h-40 min-w-0 overflow-auto font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-700 [overflow-wrap:anywhere]">{row.to}</dd>
          )}
        </div>
      ))}
    </dl>
  )
}

// Exactly what the Agent asks to change, and what a delete takes with it. For the card beside the left side and the ask on the message
// box, which have no room for more than two columns.
export function ManageDetail({ manage }: { manage: Manage }) {
  return (
    <div data-manage={manage.action} className="grid min-w-0 gap-2 [&>dl]:grid-cols-1!">
      <Rows rows={rowsOf(manage)} />
      {isDelete(manage) && <p className="text-[12px] leading-4 text-red-text">{manage.action === 'delete_project' ? m.deleteProjectNote : m.deleteNote}</p>}
    </div>
  )
}

// What an answered request did, in a few words.
function doneOf(manage: Manage): string {
  return m.done[manage.action](manage.target.name)
}

// An answered manage request stays in the reply as one line: the outcome, what it did, and who answered (or why no one did).
export function ManageRecord({ request }: { request: Request }) {
  const manage = request.manage
  if (!manage) return null
  const outcome = request.state
  const via = request.answeredVia
  const who = outcome === 'approved' || outcome === 'rejected' ? (via ? m.via[outcome][via] : '') : ''
  const why = outcome === 'rejected' && request.reason ? copy.reason(request.reason) : outcome === 'cancelled' && request.reason ? (copy.cancelReasons[request.reason] ?? request.reason) : ''
  return (
    <section
      data-manage-record={request.id}
      data-state={outcome}
      className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-card border border-hairline bg-surface-control px-3.5 py-2 text-[13.5px]"
    >
      <span
        aria-hidden="true"
        className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full text-white', outcome === 'approved' ? 'bg-green' : outcome === 'rejected' ? 'bg-red' : 'bg-ink-500')}
      >
        {outcome === 'approved' ? <CheckIcon className="size-3" strokeWidth={3.2} /> : outcome === 'rejected' ? <XIcon className="size-3" strokeWidth={3.2} /> : <MinusIcon className="size-3" strokeWidth={3.2} />}
      </span>
      <span className={cn('font-semibold', outcome === 'approved' ? 'text-green-text' : outcome === 'rejected' ? 'text-red-text' : 'text-ink-700')}>
        {outcome === 'cancelled' ? m.noAnswer : copy.states[outcome]}
      </span>
      <span className="min-w-0 truncate text-ink-700">{doneOf(manage)}</span>
      {who && <span className="shrink-0 text-ink-500">· {who}</span>}
      {why && <span className="min-w-0 truncate text-ink-500">· {why}</span>}
      <time dateTime={request.answeredAt ?? request.createdAt} className="ml-auto shrink-0 text-[12.5px] text-ink-500">
        {t.chat.time(request.answeredAt ?? request.createdAt)}
      </time>
    </section>
  )
}

// An Agent asking to create, change or delete a project or an Agent: exactly what changes, row by row, who asks, and Approve / Reject (a
// delete: Delete / Reject). A typed reason rejects it and tells the Agent why. Once answered here it becomes the one line it leaves in the
// reply. The same question is in the Inbox; whichever answer comes first counts.
// layout dock: the phone shell's card docked above the message box: the rows scroll in a few lines, so the buttons stay where the
// thumb is.
export function ManageRequestCard({ request, manage, layout = 'inline' }: { request: Request; manage: Manage; layout?: 'inline' | 'dock' }) {
  const dock = layout === 'dock'
  const { sending, done, elsewhere, error, answer } = usePermissionAnswer(request)
  const [reason, setReason] = useState('')
  const [showReason, setShowReason] = useState(false)
  const reasonInput = useRef<HTMLInputElement>(null)
  const ids = { title: useId(), reason: useId() }
  const outcome = useRef<HTMLDivElement>(null)
  const settled = done !== null
  useEffect(() => {
    if (settled && document.activeElement === document.body) outcome.current?.focus()
  }, [settled])
  if (done) {
    return (
      <div ref={outcome} tabIndex={-1} role="status" className="outline-none focus-visible:shadow-focus">
        <ManageRecord request={done} />
        {elsewhere && <span className="sr-only">{copy.answeredElsewhere(copy.states[elsewhere.state])}</span>}
      </div>
    )
  }
  const del = isDelete(manage)
  const submitReason = (event: FormEvent) => {
    event.preventDefault()
    if (reason.trim()) void answer('reject', reason.trim())
  }
  return (
    <section
      aria-labelledby={ids.title}
      data-permission-request={request.id}
      data-manage={manage.action}
      data-layout={layout}
      data-state="pending"
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-card border bg-surface-elevated',
        dock ? 'shadow-dialog' : 'shadow-floating',
        del ? 'border-red-text/35' : 'border-hairline-strong',
      )}
    >
      <div
        className={cn(
          'flex items-center gap-x-2.5 gap-y-1 border-b py-2',
          dock ? 'px-3.5 tiny:hidden' : 'flex-wrap px-4',
          del ? 'border-red-text/20 bg-tint-red' : 'border-hairline bg-tint-yellow',
        )}
      >
        <span
          className={cn(
            'riso-tilt inline-flex items-center gap-1 rounded-stamp px-2 text-[12.5px] leading-[22px] font-semibold [--tilt-bg:var(--surface-elevated)] [--tilt-shadow:inset_0_0_0_1px_var(--hairline-strong)]',
            del ? 'text-red-text' : 'text-pink-text',
          )}
        >
          {del ? <Trash2Icon aria-hidden="true" className="size-3.5" strokeWidth={2.2} /> : <PermissionModeIcon mode="supervised" className="size-3.5" />}
          {copy.label}
        </span>
        <h3 id={ids.title} className={cn('min-w-0 font-semibold', dock ? 'flex-1 truncate text-[14px]' : 'text-[15px] [overflow-wrap:anywhere]')}>
          {manageTitle(manage)}
        </h3>
        {!dock && (
          <time dateTime={request.createdAt} className="ml-auto shrink-0 text-[13px] font-medium text-ink-500">
            {t.chat.time(request.createdAt)}
          </time>
        )}
      </div>
      <div className={cn('flex min-w-0 flex-col gap-2.5', dock ? 'px-3.5 pt-2.5 pb-2 short:gap-1.5 short:py-1.5' : 'px-4 pt-3 pb-3')}>
        {dock ? (
          <div data-dock-detail className="max-h-[112px] min-w-0 overflow-y-auto overscroll-contain short:max-h-[46px] tiny:hidden">
            <Rows rows={rowsOf(manage)} />
          </div>
        ) : (
          <Rows rows={rowsOf(manage)} />
        )}
        {del && <p className="text-[13px] leading-relaxed text-red-text">{manage.action === 'delete_project' ? m.deleteProjectNote : m.deleteNote}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant={del ? 'destructive' : 'default'} disabled={sending !== null} onClick={() => void answer('approve')}>
            {sending === 'approve' ? (
              <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} />
            ) : del ? (
              <Trash2Icon aria-hidden="true" strokeWidth={2.6} />
            ) : (
              <CheckIcon aria-hidden="true" strokeWidth={3} />
            )}
            {sending === 'approve' ? (del ? m.deleting : copy.approving) : del ? m.deleteApprove : copy.approve}
          </Button>
          <Button type="button" size="sm" variant={del ? 'secondary' : 'danger-outline'} disabled={sending !== null} onClick={() => void answer('reject', reason.trim() || undefined)}>
            {sending === 'reject' ? <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} /> : <XIcon aria-hidden="true" strokeWidth={3} />}
            {sending === 'reject' ? copy.rejecting : copy.reject}
          </Button>
          {!showReason && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={sending !== null}
              onClick={() => {
                setShowReason(true)
                queueMicrotask(() => reasonInput.current?.focus())
              }}
              className="text-ink-500 hover:text-ink"
            >
              {`${copy.rejectWithReason}…`}
            </Button>
          )}
          <span className="ml-auto text-[12.5px] text-ink-500">
            {m.who}
            <b className="font-semibold text-ink-700">{askerOf(manage)}</b>
          </span>
        </div>
        {showReason && (
          <form onSubmit={submitReason} className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor={ids.reason} className="sr-only">
              {copy.reasonLabel}
            </label>
            <Input
              ref={reasonInput}
              id={ids.reason}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={copy.reasonPlaceholder}
              maxLength={4000}
              disabled={sending !== null}
              className="h-8 min-w-0 flex-[1_1_240px] text-[14px]"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={sending !== null || !reason.trim()}>
              {copy.rejectWithReason}
            </Button>
          </form>
        )}
        {manage.action === 'create_agent' && !dock && (
          <p className="flex items-start gap-2 border-t border-dashed border-hairline-strong pt-2.5 text-[12.5px] leading-relaxed text-ink-500">
            <ShieldCheckIcon aria-hidden="true" className="mt-px size-4 shrink-0 text-green-text" strokeWidth={2.2} />
            {m.teach}
          </p>
        )}
        <ErrorAlert error={error} />
      </div>
    </section>
  )
}
