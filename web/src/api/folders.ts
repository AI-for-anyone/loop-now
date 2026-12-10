import { useQuery } from '@tanstack/react-query'
import { api, ApiError, call, isUnreachableHttpResponse, rawBody, REQUEST_ID_HEADER, toApiError, VERSION_HEADER, type Schemas } from './client'
import { config } from '@/config'
import type { FolderSource, UploadItem } from '@/features/folders/folder-source'
import { joinPath } from '@/features/folders/folder-source'

// Three sets of folder endpoints (console only): the Agent's folder, the project's shared folder and the global shared folder; same
// endpoints, different prefixes.
export type FolderScope = { kind: 'agent'; agentId: string } | { kind: 'project'; projectId: string } | { kind: 'global' }

type Entry = Schemas['FolderEntry']

const prefixOf = (scope: FolderScope) =>
  scope.kind === 'agent' ? `/agents/${encodeURIComponent(scope.agentId)}/folder` : scope.kind === 'project' ? `/projects/${encodeURIComponent(scope.projectId)}/context-folder` : '/context-folder'
const contentURL = (scope: FolderScope, path: string, create?: boolean) =>
  `${config.apiBase}${prefixOf(scope)}/content?${new URLSearchParams({ path, ...(create === undefined ? {} : { create: String(create) }) })}`

// Encode each path segment separately so '/' stays a path separator and relative URLs in HTML resolve beside the file.
const encodeRawPath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export const agentFolderContentURL = (agentId: string, path: string) =>
  contentURL({ kind: 'agent', agentId }, path)

export const agentFolderRawURL = (agentId: string, path: string) =>
  `${config.apiBase}/agents/${encodeURIComponent(agentId)}/folder/raw/${encodeRawPath(path)}`

// The working folder the person picked for an Agent, where its CLI works (getAgentWorkingFolderFileContent,
// getAgentWorkingFolderRawFile).
export const agentWorkingFolderContentURL = (agentId: string, path: string) =>
  `${config.apiBase}/agents/${encodeURIComponent(agentId)}/working-folder/content?${new URLSearchParams({ path })}`

export const agentWorkingFolderRawURL = (agentId: string, path: string) =>
  `${config.apiBase}/agents/${encodeURIComponent(agentId)}/working-folder/raw/${encodeRawPath(path)}`

export const taskNodeFolderContentURL = (taskId: string, nodeRunId: string, path: string) =>
  `${config.apiBase}/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeRunId)}/folder/content?${new URLSearchParams({ path })}`

export const taskNodeFolderRawURL = (taskId: string, nodeRunId: string, path: string) =>
  `${config.apiBase}/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeRunId)}/folder/raw/${encodeRawPath(path)}`

export const contextFolderContentURL = (scope: Exclude<FolderScope, { kind: 'agent' }>, path: string) => contentURL(scope, path)

// A file of the project or global context folder, sandboxed like the Agent folder's raw files (getProjectContextFolderRawFile,
// getGlobalContextFolderRawFile).
export const contextFolderRawURL = (scope: Exclude<FolderScope, { kind: 'agent' }>, path: string) =>
  `${config.apiBase}${prefixOf(scope)}/raw/${encodeRawPath(path)}`

// The task workspace a node's step works in (getTaskNodeWorkspaceFileContent, getTaskNodeWorkspaceRawFile).
export const taskNodeWorkspaceContentURL = (taskId: string, nodeRunId: string, path: string) =>
  `${config.apiBase}/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeRunId)}/workspace/content?${new URLSearchParams({ path })}`

export const taskNodeWorkspaceRawURL = (taskId: string, nodeRunId: string, path: string) =>
  `${config.apiBase}/tasks/${encodeURIComponent(taskId)}/nodes/${encodeURIComponent(nodeRunId)}/workspace/raw/${encodeRawPath(path)}`

// A file inside one of a project's local directories, by its absolute path on this computer, one URL segment per folder level (GET
// /projects/{projectId}/local-directories/raw/{path}): served sandboxed like the Agent folder's raw files.
// The path is written with "/" between levels and without the slashes in front, also a Windows path (C:\x is C:/x, \\server\share\x is
// server/share/x); elsewhere a backslash is part of a name.
export const isWindowsPath = (path: string) => /^([A-Za-z]:[\\/]|\\\\)/.test(path)
export const projectLocalDirectoryRawURL = (projectId: string, absolutePath: string) => {
  const path = isWindowsPath(absolutePath) ? absolutePath.replace(/\\/g, '/') : absolutePath
  return `${config.apiBase}/projects/${encodeURIComponent(projectId)}/local-directories/raw/${encodeRawPath(path.replace(/^\/+/, ''))}`
}

