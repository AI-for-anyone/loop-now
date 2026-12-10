import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Schemas } from '@/api/client'
import {
  agentFolderContentURL,
  agentFolderRawURL,
  agentWorkingFolderContentURL,
  agentWorkingFolderRawURL,
  checkAgentFolderDirectory,
  checkFolderDirectory,
  contextFolderContentURL,
  contextFolderRawURL,
  folderRoots,
  projectLocalDirectoryRawURL,
  taskNodeFolderContentURL,
  taskNodeFolderRawURL,
  taskNodeWorkspaceContentURL,
  taskNodeWorkspaceRawURL,
  useAgentFolderLocation,
  useAgentWorkingFolderLocation,
  useContextFolderLocation,
  useTaskNodeFolderLocation,
  useTaskNodeWorkspaceLocation,
} from '@/api/folders'
import { api, call } from '@/api/client'
import { getAgentLocalDirectories, getProjectLocalDirectories, localModeKeys } from '@/api/local-mode'
import { keys, useContextInfo, useProjects } from '@/api/queries'
import { useTask } from '@/api/tasks'
import { projectBase } from '@/lib/scope'
import { DEFAULT_IMAGE_PREVIEW_MAX_BYTES, withOtherFolders, type ReplyFolderContext, type ReplyOtherFolder } from './local-images'

// The page that shows a folder, opened at a path with ?path= (the project's Folder page; the Folder view of the settings Workspace
// tab for the global context folder).
const folderPage = (base: string, hash = '') => (path: string) => `${base}${path ? `?${new URLSearchParams({ path })}` : ''}${hash}`

// Where a reply's further folders come from: a project (with its local directories) or the platform (projectId null); 'pending'
// while that is not known yet, 'none' when there are none to wait for.
type FolderScope = { projectId: string | null; localDirectories: readonly Schemas['LocalDirectory'][] } | 'pending' | 'none'

const NO_DIRECTORIES: readonly Schemas['LocalDirectory'][] = []

// The further folders of a reply (ReplyFolderContext.others): the project's context folder (the global one on the platform), then the
// project's local directories that are there; a bare name is also looked for in them, in that order, after the reply's own folder.
function useScopeFolders(scope: FolderScope): { folders: ReplyOtherFolder[]; ready: boolean } {
  const known = typeof scope === 'object'
  const none = scope === 'none'
  // undefined while not known; null for the platform.
  const scopeProjectId = typeof scope === 'object' ? scope.projectId : undefined
  const localDirectories = typeof scope === 'object' ? scope.localDirectories : NO_DIRECTORIES
  const location = useContextFolderLocation(scopeProjectId)
  const projects = useProjects()
  const projectName = scopeProjectId ? projects.data?.projects.find((project) => project.id === scopeProjectId)?.name : undefined
  const settled = location.isSuccess || location.isError
  return useMemo(() => {
    if (!known) return { folders: [], ready: none }
    const projectId = scopeProjectId ?? null
    const folders: ReplyOtherFolder[] = []
    if (location.data) {
      const where = projectId ? ({ kind: 'project', projectId } as const) : ({ kind: 'global' } as const)
      folders.push({
        roots: folderRoots(location.data),
        contentURL: (path) => contextFolderContentURL(where, path),
        rawURL: (path) => contextFolderRawURL(where, path),
        folderLink: projectId
          ? projectName
            ? folderPage(`${projectBase(projectName)}/folder`)
            : undefined
          : folderPage('/settings/workspace', '#settings-folder'),
        checkDirectory: (path, signal) => checkFolderDirectory(where, path, signal),
        relativeNames: 'after',
      })
    }
    if (projectId) {
      for (const directory of localDirectories) {
        if (directory.status !== 'ok') continue
        const raw = (path: string) =>
          projectLocalDirectoryRawURL(projectId, path ? `${directory.path.replace(/[/\\]+$/, '')}/${path}` : directory.path)
        folders.push({ roots: [directory.path], contentURL: raw, rawURL: raw, relativeNames: 'after' })
      }
    }
    return { folders, ready: settled }
  }, [known, none, scopeProjectId, localDirectories, location.data, settled, projectName])
}

