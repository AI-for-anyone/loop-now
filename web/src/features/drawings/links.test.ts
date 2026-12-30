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

it('knows a drawing by the address of its own page', () => {
  const plan = makeDrawing({ name: 'Plan' })
  for (const more of ['', '/', '?x=1', '#a']) expect(drawingIdAt([plan], `/drawings/${plan.id}${more}`)).toBe(plan.id)
  expect(drawingIdAt([plan], '/drawings')).toBeNull()
  expect(drawingIdAt([plan], '/drawings?project=x1')).toBeNull()
  expect(drawingIdAt([plan], '/drawings/another')).toBeNull()
  expect(drawingIdAt([plan], `/tmp/drawings/${plan.id}`)).toBeNull()
  expect(drawingIdAt(undefined, `/drawings/${plan.id}`)).toBeNull()
})
