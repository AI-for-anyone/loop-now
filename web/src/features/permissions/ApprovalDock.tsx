import { ArrowDownIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { PermissionModeIcon } from './PermissionModePicker'
import { PermissionRequestCard } from './PermissionRequestCard'

// The phone shell's approvals: the first request waiting is docked above the message box, where the thumb is; the others follow
// one by one as each is answered. With almost no room (a phone turned sideways with the keyboard up) it steps aside, unless the
// person is typing in it (the reason for a rejection): then it is what stays, down to its text field.
export function ApprovalDock({ requests, agentName }: { requests: Schemas['PermissionRequest'][]; agentName: string }) {
  const first = requests[0]
  if (!first) return null
  return (
    <div data-approval-dock className="flex min-w-0 flex-col tiny:[&:not(:focus-within)]:hidden">
      <PermissionRequestCard key={first.id} request={first} agentName={agentName} layout="dock" position={{ index: 1, total: requests.length }} />
    </div>
  )
}

// Where a docked request was asked in the conversation: one line pointing down to the card.
export function ApprovalPointer() {
  return (
    <p
      data-approval-pointer
      className="inline-flex items-center gap-2 self-start rounded-full border border-hairline-strong bg-tint-yellow py-1 pr-3 pl-2 text-[13.5px] font-semibold text-ink"
    >
      <PermissionModeIcon mode="supervised" className="size-4 shrink-0" />
      {t.shell.phone.approval.pointer}
      <ArrowDownIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.6} />
    </p>
  )
}