// An Agent's working folder (Agent.workingDirectory, the folder the person picked) as a further folder of a reply; none while the Agent
// is not known, when it has none or cannot be read. relativeNames: where a bare name is looked for in it (omitted: absolute paths
// only). ready once that is known.
function useWorkingFolder(
  agentId: string | undefined,
  relativeNames: ReplyOtherFolder['relativeNames'],
): { folder: ReplyOtherFolder | null; ready: boolean } {
  // The same query as the Agent's page (useAgent).
  const agent = useQuery({
    queryKey: keys.agent(agentId ?? ''),
    queryFn: () => call(api.GET('/agents/{agentId}', { params: { path: { agentId: agentId! } } })),
    enabled: Boolean(agentId),
  })
  const workingDirectory = agent.data?.workingDirectory ?? null
  const location = useAgentWorkingFolderLocation(agentId, workingDirectory)
  const ready = agent.isError || (agent.isSuccess && (!workingDirectory || location.isSuccess || location.isError))
  return useMemo(() => {
    if (!agentId || !workingDirectory || !location.data) return { folder: null, ready }
    return {
      folder: {
        roots: folderRoots(location.data),
        contentURL: (path) => agentWorkingFolderContentURL(agentId, path),
        rawURL: (path) => agentWorkingFolderRawURL(agentId, path),
        ...(relativeNames ? { relativeNames } : {}),
      },
      ready,
    }
  }, [agentId, workingDirectory, location.data, relativeNames, ready])
}

// The folder context of an Agent conversation: the Agent's own folder; its working folder when it has one (where its CLI works, so a bare
// name is looked for there first); then its project's context folder (the global one for a platform Agent) and the project's local
// directories.
export function useAgentReplyFolder(
  agentId: string | undefined,
  folderTabPath?: string,
  maxBytesOverride?: number,
): ReplyFolderContext | undefined {
  const folderLocation = useAgentFolderLocation(agentId)
  const context = useContextInfo()
  const maxBytes = maxBytesOverride ?? context.data?.limits.textEdit.maxBytes ?? DEFAULT_IMAGE_PREVIEW_MAX_BYTES
  const rootsReady = folderLocation.isSuccess || folderLocation.isError
  // The same query as the Agent's local directory list (useAgentLocalDirectories): its project, and the project's directories.
  const directories = useQuery({
    queryKey: localModeKeys.agentDirectoriesOf(agentId ?? ''),
    queryFn: () => getAgentLocalDirectories(agentId!),
    enabled: Boolean(agentId),
  })
  const scope: FolderScope = directories.data
    ? { projectId: directories.data.projectId, localDirectories: directories.data.inherited }
    : directories.isError ? 'none' : 'pending'
  const project = useScopeFolders(scope)
  const working = useWorkingFolder(agentId, 'before')
  return useMemo<ReplyFolderContext | undefined>(() => {
    if (!agentId) return undefined
    const own: ReplyFolderContext = {
      roots: folderRoots(folderLocation.data),
      rootsReady,
      contentURL: (path) => agentFolderContentURL(agentId, path),
      rawURL: (path) => agentFolderRawURL(agentId, path),
      folderLink: folderTabPath ? (path) => (path ? `${folderTabPath}?${new URLSearchParams({ path })}` : folderTabPath) : undefined,
      checkDirectory: (path, signal) => checkAgentFolderDirectory(agentId, path, signal),
      maxBytes,
    }
    const others = working.folder ? [working.folder, ...project.folders] : project.folders
    return withOtherFolders(own, others, working.ready && project.ready)
  }, [agentId, folderLocation.data, rootsReady, folderTabPath, maxBytes, project, working])
}

