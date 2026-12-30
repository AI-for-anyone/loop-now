import { useState } from 'react'
import { answerPermissionRequest } from '@/api/permissions'
import { ApiError, type Schemas } from '@/api/client'

type Request = Schemas['PermissionRequest']
export type Decision = 'approve' | 'approve_site' | 'reject'

// The request as it was answered, when an answer came back 409 permission_request_answered (answered in the Inbox, or by someone else).
function answeredElsewhere(error: unknown): Request | null {
  if (!(error instanceof ApiError) || error.code !== 'permission_request_answered') return null
  const details = error.details as { request?: Request } | undefined
  return details?.request ?? null
}

// Answering a request once from a card: which answer is being sent, how it ended (here, or elsewhere first), and the error of a failed send.
export function usePermissionAnswer(request: Request) {
  const [sending, setSending] = useState<Decision | null>(null)
  const [answered, setAnswered] = useState<Request | null>(null)
  const [elsewhere, setElsewhere] = useState<Request | null>(null)
  const [error, setError] = useState<unknown>(null)
  const done = answered ?? elsewhere
  // Resolves with whether the request is answered now: by this answer, or already elsewhere.
  const answer = async (decision: Decision, text?: string | Schemas['RuntimeQuestionItemAnswer'][]): Promise<boolean> => {
    if (sending || done) return false
    setSending(decision)
    setError(null)
    try {
      setAnswered(await answerPermissionRequest(request.id, Array.isArray(text) ? { decision, answers: text } : text ? { decision, reason: text } : { decision }))
      return true
    } catch (cause: unknown) {
      const stored = answeredElsewhere(cause)
      if (stored) setElsewhere(stored)
      else setError(cause)
      return stored !== null
    } finally {
      setSending(null)
    }
  }
  return { sending, done, elsewhere, error, answer }
}

export type PermissionAnswer = ReturnType<typeof usePermissionAnswer>
