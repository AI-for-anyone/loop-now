import { useRef } from 'react'
import type { Schemas } from '@/api/client'
import { QuestionBoxAsk } from '@/features/console-inbox/QuestionAsk'
import { ApprovalBoxAsk } from '@/features/permissions/ApprovalAsk'
import { t } from '@/i18n'
import type { BoxAsk, BoxAskHandle } from './box-ask'
import type { ReplyFolderContext } from './local-images'

const copy = t.leftSide.ask

// The first request waiting, as what a message box carries on top. Text sent from the box rejects it only where the Agent is told the
// reason; elsewhere the text stays an ordinary message.
export function useApprovalAsk(requests: Schemas['PermissionRequest'][], agentName: string): BoxAsk | undefined {
  const handle = useRef<BoxAskHandle>(null)
  const request = requests[0]
  if (!request) return undefined
  const told = t.permissions.request.reasonTold[request.runtime] !== undefined || request.manage !== null
  return {
    id: request.id,
    node: <ApprovalBoxAsk key={request.id} ref={handle} request={request} agentName={agentName} position={{ index: 1, total: requests.length }} />,
    answer: told ? async (text) => (await handle.current?.answer(text)) ?? false : null,
    placeholder: copy.rejectWith,
    hint: copy.boxHint,
  }
}

// An open question, as what a message box carries on top; text sent from the box is the answer.
export function useQuestionAskOnBox(message: Schemas['InboxMessage'] | undefined, agentName: string, folder?: ReplyFolderContext): BoxAsk | undefined {
  const handle = useRef<BoxAskHandle>(null)
  if (!message) return undefined
  return {
    id: message.id,
    node: <QuestionBoxAsk key={message.id} ref={handle} message={message} agentName={agentName} folder={folder} />,
    answer: async (text) => (await handle.current?.answer(text)) ?? false,
    placeholder: (message.question?.options.length ?? 0) > 0 ? copy.write : copy.writeOnly,
  }
}
