import { useState } from 'react'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { toastStore } from '@/lib/toast'
import { isTerminalAnswerError, useAnswerQuestion } from './useAnswerQuestion'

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
      const saved = await submit(message, input)
      // Someone else's answer was first: the text is kept, but it did not count.
      if (saved.answerTo?.messageId !== message.id) toastStore.show(t.inbox.question.ordinary)
      return 'answered'
    } catch (cause) {
      return isTerminalAnswerError(cause) ? 'closed' : 'failed'
    } finally {
      setSending(null)
    }
  }
  return { sending, error, answer }
}
