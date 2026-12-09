import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ChevronRightIcon, CircleAlertIcon, InfoIcon, MessageCircleQuestionIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

// What the line above a step's conversation says: the question waiting on you, a lost session, or the step's reason.
export type NodeReasonLine =
  | { kind: 'question'; text: string }
  | { kind: 'session-lost' }
  | { kind: 'reason'; head: string; rest: string; full: string; red: boolean }

const QUESTION_HEAD_CHARS = 60

// The question's first line of text, without Markdown marks, cut at about 60 characters: the full question is in the
// conversation.
function questionHead(text: string): string {
  const line =
    text
      .split('\n')
      .map((value) =>
        value
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
          .replace(/[*_`~]+/g, '')
          .trim(),
      )
      .find(Boolean) ?? ''
  const chars = [...line]
  return chars.length > QUESTION_HEAD_CHARS ? `${chars.slice(0, QUESTION_HEAD_CHARS).join('').trimEnd()}…` : line
}

// One line between the step header and its conversation: the head of the reason, cut with “…”, plus the step's actions
// when they fit (on a phone they wrap to a second line). “Expand” opens the full text under the line; a step waiting on
// your answer gets “Go answer” instead, which reaches the question in the conversation, where its full text is.
export function NodeReasonBar({
  line,
  onAnswer,
  question,
  actions,
}: {
  line: NodeReasonLine | null
  // Reaches the open question in the conversation; false when it is not there, and the bar then shows the question itself.
  onAnswer?: () => boolean
  // The step's question, shown under the line: from a small toggle on the line when it is not waiting on you (answered,
  // closed, or one you can't answer), showing only its state and named by label; or when “Go answer” finds it missing
  // from the conversation.
  question?: { label: string; state: string; panel: ReactNode; toggle: boolean }
  actions?: ReactNode
}) {
  const [open, setOpen] = useState<'reason' | 'question' | null>(null)
  const panelId = useId()
  const textRef = useRef<HTMLParagraphElement>(null)
  const cut = useCut(textRef, line ? JSON.stringify(line) : '')
  if (!line && !question?.toggle && !actions) return null

  const tone = line?.kind === 'question' ? 'question' : line?.kind === 'session-lost' || (line?.kind === 'reason' && line.red) ? 'red' : 'plain'
  const more = line?.kind === 'session-lost' || (line?.kind === 'reason' && (cut || line.rest !== '' || line.full.trim() !== line.head.trim()))
  const Icon = tone === 'question' ? MessageCircleQuestionIcon : tone === 'red' ? CircleAlertIcon : InfoIcon
  const toggle = (which: 'reason' | 'question') => setOpen((value) => (value === which ? null : which))
  const full = line?.kind === 'session-lost' ? t.tasks.sessionLostBody : line?.kind === 'reason' ? line.full : ''
  // The toggle after the text: Expand/Collapse for a reason; for the question waiting on you, only Collapse, when “Go
  // answer” had to show the question under the line.
  const textOpen = line?.kind === 'question' ? open === 'question' : open === 'reason'
  const textToggle = line?.kind === 'question' ? textOpen : more || textOpen

  return (
    <div className="flex min-h-0 flex-col">
      <div
        data-node-reason={line?.kind ?? 'actions'}
        data-tone={tone}
        data-session-lost={line?.kind === 'session-lost' ? '' : undefined}
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-l-[3px] py-1 pr-4 pl-[13px] text-[12.5px] leading-6 sm:pr-5 sm:pl-[17px]',
          // Riso inks on the paper: yellow where the step waits on you, red where it is stuck, plain paper otherwise.
          tone === 'question' && 'border-b-hairline border-l-riso-yellow bg-tint-yellow text-ink',
          tone === 'red' && 'border-b-red-text/20 border-l-red-text bg-tint-red text-red-text',
          tone === 'plain' && 'border-b-hairline border-l-ink-500 bg-surface-subtle/60 text-ink-700',
          !line && 'border-l-transparent',
        )}
      >
        {line && (
          <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
            <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.2} />
            <p ref={textRef} className="min-w-0 flex-1 truncate">
              <strong className="font-semibold">
                {line.kind === 'question' ? t.tasks.waitingForAnswer : line.kind === 'session-lost' ? t.tasks.sessionLostTitle : line.head}
              </strong>
              {(line.kind === 'question' || line.kind === 'session-lost' || line.rest) && (
                <>
                  <span aria-hidden="true" className="px-1.5 opacity-50">·</span>
                  <span className={tone === 'red' ? 'text-red-text/85' : 'text-ink-700'}>
                    {line.kind === 'question' ? questionHead(line.text) : line.kind === 'session-lost' ? t.tasks.sessionLostBody : line.rest}
                  </span>
                </>
              )}
            </p>
            {textToggle && (
              <button
                type="button"
                aria-expanded={textOpen}
                aria-controls={textOpen ? panelId : undefined}
                onClick={() => (line.kind === 'question' ? setOpen(null) : toggle('reason'))}
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-stamp px-1 text-[11.5px] font-semibold underline decoration-current/40 underline-offset-3 outline-none hover:decoration-current focus-visible:shadow-focus"
              >
                <ChevronRightIcon aria-hidden="true" className={cn('size-3 transition-transform', textOpen && 'rotate-90')} strokeWidth={2.4} />
                {textOpen ? t.tasks.page.collapse : t.tasks.page.expand}
              </button>
            )}
          </div>
        )}
        {(line?.kind === 'question' || question?.toggle || actions) && (
          // The buttons keep to one row, small like the line: when they don't fit beside the text they move under it, and
          // scroll sideways rather than wrap again, so a phone shows two lines at most.
          <div className="-m-0.5 flex max-w-[calc(100%+4px)] max-sm:pl-6 sm:ml-auto min-w-0 items-center gap-2 overflow-x-auto p-0.5 [scrollbar-width:none] [&_button]:h-6 [&_button]:px-2.5 [&_button]:text-[12px] [&>*]:shrink-0 [&>div]:flex-nowrap">
            {line?.kind === 'question' && (
              <Button
                size="xs"
                variant="ink"
                onClick={() => setOpen(onAnswer?.() ? null : 'question')}
              >
                {t.tasks.answer}
              </Button>
            )}
            {actions}
            {question?.toggle && (
              <button
                type="button"
                aria-label={question.label}
                title={question.label}
                aria-expanded={open === 'question'}
                aria-controls={open === 'question' ? panelId : undefined}
                onClick={() => toggle('question')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-stamp border border-hairline-strong bg-surface-control font-semibold text-ink outline-none hover:bg-surface-hover focus-visible:shadow-focus aria-expanded:border-ink aria-expanded:bg-surface-hover"
              >
                <MessageCircleQuestionIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.2} />
                <span>{question.state}</span>
              </button>
            )}
          </div>
        )}
      </div>
      {open && (
        <div
          id={panelId}
          className="max-h-[38vh] min-h-0 overflow-y-auto overscroll-contain border-b border-hairline bg-surface-canvas px-4 py-2.5 sm:px-5"
        >
          {open === 'reason' ? (
            <p data-node-reason-full className="max-w-[960px] text-[13px] leading-[1.6] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
              {full}
            </p>
          ) : (
            <div className="max-w-[960px]">{question?.panel}</div>
          )}
        </div>
      )}
    </div>
  )
}

// Whether the line's text is cut at the right edge, so there is more to see than the line shows.
function useCut(ref: RefObject<HTMLElement | null>, text: string) {
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setCut(el.scrollWidth > el.clientWidth + 1)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, text])
  return cut
}
