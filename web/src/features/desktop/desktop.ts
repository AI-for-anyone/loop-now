import { isOpenApproval, runtimeQuestionTitle } from '@/features/permissions/request-preview'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import type { QueryClient } from '@tanstack/react-query'
import { api, call, type Schemas } from '@/api/client'
import type { InboxEvent } from '@/api/events'
import { keys } from '@/api/queries'
import { tasksPath } from '@/api/tasks'
import { partyName } from '@/features/inbox/participants'
import { t } from '@/i18n'

// The interface the desktop shell (desktop/src/preload.ts) provides in its windows; absent when the console is opened in a browser.
export type DesktopNotification = { id: string; title: string; body: string; path: string }
export type PathKind = 'directory' | 'file'
export type PickPathRequest = { kind: PathKind; defaultPath?: string }
export type DesktopAppearance = {
  skin: string
  mode: 'system' | 'light' | 'dark'
  resolvedTheme: 'light' | 'dark'
  backgroundColor: string
}
export type DesktopCliStatus =
  | {
      state: 'installed'
      mode: 'symlink' | 'path'
      location: string
      target: string
      externalAvailable: boolean
    }
  | {
      state: 'not_installed'
      mode: 'symlink' | 'path'
      location: string
      target: string
      moveFirst?: boolean
      externalAvailable: boolean
    }
  | {
      state: 'other'
      mode: 'symlink'
      location: string
      target: string
      points?: string
      moveFirst?: boolean
      externalAvailable: boolean
    }
  | {
      state: 'unavailable'
      mode: 'symlink' | 'path'
      reason: 'not_packaged' | 'error'
      error?: string
      externalAvailable: boolean
    }
export type DesktopCliInstallResult = {
  outcome: 'installed' | 'already_installed' | 'cancelled' | 'move_first' | 'unavailable' | 'failed'
  status: DesktopCliStatus
  error?: string
}
// A new version of the desktop app (desktop/src/updates.ts): available only points to the download page; a signed app offers it
// (downloadable; failed when a download did not finish) and downloads it when the person chooses "Download and update", or by itself
// when they turned the switch for automatic updates on (downloading; percent, a whole number from 0 to 100, once the shell knows); once
// downloaded it installs on "Restart and update" or when the app next quits.
export type DesktopUpdateStatus =
  | { state: 'none' }
  | { state: 'available' | 'downloaded'; version: string }
  | { state: 'downloadable'; version: string; failed?: boolean }
  | { state: 'downloading'; version: string; percent?: number }
// The status with the switch "Download and install updates automatically" (kept by the shell) and whether this build can install updates
// at all (a release signed with a Developer ID).
export type DesktopUpdateView = DesktopUpdateStatus & { automatic: boolean; canInstall: boolean }
// restarting: the app is quitting to install; cancelled: the person said no when told what the restart interrupts; unavailable: nothing to
// install (any more).
export type DesktopUpdateInstallResult = 'restarting' | 'cancelled' | 'unavailable'
export type DesktopCliBridge = {
  status: () => Promise<DesktopCliStatus>
  install: () => Promise<DesktopCliInstallResult>
}
export type DesktopBridge = {
  platform?: string
  notify: (notification: DesktopNotification) => void
  setBadge: (count: number) => void
  onNavigate: (listener: (path: string) => void) => () => void
  // Tells whether the window is in full screen: right away and at every change. Absent in older shells.
  onFullScreen?: (listener: (on: boolean) => void) => () => void
  // Shows the system's own dialog for a folder or file and resolves to its full path, or null when cancelled. The shell starts the dialog
  // at defaultPath only when it is an absolute path. Absent in shells older than this call.
  pickPath?: (request: PickPathRequest) => Promise<string | null>
  // Synchronizes the console's skin and color mode with the Electron shell (nativeTheme + window background). Absent in older shells.
  setAppearance?: (appearance: DesktopAppearance) => void
  // Checks whether loopctl is installed for this user's terminal and installs it on demand. Absent in older shells and plain browsers.
  cliStatus?: () => Promise<DesktopCliStatus>
  installCli?: () => Promise<DesktopCliInstallResult>
  // A new version of the app, "Restart and update" (the shell asks first when Agents are working), "Download and update" and the switch
  // for automatic updates. Absent in older shells.
  updateStatus?: () => Promise<DesktopUpdateView>
  onUpdateStatus?: (listener: (view: DesktopUpdateView) => void) => () => void
  installUpdate?: () => Promise<DesktopUpdateInstallResult>
  downloadUpdate?: () => Promise<'downloading' | 'unavailable'>
  setAutoUpdate?: (on: boolean) => Promise<DesktopUpdateView | undefined>
  // The question the shell asks before "Restart and Update" interrupts working Agents, shown by the page while it listens
  // (UpdateQuestion.tsx): a DesktopUpdateQuestion, or { id, closed: true } when the shell no longer waits for the answer. Absent in older
  // shells.
  onUpdateQuestion?: (listener: (question: unknown) => void) => () => void
  answerUpdateQuestion?: (id: string, restart: boolean) => void
  // The person's confirmation of a change only they may make here (desktop/src/confirm.ts): the shell shows the system's prompt (Touch ID
  // or the login password) and resolves to { confirmation } for the page to send with the change, or { error }. Absent in older shells,
  // in plain browsers and in shells on systems without the prompt.
  confirmChange?: (request: DesktopConfirmRequest) => Promise<DesktopConfirmResult>
}

export type DesktopConfirmRequest = { action: 'enable_terminal' } | { action: 'allow_device_terminal'; deviceId: string; deviceName: string }
export type DesktopConfirmResult = { confirmation: string } | { error: 'cancelled' | 'unavailable' | 'busy' | 'failed' }

