import type { Schemas } from '@/api/client'
import { t } from '@/i18n'

type Request = Schemas['PermissionRequest']
type Manage = Schemas['PermissionManage']
const copy = t.permissions.request
const m = copy.manage

export const isDelete = (manage: Manage) => manage.action === 'delete_agent' || manage.action === 'delete_project'
const makesManager = (manage: Manage) => manage.action === 'create_agent' && manage.changes.some((change) => change.field === 'manager')

// The card's heading: who wants to do what, in the person's words.
export function manageTitle(manage: Manage): string {
  const who = manage.asker.name
  const name = manage.target.name
  switch (manage.action) {
    case 'create_project':
      return m.titles.create_project(who)
    case 'create_agent':
      return makesManager(manage) ? m.titles.create_manager(who) : m.titles.create_agent(who)
    default:
      return m.titles[manage.action](who, name)
  }
}

// What a browser action asks, in the person's words: "leader wants to click “Publish”".
export function browserAsks(agentName: string, browser: NonNullable<Request['browser']>): string {
  const asks = copy.browser.asks[browser.action]
  if (browser.target && asks) return asks(agentName, browser.target)
  return copy.browser.asksPlain[browser.action]?.(agentName) ?? copy.asks(agentName, copy.kinds.tool)
}

// What the Agent wants, in the person's words.
export function approvalTitle(request: Request, agentName: string): string {
  if (request.kind === 'question') return request.title
  if (request.manage) return manageTitle(request.manage)
  if (request.browser) return browserAsks(agentName, request.browser)
  return t.leftSide.ask.wants[request.kind]
}

// One line that fits under the title, instead of a block of its own.
export const isShort = (what: string) => !what.includes('\n') && what.length <= 120

// The server titles a command "Run <its first line>"; what is shown is the command.
export const withoutRun = (title: string) => title.trim().replace(/^Run (?=\S)/, '')

// The request's short line only says again what is shown in full.
export const isSaidBy = (what: string, title: string) => what.includes(withoutRun(title).replace(/…$/, ''))