// The folder context of a task step conversation: the task instance's folder, then the task workspace the step works in (where a
// bare name is looked for first: it is the step CLI's working directory), its Agent's working folder (by absolute path only: a step
// never works there), the project's context folder and its local directories.
export function useTaskNodeReplyFolder(
  taskId: string | undefined,
  nodeRunId: string | undefined,
  maxBytesOverride?: number,
): ReplyFolderContext | undefined {
  const folderLocation = useTaskNodeFolderLocation(taskId, nodeRunId)
  const context = useContextInfo()
  const maxBytes = maxBytesOverride ?? context.data?.limits.textEdit.maxBytes ?? DEFAULT_IMAGE_PREVIEW_MAX_BYTES
  const rootsReady = folderLocation.isSuccess || folderLocation.isError
  const enabled = Boolean(taskId && nodeRunId)
  const task = useTask(taskId ?? '', enabled)
  const projectId = task.data?.task.projectId
  const hasWorkspace = Boolean(task.data?.workspace)
  const workspace = useTaskNodeWorkspaceLocation(hasWorkspace ? taskId : undefined, hasWorkspace ? nodeRunId : undefined)
  const directories = useQuery({
    queryKey: localModeKeys.projectDirectories(projectId ?? ''),
    queryFn: () => getProjectLocalDirectories(projectId!),
    enabled: Boolean(projectId),
  })
  const scope: FolderScope = !enabled || task.isError
    ? 'none'
    : !projectId
      ? 'pending'
      : directories.data
        ? { projectId, localDirectories: directories.data.directories }
        : directories.isError ? { projectId, localDirectories: NO_DIRECTORIES } : 'pending'
  const project = useScopeFolders(scope)
  const baseAgentId = task.data?.nodes.find((node) => node.id === nodeRunId)?.agentId
  const working = useWorkingFolder(baseAgentId, undefined)
  const workspaceReady = task.isSuccess ? !hasWorkspace || workspace.isSuccess || workspace.isError : !enabled || task.isError
  const workingReady = !task.isSuccess || !baseAgentId || working.ready
  return useMemo<ReplyFolderContext | undefined>(() => {
    if (!taskId || !nodeRunId) return undefined
    const own: ReplyFolderContext = {
      roots: folderRoots(folderLocation.data),
      rootsReady,
      contentURL: (path) => taskNodeFolderContentURL(taskId, nodeRunId, path),
      rawURL: (path) => taskNodeFolderRawURL(taskId, nodeRunId, path),
      maxBytes,
    }
    const others: ReplyOtherFolder[] = []
    if (workspace.data) {
      others.push({
        roots: folderRoots(workspace.data),
        contentURL: (path) => taskNodeWorkspaceContentURL(taskId, nodeRunId, path),
        rawURL: (path) => taskNodeWorkspaceRawURL(taskId, nodeRunId, path),
        relativeNames: 'before',
      })
    }
    if (working.folder) others.push(working.folder)
    others.push(...project.folders)
    return withOtherFolders(own, others, workspaceReady && workingReady && project.ready)
  }, [taskId, nodeRunId, folderLocation.data, rootsReady, maxBytes, workspace.data, workspaceReady, working, workingReady, project])
}

// Resolve the folder context for a read-only Inbox message:
// - When sent by an Agent, use that sender's task node folder (if sent from a task instance) or regular Agent folder.
// - Otherwise, if viewed inside a regular Agent's inbox or addressed to an Agent, use that Agent's folder.
export function useInboxMessageReplyFolder(
  message: Schemas['InboxMessage'] | undefined,
  owner?: { kind: 'agent'; agentId: string } | { kind: 'identity'; identityId: string },
  enabled = true,
): ReplyFolderContext | undefined {
  let agentId: string | undefined
  let taskId: string | undefined
  let nodeRunId: string | undefined

  if (enabled && message) {
    if (message.from.kind === 'agent') {
      if (message.task?.nodeRunId) {
        taskId = message.task.taskId
        nodeRunId = message.task.nodeRunId
      } else if (message.from.id) {
        agentId = message.from.id
      }
    } else if (owner?.kind === 'agent') {
      agentId = owner.agentId
    } else if (message.to.kind === 'agent') {
      if (message.task?.nodeRunId) {
        taskId = message.task.taskId
        nodeRunId = message.task.nodeRunId
      } else if (message.to.id) {
        agentId = message.to.id
      }
    }
  }

  const agentFolder = useAgentReplyFolder(agentId)
  const taskNodeFolder = useTaskNodeReplyFolder(taskId, nodeRunId)
  return taskNodeFolder ?? agentFolder
}
