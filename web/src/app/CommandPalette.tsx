import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Dialog as DialogPrimitive } from 'radix-ui'
import type { Schemas } from '@/api/client'
import { useAgents, useScopeAgentsList } from '@/api/queries'
import { tasksPath, useTaskList } from '@/api/tasks'
import { useTerminalAccess } from '@/api/terminal'
import { AgentAvatar, type AgentMood } from '@/components/AgentAvatar'
import { NavIcon, type NavIconName } from '@/components/NavIcon'
import { StepRing } from './left-side/StepRing'
import { taskTone } from './left-side/row-state'
import { t } from '@/i18n'
import { agentMood } from '@/lib/agent-mood'
import { agentPath, PLATFORM, projectBase, urlProjectName } from '@/lib/scope'
import { cn } from '@/lib/utils'

const text = t.shell

type Group = 'projects' | 'agents' | 'tasks' | 'pages'

type PaletteItem = {
  id: string
  group: Group
  label: string
  meta?: string
  keywords: string[]
  icon?: NavIconName
  agentId?: string
  mood?: AgentMood
  task?: Schemas['TaskSummary']
  isCurrent?: boolean
  select: () => void
}

function matchesQuery(item: PaletteItem, keyword: string): boolean {
  if (keyword === '') return true
  return item.label.toLowerCase().includes(keyword) || item.keywords.some((entry) => entry.toLowerCase().includes(keyword))
}

