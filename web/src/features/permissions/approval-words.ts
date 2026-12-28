import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { manageTitle } from './ManageRequestCard'
import { browserAsks } from './PermissionRequestCard'

type Request = Schemas['PermissionRequest']

// What the Agent wants, in the person's words.
export function approvalTitle(request: Request, agentName: string): string {
  if (request.manage) return manageTitle(request.manage)
  if (request.browser) return browserAsks(agentName, request.browser)
  return t.leftSide.ask.wants[request.kind]
}

// One line that fits under the title, instead of a block of its own.
export const isShort = (what: string) => !what.includes('\n') && what.length <= 120

// The request's short line only says again what is shown in full.
export const isSaidBy = (what: string, title: string) => title.trim() === '' || what.includes(title.trim())
