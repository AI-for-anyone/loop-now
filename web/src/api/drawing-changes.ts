import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, call, type Schemas } from './client'
import { keepDrawing } from './drawings'

// What is asked of the server about one drawing. The list itself (./drawings) is in every page; this comes with the first drawing.
const keys = {
  versions: (drawingId: string) => ['drawingVersions', drawingId] as const,
  version: (drawingId: string, versionId: string) => ['drawingVersions', drawingId, versionId] as const,
}

const at = (drawingId: string) => ({ params: { path: { drawingId } } })

export const createDrawing = (projectId: string, body: Schemas['DrawingInput']) => call(api.POST('/projects/{projectId}/drawings', { params: { path: { projectId } }, body }))
export const createProgressDrawing = (projectId: string) => call(api.POST('/projects/{projectId}/progress-drawing', { params: { path: { projectId } } }))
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
  return useQuery({ queryKey: keys.versions(drawingId), queryFn: async () => (await call(api.GET('/drawings/{drawingId}/versions', at(drawingId)))).versions, gcTime: 0 })
}

const versionAt = (drawingId: string, versionId: string) => ({ params: { path: { drawingId, versionId } } })

export function useDrawingVersion(drawingId: string, versionId: string | null) {
  return useQuery({
    queryKey: keys.version(drawingId, versionId ?? ''),
    queryFn: () => call(api.GET('/drawings/{drawingId}/versions/{versionId}', versionAt(drawingId, versionId!))),
    enabled: versionId !== null,
    // An old version never changes.
    staleTime: Infinity,
  })
}

export function useRestoreDrawingVersion(drawingId: string) {
  return useMutation({ mutationFn: (versionId: string) => call(api.POST('/drawings/{drawingId}/versions/{versionId}/restore', versionAt(drawingId, versionId))) })
}
