import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { useLocation } from 'react-router'
import { reachability, type ApiError, type Schemas } from '@/api/client'
import { useDrawings } from '@/api/drawings'
import { moveItem, useAgents, useReorderAgents, useReorderProjects, useScopeAgentsList } from '@/api/queries'
import { t } from '@/i18n'
import { PLATFORM, urlProjectName, type ScopeKey } from '@/lib/scope'
import { toastStore } from '@/lib/toast'
import { useSidebarDrag, type SidebarDrag } from '../sidebar-drag'
import {
  readExpandedProjects,
  readFoldedTasks,
  readOpenDrawings,
  readOpenTasks,
  writeExpandedProjects,
  writeFoldedTasks,
  writeOpenDrawings,
  writeOpenTasks,
} from '../sidebar-tree-state'
import { ROWS_SHOWN } from './side-row'
import { useActiveTasks } from './use-active-tasks'

const text = t.shell

// Parse where the current URL sits in the tree: top-level Overview/Tasks, a project page, a project Agent, a task, or a platform Agent.
function routeLocation(pathname: string) {
  const parts = pathname.split('/').filter(Boolean)
  const projectName = urlProjectName(pathname)
  const under = (page: string) => (projectName !== null && parts[2] === page ? (parts[3] ?? null) : null)
  return {
    overview: pathname === '/',
    allTasks: pathname === '/tasks',
    projectName,
    projectAgentId: under('agents'),
    taskId: under('tasks'),
    platformAgentId: parts[0] === 'platform' && parts[1] === 'agents' ? (parts[2] ?? null) : null,
  }
}

// Reordering the tree: the drag in progress, whether a drag (a computer, not while searching, the server reachable) or a move from a ⋯
// menu or by keyboard (not while searching, the server reachable) can start, and the move itself. moveByKey: the same for the row that has
// the focus, which stays in view and whose new place is said (`moved`). The lists are the projects (PROJECTS) and each
// project's or the platform's Agents (agentList).
export type SidebarReorder = {
  drag: SidebarDrag | null
  canDrag: boolean
  canMove: boolean
  start: (event: PointerEvent<HTMLElement>, list: string, index: number) => void
  move: (list: string, from: number, to: number) => void
  moveByKey: (list: string, from: number, to: number) => void
}

export const PROJECTS = 'projects'
const AGENTS = 'agents:'
export const agentList = (scope: ScopeKey) => AGENTS + scope

// The projects in which something of the tree is shown, kept in the browser.
function useShownIn(read: () => string[], write: (ids: readonly string[]) => void) {
  const [ids, setIds] = useState(read)
  const show = (projectId: string, shown: boolean) => {
    const next = [...ids.filter((id) => id !== projectId), ...(shown ? [projectId] : [])]
    setIds(next)
    write(next)
  }
  return [ids, show] as const
}

