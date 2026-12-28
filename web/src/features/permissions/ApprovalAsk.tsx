import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { HandIcon, LoaderCircleIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import type { BoxAskHandle } from '@/features/chat/box-ask'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { approvalTitle, isDelete, isShort, isSaidBy } from './approval-words'
import { ManageDetail } from './ManageRequestCard'
import { PermissionDetail } from './PermissionDetail'
import { usePermissionAnswer, type Decision, type PermissionAnswer } from './usePermissionAnswer'

type Request = Schemas['PermissionRequest']
const copy = t.permissions.request

export const askButtonClass = 'h-8 rounded-[8px] px-4 text-[13px] leading-5'
// A choice next to the main one: a raised surface, without an outline.
export const askChoiceClass = 'border-transparent bg-surface-raised shadow-none hover:border-transparent hover:bg-surface-active'

// What is asked for in full: the command, the change to the files, the tool's input, or the change to an Agent or a project. It scrolls
// inside itself, so the buttons stay in place.
export function ApprovalDetail({ request, className }: { request: Request; className?: string }) {
  if (request.manage) return <div className={cn('overflow-y-auto', className)}><ManageDetail manage={request.manage} /></div>
  const what = request.detail ?? request.title
  return (
    <div className={cn('grid min-w-0 gap-3 overflow-y-auto [&_pre]:max-h-none [&_pre]:rounded-[8px] [&_pre]:border-0 [&_pre]:bg-surface-well [&_pre]:px-3 [&_pre]:py-3 [&_pre]:text-[12px] [&_pre]:leading-4', className)}>
      {request.browser && <p className="text-[13px] leading-5 text-ink-700 [overflow-wrap:anywhere]">{[copy.browser.site(request.browser.site), request.browser.pageTitle].filter(Boolean).join(' · ')}</p>}
      {(!request.browser || request.detail) && <PermissionDetail kind={request.kind} detail={what} />}
      {!request.browser && !isSaidBy(what, request.title) && <p className="text-[13px] leading-5 text-ink-700 [overflow-wrap:anywhere]">{request.title}</p>}
    </div>
  )
}

// Approve, Reject and, for a browser action, approving its whole site. A typed reason goes with the rejection: it is never dropped.
export function ApprovalButtons({ request, answer, reason = '', approveLast = false }: { request: Request; answer: PermissionAnswer; reason?: string; approveLast?: boolean }) {
  const { sending } = answer
  const { browser } = request
  const remove = request.manage ? isDelete(request.manage) : false
  const label = (decision: Decision): string => {
    const now = sending === decision
    if (decision === 'reject') return now ? copy.rejecting : copy.reject
    if (decision === 'approve_site') return now ? copy.browser.approvingSite : copy.browser.approveSite
    if (remove) return now ? copy.manage.deleting : copy.manage.deleteApprove
    if (browser) return now ? copy.browser.approving : copy.browser.approve
    return now ? copy.approving : copy.approve
  }
  const button = (decision: Decision) => (
    <Button
      key={decision}
      type="button"
      size="sm"
      variant={decision === 'approve' ? (remove ? 'destructive' : 'default') : 'secondary'}
      disabled={sending !== null}
      title={decision === 'approve_site' && browser ? copy.browser.approveSiteHint(browser.site) : undefined}
      onClick={() => void answer.answer(decision, decision === 'reject' ? reason.trim() || undefined : undefined)}
      className={cn(askButtonClass, decision !== 'approve' && askChoiceClass)}
    >
      {sending === decision && <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} />}
      {label(decision)}
    </Button>
  )
  const order: Decision[] = browser ? ['approve', 'approve_site', 'reject'] : ['approve', 'reject']
  return <>{(approveLast ? order.reverse() : order).map(button)}</>
}

// The request on top of the message box, one block with it: what the Agent wants, in full, and the two answers. Text sent from the box
// rejects the request with that text (handle.answer).
export function ApprovalBoxAsk({ ref, request, agentName, position }: { ref?: Ref<BoxAskHandle>; request: Request; agentName: string; position: { index: number; total: number } }) {
  const answer = usePermissionAnswer(request)
  useImperativeHandle(ref, () => ({ answer: (text) => answer.answer('reject', text) }))
  // Once it is answered the buttons go: the outcome takes the focus, so it is read out and not lost.
  const outcome = useRef<HTMLParagraphElement>(null)
  const { done, elsewhere } = answer
  useEffect(() => {
    if (done && document.activeElement === document.body) outcome.current?.focus()
  }, [done])
  const what = request.detail ?? request.title
  const short = !request.manage && !request.browser && isShort(what)
  const why = !request.browser && !request.manage && !isSaidBy(what, request.title) ? request.title : null
  return (
    <section aria-label={copy.label} data-approval-dock data-permission-request={request.id} data-state={done?.state ?? 'pending'} className="grid grid-cols-[32px_minmax(0,1fr)] gap-x-3 gap-y-3 px-3.5 py-4">
      <span aria-hidden="true" className="grid size-8 place-items-center rounded-[8px] bg-attention text-attention-fg">
        <HandIcon className="size-4" strokeWidth={2} />
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-[1_1_220px]">
          <h3 className="flex min-w-0 items-baseline gap-2 text-[13px] leading-5 font-semibold text-ink">
            <span className="min-w-0 [overflow-wrap:anywhere]">{approvalTitle(request, agentName)}</span>{' '}
            {position.total > 1 && <span className="shrink-0 text-[12px] font-normal text-ink-500 tabular-nums">{t.leftSide.ask.position(position.index, position.total)}</span>}
          </h3>
          {short && <p className="font-mono text-[12px] leading-4 text-ink-700 [overflow-wrap:anywhere]">{what}</p>}
          {short && why && <p className="mt-1 text-[12px] leading-4 text-ink-500 [overflow-wrap:anywhere]">{why}</p>}
        </div>
        {done ? (
          <p ref={outcome} tabIndex={-1} role="status" className="rounded-[4px] text-[13px] leading-5 font-medium text-ink-700 outline-none focus-visible:shadow-focus">
            {elsewhere ? copy.answeredElsewhere(copy.states[elsewhere.state]) : copy.states[done.state]}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <ApprovalButtons request={request} answer={answer} approveLast />
          </div>
        )}
      </div>
      {!short && <ApprovalDetail request={request} className="col-span-2 max-h-[min(240px,32dvh)]" />}
      {answer.error != null && (
        <div className="col-span-2">
          <ErrorAlert error={answer.error} />
        </div>
      )}
    </section>
  )
}
