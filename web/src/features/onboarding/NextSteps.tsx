import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowRightIcon, FileTextIcon, MessagesSquareIcon, PuzzleIcon, SmartphoneIcon, UserRoundPlusIcon, type LucideIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useAgents, useProjects } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { t } from '@/i18n'
import { agentPath, projectBase, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'
import type { FirstRunDone } from './done-marker'
import { readFirstRun, updateFirstRun } from './first-run'
import { PagePreview } from './PagePreview'

const copy = t.onboarding.next

function Item({ icon: Icon, title, body, action, first }: { icon: LucideIcon; title: string; body: string; action: ReactNode; first?: boolean }) {
  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-card border px-3.5 pt-3 pb-3',
        first ? 'border-riso-blue/35 bg-tint-blue' : 'border-hairline-strong bg-surface-control shadow-surface',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-ticket', first ? 'bg-riso-blue text-white' : 'bg-ink text-surface-canvas')}>
          <Icon className="size-4" strokeWidth={2} />
        </span>
        <h4 className="min-w-0 text-[15px] leading-snug font-semibold text-ink">{title}</h4>
      </div>
      <p className="min-w-0 flex-1 text-[13.5px] leading-relaxed text-ink-700">{body}</p>
      {action}
    </li>
  )
}

// Under the Guide's last reply of the first run (it ends with the line done-marker.ts reads): the page the hello world task wrote,
// opened by itself the first time, and what to do next, each with a button that goes there: plan tasks with the project's Manager,
// add another Agent (starting on the model the Guide's reply ran on, so the CLI the person just set up), use Loop Now on a phone, let
// Agents use Chrome. Seeing it ends the first run for the account menu.
export function NextSteps({ done, replyId, model = null }: { done: FirstRunDone; replyId: string; model?: Schemas['ModelRef'] | null }) {
  const projects = useProjects()
  const project = projects.data?.projects.find((candidate) => candidate.name === done.project)
  const projectAgents = useAgents(project?.id ?? null)
  const manager = project?.managerAgentId ? projectAgents.data?.agents.find((agent) => agent.id === project.managerAgentId) : undefined
  const scope: Scope = project ? { kind: 'project', project } : { kind: 'platform' }
  // The page opens by itself once, the first time this reply is shown.
  const [pageOpen, setPageOpen] = useState(() => readFirstRun().pageShown !== replyId)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    const state = readFirstRun()
    if (state.pageShown !== replyId || !state.done) updateFirstRun({ done: true, pageShown: replyId })
  }, [replyId])

  const managerName = manager?.name ?? copy.managerFallback
  // The project names its Manager, so the button goes to its conversation before the Agent list (with its name) arrives; to the
  // project when it has none; nowhere while the projects are still being read.
  const managerTarget = project ? (project.managerAgentId ? agentPath(scope, project.managerAgentId, 'chat') : projectBase(project.name)) : null
  const pageName = done.page.split('/').at(-1) ?? done.page
  const buttonClass = 'self-start'
  return (
    <section data-next-steps aria-label={copy.label} className="mt-3 min-w-0">
      <Button type="button" variant="secondary" size="sm" className="mb-2.5" onClick={() => setPageOpen(true)}>
        <FileTextIcon aria-hidden="true" />
        {copy.page(pageName)}
      </Button>
      <ul className="grid min-w-0 gap-2.5 sm:grid-cols-2">
        <Item
          first
          icon={MessagesSquareIcon}
          title={copy.items.manager.title(managerName)}
          body={copy.items.manager.body}
          action={
            managerTarget ? (
              <Button size="sm" className={buttonClass} asChild>
                <Link to={managerTarget}>
                  {copy.items.manager.action(managerName)}
                  <ArrowRightIcon aria-hidden="true" />
                </Link>
              </Button>
            ) : (
              <Button size="sm" className={buttonClass} disabled>
                {copy.items.manager.action(managerName)}
                <ArrowRightIcon aria-hidden="true" />
              </Button>
            )
          }
        />
        <Item
          icon={UserRoundPlusIcon}
          title={copy.items.agent.title}
          body={copy.items.agent.body}
          action={
            <Button size="sm" variant="secondary" className={buttonClass} onClick={() => setCreating(true)}>
              {copy.items.agent.action}
              <ArrowRightIcon aria-hidden="true" />
            </Button>
          }
        />
        <Item
          icon={SmartphoneIcon}
          title={copy.items.phone.title}
          body={copy.items.phone.body}
          action={
            <Button size="sm" variant="secondary" className={buttonClass} asChild>
              <Link to="/settings/devices">
                {copy.items.phone.action}
                <ArrowRightIcon aria-hidden="true" />
              </Link>
            </Button>
          }
        />
        <Item
          icon={PuzzleIcon}
          title={copy.items.chrome.title}
          body={copy.items.chrome.body}
          action={
            <Button size="sm" variant="secondary" className={buttonClass} asChild>
              <Link to="/settings/browser">
                {copy.items.chrome.action}
                <ArrowRightIcon aria-hidden="true" />
              </Link>
            </Button>
          }
        />
      </ul>
      <p className="mt-2.5 text-[12.5px] text-ink-500">{copy.foot}</p>
      <PagePreview done={done} project={project} open={pageOpen} onOpenChange={setPageOpen} />
      {creating && <CreateAgentDialog scope={scope} initialModel={model} onClose={() => setCreating(false)} />}
    </section>
  )
}