// What the left side of a computer and the phone drawer share: where the current page sits in the tree, which projects are open (kept
// in the browser), the tasks under way, the drawings and the Agents of the open ones (the Agents of all of them while searching), reordering,
// and scrolling the current row into view.
export function useLeftTree(projects: Schemas['Project'][] | undefined, { searching = false, draggable = true }: { searching?: boolean; draggable?: boolean } = {}) {
  const { pathname } = useLocation()
  const here = routeLocation(pathname)
  const reachable = useSyncExternalStore(reachability.subscribe, reachability.isReachable)
  const [storedExpanded, setStoredExpanded] = useState<string[] | null>(readExpandedProjects)

  const projectList = useMemo(() => projects ?? [], [projects])
  const activeProject = useMemo(
    () => (here.projectName !== null ? (projectList.find((p) => p.name === here.projectName) ?? null) : null),
    [here.projectName, projectList],
  )
  const activeTargetKey = activeProject
    ? `${activeProject.id}:${here.projectAgentId ?? here.taskId ?? 'project'}`
    : here.platformAgentId
      ? `platform:${here.platformAgentId}`
      : null

  // On first load (no saved expand state yet), expand only the project of the current page and collapse the rest.
  const expanded = useMemo(() => {
    if (storedExpanded !== null) return new Set(storedExpanded)
    return new Set(activeProject ? [activeProject.id] : [])
  }, [storedExpanded, activeProject])

  // Auto-expand the active project whenever the user navigates to a new project or Agent target, without fighting manual collapses.
  const lastAutoTargetRef = useRef<string | null>(null)
  useEffect(() => {
    if (!activeProject || !activeTargetKey) {
      lastAutoTargetRef.current = null
      return
    }
    if (lastAutoTargetRef.current === activeTargetKey) return
    lastAutoTargetRef.current = activeTargetKey
    setStoredExpanded((prev) => {
      if (prev === null) return prev
      if (prev.includes(activeProject.id)) return prev
      const next = [...prev, activeProject.id]
      writeExpandedProjects(next)
      return next
    })
  }, [activeProject, activeTargetKey])

  const toggleProject = (projectId: string) => {
    setStoredExpanded((prev) => {
      const base = prev ?? (activeProject ? [activeProject.id] : [])
      const next = base.includes(projectId) ? base.filter((id) => id !== projectId) : [...base, projectId]
      writeExpandedProjects(next)
      return next
    })
  }

  const [foldedTasks, setFoldedTasks] = useState<string[]>(readFoldedTasks)
  const toggleTasks = (projectId: string) => {
    const next = foldedTasks.includes(projectId) ? foldedTasks.filter((id) => id !== projectId) : [...foldedTasks, projectId]
    setFoldedTasks(next)
    writeFoldedTasks(next)
  }

  const [openTasks, showTasks] = useShownIn(readOpenTasks, writeOpenTasks)
  const [openDrawings, showDrawings] = useShownIn(readOpenDrawings, writeOpenDrawings)

  const tasks = useActiveTasks()
  const tasksOf = (projectId: string) => tasks.data?.projects.get(projectId) ?? []
  // Whether the task that is shown has a row of its own there, when its project's tasks are not folded away.
  const hasTaskRow = (projectId: string) => tasksOf(projectId).slice(0, ROWS_SHOWN).some(({ id }) => id === here.taskId)
  const drawings = useDrawings()
  const drawingsOf = (projectId: string) => drawings?.filter((drawing) => drawing.projectId === projectId) ?? []
  // Known only once the list of drawings is there.
  const lacksProgress = (projectId: string) => drawings !== undefined && !drawings.some((drawing) => drawing.projectId === projectId && drawing.progress)

  const entries = useMemo(
    () => projectList.map((project) => ({ scope: project.id, enabled: searching || expanded.has(project.id) })),
    [projectList, searching, expanded],
  )
  const projectAgents = useScopeAgentsList(entries)
  const platform = useAgents(PLATFORM)
  const platformAgents = useMemo(() => platform.data?.agents ?? [], [platform.data?.agents])
  const names = new Map([...projectAgents.flatMap(({ data }) => data?.agents ?? []), ...platformAgents].map(({ id, name }) => [id, name]))
  const nameOf = (agentId: string) => names.get(agentId)

  // The row of the page that is shown (a project, an Agent or a task) comes into view, and is kept there while lists still come in and push
  // it down. After that the tree moves by itself only when the person goes to another page. The drawings come over a connection of their own,
  // which nothing waits for: when they are later than the lists, the row is brought back once more.
  const activeRowRef = useRef<HTMLAnchorElement | null>(null)
  const broughtIntoView = useRef<string | null>(null)
  const settled = projects !== undefined && !tasks.isPending && !platform.isPending && projectAgents.every((list, index) => !entries[index].enabled || !list.isPending)
  const place = activeTargetKey && `${activeTargetKey} ${drawings !== undefined}`
  useEffect(() => {
    if (!place) broughtIntoView.current = null
    if (!activeRowRef.current || broughtIntoView.current === place) return
    activeRowRef.current.scrollIntoView?.({ block: 'nearest' })
    if (settled) broughtIntoView.current = place
  })

  // Reordering: a drag or ⌥↑ / ⌥↓ on a computer, or Move up / Move down in a row's ⋯ menu; none while searching (the tree then shows only
  // some rows). The list changes at once and goes back, with a short message, when saving fails.
  const treeRef = useRef<HTMLDivElement | null>(null)
  const reorderProjects = useReorderProjects()
  const reorderAgents = useReorderAgents()
  const reorderFailed = (error: ApiError) => toastStore.show(error.status === 412 ? text.tree.reorderStale : text.tree.reorderFailed)
  const listAgents = (scope: ScopeKey) => (scope === PLATFORM ? platformAgents : (projectAgents[projectList.findIndex((p) => p.id === scope)]?.data?.agents ?? []))
  const rowsOf = (list: string): { id: string; name: string }[] => (list === PROJECTS ? projectList : listAgents(list.slice(AGENTS.length)))
  const canLand = (count: number, from: number, to: number) => from !== to && from >= 0 && to >= 0 && from < count && to < count
  const move = (list: string, from: number, to: number) => {
    const ids = rowsOf(list).map(({ id }) => id)
    if (!canLand(ids.length, from, to)) return
    const next = moveItem(ids, from, to)
    if (list === PROJECTS) reorderProjects.mutate(next, { onError: reorderFailed })
    else reorderAgents.mutate({ scope: list.slice(AGENTS.length), agentIds: next }, { onError: reorderFailed })
  }
  const { drag, start } = useSidebarDrag(treeRef, move)
  const [moved, setMoved] = useState('')
  const follow = useRef(false)
  const moveByKey = (list: string, from: number, to: number) => {
    const rows = rowsOf(list)
    if (!canLand(rows.length, from, to)) return
    move(list, from, to)
    follow.current = true
    setMoved(text.tree.moved(rows[from].name, to + 1, rows.length))
  }
  // The row keeps the focus where it goes, and is brought back when it left the part of the tree that is shown.
  const order = [projectList, platformAgents, ...projectAgents.map(({ data }) => data?.agents ?? [])].map((rows) => rows.map(({ id }) => id).join()).join(';')
  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    const focused = document.activeElement
    if (treeRef.current?.contains(focused)) focused?.scrollIntoView?.({ block: 'nearest' })
  }, [order])
  const reorder: SidebarReorder = { drag, canDrag: draggable && !searching && reachable, canMove: !searching && reachable, start, move, moveByKey }

  return {
    pathname, here, reachable, projectList, activeProject, expanded, toggleProject,
    tasks, tasksOf, hasTaskRow, foldedTasks, toggleTasks, openTasks, showTasks,
    drawingsOf, lacksProgress, openDrawings, showDrawings,
    projectAgents, platform, platformAgents, nameOf,
    activeRowRef, treeRef, reorder, moved,
  }
}
