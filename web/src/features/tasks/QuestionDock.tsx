import { useState } from 'react'
import { CheckIcon, LoaderCircleIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { useAnswerQuestion } from '@/features/console-inbox/useAnswerQuestion'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

const text = t.shell.phone.question

// The phone shell's open question of a task step, docked above the node's message box like an approval: the question, its options
// as thumb-sized buttons (the first, the step's own suggestion, on the right), and writing an answer instead.
export function QuestionDock({ message, agentName, onWrite }: { message: Schemas['InboxMessage']; agentName: string; onWrite: () => void }) {
  const answer = useAnswerQuestion()
  const [sending, setSending] = useState<string | null>(null)
  const options = message.question?.options ?? []
  const pair = options.length === 2
  const choose = (optionId: string) => {
    if (sending) return
    setSending(optionId)
    answer
      .submit(message, { optionId })
      .catch(() => {
        // The error shows below.
      })
      .finally(() => setSending(null))
  }
  const button = (option: Schemas['InboxQuestionOption'], primary: boolean) => (
    <Button
      key={option.id}
      type="button"
      variant={primary ? 'default' : 'secondary'}
      className={cn('h-12 min-w-0 text-[15.5px]', !pair && 'w-full')}
      disabled={sending !== null}
      onClick={() => choose(option.id)}
    >
      {sending === option.id ? (
        <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} />
      ) : (
        primary && <CheckIcon aria-hidden="true" className="size-[18px]" strokeWidth={3} />
      )}
      <span className="min-w-0 truncate">{option.label}</span>
    </Button>
  )
  return (
    <section
      data-question-dock
      aria-label={text.label}
      className="flex min-w-0 flex-col overflow-hidden rounded-card border border-hairline-strong bg-surface-elevated shadow-dialog tiny:hidden"
    >
      <div className="flex items-center gap-2 border-b border-hairline bg-tint-yellow px-3.5 py-2">
        <span className="riso-tilt inline-flex shrink-0 items-center rounded-stamp px-2 text-[12.5px] leading-[22px] font-semibold text-pink-text [--tilt-bg:var(--surface-elevated)] [--tilt-shadow:inset_0_0_0_1px_var(--hairline-strong)]">
          {text.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{text.asks(agentName)}</span>
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 px-3.5 pt-2.5 pb-2">
        <p className="max-h-[96px] overflow-y-auto text-[15.5px] leading-[23px] font-semibold whitespace-pre-wrap [overflow-wrap:anywhere] short:max-h-[46px]">{message.text}</p>
        {options.length > 0 &&
          (pair ? (
            <div className="grid grid-cols-[1fr_1.6fr] gap-2.5">
              {button(options[1], false)}
              {button(options[0], true)}
            </div>
          ) : (
            <div className="flex flex-col gap-2">{options.map((option, index) => button(option, index === 0))}</div>
          ))}
        <ErrorAlert error={answer.error} />
        <button
          type="button"
          onClick={onWrite}
          className="h-10 w-full cursor-pointer rounded-ticket text-center text-[14px] font-medium text-ink-500 outline-none active:bg-surface-hover focus-visible:shadow-focus short:h-8"
        >
          {text.write}
        </button>
      </div>
    </section>
  )
}
