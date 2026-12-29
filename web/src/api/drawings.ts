import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, call, type Schemas } from './client'
import type { DrawingListEvent } from './events'

export type Drawing = Schemas['Drawing']

export const drawingKeys = {
  list: ['drawings'] as const,
  versions: (drawingId: string) => ['drawingVersions', drawingId] as const,
  version: (drawingId: string, versionId: string) => ['drawingVersions', drawingId, versionId] as const,
}

// The address of a drawing in the console: a page of its own.
export const drawingPath = (drawingId: string) => `/drawings/${drawingId}`

const lastChangedFirst = (a: Drawing, b: Drawing) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name)

// The list is kept by the stream `drawings`, which begins with all of them; nothing asks for it apart from that.
export function applyDrawingListEvent(client: QueryClient, event: DrawingListEvent) {
  if (event.type === 'snapshot') client.setQueryData<Drawing[]>(drawingKeys.list, [...event.data.drawings].sort(lastChangedFirst))
  else if (event.type === 'drawing.removed') forgetDrawing(client, event.data.drawingId)
  else keepDrawing(client, event.data.drawing)
}

export function keepDrawing(client: QueryClient, drawing: Drawing) {
  client.setQueryData<Drawing[]>(drawingKeys.list, (list) => [...(list ?? []).filter(({ id }) => id !== drawing.id), drawing].sort(lastChangedFirst))
}

export function forgetDrawing(client: QueryClient, drawingId: string) {
  client.setQueryData<Drawing[]>(drawingKeys.list, (list) => list?.filter(({ id }) => id !== drawingId))
}

// The drawings of all projects, last changed first; undefined until the stream has begun.
export function useDrawings(): Drawing[] | undefined {
  const client = useQueryClient()
  return useQuery<Drawing[]>({ queryKey: drawingKeys.list, queryFn: () => client.getQueryData<Drawing[]>(drawingKeys.list) ?? [], enabled: false, staleTime: Infinity, gcTime: Infinity }).data
}

export function useDrawing(drawingId: string): Drawing | undefined {
  return useDrawings()?.find(({ id }) => id === drawingId)
}

const at = (drawingId: string) => ({ params: { path: { drawingId } } })

export const createDrawing = (projectId: string, body: Schemas['DrawingInput']) => call(api.POST('/projects/{projectId}/drawings', { params: { path: { projectId } }, body }))
export const deleteDrawing = (drawingId: string) => call(api.DELETE('/drawings/{drawingId}', at(drawingId)))
export const undeleteDrawing = (drawingId: string) => call(api.POST('/drawings/{drawingId}/undelete', at(drawingId)))

export function useRenameDrawing(drawingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => call(api.PATCH('/drawings/{drawingId}', { ...at(drawingId), body: { name } })),
    onSuccess: (drawing) => keepDrawing(client, drawing),
  })
}

export function useDrawingVersions(drawingId: string) {
  return useQuery({ queryKey: drawingKeys.versions(drawingId), queryFn: async () => (await call(api.GET('/drawings/{drawingId}/versions', at(drawingId)))).versions, gcTime: 0 })
}

const versionAt = (drawingId: string, versionId: string) => ({ params: { path: { drawingId, versionId } } })

export function useDrawingVersion(drawingId: string, versionId: string | null) {
  return useQuery({
    queryKey: drawingKeys.version(drawingId, versionId ?? ''),
    queryFn: () => call(api.GET('/drawings/{drawingId}/versions/{versionId}', versionAt(drawingId, versionId!))),
    enabled: versionId !== null,
    // An old version never changes.
    staleTime: Infinity,
  })
}

export function useRestoreDrawingVersion(drawingId: string) {
  return useMutation({ mutationFn: (versionId: string) => call(api.POST('/drawings/{drawingId}/versions/{versionId}/restore', versionAt(drawingId, versionId))) })
}
