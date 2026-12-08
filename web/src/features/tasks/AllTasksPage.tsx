import { useMemo, useState } from 'react'
import { useInboxPending } from '@/api/console-inbox'
import { useProjects, useScopeAgentsList } from '@/api/queries'
import { ErrorAlert } from '@/components/ErrorAlert'
import { LiveDot, PageFrame, PageHeader } from '@/components/PageHeader'
import { PageBody, Sheet } from '@/components/Sheet'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type AgentOption, TaskListBody, TaskListToolbar, TaskProgress } from './TaskList'
import { useNeedsYouTasks } from './needs-you'
import { TaskFiltersButton, TaskRow } from './TasksPage'
import { usePhoneShell } from '@/lib/use-media-query'
import { ALL_TASKS_GRID } from './task-filters'
import { useTaskListView } from './useTaskListView'
import { useTaskListLive } from './useTaskLive'

// The project name in a task's link (/p/<name>/tasks/<id>), for a task whose project the project list does not have yet.
const projectNameOf = (link: string) => decodeURIComponent(link.split('/')[2] ?? '')

// All-projects tasks list at /tasks: the tasks of every project in numbered pages (GET /tasks), each row naming its
// project, with the project, status, responsible-Agent, search and order filters kept in the URL. A task change in any
// project re-reads the page and its counts.
export function AllTasksPage() {
  const projectsQuery = useProjects()
  const projects = projectsQuery.data?.projects
  const view = useTaskListView(undefined, projects)
  const projectIds = useMemo(() => (projects ?? []).map((project) => project.id), [projects])
  const connection = useTaskListLive(projectIds)
  const agentQueries = useScopeAgentsList(projectIds.map((scope) => ({ scope, enabled: true })))
  const pending = useInboxPending()
  const pendingByTask = new Map((pending.data?.byTask ?? []).map((row) => [row.taskId, row]))

  const agentNames = new Map<string, string>()
  const agentOptions: AgentOption[] = []
  ;(projects ?? []).forEach((project, index) => {
    for (const agent of agentQueries[index]?.data?.agents ?? []) {
      agentNames.set(agent.id, agent.name)
      // With one project chosen, only its Agents; across projects, each Agent says which project it is in.
      if (!view.selectedProject) agentOptions.push({ id: agent.id, name: agent.name, hint: project.name })
      else if (view.selectedProject.id === project.id) agentOptions.push({ id: agent.id, name: agent.name })
    }
  })
  const agentName = (id: string) => agentNames.get(id) ?? id
  const projectName = new Map((projects ?? []).map((project) => [project.id, project.name]))
  const counts = view.query.data?.counts
  const phone = usePhoneShell()
  const [filtersOpen, setFiltersOpen] = useState(() => view.state.q !== '' || view.state.agent !== '' || view.state.project !== '')
  const needsYou = useNeedsYouTasks(view.selectedProject?.id, phone, view.state)

  return (
    <PageFrame>
      <PageHeader
        crumbs={[{ label: t.shell.global }]}
        title={t.tasks.title}
        phone={{ hideMeta: true, right: <TaskFiltersButton open={filtersOpen} onToggle={() => setFiltersOpen((open) => !open)} /> }}
      >
        {counts && <TaskProgress counts={counts} />}
        {projectIds.length > 0 && <LiveDot state={connection} label={t.tasks.updating} />}
      </PageHeader>
      <TaskListToolbar view={view} projects={projects ?? []} agents={agentOptions} phone={phone} filtersOpen={filtersOpen} needsYou={phone ? needsYou.count : undefined} />
      <Sheet className="flex-1">
        <PageBody width="wide" innerClassName="pb-12">
          <ErrorAlert error={projectsQuery.error} />
          <TaskListBody
            view={view}
            needsYou={phone ? needsYou : undefined}
            className="@container min-w-0"
            empty={
              <section className="flex flex-col items-start gap-2.5 py-8">
                <p className="text-[13px] text-ink-500">{t.tasks.introAll}</p>
                <p className="text-[14.5px] font-medium text-ink">{t.tasks.emptyAll}</p>
              </section>
            }
            header={
              <div aria-hidden="true" className={cn('hidden border-b border-hairline px-2 pb-2 text-[11.5px] font-medium text-ink-500', ALL_TASKS_GRID)}>
                <span>{t.tasks.number}</span>
                <span>{t.tasks.task}</span>
                <span>{t.tasks.projectColumn}</span>
                <span>{t.tasks.state}</span>
                <span>{t.tasks.currentNode}</span>
                <span>{t.tasks.responsible}</span>
                <span className="text-right">{t.tasks.updated}</span>
              </div>
            }
            rows={(tasks) => (
              <ul aria-label={t.tasks.title} className="flex flex-col">
                {tasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    projectName={projectName.get(task.projectId) ?? projectNameOf(task.link)}
                    agentName={agentName}
                    pending={pendingByTask.get(task.id)}
                    showProject
                    gridClass={ALL_TASKS_GRID}
                    stackBreak="@[780px]"
                  />
                ))}
              </ul>
            )}
          />
        </PageBody>
      </Sheet>
    </PageFrame>
  )
}
