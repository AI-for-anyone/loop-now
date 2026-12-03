import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import type { DesktopUpdateQuestion } from './desktop'

const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

// The shell's message comes through preload; anything malformed is no question.
function parseQuestion(value: unknown): DesktopUpdateQuestion | { id: string; closed: true } | undefined {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  if (!text(v.id)) return undefined
  if (v.closed === true) return { id: v.id, closed: true }
  return text(v.message) && text(v.detail) && text(v.cancel) && text(v.confirm)
    ? { id: v.id, message: v.message, detail: v.detail, cancel: v.cancel, confirm: v.confirm }
    : undefined
}

// The question the desktop shell asks before "Restart and Update" interrupts working Agents (desktop/src/question.ts). It is asked here
// rather than in a native dialog because there Return could press "Restart and Update": this dialog focuses Cancel, so Return presses
// Cancel and Escape closes it as Cancel; only a click on "Restart and Update" restarts. Nothing in a browser or an older shell.
export function UpdateQuestion() {
  const [question, setQuestion] = useState<DesktopUpdateQuestion>()
  // Each question is answered once: confirming also closes the dialog, which would otherwise answer Cancel as well.
  const answered = useRef(new Set<string>())
  const bridge = window.loopNowDesktop
  const listen = typeof bridge?.onUpdateQuestion === 'function' && typeof bridge.answerUpdateQuestion === 'function' ? bridge.onUpdateQuestion : undefined
  useEffect(() => {
    if (!listen) return
    return listen((raw) => {
      const next = parseQuestion(raw)
      if (!next) return
      if ('closed' in next) setQuestion((open) => (open?.id === next.id ? undefined : open))
      else setQuestion(next)
    })
  }, [listen])
  const answer = (restart: boolean) => {
    if (!question || answered.current.has(question.id)) return
    answered.current.add(question.id)
    window.loopNowDesktop?.answerUpdateQuestion?.(question.id, restart)
    setQuestion(undefined)
  }
  return (
    <ConfirmDialog
      open={question !== undefined}
      onOpenChange={(open) => !open && answer(false)}
      title={question?.message ?? ''}
      body={question?.detail}
      cancelLabel={question?.cancel}
      confirmLabel={question?.confirm}
      destructive
      irreversible={false}
      onConfirm={() => answer(true)}
    />
  )
}
