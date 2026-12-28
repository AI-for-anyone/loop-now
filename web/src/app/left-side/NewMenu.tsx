import { useState } from 'react'
import { useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { BotIcon, FolderPlusIcon, PlusIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useAgents } from '@/api/queries'
import { AgentAvatar } from '@/components/AgentAvatar'
import { inDesktopWindow } from '@/features/desktop/desktop'
import { t } from '@/i18n'
import { agentMood } from '@/lib/agent-mood'
import { agentPath, type Scope } from '@/lib/scope'

const text = t.leftSide.create

const itemClass =
  'flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-[8px] px-2 py-1 text-[13px] leading-5 text-ink outline-none select-none data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-40'

// "New": a message to the Manager of the project on screen (else the default one), a new Agent there, or a new project.
export function NewMenu({
  project,
  reachable,
  open,
  onOpenChange,
  onNavigate,
  onCreateAgent,
  onCreateProject,
}: {
  // The project of the page, else the default one; null while there is none.
  project: Schemas['Project'] | null
  reachable: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onNavigate?: () => void
  onCreateAgent: (scope: Scope) => void
  onCreateProject: () => void
}) {
  const navigate = useNavigate()
  const agents = useAgents(open && project ? project.id : null)
  const manager = agents.data?.agents.find((agent) => agent.isManager)
  // A dialog opened by an item, or the message box it goes to, takes the focus: the button must not take it back.
  const [leaving, setLeaving] = useState(false)
  const choose = (action: () => void) => () => {
    setLeaving(true)
    action()
  }
  return (
    <DropdownMenu.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setLeaving(false)
        onOpenChange(next)
      }}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={text.label}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[8px] bg-sidebar-raised pr-3 pl-2 text-[13px] leading-5 font-medium text-sidebar-fg outline-none hover:bg-sidebar-raised-hover focus-visible:shadow-focus data-[state=open]:bg-sidebar-raised-hover"
        >
          <PlusIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 truncate">{text.button}</span>
          {/* Browsers keep this shortcut for a new window. */}
          {inDesktopWindow() && <kbd className="ml-auto font-sans text-[12px] leading-4 font-normal text-sidebar-group">{text.shortcut}</kbd>}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (leaving) event.preventDefault()
          }}
          className="z-[60] w-[280px] max-w-[calc(100vw-16px)] rounded-[12px] border border-hairline-strong bg-surface-elevated p-1 text-ink shadow-floating outline-none"
        >
          {project && manager && (
            <DropdownMenu.Item
              onSelect={choose(() => {
                onNavigate?.()
                void navigate(agentPath({ kind: 'project', project }, manager.id, 'chat'), { state: { focusMessage: true } })
              })}
              className={itemClass}
            >
              <AgentAvatar id={manager.id} size="md" mood={agentMood(manager)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{text.message(manager.name)}</span>
                <span className="block truncate text-[12px] leading-4 text-ink-500">{text.messageHint(project.name)}</span>
              </span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item disabled={!reachable} onSelect={choose(() => onCreateAgent(project ? { kind: 'project', project } : { kind: 'platform' }))} className={itemClass}>
            <BotIcon aria-hidden="true" className="mx-2 size-4 shrink-0 text-ink-500" strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project ? text.agent : text.platformAgent}</span>
              {project && <span className="block truncate text-[12px] leading-4 text-ink-500">{text.agentHint(project.name)}</span>}
            </span>
          </DropdownMenu.Item>
          <DropdownMenu.Item disabled={!reachable} onSelect={choose(onCreateProject)} className={itemClass}>
            <FolderPlusIcon aria-hidden="true" className="mx-2 size-4 shrink-0 text-ink-500" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate font-medium">{text.project}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
