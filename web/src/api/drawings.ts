import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { Schemas } from './client'
import type { DrawingListEvent } from './events'

export type Drawing = Schemas['Drawing']

export const drawingKeys = {
  list: ['drawings'] as const,
}

// The address of a drawing in the console: a page of its own.
export const drawingPath = (drawingId: string) => `/drawings/${drawingId}`

// The progress drawing of a project stands before its others, also when one of them changes.
const inOrder = (a: Drawing, b: Drawing) => Number(b.progress) - Number(a.progress) || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name)

// The list is kept by the stream `drawings`, which begins with all of them; nothing asks for it apart from that.
export function applyDrawingListEvent(client: QueryClient, event: DrawingListEvent) {
  if (event.type === 'snapshot') client.setQueryData<Drawing[]>(drawingKeys.list, [...event.data.drawings].sort(inOrder))
  else if (event.type === 'drawing.removed') forgetDrawing(client, event.data.drawingId)
  else keepDrawing(client, event.data.drawing)
}

export function keepDrawing(client: QueryClient, drawing: Drawing) {
  client.setQueryData<Drawing[]>(drawingKeys.list, (list) => [...(list ?? []).filter(({ id }) => id !== drawing.id), drawing].sort(inOrder))
}

export function forgetDrawing(client: QueryClient, drawingId: string) {
  client.setQueryData<Drawing[]>(drawingKeys.list, (list) => list?.filter(({ id }) => id !== drawingId))
}

// The drawings of all projects, the progress drawings and then the last changed first; undefined until the stream has begun.
export function useDrawings(): Drawing[] | undefined {
  const client = useQueryClient()
  return useQuery<Drawing[]>({ queryKey: drawingKeys.list, queryFn: () => client.getQueryData<Drawing[]>(drawingKeys.list) ?? [], enabled: false, staleTime: Infinity, gcTime: Infinity }).data
}

export function useDrawing(drawingId: string): Drawing | undefined {
  return useDrawings()?.find(({ id }) => id === drawingId)
}
