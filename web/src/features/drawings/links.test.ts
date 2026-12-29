import { expect, it } from 'vitest'
import { apiUrl } from '@/test/api'
import { makeDrawing } from '@/test/drawings'
import { drawingIdAt } from './links'

it('knows a project’s drawing by the address of its file', () => {
  const plan = makeDrawing({ name: 'Plan B', path: 'drawings/Plan B.excalidraw' })
  const at = (projectId: string, path: string) => apiUrl(`/projects/${projectId}/context-folder/raw/${path}`)
  expect(drawingIdAt([plan], at(plan.projectId, 'drawings/Plan%20B.excalidraw'))).toBe(plan.id)
  expect(drawingIdAt([plan], at('another', 'drawings/Plan%20B.excalidraw'))).toBeNull()
  expect(drawingIdAt([plan], at(plan.projectId, 'Plan%20B.excalidraw'))).toBeNull()
  expect(drawingIdAt([plan], apiUrl('/agents/a1/folder/raw/drawings/Plan%20B.excalidraw'))).toBeNull()
  expect(drawingIdAt(undefined, at(plan.projectId, 'drawings/Plan%20B.excalidraw'))).toBeNull()
})
