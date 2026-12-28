import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { CircleQuestionMarkIcon, LoaderCircleIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import type { BoxAskHandle } from '@/features/chat/box-ask'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import { Markdown } from '@/features/chat/Markdown'
import { MessageImages } from '@/features/images/MessageImages'
import { askButtonClass } from '@/features/permissions/ApprovalAsk'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { isOneLine } from './question-words'
import { isTerminalAnswerError, useAnswerQuestion, useReadOnView } from './useAnswerQuestion'

type Message = Schemas['InboxMessage']

// Answering one question, by an option or in own words. answer resolves with whether it is settled now (answered here, or it can no
// longer be answered); a failed send keeps it open, with the error.
export function useQuestionAsk(message: Message) {
  const { submit, error } = useAnswerQuestion()
  const [sending, setSending] = useState<string | null>(null)
  const answer = async (input: { optionId?: string; text?: string }): Promise<'answered' | 'closed' | 'failed'> => {
    if (sending !== null) return 'failed'
    setSending(input.optionId ?? '')
    try {
      await submit(message, input)
      return 'answered'
    } catch (cause) {
      return isTerminalAnswerError(cause) ? 'closed' : 'failed'
    } finally {
      setSending(null)
    }
  }
  return { sending, error, answer }
}

// The question in full: its text as Markdown, and its images.
export function QuestionText({ message, folder, className }: { message: Message; folder?: ReplyFolderContext; className?: string }) {
  return (
    <div className={cn('min-w-0 overflow-y-auto text-[13px] leading-5 text-ink-700', className)}>
      <Markdown text={message.text} folder={folder} />
      <MessageImages images={message.images} />
    </div>
  )
}

// The question's options as buttons; numbered where number keys pick them.
export function QuestionOptions({ options, sending, numbered = false, onChoose }: { options: Schemas['InboxQuestionOption'][]; sending: string | null; numbered?: boolean; onChoose: (optionId: string) => void }) {
  return (
    <>
      {options.map((option, index) => (
        <Button key={option.id} type="button" size="sm" variant="secondary" disabled={sending !== null} onClick={() => onChoose(option.id)} className={cn(askButtonClass, 'h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal [overflow-wrap:anywhere]')}>
          {sending === option.id ? (
            <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" strokeWidth={3} />
          ) : (
            numbered && index < 9 && <kbd aria-hidden="true" className="font-sans text-[12px] leading-4 opacity-60">{index + 1}</kbd>
          )}
          {option.label}
        </Button>
      ))}
    </>
  )
}

// The question on top of the message box, one block with it: its text, its options, and the box itself for an answer in own words
// (handle.answer).
export function QuestionBoxAsk({ ref, message, agentName, folder }: { ref?: Ref<BoxAskHandle>; message: Message; agentName: string; folder?: ReplyFolderContext }) {
  const ask = useQuestionAsk(message)
  useImperativeHandle(ref, () => ({ answer: async (text) => (await ask.answer({ text })) === 'answered' }))
  const box = useRef<HTMLElement>(null)
  useReadOnView(box, message)
  const options = message.question?.options ?? []
  const short = isOneLine(message)
  return (
    <section ref={box} aria-label={t.leftSide.waiting.kinds.question} data-question-dock={message.id} className="grid grid-cols-[32px_minmax(0,1fr)] gap-x-3 gap-y-2 p-4">
      <span aria-hidden="true" className="grid size-8 place-items-center rounded-[8px] bg-attention text-attention-fg">
        <CircleQuestionMarkIcon className="size-4" strokeWidth={2} />
      </span>
      <div className="min-w-0 self-center">
        <h3 className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{short ? message.text.trim() : t.shell.phone.question.asks(agentName)}</h3>
        <p className="text-[12px] leading-4 text-ink-500">{options.length > 0 ? t.leftSide.ask.chooseHint : t.leftSide.ask.writeHint}</p>
      </div>
      {!short && <QuestionText message={message} folder={folder} className="col-start-2 max-h-[min(280px,34dvh)]" />}
      {options.length > 0 && (
        <div className="col-start-2 flex flex-wrap gap-2">
          <QuestionOptions options={options} sending={ask.sending} onChoose={(optionId) => void ask.answer({ optionId })} />
        </div>
      )}
      {ask.error && (
        <div className="col-span-2">
          <ErrorAlert error={ask.error} />
        </div>
      )}
    </section>
  )
}