// Check whether a folder-relative path is a directory inside an Agent's folder.
export const checkAgentFolderDirectory = (agentId: string, path: string, signal?: AbortSignal) =>
  checkFolderDirectory({ kind: 'agent', agentId }, path, signal)

// Check whether a folder-relative path is a directory inside an Agent's folder or a context folder.
export async function checkFolderDirectory(
  scope: FolderScope,
  path: string,
  signal?: AbortSignal,
): Promise<'dir' | 'not-dir' | 'missing'> {
  const url = `${config.apiBase}${prefixOf(scope)}/entries?${new URLSearchParams({ path, limit: '1' })}`
  try {
    const response = await fetch(url, { signal })
    if (response.ok) return 'dir'
    if (response.status === 404) return 'missing'
    return 'not-dir'
  } catch {
    return 'not-dir'
  }
}

// Both forms the Agent or its CLI may write: the path from the system prompt, and its symlink-resolved realPath.
export const folderRoots = (location: Schemas['FolderLocation'] | undefined): string[] =>
  location ? [...new Set([location.path, location.realPath].filter(Boolean))] : []

export function useAgentFolderLocation(agentId: string | undefined) {
  return useQuery({
    queryKey: ['folder-location', 'agent', agentId] as const,
    queryFn: () => call(api.GET('/agents/{agentId}/folder', { params: { path: { agentId: agentId! } } })),
    enabled: Boolean(agentId),
    staleTime: Infinity,
  })
}

// Where an Agent's working folder (workingDirectory, the folder it was given) is; no request without one. The folder is in the key, so
// a new one is asked for again.
export function useAgentWorkingFolderLocation(agentId: string | undefined, workingDirectory: string | null | undefined) {
  return useQuery({
    queryKey: ['folder-location', 'agent-working-folder', agentId, workingDirectory] as const,
    queryFn: () => call(api.GET('/agents/{agentId}/working-folder', { params: { path: { agentId: agentId! } } })),
    enabled: Boolean(agentId && workingDirectory),
    staleTime: Infinity,
  })
}

export function useTaskNodeFolderLocation(taskId: string | undefined, nodeRunId: string | undefined) {
  return useQuery({
    queryKey: ['folder-location', 'task-node', taskId, nodeRunId] as const,
    queryFn: () => call(api.GET('/tasks/{taskId}/nodes/{nodeRunId}/folder', { params: { path: { taskId: taskId!, nodeRunId: nodeRunId! } } })),
    enabled: Boolean(taskId && nodeRunId),
    staleTime: Infinity,
  })
}

// Where the project context folder (projectId) or the global one (null) is; no request while undefined.
export function useContextFolderLocation(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ['folder-location', 'context', projectId ?? 'global'] as const,
    queryFn: () =>
      projectId
        ? call(api.GET('/projects/{projectId}/context-folder', { params: { path: { projectId } } }))
        : call(api.GET('/context-folder')),
    enabled: projectId !== undefined,
    staleTime: Infinity,
  })
}

// Where the task workspace a node's step works in is; 404 (an error) for a task without one.
export function useTaskNodeWorkspaceLocation(taskId: string | undefined, nodeRunId: string | undefined) {
  return useQuery({
    queryKey: ['folder-location', 'task-node-workspace', taskId, nodeRunId] as const,
    queryFn: () => call(api.GET('/tasks/{taskId}/nodes/{nodeRunId}/workspace', { params: { path: { taskId: taskId!, nodeRunId: nodeRunId! } } })),
    enabled: Boolean(taskId && nodeRunId),
    staleTime: Infinity,
  })
}

// Write files: PUT the raw bytes for each path one by one; the server creates parent folders automatically. XHR is used to get upload
// progress.
function putContent(scope: FolderScope, path: string, body: Blob, create: boolean, onProgress?: (loaded: number) => void): Promise<Entry> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', contentURL(scope, path, create))
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    if (onProgress) xhr.upload.onprogress = (event) => onProgress(event.loaded)
    xhr.onload = () => {
      if (
        isUnreachableHttpResponse({
          status: xhr.status,
          contentType: xhr.getResponseHeader('Content-Type'),
          hasVersionHeader: Boolean(xhr.getResponseHeader(VERSION_HEADER)),
        })
      ) {
        reject(new ApiError({ status: 0, code: 'unreachable' }))
        return
      }
      let parsed: unknown = xhr.responseText
      try { parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null } catch { /* Error bodies that are not JSON are kept as they are */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(parsed as Entry)
      else reject(toApiError(xhr.status, parsed, xhr.getResponseHeader(REQUEST_ID_HEADER)))
    }
    xhr.onerror = () => reject(new ApiError({ status: 0, code: 'unreachable' }))
    xhr.send(body)
  })
}

