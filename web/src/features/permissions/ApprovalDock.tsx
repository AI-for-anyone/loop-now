import type { ReactNode } from 'react'
import type { Schemas } from '@/api/client'
import { AskPointer } from '@/components/AskMarks'
import { t } from '@/i18n'
import { PermissionRequestCard } from './PermissionRequestCard'

// The phone shell's approvals: the first request waiting is docked above the message box, where the thumb is; the others follow
// one by one as each is answered. With almost no room (a phone turned sideways with the keyboard up) it steps aside, unless the
// person is typing in it (the reason for a rejection): then it is what stays, down to its text field.
export function ApprovalDock({ requests, agentName, children }: { children?: ReactNode; requests: Schemas['PermissionRequest'][]; agentName: string }) {
  const first = requests[0]
  if (!first) return null
  return (
    <div data-approval-dock className="flex min-w-0 flex-col tiny:[&:not(:focus-within)]:hidden">
      {children ?? <PermissionRequestCard key={first.id} request={first} agentName={agentName} layout="dock" position={{ index: 1, total: requests.length }} />}
    </div>
  )
}

// Where a docked request was asked in the conversation: one line pointing down to the card.
export const ApprovalPointer = ({ question }: { question: boolean }) => question ? <AskPointer approval={false}>{t.leftSide.ask.questionPointer}</AskPointer> : <AskPointer approval>{t.shell.phone.approval.pointer}</AskPointer>
