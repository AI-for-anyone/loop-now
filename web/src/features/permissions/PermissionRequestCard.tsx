import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { CheckCheckIcon, CheckIcon, LoaderCircleIcon, XIcon } from 'lucide-react'
import { answerPermissionRequest } from '@/api/permissions'
import { ApiError, type Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { t } from '@/i18n'
import { useRuntimeLookup } from '@/lib/runtime'
import { sidewaysQuery, useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { PermissionDetail } from './PermissionDetail'
import { PermissionModeIcon } from './PermissionModePicker'

type Request = Schemas['PermissionRequest']
const copy = t.permissions.request

// The request as it was answered, when an answer came back 409 permission_request_answered (answered in the Inbox, or by someone else).
function answeredElsewhere(error: unknown): Request | null {
  if (!(error instanceof ApiError) || error.code !== 'permission_request_answered') return null
  const details = error.details as { request?: Request } | undefined
  return details?.request ?? null
}

type Decision = 'approve' | 'approve_site' | 'reject'

// What a browser action asks, in the person's words: "leader wants to click “Publish”".
function browserAsks(agentName: string, browser: NonNullable<Request['browser']>): string {
  const asks = copy.browser.asks[browser.action]
  if (browser.target && asks) return asks(agentName, browser.target)
  return copy.browser.asksPlain[browser.action]?.(agentName) ?? copy.asks(agentName, copy.kinds.tool)
}

const outcomeOf = (request: Pick<Request, 'state' | 'reason'>) => (request.reason && request.state === 'rejected' ? `${copy.states[request.state]} · ${copy.reason(request.reason)}` : copy.states[request.state])

// A request an Agent sent before acting (a command, a file change, a tool…), waiting for a person: what it wants to do, the command or
// change itself, and Approve / Reject; a typed reason rejects it and tells the Agent why. The same question is in the Inbox; whichever
// answer comes first counts, and the other side is told so. Once answered here it shows how until the list drops it.
// layout dock: the phone shell's card docked above the message box, with thumb-sized buttons (Approve on the right) and, when
// several wait, which one this is.
export function PermissionRequestCard({
  request,
  agentName,
  layout = 'inline',
  position,
}: {
  request: Request
  agentName: string
  layout?: 'inline' | 'dock'
  position?: { index: number; total: number }
}) {
  const dock = layout === 'dock'
  const runtimes = useRuntimeLookup()
  const [sending, setSending] = useState<Decision | null>(null)
  const browser = request.browser
  const [answered, setAnswered] = useState<Request | null>(null)
  const [elsewhere, setElsewhere] = useState<Request | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reason, setReason] = useState('')
  const [showReason, setShowReason] = useState(false)
  const reasonInput = useRef<HTMLInputElement>(null)
  const ids = { title: useId(), reason: useId() }
  const done = answered ?? elsewhere
  // The buttons go once it is answered: focus moves to how it was answered, so it is not lost and the outcome is read out.
  const outcome = useRef<HTMLParagraphElement>(null)
  const settled = done !== null
  useEffect(() => {
    if (settled && document.activeElement === document.body) outcome.current?.focus()
  }, [settled])
  const answer = (decision: Decision, text?: string) => {
    if (sending || done) return
    setSending(decision)
    setError(null)
    answerPermissionRequest(request.id, text ? { decision, reason: text } : { decision })
      .then(setAnswered)
      .catch((cause: unknown) => {
        const stored = answeredElsewhere(cause)
        if (stored) setElsewhere(stored)
        else setError(cause)
      })
      .finally(() => setSending(null))
  }
  const submitReason = (event: FormEvent) => {
    event.preventDefault()
    if (reason.trim()) answer('reject', reason.trim())
  }
  return (
    <section
      aria-labelledby={ids.title}
      data-permission-request={request.id}
      data-layout={layout}
      data-state={done?.state ?? 'pending'}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-card border border-hairline-strong bg-surface-elevated',
        dock ? 'shadow-dialog' : 'shadow-floating',
      )}
    >
      <div className={cn('flex items-center gap-x-2.5 gap-y-1 border-b border-hairline bg-tint-yellow py-2', dock ? 'px-3.5 tiny:hidden' : 'flex-wrap px-4')}>
        {/* The status badge: subtle amber chip in mono skin, tilted pink stamp in Plate skin; once answered, uses the outcome's color. */}
        <span
          className={cn(
            'riso-tilt inline-flex items-center gap-1 rounded-stamp px-2 text-[12.5px] leading-[22px] font-semibold [--tilt-shadow:inset_0_0_0_1px_var(--hairline-strong)]',
            !done ? 'text-pink-text [--tilt-bg:var(--surface-elevated)]' : done.state === 'approved' ? 'text-green-text [--tilt-bg:var(--tint-green)]' : done.state === 'rejected' ? 'text-red-text [--tilt-bg:var(--tint-red)]' : 'text-ink-700 [--tilt-bg:var(--surface-elevated)]',
          )}
        >
          <PermissionModeIcon mode="supervised" className="size-3.5" />
          {done ? copy.states[done.state] : browser ? copy.browser.badge : copy.label}
        </span>
        <h3 id={ids.title} className={cn('min-w-0 font-semibold', dock ? 'flex-1 truncate text-[14px]' : 'text-[15px] [overflow-wrap:anywhere]')}>
          {browser ? browserAsks(agentName, browser) : copy.asks(agentName, copy.kinds[request.kind])}
        </h3>
        {dock && position && position.total > 1 && (
          <span className="shrink-0 rounded-full bg-ink px-2 text-[11.5px] leading-[18px] font-bold text-surface-canvas tabular-nums">
            {t.shell.phone.approval.position(position.index, position.total)}
          </span>
        )}
        {!dock && browser?.pageTitle && (
          <span className="ml-auto max-w-[40%] min-w-0 truncate text-[13px] text-ink-500" title={browser.pageTitle}>
            {browser.pageTitle}
          </span>
        )}
        {!dock && (
          <time dateTime={request.createdAt} className={cn('shrink-0 text-[13px] font-medium text-ink-500', !browser?.pageTitle && 'ml-auto')}>
            {t.chat.time(request.createdAt)}
          </time>
        )}
      </div>
      <div className={cn('flex min-w-0 flex-col gap-2.5 py-2.5', dock ? 'px-3.5 pb-2 short:gap-1.5 short:py-1.5' : 'px-4')}>
        {browser ? (
          <p className="text-[13px] font-medium text-ink-700 [overflow-wrap:anywhere]">{copy.browser.site(browser.site)}</p>
        ) : (
          !dock && <p className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]">{request.title}</p>
        )}
        {dock ? (
          // Only a few lines show; the rest scrolls inside the card, so the buttons stay where the thumb is.
          <div data-dock-detail className="max-h-[112px] min-w-0 overflow-y-auto overscroll-contain short:max-h-[46px] tiny:hidden">
            {request.detail && request.detail !== request.title ? (
              <PermissionDetail kind={request.kind} detail={request.detail} />
            ) : (
              !browser && <p className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]">{request.title}</p>
            )}
          </div>
        ) : (
          request.detail && request.detail !== request.title && <PermissionDetail kind={request.kind} detail={request.detail} />
        )}
        {done ? (
          <p ref={outcome} tabIndex={-1} role="status" className={cn('inline-flex items-center gap-1.5 self-start rounded-full px-3 text-[14px] leading-7 font-semibold outline-none focus-visible:shadow-focus', done.state === 'approved' ? 'bg-tint-green text-green-text' : done.state === 'rejected' ? 'bg-tint-red text-red-text' : 'bg-surface-active text-ink-700')}>
            {done.state === 'approved' ? <CheckIcon aria-hidden="true" className="size-4" strokeWidth={2.8} /> : <XIcon aria-hidden="true" className="size-4" strokeWidth={2.8} />}
            {elsewhere ? copy.answeredElsewhere(outcomeOf(elsewhere)) : outcomeOf(done)}
          </p>
        ) : dock ? (
          <DockAnswers
            browser={browser}
            sending={sending}
            reason={reason}
            setReason={setReason}
            showReason={showReason}
            setShowReason={setShowReason}
            reasonId={ids.reason}
            reasonInput={reasonInput}
            placeholder={copy.reasonTold[request.runtime] ?? copy.reasonPlaceholder}
            reasonNotTold={copy.reasonTold[request.runtime] === undefined ? copy.reasonNotTold(runtimes.name(request.runtime)) : null}
            answer={answer}
            submitReason={submitReason}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={sending !== null} onClick={() => answer('approve')}>
                {sending === 'approve' ? <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} /> : <CheckIcon aria-hidden="true" strokeWidth={3} />}
                {sending === 'approve' ? (browser ? copy.browser.approving : copy.approving) : browser ? copy.browser.approve : copy.approve}
              </Button>
              {/* A browser action can be allowed for its whole site: the Agent's next actions there are not asked about. */}
              {browser && (
                <Button type="button" size="sm" variant="secondary" disabled={sending !== null} title={copy.browser.approveSiteHint(browser.site)} onClick={() => answer('approve_site')}>
                  {sending === 'approve_site' ? <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} /> : <CheckCheckIcon aria-hidden="true" strokeWidth={3} />}
                  {sending === 'approve_site' ? copy.browser.approvingSite : copy.browser.approveSite}
                </Button>
              )}
              {/* Reject takes the reason when one is typed: it is never dropped on the way. */}
              <Button type="button" size="sm" variant="danger-outline" disabled={sending !== null} onClick={() => answer('reject', reason.trim() || undefined)}>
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
              <span className="ml-auto text-[12.5px] text-ink-500">{copy.alsoInInbox}</span>
            </div>
            {showReason && (
              <>
                <form onSubmit={submitReason} className="flex min-w-0 flex-wrap items-center gap-2">
                  <label htmlFor={ids.reason} className="sr-only">
                    {copy.reasonLabel}
                  </label>
                  <Input
                    ref={reasonInput}
                    id={ids.reason}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder={copy.reasonTold[request.runtime] ?? copy.reasonPlaceholder}
                    maxLength={4000}
                    disabled={sending !== null}
                    className="h-8 min-w-0 flex-[1_1_240px] text-[14px]"
                  />
                  <Button type="submit" size="sm" variant="secondary" disabled={sending !== null || !reason.trim()}>
                    {copy.rejectWithReason}
                  </Button>
                </form>
                {copy.reasonTold[request.runtime] === undefined && (
                  <p className="text-[13px] font-medium text-ink-700">{copy.reasonNotTold(runtimes.name(request.runtime))}</p>
                )}
              </>
            )}
          </>
        )}
        <ErrorAlert error={error} />
      </div>
    </section>
  )
}