// Its text comes from the shell, already in the shell's language.
export type DesktopUpdateQuestion = { id: string; message: string; detail: string; cancel: string; confirm: string }

declare global {
  interface Window {
    loopNowDesktop?: DesktopBridge
  }
}

type Message = Schemas['InboxMessageSummary']

// Messages worth a system notification: new questions sent to you that are still open (waiting for your reply), and other new
// messages a task instance sent you (task waiting).
export function notificationKind(message: Message): 'question' | 'task' | null {
  if (message.to.kind !== 'console' || message.cancelledAt !== null) return null
  if (message.question?.state === 'open') return 'question'
  return message.task ? 'task' : null
}

// Messages already notified about: they may be replayed after the event stream reconnects. Only this many recent ones are kept.
const notified = new Set<string>()
const notifiedLimit = 500

// Where a message outside a task leads when clicked, the same as the links in “待你处理” (Needs you): the Agent's chat, the
// external identity's page, and the overview for everything else.
function senderPath(message: Message): string {
  if (message.from.kind === 'agent' && message.from.id) return `/agents/${message.from.id}/chat`
  if (message.from.kind === 'external' && message.from.id) return `/identities/${message.from.id}`
  return '/'
}

// A message in a task: the task name and the URL of the node this message belongs to; when the task or project can't be
// loaded, use a generic name and go back to the overview.
async function taskTarget(client: QueryClient, task: Schemas['InboxTaskRef']): Promise<{ title: string; path: string }> {
  try {
    const detail = await call(api.GET('/tasks/{taskId}', { params: { path: { taskId: task.taskId } } }))
    const projects = await client.fetchQuery({ queryKey: keys.projects, queryFn: () => call(api.GET('/projects')) })
    const project = projects.projects.find((p) => p.id === detail.task.projectId)
    const record = task.nodeRunId ? `?${new URLSearchParams({ record: task.nodeRunId })}` : ''
    return { title: detail.task.title, path: project ? `${tasksPath(project.name)}/${task.taskId}${record}` : '/' }
  } catch {
    return { title: t.consoleInbox.taskFallback, path: '/' }
  }
}

// Pass inbox events to the desktop shell: the Dock shows the unread count; when the window is hidden or unfocused, a new
// message worth notifying about gets a system notification, and clicking it goes back to its chat or task node.
export async function forwardToDesktop(client: QueryClient, event: InboxEvent): Promise<void> {
  const bridge = window.loopNowDesktop
  if (!bridge) return
  bridge.setBadge(event.data.unreadTotal)
  if (event.type !== 'inbox.message.created') return
  const { message } = event.data
  const kind = notificationKind(message)
  if (!kind || notified.has(message.id)) return
  if (document.visibilityState === 'visible' && document.hasFocus()) return
  notified.add(message.id)
  if (notified.size > notifiedLimit) notified.delete(notified.values().next().value as string)
  const text = t.consoleInbox.desktop
  // An approval question says so: the Agent waits until someone answers.
  const preview = runtimeQuestionTitle(message) ?? message.preview
  const title = isOpenApproval(message) ? t.permissions.desktop.title(partyName(message.from)) : text.question(partyName(message.from))
  if (!message.task) {
    bridge.notify({ id: message.id, title, body: preview, path: senderPath(message) })
    return
  }
  const task = await taskTarget(client, message.task)
  bridge.notify(
    kind === 'question'
      ? { id: message.id, title, body: text.inTask(task.title, preview), path: task.path }
      : { id: message.id, title: text.task(task.title), body: text.from(partyName(message.from), preview), path: task.path },
  )
}

// In a desktop shell window: true whenever the console is hosted by the Electron shell.
export const inDesktopWindow = () => window.loopNowDesktop !== undefined

// Only macOS hides the system title bar (hiddenInset), placing traffic lights inside the top-left of the page.
// Windows and Linux keep their native OS title bar, so they must not reserve an empty drag strip or left traffic-light offset.
export const hasInsetTitleBar = () => {
  const bridge = window.loopNowDesktop
  return bridge !== undefined && (bridge.platform === undefined || bridge.platform === 'darwin')
}

// Whether the window's own three buttons stand in the page's top left corner: on macOS, except in full screen, where the system puts them
// away. A shell older than onFullScreen never says so, and their place stays free.
export function useWindowButtons(): boolean {
  const [fullScreen, setFullScreen] = useState(false)
  // Before the first frame, so that nothing moves over when a page loads in full screen.
  useLayoutEffect(() => window.loopNowDesktop?.onFullScreen?.(setFullScreen), [])
  return hasInsetTitleBar() && !fullScreen
}

// The shell's system dialog for a folder or file; undefined in a browser (a browser never gives a page a full path, so paths are typed
// there) and in shells older than the call. The server always runs on the same computer as the desktop shell, so the path is valid for it.
export function pathPicker(): ((request: PickPathRequest) => Promise<string | null>) | undefined {
  const bridge = window.loopNowDesktop
  return typeof bridge?.pickPath === 'function' ? (request) => bridge.pickPath!(request) : undefined
}

// The shell's loopctl installation bridge; undefined in plain browsers and in desktop shells older than these calls.
export function desktopCli(): DesktopCliBridge | undefined {
  const bridge = window.loopNowDesktop
  if (typeof bridge?.cliStatus !== 'function' || typeof bridge?.installCli !== 'function') return undefined
  return { status: () => bridge.cliStatus!(), install: () => bridge.installCli!() }
}

// A system notification was clicked: after showing the window, the desktop shell hands the path to the page, which navigates
// within the console.
export function useDesktopNavigation() {
  const navigate = useNavigate()
  useEffect(() => window.loopNowDesktop?.onNavigate((path) => void navigate(path)), [navigate])
}
