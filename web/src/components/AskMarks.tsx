import { ArrowDownIcon, HandIcon } from 'lucide-react'

function QuestionMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M5.5 5.6a2.5 2.5 0 1 1 3.9 2.1C8.5 8.3 8 8.8 8 9.8" />
      <path d="M8 12.7h.01" />
    </svg>
  )
}

// What kind of thing waits for the person: a hand for an approval, a question mark for a question.
export function AskTile({ approval }: { approval: boolean }) {
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-attention text-attention-fg">
      {approval ? <HandIcon className="size-4" strokeWidth={2} /> : <QuestionMark className="size-4" />}
    </span>
  )
}

// Where something was asked in a conversation, when it is answered on the message box: one line pointing down to it.
export function AskPointer({ approval, children }: { approval: boolean; children: string }) {
  const mark = 'size-4 shrink-0 text-attention-text'
  return (
    <p
      {...(approval ? { 'data-approval-pointer': '' } : { 'data-question-pointer': '' })}
      className="inline-flex h-8 items-center gap-2 self-start rounded-[8px] bg-surface-subtle px-3 text-[13px] leading-5 font-medium text-ink-700"
    >
      {approval ? <HandIcon aria-hidden="true" className={mark} strokeWidth={2} /> : <QuestionMark className={mark} />}
      {children}
      <ArrowDownIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={2} />
    </p>
  )
}