function CommandPaletteBody({
  projects,
  onClose,
}: {
  projects: Schemas['Project'][] | undefined
  onClose: () => void
}) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const groupIds = {
    projects: `${listId}-group-projects`,
    agents: `${listId}-group-agents`,
    tasks: `${listId}-group-tasks`,
    pages: `${listId}-group-pages`,
  }

  const projectList = useMemo(() => projects ?? [], [projects])
  const currentProjectName = urlProjectName(pathname)
  const projectAgentEntries = useMemo(
    () => projectList.map((project) => ({ scope: project.id, enabled: true })),
    [projectList],
  )
  const projectAgentQueries = useScopeAgentsList(projectAgentEntries)
  const platformAgents = useAgents(PLATFORM)
  const terminal = useTerminalAccess().data?.allowed === true

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = []

    const go = (to: string) => {
      onClose()
      void navigate(to)
    }

    // All projects -> Project Home
    for (const project of projectList) {
      const isCurrent = currentProjectName === project.name
      items.push({
        id: `project:${project.id}`,
        group: 'projects',
        label: project.name,
        meta: isCurrent ? text.palette.hints.current : t.projects.switcher.agentCount(project.agentCount),
        keywords: project.isDefault ? [t.projects.switcher.isDefault] : [],
        icon: 'folder',
        isCurrent,
        select: () => go(projectBase(project.name)),
      })
    }

    // Agents across all projects + Platform Agents
    projectList.forEach((project, index) => {
      const scope = { kind: 'project', project } as const
      for (const agent of projectAgentQueries[index]?.data?.agents ?? []) {
        const address = 'address' in agent && typeof agent.address === 'string' ? agent.address : undefined
        const statusMeta = agent.busy ? text.chips.busy : agent.isManager ? t.agents.manager : undefined
        items.push({
          id: `agent:${agent.id}`,
          group: 'agents',
          label: agent.name,
          meta: statusMeta ? `${project.name} · ${statusMeta}` : project.name,
          keywords: [project.name, ...(address ? [address] : [])],
          agentId: agent.id,
          mood: agentMood(agent),
          select: () => go(agentPath(scope, agent.id, 'chat')),
        })
      }
    })
    for (const agent of platformAgents.data?.agents ?? []) {
      const address = 'address' in agent && typeof agent.address === 'string' ? agent.address : undefined
      items.push({
        id: `agent:${agent.id}`,
        group: 'agents',
        label: agent.name,
        meta: agent.busy ? `${t.projects.overview.platform} · ${text.chips.busy}` : t.projects.overview.platform,
        keywords: [t.projects.overview.platform, ...(address ? [address] : [])],
        agentId: agent.id,
        mood: agentMood(agent),
        select: () => go(agentPath({ kind: 'platform' }, agent.id, 'chat')),
      })
    }

    // Navigation pages
    const pages: { id: string; label: string; to: string; icon: NavIconName; keywords?: string[] }[] = [
      { id: 'page:overview', label: text.items.overview, to: '/', icon: 'overview' },
      { id: 'page:tasks', label: text.items.tasks, to: '/tasks', icon: 'tasks' },
      ...(terminal ? [{ id: 'page:terminal', label: text.items.terminal, to: '/terminal', icon: 'terminal' as const }] : []),
      ...(currentProjectName
        ? [
            { id: 'page:project-tasks', label: `${currentProjectName} · ${text.items.tasks}`, to: tasksPath(currentProjectName), icon: 'tasks' as const },
            { id: 'page:folder', label: text.items.folder, to: `${projectBase(currentProjectName)}/folder`, icon: 'folder' as const },
            { id: 'page:project-plugins', label: t.plugins.project.title, to: `${projectBase(currentProjectName)}/plugins`, icon: 'plugins' as const },
            { id: 'page:project-settings', label: text.items.projectSettings, to: `${projectBase(currentProjectName)}/settings`, icon: 'projectSettings' as const },
          ]
        : []),
      { id: 'page:import', label: t.importing.title, to: '/import', icon: 'folder', keywords: [t.importing.cli.claude, t.importing.cli.codex, t.importing.entry.open] },
      { id: 'page:plugins', label: text.items.plugins, to: '/plugins', icon: 'plugins' },
      { id: 'page:skills', label: text.items.skills, to: '/skills', icon: 'skills' },
      { id: 'page:stats', label: text.items.stats, to: '/stats', icon: 'stats' },
      { id: 'page:identities', label: text.items.identities, to: '/identities', icon: 'identities' },
      { id: 'page:devices', label: t.devices.title, to: '/settings/devices', icon: 'settings' },
      { id: 'page:settings', label: text.items.settings, to: '/settings', icon: 'settings' },
    ]
    for (const page of pages) {
      items.push({
        id: page.id,
        group: 'pages',
        label: page.label,
        keywords: page.keywords ?? [],
        icon: page.icon,
        select: () => go(page.to),
      })
    }

    return items
  }, [currentProjectName, navigate, onClose, platformAgents.data?.agents, projectAgentQueries, projectList, terminal])

  const keyword = query.trim().toLowerCase()
  // Tasks are found by the server, by number, title or branch in every project; asked once typing pauses, not on every key.
  const [taskQuery, setTaskQuery] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setTaskQuery(query.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [query])
  const found = useTaskList({ q: taskQuery, sort: 'updated', order: 'desc', page: 1, pageSize: 6 }, taskQuery !== '')
  const searchingTasks = keyword !== '' && (taskQuery !== query.trim() || found.isFetching)
  const tasks = keyword !== '' && taskQuery !== '' ? found.data?.tasks : undefined
  const filtered = useMemo(() => {
    const items = allItems.filter((item) => matchesQuery(item, keyword))
    const taskItems = (tasks ?? []).flatMap((task): PaletteItem[] => {
      const project = projectList.find(({ id }) => id === task.projectId)
      if (!project) return []
      return [
        {
          id: `task:${task.id}`,
          group: 'tasks',
          label: t.leftSide.task.label(task.number, task.title || task.id),
          meta: `${project.name} · ${t.tasks.statuses[task.status]}`,
          keywords: [],
          task,
          select: () => {
            onClose()
            void navigate(`${tasksPath(project.name)}/${task.id}`)
          },
        },
      ]
    })
    // The rows are numbered in the order they show: tasks before the pages.
    const pages = items.findIndex((item) => item.group === 'pages')
    return pages < 0 ? [...items, ...taskItems] : [...items.slice(0, pages), ...taskItems, ...items.slice(pages)]
  }, [allItems, keyword, navigate, onClose, projectList, tasks])
  const activeIndex = filtered.length === 0 ? -1 : Math.min(active, filtered.length - 1)
  const optionId = (index: number) => `${listId}-opt-${index}`

  useEffect(() => {
    if (activeIndex < 0) return
    document.getElementById(`${listId}-opt-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, listId])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length > 0) setActive((index) => Math.min(index + 1, filtered.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length > 0) setActive((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (activeIndex >= 0) filtered[activeIndex]?.select()
    }
  }

  const groups: { key: Group; heading: string; entries: { item: PaletteItem; index: number }[] }[] = [
    { key: 'projects', heading: text.palette.groups.projects, entries: [] },
    { key: 'agents', heading: text.palette.groups.agents, entries: [] },
    { key: 'tasks', heading: text.palette.groups.tasks, entries: [] },
    { key: 'pages', heading: text.palette.groups.pages, entries: [] },
  ]
  const byKey = new Map(groups.map((group) => [group.key, group]))
  filtered.forEach((item, index) => {
    byKey.get(item.group)?.entries.push({ item, index })
  })
  const visibleGroups = groups.filter((group) => group.entries.length > 0)

  return (
    <DialogPrimitive.Content
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        inputRef.current?.focus()
      }}
      className="fixed top-[14vh] left-1/2 z-50 flex w-[min(560px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-dialog border border-hairline-strong bg-surface-elevated text-ink shadow-dialog outline-none"
    >
      <DialogPrimitive.Title className="sr-only">{text.palette.title}</DialogPrimitive.Title>
      <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
        <NavIcon name="search" className="size-4 text-ink-500" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-label={text.palette.placeholder}
          placeholder={text.palette.placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-[14.5px] text-ink outline-none placeholder:text-ink-500"
        />
        <kbd
          aria-hidden="true"
          className="shrink-0 rounded-stamp border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] leading-none text-ink-500"
        >
          Esc
        </kbd>
      </div>

      <div id={listId} role="listbox" aria-label={text.palette.title} className="riso-scrollbar max-h-[min(380px,55vh)] overflow-y-auto p-2">
        {visibleGroups.length === 0 ? (
          <p role="status" className="px-3 py-8 text-center text-[13.5px] text-ink-500">
            {searchingTasks ? t.common.loading : text.palette.empty}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {visibleGroups.map((group) => (
              <div key={group.key} role="group" aria-labelledby={groupIds[group.key]} className="flex flex-col gap-0.5">
                <div
                  id={groupIds[group.key]}
                  className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase"
                >
                  {group.heading}
                </div>
                {group.entries.map(({ item, index }) => {
                  const isActive = index === activeIndex
                  return (
                    <div
                      key={item.id}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => item.select()}
                      className={cn(
                        'flex min-h-[38px] cursor-pointer items-center gap-2.5 rounded-ticket px-2.5 py-1.5 text-[13.5px] transition-colors',
                        isActive
                          ? 'bg-surface-active font-medium text-ink'
                          : 'text-ink-700 hover:bg-surface-hover hover:text-ink',
                      )}
                    >
                      {item.agentId ? (
                        <AgentAvatar size="sm" id={item.agentId} mood={item.mood} />
                      ) : item.task ? (
                        <span className="-mx-1 shrink-0 [&>svg]:size-6"><StepRing steps={item.task.steps} tone={taskTone(item.task)} /></span>
                      ) : (
                        item.icon && <NavIcon name={item.icon} className="size-4 shrink-0 text-ink-500" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.meta && (
                        <span className="max-w-[40%] shrink-0 truncate text-[12px] text-ink-500">
                          {item.meta}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-4 border-t border-hairline bg-surface-subtle px-4 py-2 text-[11.5px] text-ink-500">
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded-stamp border border-hairline bg-surface-control px-1 font-mono text-[10.5px]">↑↓</kbd>
          {text.palette.hints.navigate}
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded-stamp border border-hairline bg-surface-control px-1 font-mono text-[10.5px]">↵</kbd>
          {text.palette.hints.select}
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded-stamp border border-hairline bg-surface-control px-1 font-mono text-[10.5px]">Esc</kbd>
          {text.palette.hints.close}
        </span>
      </div>
    </DialogPrimitive.Content>
  )
}

// Command palette opened with ⌘K / Ctrl+K (or the sidebar shortcut button).
// Searches all projects, all Agents (projects + platform), tasks by number or title, and navigation pages with full keyboard navigation.
export function CommandPalette({
  open,
  onOpenChange,
  projects,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projects: Schemas['Project'][] | undefined
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]" />
        {open && <CommandPaletteBody projects={projects} onClose={() => onOpenChange(false)} />}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