const LIST_LIMIT = 500

export function folderSource(scope: FolderScope): FolderSource {
  const key = scope.kind === 'agent' ? `agent:${scope.agentId}` : scope.kind === 'project' ? `project:${scope.projectId}` : 'global'
  const query = (path: string, cursor: string | null) => ({ path, limit: LIST_LIMIT, ...(cursor ? { cursor } : {}) })
  return {
    key,
    list: (path, cursor) =>
      scope.kind === 'agent' ? call(api.GET('/agents/{agentId}/folder/entries', { params: { path: { agentId: scope.agentId }, query: query(path, cursor) } }))
      : scope.kind === 'project' ? call(api.GET('/projects/{projectId}/context-folder/entries', { params: { path: { projectId: scope.projectId }, query: query(path, cursor) } }))
      : call(api.GET('/context-folder/entries', { params: { query: query(path, cursor) } })),
    read: async (path) => {
      const params = { query: { path } }
      const blob = scope.kind === 'agent' ? await call(api.GET('/agents/{agentId}/folder/content', { params: { ...params, path: { agentId: scope.agentId } }, parseAs: 'blob' }))
        : scope.kind === 'project' ? await call(api.GET('/projects/{projectId}/context-folder/content', { params: { ...params, path: { projectId: scope.projectId } }, parseAs: 'blob' }))
        : await call(api.GET('/context-folder/content', { params, parseAs: 'blob' }))
      return blob as unknown as Blob
    },
    write: (path, body, create) => {
      const blob = typeof body === 'string' ? new Blob([body]) : body
      const params = { query: { path, create } }
      return scope.kind === 'agent' ? call(api.PUT('/agents/{agentId}/folder/content', { params: { ...params, path: { agentId: scope.agentId } }, ...rawBody(blob) }))
        : scope.kind === 'project' ? call(api.PUT('/projects/{projectId}/context-folder/content', { params: { ...params, path: { projectId: scope.projectId } }, ...rawBody(blob) }))
        : call(api.PUT('/context-folder/content', { params, ...rawBody(blob) }))
    },
    mkdir: (path) =>
      scope.kind === 'agent' ? call(api.POST('/agents/{agentId}/folder/directories', { params: { path: { agentId: scope.agentId } }, body: { path } }))
      : scope.kind === 'project' ? call(api.POST('/projects/{projectId}/context-folder/directories', { params: { path: { projectId: scope.projectId } }, body: { path } }))
      : call(api.POST('/context-folder/directories', { body: { path } })),
    move: (from, to) =>
      scope.kind === 'agent' ? call(api.POST('/agents/{agentId}/folder/move', { params: { path: { agentId: scope.agentId } }, body: { from, to } }))
      : scope.kind === 'project' ? call(api.POST('/projects/{projectId}/context-folder/move', { params: { path: { projectId: scope.projectId } }, body: { from, to } }))
      : call(api.POST('/context-folder/move', { body: { from, to } })),
    remove: async (path) => {
      const params = { query: { path } }
      if (scope.kind === 'agent') await call(api.DELETE('/agents/{agentId}/folder/entries', { params: { ...params, path: { agentId: scope.agentId } } }))
      else if (scope.kind === 'project') await call(api.DELETE('/projects/{projectId}/context-folder/entries', { params: { ...params, path: { projectId: scope.projectId } } }))
      else await call(api.DELETE('/context-folder/entries', { params }))
    },
    // An upload overwrites a file with the same name (create=false): like saving in place, the last write wins.
    upload: async (target: string, item: UploadItem, onProgress) => { await putContent(scope, joinPath(target, item.path), item.file, false, onProgress) },
    contentURL: (path) => contentURL(scope, path),
    ...(scope.kind === 'agent'
      ? {
          rawURL: (path: string) => agentFolderRawURL(scope.agentId, path),
          git: {
            start: (input) => call(api.POST('/agents/{agentId}/folder/git-pulls', { params: { path: { agentId: scope.agentId } }, body: { actionId: crypto.randomUUID(), ...input } })),
            list: async () => (await call(api.GET('/agents/{agentId}/folder/git-pulls', { params: { path: { agentId: scope.agentId }, query: { limit: 20 } } }))).pulls,
          },
        }
      : {}),
  }
}