// The docked card's answers: Reject | Approve side by side at thumb height (Approve on the right), "Allow this site" for a browser
// action, and "Reject and say why…" opening the reason in place with Cancel | Reject and send.
function DockAnswers({
  browser,
  sending,
  reason,
  setReason,
  showReason,
  setShowReason,
  reasonId,
  reasonInput,
  placeholder,
  reasonNotTold,
  answer,
  submitReason,
}: {
  browser: Request['browser']
  sending: Decision | null
  reason: string
  setReason: (value: string) => void
  showReason: boolean
  setShowReason: (value: boolean) => void
  reasonId: string
  reasonInput: RefObject<HTMLInputElement | null>
  placeholder: string
  reasonNotTold: string | null
  answer: (decision: Decision, text?: string) => void
  submitReason: (event: FormEvent) => void
}) {
  const spinner = <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} />
  const short = useMediaQuery(sidewaysQuery)
  if (showReason) {
    return (
      <form onSubmit={submitReason} className="flex min-w-0 flex-col gap-2">
        <label htmlFor={reasonId} className="sr-only">
          {copy.reasonLabel}
        </label>
        <Input
          ref={reasonInput}
          id={reasonId}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={placeholder}
          maxLength={4000}
          enterKeyHint="send"
          disabled={sending !== null}
          className="h-12 min-w-0 border-2 border-ink text-base short:h-10"
        />
        {reasonNotTold && <p className="text-[13px] font-medium text-ink-700 tiny:hidden">{reasonNotTold}</p>}
        {/* With almost no room only the field shows; the keyboard's send key submits it. */}
        <div className="grid grid-cols-[1fr_1.6fr] gap-2.5 tiny:hidden">
          <Button type="button" variant="secondary" className="h-12 text-[16px]" disabled={sending !== null} onClick={() => setShowReason(false)}>
            {t.shell.phone.newChat.cancel}
          </Button>
          <Button type="submit" variant="destructive" className="h-12 text-[16px]" disabled={sending !== null || !reason.trim()}>
            {sending === 'reject' ? spinner : <XIcon aria-hidden="true" strokeWidth={3} />}
            {sending === 'reject' ? copy.rejecting : copy.rejectWithReason}
          </Button>
        </div>
      </form>
    )
  }
  const reasonClass =
    'cursor-pointer rounded-ticket text-center text-[14px] font-medium text-ink-500 outline-none active:bg-surface-hover focus-visible:shadow-focus disabled:opacity-40'
  const openReason = () => {
    setShowReason(true)
    queueMicrotask(() => reasonInput.current?.focus())
  }
  // On a phone turned sideways "Reject and say why…" joins the buttons' row.
  return (
    <div className="flex min-w-0 flex-col">
      <div className={cn('grid gap-2.5', short ? 'grid-cols-[auto_1fr_1.6fr]' : 'grid-cols-[1fr_1.6fr]')}>
        {short && (
          <button type="button" disabled={sending !== null} onClick={openReason} className={cn(reasonClass, 'inline-flex items-center px-2')}>
            {`${copy.rejectWithReason}…`}
          </button>
        )}
        <Button type="button" variant="danger-outline" className="h-12 text-[16px] short:h-10" disabled={sending !== null} onClick={() => answer('reject')}>
          {sending === 'reject' ? spinner : <XIcon aria-hidden="true" className="size-[18px]" strokeWidth={3} />}
          {sending === 'reject' ? copy.rejecting : copy.reject}
        </Button>
        <Button type="button" className="h-12 text-[16px] short:h-10" disabled={sending !== null} onClick={() => answer('approve')}>
          {sending === 'approve' ? spinner : <CheckIcon aria-hidden="true" className="size-[18px]" strokeWidth={3} />}
          {sending === 'approve' ? (browser ? copy.browser.approving : copy.approving) : browser ? copy.browser.approve : copy.approve}
        </Button>
      </div>
      {browser && (
        <Button
          type="button"
          variant="secondary"
          className="mt-2 h-11 text-[15px] short:h-9"
          disabled={sending !== null}
          title={copy.browser.approveSiteHint(browser.site)}
          onClick={() => answer('approve_site')}
        >
          {sending === 'approve_site' ? spinner : <CheckCheckIcon aria-hidden="true" strokeWidth={3} />}
          {sending === 'approve_site' ? copy.browser.approvingSite : copy.browser.approveSite}
        </Button>
      )}
      {!short && (
        <button type="button" disabled={sending !== null} onClick={openReason} className={cn(reasonClass, 'mt-1 h-10 w-full')}>
          {`${copy.rejectWithReason}…`}
        </button>
      )}
    </div>
  )
}
